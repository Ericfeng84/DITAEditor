import type * as slimdom from 'slimdom';
import {
  applyElementAttrsPreservingOrder,
  readElementAttrs,
  setElementAttr,
  setOptionalElementAttr,
} from '../xml/attrs.js';
import { parseXml } from '../xml/parser.js';
import { serializeXml } from '../xml/serializer.js';
import type { ParsedXmlDocument } from '../xml/types.js';
import type {
  DitavalAction,
  DitavalFlagEndpoint,
  DitavalPropRule,
} from './ditaval.js';

/**
 * Phase 25 Stage 4 — lossless `.ditaval` editing kernel.
 *
 * Every mutator below re-parses the buffer, changes **only** the addressed `<prop>` /
 * `<revprop>` / `<style-conflict>` element and re-serializes through `serializeXml()`, so the XML
 * declaration, `<!DOCTYPE val …>`, comments, processing instructions, unknown attributes and the
 * original attribute order all survive byte-for-byte (AGENTS.md §4.1). Rules are anchored by their
 * 0-based `elementIndex` among the `<val>` element children, which keeps a rule addressable even
 * when two rules share the same `@att` / `@val`.
 *
 * Isomorphic: only `slimdom` node APIs and `node.nodeType` constants are used (AGENTS.md §4.5).
 */

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const PROCESSING_INSTRUCTION_NODE = 7;
const COMMENT_NODE = 8;

export type DitavalDefaultAction = 'include' | 'exclude' | 'passthrough';

export type DitavalRuleKind = 'prop' | 'revprop';

/** One `<prop>` / `<revprop>` rule plus the element index that anchors every mutator. */
export interface EditableDitavalRule {
  kind: DitavalRuleKind;
  /** 0-based index among the `<val>` element children (comments / PIs / text excluded). */
  elementIndex: number;
  att?: string;
  val?: string;
  action: DitavalAction;
  color?: string;
  backcolor?: string;
  style?: string;
  changebar?: string;
  startFlag?: DitavalFlagEndpoint;
  endFlag?: DitavalFlagEndpoint;
}

export interface EditableDitavalStyleConflict {
  /** 0-based index among the `<val>` element children. */
  elementIndex: number;
  foregroundConflictColor?: string;
  backgroundConflictColor?: string;
}

export interface EditableDitavalDocument {
  /** Unmatched-element policy; `'include'` when the file declares no default `<prop>`. */
  defaultAction: DitavalDefaultAction;
  /** Element index of the default `<prop>` (no `@att`, no `@val`), when present. */
  defaultRuleElementIndex?: number;
  styleConflict?: EditableDitavalStyleConflict;
  /** Every `<prop>` in document order (the default rule is included). */
  propRules: EditableDitavalRule[];
  /** Every `<revprop>` in document order. */
  revpropRules: EditableDitavalRule[];
  preservedMeta: {
    hasDoctype: boolean;
    commentCount: number;
    piCount: number;
  };
}

/**
 * Input accepted by {@link addDitavalRule} — a `DitavalPropRule` (fully specified) or a looser
 * patch where `kind` defaults to `'prop'` and `action` defaults to `'include'`.
 */
export interface DitavalRuleInput {
  kind?: DitavalRuleKind;
  att?: string;
  val?: string;
  action?: DitavalAction;
  color?: string;
  backcolor?: string;
  style?: string;
  changebar?: string;
  startFlag?: DitavalFlagEndpoint | null;
  endFlag?: DitavalFlagEndpoint | null;
}

interface DitavalContext {
  parsed: ParsedXmlDocument;
  doc: slimdom.Document;
  root: slimdom.Element;
  children: slimdom.Element[];
}

function elementChildren(el: slimdom.Element): slimdom.Element[] {
  const out: slimdom.Element[] = [];
  for (const child of el.childNodes) {
    if (child.nodeType === ELEMENT_NODE) out.push(child as slimdom.Element);
  }
  return out;
}

function findDirectChild(el: slimdom.Element, tagName: string): slimdom.Element | null {
  for (const child of el.childNodes) {
    if (child.nodeType === ELEMENT_NODE && (child as slimdom.Element).tagName === tagName) {
      return child as slimdom.Element;
    }
  }
  return null;
}

function attrValue(el: slimdom.Element, name: string): string | undefined {
  const raw = el.getAttribute(name)?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

function withValRoot(xml: string): DitavalContext | null {
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root || root.tagName !== 'val') return null;
  return { parsed, doc: parsed.document, root, children: elementChildren(root) };
}

function countCommentsAndPis(doc: slimdom.Document): { commentCount: number; piCount: number } {
  let commentCount = 0;
  let piCount = 0;
  const walk = (node: slimdom.Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === COMMENT_NODE) commentCount++;
      else if (child.nodeType === PROCESSING_INSTRUCTION_NODE) piCount++;
      else if (child.nodeType === ELEMENT_NODE) walk(child);
    }
  };
  walk(doc);
  return { commentCount, piCount };
}

function readFlagEndpoint(
  parent: slimdom.Element,
  tagName: 'startflag' | 'endflag',
): DitavalFlagEndpoint | undefined {
  const flagEl = findDirectChild(parent, tagName);
  if (!flagEl) return undefined;
  const imageref = attrValue(flagEl, 'imageref');
  const altText = findDirectChild(flagEl, 'alt-text')?.textContent?.trim() || undefined;
  if (!imageref && !altText) return undefined;
  return {
    ...(imageref ? { imageref } : {}),
    ...(altText ? { altText } : {}),
  };
}

function parseRule(
  el: slimdom.Element,
  elementIndex: number,
  kind: DitavalRuleKind,
): EditableDitavalRule {
  const att = attrValue(el, 'att');
  const val = attrValue(el, 'val');
  const action = normalizeAction(el.getAttribute('action'));
  const color = attrValue(el, 'color');
  const backcolor = attrValue(el, 'backcolor');
  const style = attrValue(el, 'style');
  const changebar = attrValue(el, 'changebar');
  const startFlag = readFlagEndpoint(el, 'startflag');
  const endFlag = readFlagEndpoint(el, 'endflag');

  return {
    kind,
    elementIndex,
    action,
    ...(att ? { att } : {}),
    ...(val ? { val } : {}),
    ...(color ? { color } : {}),
    ...(backcolor ? { backcolor } : {}),
    ...(style ? { style } : {}),
    ...(changebar ? { changebar } : {}),
    ...(startFlag ? { startFlag } : {}),
    ...(endFlag ? { endFlag } : {}),
  };
}

function normalizeAction(raw: string | null): DitavalAction {
  const v = raw?.trim().toLowerCase();
  if (v === 'exclude' || v === 'passthrough' || v === 'flag' || v === 'include') return v;
  return 'include';
}

/**
 * Parse a `.ditaval` buffer into the editable rule model.
 *
 * Throws when the root element is not `<val>` (malformed / wrong file kind), which lets the UI
 * fall back to the XML Source view instead of writing into an unexpected document.
 */
export function parseEditableDitaval(xml: string): EditableDitavalDocument {
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root || root.tagName !== 'val') {
    throw new Error(
      `Expected <val> root element in DITAVAL file, got <${root?.tagName ?? 'none'}>.`,
    );
  }
  const ctx: DitavalContext = {
    parsed,
    doc: parsed.document,
    root,
    children: elementChildren(root),
  };

  const propRules: EditableDitavalRule[] = [];
  const revpropRules: EditableDitavalRule[] = [];
  let styleConflict: EditableDitavalStyleConflict | undefined;
  let defaultAction: DitavalDefaultAction = 'include';
  let defaultRuleElementIndex: number | undefined;

  ctx.children.forEach((el, elementIndex) => {
    if (el.tagName === 'style-conflict') {
      if (!styleConflict) {
        const fg = attrValue(el, 'foreground-conflict-color');
        const bg = attrValue(el, 'background-conflict-color');
        styleConflict = {
          elementIndex,
          ...(fg ? { foregroundConflictColor: fg } : {}),
          ...(bg ? { backgroundConflictColor: bg } : {}),
        };
      }
      return;
    }

    if (el.tagName === 'prop') {
      const rule = parseRule(el, elementIndex, 'prop');
      propRules.push(rule);
      if (
        !rule.att &&
        !rule.val &&
        defaultRuleElementIndex === undefined &&
        (rule.action === 'include' || rule.action === 'exclude' || rule.action === 'passthrough')
      ) {
        defaultAction = rule.action;
        defaultRuleElementIndex = elementIndex;
      }
      return;
    }

    if (el.tagName === 'revprop') {
      revpropRules.push(parseRule(el, elementIndex, 'revprop'));
    }
  });

  const meta = countCommentsAndPis(ctx.doc);

  return {
    defaultAction,
    ...(defaultRuleElementIndex !== undefined ? { defaultRuleElementIndex } : {}),
    ...(styleConflict ? { styleConflict } : {}),
    propRules,
    revpropRules,
    preservedMeta: {
      hasDoctype: ctx.parsed.doctype !== null,
      commentCount: meta.commentCount,
      piCount: meta.piCount,
    },
  };
}

/** Append a new element, keeping a trailing indentation text node last. */
function appendChildElement(
  doc: slimdom.Document,
  parent: slimdom.Element,
  tag: string,
  beforeTag?: string,
): slimdom.Element {
  const el = doc.createElementNS(null, tag);
  const before = beforeTag ? findDirectChild(parent, beforeTag) : null;
  if (before) {
    parent.insertBefore(el, before);
    return el;
  }
  const last = parent.lastChild;
  if (last && last.nodeType === TEXT_NODE && (last.nodeValue ?? '').trim().length === 0) {
    parent.insertBefore(el, last);
    return el;
  }
  parent.appendChild(el);
  return el;
}

function replaceLeafText(doc: slimdom.Document, el: slimdom.Element, text: string): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  el.appendChild(doc.createTextNode(text));
}

/**
 * Create / update / remove one `<startflag>` / `<endflag>` child.
 *
 * A `null` / empty endpoint removes the element entirely so clearing a flag never leaves an empty
 * `<startflag/>` behind.
 */
function applyFlagEndpoint(
  doc: slimdom.Document,
  parent: slimdom.Element,
  tagName: 'startflag' | 'endflag',
  endpoint: DitavalFlagEndpoint | null | undefined,
): void {
  const existing = findDirectChild(parent, tagName);
  const imageref = endpoint?.imageref?.trim() ?? '';
  const altText = endpoint?.altText?.trim() ?? '';

  if (!imageref && !altText) {
    if (existing) parent.removeChild(existing);
    return;
  }

  const el =
    existing ??
    // DITA 1.3 orders `<startflag>` before `<endflag>`.
    appendChildElement(doc, parent, tagName, tagName === 'startflag' ? 'endflag' : undefined);
  setOptionalElementAttr(doc, el, 'imageref', imageref);

  const altEl = findDirectChild(el, 'alt-text');
  if (altText) {
    if (altEl) {
      replaceLeafText(doc, altEl, altText);
    } else {
      const created = doc.createElementNS(null, 'alt-text');
      created.appendChild(doc.createTextNode(altText));
      el.appendChild(created);
    }
  } else if (altEl) {
    el.removeChild(altEl);
  }
}

/**
 * Set the global default action for elements no rule matches.
 *
 * Reuses the existing default `<prop>` (no `@att`, no `@val`) when present; otherwise inserts a
 * new one directly after `<style-conflict>` (the OASIS `<val>` slot order is
 * `style-conflict?, (prop | revprop)*`).
 */
export function setDitavalDefaultAction(xml: string, action: DitavalDefaultAction): string {
  const ctx = withValRoot(xml);
  if (!ctx) return xml;
  const { doc, root, children } = ctx;

  let target = children.find(
    (el) => el.tagName === 'prop' && !attrValue(el, 'att') && !attrValue(el, 'val'),
  );

  if (!target) {
    target = doc.createElementNS(null, 'prop');
    const styleConflicts = children.filter((el) => el.tagName === 'style-conflict');
    const afterStyleConflict = styleConflicts[styleConflicts.length - 1];
    if (afterStyleConflict) {
      const anchor = afterStyleConflict.nextSibling;
      if (anchor) root.insertBefore(target, anchor);
      else root.appendChild(target);
    } else if (root.firstChild) {
      root.insertBefore(target, root.firstChild);
    } else {
      root.appendChild(target);
    }
  }

  setElementAttr(doc, target, 'action', action);
  return serializeXml(ctx.parsed);
}

/**
 * Create / update / clear `<style-conflict>`.
 *
 * `null` (or two blank colors) removes every `<style-conflict>` element; anything else keeps the
 * first one and writes only the two conflict colors, preserving every other attribute.
 */
export function setDitavalStyleConflict(
  xml: string,
  conflict: { foregroundConflictColor?: string; backgroundConflictColor?: string } | null,
): string {
  const ctx = withValRoot(xml);
  if (!ctx) return xml;
  const { doc, root, children } = ctx;

  const fg = conflict?.foregroundConflictColor?.trim() ?? '';
  const bg = conflict?.backgroundConflictColor?.trim() ?? '';
  const existing = children.filter((el) => el.tagName === 'style-conflict');

  if (!fg && !bg) {
    for (const el of existing) root.removeChild(el);
    return serializeXml(ctx.parsed);
  }

  let target = existing[0];
  if (!target) {
    target = doc.createElementNS(null, 'style-conflict');
    if (root.firstChild) root.insertBefore(target, root.firstChild);
    else root.appendChild(target);
  }
  // A second `<style-conflict>` would violate the DTD cardinality; drop the duplicates.
  for (const extra of existing.slice(1)) root.removeChild(extra);

  setOptionalElementAttr(doc, target, 'foreground-conflict-color', fg);
  setOptionalElementAttr(doc, target, 'background-conflict-color', bg);
  return serializeXml(ctx.parsed);
}

/** Attribute order used for a freshly created rule (DTD-friendly and diff-stable). */
function buildRuleAttrs(
  kind: DitavalRuleKind,
  rule: DitavalRuleInput,
): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  const push = (name: string, value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && trimmed.length > 0) out.push({ name, value: trimmed });
  };

  if (kind === 'prop') push('att', rule.att);
  push('val', rule.val);
  push('action', rule.action ?? 'include');
  push('color', rule.color);
  push('backcolor', rule.backcolor);
  push('style', rule.style);
  // `@changebar` is only legal on `<revprop>` (OASIS DITA 1.3 ditaval DTD).
  if (kind === 'revprop') push('changebar', rule.changebar);
  return out;
}

/** Append one new `<prop>` / `<revprop>` rule at the end of `<val>`. */
export function addDitavalRule(xml: string, rule: DitavalPropRule | DitavalRuleInput): string {
  const ctx = withValRoot(xml);
  if (!ctx) return xml;
  const { doc, root } = ctx;
  const kind: DitavalRuleKind = rule.kind ?? 'prop';

  const el = appendChildElement(doc, root, kind);
  for (const attr of buildRuleAttrs(kind, rule)) {
    el.setAttribute(attr.name, attr.value);
  }

  applyFlagEndpoint(doc, el, 'startflag', rule.startFlag ?? null);
  applyFlagEndpoint(doc, el, 'endflag', rule.endFlag ?? null);

  return serializeXml(ctx.parsed);
}

/**
 * Patch one rule addressed by its `elementIndex` among the `<val>` element children.
 *
 * Only the keys present in `patch` are touched; `undefined` / blank clears the attribute (or the
 * whole `<startflag>` / `<endflag>`). Unknown keys and out-of-range indices are ignored so a stale
 * UI index can never corrupt the document.
 */
export function updateDitavalRule(
  xml: string,
  elementIndex: number,
  patch: Partial<DitavalPropRule> & {
    startFlag?: DitavalFlagEndpoint | null;
    endFlag?: DitavalFlagEndpoint | null;
  },
): string {
  const ctx = withValRoot(xml);
  if (!ctx) return xml;
  const { doc, children } = ctx;

  const el = children[elementIndex];
  if (!el || (el.tagName !== 'prop' && el.tagName !== 'revprop')) return xml;
  const kind: DitavalRuleKind = el.tagName === 'prop' ? 'prop' : 'revprop';

  if ('att' in patch && kind === 'prop') {
    setOptionalElementAttr(doc, el, 'att', patch.att ?? '');
  }
  if ('val' in patch) {
    setOptionalElementAttr(doc, el, 'val', patch.val ?? '');
  }
  if ('action' in patch && patch.action !== undefined) {
    const action = patch.action.trim();
    if (action.length > 0) setElementAttr(doc, el, 'action', action);
    else setElementAttr(doc, el, 'action', 'include');
  }
  if ('color' in patch) setOptionalElementAttr(doc, el, 'color', patch.color ?? '');
  if ('backcolor' in patch) setOptionalElementAttr(doc, el, 'backcolor', patch.backcolor ?? '');
  if ('style' in patch) setOptionalElementAttr(doc, el, 'style', patch.style ?? '');
  if ('changebar' in patch && kind === 'revprop') {
    setOptionalElementAttr(doc, el, 'changebar', patch.changebar ?? '');
  }
  if ('startFlag' in patch) applyFlagEndpoint(doc, el, 'startflag', patch.startFlag ?? null);
  if ('endFlag' in patch) applyFlagEndpoint(doc, el, 'endflag', patch.endFlag ?? null);

  return serializeXml(ctx.parsed);
}

/** Remove one `<prop>` / `<revprop>` rule; everything else (comments, PIs, siblings) is kept. */
export function deleteDitavalRule(xml: string, elementIndex: number): string {
  const ctx = withValRoot(xml);
  if (!ctx) return xml;
  const el = ctx.children[elementIndex];
  if (!el || (el.tagName !== 'prop' && el.tagName !== 'revprop')) return xml;
  ctx.root.removeChild(el);
  return serializeXml(ctx.parsed);
}

/**
 * Move one rule to another position among the `<val>` element children.
 *
 * `toElementIndex` is clamped to the last rule so a stale index degrades to "move to the end"
 * instead of throwing; `<style-conflict>` is never moved (its OASIS slot is fixed).
 */
export function reorderDitavalRule(
  xml: string,
  fromElementIndex: number,
  toElementIndex: number,
): string {
  const ctx = withValRoot(xml);
  if (!ctx) return xml;
  const { root, children } = ctx;

  const node = children[fromElementIndex];
  if (!node || (node.tagName !== 'prop' && node.tagName !== 'revprop')) return xml;
  if (fromElementIndex === toElementIndex) return xml;

  root.removeChild(node);
  const remaining = elementChildren(root);
  const clamped = Math.max(0, Math.min(toElementIndex, remaining.length));
  const anchor = remaining[clamped];
  if (anchor) {
    root.insertBefore(node, anchor);
  } else {
    const last = root.lastChild;
    if (last && last.nodeType === TEXT_NODE && (last.nodeValue ?? '').trim().length === 0) {
      root.insertBefore(node, last);
    } else {
      root.appendChild(node);
    }
  }

  return serializeXml(ctx.parsed);
}

/** Re-export so consumers can build a rawAttrs patch without importing `cals-table`. */
export { applyElementAttrsPreservingOrder, readElementAttrs };
