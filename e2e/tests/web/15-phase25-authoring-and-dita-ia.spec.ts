/**
 * Phase 25 · Stage 5 — authoring & DITA information architecture, end to end.
 *
 * Four user journeys run against the real API + SQLite + Phase 13 Draft Overlay, and every one of
 * them asserts on the *serialized XML* (not just on what a component happens to render):
 *
 *  1. `troubleshooting` / `glossentry` specializations: create both through the real dialog, prove
 *     the `<TopicGuideChip>` reports the specialized type (never the generic `topic`), open the
 *     authoring guide and read its structure tokens, then hover a keyref-backed `<term>` /
 *     `<abbreviated-form>` with a real pointer and open the glossary entry from the card.
 *  2. Smart Paste: one clipboard payload with a Word-style list, a merged-cell HTML table and an
 *     embedded `data:` PNG becomes CALS + a draft image, the shared `workDir` stays clean, the
 *     "switch to plain text" action is undoable, and Track Changes coordinates with both paths.
 *  3. Bookmap: `NewMapDialog` bookmap creation, `<BookmapMetadataCard>` editing that lands in an
 *     exact `<booktitle>` / `<bookmeta>` block, and a bookmap-legal tree context menu that inserts
 *     `<chapter>` before `<backmatter>`.
 *  4. `.ditaval` + `<reltable>`: create a filter through `NewDitavalDialog`, add `exclude` / `flag`
 *     rules, activate it as the in-place preview (no reload) and see the excluded paragraph dimmed,
 *     keep `<!DOCTYPE val …>` in source mode, then build a classic 3-column relationship table and
 *     confirm the reference graph indexes the new links.
 *
 * Docs and selectors: `docs/plans/phase25-authoring-and-dita-ia.md` §5.2.
 */
import { expect, test } from '../../fixtures/multi-user-fixture';
import type { Page } from '@playwright/test';
import type { E2eServer } from '../../fixtures/server-fixture';
import type { FixtureFile, ManualView } from '../../fixtures/manuals';
import {
  createManual,
  listWorkspacePaths,
  readGitStatus,
  readManualText,
  uniqueName,
} from '../../fixtures/manuals';
import { EditorPage } from '../../pages/editor.page';
import { FilesPage } from '../../pages/files.page';
import { MapTreePage } from '../../pages/map-tree.page';

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

/** Root map of the authoring manual: it binds the glossary key and mounts the reference topic. */
const ROOT_MAP = 'product.ditamap';
/** Concept that uses `<term keyref>` / `<abbreviated-form keyref>` and carries filtered content. */
const VOCAB_TOPIC = 'concepts/vocabulary.dita';
/** Glossary key target; the `glossentry` topic is created through the UI at exactly this path. */
const GLOSSARY_TOPIC = 'glossary/mttr.dita';
/** Trial manual for Smart Paste. */
const PASTE_TOPIC = 'topics/paste-lab.dita';

const ROOT_MAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="product" xml:lang="en-US">
  <title>Platform reliability handbook</title>
  <keydef keys="term_mttr" href="${GLOSSARY_TOPIC}"/>
  <topicref href="${VOCAB_TOPIC}" type="concept"/>
</map>
`;

const VOCAB_TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="vocabulary" xml:lang="en-US">
  <title>Reliability vocabulary</title>
  <conbody>
    <p audience="internal">Internal rollout note: this paragraph is filtered out of customer builds.</p>
    <p>The service reports <term keyref="term_mttr">mean time to repair</term> as <abbreviated-form keyref="term_mttr"/> on the on-call dashboard.</p>
  </conbody>
</concept>
`;

const PASTE_TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="paste_lab" xml:lang="en-US">
  <title>Escalation paste lab</title>
  <conbody>
    <p>Paste the escalation checklist from the incident channel below.</p>
    <ul>
      <li>placeholder</li>
    </ul>
  </conbody>
</concept>
`;

async function createManualWith(
  server: E2eServer,
  name: string,
  files: FixtureFile[],
): Promise<ManualView> {
  return createManual(server, { name: uniqueName(name), files, initGit: true });
}

async function createAuthoringManual(server: E2eServer, name: string): Promise<ManualView> {
  return createManualWith(server, name, [
    { path: ROOT_MAP, content: ROOT_MAP_XML },
    { path: VOCAB_TOPIC, content: VOCAB_TOPIC_XML },
  ]);
}

async function createPasteManual(server: E2eServer, name: string): Promise<ManualView> {
  return createManualWith(server, name, [
    {
      path: 'product.ditamap',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="paste" xml:lang="en-US">
  <title>Paste manual</title>
  <topicref href="${PASTE_TOPIC}" type="concept"/>
</map>
`,
    },
    { path: PASTE_TOPIC, content: PASTE_TOPIC_XML },
  ]);
}

/** Resolves a workspace path from its suffix (the dialog derives the file name from the id). */
async function findPathBySuffix(
  server: E2eServer,
  manual: ManualView,
  suffix: string,
): Promise<string> {
  let found = '';
  await expect
    .poll(
      async () => {
        const match = (await listWorkspacePaths(server, manual)).find((path) =>
          path.endsWith(suffix),
        );
        found = match ?? '';
        return found;
      },
      { message: `no workspace file ending with ${suffix}`, timeout: 15_000 },
    )
    .not.toBe('');
  return found;
}

/**
 * Reads a file that a UI action has just created or saved.
 *
 * The store actions behind the dialogs fire without blocking the dialog, so the create request can
 * still be in flight when the dialog closes. Polling keeps the assertion about the XML instead of
 * about request scheduling.
 */
async function readFileEventually(
  server: E2eServer,
  manual: ManualView,
  path: string,
): Promise<string> {
  let text = '';
  await expect
    .poll(
      async () => {
        try {
          text = await readManualText(server, manual, path);
          return text.length > 0;
        } catch {
          return false;
        }
      },
      { message: `workspace file ${path} never became readable`, timeout: 20_000 },
    )
    .toBe(true);
  return text;
}

/** A valid 1×1 transparent PNG, used as the clipboard's embedded image. */
const PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** Word-style clipboard payload: list + merged-cell table + embedded image. */
const PASTE_HTML = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
<p class="MsoNormal">Escalation checklist</p>
<ol>
  <li class="MsoListParagraph">Confirm the alert fired in production.</li>
  <li class="MsoListParagraph">Page the on-call engineer.</li>
</ol>
<table border="1" cellspacing="0">
  <tr><th>Stage</th><th>Owner</th><th>Notes</th></tr>
  <tr><td colspan="2">On-call rotation</td><td rowspan="2">Escalate after 15 minutes</td></tr>
  <tr><td>Service team</td><td>Platform team</td></tr>
</table>
<p class="MsoNormal">Topology snapshot: <img src="${PNG_DATA_URI}" alt="topology" width="16" height="16"/></p>
</body></html>`;

/** Heading + paragraph + ordered list + 3-column GFM table, with no embedded image. */
const PASTE_PROMOTE_HTML = [
  '<h2>Escalation flow</h2>',
  '<p>When a P1 alert fires, work through the following steps.</p>',
  '<ol><li>Confirm the alert has persisted for <strong>3 minutes</strong>.</li>',
  '<li>Page the on-call engineer and run <code>kubectl get pods -n prod</code>.</li></ol>',
  '<table><thead><tr><th>Stage</th><th>Owner</th><th>Response time</th></tr></thead>',
  '<tbody><tr><td>Detect</td><td>On-call engineer</td><td>5 minutes</td></tr>',
  '<tr><td>Respond</td><td>Duty engineer</td><td>15 minutes</td></tr>',
  '<tr><td>Review</td><td>Tech lead</td><td>3 business days</td></tr></tbody></table>',
].join('');

/** The clipboard's `text/plain` twin of {@link PASTE_PROMOTE_HTML} (Markdown form). */
const PASTE_PROMOTE_TEXT = [
  '## Escalation flow',
  '',
  'When a P1 alert fires, work through the following steps.',
  '',
  '1. Confirm the alert has persisted for **3 minutes**.',
  '2. Page the on-call engineer and run `kubectl get pods -n prod`.',
  '',
  '| Stage | Owner | Response time |',
  '| --- | --- | --- |',
  '| Detect | On-call engineer | 5 minutes |',
  '| Respond | Duty engineer | 15 minutes |',
  '| Review | Tech lead | 3 business days |',
].join('\n');

const PASTE_TEXT = [
  'Escalation checklist',
  'Confirm the alert fired in production.',
  'Page the on-call engineer.',
  'Stage\tOwner\tNotes',
  'On-call rotation\t\tEscalate after 15 minutes',
  'Service team\tPlatform team',
].join('\n');

/** Dispatches a real `paste` ClipboardEvent at the ProseMirror DOM (what a browser fires). */
async function dispatchClipboardPaste(
  editor: EditorPage,
  payload: { html?: string; text: string },
): Promise<void> {
  await editor.visualEditor.evaluate(
    (element, data) => {
      const transfer = new DataTransfer();
      if (data.html !== undefined) transfer.setData('text/html', data.html);
      transfer.setData('text/plain', data.text);
      element.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: transfer,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    payload,
  );
}

/**
 * Map, bookmap and `.ditaval` tabs render their own visual surface instead of a ProseMirror body,
 * so `EditorPage.setMode()` (which waits for `.ProseMirror`) cannot be used for them.
 */
async function activateMode(editor: EditorPage, mode: 'visual' | 'source'): Promise<void> {
  await editor.modeButton(mode).click();
  await expect(editor.modeButton(mode)).toHaveAttribute('data-active', 'true');
}

/**
 * `EditorPage.readSourceXml()` reads the rendered `.cm-line` elements, and CodeMirror only renders
 * the lines inside its viewport — so a document that grew past one screen silently loses its tail.
 * Scroll to the top and to the bottom and concatenate both windows.
 */
async function readWholeSourceXml(editor: EditorPage): Promise<string> {
  const scrollTo = async (edge: 'top' | 'bottom'): Promise<void> => {
    await editor.sourceEditor.evaluate(
      (element, target) => {
        // `EditorPage.sourceEditor` is `.cm-content`, which sits inside the virtualized scroller.
        const scroller = element.closest('.cm-scroller') ?? element;
        scroller.scrollTop = target === 'top' ? 0 : scroller.scrollHeight;
      },
      edge,
    );
    // CodeMirror re-measures the viewport on the next frame, then re-renders the visible lines.
    await editor.sourceEditor.page().waitForTimeout(120);
  };

  await scrollTo('top');
  const head = await editor.readSourceXml();
  await scrollTo('bottom');
  const tail = await editor.readSourceXml();
  return head === tail ? head : `${head}\n${tail}`;
}

/** The bullet the Smart Paste journey pastes into: a `<li>` accepts blocks, a `<p>` does not. */
function pasteBullet(editor: EditorPage) {
  return editor.visualEditor.locator('li', { hasText: 'placeholder' }).first();
}

// ---------------------------------------------------------------------------
// Stage 1 — troubleshooting / glossentry & the glossary hover card
// ---------------------------------------------------------------------------

test.describe('Phase 25 Stage 1 · troubleshooting, glossentry and the glossary hover card', () => {
  test('authors both specializations, reports the right guide chip and opens the glossary from a hover', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createAuthoringManual(e2eServer, 'phase25-stage1');
    const editor = new EditorPage(adminPage);
    const files = new FilesPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: VOCAB_TOPIC });
    await files.open();

    // 1) Both Phase 25 topic types come out of the real New-topic dialog ------------------
    await files.newTopic('Troubleshooting', {
      title: 'On-call runbook for latency alerts',
      id: 'latency_runbook',
      dir: 'troubleshooting',
    });
    const troubleshootingPath = await findPathBySuffix(
      e2eServer,
      manual,
      'troubleshooting/latency-runbook.dita',
    );
    await expect(editor.visualEditor).toBeVisible();
    const troubleshootingXml = await readFileEventually(e2eServer, manual, troubleshootingPath);
    expect(troubleshootingXml).toMatch(
      /<!DOCTYPE troubleshooting PUBLIC "-\/\/OASIS\/\/DTD DITA Troubleshooting\/\/EN" "troubleshooting\.dtd">/,
    );
    expect(troubleshootingXml).toContain('<troublebody>');
    expect(troubleshootingXml).toContain('<troubleSolution>');

    // 2) The bottom chip reports the specialization, not the generic `topic` -------------
    const chip = adminPage.locator('div[data-topic-guide-type]').first();
    await expect(chip).toHaveAttribute('data-topic-guide-type', 'troubleshooting');
    await expect(chip).toContainText('Troubleshooting');
    await expect(adminPage.locator('div[data-topic-guide-type="topic"]')).toHaveCount(0);

    // 3) The authoring guide popover teaches the specialized structure --------------------
    await chip.locator('button[aria-expanded]').first().click();
    await expect(chip.locator('button[aria-expanded]').first()).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    const guidePanel = adminPage.locator('section[data-topic-guide-type="troubleshooting"]');
    await expect(guidePanel).toBeVisible();
    await expect(guidePanel).toContainText('<troublebody>');
    await expect(guidePanel).toContainText('<troubleSolution>');
    await expect(guidePanel).toContainText('<remedy>');
    await adminPage.keyboard.press('Escape');

    // 4) Create the glossary entry the root-map keydef already points at ------------------
    await files.open();
    await files.newTopic('Glossary entry', {
      title: 'Mean time to repair',
      id: 'mttr',
      dir: 'glossary',
    });
    const glossaryXml = await readFileEventually(e2eServer, manual, GLOSSARY_TOPIC);
    expect(glossaryXml).toMatch(
      /<!DOCTYPE glossentry PUBLIC "-\/\/OASIS\/\/DTD DITA Glossary Entry\/\/EN" "glossentry\.dtd">/,
    );
    expect(glossaryXml).toContain('<glossterm>Mean time to repair</glossterm>');
    const definitionExcerpt = /<glossdef>[\s\S]*?<p>([^<]+)<\/p>/.exec(glossaryXml)?.[1]?.trim();
    expect(definitionExcerpt).toBeTruthy();

    // The glossary tab shows the specialized chip too (view-mode invariance of the guide).
    const glossaryChip = adminPage.locator('div[data-topic-guide-type]').first();
    await expect(glossaryChip).toHaveAttribute('data-topic-guide-type', 'glossentry');
    await expect(glossaryChip).toContainText('Glossary entry');

    // 5) Hover a keyref-backed inline element on a freshly loaded topic -------------------
    await editor.open(manual.id, { branch: manual.currentBranch, topic: VOCAB_TOPIC });
    const termNode = adminPage.locator('.dita-nv-inline-ref.dita-nv-term').first();
    const abbrevNode = adminPage.locator('.dita-nv-abbreviated-form').first();
    await expect(termNode).toBeVisible();
    await expect(abbrevNode).toBeVisible();

    const card = adminPage.getByTestId('glossary-hover-card');
    await expect(card).toBeHidden();

    await termNode.hover();
    await expect(card).toBeVisible();
    await expect(card.getByTestId('glossary-hover-term')).toHaveText('Mean time to repair');
    await expect(card).toContainText(definitionExcerpt!);

    // 6) The card must sit inside the viewport and next to its anchor (no offset bug) ----
    const anchorBox = await termNode.boundingBox();
    const cardBox = await card.boundingBox();
    const viewport = adminPage.viewportSize();
    expect(anchorBox).not.toBeNull();
    expect(cardBox).not.toBeNull();
    expect(viewport).not.toBeNull();
    const anchor = anchorBox!;
    const box = cardBox!;
    const size = viewport!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    // Horizontally centred on the anchor: a viewport/scroll offset shows up as a large delta.
    expect(Math.abs(box.x + box.width / 2 - (anchor.x + anchor.width / 2))).toBeLessThan(180);
    // Vertically adjacent: flipped above or placed below with the documented 8px gap.
    const verticalGap =
      box.y >= anchor.y ? box.y - (anchor.y + anchor.height) : anchor.y - (box.y + box.height);
    expect(verticalGap).toBeGreaterThanOrEqual(0);
    expect(verticalGap).toBeLessThanOrEqual(24);

    // 7) The `<abbreviated-form>` keyref resolves through the same card ------------------
    await abbrevNode.hover();
    await expect(card).toBeVisible();
    await expect(card.getByTestId('glossary-hover-term')).toHaveText('Mean time to repair');

    // 8) Opening the entry lands on the glossary topic in Visual mode -------------------
    await card.getByTestId('glossary-hover-open').click();
    await expect(card).toBeHidden();
    expect(await editor.activeMode()).toBe('visual');
    await expect(adminPage.locator('div[data-topic-guide-type]').first()).toHaveAttribute(
      'data-topic-guide-type',
      'glossentry',
    );
    await expect(editor.visualEditor).toContainText('Mean time to repair');
    // The source topic stays open next to it: opening the entry added a tab instead of reloading.
    const tabStrip = adminPage.locator('[aria-label="Open document tabs"]');
    await expect(tabStrip.getByRole('button', { name: /mttr\.dita/ }).first()).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(tabStrip.getByRole('button', { name: /vocabulary\.dita/ }).first()).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Stage 2 — Smart Paste, CALS, draft image, plain-text switch, undo, Track Changes
// ---------------------------------------------------------------------------

test.describe('Phase 25 Stage 2 · Smart Paste', () => {
  test('converts a rich clipboard payload into CALS + a draft image without dirtying the shared worktree', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createPasteManual(e2eServer, 'phase25-stage2');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: PASTE_TOPIC });
    await editor.checkout();
    // A `<li>` can host blocks, so selecting the bullet's word gives the paste a block-level
    // insertion point — exactly where an author drops a table copied out of Word.
    const bullet = pasteBullet(editor);
    await bullet.getByText('placeholder').dblclick();
    await dispatchClipboardPaste(editor, { html: PASTE_HTML, text: PASTE_TEXT });

    // 1) A CALS table and a real (uploaded) image render inside the visual canvas --------
    const calsTable = adminPage.locator('.dita-nv-cals-table').first();
    await expect(calsTable).toBeVisible();
    await expect(calsTable.locator('[data-dita-tag="colspec"]').first()).toBeAttached();

    // The image sits inside the pasted paragraph, so it renders as the inline variant.
    const preview = adminPage.locator('.dita-nv-image-inline img.dita-nv-image-inline-img').first();
    await expect(preview).toBeVisible();
    await expect
      .poll(async () => preview.evaluate((element) => (element as HTMLImageElement).naturalWidth), {
        message: 'the pasted draft image never decoded',
        timeout: 15_000,
      })
      .toBeGreaterThan(0);

    // 2) The toast offers the plain-text escape hatch ------------------------------------
    const toast = adminPage.getByTestId('smart-paste-toast');
    await expect(toast).toBeVisible();
    const plainButton = adminPage.getByTestId('smart-paste-plain-btn');
    await expect(plainButton).toBeVisible();

    // 3) "Switch to plain text" keeps the clipboard's words, not its structure ----------
    // Clicked immediately: the toast auto-dismisses after 6 s and is torn down on a mode switch.
    await plainButton.click();
    await expect(adminPage.locator('.dita-nv-cals-table')).toHaveCount(0);
    await expect(adminPage.locator('.dita-nv-image-inline')).toHaveCount(0);
    await expect(editor.visualEditor).toContainText('Page the on-call engineer.');
    await expect(editor.visualEditor).toContainText('Escalation checklist');

    // 4) The switch is its own undo step: Cmd/Ctrl+Z brings the converted block back -----
    await editor.visualEditor.locator('p').first().click();
    await adminPage.keyboard.press('ControlOrMeta+z');
    await expect(adminPage.locator('.dita-nv-cals-table')).toHaveCount(1);
    await expect(adminPage.locator('.dita-nv-image-inline')).toHaveCount(1);

    // 5) Phase 13: the binary stays a draft asset, the shared worktree stays clean ------
    // `isClean` is false by design here: the author owns drafts. What must stay empty is the
    // *shared* worktree — an uploaded clipboard image never becomes an untracked Git file.
    const status = await readGitStatus(e2eServer, manual);
    expect(status.externalDirtyCount).toBe(0);
    expect(status.externalDirtyFiles).toHaveLength(0);

    const paths = await listWorkspacePaths(e2eServer, manual);
    const uploadedImage = paths.find((path) => /smart-paste-1\.(png|jpe?g|gif|svg)$/.test(path));
    expect(uploadedImage).toBeTruthy();
    const draftPaths = status.dirtyFiles.map((file) => file.path);
    expect(draftPaths).toContain(uploadedImage);
    expect(
      draftPaths.every((path) => /\.(png|jpe?g|gif|svg|dita|ditamap|ditaval)$/.test(path)),
    ).toBe(true);

    // Another user never sees the uploader's draft asset in their draft list.
    const otherUserStatus = await readGitStatus(e2eServer, manual, 'u-viewer-zhou');
    expect(JSON.stringify(otherUserStatus.dirtyFiles)).not.toContain('smart-paste-1');

    // 6) The serialized XML really is CALS with spans + an uploaded href -----------------
    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    expect(pastedXml).toContain('<table>');
    expect(pastedXml).toContain('<tgroup cols="3">');
    expect(pastedXml).toContain('<colspec colnum="1" colname="c1"/>');
    expect(pastedXml).toMatch(/namest="c1" nameend="c2"/);
    expect(pastedXml).toContain('morerows="1"');
    expect(pastedXml).toContain('<ol>');
    expect(pastedXml).toContain('Page the on-call engineer.');
    expect(pastedXml).not.toContain('data:image/png');
    expect(pastedXml).toMatch(
      /<image href="[^"]*smart-paste-1\.png"><alt>topology<\/alt><\/image>/,
    );
    expect(pastedXml).not.toContain('placeholder');
    await editor.setMode('visual');
    await expect(calsTable).toBeVisible();

    // 7) Track Changes: plain typing is tracked, a structural paste bypasses with a notice
    const trackToggle = adminPage.getByTestId('track-changes-toggle');
    await trackToggle.click();
    await expect(trackToggle).toHaveAttribute('aria-pressed', 'true');
    await editor.focusFirstBodyParagraph();
    await adminPage.keyboard.press('End');
    await editor.typeText(' Tracked sentence.');

    await editor.setMode('source');
    const trackedXml = await editor.readSourceXml();
    expect(trackedXml).toContain('<?oxy_insert_start');
    expect(trackedXml).toContain('Tracked sentence.');
    await editor.setMode('visual');

    // Rich HTML never reaches the review plugin: it is announced as a bypass instead.
    await editor.focusFirstBodyParagraph();
    await dispatchClipboardPaste(editor, { html: PASTE_HTML, text: PASTE_TEXT });
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();

    await adminPage.getByTestId('inspector-tab-review').click();
    await expect(adminPage.getByTestId('review-structural-notice')).toBeVisible();
    await expect(adminPage.getByTestId('review-structural-notice')).toContainText(/revision marks/i);

    // The earlier tracked markup and the document itself survive the structural paste.
    await editor.setMode('source');
    const afterStructural = await readWholeSourceXml(editor);
    expect(afterStructural).toContain('<?oxy_insert_start');
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
    expect(afterStructural).toContain('</conbody>');
  });

  // Regression for the reported defect: a caret inside a normal `<p>` (the default caret position)
  // used to force `mode = 'inline'`, flattening the heading, list and table into one paragraph.
  test('promotes a clipboard payload pasted inside a <p> into real blocks', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createPasteManual(e2eServer, 'phase25-stage2-p');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: PASTE_TOPIC });
    await editor.checkout();

    // Clicking into the middle of the paragraph is the everyday case: the caret sits inside `<p>`,
    // so the blocks must be spliced around the paragraph's text in one atomic transaction.
    const target = editor.visualEditor
      .locator('p', { hasText: 'Paste the escalation checklist' })
      .first();
    await expect(target).toBeVisible();
    await target.click();

    await dispatchClipboardPaste(editor, {
      html: PASTE_PROMOTE_HTML,
      text: PASTE_PROMOTE_TEXT,
    });

    // 1) Real blocks render in the visual canvas (never one flattened paragraph) --------------
    const calsTable = adminPage.locator('.dita-nv-cals-table').first();
    await expect(calsTable).toBeVisible();
    await expect(calsTable.locator('[data-dita-tag="colspec"]')).toHaveCount(3);
    await expect(editor.visualEditor.locator('ol li')).toContainText([
      'Confirm the alert has persisted for',
      'Page the on-call engineer and run',
    ]);
    await expect(editor.visualEditor.locator('ol li').first()).toContainText('3 minutes');
    // The heading becomes a `<section><title>` (or a bold paragraph), never inline text.
    await expect(editor.visualEditor).toContainText('Escalation flow');
    // The old bug joined everything with `·` separators inside a single `<p>`.
    await expect(editor.visualEditor).not.toContainText('·');

    // 2) The toast still offers the plain-text escape hatch -------------------------------
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();
    await expect(adminPage.getByTestId('smart-paste-plain-btn')).toBeVisible();

    // 3) The serialized XML carries real CALS + `<ol>` ------------------------------------
    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    expect(pastedXml).toContain('<table>');
    expect(pastedXml).toContain('<tgroup cols="3">');
    expect(pastedXml).toContain('<colspec colnum="1" colname="c1"/>');
    expect(pastedXml).toContain('<thead>');
    expect(pastedXml).toContain('<tbody>');
    expect(pastedXml).toContain('<ol>');
    expect(pastedXml).toMatch(/<b>3 minutes<\/b>/);
    expect(pastedXml).toMatch(/<codeph>kubectl get pods -n prod<\/codeph>/);
    expect(pastedXml).not.toContain('·');
    // No block element may end up nested inside the paragraph's inline run.
    expect(pastedXml).not.toMatch(/<p>[^<]*<(ol|table|section)>/);
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
    await editor.setMode('visual');
    await expect(calsTable).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Stage 3 — Bookmap first-class support
// ---------------------------------------------------------------------------

test.describe('Phase 25 Stage 3 · bookmap metadata and guided structure', () => {
  test('creates a bookmap, edits its metadata into exact XML and inserts a chapter in OASIS order', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createAuthoringManual(e2eServer, 'phase25-stage3');
    const editor = new EditorPage(adminPage);
    const files = new FilesPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: VOCAB_TOPIC });
    await files.open();
    await files.newMap({
      kind: 'bookmap',
      title: 'Runtime Operations',
      subtitle: 'Field handbook',
      file: 'runtime-book.ditamap',
      id: 'runtime_book',
      dir: 'books',
    });

    const bookmapPath = await findPathBySuffix(e2eServer, manual, 'books/runtime-book.ditamap');
    // New maps open in Source mode; the bookmap overview lives in Visual mode.
    await activateMode(editor, 'visual');
    await expect(adminPage.getByTestId('map-overview-tab-overview')).toBeVisible();
    const card = adminPage.getByTestId('bookmap-metadata-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('bookmap-readonly-hint')).toHaveCount(0);
    await expect(card.getByTestId('bookmap-field-mainbooktitle')).toHaveValue('Runtime Operations');

    for (const [field, value] of [
      ['booktitlealt', 'Field handbook, third edition'],
      ['edition', '3rd'],
      ['author', 'Lin Wei'],
    ] as const) {
      const input = card.getByTestId(`bookmap-field-${field}`);
      await input.fill(value);
      await input.press('Enter');
      await expect(input).toHaveValue(value);
    }

    // The exact `<booktitle>` / `<bookmeta>` block, still under the Bookmap DOCTYPE.
    await editor.setMode('source');
    const sourceXml = await editor.readSourceXml();
    expect(sourceXml).toContain(
      '<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">',
    );
    expect(sourceXml).toContain('<mainbooktitle>Runtime Operations</mainbooktitle>');
    expect(sourceXml).toContain('<booktitlealt>Field handbook, third edition</booktitlealt>');
    expect(sourceXml).toContain('<edition>3rd</edition>');
    expect(sourceXml).toContain('<author>Lin Wei</author>');
    expect(sourceXml).toMatch(/<booktitle>[\s\S]*?<booktitlealt>[^<]+<\/booktitlealt>[\s\S]*?<\/booktitle>/);
    expect(sourceXml).toMatch(/<bookmeta>[\s\S]*?<edition>3rd<\/edition>[\s\S]*?<\/bookmeta>/);
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);

    await editor.saveAllDrafts();
    await expect
      .poll(async () => readManualText(e2eServer, manual, bookmapPath), { timeout: 15_000 })
      .toContain('<edition>3rd</edition>');

    // Guided structure: the group menu only offers Bookmap-legal children.
    await activateMode(editor, 'visual');
    const mapTree = new MapTreePage(adminPage);
    await mapTree.open();
    await mapTree.openGroupMenu();
    for (const tag of ['chapter', 'appendix', 'frontmatter', 'backmatter']) {
      await expect(adminPage.getByTestId(`map-root-add-${tag}`)).toBeVisible();
    }
    // A plain-map-only container must never be offered inside a <bookmap>.
    await expect(adminPage.getByTestId('map-root-add-topichead')).toHaveCount(0);
    await adminPage.getByTestId('map-root-add-chapter').click();

    await editor.saveAllDrafts();
    let insertedXml = '';
    await expect
      .poll(
        async () => {
          insertedXml = await readManualText(e2eServer, manual, bookmapPath);
          return (insertedXml.match(/<chapter\b/g) ?? []).length;
        },
        { message: 'the new <chapter> never reached the map file', timeout: 15_000 },
      )
      .toBe(2);
    // OASIS order: the generated `<chapter>` sits before `<backmatter>`.
    expect(insertedXml.indexOf('<chapter')).toBeLessThan(insertedXml.indexOf('<backmatter>'));
    expect(insertedXml.trimEnd().endsWith('</bookmap>')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Stage 4 — `.ditaval` dual-mode editor + `<reltable>` matrix
// ---------------------------------------------------------------------------

test.describe('Phase 25 Stage 4 · ditaval filtering and the relationship table', () => {
  test('activates a ditaval filter in place and builds a reltable the reference graph indexes', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createAuthoringManual(e2eServer, 'phase25-stage4');
    const editor = new EditorPage(adminPage);
    const files = new FilesPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: VOCAB_TOPIC });
    await files.open();
    await files.newDitaval({
      fileName: 'customer-release.ditaval',
      dir: 'ditaval',
      description: 'Customer-facing build filter',
    });
    const ditavalPath = await findPathBySuffix(e2eServer, manual, 'ditaval/customer-release.ditaval');

    // The freshly created file is the caller's own draft, so the visual editor is editable.
    await expect(adminPage.getByTestId('ditaval-readonly-banner')).toHaveCount(0);

    // Two new rules: `exclude audience=internal` and `product=pro → flag`.
    const addRule = adminPage.getByTestId('ditaval-add-prop-rule');
    await addRule.click();
    await addRule.click();
    const attInputs = adminPage.getByTestId('ditaval-rule-att');
    const valInputs = adminPage.getByTestId('ditaval-rule-val');
    const actionSelects = adminPage.getByTestId('ditaval-rule-action');
    const total = await attInputs.count();
    expect(total).toBeGreaterThanOrEqual(4);
    await attInputs.nth(total - 2).fill('audience');
    await valInputs.nth(total - 2).fill('internal');
    await actionSelects.nth(total - 2).selectOption('exclude');
    await attInputs.nth(total - 1).fill('product');
    await valInputs.nth(total - 1).fill('pro');
    await actionSelects.nth(total - 1).selectOption('flag');

    // Source mode keeps the DOCTYPE and every rule.
    await activateMode(editor, 'source');
    const ditavalSource = await editor.readSourceXml();
    expect(ditavalSource).toContain('<!DOCTYPE val');
    // Attribute order is whatever the serializer preserved; assert each rule independently.
    expect(ditavalSource).toMatch(/<prop\b(?=[^>]*\batt="audience")(?=[^>]*\bval="internal")(?=[^>]*\baction="exclude")[^>]*\/>/);
    expect(ditavalSource).toMatch(/<prop\b(?=[^>]*\batt="product")(?=[^>]*\bval="pro")(?=[^>]*\baction="flag")[^>]*\/>/);

    // Back to the visual editor and make it the active in-place preview filter.
    await activateMode(editor, 'visual');
    await expect(adminPage.getByTestId('ditaval-set-active-preview')).toBeVisible();
    await adminPage.getByTestId('ditaval-set-active-preview').click();
    await expect(adminPage.getByTestId('ditaval-active-badge')).toBeVisible();

    // Switching to the topic tab is an in-place tab switch: no reload, the filter applies live.
    await files.open();
    await files.openFile(VOCAB_TOPIC);
    const dimmed = adminPage.locator('.dita-ditaval-excluded-dim');
    await expect(dimmed.first()).toBeVisible();
    await expect(dimmed.first()).toContainText('Internal rollout note');
    await expect(adminPage.locator('.dita-ditaval-excluded-hide')).toHaveCount(0);

    // The filter choice survives a save of the ditaval draft itself.
    await files.open();
    await files.openFile(ditavalPath);
    await activateMode(editor, 'visual');
    await editor.saveAllDrafts();
    const savedDitaval = await readFileEventually(e2eServer, manual, ditavalPath);
    expect(savedDitaval).toContain('<!DOCTYPE val');
    expect(savedDitaval).toMatch(
      /<prop\b(?=[^>]*\batt="audience")(?=[^>]*\bval="internal")(?=[^>]*\baction="exclude")[^>]*\/>/,
    );

    // Build a classic 3-column relationship table on the map.
    await files.open();
    await files.openFile(ROOT_MAP);
    // Map tabs remember their own mode; the overview + reltable panes live in Visual mode.
    await activateMode(editor, 'visual');
    await expect(adminPage.getByTestId('map-overview-tab-overview')).toBeVisible();

    // Structural map edits need the Phase 13 file lock, exactly like on-disk edits.
    const mapTree = new MapTreePage(adminPage);
    await mapTree.open();
    await mapTree.checkoutMap();
    await adminPage.getByTestId('map-overview-tab-reltable').click();
    await adminPage.getByTestId('reltable-create-classic').click();
    await expect(adminPage.getByTestId('reltable-col-type')).toHaveCount(3);

    await adminPage.getByTestId('reltable-cell-add').first().click();
    const picker = adminPage.getByTestId('reltable-cell-picker');
    await expect(picker).toBeVisible();
    const firstOption = picker.getByTestId('reltable-picker-option').first();
    await expect(firstOption).toBeVisible();
    await firstOption.click();
    await expect(adminPage.getByTestId('reltable-entry').first()).toBeVisible();

    await editor.saveAllDrafts();
    let mapXml = '';
    await expect
      .poll(
        async () => {
          mapXml = await readManualText(e2eServer, manual, ROOT_MAP);
          return /<reltable\b/.test(mapXml);
        },
        { message: 'the reltable never reached the map file', timeout: 15_000 },
      )
      .toBe(true);
    expect(mapXml).toContain('<relrow>');
    expect(mapXml).toContain('<relcell>');
    expect(mapXml).toContain(ROOT_MAP_XML_KEYDEF);
    expect(mapXml.indexOf('<reltable')).toBeLessThan(mapXml.indexOf('</map>'));

    // The Phase 23 reference graph indexes the reltable links.
    interface WhereUsedResult {
      entries?: { filePath?: string; sourcePath?: string; mapPath?: string }[];
      references?: { filePath?: string }[];
    }
    const whereUsed = await e2eServer.api.get<WhereUsedResult | WhereUsedResult['entries']>(
      `/api/semantics/where-used?kind=file&filePath=${encodeURIComponent(VOCAB_TOPIC)}&rootMap=${encodeURIComponent(ROOT_MAP)}`,
      { user: 'u-admin', manualId: manual.id, branch: manual.currentBranch },
    );
    expect(JSON.stringify(whereUsed)).toContain('product.ditamap');
  });
});

/** The keydef line the reltable edits must not disturb. */
const ROOT_MAP_XML_KEYDEF = '<keydef keys="term_mttr"';


// ---------------------------------------------------------------------------
// Stage 5 (Section 3.2) — pasting outside the tags & tag-pill shaped selections
// ---------------------------------------------------------------------------

/**
 * Topic whose `<conbody>` holds *two* nested `<section>` blocks and a trailing paragraph.
 * Isolating sections make the boundary between them a legal `GapCursor` position; paragraph
 * boundaries are legal too because `<p>` carries `createGapCursor` (it stays non-isolating so
 * Enter/Backspace still split and join paragraphs).
 */
const OUTSIDE_TOPIC = 'topics/outside-lab.dita';

const OUTSIDE_TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="outside_lab" xml:lang="en-US">
  <title>Paste outside the tags</title>
  <conbody>
    <section id="outer">
      <title>Nested section</title>
      <p>Inside the section.</p>
    </section>
    <section id="second">
      <title>Second section</title>
      <p>Second inside.</p>
    </section>
    <p>After the sections.</p>
  </conbody>
</concept>
`;

async function createOutsideManual(server: E2eServer, name: string): Promise<ManualView> {
  return createManualWith(server, name, [
    {
      path: 'product.ditamap',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="outside" xml:lang="en-US">
  <title>Outside manual</title>
  <topicref href="${OUTSIDE_TOPIC}" type="concept"/>
</map>
`,
    },
    { path: OUTSIDE_TOPIC, content: OUTSIDE_TOPIC_XML },
  ]);
}

/** Topic with two *adjacent* `<p>` siblings followed by a section: the `<p>` ↔ `<p>` divider. */
const PARAGRAPH_GAP_TOPIC = 'topics/paragraph-gaps.dita';

const PARAGRAPH_GAP_TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="paragraph_gaps" xml:lang="en-US">
  <title>Paragraph gaps</title>
  <conbody>
    <p>First paragraph.</p>
    <p>Second paragraph.</p>
    <section id="tail">
      <title>Tail</title>
      <p>Inside the tail section.</p>
    </section>
  </conbody>
</concept>
`;

async function createParagraphGapManual(server: E2eServer, name: string): Promise<ManualView> {
  return createManualWith(server, name, [
    {
      path: 'product.ditamap',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="paragraph-gaps" xml:lang="en-US">
  <title>Paragraph gap manual</title>
  <topicref href="${PARAGRAPH_GAP_TOPIC}" type="concept"/>
</map>
`,
    },
    { path: PARAGRAPH_GAP_TOPIC, content: PARAGRAPH_GAP_TOPIC_XML },
  ]);
}

/** ProseMirror's `GapCursor` render (only painted while the view has focus). */
function gapCursor(editor: EditorPage) {
  return editor.visualEditor.page().locator('.ProseMirror-gapcursor');
}

/**
 * Asserts a real `GapCursor` is active.
 *
 * The widget itself is a zero-size marker (the blinking blue bar is its `::after` pseudo element),
 * so Playwright's `toBeVisible()` cannot see it; count + computed `display` is the honest check.
 */
async function expectGapCursorVisible(editor: EditorPage): Promise<void> {
  const cursor = gapCursor(editor);
  await expect(cursor).toHaveCount(1);
  expect(
    await cursor.evaluate((el) => getComputedStyle(el).display),
  ).not.toBe('none');
}

/**
 * Mock the system clipboard the way Chromium exposes it to `navigator.clipboard`.
 *
 * The gap "Paste" button reads the clipboard itself (`navigator.clipboard.read()`), and a test
 * cannot grant the browser's *user* clipboard permission, so each case installs the exact shape
 * the production reader has to cope with: rich `ClipboardItem`s, a `readText()`-only fallback, or
 * a permission rejection.
 */
type GapClipboardMock =
  | { mode: 'read'; html?: string; plainText?: string }
  | { mode: 'readText'; plainText: string }
  | { mode: 'denied' };

async function mockGapClipboard(page: Page, mock: GapClipboardMock): Promise<void> {
  await page.evaluate((spec) => {
    type ClipboardItemLike = {
      types: string[];
      getType: (type: string) => Promise<Blob>;
    };

    const makeItem = (types: string[], blobs: Record<string, string>): ClipboardItemLike => ({
      types,
      getType: async (type) => {
        const value = blobs[type];
        if (value === undefined) throw new Error(`clipboard type ${type} is unavailable`);
        return new Blob([value], { type });
      },
    });

    let clipboard: Record<string, unknown>;
    if (spec.mode === 'denied') {
      const reject = async (): Promise<never> => {
        const error = new Error('The browser blocked clipboard read.');
        error.name = 'NotAllowedError';
        throw error;
      };
      clipboard = { read: reject, readText: reject };
    } else if (spec.mode === 'readText') {
      clipboard = { readText: async () => spec.plainText };
    } else {
      const types: string[] = [];
      const blobs: Record<string, string> = {};
      if (spec.html !== undefined) {
        types.push('text/html');
        blobs['text/html'] = spec.html;
      }
      if (spec.plainText !== undefined) {
        types.push('text/plain');
        blobs['text/plain'] = spec.plainText;
      }
      clipboard = {
        read: async () => [makeItem(types, blobs)],
        readText: async () => spec.plainText ?? '',
      };
    }

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  }, mock);
}

/** Every between-block `+` bar rendered inside the topic body. */
function conbodyGaps(page: Page) {
  return page.locator('.dita-block-inserter[data-container-tag="conbody"]');
}

test.describe('Phase 25 Stage 5 · pasting outside the tags and tag-shaped selections', () => {
  test('focuses the gap between blocks with a visible GapCursor and pastes a paragraph outside the tags', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createOutsideManual(e2eServer, 'phase25-outside-gap');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: OUTSIDE_TOPIC });
    await editor.checkout();

    // Clicking the divider row (not the `+` button or a chip) must place a real `GapCursor`:
    // the caret then sits *between* the two sections, outside both of their tags. The divider's
    // centre is the `+` bar, so the click is offset onto the line itself.
    const gap = adminPage
      .locator('.dita-block-inserter[data-container-tag="conbody"]')
      .nth(1);
    await expect(gap).toBeVisible();
    await gap.click({ position: { x: 24, y: 8 } });

    await expectGapCursorVisible(editor);
    // The active gap is decorated so "inside vs outside" is unmistakable.
    await expect(adminPage.locator('.dita-gap-cursor-adjacent').first()).toBeVisible();

    await dispatchClipboardPaste(editor, { text: 'Pasted outside the paragraph tags.' });
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();
    await expect(editor.visualEditor).toContainText('Pasted outside the paragraph tags.');

    // Post-paste selection: typing continues inside the newly pasted paragraph, not the old one.
    await editor.typeText(' Tail typed.');
    await expect(editor.visualEditor).toContainText('Pasted outside the paragraph tags. Tail typed.');

    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    // A real `<p>` sibling between the two sections — not loose text inside `<conbody>`.
    expect(pastedXml).toMatch(
      /<\/section>\s*<p>Pasted outside the paragraph tags\. Tail typed\.<\/p>\s*<section id="second">/,
    );
    // A bare `xml_text_block` would serialize as loose text directly under `<conbody>`.
    expect(pastedXml).not.toMatch(/<conbody>\s*[^\s<][^\n<]*Pasted outside/);
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
    await editor.setMode('visual');
  });

  test('closing tag pill puts the caret outside after the section, and the paste lands there', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createOutsideManual(e2eServer, 'phase25-outside-close');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: OUTSIDE_TOPIC });
    await editor.checkout();
    await editor.setTagDisplayMode('tags');

    // `[◂section]` is the escape hatch: the caret goes *after* the closing tag, not inside it.
    const closePill = adminPage.locator('[data-ox-dir="close"][data-ox-tag="section"]').first();
    await expect(closePill).toBeVisible();
    await closePill.click();

    await expectGapCursorVisible(editor);
    await dispatchClipboardPaste(editor, { text: 'Landed after the section.' });
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();

    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    const sectionEnd = pastedXml.indexOf('</section>');
    const inserted = pastedXml.indexOf('<p>Landed after the section.</p>');
    expect(sectionEnd).toBeGreaterThan(-1);
    expect(inserted).toBeGreaterThan(sectionEnd);
    expect(inserted).toBeLessThan(pastedXml.indexOf('<p>After the sections.</p>'));
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
    await editor.setMode('visual');
  });

  test('opening tag pill NodeSelects the block, and a second click enters its interior', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createOutsideManual(e2eServer, 'phase25-outside-open');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: OUTSIDE_TOPIC });
    await editor.checkout();
    await editor.setTagDisplayMode('tags');

    const openPill = adminPage.locator('[data-ox-dir="open"][data-ox-tag="section"]').first();
    await expect(openPill).toBeVisible();
    await openPill.click();

    // `[section▸]` selects the whole element (`NodeSelection`), painted with the crisp outline.
    const selected = adminPage.locator('.ProseMirror-selectednode').first();
    await expect(selected).toBeVisible();
    await expect(selected).toContainText('Inside the section.');

    // Clicking the same opening pill again enters the text so the author can keep writing. The
    // interior of a `<section>` starts at its `<title>`, so the text lands in front of it.
    await openPill.click();
    await expect(adminPage.locator('.ProseMirror-selectednode')).toHaveCount(0);
    await editor.typeText('Edited inside.');
    await expect(editor.visualEditor).toContainText('Edited inside.Nested section');
  });

  test('replaces a NodeSelected block with the pasted paragraph and keeps typing inside it', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createOutsideManual(e2eServer, 'phase25-outside-replace');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: OUTSIDE_TOPIC });
    await editor.checkout();
    await editor.setTagDisplayMode('tags');

    await adminPage.locator('[data-ox-dir="open"][data-ox-tag="section"]').first().click();
    await expect(adminPage.locator('.ProseMirror-selectednode').first()).toBeVisible();

    await dispatchClipboardPaste(editor, { text: 'Replaced by paste.' });
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();
    // Only the selected section is gone; the second `<section>` of the fixture still renders.
    await expect(adminPage.locator('[data-ox-dir="open"][data-ox-tag="section"]')).toHaveCount(1);

    // The pasted paragraph is the new selection target: typing lands inside it.
    await editor.typeText(' Still typing.');
    await expect(editor.visualEditor).toContainText('Replaced by paste. Still typing.');

    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    expect(pastedXml).not.toContain('<section id="outer">');
    expect(pastedXml).toContain('<section id="second">');
    expect(pastedXml).toContain('<p>Replaced by paste. Still typing.</p>');
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
  });

  test('clicking the divider between two <p> siblings puts a GapCursor on the line, not inside a tag', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createParagraphGapManual(e2eServer, 'phase25-p-divider-gap');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: PARAGRAPH_GAP_TOPIC });
    await editor.checkout();

    // `<p>` is non-isolating (Enter splits / Backspace joins it) but carries `createGapCursor`, so
    // the `<p>First</p>` ↔ `<p>Second</p>` boundary must accept a real `GapCursor`. Widget order in
    // `<conbody>`: 0 = before the first `<p>`, 1 = between the two `<p>`s, 2 = `<p>` ↔ `<section>`.
    const gapBetweenParagraphs = adminPage
      .locator('.dita-block-inserter[data-container-tag="conbody"]')
      .nth(1);
    await expect(gapBetweenParagraphs).toBeVisible();
    await gapBetweenParagraphs.click({ position: { x: 24, y: 8 } });

    // The old bug: `Selection.near()` jumped *inside* the next `<p>` (or the first one).
    await expectGapCursorVisible(editor);
    await expect(adminPage.locator('.dita-gap-cursor-adjacent').first()).toBeVisible();

    await dispatchClipboardPaste(editor, { text: 'Between the two paragraphs.' });
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();

    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    const first = pastedXml.indexOf('<p>First paragraph.</p>');
    const inserted = pastedXml.indexOf('<p>Between the two paragraphs.</p>');
    const second = pastedXml.indexOf('<p>Second paragraph.</p>');
    expect(first).toBeGreaterThan(-1);
    expect(inserted).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(inserted);
    // The paste must never merge into either paragraph.
    expect(pastedXml).not.toContain('<p>First paragraph.Between the two paragraphs.');
    expect(pastedXml).not.toContain('Between the two paragraphs.</p><p>Second paragraph.');
    expect(pastedXml).not.toMatch(/<conbody>\s*Between the two paragraphs/);
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
  });

  test('clicking the divider between a <p> and a <section> puts a GapCursor outside both tags', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createParagraphGapManual(e2eServer, 'phase25-p-section-divider-gap');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: PARAGRAPH_GAP_TOPIC });
    await editor.checkout();

    const gapBeforeSection = adminPage
      .locator('.dita-block-inserter[data-container-tag="conbody"]')
      .nth(2);
    await expect(gapBeforeSection).toBeVisible();
    await gapBeforeSection.click({ position: { x: 24, y: 8 } });

    await expectGapCursorVisible(editor);

    await dispatchClipboardPaste(editor, { text: 'Between paragraph and section.' });
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();

    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    const inserted = pastedXml.indexOf('<p>Between paragraph and section.</p>');
    expect(inserted).toBeGreaterThan(pastedXml.indexOf('<p>Second paragraph.</p>'));
    expect(inserted).toBeLessThan(pastedXml.indexOf('<section id="tail">'));
    expect(pastedXml).not.toContain('<section id="tail"><title>Tail</title><p>Between paragraph');
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
  });

  test('hovering a gap reveals the paste button beside "+" and the gapcursor never animates', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createParagraphGapManual(e2eServer, 'phase25-gap-paste-affordance');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: PARAGRAPH_GAP_TOPIC });
    await editor.checkout();

    // Park the pointer away from the divider so the resting (unhovered) state is truthful.
    await adminPage.mouse.move(2, 2);
    const gap = conbodyGaps(adminPage).nth(2);
    await expect(gap).toBeVisible();
    const bar = gap.locator('.dita-bi-bar').first();
    await expect.poll(() => bar.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');

    await gap.hover();
    const paste = gap.getByTestId('gap-paste-btn');
    await expect(paste).toBeVisible();
    await expect.poll(() => bar.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');

    // DOM order inside the bar: `[+] [粘贴] [+ <p>] …` — paste sits immediately right of `+`.
    const order = await bar.evaluate((el) =>
      Array.from(el.children).map((child) =>
        (child as HTMLElement).dataset.testid ?? (child as HTMLElement).className,
      ),
    );
    expect(order.indexOf('gap-paste-btn')).toBe(order.indexOf('dita-bi-plus') + 1);
    expect(await paste.evaluate((el) => el.getAttribute('data-container-tag'))).toBe('conbody');

    // Activating the gap keeps a structurally valid `GapCursor`, but paints nothing animated:
    // the old full-width blinking bar is gone (no animation, no `::after` rule).
    await gap.click({ position: { x: 24, y: 8 } });
    await expectGapCursorVisible(editor);
    const paint = await gapCursor(editor).evaluate((el) => {
      const self = getComputedStyle(el);
      const after = getComputedStyle(el, '::after');
      return {
        animationName: self.animationName,
        afterContent: after.content,
        afterHeight: after.height,
      };
    });
    expect(paint.animationName).toBe('none');
    // `::after` is either absent (`none`/`normal`) or a zero-height marker — never a drawn bar.
    expect(['none', 'normal'].includes(paint.afterContent) || paint.afterHeight === '0px').toBe(true);
  });

  test('the gap paste button inserts HTML, Markdown and plain text outside the neighbouring tags', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createParagraphGapManual(e2eServer, 'phase25-gap-paste-payloads');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: PARAGRAPH_GAP_TOPIC });
    await editor.checkout();

    // 1) Rich HTML clipboard item, pasted at the `<p>Second paragraph.</p>` ↔ `<section>` gap.
    await mockGapClipboard(adminPage, {
      mode: 'read',
      html: '<p>Clipboard HTML paragraph.</p>',
      plainText: 'Clipboard HTML paragraph.',
    });
    const betweenTags = conbodyGaps(adminPage).nth(2);
    await betweenTags.hover();
    await betweenTags.getByTestId('gap-paste-btn').click();
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();
    await expect(adminPage.getByTestId('gap-paste-hint')).toHaveCount(0);
    await expect(editor.visualEditor).toContainText('Clipboard HTML paragraph.');

    // 2) Markdown-only plain text (a `text/plain` ClipboardItem), pasted at the end of `<conbody>`.
    await mockGapClipboard(adminPage, {
      mode: 'read',
      plainText: '- Clipboard alpha\n- Clipboard beta',
    });
    const endGap = conbodyGaps(adminPage).last();
    await endGap.hover();
    await endGap.getByTestId('gap-paste-btn').click();
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();
    await expect(editor.visualEditor).toContainText('Clipboard alpha');

    // 3) `readText()`-only fallback (no `ClipboardItem` API), pasted at the new end of `<conbody>`.
    await mockGapClipboard(adminPage, {
      mode: 'readText',
      plainText: 'Plain clipboard sentence.',
    });
    const endGapAfterList = conbodyGaps(adminPage).last();
    await endGapAfterList.hover();
    await endGapAfterList.getByTestId('gap-paste-btn').click();
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();
    await expect(editor.visualEditor).toContainText('Plain clipboard sentence.');

    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    const htmlParagraph = pastedXml.indexOf('<p>Clipboard HTML paragraph.</p>');
    const tailSection = pastedXml.indexOf('<section id="tail">');
    const listItem = pastedXml.indexOf('Clipboard alpha');
    const plainParagraph = pastedXml.indexOf('<p>Plain clipboard sentence.</p>');

    // All three landed *between* tags, never merged into a neighbour or left as loose text.
    expect(htmlParagraph).toBeGreaterThan(pastedXml.indexOf('<p>Second paragraph.</p>'));
    expect(htmlParagraph).toBeLessThan(tailSection);
    expect(listItem).toBeGreaterThan(pastedXml.indexOf('</section>'));
    expect(pastedXml.slice(0, listItem)).toContain('<ul>');
    expect(pastedXml.slice(0, listItem)).toContain('<li>');
    expect(pastedXml).toContain('Clipboard alpha</li>');
    expect(pastedXml).toContain('Clipboard beta</li>');
    expect(plainParagraph).toBeGreaterThan(listItem);
    expect(pastedXml).not.toMatch(/<section id="tail"><title>Tail<\/title><p>Clipboard HTML/);
    expect(pastedXml).not.toMatch(/<conbody>\s*Clipboard HTML/);
    expect(pastedXml).not.toContain('Second paragraph.Clipboard HTML');
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
  });

  test('a blocked clipboard read falls back to a silent GapCursor plus the ⌘V / Ctrl+V hint', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const manual = await createOutsideManual(e2eServer, 'phase25-gap-paste-denied');
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: OUTSIDE_TOPIC });
    await editor.checkout();

    await mockGapClipboard(adminPage, { mode: 'denied' });
    const lastGap = conbodyGaps(adminPage).last();
    await lastGap.hover();
    await lastGap.getByTestId('gap-paste-btn').click();

    // The browser refused the read: the caret is placed silently on the gap and a compact,
    // non-blocking hint asks for the keyboard shortcut instead of failing the click.
    const hint = adminPage.getByTestId('gap-paste-hint');
    await expect(hint).toBeVisible();
    await expect(hint).toHaveAttribute('data-status', 'denied');
    await expect(hint).toContainText('Ctrl+V');
    await expectGapCursorVisible(editor);
    await expect(adminPage.getByTestId('smart-paste-toast')).toHaveCount(0);

    // Dismissing the hint is a plain UI action, never a document change.
    await adminPage.getByTestId('gap-paste-hint-dismiss').click();
    await expect(hint).toHaveCount(0);

    // The silent gap focus is a real paste target: the keyboard paste lands at the same gap.
    await dispatchClipboardPaste(editor, { text: 'Keyboard paste after the fallback.' });
    await expect(adminPage.getByTestId('smart-paste-toast')).toBeVisible();
    await expect(editor.visualEditor).toContainText('Keyboard paste after the fallback.');

    await editor.setMode('source');
    const pastedXml = await readWholeSourceXml(editor);
    const trailing = pastedXml.indexOf('<p>After the sections.</p>');
    const inserted = pastedXml.indexOf('<p>Keyboard paste after the fallback.</p>');
    expect(trailing).toBeGreaterThan(-1);
    expect(inserted).toBeGreaterThan(trailing);
    expect(pastedXml).not.toContain('After the sections.Keyboard paste');
    expect(adminPage.getByTestId('xml-error-banner')).toHaveCount(0);
  });
});
