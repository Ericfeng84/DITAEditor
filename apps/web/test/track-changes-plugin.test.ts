// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { pmDocToXml, xmlToPmDoc } from '@dita/core';
import {
  acceptAllReviewChanges,
  buildOxyCommentTransaction,
  buildTrackedEdit,
  createReviewPlugin,
  rejectAllReviewChanges,
  scanReviewPis,
} from '../src/editor/visual/track-changes-plugin.js';

/**
 * Phase 24 Stage 3 — Track Changes stay inside the existing `xml_pi_inline` nodes (zero schema
 * marks), so these tests assert on the serialized XML rather than on ProseMirror marks. That is
 * exactly what keeps the round-trip lossless and the Git diff minimal.
 */

const TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="intro"><title>Intro</title><body><p>Hello world</p></body></topic>`;

function stateFor(xml: string): EditorState {
  return EditorState.create({ doc: xmlToPmDoc(xml).pmDoc });
}

/** Position of `needle` inside the first text block that contains it. */
function textRange(state: EditorState, needle: string): { from: number; to: number } {
  let hit: { from: number; to: number } | null = null;
  state.doc.descendants((node, pos) => {
    if (hit || !node.isText || !node.text) return true;
    const index = node.text.indexOf(needle);
    if (index === -1) return true;
    hit = { from: pos + index, to: pos + index + needle.length };
    return false;
  });
  if (!hit) throw new Error(`text not found: ${needle}`);
  return hit as { from: number; to: number };
}

describe('Phase 24 track-changes transactions', () => {
  it('wraps inserted text in an oxy_insert pair', () => {
    const state = stateFor(TOPIC_XML);
    const { from } = textRange(state, 'Hello');
    const tr = buildTrackedEdit(state, from, from, 'Big ', { author: 'Ann' });
    expect(tr).not.toBeNull();

    const xml = pmDocToXml(tr!.doc);
    expect(xml).toContain('oxy_insert_start');
    expect(xml).toContain('oxy_insert_end');
    // The PI pair splits the text node, so assert on the serialized revision shape instead.
    expect(xml).toMatch(/oxy_insert_start[^>]*\?>Big <\?oxy_insert_end\?>Hello world/);
    // Lossless preamble: declaration + DOCTYPE survive a revision edit.
    expect(xml).toContain('<!DOCTYPE topic PUBLIC');
    expect(scanReviewPis(tr!.doc).insertPairs).toHaveLength(1);
  });

  it('does not nest a second pair when typing inside your own pending insertion', () => {
    const state = stateFor(TOPIC_XML);
    const { from } = textRange(state, 'Hello');
    const first = buildTrackedEdit(state, from, from, 'Big ', { author: 'Ann' })!;
    const nextState = EditorState.create({ doc: first.doc });

    const inside = textRange(nextState, 'Big');
    const second = buildTrackedEdit(nextState, inside.to, inside.to, 'ger ', { author: 'Ann' });
    expect(second).not.toBeNull();
    expect(pmDocToXml(second!.doc).match(/oxy_insert_start/g)).toHaveLength(1);
    expect(second!.doc.textContent).toContain('Bigger');
  });

  it('replaces a selection with an oxy_delete chip carrying the removed XML fragment', () => {
    const state = stateFor(TOPIC_XML);
    const { from, to } = textRange(state, 'Hello');
    const tr = buildTrackedEdit(state, from, to, 'Hi', { author: 'Ann' });
    expect(tr).not.toBeNull();

    const xml = pmDocToXml(tr!.doc);
    expect(xml).toContain('oxy_delete');
    // The chip keeps what was removed so Reject can restore it verbatim.
    expect(xml).toMatch(/oxy_delete[^>]*content="Hello"\?>/);
    expect(xml).toContain('Hi<?oxy_insert_end?> world');
    expect(scanReviewPis(tr!.doc).deletes).toHaveLength(1);
  });

  it('accepting all changes keeps insertions, drops deletion chips and leaves no revision PIs', () => {
    const state = stateFor(TOPIC_XML);
    const { from, to } = textRange(state, 'Hello');
    const tr = buildTrackedEdit(state, from, to, 'Hi', { author: 'Ann' })!;
    const nextState = EditorState.create({ doc: tr.doc });

    const accepted = acceptAllReviewChanges(nextState);
    expect(accepted).not.toBeNull();
    const xml = pmDocToXml(accepted!.doc);
    expect(xml).not.toContain('oxy_');
    expect(xml).toContain('Hi world');
    expect(scanReviewPis(accepted!.doc).insertPairs).toHaveLength(0);
  });

  it('rejecting all changes drops insertions and restores deleted text', () => {
    const state = stateFor(TOPIC_XML);
    const { from, to } = textRange(state, 'Hello');
    const tr = buildTrackedEdit(state, from, to, 'Hi', { author: 'Ann' })!;
    const nextState = EditorState.create({ doc: tr.doc });

    const rejected = rejectAllReviewChanges(nextState);
    expect(rejected).not.toBeNull();
    const xml = pmDocToXml(rejected!.doc);
    expect(xml).not.toContain('oxy_');
    expect(xml).toContain('Hello world');
    expect(xml).not.toContain('Hi world');
    // The wrapper `<title>` scaffolding must never leak into restored deleted text.
    expect(xml).not.toContain('fragment');
  });

  it('leaves structural edits to normal ProseMirror behaviour (null transaction)', () => {
    const state = stateFor(TOPIC_XML);
    // A range spanning <title> and <body><p> cannot be expressed as inline revision marks.
    const titleFrom = textRange(state, 'Intro').from;
    const paragraphFrom = textRange(state, 'Hello').from;
    const tr = buildTrackedEdit(state, titleFrom, paragraphFrom, '', { author: 'Ann' });
    expect(tr).toBeNull();
  });

  it('wraps a selection in an Oxygen XML comment pair', () => {
    const state = stateFor(TOPIC_XML);
    const { from, to } = textRange(state, 'world');
    const tr = buildOxyCommentTransaction(state, from, to, 'Is this the right noun?', 'Ann');
    expect(tr).not.toBeNull();

    const xml = pmDocToXml(tr!.doc);
    expect(xml).toContain('oxy_comment_start');
    expect(xml).toContain('oxy_comment_end');
    expect(xml).toContain('Is this the right noun?');
    expect(scanReviewPis(tr!.doc).commentPairs).toHaveLength(1);
  });
});

/**
 * Phase 24 bugfix — consecutive Backspace / Delete in Track Changes mode.
 *
 * A real `EditorView` is mounted so the plugin's `handleKeyDown` runs with the same key sequence the
 * browser sends. The regressions guarded here are user-visible: the 2nd Backspace used to destroy
 * the `oxy_delete` chip, foreign chips swallowed the keystroke (stuck cursor) and every keystroke
 * produced its own one-character chip.
 */

const mountedViews: EditorView[] = [];

function mountTrackChanges(xml: string, author = 'Ann'): EditorView {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const view = new EditorView(host, {
    state: EditorState.create({
      doc: xmlToPmDoc(xml).pmDoc,
      plugins: [
        createReviewPlugin({
          getAuthor: () => author,
          getTrackChangesEnabled: () => true,
          getDisplayMode: () => 'all',
          isReadOnly: () => false,
          getThreads: () => [],
          getActiveItemId: () => null,
          onStructuralBypass: () => undefined,
          onReviewRangeClick: () => undefined,
        }),
      ],
    }),
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr));
    },
  });
  mountedViews.push(view);
  return view;
}

afterEach(() => {
  while (mountedViews.length > 0) {
    const view = mountedViews.pop();
    view?.dom.parentElement?.remove();
    view?.destroy();
  }
});

function bodyWith(innerXml: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<topic id="intro"><title>Intro</title><body><p>${innerXml}</p></body></topic>`;
}

function placeCaret(view: EditorView, pos: number): void {
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
}

/** Text of the single `<p>` in the mounted fixture (the `<title>` would pollute `textContent`). */
function paragraphText(view: EditorView): string {
  let text = '';
  view.state.doc.descendants((node) => {
    if (node.type.name === 'dita_p') {
      text = node.textContent;
      return false;
    }
    return true;
  });
  return text;
}

function pressKey(view: EditorView, key: 'Backspace' | 'Delete'): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  let handled = false;
  view.someProp('handleKeyDown', (handler) => {
    if (handled) return true;
    handled = handler(view, event) === true;
    return handled;
  });
  return handled;
}

describe('Phase 24 consecutive tracked deletions', () => {
  it('coalesces consecutive Backspace into ONE chip and keeps the caret before it', () => {
    const view = mountTrackChanges(bodyWith('Hello world'));
    placeCaret(view, textRange(view.state, 'world').to);

    for (let press = 0; press < 5; press += 1) {
      expect(pressKey(view, 'Backspace')).toBe(true);
    }

    const xml = pmDocToXml(view.state.doc);
    const deletes = scanReviewPis(view.state.doc).deletes;
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.content).toBe('world');
    expect(xml.match(/oxy_delete/g)).toHaveLength(1);
    expect(xml).toContain('content="world"');
    // No character is lost: the chip still carries the whole deleted word in document order.
    expect(xml).toContain('<p>Hello ');
    // Backspace leaves the caret *before* the chip so the next Backspace keeps deleting leftward.
    expect(view.state.selection.empty).toBe(true);
    expect(view.state.selection.from).toBe(deletes[0]!.pos);
  });

  it('coalesces consecutive Delete into ONE chip and keeps the caret after it', () => {
    const view = mountTrackChanges(bodyWith('Hello world'));
    placeCaret(view, textRange(view.state, 'world').from);

    for (let press = 0; press < 5; press += 1) {
      expect(pressKey(view, 'Delete')).toBe(true);
    }

    const xml = pmDocToXml(view.state.doc);
    const deletes = scanReviewPis(view.state.doc).deletes;
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.content).toBe('world');
    expect(xml.match(/oxy_delete/g)).toHaveLength(1);
    // Forward Delete leaves the caret *after* the chip so the next Delete keeps deleting rightward.
    expect(view.state.selection.from).toBe(deletes[0]!.pos + deletes[0]!.size);
  });

  it('never deletes a foreign oxy_delete chip on Backspace (only steps left over it)', () => {
    const view = mountTrackChanges(
      bodyWith(
        '<?oxy_delete author="Bo" timestamp="20260415T093500+0800" id="rev-bo" content="X"?>Hello',
      ),
    );
    const chip = scanReviewPis(view.state.doc).deletes[0]!;
    placeCaret(view, chip.pos + chip.size);

    expect(pressKey(view, 'Backspace')).toBe(true);

    const after = scanReviewPis(view.state.doc).deletes;
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe('rev-bo');
    expect(after[0]!.content).toBe('X');
    expect(view.state.selection.from).toBe(chip.pos);
  });

  it('never deletes a foreign oxy_delete chip on Delete (deletes the character after it)', () => {
    const view = mountTrackChanges(
      bodyWith(
        'Hello<?oxy_delete author="Bo" timestamp="20260415T093500+0800" id="rev-bo" content="X"?> world',
      ),
    );
    const chip = scanReviewPis(view.state.doc).deletes[0]!;
    placeCaret(view, chip.pos);

    expect(pressKey(view, 'Delete')).toBe(true);

    // The chip survives and the keystroke is not swallowed: it deletes the following space.
    const after = scanReviewPis(view.state.doc).deletes;
    expect(after).toHaveLength(2);
    expect(after[0]!.id).toBe('rev-bo');
    expect(after[0]!.content).toBe('X');
    expect(after[1]!.content).toBe(' ');
    expect(paragraphText(view)).toBe('Helloworld');
  });

  it('steps into its own oxy_insert pair on Backspace and cleans up the empty pair', () => {
    const view = mountTrackChanges(
      bodyWith('<?oxy_insert_start author="Ann" timestamp="20260415T093000+0800" id="rev-1"?>abc<?oxy_insert_end?>def'),
    );
    const pair = scanReviewPis(view.state.doc).insertPairs[0]!;
    placeCaret(view, pair.endPos + pair.endSize);

    expect(pressKey(view, 'Backspace')).toBe(true);
    expect(view.state.doc.textContent).toContain('ab');
    expect(scanReviewPis(view.state.doc).insertPairs[0]!.contentTo).toBe(pair.contentFrom + 2);

    expect(pressKey(view, 'Backspace')).toBe(true);
    expect(pressKey(view, 'Backspace')).toBe(true);

    const xml = pmDocToXml(view.state.doc);
    expect(xml).not.toContain('oxy_');
    expect(view.state.doc.textContent).toContain('def');
    expect(view.state.doc.textContent).not.toContain('abc');
  });

  it('steps into its own oxy_insert pair on forward Delete', () => {
    const view = mountTrackChanges(
      bodyWith('<?oxy_insert_start author="Ann" timestamp="20260415T093000+0800" id="rev-1"?>abc<?oxy_insert_end?>def'),
    );
    const pair = scanReviewPis(view.state.doc).insertPairs[0]!;
    placeCaret(view, pair.startPos);

    expect(pressKey(view, 'Delete')).toBe(true);
    expect(view.state.doc.textContent).toContain('bc');
    expect(scanReviewPis(view.state.doc).insertPairs).toHaveLength(1);
  });

  it('flattens an existing oxy_delete inside a range deletion instead of nesting PIs', () => {
    const view = mountTrackChanges(
      bodyWith(
        '<?oxy_delete author="Bo" timestamp="20260415T093500+0800" id="rev-bo" content="Old "?>Hello world',
      ),
    );
    const chip = scanReviewPis(view.state.doc).deletes[0]!;
    const helloEnd = textRange(view.state, 'Hello').to;

    const tr = buildTrackedEdit(view.state, chip.pos, helloEnd, '', {
      author: 'Ann',
      direction: 'selection',
    });
    expect(tr).not.toBeNull();

    const xml = pmDocToXml(tr!.doc);
    expect(xml.match(/oxy_delete/g)).toHaveLength(1);
    expect(xml).toContain('content="Old Hello"');
    // Oxygen `content` is plain XML: a nested PI would corrupt the attribute.
    expect(xml).not.toMatch(/content="[^"]*oxy_/);
    expect(scanReviewPis(tr!.doc).insertPairs).toHaveLength(0);
  });

  it('unwraps own insert markers when a selection deletes the whole pending insertion', () => {
    const view = mountTrackChanges(
      bodyWith('<?oxy_insert_start author="Ann" timestamp="20260415T093000+0800" id="rev-1"?>New <?oxy_insert_end?>text'),
    );
    const pair = scanReviewPis(view.state.doc).insertPairs[0]!;
    const textEnd = textRange(view.state, 'text').to;

    const tr = buildTrackedEdit(view.state, pair.startPos, textEnd, '', {
      author: 'Ann',
      direction: 'selection',
    });
    expect(tr).not.toBeNull();

    const xml = pmDocToXml(tr!.doc);
    expect(xml).not.toContain('oxy_insert');
    expect(xml).toContain('content="New text"');
    expect(xml).not.toMatch(/content="[^"]*oxy_/);
    expect(scanReviewPis(tr!.doc).insertPairs).toHaveLength(0);
    expect(scanReviewPis(tr!.doc).deletes).toHaveLength(1);
  });

  it('deletes the next character on Delete after a run of Backspace (no swallowed keystroke)', () => {
    // QA defect D1: 4x Backspace then 3x Delete used to delete only 6 of 7 characters, because the
    // first Delete was spent stepping over the coalesced chip instead of deleting the next char.
    const view = mountTrackChanges(bodyWith('abcdefgHIJK'));
    placeCaret(view, textRange(view.state, 'HIJK').from);

    for (let press = 0; press < 4; press += 1) {
      expect(pressKey(view, 'Backspace')).toBe(true);
    }
    for (let press = 0; press < 3; press += 1) {
      expect(pressKey(view, 'Delete')).toBe(true);
    }

    const deletes = scanReviewPis(view.state.doc).deletes;
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.content).toBe('defgHIJ');
    expect(paragraphText(view)).toBe('abcK');
  });

  it('deletes the previous character on Backspace after a run of Delete (mirror case)', () => {
    const view = mountTrackChanges(bodyWith('abcdefg'));
    placeCaret(view, textRange(view.state, 'efg').from);

    for (let press = 0; press < 3; press += 1) {
      expect(pressKey(view, 'Delete')).toBe(true);
    }
    for (let press = 0; press < 3; press += 1) {
      expect(pressKey(view, 'Backspace')).toBe(true);
    }

    const deletes = scanReviewPis(view.state.doc).deletes;
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.content).toBe('bcdefg');
    expect(paragraphText(view)).toBe('a');
  });

  it('steps over several adjacent review PIs in one keystroke and deletes the real character', () => {
    const view = mountTrackChanges(
      bodyWith(
        '<?oxy_delete author="Bo" timestamp="20260415T093500+0800" id="rev-bo" content="X"?><?oxy_comment_start author="Bo" timestamp="20260415T093500+0800" id="com-1" comment="note"?>Hello',
      ),
    );
    const chip = scanReviewPis(view.state.doc).deletes[0]!;
    placeCaret(view, chip.pos);

    expect(pressKey(view, 'Delete')).toBe(true);

    // The keystroke landed on `H`; neither the chip nor the comment marker was destroyed.
    expect(paragraphText(view)).toBe('ello');
    const deletes = scanReviewPis(view.state.doc).deletes;
    expect(deletes).toHaveLength(2);
    expect(deletes[0]!.id).toBe('rev-bo');
    expect(deletes[0]!.content).toBe('X');
    expect(deletes[1]!.content).toBe('H');
    const xml = pmDocToXml(view.state.doc);
    expect(xml).toContain('oxy_comment_start');
    expect(xml).toContain('content="X"');
  });

  it('does not cross block boundaries when the chip sits at the start or end of a paragraph', () => {
    const atStart = mountTrackChanges(
      bodyWith(
        '<?oxy_delete author="Bo" timestamp="20260415T093500+0800" id="rev-bo" content="X"?>Hello',
      ),
    );
    const startChip = scanReviewPis(atStart.state.doc).deletes[0]!;
    placeCaret(atStart, startChip.pos + startChip.size);
    expect(pressKey(atStart, 'Backspace')).toBe(true);
    expect(atStart.state.selection.from).toBe(startChip.pos);
    expect(paragraphText(atStart)).toBe('Hello');
    expect(scanReviewPis(atStart.state.doc).deletes).toHaveLength(1);

    const atEnd = mountTrackChanges(
      bodyWith(
        'Hello<?oxy_delete author="Bo" timestamp="20260415T093500+0800" id="rev-bo" content="X"?>',
      ),
    );
    const endChip = scanReviewPis(atEnd.state.doc).deletes[0]!;
    placeCaret(atEnd, endChip.pos);
    expect(pressKey(atEnd, 'Delete')).toBe(true);
    expect(atEnd.state.selection.from).toBe(endChip.pos + endChip.size);
    expect(paragraphText(atEnd)).toBe('Hello');
    expect(scanReviewPis(atEnd.state.doc).deletes).toHaveLength(1);
  });

  it('keeps the legacy caret-after-chip placement for the default direction', () => {
    const view = mountTrackChanges(bodyWith('Hello world'));
    const hello = textRange(view.state, 'Hello');
    const tr = buildTrackedEdit(view.state, hello.from, hello.to, '', { author: 'Ann' })!;
    const chip = scanReviewPis(tr.doc).deletes[0]!;
    expect(tr.selection.from).toBe(chip.pos + chip.size);
  });
});
