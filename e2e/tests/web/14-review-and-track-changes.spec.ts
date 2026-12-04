/**
 * Stage 4 · Phase 24 review & track changes, end to end.
 *
 * Five flows are exercised against the real API + SQLite + Git overlay:
 *  1. a `viewer` SME comments (with a mention and a suggested replacement) on a read-only topic and
 *     leaves the shared worktree completely clean — no lock, no draft, no dirty Git path;
 *  2. the topic's `writer` records tracked insert/delete, previews `final` / `original`, applies the
 *     SME suggestion and resolves the thread;
 *  3. check-in with "accept all tracked changes" commits XML without any residual `oxy_*` PI;
 *  4. renaming a commented topic migrates its SME threads to the new path;
 *  5. an Oxygen `<?oxy_comment_start?>` pair written by hand shows up in the Review tab and survives
 *     the visual ↔ source round-trip byte-identically.
 *
 * Docs and selectors: `docs/plans/phase24-comments-track-changes-review.md`.
 */
import { expect, test } from '../../fixtures/multi-user-fixture';
import type { Page } from '@playwright/test';
import { E2E_USERS } from '../../fixtures/server-fixture';
import { checkinFiles, readFileAs, writeDraft } from '../../fixtures/collab';
import {
  FULL_SYNTAX_CONCEPT,
  createFullSyntaxManual,
} from '../../fixtures/dita-full-syntax';
import { readGitStatus, uniqueName } from '../../fixtures/manuals';
import { EditorPage } from '../../pages/editor.page';
import { FilesPage } from '../../pages/files.page';

/** A sentence of `topics/full-concept.dita#p_concept_intro` that is a single text node. */
const INTRO_SENTENCE = 'Concepts explain what something is.';
/** Structural path of `#p_concept_intro` inside the ProseMirror document. */
const INTRO_STRUCTURAL_PATH = '/concept[0]/conbody[0]/p[0]';
/** A plain paragraph used to record a tracked deletion. */
const SECTIONDIV_TEXT = 'Section division paragraph.';
/** The second sentence of `topics/full-concept.dita#p_concept_intro` (D2's "phrase B"). */
const SECOND_SENTENCE = 'This one also uses the key';

interface ReviewThreadView {
  id: string;
  filePath: string;
  status: 'open' | 'resolved';
  body: string;
  suggestedText: string | null;
  mentionedMe: boolean;
  author: { displayName: string } | null;
}

test.describe('Phase 24 · review & track changes', () => {
  test.setTimeout(240_000);

  test('viewer SME comment + suggestion leaves the shared worktree clean', async ({
    e2eServer,
    viewerZhouPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-viewer'));

    const editor = new EditorPage(viewerZhouPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });

    // A viewer never gets an editable canvas, but the paper is still selectable.
    await expect(editor.visualEditor).toHaveAttribute('contenteditable', 'false');

    // 1) Selecting text in a read-only topic surfaces the lightweight comment entry. A read-only
    // canvas cannot grow a keyboard selection (contenteditable is off), so select programmatically.
    await editor.visualEditor.getByText(INTRO_SENTENCE, { exact: false }).first().selectText();
    await viewerZhouPage.mouse.move(400, 400);
    const readonlyBubble = viewerZhouPage.getByTestId('readonly-add-comment');
    await expect(readonlyBubble).toBeVisible();
    await readonlyBubble.click();

    // 2) The composer opens in the Review tab, quoting the selection.
    const composer = viewerZhouPage.getByTestId('review-comment-composer');
    await expect(composer).toBeVisible();
    await expect(viewerZhouPage.getByTestId('review-sidebar-tab')).toBeVisible();
    await expect(composer.getByText(INTRO_SENTENCE, { exact: false })).toBeVisible();

    const body = viewerZhouPage.getByTestId('review-composer-body');
    await body.fill('Please tighten this sentence, it repeats itself. @');
    const mentionMenu = viewerZhouPage.getByTestId('review-mention-menu');
    await expect(mentionMenu).toBeVisible();
    await mentionMenu.getByRole('option', { name: /林知远/ }).click();
    await expect(viewerZhouPage.getByTestId('review-composer-body')).toHaveValue(
      /@林知远\s*$/,
    );

    // 3) Attach a suggested replacement so the writer can apply it in one click.
    await viewerZhouPage.getByTestId('review-composer-suggested-toggle').click();
    await viewerZhouPage
      .getByTestId('review-composer-suggested')
      .fill('Concepts define what something is.');
    await viewerZhouPage.getByTestId('review-composer-submit').click();

    // 4) The thread lands in the Review tab and the inspector/explorer badges count it.
    const threadCard = viewerZhouPage.getByTestId('review-thread-card');
    await expect(threadCard).toHaveCount(1);
    await expect(threadCard).toContainText('Please tighten this sentence');
    await expect(viewerZhouPage.getByTestId('inspector-review-badge')).toHaveText('1');

    await viewerZhouPage.getByTestId('review-filter-comments').click();
    await expect(viewerZhouPage.getByTestId('review-thread-card')).toHaveCount(1);
    await viewerZhouPage.getByTestId('review-filter-all').click();

    // `mentionedMe` is relative to the caller, so ask as the mentioned writer.
    const summary = await e2eServer.api.get<{
      summary: {
        totalOpen: number;
        mentionedMeOpen: number;
        byFile: Record<string, { open: number; mentionedMe: number }>;
      };
    }>(
      '/api/review/summary',
      { user: E2E_USERS.writerLin, manualId: manual.id, branch: manual.currentBranch },
    );
    expect(summary.summary.totalOpen).toBe(1);
    expect(summary.summary.mentionedMeOpen).toBe(1);
    expect(summary.summary.byFile[FULL_SYNTAX_CONCEPT]?.open).toBe(1);

    // 5) The explorer badge is what a writer sees before opening the topic.
    const files = new FilesPage(viewerZhouPage);
    await files.open();
    if (!(await files.row(FULL_SYNTAX_CONCEPT).isVisible())) await files.dir('topics').click();
    const treeBadge = files.row(FULL_SYNTAX_CONCEPT).getByTestId('file-review-badge');
    await expect(treeBadge).toBeVisible();
    await expect(treeBadge).toHaveText('1');

    // 6) Viewer comments are lock-free: nothing reached the shared worktree.
    const status = await readGitStatus(e2eServer, manual, E2E_USERS.viewerZhou);
    expect(status.isClean).toBe(true);
    expect(status.dirtyFiles).toEqual([]);
    expect(status.externalDirtyFiles).toEqual([]);
    expect(status.locks).toEqual([]);
    expect(status.userDrafts).toEqual([]);
  });

  test('writer records tracked changes, previews final/original and applies the SME suggestion', async ({
    e2eServer,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-writer'));

    const created = await e2eServer.api.post<{ thread: ReviewThreadView }>(
      '/api/review/threads',
      {
        filePath: FULL_SYNTAX_CONCEPT,
        anchor: {
          elementId: 'p_concept_intro',
          structuralPath: INTRO_STRUCTURAL_PATH,
          textQuote: INTRO_SENTENCE,
          quoteOffset: 0,
        },
        body: 'This sentence can be shorter.',
        suggestedText: 'Concepts define what something is.',
        mentionedUserIds: [E2E_USERS.writerLin],
      },
      { user: E2E_USERS.viewerZhou, manualId: manual.id, branch: manual.currentBranch },
    );
    expect(created.thread.status).toBe('open');

    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await editor.checkout();

    // The writer sees the SME thread and its badge before touching the content.
    await writerLinPage.getByTestId('inspector-tab-review').click();
    await expect(writerLinPage.getByTestId('review-thread-card')).toHaveCount(1);
    await expect(writerLinPage.getByTestId('inspector-review-badge')).toHaveText('1');

    // 1) Track Changes: an insertion and a deletion both become Oxygen PIs.
    const trackToggle = writerLinPage.getByTestId('track-changes-toggle');
    await trackToggle.click();
    await expect(trackToggle).toHaveAttribute('aria-pressed', 'true');

    await editor.focusFirstBodyParagraph();
    await editor.typeText('Tracked insertion.');
    await writerLinPage.keyboard.press('Enter');

    await editor.visualEditor.getByText(SECTIONDIV_TEXT, { exact: false }).first().click();
    await writerLinPage.keyboard.press('End');
    await editor.selectPreviousChars(SECTIONDIV_TEXT.length);
    await writerLinPage.keyboard.press('Backspace');

    await editor.setMode('source');
    const sourceXml = await editor.readSourceXml();
    expect(sourceXml).toContain('<?oxy_insert_start');
    expect(sourceXml).toContain('<?oxy_insert_end');
    expect(sourceXml).toContain('<?oxy_delete');
    expect(sourceXml).toContain('Tracked insertion.');
    expect(sourceXml).toContain(`content="${SECTIONDIV_TEXT}"`);

    // 2) Three-state preview: `final` drops deletions, `original` restores them and hides inserts.
    await editor.setMode('visual');
    await writerLinPage.getByTestId('review-display-mode-final').click();
    await expect(writerLinPage.getByTestId('review-readonly-preview')).toBeVisible();
    await expect(editor.visualEditor).toHaveAttribute('contenteditable', 'false');
    await expect(editor.visualEditor.locator('.dita-oxy-delete').first()).toBeHidden();
    await expect(editor.visualText()).resolves.toContain('Tracked insertion.');

    await writerLinPage.getByTestId('review-display-mode-original').click();
    await expect(writerLinPage.getByTestId('review-readonly-preview')).toBeVisible();
    await expect(editor.visualEditor.locator('.dita-oxy-delete-original').first()).toBeVisible();
    await expect(editor.visualEditor.locator('.dita-oxy-delete-original').first()).toHaveText(
      SECTIONDIV_TEXT,
    );
    // `original` means "before the revision": inserted text is invisible there.
    await expect(editor.visualEditor.locator('.dita-oxy-insert').first()).toBeHidden();

    await writerLinPage.getByTestId('review-display-mode-all').click();
    await expect(writerLinPage.getByTestId('review-readonly-preview')).toHaveCount(0);
    await expect(editor.visualEditor).toHaveAttribute('contenteditable', 'true');

    // 3) Apply the SME suggestion, then confirm the post-apply "mark as resolved" prompt.
    await writerLinPage.getByTestId('review-apply-suggestion').click();
    await expect(writerLinPage.getByTestId('review-applied-banner')).toBeVisible();
    await writerLinPage.getByTestId('review-applied-confirm').click();
    await expect(writerLinPage.getByTestId('review-applied-banner')).toHaveCount(0);
    await expect(editor.visualText()).resolves.toContain('Concepts define what something is.');

    await writerLinPage.getByTestId('review-filter-resolved').click();
    await expect(writerLinPage.getByTestId('review-thread-card')).toHaveCount(1);

    // Saving the draft is what keeps the review markup; it must not touch the SME thread itself.
    await editor.saveDraftIfDirty();
    const draft = await readFileAs(e2eServer, manual, FULL_SYNTAX_CONCEPT, E2E_USERS.writerLin);
    expect(draft).toContain('<?oxy_insert_start');
    expect(draft).toContain('Concepts define what something is.');
  });

  test('check-in "accept all tracked changes" commits XML without residual oxy PIs', async ({
    e2eServer,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-checkin'));
    const insertedText = 'Accepted-on-checkin sentence.';

    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await editor.checkout();

    const trackToggle = writerLinPage.getByTestId('track-changes-toggle');
    await trackToggle.click();
    await expect(trackToggle).toHaveAttribute('aria-pressed', 'true');
    await editor.focusFirstBodyParagraph();
    await editor.typeText(insertedText);

    await editor.visualEditor.getByText(SECTIONDIV_TEXT, { exact: false }).first().click();
    await writerLinPage.keyboard.press('End');
    await editor.selectPreviousChars(SECTIONDIV_TEXT.length);
    await writerLinPage.keyboard.press('Backspace');

    // The dialog reads the *server-side* draft, so flush the buffer first.
    await editor.saveDraft();

    await editor.openCheckinDialog();
    const dialog = writerLinPage.getByRole('dialog', {
      name: 'Check in the checked-out files',
    });
    await expect(dialog).toBeVisible();
    const banner = writerLinPage.getByTestId('checkin-review-banner');
    await expect(banner).toBeVisible();
    await expect(writerLinPage.getByTestId('checkin-review-change-summary')).toContainText('2');

    await writerLinPage.getByTestId('checkin-track-accept').check();
    await expect(writerLinPage.getByTestId('checkin-track-accept')).toBeChecked();
    await writerLinPage.getByTestId('checkin-message').fill('Accept tracked changes');
    const submit = writerLinPage.getByTestId('checkin-submit');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog).toBeHidden();

    // Another user reads the committed baseline: insertions accepted, deletions applied, no PIs.
    const committed = await readFileAs(
      e2eServer,
      manual,
      FULL_SYNTAX_CONCEPT,
      E2E_USERS.writerChen,
    );
    expect(committed).not.toContain('oxy_insert');
    expect(committed).not.toContain('oxy_delete');
    expect(committed).toContain(insertedText);
    expect(committed).not.toContain(SECTIONDIV_TEXT);

    const status = await readGitStatus(e2eServer, manual, E2E_USERS.writerLin);
    expect(status.isClean).toBe(true);
    expect(status.dirtyFiles).toEqual([]);
    expect(status.locks).toEqual([]);
  });

  test('renaming a commented topic migrates its SME threads', async ({
    e2eServer,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-rename'));
    const renamed = 'topics/full-concept-renamed.dita';

    const created = await e2eServer.api.post<{ thread: ReviewThreadView }>(
      '/api/review/threads',
      {
        filePath: FULL_SYNTAX_CONCEPT,
        anchor: {
          elementId: 'p_concept_intro',
          structuralPath: INTRO_STRUCTURAL_PATH,
          textQuote: INTRO_SENTENCE,
          quoteOffset: 0,
        },
        body: 'Keep this wording, please.',
      },
      { user: E2E_USERS.viewerZhou, manualId: manual.id, branch: manual.currentBranch },
    );

    const files = new FilesPage(writerLinPage);
    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    // A tracked rename is a Phase 13 draft edit, so the writer must hold the file lock first.
    await editor.checkout();
    await files.open();
    if (!(await files.row(FULL_SYNTAX_CONCEPT).isVisible())) await files.dir('topics').click();
    await files.rename(FULL_SYNTAX_CONCEPT, renamed);

    // Publishing the rename is what moves the thread: the migration runs on check-in.
    await checkinFiles(
      e2eServer,
      manual,
      [renamed],
      'Rename commented concept',
      E2E_USERS.writerLin,
    );

    const threads = await e2eServer.api.get<{ threads: ReviewThreadView[] }>(
      `/api/review/threads?filePath=${encodeURIComponent(renamed)}`,
      { user: E2E_USERS.viewerZhou, manualId: manual.id, branch: manual.currentBranch },
    );
    expect(threads.threads.map((thread) => thread.id)).toContain(created.thread.id);
    expect(threads.threads.every((thread) => thread.filePath === renamed)).toBe(true);

    const oldPathThreads = await e2eServer.api.get<{ threads: ReviewThreadView[] }>(
      `/api/review/threads?filePath=${encodeURIComponent(FULL_SYNTAX_CONCEPT)}`,
      { user: E2E_USERS.viewerZhou, manualId: manual.id, branch: manual.currentBranch },
    );
    expect(oldPathThreads.threads.some((thread) => thread.id === created.thread.id)).toBe(false);

    // The thread still resolves against the moved file, so the Review tab keeps showing it.
    await editor.open(manual.id, { branch: manual.currentBranch, topic: renamed });
    await writerLinPage.getByTestId('inspector-tab-review').click();
    await expect(writerLinPage.getByTestId('review-thread-card')).toHaveCount(1);
    await expect(writerLinPage.getByTestId('review-thread-card')).toContainText(
      'Keep this wording, please.',
    );
    await expect(writerLinPage.getByTestId('review-empty')).toHaveCount(0);
  });

  test('source-mode Oxygen comment PIs appear in the Review tab and survive the round-trip', async ({
    e2eServer,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-oxy'));
    const topicPath = 'topics/oxy-comment.dita';
    const commentedText = 'Commented by an external Oxygen reviewer.';
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="oxy_comment_concept" xml:lang="en-US">
  <title>Oxygen comment compatibility</title>
  <conbody>
    <p id="p_oxy_comment"><?oxy_comment_start author="Oxygen User" timestamp="20250101T101010Z" comment="Please double-check this."?>${commentedText}<?oxy_comment_end?></p>
  </conbody>
</concept>
`;

    // A brand-new file is written as the writer's own draft, then committed so the baseline is clean.
    await writeDraft(e2eServer, manual, topicPath, xml, E2E_USERS.writerLin);
    await checkinFiles(
      e2eServer,
      manual,
      [topicPath],
      'Add Oxygen-commented topic',
      E2E_USERS.writerLin,
    );

    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: topicPath });

    await editor.setMode('source');
    const sourceBefore = await editor.readSourceXml();
    expect(sourceBefore).toContain('<?oxy_comment_start');
    expect(sourceBefore).toContain('comment="Please double-check this."');
    expect(sourceBefore).toContain('<?oxy_comment_end?>');

    await editor.setMode('visual');
    await writerLinPage.getByTestId('inspector-tab-review').click();
    const xmlCard = writerLinPage.getByTestId('review-xml-comment-card');
    await expect(xmlCard).toHaveCount(1);
    await expect(xmlCard).toContainText('Please double-check this.');
    // The card is explicitly labelled as coming from the XML (not a SQLite SME thread).
    await expect(xmlCard.locator('.dita-review-badge.is-xml')).toBeVisible();
    await expect(xmlCard).toContainText(commentedText);

    // Switching back to Source must not have dropped or escaped the PIs.
    await editor.setMode('source');
    const sourceAfter = await editor.readSourceXml();
    expect(sourceAfter).toContain('<?oxy_comment_start author="Oxygen User"');
    expect(sourceAfter).toContain('<?oxy_comment_end?>');
    expect(sourceAfter).toContain(commentedText);
  });
});

/**
 * Phase 24 bugfix regressions.
 *
 *  - A read-only canvas must paint a real native selection: ProseMirror prevents `mousedown`, so
 *    without the DOM-selection sync a drag-select leaves `window.getSelection()` empty — no blue
 *    highlight and no `Cmd/Ctrl+C`, even though the "Add comment" bubble appears.
 *  - Consecutive Backspace / Delete must coalesce into ONE red strikethrough chip. Before the fix
 *    the 2nd Backspace destroyed the previous `oxy_delete` chip, so characters silently disappeared
 *    from the deletion record.
 */
test.describe('Phase 24 bugfix · read-only selection & consecutive deletions', () => {
  test.setTimeout(240_000);

  test('read-only drag-selection exposes a native highlight and the comment bubble', async ({
    e2eServer,
    viewerZhouPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-selection'));

    const editor = new EditorPage(viewerZhouPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await expect(editor.visualEditor).toHaveAttribute('contenteditable', 'false');

    const sentence = editor.visualEditor.getByText(INTRO_SENTENCE, { exact: false }).first();
    const box = await sentence.boundingBox();
    expect(box).not.toBeNull();
    const y = box!.y + box!.height / 2;
    await viewerZhouPage.mouse.move(box!.x + 2, y);
    await viewerZhouPage.mouse.down();
    await viewerZhouPage.mouse.move(box!.x + box!.width - 2, y, { steps: 12 });
    await viewerZhouPage.mouse.up();

    // The real regression: the browser selection is non-empty, so the native highlight is painted
    // and `Cmd/Ctrl+C` works.
    await expect
      .poll(async () => viewerZhouPage.evaluate(() => window.getSelection()?.toString() ?? ''))
      .not.toBe('');
    const nativeText = await viewerZhouPage.evaluate(
      () => window.getSelection()?.toString() ?? '',
    );
    expect(nativeText).toContain('Concepts explain what something is.');

    await expect(viewerZhouPage.getByTestId('readonly-add-comment')).toBeVisible();
  });

  test('consecutive Backspace and Delete keep every character in one merged chip', async ({
    e2eServer,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-repeat'));

    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await editor.checkout();

    const trackToggle = writerLinPage.getByTestId('track-changes-toggle');
    await trackToggle.click();
    await expect(trackToggle).toHaveAttribute('aria-pressed', 'true');

    // 4 consecutive Backspace keystrokes at the end of a paragraph.
    await editor.visualEditor.getByText(SECTIONDIV_TEXT, { exact: false }).first().click();
    await writerLinPage.keyboard.press('End');
    for (let press = 0; press < 4; press += 1) {
      await writerLinPage.keyboard.press('Backspace');
    }

    // 3 consecutive Delete keystrokes at the start of another paragraph.
    const secondSection = 'Second division, second section.';
    await editor.visualEditor
      .getByText(secondSection, { exact: false })
      .first()
      .click({ clickCount: 3 });
    // A triple click selects the whole paragraph; ArrowLeft collapses that selection to its start,
    // which puts the caret exactly before the first character (Home would hit the block boundary).
    await writerLinPage.keyboard.press('ArrowLeft');
    for (let press = 0; press < 3; press += 1) {
      await writerLinPage.keyboard.press('Delete');
    }

    const chips = editor.visualEditor.locator('.dita-oxy-delete');
    await expect(chips).toHaveCount(2);
    // Backspace deletes right-to-left, Delete left-to-right; both keep document order.
    await expect(chips.nth(0)).toHaveText('aph.');
    await expect(chips.nth(1)).toHaveText('Sec');
    // Nothing was lost: the chips render the deleted characters, so the paragraph reads unchanged.
    await expect(editor.visualText()).resolves.toContain(SECTIONDIV_TEXT);
    await expect(editor.visualText()).resolves.toContain(secondSection);

    await editor.setMode('source');
    const source = await editor.readSourceXml();
    expect(source.match(/oxy_delete/g)).toHaveLength(2);
    expect(source).toContain('content="aph."');
    expect(source).toContain('content="Sec"');
    // Oxygen PI syntax stays valid: no nested marker inside the `content` attribute.
    expect(source).not.toMatch(/content="[^"]*oxy_/);

    await editor.setMode('visual');
    await expect(editor.visualEditor.locator('.dita-oxy-delete')).toHaveCount(2);
    await expect(
      editor.visualEditor.locator('.dita-oxy-delete').nth(0),
    ).toHaveText('aph.');
  });
});

/**
 * Phase 24 QA defects D1 (`track-changes-plugin.ts`) and D2 (`use-visual-editor-view.ts`).
 *
 *  - D1: with Track Changes ON, a keystroke that lands next to a revision chip used to be spent on
 *    stepping over the chip, so `Backspace`×4 + `Delete`×3 deleted only 6 of 7 characters.
 *  - D2: in a read-only canvas a new drag that started while a selection already existed inherited
 *    the stale ProseMirror anchor (`MouseDown.mightDrag` → `isInSelection()`), which over-extended
 *    to the whole textblock or collapsed to a caret.
 */
test.describe('Phase 24 bugfix · QA defects D1 (swallowed keystroke) and D2 (read-only re-drag)', () => {
  test.setTimeout(240_000);

  /** Text of the browser selection, whitespace-normalised. */
  const selectedText = (page: Page): Promise<string> =>
    page.evaluate(() => (window.getSelection()?.toString() ?? '').replace(/\s+/g, ' ').trim());

  interface PhraseGeometry {
    left: number;
    right: number;
    top: number;
    bottom: number;
    /** x inside the first character's left half: `posAtCoords` snaps to the boundary before it. */
    startX: number;
    /** x inside the last character's right half: snaps to the boundary after it. */
    endX: number;
  }

  /**
   * Viewport box of `phrase` inside the visual canvas, resolved through DOM text nodes (the phrase
   * may span several PM text nodes, so `getByText` is not reliable here).
   */
  const phraseGeometry = (page: Page, phrase: string): Promise<PhraseGeometry | null> =>
    page.evaluate((text) => {
      const root = document.querySelector('.dita-prosemirror-doc');
      if (!root) return null;
      const spans: { node: Text; start: number; end: number }[] = [];
      let full = '';
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let current = walker.nextNode(); current; current = walker.nextNode()) {
        const textNode = current as Text;
        spans.push({ node: textNode, start: full.length, end: full.length + textNode.data.length });
        full += textNode.data;
      }
      const index = full.indexOf(text);
      if (index < 0) return null;
      const at = (offset: number): { node: Text; offset: number } | null => {
        for (const span of spans) {
          if (offset >= span.start && offset <= span.end) {
            return { node: span.node, offset: offset - span.start };
          }
        }
        return null;
      };
      const from = at(index);
      const to = at(index + text.length);
      if (!from || !to) return null;
      const rectFor = (start: number, end: number): DOMRect => {
        const a = at(start);
        const b = at(end);
        if (!a || !b) return new DOMRect(0, 0, 0, 0);
        const range = document.createRange();
        range.setStart(a.node, a.offset);
        range.setEnd(b.node, b.offset);
        return range.getBoundingClientRect();
      };
      const rect = rectFor(index, index + text.length);
      const firstChar = rectFor(index, index + 1);
      const lastChar = rectFor(index + text.length - 1, index + text.length);
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        // A quarter inside each end character: `posAtCoords` resolves an exact glyph edge
        // ambiguously (the period of `... is.` used to be swallowed by `right - 2`).
        startX: firstChar.left + firstChar.width * 0.25,
        endX: lastChar.left + lastChar.width * 0.75,
      };
    }, phrase);

  /** Real pointer drag inside `geometry`; `rtl` drags right-to-left (focus before anchor). */
  const dragWithin = async (page: Page, geometry: PhraseGeometry, rtl = false): Promise<void> => {
    const y = (geometry.top + geometry.bottom) / 2;
    const startX = rtl ? geometry.endX : geometry.startX;
    const endX = rtl ? geometry.startX : geometry.endX;
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(endX, y, { steps: 12 });
    await page.mouse.up();
  };

  interface BubbleGeometry {
    bubble: { top: number; left: number } | null;
    selection: { top: number; left: number; right: number } | null;
  }

  const bubbleGeometry = (page: Page): Promise<BubbleGeometry> =>
    page.evaluate(() => {
      const host = document.querySelector('.dita-readonly-comment-bubble') as HTMLElement | null;
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      const selectionRect = range?.getBoundingClientRect() ?? null;
      const bubbleRect = host?.getBoundingClientRect() ?? null;
      return {
        bubble: bubbleRect ? { top: bubbleRect.top, left: bubbleRect.left } : null,
        selection: selectionRect
          ? { top: selectionRect.top, left: selectionRect.left, right: selectionRect.right }
          : null,
      };
    });

  test('Backspace×4 then Delete×3 deletes all 7 characters into one oxy_delete chip', async ({
    e2eServer,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-d1-keystrokes'));

    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await editor.checkout();

    const trackToggle = writerLinPage.getByTestId('track-changes-toggle');
    await trackToggle.click();
    await expect(trackToggle).toHaveAttribute('aria-pressed', 'true');

    // Park the caret in the *middle* of the paragraph: `End` then five `ArrowLeft` puts it right
    // before `raph.`, so the four Backspaces leave a chip with text on both sides — that is the
    // state where the following `Delete` used to be swallowed by the chip.
    await editor.visualEditor.getByText(SECTIONDIV_TEXT, { exact: false }).first().click();
    await writerLinPage.keyboard.press('End');
    for (let press = 0; press < 5; press += 1) await writerLinPage.keyboard.press('ArrowLeft');
    for (let press = 0; press < 4; press += 1) await writerLinPage.keyboard.press('Backspace');
    for (let press = 0; press < 3; press += 1) await writerLinPage.keyboard.press('Delete');

    const chips = editor.visualEditor.locator('.dita-oxy-delete');
    await expect(chips).toHaveCount(1);
    // `arag` from the four Backspaces + `rap` from the three Deletes: all seven characters in ONE
    // coalesced chip. Before the fix the first Delete was spent stepping over the chip, so the chip
    // only ever held `arag` and the paragraph was left one character too long.
    await expect(chips.nth(0)).toHaveText('aragrap');
    await expect(editor.visualText()).resolves.toContain(SECTIONDIV_TEXT);

    await editor.setMode('source');
    const source = await editor.readSourceXml();
    expect(source.match(/oxy_delete/g)).toHaveLength(1);
    expect(source).toContain('content="aragrap"');
  });

  test('read-only re-drag starts a fresh anchor: different phrase, same phrase, RTL', async ({
    e2eServer,
    viewerZhouPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-d2-redrag'));

    const editor = new EditorPage(viewerZhouPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await expect(editor.visualEditor).toHaveAttribute('contenteditable', 'false');

    const bubble = viewerZhouPage.getByTestId('readonly-add-comment');

    // 1) First drag: phrase A selects exactly A and the bubble appears next to it.
    const firstGeometry = await phraseGeometry(viewerZhouPage, INTRO_SENTENCE);
    expect(firstGeometry).not.toBeNull();
    await dragWithin(viewerZhouPage, firstGeometry!);
    await expect.poll(() => selectedText(viewerZhouPage)).toBe(INTRO_SENTENCE);
    await expect(bubble).toBeVisible();
    const firstBubble = await bubbleGeometry(viewerZhouPage);
    expect(firstBubble.selection).not.toBeNull();
    expect(firstBubble.bubble).not.toBeNull();
    expect(Math.abs(firstBubble.bubble!.top - firstBubble.selection!.top)).toBeLessThan(80);

    // 2) Without clicking away, drag a DIFFERENT phrase B: the selection must be exactly B, never
    //    the whole paragraph, and the bubble must follow B.
    const secondGeometry = await phraseGeometry(viewerZhouPage, SECOND_SENTENCE);
    expect(secondGeometry).not.toBeNull();
    await dragWithin(viewerZhouPage, secondGeometry!);
    await expect.poll(() => selectedText(viewerZhouPage)).toBe(SECOND_SENTENCE);
    await expect(bubble).toBeVisible();
    const secondBubble = await bubbleGeometry(viewerZhouPage);
    expect(secondBubble.selection).not.toBeNull();
    expect(secondBubble.bubble).not.toBeNull();
    expect(Math.abs(secondBubble.bubble!.top - secondBubble.selection!.top)).toBeLessThan(80);
    // Anchored on B, not parked at the paragraph (or article) start.
    expect(secondBubble.bubble!.left).toBeGreaterThanOrEqual(secondBubble.selection!.left - 4);
    expect(secondBubble.bubble!.left).toBeLessThanOrEqual(secondBubble.selection!.right + 60);

    // 3) Re-drag the SAME phrase without clicking away: this press starts inside the existing
    //    selection, which is exactly the `mightDrag`/`isInSelection()` trap — it used to collapse
    //    to a caret and hide the bubble.
    await dragWithin(viewerZhouPage, secondGeometry!);
    await expect.poll(() => selectedText(viewerZhouPage)).toBe(SECOND_SENTENCE);
    await expect(bubble).toBeVisible();
    const reDragBubble = await bubbleGeometry(viewerZhouPage);
    expect(reDragBubble.selection).not.toBeNull();
    expect(reDragBubble.bubble).not.toBeNull();
    expect(Math.abs(reDragBubble.bubble!.top - reDragBubble.selection!.top)).toBeLessThan(80);

    // 4) A right-to-left drag over the same phrase keeps a non-empty selection and the bubble.
    await dragWithin(viewerZhouPage, secondGeometry!, true);
    await expect.poll(() => selectedText(viewerZhouPage)).toBe(SECOND_SENTENCE);
    await expect(bubble).toBeVisible();

    // 5) A plain click (no drag) still collapses the selection and hides the bubble — the fix must
    //    not leave a stale ProseMirror selection behind the native one.
    await viewerZhouPage.mouse.click(
      firstGeometry!.startX,
      (firstGeometry!.top + firstGeometry!.bottom) / 2,
    );
    await expect.poll(() => selectedText(viewerZhouPage)).toBe('');
    await expect(bubble).toBeHidden();

    // 6) The read-only document stayed immutable: no lock, no draft, clean worktree.
    const status = await readGitStatus(e2eServer, manual, E2E_USERS.viewerZhou);
    expect(status.isClean).toBe(true);
    expect(status.dirtyFiles).toEqual([]);
    expect(status.locks).toEqual([]);
    expect(status.userDrafts).toEqual([]);
  });
});

/**
 * Phase 24 bugfix · bubble anchoring, identity switch and card locating.
 *
 *  - The read-only "Add comment" bubble and the Oxygen popover are `position: fixed` (they are fed
 *    *viewport* coordinates by `coordsAtPos`), so a scrolled canvas must not push them away from
 *    the selected text;
 *  - a thread created from a read-only selection highlights **only the quote**, never the whole
 *    article (a `<p>` without `@id` used to resolve up to the `<concept>` root);
 *  - switching identity must re-evaluate `@我` live instead of reusing the previous user's cached
 *    `mentionedMe`, and a thread without `suggestedText` still offers「AI 按批注修改」;
 *  - clicking a comment card (or its avatar) locates the anchor **without** dropping a Visual-mode
 *    user into XML Source mode.
 */
test.describe('Phase 24 bugfix · bubble anchoring & review card locating', () => {
  test.setTimeout(240_000);

  test('read-only comment bubble stays fixed to the selection and highlights only the quote', async ({
    e2eServer,
    viewerZhouPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-bubble'));

    const editor = new EditorPage(viewerZhouPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await expect(editor.visualEditor).toHaveAttribute('contenteditable', 'false');

    // Drag a short run inside the first line: a partial quote is what makes the "whole article"
    // regression visible (`.selectText()` would select the entire paragraph element instead).
    const paragraph = editor.visualEditor.getByText(INTRO_SENTENCE, { exact: false }).first();
    const paragraphBox = await paragraph.boundingBox();
    expect(paragraphBox).not.toBeNull();
    const dragY = paragraphBox!.y + Math.min(paragraphBox!.height / 2, 12);
    await viewerZhouPage.mouse.move(paragraphBox!.x + 2, dragY);
    await viewerZhouPage.mouse.down();
    await viewerZhouPage.mouse.move(paragraphBox!.x + 140, dragY, { steps: 12 });
    await viewerZhouPage.mouse.up();

    const bubble = viewerZhouPage.getByTestId('readonly-add-comment');
    await expect(bubble).toBeVisible();
    const selectedQuote = (
      await viewerZhouPage.evaluate(() => window.getSelection()?.toString() ?? '')
    )
      .replace(/\s+/g, ' ')
      .trim();
    expect(selectedQuote.length).toBeGreaterThan(8);
    await viewerZhouPage.mouse.move(400, 400);

    interface BubbleGeometry {
      position: string | null;
      bubbleTop: number | null;
      bubbleLeft: number | null;
      selectionTop: number | null;
      selectionLeft: number | null;
      viewportWidth: number;
    }
    const measure = async (): Promise<BubbleGeometry> =>
      viewerZhouPage.evaluate(() => {
        const button = document.querySelector('[data-testid="readonly-add-comment"]');
        const host = button?.closest('.dita-readonly-comment-bubble') as HTMLElement | null;
        const selection = window.getSelection();
        const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        const selectionRect = range?.getClientRects()[0] ?? null;
        const bubbleRect = host?.getBoundingClientRect() ?? null;
        return {
          position: host ? getComputedStyle(host).position : null,
          bubbleTop: bubbleRect ? bubbleRect.top : null,
          bubbleLeft: bubbleRect ? bubbleRect.left : null,
          selectionTop: selectionRect ? selectionRect.top : null,
          selectionLeft: selectionRect ? selectionRect.left : null,
          viewportWidth: window.innerWidth,
        };
      });

    const before = await measure();
    // `absolute` inside the scroller put the bubble at document coordinates, i.e. far below the
    // text as soon as the canvas was scrolled: the regression this pins.
    expect(before.position).toBe('fixed');
    expect(before.bubbleTop).not.toBeNull();
    expect(before.selectionTop).not.toBeNull();
    expect(Math.abs(before.bubbleTop! - before.selectionTop!)).toBeLessThan(80);
    expect(before.bubbleLeft!).toBeGreaterThanOrEqual(0);
    expect(before.bubbleLeft!).toBeLessThanOrEqual(before.viewportWidth - 100);

    // Scrolling the canvas must drag the bubble along with the (fixed-position) selection rect.
    await viewerZhouPage.mouse.move(800, 500);
    await viewerZhouPage.mouse.wheel(0, 320);
    await expect
      .poll(async () => {
        const after = await measure();
        if (after.bubbleTop === null || after.selectionTop === null) return Number.POSITIVE_INFINITY;
        return Math.abs(after.bubbleTop - after.selectionTop);
      })
      .toBeLessThan(80);

    // Comment on the selection: the resulting anchor must cover the quote only.
    await bubble.click();
    const composer = viewerZhouPage.getByTestId('review-comment-composer');
    await expect(composer).toBeVisible();
    await viewerZhouPage.getByTestId('review-composer-body').fill('Please tighten this sentence.');
    await viewerZhouPage.getByTestId('review-composer-submit').click();
    await expect(viewerZhouPage.getByTestId('review-thread-card')).toHaveCount(1);

    const anchors = viewerZhouPage.locator('.dita-sme-anchor');
    await expect(anchors.first()).toBeVisible();
    const anchorText = (await anchors.allTextContents())
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    // The highlight must cover the dragged run — never the enclosing `<p>`, and never the whole
    // `<concept>` (the old root fallback painted `1..doc.content.size`).
    expect(anchorText).toBe(selectedQuote);
    expect(anchorText).not.toContain('Section division paragraph.');
    expect(anchorText).not.toContain('Concept with Nested Divisions');
    expect(anchorText.length).toBeLessThanOrEqual(INTRO_SENTENCE.length + 8);
    const anchorBox = await anchors.first().boundingBox();
    expect(anchorBox).not.toBeNull();
    expect(anchorBox!.height).toBeLessThan(120);
  });

  test('an @mentioned writer is matched live, gets the AI button and locates the anchor in Visual mode', async ({
    e2eServer,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-mention-locate'));

    // No `suggestedText`: the AI action must still be offered, and applying must not be.
    await e2eServer.api.post<{ thread: ReviewThreadView }>(
      '/api/review/threads',
      {
        filePath: FULL_SYNTAX_CONCEPT,
        anchor: {
          elementId: 'p_concept_intro',
          structuralPath: INTRO_STRUCTURAL_PATH,
          textQuote: INTRO_SENTENCE,
          quoteOffset: 0,
        },
        body: 'This sentence can be shorter.',
        mentionedUserIds: [E2E_USERS.writerLin],
      },
      { user: E2E_USERS.viewerZhou, manualId: manual.id, branch: manual.currentBranch },
    );

    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });

    // Switching identity reloads the workspace in place (no page reload), so the review cache is
    // reused: that is exactly the stale-`mentionedMe` path this test pins.
    const openReviewPanel = async (): Promise<void> => {
      try {
        await expect(writerLinPage.getByTestId('inspector-tab-review')).toBeVisible({
          timeout: 15_000,
        });
      } catch {
        await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
      }
      await writerLinPage.getByTestId('inspector-tab-review').click();
      await expect(writerLinPage.getByTestId('review-sidebar-tab')).toBeVisible();
    };

    await openReviewPanel();
    await expect(writerLinPage.getByTestId('review-thread-card')).toHaveCount(1);

    // The identity switcher lives in the header settings popover (`header-settings-button`).
    const settingsButton = writerLinPage.getByTestId('header-settings-button');
    const switchIdentity = async (userId: string): Promise<void> => {
      if ((await settingsButton.getAttribute('aria-expanded')) !== 'true') {
        await settingsButton.click();
      }
      const select = writerLinPage.getByRole('combobox', { name: 'Switch the current identity' });
      await expect(select).toBeVisible();
      await select.selectOption(userId);
      await expect
        .poll(async () =>
          writerLinPage.evaluate(() => window.localStorage.getItem('dita.currentUserId')),
        )
        .toBe(userId);
      if ((await settingsButton.getAttribute('aria-expanded')) === 'true') {
        await settingsButton.click();
      }
    };

    await switchIdentity(E2E_USERS.writerChen);
    await openReviewPanel();
    await writerLinPage.getByTestId('review-filter-mentions').click();
    await expect(writerLinPage.getByTestId('review-empty')).toBeVisible();

    await switchIdentity(E2E_USERS.writerLin);
    await openReviewPanel();

    await writerLinPage.getByTestId('review-filter-mentions').click();
    const mentionedCard = writerLinPage.getByTestId('review-thread-card');
    await expect(mentionedCard).toHaveCount(1);
    await expect(mentionedCard).toContainText('This sentence can be shorter.');
    await expect(mentionedCard.locator('.dita-review-badge.is-mention')).toBeVisible();

    // A `writer` sees the AI action before checkout and without any literal suggestion.
    const aiRewrite = mentionedCard.getByTestId('review-ai-rewrite');
    await expect(aiRewrite).toBeVisible();
    await expect(aiRewrite).toBeEnabled();
    await expect(mentionedCard.getByTestId('review-apply-suggestion')).toHaveCount(0);

    // Clicking the comment body locates the anchor and keeps the user in Visual mode.
    await mentionedCard.getByTestId('review-thread-body').click();
    await expect(writerLinPage.getByTestId('header-mode-visual')).toHaveAttribute(
      'data-active',
      'true',
    );
    await expect(editor.sourceEditor).toHaveCount(0);
    await expect(editor.visualEditor).toBeVisible();
    await expect(writerLinPage.locator('.dita-sme-anchor.dita-review-active')).toHaveCount(1);
    await expect
      .poll(async () => writerLinPage.evaluate(() => window.getSelection()?.toString() ?? ''))
      .toContain('Concepts explain what something is.');

    // The author avatar is the second locate affordance and must behave identically.
    await writerLinPage.getByTestId('review-filter-mentions').click();
    await mentionedCard.locator('.dita-review-locate').click();
    await expect(writerLinPage.getByTestId('header-mode-visual')).toHaveAttribute(
      'data-active',
      'true',
    );
    await expect(editor.sourceEditor).toHaveCount(0);
  });
});

/**
 * Phase 24 bugfix · an SME comment on an **id-less** paragraph must stay anchored when the writer
 * rewrites that paragraph in place.
 *
 * Before the fix `resolveReviewAnchorInXml()` required an exact quote at every level, so the sidebar
 * flipped the card to `锚点已失效` as soon as the quoted text changed, even though the `<p>` was still
 * at the same structural path. `resolveReviewAnchorInPmDoc()` had the opposite bias: it returned the
 * whole block *before* trying the quote fallback.
 */
test.describe('Phase 24 bugfix · review anchor survives in-place paragraph edits', () => {
  test.setTimeout(240_000);

  test('an id-less paragraph keeps its comment card anchored after an in-place rewrite', async ({
    e2eServer,
    viewerZhouPage,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-anchor-in-place'));
    const newTail = 'Scope sentence from the writer.';

    // 1) The SME drags a run inside the id-less `<p>` of `sectiondiv` and comments on it.
    const viewer = new EditorPage(viewerZhouPage);
    await viewer.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await expect(viewer.visualEditor).toHaveAttribute('contenteditable', 'false');

    const paragraph = viewer.visualEditor.getByText(SECTIONDIV_TEXT, { exact: false }).first();
    const paragraphBox = await paragraph.boundingBox();
    expect(paragraphBox).not.toBeNull();
    const dragY = paragraphBox!.y + Math.min(paragraphBox!.height / 2, 12);
    await viewerZhouPage.mouse.move(paragraphBox!.x + 2, dragY);
    await viewerZhouPage.mouse.down();
    await viewerZhouPage.mouse.move(paragraphBox!.x + paragraphBox!.width - 2, dragY, { steps: 12 });
    await viewerZhouPage.mouse.up();

    const bubble = viewerZhouPage.getByTestId('readonly-add-comment');
    await expect(bubble).toBeVisible();
    const selectedQuote = (
      await viewerZhouPage.evaluate(() => window.getSelection()?.toString() ?? '')
    ).replace(/\s+/g, ' ');
    expect(selectedQuote.trim().length).toBeGreaterThan(4);
    await viewerZhouPage.mouse.move(400, 400);

    await bubble.click();
    await expect(viewerZhouPage.getByTestId('review-comment-composer')).toBeVisible();
    await viewerZhouPage
      .getByTestId('review-composer-body')
      .fill('Please reword this clause, it is vague.');
    await viewerZhouPage.getByTestId('review-composer-submit').click();
    const viewerCard = viewerZhouPage.getByTestId('review-thread-card');
    await expect(viewerCard).toHaveCount(1);
    await expect(viewerCard).not.toHaveClass(/is-orphaned/);

    // 2) The writer checks the topic out and replaces the quoted run in place, with Track Changes on
    //    so the paragraph also carries `<?oxy_delete?>` / `<?oxy_insert_*?>` PIs.
    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await editor.checkout();
    await writerLinPage.getByTestId('inspector-tab-review').click();

    const card = writerLinPage.getByTestId('review-thread-card');
    await expect(card).toHaveCount(1);
    await expect(card).not.toHaveClass(/is-orphaned/);

    const trackToggle = writerLinPage.getByTestId('track-changes-toggle');
    await trackToggle.click();
    await expect(trackToggle).toHaveAttribute('aria-pressed', 'true');

    await editor.visualEditor.getByText(SECTIONDIV_TEXT, { exact: false }).first().click();
    await writerLinPage.keyboard.press('End');
    await editor.selectPreviousChars(selectedQuote.trim().length);
    // Deleting the selection first (then typing) is the pace a human works at; a bare `insertText`
    // over a tracked selection drops the first character.
    await writerLinPage.keyboard.press('Backspace');
    await editor.typeText(newTail);

    // The paragraph really changed and the replacement became review markup.
    await expect(editor.visualText()).resolves.toContain(newTail);
    await editor.setMode('source');
    const sourceXml = await editor.readSourceXml();
    expect(sourceXml).toContain('<?oxy_insert_start');
    expect(sourceXml).toContain('<?oxy_delete');
    await editor.setMode('visual');

    // 3) THE REGRESSION: the card must not flip to `锚点已失效`.
    await expect(card).not.toHaveClass(/is-orphaned/, { timeout: 15_000 });
    await expect(card).not.toContainText('锚点已失效');
    await expect(card).not.toContainText('Anchor orphaned');

    // 4) The Visual highlight stays scoped to the edited paragraph — never the enclosing
    //    `<section>`/`<concept>`.
    const anchors = writerLinPage.locator('.dita-sme-anchor');
    await expect(anchors.first()).toBeVisible();
    const anchorText = (await anchors.allTextContents())
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    expect(anchorText).toContain(newTail);
    expect(anchorText).not.toContain('Section paragraph inside a conbody division');
    expect(anchorText).not.toContain('Concept with Nested Divisions');
    expect(anchorText.length).toBeLessThanOrEqual(newTail.length + SECTIONDIV_TEXT.length);

    // 5) Clicking the card still locates the thread in Visual mode.
    await card.getByTestId('review-thread-body').click();
    await expect(writerLinPage.getByTestId('header-mode-visual')).toHaveAttribute(
      'data-active',
      'true',
    );
    // The located range covers text *and* the review PIs, so the decoration is split over several
    // inline nodes: assert the highlighted text, not a single decoration element.
    const active = writerLinPage.locator('.dita-sme-anchor.dita-review-active');
    await expect(active.first()).toBeVisible();
    const activeText = (await active.allTextContents()).join('').replace(/\s+/g, ' ').trim();
    expect(activeText).toContain(newTail);
  });
});

/**
 * Phase 24 bugfix · an SME comment on `<shortdesc>` must stay anchored when the writer rewrites the
 * short description in place and checks the topic in.
 *
 * `XML_NON_ANCHORABLE_TAGS` used to blacklist `<shortdesc>`, so `resolveReviewAnchorInXml()` flipped
 * the card to `锚点已失效` as soon as the reviewed sentence changed — even though the `<shortdesc>`
 * was still at `/concept[0]/shortdesc[0]` and the Visual resolver kept the highlight. This is the
 * user's exact flow: AI 按批注修改 → 查看差异 → 应用 → 签入.
 */
test.describe('Phase 24 bugfix · review anchor survives an in-place <shortdesc> rewrite', () => {
  test.setTimeout(240_000);

  const SHORTDESC_TEXT = 'Concept bodies nest divisions down to a section division.';
  const SHORTDESC_REWRITE = 'Concept bodies now nest divisions down to a section division, for authors.';

  test('a comment on <shortdesc> stays anchored across the rewrite and the check-in', async ({
    e2eServer,
    viewerZhouPage,
    writerLinPage,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('phase24-shortdesc'));

    // 1) The SME selects the whole `<shortdesc>` in the read-only canvas and comments on it.
    const viewer = new EditorPage(viewerZhouPage);
    await viewer.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await expect(viewer.visualEditor).toHaveAttribute('contenteditable', 'false');

    const shortdesc = viewer.visualEditor.locator('[data-dita-tag="shortdesc"]').first();
    await expect(shortdesc).toContainText(SHORTDESC_TEXT);
    await shortdesc.selectText();
    await viewerZhouPage.mouse.move(400, 400);

    const bubble = viewerZhouPage.getByTestId('readonly-add-comment');
    await expect(bubble).toBeVisible();
    await bubble.click();
    await expect(viewerZhouPage.getByTestId('review-comment-composer')).toBeVisible();
    await viewerZhouPage
      .getByTestId('review-composer-body')
      .fill('Please mention what this means for authors.');
    await viewerZhouPage.getByTestId('review-composer-submit').click();

    const viewerCard = viewerZhouPage.getByTestId('review-thread-card');
    await expect(viewerCard).toHaveCount(1);
    await expect(viewerCard).not.toHaveClass(/is-orphaned/);

    // The thread really targets `<shortdesc>` (not the topic root).
    const threads = await e2eServer.api.get<{
      threads: Array<{ anchor: { structuralPath: string; textQuote: string } }>;
    }>('/api/review/threads', {
      user: E2E_USERS.writerLin,
      manualId: manual.id,
      branch: manual.currentBranch,
    });
    expect(threads.threads[0]?.anchor.structuralPath).toBe('/concept[0]/shortdesc[0]');
    expect(threads.threads[0]?.anchor.textQuote).toBe(SHORTDESC_TEXT);

    // 2) The writer checks the topic out and rewrites the short description in place.
    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await editor.checkout();
    await writerLinPage.getByTestId('inspector-tab-review').click();

    const card = writerLinPage.getByTestId('review-thread-card');
    await expect(card).toHaveCount(1);
    await expect(card).not.toHaveClass(/is-orphaned/);

    const writerShortdesc = editor.visualEditor.locator('[data-dita-tag="shortdesc"]').first();
    await expect(writerShortdesc).toContainText(SHORTDESC_TEXT);
    // The shortdesc wraps in the narrow split pane, so `End` alone stops at the first visual line:
    // click the block's bottom-right corner to land the caret on the last line's end.
    const box = await writerShortdesc.boundingBox();
    if (!box) throw new Error('shortdesc is not visible');
    await writerShortdesc.click({ position: { x: box.width - 4, y: box.height - 4 } });
    await writerLinPage.keyboard.press('End');
    await editor.selectPreviousChars(SHORTDESC_TEXT.length);
    const selected = (
      await writerLinPage.evaluate(() => window.getSelection()?.toString() ?? '')
    )
      .replace(/\s+/g, ' ')
      .trim();
    expect(selected).toBe(SHORTDESC_TEXT);
    await writerLinPage.keyboard.press('Backspace');
    await editor.typeText(SHORTDESC_REWRITE);

    await expect(editor.visualText()).resolves.toContain(SHORTDESC_REWRITE);
    // The rewrite really happened *inside* `<shortdesc>` (no title merge, no new paragraph).
    await editor.setMode('source');
    expect(await editor.readSourceXml()).toContain(
      `<shortdesc>${SHORTDESC_REWRITE}</shortdesc>`,
    );
    await editor.setMode('visual');

    // 3) The card must not flip to `锚点已失效` for the *rewritten* shortdesc.
    await expect(card).not.toHaveClass(/is-orphaned/, { timeout: 15_000 });
    await expect(card).not.toContainText('锚点已失效');
    await expect(card).not.toContainText('Anchor orphaned');

    // 4) Check in — the baseline now carries the rewritten `<shortdesc>`.
    await editor.saveDraft();
    await editor.openCheckinDialog();
    const dialog = writerLinPage.getByRole('dialog', {
      name: 'Check in the checked-out files',
    });
    await expect(dialog).toBeVisible();
    await writerLinPage.getByTestId('checkin-message').fill('Rewrite shortdesc');
    await writerLinPage.getByTestId('checkin-submit').click();
    await expect(dialog).toBeHidden();

    const committed = await readFileAs(
      e2eServer,
      manual,
      FULL_SYNTAX_CONCEPT,
      E2E_USERS.writerChen,
    );
    expect(committed).toContain(SHORTDESC_REWRITE);

    // 5) THE REGRESSION: after check-in the card is still anchored, not `锚点已失效`.
    await expect(card).not.toHaveClass(/is-orphaned/, { timeout: 20_000 });
    await expect(card).not.toContainText('锚点已失效');
    await expect(card).not.toContainText('Anchor orphaned');

    // 6) Clicking the card locates the rewritten `<shortdesc>` in Visual mode, bounded to it.
    await card.getByTestId('review-thread-body').click();
    await expect(writerLinPage.getByTestId('header-mode-visual')).toHaveAttribute(
      'data-active',
      'true',
    );
    const active = writerLinPage.locator('.dita-sme-anchor.dita-review-active');
    await expect(active.first()).toBeVisible();
    const activeText = (await active.allTextContents()).join('').replace(/\s+/g, ' ').trim();
    expect(activeText).toContain(SHORTDESC_REWRITE);
    expect(activeText).not.toContain('Concept with Nested Divisions');
  });
});
