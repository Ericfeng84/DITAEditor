/**
 * Stage 2 · Phase 13 versioning. Everything here runs against **one** ephemeral server with three
 * real identities (Lin/admin write, Chen writes, Zhou only reads), so the assertions describe what a
 * second person actually sees: a clean baseline, somebody else's lock banner, a draft image that
 * 404s for them, a commit that lands atomically, and branches that are isolated by worktrees.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '../../fixtures/multi-user-fixture';
import { E2E_USERS } from '../../fixtures/server-fixture';
import {
  assetStatus,
  checkinFiles,
  checkoutFile,
  conflictPaths,
  createBranch,
  discardDraft,
  listBranches,
  mergeBranches,
  mergePreview,
  readFileAs,
  readLog,
  revertCommit,
  setElementText,
  uploadAsset,
  writeDraft,
} from '../../fixtures/collab';
import {
  createFullSyntaxManual,
  FULL_SYNTAX_CONCEPT,
  FULL_SYNTAX_TOPIC,
} from '../../fixtures/dita-full-syntax';
import { DITA_FULL_SYNTAX_DIR } from '../../fixtures/env';
import { readGitStatus, readManualText, uniqueName } from '../../fixtures/manuals';
import { EditorPage } from '../../pages/editor.page';
import { GitPanelPage } from '../../pages/git.page';

const TOPIC = FULL_SYNTAX_CONCEPT;

test.describe('Phase 13 versioning, draft overlay and concurrency', () => {
  test.setTimeout(120_000);

  test('keeps one author’s draft invisible to everyone else', async ({
    writerLinPage,
    writerChenPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-overlay'));

    // Lin checks the topic out and edits it through the real editor + save path.
    const lin = new EditorPage(writerLinPage);
    await lin.open(manual.id, { branch: manual.currentBranch, topic: TOPIC });
    await lin.checkout();
    await lin.focusFirstBodyParagraph();
    await lin.typeText(' Lin draft sentence.');
    await lin.saveDraft();
    // The trigger's label carries the state; its visible text is the `Check In` action.
    await expect(lin.lockTrigger).toHaveAttribute('aria-label', /^Checked out$/);
    // Read-only states swap the compact chip for a full-width banner above the canvas.

    // The draft exists only in Lin's overlay.
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.writerLin)).toContain(
      'Lin draft sentence.',
    );
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.writerChen)).not.toContain(
      'Lin draft sentence.',
    );

    // Chen opens the same topic: the committed baseline, plus a banner naming the holder.
    const chen = new EditorPage(writerChenPage);
    await chen.open(manual.id, { branch: manual.currentBranch, topic: TOPIC });
    expect(await chen.visualText()).not.toContain('Lin draft sentence.');
    // Read-only states render a banner (its accessible name is the reason) instead of the chip.
    await expect(
      writerChenPage.getByRole('status', { name: /checked out by .*and cannot be edited/i }),
    ).toBeVisible();
    await expect(chen.saveButton).toBeHidden();

    // Typing into another author's document changes nothing on disk.
    await chen.visualPaper.click();
    await writerChenPage.keyboard.type('blocked');
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.writerChen)).not.toContain('blocked');
  });

  test('serves a draft image only to its owner until the check-in', async ({ e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-asset'));
    const bytes = readFileSync(path.join(DITA_FULL_SYNTAX_DIR, 'images', 'pixel.png'));

    const uploaded = await uploadAsset(e2eServer, manual, {
      fileName: 'draft-pixel.png',
      bytes,
      mimeType: 'image/png',
    });
    expect(uploaded.isDraft).toBe(true);
    expect(uploaded.path).toBe('images/draft-pixel.png');

    expect(await assetStatus(e2eServer, manual, uploaded.path, E2E_USERS.writerLin)).toBe(200);
    expect(await assetStatus(e2eServer, manual, uploaded.path, E2E_USERS.writerChen)).toBe(404);

    await checkoutFile(e2eServer, manual, uploaded.path, E2E_USERS.writerLin);
    await checkinFiles(e2eServer, manual, [uploaded.path], 'Add the draft pixel', E2E_USERS.writerLin);

    // After the atomic commit every reader resolves the same binary.
    expect(await assetStatus(e2eServer, manual, uploaded.path, E2E_USERS.writerChen)).toBe(200);
    expect(await assetStatus(e2eServer, manual, uploaded.path, E2E_USERS.viewerZhou)).toBe(200);
  });

  test('commits atomically so the collaborator sees the baseline and the diff', async ({
    writerLinPage,
    writerChenPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-checkin'));

    const lin = new EditorPage(writerLinPage);
    await lin.open(manual.id, { branch: manual.currentBranch, topic: TOPIC });
    await lin.checkout();
    await lin.focusFirstBodyParagraph();
    await lin.typeText(' Committed by Lin.');
    await lin.checkin('Lin: sharpen the concept intro');

    const committed = await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.writerChen);
    expect(committed).toContain('Committed by Lin.');
    // The check-in released the lock and left no draft behind.
    const status = await readGitStatus(e2eServer, manual, E2E_USERS.writerLin);
    expect(status.dirtyFiles).toEqual([]);
    expect(status.locks).toEqual([]);

    // Chen pulls the new baseline and inspects the commit diff in the Git panel.
    const chen = new EditorPage(writerChenPage);
    await chen.open(manual.id, { branch: manual.currentBranch, topic: TOPIC });
    expect(await chen.visualText()).toContain('Committed by Lin.');

    const git = new GitPanelPage(writerChenPage);
    await git.open();
    await git.expectHistoryEntry(/Lin: sharpen the concept intro/);
    const diff = await git.openCommitDiff('Lin: sharpen the concept intro');
    await expect(diff).toBeVisible();
    await expect(diff).toContainText(/Version diff ·/);
    await expect(diff).toContainText(/Committed by Lin\./);
    await diff.getByRole('button', { name: /Close the diff dialog/i }).click();
    await expect(diff).toBeHidden();
  });

  test('refuses write access for a viewer while keeping the document readable', async ({
    viewerZhouPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-viewer'));

    // The API rejects a viewer check-out outright.
    await expect(
      checkoutFile(e2eServer, manual, TOPIC, E2E_USERS.viewerZhou),
    ).rejects.toThrow(/403/);

    const zhou = new EditorPage(viewerZhouPage);
    await zhou.open(manual.id, { branch: manual.currentBranch, topic: TOPIC });
    await expect(
      viewerZhouPage.getByRole('status', { name: /Read-only identity/i }),
    ).toBeVisible();
    // No editing toolbar, but the document still renders.
    await expect(
      viewerZhouPage.getByRole('toolbar', { name: /DITA document editing toolbar/ }),
    ).toHaveCount(0);
    expect((await zhou.visualText()).length).toBeGreaterThan(40);

    await expect(zhou.saveButton).toBeHidden();
    await zhou.visualPaper.click();
    await viewerZhouPage.keyboard.type('nope');
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.viewerZhou)).not.toContain('nope');
  });

  test('isolates branches in their own worktree', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-branch'));
    const branch = 'feature/worktree';
    await createBranch(e2eServer, manual, branch);

    const base = await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin);
    const status = await readGitStatus(e2eServer, manual, E2E_USERS.admin);
    const branchScope = { ...manual, currentBranch: branch };
    const branchStatus = await readGitStatus(e2eServer, branchScope, E2E_USERS.admin);

    // Each branch owns a separate worktree — that is what makes the isolation real.
    expect(branchStatus.workDir).not.toBe(status.workDir);
    const branches = await listBranches(e2eServer, manual);
    expect(branches.map((entry) => entry.name)).toEqual(expect.arrayContaining(['main', branch]));

    // Commit on the feature branch only.
    await checkoutFile(e2eServer, manual, TOPIC, E2E_USERS.admin, branch);
    await writeDraft(
      e2eServer,
      manual,
      TOPIC,
      setElementText(base, 'p_concept_intro', 'Feature branch only.'),
      E2E_USERS.admin,
      branch,
    );
    await checkinFiles(e2eServer, manual, [TOPIC], 'Feature branch edit', E2E_USERS.admin, branch);

    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin, branch)).toContain(
      'Feature branch only.',
    );
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin)).not.toContain(
      'Feature branch only.',
    );

    // The UI branch switcher drives the same switch and shows the feature content afterwards.
    const git = new GitPanelPage(adminPage);
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: TOPIC });
    await git.open();
    await git.switchBranch(branch);
    await editor.open(manual.id, { branch, topic: TOPIC });
    expect(await editor.visualText()).toContain('Feature branch only.');

    await git.open();
    await git.switchBranch(manual.currentBranch);
  });

  test('resolves a two-branch conflict through the merge dialog', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-merge'));
    const mainBranch = manual.currentBranch;
    const base = await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin);
    await createBranch(e2eServer, manual, 'feature/left', mainBranch);
    await createBranch(e2eServer, manual, 'feature/right', mainBranch);

    for (const [branch, text] of [
      ['feature/left', 'Left branch wins.'],
      ['feature/right', 'Right branch loses.'],
    ] as const) {
      await checkoutFile(e2eServer, manual, TOPIC, E2E_USERS.admin, branch);
      await writeDraft(
        e2eServer,
        manual,
        TOPIC,
        setElementText(base, 'p_concept_intro', text),
        E2E_USERS.admin,
        branch,
      );
      await checkinFiles(e2eServer, manual, [TOPIC], `${branch} edit`, E2E_USERS.admin, branch);
    }

    // Both branches rewrote the same paragraph, so merging the second one must conflict.
    const merged = await mergeBranches(e2eServer, manual, {
      sourceBranch: 'feature/left',
      targetBranch: mainBranch,
      message: 'Merge feature/left',
    });
    expect(merged.commit?.message ?? 'Merge feature/left').toContain('feature/left');

    const preview = await mergePreview(e2eServer, manual, 'feature/right', mainBranch);
    expect(conflictPaths(preview)).toContain(TOPIC);
    expect(preview.hasConflicts).toBe(true);

    // The dialog walks through the same preview and resolves with the source side.
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: mainBranch, topic: TOPIC });
    const git = new GitPanelPage(adminPage);
    await git.open();
    const dialog = await git.openMergeDialog();
    await git.fillMergeDialog({ sourceBranch: 'feature/right', targetBranch: mainBranch });
    await expect(
      dialog.getByText(/Conflicting files/i).first(),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Use source' }).first().click();
    await dialog.getByRole('button', { name: /^Merge/ }).last().click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });

    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin)).toContain(
      'Right branch loses.',
    );
    // A resolved merge must never leave the shared worktree in a MERGING state.
    const status = await readGitStatus(e2eServer, manual, E2E_USERS.admin);
    expect(status.isClean).toBe(true);
    const log = await readLog(e2eServer, manual);
    expect(log.length).toBeGreaterThan(3);
  });

  test('restores and reverts revisions through the Git panel', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-restore'));
    const base = await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin);

    await checkoutFile(e2eServer, manual, TOPIC, E2E_USERS.admin);
    await writeDraft(
      e2eServer,
      manual,
      TOPIC,
      setElementText(base, 'p_concept_intro', 'Revision two.'),
      E2E_USERS.admin,
    );
    await checkinFiles(
      e2eServer,
      manual,
      [TOPIC],
      'Second revision',
      E2E_USERS.admin,
    );
    await checkoutFile(e2eServer, manual, TOPIC, E2E_USERS.admin);
    await writeDraft(
      e2eServer,
      manual,
      TOPIC,
      setElementText(base, 'p_concept_intro', 'Revision three.'),
      E2E_USERS.admin,
    );
    await checkinFiles(e2eServer, manual, [TOPIC], 'Third revision', E2E_USERS.admin);

    // Restoring an older revision must land in the draft overlay, never rewrite `HEAD`.
    adminPage.on('dialog', (dialog) => void dialog.accept());
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: TOPIC });
    const git = new GitPanelPage(adminPage);
    await git.open();
    await git.restoreCommit('Second revision');
    await expect
      .poll(async () => (await readGitStatus(e2eServer, manual)).dirtyFiles.map((file) => file.path))
      .toContain(TOPIC);
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin)).toContain('Revision two.');
    expect(await readManualText(e2eServer, manual, TOPIC)).toContain('Revision two.');

    // Discarding the draft returns to the committed baseline, then a revert is a real commit.
    await discardDraft(e2eServer, manual, TOPIC, E2E_USERS.admin);
    await expect
      .poll(async () => (await readGitStatus(e2eServer, manual)).dirtyFiles.length)
      .toBe(0);
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin)).toContain('Revision three.');

    // Reverting the newest commit is conflict-free and lands as a real commit of its own.
    const before = await readLog(e2eServer, manual);
    const third = before[0];
    expect(third?.message).toMatch(/Third revision/);
    await revertCommit(e2eServer, manual, third?.hash ?? '');
    const after = await readLog(e2eServer, manual);
    expect(after.length).toBe(before.length + 1);
    expect(after[0]?.message).toMatch(/Revert/i);
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.admin)).toContain('Revision two.');
  });

  test('keeps the shared worktree clean while drafts live in the overlay', async ({
    writerLinPage,
    writerChenPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-clean'));

    const lin = new EditorPage(writerLinPage);
    await lin.open(manual.id, { branch: manual.currentBranch, topic: TOPIC });
    await lin.checkout();
    await lin.focusFirstBodyParagraph();
    await lin.typeText(' Overlay only.');
    await lin.saveDraft();

    const chen = new EditorPage(writerChenPage);
    await chen.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    // Both users' `git status` report a clean shared worktree; only Lin has a draft.
    for (const user of [E2E_USERS.writerLin, E2E_USERS.writerChen]) {
      const status = await readGitStatus(e2eServer, manual, user);
      expect(status.externalDirtyCount).toBe(0);
      expect(status.isClean).toBe(user === E2E_USERS.writerLin ? false : true);
    }
    const linStatus = await readGitStatus(e2eServer, manual, E2E_USERS.writerLin);
    expect(linStatus.dirtyFiles.map((file) => file.path)).toContain(TOPIC);

    // Discarding Lin's draft restores the committed baseline for her only.
    await discardDraft(e2eServer, manual, TOPIC, E2E_USERS.writerLin);
    await expect
      .poll(async () => (await readGitStatus(e2eServer, manual, E2E_USERS.writerLin)).dirtyFiles.length)
      .toBe(0);
    expect(await readFileAs(e2eServer, manual, TOPIC, E2E_USERS.writerLin)).not.toContain(
      'Overlay only.',
    );
  });
});
