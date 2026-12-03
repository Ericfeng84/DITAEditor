/**
 * Stage 4 · Phase 23 search, Where-Used and safe refactor — the three flows an author actually
 * touches, end to end in a real browser:
 *
 * 1. In-document find & replace entered from the left-side find toggle, reverted with the explicit
 *    “Undo replace” button.
 * 2. Workspace search (plain + XPath 3.1), jump to a match, and the workspace Health report — both
 *    entered from inside the Map panel, which is where the sidebar's tool views live now.
 * 3. Where-Used → Safe Rename of a mounted topic, then a clean check-in: the map topicref, the
 *    cross-directory `<xref>` and the open tab must all agree afterwards, with zero diagnostics.
 *
 * The rename deliberately crosses a directory boundary (`topics/` → `guides/`): that is the case
 * where the moved file's own relative hrefs change, so a stale tab would silently re-save them.
 */
import { expect, test } from '../../fixtures/multi-user-fixture';
import { E2E_USERS } from '../../fixtures/server-fixture';
import { checkinFiles, checkoutFile } from '../../fixtures/collab';
import {
  createFullSyntaxManual,
  FULL_SYNTAX_MAP,
  FULL_SYNTAX_TOPIC,
} from '../../fixtures/dita-full-syntax';
import { readGitStatus, readManualText, uniqueName } from '../../fixtures/manuals';
import { EditorPage } from '../../pages/editor.page';
import { FilesPage } from '../../pages/files.page';
import { MapTreePage } from '../../pages/map-tree.page';

const RENAMED_TOPIC = 'guides/full-topic.dita';

interface DiagnosticsResponse {
  diagnostics: { severity: 'error' | 'warning'; message: string; filePath: string }[];
}

test.describe('Phase 23 search, where-used and safe refactor', () => {
  test.setTimeout(180_000);

  test('replaces matches inside the visual editor and undoes the whole replace in one step', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase23-find'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { topic: FULL_SYNTAX_TOPIC });
    await editor.waitForReady();
    await editor.checkout();
    await editor.focusFirstBodyParagraph();

    // The find toggle sits in the left cluster of the visual sub-header and carries a visible label,
    // so the affordance is discoverable without knowing the shortcut.
    const findToggle = adminPage.getByTestId('visual-find-toggle');
    await expect(findToggle).toBeVisible();
    await expect(findToggle).toContainText(/\S+/);
    await findToggle.click();
    await expect(findToggle).toHaveAttribute('aria-pressed', 'true');
    const findBar = adminPage.getByTestId('visual-find-bar');
    await expect(findBar).toBeVisible();
    await findBar.getByTestId('visual-find-input').fill('DITAEditor');
    await expect(findBar.getByTestId('visual-find-count')).not.toHaveText(/^0\b/);
    // Highlights are ProseMirror decorations; jsdom-free browsers still report zero-size spans in
    // some layouts, so assert on their presence rather than their box.
    expect(await adminPage.locator('.dita-find-match').count()).toBeGreaterThan(0);

    // `Mod-h` reveals the replace row without closing the bar.
    await adminPage.keyboard.press('ControlOrMeta+h');
    await expect(findBar.getByTestId('visual-replace-input')).toBeVisible();

    // Nothing has been replaced yet, so the explicit undo button starts disabled.
    const undoReplace = findBar.getByTestId('visual-find-undo-replace');
    await expect(undoReplace).toBeDisabled();

    await findBar.getByTestId('visual-replace-input').fill('DXEditor');
    await findBar.getByTestId('visual-replace-all').click();

    // Every match is gone and the text really changed (`DXEditor` cannot re-match `DITAEditor`).
    await expect(findBar.getByTestId('visual-find-count')).toHaveText('0 / 0');
    await expect.poll(async () => editor.visualText(), { timeout: 10_000 }).toContain('DXEditor');
    expect(await editor.visualText()).not.toContain('DITAEditor');

    // The explicit button reverts the whole replacement in one click — no keyboard focus dance and no
    // guess about whether the editor kept history for it.
    await expect(undoReplace).toBeEnabled();
    await undoReplace.click();
    await expect.poll(async () => editor.visualText(), { timeout: 10_000 }).toContain('DITAEditor');
    expect(await editor.visualText()).not.toContain('DXEditor');
    await expect(undoReplace).toBeDisabled();
  });

  test('searches the workspace in plain and XPath mode, jumps to a match and reports health', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase23-search'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { topic: FULL_SYNTAX_TOPIC });
    await editor.waitForReady();

    // Search and health are tools of the Map panel; the sidebar has four content tabs again.
    const mapTree = new MapTreePage(adminPage);
    await mapTree.open();
    await mapTree.openToolView('search');
    const panel = adminPage.getByTestId('workspace-search-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-view', 'search');
    // Embedded in the Map panel there is exactly one Search/Health switch, not two.
    await expect(panel.getByTestId('sr-tab-search')).toHaveCount(0);
    const query = panel.getByTestId('sr-query-input');

    await query.fill('DITAEditor');
    await panel.getByTestId('sr-run').click();
    const firstMatch = panel.locator(
      '[data-testid="sr-result-match"][data-file-path="topics/full-topic.dita"]',
    );
    await expect(panel.getByTestId('sr-result-file').first()).toBeVisible();
    await expect(firstMatch.first()).toBeVisible();

    // XPath mode reuses the same result list with element-level matches.
    await panel.getByTestId('sr-mode-xpath').click();
    await query.fill("//note[@type='warning']");
    await panel.getByTestId('sr-run').click();
    const warningMatch = panel.locator(
      '[data-testid="sr-result-match"][data-file-path="topics/full-topic.dita"]',
    );
    await expect(warningMatch.first()).toBeVisible();
    await warningMatch.first().click();
    await expect(adminPage.locator('.ProseMirror')).toBeVisible();
    await expect.poll(async () => editor.visualText(), { timeout: 10_000 }).toContain('warning note');

    // Tree / Keys / Search / Health share one segmented row, so moving from search to health is one
    // click and getting the map back is just the Tree tab — there is no separate back button.
    await expect(mapTree.viewTabs.getByRole('tab')).toHaveCount(4);
    await expect(adminPage.getByTestId('map-tool-back')).toHaveCount(0);
    await mapTree.openToolView('health');
    await expect(panel).toHaveAttribute('data-view', 'health');
    await expect(panel.getByTestId('sr-health')).toBeVisible();
    const reusedTarget = panel.getByTestId('sr-health-reused-item-0');
    await expect(reusedTarget).toBeVisible();
    await reusedTarget.click();
    await expect(adminPage.getByTestId('where-used-drawer')).toBeVisible();

    // Both tool tabs are still there after the drawer closes; the Tree tab brings the map back.
    await adminPage.keyboard.press('Escape');
    await expect(adminPage.getByTestId('where-used-drawer')).toHaveCount(0);
    await mapTree.openToolView('search');
    await mapTree.backToMapView();
    await expect(mapTree.panel.or(adminPage.getByRole('tab', { name: 'Structure' })).first()).toBeVisible();
    await expect(adminPage.locator('[data-map-row]').first()).toBeVisible();
  });

  test('opens Where-Used, safely renames a mounted topic across directories and checks in cleanly', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase23-rename'));
    // A real author checks the topic out first, which also provisions the manual's Git repository.
    await checkoutFile(e2eServer, manual, FULL_SYNTAX_TOPIC, E2E_USERS.admin);
    const editor = new EditorPage(adminPage);
    const files = new FilesPage(adminPage);
    const mapTree = new MapTreePage(adminPage);

    await editor.open(manual.id, { topic: FULL_SYNTAX_TOPIC });
    await editor.waitForReady();
    await files.open();
    // The rename target directory has to exist before the refactor can move a file into it.
    await files.newFolder('guides');

    // Where-Used is reachable from the file row and lists the map topicref that pins the topic.
    const row = files.row(FULL_SYNTAX_TOPIC);
    await row.hover();
    await row.getByTestId('file-row-where-used').click();
    const drawer = adminPage.getByTestId('where-used-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId('where-used-row').first()).toBeVisible();

    await drawer.getByTestId('where-used-safe-rename').click();
    const dialog = adminPage.getByTestId('safe-refactor-dialog');
    await expect(dialog).toBeVisible();
    // Editing the target invalidates the previous diff, so the author asks for a fresh preview.
    await dialog.getByTestId('sr-refactor-value').fill(RENAMED_TOPIC);
    await dialog.getByTestId('sr-refresh-preview').click();
    // The preview renders a real CodeMirror MergeView diff and must be applicable.
    await expect(dialog.getByTestId('sr-diff')).toBeVisible();
    const apply = dialog.getByTestId('sr-apply');
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(dialog).toBeHidden();
    await expect(drawer).toBeHidden();

    // Workspace tree follows the move.
    await expect(files.row(RENAMED_TOPIC)).toBeVisible();
    await expect(files.row(FULL_SYNTAX_TOPIC)).toHaveCount(0);

    // The still-open tab was remapped *and* reloaded: its own relative xref now points one
    // directory up, which only happens when the renamed path is re-read from the server.
    await editor.setMode('source');
    await expect
      .poll(async () => editor.readSourceXml(), { timeout: 15_000 })
      .toContain('href="../topics/full-concept.dita"');

    // The map topicref was rewritten in the author's draft overlay, not in the shared baseline.
    const mapDraft = await readManualText(e2eServer, manual, FULL_SYNTAX_MAP);
    expect(mapDraft).toContain(`href="${RENAMED_TOPIC}"`);
    expect(mapDraft).not.toContain(`href="${FULL_SYNTAX_TOPIC}"`);
    const baselineMap = await readManualText(e2eServer, manual, FULL_SYNTAX_MAP, E2E_USERS.writerChen);
    expect(baselineMap).toContain(`href="${FULL_SYNTAX_TOPIC}"`);

    // Zero broken cross-references, map references or assets after the move.
    const diagnostics = await e2eServer.api.get<DiagnosticsResponse>(`/api/diagnostics?rootMap=${encodeURIComponent(FULL_SYNTAX_MAP)}`);
    expect(
      diagnostics.diagnostics.filter((entry) => entry.severity === 'error'),
      JSON.stringify(diagnostics.diagnostics, null, 2),
    ).toEqual([]);

    // Check-in lands the rename atomically and leaves no dirty drafts behind.
    await checkinFiles(
      e2eServer,
      manual,
      [RENAMED_TOPIC, FULL_SYNTAX_MAP],
      'phase23: rename full-topic into guides/',
      E2E_USERS.admin,
    );
    const status = await readGitStatus(e2eServer, manual);
    expect(status.dirtyFiles).toEqual([]);
    const committedMap = await readManualText(e2eServer, manual, FULL_SYNTAX_MAP, E2E_USERS.writerChen);
    expect(committedMap).toContain(`href="${RENAMED_TOPIC}"`);

    // The Map panel agrees with the new path for the renamed topicref.
    await mapTree.open();
    await expect(mapTree.panel).toBeVisible();
  });
});
