/**
 * Phase 24 Stage 3 — ProseMirror Track Changes & review highlight plugin.
 *
 * The document stays 100% lossless: revisions live in the existing `xml_pi_inline` /
 * `xml_pi_block` nodes (Oxygen-compatible `<?oxy_insert_start?>` … `<?oxy_insert_end?>` pairs and
 * `<?oxy_delete content="…"?>`), never in ProseMirror marks. That keeps `rawAttrs` order, PI
 * order and the deterministic serializer untouched.
 *
 * Two responsibilities:
 * 1. Decorate the canvas from those PIs plus the resolved SQLite SME anchors (`dita-sme-anchor`).
 * 2. Intercept text input / paste / deletions while Track Changes is enabled, producing
 *    `oxy_insert_*` and `oxy_delete` PIs inside ONE undoable transaction.
 *
 * Structural edits (cross-block selections, tables, element deletes) are never forced into PIs:
 * they fall through to normal ProseMirror behavior and raise a non-blocking notice instead.
 */
import { Fragment, type Node as PMNode, type Schema, type Slice } from 'prosemirror-model';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import {
  formatOxyTimestamp,
  parseOxyPiData,
  parseXml,
  resolveReviewAnchorInPmDoc,
  serializeOxyPiData,
  serializePmBlockToXml,
  slimdomToPmDoc,
  type TrackChangesDisplayMode,
} from '@dita/core';
import type { ReviewThreadView } from '../../services/review-api.js';

export const DITA_REVIEW_KEY = new PluginKey('ditaReview');

export interface ReviewPluginOptions {
  /** Current author (display name) written into the revision PIs. */
  getAuthor: () => string;
  getTrackChangesEnabled: () => boolean;
  getDisplayMode: () => TrackChangesDisplayMode;
  isReadOnly: () => boolean;
  /** Threads of the file currently open in the canvas. */
  getThreads: () => ReviewThreadView[];
  getActiveItemId: () => string | null;
  /**
   * Range of the comment composer that currently has focus in the review sidebar.
   * Decorated so the target text stays highlighted while the user types the comment.
   */
  getComposerAnchor?: () => { pmFrom?: number; pmTo?: number } | null;
  /** Non-blocking notice when an edit cannot be recorded as a revision. */
  onStructuralBypass: () => void;
  /** Click on an `oxy_insert` range / `oxy_delete` chip. */
  onReviewRangeClick: (info: ReviewRangeClickInfo) => void;
}

export interface ReviewRangeClickInfo {
  id: string;
  kind: 'insert' | 'delete';
  author: string;
  timestamp: string;
  preview: string;
  /** Document range of the decorated insertion/comment; absent for standalone delete chips. */
  from?: number;
  to?: number;
  top: number;
  left: number;
}

export interface ReviewPiPair {
  id: string;
  kind: 'insert' | 'comment';
  author: string;
  timestamp: string;
  comment?: string;
  startPos: number;
  startSize: number;
  endPos: number;
  endSize: number;
  contentFrom: number;
  contentTo: number;
}

export interface ReviewDeletePi {
  id: string;
  author: string;
  timestamp: string;
  content: string;
  pos: number;
  size: number;
}

export interface ReviewDocScan {
  insertPairs: ReviewPiPair[];
  commentPairs: ReviewPiPair[];
  deletes: ReviewDeletePi[];
}

interface RawPi {
  pos: number;
  size: number;
  target: string;
  data: string;
}

const REVIEW_PI_TARGETS = new Set([
  'oxy_insert_start',
  'oxy_insert_end',
  'oxy_delete',
  'oxy_comment_start',
  'oxy_comment_end',
]);

function isReviewPi(target: string): boolean {
  return REVIEW_PI_TARGETS.has(target);
}

function collectPis(doc: PMNode): RawPi[] {
  const records: RawPi[] = [];
  doc.descendants((node, pos) => {
    const typeName = node.type.name;
    if (typeName === 'xml_pi_inline' || typeName === 'xml_pi_block') {
      records.push({
        pos,
        size: node.nodeSize,
        target: String(node.attrs['target'] ?? ''),
        data: String(node.attrs['data'] ?? ''),
      });
      return false;
    }
    return true;
  });
  return records;
}

function pairPis(
  records: RawPi[],
  startTarget: string,
  endTarget: string,
  kind: 'insert' | 'comment',
): ReviewPiPair[] {
  const open = new Map<string, { record: RawPi; attrs: Record<string, string> }>();
  const pairs: ReviewPiPair[] = [];
  let anonymous = 0;
  for (const record of records) {
    if (record.target === startTarget) {
      const attrs = parseOxyPiData(record.data) as unknown as Record<string, string>;
      const id = String(attrs['id'] ?? `anon-${kind}-${(anonymous += 1)}`);
      open.set(id, { record, attrs });
      continue;
    }
    if (record.target !== endTarget) continue;
    const attrs = parseOxyPiData(record.data) as unknown as Record<string, string>;
    const id = String(attrs['id'] ?? '');
    const entry = open.get(id) ?? open.values().next().value;
    if (!entry) continue;
    open.delete(id);
    const startAttrs = entry.attrs;
    pairs.push({
      id: String(startAttrs['id'] ?? `anon-${kind}-${pairs.length + 1}`),
      kind,
      author: String(startAttrs['author'] ?? ''),
      timestamp: String(startAttrs['timestamp'] ?? ''),
      comment: startAttrs['comment'],
      startPos: entry.record.pos,
      startSize: entry.record.size,
      endPos: record.pos,
      endSize: record.size,
      contentFrom: entry.record.pos + entry.record.size,
      contentTo: record.pos,
    });
  }
  return pairs;
}

/** Scan one ProseMirror document for paired revisions and `oxy_delete` chips. */
export function scanReviewPis(doc: PMNode): ReviewDocScan {
  const records = collectPis(doc);
  const deletes: ReviewDeletePi[] = [];
  for (const record of records) {
    if (record.target !== 'oxy_delete') continue;
    const attrs = parseOxyPiData(record.data) as unknown as Record<string, string>;
    deletes.push({
      id: String(attrs['id'] ?? `delete-${deletes.length + 1}`),
      author: String(attrs['author'] ?? ''),
      timestamp: String(attrs['timestamp'] ?? ''),
      content: String(attrs['content'] ?? ''),
      pos: record.pos,
      size: record.size,
    });
  }
  return {
    insertPairs: pairPis(records, 'oxy_insert_start', 'oxy_insert_end', 'insert'),
    commentPairs: pairPis(records, 'oxy_comment_start', 'oxy_comment_end', 'comment'),
    deletes,
  };
}

/** `true` when the range sits strictly inside one of the author's own insert pairs. */
export function findOwnInsertPair(
  scan: ReviewDocScan,
  from: number,
  to: number,
  author: string,
): ReviewPiPair | null {
  for (const pair of scan.insertPairs) {
    if (pair.author !== author) continue;
    if (from >= pair.contentFrom && to <= pair.contentTo) return pair;
  }
  return null;
}

function makePiNode(
  schema: Schema,
  target: string,
  attrs: Record<string, string | undefined>,
  inline: boolean,
): PMNode {
  const type = inline ? schema.nodes['xml_pi_inline'] : schema.nodes['xml_pi_block'];
  if (!type) throw new Error('The document schema has no review PI node.');
  return type.create({ target, data: serializeOxyPiData(attrs) });
}

let revisionSequence = 0;
function nextRevisionId(): string {
  revisionSequence += 1;
  return `dita-${Date.now().toString(36)}-${revisionSequence}`;
}

/**
 * Serialize an inline slice back to an XML fragment (used for the `content` attribute of
 * `oxy_delete`, so rejecting a deletion restores text *and* inline tags).
 */
export function serializeInlineSliceToXml(schema: Schema, parent: PMNode, slice: Slice): string {
  const wrapperType = schema.nodes['dita_p'] ?? parent.type;
  const wrapper = wrapperType.create(parent.attrs, slice.content);
  const xml = serializePmBlockToXml(wrapper).trim();
  return xml.replace(/^<[^>]+>/, '').replace(/<\/[^>]+>$/, '');
}

/** Parse an `oxy_delete@content` XML fragment back into inline nodes for the target block. */
export function inlineNodesFromXmlFragment(fragment: string, schema: Schema): PMNode[] {
  if (!fragment) return [];
  // Never `trim()` the payload: a deleted trailing space is content too and must come back on
  // Reject (`content="Old "` restores "Old " + "Hello", not "OldHello").
  const wrapper = `<?xml version="1.0" encoding="UTF-8"?><topic id="review-fragment"><title>fragment</title><body><p>${fragment}</p></body></topic>`;
  try {
    const parsed = parseXml(wrapper);
    const doc = slimdomToPmDoc(parsed);
    const nodes: PMNode[] = [];
    let inBody = false;
    doc.descendants((node) => {
      if (node.type.name === 'dita_body') {
        inBody = true;
        return true;
      }
      // Only the body paragraph carries the fragment: the wrapper `<title>` is scaffolding and
      // would otherwise glom its "fragment" placeholder text onto every restored deletion.
      if (inBody && node.isTextblock) {
        node.forEach((child) => nodes.push(child));
        return false;
      }
      return true;
    });
    if (nodes.length > 0) return nodes;
  } catch {
    // Malformed fragment: fall back to plain text below.
  }
  const fallback = schema.text(fragment.replace(/<[^>]*>/g, ''));
  return fallback.text ? [fallback] : [];
}

/**
 * Which key produced a deletion. `backward` is Backspace, `forward` is Delete and `selection` is a
 * non-empty selection replacement.
 */
export type DeleteDirection = 'backward' | 'forward' | 'selection';

function piTargetOf(node: PMNode | null | undefined): string {
  if (!node) return '';
  const typeName = node.type.name;
  if (typeName !== 'xml_pi_inline' && typeName !== 'xml_pi_block') return '';
  return String(node.attrs['target'] ?? '');
}

function piDataOf(node: PMNode): Record<string, string> {
  return parseOxyPiData(String(node.attrs['data'] ?? '')) as unknown as Record<string, string>;
}

/** A review PI sitting directly next to a caret/range position. */
interface NeighbourPi {
  node: PMNode;
  pos: number;
}

/** The `oxy_delete` chip immediately before `pos`, if any. */
function deleteChipBefore(doc: PMNode, pos: number): NeighbourPi | null {
  if (pos <= 0) return null;
  const node = doc.resolve(pos).nodeBefore;
  if (!node || piTargetOf(node) !== 'oxy_delete') return null;
  return { node, pos: pos - node.nodeSize };
}

/** The `oxy_delete` chip immediately after `pos`, if any. */
function deleteChipAfter(doc: PMNode, pos: number): NeighbourPi | null {
  const node = doc.resolve(pos).nodeAfter;
  if (!node || piTargetOf(node) !== 'oxy_delete') return null;
  return { node, pos };
}

/** The review PI node starting exactly at `pos`, if any. */
function reviewPiAt(doc: PMNode, pos: number): PMNode | null {
  const node = doc.nodeAt(pos);
  return node && isReviewPi(piTargetOf(node)) ? node : null;
}

/**
 * Replace an existing `oxy_delete` chip with a merged one. The chip keeps its `id` (and therefore its
 * SQLite thread/comment association) and only the `timestamp` + `content` are refreshed.
 */
function mergeDeleteChip(
  tr: Transaction,
  schema: Schema,
  chip: NeighbourPi,
  timestamp: string,
  newContent: string,
  mode: 'prepend' | 'append',
): PMNode {
  const data = piDataOf(chip.node);
  const existing = String(data['content'] ?? '');
  const merged = makePiNode(
    schema,
    'oxy_delete',
    {
      ...data,
      timestamp,
      content: mode === 'prepend' ? newContent + existing : existing + newContent,
    },
    true,
  );
  tr.replaceWith(chip.pos, chip.pos + chip.node.nodeSize, merged);
  return merged;
}

/** Serialize inline nodes back into the `content` attribute payload of an `oxy_delete` chip. */
function serializeInlineNodes(schema: Schema, parent: PMNode, nodes: PMNode[]): string {
  const wrapperType = schema.nodes['dita_p'] ?? parent.type;
  const wrapper = wrapperType.create(parent.attrs, Fragment.fromArray(nodes));
  const xml = serializePmBlockToXml(wrapper).trim();
  return xml.replace(/^<[^>]+>/, '').replace(/<\/[^>]+>$/, '');
}

/**
 * Build the `content` payload of a tracked deletion.
 *
 * Revision PIs already inside the deleted range are flattened: an `oxy_delete` contributes its
 * deleted text and every zero-width marker (`oxy_insert_*`, `oxy_comment_*`) is dropped. Oxygen's
 * `content` attribute is plain XML, so nesting `<?oxy_delete?>` inside it would corrupt the file.
 */
function deletedContentOf(schema: Schema, parent: PMNode, slice: Slice): string {
  const raw = serializeInlineSliceToXml(schema, parent, slice);
  if (!/<\?oxy_(?:insert_start|insert_end|delete|comment_start|comment_end)\b/.test(raw)) {
    return raw;
  }
  const nodes: PMNode[] = [];
  for (const child of inlineNodesFromXmlFragment(raw, schema)) {
    const target = piTargetOf(child);
    if (target === 'oxy_delete') {
      nodes.push(...inlineNodesFromXmlFragment(String(piDataOf(child)['content'] ?? ''), schema));
      continue;
    }
    if (isReviewPi(target)) continue;
    nodes.push(child);
  }
  return serializeInlineNodes(schema, parent, nodes);
}

/**
 * A selection that covers only one marker of an author's insert pair would orphan the other one,
 * so it is widened to the whole pending insertion.
 */
function expandOverOwnInsertPairs(
  scan: ReviewDocScan,
  from: number,
  to: number,
  author: string,
): { from: number; to: number } {
  let nextFrom = from;
  let nextTo = to;
  for (const pair of scan.insertPairs) {
    if (pair.author !== author) continue;
    const pairEnd = pair.contentTo + pair.endSize;
    const includesStart = nextFrom <= pair.startPos && nextTo > pair.startPos;
    const includesEnd = nextFrom <= pair.contentTo && nextTo > pair.contentTo;
    if (includesStart !== includesEnd) {
      nextFrom = Math.min(nextFrom, pair.startPos);
      nextTo = Math.max(nextTo, pairEnd);
    }
  }
  return { from: nextFrom, to: nextTo };
}

function isActive(options: ReviewPluginOptions): boolean {
  return (
    options.getTrackChangesEnabled() && options.getDisplayMode() === 'all' && !options.isReadOnly()
  );
}

/**
 * Build the transaction that replaces `[from, to)` with a tracked deletion mark and (optionally)
 * new tracked insertion. Returns `null` when the range is structural.
 */
export function buildTrackedEdit(
  state: EditorState,
  from: number,
  to: number,
  text: string,
  options: {
    author: string;
    timestamp?: string;
    /** Defaults to `selection`, the behavior used when replacing a non-empty selection. */
    direction?: DeleteDirection;
  },
): Transaction | null {
  const { doc, schema } = state;
  const direction: DeleteDirection = options.direction ?? 'selection';
  const timestamp = options.timestamp ?? formatOxyTimestamp();
  const id = nextRevisionId();
  const tr = state.tr;
  const scan = scanReviewPis(doc);
  const ownPair = findOwnInsertPair(scan, Math.min(from, to), Math.max(from, to), options.author);

  if (ownPair && text.length > 0) {
    // Typing inside your own pending insertion: no nested PIs, just edit the text.
    tr.insertText(text, from, to);
    tr.setSelection(TextSelection.create(tr.doc, from + text.length));
    return tr;
  }

  if (ownPair) {
    // Deleting inside your own pending insertion stays a plain deletion.
    tr.delete(from, to);
    cleanupEmptyInsertPairs(tr);
    tr.setSelection(TextSelection.create(tr.doc, Math.min(from, tr.doc.content.size)));
    return tr;
  }

  let insertAt = from;
  if (from !== to) {
    const expanded = expandOverOwnInsertPairs(scan, from, to, options.author);
    const deleteFrom = expanded.from;
    const deleteTo = expanded.to;
    const $from = doc.resolve(deleteFrom);
    const $to = doc.resolve(deleteTo);
    const structural =
      !$from.parent.isTextblock ||
      !$to.parent.isTextblock ||
      !$from.sameParent($to) ||
      sliceHasBlockNode(doc.slice(deleteFrom, deleteTo));
    if (structural) return null;

    const content = deletedContentOf(schema, $from.parent, doc.slice(deleteFrom, deleteTo));

    // Consecutive Backspace / Delete keystrokes coalesce into one chip per author, so a run of
    // deletions reads as a single strikethrough instead of a row of one-character chips.
    const followingChip = direction === 'backward' ? deleteChipAfter(doc, deleteTo) : null;
    if (followingChip && piDataOf(followingChip.node)['author'] === options.author) {
      mergeDeleteChip(tr, schema, followingChip, timestamp, content, 'prepend');
      tr.delete(deleteFrom, deleteTo);
      tr.setSelection(TextSelection.create(tr.doc, deleteFrom));
      return tr;
    }

    const precedingChip = direction === 'forward' ? deleteChipBefore(doc, deleteFrom) : null;
    if (precedingChip && piDataOf(precedingChip.node)['author'] === options.author) {
      const merged = mergeDeleteChip(tr, schema, precedingChip, timestamp, content, 'append');
      tr.delete(deleteFrom, deleteTo);
      tr.setSelection(TextSelection.create(tr.doc, precedingChip.pos + merged.nodeSize));
      return tr;
    }

    if (!content) {
      tr.delete(deleteFrom, deleteTo);
      cleanupEmptyInsertPairs(tr);
      tr.setSelection(TextSelection.create(tr.doc, deleteFrom));
      return tr;
    }

    const deletePi = makePiNode(
      schema,
      'oxy_delete',
      { author: options.author, timestamp, id, content },
      true,
    );
    tr.replaceWith(deleteFrom, deleteTo, deletePi);
    // Backspace keeps the caret before the chip (repeat deletes leftward), forward Delete and
    // selection replacement put it after the chip (repeat deletes rightward).
    insertAt = direction === 'backward' ? deleteFrom : deleteFrom + deletePi.nodeSize;
  }

  if (text.length === 0) {
    tr.setSelection(TextSelection.create(tr.doc, insertAt));
    return tr;
  }

  const startPi = makePiNode(
    schema,
    'oxy_insert_start',
    { author: options.author, timestamp, id },
    true,
  );
  const endPi = makePiNode(schema, 'oxy_insert_end', {}, true);
  tr.insert(insertAt, startPi);
  const textAt = insertAt + startPi.nodeSize;
  tr.insertText(text, textAt);
  tr.insert(textAt + text.length, endPi);
  tr.setSelection(TextSelection.create(tr.doc, textAt + text.length));
  return tr;
}

function sliceHasBlockNode(slice: Slice): boolean {
  let hasBlock = false;
  slice.content.forEach((child) => {
    if (child.isBlock) hasBlock = true;
  });
  return hasBlock;
}

/** Remove `oxy_insert_start` / `oxy_insert_end` pairs that no longer wrap any content. */
function cleanupEmptyInsertPairs(tr: Transaction): void {
  const pairs = scanReviewPis(tr.doc).insertPairs;
  const empty = pairs
    .filter((pair) => pair.contentTo === pair.contentFrom)
    .sort((a, b) => b.startPos - a.startPos);
  for (const pair of empty) {
    const endPos = pair.contentTo;
    if (endPos + pair.endSize <= tr.doc.content.size) {
      tr.delete(endPos, endPos + pair.endSize);
    }
    if (pair.startPos + pair.startSize <= tr.doc.content.size) {
      tr.delete(pair.startPos, pair.startPos + pair.startSize);
    }
  }
}

/**
 * One-step deletion of plain text or another author's insertion (recorded as `oxy_delete`).
 *
 * Revision chips and zero-width markers are never destroyed by a keystroke: Accept/Reject is the
 * only way to drop a tracked deletion. The caret steps over them instead.
 */
function handleDeleteRange(
  view: EditorView,
  from: number,
  to: number,
  direction: DeleteDirection,
  options: ReviewPluginOptions,
): boolean {
  if (from >= to) return false;
  const { state } = view;
  const author = options.getAuthor();
  const scan = scanReviewPis(state.doc);
  const ownPair = findOwnInsertPair(scan, from, to, author);

  if (ownPair) {
    const tr = state.tr.delete(from, to);
    cleanupEmptyInsertPairs(tr);
    tr.setSelection(TextSelection.create(tr.doc, Math.min(from, tr.doc.content.size)));
    view.dispatch(tr);
    return true;
  }

  const single = reviewPiAt(state.doc, from);
  const singleTarget = piTargetOf(single);

  // Stepping into your own pending insertion: delete the character next to the marker instead of
  // spending a keystroke on the zero-width marker itself.
  if (single && (singleTarget === 'oxy_insert_end' || singleTarget === 'oxy_insert_start')) {
    const pair = scan.insertPairs.find(
      (candidate) =>
        candidate.author === author &&
        (singleTarget === 'oxy_insert_end' ? candidate.endPos : candidate.startPos) === from,
    );
    if (pair && pair.contentTo > pair.contentFrom) {
      if (singleTarget === 'oxy_insert_end' && direction === 'backward') {
        const before = state.doc.resolve(pair.contentTo).nodeBefore;
        if (before) {
          // Delete one character (not the whole text node that happens to end at the marker).
          const size = before.isText ? 1 : before.nodeSize;
          return handleDeleteRange(
            view,
            pair.contentTo - size,
            pair.contentTo,
            'backward',
            options,
          );
        }
      }
      if (singleTarget === 'oxy_insert_start' && direction === 'forward') {
        const after = state.doc.resolve(pair.contentFrom).nodeAfter;
        if (after) {
          const size = after.isText ? 1 : after.nodeSize;
          return handleDeleteRange(
            view,
            pair.contentFrom,
            pair.contentFrom + size,
            'forward',
            options,
          );
        }
      }
    }
  }

  if (single) {
    // A non-empty selection that covers only a revision chip never reaches for text outside it.
    if (direction === 'selection') {
      const cursor = from + single.nodeSize;
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, cursor)));
      return true;
    }

    // A revision chip (or a run of adjacent review PIs) must never be destroyed by a keystroke:
    // Accept/Reject is the only way to drop a tracked deletion. But the keystroke must not be
    // swallowed either (QA defect D1): when real content sits immediately beyond the chip(s) in
    // the same textblock, delete THAT unit instead of spending the key on a zero-width marker.
    // `buildTrackedEdit` then coalesces it into the adjacent same-author chip.
    // `from` is the chip's own start in both directions (`from .. from + nodeSize`), so the
    // textblock bounds come from there.
    const $pos = state.doc.resolve(from);
    if ($pos.parent.isTextblock) {
      const blockStart = $pos.start();
      const blockEnd = $pos.end();
      if (direction === 'forward') {
        let cursor = from;
        while (cursor < blockEnd) {
          const pi = reviewPiAt(state.doc, cursor);
          if (!pi) break;
          cursor += pi.nodeSize;
        }
        const next = cursor < blockEnd ? state.doc.resolve(cursor).nodeAfter : null;
        if (next) {
          const size = next.isText ? 1 : next.nodeSize;
          if (size > 0 && cursor + size <= blockEnd) {
            return handleDeleteRange(view, cursor, cursor + size, 'forward', options);
          }
        }
        // Nothing deletable remains to the right inside this paragraph: step past the chip(s).
        view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, cursor)));
        return true;
      }
      // Backward: the walk starts left of the chip and skips every contiguous review PI.
      let cursor = from;
      while (cursor > blockStart) {
        const before = state.doc.resolve(cursor).nodeBefore;
        if (!before || !isReviewPi(piTargetOf(before))) break;
        cursor -= before.nodeSize;
      }
      const previous = cursor > blockStart ? state.doc.resolve(cursor).nodeBefore : null;
      if (previous) {
        const size = previous.isText ? 1 : previous.nodeSize;
        if (size > 0 && cursor - size >= blockStart) {
          return handleDeleteRange(view, cursor - size, cursor, 'backward', options);
        }
      }
      // Nothing deletable remains to the left inside this paragraph: step past the chip(s).
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, cursor)));
      return true;
    }

    // Block-level PI: never cross the block boundary, only move the caret over the marker.
    const cursor = direction === 'backward' ? from : from + single.nodeSize;
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, cursor)));
    return true;
  }

  const tr = buildTrackedEdit(state, from, to, '', { author, direction });
  if (!tr) {
    options.onStructuralBypass();
    return false;
  }
  view.dispatch(tr);
  return true;
}

interface ReviewPluginStateValue {
  options: ReviewPluginOptions;
}

function buildDecorations(
  state: EditorState,
  options: ReviewPluginOptions,
): DecorationSet {
  const decorations: Decoration[] = [];
  const displayMode = options.getDisplayMode();
  const scan = scanReviewPis(state.doc);

  for (const pair of scan.insertPairs) {
    if (pair.contentTo <= pair.contentFrom) continue;
    if (displayMode === 'final') continue;
    const attrs: Record<string, string> = {
      class:
        displayMode === 'original' ? 'dita-oxy-insert dita-oxy-insert-hidden' : 'dita-oxy-insert',
      'data-oxy-id': pair.id,
      'data-oxy-kind': 'insert',
      'data-oxy-author': pair.author,
    };
    if (pair.author) attrs['title'] = pair.author;
    decorations.push(Decoration.inline(pair.contentFrom, pair.contentTo, attrs));
  }

  for (const pair of scan.commentPairs) {
    if (pair.contentTo <= pair.contentFrom) continue;
    decorations.push(
      Decoration.inline(pair.contentFrom, pair.contentTo, {
        class: 'dita-oxy-comment',
        'data-oxy-id': pair.id,
        'data-oxy-kind': 'comment',
        ...(pair.comment ? { title: pair.comment } : {}),
      }),
    );
  }

  const composer = options.getComposerAnchor?.();
  if (
    composer &&
    composer.pmFrom !== undefined &&
    composer.pmTo !== undefined &&
    composer.pmTo > composer.pmFrom &&
    composer.pmTo <= state.doc.content.size
  ) {
    decorations.push(
      Decoration.inline(composer.pmFrom, composer.pmTo, {
        class: 'dita-review-composer-anchor',
        'data-review-composer-anchor': 'true',
      }),
    );
  }

  const activeItemId = options.getActiveItemId();
  for (const thread of options.getThreads()) {
    const resolved = resolveReviewAnchorInPmDoc(state.doc, thread.anchor);
    const threadFrom = resolved.pmFrom;
    const threadTo = resolved.pmTo;
    if (!resolved.matched || threadFrom === undefined || threadTo === undefined) continue;
    if (threadTo <= threadFrom) continue;
    const classes = ['dita-sme-anchor'];
    if (thread.status === 'resolved') classes.push('dita-sme-resolved');
    if (thread.id === activeItemId) classes.push('dita-review-active');
    decorations.push(
      Decoration.inline(threadFrom, threadTo, {
        class: classes.join(' '),
        'data-review-thread-id': thread.id,
      }),
    );
  }

  return DecorationSet.create(state.doc, decorations);
}

/** Compact single-line preview of a revision range. */
function previewOfRange(state: EditorState, from: number, to: number): string {
  return state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function createReviewPlugin(options: ReviewPluginOptions): Plugin<ReviewPluginStateValue> {
  return new Plugin<ReviewPluginStateValue>({
    key: DITA_REVIEW_KEY,
    state: {
      init: () => ({ options }),
      apply: (_tr, value) => value,
    },
    props: {
      decorations(state) {
        return buildDecorations(state, options);
      },
      handleTextInput(view, from, to, text) {
        if (!isActive(options) || !text) return false;
        const tr = buildTrackedEdit(view.state, from, to, text, { author: options.getAuthor() });
        if (!tr) {
          options.onStructuralBypass();
          return false;
        }
        view.dispatch(tr);
        return true;
      },
      handlePaste(view, event) {
        if (!isActive(options)) return false;
        const clipboard = event.clipboardData;
        if (!clipboard) return false;
        const text = clipboard.getData('text/plain');
        const html = clipboard.getData('text/html');
        if (!text || html) return false;
        const { from, to } = view.state.selection;
        const tr = buildTrackedEdit(view.state, from, to, text, { author: options.getAuthor() });
        if (!tr) {
          options.onStructuralBypass();
          return false;
        }
        view.dispatch(tr);
        event.preventDefault();
        return true;
      },
      handleKeyDown(view, event) {
        if (!isActive(options)) return false;
        if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
        if (event.metaKey || event.ctrlKey || event.altKey) return false;
        const { from, to, empty } = view.state.selection;
        if (!empty) return handleDeleteRange(view, from, to, 'selection', options);
        if (event.key === 'Backspace') {
          if (from <= 0) return false;
          return handleDeleteRange(view, from - 1, from, 'backward', options);
        }
        if (to >= view.state.doc.content.size) return false;
        return handleDeleteRange(view, to, to + 1, 'forward', options);
      },
      handleClick(view, pos) {
        const scan = scanReviewPis(view.state.doc);
        for (const pair of scan.insertPairs) {
          if (pos >= pair.contentFrom && pos <= pair.contentTo) {
            emitRangeClick(view, options, {
              id: pair.id,
              kind: 'insert',
              author: pair.author,
              timestamp: pair.timestamp,
              preview: previewOfRange(view.state, pair.contentFrom, pair.contentTo),
              from: pair.contentFrom,
              to: pair.contentTo,
            });
            return false;
          }
        }
        const node = view.state.doc.nodeAt(pos);
        const target = node ? String(node.attrs['target'] ?? '') : '';
        if (node && target === 'oxy_delete') {
          const attrs = parseOxyPiData(String(node.attrs['data'] ?? '')) as unknown as Record<
            string,
            string
          >;
          emitRangeClick(view, options, {
            id: String(attrs['id'] ?? ''),
            kind: 'delete',
            author: String(attrs['author'] ?? ''),
            timestamp: String(attrs['timestamp'] ?? ''),
            preview: String(attrs['content'] ?? '').slice(0, 120),
            from: pos,
            to: pos + node.nodeSize,
          });
        }
        return false;
      },
    },
  });
}

function emitRangeClick(
  view: EditorView,
  options: ReviewPluginOptions,
  info: Omit<ReviewRangeClickInfo, 'top' | 'left'>,
): void {
  let top = 0;
  let left = 0;
  try {
    const coords = view.coordsAtPos(info.from ?? 0);
    top = coords.bottom;
    left = coords.left;
  } catch {
    // Detached view: the popover simply opens at the origin; the sidebar still works.
  }
  options.onReviewRangeClick({ ...info, top, left });
}

/**
 * Metadata helper: a store change (threads, active item, display mode) is not a document change,
 * so the canvas dispatches an empty transaction carrying this flag to force a decoration redraw.
 */
export function refreshReviewDecorations(state: EditorState): Transaction {
  return state.tr.setMeta(DITA_REVIEW_KEY, { refresh: true });
}

/** Accept/reject helpers operate on the live document in one undoable transaction. */
export function removeReviewPiById(state: EditorState, id: string): Transaction | null {
  const scan = scanReviewPis(state.doc);
  const pair =
    scan.insertPairs.find((item) => item.id === id) ??
    scan.commentPairs.find((item) => item.id === id) ??
    null;
  const tr = state.tr;
  if (pair) {
    tr.delete(pair.endPos, pair.endPos + pair.endSize);
    tr.delete(pair.startPos, pair.startPos + pair.startSize);
    return tr;
  }
  const del = scan.deletes.find((item) => item.id === id);
  if (del) {
    tr.delete(del.pos, del.pos + del.size);
    return tr;
  }
  return null;
}

/** Reject an insertion: drop the markers *and* the content they wrap. */
export function removeInsertPairWithContent(state: EditorState, id: string): Transaction | null {
  const pair = scanReviewPis(state.doc).insertPairs.find((item) => item.id === id);
  if (!pair) return null;
  const tr = state.tr;
  tr.delete(pair.startPos, pair.endPos + pair.endSize);
  return tr;
}

/** Reject a deletion: restore the recorded XML fragment in place of the chip. */
export function restoreDeleteContent(state: EditorState, id: string): Transaction | null {
  const del = scanReviewPis(state.doc).deletes.find((item) => item.id === id);
  if (!del) return null;
  const nodes = inlineNodesFromXmlFragment(del.content, state.schema);
  const tr = state.tr;
  if (nodes.length === 0) {
    tr.delete(del.pos, del.pos + del.size);
  } else {
    tr.replaceWith(del.pos, del.pos + del.size, nodes);
  }
  return tr;
}

/** Accept/reject every tracked change in the document (comments stay untouched). */
export function acceptAllReviewChanges(state: EditorState): Transaction | null {
  const scan = scanReviewPis(state.doc);
  if (scan.insertPairs.length === 0 && scan.deletes.length === 0) return null;
  const tr = state.tr;
  const removals: Array<{ pos: number; size: number }> = [];
  for (const pair of scan.insertPairs) {
    removals.push({ pos: pair.startPos, size: pair.startSize });
    removals.push({ pos: pair.endPos, size: pair.endSize });
  }
  for (const del of scan.deletes) {
    removals.push({ pos: del.pos, size: del.size });
  }
  for (const removal of removals.sort((a, b) => b.pos - a.pos)) {
    tr.delete(removal.pos, removal.pos + removal.size);
  }
  return tr;
}

export function rejectAllReviewChanges(state: EditorState): Transaction | null {
  const scan = scanReviewPis(state.doc);
  if (scan.insertPairs.length === 0 && scan.deletes.length === 0) return null;
  const tr = state.tr;
  // Markers first (descending), then the wrapped insertion content, then restore deletions.
  const pairs = scan.insertPairs.slice().sort((a, b) => b.startPos - a.startPos);
  for (const pair of pairs) {
    tr.delete(pair.startPos, pair.endPos + pair.endSize);
  }
  const deletes = scan.deletes.slice().sort((a, b) => b.pos - a.pos);
  for (const del of deletes) {
    const nodes = inlineNodesFromXmlFragment(del.content, state.schema);
    if (nodes.length === 0) {
      tr.delete(del.pos, del.pos + del.size);
    } else {
      tr.replaceWith(del.pos, del.pos + del.size, nodes);
    }
  }
  return tr;
}

/** Build the PIs for an Oxygen-compatible XML comment around `[from, to)`. */
export function buildOxyCommentTransaction(
  state: EditorState,
  from: number,
  to: number,
  comment: string,
  author: string,
): Transaction | null {
  if (to <= from) return null;
  const id = nextRevisionId();
  const timestamp = formatOxyTimestamp();
  const tr = state.tr;
  const endPi = makePiNode(
    state.schema,
    'oxy_comment_end',
    { id },
    true,
  );
  const startPi = makePiNode(
    state.schema,
    'oxy_comment_start',
    { id, author, timestamp, type: 'comment', comment },
    true,
  );
  tr.insert(to, endPi);
  tr.insert(from, startPi);
  return tr;
}
