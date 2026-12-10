/**
 * Phase 25 Stage 2 — keyboard escape from an inline DITA tag.
 *
 * Inline elements are modeled as ProseMirror **inline nodes** (not marks), so the arrow keys walk
 * the caret through them but never leave: at the end of `<b>text</b>` the right arrow is stuck, and
 * pasting "outside the tag" is impossible without reaching the position right after it. These
 * commands add the missing boundaries without touching `baseKeymap` (which still owns every
 * non-boundary arrow press and never merges paragraphs).
 */

import { TextSelection, type Command } from 'prosemirror-state';

/**
 * `ArrowRight` at the very end of an inline run moves the caret right **after** that inline node
 * (`$from.after(d)`). Pressing it again leaves the next enclosing inline node, so nested
 * `<b><i>text</i></b>` exits one level per press — exactly how a text cursor behaves in Oxygen.
 */
export const escapeInlineNodeForward: Command = (state, dispatch) => {
  const { empty, $from, from } = state.selection;
  if (!empty) return false;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const node = $from.node(d);
    if (!node.isInline) break;
    if (from !== $from.end(d)) continue;
    const after = $from.after(d);
    if (!dispatch) return true;
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, after)).scrollIntoView());
    return true;
  }
  return false;
};

/** `ArrowLeft` mirror of {@link escapeInlineNodeForward}: at the start, jump to `$from.before(d)`. */
export const escapeInlineNodeBackward: Command = (state, dispatch) => {
  const { empty, $from, from } = state.selection;
  if (!empty) return false;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const node = $from.node(d);
    if (!node.isInline) break;
    if (from !== $from.start(d)) continue;
    const before = $from.before(d);
    if (!dispatch) return true;
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, before)).scrollIntoView());
    return true;
  }
  return false;
};

/**
 * `Escape` leaves the **outermost** inline node the caret is inside (one press, whole run).
 *
 * Escape is deliberately a no-op when the caret sits in plain paragraph text, so hosts keep owning
 * the key (closing dialogs, cancelling IME composition, …).
 */
export const escapeInlineNode: Command = (state, dispatch) => {
  const { empty, $from } = state.selection;
  if (!empty) return false;
  let outermost: number | null = null;
  for (let d = 1; d <= $from.depth; d += 1) {
    if ($from.node(d).isInline) {
      outermost = d;
      break;
    }
  }
  if (outermost === null) return false;
  if (!dispatch) return true;
  const after = $from.after(outermost);
  dispatch(state.tr.setSelection(TextSelection.create(state.doc, after)).scrollIntoView());
  return true;
};
