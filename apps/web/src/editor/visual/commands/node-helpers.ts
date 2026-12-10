import type { Node as PMNode } from 'prosemirror-model';
import { NodeSelection, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';
import { isValidGapCursor } from '../gap-cursor-utils.js';
import { ditaSchema, type RawAttrs } from '@dita/core';

export const EMPTY_ATTRS: RawAttrs = [];
export function makeNode(
  typeName: string,
  rawAttrs: RawAttrs = EMPTY_ATTRS,
  children: PMNode[] = [],
  extraAttrs: Record<string, unknown> = {},
): PMNode {
  const type = ditaSchema.nodes[typeName];
  if (!type) {
    throw new Error(`Unknown ProseMirror node type: ${typeName}`);
  }
  if (typeName === 'xml_text_block') {
    return type.create(null, children);
  }
  return type.create({ rawAttrs, namespaceURI: null, ...extraAttrs }, children);
}

export function textNode(text: string): PMNode {
  return ditaSchema.text(text);
}

/** Whether this ProseMirror node is a modeled DITA `<image>` (block figure or inline). */
export function isImagePmNode(node: PMNode): boolean {
  return node.type.name === 'dita_image_block' || node.type.name === 'dita_image_inline';
}

/**
 * Whether operating on `node` should end in a `NodeSelection` rather than a text cursor:
 * images (block images are textblocks whose interior is not a legal typing target) and atoms.
 */
export function isNodeSelectionPreferred(node: PMNode): boolean {
  return isImagePmNode(node) || node.isAtom;
}

/**
 * Select the node an **opening** tag pill (`[tag▸]`) points at.
 *
 * Oxygen semantics: the opening tag means "this whole element", so the first click selects the
 * node (`NodeSelection`, visible `.ProseMirror-selectednode`). A second click on an already
 * selected node drops the caret into its interior, which is what makes the pill usable for both
 * "select the block" and "start editing it".
 *
 * Nodes that explicitly opt out of selection (`xml_cdata_inline`, BUG-04) are never wrapped in a
 * `NodeSelection`: their content stays addressable as text.
 */
export function selectNodeFromOpeningTag(tr: Transaction, pos: number, node: PMNode): void {
  const atPos = tr.doc.nodeAt(pos);
  const target = atPos ?? node;
  if (target.type.spec.selectable === false || target.isText) {
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos + 1, tr.doc.content.size)), 1));
    return;
  }
  tr.setSelection(NodeSelection.create(tr.doc, pos));
}

/**
 * Place the caret immediately **outside after** the node a closing tag pill (`[◂tag]`) points at.
 *
 * This is the core fix for "cannot paste outside a tag": the closing tag used to reuse the opening
 * tag handler and push the caret *into* the node. Inline nodes receive a plain text cursor right
 * after their run; block nodes receive a `GapCursor` when the schema allows one, otherwise the
 * nearest legal cursor after the block.
 */
export function placeCaretAfterClosingTag(tr: Transaction, pos: number, node: PMNode): void {
  const afterPos = Math.min(pos + node.nodeSize, tr.doc.content.size);
  if (node.isInline) {
    tr.setSelection(TextSelection.create(tr.doc, afterPos));
    return;
  }
  const $after = tr.doc.resolve(afterPos);
  if (isValidGapCursor($after)) {
    tr.setSelection(new GapCursor($after));
    return;
  }
  tr.setSelection(Selection.near($after, 1));
}

/**
 * Select `node` after a transaction that leaves it at `pos`.
 * Images and atoms get a `NodeSelection`; other nodes get a text cursor just inside.
 * Stale positions never throw: the fallback clamps into the document and uses `Selection.near`.
 */
export function selectNodeTarget(tr: Transaction, pos: number, node: PMNode): void {
  const atPos = tr.doc.nodeAt(pos);
  if (atPos && isNodeSelectionPreferred(atPos)) {
    tr.setSelection(NodeSelection.create(tr.doc, pos));
    return;
  }
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos + 1, tr.doc.content.size)), 1));
}

/**
 * Build a clean, valid DITA 1.3 ProseMirror skeleton node for any supported block or inline tag.
 */

export function selectFirstEditablePos(tr: Transaction, insertPos: number, insertedNode: PMNode): void {
  // Block/inline images are not typing targets: select the image itself.
  if (isImagePmNode(insertedNode)) {
    tr.setSelection(NodeSelection.create(tr.doc, insertPos));
    return;
  }

  let targetPos: number | null = null;
  insertedNode.descendants((node, relPos) => {
    if (targetPos !== null) return false;
    // Never descend into (or focus) an image subtree, e.g. a fig skeleton's `<alt>` caption.
    if (isImagePmNode(node)) return false;
    if (node.isTextblock) {
      // Position at end of any default placeholder text so user can immediately edit or type
      targetPos = insertPos + 1 + relPos + 1 + node.content.size;
      return false;
    }
    return true;
  });

  if (targetPos !== null) {
    tr.setSelection(TextSelection.create(tr.doc, targetPos));
    return;
  }

  const atInsert = tr.doc.nodeAt(insertPos);
  if (atInsert && isImagePmNode(atInsert)) {
    selectNodeTarget(tr, insertPos, atInsert);
    return;
  }
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(insertPos + 1, tr.doc.content.size))));
}

/**
 * Toggle (wrap or unwrap) a DITA inline element node (`<b>`, `<i>`, `<codeph>`, `<xref>`, etc.).
 * Strictly uses ProseMirror inline nodes (NOT Marks) to preserve exact nesting order and per-element `rawAttrs`.
 */
