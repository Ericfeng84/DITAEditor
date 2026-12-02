import { execFileSync } from 'node:child_process';
import { expect, test } from '../../fixtures/multi-user-fixture';
import { E2E_USERS } from '../../fixtures/server-fixture';
import { CheckinDialog } from '../../pages/dialogs.page';
import { EditorPage } from '../../pages/editor.page';
import { HubPage } from '../../pages/hub.page';

/** Existing sample topic with a plain single-line paragraph — ideal for a one-line edit. */
const ROUNDTRIP_TOPIC = 'concepts/dita-architecture.dita';
/** Existing sample topic carrying XML declaration, PI, DOCTYPE, comments and inline PIs. */
const LOSSLESS_TOPIC = 'references/specialized-passthrough.dita';

/** Reads a Git object from the seeded workspace (a real throw-away repository per worker). */
function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

/**
 * The root element's opening tag, verbatim.
 *
 * Comparing it before/after an edit is the cheapest exact check of the
 * "attribute order and values survive the round-trip" invariant: ProseMirror stores `rawAttrs` in
 * document order, so any reordering or dropping shows up as a string difference here.
 */
function rootStartTag(xml: string): string {
  return xml.match(/<[A-Za-z][\w:.-]*\s[^<>]*>/s)?.[0] ?? '';
}

test.describe('Editor dual-mode round-trip', { tag: '@smoke' }, () => {
  test('visual edit, tag mode, source guard, draft save, check-in and reload survive', async ({
    writerLinPage,
    e2eServer,
  }) => {
    const hub = new HubPage(writerLinPage);
    const editor = new EditorPage(writerLinPage);
    const checkin = new CheckinDialog(writerLinPage);
    const token = `rt-${Date.now().toString(36)}`;
    const scope = { user: E2E_USERS.writerLin };

    // Baseline before any edit: reference for the attribute-order assertion below.
    const baseline = await e2eServer.api.readFile(ROUNDTRIP_TOPIC, scope);

    // 1. Hub → seeded demo manual → editor.
    await hub.goto();
    await hub.expectManualVisible(e2eServer.manualName);
    await hub.openManual(e2eServer.manualName);
    await editor.waitForReady();

    // 2. Open the topic we know the shape of, and check it out.
    await editor.open(e2eServer.manualId, {
      branch: e2eServer.manualBranch,
      topic: ROUNDTRIP_TOPIC,
    });
    await editor.checkout();
    await expect(editor.modeButton('visual')).toHaveAttribute('data-active', 'true');

    // 3. Text + inline formatting in Visual mode (Mod-b / Mod-i / Mod-e keymap).
    await editor.focusFirstBodyParagraph();
    await editor.appendInlineElement(`B-${token}`, 'b');
    await editor.appendInlineElement(`I-${token}`, 'i');
    await editor.appendInlineElement(`C-${token}`, 'codeph');
    await expect(editor.visualEditor).toContainText(`B-${token}`);

    // 4. Tag Display Mode round-trip: the inline nodes survive being shown as tags.
    await editor.setTagDisplayMode('tags');
    await expect(editor.visualEditor).toContainText(`C-${token}`);
    await editor.setTagDisplayMode('none');

    // 5. Save the draft and verify the serialized XML, not just the DOM.
    await editor.saveDraft();
    const saved = await e2eServer.api.readFile(ROUNDTRIP_TOPIC, scope);
    expect(saved.content).toContain(`<b>B-${token}</b>`);
    expect(saved.content).toContain(`<i>I-${token}</i>`);
    expect(saved.content).toContain(`<codeph>C-${token}</codeph>`);
    expect(saved.content.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(saved.content).toContain(
      '<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">',
    );
    expect(rootStartTag(saved.content)).toBe(rootStartTag(baseline.content));

    // 6. Source (CodeMirror 6) and Split mode: the same topic, both surfaces mounted.
    await editor.setMode('source');
    await expect(editor.sourceEditor).toBeVisible();
    await editor.setMode('split');
    await expect(editor.visualEditor).toBeVisible();
    await expect(editor.sourceEditor).toBeVisible();
    await editor.setMode('source');

    // 7. Malformed XML must block the switch back to Visual and report line/column.
    const validXml = saved.content;
    await editor.setSourceXml(validXml.replace('</title>', ''));
    await editor.trySetMode('visual');
    await expect(editor.switchBlockedAlert).toBeVisible();
    await expect(editor.xmlErrorPill).toBeVisible();
    expect(await editor.activeMode()).toBe('source');

    // 8. Restoring well-formed XML unblocks the switch.
    await editor.setSourceXml(validXml);
    await editor.setMode('visual');

    // 9. Restoring the exact saved XML leaves nothing pending, so the draft written in step 5 is
    //    still the head of this file; check that in.
    await editor.saveDraftIfDirty();
    await editor.openCheckinDialog();
    await checkin.commit(`e2e: dual-mode round-trip ${token}`);

    // 10. Check-in advanced the real Git HEAD of the shared worktree.
    expect(git(e2eServer.workspaceDir, ['log', '-1', '--pretty=%s'])).toContain(token);
    expect(git(e2eServer.workspaceDir, ['show', `HEAD:${ROUNDTRIP_TOPIC}`])).toContain(token);

    // 11. Reload: the persisted baseline (not a draft) shows the committed content.
    await editor.reload();
    await expect(editor.visualEditor).toContainText(token);
  });

  test('lossless metadata and a minimal Git diff for a single-line edit', async ({
    writerLinPage,
    e2eServer,
  }) => {
    const hub = new HubPage(writerLinPage);
    const editor = new EditorPage(writerLinPage);
    const checkin = new CheckinDialog(writerLinPage);
    const token = `ls-${Date.now().toString(36)}`;
    const scope = { user: E2E_USERS.writerLin };

    // The sample workspace is copied without its `.git` directory, and the API initialises the
    // repository lazily on the first check-out (`lock-service` → `git.ensureInitialized`). The
    // pre-edit reference therefore comes from the overlay read, which returns the on-disk baseline
    // while this user has no draft.
    const committedBefore = (await e2eServer.api.readFile(LOSSLESS_TOPIC, scope)).content;

    await hub.goto();
    await hub.openManual(e2eServer.manualName);
    await editor.open(e2eServer.manualId, {
      branch: e2eServer.manualBranch,
      topic: LOSSLESS_TOPIC,
    });
    await editor.checkout();

    // One paragraph, one inline element → exactly one line of the file may change.
    await editor.focusFirstBodyParagraph();
    await editor.appendInlineElement(`Lossless-${token}`, 'b');
    await editor.saveDraft();

    const saved = await e2eServer.api.readFile(LOSSLESS_TOPIC, scope);
    expect(saved.content).toContain(`<b>Lossless-${token}</b>`);
    expect(saved.content).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(saved.content).toContain(
      '<?xml-model href="urn:oasis:names:tc:dita:rng:topic.rng" schematypens="http://relaxng.org/ns/structure/1.0"?>',
    );
    expect(saved.content).toContain(
      '<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">',
    );
    expect(saved.content).toContain('<!-- Document-level editorial comment preserved losslessly -->');
    expect(saved.content).toContain(
      '<?oxy_comment_start author="reviewer" comment="Keep hazardstatement attributes intact"?>',
    );
    expect(saved.content).toContain('<?oxy_comment_end?>');
    expect(rootStartTag(saved.content)).toBe(rootStartTag(committedBefore));

    await editor.openCheckinDialog();
    await checkin.commit(`e2e: lossless single-line edit ${token}`);

    // The commit touches one line of one file: 1 insertion, 1 deletion.
    expect(git(e2eServer.workspaceDir, ['diff', '--numstat', 'HEAD^', 'HEAD', '--', LOSSLESS_TOPIC]).trim()).toBe(
      `1\t1\t${LOSSLESS_TOPIC}`,
    );

    // …and the committed blob still carries every piece of XML metadata, byte for byte.
    const committedAfter = git(e2eServer.workspaceDir, ['show', `HEAD:${LOSSLESS_TOPIC}`]);
    expect(committedAfter).toContain(`<b>Lossless-${token}</b>`);
    expect(committedAfter).toContain('<?xml-model href="urn:oasis:names:tc:dita:rng:topic.rng"');
    expect(committedAfter).toContain('<!-- Document-level editorial comment preserved losslessly -->');
    expect(committedAfter).toContain('<?oxy_comment_end?>');
    expect(rootStartTag(committedAfter)).toBe(rootStartTag(committedBefore));
  });
});
