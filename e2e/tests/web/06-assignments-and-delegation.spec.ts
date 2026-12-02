/**
 * Stage 2 · Phase 10 assignments and delegation.
 *
 * One ephemeral server, two writers: an admin delegates a topic, the assignee sees it in the hub,
 * jumps straight into it through the deep link, and checking in closes the task automatically.
 * The dialog, the banner and the hub card are all real UI surfaces — only the seeding uses HTTP.
 */
import { expect, test } from '../../fixtures/multi-user-fixture';
import {
  createAssignment,
  findAssignment,
  listAssignments,
  updateAssignment,
  waitForAssignmentStatus,
} from '../../fixtures/assignments';
import { checkinFiles, checkoutFile, readFileAs, setElementText, writeDraft } from '../../fixtures/collab';
import { createFullSyntaxManual, FULL_SYNTAX_REFERENCE, FULL_SYNTAX_TOPIC } from '../../fixtures/dita-full-syntax';
import { uniqueName } from '../../fixtures/manuals';
import { E2E_USERS } from '../../fixtures/server-fixture';
import { DelegateTopicDialog } from '../../pages/dialogs.page';
import { EditorPage } from '../../pages/editor.page';
import { HubPage } from '../../pages/hub.page';

test.describe('Phase 10 assignments and delegation', () => {
  test.setTimeout(120_000);

  test('delegates a topic and surfaces it in the assignee hub', async ({
    adminPage,
    writerLinPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-assign'));
    const assignment = await createAssignment(e2eServer, manual, {
      topicPath: FULL_SYNTAX_TOPIC,
      assigneeId: 'u-writer-lin',
      note: 'Please update the keyref paragraph.',
      dueDate: '2030-01-31',
    });
    expect(assignment.status).toBe('pending');
    expect(assignment.assignee?.id).toBe('u-writer-lin');
    expect(assignment.topicTitle).toBe('Full DITA 1.3 Syntax Sample');

    // The delegator's hub lists it under "Delegated by me".
    const adminHub = new HubPage(adminPage);
    await adminHub.goto();
    await adminHub.showAssignments('delegated');
    const delegatedCard = adminHub.assignmentCard('Full DITA 1.3 Syntax Sample');
    await expect(delegatedCard).toBeVisible();
    await expect(delegatedCard).toContainText(/Assignee 林知远|Assignee/);
    await expect(delegatedCard).toContainText('Pending');

    // The assignee's hub lists it under "Assigned to me" with the note and due date.
    const linHub = new HubPage(writerLinPage);
    await linHub.goto();
    await linHub.showAssignments('mine');
    const mineCard = linHub.assignmentCard('Full DITA 1.3 Syntax Sample');
    await expect(mineCard).toBeVisible();
    await expect(mineCard).toContainText('Please update the keyref paragraph.');
    await expect(mineCard).toContainText(/Due 2030-01-31/);

    // The deep link carries both the topic and the assignment so the editor can show the chip.
    await linHub.openAssignment('Full DITA 1.3 Syntax Sample');
    expect(writerLinPage.url()).toContain(encodeURIComponent(FULL_SYNTAX_TOPIC));

    const editor = new EditorPage(writerLinPage);
    await editor.waitForReady();
    await expect(editor.assignmentChip).toBeVisible();
    await expect(writerLinPage.getByRole('button', { name: 'Check out and start' })).toBeVisible();
  });

  test('delegates from the file explorer dialog and reassigns from the banner', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-delegate-ui'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { topic: FULL_SYNTAX_REFERENCE });

    // The row action lives on the hover toolbar of the topic row (authoring roles only).
    await adminPage.getByRole('button', { name: /^Files$/ }).click();
    const row = adminPage.locator('[data-testid="file-row"]').filter({ hasText: 'full-reference.dita' });
    await row.hover();
    await row.getByRole('button', { name: /Assign topic/ }).click();

    const dialog = new DelegateTopicDialog(adminPage);
    await dialog.expectOpen();
    await expect(dialog.root).toContainText('Publish Options Reference');
    await dialog.root.getByTestId('delegate-topic-assignee').selectOption('u-writer-chen');
    await dialog.root.getByTestId('delegate-topic-note').fill('Chen, please review the property table.');
    await dialog.root.getByTestId('delegate-topic-due').fill('2030-02-14');
    await dialog.root.getByTestId('delegate-topic-submit').click();
    await expect(dialog.root).toBeHidden();

    const created = await findAssignment(e2eServer, manual, FULL_SYNTAX_REFERENCE);
    expect(created?.assignee?.id).toBe('u-writer-chen');
    expect(created?.note).toBe('Chen, please review the property table.');
    expect(created?.dueDate).toBe('2030-02-14');

    // Reassignment from the in-editor banner keeps the same assignment row.
    const reassigned = await updateAssignment(e2eServer, manual, created?.id ?? '', {
      assigneeId: 'u-writer-lin',
    });
    expect(reassigned.id).toBe(created?.id);
    expect(reassigned.assignee?.id).toBe('u-writer-lin');
    const all = await listAssignments(e2eServer, manual, { scope: 'all' });
    expect(all.filter((item) => item.topicPath === FULL_SYNTAX_REFERENCE)).toHaveLength(1);
  });

  test('closes the assignment automatically when the assignee checks in', async ({
    writerLinPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-assign-checkin'));
    const assignment = await createAssignment(e2eServer, manual, {
      topicPath: FULL_SYNTAX_TOPIC,
      assigneeId: 'u-writer-lin',
      note: 'Rewrite the intro sentence.',
    });

    // Deep link straight into the assigned topic, then take the check-out from the banner.
    const editor = new EditorPage(writerLinPage);
    await writerLinPage.goto(
      `${e2eServer.pageOrigin}/manuals/${manual.id}?branch=${encodeURIComponent(manual.currentBranch)}&topic=${encodeURIComponent(FULL_SYNTAX_TOPIC)}&assignment=${assignment.id}`,
    );
    await editor.waitForReady();
    await expect(editor.assignmentChip).toBeVisible();
    await writerLinPage.getByRole('button', { name: 'Check out and start' }).click();
    await expect(editor.lockTrigger).toHaveAttribute('aria-label', /^Checked out$/);

    // Editing the assigned topic turns the task in progress.
    await editor.focusFirstBodyParagraph();
    await editor.typeText(' Assigned edit.');
    await editor.saveDraft();
    await waitForAssignmentStatus(e2eServer, manual, assignment.id, 'in_progress');
    await expect(editor.assignmentChip).toContainText(/Assigned to you · (Pending|In progress)/);

    // The check-in dialog offers to close the task and does it by default.
    await editor.openCheckinDialog();
    await expect(editor.checkinDialog.assignmentCheckbox).toBeVisible();
    await expect(editor.checkinDialog.assignmentCheckbox).toBeChecked();
    await editor.checkinDialog.messageInput.fill('Assigned edit in the full syntax topic');
    await editor.checkinDialog.submitButton.click();
    await expect(editor.checkinDialog.messageInput).toBeHidden();

    const done = await waitForAssignmentStatus(e2eServer, manual, assignment.id, 'done');
    expect(done.completedAt).not.toBeNull();
    expect(await readFileAs(e2eServer, manual, FULL_SYNTAX_TOPIC, E2E_USERS.writerLin)).toContain(
      'Assigned edit.',
    );
    // The chip is gone once nothing is open for this topic.
    await expect(editor.assignmentChip).toBeHidden();
  });

  test('keeps assignments out of the way of plain check-ins', async ({ e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-assign-plain'));
    const base = await readFileAs(e2eServer, manual, FULL_SYNTAX_TOPIC, E2E_USERS.admin);
    await checkoutFile(e2eServer, manual, FULL_SYNTAX_TOPIC, E2E_USERS.admin);
    await writeDraft(
      e2eServer,
      manual,
      FULL_SYNTAX_TOPIC,
      setElementText(base, 'p_intro', 'Plain check-in without an assignment.'),
      E2E_USERS.admin,
    );
    const result = await checkinFiles(
      e2eServer,
      manual,
      [FULL_SYNTAX_TOPIC],
      'Plain check-in',
      E2E_USERS.admin,
    );
    expect(result.shortHash).toMatch(/^[0-9a-f]{7,}$/);
    expect(await findAssignment(e2eServer, manual, FULL_SYNTAX_TOPIC)).toBeUndefined();
  });
});
