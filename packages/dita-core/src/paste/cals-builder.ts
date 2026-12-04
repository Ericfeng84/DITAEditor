/**
 * Phase 25 Stage 2 — OASIS CALS table builder (isomorphic, pure).
 *
 * Converts the normalized `PasteTableData` (HTML / Markdown tables with `colspan` + `rowspan`
 * + optional `thead`) into a valid CALS `<table><tgroup cols="N">…</tgroup></table>` using a
 * deterministic occupancy grid. The emitted XML is designed to parse back through
 * `parseCalsTgroup()` with identical spans and zero grid overlap.
 *
 * No XML parsing happens here: the caller supplies an already-escaped entry renderer.
 */

import type { PasteTableCell, PasteTableData, PasteTableRow } from './types.js';

/** One placed cell in the occupancy grid. */
export interface CalsGridCell {
  cell: PasteTableCell;
  /** 0-based first column occupied by the cell. */
  startCol: number;
  /** 0-based row index inside its own section (`thead` or `tbody`). */
  startRow: number;
  colspan: number;
  rowspan: number;
}

export interface CalsGridSection {
  rows: CalsGridCell[][];
  cols: number;
}

export interface CalsGrid {
  cols: number;
  head: CalsGridSection;
  body: CalsGridSection;
}

interface Occupancy {
  isOccupied(row: number, col: number): boolean;
  mark(row: number, col: number): void;
}

function createOccupancy(): Occupancy {
  const map = new Map<number, Set<number>>();
  return {
    isOccupied(row, col) {
      return map.get(row)?.has(col) ?? false;
    },
    mark(row, col) {
      let set = map.get(row);
      if (!set) {
        set = new Set<number>();
        map.set(row, set);
      }
      set.add(col);
    },
  };
}

function layoutSection(rows: readonly PasteTableRow[]): CalsGridSection {
  const occupancy = createOccupancy();
  const out: CalsGridCell[][] = [];
  let cols = 0;

  rows.forEach((row, rowIndex) => {
    const cells: CalsGridCell[] = [];
    let cursor = 0;
    for (const cell of row.cells) {
      while (occupancy.isOccupied(rowIndex, cursor)) cursor += 1;
      const colspan = Math.max(1, Math.floor(cell.colspan) || 1);
      // A rowspan can never spill past the end of its own section (thead/tbody are separate
      // CALS sections and `parseCalsTgroup()` tracks occupancy per section).
      const maxRowspan = Math.max(1, rows.length - rowIndex);
      const rowspan = Math.max(1, Math.min(Math.floor(cell.rowspan) || 1, maxRowspan));
      const startCol = cursor;

      for (let dr = 0; dr < rowspan; dr += 1) {
        for (let dc = 0; dc < colspan; dc += 1) {
          occupancy.mark(rowIndex + dr, startCol + dc);
        }
      }

      cells.push({ cell, startCol, startRow: rowIndex, colspan, rowspan });
      cursor = startCol + colspan;
      cols = Math.max(cols, cursor);
    }
    out.push(cells);
  });

  return { rows: out, cols };
}

/**
 * Compute the full occupancy grid for a pasted table. Exposed so tests can assert the exact
 * placement without going through XML.
 */
export function computeCalsGrid(table: PasteTableData): CalsGrid {
  const head = layoutSection(table.headRows);
  const body = layoutSection(table.bodyRows);
  return { cols: Math.max(1, head.cols, body.cols), head, body };
}

function colName(index: number): string {
  return `c${index + 1}`;
}

function entryAttrs(placed: CalsGridCell): string {
  let attrs = '';
  if (placed.colspan > 1) {
    attrs += ` namest="${colName(placed.startCol)}" nameend="${colName(
      placed.startCol + placed.colspan - 1,
    )}"`;
  }
  if (placed.rowspan > 1) {
    attrs += ` morerows="${placed.rowspan - 1}"`;
  }
  return attrs;
}

function renderSection(section: CalsGridSection, tag: 'thead' | 'tbody', renderEntry: CalsEntryRenderer): string {
  if (section.rows.length === 0) return '';
  const rows = section.rows
    .map((cells) => {
      const entries = cells
        .map((placed) => `<entry${entryAttrs(placed)}>${renderEntry(placed.cell)}</entry>`)
        .join('');
      return `<row>${entries}</row>`;
    })
    .join('');
  return `<${tag}>${rows}</${tag}>`;
}

/** Renders the already-escaped inner XML of one `<entry>`. */
export type CalsEntryRenderer = (cell: PasteTableCell) => string;

/**
 * Build a complete, well-formed CALS `<table>` element.
 *
 * Output is deliberately whitespace-free between structural elements so no stray text nodes
 * leak into the ProseMirror conversion, and so a single undo restores the pre-paste state.
 */
export function buildCalsTableXml(table: PasteTableData, renderEntry: CalsEntryRenderer): string {
  const grid = computeCalsGrid(table);
  const colspecs: string[] = [];
  for (let i = 0; i < grid.cols; i += 1) {
    colspecs.push(`<colspec colnum="${i + 1}" colname="${colName(i)}"/>`);
  }
  const thead = renderSection(grid.head, 'thead', renderEntry);
  const tbody = renderSection(grid.body, 'tbody', renderEntry);
  return `<table><tgroup cols="${grid.cols}">${colspecs.join('')}${thead}${tbody}</tgroup></table>`;
}
