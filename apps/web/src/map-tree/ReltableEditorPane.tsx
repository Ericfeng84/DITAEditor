import { useMemo, useState } from 'react';
import {
  addReltableCellEntry,
  addReltableColumn,
  addReltableRow,
  classifyDitaFileKind,
  computeRelativeDitaHref,
  createReltable,
  deleteReltable,
  deleteReltableColumn,
  deleteReltableRow,
  parseMapReltables,
  removeReltableCellEntry,
  resolveDitaHref,
  updateReltableCellEntry,
  updateReltableColumn,
  updateReltableTitle,
  type ParsedReltable,
  type ReltableLinking,
} from '@dita/core';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  FileText,
  Grid3x3,
  Lock,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n/index.js';

/**
 * Phase 25 Stage 4 — `<reltable>` visual matrix editor.
 *
 * Every mutation goes through the lossless `@dita/core` reltable mutators, which address cells by
 * `(tableIndex, rowIndex, colIndex)` and keep `<relcolspec>` / `<relrow>` / `<relcell>` counts
 * aligned — the pane never rewrites XML itself, so untouched map nodes, comments, PIs and the
 * DOCTYPE survive (AGENTS.md §4.1).
 */

export interface ReltableEditorPaneProps {
  mapPath: string;
  xml: string;
  /** Persists the mutated map XML (wired to the map-tree slice's `mutateMapXml`). */
  onUpdateMapXml?: (nextXml: string) => void;
  readOnly?: boolean;
  onReadOnlyEditAttempt?: () => void;
  /** Workspace-relative topic file paths offered by the cell picker. */
  topicFiles: readonly string[];
  topicTitles?: Record<string, string>;
  /** Workspace-relative path → topic type (`concept` / `task` / `reference` / …). */
  topicTypes?: Record<string, string>;
  onOpenTopic?: (path: string) => void;
}

const LINKING_OPTIONS: readonly ReltableLinking[] = [
  'normal',
  'sourceonly',
  'targetonly',
  'none',
];
const TYPE_PRESETS: readonly string[] = [
  'concept',
  'task',
  'reference',
  'troubleshooting',
  'glossentry',
  'topic',
];

interface CellPickerState {
  tableIndex: number;
  rowIndex: number;
  colIndex: number;
  query: string;
}

interface DropTarget {
  tableIndex: number;
  rowIndex: number;
  colIndex: number;
}

/** Topic-type glyph used on entry chips. */
function TopicTypeIcon({ type }: { type: string | undefined }) {
  if (type === 'task') {
    return <BookOpen className="h-3 w-3 shrink-0 text-amber-600" aria-hidden="true" />;
  }
  return <FileText className="h-3 w-3 shrink-0 text-blue-600" aria-hidden="true" />;
}

export function ReltableEditorPane({
  mapPath,
  xml,
  onUpdateMapXml,
  readOnly = false,
  onReadOnlyEditAttempt,
  topicFiles,
  topicTitles = {},
  topicTypes = {},
  onOpenTopic,
}: ReltableEditorPaneProps) {
  const { t } = useI18n();
  const [activeTable, setActiveTable] = useState(0);
  const [picker, setPicker] = useState<CellPickerState | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  // `xml` is the single source of truth: when the map buffer changes underneath us (undo, an XML
  // Source edit, a sibling pane) a stale tab index or open picker must not address a gone table.
  const [xmlAtSelection, setXmlAtSelection] = useState(xml);
  if (xmlAtSelection !== xml) {
    setXmlAtSelection(xml);
    setActiveTable(0);
    setPicker(null);
    setDropTarget(null);
  }

  const parsed = useMemo(() => {
    try {
      return { tables: parseMapReltables(xml), error: null as string | null };
    } catch (error) {
      return {
        tables: [] as ParsedReltable[],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [xml]);

  const tables = parsed.tables;
  const table = tables[Math.min(activeTable, Math.max(tables.length - 1, 0))];

  /** Every write goes through here so a not-checked-out map nudges instead of mutating. */
  const attempt = (run: () => void) => {
    if (readOnly) {
      onReadOnlyEditAttempt?.();
      return;
    }
    run();
  };

  const commit = (nextXml: string) => {
    // A host that did not supply a writer (e.g. a read-only embed) renders the matrix without
    // letting an edit silently vanish.
    if (nextXml === xml || !onUpdateMapXml) return;
    onUpdateMapXml(nextXml);
  };

  const createTable = (preset: 'classic-3col' | 'blank') =>
    attempt(() => {
      // Land on the table that is about to exist: index = current table count (tableIndex is
      // assigned in document order by the kernel, which may differ from the declaration order).
      commit(createReltable(xml, { preset }));
      setActiveTable(tables.length);
    });

  const handleDrop = (
    ev: React.DragEvent<HTMLDivElement>,
    tableIndex: number,
    rowIndex: number,
    colIndex: number,
  ) => {
    ev.preventDefault();
    setDropTarget(null);
    if (readOnly) {
      onReadOnlyEditAttempt?.();
      return;
    }
    const raw =
      ev.dataTransfer.getData('application/x-dita-map-topic') ||
      ev.dataTransfer.getData('application/x-dita-file-path');
    if (!raw) return;
    let droppedPath = raw;
    if (raw.startsWith('{')) {
      try {
        const payload = JSON.parse(raw) as { path?: unknown };
        if (typeof payload.path === 'string') droppedPath = payload.path;
      } catch {
        // A non-JSON payload is treated as a bare path below.
      }
    }
    if (classifyDitaFileKind(droppedPath) !== 'topic') return;
    commit(
      addReltableCellEntry(xml, tableIndex, rowIndex, colIndex, {
        href: computeRelativeDitaHref(mapPath, droppedPath),
      }),
    );
  };

  const pickerCandidates = useMemo(() => {
    if (!picker) return [];
    const wantedType = table?.columns[picker.colIndex]?.type;
    const query = picker.query.trim().toLowerCase();
    const rows = topicFiles
      .filter((path) => classifyDitaFileKind(path) === 'topic')
      .map((path) => ({
        path,
        title: topicTitles[path] ?? path.split('/').pop() ?? path,
        type: topicTypes[path],
      }))
      .filter(
        (row) =>
          !query ||
          row.path.toLowerCase().includes(query) ||
          row.title.toLowerCase().includes(query),
      );
    // Topics matching the column's `@type` come first — that is what the column is for.
    return rows.sort((a, b) => {
      const aMatch = wantedType && a.type === wantedType ? 0 : 1;
      const bMatch = wantedType && b.type === wantedType ? 0 : 1;
      return aMatch - bMatch || a.path.localeCompare(b.path);
    });
  }, [picker, table, topicFiles, topicTitles, topicTypes]);

  const renderEntryChip = (
    entryIndex: number,
    entry: ParsedReltable['rows'][number]['cells'][number]['entries'][number],
    tableIndex: number,
    rowIndex: number,
    colIndex: number,
  ) => {
    const resolved = entry.href ? resolveDitaHref(mapPath, entry.href) : null;
    const targetPath = resolved && !resolved.isExternal ? resolved.targetPath : '';
    const title = targetPath
      ? (topicTitles[targetPath] ?? targetPath.split('/').pop() ?? targetPath)
      : (entry.navtitle ?? entry.keyref ?? entry.href ?? t('reltable.entry.unresolved'));
    const type = entry.type ?? (targetPath ? topicTypes[targetPath] : undefined);
    return (
      <div
        key={`${tableIndex}-${rowIndex}-${colIndex}-${entryIndex}`}
        data-testid="reltable-entry"
        className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-700"
      >
        <TopicTypeIcon type={type} />
        <span className="min-w-0 flex-1 truncate" title={entry.href ?? entry.keyref ?? title}>
          {title}
        </span>
        <select
          aria-label={t('reltable.col.linking')}
          value={entry.linking ?? 'normal'}
          data-readonly={readOnly ? 'true' : 'false'}
          onChange={(ev) =>
            attempt(() =>
              commit(
                updateReltableCellEntry(xml, tableIndex, rowIndex, colIndex, entryIndex, {
                  linking: ev.target.value as ReltableLinking,
                }),
              ),
            )
          }
          className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] text-slate-600"
        >
          {LINKING_OPTIONS.map((linking) => (
            <option key={linking} value={linking}>
              {t(`reltable.linking.${linking}`)}
            </option>
          ))}
        </select>
        {targetPath && onOpenTopic ? (
          <button
            type="button"
            onClick={() => onOpenTopic(targetPath)}
            aria-label={t('reltable.cell.open')}
            title={t('reltable.cell.open')}
            className="rounded p-0.5 text-slate-500 hover:bg-blue-100 hover:text-blue-700"
          >
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() =>
            attempt(() =>
              commit(removeReltableCellEntry(xml, tableIndex, rowIndex, colIndex, entryIndex)),
            )
          }
          aria-label={t('reltable.cell.removeEntry')}
          title={t('reltable.cell.removeEntry')}
          data-testid="reltable-entry-remove"
          className="rounded p-0.5 text-slate-500 hover:bg-rose-100 hover:text-rose-600"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
    );
  };

  if (parsed.error) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800">
        <div className="flex items-center gap-2 font-semibold">
          <AlertTriangle className="h-4 w-4 text-rose-600" aria-hidden="true" />
          <span>{t('reltable.parseErrorTitle')}</span>
        </div>
        <p className="mt-1 font-mono text-[11px] text-rose-700">{parsed.error}</p>
      </div>
    );
  }

  if (tables.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center">
        <Grid3x3 className="mx-auto h-6 w-6 text-slate-400" aria-hidden="true" />
        <h3 className="mt-2 text-sm font-semibold text-slate-900">{t('reltable.empty.title')}</h3>
        <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">{t('reltable.empty.hint')}</p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => createTable('classic-3col')}
            data-testid="reltable-create-classic"
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
          >
            {t('reltable.createClassic')}
          </button>
          <button
            type="button"
            onClick={() => createTable('blank')}
            data-testid="reltable-create-blank"
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {t('reltable.createBlank')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {readOnly ? (
        <div
          data-testid="reltable-readonly-banner"
          className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
          <span>{t('reltable.readOnlyBanner')}</span>
        </div>
      ) : null}

      {/* Table tab strip ------------------------------------------------- */}
      <div className="flex flex-wrap items-center gap-1.5">
        {tables.map((item) => {
          const selected = item.tableIndex === table?.tableIndex;
          return (
            <button
              key={item.tableIndex}
              type="button"
              aria-pressed={selected}
              data-testid={`reltable-tab-${item.tableIndex}`}
              onClick={() => setActiveTable(item.tableIndex)}
              className={`rounded-md border px-2 py-1 text-[11px] font-medium ${
                selected
                  ? 'border-blue-300 bg-blue-50 text-blue-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {item.title?.trim() || t('reltable.tableTab', { index: item.tableIndex + 1 })}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => createTable('blank')}
          data-testid="reltable-add-table"
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
        >
          <Plus className="h-3 w-3" aria-hidden="true" />
          {t('reltable.addTable')}
        </button>
      </div>

      {table ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="min-w-[12rem] flex-1">
              <span className="mb-1 block text-[11px] font-medium text-slate-600">
                {t('reltable.title')}
              </span>
              <input
                type="text"
                value={table.title ?? ''}
                placeholder={t('reltable.titlePlaceholder')}
                data-testid="reltable-title"
                data-readonly={readOnly ? 'true' : 'false'}
                onChange={(ev) =>
                  attempt(() =>
                    commit(updateReltableTitle(xml, table.tableIndex, ev.target.value)),
                  )
                }
                className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-800 focus:border-blue-500 focus:outline-none"
              />
            </label>
            <button
              type="button"
              onClick={() =>
                attempt(() => {
                  commit(deleteReltable(xml, table.tableIndex));
                  setActiveTable(0);
                })
              }
              data-testid="reltable-delete-table"
              className="mt-4 inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t('reltable.deleteTable')}
            </button>
          </div>

          {/* Matrix ------------------------------------------------------- */}
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[36rem] border-collapse text-left">
              <thead>
                <tr className="bg-slate-50">
                  <th className="w-10 border-b border-slate-200 px-2 py-2 text-[10px] font-semibold text-slate-400 uppercase">
                    #
                  </th>
                  {table.columns.map((column, colIndex) => (
                    <th
                      key={colIndex}
                      className="min-w-[12rem] border-b border-l border-slate-200 px-2 py-2 align-top"
                    >
                      <div className="space-y-1">
                        <input
                          type="text"
                          list={`reltable-col-type-${table.tableIndex}-${colIndex}`}
                          aria-label={t('reltable.col.type')}
                          value={column.type ?? ''}
                          placeholder={t('reltable.col.typePlaceholder')}
                          data-testid="reltable-col-type"
                          data-readonly={readOnly ? 'true' : 'false'}
                          onChange={(ev) =>
                            attempt(() =>
                              commit(
                                updateReltableColumn(xml, table.tableIndex, colIndex, {
                                  type: ev.target.value,
                                }),
                              ),
                            )
                          }
                          className="w-full rounded border border-slate-200 px-1.5 py-1 font-mono text-[11px] text-slate-800 focus:border-blue-500 focus:outline-none"
                        />
                        <datalist id={`reltable-col-type-${table.tableIndex}-${colIndex}`}>
                          {TYPE_PRESETS.map((type) => (
                            <option key={type} value={type} />
                          ))}
                        </datalist>
                        <select
                          aria-label={t('reltable.col.linking')}
                          value={column.linking ?? 'normal'}
                          data-readonly={readOnly ? 'true' : 'false'}
                          onChange={(ev) =>
                            attempt(() =>
                              commit(
                                updateReltableColumn(xml, table.tableIndex, colIndex, {
                                  linking: ev.target.value as ReltableLinking,
                                }),
                              ),
                            )
                          }
                          className="w-full rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-700"
                        >
                          {LINKING_OPTIONS.map((linking) => (
                            <option key={linking} value={linking}>
                              {t(`reltable.linking.${linking}`)}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              attempt(() =>
                                commit(deleteReltableColumn(xml, table.tableIndex, colIndex)),
                              )
                            }
                            aria-label={t('reltable.col.delete')}
                            title={t('reltable.col.delete')}
                            data-testid="reltable-col-delete"
                            className="rounded p-1 text-slate-500 hover:bg-rose-100 hover:text-rose-600"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </th>
                  ))}
                  <th className="w-10 border-b border-l border-slate-200 px-2 py-2" />
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row) => (
                  <tr key={row.rowIndex} className="align-top">
                    <td className="border-b border-slate-100 px-2 py-2 text-[10px] font-semibold text-slate-400">
                      {row.rowIndex + 1}
                    </td>
                    {table.columns.map((_column, colIndex) => {
                      const cell = row.cells[colIndex];
                      const isDropTarget =
                        dropTarget?.tableIndex === table.tableIndex &&
                        dropTarget.rowIndex === row.rowIndex &&
                        dropTarget.colIndex === colIndex;
                      const isPickerOpen =
                        picker?.tableIndex === table.tableIndex &&
                        picker.rowIndex === row.rowIndex &&
                        picker.colIndex === colIndex;
                      return (
                        <td
                          key={colIndex}
                          data-testid="reltable-cell"
                          onDragOver={(ev) => {
                            ev.preventDefault();
                            ev.dataTransfer.dropEffect = 'copy';
                            if (
                              dropTarget?.tableIndex !== table.tableIndex ||
                              dropTarget.rowIndex !== row.rowIndex ||
                              dropTarget.colIndex !== colIndex
                            ) {
                              setDropTarget({
                                tableIndex: table.tableIndex,
                                rowIndex: row.rowIndex,
                                colIndex,
                              });
                            }
                          }}
                          onDragLeave={() => setDropTarget(null)}
                          onDrop={(ev) => handleDrop(ev, table.tableIndex, row.rowIndex, colIndex)}
                          className={`border-b border-l border-slate-100 px-2 py-2 transition-colors ${
                            isDropTarget ? 'bg-blue-50 ring-1 ring-blue-300' : ''
                          }`}
                        >
                          <div className="space-y-1">
                            {(cell?.entries ?? []).map((entry, entryIndex) =>
                              renderEntryChip(
                                entryIndex,
                                entry,
                                table.tableIndex,
                                row.rowIndex,
                                colIndex,
                              ),
                            )}
                            <p className="text-[10px] text-slate-400">{t('reltable.cell.dropHint')}</p>
                            <button
                              type="button"
                              onClick={() =>
                                setPicker(
                                  isPickerOpen
                                    ? null
                                    : {
                                        tableIndex: table.tableIndex,
                                        rowIndex: row.rowIndex,
                                        colIndex,
                                        query: '',
                                      },
                                )
                              }
                              aria-expanded={isPickerOpen}
                              data-testid="reltable-cell-add"
                              className="inline-flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-50"
                            >
                              <Plus className="h-3 w-3" aria-hidden="true" />
                              {t('reltable.cell.addTopic')}
                            </button>
                          </div>
                        </td>
                      );
                    })}
                    <td className="border-b border-l border-slate-100 px-2 py-2 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          attempt(() =>
                            commit(deleteReltableRow(xml, table.tableIndex, row.rowIndex)),
                          )
                        }
                        aria-label={t('reltable.row.delete')}
                        title={t('reltable.row.delete')}
                        data-testid="reltable-row-delete"
                        className="rounded p-1 text-slate-500 hover:bg-rose-100 hover:text-rose-600"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => attempt(() => commit(addReltableRow(xml, table.tableIndex)))}
              data-testid="reltable-add-row"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {t('reltable.row.add')}
            </button>
            <button
              type="button"
              onClick={() => attempt(() => commit(addReltableColumn(xml, table.tableIndex)))}
              data-testid="reltable-add-column"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {t('reltable.col.add')}
            </button>
          </div>
        </div>
      ) : null}

      {/* Searchable topic picker ---------------------------------------- */}
      {picker && table ? (
        <div
          data-testid="reltable-cell-picker"
          className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm"
        >
          <div className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              autoFocus
              value={picker.query}
              placeholder={t('reltable.cell.pickerPlaceholder')}
              aria-label={t('reltable.cell.pickerTitle')}
              onChange={(ev) => setPicker({ ...picker, query: ev.target.value })}
              className="min-w-0 flex-1 rounded border border-slate-200 px-2 py-1 text-xs focus:border-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setPicker(null)}
              aria-label={t('common.close')}
              className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <ul className="mt-2 max-h-52 overflow-y-auto">
            {pickerCandidates.length === 0 ? (
              <li className="px-2 py-3 text-center text-xs text-slate-400">
                {t('reltable.cell.pickerEmpty')}
              </li>
            ) : (
              pickerCandidates.map((candidate) => (
                <li key={candidate.path}>
                  <button
                    type="button"
                    data-testid="reltable-picker-option"
                    onClick={() =>
                      attempt(() => {
                        commit(
                          addReltableCellEntry(
                            xml,
                            picker.tableIndex,
                            picker.rowIndex,
                            picker.colIndex,
                            { href: computeRelativeDitaHref(mapPath, candidate.path) },
                          ),
                        );
                        setPicker(null);
                      })
                    }
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-700 hover:bg-blue-50"
                  >
                    <TopicTypeIcon type={candidate.type} />
                    <span className="min-w-0 flex-1 truncate">{candidate.title}</span>
                    <span className="shrink-0 font-mono text-[10px] text-slate-400">
                      {candidate.path}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
