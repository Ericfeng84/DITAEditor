/**
 * Oxygen XML compatible `<?oxy_*?>` processing-instruction kernel.
 *
 * Everything here is isomorphic (zero `node:*` imports) and operates on plain XML strings.
 * All mutating helpers splice the original source ranges (`getNodeSourceRange`) so
 * unrelated bytes — XML declaration, DOCTYPE, comments, PIs, CDATA, attribute order and
 * formatting — survive untouched (minimal Git diff). Every produced document is validated
 * with `checkXmlWellFormed()`.
 */

import * as slimdom from 'slimdom';
import { isBlockElementName } from '../model/dita-elements.js';
import { checkXmlWellFormed, getNodeSourceRange, parseXml } from '../xml/parser.js';
import type {
  OxyChangeKind,
  OxyCommentItem,
  OxyCommentReply,
  OxyPiAttributes,
  OxyReviewParseResult,
  OxyTrackedChange,
} from './types.js';

const ELEMENT_NODE = 1;
const CDATA_SECTION_NODE = 4;
const PROCESSING_INSTRUCTION_NODE = 7;

const OXY_INSERT_START = 'oxy_insert_start';
const OXY_INSERT_END = 'oxy_insert_end';
const OXY_DELETE = 'oxy_delete';
const OXY_COMMENT_START = 'oxy_comment_start';
const OXY_COMMENT_END = 'oxy_comment_end';

const TRACK_CHANGE_PI_TARGETS = new Set<string>([
  OXY_INSERT_START,
  OXY_INSERT_END,
  OXY_DELETE,
]);
const COMMENT_PI_TARGETS = new Set<string>([OXY_COMMENT_START, OXY_COMMENT_END]);
/** Every `oxy_*` PI target this kernel understands. */
export const OXY_PI_TARGETS: ReadonlySet<string> = new Set<string>([
  ...TRACK_CHANGE_PI_TARGETS,
  ...COMMENT_PI_TARGETS,
]);

// ---------------------------------------------------------------------------
// Pseudo-attribute codec
// ---------------------------------------------------------------------------

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * Decode the XML entities Oxygen uses inside PI pseudo-attribute values.
 * Unknown entities are preserved verbatim so external metadata is never mangled.
 */
export function decodeOxyEntities(value: string): string {
  return value.replace(/&(#[xX][0-9A-Fa-f]+|#\d+|[A-Za-z][A-Za-z0-9._-]*);/g, (match, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

/**
 * Encode a PI pseudo-attribute value. `>` becomes `&gt;` so a literal `?>` can never
 * terminate the processing instruction early (the Oxygen convention).
 */
export function encodeOxyPiValue(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r/g, '&#13;')
    .replace(/\n/g, '&#10;');
}

const PI_ATTR_REGEX = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Parse pseudo-attributes preserving document order (unknown keys included). */
export function parseOxyPiAttributeMap(data: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  PI_ATTR_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PI_ATTR_REGEX.exec(data)) !== null) {
    const key = match[1];
    if (!key) continue;
    attrs[key] = decodeOxyEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

/**
 * Public typed view over the ordered pseudo-attribute map. `author` / `timestamp` are
 * omitted (typed as empty strings) for PIs such as `oxy_insert_end` that carry none.
 */
export function parseOxyPiData(data: string): OxyPiAttributes {
  return parseOxyPiAttributeMap(data) as unknown as OxyPiAttributes;
}

/** Serialize pseudo-attributes in insertion order, escaping XML entities and `?>`. */
export function serializeOxyPiData(
  attrs: OxyPiAttributes | Record<string, string | undefined>,
): string {
  const record = attrs as Record<string, string | undefined>;
  const parts: string[] = [];
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (value === undefined) continue;
    parts.push(`${key}="${encodeOxyPiValue(value)}"`);
  }
  return parts.join(' ');
}

/** Format a timestamp the way Oxygen writes it: `YYYYMMDDTHHMMSS+ZZZZ` (local time). */
export function formatOxyTimestamp(date: Date = new Date()): string {
  const pad = (value: number, width = 2): string => String(Math.abs(value)).padStart(width, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const offsetHours = Math.floor(Math.abs(offsetMinutes) / 60);
  const offsetRemainder = Math.abs(offsetMinutes) % 60;
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `T${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}` +
    `${sign}${pad(offsetHours)}${pad(offsetRemainder)}`
  );
}

function buildPi(target: string, attrs: Record<string, string | undefined>): string {
  const data = serializeOxyPiData(attrs);
  return data.length > 0 ? `<?${target} ${data}?>` : `<?${target}?>`;
}

// ---------------------------------------------------------------------------
// Document scan & pairing
// ---------------------------------------------------------------------------

interface OxyPiRecord {
  target: string;
  data: string;
  attributes: Record<string, string>;
  startOffset: number;
  endOffset: number;
  line: number;
  column: number;
  elementPath: number[];
  parentTag: string;
}

interface ElementSpan {
  tagName: string;
  start: number;
  end: number;
  isBlock: boolean;
}

interface OxyScan {
  pis: OxyPiRecord[];
  elements: ElementSpan[];
}

interface PiPair {
  start: OxyPiRecord;
  end: OxyPiRecord;
}

interface CommentPair extends PiPair {
  key: string;
}

interface InternalTrackedChange {
  id: string;
  kind: OxyChangeKind;
  author: string;
  timestamp: string;
  startPi: OxyPiRecord;
  endPi?: OxyPiRecord;
  deletePi?: OxyPiRecord;
}

interface OxyStructure {
  xml: string;
  scan: OxyScan;
  insertPairs: PiPair[];
  deletePis: OxyPiRecord[];
  commentPairs: CommentPair[];
  orphanedPis: Array<{ target: string; offset: number; line: number }>;
}

function offsetToLineColumn(xml: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < xml.length; i += 1) {
    if (xml[i] === '\n') {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

function elementContainsBlockChild(el: slimdom.Element): boolean {
  for (const child of el.childNodes) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    const childEl = child as slimdom.Element;
    if (isBlockElementName(childEl.tagName) || elementContainsBlockChild(childEl)) return true;
  }
  return false;
}

function scanOxyDocument(xml: string): OxyScan {
  const parsed = parseXml(xml);
  const pis: OxyPiRecord[] = [];
  const elements: ElementSpan[] = [];
  let fallbackCursor = 0;

  const resolvePiRange = (
    pi: slimdom.ProcessingInstruction,
    target: string,
  ): { start: number; end: number } => {
    const range = getNodeSourceRange(pi);
    if (range.open) {
      return { start: range.open.start, end: range.open.end };
    }
    const start = xml.indexOf(`<?${target}`, fallbackCursor);
    if (start < 0) {
      return { start: fallbackCursor, end: fallbackCursor };
    }
    const close = xml.indexOf('?>', start + 2);
    const end = close < 0 ? xml.length : close + 2;
    fallbackCursor = end;
    return { start, end };
  };

  const walk = (node: slimdom.Node, elementPath: number[], parentTag: string): void => {
    let elementIndex = 0;
    for (const child of node.childNodes) {
      const nodeType = child.nodeType;
      if (nodeType === ELEMENT_NODE) {
        const el = child as slimdom.Element;
        const range = getNodeSourceRange(el);
        const start = range.open?.start ?? -1;
        const end = range.close?.end ?? range.open?.end ?? -1;
        elements.push({
          tagName: el.tagName,
          start,
          end,
          isBlock: isBlockElementName(el.tagName) || elementContainsBlockChild(el),
        });
        walk(el, [...elementPath, elementIndex], el.tagName);
        elementIndex += 1;
      } else if (nodeType === PROCESSING_INSTRUCTION_NODE) {
        const pi = child as slimdom.ProcessingInstruction;
        const { start, end } = resolvePiRange(pi, pi.target);
        const position = getNodeSourceRange(pi).open ?? {
          line: offsetToLineColumn(xml, start).line,
          column: offsetToLineColumn(xml, start).column,
        };
        pis.push({
          target: pi.target,
          data: pi.data,
          attributes: parseOxyPiAttributeMap(pi.data),
          startOffset: start,
          endOffset: end,
          line: position.line,
          column: position.column,
          elementPath,
          parentTag,
        });
        if (end > fallbackCursor) fallbackCursor = end;
      }
    }
  };

  walk(parsed.document, [], '');
  pis.sort((a, b) => a.startOffset - b.startOffset);
  return { pis, elements };
}

function popMatching(stack: OxyPiRecord[], endPi: OxyPiRecord): OxyPiRecord | undefined {
  const endMid = endPi.attributes.mid;
  if (endMid) {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i]!.attributes.mid === endMid) {
        const [record] = stack.splice(i, 1);
        return record;
      }
    }
  }
  return stack.pop();
}

function buildOxyStructure(xml: string): OxyStructure {
  const scan = scanOxyDocument(xml);
  const insertStacks: OxyPiRecord[] = [];
  const commentStacks: OxyPiRecord[] = [];
  const insertPairs: PiPair[] = [];
  const deletePis: OxyPiRecord[] = [];
  const rawCommentPairs: PiPair[] = [];
  const orphanedPis: Array<{ target: string; offset: number; line: number }> = [];

  for (const pi of scan.pis) {
    if (pi.target === OXY_INSERT_START) {
      insertStacks.push(pi);
    } else if (pi.target === OXY_INSERT_END) {
      const start = popMatching(insertStacks, pi);
      if (start) insertPairs.push({ start, end: pi });
      else orphanedPis.push({ target: pi.target, offset: pi.startOffset, line: pi.line });
    } else if (pi.target === OXY_DELETE) {
      deletePis.push(pi);
    } else if (pi.target === OXY_COMMENT_START) {
      commentStacks.push(pi);
    } else if (pi.target === OXY_COMMENT_END) {
      const start = popMatching(commentStacks, pi);
      if (start) rawCommentPairs.push({ start, end: pi });
      else orphanedPis.push({ target: pi.target, offset: pi.startOffset, line: pi.line });
    }
  }

  for (const start of insertStacks) {
    orphanedPis.push({ target: start.target, offset: start.startOffset, line: start.line });
  }
  for (const start of commentStacks) {
    orphanedPis.push({ target: start.target, offset: start.startOffset, line: start.line });
  }

  const commentPairs: CommentPair[] = rawCommentPairs
    .slice()
    .sort((a, b) => a.start.startOffset - b.start.startOffset)
    .map((pair, index) => ({
      ...pair,
      key:
        pair.start.attributes.mid ??
        pair.start.attributes.id ??
        `oxy-comment-${index}`,
    }));

  orphanedPis.sort((a, b) => a.offset - b.offset);
  return { xml, scan, insertPairs, deletePis, commentPairs, orphanedPis };
}

function hasBlockElementBetween(scan: OxyScan, from: number, to: number): boolean {
  return scan.elements.some((el) => el.isBlock && el.start >= from && el.end <= to && el.start >= 0);
}

function fragmentHasBlockElement(fragment: string): boolean {
  const tagRegex = /<([A-Za-z_][\w.:-]*)[\s/>]/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(fragment)) !== null) {
    const tag = match[1];
    if (tag && isBlockElementName(tag)) return true;
  }
  return false;
}

/** Strip markup for a compact sidebar/tooltip preview. */
export function plainTextFromXmlFragment(fragment: string): string {
  const withoutCdata = fragment.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const withoutTags = withoutCdata.replace(/<[^>]*>/g, '');
  return decodeOxyEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

function previewOf(fragment: string): string {
  return plainTextFromXmlFragment(fragment).slice(0, 160);
}

function authorSlug(author: string): string {
  const slug = author.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return slug.length > 0 ? slug : 'anonymous';
}

function internalChanges(structure: OxyStructure): InternalTrackedChange[] {
  const changes: InternalTrackedChange[] = [];
  let insertIndex = 0;
  let deleteIndex = 0;

  const insertSorted = structure.insertPairs
    .slice()
    .sort((a, b) => a.start.startOffset - b.start.startOffset);
  for (const pair of insertSorted) {
    const attrs = pair.start.attributes;
    const author = attrs.author ?? '';
    const timestamp = attrs.timestamp ?? '';
    changes.push({
      id: attrs.id ?? `insert-${insertIndex}-${authorSlug(author)}-${timestamp}`,
      kind: 'insert',
      author,
      timestamp,
      startPi: pair.start,
      endPi: pair.end,
    });
    insertIndex += 1;
  }

  const deleteSorted = structure.deletePis
    .slice()
    .sort((a, b) => a.startOffset - b.startOffset);
  for (const pi of deleteSorted) {
    const attrs = pi.attributes;
    const author = attrs.author ?? '';
    const timestamp = attrs.timestamp ?? '';
    changes.push({
      id: attrs.id ?? `delete-${deleteIndex}-${authorSlug(author)}-${timestamp}`,
      kind: 'delete',
      author,
      timestamp,
      startPi: pi,
      deletePi: pi,
    });
    deleteIndex += 1;
  }

  changes.sort((a, b) => a.startPi.startOffset - b.startPi.startOffset);
  return changes;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** Parse paired tracked changes, comments/replies and orphaned `oxy_*` PIs. */
export function parseOxyReviewItems(xml: string): OxyReviewParseResult {
  const structure = buildOxyStructure(xml);
  const changes: OxyTrackedChange[] = internalChanges(structure).map((change) => {
    const isInsert = change.kind === 'insert';
    const rawContent = isInsert
      ? xml.slice(change.startPi.endOffset, change.endPi!.startOffset)
      : plainTextFromXmlFragment(change.deletePi!.attributes.content ?? '');
    return {
      id: change.id,
      kind: change.kind,
      author: change.author,
      timestamp: change.timestamp,
      textPreview: previewOf(rawContent),
      rawContent,
      isBlockLevel: isInsert
        ? hasBlockElementBetween(
            structure.scan,
            change.startPi.endOffset,
            change.endPi!.startOffset,
          )
        : fragmentHasBlockElement(change.deletePi!.attributes.content ?? ''),
      startOffset: change.startPi.startOffset,
      endOffset: isInsert ? change.endPi!.endOffset : change.startPi.endOffset,
      line: change.startPi.line,
      column: change.startPi.column,
      elementPath: [...change.startPi.elementPath],
    };
  });

  const comments: OxyCommentItem[] = [];
  const commentByKey = new Map<string, OxyCommentItem>();
  const replyParentByKey = new Map<string, OxyCommentItem>();

  const toCommentItem = (pair: CommentPair): OxyCommentItem => {
    const attrs = pair.start.attributes;
    const inner = xml.slice(pair.start.endOffset, pair.end.startOffset);
    return {
      id: pair.key,
      author: attrs.author ?? '',
      timestamp: attrs.timestamp ?? '',
      comment: attrs.comment ?? '',
      resolved: attrs.flag === 'done',
      mid: attrs.mid,
      textPreview: previewOf(inner),
      isBlockLevel: hasBlockElementBetween(
        structure.scan,
        pair.start.endOffset,
        pair.end.startOffset,
      ),
      startOffset: pair.start.startOffset,
      endOffset: pair.end.endOffset,
      line: pair.start.line,
      column: pair.start.column,
      elementPath: [...pair.start.elementPath],
      replies: [],
    };
  };

  for (const pair of structure.commentPairs) {
    const parentId = pair.start.attributes.parentID;
    if (!parentId) {
      const item = toCommentItem(pair);
      comments.push(item);
      commentByKey.set(item.id, item);
      if (item.mid) commentByKey.set(item.mid, item);
      continue;
    }

    const parent = commentByKey.get(parentId) ?? replyParentByKey.get(parentId);
    const attrs = pair.start.attributes;
    const reply: OxyCommentReply = {
      id: pair.key,
      parentId,
      author: attrs.author ?? '',
      timestamp: attrs.timestamp ?? '',
      comment: attrs.comment ?? '',
      resolved: attrs.flag === 'done',
      startOffset: pair.start.startOffset,
      endOffset: pair.end.endOffset,
    };
    if (parent) {
      parent.replies.push(reply);
      replyParentByKey.set(reply.id, parent);
    } else {
      // Unknown parent: surface the reply as its own thread rather than dropping it.
      const item = toCommentItem(pair);
      comments.push(item);
      commentByKey.set(item.id, item);
      if (item.mid) commentByKey.set(item.mid, item);
    }
  }

  return { changes, comments, orphanedPis: structure.orphanedPis };
}

// ---------------------------------------------------------------------------
// Deterministic XML edits (always validated)
// ---------------------------------------------------------------------------

interface Splice {
  start: number;
  end: number;
  text: string;
}

function applySplices(xml: string, splices: Splice[]): string {
  const sorted = [...splices].sort((a, b) => b.start - a.start);
  let output = xml;
  for (const splice of sorted) {
    output = output.slice(0, splice.start) + splice.text + output.slice(splice.end);
  }
  return output;
}

function isWellFormed(xml: string): boolean {
  return checkXmlWellFormed(xml).ok;
}

function applyValidatedSplices(xml: string, splices: Splice[]): string {
  if (splices.length === 0) return xml;
  const candidate = applySplices(xml, splices);
  return isWellFormed(candidate) ? candidate : xml;
}

function removePiSplice(pi: OxyPiRecord): Splice {
  return { start: pi.startOffset, end: pi.endOffset, text: '' };
}

/**
 * Accept one tracked change (remove its revision markers only).
 * Returns the input unchanged when `changeId` does not resolve.
 */
export function acceptTrackedChange(xml: string, changeId: string): string {
  const structure = buildOxyStructure(xml);
  const change = internalChanges(structure).find((item) => item.id === changeId);
  if (!change) return xml;
  if (change.kind === 'insert') {
    return applyValidatedSplices(xml, [
      removePiSplice(change.startPi),
      removePiSplice(change.endPi!),
    ]);
  }
  return applyValidatedSplices(xml, [removePiSplice(change.deletePi!)]);
}

/**
 * Reject one tracked change.
 * - insert: remove the whole `oxy_insert_start … oxy_insert_end` range.
 * - delete: remove the PI and restore the decoded `content`; if restoring the raw XML
 *   fragment would break well-formedness the content is escaped as plain text instead.
 */
export function rejectTrackedChange(xml: string, changeId: string): string {
  const structure = buildOxyStructure(xml);
  const change = internalChanges(structure).find((item) => item.id === changeId);
  if (!change) return xml;

  if (change.kind === 'insert') {
    const candidate = applySplices(xml, [
      {
        start: change.startPi.startOffset,
        end: change.endPi!.endOffset,
        text: '',
      },
    ]);
    return isWellFormed(candidate) ? candidate : xml;
  }

  const content = change.deletePi!.attributes.content ?? '';
  const restoreRaw = applySplices(xml, [
    {
      start: change.deletePi!.startOffset,
      end: change.deletePi!.endOffset,
      text: content,
    },
  ]);
  if (isWellFormed(restoreRaw)) return restoreRaw;

  // Malformed fragment (e.g. `<b>` without a closing tag): fall back to escaped text.
  const escaped = applySplices(xml, [
    {
      start: change.deletePi!.startOffset,
      end: change.deletePi!.endOffset,
      text: encodeOxyPiValue(content),
    },
  ]);
  if (isWellFormed(escaped)) return escaped;

  // Last resort: drop the revision marker so the document always stays well-formed.
  return applyValidatedSplices(xml, [removePiSplice(change.deletePi!)]);
}

/** Accept every tracked change; comments and unrelated PIs are untouched. */
export function acceptAllTrackedChanges(xml: string): { xml: string; acceptedCount: number } {
  const structure = buildOxyStructure(xml);
  const changes = internalChanges(structure);
  if (changes.length === 0) return { xml, acceptedCount: 0 };

  const splices: Splice[] = [];
  for (const change of changes) {
    if (change.kind === 'insert') {
      splices.push(removePiSplice(change.startPi), removePiSplice(change.endPi!));
    } else {
      splices.push(removePiSplice(change.deletePi!));
    }
  }
  const candidate = applySplices(xml, splices);
  if (!isWellFormed(candidate)) return { xml, acceptedCount: 0 };
  return { xml: candidate, acceptedCount: changes.length };
}

/** Reject every tracked change; nested revisions are unwound innermost-first. */
export function rejectAllTrackedChanges(xml: string): { xml: string; rejectedCount: number } {
  let current = xml;
  let rejectedCount = 0;
  const maxIterations = 5000;

  for (let i = 0; i < maxIterations; i += 1) {
    const structure = buildOxyStructure(current);
    const changes = internalChanges(structure);
    if (changes.length === 0) break;
    const target = changes[changes.length - 1]!;
    const next = rejectTrackedChange(current, target.id);
    if (next === current) break;
    current = next;
    rejectedCount += 1;
  }

  return { xml: current, rejectedCount };
}

/** Count pending revisions + unresolved top-level XML comment threads. */
export function countPendingTrackedChanges(xml: string): {
  insertions: number;
  deletions: number;
  total: number;
  xmlCommentsOpen: number;
} {
  const { changes, comments } = parseOxyReviewItems(xml);
  const insertions = changes.filter((change) => change.kind === 'insert').length;
  const deletions = changes.filter((change) => change.kind === 'delete').length;
  return {
    insertions,
    deletions,
    total: insertions + deletions,
    xmlCommentsOpen: comments.filter((comment) => !comment.resolved).length,
  };
}

// ---------------------------------------------------------------------------
// XML-level comment authoring
// ---------------------------------------------------------------------------

export interface OxyCommentInsertOptions {
  author: string;
  comment: string;
  /** Defaults to `formatOxyTimestamp()` (now). */
  timestamp?: string;
  /** Wrap `xml.slice(startOffset, endOffset)` with the comment PI pair. */
  startOffset: number;
  endOffset: number;
  mid?: string;
  id?: string;
}

function nextCommentMid(xml: string): string {
  const { comments } = parseOxyReviewItems(xml);
  let max = 0;
  for (const comment of comments) {
    for (const key of [comment.id, comment.mid]) {
      const match = key ? /^c(\d+)$/.exec(key) : null;
      if (match) max = Math.max(max, Number(match[1]));
    }
    for (const reply of comment.replies) {
      const match = /^c(\d+)$/.exec(reply.id);
      if (match) max = Math.max(max, Number(match[1]));
    }
  }
  return `c${max + 1}`;
}

function assertOffsets(xml: string, startOffset: number, endOffset: number): void {
  if (
    !Number.isInteger(startOffset) ||
    !Number.isInteger(endOffset) ||
    startOffset < 0 ||
    endOffset < startOffset ||
    endOffset > xml.length
  ) {
    throw new RangeError(
      `Invalid comment range [${startOffset}, ${endOffset}) for XML document of length ${xml.length}.`,
    );
  }
}

/** Wrap an existing XML range with a new Oxygen comment PI pair. */
export function insertOxyComment(xml: string, options: OxyCommentInsertOptions): string {
  assertOffsets(xml, options.startOffset, options.endOffset);
  const mid = options.mid ?? nextCommentMid(xml);
  const attributes: Record<string, string | undefined> = {
    author: options.author,
    timestamp: options.timestamp ?? formatOxyTimestamp(),
    comment: options.comment,
    mid,
  };
  if (options.id !== undefined) attributes.id = options.id;

  const startPi = buildPi(OXY_COMMENT_START, attributes);
  const endPi = `<?${OXY_COMMENT_END}?>`;
  return applyValidatedSplices(xml, [
    { start: options.endOffset, end: options.endOffset, text: endPi },
    { start: options.startOffset, end: options.startOffset, text: startPi },
  ]);
}

export interface OxyCommentReplyOptions {
  author: string;
  comment: string;
  timestamp?: string;
  mid?: string;
  id?: string;
}

/** Attach an Oxygen reply PI pair (carrying `parentID`) immediately after the parent start PI. */
export function replyOxyComment(
  xml: string,
  parentId: string,
  options: OxyCommentReplyOptions,
): string {
  const structure = buildOxyStructure(xml);
  const parentPair = structure.commentPairs.find((pair) => pair.key === parentId);
  if (!parentPair) return xml;

  const parentRef =
    parentPair.start.attributes.mid ?? parentPair.start.attributes.id ?? parentPair.key;
  const attributes: Record<string, string | undefined> = {
    author: options.author,
    timestamp: options.timestamp ?? formatOxyTimestamp(),
    comment: options.comment,
    parentID: parentRef,
    mid: options.mid ?? nextCommentMid(xml),
  };
  if (options.id !== undefined) attributes.id = options.id;

  const startPi = buildPi(OXY_COMMENT_START, attributes);
  const endPi = `<?${OXY_COMMENT_END}?>`;
  return applyValidatedSplices(xml, [
    {
      start: parentPair.start.endOffset,
      end: parentPair.start.endOffset,
      text: startPi + endPi,
    },
  ]);
}

function rebuildCommentStartPi(attrs: Record<string, string>): string {
  return buildPi(OXY_COMMENT_START, attrs);
}

/** Add or remove `flag="done"` on a comment (or reply) PI, preserving other attributes. */
export function setOxyCommentResolved(xml: string, id: string, resolved: boolean): string {
  const structure = buildOxyStructure(xml);
  const pair = structure.commentPairs.find((item) => item.key === id);
  if (!pair) return xml;

  const attributes: Record<string, string | undefined> = { ...pair.start.attributes };
  if (resolved) attributes.flag = 'done';
  else delete attributes.flag;

  return applyValidatedSplices(xml, [
    {
      start: pair.start.startOffset,
      end: pair.start.endOffset,
      text: rebuildCommentStartPi(attributes as Record<string, string>),
    },
  ]);
}

/** Delete a comment (and cascade its reply PI pairs), keeping the annotated body text. */
export function deleteOxyComment(xml: string, id: string): string {
  const structure = buildOxyStructure(xml);
  const pairsByKey = new Map<string, CommentPair>();
  for (const pair of structure.commentPairs) pairsByKey.set(pair.key, pair);

  const target = pairsByKey.get(id);
  if (!target) return xml;

  const toDelete = new Set<CommentPair>([target]);
  // Cascade direct and nested replies (parentID may point at a reply's mid).
  let changed = true;
  while (changed) {
    changed = false;
    for (const pair of structure.commentPairs) {
      if (toDelete.has(pair)) continue;
      const parentId = pair.start.attributes.parentID;
      if (!parentId) continue;
      for (const candidate of toDelete) {
        if (candidate.key === parentId) {
          toDelete.add(pair);
          changed = true;
          break;
        }
      }
    }
  }

  const splices: Splice[] = [];
  for (const pair of toDelete) {
    splices.push(removePiSplice(pair.start), removePiSplice(pair.end));
  }
  return applyValidatedSplices(xml, splices);
}

// ---------------------------------------------------------------------------
// Edit planning for publish preprocessing
// ---------------------------------------------------------------------------

export interface OxyReviewRange {
  kind: 'insert' | 'delete' | 'comment';
  id: string;
  author: string;
  timestamp: string;
  comment?: string;
  content?: string;
  resolved: boolean;
  parentTag: string;
  isBlockLevel: boolean;
  startPiStart: number;
  startPiEnd: number;
  endPiStart?: number;
  endPiEnd?: number;
  contentStart: number;
  contentEnd: number;
  rawContent: string;
}

/**
 * Flatten tracked changes + comments into an ordered edit plan with exact PI and content
 * offsets. Used by `preprocessTopicXmlForPublish('review-highlight')` to wrap revisions
 * without re-scanning the document.
 */
export function collectOxyReviewRanges(xml: string): OxyReviewRange[] {
  const structure = buildOxyStructure(xml);
  const ranges: OxyReviewRange[] = [];

  for (const change of internalChanges(structure)) {
    if (change.kind === 'insert') {
      ranges.push({
        kind: 'insert',
        id: change.id,
        author: change.author,
        timestamp: change.timestamp,
        resolved: false,
        parentTag: change.startPi.parentTag,
        isBlockLevel: hasBlockElementBetween(
          structure.scan,
          change.startPi.endOffset,
          change.endPi!.startOffset,
        ),
        startPiStart: change.startPi.startOffset,
        startPiEnd: change.startPi.endOffset,
        endPiStart: change.endPi!.startOffset,
        endPiEnd: change.endPi!.endOffset,
        contentStart: change.startPi.endOffset,
        contentEnd: change.endPi!.startOffset,
        rawContent: xml.slice(change.startPi.endOffset, change.endPi!.startOffset),
      });
      continue;
    }

    const content = change.deletePi!.attributes.content ?? '';
    ranges.push({
      kind: 'delete',
      id: change.id,
      author: change.author,
      timestamp: change.timestamp,
      content,
      resolved: false,
      parentTag: change.deletePi!.parentTag,
      isBlockLevel: fragmentHasBlockElement(content),
      startPiStart: change.deletePi!.startOffset,
      startPiEnd: change.deletePi!.endOffset,
      contentStart: change.deletePi!.startOffset,
      contentEnd: change.deletePi!.endOffset,
      rawContent: content,
    });
  }

  for (const pair of structure.commentPairs) {
    const attrs = pair.start.attributes;
    ranges.push({
      kind: 'comment',
      id: pair.key,
      author: attrs.author ?? '',
      timestamp: attrs.timestamp ?? '',
      comment: attrs.comment ?? '',
      resolved: attrs.flag === 'done',
      parentTag: pair.start.parentTag,
      isBlockLevel: hasBlockElementBetween(
        structure.scan,
        pair.start.endOffset,
        pair.end.startOffset,
      ),
      startPiStart: pair.start.startOffset,
      startPiEnd: pair.start.endOffset,
      endPiStart: pair.end.startOffset,
      endPiEnd: pair.end.endOffset,
      contentStart: pair.start.endOffset,
      contentEnd: pair.end.startOffset,
      rawContent: xml.slice(pair.start.endOffset, pair.end.startOffset),
    });
  }

  ranges.sort((a, b) => a.startPiStart - b.startPiStart);
  return ranges;
}

/** Remove every PI whose target is in `targets` (default: all known `oxy_*` targets). */
export function stripOxyPis(
  xml: string,
  targets: ReadonlySet<string> = OXY_PI_TARGETS,
): string {
  const structure = buildOxyStructure(xml);
  const splices: Splice[] = [];
  for (const pi of structure.scan.pis) {
    if (targets.has(pi.target)) splices.push(removePiSplice(pi));
  }
  return applyValidatedSplices(xml, splices);
}

/** Strip `oxy_comment_start` / `oxy_comment_end` PIs only, keeping annotated body text. */
export function stripOxyCommentPis(xml: string): string {
  return stripOxyPis(xml, COMMENT_PI_TARGETS);
}

/** True when `fragment` parses as well-formed XML content inside a plain wrapper element. */
export function isWellFormedXmlFragment(fragment: string): boolean {
  if (fragment.trim().length === 0) return true;
  try {
    const parsed = parseXml(`<fragment-root>${fragment}</fragment-root>`);
    return parsed.document.documentElement !== null;
  } catch {
    return false;
  }
}
