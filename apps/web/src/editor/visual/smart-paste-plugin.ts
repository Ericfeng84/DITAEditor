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
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { closeHistory } from 'prosemirror-history';
import type { EditorView } from 'prosemirror-view';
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

export interface SmartPastePluginOptions {
  isReadOnly: () => boolean;
  isTrackChangesActive: () => boolean;
  /** Announce that a structural edit bypassed Track Changes. */
  onStructuralBypass: () => void;
  /**
   * Phase 13 draft-image upload. Resolved lazily so the host can mount / unmount it without
   * recreating the editor state; returns `undefined` in offline `memory` mode.
   */
  getUploadImage?: () => ((file: File) => Promise<{ relativeHref: string } | null>) | undefined;
  onSmartPasteApplied?: (info: SmartPasteAppliedInfo) => void;
}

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
  const { $from } = state.selection;

  // A caret inside a paragraph (possibly inside one of its DITA inline nodes) must describe the
  // paragraph, not the inline node: the Smart Paste engine keys its block promotion on `parentTag`
  // and needs the paragraph's real block siblings, otherwise `<p>` reports empty inline siblings
  // and `DITA_SEQUENCE_MODEL` cannot judge the enclosing container.
  const textBlockDepth = paragraphDepthFor($from);
  const nodeDepth = textBlockDepth ?? $from.depth;
  const parent = $from.node(nodeDepth);
  const parentTag = getPmNodeTagName(parent) ?? '';

  const ancestorTags: string[] = [];
  for (let depth = nodeDepth; depth >= 0; depth -= 1) {
    const tag = getPmNodeTagName($from.node(depth));
    if (tag) ancestorTags.push(tag);
  }

  const rootTag = (state.doc.firstChild && getPmNodeTagName(state.doc.firstChild)) || 'topic';

  // Siblings of the *container* the fragments will land in. For a paragraph that is its own
  // container (`$from.index(nodeDepth - 1)`), for any other block the caret's own parent index.
  const containerDepth = Math.max(0, nodeDepth - 1);
  const container = $from.node(containerDepth);
  const index = $from.index(containerDepth);
  const siblingTagsBefore: string[] = [];
  const siblingTagsAfter: string[] = [];
  container.forEach((child, _offset, childIndex) => {
    const tag = getPmNodeTagName(child);
    if (!tag) return;
    if (childIndex < index) siblingTagsBefore.push(tag);
    else if (childIndex > index) siblingTagsAfter.push(tag);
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

  const replaceParagraph = (replacement: Fragment): PMNode => {
    const tr = state.tr.replaceWith(nodeStart, nodeEnd, replacement).scrollIntoView();
    view.dispatch(tr);
    return tr.doc;
  };

  const insertAt = (pos: number): PMNode => {
    const tr = state.tr.insert(pos, nodes).scrollIntoView();
    view.dispatch(tr);
    return tr.doc;
  };

  // 1. Empty paragraph, or a selection covering the whole paragraph: the blocks take its place.
  const coversParagraph = from <= contentStart && trimmedTo >= contentStart + contentSize;
  if (contentSize === 0 || coversParagraph) return replaceParagraph(nodes);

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
  replacement.push(...blockNodes);
  const afterSlice = paragraph.content.cut(offsetTo, contentSize);
  if (afterSlice.size > 0) {
    replacement.push(paragraph.type.create(paragraph.attrs, afterSlice));
  }
  return replaceParagraph(Fragment.fromArray(replacement));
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
  view.dispatch(tr);
  return tr.doc;
}

/**
 * Apply the converted fragments as ONE transaction so a single undo restores the prior state.
 */
function dispatchSmartPaste(
  view: EditorView,
  fragments: readonly string[],
  result: SmartPasteResult,
  from: number,
  to: number,
): SmartPasteRecord | null {
  const beforeDoc = view.state.doc;

  /** Insert the clipboard's plain text (splits / extends the paragraph at the caret). */
  const insertText = (): SmartPasteRecord | null => {
    const text = fragments.join('');
    if (!text) return null;
    const tr = view.state.tr;
    insertPlainTextAt(tr, view.state.doc, text, from, to);
    tr.scrollIntoView();
    view.dispatch(tr);
    return { beforeDoc, afterDoc: tr.doc, from, to };
  };

  if (result.insertion === 'text') return insertText();

  const nodes = ditaFragmentsToPmNodes(fragments, result.insertion);
  if (nodes.length === 0) return null;

  // Block promotion: the fragments are blocks even though the caret sat in an inline-only
  // container, so they must be spliced around the paragraph (or the step) instead of inserted.
  const promotion: SmartPastePromotion | undefined = result.promotion;
  if (promotion) {
    const promotedDoc =
      promotion === 'steps'
        ? dispatchPromotedSteps(view, nodes, from)
        : dispatchPromotedBlockPaste(view, nodes, from, to);
    if (promotedDoc) return { beforeDoc, afterDoc: promotedDoc, from, to };
  }

  const tr = view.state.tr.replaceRange(from, to, buildSlice(nodes)).scrollIntoView();
  view.dispatch(tr);
  return { beforeDoc, afterDoc: tr.doc, from, to };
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
/* Plugin                                                                     */
/* -------------------------------------------------------------------------- */

export function createSmartPastePlugin(options: SmartPastePluginOptions): Plugin {
  let forcePlainTextUntil = 0;

  const handlePaste = (view: EditorView, event: ClipboardEvent): boolean => {
    if (options.isReadOnly()) return false;
    const clipboard = event.clipboardData;
    if (!clipboard) return false;

    const forcePlainText = Date.now() <= forcePlainTextUntil;
    forcePlainTextUntil = 0;

    const html = clipboard.getData('text/html');
    const plainText = clipboard.getData('text/plain');
    const clipboardFiles = collectClipboardImageFiles(clipboard);

    if (forcePlainText) {
      if (!plainText) return false;
      event.preventDefault();
      const { from, to } = view.state.selection;
      view.dispatch(view.state.tr.insertText(plainText, from, to).scrollIntoView());
      return true;
    }

    const isStructural =
      Boolean(html) || clipboardFiles.length > 0 || looksLikeMarkdown(plainText);
    if (!isStructural) return false;

    // Track Changes coordination: plain text never reaches here, so the review plugin keeps
    // owning it; structural content must bypass tracking and say so.
    if (options.isTrackChangesActive()) options.onStructuralBypass();

    const context = extractSmartPasteContext(view.state);
    const result = convertClipboardToDita(
      {
        ...(html ? { html } : {}),
        ...(plainText ? { plainText } : {}),
        clipboardImages: clipboardFiles.map((file) => ({ mimeType: file.type })),
      },
      context,
    );

    if (result.sourceKind === 'plain' && result.images.length === 0) return false;
    if (result.ditaXmlFragments.length === 0 && result.images.length === 0) return false;

    // A clipboard binary image cannot be resolved without an uploader — let the browser handle it.
    const uploadImage = options.getUploadImage?.();
    const needsUploader = result.images.some((image) => image.sourceKind === 'clipboard-file');
    if (needsUploader && !uploadImage) return false;

    event.preventDefault();
    const { from, to } = view.state.selection;

    void (async () => {
      const resolved = await resolveImages(result, clipboardFiles, uploadImage);
      const fragments = replaceSmartPasteImagePlaceholders(result.ditaXmlFragments, resolved);
      const record = dispatchSmartPaste(view, fragments, result, from, to);
      if (!record) return;

      options.onSmartPasteApplied?.({
        sourceKind: result.sourceKind,
        stats: result.stats,
        warnings: result.warnings,
        externalImageCount: result.externalImageCount,
        rawPlainText: plainText,
        undoToPlainText: () => {
          if (!plainText) return;
          const state = view.state;
          // Any later edit means the recorded coordinates no longer describe this document; keep
          // the user's newer work rather than overwriting it with a stale snapshot.
          if (!state.doc.eq(record.afterDoc)) return;
          // Restore the exact pre-paste document, then re-insert the raw clipboard text at the
          // original coordinates (positions are valid again because `tr.doc` is `beforeDoc`).
          const tr = state.tr
            .replaceWith(0, state.doc.content.size, record.beforeDoc.content)
            .scrollIntoView();
          insertPlainTextAt(tr, record.beforeDoc, plainText, record.from, record.to);
          // `closeHistory` forces a fresh history group, so the switch is its own undo step
          // instead of being merged into the smart-paste transaction that just happened.
          view.dispatch(closeHistory(tr));
        },
      });
    })();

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
