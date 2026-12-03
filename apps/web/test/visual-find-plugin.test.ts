// @vitest-environment jsdom
/**
 * Phase 23 Stage 3A — in-document find & replace for the visual editor.
 *
 * The interesting part is DITA 1.3's schema rule from `AGENTS.md` §4.2: inline elements (`<b>`,
 * `<codeph>`, `<ph>`, …) are ProseMirror *nodes*, not marks. A match therefore has to walk through
 * inline containers without ever bridging a non-text atom (an `<image>`, an empty `<keyword/>`),
 * and a replacement has to rewrite text runs instead of deleting the wrappers.
 */
import { createElement, useEffect, useReducer, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { DecorationSet, EditorView } from 'prosemirror-view';
import { history, undo } from 'prosemirror-history';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { pmDocToXml, xmlToPmDoc } from '@dita/core';
import type { Node as PMNode } from 'prosemirror-model';
import {
  INLINE_ATOM_SENTINEL,
  closeVisualFind,
  collectVisualFindMatches,
  createVisualFindPlugin,
  getVisualFindState,
  navigateVisualFind,
  openVisualFind,
  replaceActiveVisualMatch,
  replaceAllVisualMatches,
  selectedTextForFind,
  setVisualFindState,
  type VisualFindState,
} from '../src/editor/visual/find-plugin';
import { VisualFindBar } from '../src/editor/visual/VisualFindBar';
import { zhCN } from '../src/i18n/messages/zh-CN.js';

const RICH_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="find_test"><title>Find</title><body>
<p>Run <b>dita</b> command</p>
<p>Text with <codeph>dita</codeph> tool</p>
<p>foo<image href="icon.png"><alt>icon</alt></image>bar</p>
<p>DITA and dita differ in case</p>
<p>Whole word boundary test: ditamap</p>
</body></topic>`;

const SIMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="simple_find"><title>Simple</title><body>
<p>alpha beta alpha</p>
<p>Alpha gamma</p>
</body></topic>`;

const views: EditorView[] = [];

function createView(xml: string): EditorView {
  const { pmDoc } = xmlToPmDoc(xml);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const view = new EditorView(host, {
    state: EditorState.create({ doc: pmDoc, plugins: [history(), createVisualFindPlugin()] }),
  });
  views.push(view);
  return view;
}

function textblockText(node: PMNode): string {
  return node.textContent;
}

function paragraphTexts(doc: PMNode): string[] {
  const texts: string[] = [];
  doc.descendants((node) => {
    if (node.type.name === 'dita_p') {
      texts.push(textblockText(node));
      return false;
    }
    return true;
  });
  return texts;
}

function findNode(doc: PMNode, typeName: string): PMNode | null {
  let found: PMNode | null = null;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === typeName) {
      found = node;
      return false;
    }
    return true;
  });
  return found;
}

function paragraphPositions(doc: PMNode): number[] {
  const positions: number[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'dita_p') {
      positions.push(pos);
      return false;
    }
    return true;
  });
  return positions;
}

function currentFind(view: EditorView): VisualFindState {
  const state = getVisualFindState(view.state);
  if (!state) throw new Error('find plugin state missing');
  return state;
}

function openQuery(view: EditorView, query: string, patch: Partial<VisualFindState> = {}): void {
  openVisualFind(view, { query });
  setVisualFindState(view, { query, ...patch });
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  while (views.length > 0) views.pop()?.destroy();
  cleanup();
});

describe('visual find — matching', () => {
  it('matches plain text inside a single textblock', () => {
    const view = createView(RICH_XML);
    openQuery(view, 'command');
    const { matches } = currentFind(view);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.text).toBe('command');
  });

  it('matches seamlessly across an inline node boundary', () => {
    const view = createView(RICH_XML);
    openQuery(view, 'Run dita');
    const { matches, decorations } = currentFind(view);
    expect(matches).toHaveLength(1);
    const match = matches[0]!;
    expect(view.state.doc.textBetween(match.from, match.to)).toBe('Run dita');
    // One decoration for the whole span even though it starts outside `<b>` and ends inside it.
    expect(decorations.find(match.from, match.to)).toHaveLength(1);
  });

  it('matches across a <codeph> boundary and reports every occurrence', () => {
    const view = createView(RICH_XML);
    openQuery(view, 'with dita tool');
    expect(currentFind(view).matches).toHaveLength(1);
    openQuery(view, 'codeph');
    expect(currentFind(view).matches).toHaveLength(0);
  });

  it('honours case sensitivity', () => {
    const view = createView(RICH_XML);
    openQuery(view, 'dita');
    expect(currentFind(view).matches).toHaveLength(5);
    setVisualFindState(view, { caseSensitive: true });
    expect(currentFind(view).matches).toHaveLength(4);
  });

  it('honours whole-word matching without splitting inside a longer word', () => {
    const view = createView(SIMPLE_XML);
    openQuery(view, 'alpha');
    expect(currentFind(view).matches).toHaveLength(3);
    setVisualFindState(view, { wholeWord: true });
    expect(currentFind(view).matches).toHaveLength(3);
    setVisualFindState(view, { caseSensitive: true });
    // `Alpha` is a different word now, `alpha beta alpha` still has two whole-word matches.
    expect(currentFind(view).matches).toHaveLength(2);
  });

  it('never bridges a non-text inline atom', () => {
    const view = createView(RICH_XML);
    openQuery(view, 'foobar');
    expect(currentFind(view).matches).toHaveLength(0);
    // The `<alt>` caption of the image is opaque too: it must not be searchable prose.
    openQuery(view, 'fooiconbar');
    expect(currentFind(view).matches).toHaveLength(0);
    openQuery(view, 'foo');
    const match = currentFind(view).matches[0]!;
    expect(view.state.doc.textBetween(match.from, match.to)).toBe('foo');
    expect(match.to - match.from).toBe(3);
  });

  it('flattens atoms to a sentinel in the searchable text', () => {
    const { pmDoc } = xmlToPmDoc(RICH_XML);
    let paragraph: PMNode | null = null;
    pmDoc.descendants((node) => {
      if (node.type.name === 'dita_p' && node.textContent.startsWith('foo')) {
        paragraph = node;
        return false;
      }
      return true;
    });
    expect(paragraph).not.toBeNull();
    const { matches } = collectVisualFindMatches(pmDoc, {
      query: `foo${INLINE_ATOM_SENTINEL}bar`,
      caseSensitive: false,
      wholeWord: false,
      regex: false,
    });
    // A literal U+FFFC in the query is escaped as a normal character and does match the sentinel.
    expect(matches).toHaveLength(1);
  });

  it('supports regular expressions and reports invalid ones', () => {
    const view = createView(SIMPLE_XML);
    openQuery(view, 'al.ha', { regex: true });
    expect(currentFind(view).matches).toHaveLength(3);
    openQuery(view, '(', { regex: true });
    const state = currentFind(view);
    expect(state.matches).toHaveLength(0);
    expect(state.regexError).toBeTruthy();
  });

  it('survives zero-length regular expression matches', () => {
    const view = createView(SIMPLE_XML);
    openQuery(view, 'a*', { regex: true });
    const state = currentFind(view);
    // Every match must be non-empty; the zero-width ones are skipped instead of looping forever.
    for (const match of state.matches) expect(match.to).toBeGreaterThan(match.from);
  });
});

describe('visual find — navigation', () => {
  it('wraps around and clamps the active index', () => {
    const view = createView(SIMPLE_XML);
    openQuery(view, 'alpha');
    const state = currentFind(view);
    expect(state.matches).toHaveLength(3);
    expect(state.activeIndex).toBe(0);
    expect(navigateVisualFind(view, 1)).toBe(true);
    expect(currentFind(view).activeIndex).toBe(1);
    navigateVisualFind(view, -1);
    navigateVisualFind(view, -1);
    expect(currentFind(view).activeIndex).toBe(2);
  });

  it('keeps the active index clamped when the document shrinks', () => {
    const view = createView(SIMPLE_XML);
    openQuery(view, 'alpha');
    setVisualFindState(view, { activeIndex: 2 });
    expect(currentFind(view).activeIndex).toBe(2);
    const positions = paragraphPositions(view.state.doc);
    expect(positions).toHaveLength(2);
    const lastPos = positions[1]!;
    const lastNode = view.state.doc.nodeAt(lastPos)!;
    view.dispatch(view.state.tr.delete(lastPos, lastPos + lastNode.nodeSize));
    const state = currentFind(view);
    expect(state.matches).toHaveLength(2);
    expect(state.activeIndex).toBe(1);
  });
});

describe('visual find — replace', () => {
  it('replaces across an inline node boundary and drops the emptied wrapper', () => {
    const view = createView(RICH_XML);
    openQuery(view, 'Run dita');
    setVisualFindState(view, { replaceText: 'Start' });
    expect(replaceActiveVisualMatch(view)).toBe(true);
    expect(paragraphTexts(view.state.doc)[0]).toBe('Start command');
    expect(findNode(view.state.doc, 'dita_b')).toBeNull();
    // The wrapper removal stays lossless: the rest of the topic still round-trips.
    expect(pmDocToXml(view.state.doc)).toContain('Start command');
  });

  it('keeps the active index on the following match after a single replace', () => {
    const view = createView(SIMPLE_XML);
    openQuery(view, 'alpha');
    setVisualFindState(view, { replaceText: 'omega' });
    expect(replaceActiveVisualMatch(view)).toBe(true);
    const state = currentFind(view);
    expect(state.matches).toHaveLength(2);
    expect(state.activeIndex).toBe(0);
    expect(paragraphTexts(view.state.doc)[0]).toBe('omega beta alpha');
  });

  it('applies every replacement in one transaction that a single undo reverts', () => {
    const view = createView(SIMPLE_XML);
    const original = pmDocToXml(view.state.doc);
    openQuery(view, 'alpha');
    setVisualFindState(view, { replaceText: 'omega' });
    expect(replaceAllVisualMatches(view)).toBe(3);
    expect(paragraphTexts(view.state.doc)).toEqual(['omega beta omega', 'omega gamma']);
    expect(pmDocToXml(view.state.doc)).not.toBe(original);

    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(pmDocToXml(view.state.doc)).toBe(original);
  });

  it('refuses to replace in a read-only view', () => {
    const view = createView(SIMPLE_XML);
    view.setProps({ editable: () => false });
    const before = pmDocToXml(view.state.doc);
    openQuery(view, 'alpha');
    setVisualFindState(view, { replaceText: 'omega' });
    expect(replaceActiveVisualMatch(view)).toBe(false);
    expect(replaceAllVisualMatches(view)).toBe(0);
    expect(pmDocToXml(view.state.doc)).toBe(before);
    // Finding itself keeps working while read-only.
    expect(currentFind(view).matches).toHaveLength(3);
  });
});

describe('visual find — bar lifecycle', () => {
  it('pre-fills the query from a single-line selection when opening', () => {
    const view = createView(SIMPLE_XML);
    const from = paragraphPositions(view.state.doc)[0]! + 1;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + 5)),
    );
    expect(selectedTextForFind(view.state)).toBe('alpha');
    openVisualFind(view);
    expect(currentFind(view)).toMatchObject({ open: true, query: 'alpha' });
  });

  it('clears matches on close but keeps the query for the next opening', () => {
    const view = createView(SIMPLE_XML);
    openQuery(view, 'alpha');
    closeVisualFind(view);
    const state = currentFind(view);
    expect(state.open).toBe(false);
    expect(state.matches).toHaveLength(0);
    expect(state.query).toBe('alpha');
    expect(state.decorations.find()).toHaveLength(0);
  });
});

function stateFor(overrides: Partial<VisualFindState> = {}): VisualFindState {
  const { pmDoc } = xmlToPmDoc(SIMPLE_XML);
  const { matches } = collectVisualFindMatches(pmDoc, {
    query: 'alpha',
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  });
  return {
    open: true,
    replaceOpen: false,
    query: 'alpha',
    replaceText: '',
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    regexError: null,
    activeIndex: 0,
    decorations: DecorationSet.empty,
    ...overrides,
    matches: overrides.matches ?? matches,
  };
}

function barProps(state: VisualFindState, readOnly = false) {
  return {
    state,
    readOnly,
    onPatch: vi.fn(),
    onNext: vi.fn(),
    onPrev: vi.fn(),
    onReplace: vi.fn(),
    onReplaceAll: vi.fn(),
    onClose: vi.fn(),
  };
}

describe('VisualFindBar', () => {
  it('shows the match counter and drives next / previous', () => {
    const props = barProps(stateFor({ activeIndex: 1 }));
    render(createElement(VisualFindBar, props));
    expect(screen.getByTestId('visual-find-input')).toBeTruthy();
    expect(screen.getByTestId('visual-find-count').textContent).toBe('2 / 3');
    fireEvent.click(screen.getByTestId('visual-find-next'));
    expect(props.onNext).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('visual-find-prev'));
    expect(props.onPrev).toHaveBeenCalledTimes(1);
  });

  it('shows 0 / 0 when nothing matches', () => {
    render(createElement(VisualFindBar, barProps(stateFor({ query: 'zzz', matches: [] }))));
    expect(screen.getByTestId('visual-find-count').textContent).toBe('0 / 0');
    expect((screen.getByTestId('visual-find-next') as HTMLButtonElement).disabled).toBe(true);
  });

  it('toggles the search options through onPatch', () => {
    const props = barProps(stateFor());
    render(createElement(VisualFindBar, props));
    fireEvent.click(screen.getByTestId('visual-find-case'));
    expect(props.onPatch).toHaveBeenCalledWith({ caseSensitive: true });
    fireEvent.click(screen.getByTestId('visual-find-whole-word'));
    expect(props.onPatch).toHaveBeenCalledWith({ wholeWord: true });
    fireEvent.click(screen.getByTestId('visual-find-regex'));
    expect(props.onPatch).toHaveBeenCalledWith({ regex: true });
    fireEvent.change(screen.getByTestId('visual-find-input'), { target: { value: 'beta' } });
    expect(props.onPatch).toHaveBeenCalledWith({ query: 'beta' });
  });

  it('expands the replace row and replaces through it', () => {
    const props = barProps(stateFor({ replaceOpen: true }));
    render(createElement(VisualFindBar, props));
    expect(screen.getByTestId('visual-replace-input')).toBeTruthy();
    fireEvent.click(screen.getByTestId('visual-replace'));
    expect(props.onReplace).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('visual-replace-all'));
    expect(props.onReplaceAll).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByTestId('visual-replace-input'), {
      target: { value: 'omega' },
    });
    expect(props.onPatch).toHaveBeenCalledWith({ replaceText: 'omega' });
  });

  it('hides and disables replace controls in read-only mode', () => {
    const props = barProps(stateFor({ replaceOpen: true }), true);
    render(createElement(VisualFindBar, props));
    expect(screen.queryByTestId('visual-replace-input')).toBeNull();
    expect(screen.queryByTestId('visual-replace')).toBeNull();
    expect(screen.queryByTestId('visual-replace-all')).toBeNull();
    expect(screen.getByTestId('visual-find-readonly')).toBeTruthy();
    expect((screen.getByTestId('visual-find-toggle-replace') as HTMLButtonElement).disabled).toBe(
      true,
    );
    // Finding still works: the query field and navigation stay live.
    fireEvent.click(screen.getByTestId('visual-find-next'));
    expect(props.onNext).toHaveBeenCalledTimes(1);
  });

  it('maps Enter / Shift+Enter / Escape to the bar actions', () => {
    const props = barProps(stateFor());
    render(createElement(VisualFindBar, props));
    const input = screen.getByTestId('visual-find-input');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onNext).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(props.onPrev).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('surfaces an invalid regular expression', () => {
    render(
      createElement(
        VisualFindBar,
        barProps(stateFor({ regex: true, query: '(', matches: [], regexError: 'Unterminated group' })),
      ),
    );
    expect(screen.getByTestId('visual-find-regex-error').textContent).toContain(
      'Unterminated group',
    );
  });
});

/**
 * Mirrors `VisualEditor`'s undo-replace wiring (`replaceUndoDepth` incremented on a real change,
 * `canUndoReplace = depth > 0 && undo(state)`, one `undo` step per clicked button) so the button's
 * contract is proven against a real history stack instead of a mock.
 */
function UndoReplaceHarness({ view, mode }: { view: EditorView; mode: 'one' | 'all' }) {
  const [depth, setDepth] = useState(0);
  const [, forceRender] = useReducer((n: number) => n + 1, 0);
  const applied = useRef(false);

  useEffect(() => {
    if (applied.current) return;
    applied.current = true;
    openQuery(view, 'alpha');
    setVisualFindState(view, { replaceOpen: true, replaceText: 'omega' });
    const changed =
      mode === 'one' ? replaceActiveVisualMatch(view) : replaceAllVisualMatches(view) > 0;
    if (changed) setDepth((value) => value + 1);
    forceRender();
  }, [view, mode]);

  const state = getVisualFindState(view.state);
  if (!state) return null;
  return createElement(VisualFindBar, {
    state,
    readOnly: false,
    onPatch: () => {},
    onNext: () => {},
    onPrev: () => {},
    onReplace: () => {},
    onReplaceAll: () => {},
    canUndoReplace: depth > 0 && undo(view.state),
    onUndoReplace: () => {
      if (!undo(view.state, view.dispatch)) return;
      setDepth((value) => (value > 0 ? value - 1 : 0));
      forceRender();
    },
    onClose: () => {},
  });
}

describe('visual find — undo replace', () => {
  it('renders an explicit Undo replace button that starts disabled', () => {
    const onUndoReplace = vi.fn();
    render(
      createElement(VisualFindBar, {
        ...barProps(stateFor({ replaceOpen: true })),
        canUndoReplace: false,
        onUndoReplace,
      }),
    );
    const button = screen.getByTestId('visual-find-undo-replace') as HTMLButtonElement;
    expect(button.textContent).toContain(zhCN['visualFind.undoReplace']);
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onUndoReplace).not.toHaveBeenCalled();
  });

  it('hides the Undo replace button in read-only mode', () => {
    render(
      createElement(VisualFindBar, {
        ...barProps(stateFor({ replaceOpen: true }), true),
        canUndoReplace: true,
        onUndoReplace: vi.fn(),
      }),
    );
    expect(screen.queryByTestId('visual-find-undo-replace')).toBeNull();
  });

  it('enables after a single replace and reverts the document in one click', () => {
    const view = createView(SIMPLE_XML);
    const original = pmDocToXml(view.state.doc);
    render(createElement(UndoReplaceHarness, { view, mode: 'one' }));
    expect(paragraphTexts(view.state.doc)[0]).toBe('omega beta alpha');

    const button = screen.getByTestId('visual-find-undo-replace') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(pmDocToXml(view.state.doc)).toBe(original);
    expect((screen.getByTestId('visual-find-undo-replace') as HTMLButtonElement).disabled).toBe(true);
  });

  it('enables after Replace All and reverts the whole batch in one click', () => {
    const view = createView(SIMPLE_XML);
    const original = pmDocToXml(view.state.doc);
    render(createElement(UndoReplaceHarness, { view, mode: 'all' }));
    expect(paragraphTexts(view.state.doc)).toEqual(['omega beta omega', 'omega gamma']);

    const button = screen.getByTestId('visual-find-undo-replace') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    // Each Replace All is one history step, so one click restores every match.
    expect(pmDocToXml(view.state.doc)).toBe(original);
  });
});
