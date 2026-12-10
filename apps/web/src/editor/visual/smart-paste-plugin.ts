/**
 * Phase 25 Stage 2 — Smart Paste ProseMirror plugin.
 *
 * Mounted **after** `createReviewPlugin()` so Track Changes keeps priority on pure plain-text
 * paste (`handlePaste` props run in plugin order). Structural pastes (HTML, Markdown, clipboard
 * images) are converted by `@dita/core`'s Smart Paste engine and inserted as a **single atomic
 * transaction**, so `Cmd/Ctrl+Z` reverts the whole conversion in one step.
 *
 * Decision Q3: `Cmd/Ctrl+V` pastes silently and smartly; `Cmd/Ctrl+Shift+V` always inserts raw
 * plain text. Decision Q8: with Track Changes on, plain text stays with the review plugin while
 * structural pastes bypass it and announce the bypass.
 */

import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from 'prosemirror-model';
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';
import { gapFocusSelectionAt, isValidGapCursor } from './gap-cursor-utils.js';
import { closeHistory } from 'prosemirror-history';
import type { EditorView } from 'prosemirror-view';
import { getCurrentLocale, translate } from '../../i18n/index.js';
import {
  convertClipboardToDita,
  ditaFragmentsToPmNodes,
  getPmNodeRawAttrs,
  getPmNodeTagName,
  getRawAttr,
  isChildAllowed,
  isWhitespacePreservingElement,
  looksLikeMarkdown,
  replaceSmartPasteImagePlaceholders,
  type SmartPasteContext,
  type SmartPastePromotion,
  type SmartPasteResult,
  type SmartPasteStats,
  type SmartPasteWarning,
} from '@dita/core';
import { resolveTaskModelForDocument } from '../structure-options';

export const SMART_PASTE_KEY = new PluginKey('ditaSmartPaste');

/** One-shot window (ms) during which a paste is forced to plain text after `Mod+Shift+V`. */
const FORCE_PLAIN_TEXT_WINDOW_MS = 500;

export interface SmartPasteAppliedInfo {
  sourceKind: SmartPasteResult['sourceKind'];
  stats: SmartPasteStats;
  warnings: SmartPasteWarning[];
  externalImageCount: number;
  /** The clipboard's `text/plain` payload, used by the toast's "switch to plain text" action. */
  rawPlainText: string;
  /** Undo the smart paste (one step) and insert `rawPlainText` instead. */
  undoToPlainText: () => void;
}

export interface SmartPastePluginOptions extends SmartPasteExecutionOptions {
  /** Human-readable, non-blocking fallback hint (rendered from the current locale). */
  onAnnounce?: (message: string) => void;
  /** Raw clipboard-read status so the host can render its own compact status toast. */
  onFallbackHint?: (status: 'empty' | 'denied' | 'unsupported') => void;
}

/** The parts of the plugin options a paste application needs (no UI messaging). */
export interface SmartPasteExecutionOptions {
  isReadOnly: () => boolean;
  isTrackChangesActive: () => boolean;
  /** Announce that a structural edit bypassed Track Changes. */
  onStructuralBypass: () => void;
  /**
   * Phase 13 draft-image upload. Resolved lazily so the host can mount / unmount it without
   * recreating the editor state; returns `undefined` in offline `memory` mode.
   */
  getUploadImage?: () => UploadImageFn | undefined;
  onSmartPasteApplied?: (info: SmartPasteAppliedInfo) => void;
}

type UploadImageFn = (file: File) => Promise<{ relativeHref: string } | null>;

/** One clipboard payload, whether it came from a `paste` event or the Async Clipboard API. */
export interface ClipboardPayload {
  html: string;
  plainText: string;
  files: File[];
}

/** Result of reading the system clipboard without a `paste` event (no user gesture content). */
export type ClipboardReadResult =
  | { status: 'ok'; html: string; plainText: string; files: File[] }
  | { status: 'empty' }
  | { status: 'denied' }
  | { status: 'unsupported' };

/* -------------------------------------------------------------------------- */
/* Clipboard inspection                                                       */
/* -------------------------------------------------------------------------- */

function collectClipboardImageFiles(clipboard: DataTransfer): File[] {
  const files: File[] = [];
  const list = clipboard.files;
  if (list && list.length > 0) {
    for (let i = 0; i < list.length; i += 1) {
      const file = list.item(i);
      if (file && file.type.startsWith('image/')) files.push(file);
    }
  }
  if (files.length === 0 && clipboard.items) {
    for (let i = 0; i < clipboard.items.length; i += 1) {
      const item = clipboard.items[i];
      if (!item || item.kind !== 'file' || !item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files;
}

/** `data:image/png;base64,…` → `File` (browser only; the plugin never runs on the server). */
export function dataUriToFile(dataUri: string, fileName: string): File | null {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUri);
  if (!match) return null;
  const mimeType = match[1] || 'application/octet-stream';
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? '';
  try {
    if (isBase64) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new File([bytes], fileName, { type: mimeType });
    }
    return new File([decodeURIComponent(payload)], fileName, { type: mimeType });
  } catch {
    return null;
  }
}

function extensionForMime(mimeType: string | undefined): string {
  if (!mimeType) return 'png';
  const subtype = mimeType.split('/')[1] ?? 'png';
  return subtype === 'svg+xml' ? 'svg' : subtype.replace(/[^a-z0-9]/gi, '') || 'png';
}

/* -------------------------------------------------------------------------- */
/* Context extraction                                                         */
/* -------------------------------------------------------------------------- */

/** Derive the Smart Paste insertion context from the current ProseMirror selection. */
export function extractSmartPasteContext(state: EditorState): SmartPasteContext {
  const { $from, empty } = state.selection;

  // A caret inside a paragraph (possibly inside one of its DITA inline nodes) must describe the
  // paragraph, not the inline node: the Smart Paste engine keys its block promotion on `parentTag`
  // and needs the paragraph's real block siblings, otherwise `<p>` reports empty inline siblings
  // and `DITA_SEQUENCE_MODEL` cannot judge the enclosing container.
  const textBlockDepth = paragraphDepthFor($from);
  const nodeDepth = textBlockDepth ?? $from.depth;
  const parent = $from.node(nodeDepth);
  const parentTag = getPmNodeTagName(parent) ?? '';

  // A `GapCursor` (or a block `NodeSelection`) has no text block of its own: `$from.depth` already
  // *is* the container that will receive the fragments. Bumping it up one level (the old
  // `nodeDepth - 1`) described the grandparent — e.g. `<topic>` instead of `<body>` — so the
  // sequence model judged the wrong sibling list.
  const containerDepth = textBlockDepth === null ? nodeDepth : Math.max(0, nodeDepth - 1);
  const isGapCursor = textBlockDepth === null && empty && !$from.parent.isInline;

  const ancestorTags: string[] = [];
  for (let depth = nodeDepth; depth >= 0; depth -= 1) {
    const tag = getPmNodeTagName($from.node(depth));
    if (tag) ancestorTags.push(tag);
  }

  const rootTag = (state.doc.firstChild && getPmNodeTagName(state.doc.firstChild)) || 'topic';

  // Siblings of the *container* the fragments will land in. For a paragraph that is its own
  // container (`$from.index(nodeDepth - 1)`), for a container gap the caret's own index.
  const container = $from.node(containerDepth);
  const index = $from.index(containerDepth);
  const siblingTagsBefore: string[] = [];
  const siblingTagsAfter: string[] = [];
  container.forEach((child, _offset, childIndex) => {
    const tag = getPmNodeTagName(child);
    if (!tag) return;
    if (childIndex < index) {
      siblingTagsBefore.push(tag);
      return;
    }
    // A gap sits *between* siblings: the node at `index` is not yet in front of the caret, it comes
    // right after it (`childIndex >= index`). A block `NodeSelection` owns the node at `index`, so
    // only strictly later siblings are "after" it (the selected node is replaced, not preceded).
    if (isGapCursor ? childIndex >= index : childIndex > index) siblingTagsAfter.push(tag);
  });

  const xmlSpace = getRawAttr(getPmNodeRawAttrs(parent), 'xml:space');
  const preserveWhitespace =
    isWhitespacePreservingElement(parentTag, xmlSpace) ||
    isInsidePreservedWhitespace(state.doc, state.selection.from, $from.parent);

  const context: SmartPasteContext = {
    parentTag,
    ancestorTags,
    topicRootTag: rootTag,
    siblingTagsBefore,
    siblingTagsAfter,
    preserveWhitespace,
    // Explicit `false` (not "absent"): callers test the flag directly, and a `NodeSelection` paste is
    // a replacement — never a container gap.
    inContainerGap: isGapCursor,
  };
  if (rootTag === 'task') context.taskModel = resolveTaskModelForDocument(state.doc);
  return context;
}

/* -------------------------------------------------------------------------- */
/* Insertion                                                                  */
/* -------------------------------------------------------------------------- */

function buildSlice(nodes: readonly PMNode[]): Slice {
  return new Slice(Fragment.fromArray([...nodes]), 0, 0);
}

/**
 * Snapshot of one Smart Paste application, captured for the "switch to plain text" action.
 *
 * The plugin deliberately does **not** derive a position from the document-size delta: replacing
 * a selection that crosses block boundaries can split/replace block wrappers, so the delta stops
 * being an absolute document position (the Phase 25 QA defect left a stray two-character prefix).
 * Keeping both documents lets the revert restore the pre-paste document exactly and re-insert the
 * raw text at the recorded coordinates.
 */
interface SmartPasteRecord {
  beforeDoc: PMNode;
  afterDoc: PMNode;
  from: number;
  to: number;
}

/** Depth of the nearest ancestor whose DITA tag is in `tags` (checked at block granularity). */
function ancestorDepthByTags($pos: ResolvedPos, tags: ReadonlySet<string>): number | null {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const tag = getPmNodeTagName($pos.node(depth));
    if (tag && tags.has(tag)) return depth;
  }
  return null;
}

const STEP_TAGS = new Set(['step', 'substep']);

/**
 * Splice block-promoted fragments around (or in place of) the paragraph holding the caret.
 *
 * The Smart Paste engine emits real `<p>/<ol>/<table>/<section>` fragments when the payload is
 * block-structured but the caret sat inside an inline-only `<p>`. Replacing the paragraph with
 * those blocks keeps the append inside ONE transaction, so `Cmd/Ctrl+Z` still undoes everything.
 */
function dispatchPromotedBlockPaste(
  view: EditorView,
  blockNodes: readonly PMNode[],
  from: number,
  to: number,
): PMNode | null {
  const state = view.state;
  const doc = state.doc;
  const $from = doc.resolve(from);
  const pDepth = paragraphDepthFor($from);
  if (pDepth === null) return null;

  const paragraph = $from.node(pDepth);
  const nodeStart = $from.before(pDepth);
  const nodeEnd = $from.after(pDepth);
  const contentStart = $from.start(pDepth);
  const contentSize = paragraph.content.size;
  const trimmedTo = Math.min(to, doc.content.size);
  const nodes = Fragment.fromArray([...blockNodes]);

  const replaceParagraph = (replacement: Fragment, selStart: number): PMNode => {
    const tr = state.tr.replaceWith(nodeStart, nodeEnd, replacement).scrollIntoView();
    setPostPasteSelection(tr, selStart, blockNodes);
    view.dispatch(tr);
    return tr.doc;
  };

  const insertAt = (pos: number): PMNode => {
    const tr = state.tr.insert(pos, nodes).scrollIntoView();
    setPostPasteSelection(tr, pos, blockNodes);
    view.dispatch(tr);
    return tr.doc;
  };

  // 1. Empty paragraph, or a selection covering the whole paragraph: the blocks take its place.
  const coversParagraph = from <= contentStart && trimmedTo >= contentStart + contentSize;
  if (contentSize === 0 || coversParagraph) return replaceParagraph(nodes, nodeStart);

  const collapsed = from === trimmedTo;
  const offsetFrom = Math.max(0, Math.min(contentSize, from - contentStart));
  const offsetTo = Math.max(offsetFrom, Math.min(contentSize, trimmedTo - contentStart));

  // 2. Caret at the very start of a non-empty paragraph: blocks go above it.
  if (collapsed && offsetFrom === 0) return insertAt(nodeStart);
  // 3. Caret at the very end: blocks go below it.
  if (collapsed && offsetFrom === contentSize) return insertAt(nodeEnd);

  // 4. Middle of the paragraph (caret or selection): split it around the blocks so no text is lost.
  const replacement: PMNode[] = [];
  const beforeSlice = paragraph.content.cut(0, offsetFrom);
  if (beforeSlice.size > 0) {
    replacement.push(paragraph.type.create(paragraph.attrs, beforeSlice));
  }
  const blockStart = nodeStart + (beforeSlice.size > 0 ? 2 + beforeSlice.size : 0);
  replacement.push(...blockNodes);
  const afterSlice = paragraph.content.cut(offsetTo, contentSize);
  if (afterSlice.size > 0) {
    replacement.push(paragraph.type.create(paragraph.attrs, afterSlice));
  }
  return replaceParagraph(Fragment.fromArray(replacement), blockStart);
}

/**
 * Replace the caret's `<step>` (or the empty `<step><cmd>`) with the emitted `<step>` siblings.
 *
 * Used when a list is pasted into `<step><cmd>`: the fragments are complete steps for the enclosing
 * `<steps>` / `<steps-unordered>`, which cannot live inside the `<cmd>`'s inline content.
 */
function dispatchPromotedSteps(
  view: EditorView,
  stepNodes: readonly PMNode[],
  from: number,
): PMNode | null {
  const state = view.state;
  const doc = state.doc;
  const $from = doc.resolve(from);
  const stepDepth = ancestorDepthByTags($from, STEP_TAGS);
  if (stepDepth === null) return null;

  const step = $from.node(stepDepth);
  const nodeStart = $from.before(stepDepth);
  const nodeEnd = $from.after(stepDepth);
  const nodes = Fragment.fromArray([...stepNodes]);

  // Only a step whose sole child is the `<cmd>` we are typing in is fully replaced; anything richer
  // (an existing `<info>`, `<substeps>`, …) keeps its content and receives the steps after it.
  const firstChild = step.firstChild;
  const onlyCmd =
    step.childCount === 1 && firstChild !== null && getPmNodeTagName(firstChild) === 'cmd';
  const tr = (
    onlyCmd
      ? state.tr.replaceWith(nodeStart, nodeEnd, nodes)
      : state.tr.insert(nodeEnd, nodes)
  ).scrollIntoView();
  setPostPasteSelection(tr, onlyCmd ? nodeStart : nodeEnd, stepNodes);
  view.dispatch(tr);
  return tr.doc;
}

/** Block images are not typing targets: their interior (`<alt>`) must never receive the caret. */
function isBlockImageNode(node: PMNode): boolean {
  return node.type.name === 'dita_image_block' || node.type.name === 'dita_image_inline';
}

/**
 * Give the paste a sensible post-paste caret instead of leaving it inside the old paragraph (or
 * worse, inside a block image's `<alt>`).
 *
 * Preference order: select a lone image block, otherwise continue typing at the end of the last
 * pasted text block, otherwise stand in the gap right after the pasted blocks.
 */
function setPostPasteSelection(tr: EditorState['tr'], start: number, nodes: readonly PMNode[]): void {
  const doc = tr.doc;
  if (nodes.length === 0) return;
  const first = nodes[0];
  const total = nodes.reduce((sum, node) => sum + node.nodeSize, 0);
  const end = Math.min(start + total, doc.content.size);

  if (nodes.length === 1 && first && isBlockImageNode(first)) {
    tr.setSelection(NodeSelection.create(doc, start));
    return;
  }

  // The last editable text block *inside* the pasted nodes (`<section><title>…` → the deepest last
  // paragraph). Image subtrees are skipped so an `<alt>` caption never traps the caret.
  let textblockEnd: number | null = null;
  /** First pasted image (usually wrapped in a `<fig>`): selected instead of typing inside `<alt>`. */
  let imagePos: number | null = null;
  let offset = start;
  for (const node of nodes) {
    if (isBlockImageNode(node)) {
      if (imagePos === null) imagePos = offset;
      offset += node.nodeSize;
      continue;
    }
    if (node.isTextblock) {
      // The pasted node *is* the paragraph: the caret belongs at the end of its text.
      textblockEnd = offset + 1 + node.content.size;
    } else if (!node.isLeaf) {
      node.descendants((child, relPos) => {
        if (isBlockImageNode(child)) {
          if (imagePos === null) imagePos = offset + relPos;
          return false;
        }
        // `<alt>` is the image's caption, not a typing target: never anchor the caret there.
        if (child.isTextblock && child.type.name !== 'dita_alt') {
          // `relPos` is already relative to the node's content start (`nodeStart + 1`).
          textblockEnd = offset + relPos + 1 + child.content.size;
          return false;
        }
        return true;
      });
    }
    offset += node.nodeSize;
  }

  if (textblockEnd !== null) {
    tr.setSelection(TextSelection.create(doc, Math.min(textblockEnd, doc.content.size)));
    return;
  }

  // An image-only paste has no editable text block: select the image so the next paste lands next
  // to it instead of typing into the caption.
  if (imagePos !== null) {
    tr.setSelection(NodeSelection.create(doc, Math.min(imagePos, doc.content.size - 1)));
    return;
  }

  const $end = doc.resolve(end);
  if (isValidGapCursor($end)) {
    tr.setSelection(new GapCursor($end));
    return;
  }
  tr.setSelection(Selection.near($end, 1));
}

/** Body wrappers that a topic root hosts between its `<title>` and any trailing sections. */
const BODY_WRAPPER_TAGS = new Set(['body', 'conbody', 'taskbody', 'refbody', 'troublebody']);

/**
 * A `block-container` promotion detected *in a container gap* (caret directly inside `<topic>`):
 * the fragments are the body wrapper's own children, so they must land inside the existing
 * `<body>` instead of being spliced into the topic root's level.
 */
function dispatchPromotedIntoBody(
  view: EditorView,
  nodes: readonly PMNode[],
  from: number,
): PMNode | null {
  const state = view.state;
  const doc = state.doc;
  const $from = doc.resolve(from);
  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    const container = $from.node(depth);
    const containerStart = $from.start(depth);
    let bodyPos = -1;
    container.forEach((child, childOffset) => {
      if (bodyPos >= 0) return;
      const tag = getPmNodeTagName(child);
      if (tag && BODY_WRAPPER_TAGS.has(tag)) bodyPos = containerStart + childOffset;
    });
    if (bodyPos < 0) continue;
    const body = doc.nodeAt(bodyPos);
    if (!body) continue;
    const insertPos = bodyPos + 1 + body.content.size;
    const tr = state.tr.insert(insertPos, Fragment.fromArray([...nodes]));
    setPostPasteSelection(tr, insertPos, nodes);
    tr.scrollIntoView();
    view.dispatch(tr);
    return tr.doc;
  }
  return null;
}

/**
 * Apply the converted fragments as ONE transaction so a single undo restores the prior state.
 *
 * `expectedDoc` is the document the `from`/`to` coordinates belong to: the caller awaits an image
 * upload before dispatching, so a concurrent edit would otherwise splice stale offsets.
 */
function dispatchSmartPaste(
  view: EditorView,
  fragments: readonly string[],
  result: SmartPasteResult,
  rawFrom: number,
  rawTo: number,
  contextParentTag: string,
  expectedDoc?: PMNode,
): SmartPasteRecord | null {
  const beforeDoc = view.state.doc;
  const docChanged = expectedDoc ? !beforeDoc.eq(expectedDoc) : false;
  const clamp = (pos: number): number => Math.max(0, Math.min(pos, beforeDoc.content.size));
  const from = clamp(rawFrom);
  const to = Math.max(from, clamp(rawTo));

  // The document moved under the async image upload: the recorded offsets no longer describe this
  // document, so fall back to the current selection instead of splicing into unrelated content.
  if (docChanged) {
    const selection = view.state.selection;
    if (!selection.empty) return null;
  }

  /** Insert the clipboard's plain text (splits / extends the paragraph at the caret). */
  const insertText = (): SmartPasteRecord | null => {
    const text = fragments.join('');
    if (!text) return null;
    const tr = view.state.tr;
    insertPlainTextAt(tr, beforeDoc, text, from, to);
    tr.scrollIntoView();
    view.dispatch(tr);
    view.focus();
    return { beforeDoc, afterDoc: tr.doc, from, to };
  };

  if (result.insertion === 'text') return insertText();

  // A container-only target is scaffolded by `@dita/core` itself (`undefined`), otherwise the tag
  // the fragments really belong to is passed through so the right wrapper (ul → li, taskbody →
  // context, steps → step) is produced instead of a schema-violating bare block.
  const targetParentTag =
    result.promotion === 'block-container'
      ? undefined
      : result.promotion === 'steps'
        ? stepsContainerTagAt(beforeDoc, from)
        : contextParentTag || undefined;
  const nodes = ditaFragmentsToPmNodes(fragments, result.insertion, targetParentTag);
  if (nodes.length === 0) return null;

  // Block promotion: the fragments are blocks even though the caret sat in an inline-only
  // container, so they must be spliced around the paragraph (or the step) instead of inserted.
  const promotion: SmartPastePromotion | undefined = result.promotion;
  if (promotion) {
    const promotedDoc =
      promotion === 'steps'
        ? dispatchPromotedSteps(view, nodes, from)
        : (dispatchPromotedBlockPaste(view, nodes, from, to) ??
           dispatchPromotedIntoBody(view, nodes, from));
    if (promotedDoc) {
      view.focus();
      return { beforeDoc, afterDoc: promotedDoc, from, to };
    }
  }

  const tr = view.state.tr.replaceRange(from, to, buildSlice(nodes)).scrollIntoView();
  setPostPasteSelection(tr, from, nodes);
  view.dispatch(tr);
  view.focus();
  return { beforeDoc, afterDoc: tr.doc, from, to };
}

/** Tags whose `<step>` children live in a `steps`-style container. */
const STEP_CONTAINER_TAGS = new Set(['steps', 'steps-unordered']);

/** Resolved `<steps>` / `<steps-unordered>` tag for a caret inside a step (falls back to `steps`). */
function stepsContainerTagAt(doc: PMNode, from: number): string {
  const $from = doc.resolve(Math.max(0, Math.min(from, doc.content.size)));
  const stepDepth = ancestorDepthByTags($from, STEP_TAGS);
  if (stepDepth === null || stepDepth - 1 < 1) return 'steps';
  const tag = getPmNodeTagName($from.node(stepDepth - 1)) ?? '';
  return STEP_CONTAINER_TAGS.has(tag) ? tag : 'steps';
}

/** DITA containers that only ever hold inline runs (their schema already says `inlineContent`). */
const INLINE_ONLY_CONTAINERS = new Set([
  'title',
  'cmd',
  'glossterm',
  'shortdesc',
  'term',
  'keyword',
  'ph',
]);

/** Split raw clipboard text into clean paragraph lines (`\r\n` normalized, tabs flattened). */
function plainTextLines(rawPlainText: string): string[] {
  return rawPlainText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\t+/g, ' ').trim())
    .filter((line) => line.length > 0);
}

/**
 * Depth of the text block (`<p>` or an unwrapped `xml_text_block`) that owns the insertion point.
 *
 * The caret often sits *inside* a DITA inline node (`<ph>`, `<b>`, `<keyword>`), so walking up to
 * the enclosing paragraph is what lets a multi-line plain-text insertion become one `<p>` per line
 * instead of a single collapsed paragraph.
 */
function paragraphDepthFor($from: ResolvedPos): number | null {
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    const tag = getPmNodeTagName(node) ?? '';
    if (tag === 'dita_p' || tag === 'p' || node.type.name === 'xml_text_block') return depth;
    if (node.isBlock) return null;
  }
  return null;
}

/** True when the insertion point sits inside an `xml:space="preserve"` ancestor. */
function isInsidePreservedWhitespace(
  doc: PMNode,
  from: number,
  parent: PMNode,
): boolean {
  const $from = doc.resolve(from);
  for (let depth = $from.depth; depth >= 0; depth -= 1) {
    const node = $from.node(depth);
    const tag = getPmNodeTagName(node) ?? '';
    if (isWhitespacePreservingElement(tag, getRawAttr(getPmNodeRawAttrs(node), 'xml:space'))) {
      return true;
    }
  }
  return isWhitespacePreservingElement(
    getPmNodeTagName(parent) ?? '',
    getRawAttr(getPmNodeRawAttrs(parent), 'xml:space'),
  );
}

/**
 * Re-insert the clipboard's `text/plain` payload at the recorded selection of `beforeDoc`.
 *
 * - Whitespace-preserving and inline-only containers take the raw text verbatim.
 * - A caret inside a normal `<p>` splits into one `<p>` per line (keeping the text before/after the
 *   caret, so no empty paragraph or stray character is left behind).
 * - Any other block container receives one `<p>` per non-empty line.
 */
function insertPlainTextAt(
  tr: EditorState['tr'],
  doc: PMNode,
  rawPlainText: string,
  from: number,
  to: number,
): void {
  const schema = doc.type.schema;
  const $from = doc.resolve(from);
  const parent = $from.parent;
  const parentTag = getPmNodeTagName(parent) ?? '';
  const trimmedTo = Math.min(to, doc.content.size);

  // 1. Verbatim containers first: whitespace-preserving blocks and inline-only DITA containers.
  if (isInsidePreservedWhitespace(doc, from, parent) || INLINE_ONLY_CONTAINERS.has(parentTag)) {
    tr.insertText(rawPlainText, from, trimmedTo);
    return;
  }

  const lines = plainTextLines(rawPlainText);
  const paragraphType = schema.nodes.dita_p;
  const paragraphDepth = paragraphType ? paragraphDepthFor($from) : null;

  // 2. A caret inside a normal paragraph becomes one `<p>` per line — the enclosing block container
  //    (never the paragraph's own `inlineContent`) decides whether that is allowed.
  if (paragraphDepth !== null && paragraphType && lines.length > 0) {
    const enclosingTag = getPmNodeTagName($from.node(Math.max(0, paragraphDepth - 1))) ?? 'body';
    if (lines.length > 1 && isChildAllowed(enclosingTag, 'p')) {
      const nodeStart = $from.before(paragraphDepth);
      const nodeEnd = $from.after(paragraphDepth);
      const contentStart = $from.start(paragraphDepth);
      const textblock = $from.node(paragraphDepth);
      const beforeText = textblock
        .textBetween(0, Math.max(0, Math.min(textblock.content.size, from - contentStart)), ' ', ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const afterText = textblock
        .textBetween(
          Math.min(textblock.content.size, Math.max(0, trimmedTo - contentStart)),
          textblock.content.size,
          ' ',
          ' ',
        )
        .replace(/\s+/g, ' ')
        .trim();
      const paragraphs: PMNode[] = [];
      if (beforeText) paragraphs.push(paragraphType.create(null, schema.text(beforeText)));
      for (const line of lines) paragraphs.push(paragraphType.create(null, schema.text(line)));
      if (afterText) paragraphs.push(paragraphType.create(null, schema.text(afterText)));
      tr.replaceWith(nodeStart, nodeEnd, Fragment.fromArray(paragraphs));
      return;
    }
    tr.insertText(lines.join(' '), from, trimmedTo);
    return;
  }

  // 3. Any other inline container (`title`, `cmd`, `glossterm`, an inline DITA element, …).
  if (parent.inlineContent) {
    tr.insertText(rawPlainText.replace(/\s+/g, ' '), from, trimmedTo);
    return;
  }

  // 4. Block container: one `<p>` per non-empty line, so blocks never smash together.
  if (lines.length === 0) return;
  if (!paragraphType || !isChildAllowed(parentTag || 'body', 'p')) {
    tr.insertText(rawPlainText.replace(/\r\n?/g, '\n'), from, trimmedTo);
    return;
  }
  const paragraphs = lines.map((line) => paragraphType.create(null, schema.text(line)));
  tr.replaceWith(from, trimmedTo, Fragment.fromArray(paragraphs));
}

async function resolveImages(
  result: SmartPasteResult,
  clipboardFiles: readonly File[],
  onUploadImage: ((file: File) => Promise<{ relativeHref: string } | null>) | undefined,
): Promise<Record<string, string>> {
  const resolved: Record<string, string> = {};
  let fileIndex = 0;

  for (const image of result.images) {
    if (image.sourceKind === 'external-url') continue;

    if (!onUploadImage) {
      // Offline `memory` mode: keep the data URI inline instead of calling the network.
      if (image.sourceKind === 'data-uri' && image.src) resolved[image.placeholderId] = image.src;
      continue;
    }

    let file: File | null = null;
    if (image.sourceKind === 'clipboard-file') {
      file = clipboardFiles[fileIndex] ?? null;
      fileIndex += 1;
    } else if (image.sourceKind === 'data-uri') {
      const name = `smart-paste-${fileIndex + 1}.${extensionForMime(image.mimeType)}`;
      fileIndex += 1;
      file = dataUriToFile(image.src, name);
    }
    if (!file) continue;

    try {
      const uploaded = await onUploadImage(file);
      if (uploaded?.relativeHref) resolved[image.placeholderId] = uploaded.relativeHref;
    } catch {
      // Leave the placeholder untouched: the image simply stays unresolved.
    }
  }

  return resolved;
}

/* -------------------------------------------------------------------------- */
/* System clipboard reader (Async Clipboard API)                              */
/* -------------------------------------------------------------------------- */

interface ClipboardItemLike {
  readonly types: readonly string[];
  getType(type: string): Promise<Blob>;
}

interface AsyncClipboardLike {
  read?: () => Promise<readonly ClipboardItemLike[]>;
  readText?: () => Promise<string>;
}

const PERMISSION_ERROR_NAMES = new Set(['NotAllowedError', 'SecurityError', 'PermissionDeniedError']);
const UNSUPPORTED_ERROR_NAMES = new Set(['TypeError', 'NotSupportedError', 'NotImplementedError']);

function clipboardErrorName(error: unknown): string {
  if (error && typeof error === 'object') {
    const name = (error as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return '';
}

function currentClipboard(): AsyncClipboardLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const clipboard = (navigator as Navigator & { clipboard?: AsyncClipboardLike }).clipboard;
  return clipboard ?? undefined;
}

async function readClipboardItemText(item: ClipboardItemLike, type: string): Promise<string> {
  try {
    const blob = await item.getType(type);
    return await blob.text();
  } catch {
    return '';
  }
}

async function readClipboardItems(items: readonly ClipboardItemLike[]): Promise<ClipboardPayload> {
  let html = '';
  let plainText = '';
  const files: File[] = [];

  for (const item of items) {
    if (!item || !Array.isArray(item.types)) continue;
    for (const type of item.types) {
      if (typeof type !== 'string') continue;
      if (type === 'text/html') {
        if (!html) html = await readClipboardItemText(item, type);
        continue;
      }
      if (type === 'text/plain') {
        if (!plainText) plainText = await readClipboardItemText(item, type);
        continue;
      }
      if (type.startsWith('image/') && !files.some((file) => file.type === type)) {
        try {
          const blob = await item.getType(type);
          // `ClipboardItem.getType()` returns a `Blob`; keep a real `File` untouched so the
          // uploader receives the original name when the platform provides one.
          if (typeof File !== 'undefined' && blob instanceof File) {
            files.push(blob);
          } else {
            const name = `clipboard-${files.length + 1}.${extensionForMime(type)}`;
            files.push(new File([blob], name, { type: blob.type || type }));
          }
        } catch {
          // Skip an unreadable image type instead of failing the whole paste.
        }
      }
    }
  }

  return { html, plainText, files };
}

/**
 * Phase 25 Stage 2 — read the system clipboard **without** a `paste` event, so the explicit
 * "Paste here" button can run the exact same Smart Paste pipeline as `Cmd/Ctrl+V`.
 *
 * Browsers gate this behind a permission prompt (`navigator.clipboard.read()`); when it is denied
 * the caller falls back to a silently positioned `GapCursor` plus a `Cmd/Ctrl+V` hint.
 */
export async function readSystemClipboardPayload(): Promise<ClipboardReadResult> {
  const clipboard = currentClipboard();
  if (!clipboard) return { status: 'unsupported' };

  if (typeof clipboard.read === 'function') {
    try {
      const items = await clipboard.read();
      const payload = await readClipboardItems(items ?? []);
      if (!payload.html && !payload.plainText && payload.files.length === 0) return { status: 'empty' };
      return { status: 'ok', ...payload };
    } catch (error) {
      const name = clipboardErrorName(error);
      if (PERMISSION_ERROR_NAMES.has(name)) return { status: 'denied' };
      // A `TypeError` / unsupported `read()` may still leave `readText()` available (older Safari).
      if (!UNSUPPORTED_ERROR_NAMES.has(name) && typeof clipboard.readText !== 'function') {
        return { status: 'denied' };
      }
    }
  }

  if (typeof clipboard.readText !== 'function') return { status: 'unsupported' };

  try {
    const plainText = await clipboard.readText();
    if (!plainText) return { status: 'empty' };
    return { status: 'ok', html: '', plainText, files: [] };
  } catch {
    return { status: 'denied' };
  }
}

/* -------------------------------------------------------------------------- */
/* Shared paste pipeline                                                      */
/* -------------------------------------------------------------------------- */

type ClipboardPastePlan =
  | { kind: 'forced-plain'; plainText: string; from: number; to: number }
  | {
      kind: 'smart';
      result: SmartPasteResult;
      clipboardFiles: File[];
      uploadImage: UploadImageFn | undefined;
      from: number;
      to: number;
      expectedDoc: PMNode;
      plainText: string;
      contextParentTag: string;
    };

/**
 * Decide what a payload will do, without mutating anything. Shared by the `paste` event, the
 * explicit "Paste here" button and `Cmd/Ctrl+Shift+V`, so all three agree on every rule
 * (read-only, Track Changes, container padding, missing uploader, empty conversions).
 */
function planClipboardPaste(
  view: EditorView,
  payload: ClipboardPayload,
  options: SmartPasteExecutionOptions,
  forcePlainText: boolean,
): ClipboardPastePlan | null {
  if (options.isReadOnly()) return null;
  const { from, to } = view.state.selection;

  if (forcePlainText) {
    if (!payload.plainText) return null;
    return { kind: 'forced-plain', plainText: payload.plainText, from, to };
  }

  const { html, plainText, files: clipboardFiles } = payload;
  const isStructural =
    Boolean(html) || clipboardFiles.length > 0 || looksLikeMarkdown(plainText);
  // Phase 25 Stage 2: a caret standing *outside* a tag (a `GapCursor`, or a block node selected)
  // has no `inlineContent` parent, so even ordinary prose must go through Smart Paste — letting
  // ProseMirror's default paste run would create an illegal bare `xml_text_block` inside
  // `<body>` / `<section>` instead of a real `<p>`.
  const inContainer = !view.state.selection.$from.parent.inlineContent;
  if (!isStructural && !inContainer) return null;

  const context = extractSmartPasteContext(view.state);
  const result = convertClipboardToDita(
    {
      ...(html ? { html } : {}),
      ...(plainText ? { plainText } : {}),
      clipboardImages: clipboardFiles.map((file) => ({ mimeType: file.type })),
    },
    context,
  );

  if (!inContainer && result.sourceKind === 'plain' && result.images.length === 0) return null;
  if (result.ditaXmlFragments.length === 0 && result.images.length === 0) return null;

  // A clipboard binary image cannot be resolved without an uploader — let the browser handle it.
  const uploadImage = options.getUploadImage?.();
  const needsUploader = result.images.some((image) => image.sourceKind === 'clipboard-file');
  if (needsUploader && !uploadImage) return null;

  // Track Changes coordination: plain text inside a paragraph never reaches here, so the review
  // plugin keeps owning it; structural content (and any container-gap paste) bypasses tracking
  // and announces that it does.
  if (options.isTrackChangesActive()) options.onStructuralBypass();

  return {
    kind: 'smart',
    result,
    clipboardFiles: [...clipboardFiles],
    uploadImage,
    from,
    to,
    // Snapshot the document the offsets belong to: the image upload below is async and the user can
    // keep editing (or switch files) before the fragments land.
    expectedDoc: view.state.doc,
    plainText,
    contextParentTag: context.parentTag,
  };
}

async function executeClipboardPaste(
  view: EditorView,
  plan: ClipboardPastePlan,
  options: SmartPasteExecutionOptions,
): Promise<boolean> {
  if (plan.kind === 'forced-plain') {
    view.dispatch(view.state.tr.insertText(plan.plainText, plan.from, plan.to).scrollIntoView());
    return true;
  }

  const resolved = await resolveImages(plan.result, plan.clipboardFiles, plan.uploadImage);
  const fragments = replaceSmartPasteImagePlaceholders(plan.result.ditaXmlFragments, resolved);
  const record = dispatchSmartPaste(
    view,
    fragments,
    plan.result,
    plan.from,
    plan.to,
    plan.contextParentTag,
    plan.expectedDoc,
  );
  if (!record) return false;

  options.onSmartPasteApplied?.({
    sourceKind: plan.result.sourceKind,
    stats: plan.result.stats,
    warnings: plan.result.warnings,
    externalImageCount: plan.result.externalImageCount,
    rawPlainText: plan.plainText,
    undoToPlainText: () => {
      if (!plan.plainText) return;
      const state = view.state;
      // Any later edit means the recorded coordinates no longer describe this document; keep
      // the user's newer work rather than overwriting it with a stale snapshot.
      if (!state.doc.eq(record.afterDoc)) return;
      // Restore the exact pre-paste document, then re-insert the raw clipboard text at the
      // original coordinates (positions are valid again because `tr.doc` is `beforeDoc`).
      const tr = state.tr.replaceWith(0, state.doc.content.size, record.beforeDoc.content);
      insertPlainTextAt(tr, record.beforeDoc, plan.plainText, record.from, record.to);
      // The whole-document replace maps the old selection away from its textblock; land it on
      // the re-inserted plain text so the caret (and `scrollIntoView`) stays inside real content.
      const anchor = Math.max(0, Math.min(record.from, tr.doc.content.size));
      tr.setSelection(Selection.near(tr.doc.resolve(anchor), 1));
      // `closeHistory` forces a fresh history group, so the switch is its own undo step
      // instead of being merged into the smart-paste transaction that just happened.
      view.dispatch(closeHistory(tr));
    },
  });
  return true;
}

/** Synchronous answer (for `preventDefault`) plus a promise for the async image upload. */
export interface ClipboardApplyHandle {
  handled: boolean;
  done: Promise<boolean>;
}

/**
 * The ONE Smart Paste entry point. Both the `paste` event and the explicit gap button go through
 * here, so conversion, image upload, Track Changes bypass, the single transaction and the toast
 * can never diverge.
 */
export function applyClipboardPayloadAtSelection(
  view: EditorView,
  selectionPos: number,
  payload: ClipboardPayload,
  options: SmartPasteExecutionOptions,
  forcePlainText = false,
): ClipboardApplyHandle {
  const size = view.state.doc.content.size;
  const pos = Math.max(0, Math.min(selectionPos, size));
  if (view.state.selection.from !== pos) {
    view.dispatch(
      view.state.tr.setSelection(gapFocusSelectionAt(view.state.doc, pos)).scrollIntoView(),
    );
  }
  const plan = planClipboardPaste(view, payload, options, forcePlainText);
  if (!plan) return { handled: false, done: Promise.resolve(false) };
  return { handled: true, done: executeClipboardPaste(view, plan, options) };
}

/**
 * Phase 25 Stage 2 — the explicit "Paste" button inside the between-block `+` bar.
 *
 * Positions a silent `GapCursor` first (so the user sees where the content will land even while
 * the browser permission prompt is open), then reads the system clipboard and runs the unified
 * Smart Paste pipeline. When the read is blocked or empty, the caret stays on the gap and the
 * host announces "press Cmd/Ctrl+V".
 */
export async function pasteFromClipboardAtPos(
  view: EditorView,
  insertPos: number,
  options: SmartPastePluginOptions,
): Promise<'applied' | 'empty' | 'denied' | 'unsupported' | 'ignored'> {
  if (options.isReadOnly()) return 'ignored';

  const size = view.state.doc.content.size;
  const pos = Math.max(0, Math.min(insertPos, size));
  view.dispatch(
    view.state.tr.setSelection(gapFocusSelectionAt(view.state.doc, pos)).scrollIntoView(),
  );
  view.focus();

  const payload = await readSystemClipboardPayload();
  if (payload.status !== 'ok') {
    announceGapPasteFallback(options, payload.status);
    view.focus();
    return payload.status;
  }

  const handle = applyClipboardPayloadAtSelection(
    view,
    pos,
    { html: payload.html, plainText: payload.plainText, files: payload.files },
    options,
  );
  if (!handle.handled) {
    announceGapPasteFallback(options, 'empty');
    view.focus();
    return 'empty';
  }

  await handle.done;
  view.focus();
  return 'applied';
}

function announceGapPasteFallback(
  options: SmartPastePluginOptions,
  status: 'empty' | 'denied' | 'unsupported',
): void {
  options.onFallbackHint?.(status);
  const key = status === 'empty' ? 'decor.pasteEmptyHint' : 'decor.pasteDeniedHint';
  options.onAnnounce?.(translate(getCurrentLocale(), key));
}

/* -------------------------------------------------------------------------- */
/* Plugin                                                                     */
/* -------------------------------------------------------------------------- */

export function createSmartPastePlugin(options: SmartPastePluginOptions): Plugin {
  let forcePlainTextUntil = 0;

  const handlePaste = (view: EditorView, event: ClipboardEvent): boolean => {
    const clipboard = event.clipboardData;
    if (!clipboard) return false;

    const forcePlainText = Date.now() <= forcePlainTextUntil;
    forcePlainTextUntil = 0;

    const handle = applyClipboardPayloadAtSelection(
      view,
      view.state.selection.from,
      {
        html: clipboard.getData('text/html'),
        plainText: clipboard.getData('text/plain'),
        files: collectClipboardImageFiles(clipboard),
      },
      options,
      forcePlainText,
    );
    if (!handle.handled) return false;

    event.preventDefault();
    void handle.done;
    return true;
  };

  return new Plugin({
    key: SMART_PASTE_KEY,
    props: {
      handleKeyDown(_view, event) {
        const mod = event.metaKey || event.ctrlKey;
        if (mod && event.shiftKey && (event.key === 'v' || event.key === 'V')) {
          forcePlainTextUntil = Date.now() + FORCE_PLAIN_TEXT_WINDOW_MS;
        }
        return false;
      },
      handlePaste(view, event) {
        return handlePaste(view, event);
      },
    },
  });
}
