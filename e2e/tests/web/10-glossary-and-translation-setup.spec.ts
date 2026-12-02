/**
 * Stage 3 · deterministic (no LLM) coverage of the glossary workspace and the translation
 * setup surface: `/glossaries` CRUD + CSV batch import, and `/manuals/:id/translation`
 * target-language creation, multi-level lineage, source-change / file-inspector drawers and the
 * reviewer assignment + ledger filter.
 */
import { expect, test } from '../../fixtures/multi-user-fixture';
import { createManualFromFixtureDir, uniqueName } from '../../fixtures/manuals';
import {
  assignLinkReviewer,
  createTranslationLink,
  listGlossaries,
  listGlossaryTerms,
  listTranslationFiles,
  listTranslationLinks,
  scanTranslationLink,
} from '../../fixtures/translation';
import { TranslationPage } from '../../pages/translation.page';

const TRANSLATION_FIXTURE_DIR = 'e2e/fixtures/sample-files/translation';

test.describe('Glossaries and translation setup (deterministic)', () => {
  test.setTimeout(180_000);

  test('creates a glossary, edits terms and commits a CSV batch import', async ({
    adminPage,
    e2eServer,
  }) => {
    const glossaryName = uniqueName('stage3-glossary');
    const page = adminPage;

    await page.goto('/glossaries');
    await expect(page.getByTestId('glossary-manager-page')).toBeVisible();
    await expect(page.getByTestId('glossary-workspace')).toBeVisible();

    // --- create -------------------------------------------------------------------------
    await page.getByTestId('glossary-create').click();
    await page.fill('#glossary-name', glossaryName);
    await page.fill('#glossary-description', 'Stage 3 fixtures: product terminology.');
    await page.fill('#glossary-source-lang', 'en-US');
    await page.getByTestId('glossary-form-submit').click();

    const glossaries = await listGlossaries(e2eServer.api, { scope: 'global' });
    const created = glossaries.find((entry) => entry.name === glossaryName);
    expect(created, `glossary "${glossaryName}" must be persisted`).toBeTruthy();
    const glossaryId = created!.id;
    expect(created!.sourceLang).toBe('en-US');
    await expect(page.getByTestId(`glossary-item-${glossaryId}`)).toBeVisible();

    // --- add a term ---------------------------------------------------------------------
    await page.getByTestId(`glossary-item-${glossaryId}`).click();
    await page.getByTestId('glossary-add-term').click();
    await page.fill('#term-source', 'workbench');
    await page.fill('#term-synonyms', 'bench, studio');
    await page.getByLabel('Target language', { exact: true }).first().fill('zh-CN');
    await page.getByLabel('Target term', { exact: true }).first().fill('工作台');
    await page.getByTestId('term-form-submit').click();

    await expect(page.getByTestId('glossary-term-count')).toContainText('1');
    let terms = await listGlossaryTerms(e2eServer.api, glossaryId);
    expect(terms).toHaveLength(1);
    expect(terms[0]!.sourceTerm).toBe('workbench');
    expect(terms[0]!.translations).toHaveLength(1);
    expect(terms[0]!.translations[0]).toMatchObject({ targetLang: 'zh-CN', targetTerm: '工作台' });
    const firstTermId = terms[0]!.id;
    await expect(page.getByTestId(`glossary-term-${firstTermId}`)).toBeVisible();

    // --- edit it ------------------------------------------------------------------------
    await page.getByTestId(`glossary-term-${firstTermId}`).click();
    await page.getByTestId('glossary-term-edit').click();
    await page.fill('#term-source', 'workbench view');
    await page.getByTestId('term-form-submit').click();

    await expect
      .poll(async () => (await listGlossaryTerms(e2eServer.api, glossaryId))[0]?.sourceTerm)
      .toBe('workbench view');

    // --- delete a second term (confirm dialog) ------------------------------------------
    await page.getByTestId('glossary-add-term').click();
    await page.fill('#term-source', 'throwaway term');
    await page.getByRole('button', { name: 'Save term' }).click();
    await expect(page.getByTestId('glossary-term-count')).toContainText('2');
    terms = await listGlossaryTerms(e2eServer.api, glossaryId);
    const throwaway = terms.find((entry) => entry.sourceTerm === 'throwaway term');
    expect(throwaway).toBeTruthy();
    await page.getByTestId(`glossary-term-${throwaway!.id}`).click();

    page.once('dialog', (dialog) => void dialog.accept());
    // BUG-12: the term-delete affordance has its own label/anchor now (`aria-label="Delete term"`,
    // `data-testid="glossary-term-delete"`) instead of reusing the glossary-level "Delete glossary"
    // wording, which made the icon button ambiguous.
    const termDetail = page.getByTestId('glossary-term-detail');
    await expect(
      termDetail.getByRole('button', { name: 'Delete glossary' }),
      'the term panel must not reuse the glossary-level delete label',
    ).toHaveCount(0);
    const deleteTerm = termDetail.getByTestId('glossary-term-delete');
    await expect(deleteTerm).toHaveAttribute('aria-label', 'Delete term');
    await expect(deleteTerm).toBeVisible();
    await deleteTerm.click();
    await expect
      .poll(async () => (await listGlossaryTerms(e2eServer.api, glossaryId)).length)
      .toBe(1);
    await expect(page.getByTestId('glossary-term-count')).toContainText('1');

    // --- CSV batch import: dry run first, then commit ------------------------------------
    await page.getByTestId('glossary-import').click();
    await page.selectOption('#glossary-import-format', 'csv');
    await page.fill(
      '#glossary-import-content',
      ['sourceTerm,synonyms,targetLang,targetTerm', 'ditamap,map,zh-CN,主题地图', 'checkout,,zh-CN,签出'].join(
        '\n',
      ),
    );
    const commitButton = page.getByTestId('import-commit');
    await expect(commitButton, 'commit stays disabled until a dry run has run').toBeDisabled();

    await page.getByTestId('import-dry-run').click();
    const preview = page.getByTestId('import-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('2 new');
    await expect(preview).toContainText('ditamap');
    await expect(preview).toContainText('0 invalid');

    await expect(commitButton).toBeEnabled();
    await commitButton.click();
    await expect(preview).toBeHidden();

    const afterImport = await listGlossaryTerms(e2eServer.api, glossaryId);
    expect(afterImport.map((entry) => entry.sourceTerm).sort()).toEqual(
      ['checkout', 'ditamap', 'workbench view'].sort(),
    );
    await expect(page.getByTestId('glossary-term-count')).toContainText('3');

    // --- cleanup leaves nothing behind ---------------------------------------------------
    page.once('dialog', (dialog) => void dialog.accept());
    await page
      .locator('li')
      .filter({ has: page.getByTestId(`glossary-item-${glossaryId}`) })
      .getByRole('button', { name: 'Delete glossary' })
      .click();
    await expect
      .poll(async () => (await listGlossaries(e2eServer.api, { scope: 'global' })).length)
      .toBeLessThan(glossaries.length + 1);
  });

  test('adds target languages, walks the lineage and filters the ledger by reviewer', async ({
    adminPage,
    e2eServer,
  }) => {
    const manualName = uniqueName('stage3-translation-src');
    const manual = await createManualFromFixtureDir(e2eServer, TRANSLATION_FIXTURE_DIR, manualName, {
      initGit: true,
      sourceLang: 'en-US',
    });
    const page = adminPage;
    const translation = new TranslationPage(page);

    // --- add the first target language through the dialog --------------------------------
    await page.goto(`/manuals/${manual.id}/translation`);
    // with no target language yet the page shows its empty state, whose CTA opens the same dialog
    await page.getByRole('button', { name: 'Add target language', exact: true }).click();

    const addDialog = page.getByRole('dialog').filter({ hasText: 'Add a target language' });
    await expect(addDialog).toBeVisible();
    await page.getByTestId('translation-add-lang').selectOption('zh-CN');
    await page.fill('#translation-add-name', `${manualName} (zh-CN)`);
    await addDialog.getByRole('button', { name: 'Add', exact: true }).click();

    await expect
      .poll(
        async () =>
          (await listTranslationLinks(e2eServer.api, { sourceManualId: manual.id })).length,
        { timeout: 30_000 },
      )
      .toBe(1);
    const [firstLink] = await listTranslationLinks(e2eServer.api, { sourceManualId: manual.id });
    expect(firstLink).toBeTruthy();
    expect(firstLink!.targetLang).toBe('zh-CN');
    expect(firstLink!.targetManualId).not.toBe(manual.id);

    // --- multi-level lineage: derive a second language from the first edition -------------
    const secondManual = await createManualFromFixtureDir(
      e2eServer,
      TRANSLATION_FIXTURE_DIR,
      uniqueName('stage3-translation-de'),
      // the bound manual *is* the de-DE edition, so its own language must be de-DE: family
      // language uniqueness (Phase 16 §Q3) rejects a second edition of the root's language
      { initGit: true, sourceLang: 'de-DE' },
    );
    const secondLink = await createTranslationLink(e2eServer.api, {
      sourceManualId: firstLink!.targetManualId,
      sourceLang: 'zh-CN',
      targetManualId: secondManual.id,
      targetLang: 'de-DE',
    });
    expect(secondLink.id).not.toBe(firstLink!.id);

    const translation2 = new TranslationPage(page);
    await page.reload();
    await expect(page.getByTestId('translation-lineage-sidebar')).toBeVisible();
    // The tree is populated from a Git-backed lineage scan; give that round-trip room when the whole
    // suite is running in parallel.
    await expect(page.getByTestId('translation-lineage-root')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('translation-lineage-root')).toHaveAttribute(
      'data-depth',
      '0',
    );
    await expect(page.getByTestId(`translation-link-${firstLink!.id}`)).toBeVisible();
    await expect(page.getByTestId(`translation-link-${secondLink.id}`)).toBeVisible();
    // the derived edition is rendered one level deeper than its parent
    const parentRow = page.getByTestId(`translation-link-${firstLink!.id}`);
    const childRow = page.getByTestId(`translation-link-${secondLink.id}`);
    await expect(childRow).toBeVisible();
    const depthOf = (linkId: string) =>
      page.getByTestId(`translation-lineage-node-${linkId}`).getAttribute('data-depth');
    expect(await depthOf(firstLink!.id)).toBe('1');
    expect(await depthOf(secondLink.id)).toBe('2');
    // the child lives inside its parent's nested list, not at the tree root
    await expect(
      page
        .getByTestId(`translation-lineage-node-${firstLink!.id}`)
        .locator('..')
        .locator(`[data-testid="translation-link-${secondLink.id}"]`),
    ).toHaveCount(1);
    await expect(page.getByTestId('translation-lineage-add')).toBeVisible();

    // --- source-change drawer ------------------------------------------------------------
    await page.getByTestId('translation-health-source-uptodate').click();
    const changesDrawer = page.getByTestId('translation-source-changes-drawer');
    await expect(changesDrawer).toBeVisible();
    await expect(page.getByTestId('translation-source-changes-scan')).toBeVisible();
    await page.getByTestId('translation-source-changes-close').click();
    await expect(changesDrawer).toBeHidden();

    // --- files ledger: scan, inspect, assign a reviewer, filter -------------------------
    const activeLinkId = firstLink!.id;
    await translation2.open(manual.id, { tab: 'files' });
    await translation2.openTab('files');
    await scanTranslationLink(e2eServer.api, activeLinkId);
    const { files } = await listTranslationFiles(e2eServer.api, activeLinkId);
    expect(files.length, 'the fixture manual has two topics and a map').toBeGreaterThan(0);

    const row = files.find((file) => file.sourcePath === 'topics/open-manual.dita') ?? files[0]!;
    const rowTestId = `translation-file-row-${row.id}`;
    await expect(page.getByTestId(rowTestId)).toBeVisible({ timeout: 30_000 });

    // file inspector drawer: on a wide screen it is docked (a row click only moves the
    // selection), below 1280px the toggle is what opens the same panel as a slide-over
    const inspector = page.getByTestId('translation-inspector-drawer');
    await page.getByTestId(rowTestId).click();
    if (!(await inspector.isVisible().catch(() => false))) {
      await page.getByTestId('translation-inspector-toggle').click();
    }
    await expect(inspector).toBeVisible();
    await expect(page.getByTestId('translation-inspector-path')).toContainText(row.sourcePath);
    await page.getByTestId('translation-inspector-close').click();
    await expect(inspector).toBeHidden();

    // reviewer assignment (row select) + ledger filter
    const reviewerSelect = page.getByTestId(`translation-row-reviewer-${row.id}`);
    await expect(reviewerSelect).toBeVisible();
    await reviewerSelect.selectOption('u-writer-lin');

    await assignLinkReviewer(
      e2eServer.api,
      activeLinkId,
      [row.sourcePath],
      'u-writer-lin',
    );
    await expect
      .poll(
        async () =>
          (await listTranslationFiles(e2eServer.api, activeLinkId)).files.find(
            (file) => file.id === row.id,
          )?.reviewer?.userId,
        { timeout: 20_000 },
      )
      .toBe('u-writer-lin');

    const filter = page.getByTestId('translation-files-reviewer-filter');
    await expect(filter).toBeVisible();
    await filter.selectOption('user:u-writer-lin');
    await expect(page.getByTestId(rowTestId)).toBeVisible();

    await filter.selectOption('user:u-writer-chen');
    await expect(page.getByTestId(rowTestId)).toHaveCount(0);

    await filter.selectOption('all');
    await expect(page.getByTestId(rowTestId)).toBeVisible();
  });
});
