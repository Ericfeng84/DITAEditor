import type * as slimdom from 'slimdom';
import { getRawAttr, removeRawAttr, setRawAttr } from '../model/dita-rules.js';
import type { XmlAttributeEntry } from './types.js';

/**
 * Order-preserving attribute read/write helpers shared by the lossless editors
 * (`.ditaval` rules, `<reltable>` matrix, …).
 *
 * AGENTS.md §4.1: an element's attributes must survive in their original document order, so every
 * write goes through `XmlAttributeEntry[]` (never an unordered object) and is re-applied with
 * `createAttributeNS` + `setAttributeNodeNS`. Namespace-qualified names (`xml:*`, `xmlns:*`) keep
 * their namespace so a re-serialized document never loses a prefix.
 *
 * This module is isomorphic: it only touches `slimdom` node APIs and `node.nodeType` constants.
 */

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

/** Read every attribute of `el` in original document order. */
export function readElementAttrs(el: slimdom.Element): XmlAttributeEntry[] {
  return Array.from(el.attributes).map((attr) => ({
    name: attr.name,
    value: attr.value,
    namespaceURI: attr.namespaceURI,
  }));
}

/** Replace all attributes of `el` with `nextRawAttrs`, preserving the given order. */
export function applyElementAttrsPreservingOrder(
  doc: slimdom.Document,
  el: slimdom.Element,
  nextRawAttrs: readonly XmlAttributeEntry[],
): void {
  for (const attr of Array.from(el.attributes)) {
    el.removeAttributeNode(attr);
  }

  for (const entry of nextRawAttrs) {
    let ns: string | null = entry.namespaceURI ?? null;
    if (entry.name === 'xmlns' || entry.name.startsWith('xmlns:')) {
      ns = XMLNS_NS;
    } else if (entry.name.startsWith('xml:')) {
      ns = XML_NS;
    }
    const attrNode = doc.createAttributeNS(ns, entry.name);
    attrNode.value = entry.value;
    el.setAttributeNodeNS(attrNode);
  }
}

/**
 * Set (`value` string) or remove (`value === null`) one attribute in place, leaving every other
 * attribute — and its position — untouched. Returns `true` when the element actually changed.
 */
export function setElementAttr(
  doc: slimdom.Document,
  el: slimdom.Element,
  name: string,
  value: string | null,
): boolean {
  const current = readElementAttrs(el);
  const next =
    value === null ? removeRawAttr(current, name) : setRawAttr(current, name, value);
  if (sameAttrs(current, next)) return false;
  applyElementAttrsPreservingOrder(doc, el, next);
  return true;
}

/** Convenience read that mirrors `getRawAttr` for a live element. */
export function getElementAttr(el: slimdom.Element, name: string): string | undefined {
  return getRawAttr(readElementAttrs(el), name);
}

/** Set an attribute only when the trimmed value is non-empty, otherwise remove it. */
export function setOptionalElementAttr(
  doc: slimdom.Document,
  el: slimdom.Element,
  name: string,
  value: string | null | undefined,
): boolean {
  const trimmed = value?.trim() ?? '';
  return setElementAttr(doc, el, name, trimmed.length > 0 ? trimmed : null);
}

function sameAttrs(a: readonly XmlAttributeEntry[], b: readonly XmlAttributeEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.name !== right.name || left.value !== right.value) return false;
  }
  return true;
}
