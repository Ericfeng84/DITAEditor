import { useMemo, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { parseMapReltables, tryParseDitaMap, type BookmapMetadata, type ParsedDitaMap } from '@dita/core';
import { resolveMapTargetStatus } from './map-tree-utils';
import { BookmapMetadataCard } from './BookmapMetadataCard';
import { ReltableEditorPane } from './ReltableEditorPane';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  FilePlus2,
  KeyRound,
  Network,
  ShieldCheck,
} from 'lucide-react';

export interface MapOverviewPaneProps {
  mapPath: string;
  xml: string;
  /**
   * P3: the store's parsed cache for this map (same bytes as `xml`). When provided it is
   * used directly; otherwise the pane parses `xml` once itself.
   */
  parsedMap?: ParsedDitaMap | null;
  fileSet: ReadonlySet<string>;
  onUpdateRootTitle: (mapPath: string, title: string) => void;
  onActivateRootMap: (mapPath: string) => void;
  onOpenSourceMode: () => void;
  onOpenTopic: (filePath: string) => void;
  onCreateAndMount: (mapPath: string, title: string) => void;
  canEditKeys?: boolean;
  onOpenNewKey?: (mapPath: string, title: string) => void;
  onInspectNode?: (mapPath: string, elementPath: number[]) => void;
  /**
   * Phase 17: the map title is inline-editable, which silently swallowed keystrokes for a viewer or
   * for somebody who has not checked the map out. Read-only mode keeps the value visible but
   * notifies the host so it can nudge the check-out affordance instead.
   */
  readOnly?: boolean;
  onReadOnlyEditAttempt?: () => void;
  /**
   * Phase 25 Stage 3: writes `<booktitle>` / `<bookmeta>` leaves of a `<bookmap>`. Only supplied
   * by hosts that can write the map; the card is not rendered without it.
   */
  onUpdateBookmapMetadata?: (mapPath: string, patch: Partial<BookmapMetadata>) => void;
  /**
   * Phase 25 Stage 4 — writes the whole map buffer back (used by the `<reltable>` matrix editor).
   * The pane is only rendered when this is supplied, so read-only embeds keep the overview only.
   */
  onUpdateMapXml?: (mapPath: string, nextXml: string) => void;
  /** Workspace-relative topic paths offered by the `<reltable>` cell picker. */
  topicFiles?: readonly string[];
  /** Workspace-relative path → resolved topic title. */
  topicTitles?: Record<string, string>;
  /** Workspace-relative path → topic type (`concept` / `task` / `reference` / …). */
  topicTypes?: Record<string, string>;
}

export function MapOverviewPane({
  mapPath,
  xml,
  parsedMap = null,
  fileSet,
  onUpdateRootTitle,
  onActivateRootMap,
  onOpenSourceMode,
  onOpenTopic,
  onCreateAndMount,
  canEditKeys = false,
  onOpenNewKey,
  onInspectNode,
  readOnly = false,
  onReadOnlyEditAttempt,
  onUpdateBookmapMetadata,
  onUpdateMapXml,
  topicFiles = [],
  topicTitles = {},
  topicTypes = {},
}: MapOverviewPaneProps) {
  const { t } = useI18n();
  const [activeView, setActiveView] = useState<'overview' | 'reltable'>('overview');
  // `<reltable>` count for the tab label; a map that fails to parse here simply reports zero.
  const reltableCount = useMemo(() => {
    try {
      return parseMapReltables(xml).length;
    } catch {
      return 0;
    }
  }, [xml]);
  const parsed = useMemo(() => {
    if (parsedMap) return { ok: true as const, data: parsedMap };
    const res = tryParseDitaMap(xml);
    if (res.ok) return { ok: true as const, data: res.parsed };
    return {
      ok: false as const,
      error: res.error.message,
    };
  }, [xml, parsedMap]);

  if (!parsed.ok) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-slate-50 p-8 text-center">
        <AlertTriangle className="mb-2 h-8 w-8 text-rose-500" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-slate-900">{t('mapOverview.parseErrorTitle')}</h3>
        <p className="mt-1 max-w-md font-mono text-xs text-rose-700">{parsed.error}</p>
        <button
          type="button"
          onClick={onOpenSourceMode}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
        >
          <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
          {t('mapOverview.fixInSource')}
        </button>
      </div>
    );
  }

  const map = parsed.data;
  // One verdict per reference, shared with the Map Tree so both surfaces agree on what is broken.
  const referenceStatuses = map.references.map((ref) => ({
    ref,
    target: resolveMapTargetStatus(mapPath, ref.href, fileSet, ref.scope),
  }));
  // A target file that simply has not been authored yet is a to-do, not an error.
  const errorRefs = referenceStatuses.filter((entry) => entry.target.status === 'escaped');
  const pendingRefs = referenceStatuses.filter((entry) => entry.target.status === 'missing');

  const submapCount = map.references.filter((r) => r.isSubmapRef).length;

  // Every node that defines (or carries) keys, flattened in document order.
  const keyNodes: Array<{ elementPath: number[]; tagName: string; keys: string; text?: string; href?: string }> = [];
  const collectKeys = (nodes: typeof map.nodes) => {
    for (const node of nodes) {
      if (node.keys || node.tagName === 'keydef') {
        keyNodes.push({
          elementPath: node.elementPath,
          tagName: node.tagName,
          keys: node.keys ?? '',
          text: node.inlineText,
          href: node.href,
        });
      }
      if (node.children) collectKeys(node.children);
    }
  };
  collectKeys(map.nodes);

  return (
    <div className="dita-scroller h-full overflow-y-auto bg-slate-100/80 p-6">
      <div className="mx-auto max-w-3xl space-y-5 rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="space-y-3 border-b border-slate-100 pb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded bg-sky-100 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-800 uppercase">
                <Network className="h-3 w-3" aria-hidden="true" />
                &lt;{map.rootTag}&gt;
              </span>
              <span className="font-mono text-xs text-slate-500">{mapPath}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onActivateRootMap(mapPath)}
              className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100"
            >
              {t('mapOverview.openInTree')}
            </button>
            <button
              type="button"
              onClick={() => onCreateAndMount(mapPath, map.title)}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
            >
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t('mapTree.createMounted')}
            </button>
            {canEditKeys && onOpenNewKey ? (
              <button
                type="button"
                onClick={() => onOpenNewKey(mapPath, map.title)}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                {t('mapOverview.newKey')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onOpenSourceMode}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t('mapOverview.editSource')}
            </button>
            </div>
          </div>
          <div className="min-w-0">
            <label htmlFor="map-overview-title" className="block text-[11px] font-medium text-slate-500">
              {t('mapOverview.mapTitle')}
            </label>
            <input
              id="map-overview-title"
              type="text"
              value={map.title}
              readOnly={readOnly}
              aria-readonly={readOnly || undefined}
              title={readOnly ? t('mapOverview.readOnlyTitle') : undefined}
              onBeforeInput={
                readOnly
                  ? (e) => {
                      e.preventDefault();
                      onReadOnlyEditAttempt?.();
                    }
                  : undefined
              }
              onChange={(e) => {
                if (readOnly) {
                  onReadOnlyEditAttempt?.();
                  return;
                }
                onUpdateRootTitle(mapPath, e.target.value);
              }}
              className={`mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-base font-bold text-slate-900 focus:border-blue-500 focus:outline-none ${
                readOnly ? 'cursor-default bg-slate-50 text-slate-600' : ''
              }`}
            />
            {readOnly ? (
              <p className="mt-1 text-[11px] text-slate-500">{t('mapOverview.readOnlyTitle')}</p>
            ) : null}
          </div>
        </div>

        {/* Phase 25 Stage 4 — Overview vs. `<reltable>` matrix. */}
        <div
          role="tablist"
          aria-label={t('mapOverview.viewAria')}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100/90 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'overview'}
            data-testid="map-overview-tab-overview"
            onClick={() => setActiveView('overview')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              activeView === 'overview'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t('mapOverview.tab.overview')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'reltable'}
            data-testid="map-overview-tab-reltable"
            onClick={() => setActiveView('reltable')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              activeView === 'reltable'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t('mapOverview.tab.reltable', { count: reltableCount })}
          </button>
        </div>

        {activeView === 'reltable' ? (
          <ReltableEditorPane
            mapPath={mapPath}
            xml={xml}
            readOnly={readOnly}
            topicFiles={topicFiles}
            topicTitles={topicTitles}
            topicTypes={topicTypes}
            onOpenTopic={onOpenTopic}
            {...(onReadOnlyEditAttempt ? { onReadOnlyEditAttempt } : {})}
            {...(onUpdateMapXml
              ? { onUpdateMapXml: (nextXml: string) => onUpdateMapXml(mapPath, nextXml) }
              : {})}
          />
        ) : (
          <>
        {/* Phase 25 Stage 3 — a `<bookmap>` carries its title and publication metadata in
            `<booktitle>` / `<bookmeta>` rather than a plain `<title>`, so it gets its own form. */}
        {map.kind === 'bookmap' ? (
          <BookmapMetadataCard
            metadata={map.bookMeta ?? {}}
            readOnly={readOnly}
            {...(onReadOnlyEditAttempt ? { onReadOnlyEditAttempt } : {})}
            {...(onUpdateBookmapMetadata
              ? { onChange: (patch) => onUpdateBookmapMetadata(mapPath, patch) }
              : {})}
          />
        ) : null}

        {/* Summary Metrics */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="flex flex-col justify-between gap-1 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] text-slate-500">{t('mapOverview.topNavNodes')}</div>
            <div className="mt-0.5 text-lg font-bold text-slate-900">{map.nodes.length}</div>
          </div>
          <div className="flex flex-col justify-between gap-1 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] text-slate-500">{t('mapOverview.totalRefs')}</div>
            <div className="mt-0.5 text-lg font-bold text-slate-900">{map.references.length}</div>
          </div>
          <div className="flex flex-col justify-between gap-1 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] text-slate-500">{t('mapOverview.submaps')}</div>
            <div className="mt-0.5 text-lg font-bold text-sky-700">{submapCount}</div>
          </div>
          <div className="flex flex-col justify-between gap-1 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-[11px] text-slate-500">{t('mapOverview.brokenLinks')}</div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span
                className={`text-lg font-bold ${
                  errorRefs.length > 0
                    ? 'text-rose-600'
                    : pendingRefs.length > 0
                      ? 'text-amber-600'
                      : 'text-emerald-700'
                }`}
              >
                {errorRefs.length}
              </span>
              {pendingRefs.length > 0 ? (
                <span className="text-[10.5px] font-medium text-amber-700">
                  {t('mapOverview.pendingCount', { count: pendingRefs.length })}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* Preserved Metadata */}
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3.5 py-2.5 text-xs text-emerald-900">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
          <span>
{t('mapOverview.lossless', {
              doctype: map.preservedMetaSummary.hasDoctype ? t('mapOverview.yes') : t('mapOverview.no'),
              comments: map.preservedMetaSummary.commentCount,
              pis: map.preservedMetaSummary.piCount,
            })}
            {map.preservedMetaSummary.hasReltable ? '、<reltable>' : ''}
            {map.preservedMetaSummary.hasTopicmeta ? '、<topicmeta>' : ''}
          </span>
        </div>

        {/* References Table */}
        <div>
          <h3 className="mb-2 text-xs font-semibold text-slate-700">{t('mapOverview.refsTitle')}</h3>
          {map.references.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
              {t('mapOverview.noRefs')}
            </p>
          ) : (
            <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {referenceStatuses.map(({ ref, target }, idx) => {
                const isExternalTarget = target.status === 'external';
                const exists = target.exists;

                return (
                  <div
                    key={`${ref.elementPath.join('.')}-${idx}`}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {exists ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
                      ) : (
                        <AlertTriangle
                          className={`h-3.5 w-3.5 shrink-0 ${
                            target.status === 'missing' ? 'text-amber-500' : 'text-rose-500'
                          }`}
                          aria-hidden="true"
                        />
                      )}
                      <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-700">
                        &lt;{ref.tagName}&gt;
                      </code>
                      <span className="truncate font-mono text-slate-700">{ref.href}</span>
                    </div>

                    {exists && !isExternalTarget && target.targetPath ? (
                      <button
                        type="button"
                        onClick={() => onOpenTopic(target.targetPath!)}
                        className="shrink-0 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                      >
                        {t('mapOverview.open')}
                      </button>
                    ) : target.status === 'missing' ? (
                      <span className="shrink-0 text-[11px] font-medium text-amber-700">
                        {t('mapOverview.filePending')}
                      </span>
                    ) : !exists ? (
                      <span className="shrink-0 text-[11px] font-medium text-rose-600">
                        {t('mapOverview.fileMissing')}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Key Definitions */}
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
              <KeyRound className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />
              {t('mapOverview.keysTitle')}
            </h3>
            {keyNodes.length > 0 ? (
              <span className="rounded-full bg-blue-50 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-blue-700">
                {t('mapOverview.keysCount', { count: keyNodes.length })}
              </span>
            ) : null}
          </div>
          {keyNodes.length === 0 ? (
            <div className="flex flex-wrap items-center justify-center gap-2 rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
              <span>{t('mapOverview.keysEmpty')}</span>
              {canEditKeys && onOpenNewKey ? (
                <button
                  type="button"
                  onClick={() => onOpenNewKey(mapPath, map.title)}
                  className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                >
                  <KeyRound className="h-3 w-3" aria-hidden="true" />
                  {t('mapOverview.newKey')}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {keyNodes.map((entry) => (
                <div
                  key={`${entry.elementPath.join('.')}-${entry.keys}`}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <code className="rounded bg-blue-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-blue-900">
                      {entry.keys || t('mapOverview.keyNoName')}
                    </code>
                    <code className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                      &lt;{entry.tagName}&gt;
                    </code>
                    <span className="truncate text-slate-600" title={entry.text ?? entry.href ?? ''}>
                      {entry.text ?? entry.href ?? t('keyspace.noValue')}
                    </span>
                  </div>
                  {onInspectNode ? (
                    <button
                      type="button"
                      onClick={() => onInspectNode(mapPath, entry.elementPath)}
                      className="shrink-0 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                    >
                      {t('mapOverview.keyInspect')}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
          </>
        )}
      </div>
    </div>
  );
}
