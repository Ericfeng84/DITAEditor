import { NodeSelection, type EditorState, type Transaction } from 'prosemirror-state';

/**
 * BUG-04: `xml_cdata_inline` is an atom, so a click (or a double-click / select-all that lands on
 * the node) produces a `NodeSelection` over the whole `<![CDATA[...]]>` payload. ProseMirror's
 * default text input then replaces the selected node, silently deleting the CDATA section.
 *
 * `@dita/core` already marks the node `selectable: false`; this guard is the editor-side defence
 * in depth: when the caret is a NodeSelection on the CDATA atom — or a 1-width range strictly
 * covering it — typing inserts after the atom instead of over it.
 */
export const CDATA_INLINE_NODE_NAME = 'xml_cdata_inline';

/**
 * Returns the document position immediately after the targeted CDATA atom, or `null` when the
 * input is not aimed at an `xml_cdata_inline` node.
 */
export function cdataAtomInputAnchor(
  state: EditorState,
  from: number,
  to: number,
): number | null {
  const { selection, doc } = state;
  if (
    selection instanceof NodeSelection &&
    selection.node.type.name === CDATA_INLINE_NODE_NAME
  ) {
    return selection.to;
  }
  // A non-empty range that covers exactly the single-width atom (e.g. Shift+Arrow over it).
  if (to - from === 1 && doc.nodeAt(from)?.type.name === CDATA_INLINE_NODE_NAME) {
    return to;
  }
  return null;
}

/**
 * Builds the safe insertion transaction for text typed while a CDATA atom is selected, or `null`
 * when the input does not target a CDATA atom and the default ProseMirror handling should run.
 */
export function cdataSafeTextInputTransaction(
  state: EditorState,
  from: number,
  to: number,
  text: string,
): Transaction | null {
  const anchor = cdataAtomInputAnchor(state, from, to);
  if (anchor === null) return null;
  return state.tr.insertText(text, anchor, anchor);
}
