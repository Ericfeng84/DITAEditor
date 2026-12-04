/**
 * Review anchor kernel: capture a lightweight, durable reference to a reviewed text range
 * (ProseMirror side) and resolve it back into either a ProseMirror range or an XML element
 * (CodeMirror navigation / publish-time SME comment injection).
 *
 * Resolution is a 5-step fallback shared by both resolvers:
 *   1. `exact-id` (quote, then prefix/suffix context bracket)
 *   2. `structural-path` (quote, then prefix/suffix context bracket)
 *   3. `quote-fallback` (exact quote anywhere, then a *strong* context bracket anywhere)
 *   4. surviving in-place element (`exact-id` / `structural-path`, textblock or inline only)
 *   5. `orphaned`
 * Everything here is isomorphic: no `node:*` imports, no `instanceof slimdom.*`.
 */

import * as slimdom from 'slimdom';
import type { Node as PMNode } from 'prosemirror-model';
import {
  DITA_MAP_ROOT_TAGS,
  DITA_STRUCTURAL_ELEMENT_CONTAINERS,
  DITA_TOPIC_ROOT_TAGS,
  isBlockElementName,
  isInlineElementName,
} from '../model/dita-elements.js';
import { getNodeSourceRange, parseXml } from '../xml/parser.js';
import {
  findPmPosByDitaId,
  getPmNodeRawAttrs,
  getPmNodeTagName,
  indexPmStructuralPaths,
  isDitaElementPmNode,
  isXmlMetadataPmNode,
  resolvePmElementPath,
} from '../prosemirror/helpers.js';
import type { ReviewAnchor, ResolvedReviewAnchor } from './types.js';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

/** Sentinel used for opaque inline atoms (e.g. `dita_image_inline`). */
export const PM_ATOM_SENTINEL = '\uFFFC';

/** Empty inline containers that occupy a position and never contribute characters. */
const ATOM_INLINE_NODE_TYPES: ReadonlySet<string> = new Set(['dita_image_inline']);

/**
 * Inline nodes that are *transparent* to flattened text: review markup (`<?oxy_insert_start?>`,
 * `<?oxy_delete?>`, `<?oxy_comment_*?>`) lives in `xml_pi_inline` atoms, and emitting a sentinel
 * for them would break exact quote and prefix/suffix matching whenever Track Changes or an XML
 * comment coexists with an SME comment.
 */
const TRANSPARENT_INLINE_NODE_TYPES: ReadonlySet<string> = new Set(['xml_pi_inline']);

const CONTEXT_LENGTH = 32;

/**
 * One flattened character of a ProseMirror text block.
 *
 * `pmPos` is the absolute ProseMirror position of the character (for an opaque atom it is the
 * position *before* the atom). Inline wrapper elements are transparent to the flattened text,
 * so a selection crossing `<b>`, `<codeph>` or `<xref>` boundaries still maps onto contiguous
 * characters — always convert between flat offsets and ProseMirror positions through `pmPos`,
 * never by subtracting the block start (wrapper open/close tokens consume positions).
 */
export interface FlatPmChar {
  ch: string;
  pmPos: number;
  nodeType: string;
  tagName: string | null;
}

/**
 * Flatten an inline/textblock node into characters with absolute ProseMirror positions.
 *
 * @param node     A textblock (`p`, `li`, `title`, …) or any inline container.
 * @param startPos Absolute ProseMirror position where `node`'s content begins (`blockPos + 1`).
 */
export function flattenPmTextBlock(node: PMNode, startPos: number): FlatPmChar[] {
  const chars: FlatPmChar[] = [];

  const visit = (parent: PMNode, parentContentStart: number): void => {
    let offset = 0;
    for (let i = 0; i < parent.childCount; i += 1) {
      const child = parent.child(i);
      const childStart = parentContentStart + offset;
      offset += child.nodeSize;

      if (child.isText) {
        const text = child.text ?? '';
        let localOffset = 0;
        for (const ch of text) {
          chars.push({
            ch,
            pmPos: childStart + localOffset,
            nodeType: child.type.name,
            tagName: null,
          });
          localOffset += ch.length;
        }
        continue;
      }

      if (child.isLeaf) {
        if (child.isInline && !TRANSPARENT_INLINE_NODE_TYPES.has(child.type.name)) {
          chars.push({
            ch: PM_ATOM_SENTINEL,
            pmPos: childStart,
            nodeType: child.type.name,
            tagName: getPmNodeTagName(child),
          });
        }
        continue;
      }

      // `dita_image_inline` is an empty inline container (not a leaf): it still consumes a
      // position, so represent it as one opaque sentinel character.
      if (
        child.isInline &&
        child.content.size === 0 &&
        ATOM_INLINE_NODE_TYPES.has(child.type.name)
      ) {
        chars.push({
          ch: PM_ATOM_SENTINEL,
          pmPos: childStart,
          nodeType: child.type.name,
          tagName: getPmNodeTagName(child),
        });
        continue;
      }

      visit(child, childStart + 1);
    }
  };

  visit(node, startPos);
  return chars;
}

function charsToText(chars: readonly FlatPmChar[]): string {
  return chars.map((char) => char.ch).join('');
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

interface TextBlockRef {
  node: PMNode;
  /** Position before the textblock node. */
  startPos: number;
}

function findTextBlockAt(pmDoc: PMNode, pos: number): TextBlockRef | null {
  const $pos = pmDoc.resolve(clamp(pos, 0, pmDoc.content.size));
  for (let depth = $pos.depth; depth >= 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.isTextblock) {
      return { node, startPos: depth === 0 ? 0 : $pos.before(depth) };
    }
  }

  let found: TextBlockRef | null = null;
  pmDoc.descendants((node, nodePos) => {
    if (found) return false;
    if (node.isTextblock && pos >= nodePos && pos <= nodePos + node.nodeSize) {
      found = { node, startPos: nodePos };
      return false;
    }
    return true;
  });
  return found;
}

/**
 * How many ancestor levels above the enclosing text block may contribute an `id`.
 * The text block itself plus its immediate item container (`<li>`, `<section>`, `<step>`, …)
 * is enough to tell two sibling paragraphs apart; walking all the way up to the root
 * `<concept id="…">` would anchor every paragraph of the article onto the whole topic.
 */
const MAX_ANCHOR_ID_ANCESTOR_LEVELS = 2;

function findNearestDitaId(pmDoc: PMNode, pos: number): string | undefined {
  const $pos = pmDoc.resolve(clamp(pos, 0, pmDoc.content.size));

  let startDepth = $pos.depth;
  for (let depth = $pos.depth; depth >= 1; depth -= 1) {
    if ($pos.node(depth).isTextblock) {
      startDepth = depth;
      break;
    }
  }

  // `depth === 1` is the document root element (`<concept>` / `<topic>` / `<task>`): its id
  // identifies the topic, never a reviewed range, so it is never used as an anchor id.
  const lowestDepth = Math.max(2, startDepth - MAX_ANCHOR_ID_ANCESTOR_LEVELS);
  for (let depth = startDepth; depth >= lowestDepth; depth -= 1) {
    const node = $pos.node(depth);
    if (!isDitaElementPmNode(node)) continue;
    const idEntry = getPmNodeRawAttrs(node).find((entry) => entry.name === 'id');
    const id = idEntry?.value?.trim();
    if (id) return id;
  }
  return undefined;
}

/** Structural path of the deepest element whose range contains `pos`. */
export function resolveReviewStructuralPath(pmDoc: PMNode, pos: number): string {
  const index = indexPmStructuralPaths(pmDoc);
  const collect = (allowBoundary: boolean): { path: string; depth: number; start: number } | null => {
    let best: { path: string; depth: number; start: number } | null = null;
    for (const [path, entry] of index) {
      const end = entry.pos + entry.nodeSize;
      const contains = allowBoundary
        ? pos >= entry.pos && pos <= end
        : pos >= entry.pos && pos < end;
      if (!contains) continue;
      const depth = path.split('/').length - 1;
      if (!best || depth > best.depth || (depth === best.depth && entry.pos > best.start)) {
        best = { path, depth, start: entry.pos };
      }
    }
    return best;
  };

  const strict = collect(false) ?? collect(true);
  return strict?.path ?? '';
}

/**
 * Capture a review anchor for a ProseMirror selection.
 *
 * The anchor quotes only the start text block (multi-block selections are truncated at the
 * block end) and stores up to 32 characters of prefix/suffix context for quote fallback.
 */
export function extractReviewAnchorFromPmSelection(
  pmDoc: PMNode,
  from: number,
  to: number,
): ReviewAnchor {
  const docSize = pmDoc.content.size;
  const start = clamp(Math.min(from, to), 0, docSize);
  const end = clamp(Math.max(from, to), 0, docSize);

  const block = findTextBlockAt(pmDoc, start);
  const elementPath = resolvePmElementPath(pmDoc, start);
  const structuralPath = resolveReviewStructuralPath(pmDoc, start);
  const elementId = findNearestDitaId(pmDoc, start);

  const anchor: ReviewAnchor = {
    structuralPath,
    textQuote: '',
  };
  if (elementId !== undefined) anchor.elementId = elementId;
  if (elementPath.length > 0) anchor.elementPath = elementPath;

  if (!block) {
    anchor.textQuote = '';
    return anchor;
  }

  const chars = flattenPmTextBlock(block.node, block.startPos + 1);
  const text = charsToText(chars);

  // Map ProseMirror positions to flat indices through `pmPos`: inline wrappers add tokens
  // that are not characters, so `start - contentStart` would drift.
  let localFrom = chars.findIndex((char) => char.pmPos >= start);
  if (localFrom < 0) localFrom = chars.length;
  let localTo = localFrom;
  for (let i = localFrom; i < chars.length; i += 1) {
    const char = chars[i]!;
    if (char.pmPos + char.ch.length > end) break;
    localTo = i + 1;
  }

  let quote = text.slice(localFrom, localTo);
  let quoteStart = localFrom;
  if (quote.trim().length === 0) {
    const trimmed = text.trim();
    quote = trimmed;
    quoteStart = trimmed.length > 0 ? text.indexOf(trimmed) : 0;
  }

  anchor.textQuote = quote;
  anchor.quoteOffset = quoteStart;
  anchor.textPrefix = text.slice(Math.max(0, quoteStart - CONTEXT_LENGTH), quoteStart);
  anchor.textSuffix = text.slice(quoteStart + quote.length, quoteStart + quote.length + CONTEXT_LENGTH);
  return anchor;
}

// ---------------------------------------------------------------------------
// ProseMirror resolution
// ---------------------------------------------------------------------------

interface QuoteMatch {
  from: number;
  to: number;
  score: number;
}

function findQuoteInChars(chars: readonly FlatPmChar[], anchor: ReviewAnchor): QuoteMatch | null {
  const quote = anchor.textQuote ?? '';
  if (quote.length === 0) return null;
  const text = charsToText(chars);
  let best: QuoteMatch | null = null;

  for (let i = 0; i + quote.length <= text.length; i += 1) {
    if (text.slice(i, i + quote.length) !== quote) continue;
    let score = 0;
    if (anchor.quoteOffset !== undefined && anchor.quoteOffset !== null) {
      if (i === anchor.quoteOffset) score += 4;
      else score -= Math.min(2, Math.abs(i - anchor.quoteOffset) / 40);
    }
    if (anchor.textPrefix && text.slice(Math.max(0, i - anchor.textPrefix.length), i) === anchor.textPrefix) {
      score += 2;
    }
    if (
      anchor.textSuffix &&
      text.slice(i + quote.length, i + quote.length + anchor.textSuffix.length) === anchor.textSuffix
    ) {
      score += 2;
    }
    if (!best || score > best.score) best = { from: i, to: i + quote.length, score };
  }
  return best;
}

/**
 * Minimum non-whitespace characters required on each bracket side when the anchor is resolved
 * against the element it was captured on (an in-place edit is expected to keep its surroundings).
 */
const CONTEXT_MIN_NON_WS = 3;
/**
 * Stricter bar for a document-wide bracket: two short brackets (`the`, `a`) would match almost
 * every paragraph, so a moved comment needs a specific context before it is followed.
 */
const STRONG_CONTEXT_MIN_NON_WS = 4;
/** A single-sided strong bracket (edit at the very start/end of a block) must be this specific. */
const STRONG_SINGLE_SIDE_MIN_NON_WS = 8;
/** Hard cap on a bracketed span so two distant matches cannot swallow a whole section. */
const CONTEXT_SPAN_LIMIT = 240;

interface ContextMatch {
  from: number;
  to: number;
  score: number;
}

interface NormalizedChars {
  text: string;
  /** For every UTF-16 code unit of `text`, the index of the source char entry it came from. */
  origin: number[];
}

function isWhitespaceChar(value: string): boolean {
  return /^\s$/.test(value);
}

function countNonWhitespace(value: string): number {
  let count = 0;
  for (const ch of value) {
    if (!isWhitespaceChar(ch)) count += 1;
  }
  return count;
}

/** Collapse whitespace runs to a single space, keeping a map back to the raw char entries. */
function normalizeChars(chars: readonly FlatPmChar[]): NormalizedChars {
  let text = '';
  const origin: number[] = [];
  let pendingSpace = false;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!.ch;
    if (isWhitespaceChar(ch)) {
      if (text.length > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      text += ' ';
      origin.push(i);
      pendingSpace = false;
    }
    text += ch;
    for (let unit = 0; unit < ch.length; unit += 1) origin.push(i);
  }

  return { text, origin };
}

/**
 * Bracket candidates for one side of the context, longest first.
 *
 * A prefix is matched by its longest trailing suffix (it abuts the quote from the left) and a
 * suffix by its longest leading prefix (it abuts from the right), so a partially edited context
 * still brackets the edited span.
 */
function contextCandidates(
  value: string,
  side: 'prefix' | 'suffix',
  minNonWhitespace: number,
): string[] {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed.length === 0) return [];
  const candidates: string[] = [];

  if (side === 'prefix') {
    for (let start = 0; start < trimmed.length; start += 1) {
      const candidate = trimmed.slice(start);
      if (countNonWhitespace(candidate) < minNonWhitespace) continue;
      candidates.push(candidate);
    }
    return candidates;
  }

  for (let end = trimmed.length; end > 0; end -= 1) {
    const candidate = trimmed.slice(0, end);
    if (countNonWhitespace(candidate) < minNonWhitespace) continue;
    candidates.push(candidate);
  }
  return candidates;
}

/**
 * Locate the span that an in-place edit replaced, using only `textPrefix` / `textSuffix`.
 *
 * Exact quote matching fails as soon as the author edits one character of the quoted phrase
 * (typo fix, applied suggestion, Track Changes). The surrounding context usually survives, so the
 * edited span is the text between the longest surviving trailing piece of `textPrefix` and the
 * longest surviving leading piece of `textSuffix`.
 *
 * @param options.requireStrong document-wide matching needs both sides to be specific (or one
 *        very specific side at the very start/end of the block); in-element matching only needs
 *        the context that is actually present in the anchor.
 */
function findContextSpanInChars(
  chars: readonly FlatPmChar[],
  anchor: ReviewAnchor,
  options: { requireStrong: boolean },
): ContextMatch | null {
  const { text, origin } = normalizeChars(chars);
  if (text.length === 0) return null;

  const rawPrefix = anchor.textPrefix ?? '';
  const rawSuffix = anchor.textSuffix ?? '';
  const prefixHasText = rawPrefix.trim().length > 0;
  const suffixHasText = rawSuffix.trim().length > 0;
  if (!prefixHasText && !suffixHasText) return null;

  const minNonWhitespace = options.requireStrong
    ? STRONG_CONTEXT_MIN_NON_WS
    : CONTEXT_MIN_NON_WS;
  // A one-sided bracket is only trusted document-wide when that side is very specific.
  const oneSidedMin = options.requireStrong ? STRONG_SINGLE_SIDE_MIN_NON_WS : CONTEXT_MIN_NON_WS;

  const prefixCandidates = prefixHasText
    ? contextCandidates(rawPrefix, 'prefix', prefixHasText && suffixHasText ? minNonWhitespace : oneSidedMin)
    : [];
  const suffixCandidates = suffixHasText
    ? contextCandidates(rawSuffix, 'suffix', prefixHasText && suffixHasText ? minNonWhitespace : oneSidedMin)
    : [];
  if (prefixHasText && prefixCandidates.length === 0) return null;
  if (suffixHasText && suffixCandidates.length === 0) return null;

  const spanLimit = Math.max((anchor.textQuote ?? '').length * 5, CONTEXT_SPAN_LIMIT);
  let best: ContextMatch | null = null;

  const consider = (startNorm: number, endNorm: number, score: number): void => {
    let start = startNorm;
    let end = endNorm;
    while (start < end && text[start] === ' ') start += 1;
    while (end > start && text[end - 1] === ' ') end -= 1;
    if (end <= start) return;

    const from = origin[start];
    const to = origin[end - 1];
    if (from === undefined || to === undefined) return;
    const toExclusive = to + 1;
    if (toExclusive - from > spanLimit) return;

    const candidate: ContextMatch = { from, to: toExclusive, score };
    if (
      !best ||
      candidate.score > best.score ||
      (candidate.score === best.score && candidate.from < best.from)
    ) {
      best = candidate;
    }
  };

  // Every surviving trailing piece of the prefix is a candidate span start; an absent prefix
  // means the edit touched the very start of the block.
  const starts: Array<{ pos: number; score: number }> = [];
  if (prefixCandidates.length === 0) {
    starts.push({ pos: 0, score: 0 });
  } else {
    for (const candidate of prefixCandidates) {
      const candidateNonWs = countNonWhitespace(candidate);
      let at = text.indexOf(candidate);
      let occurrences = 0;
      while (at >= 0 && occurrences < 8) {
        starts.push({ pos: at + candidate.length, score: candidateNonWs });
        occurrences += 1;
        at = text.indexOf(candidate, at + 1);
      }
    }
  }

  for (const start of starts) {
    if (suffixCandidates.length === 0) {
      // An absent suffix means the edit ran to the end of the block.
      consider(start.pos, text.length, start.score);
      continue;
    }
    for (const candidate of suffixCandidates) {
      const at = text.indexOf(candidate, start.pos);
      if (at < 0) continue;
      consider(start.pos, at, start.score + countNonWhitespace(candidate));
    }
  }

  return best;
}

function pmRangeFromChars(
  chars: readonly FlatPmChar[],
  match: QuoteMatch,
): { pmFrom: number; pmTo: number } | null {
  const first = chars[match.from];
  const last = chars[match.to - 1];
  if (!first || !last) return null;
  return { pmFrom: first.pmPos, pmTo: last.pmPos + last.ch.length };
}

function flattenNodeContent(node: PMNode, nodeStartPos: number): FlatPmChar[] {
  // `nodeStartPos` is the position before `node`; its content starts one further.
  return flattenPmTextBlock(node, nodeStartPos + 1);
}

/** Strict element-path walk returning the position before the matched node. */
function findPmNodeStartByElementPath(pmDoc: PMNode, path: readonly number[]): number | null {
  if (path.length === 0) return null;
  const root = pmDoc.firstChild;
  if (!root || !isDitaElementPmNode(root)) return null;

  let node = root;
  let nodeStart = 0;
  for (const targetIndex of path) {
    const found = nthDirectElementChild(node, nodeStart + 1, targetIndex);
    if (!found) return null;
    node = found.node;
    nodeStart = found.pos;
  }
  return nodeStart;
}

function nthDirectElementChild(
  parent: PMNode,
  parentContentStart: number,
  targetIndex: number,
): { node: PMNode; pos: number } | null {
  let elementIndex = 0;

  const search = (container: PMNode, containerContentStart: number): { node: PMNode; pos: number } | null => {
    let offset = containerContentStart;
    for (let i = 0; i < container.childCount; i += 1) {
      const child = container.child(i);
      const childPos = offset;
      offset += child.nodeSize;
      if (child.type.name === 'xml_text_block') {
        const nested = search(child, childPos + 1);
        if (nested) return nested;
        continue;
      }
      if (isXmlMetadataPmNode(child) || child.isText) continue;
      if (!isDitaElementPmNode(child)) continue;
      if (elementIndex === targetIndex) return { node: child, pos: childPos };
      elementIndex += 1;
    }
    return null;
  };

  return search(parent, parentContentStart);
}

function flattenPmDocBlocks(pmDoc: PMNode): TextBlockRef[] {
  const blocks: TextBlockRef[] = [];
  pmDoc.descendants((node, pos) => {
    if (node.isTextblock) blocks.push({ node, startPos: pos });
    return true;
  });
  return blocks;
}

function resolvedFromRange(
  confidence: ResolvedReviewAnchor['confidence'],
  elementPath: readonly number[],
  range: { pmFrom: number; pmTo: number },
): ResolvedReviewAnchor {
  return {
    matched: true,
    confidence,
    elementPath: [...elementPath],
    pmFrom: range.pmFrom,
    pmTo: range.pmTo,
  };
}

function nodeRange(node: PMNode, nodeStart: number): { pmFrom: number; pmTo: number } {
  return { pmFrom: nodeStart + 1, pmTo: nodeStart + 1 + node.content.size };
}

/**
 * Find `anchor.textQuote` inside `node`.
 *
 * A text block is matched directly. Any other container (a `<concept>`, `<body>`, `<section>`,
 * `<li>`, …) is searched text block by text block, so a comment captured on a paragraph whose
 * nearest id lives on an ancestor still resolves to that one paragraph instead of the whole
 * container.
 */
function findQuoteRangeWithinNode(
  node: PMNode,
  nodeStart: number,
  anchor: ReviewAnchor,
): { pmFrom: number; pmTo: number } | null {
  if (node.isTextblock) {
    const chars = flattenNodeContent(node, nodeStart);
    const match = findQuoteInChars(chars, anchor);
    return match ? pmRangeFromChars(chars, match) : null;
  }

  let found: { pmFrom: number; pmTo: number } | null = null;
  let sawTextBlock = false;
  node.descendants((child, relativePos) => {
    if (found) return false;
    if (!child.isTextblock) return true;
    sawTextBlock = true;
    // `descendants` reports positions relative to `node`'s content start.
    const blockStart = nodeStart + 1 + relativePos;
    const chars = flattenPmTextBlock(child, blockStart + 1);
    const match = findQuoteInChars(chars, anchor);
    if (match) {
      const range = pmRangeFromChars(chars, match);
      if (range) {
        found = range;
        return false;
      }
    }
    return false;
  });
  if (found) return found;
  if (sawTextBlock) return null;

  // Inline containers (`<xref>`, `<b>`, `<codeph>`, …) hold text directly: match their own
  // flattened content so a quote inside a nested inline element still resolves.
  const chars = flattenNodeContent(node, nodeStart);
  const match = findQuoteInChars(chars, anchor);
  return match ? pmRangeFromChars(chars, match) : null;
}

/**
 * Locate the edited span inside `node` from the anchor's prefix/suffix context.
 *
 * Same traversal contract as {@link findQuoteRangeWithinNode}: a text block is matched directly,
 * any other container is searched text block by text block, and an inline container falls back to
 * its own flattened content.
 */
function findContextRangeWithinNode(
  node: PMNode,
  nodeStart: number,
  anchor: ReviewAnchor,
  options: { requireStrong: boolean },
): { pmFrom: number; pmTo: number } | null {
  if (node.isTextblock) {
    const chars = flattenNodeContent(node, nodeStart);
    const match = findContextSpanInChars(chars, anchor, options);
    return match ? pmRangeFromChars(chars, match) : null;
  }

  let found: { pmFrom: number; pmTo: number } | null = null;
  let sawTextBlock = false;
  node.descendants((child, relativePos) => {
    if (found) return false;
    if (!child.isTextblock) return true;
    sawTextBlock = true;
    const blockStart = nodeStart + 1 + relativePos;
    const chars = flattenPmTextBlock(child, blockStart + 1);
    const match = findContextSpanInChars(chars, anchor, options);
    if (match) {
      const range = pmRangeFromChars(chars, match);
      if (range) {
        found = range;
        return false;
      }
    }
    return false;
  });
  if (found) return found;
  if (sawTextBlock) return null;

  const chars = flattenNodeContent(node, nodeStart);
  const match = findContextSpanInChars(chars, anchor, options);
  return match ? pmRangeFromChars(chars, match) : null;
}

/**
 * Whether `node` is a DITA element whose *bare text* lives in `xml_text_block` children only.
 *
 * In the ProseMirror DITA schema a mixed-content leaf such as `<note>Text</note>`,
 * `<li>Text</li>` or `<entry>Text</entry>` is a block container (never `isTextblock`) that holds a
 * single `xml_text_block` child. It is anchorable exactly like a text block; as soon as it gains a
 * real child block (`<p>`, `<ul>`, `<note>`, …) it becomes a container that must never absorb a
 * deleted child's comment.
 */
function isPmBareTextContainer(node: PMNode): boolean {
  if (!isDitaElementPmNode(node)) return false;
  const tag = getPmNodeTagName(node);
  if (!tag || XML_NON_ANCHORABLE_TAGS.has(tag)) return false;
  let sawTextBlock = false;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child.type.name === 'xml_text_block') {
      sawTextBlock = true;
      continue;
    }
    // Comments, PIs and CDATA are transparent metadata (note that `isXmlMetadataPmNode()` also
    // classifies `xml_text_block` as metadata, so it is handled above).
    if (isXmlMetadataPmNode(child)) continue;
    return false;
  }
  return sawTextBlock;
}

/**
 * Whether a ProseMirror node may be reported as a *surviving* anchor target on its own.
 *
 * Text blocks (`<p>`, `<title>`, `<cmd>`, `<codeblock>`, …), inline elements (`<b>`, `<codeph>`,
 * `<xref>`, …) and bare-text mixed containers (`<note>Text</note>`, `<li>Text</li>`,
 * `<entry>Text</entry>`, `<dd>`, `<info>`, …) qualify. Highlighting a whole
 * `<concept>`/`<conbody>`/`<section>`/`<ul>`/`<table>` — or a mixed container that holds child
 * blocks, such as `dita_p_block` or `<note><p>…</p></note>` — would paint the entire article for a
 * stale anchor, so those stay excluded.
 */
function isPmAnchorableLeafOrTextblock(node: PMNode): boolean {
  if (node.type.name === 'xml_text_block') return true;
  if (node.isTextblock) return true;
  if (node.isInline && isDitaElementPmNode(node)) return true;
  return isPmBareTextContainer(node);
}

/**
 * Range to highlight for a surviving anchor target.
 *
 * A text block or inline node is highlighted whole. A bare-text mixed container (`<note>`,
 * `<li>`, `<entry>`, …) is highlighted through its `xml_text_block` *content* range, so
 * `Decoration.inline(pmFrom, pmTo)` never straddles the container's block open/close tokens.
 */
function anchorableNodeRange(node: PMNode, nodeStart: number): { pmFrom: number; pmTo: number } {
  if (node.isTextblock || node.isInline) return nodeRange(node, nodeStart);

  let first: number | null = null;
  let last: number | null = null;
  let offset = nodeStart + 1;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child.type.name === 'xml_text_block' && child.content.size > 0) {
      if (first === null) first = offset + 1;
      last = offset + 1 + child.content.size;
    }
    offset += child.nodeSize;
  }
  if (first === null || last === null) return nodeRange(node, nodeStart);
  return { pmFrom: first, pmTo: last };
}

/** Best exact-quote match across every text block of the document. */
function findQuoteMatchAcrossBlocks(
  pmDoc: PMNode,
  anchor: ReviewAnchor,
): { range: { pmFrom: number; pmTo: number }; score: number } | null {
  let best: { range: { pmFrom: number; pmTo: number }; score: number } | null = null;
  for (const block of flattenPmDocBlocks(pmDoc)) {
    const chars = flattenPmTextBlock(block.node, block.startPos + 1);
    const match = findQuoteInChars(chars, anchor);
    if (!match) continue;
    const range = pmRangeFromChars(chars, match);
    if (!range) continue;
    if (!best || match.score > best.score) best = { range, score: match.score };
  }
  return best;
}

/** Best *strong* context-bracket match across every text block of the document. */
function findContextMatchAcrossBlocks(
  pmDoc: PMNode,
  anchor: ReviewAnchor,
): { pmFrom: number; pmTo: number } | null {
  let best: { pmFrom: number; pmTo: number; score: number } | null = null;
  for (const block of flattenPmDocBlocks(pmDoc)) {
    const chars = flattenPmTextBlock(block.node, block.startPos + 1);
    const match = findContextSpanInChars(chars, anchor, { requireStrong: true });
    if (!match) continue;
    const range = pmRangeFromChars(chars, match);
    if (!range) continue;
    if (!best || match.score > best.score) best = { ...range, score: match.score };
  }
  return best ? { pmFrom: best.pmFrom, pmTo: best.pmTo } : null;
}

/**
 * Resolve `anchor.structuralPath` to the nearest anchorable element, walking up segments only until
 * the enclosing text block (`…/p[0]/b[0]/codeph[0]` → `…/p[0]`) and never past it into
 * `<conbody>` / `<section>` / `<concept>`.
 */
function findAnchorableStructuralTarget(
  pmDoc: PMNode,
  path: string | undefined,
): { node: PMNode; pos: number } | null {
  const segments = parseStructuralPath(path);
  if (segments.length === 0) return null;
  const index = indexPmStructuralPaths(pmDoc);

  for (let length = segments.length; length >= 1; length -= 1) {
    const key = `/${segments
      .slice(0, length)
      .map((segment) => `${segment.tag}[${segment.index}]`)
      .join('/')}`;
    const entry = index.get(key);
    if (!entry) continue;
    const node = pmDoc.nodeAt(entry.pos);
    if (!node) continue;
    if (isPmAnchorableLeafOrTextblock(node)) return { node, pos: entry.pos };
  }
  return null;
}

/** Resolve a positional `elementPath` to an anchorable node (in-place rewrite fallback). */
function findAnchorableElementPathTarget(
  pmDoc: PMNode,
  path: readonly number[] | undefined,
): { node: PMNode; pos: number } | null {
  if (!path || path.length === 0) return null;
  const pos = findPmNodeStartByElementPath(pmDoc, path);
  if (pos === null) return null;
  const node = pmDoc.nodeAt(pos);
  if (!node || !isPmAnchorableLeafOrTextblock(node)) return null;
  return { node, pos };
}

/**
 * Resolve an anchor inside a ProseMirror document.
 *
 * The five steps match `resolveReviewAnchorInXml()` exactly, so the Visual highlight and the
 * Review sidebar's orphan status never disagree: a commented paragraph edited in place keeps its
 * comment (highlighting only the edited phrase), while a genuinely deleted paragraph orphans it.
 */
export function resolveReviewAnchorInPmDoc(
  pmDoc: PMNode,
  anchor: ReviewAnchor,
): ResolvedReviewAnchor {
  const fallbackElementPath = anchor.elementPath ?? [];

  // 1. exact-id: exact quote first, then the prefix/suffix bracket around an in-place edit.
  if (anchor.elementId) {
    const nodeStart = findPmPosByDitaId(pmDoc, anchor.elementId);
    if (nodeStart !== null) {
      const node = pmDoc.nodeAt(nodeStart);
      if (node) {
        const range =
          findQuoteRangeWithinNode(node, nodeStart, anchor) ??
          findContextRangeWithinNode(node, nodeStart, anchor, { requireStrong: false });
        if (range) return resolvedFromRange('exact-id', fallbackElementPath, range);
      }
    }
  }

  // 2. structural-path (per-tag XPath-style indices from `indexPmStructuralPaths`), then the
  //    positional `elementPath` captured with the anchor. Quote before context, never the whole
  //    container: a shifted paragraph must fall through to step 3 instead of claiming the node.
  const structuralEntry = findStructuralEntry(pmDoc, anchor.structuralPath);
  if (structuralEntry) {
    const node = pmDoc.nodeAt(structuralEntry.pos);
    if (node) {
      const range =
        findQuoteRangeWithinNode(node, structuralEntry.pos, anchor) ??
        findContextRangeWithinNode(node, structuralEntry.pos, anchor, { requireStrong: false });
      if (range) {
        return resolvedFromRange(
          'structural-path',
          resolvePmElementPath(pmDoc, range.pmFrom),
          range,
        );
      }
    }
  }
  const pathCandidate = anchor.elementPath ?? [];
  if (pathCandidate.length > 0) {
    const nodeStart = findPmNodeStartByElementPath(pmDoc, pathCandidate);
    if (nodeStart !== null) {
      const node = pmDoc.nodeAt(nodeStart);
      if (node) {
        const range =
          findQuoteRangeWithinNode(node, nodeStart, anchor) ??
          findContextRangeWithinNode(node, nodeStart, anchor, { requireStrong: false });
        if (range) return resolvedFromRange('structural-path', fallbackElementPath, range);
      }
    }
  }

  // 3. quote-fallback across every text block — BEFORE any whole-block fallback, so inserting a
  //    paragraph above a commented one follows the text to its new position.
  const quoteMatch = findQuoteMatchAcrossBlocks(pmDoc, anchor);
  if (quoteMatch) {
    return resolvedFromRange(
      'quote-fallback',
      resolvePmElementPath(pmDoc, quoteMatch.range.pmFrom),
      quoteMatch.range,
    );
  }
  const contextMatch = findContextMatchAcrossBlocks(pmDoc, anchor);
  if (contextMatch) {
    return resolvedFromRange(
      'quote-fallback',
      resolvePmElementPath(pmDoc, contextMatch.pmFrom),
      contextMatch,
    );
  }

  // 4a. The element survived and was rewritten in place: keep the comment on it (never on a root
  //     topic or a structural container that merely still carries the id).
  if (anchor.elementId) {
    const nodeStart = findPmPosByDitaId(pmDoc, anchor.elementId);
    if (nodeStart !== null) {
      const node = pmDoc.nodeAt(nodeStart);
      if (node && isPmAnchorableLeafOrTextblock(node)) {
        return resolvedFromRange(
          'exact-id',
          resolvePmElementPath(pmDoc, nodeStart + 1),
          anchorableNodeRange(node, nodeStart),
        );
      }
    }
  }

  // 4b. structural-path surviving textblock/inline (including the inline→textblock walk-up).
  const structuralTarget = findAnchorableStructuralTarget(pmDoc, anchor.structuralPath);
  if (structuralTarget) {
    return resolvedFromRange(
      'structural-path',
      resolvePmElementPath(pmDoc, structuralTarget.pos + 1),
      anchorableNodeRange(structuralTarget.node, structuralTarget.pos),
    );
  }
  if (parseStructuralPath(anchor.structuralPath).length === 0) {
    const elementPathTarget = findAnchorableElementPathTarget(pmDoc, anchor.elementPath);
    if (elementPathTarget) {
      return resolvedFromRange(
        'structural-path',
        resolvePmElementPath(pmDoc, elementPathTarget.pos + 1),
        anchorableNodeRange(elementPathTarget.node, elementPathTarget.pos),
      );
    }
  }

  // 5. orphaned
  return {
    matched: false,
    confidence: 'orphaned',
    elementPath: fallbackElementPath,
  };
}

// ---------------------------------------------------------------------------
// XML resolution (CodeMirror navigation + publish-time SME injection)
// ---------------------------------------------------------------------------

export interface XmlAnchorResolution {
  matched: boolean;
  confidence: ResolvedReviewAnchor['confidence'];
  elementPath: number[];
  line: number;
}

interface StructuralSegment {
  tag: string;
  index: number;
}

/** Parse `/concept[0]/conbody[0]/p[1]` into `{tag,index}` segments (XPath-style per-tag counts). */
function parseStructuralPath(path: string | undefined): StructuralSegment[] {
  if (!path) return [];
  const segments: StructuralSegment[] = [];
  const regex = /\/([^/[\]]+)\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(path)) !== null) {
    segments.push({ tag: match[1]!, index: Number(match[2]) });
  }
  return segments;
}

/**
 * Resolve a structural path against `indexPmStructuralPaths`. Matching is exact on purpose:
 * a partially matching path would silently anchor a review comment onto the wrong paragraph.
 * Stale paths fall through to the quote fallback instead.
 */
function findStructuralEntry(
  pmDoc: PMNode,
  path: string | undefined,
): { pos: number; nodeSize: number; tagName: string } | null {
  const segments = parseStructuralPath(path);
  if (segments.length === 0) return null;
  const key = `/${segments.map((segment) => `${segment.tag}[${segment.index}]`).join('/')}`;
  return indexPmStructuralPaths(pmDoc).get(key) ?? null;
}

/** Resolve `{tag,index}` segments against a slimdom tree (per-tag sibling counts). */
function findXmlElementByStructuralPath(
  root: slimdom.Element,
  segments: readonly StructuralSegment[],
): slimdom.Element | null {
  if (segments.length === 0) return null;
  const first = segments[0]!;
  if (first.tag !== root.tagName || first.index !== 0) return null;
  let current: slimdom.Element = root;
  for (const segment of segments.slice(1)) {
    const matches = directElementChildren(current).filter(
      (child) => child.tagName === segment.tag,
    );
    const next = matches[segment.index];
    if (!next) return null;
    current = next;
  }
  return current;
}

function directElementChildren(parent: slimdom.Element): slimdom.Element[] {
  const children: slimdom.Element[] = [];
  for (const child of parent.childNodes) {
    if (child.nodeType === ELEMENT_NODE) children.push(child as slimdom.Element);
  }
  return children;
}

function resolveXmlElementByPath(root: slimdom.Element, path: readonly number[]): slimdom.Element | null {
  let current: slimdom.Element | null = root;
  for (const index of path) {
    if (!current) return null;
    const children = directElementChildren(current);
    current = children[index] ?? null;
  }
  return current;
}

function xmlElementText(el: slimdom.Element): string {
  let out = '';
  const visit = (node: slimdom.Node): void => {
    for (const child of node.childNodes) {
      const type = child.nodeType;
      if (type === TEXT_NODE || type === CDATA_SECTION_NODE) {
        out += (child as slimdom.Text).data;
      } else if (type === ELEMENT_NODE) {
        visit(child as slimdom.Element);
      }
    }
  };
  visit(el);
  return out;
}

function normalizeForQuoteMatch(value: string): string {
  return value.split(PM_ATOM_SENTINEL).join('').replace(/\s+/g, ' ').trim();
}

/**
 * Pure structural containers that must never be reported as a *surviving* anchor target.
 *
 * Highlighting (or navigating to) a whole `<concept>`, `<conbody>`, `<section>`, `<ul>` or
 * `<table>` because a stale anchor still shares its id is exactly the bug this set prevents:
 * such a container would absorb a *deleted* child's comment.
 *
 * Only genuine element-only containers belong here. Text blocks (`<shortdesc>`, `<sli>`, `<dthd>`,
 * …) and mixed-content leaves (`<note>`, `<li>`, `<dd>`, `<entry>`, `<stentry>`, `<info>`,
 * `<stepxmp>`, `<stepresult>`, `<abstract>`, `<lq>`, `<choption>`, `<chdesc>`, `<glossdef>`,
 * `<itemgroup>`, …) are anchorable: `isXmlAnchorableLeafOrTextblock()` still rejects any of them
 * that grew child block elements (`<p>`, `<ul>`, …), so a container with real blocks never absorbs
 * a deleted child's comment.
 */
const XML_NON_ANCHORABLE_TAGS: ReadonlySet<string> = new Set<string>([
  'dita',
  ...DITA_TOPIC_ROOT_TAGS,
  ...DITA_MAP_ROOT_TAGS,
  ...DITA_STRUCTURAL_ELEMENT_CONTAINERS,
  'titlealts',
  'body',
  'bodydiv',
  'conbody',
  'conbodydiv',
  'taskbody',
  'refbody',
  'refbodydiv',
  'section',
  'sectiondiv',
  'example',
  'refsyn',
  'prereq',
  'context',
  'steps',
  'steps-unordered',
  'steps-informal',
  'stepsection',
  'step',
  'substeps',
  'substep',
  'result',
  'postreq',
  'tasktroubleshooting',
  'troublebody',
  'troubleshooting',
  'condition',
  'cause',
  'remedy',
  'choices',
  'choicetable',
  'chhead',
  'chrow',
  'dl',
  'dlhead',
  'dlentry',
  'ul',
  'ol',
  'sl',
  'div',
  'fig',
  'figgroup',
  'simpletable',
  'sthead',
  'strow',
  'table',
  'tgroup',
  'thead',
  'tbody',
  'row',
  'colspec',
  'spanspec',
  'properties',
  'prophead',
  'property',
  'hazardstatement',
  'messagepanel',
  'syntaxdiagram',
  'synblk',
  'glossentry',
  'glossBody',
  'glossAlt',
]);

/** Flatten an XML element's text into the same char shape the ProseMirror matcher uses. */
function elementChars(el: slimdom.Element): FlatPmChar[] {
  const chars: FlatPmChar[] = [];
  let index = 0;
  for (const ch of xmlElementText(el)) {
    chars.push({ ch, pmPos: index, nodeType: '#text', tagName: null });
    index += 1;
  }
  return chars;
}

function contextMatchesElement(
  el: slimdom.Element,
  anchor: ReviewAnchor,
  options: { requireStrong: boolean },
): boolean {
  return findContextSpanInChars(elementChars(el), anchor, options) !== null;
}

/**
 * Whether an XML element may be reported as a *surviving* anchor target on its own.
 *
 * True for text blocks (`<p>`, `<title>`, `<cmd>`, `<codeblock>`, …), inline elements (`<b>`,
 * `<codeph>`, `<xref>`, …) and specialized/unknown elements that hold only text or inline content.
 * False for topic roots, body/section/list/table/group containers and any mixed container that
 * still holds child block elements.
 */
function isXmlAnchorableLeafOrTextblock(el: slimdom.Element): boolean {
  const tag = el.tagName;
  if (!tag) return false;
  if (XML_NON_ANCHORABLE_TAGS.has(tag)) return false;

  const children = directElementChildren(el);
  if (children.some((child) => isBlockElementName(child.tagName))) return false;
  // An element left completely empty holds no reviewed content any more: a `<note>` whose only
  // `<p>` was deleted must orphan the thread instead of claiming the now-empty container.
  if (children.length === 0 && xmlElementText(el).trim().length === 0) return false;
  if (isInlineElementName(tag) || isBlockElementName(tag)) return true;
  // Unknown/specialized element: anchorable when it holds text or inline content only.
  return children.every((child) => isInlineElementName(child.tagName));
}

/** Tightest element inside `searchRoot` whose prefix/suffix context brackets an edit. */
function findXmlContextMatch(
  searchRoot: slimdom.Element,
  anchor: ReviewAnchor,
  options: { requireStrong: boolean },
): slimdom.Element | null {
  const candidates: Array<{ el: slimdom.Element; depth: number }> = [];
  const visit = (el: slimdom.Element, depth: number): void => {
    if (isXmlAnchorableLeafOrTextblock(el) && contextMatchesElement(el, anchor, options)) {
      candidates.push({ el, depth });
    }
    for (const child of directElementChildren(el)) visit(child, depth + 1);
  };
  visit(searchRoot, 0);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.depth - a.depth);
  return candidates[0]!.el;
}

/**
 * Resolve a structural path to the nearest anchorable element, walking up segments only until the
 * enclosing text block (`…/p[0]/b[0]/codeph[0]` → `…/p[0]`) and never past it into `<conbody>`,
 * `<section>` or the topic root.
 */
function findAnchorableXmlStructuralTarget(
  root: slimdom.Element,
  segments: readonly StructuralSegment[],
): slimdom.Element | null {
  for (let length = segments.length; length >= 1; length -= 1) {
    const el = findXmlElementByStructuralPath(root, segments.slice(0, length));
    if (el && isXmlAnchorableLeafOrTextblock(el)) return el;
  }
  return null;
}

function quoteMatchesElement(el: slimdom.Element, anchor: ReviewAnchor): boolean {
  const rawQuote = anchor.textQuote ?? '';
  if (rawQuote.trim().length === 0) return true;
  const quote = normalizeForQuoteMatch(rawQuote);
  if (quote.length === 0) return true;
  return normalizeForQuoteMatch(xmlElementText(el)).includes(quote);
}

function findXmlElementByPath(root: slimdom.Element, path: readonly number[]): slimdom.Element | null {
  if (path.length === 0) return root;
  return resolveXmlElementByPath(root, path);
}

function findXmlElementById(root: slimdom.Element, elementId: string): slimdom.Element | null {
  const target = elementId.trim();
  if (!target) return null;
  let found: slimdom.Element | null = null;

  const visit = (el: slimdom.Element, path: number[]): void => {
    if (found) return;
    if ((el.getAttribute('id') ?? '').trim() === target) {
      found = el;
      return;
    }
    const children = directElementChildren(el);
    for (let i = 0; i < children.length; i += 1) {
      visit(children[i]!, [...path, i]);
      if (found) return;
    }
  };
  visit(root, []);
  return found;
}

function xmlElementPathOf(root: slimdom.Element, target: slimdom.Element): number[] | null {
  const path: number[] = [];
  const visit = (el: slimdom.Element, trail: number[]): boolean => {
    if (el === target) {
      path.push(...trail);
      return true;
    }
    const children = directElementChildren(el);
    for (let i = 0; i < children.length; i += 1) {
      if (visit(children[i]!, [...trail, i])) return true;
    }
    return false;
  };
  return visit(root, []) ? path : null;
}

function lineOfElement(el: slimdom.Element): number {
  return getNodeSourceRange(el).open?.line ?? 1;
}

/**
 * Resolve an anchor inside raw topic XML (used by the review sidebar's orphan status, CodeMirror
 * navigation and publish-time SME note injection).
 *
 * Applies the exact same five-step order as `resolveReviewAnchorInPmDoc()` so the Visual highlight
 * and the sidebar's `锚点已失效` badge can never disagree about a thread.
 *
 * @returns the matched element path (0-based child indices from the document root element),
 *          the 1-based source line of its start tag, and the winning confidence level.
 */
export function resolveReviewAnchorInXml(
  xml: string,
  anchor: ReviewAnchor,
): XmlAnchorResolution {
  const parsed = parseXml(xml);
  const root = parsed.document.documentElement;
  if (!root) {
    return { matched: false, confidence: 'orphaned', elementPath: [], line: 1 };
  }

  const matchedResult = (
    confidence: XmlAnchorResolution['confidence'],
    el: slimdom.Element,
  ): XmlAnchorResolution => ({
    matched: true,
    confidence,
    elementPath: xmlElementPathOf(root, el) ?? [],
    line: lineOfElement(el),
  });

  // 1. exact-id: exact quote first, then the prefix/suffix bracket around an in-place edit.
  let idElement: slimdom.Element | null = null;
  if (anchor.elementId) {
    idElement = findXmlElementById(root, anchor.elementId);
    if (idElement) {
      if (quoteMatchesElement(idElement, anchor)) {
        return matchedResult('exact-id', idElement);
      }
      const contextElement = findXmlContextMatch(idElement, anchor, { requireStrong: false });
      if (contextElement) return matchedResult('exact-id', contextElement);
    }
  }

  // 2. structural-path (per-tag), then the positional elementPath captured with the anchor.
  const structuralSegments = parseStructuralPath(anchor.structuralPath);
  let pathElement: slimdom.Element | null = null;
  if (structuralSegments.length > 0) {
    pathElement = findXmlElementByStructuralPath(root, structuralSegments);
  }
  const pathCandidate = anchor.elementPath ?? [];
  if (!pathElement && pathCandidate.length > 0) {
    pathElement = findXmlElementByPath(root, pathCandidate);
  }
  if (pathElement) {
    if (quoteMatchesElement(pathElement, anchor)) {
      return matchedResult('structural-path', pathElement);
    }
    const contextElement = findXmlContextMatch(pathElement, anchor, { requireStrong: false });
    if (contextElement) return matchedResult('structural-path', contextElement);
  }

  // 3. quote-fallback across the whole document — BEFORE any whole-container fallback, so a new
  //    paragraph inserted above a commented one cannot steal the anchor.
  const normalizedQuote = normalizeForQuoteMatch(anchor.textQuote ?? '');
  if (normalizedQuote.length > 0) {
    let found: slimdom.Element | null = null;
    const containsQuote = (el: slimdom.Element): boolean =>
      normalizeForQuoteMatch(xmlElementText(el)).includes(normalizedQuote);
    // Descend to the *tightest* element that still contains the quote (a paragraph rather
    // than the whole <conbody>), preferring the structural target when it survived.
    const visit = (el: slimdom.Element): void => {
      if (found) return;
      for (const child of directElementChildren(el)) {
        if (containsQuote(child)) {
          visit(child);
          if (found) return;
        }
      }
      if (containsQuote(el)) found = el;
    };
    const searchRoots =
      pathElement && containsQuote(pathElement) ? [pathElement, root] : [root];
    for (const searchRoot of searchRoots) {
      visit(searchRoot);
      if (found) break;
    }
    if (found) return matchedResult('quote-fallback', found);
  }

  // 3b. The quote itself was edited: only a *strong* bracket may follow it document-wide.
  const strongContextElement = findXmlContextMatch(root, anchor, { requireStrong: true });
  if (strongContextElement) return matchedResult('quote-fallback', strongContextElement);

  // 4a. The element survived and was rewritten in place: keep the comment on it (never on a root
  //     topic or a structural container that merely still carries the id).
  if (idElement && isXmlAnchorableLeafOrTextblock(idElement)) {
    return matchedResult('exact-id', idElement);
  }

  // 4b. structural-path surviving textblock/inline (including the inline→textblock walk-up).
  if (structuralSegments.length > 0) {
    const structuralTarget = findAnchorableXmlStructuralTarget(root, structuralSegments);
    if (structuralTarget) return matchedResult('structural-path', structuralTarget);
  } else if (pathCandidate.length > 0 && pathElement) {
    if (isXmlAnchorableLeafOrTextblock(pathElement)) {
      return matchedResult('structural-path', pathElement);
    }
  }

  // 5. orphaned (still report the best structural / id location when one existed)
  const bestElement = pathElement ?? idElement;
  if (bestElement) {
    const path = xmlElementPathOf(root, bestElement) ?? pathCandidate;
    return {
      matched: false,
      confidence: 'orphaned',
      elementPath: path,
      line: lineOfElement(bestElement),
    };
  }

  return { matched: false, confidence: 'orphaned', elementPath: [], line: lineOfElement(root) };
}
