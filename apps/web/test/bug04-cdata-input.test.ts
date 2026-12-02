import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import type { Node as ProseMirrorNode } from 'prosemirror-model';
import { describe, expect, it } from 'vitest';
import { pmDocToXml, xmlToPmDoc } from '@dita/core';
import {
  cdataAtomInputAnchor,
  cdataSafeTextInputTransaction,
  CDATA_INLINE_NODE_NAME,
} from '../src/editor/visual/cdata-input-guard.js';

/**
 * BUG-04 (editor half): a selection that covers the `xml_cdata_inline` atom must never be
 * replaced by typed text. `@dita/core` marks the atom `selectable: false`, and this guard is
 * defense-in-depth: typing inserts *after* the CDATA so `<![CDATA[...]]>` survives verbatim.
 */

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="bug04"><title>Bug 04</title><body><p>CDATA example: <![CDATA[raw <b> & stuff]]> end of CDATA.</p></body></topic>`;

function findNodePos(doc: ProseMirrorNode, typeName: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === typeName) {
      found = pos;
      return false;
    }
    return true;
  });
  if (found < 0) throw new Error(`node ${typeName} not found`);
  return found;
}

function stateWithSelection(selection: 'node' | 'atom-range' | 'text'): {
  state: EditorState;
  cdataPos: number;
} {
  const { pmDoc: doc } = xmlToPmDoc(XML);
  const cdataPos = findNodePos(doc, CDATA_INLINE_NODE_NAME);
  const selectionType =
    selection === 'node'
      ? NodeSelection.create(doc, cdataPos)
      : selection === 'atom-range'
        ? TextSelection.create(doc, cdataPos, cdataPos + 1)
        : TextSelection.create(doc, cdataPos + 1);
  return { state: EditorState.create({ doc, selection: selectionType }), cdataPos };
}

describe('BUG-04 typing over xml_cdata_inline is non-destructive', () => {
  it('keeps <![CDATA[...]]> intact when typing with a NodeSelection on the atom', () => {
    const { state, cdataPos } = stateWithSelection('node');
    expect(state.selection).toBeInstanceOf(NodeSelection);
    expect(cdataAtomInputAnchor(state, cdataPos, cdataPos + 1)).toBe(cdataPos + 1);

    const tr = cdataSafeTextInputTransaction(state, cdataPos, cdataPos + 1, ' touched');
    expect(tr).not.toBeNull();

    const nextXml = pmDocToXml(state.apply(tr!).doc);
    expect(nextXml).toContain('<![CDATA[raw <b> & stuff]]>');
    expect(nextXml).toContain('touched');
    expect(nextXml).toContain('end of CDATA.');
  });

  it('keeps <![CDATA[...]]> intact for a one-character range covering the atom', () => {
    const { state, cdataPos } = stateWithSelection('atom-range');
    expect(cdataAtomInputAnchor(state, cdataPos, cdataPos + 1)).toBe(cdataPos + 1);

    const tr = cdataSafeTextInputTransaction(state, cdataPos, cdataPos + 1, ' touched');
    const nextXml = pmDocToXml(state.apply(tr!).doc);
    expect(nextXml).toContain('<![CDATA[raw <b> & stuff]]>');
    expect(nextXml).toContain('touched');
  });

  it('does not intercept ordinary text input inside the paragraph', () => {
    const { state, cdataPos } = stateWithSelection('text');
    expect(state.selection).toBeInstanceOf(TextSelection);
    expect(cdataAtomInputAnchor(state, cdataPos + 1, cdataPos + 1)).toBeNull();
    expect(cdataSafeTextInputTransaction(state, cdataPos + 1, cdataPos + 1, 'x')).toBeNull();
  });

  it('typing at the end of the paragraph after the CDATA keeps the section intact', () => {
    // Clicking after the CDATA (then End) is a plain TextSelection: the default input path runs
    // and must leave the atom untouched.
    const { state, cdataPos } = stateWithSelection('text');
    const end = state.doc.resolve(cdataPos + 1).end();
    const tr = state.tr.insertText(' touched', end, end);
    const nextXml = pmDocToXml(state.apply(tr).doc);
    expect(nextXml).toContain('<![CDATA[raw <b> & stuff]]>');
    expect(nextXml).toContain('touched');
  });

  it('round-trips the untouched document with the CDATA section verbatim', () => {
    const { pmDoc: doc } = xmlToPmDoc(XML);
    expect(pmDocToXml(doc)).toContain('<![CDATA[raw <b> & stuff]]>');
  });
});
