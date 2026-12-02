/**
 * Spec 01 — Hub and manual lifecycle.
 *
 * Covers the workbench hub as a user meets it: the seeded built-in manual, search, creating blank
 * and starter manuals, editing metadata, archive/unarchive, a real ZIP export, the admin purge
 * guard (impact preview + typed confirmation) and language-family grouping (a translated manual is
 * an edition of its source, not a second card).
 *
 * `docs/plans/e2e-testing-plan.md` §2 (hub lifecycle) and §4.2 (role/identity) drive the scope.
 */
import { readFileSync } from 'node:fs';
import { E2E_USERS } from '../../fixtures/server-fixture';
import { ManualFormDialog, PurgeManualDialog } from '../../pages/dialogs.page';
import { HubPage } from '../../pages/hub.page';
import { test, expect } from '../../fixtures/multi-user-fixture';
import { listManuals, uniqueName, type ManualView } from '../../fixtures/manuals';
import { readZipEntries } from '../../fixtures/zip';

test.describe('Hub & manual lifecycle', () => {
  test('seeded manual, search filtering, metadata edit, archive/unarchive and ZIP export', async ({
    adminPage,
    e2eServer,
  }) => {
    const hub = new HubPage(adminPage);
    const form = new ManualFormDialog(adminPage);
    await hub.goto();

    // ---- Seeded built-in manual: visible, searchable, and its stats are real -------------------
    await hub.expectManualVisible(e2eServer.manualName);
    const seeded = hub.manualCard(e2eServer.manualName);
    await expect(seeded).toHaveAttribute('data-builtin', 'true');
    await expect(seeded.getByText('Built-in', { exact: true })).toBeVisible();
    await expect(seeded).toContainText(/\d+ topics · \d+ maps/);
    await expect(seeded).toContainText('Branch main');

    await hub.searchFor('workspace');
    await expect(seeded).toBeVisible();
    await hub.searchFor('zzz-no-such-manual');
    await expect(hub.manualCards).toHaveCount(0);
    await expect(adminPage.getByText(/No manual matches that search/i)).toBeVisible();
    await hub.searchFor('');
    await expect(seeded).toBeVisible();

    // ---- Create a blank manual through the real dialog ---------------------------------------
    const blankName = uniqueName('E2E Blank Manual');
    await hub.openManualForm();
    await form.expectOpen();
    await form.fillName(blankName);
    await adminPage.locator('input[name="manual-scaffold"][value="blank"]').check();
    // The dialog closes before the POST resolves, so wait for the create response itself.
    const blankCreated = adminPage.waitForResponse(
      (res) => res.url().endsWith('/api/manuals') && res.request().method() === 'POST',
    );
    await form.submit();
    expect((await blankCreated).status()).toBeLessThan(300);
    await form.expectClosed();
    // Creating a manual navigates straight into its editor; the hub assertions need the list back.
    await expect(adminPage).toHaveURL(/\/manuals\/[^/?]+/);
    await hub.goto();
    await hub.searchFor(blankName);
    const blankCard = hub.manualCard(blankName);
    await expect(blankCard).toBeVisible();
    const blankManual = (await listManuals(e2eServer)).find((item) => item.name === blankName);
    expect(blankManual, 'blank manual registered through the hub form').toBeTruthy();
    // A blank scaffold starts with Git initialised but no DITA documents.
    expect(blankManual?.stats.totalTopics).toBe(0);
    expect(blankManual?.stats.totalMaps).toBe(0);

    // ---- Create a starter manual -------------------------------------------------------------
    const starterName = uniqueName('E2E Starter Manual');
    await hub.goto();
    await hub.openManualForm();
    await form.expectOpen();
    await form.fillName(starterName);
    await adminPage.locator('input[name="manual-scaffold"][value="starter"]').check();
    const starterCreated = adminPage.waitForResponse(
      (res) => res.url().endsWith('/api/manuals') && res.request().method() === 'POST',
    );
    await form.submit();
    expect((await starterCreated).status()).toBeLessThan(300);
    await form.expectClosed();
    await expect(adminPage).toHaveURL(/\/manuals\/[^/?]+/);
    await hub.goto();
    await hub.searchFor(starterName);
    await expect(hub.manualCard(starterName)).toBeVisible();
    const starterManual = (await listManuals(e2eServer)).find((item) => item.name === starterName);
    expect(starterManual?.stats.totalTopics ?? 0).toBeGreaterThan(0);
    expect(starterManual?.stats.totalMaps ?? 0).toBeGreaterThan(0);

    // ---- Edit metadata (rename + description) through menu → Edit details --------------------
    const renamed = `${starterName} (edited)`;
    await hub.goto();
    await hub.searchFor(starterName);
    await hub.openEditDialog(starterManual!.id);
    await form.nameInput.fill(renamed);
    await adminPage.locator('#manual-form-description').fill('Edited by the Stage 2 hub spec');
    await form.submit();
    await form.expectClosed();
    await hub.searchFor(renamed);
    await expect(hub.manualCard(renamed)).toBeVisible();
    const edited = (await listManuals(e2eServer)).find((item) => item.id === starterManual!.id);
    expect(edited?.name).toBe(renamed);
    expect(edited?.description).toBe('Edited by the Stage 2 hub spec');

    // ---- Archive hides the card until archived manuals are included --------------------------
    await hub.toggleArchive(starterManual!.id);
    await expect(hub.cardById(starterManual!.id)).toHaveCount(0);
    await hub.includeArchivedCheckbox.check();
    const archivedCard = hub.cardById(starterManual!.id);
    await expect(archivedCard).toBeVisible();
    await expect(archivedCard).toHaveAttribute('data-archived', 'true');

    // ---- Unarchive restores it as a normal card ---------------------------------------------
    await hub.toggleArchive(starterManual!.id);
    await expect(hub.cardById(starterManual!.id)).toHaveAttribute('data-archived', 'false');
    await hub.includeArchivedCheckbox.uncheck();

    // ---- Export a real ZIP of the language family --------------------------------------------
    await hub.searchFor('');
    await expect(hub.cardById(blankManual!.id)).toBeVisible();
    const download = await hub.exportManual(blankManual!.id);
    expect(download.suggestedFilename()).toMatch(/\.zip$/i);
    const zipPath = await download.path();
    expect(zipPath, 'Playwright persisted the download').toBeTruthy();
    const archive = readFileSync(zipPath!);
    expect(archive.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
    const entries = readZipEntries(archive);
    expect(entries.length, 'the ZIP lists at least one entry').toBeGreaterThan(0);
    expect(entries.every((entry) => entry.isDirectory || entry.content.length >= 0)).toBe(true);

    // ---- Purge guard: impact preview, exact-name confirmation, permanent removal --------------
    const purge = new PurgeManualDialog(adminPage);
    await hub.openPurgeDialog(starterManual!.id);
    await purge.expectOpen();
    await expect(purge.impact).toContainText(/checkout lock/i);
    await expect(purge.impact).toContainText(/draft/i);
    await expect(purge.confirmButton).toBeDisabled();
    await purge.confirmInput.fill('not-the-name');
    await expect(purge.confirmButton).toBeDisabled();
    await expect(adminPage.getByText(/does not match/i)).toBeVisible();
    await purge.confirm(renamed);
    await expect(adminPage.getByTestId(`manual-card-${starterManual!.id}`)).toHaveCount(0);
    const afterPurge = await e2eServer.api.raw(
      `/api/manuals/${encodeURIComponent(starterManual!.id)}`,
      {},
      { user: E2E_USERS.admin, manualId: '', branch: '' },
    );
    expect(afterPurge.status).toBe(404);
  });

  test('language families group a translated manual under its base card', async ({
    adminPage,
    e2eServer,
  }) => {
    const hub = new HubPage(adminPage);
    const baseName = uniqueName('E2E Source Manual');
    const targetName = uniqueName('E2E Translated Manual');

    const base = await createSourceManual(e2eServer, baseName);
    await e2eServer.api.post(
      '/api/translation/links',
      {
        sourceManualId: base.id,
        sourceBranch: base.currentBranch,
        sourceLang: 'en-US',
        targetLang: 'zh-CN',
        targetManualName: targetName,
        createTargetManual: true,
      },
      { user: E2E_USERS.admin, manualId: '', branch: '' },
    );

    await hub.goto();
    const editions = adminPage.getByTestId(`manual-editions-${base.id}`);
    await expect(editions).toBeVisible();
    const english = adminPage.getByTestId(`manual-edition-${base.id}-en-US`);
    const chinese = adminPage.getByTestId(`manual-edition-${base.id}-zh-CN`);
    await expect(english).toHaveAttribute('data-base', 'true');
    await expect(chinese).toHaveAttribute('data-base', 'false');
    await expect(chinese).toBeEnabled();

    // The translated manual must not also appear as a standalone card.
    const translated = (await listManuals(e2eServer)).find((item) => item.name === targetName);
    expect(translated, 'translation link created the target manual').toBeTruthy();
    await expect(adminPage.getByTestId(`manual-card-${translated!.id}`)).toHaveCount(0);

    // Selecting the target edition is a client-side language switch on the same card.
    await chinese.click();
    await expect(chinese).toHaveAttribute('aria-pressed', 'true');
    await expect(english).toHaveAttribute('aria-pressed', 'false');
  });
});

/** Small helper so the language-family test owns one topic and a map without a full fixture tree. */
async function createSourceManual(
  server: Parameters<typeof listManuals>[0],
  name: string,
): Promise<ManualView> {
  const { createManual } = await import('../../fixtures/manuals');
  return createManual(server, {
    name,
    sourceLang: 'en-US',
    files: [
      {
        path: 'source.ditamap',
        content:
          '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">\n' +
          '<map><title>Source manual</title></map>\n',
      },
      {
        path: 'concepts/intro.dita',
        content:
          '<?xml version="1.0" encoding="UTF-8"?>\n' +
          '<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">\n' +
          '<concept id="intro"><title>Intro</title><conbody><p>Baseline text.</p></conbody></concept>\n',
      },
    ],
  });
}
