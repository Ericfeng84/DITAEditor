/**
 * Phase 25 Stage 2 — context-aware Smart Paste emitter (isomorphic).
 *
 * Converts a clipboard payload into DITA 1.3 XML fragments that respect the content model of the
 * element the caret sits in. Every decision is driven by `isChildAllowed()` and
 * `DITA_SEQUENCE_MODEL`, so a paste never produces a structure the DTD would reject when a
 * legal alternative exists (and never silently drops content when it does not).
 */

import { DITA_WHITESPACE_PRESERVE_TAGS } from '../model/dita-elements.js';
import { DITA_CORE_INLINE_TAGS, isChildAllowed } from '../model/dita-rules.js';
import { getInsertionSlot, hasSequenceModel, validateChildSequence } from '../model/dita-structure.js';
import type { TaskContentModel } from '../model/task-model.js';
import { buildCalsTableXml } from './cals-builder.js';
import { inlinePlainText, normalizeClipboardHtml } from './html-normalizer.js';
import { looksLikeMarkdown, parseMarkdownToPasteBlocks } from './markdown-heuristic.js';
import type {
  PasteBlockNode,
  PasteInlineNode,
  PasteListItem,
  PasteTableCell,
  PasteTableData,
  SmartPasteContext,
  SmartPasteImagePlaceholder,
  SmartPasteResult,
  SmartPasteSourceKind,
  SmartPasteStats,
  SmartPasteInsertion,
  SmartPastePromotion,
  SmartPasteWarning,
  SmartPasteWarningCode,
} from './types.js';

/* -------------------------------------------------------------------------- */
/* XML escaping                                                               */
/* -------------------------------------------------------------------------- */

const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function stripInvalidXmlChars(value: string): string {
  return value.replace(INVALID_XML_CHARS, '');
}

/** Escape a text node payload. */
export function escapeXmlText(value: string): string {
  return stripInvalidXmlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Escape an attribute value (double-quoted). */
export function escapeXmlAttr(value: string): string {
  return escapeXmlText(value)
    .replace(/"/g, '&quot;')
    .replace(/\r/g, '&#13;')
    .replace(/\n/g, '&#10;')
    .replace(/\t/g, '&#9;');
}

/* -------------------------------------------------------------------------- */
/* Emitter state                                                              */
/* -------------------------------------------------------------------------- */

type EmitMode = 'plain' | 'inline' | 'steps' | 'block';

/**
 * Resolved insertion plan: which container the fragments are emitted against, in which mode, and
 * whether the caret's inline-only parent had to be promoted to a block-level target.
 */
interface EmitPlan {
  mode: EmitMode;
  /** Container tag the fragments will actually live in. */
  parentTag: string;
  /** Sibling tags before the insertion point inside `parentTag`. */
  siblingTagsBefore: readonly string[];
  /** Sibling tags after the insertion point (used to keep the container's sequence valid). */
  siblingTagsAfter: readonly string[];
  /** Emit complete `<step>` wrappers (`<cmd>` paste whose `<steps>` ancestor hosts the steps). */
  wrapInStep: boolean;
  promotion?: SmartPastePromotion;
}

const INLINE_TAG_BY_KIND: Readonly<Partial<Record<PasteInlineNode['kind'], string>>> = {
  bold: 'b',
  italic: 'i',
  underline: 'u',
  code: 'codeph',
  link: 'xref',
  sub: 'ph',
  sup: 'ph',
};

class SmartPasteEmitter {
  readonly images: SmartPasteImagePlaceholder[] = [];
  readonly warnings: SmartPasteWarning[] = [];
  externalImageCount = 0;
  private imageSeq = 0;

  constructor(
    private readonly ctx: SmartPasteContext,
    private readonly plan: EmitPlan,
  ) {}

  get taskModel(): TaskContentModel {
    return this.ctx.taskModel ?? 'strict';
  }

  warn(code: SmartPasteWarningCode, detail?: string): void {
    const warning: SmartPasteWarning = { code };
    if (detail !== undefined) warning.detail = detail;
    this.warnings.push(warning);
  }

  nextPlaceholderId(): string {
    this.imageSeq += 1;
    return `__SMART_PASTE_IMG_${this.imageSeq}__`;
  }

  /** Content-model + ordered-sequence gate for inserting `tag` into `parentTag`. */
  canInsert(parentTag: string, tag: string, existing: readonly string[]): boolean {
    if (!isChildAllowed(parentTag, tag, this.taskModel)) return false;
    if (!hasSequenceModel(parentTag)) return true;
    const slot = getInsertionSlot(parentTag, existing, tag, undefined, this.taskModel);
    if (!slot.ok) return false;
    const after = this.plan.parentTag === parentTag ? this.plan.siblingTagsAfter : [];
    if (after.length === 0) return true;
    // The container as a whole must stay valid. `<conbody>` is `((body.cnt)*, (section | example |
    // conbodydiv)*)`, so a `<section>` may not be created in front of a trailing `<p>` — the
    // heading is downgraded instead and the list/table are still emitted as real blocks.
    const issues = validateChildSequence(parentTag, [...existing, tag, ...after], {
      taskModel: this.taskModel,
    });
    // Any complaint at or after the insertion point means the trailing siblings would end up out of
    // order (`<conbody>`: `[section, p]` reports index 1 → the heading must be downgraded).
    return !issues.some(
      (issue) => typeof issue.index === 'number' && issue.index >= existing.length,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Plain-text extraction                                                      */
/* -------------------------------------------------------------------------- */

function cellPlainText(cell: PasteTableCell): string {
  const inline = inlinePlainText(cell.inlines).trim();
  if (inline) return inline;
  return blocksPlainText(cell.blocks);
}

function rowPlainText(cells: readonly PasteTableCell[]): string {
  return cells.map(cellPlainText).join('\t');
}

function blocksPlainText(blocks: readonly PasteBlockNode[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        parts.push(inlinePlainText(block.inlines));
        break;
      case 'list':
        for (const item of block.items) {
          parts.push(inlinePlainText(item.inlines));
          parts.push(blocksPlainText(item.blocks));
        }
        break;
      case 'codeblock':
        parts.push(block.text);
        break;
      case 'blockquote':
      case 'note':
        parts.push(blocksPlainText(block.blocks));
        break;
      case 'table':
        parts.push(
          [...block.table.headRows, ...block.table.bodyRows]
            .map((row) => rowPlainText(row.cells))
            .join('\n'),
        );
        break;
      case 'image':
        parts.push('');
        break;
    }
  }
  return parts.filter((part) => part.trim().length > 0).join('\n');
}

/* -------------------------------------------------------------------------- */
/* Inline rendering                                                           */
/* -------------------------------------------------------------------------- */

function renderXref(node: PasteInlineNode, inner: string): string {
  const href = node.href ?? '';
  const attrs = [`href="${escapeXmlAttr(href)}"`];
  if (/^https?:\/\//i.test(href)) {
    attrs.push('format="html"', 'scope="external"');
  } else if (/^mailto:/i.test(href)) {
    attrs.push('scope="external"');
  }
  return `<xref ${attrs.join(' ')}>${inner}</xref>`;
}

function renderImage(
  src: string,
  alt: string | undefined,
  parentTag: string,
  emitter: SmartPasteEmitter,
  placement: 'block' | 'inline',
  existing: readonly string[],
  mimeType?: string,
): string {
  const isDataUri = src.startsWith('data:');
  const isExternal = /^https?:\/\//i.test(src);
  let href = src;
  let scopeAttr = '';

  if (isDataUri || src === '') {
    const placeholderId = emitter.nextPlaceholderId();
    const placeholder: SmartPasteImagePlaceholder = {
      placeholderId,
      sourceKind: isDataUri ? 'data-uri' : 'clipboard-file',
      src,
      placement: placement === 'block' ? 'break' : 'inline',
    };
    const mime = /^data:([^;,]+)/.exec(src)?.[1] ?? mimeType;
    if (mime) placeholder.mimeType = mime;
    if (alt !== undefined) placeholder.alt = alt;
    emitter.images.push(placeholder);
    href = placeholderId;
  } else if (isExternal) {
    // Decision Q7: never fetch a remote image during paste.
    emitter.externalImageCount += 1;
    emitter.warn('external-image', src);
    scopeAttr = ' scope="external"';
  }

  const altXml = alt && alt.trim() ? `<alt>${escapeXmlText(alt)}</alt>` : '';
  const placementAttr = placement === 'block' ? ' placement="break"' : '';
  const imageXml = `<image href="${escapeXmlAttr(href)}"${scopeAttr}${placementAttr}>${altXml}</image>`;

  if (placement === 'block' && emitter.canInsert(parentTag, 'fig', existing)) {
    return `<fig>${imageXml}</fig>`;
  }
  return imageXml;
}

function renderInlines(
  nodes: readonly PasteInlineNode[],
  parentTag: string,
  emitter: SmartPasteEmitter,
): string {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += escapeXmlText(node.text ?? '');
      continue;
    }
    if (node.kind === 'break') {
      out += '\n';
      continue;
    }
    if (node.kind === 'image') {
      out += renderImage(
        node.src ?? '',
        node.alt,
        parentTag,
        emitter,
        'inline',
        [],
        node.mimeType,
      );
      continue;
    }

    const inner = renderInlines(node.children ?? [], parentTag, emitter);
    const tag = INLINE_TAG_BY_KIND[node.kind];
    if (!tag) {
      out += inner;
      continue;
    }
    if (!isChildAllowed(parentTag, tag, emitter.taskModel)) {
      emitter.warn('structure-adapted', `${parentTag}>${tag}`);
      out += inner;
      continue;
    }
    if (node.kind === 'link') {
      out += renderXref(node, inner);
      continue;
    }
    if (node.kind === 'sub' || node.kind === 'sup') {
      out += `<ph outputclass="${node.kind}">${inner}</ph>`;
      continue;
    }
    out += `<${tag}>${inner}</${tag}>`;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Block rendering                                                            */
/* -------------------------------------------------------------------------- */

function flattenTable(
  table: PasteTableData,
  parentTag: string,
  existing: readonly string[],
  emitter: SmartPasteEmitter,
): string[] {
  const headerLabels = (table.headRows[0]?.cells ?? []).map((cell) => cellPlainText(cell));
  const rows = [...table.headRows.slice(1), ...table.bodyRows];
  const blocks: PasteBlockNode[] = [];

  for (const row of rows) {
    const inlines: PasteInlineNode[] = [];
    row.cells.forEach((cell, index) => {
      if (index > 0) inlines.push({ kind: 'text', text: ' · ' });
      const label = headerLabels[index];
      if (label) {
        inlines.push({ kind: 'bold', children: [{ kind: 'text', text: label }] });
        inlines.push({ kind: 'text', text: ': ' });
      }
      const value = cellPlainText(cell);
      if (value) inlines.push({ kind: 'text', text: value });
    });
    if (inlines.length > 0) blocks.push({ type: 'paragraph', inlines });
  }

  if (blocks.length === 0 && headerLabels.some((label) => label.length > 0)) {
    blocks.push({
      type: 'paragraph',
      inlines: [{ kind: 'text', text: headerLabels.filter((label) => label.length > 0).join(' · ') }],
    });
  }

  return emitBlocks(blocks, parentTag, existing, emitter);
}

function renderCellContent(cell: PasteTableCell, emitter: SmartPasteEmitter): string {
  const inline = renderInlines(cell.inlines, 'entry', emitter);
  const blocks = emitBlocks(cell.blocks, 'entry', [], emitter).join('');
  return `${inline}${blocks}`;
}

function renderListItem(item: PasteListItem, emitter: SmartPasteEmitter): string {
  const lead = renderInlines(item.inlines, 'li', emitter);
  const rest = emitBlocks(item.blocks, 'li', [], emitter).join('');
  return `${lead}${rest}`;
}

function emitBlock(
  block: PasteBlockNode,
  parentTag: string,
  existing: readonly string[],
  emitter: SmartPasteEmitter,
): string[] {
  switch (block.type) {
    case 'paragraph': {
      // Inline content must be validated against the element it will live in (`<p>`), not the
      // outer block container, otherwise `<xref>` / `<codeph>` would be wrongly rejected.
      const canWrap = emitter.canInsert(parentTag, 'p', existing);
      const inner = renderInlines(block.inlines, canWrap ? 'p' : parentTag, emitter);
      if (!inner.trim()) return [];
      if (canWrap) return [`<p>${inner}</p>`];
      emitter.warn('structure-adapted', `${parentTag}>p`);
      return [inner];
    }

    case 'heading': {
      // Headings only reach `emitBlock` through `emitBlocks`, which handles the section grouping.
      if (emitter.canInsert(parentTag, 'section', existing)) {
        const title = renderInlines(block.inlines, 'title', emitter);
        return [`<section><title>${title}</title></section>`];
      }
      emitter.warn('section-downgraded', parentTag);
      return [`<p><b>${renderInlines(block.inlines, 'p', emitter)}</b></p>`];
    }

    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      if (emitter.canInsert(parentTag, tag, existing)) {
        const items = block.items.map((item) => `<li>${renderListItem(item, emitter)}</li>`).join('');
        return [`<${tag}>${items}</${tag}>`];
      }
      emitter.warn('structure-adapted', `${parentTag}>${tag}`);
      const synthetic: PasteBlockNode[] = [];
      for (const item of block.items) {
        if (item.inlines.length > 0) synthetic.push({ type: 'paragraph', inlines: item.inlines });
        synthetic.push(...item.blocks);
      }
      return emitBlocks(synthetic, parentTag, existing, emitter);
    }

    case 'codeblock': {
      if (emitter.canInsert(parentTag, 'codeblock', existing)) {
        const attrs = block.language
          ? ` outputclass="language-${escapeXmlAttr(block.language)}"`
          : '';
        return [`<codeblock${attrs}>${escapeXmlText(block.text)}</codeblock>`];
      }
      emitter.warn('structure-adapted', `${parentTag}>codeblock`);
      return emitBlocks(
        [{ type: 'paragraph', inlines: [{ kind: 'text', text: block.text }] }],
        parentTag,
        existing,
        emitter,
      );
    }

    case 'blockquote':
      return emitBlocks(block.blocks, parentTag, existing, emitter);

    case 'note': {
      if (emitter.canInsert(parentTag, 'note', existing)) {
        const attrs = block.noteType ? ` type="${escapeXmlAttr(block.noteType)}"` : '';
        const inner = emitBlocks(block.blocks, 'note', [], emitter).join('');
        return [`<note${attrs}>${inner}</note>`];
      }
      emitter.warn('structure-adapted', `${parentTag}>note`);
      return emitBlocks(block.blocks, parentTag, existing, emitter);
    }

    case 'table': {
      if (emitter.canInsert(parentTag, 'table', existing)) {
        return [buildCalsTableXml(block.table, (cell) => renderCellContent(cell, emitter))];
      }
      emitter.warn('table-flattened', parentTag);
      return flattenTable(block.table, parentTag, existing, emitter);
    }

    case 'image':
      return [
        renderImage(block.src, block.alt, parentTag, emitter, 'block', existing, block.mimeType),
      ];
  }
}

/** Leading DITA tag of an emitted fragment (`<section …>` → `section`), or `null` for bare text. */
function leadingTagOf(fragment: string): string | null {
  const match = /^<\s*([A-Za-z_][\w.:-]*)/.exec(fragment);
  return match?.[1] ? match[1].toLowerCase() : null;
}

function emitBlocks(
  blocks: readonly PasteBlockNode[],
  parentTag: string,
  existing: readonly string[],
  emitter: SmartPasteEmitter,
): string[] {
  const out: string[] = [];
  // Keep the running sibling list in sync so every emitted block is validated against the ones
  // emitted before it (and against the siblings that follow the insertion point).
  const siblings = [...existing];
  let index = 0;

  while (index < blocks.length) {
    const block = blocks[index];
    if (!block) {
      index += 1;
      continue;
    }

    if (block.type === 'heading' && emitter.canInsert(parentTag, 'section', siblings)) {
      // Group the heading with the body that follows it until the next heading of equal or
      // higher rank, so `Heading + body` becomes a real `<section>`.
      let end = index + 1;
      while (end < blocks.length) {
        const next = blocks[end];
        if (next && next.type === 'heading' && next.level <= block.level) break;
        end += 1;
      }
      const inner = emitBlocks(blocks.slice(index + 1, end), 'section', ['title'], emitter);
      const title = renderInlines(block.inlines, 'title', emitter);
      out.push(`<section><title>${title}</title>${inner.join('')}</section>`);
      siblings.push('section');
      index = end;
      continue;
    }

    const emitted = emitBlock(block, parentTag, siblings, emitter);
    out.push(...emitted);
    for (const fragment of emitted) {
      const tag = leadingTagOf(fragment);
      if (tag) siblings.push(tag);
    }
    index += 1;
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/* Inline flattening (title / cmd / shortdesc …)                              */
/* -------------------------------------------------------------------------- */

function flattenBlocksToInlines(
  blocks: readonly PasteBlockNode[],
  emitter: SmartPasteEmitter,
): PasteInlineNode[] {
  const out: PasteInlineNode[] = [];
  const pushBreak = (): void => {
    if (out.length > 0) out.push({ kind: 'break' });
  };

  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph':
        pushBreak();
        out.push(...block.inlines);
        break;
      case 'heading':
        pushBreak();
        emitter.warn('section-downgraded', 'inline');
        out.push({ kind: 'bold', children: [...block.inlines] });
        break;
      case 'list':
        for (const item of block.items) {
          pushBreak();
          out.push(...item.inlines);
          out.push(...flattenBlocksToInlines(item.blocks, emitter));
        }
        break;
      case 'codeblock':
        pushBreak();
        out.push({ kind: 'code', children: [{ kind: 'text', text: block.text }] });
        break;
      case 'blockquote':
      case 'note':
        pushBreak();
        out.push(...flattenBlocksToInlines(block.blocks, emitter));
        break;
      case 'table': {
        pushBreak();
        emitter.warn('table-flattened', 'inline');
        const text = [...block.table.headRows, ...block.table.bodyRows]
          .map((row) => row.cells.map(cellPlainText).join(' · '))
          .join('\n');
        if (text) out.push({ kind: 'text', text });
        break;
      }
      case 'image': {
        pushBreak();
        const image: PasteInlineNode = { kind: 'image', src: block.src };
        if (block.alt !== undefined) image.alt = block.alt;
        if (block.mimeType !== undefined) image.mimeType = block.mimeType;
        out.push(image);
        break;
      }
    }
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/* Steps conversion                                                           */
/* -------------------------------------------------------------------------- */

interface StepDraft {
  lead: PasteInlineNode[];
  rest: PasteBlockNode[];
}

function collectStepDrafts(blocks: readonly PasteBlockNode[]): StepDraft[] {
  const drafts: StepDraft[] = [];
  for (const block of blocks) {
    if (block.type === 'list') {
      for (const item of block.items) drafts.push({ lead: item.inlines, rest: item.blocks });
      continue;
    }
    if (block.type === 'paragraph') {
      drafts.push({ lead: block.inlines, rest: [] });
      continue;
    }
    const last = drafts[drafts.length - 1];
    if (last) last.rest.push(block);
    else drafts.push({ lead: [], rest: [block] });
  }

  // A step without a `<cmd>` would be invalid: promote the first paragraph of the body.
  for (const draft of drafts) {
    if (draft.lead.length > 0) continue;
    const first = draft.rest[0];
    if (first && first.type === 'paragraph') {
      draft.lead = first.inlines;
      draft.rest = draft.rest.slice(1);
    }
  }

  return drafts;
}

function emitSteps(
  blocks: readonly PasteBlockNode[],
  emitter: SmartPasteEmitter,
  wrapInStep: boolean,
): string[] {
  const out: string[] = [];
  for (const draft of collectStepDrafts(blocks)) {
    const cmdInner = renderInlines(draft.lead, 'cmd', emitter);
    const cmd = cmdInner.trim() ? `<cmd>${cmdInner}</cmd>` : '<cmd></cmd>';
    const infoBlocks = emitBlocks(draft.rest, 'info', [], emitter);
    const info = infoBlocks.length > 0 ? `<info>${infoBlocks.join('')}</info>` : '';
    out.push(wrapInStep ? `<step>${cmd}${info}</step>` : `${cmd}${info}`);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Mode resolution                                                            */
/* -------------------------------------------------------------------------- */

const STEP_CONTAINERS = new Set(['steps', 'steps-unordered']);

/** Containers whose only content is inline runs — a paste there is a paragraph in disguise. */
const TEXT_BLOCK_TAGS = new Set(['p', 'xml_text_block']);

/**
 * `true` when the payload is more than one paragraph of inline runs.
 *
 * A single `paragraph` payload is what a user gets from copying a word or a sentence, so it must
 * keep splicing inline inside `<p>`; anything else (heading, list, table, code block, or several
 * blocks) must become real DITA blocks instead of being flattened into the paragraph.
 */
export function hasBlockStructure(blocks: readonly PasteBlockNode[]): boolean {
  const first = blocks[0];
  if (!first) return false;
  return blocks.length > 1 || first.type !== 'paragraph';
}

/**
 * Nearest ancestor above the caret's text block that accepts block content.
 *
 * `ancestorTags` is ordered from the caret outwards (`['p', 'conbody', 'concept']`), so the first
 * ancestor after the text block that allows a `<p>` child is the container a block payload must
 * target. Returns `null` for a bare `<p>` with no enclosing block container (legacy inline paste).
 */
function enclosingBlockContainer(ctx: SmartPasteContext): string | null {
  const ancestors = ctx.ancestorTags;
  const parentTag = ctx.parentTag || '';
  const taskModel = ctx.taskModel ?? 'strict';
  let index = 0;
  while (index < ancestors.length) {
    const tag = ancestors[index] ?? '';
    if (tag !== parentTag && !TEXT_BLOCK_TAGS.has(tag)) break;
    index += 1;
  }
  for (; index < ancestors.length; index += 1) {
    const tag = ancestors[index];
    if (!tag) continue;
    if (isChildAllowed(tag, 'p', taskModel)) return tag;
  }
  return null;
}

/**
 * Enclosing `<steps>` / `<steps-unordered>` of a caret inside `<step><cmd>`.
 *
 * A list pasted into an empty `<cmd>` cannot be emitted inside the `<cmd>` (inline only), so the
 * fragments become complete `<step>` siblings of the caret's step instead.
 */
function enclosingStepsContainer(ctx: SmartPasteContext): string | null {
  const ancestors = ctx.ancestorTags;
  const parentTag = ctx.parentTag || '';
  let sawStep = false;
  for (const tag of ancestors) {
    if (!tag || tag === parentTag) continue;
    if (tag === 'step' || tag === 'substep') {
      sawStep = true;
      continue;
    }
    if (sawStep && STEP_CONTAINERS.has(tag)) return tag;
  }
  return null;
}

function resolvePlan(ctx: SmartPasteContext, blocks: readonly PasteBlockNode[]): EmitPlan {
  const taskModel = ctx.taskModel ?? 'strict';
  const parentTag = ctx.parentTag || 'body';
  const siblingTagsBefore = ctx.siblingTagsBefore ?? [];
  const siblingTagsAfter = ctx.siblingTagsAfter ?? [];

  const inlinePlan = (tag: string): EmitPlan => ({
    mode: 'inline',
    parentTag: tag,
    siblingTagsBefore,
    siblingTagsAfter,
    wrapInStep: false,
  });

  if (ctx.preserveWhitespace || DITA_WHITESPACE_PRESERVE_TAGS.has(parentTag)) {
    return { mode: 'plain', parentTag, siblingTagsBefore, siblingTagsAfter, wrapInStep: false };
  }
  if (STEP_CONTAINERS.has(parentTag)) {
    return { mode: 'steps', parentTag, siblingTagsBefore, siblingTagsAfter, wrapInStep: true };
  }
  if (parentTag === 'step' && !siblingTagsBefore.includes('cmd')) {
    return { mode: 'steps', parentTag, siblingTagsBefore, siblingTagsAfter, wrapInStep: false };
  }

  // `<step><cmd>` + a list (or several blocks): emit `<step>` siblings into `<steps>`.
  if (parentTag === 'cmd' && hasBlockStructure(blocks)) {
    const wantsSteps = blocks.some((block) => block.type === 'list') || blocks.length > 1;
    const container = wantsSteps ? enclosingStepsContainer(ctx) : null;
    if (container) {
      return {
        mode: 'steps',
        parentTag: container,
        siblingTagsBefore: [],
        siblingTagsAfter: [],
        wrapInStep: true,
        promotion: 'steps',
      };
    }
  }

  // `<p>` (or an unwrapped text block) + a block-structured payload: escape the paragraph and let
  // the enclosing block container host the real blocks.
  if (TEXT_BLOCK_TAGS.has(parentTag)) {
    if (hasBlockStructure(blocks)) {
      const container = enclosingBlockContainer(ctx);
      if (container) {
        return {
          mode: 'block',
          parentTag: container,
          siblingTagsBefore,
          siblingTagsAfter,
          wrapInStep: false,
          promotion: 'block-container',
        };
      }
    }
    return inlinePlan(parentTag);
  }

  if (DITA_CORE_INLINE_TAGS.includes(parentTag)) return inlinePlan(parentTag);
  if (!isChildAllowed(parentTag, 'p', taskModel)) return inlinePlan(parentTag);
  return { mode: 'block', parentTag, siblingTagsBefore, siblingTagsAfter, wrapInStep: false };
}

/* -------------------------------------------------------------------------- */
/* Stats                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Count `<image>` runs hosted inline (inside a paragraph, heading, list item or table cell).
 *
 * The block tree only contains a `PasteBlockNode` of type `image` for *standalone* images; an
 * `<img>` that sits inside a `<p>` becomes a `PasteInlineNode` of kind `image`, so counting block
 * nodes alone under-reports the toast ("0 image(s)" although the upload succeeded).
 */
function countInlineImages(inlines: readonly PasteInlineNode[], stats: SmartPasteStats): void {
  for (const inline of inlines) {
    if (inline.kind === 'image') stats.images += 1;
    if (inline.children) countInlineImages(inline.children, stats);
  }
}

function countStats(blocks: readonly PasteBlockNode[], stats: SmartPasteStats): void {
  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph':
        stats.paragraphs += 1;
        countInlineImages(block.inlines, stats);
        break;
      case 'heading':
        countInlineImages(block.inlines, stats);
        break;
      case 'list':
        stats.lists += 1;
        for (const item of block.items) {
          countInlineImages(item.inlines, stats);
          countStats(item.blocks, stats);
        }
        break;
      case 'codeblock':
        stats.codeblocks += 1;
        break;
      case 'blockquote':
      case 'note':
        countStats(block.blocks, stats);
        break;
      case 'table':
        stats.tables += 1;
        for (const row of [...block.table.headRows, ...block.table.bodyRows]) {
          for (const cell of row.cells) {
            countInlineImages(cell.inlines, stats);
            countStats(cell.blocks, stats);
          }
        }
        break;
      case 'image':
        stats.images += 1;
        break;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

export interface ConvertClipboardInput {
  html?: string;
  plainText?: string;
  /** `Cmd/Ctrl+Shift+V`: bypass every structural conversion and return raw text. */
  forcePlainText?: boolean;
  clipboardImages?: Array<{ mimeType: string; alt?: string }>;
}

/**
 * Convert a clipboard payload into DITA XML fragments tailored to the insertion context.
 *
 * The result never throws: unconvertible payloads produce an empty fragment list, and every
 * structural compromise is recorded in `warnings` (`external-image`, `table-flattened`,
 * `section-downgraded`, `structure-adapted`).
 */
export function convertClipboardToDita(
  input: ConvertClipboardInput,
  context: SmartPasteContext,
): SmartPasteResult {
  const stats: SmartPasteStats = {
    paragraphs: 0,
    lists: 0,
    tables: 0,
    codeblocks: 0,
    images: 0,
  };

  if (input.forcePlainText) {
    const text = input.plainText ?? '';
    return {
      sourceKind: 'plain',
      ditaXmlFragments: text ? [escapeXmlText(text)] : [],
      images: [],
      externalImageCount: 0,
      warnings: [],
      stats,
      insertion: 'text',
    };
  }

  const html = (input.html ?? '').trim();
  const plainText = input.plainText ?? '';
  const clipboardImages = input.clipboardImages ?? [];

  let sourceKind: SmartPasteSourceKind = 'plain';
  let blocks: PasteBlockNode[] = [];

  if (html) {
    blocks = normalizeClipboardHtml(html);
    if (blocks.length > 0) sourceKind = 'html';
  }

  if (blocks.length === 0 && plainText.trim()) {
    if (looksLikeMarkdown(plainText)) {
      blocks = parseMarkdownToPasteBlocks(plainText);
      sourceKind = blocks.length > 0 ? 'markdown' : 'plain';
    }
    if (blocks.length === 0) {
      blocks = [{ type: 'paragraph', inlines: [{ kind: 'text', text: plainText }] }];
      sourceKind = 'plain';
    }
  }

  if (clipboardImages.length > 0) {
    for (const image of clipboardImages) {
      const block: PasteBlockNode = { type: 'image', src: '' };
      const target = block as { alt?: string; mimeType?: string };
      if (image.alt !== undefined) target.alt = image.alt;
      target.mimeType = image.mimeType;
      blocks.push(block);
    }
    if (!html && !plainText.trim()) sourceKind = 'image';
  }

  countStats(blocks, stats);

  const plan = resolvePlan(context, blocks);
  const emitter = new SmartPasteEmitter(context, plan);
  const insertion: SmartPasteInsertion =
    plan.mode === 'plain' ? 'text' : plan.mode === 'inline' ? 'inline' : 'block';
  let fragments: string[];

  if (plan.mode === 'plain') {
    const text = blocksPlainText(blocks);
    fragments = text ? [escapeXmlText(text)] : [];
  } else if (plan.mode === 'inline') {
    // An unwrapped text block has no inline host of its own; `<p>` rules apply.
    const hostTag = plan.parentTag === 'xml_text_block' ? 'p' : plan.parentTag;
    const xml = renderInlines(flattenBlocksToInlines(blocks, emitter), hostTag, emitter);
    fragments = xml.trim() ? [xml] : [];
  } else if (plan.mode === 'steps') {
    fragments = emitSteps(blocks, emitter, plan.wrapInStep);
  } else {
    fragments = emitBlocks(blocks, plan.parentTag, plan.siblingTagsBefore, emitter);
  }

  const result: SmartPasteResult = {
    sourceKind,
    ditaXmlFragments: fragments.filter((fragment) => fragment.length > 0),
    images: emitter.images,
    externalImageCount: emitter.externalImageCount,
    warnings: emitter.warnings,
    stats,
    insertion,
  };
  if (plan.promotion) result.promotion = plan.promotion;
  return result;
}

/**
 * Swap `__SMART_PASTE_IMG_N__` placeholders for the hrefs the host resolved (Phase 13 draft
 * upload). Unresolved placeholders are left untouched so the caller can surface them.
 */
export function replaceSmartPasteImagePlaceholders(
  fragments: readonly string[],
  resolvedMap: Readonly<Record<string, string>>,
): string[] {
  const entries = Object.entries(resolvedMap).filter(([id, href]) => id.length > 0 && href.length > 0);
  if (entries.length === 0) return [...fragments];
  return fragments.map((fragment) => {
    let out = fragment;
    for (const [id, href] of entries) {
      if (!out.includes(id)) continue;
      out = out.split(id).join(href);
    }
    return out;
  });
}
