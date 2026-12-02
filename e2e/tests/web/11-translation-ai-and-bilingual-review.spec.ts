/**
 * Stage 3 · Phase 16 AI translation + bilingual review against the real provider.
 *
 * A deliberately tiny source manual (two short topics) keeps latency and cost low while still
 * exercising the full path: glossary binding → real AI translation queue job → bilingual review
 * (all four view modes) → a human segment edit → Phase 13 draft → review check-in that lands a Git
 * commit in the target manual and advances the translation watermark.
 *
 * Assertions are structural only (streamed job completion, well-formed XML, preserved inline tags,
 * non-empty translation, advancing commits) — never verbatim model output.
 */
import { checkXmlWellFormed } from '@dita/core';
import { expect, test } from '../../fixtures/multi-user-fixture';
import { createManualFromFixtureDir, listManuals, readManualText, uniqueName } from '../../fixtures/manuals';
import { llmSkipReason, llmTargetLabel } from '../../fixtures/llm';
import { readLlmTimeoutMs } from '../../fixtures/env';
import {
  createGlossary,
  createGlossaryTerm,
  fetchTranslationReview,
  listTranslationFiles,
  listTranslationLinks,
  scanTranslationLink,
  waitForTranslationJob,
} from '../../fixtures/translation';
import { TranslationPage } from '../../pages/translation.page';

const TRANSLATION_FIXTURE_DIR = 'e2e/fixtures/sample-files/translation';
const TARGET_TOPIC = 'topics/publish-output.dita';
const EDIT_MARKER = '（已复核）';
const CHECKIN_MESSAGE = 'stage3: review the translated publish topic';

test.describe('AI translation and bilingual review with the real LLM', () => {
  test.setTimeout(readLlmTimeoutMs() * 2);
  test.describe.configure({ mode: 'serial' });

  const skip = llmSkipReason();
  test.skip(skip !== null, skip ?? '');

  test('translates a topic with a bound glossary and checks the review back in', async ({
    adminPage,
    e2eServer,
  }) => {
    test.info().annotations.push({ type: 'llm', description: llmTargetLabel() });
    const page = adminPage;
    const translation = new TranslationPage(page);

    // --- 1. a dedicated, tiny source manual ---------------------------------------------
    const manual = await createManualFromFixtureDir(
      e2eServer,
      TRANSLATION_FIXTURE_DIR,
      uniqueName('stage3-translate-src'),
      { initGit: true, sourceLang: 'en-US' },
    );

    await page.goto(`/manuals/${manual.id}/translation`);
    // with no target language yet the page shows its empty state, whose CTA opens the same dialog
    await page.getByRole('button', { name: 'Add target language', exact: true }).click();
    await page.getByTestId('translation-add-lang').selectOption('zh-CN');
    // Phase 21 pairs translate by default (`link_created` auto-enqueue). This spec deliberately
    // covers the *manual* row action, so opt the pair out — otherwise the files are already
    // `in_queue` and the row's primary action becomes "View queue" instead of `ai_translate`.
    await page.getByTestId('translation-add-auto-translate').getByRole('checkbox').uncheck();
    await page.fill('#translation-add-name', `${manual.name} (zh-CN)`);
    await page
      .getByRole('dialog')
      .filter({ hasText: 'Add a target language' })
      .getByRole('button', { name: 'Add', exact: true })
      .click();
    // the lineage sidebar is collapsed by default, so assert the language pair the centre renders
    await expect(
      page.getByRole('heading', { name: /en-US\s*→\s*zh-CN/ }),
      'the new edition must be selected as soon as it exists',
    ).toBeVisible({ timeout: 30_000 });

    const links = await listTranslationLinks(e2eServer.api, { sourceManualId: manual.id });
    expect(links, 'the target language must be created').toHaveLength(1);
    const link = links[0]!;
    expect(link.targetLang).toBe('zh-CN');

    // --- 2. create and bind a glossary (manual-scoped: the pipeline resolves it) ---------
    const glossary = await createGlossary(e2eServer.api, {
      name: uniqueName('stage3-translation-glossary'),
      sourceLang: 'en-US',
      scope: 'manual',
      manualId: manual.id,
    });
    await createGlossaryTerm(e2eServer.api, glossary.id, {
      sourceTerm: 'theme',
      synonyms: ['style'],
      translations: [{ targetLang: 'zh-CN', targetTerm: '主题' }],
    });
    await createGlossaryTerm(e2eServer.api, glossary.id, {
      sourceTerm: 'workbench',
      translations: [{ targetLang: 'zh-CN', targetTerm: '工作台' }],
    });
    const effective = await e2eServer.api.get<{
      entries: Array<{ sourceTerm: string; targetTerm: string; scope: string }>;
    }>(`/api/glossaries/effective?manualId=${encodeURIComponent(manual.id)}&sourceLang=en-US&targetLang=zh-CN`);
    expect(
      effective.entries.map((entry) => entry.sourceTerm),
      'the manual-scoped glossary must resolve for this language pair',
    ).toEqual(expect.arrayContaining(['theme', 'workbench']));
    expect(effective.entries.find((entry) => entry.sourceTerm === 'theme')?.targetTerm).toBe('主题');

    // --- 3. translation settings: pick a style preset and persist it --------------------
    await translation.open(manual.id, { tab: 'settings' });
    await translation.openTab('settings');
    await expect(page.getByTestId('translation-settings-tab')).toBeVisible();
    await page.getByTestId('translation-settings-preset-concise').click();
    await expect(page.getByTestId('translation-settings-unsaved')).toBeVisible();
    await page.getByTestId('translation-settings-save').click();
    // the saved badge is plain copy (no test id) inside the sticky save bar
    await expect(
      page.getByTestId('translation-settings-save-bar').getByText('Settings saved.'),
    ).toBeVisible({ timeout: 20_000 });

    // --- 4. scan the pair and launch the real AI translation job ------------------------
    await translation.openTab('files');
    await scanTranslationLink(e2eServer.api, link.id);
    const { files: scanned } = await listTranslationFiles(e2eServer.api, link.id);
    const target = scanned.find((file) => file.sourcePath === TARGET_TOPIC);
    expect(target, `the fixture manual must track ${TARGET_TOPIC}`).toBeTruthy();
    const rowTestId = `translation-file-row-${target!.id}`;
    await expect(page.getByTestId(rowTestId)).toBeVisible({ timeout: 30_000 });

    const before = await listTranslationFiles(e2eServer.api, link.id);
    const beforeFile = before.files.find((file) => file.id === target!.id)!;
    const beforeCommit = beforeFile.lastTargetCommit;

    await page.getByTestId(`translation-row-action-ai_translate-${target!.id}`).click();

    // the job card appears in the queue tab and the server reports real progress
    await translation.openTab('queue');
    await expect(page.getByTestId('translation-queue-tab')).toBeVisible();
    type JobRow = { id: string; linkId: string; createdAt: string };
    const readJobs = async (): Promise<JobRow[]> =>
      (
        await e2eServer.api.get<{ jobs: JobRow[] }>(
          `/api/translation/jobs?linkId=${encodeURIComponent(link.id)}`,
        )
      ).jobs;
    // the click returns before the POST settles, so poll instead of racing it
    await expect
      .poll(async () => (await readJobs()).length, { timeout: 20_000 })
      .toBeGreaterThan(0);
    const jobs = await readJobs();
    const jobId = [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!.id;
    await expect(page.getByTestId(`translation-job-${jobId}`)).toBeVisible({ timeout: 30_000 });

    const finished = await waitForTranslationJob(e2eServer.api, jobId, {
      timeoutMs: readLlmTimeoutMs() * 2 - 30_000,
    });
    expect(
      ['completed', 'completed_with_errors'],
      `job failed: ${finished.job.status}`,
    ).toContain(finished.job.status);
    expect(finished.job.completedItems, 'at least one item must be translated').toBeGreaterThan(0);
    const item = finished.items[0]!;
    expect(item.translatedSegments, 'the model must have produced a real translation').toBeGreaterThan(0);
    expect(item.error ?? null).toBeNull();
    await expect(page.getByTestId(`translation-job-${jobId}`)).toBeVisible();

    // --- 5. bilingual review page -------------------------------------------------------
    await page.goto(`/manuals/${manual.id}/translation/review/${item.id}`);
    await expect(page.getByTestId('review-header')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('review-file-name')).toContainText('publish-output.dita');

    const payload = await fetchTranslationReview(e2eServer.api, item.id);
    expect(payload.segments.length, 'the reviewed topic must expose segments').toBeGreaterThan(0);
    // `proposedXml` is the assembled full topic; the per-segment `targetXml` is a fragment
    expect(checkXmlWellFormed(payload.proposedXml).ok, 'target XML must be well formed').toBe(true);
    expect(payload.proposedXml, 'translated XML keeps the <codeph> inline element').toContain('<codeph');
    expect(payload.proposedXml, 'translated XML keeps the <uicontrol> inline element').toContain(
      '<uicontrol',
    );

    // every view mode renders
    await expect(page.getByTestId('review-side-by-side')).toBeVisible();
    await page.getByTestId('review-view-stacked').click();
    await expect(page.getByTestId('review-stacked')).toBeVisible();
    await page.getByTestId('review-view-hoverReading').click();
    await expect(page.getByTestId('review-reading-canvas')).toBeVisible();
    await page.getByTestId('review-view-xmlDiff').click();
    await expect(page.getByTestId('review-xml-diff')).toBeVisible();
    await expect(page.getByTestId('review-xml-wellformed')).toBeVisible();
    await page.getByTestId('review-view-sideBySide').click();
    await expect(page.getByTestId('review-side-by-side')).toBeVisible();

    // --- 6. edit one segment, save the Phase 13 draft --------------------------------
    const editable = payload.segments.find(
      (segment) => !segment.protected && segment.proposedTargetXml.trim().length > 0,
    );
    expect(editable, 'a non-protected segment with translated content must exist').toBeTruthy();
    const segId = editable!.segmentId;

    await page.getByTestId(`review-target-${segId}`).click();
    await page.getByTestId(`review-xml-toggle-${segId}`).click();
    const xmlEditor = page.getByTestId(`review-segment-xml-${segId}`);
    await expect(xmlEditor).toBeVisible();
    await xmlEditor.fill(`${editable!.proposedTargetXml}${EDIT_MARKER}`);
    await expect(page.getByTestId('review-dirty-pill')).toBeVisible();

    await page.getByTestId('review-save').click();
    await expect
      .poll(
        async () => {
          const current = await fetchTranslationReview(e2eServer.api, item.id);
          return (
            current.segments.find((segment) => segment.segmentId === segId)?.proposedTargetXml ?? ''
          );
        },
        { timeout: 30_000 },
      )
      .toContain(EDIT_MARKER);

    // still structurally sound after the human edit
    const edited = await fetchTranslationReview(e2eServer.api, item.id);
    const editedSegment = edited.segments.find((segment) => segment.segmentId === segId)!;
    expect(checkXmlWellFormed(`<root>${editedSegment.proposedTargetXml}</root>`).ok).toBe(true);

    // --- 7. review check-in: draft → target commit → watermark ------------------------
    await page.getByTestId('review-checkin').click();
    const checkinDialog = page.getByTestId('review-checkin-dialog');
    await expect(checkinDialog).toBeVisible();
    await page.getByLabel('Check-in message').fill(CHECKIN_MESSAGE);
    const confirm = page.getByTestId('review-checkin-confirm');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByTestId('review-checked-in-pill')).toBeVisible({ timeout: 120_000 });

    // the target manual really gained a commit carrying the reviewed text
    const targetManualId = link.targetManualId;
    const targetManual = (await listManuals(e2eServer)).find(
      (entry) => entry.id === targetManualId,
    );
    expect(targetManual, 'the paired target manual must exist').toBeTruthy();
    const targetLog = await e2eServer.api.get<{
      branch: string;
      commits: Array<{ hash: string; message: string }>;
    }>('/api/git/log?limit=5', {
      user: 'u-admin',
      manualId: targetManualId,
      branch: targetManual!.currentBranch,
    });
    expect(
      targetLog.commits.map((commit) => commit.message).join('\n'),
      'the check-in must be committed in the target manual',
    ).toContain(CHECKIN_MESSAGE);

    // and the watermark advanced past the pre-review state
    await expect
      .poll(
        async () => {
          const after = await listTranslationFiles(e2eServer.api, link.id);
          return after.files.find((file) => file.id === target!.id);
        },
        { timeout: 30_000 },
      )
      // check-in makes the pair up to date: the row leaves the review stage as `synced`
      .toMatchObject({ status: 'synced' });
    const afterFile = (await listTranslationFiles(e2eServer.api, link.id)).files.find(
      (file) => file.id === target!.id,
    )!;
    expect(afterFile.lastTargetCommit).not.toBe(beforeCommit);
    expect(afterFile.lastTargetCommit).toBeTruthy();

    const translatedTarget = await readManualText(
      e2eServer,
      { id: targetManualId, currentBranch: targetManual!.currentBranch },
      afterFile.targetPath,
    );
    expect(translatedTarget).toContain(EDIT_MARKER);
    expect(checkXmlWellFormed(translatedTarget).ok).toBe(true);
  });
});
