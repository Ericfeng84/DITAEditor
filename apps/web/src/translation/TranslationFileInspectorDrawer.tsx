import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check as CheckIcon,
  CheckCircle2,
  Copy,
  GitCommitHorizontal,
  GripVertical,
  Image as ImageGlyph,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { formatRelativeTime, useI18n, type MessageKey } from '../i18n/index.js';
import type { IdentityResponse } from '../services/identity-api.js';
import type {
  TranslationFilePreviewMode,
  TranslationFilePreviewPayload,
  TranslationFileStateView,
  TranslationFileStatus,
  TranslationPreviewSegment,
} from '../services/translation-api.js';
import { DitaInlineRenderer } from './review/DitaInlineRenderer.js';
import { extractInnerXml } from './review/segment-xml-utils.js';
import {
  getRowMenuActions,
  type RowActionId,
} from './translation-workflow.js';

/* -------------------------------------------------------------------------- */
/* Shared status vocabulary                                                    */
/* -------------------------------------------------------------------------- */

/** Fine-grained file status → catalogue label. Exported so the ledger renders the same words. */
export const FILE_STATUS_LABEL: Record<TranslationFileStatus, MessageKey> = {
  untranslated: 'translation.fileStatus.untranslated',
  outdated: 'translation.fileStatus.outdated',
  outdated_metadata_only: 'translation.fileStatus.outdated_metadata_only',
  in_queue: 'translation.fileStatus.in_queue',
  in_review: 'translation.fileStatus.in_review',
  draft_ready: 'translation.fileStatus.draft_ready',
  synced: 'translation.fileStatus.synced',
  source_deleted: 'translation.fileStatus.source_deleted',
  source_renamed: 'translation.fileStatus.source_renamed',
};

/** Badge tone per status: one hue per lifecycle meaning, never decoration. */
const FILE_STATUS_TONE: Record<TranslationFileStatus, string> = {
  untranslated: 'border-slate-200 bg-slate-50 text-slate-600',
  outdated: 'border-amber-200 bg-amber-50 text-amber-800',
  outdated_metadata_only: 'border-amber-200 bg-amber-50 text-amber-700',
  in_queue: 'border-blue-200 bg-blue-50 text-blue-800',
  in_review: 'border-amber-200 bg-amber-50 text-amber-800',
  draft_ready: 'border-indigo-200 bg-indigo-50 text-indigo-800',
  synced: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  source_deleted: 'border-rose-200 bg-rose-50 text-rose-800',
  source_renamed: 'border-violet-200 bg-violet-50 text-violet-800',
};

export function statusBadgeClass(status: TranslationFileStatus): string {
  return FILE_STATUS_TONE[status] ?? FILE_STATUS_TONE.untranslated;
}

/** The ledger and the drawer share one badge component so the status never reads two ways. */
export function FileStatusBadge({
  status,
  testId,
}: {
  status: TranslationFileStatus;
  testId?: string;
}) {
  const { t } = useI18n();
  return (
    <span
      data-testid={testId}
      data-status={status}
      title={t(`translation.statusDesc.${status}` as MessageKey)}
      className={`inline-flex shrink-0 items-center rounded border px-1 py-px text-[9.5px] font-semibold leading-[13px] ${statusBadgeClass(status)}`}
    >
      {t(FILE_STATUS_LABEL[status])}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Drawer                                                                      */
/* -------------------------------------------------------------------------- */

const WIDTH_STORAGE_KEY = 'ditaeditor.translation.inspector.width.v2';
const WIDTH_MIN = 380;
const WIDTH_MAX = 960;

/** Share of the viewport the inspector claims on its first open (before any drag). */
const WIDTH_SHARE = 0.4;

function clampWidth(value: number): number {
  return Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Math.round(value)));
}

/**
 * Smart default width.
 *
 * A bilingual card is two text columns side by side, so it needs a real measure: at ~580px each
 * cell was a narrow ribbon that wrapped every sentence four times. The drawer therefore claims a
 * viewport share (`WIDTH_SHARE`) instead of a hard-coded number, clamped so it never eats the
 * ledger on a small desk — and the drag handle still overrides it per user (persisted by key).
 */
function defaultWidth(): number {
  if (typeof window === 'undefined') return 720;
  return clampWidth(window.innerWidth * WIDTH_SHARE);
}

type InspectorTab = 'changes' | 'bilingual' | 'quality';
type SegmentFilter = 'all' | 'changed' | 'alerts';

const CHANGE_LABEL: Record<string, MessageKey> = {
  added: 'translation.changeKind.added',
  modified: 'translation.changeKind.modified',
  deleted: 'translation.changeKind.deleted',
  protected: 'translation.changeKind.protected',
  unchanged: 'translation.changeKind.unchanged',
};

/** One hue per change kind: badge tone only, never decoration. */
const CHANGE_TONE: Record<string, string> = {
  added: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  modified: 'border-amber-200 bg-amber-50 text-amber-800',
  deleted: 'border-rose-200 bg-rose-50 text-rose-700',
  protected: 'border-violet-200 bg-violet-50 text-violet-700',
  unchanged: 'border-slate-200 bg-slate-50 text-slate-500',
};

const ROW_ACTION_LABEL: Record<RowActionId, MessageKey> = {
  ai_translate: 'translation.row.aiTranslate',
  retranslate: 'translation.row.retranslate',
  open_queue: 'translation.row.openQueue',
  open_review: 'translation.files.openReview',
  apply_draft: 'translation.row.applyDraft',
  checkin: 'translation.row.checkin',
  mark_synced: 'translation.row.markSynced',
  sync_asset: 'translation.row.syncAsset',
  keep_local_version: 'translation.row.keepLocal',
  override_with_source: 'translation.row.overrideSource',
  sync_passthrough: 'translation.row.syncPassthrough',
  stage_delete: 'translation.row.stageDelete',
  keep_target: 'translation.row.keepTarget',
  open_target_editor: 'translation.row.openTarget',
  migrate_renamed: 'translation.row.migrateRenamed',
};

/**
 * Which sub-tab opens first.
 *
 * The drawer answers the question the row was clicked for: an outdated or in-review file wants the
 * delta (`Changes`), an untranslated or settled file wants the whole bilingual record, and a
 * structural/asset row has no aligned segments to read.
 */
function defaultTab(
  mode: TranslationFilePreviewMode | null,
  status: TranslationFileStatus,
): InspectorTab {
  if (mode === 'untranslated' || mode === 'checked_in_item') return 'bilingual';
  if (mode === 'source_delta' || mode === 'active_item') return 'changes';
  if (mode === 'asset' || mode === 'structural') return 'quality';
  if (status === 'untranslated' || status === 'synced') return 'bilingual';
  if (status === 'source_deleted' || status === 'source_renamed') return 'quality';
  return 'changes';
}

function innerOf(xml: string | null): string {
  if (!xml) return '';
  return extractInnerXml(xml);
}

function readStoredWidth(): number {
  const fallback = defaultWidth();
  if (typeof window === 'undefined') return fallback;
  const raw = window.localStorage?.getItem(WIDTH_STORAGE_KEY);
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  if (Number.isNaN(parsed)) return fallback;
  return clampWidth(parsed);
}

export interface TranslationFileInspectorDrawerProps {
  file: TranslationFileStateView;
  preview: TranslationFilePreviewPayload | null;
  loading: boolean;
  error: string | null;
  /** Re-runs `loadFilePreview` for the inspected path. */
  onRetry: () => void;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  canPrev: boolean;
  canNext: boolean;
  identity: IdentityResponse | null;
  canEdit: boolean;
  busy: boolean;
  /** `overlay` renders the narrow-viewport slide-over instead of the docked column. */
  variant: 'docked' | 'overlay';
  onAssignReviewer: (path: string, reviewerId: string | null) => void;
  onRowAction: (file: TranslationFileStateView, action: RowActionId) => void;
  onOpenFullReview: (itemId: string) => void;
}

/**
 * Phase 20 — read-only quick-inspect drawer.
 *
 * Deliberately read-only: every edit belongs to the full bilingual review, where the segment
 * editor, the lock and the save contract already exist. This panel only *explains* a row, so an
 * arrow-key sweep down the ledger can never mutate a draft.
 */
export function TranslationFileInspectorDrawer({
  file,
  preview,
  loading,
  error,
  onRetry,
  onClose,
  onPrev,
  onNext,
  canPrev,
  canNext,
  identity,
  canEdit,
  busy,
  variant,
  onAssignReviewer,
  onRowAction,
  onOpenFullReview,
}: TranslationFileInspectorDrawerProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<InspectorTab>(() => defaultTab(preview?.mode ?? null, file.status));
  const [segmentFilter, setSegmentFilter] = useState<SegmentFilter>('all');
  const [copied, setCopied] = useState(false);
  const [width, setWidth] = useState<number>(readStoredWidth);
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);

  // A different row is a different document: reset the view to its natural default.
  useEffect(() => {
    setTab(defaultTab(preview?.mode ?? null, file.status));
    setSegmentFilter('all');
    setCopied(false);
  }, [file.sourcePath, preview?.mode, file.status]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage?.setItem(WIDTH_STORAGE_KEY, String(width));
  }, [width]);

  // Pointer drag on the left edge: clamped so the drawer can never eat the ledger.
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const state = dragState.current;
      if (!state) return;
      // The drawer grows leftwards, so dragging left increases its width.
      const next = state.startWidth + (state.startX - event.clientX);
      setWidth(clampWidth(next));
    };
    const onUp = () => {
      dragState.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  const copyPath = useCallback(() => {
    const clipboard = typeof navigator === 'undefined' ? null : navigator.clipboard;
    if (!clipboard?.writeText) return;
    void clipboard
      .writeText(file.sourcePath)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  }, [file.sourcePath]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const mode = preview?.mode ?? null;
  const stats = preview?.changeStats ?? null;
  const changedCount = stats ? stats.added + stats.modified + stats.deleted : 0;
  const segments = preview?.segments ?? [];
  const deletedSegments = preview?.deletedSegments ?? [];
  const isAssetMode = mode === 'asset' || file.fileKind === 'asset';
  const isStructuralMode =
    !isAssetMode &&
    (mode === 'structural' || file.status === 'source_deleted' || file.status === 'source_renamed');

  const filteredSegments = useMemo(() => {
    if (segmentFilter === 'all') return segments;
    if (segmentFilter === 'alerts') {
      return segments.filter(
        (segment) => segment.qaIssues.length > 0 || segment.aiIssues.length > 0,
      );
    }
    return segments.filter((segment) => segment.changeKind !== 'unchanged');
  }, [segmentFilter, segments]);

  const changedSegments = useMemo(
    () =>
      segments.filter(
        (segment) =>
          segment.changeKind === 'added' ||
          segment.changeKind === 'modified' ||
          segment.changeKind === 'deleted',
      ),
    [segments],
  );

  const menu = getRowMenuActions(file);
  const reviewItemId = file.activeItem?.id ?? file.checkedInItem?.id ?? null;

  const renderBlock = (
    label: MessageKey,
    xml: string | null,
    tone: 'source' | 'target' | 'muted',
  ) => (
    <div className="min-w-0">
      <p className="mb-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-slate-400">
        {t(label)}
      </p>
      <div
        className={`rounded border px-2 py-1 text-[11.5px] leading-relaxed ${
          tone === 'target'
            ? 'border-blue-100 bg-blue-50/40 text-slate-800'
            : tone === 'source'
              ? 'border-slate-200 bg-white text-slate-800'
              : 'border-slate-100 bg-slate-50/60 text-slate-400'
        }`}
      >
        {xml && xml.trim() ? (
          <DitaInlineRenderer innerXml={innerOf(xml)} />
        ) : (
          <span className="text-[10.5px] italic text-slate-400">
            {t(tone === 'target' ? 'translation.inspector.targetEmpty' : 'translation.inspector.noSegments')}
          </span>
        )}
      </div>
    </div>
  );

  /**
   * One segment, no repeated labels.
   *
   * The column titles live in the sticky mini header above the list, so every card only carries
   * what differs from its neighbours: the element, how it changed and its two text cells. The raw
   * `structuralPath` is a debugging detail, so it becomes the tag chip's tooltip instead of
   * printing truncated `/concept[0]/conbody/section[0]/…` garbage into the reader's face.
   */
  const renderSegmentCard = (segment: TranslationPreviewSegment) => {
    const changeKey = CHANGE_LABEL[segment.changeKind];
    const changeTone = CHANGE_TONE[segment.changeKind];
    const issues = [...segment.qaIssues, ...segment.aiIssues];
    const showPrev = tab === 'changes' && segment.changeKind === 'modified';

    return (
      <article
        key={segment.segmentId}
        data-testid={`translation-segment-${segment.segmentId}`}
        data-change={segment.changeKind}
        className="overflow-hidden rounded-lg border border-slate-200/80 bg-white"
      >
        <header className="flex min-w-0 items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-2.5 py-1">
          <span className="flex min-w-0 items-center gap-1">
            <span
              title={segment.structuralPath}
              className="shrink-0 rounded bg-white px-1 font-mono text-[10px] text-slate-600 ring-1 ring-inset ring-slate-200/80"
            >
              {`<${segment.elementTag}>`}
            </span>
            {changeKey && segment.changeKind !== 'unchanged' && changeTone ? (
              <span
                className={`shrink-0 rounded border px-1 text-[9.5px] font-semibold leading-[13px] ${changeTone}`}
              >
                {t(changeKey)}
              </span>
            ) : null}
            {segment.protected ? (
              <span className="shrink-0 rounded border border-violet-200 bg-violet-50 px-1 text-[9.5px] font-semibold leading-[13px] text-violet-700">
                {t('translation.changeKind.protected')}
              </span>
            ) : null}
          </span>
          {issues.length > 0 ? (
            <span
              title={issues.map((issue) => issue.message).join('\n')}
              data-testid={`translation-segment-alerts-${segment.segmentId}`}
              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-50 px-1 text-[9.5px] font-semibold leading-[15px] text-rose-700"
            >
              <ShieldAlert className="h-2.5 w-2.5" aria-hidden="true" />
              {issues.length}
            </span>
          ) : null}
        </header>
        <div className="grid grid-cols-2 divide-x divide-slate-100">
          <div className="min-w-0 px-2.5 py-2 text-[12px] leading-relaxed text-slate-800">
            {showPrev && segment.prevSourceXml?.trim() ? (
              <div className="mb-1 text-[11px] leading-snug text-rose-400 line-through decoration-rose-300/70">
                <DitaInlineRenderer innerXml={innerOf(segment.prevSourceXml)} />
              </div>
            ) : null}
            {segment.currSourceXml?.trim() ? (
              <DitaInlineRenderer innerXml={innerOf(segment.currSourceXml)} />
            ) : (
              <span className="text-[11px] italic text-slate-400">
                {t('translation.inspector.noSegments')}
              </span>
            )}
          </div>
          <div className="min-w-0 px-2.5 py-2 text-[12px] leading-relaxed text-slate-800">
            {segment.targetXml?.trim() ? (
              <DitaInlineRenderer innerXml={innerOf(segment.targetXml)} />
            ) : (
              <span className="text-[11px] italic text-slate-400">
                {t('translation.inspector.targetEmpty')}
              </span>
            )}
          </div>
        </div>
      </article>
    );
  };

  const renderCommits = () => {
    const commits = preview?.commits ?? [];
    return (
      <section className="mt-2" data-testid="translation-inspector-commits">
        <h4 className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
          <GitCommitHorizontal className="h-3 w-3" aria-hidden="true" />
          {t('translation.inspector.commits.title')}
        </h4>
        {commits.length === 0 ? (
          <p className="text-[10.5px] text-slate-400">{t('translation.inspector.commits.empty')}</p>
        ) : (
          <ol className="flex flex-col gap-1">
            {commits.map((commit) => (
              <li key={commit.hash} className="flex min-w-0 items-baseline gap-1.5">
                <span className="shrink-0 font-mono text-[9.5px] text-slate-500">
                  {commit.shortHash}
                </span>
                <span className="min-w-0 flex-1 truncate text-[10.5px] text-slate-700">
                  {commit.message}
                </span>
                <span className="shrink-0 text-[9.5px] text-slate-400">
                  {formatRelativeTime(commit.date)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    );
  };

  const renderAssetMode = () => {
    const asset = preview?.assetPreview ?? null;
    return (
      <div className="flex flex-col gap-2" data-testid="translation-inspector-asset">
        <h3 className="text-[11px] font-semibold text-slate-800">
          {t('translation.inspector.asset.title')}
        </h3>
        <div className="grid gap-2 min-[1180px]:grid-cols-2">
          <figure className="min-w-0 rounded border border-slate-200 bg-white p-1.5">
            <figcaption className="mb-1 text-[9.5px] font-semibold uppercase tracking-wide text-slate-400">
              {t('translation.inspector.asset.source')}
            </figcaption>
            {asset?.sourceUrl ? (
              <img
                src={asset.sourceUrl}
                alt={file.sourcePath}
                className="max-h-40 w-full rounded object-contain"
              />
            ) : (
              <p className="flex items-center gap-1 text-[10.5px] text-slate-400">
                <ImageGlyph className="h-3 w-3" aria-hidden="true" />
                {t('translation.inspector.loading')}
              </p>
            )}
          </figure>
          <figure className="min-w-0 rounded border border-slate-200 bg-white p-1.5">
            <figcaption className="mb-1 text-[9.5px] font-semibold uppercase tracking-wide text-slate-400">
              {t('translation.inspector.asset.target')}
            </figcaption>
            {asset?.targetUrl ? (
              <img
                src={asset.targetUrl}
                alt={file.targetPath}
                className="max-h-40 w-full rounded object-contain"
              />
            ) : (
              <p className="text-[10.5px] text-slate-400">
                {t('translation.inspector.asset.targetMissing')}
              </p>
            )}
          </figure>
        </div>
        {asset?.localizedOverride ? (
          <p className="rounded bg-emerald-50 px-2 py-1 text-[10.5px] text-emerald-800">
            {t('translation.inspector.asset.override')}
          </p>
        ) : null}
        {asset?.isSvg ? (
          <p className="rounded bg-slate-50 px-2 py-1 text-[10.5px] text-slate-600">
            {t('translation.inspector.asset.svgHint')}
          </p>
        ) : null}
        {asset && (asset.sourceBytes !== null || asset.targetBytes !== null) ? (
          <p className="font-mono text-[10px] text-slate-500" data-testid="translation-inspector-asset-bytes">
            {`${asset.sourceBytes ?? 0} B → ${asset.targetBytes ?? 0} B`}
          </p>
        ) : null}
        {renderCommits()}
      </div>
    );
  };

  const renderStructuralMode = () => (
    <div className="flex flex-col gap-2" data-testid="translation-inspector-structural">
      {file.status === 'source_renamed' || file.renamedFromPath ? (
        <div className="rounded border border-violet-200 bg-violet-50/60 p-2">
          <p className="text-[11px] font-semibold text-violet-900">
            {t('translation.inspector.structure.renamed')}
          </p>
          <p className="mt-0.5 font-mono text-[10.5px] text-violet-800">
            {t('translation.inspector.structure.renamedFrom', { path: file.renamedFromPath ?? '' })}
          </p>
        </div>
      ) : null}
      {file.status === 'source_deleted' ? (
        <div className="rounded border border-rose-200 bg-rose-50/60 p-2">
          <p className="text-[11px] font-semibold text-rose-900">
            {t('translation.inspector.structure.deleted')}
          </p>
          <p className="mt-0.5 text-[10.5px] text-rose-800">
            {t('translation.inspector.structure.deletedBody')}
          </p>
        </div>
      ) : null}
      {preview?.metadataDiff ? (
        <div>
          <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            {t('translation.inspector.structure.metadata')}
          </h4>
          <pre className="max-h-56 overflow-auto rounded border border-slate-200 bg-slate-50 p-1.5 font-mono text-[10px] leading-relaxed text-slate-700">
            {preview.metadataDiff}
          </pre>
        </div>
      ) : null}
      {renderCommits()}
    </div>
  );

  const renderQualityTab = () => {
    const qa = preview?.qaReport ?? null;
    const ai = preview?.aiReview ?? null;
    const ditaOt = preview?.ditaOtReport ?? null;
    const lock = preview?.lock ?? null;
    return (
      <div className="flex flex-col gap-2" data-testid="translation-inspector-quality">
        <section>
          <h4 className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            <ShieldAlert className="h-3 w-3" aria-hidden="true" />
            {t('translation.inspector.qa.title')}
          </h4>
          {!qa || qa.issues.length === 0 ? (
            <p className="flex items-center gap-1 text-[10.5px] text-emerald-700">
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              {t('translation.inspector.qa.clean')}
            </p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {qa.issues.map((issue, index) => (
                <li
                  key={`${issue.code}-${index}`}
                  className={`rounded px-1.5 py-0.5 text-[10.5px] ${
                    issue.severity === 'error'
                      ? 'bg-rose-50 text-rose-800'
                      : 'bg-amber-50 text-amber-800'
                  }`}
                >
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h4 className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
            {t('translation.inspector.ai.title')}
          </h4>
          {!ai ? (
            <p className="text-[10.5px] text-slate-400">{t('translation.inspector.ai.empty')}</p>
          ) : (
            <div className="flex flex-col gap-1">
              <p className="text-[10.5px] font-semibold text-slate-700">{ai.summary}</p>
              <ul className="flex flex-col gap-0.5">
                {ai.issues.map((issue, index) => (
                  <li
                    key={`${issue.segmentId}-${index}`}
                    className={`rounded px-1.5 py-0.5 text-[10.5px] ${
                      issue.severity === 'error'
                        ? 'bg-rose-50 text-rose-800'
                        : 'bg-amber-50 text-amber-800'
                    }`}
                  >
                    {issue.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section>
          <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            {t('translation.inspector.ditaOt.title')}
          </h4>
          {!ditaOt ? (
            <p className="text-[10.5px] text-slate-400">{t('translation.inspector.ditaOt.empty')}</p>
          ) : (
            <div className="flex flex-col gap-0.5">
              <p
                className={`text-[10.5px] font-semibold ${
                  ditaOt.status === 'failed'
                    ? 'text-rose-700'
                    : ditaOt.status === 'passed'
                      ? 'text-emerald-700'
                      : 'text-slate-500'
                }`}
              >
                {t(`translation.ditaOt.status.${ditaOt.status}` as MessageKey)}
              </p>
              {ditaOt.diagnostics.map((diagnostic, index) => (
                <p
                  key={`${diagnostic.code ?? 'diag'}-${index}`}
                  className="rounded bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
                >
                  {diagnostic.message}
                </p>
              ))}
            </div>
          )}
        </section>

        <section className="rounded border border-slate-200 bg-slate-50/60 p-1.5">
          <h4 className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            <Lock className="h-3 w-3" aria-hidden="true" />
            {t('translation.inspector.meta.lock')}
          </h4>
          <p className="text-[10.5px] text-slate-700">
            {!lock
              ? t('translation.inspector.meta.lockFree')
              : lock.isMine
                ? t('translation.inspector.meta.lockMine')
                : t('translation.inspector.meta.lockOther', { user: lock.userName ?? lock.userId })}
          </p>
          {file.draftOwner ? (
            <p className="mt-0.5 text-[10.5px] text-slate-600">
              {t('translation.inspector.meta.draftOwner')}
              {': '}
              {file.draftOwner.userName}
            </p>
          ) : null}
          <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 font-mono text-[9.5px] text-slate-500">
            <dt>{t('translation.inspector.meta.sourceCommit')}</dt>
            <dd className="truncate">{file.lastSourceCommit ?? '—'}</dd>
            <dt>{t('translation.inspector.meta.targetCommit')}</dt>
            <dd className="truncate">{file.lastTargetCommit ?? '—'}</dd>
          </dl>
          <p className="mt-1 text-[9.5px] text-slate-400">
            {t('translation.inspector.meta.updated', { time: formatRelativeTime(file.updatedAt) })}
          </p>
        </section>

        {renderCommits()}
      </div>
    );
  };

  const body = () => {
    if (error) {
      return (
        <div className="flex flex-col items-start gap-1.5 p-3 text-[11px] text-rose-700">
          <p className="flex items-start gap-1">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            {t('translation.inspector.error', { message: error })}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[10.5px] font-medium text-slate-700 hover:border-slate-300"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            {t('translation.inspector.retry')}
          </button>
        </div>
      );
    }
    if (loading && !preview) {
      return (
        <p className="flex items-center gap-1.5 p-3 text-[11px] text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          {t('translation.inspector.loading')}
        </p>
      );
    }
    if (isAssetMode) return renderAssetMode();
    if (isStructuralMode) return renderStructuralMode();
    if (tab === 'quality') return renderQualityTab();

    const list = tab === 'changes' ? changedSegments : filteredSegments;
    return (
      <div className="flex flex-col gap-1.5" data-testid="translation-inspector-segments">
        {/* The column titles are stated once here instead of on every card: the filter that used
            to sit above them now lives on the tabs row. */}
        {list.length === 0 ? (
          <p className="text-[10.5px] text-slate-400">
            {segments.length === 0
              ? t('translation.inspector.noSegments')
              : t('translation.inspector.filterEmpty')}
          </p>
        ) : (
          <>
            <div className="sticky top-0 z-[1] -mx-2.5 -mt-2.5 grid grid-cols-2 gap-3 border-b border-slate-200/70 bg-slate-50/90 px-3 py-1 text-[10px] font-medium text-slate-400 backdrop-blur">
              <span>{t('translation.review.sourceColumn')}</span>
              <span>{t('translation.review.targetColumn')}</span>
            </div>
            {list.map((segment) => renderSegmentCard(segment))}
          </>
        )}
        {tab === 'changes' && deletedSegments.length > 0 ? (
          <section className="mt-1" data-testid="translation-inspector-deleted">
            <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              {t('translation.inspector.deletedTitle')}
            </h4>
            <p className="mb-1 text-[10px] text-slate-400">
              {t('translation.inspector.deletedCount', { count: deletedSegments.length })}
            </p>
            {deletedSegments.map((segment) => (
              <article
                key={segment.segmentId}
                className="mb-1 rounded border border-rose-100 bg-rose-50/40 p-1.5"
              >
                <div className="mb-1 flex items-center gap-1">
                  <span className="rounded bg-rose-100 px-1 font-mono text-[9.5px] text-rose-800">
                    {`<${segment.elementTag}>`}
                  </span>
                  <Trash2 className="h-2.5 w-2.5 text-rose-500" aria-hidden="true" />
                </div>
                <div className="grid gap-1.5 min-[1180px]:grid-cols-2">
                  {renderBlock('translation.inspector.deletedPrevSource', segment.prevSourceXml, 'muted')}
                  {renderBlock('translation.inspector.deletedPrevTarget', segment.prevTargetXml ?? null, 'target')}
                </div>
              </article>
            ))}
          </section>
        ) : null}
        {tab === 'changes' ? renderCommits() : null}
      </div>
    );
  };

  return (
    <aside
      data-testid="translation-inspector-drawer"
      data-variant={variant}
      className={
        variant === 'overlay'
          ? 'fixed inset-y-0 right-0 z-40 flex w-full max-w-[960px] flex-col border-l border-slate-200 bg-white shadow-2xl'
          : 'relative flex min-h-0 shrink-0 flex-col'
      }
      style={variant === 'overlay' ? undefined : { width: `${width}px` }}
      aria-label={t('translation.inspector.title')}
    >
      {variant === 'docked' ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('translation.inspector.resizeHint')}
          title={t('translation.inspector.resizeHint')}
          data-testid="translation-inspector-resize"
          onPointerDown={(event) => {
            dragState.current = { startX: event.clientX, startWidth: width };
          }}
          className="absolute -left-2.5 top-1 z-10 flex h-[calc(100%-0.5rem)] w-3 cursor-col-resize items-center justify-center text-slate-300 transition-colors hover:text-blue-500"
        >
          <GripVertical className="h-3 w-3" aria-hidden="true" />
        </div>
      ) : null}

      {/* Zone 4 is its own elevated card, so the ledger beside it reads as a separate work surface.
          The resize handle lives outside the clipped card, hence the inner wrapper. */}
      <div
        className={
          variant === 'docked'
            ? 'flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]'
            : 'flex min-h-0 flex-1 flex-col overflow-hidden'
        }
      >
      {/* ------------------------------------------------------------- top bar */}
      {/* Two rows only: identity on the first, machine context on the second. The old five-row
          stack repeated the drawer's own name, wrapped the copy button onto its own line and kept
          a permanent keyboard tutorial; all of that becomes tooltips. */}
      <header className="shrink-0 border-b border-slate-200/80 bg-slate-50/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3
            className="min-w-0 flex-1 truncate text-[13px] font-semibold text-slate-900"
            title={file.sourceTitle?.trim() ? file.sourcePath : undefined}
          >
            {file.sourceTitle?.trim() || file.sourcePath}
          </h3>
          <FileStatusBadge status={file.status} testId="translation-inspector-status" />
          <div
            className="flex shrink-0 items-center gap-0.5"
            title={t('translation.inspector.keyboardHint')}
          >
            <button
              type="button"
              data-testid="translation-inspector-prev"
              onClick={onPrev}
              disabled={!canPrev}
              aria-label={t('translation.inspector.prevRow')}
              title={t('translation.inspector.prevRowHint')}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 disabled:opacity-30"
            >
              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="translation-inspector-next"
              onClick={onNext}
              disabled={!canNext}
              aria-label={t('translation.inspector.nextRow')}
              title={t('translation.inspector.nextRowHint')}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 disabled:opacity-30"
            >
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="translation-inspector-close"
              onClick={onClose}
              aria-label={t('translation.inspector.close')}
              title={t('translation.inspector.close')}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-800"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="mt-1 flex min-w-0 items-center gap-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <code
              className="min-w-0 truncate font-mono text-[9.5px] text-slate-500"
              title={file.sourcePath}
              data-testid="translation-inspector-path"
            >
              {file.sourcePath}
            </code>
            <button
              type="button"
              onClick={copyPath}
              aria-label={t('translation.inspector.copyPath')}
              title={copied ? t('translation.inspector.copied') : t('translation.inspector.copyPath')}
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700"
            >
              {copied ? (
                <CheckIcon className="h-2.5 w-2.5 text-emerald-600" aria-hidden="true" />
              ) : (
                <Copy className="h-2.5 w-2.5" aria-hidden="true" />
              )}
            </button>
          </div>
          <span
            className="min-w-0 max-w-[16rem] shrink-0 truncate text-[9.5px] tabular-nums text-slate-500"
            data-testid="translation-inspector-stats"
            title={
              stats
                ? t('translation.inspector.stats', {
                    total: stats.total,
                    changed: changedCount,
                    reused: stats.reused,
                    translated: stats.translated,
                  })
                : undefined
            }
          >
            {stats
              ? t('translation.inspector.stats', {
                  total: stats.total,
                  changed: changedCount,
                  reused: stats.reused,
                  translated: stats.translated,
                })
              : t('translation.inspector.loading')}
          </span>
          <select
            data-testid="translation-inspector-reviewer"
            aria-label={t('translation.files.assignReviewerAria', { path: file.sourcePath })}
            value={file.reviewer?.userId ?? ''}
            disabled={!canEdit || busy}
            onChange={(event) => onAssignReviewer(file.sourcePath, event.target.value || null)}
            className="h-5 w-fit max-w-[7.5rem] shrink-0 rounded border border-slate-200 bg-white px-1 text-[10px] text-slate-700 focus:border-blue-400 focus:outline-none"
          >
            <option value="">{t('translation.queue.unassigned')}</option>
            {(identity?.users ?? []).map((user) => (
              <option key={user.id} value={user.id}>
                {user.displayName}
              </option>
            ))}
          </select>
        </div>
      </header>

      {/* ---------------------------------------------------------------- tabs */}
      {/* One row owns the view tabs *and* the segment filter: the filter is a child of the
          bilingual view, so it sits on the same baseline instead of opening a second toolbar.
          The preview-mode readout shrinks into the same row as a quiet pill. */}
      {!isAssetMode && !isStructuralMode ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-3">
          <div
            role="tablist"
            aria-label={t('translation.inspector.tabsAria')}
            className="flex items-center gap-0.5"
          >
            {(['changes', 'bilingual', 'quality'] as const).map((entry) => (
              <button
                key={entry}
                type="button"
                role="tab"
                aria-selected={tab === entry}
                data-testid={`translation-inspector-tab-${entry}`}
                onClick={() => setTab(entry)}
                className={`border-b-2 px-1.5 py-1 text-[10.5px] font-medium transition-colors ${
                  tab === entry
                    ? 'border-blue-500 text-blue-800'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                {t(`translation.inspector.tab.${entry}` as MessageKey)}
              </button>
            ))}
          </div>
          {tab === 'bilingual' ? (
            <div
              role="group"
              aria-label={t('translation.inspector.filterAria')}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-slate-100/80 p-0.5"
            >
              {(['all', 'changed', 'alerts'] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={segmentFilter === filter}
                  data-testid={`translation-inspector-filter-${filter}`}
                  onClick={() => setSegmentFilter(filter)}
                  className={`rounded px-1.5 py-px text-[10px] font-medium transition-colors ${
                    segmentFilter === filter
                      ? 'bg-white text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t(`translation.inspector.filter.${filter}` as MessageKey)}
                </button>
              ))}
            </div>
          ) : mode ? (
            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-px text-[9.5px] text-slate-500">
              {t(`translation.inspector.mode.${mode}` as MessageKey)}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* ---------------------------------------------------------------- body */}
      <div
        className="dita-scroller min-h-0 flex-1 overflow-y-auto bg-slate-50/40 p-2.5"
        data-testid="translation-inspector-body"
      >
        {isAssetMode || isStructuralMode ? (
          <p className="mb-1 text-right text-[9.5px] uppercase tracking-wide text-slate-400">
            {mode ? t(`translation.inspector.mode.${mode}` as MessageKey) : null}
          </p>
        ) : null}
        {body()}
      </div>

      {/* -------------------------------------------------------------- footer */}
      <footer className="flex shrink-0 flex-wrap items-center gap-1 border-t border-slate-200 bg-slate-50/70 px-2 py-1.5">
        {menu.primary ? (
          <button
            type="button"
            data-testid={`translation-inspector-action-${menu.primary}`}
            disabled={!canEdit || busy}
            onClick={() => onRowAction(file, menu.primary as RowActionId)}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-px text-[10.5px] font-medium text-slate-800 hover:border-slate-500 hover:bg-white disabled:opacity-40"
          >
            {t(ROW_ACTION_LABEL[menu.primary])}
          </button>
        ) : null}
        {menu.menu.slice(0, 2).map((action) => (
          <button
            key={action}
            type="button"
            data-testid={`translation-inspector-action-${action}`}
            disabled={!canEdit || busy}
            onClick={() => onRowAction(file, action)}
            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-px text-[10.5px] text-slate-600 hover:border-slate-300 disabled:opacity-40"
          >
            {t(ROW_ACTION_LABEL[action])}
          </button>
        ))}
        <button
          type="button"
          data-testid="translation-inspector-open-review"
          disabled={!reviewItemId}
          onClick={() => {
            if (reviewItemId) onOpenFullReview(reviewItemId);
          }}
          className="ml-auto inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
        >
          {t('translation.inspector.openFullReview')}
        </button>
      </footer>
      </div>
    </aside>
  );
}
