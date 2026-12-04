import type * as slimdom from 'slimdom';
import { DITA_MAP_ROOT_TAGS } from '../model/dita-elements.js';
import { setOptionalElementAttr } from '../xml/attrs.js';
import { parseXml } from '../xml/parser.js';
import { serializeXml } from '../xml/serializer.js';
import type { ParsedXmlDocument } from '../xml/types.js';

/**
 * Phase 25 Stage 4 — lossless `<reltable>` matrix kernel.
 *
 * The relationship-table editor in `@dita/web` is a pure function of these readers / mutators:
 * every mutation re-parses the map, changes **only** the addressed `<reltable>` / `<relcolspec>` /
 * `<relrow>` / `<relcell>` / `<topicref>` node and re-serializes through `serializeXml()`. XML
 * declaration, `<!DOCTYPE>`, comments, PIs, unknown attributes, the map tree and every other table
 * survive byte-for-byte, so a visual edit produces a minimal Git diff (AGENTS.md §4.1).
 *
 * Both `<map>` and `<bookmap>` are supported; `<reltable>` is the trailing OASIS slot in both, so
 * newly created tables are appended at the end of the root element.
 *
 * Isomorphic: only `slimdom` node APIs and `node.nodeType` constants are used (AGENTS.md §4.5).
 */

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export type ReltableLinking = 'normal' | 'sourceonly' | 'targetonly' | 'none';

export interface ReltableColumnSpec {
  type?: string;
  linking?: ReltableLinking;
  navtitle?: string;
}

export interface ReltableEntry {
  href?: string;
  keyref?: string;
  navtitle?: string;
  type?: string;
  linking?: ReltableLinking;
  scope?: string;
  format?: string;
}

export interface ReltableCell {
  colIndex: number;
  entries: ReltableEntry[];
}

export interface ReltableRow {
  rowIndex: number;
  cells: ReltableCell[];
}

export interface ParsedReltable {
  /** 0-based index among the root's `<reltable>` element children. */
  tableIndex: number;
  /** `<reltable>/<title>` text, when present. */
  title?: string;
  /** Whether the table declares a `<relheader>` (column specs are synthesized when it does not). */
  hasRelheader: boolean;
  columns: ReltableColumnSpec[];
  rows: ReltableRow[];
}

export interface ReltableCellEntryPatch {
  href?: string | null;
  keyref?: string | null;
  navtitle?: string | null;
  type?: string | null;
  linking?: ReltableLinking | null;
  scope?: string | null;
  format?: string | null;
}

export interface ReltableColumnPatch {
  type?: string | null;
  linking?: ReltableLinking | null;
  navtitle?: string | null;
}

export interface CreateReltableOptions {
  title?: string;
  preset?: 'classic-3col' | 'blank';
  columns?: ReltableColumnPatch[];
}

/** OASIS DITA 1.3 child order of `<reltable>`: `title?, topicmeta?, relheader?, relrow*`. */
const RELTABLE_SLOT_ORDER: readonly string[] = ['title', 'topicmeta', 'relheader', 'relrow'];

/** Attribute write order for a freshly created cell `<topicref>` (diff-stable). */
const ENTRY_ATTR_ORDER: readonly (keyof ReltableEntry)[] = [
  'href',
  'keyref',
  'navtitle',
  'type',
  'linking',
  'scope',
  'format',
];

const COLUMN_ATTR_ORDER: readonly (keyof ReltableColumnSpec)[] = ['type', 'linking', 'navtitle'];

interface ReltableContext {
  parsed: ParsedXmlDocument;
  doc: slimdom.Document;
  root: slimdom.Element;
  tables: slimdom.Element[];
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

function directChildrenByTag(el: slimdom.Element, tagName: string): slimdom.Element[] {
  return elementChildren(el).filter((child) => child.tagName === tagName);
}

function attrValue(el: slimdom.Element, name: string): string | undefined {
  const raw = el.getAttribute(name)?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

function readLinking(el: slimdom.Element): ReltableLinking | undefined {
  const raw = attrValue(el, 'linking');
  if (raw === 'normal' || raw === 'sourceonly' || raw === 'targetonly' || raw === 'none') return raw;
  return undefined;
}

function withMapRoot(xml: string): ReltableContext | null {
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root || !DITA_MAP_ROOT_TAGS.has(root.tagName)) return null;
  return {
    parsed,
    doc: parsed.document,
    root,
    tables: directChildrenByTag(root, 'reltable'),
  };
}

function parseColumnSpec(el: slimdom.Element): ReltableColumnSpec {
  const type = attrValue(el, 'type');
  const linking = readLinking(el);
  const navtitle = attrValue(el, 'navtitle');
  return {
    ...(type ? { type } : {}),
    ...(linking ? { linking } : {}),
    ...(navtitle ? { navtitle } : {}),
  };
}

function parseEntry(el: slimdom.Element): ReltableEntry {
  const href = attrValue(el, 'href');
  const keyref = attrValue(el, 'keyref');
  const navtitle = attrValue(el, 'navtitle');
  const type = attrValue(el, 'type');
  const linking = readLinking(el);
  const scope = attrValue(el, 'scope');
  const format = attrValue(el, 'format');
  return {
    ...(href ? { href } : {}),
    ...(keyref ? { keyref } : {}),
    ...(navtitle ? { navtitle } : {}),
    ...(type ? { type } : {}),
    ...(linking ? { linking } : {}),
    ...(scope ? { scope } : {}),
    ...(format ? { format } : {}),
  };
}

/**
 * Read every `<reltable>` of a `<map>` / `<bookmap>`.
 *
 * A table without `<relheader>` still exposes synthesized (blank) columns so the matrix grid can
 * render its cells; `hasRelheader` tells the UI that the column specs are not materialized yet.
 */
export function parseMapReltables(xml: string): ParsedReltable[] {
  const ctx = withMapRoot(xml);
  if (!ctx) return [];

  return ctx.tables.map((table, tableIndex) => {
    const titleEl = findDirectChild(table, 'title');
    const title = titleEl?.textContent?.trim();
    const relheader = findDirectChild(table, 'relheader');
    const relrows = directChildrenByTag(table, 'relrow');

    const rows: ReltableRow[] = relrows.map((relrow, rowIndex) => ({
      rowIndex,
      cells: directChildrenByTag(relrow, 'relcell').map((relcell, colIndex) => ({
        colIndex,
        entries: directChildrenByTag(relcell, 'topicref').map(parseEntry),
      })),
    }));

    let columns: ReltableColumnSpec[];
    if (relheader) {
      columns = directChildrenByTag(relheader, 'relcolspec').map(parseColumnSpec);
    } else {
      const maxCells = rows.reduce((max, row) => Math.max(max, row.cells.length), 0);
      columns = Array.from({ length: maxCells }, () => ({}));
    }

    return {
      tableIndex,
      ...(title ? { title } : {}),
      hasRelheader: relheader !== null,
      columns,
      rows,
    };
  });
}

/** Append a new element, keeping a trailing indentation text node last. */
function appendChildElement(
  doc: slimdom.Document,
  parent: slimdom.Element,
  tag: string,
): slimdom.Element {
  const el = doc.createElementNS(null, tag);
  const last = parent.lastChild;
  if (last && last.nodeType === TEXT_NODE && (last.nodeValue ?? '').trim().length === 0) {
    parent.insertBefore(el, last);
  } else {
    parent.appendChild(el);
  }
  return el;
}

/** Insert a new element at its OASIS slot inside `<reltable>`. */
function insertReltableChild(
  doc: slimdom.Document,
  table: slimdom.Element,
  tag: string,
): slimdom.Element {
  const el = doc.createElementNS(null, tag);
  const rank = RELTABLE_SLOT_ORDER.indexOf(tag);

  if (rank >= 0) {
    for (const child of elementChildren(table)) {
      const childRank = RELTABLE_SLOT_ORDER.indexOf(child.tagName);
      if (childRank > rank) {
        table.insertBefore(el, child);
        return el;
      }
    }
  }

  const last = table.lastChild;
  if (last && last.nodeType === TEXT_NODE && (last.nodeValue ?? '').trim().length === 0) {
    table.insertBefore(el, last);
  } else {
    table.appendChild(el);
  }
  return el;
}

function ensureReltableChild(
  doc: slimdom.Document,
  table: slimdom.Element,
  tag: string,
): slimdom.Element {
  return findDirectChild(table, tag) ?? insertReltableChild(doc, table, tag);
}

function replaceLeafText(doc: slimdom.Document, el: slimdom.Element, text: string): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  el.appendChild(doc.createTextNode(text));
}

function applyAttrPatch(
  doc: slimdom.Document,
  el: slimdom.Element,
  patch: object,
  order: readonly string[],
): void {
  const record = patch as Record<string, unknown>;
  for (const name of order) {
    if (!(name in record)) continue;
    const value = record[name];
    setOptionalElementAttr(doc, el, name, value === undefined || value === null ? null : String(value));
  }
}

function createRelcolspec(
  doc: slimdom.Document,
  relheader: slimdom.Element,
  spec: ReltableColumnPatch | undefined,
): slimdom.Element {
  const el = appendChildElement(doc, relheader, 'relcolspec');
  if (spec) applyAttrPatch(doc, el, spec, COLUMN_ATTR_ORDER);
  return el;
}

function appendEmptyCells(doc: slimdom.Document, relrow: slimdom.Element, count: number): void {
  for (let i = 0; i < count; i++) appendChildElement(doc, relrow, 'relcell');
}

/**
 * Create a new `<reltable>` at the trailing slot of a `<map>` / `<bookmap>`.
 *
 * - `preset: 'classic-3col'` (default) writes `<relheader>` with three `<relcolspec>` columns
 *   (`concept` / `task` / `reference`) plus one empty `<relrow>` with three `<relcell/>`.
 * - `preset: 'blank'` writes a bare `<reltable>` (plus an optional `<title>`).
 * - An explicit `columns` array wins over the preset: it materializes one `<relcolspec>` per entry
 *   and one initial `<relrow>` with a matching number of `<relcell/>`.
 */
export function createReltable(xml: string, options: CreateReltableOptions = {}): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const { doc, root } = ctx;

  const table = appendChildElement(doc, root, 'reltable');
  const title = options.title?.trim();
  if (title) {
    const titleEl = insertReltableChild(doc, table, 'title');
    replaceLeafText(doc, titleEl, title);
  }

  const explicitColumns = options.columns ?? [];
  const preset = options.preset ?? 'classic-3col';

  let columns: ReltableColumnPatch[];
  if (explicitColumns.length > 0) {
    columns = explicitColumns;
  } else if (preset === 'classic-3col') {
    columns = [{ type: 'concept' }, { type: 'task' }, { type: 'reference' }];
  } else {
    columns = [];
  }

  if (columns.length > 0) {
    const relheader = ensureReltableChild(doc, table, 'relheader');
    for (const column of columns) createRelcolspec(doc, relheader, column);

    const relrow = appendChildElement(doc, table, 'relrow');
    appendEmptyCells(doc, relrow, columns.length);
  }

  return serializeXml(ctx.parsed);
}

/** Remove one `<reltable>` (everything else in the map is untouched). */
export function deleteReltable(xml: string, tableIndex: number): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;
  ctx.root.removeChild(table);
  return serializeXml(ctx.parsed);
}

/** Set or clear `<reltable>/<title>` (a blank title removes the element). */
export function updateReltableTitle(xml: string, tableIndex: number, title: string): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const { doc } = ctx;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;

  const trimmed = title.trim();
  const existing = findDirectChild(table, 'title');
  if (!trimmed) {
    if (existing) table.removeChild(existing);
    return serializeXml(ctx.parsed);
  }

  const titleEl = existing ?? insertReltableChild(doc, table, 'title');
  replaceLeafText(doc, titleEl, trimmed);
  return serializeXml(ctx.parsed);
}

/**
 * Append one column: a `<relcolspec>` inside `<relheader>` **and** a matching `<relcell/>` in every
 * existing `<relrow>`, so the matrix can never drift out of alignment.
 */
export function addReltableColumn(
  xml: string,
  tableIndex: number,
  colSpec?: ReltableColumnPatch,
): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const { doc } = ctx;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;

  const relheader = ensureReltableChild(doc, table, 'relheader');
  createRelcolspec(doc, relheader, colSpec);

  for (const relrow of directChildrenByTag(table, 'relrow')) {
    appendChildElement(doc, relrow, 'relcell');
  }

  return serializeXml(ctx.parsed);
}

/** Patch one `<relcolspec>`; keys absent from `patch` (or blank) leave / clear that attribute. */
export function updateReltableColumn(
  xml: string,
  tableIndex: number,
  colIndex: number,
  patch: ReltableColumnPatch,
): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const { doc } = ctx;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;

  const relheader = findDirectChild(table, 'relheader');
  if (!relheader) return xml;
  const colspec = directChildrenByTag(relheader, 'relcolspec')[colIndex];
  if (!colspec) return xml;

  applyAttrPatch(doc, colspec, patch, COLUMN_ATTR_ORDER);
  return serializeXml(ctx.parsed);
}

/**
 * Delete one column: both the `<relcolspec>` and the `<relcell>` at `colIndex` of every
 * `<relrow>` are removed. A table must keep at least one column, so the call is a no-op when only
 * one column is left.
 */
export function deleteReltableColumn(xml: string, tableIndex: number, colIndex: number): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const { doc } = ctx;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;

  const relheader = findDirectChild(table, 'relheader');
  const colspecs = relheader ? directChildrenByTag(relheader, 'relcolspec') : [];
  const relrows = directChildrenByTag(table, 'relrow');
  const cellCounts = relrows.map((row) => directChildrenByTag(row, 'relcell').length);
  const maxColumns = Math.max(colspecs.length, ...cellCounts, 0);
  if (maxColumns <= 1) return xml;
  if (colIndex < 0 || colIndex >= maxColumns) return xml;

  const colspec = colspecs[colIndex];
  if (relheader && colspec) relheader.removeChild(colspec);

  for (const relrow of relrows) {
    const relcell = directChildrenByTag(relrow, 'relcell')[colIndex];
    if (relcell) relrow.removeChild(relcell);
  }

  return serializeXml(ctx.parsed);
}

/** Append one `<relrow>` with one empty `<relcell/>` per column. */
export function addReltableRow(xml: string, tableIndex: number): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const { doc } = ctx;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;

  const relheader = findDirectChild(table, 'relheader');
  const colspecCount = relheader ? directChildrenByTag(relheader, 'relcolspec').length : 0;
  const existingRows = directChildrenByTag(table, 'relrow');
  const maxCells = existingRows.reduce(
    (max, row) => Math.max(max, directChildrenByTag(row, 'relcell').length),
    0,
  );
  const cellCount = Math.max(colspecCount, maxCells, 1);

  const relrow = appendChildElement(doc, table, 'relrow');
  appendEmptyCells(doc, relrow, cellCount);
  return serializeXml(ctx.parsed);
}

/** Remove one `<relrow>` (its cells and entries go with it). */
export function deleteReltableRow(xml: string, tableIndex: number, rowIndex: number): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;
  const relrow = directChildrenByTag(table, 'relrow')[rowIndex];
  if (!relrow) return xml;
  table.removeChild(relrow);
  return serializeXml(ctx.parsed);
}

function resolveRelcell(
  table: slimdom.Element,
  rowIndex: number,
  colIndex: number,
): slimdom.Element | null {
  const relrow = directChildrenByTag(table, 'relrow')[rowIndex];
  if (!relrow) return null;
  return directChildrenByTag(relrow, 'relcell')[colIndex] ?? null;
}

/** Append one `<topicref>` entry into a cell. */
export function addReltableCellEntry(
  xml: string,
  tableIndex: number,
  rowIndex: number,
  colIndex: number,
  entry: ReltableCellEntryPatch,
): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const { doc } = ctx;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;

  const relcell = resolveRelcell(table, rowIndex, colIndex);
  if (!relcell) return xml;

  const topicref = appendChildElement(doc, relcell, 'topicref');
  applyAttrPatch(doc, topicref, entry, ENTRY_ATTR_ORDER);
  return serializeXml(ctx.parsed);
}

/** Patch one cell `<topicref>`; absent / blank keys leave or clear the attribute. */
export function updateReltableCellEntry(
  xml: string,
  tableIndex: number,
  rowIndex: number,
  colIndex: number,
  entryIndex: number,
  patch: ReltableCellEntryPatch,
): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const { doc } = ctx;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;

  const relcell = resolveRelcell(table, rowIndex, colIndex);
  if (!relcell) return xml;
  const topicref = directChildrenByTag(relcell, 'topicref')[entryIndex];
  if (!topicref) return xml;

  applyAttrPatch(doc, topicref, patch, ENTRY_ATTR_ORDER);
  return serializeXml(ctx.parsed);
}

/** Remove one cell `<topicref>`; the rest of the cell keeps its order. */
export function removeReltableCellEntry(
  xml: string,
  tableIndex: number,
  rowIndex: number,
  colIndex: number,
  entryIndex: number,
): string {
  const ctx = withMapRoot(xml);
  if (!ctx) return xml;
  const table = ctx.tables[tableIndex];
  if (!table) return xml;

  const relcell = resolveRelcell(table, rowIndex, colIndex);
  if (!relcell) return xml;
  const topicref = directChildrenByTag(relcell, 'topicref')[entryIndex];
  if (!topicref) return xml;
  relcell.removeChild(topicref);
  return serializeXml(ctx.parsed);
}
