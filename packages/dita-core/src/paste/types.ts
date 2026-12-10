/**
 * Phase 25 Stage 2 — Smart Paste kernel contracts (isomorphic).
 *
 * The Smart Paste engine normalizes clipboard payloads (Word / Google Docs / Feishu / Notion /
 * Confluence HTML, Markdown, plain text, clipboard images) into a single intermediate
 * representation (`PasteBlockNode[]`) and then emits DITA 1.3 XML fragments that respect the
 * content model of the *insertion context*.
 *
 * Everything here is pure data: no DOM, no Node built-ins, no ProseMirror.
 */

import type { TaskContentModel } from '../model/task-model.js';

/** Which clipboard flavour produced the result. */
export type SmartPasteSourceKind = 'html' | 'markdown' | 'plain' | 'image';

/** How `SmartPasteResult.ditaXmlFragments` must be inserted into the ProseMirror document. */
export type SmartPasteInsertion = 'block' | 'inline' | 'text';

/**
 * Structural promotion applied because the caret sat in a container that only accepts inline runs.
 *
 * - `block-container` — the caret was inside a `<p>` (or an unwrapped `xml_text_block`) and the
 *   payload is block-structured, so the fragments target the enclosing block container instead of
 *   being flattened into the paragraph. The host must splice them around/into the paragraph.
 * - `steps` — the caret was inside a `<step><cmd>` and the payload is a list / several blocks, so
 *   the fragments are complete `<step>` siblings for the enclosing `<steps>` container. The host
 *   must replace the whole `<step>` with them.
 */
export type SmartPastePromotion = 'block-container' | 'steps';

/**
 * Insertion context extracted from the editor selection. Drives every structural decision:
 * whether a `<section>` may be created, whether a table must be flattened, whether lists become
 * `<step><cmd>`, whether images need a `<fig>` wrapper, …
 */
export interface SmartPasteContext {
  /** DITA tag of the element that directly contains the caret. */
  parentTag: string;
  /** Ancestor DITA tags from the caret parent up to (and including) the topic root. */
  ancestorTags: readonly string[];
  /** Topic root tag (`topic` | `concept` | `task` | `reference` | `troubleshooting` | `glossentry`). */
  topicRootTag: string;
  /** Task content model, only relevant inside `<task>` topics. */
  taskModel?: TaskContentModel;
  /** DITA tags of the siblings that precede the caret inside `parentTag`. */
  siblingTagsBefore?: readonly string[];
  /** DITA tags of the siblings that follow the caret inside `parentTag`. */
  siblingTagsAfter?: readonly string[];
  /** True when the caret sits inside a whitespace-preserving element (`xml:space="preserve"`). */
  preserveWhitespace?: boolean;
  /**
   * True when the caret is a `GapCursor` sitting directly inside a block container (between
   * sibling blocks, i.e. *outside* every child tag) rather than inside a text block.
   *
   * The flag lets the emitter trust `parentTag` as the real container instead of guessing an
   * enclosing text block, which is what makes paste into `<ul>` / `<taskbody>` / a topic root
   * work at all.
   */
  inContainerGap?: boolean;
}

/** Where a pasted image came from, and how the host should resolve it. */
export interface SmartPasteImagePlaceholder {
  /** Token embedded in `ditaXmlFragments` (`__SMART_PASTE_IMG_N__`). */
  placeholderId: string;
  sourceKind: 'data-uri' | 'external-url' | 'clipboard-file';
  /** `data:` URI, external URL, or an empty string for a clipboard binary blob. */
  src: string;
  mimeType?: string;
  alt?: string;
  /** `break` when emitted inside a `<fig>`, `inline` when emitted as a bare `<image>`. */
  placement: 'break' | 'inline';
}

export type SmartPasteWarningCode =
  | 'external-image'
  | 'table-flattened'
  | 'section-downgraded'
  | 'structure-adapted';

export interface SmartPasteWarning {
  code: SmartPasteWarningCode;
  /** Machine-ish detail (element tag, reason). Never user-facing copy. */
  detail?: string;
}

export interface SmartPasteStats {
  paragraphs: number;
  lists: number;
  tables: number;
  codeblocks: number;
  images: number;
}

export interface SmartPasteResult {
  sourceKind: SmartPasteSourceKind;
  /** Well-formed DITA XML fragments, already escaped. Empty when nothing convertible was found. */
  ditaXmlFragments: string[];
  images: SmartPasteImagePlaceholder[];
  externalImageCount: number;
  warnings: SmartPasteWarning[];
  stats: SmartPasteStats;
  /**
   * How the host must insert `ditaXmlFragments`:
   * - `block` — fragments are block-level elements (`<p>`, `<ul>`, `<table>` …);
   * - `inline` — fragments are inline runs (title / cmd / shortdesc contexts);
   * - `text` — raw escaped text (whitespace-preserving containers, `forcePlainText`).
   */
  insertion: SmartPasteInsertion;
  /**
   * Present when the emitter overrode the caret's inline-only parent with a block-level target.
   * Absent for a plain paragraph paste inside `<p>` (a single inline run stays inline).
   */
  promotion?: SmartPastePromotion;
}

/* -------------------------------------------------------------------------- */
/* Normalized intermediate representation                                     */
/* -------------------------------------------------------------------------- */

/** Inline run inside a block. */
export interface PasteInlineNode {
  kind: 'text' | 'bold' | 'italic' | 'underline' | 'code' | 'link' | 'image' | 'sub' | 'sup' | 'break';
  /** Text payload for `text`, `break` is always empty. */
  text?: string;
  /** `href` for `link`. */
  href?: string;
  /** `src` for `image`. */
  src?: string;
  alt?: string;
  /** Clipboard-declared MIME type for `image` (used for `clipboard-file` placeholders). */
  mimeType?: string;
  /** Nested runs for the container kinds. */
  children?: PasteInlineNode[];
}

export interface PasteListItem {
  inlines: PasteInlineNode[];
  /** Nested blocks (nested lists, paragraphs, codeblocks …) that follow the item's lead text. */
  blocks: PasteBlockNode[];
}

export interface PasteTableCell {
  inlines: PasteInlineNode[];
  /** Block content inside the cell (multi-paragraph cells, nested lists …). */
  blocks: PasteBlockNode[];
  colspan: number;
  rowspan: number;
  isHeader: boolean;
}

export interface PasteTableRow {
  cells: PasteTableCell[];
}

export interface PasteTableData {
  headRows: PasteTableRow[];
  bodyRows: PasteTableRow[];
}

export interface PasteParagraphBlock {
  type: 'paragraph';
  inlines: PasteInlineNode[];
}

export interface PasteHeadingBlock {
  type: 'heading';
  /** 1–6, matching `h1`–`h6`. */
  level: number;
  inlines: PasteInlineNode[];
}

export interface PasteListBlock {
  type: 'list';
  ordered: boolean;
  items: PasteListItem[];
}

export interface PasteCodeBlock {
  type: 'codeblock';
  /** Verbatim text; whitespace is never collapsed. */
  text: string;
  language?: string;
}

export interface PasteBlockquoteBlock {
  type: 'blockquote';
  blocks: PasteBlockNode[];
}

export interface PasteTableBlock {
  type: 'table';
  table: PasteTableData;
}

export interface PasteImageBlock {
  type: 'image';
  src: string;
  alt?: string;
  mimeType?: string;
}

export interface PasteNoteBlock {
  type: 'note';
  /** DITA `<note type="…">` hint (`note` | `tip` | `fastpath` | `restriction` | `important` | `attention` | `caution` | `notice` | `danger` | `warning` | `trouble` | `other`). */
  noteType?: string;
  blocks: PasteBlockNode[];
}

export type PasteBlockNode =
  | PasteParagraphBlock
  | PasteHeadingBlock
  | PasteListBlock
  | PasteCodeBlock
  | PasteBlockquoteBlock
  | PasteTableBlock
  | PasteImageBlock
  | PasteNoteBlock;
