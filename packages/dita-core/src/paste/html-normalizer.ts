/**
 * Phase 25 Stage 2 — clipboard HTML normalizer (isomorphic).
 *
 * Turns arbitrary clipboard HTML (Word, Google Docs, Feishu/Lark, Notion, Confluence, generic
 * web pages) into the normalized `PasteBlockNode[]` intermediate representation shared with the
 * Markdown parser, so the DITA emitter has exactly one input shape.
 *
 * Uses `parse5.parseFragment()` (pure JS, no Node built-ins) and never touches the DOM.
 */

import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

import type {
  PasteBlockNode,
  PasteInlineNode,
  PasteListItem,
  PasteTableCell,
  PasteTableData,
  PasteTableRow,
} from './types.js';

type HtmlElement = DefaultTreeAdapterTypes.Element;
type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlChildNode = DefaultTreeAdapterTypes.ChildNode;

/* -------------------------------------------------------------------------- */
/* Node helpers                                                               */
/* -------------------------------------------------------------------------- */

function isElement(node: HtmlNode): node is HtmlElement {
  return typeof (node as HtmlElement).tagName === 'string';
}

function isTextNode(node: HtmlNode): boolean {
  return node.nodeName === '#text';
}

function isCommentNode(node: HtmlNode): boolean {
  return node.nodeName === '#comment';
}

function textOf(node: HtmlNode): string {
  return (node as { value?: string }).value ?? '';
}

function childNodesOf(node: HtmlNode): HtmlChildNode[] {
  const children = (node as { childNodes?: HtmlChildNode[] }).childNodes;
  return Array.isArray(children) ? children : [];
}

function attrMap(el: HtmlElement): Map<string, string> {
  const map = new Map<string, string>();
  for (const attr of el.attrs ?? []) {
    if (!map.has(attr.name)) map.set(attr.name, attr.value);
  }
  return map;
}

function attr(el: HtmlElement, name: string): string | undefined {
  return attrMap(el).get(name);
}

/** Lower-cased tag name, with any namespace prefix preserved (`o:p`, `w:sdt`, `ac:macro`). */
function tagOf(el: HtmlElement): string {
  return (el.tagName ?? el.nodeName ?? '').toLowerCase();
}

function prefixOf(tag: string): string {
  const idx = tag.indexOf(':');
  return idx > 0 ? tag.slice(0, idx) : '';
}

function localNameOf(tag: string): string {
  const idx = tag.indexOf(':');
  return idx > 0 ? tag.slice(idx + 1) : tag;
}

/* -------------------------------------------------------------------------- */
/* Noise removal                                                              */
/* -------------------------------------------------------------------------- */

/** Elements whose subtree never carries pasted *content*. */
const DROPPED_TAGS = new Set([
  'style',
  'script',
  'meta',
  'link',
  'title',
  'head',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe',
  'object',
  'embed',
  'select',
  'option',
  'form',
  'input',
  'button',
  'textarea',
  'hr',
]);

/** Namespaced prefixes that are pure Word/Office machinery. */
const DROPPED_PREFIXES = new Set(['o', 'v', 'm', 'st1', 'xml']);

function shouldDrop(tag: string): boolean {
  const prefix = prefixOf(tag);
  if (prefix) return DROPPED_PREFIXES.has(prefix);
  return DROPPED_TAGS.has(tag);
}

/** CSS properties whose hiding value means the node is clipboard metadata, not content. */
const HIDING_STYLE_VALUES: Readonly<Record<string, readonly string[]>> = {
  display: ['none'],
  visibility: ['hidden', 'collapse'],
  'mso-hide': ['all'],
};

/**
 * Whether an inline `style` value hides its element (`display:none`, `visibility:hidden`,
 * `mso-hide:all`). Declarations are matched case-insensitively and `!important` is stripped, which
 * is how Word, Orca and Notion ship their hidden clipboard side-channels.
 */
function hasHidingStyle(style: string | undefined): boolean {
  if (!style) return false;
  for (const rawDecl of style.split(';')) {
    const decl = rawDecl.trim().toLowerCase();
    if (!decl) continue;
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim();
    const value = decl
      .slice(colon + 1)
      .replace(/!\s*important/g, '')
      .trim();
    const hiding = HIDING_STYLE_VALUES[prop];
    if (hiding && hiding.includes(value)) return true;
  }
  return false;
}

/**
 * Hidden clipboard nodes carry machine payloads (`ORCA_RICH_MD:…`, Word bookmarks, Notion
 * bookkeeping) and must never surface as visible text. `hidden="until-found"` stays because the
 * browser reveals it on find-in-page, so it is real content.
 */
function isHiddenElement(el: HtmlElement): boolean {
  const attrs = attrMap(el);
  const hidden = attrs.get('hidden');
  if (hidden !== undefined && hidden.trim().toLowerCase() !== 'until-found') return true;
  return hasHidingStyle(attrs.get('style'));
}

/** Drop test for a concrete element: noise tags **plus** hidden subtrees. */
function shouldDropElement(el: HtmlElement): boolean {
  return shouldDrop(tagOf(el)) || isHiddenElement(el);
}

/** Feishu/Lark, Notion and Confluence chrome attributes never reach the DITA output. */
const CHROME_ATTR_PREFIXES = ['data-lark', 'data-notion', 'data-confluence', 'data-block-id'];

function hasChromeAttr(el: HtmlElement): boolean {
  return (el.attrs ?? []).some((a) => CHROME_ATTR_PREFIXES.some((p) => a.name.startsWith(p)));
}

/* -------------------------------------------------------------------------- */
/* Inline style parsing                                                       */
/* -------------------------------------------------------------------------- */

interface InlineStyleFlags {
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

const EMPTY_STYLE: InlineStyleFlags = { bold: false, italic: false, underline: false };

function parseStyleFlags(style: string | undefined): InlineStyleFlags {
  if (!style) return EMPTY_STYLE;
  const flags: InlineStyleFlags = { bold: false, italic: false, underline: false };
  for (const rawDecl of style.split(';')) {
    const decl = rawDecl.trim().toLowerCase();
    if (!decl) continue;
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim();
    const value = decl.slice(colon + 1).trim();
    if (prop === 'font-weight') {
      if (value === 'bold' || value === 'bolder') flags.bold = true;
      else if (/^\d+$/.test(value) && Number(value) >= 600) flags.bold = true;
    } else if (prop === 'font-style') {
      if (value === 'italic' || value === 'oblique') flags.italic = true;
    } else if (prop === 'text-decoration' || prop === 'text-decoration-line') {
      if (value.includes('underline')) flags.underline = true;
    }
  }
  return flags;
}

/* -------------------------------------------------------------------------- */
/* Inline helpers                                                             */
/* -------------------------------------------------------------------------- */

/** `&nbsp;` and friends collapse to a plain space; Word sprinkles them liberally. */
function normalizeText(value: string, preserveWhitespace: boolean): string {
  const unified = value.replace(/[\u00a0\u2007\u202f]/g, ' ').replace(/\r\n?/g, '\n');
  if (preserveWhitespace) return unified;
  return unified.replace(/[ \t\f\v]+/g, ' ').replace(/\n+/g, ' ');
}

function isTextInline(node: PasteInlineNode): boolean {
  return node.kind === 'text';
}

/** Merge adjacent text runs and strip leading/trailing whitespace of a block's inline content. */
export function trimInlines(nodes: readonly PasteInlineNode[]): PasteInlineNode[] {
  const merged: PasteInlineNode[] = [];
  for (const node of nodes) {
    const last = merged[merged.length - 1];
    if (isTextInline(node) && last && isTextInline(last)) {
      merged[merged.length - 1] = { kind: 'text', text: `${last.text ?? ''}${node.text ?? ''}` };
      continue;
    }
    merged.push(node);
  }

  while (merged.length > 0) {
    const first = merged[0];
    if (!first || !isTextInline(first)) break;
    const text = (first.text ?? '').replace(/^\s+/, '');
    if (text) {
      merged[0] = { kind: 'text', text };
      break;
    }
    merged.shift();
  }

  while (merged.length > 0) {
    const last = merged[merged.length - 1];
    if (!last || !isTextInline(last)) break;
    const text = (last.text ?? '').replace(/\s+$/, '');
    if (text) {
      merged[merged.length - 1] = { kind: 'text', text };
      break;
    }
    merged.pop();
  }

  return merged.filter((node) => !(isTextInline(node) && (node.text ?? '') === ''));
}

export function hasInlineContent(nodes: readonly PasteInlineNode[]): boolean {
  return nodes.some((node) => {
    if (node.kind === 'text') return (node.text ?? '').trim().length > 0;
    if (node.kind === 'break') return false;
    return true;
  });
}

export function inlinePlainText(nodes: readonly PasteInlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    switch (node.kind) {
      case 'text':
        out += node.text ?? '';
        break;
      case 'break':
        out += '\n';
        break;
      case 'image':
        break;
      default:
        out += inlinePlainText(node.children ?? []);
        break;
    }
  }
  return out;
}

function soleImage(nodes: readonly PasteInlineNode[]): PasteInlineNode | null {
  const meaningful = nodes.filter(
    (node) => !(node.kind === 'text' && (node.text ?? '').trim().length === 0),
  );
  if (meaningful.length !== 1) return null;
  const only = meaningful[0];
  return only && only.kind === 'image' ? only : null;
}

/** A run of inlines becomes a paragraph, or an image block when it is exactly one image. */
function paragraphOrImage(inlines: readonly PasteInlineNode[]): PasteBlockNode[] {
  if (!hasInlineContent(inlines)) return [];
  const only = soleImage(inlines);
  if (only) {
    const image: PasteBlockNode = { type: 'image', src: only.src ?? '' };
    if (only.alt !== undefined) (image as { alt?: string }).alt = only.alt;
    return [image];
  }
  return [{ type: 'paragraph', inlines: [...inlines] }];
}

class InlineBuilder {
  private nodes: PasteInlineNode[] = [];
  private pending = '';

  constructor(private readonly preserveWhitespace: boolean) {}

  pushText(raw: string): void {
    if (!raw) return;
    this.pending += normalizeText(raw, this.preserveWhitespace);
  }

  push(node: PasteInlineNode): void {
    this.flush();
    this.nodes.push(node);
  }

  pushAll(nodes: readonly PasteInlineNode[]): void {
    for (const node of nodes) this.push(node);
  }

  private flush(): void {
    if (this.pending) {
      this.nodes.push({ kind: 'text', text: this.pending });
      this.pending = '';
    }
  }

  result(): PasteInlineNode[] {
    this.flush();
    const out = trimInlines(this.nodes);
    this.nodes = out;
    return out;
  }

  reset(): void {
    this.nodes = [];
    this.pending = '';
  }
}

/* -------------------------------------------------------------------------- */
/* Callout / note detection                                                   */
/* -------------------------------------------------------------------------- */

const NOTE_TYPE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:danger|致命|危险)/i, 'danger'],
  [/^(?:warning|warn|警告)/i, 'warning'],
  [/^(?:caution|小心)/i, 'caution'],
  [/^(?:attention|注意)/i, 'attention'],
  [/^(?:important|重要)/i, 'important'],
  [/^(?:restriction|限制)/i, 'restriction'],
  [/^(?:notice|提示信息)/i, 'notice'],
  [/^(?:tip|fastpath|提示|技巧)/i, 'tip'],
  [/^(?:trouble|故障)/i, 'trouble'],
  [/^(?:note|info|information|callout|admonition|说明|备注)/i, 'note'],
];

function noteTypeFromHint(hint: string): string | undefined {
  const trimmed = hint.trim();
  if (!trimmed) return undefined;
  for (const [pattern, type] of NOTE_TYPE_PATTERNS) {
    if (pattern.test(trimmed)) return type;
  }
  return undefined;
}

/** First bold/italic run of a block, used for `Note:` / `注意：` style callout labels. */
function leadingLabel(nodes: readonly PasteInlineNode[]): string | undefined {
  const first = nodes[0];
  if (!first) return undefined;
  if (first.kind === 'bold' || first.kind === 'italic') {
    const cleaned = inlinePlainText(first.children ?? []).replace(/[:：\s]+$/, '');
    if (cleaned && cleaned.length <= 24) return cleaned;
  }
  return undefined;
}

function detectNoteType(el: HtmlElement, blocks: readonly PasteBlockNode[]): string | undefined {
  const className = attr(el, 'class') ?? '';
  const role = attr(el, 'role') ?? '';
  const dataType = attr(el, 'data-type') ?? attr(el, 'data-note-type') ?? '';
  // An explicit data attribute always wins.
  const fromData = noteTypeFromHint(dataType);
  if (fromData) return fromData;

  // Then the visible callout label (`Warning`, `注意` …) — a generic `callout` class must not
  // mask a more specific label.
  for (const block of blocks) {
    if (block.type !== 'paragraph') continue;
    const label = leadingLabel(block.inlines);
    if (!label) continue;
    const type = noteTypeFromHint(label);
    if (type) return type;
  }

  return noteTypeFromHint(className) ?? noteTypeFromHint(role);
}

/* -------------------------------------------------------------------------- */
/* Word fake-list reconstruction                                              */
/* -------------------------------------------------------------------------- */

interface WordListFlatItem {
  level: number;
  ordered: boolean;
  listId: string;
  inlines: PasteInlineNode[];
  blocks: PasteBlockNode[];
}

const WORD_LIST_CLASS = /mso(?:listparagraph|normallist)/i;
const ORDERED_MARKER = /^(?:\d+|[a-z]|[ivxlcdm]+)[.)]$/i;

function wordListInfo(el: HtmlElement): { level: number; listId: string } | null {
  if (tagOf(el) !== 'p') return null;
  const attrs = attrMap(el);
  const style = attrs.get('style') ?? '';
  const className = attrs.get('class') ?? '';
  const hasMsoList = /mso-list\s*:/i.test(style);
  const hasListClass = WORD_LIST_CLASS.test(className);
  if (!hasMsoList && !hasListClass) return null;
  if (/mso-list\s*:\s*none/i.test(style)) return null;

  const levelMatch = /level(\d+)/i.exec(style);
  const parsedLevel = levelMatch?.[1] ? Number(levelMatch[1]) : 1;
  const lfoMatch = /lfo(\d+)/i.exec(style);
  return {
    level: Number.isFinite(parsedLevel) && parsedLevel > 0 ? parsedLevel : 1,
    listId: lfoMatch?.[1] ? `lfo${lfoMatch[1]}` : 'lfo1',
  };
}

function isWordListIgnore(el: HtmlElement): boolean {
  return /mso-list\s*:\s*ignore/i.test(attr(el, 'style') ?? '');
}

function collectText(node: HtmlNode): string {
  if (isTextNode(node)) return textOf(node);
  if (isCommentNode(node)) return '';
  if (!isElement(node)) return '';
  if (shouldDropElement(node)) return '';
  let out = '';
  for (const child of childNodesOf(node)) out += collectText(child);
  return out;
}

/**
 * Extract a Word list paragraph's marker text + content, stripping the `mso-list:Ignore`
 * bullet span and any literal `·\t` prefix Word leaves behind.
 */
function wordListItemContent(el: HtmlElement): { marker: string; inlines: PasteInlineNode[] } {
  let marker = '';
  const builder = new InlineBuilder(false);

  const walk = (nodes: readonly HtmlChildNode[]): void => {
    for (const node of nodes) {
      if (isTextNode(node)) {
        builder.pushText(textOf(node));
        continue;
      }
      if (!isElement(node)) continue;
      if (isWordListIgnore(node)) {
        marker += collectText(node);
        continue;
      }
      if (shouldDropElement(node)) continue;
      builder.pushAll(inlinesFromElement(node, false));
    }
  };

  walk(childNodesOf(el));

  let inlines = builder.result();
  // Word also emits the marker as literal text (`·\t`) when the Ignore span is absent.
  const first = inlines[0];
  if (first && first.kind === 'text') {
    const raw = first.text ?? '';
    const match = /^\s*([^\s])\s[\t ]/.exec(raw) ?? /^\s*(\d+[.)]|[a-z][.)])\s+/.exec(raw);
    if (match?.[1]) {
      marker = marker || match[1];
      inlines = trimInlines([
        { kind: 'text', text: raw.slice(match[0].length) },
        ...inlines.slice(1),
      ]);
    }
  }
  return { marker: marker.trim(), inlines };
}

function buildNestedList(
  flat: readonly WordListFlatItem[],
  start: number,
  level: number,
): { block: PasteBlockNode; next: number } {
  const block: PasteBlockNode = { type: 'list', ordered: flat[start]?.ordered ?? false, items: [] };
  const items = (block as { items: PasteListItem[] }).items;

  let i = start;
  while (i < flat.length) {
    const item = flat[i];
    if (!item || item.level < level) break;
    if (item.level > level) {
      const parentItem = items[items.length - 1];
      if (!parentItem) {
        // Deeper level with no parent: degrade to a sibling instead of losing content.
        items.push({ inlines: item.inlines, blocks: item.blocks });
        i += 1;
        continue;
      }
      const nested = buildNestedList(flat, i, item.level);
      parentItem.blocks.push(nested.block);
      i = nested.next;
      continue;
    }
    items.push({ inlines: item.inlines, blocks: item.blocks });
    i += 1;
  }

  return { block, next: i };
}

function wordListsFromFlat(flat: readonly WordListFlatItem[]): PasteBlockNode[] {
  const out: PasteBlockNode[] = [];
  let i = 0;
  while (i < flat.length) {
    const head = flat[i];
    if (!head) break;
    let end = i;
    while (end < flat.length) {
      const item = flat[end];
      if (!item) break;
      if (item.listId !== head.listId) break;
      // A nested level keeps the same run (Word nests bullets/numbers inside one `lfo`); only a
      // change of ordered-ness at the *same* level starts a new list.
      if (item.level === head.level && item.ordered !== head.ordered) break;
      end += 1;
    }
    const run = flat.slice(i, end);
    const minLevel = run.reduce((min, item) => Math.min(min, item.level), head.level);
    out.push(buildNestedList(run, 0, minLevel).block);
    i = end;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Inline conversion                                                          */
/* -------------------------------------------------------------------------- */

const BOLD_TAGS = new Set(['b', 'strong']);
const ITALIC_TAGS = new Set(['i', 'em', 'cite', 'var', 'dfn']);
const UNDERLINE_TAGS = new Set(['u', 'ins']);
const CODE_TAGS = new Set(['code', 'kbd', 'samp', 'tt']);

function isGoogleDocsWrapper(el: HtmlElement): boolean {
  return (attr(el, 'id') ?? '').startsWith('docs-internal-guid');
}

function imageInlineFrom(el: HtmlElement): PasteInlineNode {
  const node: PasteInlineNode = {
    kind: 'image',
    src: attr(el, 'src') ?? attr(el, 'data-src') ?? '',
  };
  const alt = attr(el, 'alt');
  if (alt !== undefined) node.alt = alt;
  return node;
}

function wrapInline(
  kind: PasteInlineNode['kind'],
  children: readonly PasteInlineNode[],
): PasteInlineNode {
  return { kind, children: [...children] };
}

function applyStyleWrappers(
  nodes: readonly PasteInlineNode[],
  flags: InlineStyleFlags,
): PasteInlineNode[] {
  let out = [...nodes];
  if (flags.underline) out = [wrapInline('underline', out)];
  if (flags.italic) out = [wrapInline('italic', out)];
  if (flags.bold) out = [wrapInline('bold', out)];
  return out;
}

function inlinesFromElement(el: HtmlElement, preserveWhitespace: boolean): PasteInlineNode[] {
  const tag = tagOf(el);
  const local = localNameOf(tag);

  if (shouldDropElement(el)) return [];
  if (isGoogleDocsWrapper(el)) return childrenInlines(el, preserveWhitespace);
  if (local === 'br') return [{ kind: 'break' }];
  if (local === 'img') return [imageInlineFrom(el)];
  if (local === 'picture' || local === 'figure') return childrenInlines(el, preserveWhitespace);

  const children = childrenInlines(el, preserveWhitespace);
  const flags = parseStyleFlags(attr(el, 'style'));

  if (local === 'a') {
    const href = attr(el, 'href') ?? '';
    if (!href) return applyStyleWrappers(children, flags);
    const content = children.length > 0 ? children : [{ kind: 'text' as const, text: href }];
    const link = wrapInline('link', content);
    link.href = href;
    return applyStyleWrappers([link], flags);
  }
  if (BOLD_TAGS.has(local)) return applyStyleWrappers(children, { ...flags, bold: true });
  if (ITALIC_TAGS.has(local)) return applyStyleWrappers(children, { ...flags, italic: true });
  if (UNDERLINE_TAGS.has(local)) return applyStyleWrappers(children, { ...flags, underline: true });
  if (CODE_TAGS.has(local)) return [wrapInline('code', children)];
  if (local === 'sub') return [wrapInline('sub', children)];
  if (local === 'sup') return [wrapInline('sup', children)];

  // Feishu/Lark, Notion and Confluence chrome wrappers are transparent.
  void hasChromeAttr;
  return applyStyleWrappers(children, flags);
}

function childrenInlines(el: HtmlElement, preserveWhitespace: boolean): PasteInlineNode[] {
  const builder = new InlineBuilder(preserveWhitespace);
  for (const child of childNodesOf(el)) {
    if (isTextNode(child)) {
      builder.pushText(textOf(child));
      continue;
    }
    if (!isElement(child)) continue;
    const childTag = tagOf(child);
    if (shouldDropElement(child)) continue;
    if (isBlockTag(childTag)) {
      // Block content nested inside an inline run: keep its text so nothing is lost.
      builder.pushText(collectText(child));
      continue;
    }
    builder.pushAll(inlinesFromElement(child, preserveWhitespace));
  }
  return builder.result();
}

/* -------------------------------------------------------------------------- */
/* Block conversion                                                           */
/* -------------------------------------------------------------------------- */

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

function isBlockTag(tag: string): boolean {
  return !prefixOf(tag) && BLOCK_TAGS.has(tag);
}

interface NormalizeResult {
  blocks: PasteBlockNode[];
  trailingInlines: PasteInlineNode[];
}

function withTrailingParagraph(result: NormalizeResult): PasteBlockNode[] {
  return [...result.blocks, ...paragraphOrImage(result.trailingInlines)];
}

function normalizeNodes(
  nodes: readonly HtmlChildNode[],
  preserveWhitespace = false,
): NormalizeResult {
  const blocks: PasteBlockNode[] = [];
  const builder = new InlineBuilder(preserveWhitespace);

  const flush = (): void => {
    blocks.push(...paragraphOrImage(builder.result()));
    builder.reset();
  };

  let index = 0;
  while (index < nodes.length) {
    const node = nodes[index];
    index += 1;
    if (!node) continue;

    if (isTextNode(node)) {
      builder.pushText(textOf(node));
      continue;
    }
    if (!isElement(node)) continue;

    const tag = tagOf(node);
    if (shouldDropElement(node)) continue;

    // Google Docs wraps the whole copied range in `<b id="docs-internal-guid-…">`; it must be
    // unwrapped at block level so its `<p>` children stay separate blocks and the wrapper never
    // bolds the entire document.
    if (isGoogleDocsWrapper(node)) {
      flush();
      blocks.push(...withTrailingParagraph(normalizeNodes(childNodesOf(node), preserveWhitespace)));
      continue;
    }

    // Word fake lists: gather the whole consecutive run before emitting anything.
    if (wordListInfo(node)) {
      const flat: WordListFlatItem[] = [];
      let cursor = index - 1;
      while (cursor < nodes.length) {
        const candidate = nodes[cursor];
        if (!candidate) {
          cursor += 1;
          continue;
        }
        if (isTextNode(candidate)) {
          if (textOf(candidate).trim().length > 0) break;
          cursor += 1;
          continue;
        }
        if (!isElement(candidate)) {
          cursor += 1;
          continue;
        }
        const info = wordListInfo(candidate);
        if (!info) break;
        const { marker, inlines } = wordListItemContent(candidate);
        flat.push({
          level: info.level,
          listId: info.listId,
          ordered: ORDERED_MARKER.test(marker),
          inlines,
          blocks: [],
        });
        cursor += 1;
      }
      index = cursor;
      flush();
      blocks.push(...wordListsFromFlat(flat));
      continue;
    }

    if (!isBlockTag(tag)) {
      builder.pushAll(inlinesFromElement(node, preserveWhitespace));
      continue;
    }

    flush();
    blocks.push(...blocksFromElement(node));
  }

  return { blocks, trailingInlines: builder.result() };
}

function blocksFromElement(el: HtmlElement): PasteBlockNode[] {
  const local = localNameOf(tagOf(el));

  if (isGoogleDocsWrapper(el)) {
    return withTrailingParagraph(normalizeNodes(childNodesOf(el)));
  }

  if (/^h[1-6]$/.test(local)) {
    const inlines = childrenInlines(el, false);
    if (!hasInlineContent(inlines)) return [];
    return [{ type: 'heading', level: Number(local.slice(1)), inlines }];
  }

  if (local === 'pre') {
    const codeEl = childNodesOf(el).find(
      (child): child is HtmlElement => isElement(child) && tagOf(child) === 'code',
    );
    const language = detectCodeLanguage(el) ?? (codeEl ? detectCodeLanguage(codeEl) : undefined);
    const raw = codeEl ? collectText(codeEl) : collectText(el);
    const text = raw.replace(/^\n+/, '').replace(/\n+$/, '');
    if (!text.trim()) return [];
    const block: PasteBlockNode = { type: 'codeblock', text };
    if (language) (block as { language?: string }).language = language;
    return [block];
  }

  if (local === 'ul' || local === 'ol') {
    const block = listFromElement(el, local === 'ol');
    return block ? [block] : [];
  }

  if (local === 'table') {
    const table = tableFromElement(el);
    return table ? [{ type: 'table', table }] : [];
  }

  const blocks = withTrailingParagraph(normalizeNodes(childNodesOf(el)));
  if (blocks.length === 0) return [];

  // A child that already resolved to a `<note>` (e.g. `<p><b>Warning</b> …</p>` inside a
  // `.callout` wrapper) must not be wrapped a second time with a weaker hint.
  if (blocks.some((block) => block.type === 'note')) return blocks;

  if (local === 'blockquote' || local === 'aside' || local === 'p') {
    const noteType = detectNoteType(el, blocks);
    if (noteType) return [{ type: 'note', noteType, blocks }];
    return blocks;
  }

  // Generic container (`div`, `section`, Feishu/Notion/Confluence wrappers …).
  const noteType = detectNoteType(el, blocks);
  if (noteType) return [{ type: 'note', noteType, blocks }];
  return blocks;
}

function detectCodeLanguage(el: HtmlElement): string | undefined {
  const className = attr(el, 'class') ?? '';
  const fromClass =
    /(?:^|\s)language-([\w+#.-]+)/i.exec(className) ??
    /(?:^|\s)lang-([\w+#.-]+)/i.exec(className) ??
    /(?:^|\s)brush:\s*([\w+#.-]+)/i.exec(className);
  if (fromClass?.[1]) return fromClass[1].toLowerCase();
  const dataLanguage = attr(el, 'data-language') ?? attr(el, 'data-lang') ?? attr(el, 'lang');
  if (dataLanguage && /^[\w+#.-]+$/.test(dataLanguage.trim())) {
    return dataLanguage.trim().toLowerCase();
  }
  return undefined;
}

function listFromElement(el: HtmlElement, ordered: boolean): PasteBlockNode | null {
  const items: PasteListItem[] = [];
  for (const child of childNodesOf(el)) {
    if (!isElement(child) || tagOf(child) !== 'li') continue;
    const blocks = withTrailingParagraph(normalizeNodes(childNodesOf(child)));
    if (blocks.length === 0) continue;
    const first = blocks[0];
    if (first && first.type === 'paragraph') {
      items.push({ inlines: first.inlines, blocks: blocks.slice(1) });
      continue;
    }
    items.push({ inlines: [], blocks });
  }
  if (items.length === 0) return null;
  return { type: 'list', ordered, items };
}

function parseSpan(el: HtmlElement, name: string): number {
  const raw = attr(el, name);
  if (!raw) return 1;
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value < 1) return 1;
  return Math.floor(value);
}

function cellFromElement(el: HtmlElement, isHeader: boolean): PasteTableCell {
  const inner = normalizeNodes(childNodesOf(el));
  let inlines: PasteInlineNode[] = inner.trailingInlines;
  let blocks: PasteBlockNode[] = inner.blocks;

  const hasTrailing = hasInlineContent(inlines);
  if (blocks.length === 0) {
    // Inline-only cell: nothing to do.
  } else if (blocks.length === 1 && blocks[0]?.type === 'paragraph' && !hasTrailing) {
    inlines = blocks[0].inlines;
    blocks = [];
  } else if (hasTrailing) {
    blocks = [...blocks, ...paragraphOrImage(inlines)];
    inlines = [];
  } else {
    inlines = [];
  }

  return {
    inlines,
    blocks,
    colspan: parseSpan(el, 'colspan'),
    rowspan: parseSpan(el, 'rowspan'),
    isHeader,
  };
}

function rowFromTr(tr: HtmlElement): PasteTableRow | null {
  const cells: PasteTableCell[] = [];
  for (const cellNode of childNodesOf(tr)) {
    if (!isElement(cellNode)) continue;
    const cellTag = tagOf(cellNode);
    if (cellTag !== 'td' && cellTag !== 'th') continue;
    cells.push(cellFromElement(cellNode, cellTag === 'th'));
  }
  return cells.length > 0 ? { cells } : null;
}

function rowsFromNodes(nodes: readonly HtmlChildNode[]): PasteTableRow[] {
  const rows: PasteTableRow[] = [];
  for (const node of nodes) {
    if (!isElement(node)) continue;
    const tag = tagOf(node);
    if (shouldDropElement(node)) continue;
    if (tag === 'tr') {
      const row = rowFromTr(node);
      if (row) rows.push(row);
      continue;
    }
    if (tag === 'table') continue; // nested table: ignore
    // Feishu/Confluence sometimes wrap rows in extra divs.
    rows.push(...rowsFromNodes(childNodesOf(node)));
  }
  return rows;
}

function tableFromElement(el: HtmlElement): PasteTableData | null {
  const headRows: PasteTableRow[] = [];
  const bodyRows: PasteTableRow[] = [];
  let sawSection = false;

  for (const child of childNodesOf(el)) {
    if (!isElement(child)) continue;
    const tag = tagOf(child);
    if (shouldDropElement(child)) continue;
    if (tag === 'thead') {
      sawSection = true;
      headRows.push(...rowsFromNodes(childNodesOf(child)));
      continue;
    }
    if (tag === 'tbody' || tag === 'tfoot') {
      sawSection = true;
      bodyRows.push(...rowsFromNodes(childNodesOf(child)));
      continue;
    }
    if (tag === 'tr' || tag === 'table') continue;
    // Rows wrapped in an extra container without thead/tbody.
    const rows = rowsFromNodes(childNodesOf(child));
    if (rows.length > 0) bodyRows.push(...rows);
  }

  if (!sawSection && bodyRows.length > 0) {
    const first = bodyRows[0];
    if (first && first.cells.every((cell) => cell.isHeader)) {
      headRows.push(first);
      bodyRows.shift();
    }
  }

  if (headRows.length === 0 && bodyRows.length === 0) return null;
  return { headRows, bodyRows };
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Normalize clipboard HTML into the shared intermediate representation.
 * Returns `[]` when the payload carries no convertible content.
 */
export function normalizeClipboardHtml(html: string): PasteBlockNode[] {
  if (!html || !html.trim()) return [];
  let fragment: DefaultTreeAdapterTypes.DocumentFragment;
  try {
    fragment = parseFragment(html);
  } catch {
    return [];
  }
  return withTrailingParagraph(normalizeNodes(fragment.childNodes ?? []));
}
