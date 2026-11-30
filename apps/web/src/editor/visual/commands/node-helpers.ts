import type { Node as PMNode } from 'prosemirror-model';
import { NodeSelection, Selection, TextSelection, type Transaction } from 'prosemirror-state';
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
