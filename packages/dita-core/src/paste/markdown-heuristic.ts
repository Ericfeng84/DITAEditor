/**
 * Phase 25 Stage 2 — Markdown detection + parsing for `text/plain` clipboard payloads.
 *
 * Decision Q6: a plain-text paste only becomes structural when it shows *block-level* Markdown
 * features. Ordinary prose (single line or many lines) must keep flowing through the standard
 * plain-text paste path so Track Changes and typing habits are never disturbed.
 */

import { hasInlineContent, trimInlines } from './html-normalizer.js';
import type {
  PasteBlockNode,
  PasteInlineNode,
  PasteListItem,
  PasteTableCell,
  PasteTableData,
  PasteTableRow,
} from './types.js';

/* -------------------------------------------------------------------------- */
/* Heuristics                                                                 */
/* -------------------------------------------------------------------------- */

const FENCE_START = /^\s{0,3}(`{3,}|~{3,})/;
const ATX_HEADING = /^\s{0,3}#{1,6}\s+\S/;
const BLOCKQUOTE = /^\s{0,3}>\s/;
const IMAGE_ONLY = /^\s*!\[[^\]]*\]\([^)]+\)\s*$/;
const LIST_ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])[ \t]+(.*)$/;

function normalizeLines(plainText: string): string[] {
  return plainText.replace(/\r\n?/g, '\n').split('\n');
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-') || !trimmed.includes('|')) return false;
  return /^[\s|:-]+$/.test(trimmed);
}

function hasGfmTable(lines: readonly string[]): boolean {
  for (let i = 0; i < lines.length - 1; i += 1) {
    const header = lines[i];
    const separator = lines[i + 1];
    if (!header || !separator) continue;
    if (!header.includes('|')) continue;
    if (!header.trim()) continue;
    if (isTableSeparator(separator)) return true;
  }
  return false;
}

function hasConsecutiveListItems(lines: readonly string[]): boolean {
  let run = 0;
  for (const line of lines) {
    if (LIST_ITEM.test(line)) {
      run += 1;
      if (run >= 2) return true;
      continue;
    }
    run = 0;
  }
  return false;
}

/**
 * Conservative block-level Markdown detector.
 *
 * Positive signals only: fenced code block, ATX heading (multi-line documents only), two or more
 * consecutive list items, a GFM table with a separator row, a blockquote, or a standalone image.
 * Plain prose — one line or many — returns `false`.
 */
export function looksLikeMarkdown(plainText: string): boolean {
  if (!plainText || !plainText.trim()) return false;
  const lines = normalizeLines(plainText);

  for (const line of lines) {
    if (FENCE_START.test(line)) return true;
    if (BLOCKQUOTE.test(line)) return true;
    if (IMAGE_ONLY.test(line)) return true;
  }

  // A lone `# Title` is ambiguous; require real document structure before converting.
  if (lines.length > 1 && lines.some((line) => ATX_HEADING.test(line))) return true;
  if (hasConsecutiveListItems(lines)) return true;
  if (hasGfmTable(lines)) return true;

  return false;
}

/* -------------------------------------------------------------------------- */
/* Inline parsing                                                             */
/* -------------------------------------------------------------------------- */

interface LinkMatch {
  label: string;
  dest: string;
  end: number;
}

function matchLink(text: string, start: number): LinkMatch | null {
  if (text[start] !== '[') return null;
  let depth = 0;
  let i = start;
  let labelEnd = -1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        labelEnd = i;
        break;
      }
    }
    i += 1;
  }
  if (labelEnd < 0 || text[labelEnd + 1] !== '(') return null;

  let paren = 0;
  let j = labelEnd + 1;
  let destEnd = -1;
  while (j < text.length) {
    const ch = text[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') {
      paren -= 1;
      if (paren === 0) {
        destEnd = j;
        break;
      }
    }
    j += 1;
  }
  if (destEnd < 0) return null;

  const rawDest = text.slice(labelEnd + 2, destEnd);
  const dest = (rawDest.split(/\s+/)[0] ?? '').replace(/^<|>$/g, '');
  return { label: text.slice(start + 1, labelEnd), dest, end: destEnd + 1 };
}

function countRun(text: string, index: number, ch: string): number {
  let n = 0;
  while (text[index + n] === ch) n += 1;
  return n;
}

function findClosingSingle(text: string, from: number, ch: string): number {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] !== ch) continue;
    const prev = text[i - 1];
    if (prev === undefined || /\s/.test(prev)) continue;
    return i;
  }
  return -1;
}

function textNode(text: string): PasteInlineNode {
  return { kind: 'text', text };
}

/** Parse Markdown inline runs (bold / italic / code / links / images) into the shared IR. */
export function parseMarkdownInlines(text: string): PasteInlineNode[] {
  const out: PasteInlineNode[] = [];
  let buf = '';
  let i = 0;

  const flush = (): void => {
    if (buf) {
      out.push(textNode(buf));
      buf = '';
    }
  };

  while (i < text.length) {
    const ch = text[i] ?? '';

    if (ch === '\\' && i + 1 < text.length) {
      buf += text[i + 1] ?? '';
      i += 2;
      continue;
    }

    if (ch === '`') {
      const ticks = countRun(text, i, '`');
      const fence = '`'.repeat(ticks);
      const end = text.indexOf(fence, i + ticks);
      if (end > i + ticks - 1) {
        flush();
        out.push({ kind: 'code', children: [textNode(text.slice(i + ticks, end))] });
        i = end + ticks;
        continue;
      }
    }

    if (ch === '!' && text[i + 1] === '[') {
      const match = matchLink(text, i + 1);
      if (match) {
        flush();
        const image: PasteInlineNode = { kind: 'image', src: match.dest };
        if (match.label) image.alt = match.label;
        out.push(image);
        i = match.end;
        continue;
      }
    }

    if (ch === '[') {
      const match = matchLink(text, i);
      if (match) {
        flush();
        const children = parseMarkdownInlines(match.label);
        out.push({
          kind: 'link',
          href: match.dest,
          children: children.length > 0 ? children : [textNode(match.dest)],
        });
        i = match.end;
        continue;
      }
    }

    if (ch === '<') {
      const autolink = /^<(https?:\/\/[^\s>]+|mailto:[^\s>]+)>/.exec(text.slice(i));
      if (autolink?.[1]) {
        flush();
        out.push({ kind: 'link', href: autolink[1], children: [textNode(autolink[1])] });
        i += autolink[0].length;
        continue;
      }
    }

    if (ch === '*' || ch === '_') {
      const prev = text[i - 1];
      const wordBoundaryOk = ch === '*' || prev === undefined || !/[\w]/.test(prev);
      if (wordBoundaryOk) {
        const run = countRun(text, i, ch);
        if (run >= 2) {
          const closer = ch.repeat(2);
          const end = text.indexOf(closer, i + 2);
          if (end > i + 2) {
            flush();
            out.push({ kind: 'bold', children: parseMarkdownInlines(text.slice(i + 2, end)) });
            i = end + 2;
            continue;
          }
        }
        const end = findClosingSingle(text, i + 1, ch);
        if (end > i + 1) {
          flush();
          out.push({ kind: 'italic', children: parseMarkdownInlines(text.slice(i + 1, end)) });
          i = end + 1;
          continue;
        }
      }
    }

    if (ch === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2);
      if (end > i + 2) {
        flush();
        out.push(...parseMarkdownInlines(text.slice(i + 2, end)));
        i = end + 2;
        continue;
      }
    }

    buf += ch;
    i += 1;
  }

  flush();
  return trimInlines(out);
}

/* -------------------------------------------------------------------------- */
/* Block parsing                                                              */
/* -------------------------------------------------------------------------- */

const NOTE_LABEL_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:danger|致命|危险)/i, 'danger'],
  [/^(?:warning|warn|警告)/i, 'warning'],
  [/^(?:caution|小心)/i, 'caution'],
  [/^(?:attention|注意)/i, 'attention'],
  [/^(?:important|重要)/i, 'important'],
  [/^(?:restriction|限制)/i, 'restriction'],
  [/^(?:notice|提示信息)/i, 'notice'],
  [/^(?:tip|fastpath|提示|技巧)/i, 'tip'],
  [/^(?:trouble|故障)/i, 'trouble'],
  [/^(?:note|info|information|说明|备注)/i, 'note'],
];

function noteTypeFromLabel(label: string): string | undefined {
  const cleaned = label.replace(/[:：\s]+$/, '');
  if (!cleaned || cleaned.length > 24) return undefined;
  for (const [pattern, type] of NOTE_LABEL_PATTERNS) {
    if (pattern.test(cleaned)) return type;
  }
  return undefined;
}

function leadingBoldLabel(nodes: readonly PasteInlineNode[]): string | undefined {
  const first = nodes[0];
  if (!first || (first.kind !== 'bold' && first.kind !== 'italic')) return undefined;
  let text = '';
  for (const child of first.children ?? []) {
    if (child.kind === 'text') text += child.text ?? '';
  }
  return text || undefined;
}

function matchList(line: string): { indent: number; ordered: boolean; content: string } | null {
  const match = LIST_ITEM.exec(line);
  if (!match) return null;
  const indent = (match[1] ?? '').replace(/\t/g, '  ').length;
  return {
    indent,
    ordered: match[3] !== undefined,
    content: match[4] ?? '',
  };
}

function indentOf(line: string): number {
  const match = /^\s*/.exec(line);
  return (match?.[0] ?? '').replace(/\t/g, '  ').length;
}

function isBlank(line: string | undefined): boolean {
  return line === undefined || line.trim() === '';
}

function parseListAt(
  lines: readonly string[],
  start: number,
  indent: number,
): { block: PasteBlockNode; next: number } {
  const head = matchList(lines[start] ?? '');
  const ordered = head?.ordered ?? false;
  const items: PasteListItem[] = [];
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined) break;

    if (isBlank(line)) {
      let j = i;
      while (j < lines.length && isBlank(lines[j])) j += 1;
      const next = lines[j];
      const nextMatch = next === undefined ? null : matchList(next);
      if (nextMatch && nextMatch.indent >= indent) {
        i = j;
        continue;
      }
      break;
    }

    const match = matchList(line);
    if (!match) {
      const parent = items[items.length - 1];
      if (parent && indentOf(line) > indent) {
        // Lazy continuation of the previous item.
        const inlines = parseMarkdownInlines(line.trim());
        parent.blocks.push({ type: 'paragraph', inlines });
        i += 1;
        continue;
      }
      break;
    }

    if (match.indent < indent) break;
    if (match.indent > indent) {
      const nested = parseListAt(lines, i, match.indent);
      const parent = items[items.length - 1];
      if (parent) parent.blocks.push(nested.block);
      else items.push({ inlines: [], blocks: [nested.block] });
      i = nested.next;
      continue;
    }
    if (match.ordered !== ordered) break;

    items.push({ inlines: parseMarkdownInlines(match.content), blocks: [] });
    i += 1;
  }

  return { block: { type: 'list', ordered, items }, next: i };
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      buf += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch ?? '';
  }
  cells.push(buf.trim());
  return cells;
}

function rowFromCells(cells: readonly string[], isHeader: boolean): PasteTableRow {
  return {
    cells: cells.map<PasteTableCell>((cell) => ({
      inlines: parseMarkdownInlines(cell),
      blocks: [],
      colspan: 1,
      rowspan: 1,
      isHeader,
    })),
  };
}

function parseTableAt(
  lines: readonly string[],
  start: number,
): { block: PasteBlockNode; next: number } {
  const headerLine = lines[start] ?? '';
  const headRows: PasteTableRow[] = [rowFromCells(splitRow(headerLine), true)];
  const bodyRows: PasteTableRow[] = [];
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined || !line.includes('|') || isBlank(line)) break;
    bodyRows.push(rowFromCells(splitRow(line), false));
    i += 1;
  }
  const table: PasteTableData = { headRows, bodyRows };
  return { block: { type: 'table', table }, next: i };
}

function parseBlocks(lines: readonly string[]): PasteBlockNode[] {
  const blocks: PasteBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined || isBlank(line)) {
      i += 1;
      continue;
    }

    const fence = FENCE_START.exec(line);
    if (fence?.[1]) {
      const marker = fence[1];
      const language = line.slice(line.indexOf(marker) + marker.length).trim();
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const current = lines[i];
        if (current === undefined) break;
        if (current.trim().startsWith(marker)) {
          i += 1;
          break;
        }
        body.push(current);
        i += 1;
      }
      const block: PasteBlockNode = { type: 'codeblock', text: body.join('\n') };
      if (language && /^[\w+#.-]+$/.test(language)) {
        (block as { language?: string }).language = language.toLowerCase();
      }
      if (block.type === 'codeblock' && block.text.trim()) blocks.push(block);
      continue;
    }

    if (ATX_HEADING.test(line)) {
      const match = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
      if (match) {
        const inlines = parseMarkdownInlines((match[2] ?? '').replace(/\s+#+\s*$/, '').trim());
        if (hasInlineContent(inlines)) {
          blocks.push({ type: 'heading', level: match[1]?.length ?? 1, inlines });
        }
        i += 1;
        continue;
      }
    }

    if (BLOCKQUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length) {
        const current = lines[i];
        if (current === undefined || !BLOCKQUOTE.test(current)) break;
        inner.push(current.replace(/^\s{0,3}>\s?/, ''));
        i += 1;
      }
      const innerBlocks = parseBlocks(inner);
      if (innerBlocks.length > 0) {
        const first = innerBlocks[0];
        const label = first?.type === 'paragraph' ? leadingBoldLabel(first.inlines) : undefined;
        const noteType = label ? noteTypeFromLabel(label) : undefined;
        blocks.push(noteType ? { type: 'note', noteType, blocks: innerBlocks } : { type: 'blockquote', blocks: innerBlocks });
      }
      continue;
    }

    if (IMAGE_ONLY.test(line)) {
      const inlines = parseMarkdownInlines(line.trim());
      const image = inlines.find((node) => node.kind === 'image');
      if (image) {
        const block: PasteBlockNode = { type: 'image', src: image.src ?? '' };
        if (image.alt !== undefined) (block as { alt?: string }).alt = image.alt;
        blocks.push(block);
        i += 1;
        continue;
      }
    }

    if (matchList(line)) {
      const parsed = parseListAt(lines, i, matchList(line)?.indent ?? 0);
      if ((parsed.block as { items: PasteListItem[] }).items.length > 0) blocks.push(parsed.block);
      i = Math.max(parsed.next, i + 1);
      continue;
    }

    const nextLine = lines[i + 1];
    if (line.includes('|') && nextLine !== undefined && isTableSeparator(nextLine)) {
      const parsed = parseTableAt(lines, i);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    // Paragraph: consume until a blank line or a block-level construct.
    const paragraph: string[] = [];
    while (i < lines.length) {
      const current = lines[i];
      if (current === undefined || isBlank(current)) break;
      if (paragraph.length > 0) {
        if (FENCE_START.test(current)) break;
        if (ATX_HEADING.test(current)) break;
        if (BLOCKQUOTE.test(current)) break;
        if (matchList(current)) break;
        const after = lines[i + 1];
        if (current.includes('|') && after !== undefined && isTableSeparator(after)) break;
      }
      paragraph.push(current.trim());
      i += 1;
    }
    const inlines = parseMarkdownInlines(paragraph.join(' '));
    if (hasInlineContent(inlines)) blocks.push({ type: 'paragraph', inlines });
  }

  return blocks;
}

/**
 * Parse a `text/plain` payload as Markdown into the shared intermediate representation.
 * Soft line breaks inside a paragraph collapse to a single space (CommonMark behaviour).
 */
export function parseMarkdownToPasteBlocks(plainText: string): PasteBlockNode[] {
  if (!plainText || !plainText.trim()) return [];
  return parseBlocks(normalizeLines(plainText));
}
