/**
 * Stage 2 · Phase 12/15 publish themes and the strict DITA-OT validation surface.
 *
 * The HTML5 and PDF builds here are real: DITA-OT 4.2.1 from `DITA_OT_HOME`, FOP with the Noto CJK
 * fonts from `DITAEDITOR_NOTO_CJK_DIR`. Every assertion reads the produced artifact (preview mount,
 * ZIP or PDF bytes) instead of trusting the job status alone.
 */
import { expect, test } from '../../fixtures/multi-user-fixture';
import { checkoutFile, readFileAs, setElementText, writeDraft } from '../../fixtures/collab';
import {
  createFullSyntaxManual,
  FULL_SYNTAX_CONCEPT,
  FULL_SYNTAX_DITAVAL,
  FULL_SYNTAX_MAP,
  FULL_SYNTAX_TOPIC,
} from '../../fixtures/dita-full-syntax';
import { readGitStatus, readManualText, uniqueName } from '../../fixtures/manuals';
import {
  downloadArtifact,
  fetchPreviewFile,
  jobMessages,
  publishAndWait,
  readPublishLog,
} from '../../fixtures/publish';
import { E2E_USERS } from '../../fixtures/server-fixture';
import { validateStrict } from '../../fixtures/validate';
import { readZipEntries } from '../../fixtures/zip';
import { EditorPage } from '../../pages/editor.page';

const THEMED_ACCENT = '#1d4ed8';

/** `GET /api/publish/profile` payload (`PublishProfileService.get`). */
interface ManualPublishProfileView {
  manualId: string;
  htmlThemeId: string;
  htmlThemeOptions: Record<string, unknown>;
  pdfThemeId: string;
  pdfThemeOptions: Record<string, unknown>;
  updatedBy: string | null;
  updatedAt: string;
}

test.describe('Phase 12/15 publish themes and strict validation', () => {
  // Several real DITA-OT builds per test (HTML5 + PDF + a failed-validation pass).
  test.setTimeout(180_000);

  test('publishes HTML5 with the vanilla theme and with a branded theme', async ({ e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-html'));

    const vanilla = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'html5',
      themeId: 'vanilla',
      title: 'Vanilla build',
    });
    expect(vanilla.status).toBe('succeeded');
    expect(vanilla.themeId).toBe('vanilla');
    const vanillaIndex = await fetchPreviewFile(e2eServer, manual, vanilla.id, 'index.html');
    expect(vanillaIndex.status).toBe(200);
    // Vanilla is untouched: no theme bundle is injected at all.
    expect(vanillaIndex.body).not.toContain('_ditaeditor/theme.css');
    expect(vanillaIndex.body).not.toContain('ditaeditor-theme');

    const themed = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'html5',
      themeId: 'tech-docs',
      title: 'Themed build',
      htmlThemeOptions: {
        accentColor: THEMED_ACCENT,
        siteTitle: 'Stage 2 Themed Manual',
        footerText: 'Published by the Stage 2 suite',
      },
    });
    expect(themed.status).toBe('succeeded');
    expect(themed.themeId).toBe('tech-docs');

    // All four topic types are rendered, and the theme assets are reachable relatively.
    for (const topic of [FULL_SYNTAX_TOPIC, FULL_SYNTAX_CONCEPT]) {
      const page = await fetchPreviewFile(e2eServer, manual, themed.id, topic.replace(/\.dita$/, '.html'));
      expect(page.status, `${topic} must be published`).toBe(200);
      expect(page.body).toMatch(/<!DOCTYPE html/);
      // Relative paths only — the ZIP must work over file:// too.
      expect(page.body).not.toMatch(/(?:href|src)="\/(?!\/)[^"]*\.(?:css|js|html|png)"/);
    }
    const topicHtml = await fetchPreviewFile(
      e2eServer,
      manual,
      themed.id,
      FULL_SYNTAX_TOPIC.replace(/\.dita$/, '.html'),
    );
    // Phase 12 enhancement: relative theme bundle, accent variable, offline search index.
    expect(topicHtml.body).toContain('_ditaeditor/theme.css');
    expect(topicHtml.body).toContain('Stage 2 Themed Manual');
    const themeCss = await fetchPreviewFile(e2eServer, manual, themed.id, '_ditaeditor/theme.css');
    expect(themeCss.status).toBe(200);
    // Branding lives in the generated token layer, not in the static theme stylesheet.
    const brandCss = await fetchPreviewFile(e2eServer, manual, themed.id, '_ditaeditor/brand-vars.css');
    expect(brandCss.status).toBe(200);
    expect(brandCss.body.toLowerCase()).toContain(THEMED_ACCENT);
    const themeBase = await fetchPreviewFile(
      e2eServer,
      manual,
      themed.id,
      '_ditaeditor/theme-base.css',
    );
    expect(themeBase.status).toBe(200);
    expect(themeBase.body).toContain('--de-accent');
    const searchIndex = await fetchPreviewFile(
      e2eServer,
      manual,
      themed.id,
      '_ditaeditor/search-index.js',
    );
    expect(searchIndex.status).toBe(200);
    expect(searchIndex.body).toContain('__DITA_SEARCH_INDEX__');
    expect(searchIndex.body).toContain('Full DITA 1.3 Syntax Sample');

    // CALS merges and whitespace-preserving blocks survive the conversion.
    expect(topicHtml.body).toContain('colspan="2"');
    expect(topicHtml.body).toContain('rowspan="2"');
    expect(topicHtml.body).toMatch(/dita --input=full-syntax\.ditamap/);

    // Images are served from the preview mount.
    const image = await fetchPreviewFile(e2eServer, manual, themed.id, 'images/pixel.png');
    expect(image.status).toBe(200);

    // A DITAVAL filter removes the profiled paragraph while the topic still renders.
    const filtered = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'html5',
      themeId: 'vanilla',
      ditaval: FULL_SYNTAX_DITAVAL,
      title: 'Filtered build',
    });
    expect(filtered.status).toBe('succeeded');
    const filteredTopic = await fetchPreviewFile(
      e2eServer,
      manual,
      filtered.id,
      FULL_SYNTAX_TOPIC.replace(/\.dita$/, '.html'),
    );
    expect(filteredTopic.body).not.toContain('Draft-only paragraph that the print DITAVAL excludes.');
    expect(filteredTopic.body).toContain('A tip note keeps its type attribute.');

    // The ZIP artifact is a real archive containing the themed output.
    const zip = await downloadArtifact(e2eServer, manual, themed.id);
    expect(zip.subarray(0, 2).toString('latin1')).toBe('PK');
    const entries = readZipEntries(zip);
    const names = entries.map((entry) => entry.name);
    expect(names).toContain('index.html');
    expect(names).toContain('_ditaeditor/theme.css');
    expect(names.some((name) => name.endsWith('full-topic.html'))).toBe(true);
  });

  test('persists the HTML5 theme choice as the manual publish profile', async ({ e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-profile'));
    const job = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'html5',
      themeId: 'editorial-paper',
      htmlThemeOptions: { accentColor: '#7c3aed', siteTitle: 'Profile Title' },
      saveAsDefault: true,
    });
    expect(job.status).toBe('succeeded');

    const profile = await e2eServer.api.get<{
      profile: ManualPublishProfileView;
    }>('/api/publish/profile', {
      user: E2E_USERS.admin,
      manualId: manual.id,
      branch: manual.currentBranch,
    });
    expect(profile.profile.manualId).toBe(manual.id);
    expect(profile.profile.htmlThemeId).toBe('editorial-paper');
    expect(profile.profile.htmlThemeOptions.accentColor).toBe('#7c3aed');
    expect(profile.profile.htmlThemeOptions.siteTitle).toBe('Profile Title');
    // The PDF side keeps its own default: saving one side never resets the other.
    expect(profile.profile.pdfThemeId).toBe('tech-manual');

    // Theme configuration never touches the documents or Git.
    const status = await readGitStatus(e2eServer, manual, E2E_USERS.admin);
    expect(status.isClean).toBe(true);
    expect(await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC, 'u-admin')).not.toContain(
      'editorial-paper',
    );
  });

  test('publishes a themed PDF with embedded CJK fonts', async ({ e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-pdf'));
    const job = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'pdf',
      pdfThemeId: 'enterprise-spec',
      title: 'Stage 2 PDF',
      pdfThemeOptions: {
        accentColor: THEMED_ACCENT,
        pageSize: 'A4',
        fontFamily: 'sans',
        coverSubtitle: 'Full DITA 1.3 syntax coverage',
      },
    });
    expect(job.status, JSON.stringify(jobMessages(job)).slice(0, 800)).toBe('succeeded');

    const log = await readPublishLog(e2eServer, manual, job.id);
    expect(log).not.toMatch(/Fontconfig head is null/i);
    expect(log).not.toMatch(/font.*not found/i);
    expect(log).not.toMatch(/PDFX013F|APACHE FOP.*ERROR/i);

    const pdf = await downloadArtifact(e2eServer, manual, job.id);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.byteLength).toBeGreaterThan(20_000);
    expect(pdf.subarray(-6).toString('latin1')).toMatch(/%%EOF\s*$/);
  });

  test('degrades gracefully on an unusable theme logo without failing the build', async ({
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-logo'));
    const job = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'pdf',
      pdfThemeId: 'tech-manual',
      title: 'Missing logo build',
      pdfThemeOptions: { logoPath: 'images/does-not-exist.png', accentColor: '#0f766e' },
    });

    // A rejected logo is a warning on the build, never a failure.
    expect(job.status).toBe('succeeded');
    const log = await readPublishLog(e2eServer, manual, job.id);
    expect(log.toLowerCase()).toContain('pdf theme warning');
    expect(log).not.toMatch(/Fontconfig head is null/i);
    const pdf = await downloadArtifact(e2eServer, manual, job.id);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  test('surfaces strict DITA-OT errors in the problems panel', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-strict-ui'));
    const base = await readFileAs(e2eServer, manual, FULL_SYNTAX_CONCEPT, E2E_USERS.admin);

    // A structural DTD violation inside the author's own draft.
    const broken = base.replace(
      '<conbody>',
      '<conbody><title>Illegal title directly inside conbody.</title>',
    );
    await checkoutFile(e2eServer, manual, FULL_SYNTAX_CONCEPT, E2E_USERS.admin);
    await writeDraft(e2eServer, manual, FULL_SYNTAX_CONCEPT, broken, E2E_USERS.admin);

    const blocked = await validateStrict(e2eServer, manual, { path: FULL_SYNTAX_CONCEPT });
    expect(blocked.ok).toBe(false);
    expect(blocked.diagnostics.some((item) => item.code === 'DOTJ012F')).toBe(true);

    // BUG-11: check-in is no longer a well-formedness-only gate. `<conbody>` has an exhaustive
    // content model, so a structural violation is reported by the check-in validation itself and
    // the request is refused with 422 — the broken content never reaches the shared baseline, it
    // stays in the author's personal draft overlay.
    const scope = { user: E2E_USERS.admin, manualId: manual.id, branch: manual.currentBranch };
    const historyBefore = await e2eServer.api.get<{ commits: unknown[] }>('/api/git/log', scope);
    const rejection = await e2eServer.api.raw(
      '/api/locks/checkin',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paths: [FULL_SYNTAX_CONCEPT], message: 'broken' }),
      },
      scope,
    );
    expect(rejection.status, 'a structure error must block the check-in').toBe(422);
    const rejectionBody = (await rejection.json()) as {
      code?: string;
      error?: string;
      issues?: Array<{ filePath?: string; code?: string; message?: string }>;
    };
    expect(rejectionBody.code).toBe('checkin_validation_failed');
    expect(
      rejectionBody.issues?.some(
        (issue) => issue.code === 'child-not-allowed' && issue.filePath === FULL_SYNTAX_CONCEPT,
      ),
      `expected a child-not-allowed issue for ${FULL_SYNTAX_CONCEPT}, got ${JSON.stringify(
        rejectionBody.issues ?? [],
      )}`,
    ).toBe(true);

    const statusAfterReject = await readGitStatus(e2eServer, manual);
    expect(
      statusAfterReject.userDrafts.map((draft) => draft.filePath),
      'the rejected file stays in the author overlay',
    ).toContain(FULL_SYNTAX_CONCEPT);
    // On `/api/git/status` `dirtyFiles` is the caller's draft overlay (label "Draft") and `isClean`
    // also counts those drafts, so both are non-empty by design here. The shared worktree itself is
    // reported through `externalDirtyFiles`/`externalDirtyCount` and must stay untouched.
    expect(
      statusAfterReject.externalDirtyFiles,
      'the rejected draft is never materialized into the shared worktree',
    ).toEqual([]);
    expect(statusAfterReject.externalDirtyCount).toBe(0);
    const historyAfter = await e2eServer.api.get<{ commits: unknown[] }>('/api/git/log', scope);
    expect(historyAfter.commits.length, 'a rejected check-in creates no commit').toBe(
      historyBefore.commits.length,
    );

    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { topic: FULL_SYNTAX_CONCEPT });
    await editor.openProblems();
    await expect(editor.problemsPanel).toBeVisible();
    await editor.problemsPanel
      .getByRole('button', { name: /^DITA-OT Strict Validation$/ })
      .click();

    const strictDialog = adminPage.getByRole('dialog', { name: 'DITA-OT strict validation' });
    await expect(strictDialog).toBeVisible({ timeout: 90_000 });
    await expect(strictDialog).toContainText(/DOTJ012F|conbody|not allowed/i, { timeout: 90_000 });

    // Diagnostics can be handed back to the problems panel, where the DITA-OT badge identifies them.
    const viewInProblems = strictDialog.getByTestId('strict-view-in-problems');
    await expect(viewInProblems).toBeVisible({ timeout: 90_000 });
    await viewInProblems.click();
    await expect(editor.problemsPanel).toBeVisible();
    await expect(editor.problemsPanel.getByTestId('problems-clear-strict')).toBeVisible();
    await expect(editor.problemsPanel).toContainText(/DITA-OT/);
    await expect(editor.problemsPanel).toContainText(/DOTJ012F|conbody|Illegal title/i);

    // Fix the draft through the API and re-run strict validation to prove the positive path.
    await writeDraft(
      e2eServer,
      manual,
      FULL_SYNTAX_CONCEPT,
      setElementText(base, 'p_concept_intro', 'Back to a valid concept.'),
      E2E_USERS.admin,
    );
    const passed = await validateStrict(e2eServer, manual, { path: FULL_SYNTAX_CONCEPT });
    expect(passed.ok).toBe(true);
    expect(passed.diagnostics.filter((item) => item.severity === 'error')).toHaveLength(0);
  });
});
