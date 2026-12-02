import {
  Activity,
  FileCheck2,
  Gauge,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  ShieldCheck,
  Square,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { formatDuration, formatRelativeTime, useI18n, type MessageKey } from '../i18n/index.js';
import type { IdentityResponse } from '../services/identity-api';
import type {
  TranslationAiReviewReport,
  TranslationDitaOtStatus,
  TranslationItemStatus,
  TranslationItemView,
  TranslationJobStatus,
  TranslationJobView,
  TranslationLinkView,
} from '../services/translation-api.js';
import { useTranslationStore } from '../store/translation-store.js';

const JOB_STATUS_KEYS: Record<TranslationJobStatus, MessageKey> = {
  queued: 'translation.jobStatus.queued',
  running: 'translation.jobStatus.running',
  completed: 'translation.jobStatus.completed',
  completed_with_errors: 'translation.jobStatus.completed_with_errors',
  failed: 'translation.jobStatus.failed',
  cancelled: 'translation.jobStatus.cancelled',
};

const ITEM_STATUS_KEYS: Record<TranslationItemStatus, MessageKey> = {
  queued: 'translation.itemStatus.queued',
  ai_translating: 'translation.itemStatus.ai_translating',
  ai_reviewing: 'translation.itemStatus.ai_reviewing',
  validating: 'translation.itemStatus.validating',
  ready_for_review: 'translation.itemStatus.ready_for_review',
  in_review: 'translation.itemStatus.in_review',
  approved_draft: 'translation.itemStatus.approved_draft',
  checked_in: 'translation.itemStatus.checked_in',
  failed: 'translation.itemStatus.failed',
  cancelled: 'translation.itemStatus.cancelled',
};

const JOB_TONE: Record<TranslationJobStatus, string> = {
  queued: 'border-slate-200 bg-slate-50 text-slate-600',
  running: 'border-blue-200 bg-blue-50 text-blue-700',
  completed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  completed_with_errors: 'border-amber-200 bg-amber-50 text-amber-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-700',
  cancelled: 'border-slate-200 bg-white text-slate-500',
};

const ITEM_TONE: Record<TranslationItemStatus, string> = {
  queued: 'border-slate-200 bg-slate-50 text-slate-600',
  // The three machine stages share one blue: their labels already differ, and a hue per stage turns
  // progress into decoration.
  ai_translating: 'border-blue-200 bg-blue-50 text-blue-700',
  ai_reviewing: 'border-blue-200 bg-blue-50 text-blue-700',
  validating: 'border-blue-200 bg-blue-50 text-blue-700',
  // A human must act: caution ochre. `in_review` may use the stronger end of the same hue.
  ready_for_review: 'border-amber-200 bg-amber-50 text-amber-700',
  in_review: 'border-amber-300 bg-amber-100 text-amber-800',
  approved_draft: 'border-amber-200 bg-amber-50 text-amber-700',
  // Inside the queue each row is a job item, not a matrix row: a checked-in item keeps the
  // checked-green chip instead of the Files table's text-only settled treatment.
  checked_in: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-700',
  cancelled: 'border-slate-200 bg-white text-slate-500',
};

const AI_VERDICT_KEYS: Record<TranslationAiReviewReport['verdict'], MessageKey> = {
  pass: 'translation.aiReview.verdict.pass',
  revise: 'translation.aiReview.verdict.revise',
  skipped: 'translation.aiReview.verdict.skipped',
  error: 'translation.aiReview.verdict.error',
};

const DITAOT_STATUS_KEYS: Record<TranslationDitaOtStatus, MessageKey> = {
  passed: 'translation.ditaOt.status.passed',
  failed: 'translation.ditaOt.status.failed',
  skipped: 'translation.ditaOt.status.skipped',
};

const AI_VERDICT_TONE: Record<TranslationAiReviewReport['verdict'], string> = {
  pass: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  revise: 'border-amber-200 bg-amber-50 text-amber-800',
  skipped: 'border-slate-200 bg-slate-50 text-slate-500',
  error: 'border-rose-200 bg-rose-50 text-rose-700',
};

const DITAOT_TONE: Record<TranslationDitaOtStatus | 'notRun', string> = {
  passed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-700',
  skipped: 'border-slate-200 bg-slate-50 text-slate-500',
  notRun: 'border-slate-200 bg-white text-slate-400',
};

const DITAOT_DOT: Record<TranslationDitaOtStatus | 'notRun', string> = {
  passed: 'bg-emerald-500',
  failed: 'bg-rose-500',
  skipped: 'bg-slate-400',
  notRun: 'bg-slate-300',
};

const REVIEWABLE: readonly TranslationItemStatus[] = [
  'ready_for_review',
  'in_review',
  'approved_draft',
];

/** Phase 20 — left rail filters. `errors` is the "needs a human" bucket, not just `failed`. */
export type QueueJobFilter = 'all' | 'running' | 'errors';

/** Phase 20 — centre pane item filters over the selected job. */
export type QueueItemFilter = 'all' | 'failed' | 'alerts' | 'review';

export type GateState = 'passed' | 'failed' | 'skipped' | 'notRun';

export interface QueueKpis {
  done: number;
  total: number;
  /** 0..1, `null` when the job translated nothing yet (a rate without a denominator is noise). */
  reuseRate: number | null;
  /** 0..1 share of items that cleared deterministic QA and independent AI review. */
  qaAiPassRate: number | null;
  failedItems: number;
  ditaOt: GateState;
}

export function jobIsRunning(job: TranslationJobView): boolean {
  return job.status === 'queued' || job.status === 'running';
}

export function jobHasErrors(job: TranslationJobView): boolean {
  return job.status === 'failed' || job.status === 'completed_with_errors' || job.failedItems > 0;
}

export function matchesJobFilter(job: TranslationJobView, filter: QueueJobFilter): boolean {
  if (filter === 'running') return jobIsRunning(job);
  if (filter === 'errors') return jobHasErrors(job);
  return true;
}

/** An item "alert" is anything a reviewer must read: QA, AI review or the strict gate flagged it. */
export function itemHasAlerts(item: TranslationItemView): boolean {
  return (
    item.qaErrorCount > 0 ||
    item.qaWarningCount > 0 ||
    (item.aiReviewErrorCount ?? 0) > 0 ||
    (item.aiReviewWarningCount ?? 0) > 0 ||
    (item.ditaOtErrorCount ?? 0) > 0 ||
    (item.ditaOtWarningCount ?? 0) > 0 ||
    Boolean((item.error ?? '').trim())
  );
}

export function matchesItemFilter(item: TranslationItemView, filter: QueueItemFilter): boolean {
  if (filter === 'failed') return item.status === 'failed';
  if (filter === 'alerts') return itemHasAlerts(item);
  if (filter === 'review') return REVIEWABLE.includes(item.status);
  return true;
}

export function jobElapsedMs(job: TranslationJobView): number | null {
  if (!job.startedAt) return null;
  const start = Date.parse(job.startedAt);
  if (Number.isNaN(start)) return null;
  const end = job.finishedAt ? Date.parse(job.finishedAt) : Date.now();
  if (Number.isNaN(end)) return null;
  return Math.max(0, end - start);
}

/** The three gates, each reduced to one of the four states the detail pane paints. */
export function describeItemGates(item: TranslationItemView): {
  qa: GateState;
  ai: GateState;
  ditaOt: GateState;
} {
  const pending = item.status === 'queued' || item.status === 'ai_translating';
  const qa: GateState = pending ? 'notRun' : item.qaErrorCount > 0 ? 'failed' : 'passed';
  const ai: GateState = !item.aiReviewVerdict
    ? 'notRun'
    : item.aiReviewVerdict === 'pass'
      ? 'passed'
      : item.aiReviewVerdict === 'skipped'
        ? 'skipped'
        : 'failed';
  const ditaOt: GateState = item.ditaOtStatus ?? 'notRun';
  return { qa, ai, ditaOt };
}

export function computeQueueKpis(job: TranslationJobView, items: readonly TranslationItemView[]): QueueKpis {
  const reused = items.reduce((sum, item) => sum + item.reusedSegments, 0);
  const translated = items.reduce((sum, item) => sum + item.translatedSegments, 0);
  const reuseDenominator = reused + translated;
  const clean = items.filter(
    (item) => item.qaErrorCount === 0 && item.aiReviewVerdict !== 'revise' && item.aiReviewVerdict !== 'error',
  ).length;
  const anyDitaOtFailure = items.some((item) => item.ditaOtStatus === 'failed');
  const ditaOt: GateState = job.validationReport
    ? job.validationReport.status
    : anyDitaOtFailure
      ? 'failed'
      : 'notRun';
  return {
    done: job.completedItems,
    total: job.totalItems,
    reuseRate: reuseDenominator > 0 ? reused / reuseDenominator : null,
    qaAiPassRate: items.length > 0 ? clean / items.length : null,
    failedItems: job.failedItems,
    ditaOt,
  };
}

function percent(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

export interface TranslationQueueTabProps {
  link: TranslationLinkView;
  identity: IdentityResponse | null;
  onOpenReview: (itemId: string) => void;
}

/**
 * Phase 20 — the queue as a three-pane workbench.
 *
 * Phase 16 crammed the job list, the item table, the reviewer select, the "open review" action and
 * multi-line worker logs into one table, so a single stack trace could push every other file off
 * the screen. The workbench now splits those concerns: history on the left, job KPIs plus a clean
 * item list in the middle, and one item's logs, quality gates and actions in the right pane.
 */
export function TranslationQueueTab({ link, identity, onOpenReview }: TranslationQueueTabProps) {
  const { t, locale } = useI18n();
  const jobs = useTranslationStore((state) => state.jobs);
  const jobsLoading = useTranslationStore((state) => state.jobsLoading);
  const jobsError = useTranslationStore((state) => state.jobsError);
  const jobSnapshot = useTranslationStore((state) => state.jobSnapshot);
  const activeJobId = useTranslationStore((state) => state.activeJobId);
  const streaming = useTranslationStore((state) => state.streaming);
  const streamError = useTranslationStore((state) => state.streamError);
  const actionError = useTranslationStore((state) => state.actionError);
  const loadJobs = useTranslationStore((state) => state.loadJobs);
  const openJob = useTranslationStore((state) => state.openJob);
  const cancelJob = useTranslationStore((state) => state.cancelJob);
  const retryFailed = useTranslationStore((state) => state.retryFailed);
  const assignReviewer = useTranslationStore((state) => state.assignReviewer);

  const [jobFilter, setJobFilter] = useState<QueueJobFilter>('all');
  const [itemFilter, setItemFilter] = useState<QueueItemFilter>('all');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(true);

  /**
   * Phase 16 fix — per-item message disclosure. A long worker log (thousands of characters, many
   * lines) used to stretch one table row to a full screen; the detail pane keeps a clamped summary
   * plus a line-count pill and expands into a bounded, scrollable monospace block.
   */
  const [expandedMessages, setExpandedMessages] = useState<ReadonlySet<string>>(() => new Set());
  const toggleMessage = (itemId: string) => {
    setExpandedMessages((previous) => {
      const next = new Set(previous);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  useEffect(() => {
    void loadJobs({ linkId: link.id });
  }, [link.id, loadJobs]);

  /**
   * Live progress: the first non-terminal job of this pair drives the SSE subscription, so
   * opening the queue during a run shows the same items the worker is writing.
   */
  useEffect(() => {
    if (streaming) return;
    const live = jobs.find(jobIsRunning);
    if (!live || live.id === activeJobId) return;
    void openJob(live.id);
  }, [jobs, streaming, activeJobId, openJob]);

  const items = jobSnapshot?.items ?? [];

  /**
   * The detail pane always has a subject: a queue without logs is a wall of statuses. The selection
   * survives a poll round (the snapshot is replaced every second) and resets only when the item
   * genuinely disappears.
   */
  useEffect(() => {
    const next = jobSnapshot?.items ?? [];
    if (next.length === 0) {
      setSelectedItemId((previous) => (previous === null ? previous : null));
      return;
    }
    setSelectedItemId((previous) =>
      previous && next.some((item) => item.id === previous) ? previous : (next[0]?.id ?? null),
    );
  }, [jobSnapshot]);

  const job = jobSnapshot?.job ?? null;
  const kpis = job ? computeQueueKpis(job, items) : null;
  const visibleJobs = jobs.filter((entry) => matchesJobFilter(entry, jobFilter));
  const visibleItems = items.filter((item) => matchesItemFilter(item, itemFilter));
  const selectedItem = items.find((item) => item.id === selectedItemId) ?? null;
  const reviewers = identity?.users ?? [];

  const selectItem = (itemId: string) => {
    setSelectedItemId(itemId);
    setDetailOpen(true);
  };

  const renderJobCard = (entry: TranslationJobView) => {
    const active = entry.id === activeJobId;
    const percentDone =
      entry.totalItems > 0 ? Math.round((entry.completedItems / entry.totalItems) * 100) : 0;
    const elapsed = jobElapsedMs(entry);
    const report = entry.validationReport;
    const ditaOtState: GateState = report ? report.status : 'notRun';
    const ditaOtLabel =
      ditaOtState === 'notRun'
        ? t('translation.queue.detail.gate.notRun')
        : t(DITAOT_STATUS_KEYS[ditaOtState as TranslationDitaOtStatus]);
    return (
      <button
        key={entry.id}
        type="button"
        onClick={() => void openJob(entry.id)}
        data-testid={`translation-job-${entry.id}`}
        aria-current={active ? 'true' : undefined}
        className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
          active
            ? 'border-blue-300 bg-blue-50/70'
            : 'border-slate-200 bg-white hover:border-blue-200 hover:bg-blue-50/40'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[11.5px] font-semibold text-slate-800">
            {t(entry.mode === 'full' ? 'translation.queue.mode.full' : 'translation.queue.mode.incremental')}
          </span>
          <span className="flex items-center gap-1">
            {entry.trigger === 'auto' ? (
              <span
                data-testid="translation-job-auto-badge"
                className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-1.5 py-px text-[9.5px] font-medium text-blue-700"
              >
                {t('translation.queue.autoBadge')}
              </span>
            ) : null}
            <span
              className={`inline-flex items-center rounded border px-1.5 py-[1px] text-[10px] font-medium ${JOB_TONE[entry.status] ?? JOB_TONE.queued}`}
            >
              {t(JOB_STATUS_KEYS[entry.status] ?? 'translation.jobStatus.queued')}
            </span>
          </span>
        </div>
        <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-200">
          <div className="h-full rounded-full bg-blue-500" style={{ width: `${percentDone}%` }} />
        </div>
        <div className="mt-1 flex items-center justify-between gap-1 text-[10px] tabular-nums text-slate-500">
          <span>{t('translation.queue.progress', { done: entry.completedItems, total: entry.totalItems })}</span>
          <span>{formatRelativeTime(entry.createdAt, locale)}</span>
        </div>
        <div className="mt-1 flex items-center gap-1.5 text-[10px] tabular-nums text-slate-500">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${DITAOT_DOT[ditaOtState]}`}
            data-testid={`translation-job-ditaot-${entry.id}`}
            data-state={ditaOtState}
            title={t('translation.queue.detail.ditaOtState', { status: ditaOtLabel })}
          />
          <span className="truncate">{ditaOtLabel}</span>
          {elapsed !== null ? (
            <span className="ml-auto shrink-0 text-slate-400">
              {t('translation.queue.detail.elapsed', { time: formatDuration(elapsed, locale) })}
            </span>
          ) : null}
        </div>
        {entry.failedItems > 0 ? (
          <span className="mt-1 inline-flex items-center gap-0.5 text-[10px] font-medium text-rose-600">
            <TriangleAlert className="h-2.5 w-2.5" aria-hidden="true" />
            {t('translation.queue.failedCount', { count: entry.failedItems })}
          </span>
        ) : null}
      </button>
    );
  };

  /**
   * Phase 16 fix — `item.error` is not always fatal: a row that reached `ready_for_review`,
   * `in_review`, `approved_draft` or `checked_in` keeps the non-fatal assembly warnings the worker
   * collected. Only `failed` is an actual error, so the tone follows the status, not the presence
   * of the string.
   */
  const renderItemMessage = (item: TranslationItemView) => {
    const raw = (item.error ?? '').trim();
    if (!raw) return null;
    const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) return null;
    const isFailure = item.status === 'failed';
    const expanded = expandedMessages.has(item.id);
    const collapsible = lines.length > 1 || raw.length > 140;
    const summary = isFailure
      ? t('translation.queue.itemError', { message: lines[0] ?? raw })
      : t('translation.queue.itemWarning', { message: lines[0] ?? raw });
    const tone = isFailure
      ? 'border-rose-200 bg-rose-50 text-rose-700'
      : 'border-amber-200 bg-amber-50 text-amber-800';
    return (
      <div
        className={`min-w-0 break-words rounded border px-1.5 py-1 text-[10px] leading-snug ${tone}`}
        data-testid={`translation-item-message-${item.id}`}
        data-variant={isFailure ? 'error' : 'warning'}
      >
        {collapsible ? (
          expanded ? (
            <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono">
              {raw}
            </div>
          ) : (
            <div className="flex items-start gap-1">
              <span className="line-clamp-2 min-w-0 break-words">{summary}</span>
              {lines.length > 1 ? (
                <span className="shrink-0 rounded bg-white/70 px-1 font-medium tabular-nums">
                  {isFailure
                    ? t('translation.queue.itemErrorCount', { count: lines.length })
                    : t('translation.queue.itemWarningCount', { count: lines.length })}
                </span>
              ) : null}
            </div>
          )
        ) : (
          <span className="break-words">{summary}</span>
        )}
        {collapsible ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => toggleMessage(item.id)}
            data-testid={`translation-item-message-toggle-${item.id}`}
            className="mt-0.5 rounded-sm font-medium underline underline-offset-2 transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
          >
            {t(expanded ? 'translation.queue.collapseDetail' : 'translation.queue.expandDetail')}
          </button>
        ) : null}
      </div>
    );
  };

  const renderItemRow = (item: TranslationItemView) => {
    const selected = item.id === selectedItemId;
    return (
      <tr
        key={item.id}
        data-testid={`translation-queue-item-${item.id}`}
        data-selected={selected ? 'true' : undefined}
        tabIndex={0}
        aria-selected={selected}
        onClick={() => selectItem(item.id)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          selectItem(item.id);
        }}
        className={`cursor-pointer border-t border-slate-100 outline-none transition-colors focus-visible:bg-blue-50/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 ${
          selected ? 'bg-blue-50/60' : 'hover:bg-slate-50/60'
        }`}
      >
        <td className="min-w-0 px-2 py-1.5">
          <div className="truncate font-mono text-[11.5px] text-slate-800" title={item.sourcePath}>
            {item.sourcePath}
          </div>
          <div className="truncate font-mono text-[10.5px] text-slate-400" title={item.targetPath}>
            {item.targetPath}
          </div>
        </td>
        <td className="whitespace-nowrap px-2 py-1.5">
          <span
            className={`inline-flex items-center rounded border px-1.5 py-[1px] text-[10.5px] font-medium ${ITEM_TONE[item.status] ?? ITEM_TONE.queued}`}
          >
            {item.status === 'ai_reviewing' ? (
              <Loader2 className="mr-0.5 h-2.5 w-2.5 animate-spin" aria-hidden="true" />
            ) : null}
            {t(ITEM_STATUS_KEYS[item.status] ?? 'translation.itemStatus.queued')}
          </span>
          {item.retryCount > 0 ? (
            <span className="ml-1 text-[10px] tabular-nums text-slate-400">
              {t('translation.queue.retryCount', { count: item.retryCount })}
            </span>
          ) : null}
        </td>
        <td className="whitespace-nowrap px-2 py-1.5 text-[10.5px] tabular-nums">
          <span className="inline-flex items-center rounded border border-emerald-200 bg-emerald-50 px-1 py-[1px] font-medium text-emerald-700">
            {t('translation.queue.reused', { count: item.reusedSegments })}
          </span>{' '}
          <span className="inline-flex items-center rounded border border-blue-200 bg-blue-50 px-1 py-[1px] font-medium text-blue-700">
            {t('translation.queue.translated', { count: item.translatedSegments })}
          </span>
        </td>
        <td className="whitespace-nowrap px-2 py-1.5 text-[10.5px] tabular-nums">
          <span
            className={`inline-flex items-center rounded border px-1 py-[1px] font-medium ${
              item.qaErrorCount > 0
                ? 'border-rose-200 bg-rose-50 text-rose-700'
                : 'border-slate-200 bg-slate-50 text-slate-500'
            }`}
          >
            {t('translation.queue.qaErrors', { count: item.qaErrorCount })}
          </span>{' '}
          <span
            className={`inline-flex items-center rounded border px-1 py-[1px] font-medium ${
              item.qaWarningCount > 0
                ? 'border-amber-200 bg-amber-50 text-amber-700'
                : 'border-slate-200 bg-slate-50 text-slate-500'
            }`}
          >
            {t('translation.queue.qaWarnings', { count: item.qaWarningCount })}
          </span>

          {/* Phase 16 — the three gates that decide whether this file is safe to apply. The compact
              chips stay on the row; the right pane spells out each gate with its issue counts. */}
          {(item.qaRepairedCount ?? 0) > 0 ||
          item.aiReviewVerdict ||
          item.ditaOtStatus ? (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {(item.qaRepairedCount ?? 0) > 0 ? (
                <span
                  className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-1 py-[1px] font-medium text-slate-600"
                  data-testid={`translation-item-qa-repaired-${item.id}`}
                >
                  {t('translation.queue.chip.qaRepaired', { count: item.qaRepairedCount ?? 0 })}
                </span>
              ) : null}
              {item.aiReviewVerdict ? (
                <span
                  className={`inline-flex items-center gap-0.5 rounded border px-1 py-[1px] font-medium ${AI_VERDICT_TONE[item.aiReviewVerdict] ?? AI_VERDICT_TONE.skipped}`}
                  data-testid={`translation-item-ai-review-${item.id}`}
                >
                  <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
                  {t('translation.queue.chip.aiReview', {
                    verdict: t(AI_VERDICT_KEYS[item.aiReviewVerdict] ?? AI_VERDICT_KEYS.skipped),
                  })}
                  {(item.aiReviewErrorCount ?? 0) > 0 ? (
                    <span className="tabular-nums">· {item.aiReviewErrorCount}</span>
                  ) : null}
                </span>
              ) : null}
              {item.ditaOtStatus ? (
                <span
                  className={`inline-flex items-center gap-0.5 rounded border px-1 py-[1px] font-medium ${DITAOT_TONE[item.ditaOtStatus] ?? DITAOT_TONE.skipped}`}
                  data-testid={`translation-item-ditaot-${item.id}`}
                >
                  {item.ditaOtStatus === 'failed' && (item.ditaOtErrorCount ?? 0) > 0
                    ? t('translation.queue.chip.ditaOtErrors', {
                        status: t(DITAOT_STATUS_KEYS[item.ditaOtStatus] ?? DITAOT_STATUS_KEYS.skipped),
                        count: item.ditaOtErrorCount ?? 0,
                      })
                    : t('translation.queue.chip.ditaOt', {
                        status: t(DITAOT_STATUS_KEYS[item.ditaOtStatus] ?? DITAOT_STATUS_KEYS.skipped),
                      })}
                </span>
              ) : null}
            </div>
          ) : null}
        </td>
      </tr>
    );
  };

  const renderGateState = (state: GateState) => (
    <span
      className={`inline-flex shrink-0 items-center rounded border px-1.5 py-[1px] text-[10px] font-medium ${DITAOT_TONE[state]}`}
    >
      {t(
        state === 'passed'
          ? 'translation.queue.detail.gate.passed'
          : state === 'failed'
            ? 'translation.queue.detail.gate.failed'
            : state === 'skipped'
              ? 'translation.queue.detail.gate.skipped'
              : 'translation.queue.detail.gate.notRun',
      )}
    </span>
  );

  const renderGateRow = (
    item: TranslationItemView,
    key: 'qa' | 'ai' | 'ditaOt',
    label: MessageKey,
    state: GateState,
    detail: string,
  ) => (
    <li
      key={key}
      className="rounded-md border border-slate-200 bg-white px-2 py-1.5"
      data-testid={`translation-item-gate-${key}-${item.id}`}
      data-state={state}
    >
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] font-medium text-slate-800">{t(label)}</span>
        <span className="ml-auto">{renderGateState(state)}</span>
      </div>
      <p className="mt-0.5 text-[10px] text-slate-500">{detail}</p>
    </li>
  );

  const renderDetail = (item: TranslationItemView) => {
    const gates = describeItemGates(item);
    const aiDetail =
      item.aiReviewVerdict && (item.aiReviewErrorCount ?? 0) + (item.aiReviewWarningCount ?? 0) > 0
        ? `${t(AI_VERDICT_KEYS[item.aiReviewVerdict] ?? AI_VERDICT_KEYS.skipped)} · ${item.aiReviewErrorCount ?? 0} / ${item.aiReviewWarningCount ?? 0}`
        : item.aiReviewVerdict
          ? t(AI_VERDICT_KEYS[item.aiReviewVerdict] ?? AI_VERDICT_KEYS.skipped)
          : t('translation.queue.detail.gate.notRun');
    const ditaOtDetail = item.ditaOtStatus
      ? `${t(DITAOT_STATUS_KEYS[item.ditaOtStatus] ?? DITAOT_STATUS_KEYS.skipped)} · ${item.ditaOtErrorCount ?? 0} / ${item.ditaOtWarningCount ?? 0}`
      : t('translation.queue.detail.gate.notRun');
    return (
      <aside
        className="min-w-0 rounded-lg border border-slate-200 bg-white lg:col-span-2 xl:col-span-1"
        data-testid="translation-queue-detail"
        aria-label={t('translation.queue.detail.title')}
      >
        <div className="flex items-center gap-1.5 border-b border-slate-100 px-2.5 py-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            {t('translation.queue.detail.title')}
          </h3>
          <button
            type="button"
            onClick={() => setDetailOpen(false)}
            aria-label={t('translation.queue.detail.close')}
            title={t('translation.queue.detail.close')}
            data-testid="translation-queue-detail-toggle"
            className="ml-auto rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
          >
            <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-2 px-2.5 py-2">
          <div>
            <p className="break-all font-mono text-[11px] font-medium text-slate-800">
              {item.sourcePath}
            </p>
            <p className="break-all font-mono text-[10px] text-slate-400">{item.targetPath}</p>
          </div>

          <section>
            <h4 className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
              {t('translation.queue.detail.logs')}
            </h4>
            {renderItemMessage(item) ?? (
              <p className="rounded-md border border-dashed border-slate-200 px-2 py-1.5 text-[10.5px] text-slate-500">
                {t('translation.queue.detail.logsEmpty')}
              </p>
            )}
          </section>

          <section>
            <h4 className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
              {t('translation.queue.detail.gates')}
            </h4>
            <ul className="space-y-1">
              {renderGateRow(
                item,
                'qa',
                'translation.queue.detail.gate.qa',
                gates.qa,
                `${item.qaErrorCount} / ${item.qaWarningCount} · ${t('translation.queue.chip.qaRepaired', { count: item.qaRepairedCount ?? 0 })}`,
              )}
              {renderGateRow(item, 'ai', 'translation.queue.detail.gate.ai', gates.ai, aiDetail)}
              {renderGateRow(
                item,
                'ditaOt',
                'translation.queue.detail.gate.ditaOt',
                gates.ditaOt,
                ditaOtDetail,
              )}
            </ul>
          </section>

          <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2">
            <label className="inline-flex items-center gap-1 text-[10.5px] text-slate-500">
              <Users className="h-3 w-3" aria-hidden="true" />
              {t('translation.queue.detail.assignee')}
              <select
                aria-label={t('translation.queue.assignReviewer')}
                value={item.reviewerId ?? ''}
                onChange={(event) => void assignReviewer(item.id, event.target.value || null)}
                className="h-6 rounded border border-slate-200 bg-white px-1 text-[10.5px] text-slate-700 outline-none focus-visible:border-blue-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
              >
                <option value="">{t('translation.queue.unassigned')}</option>
                {reviewers.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.displayName}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => onOpenReview(item.id)}
              data-testid="translation-queue-open-review"
              className="ml-auto rounded-md border border-blue-600 bg-blue-600 px-2 py-0.5 text-[10.5px] font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              {t('translation.queue.openReview')}
            </button>
          </div>
        </div>
      </aside>
    );
  };

  const renderKpi = (label: MessageKey, value: string, testId: string, extra?: ReactNode) => (
    <div
      key={testId}
      className="min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1.5"
      data-testid={testId}
    >
      <p className="truncate text-[10px] uppercase tracking-wide text-slate-500">{t(label)}</p>
      <p className="mt-0.5 text-[13px] font-semibold tabular-nums text-slate-900">{value}</p>
      {extra}
    </div>
  );

  return (
    <div className="space-y-2" data-testid="translation-queue-tab">
      {jobsError ? (
        <p className="rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] text-rose-700">
          {t('translation.error', { message: jobsError })}
        </p>
      ) : null}
      {actionError ? (
        <p className="rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] text-rose-700">
          {t('translation.error', { message: actionError })}
        </p>
      ) : null}
      {streamError ? (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
          {t('translation.queue.streamError', { message: streamError })}
        </p>
      ) : null}

      {jobsLoading && jobs.length === 0 ? (
        <div className="flex items-center gap-2 py-8 text-[12px] text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t('translation.loading')}
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 items-start gap-2.5 ${
            detailOpen
              ? 'lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[260px_minmax(0,1fr)_360px]'
              : 'lg:grid-cols-[260px_minmax(0,1fr)]'
          }`}
        >
          {/* ------------------------------------------------------- history rail */}
          <div className="min-w-0 space-y-1.5" data-testid="translation-queue-history">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              {t('translation.queue.historyTitle')}
            </h3>
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label={t('translation.queue.filterAria')}
              data-testid="translation-queue-job-filter"
            >
              {(
                [
                  ['all', 'translation.queue.filter.all'],
                  ['running', 'translation.queue.filter.running'],
                  ['errors', 'translation.queue.filter.errors'],
                ] as [QueueJobFilter, MessageKey][]
              ).map(([value, key]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={jobFilter === value}
                  data-testid={`translation-queue-job-filter-${value}`}
                  onClick={() => setJobFilter(value)}
                  className={`rounded-full border px-1.5 py-[1px] text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
                    jobFilter === value
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700'
                  }`}
                >
                  {t(key)}
                </button>
              ))}
            </div>
            {jobs.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 bg-white px-3 py-6 text-center text-[11.5px] text-slate-500">
                {t('translation.queue.empty')}
              </p>
            ) : visibleJobs.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 bg-white px-2 py-3 text-center text-[10.5px] text-slate-500">
                {t('translation.queue.filterEmpty')}
              </p>
            ) : (
              visibleJobs.map(renderJobCard)
            )}
          </div>

          {/* ------------------------------------------------------- job workspace */}
          <div className="min-w-0 rounded-lg border border-slate-200 bg-white">
            {!job ? (
              <p className="px-3 py-6 text-center text-[11.5px] text-slate-500">
                {t('translation.queue.selectJob')}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 px-2.5 py-2">
                  <span className="text-[11.5px] font-semibold text-slate-800">
                    {formatRelativeTime(job.createdAt, locale)}
                  </span>
                  <span
                    className={`inline-flex items-center rounded border px-1.5 py-[1px] text-[10px] font-medium ${JOB_TONE[job.status] ?? JOB_TONE.queued}`}
                  >
                    {t(JOB_STATUS_KEYS[job.status] ?? 'translation.jobStatus.queued')}
                  </span>
                  {job.trigger === 'auto' ? (
                    <span
                      data-testid="translation-job-auto-badge"
                      className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-1.5 py-px text-[9.5px] font-medium text-blue-700"
                    >
                      {t('translation.queue.autoBadge')}
                    </span>
                  ) : null}
                  {streaming ? (
                    <span className="inline-flex items-center gap-0.5 rounded border border-blue-200 bg-blue-50 px-1 py-[1px] text-[10px] font-medium text-blue-700">
                      <Activity className="h-2.5 w-2.5 animate-pulse" aria-hidden="true" />
                      {t('translation.queue.live')}
                    </span>
                  ) : null}
                  <div className="ml-auto flex items-center gap-1">
                    {detailOpen ? null : (
                      <button
                        type="button"
                        onClick={() => setDetailOpen(true)}
                        aria-label={t('translation.queue.detail.expand')}
                        title={t('translation.queue.detail.expand')}
                        data-testid="translation-queue-detail-expand"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                      >
                        <PanelRightOpen className="h-2.5 w-2.5" aria-hidden="true" />
                        {t('translation.queue.detail.title')}
                      </button>
                    )}
                    {job.status === 'queued' || job.status === 'running' ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm(t('translation.queue.cancelConfirm'))) {
                            void cancelJob(job.id);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                      >
                        <Square className="h-2.5 w-2.5" aria-hidden="true" />
                        {t('translation.queue.cancel')}
                      </button>
                    ) : null}
                    {job.failedItems > 0 ? (
                      <button
                        type="button"
                        onClick={() => void retryFailed(job.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 transition-colors hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-500"
                      >
                        <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                        {t('translation.queue.retryFailed')}
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Phase 20 — the KPI strip answers "is this job actually finished?" without
                    reading every row: progress, token-free reuse, gate pass rate, strict gate. */}
                {kpis ? (
                  <div
                    className="grid grid-cols-2 gap-1.5 border-b border-slate-100 bg-slate-50/60 px-2.5 py-2 md:grid-cols-4"
                    data-testid="translation-queue-kpi"
                  >
                    {renderKpi(
                      'translation.queue.kpi.progress',
                      t('translation.queue.kpi.progressValue', { done: kpis.done, total: kpis.total }),
                      'translation-queue-kpi-progress',
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full rounded-full bg-blue-500 transition-all"
                          style={{
                            width: `${kpis.total > 0 ? Math.round((kpis.done / kpis.total) * 100) : 0}%`,
                          }}
                        />
                      </div>,
                    )}
                    {renderKpi(
                      'translation.queue.kpi.reuseRate',
                      percent(kpis.reuseRate),
                      'translation-queue-kpi-reuse',
                      <p className="mt-0.5 text-[9.5px] leading-tight text-slate-400">
                        {t('translation.queue.kpi.reuseHint')}
                      </p>,
                    )}
                    {renderKpi(
                      'translation.queue.kpi.qaAiPass',
                      percent(kpis.qaAiPassRate),
                      'translation-queue-kpi-qa-ai',
                    )}
                    {renderKpi(
                      'translation.queue.kpi.ditaOtGate',
                      kpis.failedItems > 0
                        ? t('translation.queue.kpi.failed', { count: kpis.failedItems })
                        : t('translation.queue.kpi.failedZero'),
                      'translation-queue-kpi-ditaot',
                      <div className="mt-1">{renderGateState(kpis.ditaOt)}</div>,
                    )}
                  </div>
                ) : null}

                {/* Phase 16 — the job-level strict gate is a summary, not a toast: it stays visible
                    next to the file table so "passed with 2 auto-repairs" is readable at a glance. */}
                {job.validationReport ? (
                  <div
                    className={`flex flex-wrap items-center gap-1.5 border-b border-slate-100 px-2.5 py-1.5 text-[10.5px] ${
                      job.validationReport.status === 'failed'
                        ? 'bg-rose-50/60'
                        : job.validationReport.status === 'passed'
                          ? 'bg-emerald-50/50'
                          : 'bg-slate-50/60'
                    }`}
                    data-testid="translation-job-validation"
                  >
                    <FileCheck2 className="h-3 w-3 text-slate-500" aria-hidden="true" />
                    <span className="font-semibold text-slate-700">
                      {t('translation.queue.validation.title')}
                    </span>
                    <span
                      className={`inline-flex items-center rounded border px-1 py-[1px] font-medium ${DITAOT_TONE[job.validationReport.status] ?? DITAOT_TONE.skipped}`}
                      data-testid="translation-job-validation-status"
                    >
                      {t(DITAOT_STATUS_KEYS[job.validationReport.status] ?? DITAOT_STATUS_KEYS.skipped)}
                    </span>
                    <span className="tabular-nums text-slate-600">
                      {t('translation.queue.validation.files', {
                        count: job.validationReport.checkedFiles,
                      })}
                    </span>
                    {job.validationReport.repairedFiles > 0 ? (
                      <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-1 py-[1px] font-medium tabular-nums text-slate-600">
                        {t('translation.queue.validation.repaired', {
                          count: job.validationReport.repairedFiles,
                        })}
                      </span>
                    ) : null}
                    {job.validationReport.remainingErrorFiles > 0 ? (
                      <span className="inline-flex items-center rounded border border-rose-200 bg-rose-50 px-1 py-[1px] font-medium tabular-nums text-rose-700">
                        {t('translation.queue.validation.remaining', {
                          count: job.validationReport.remainingErrorFiles,
                        })}
                      </span>
                    ) : null}
                    <span className="tabular-nums text-slate-400">
                      {t('translation.queue.validation.duration', {
                        ms: job.validationReport.durationMs,
                      })}
                    </span>
                    {job.validationReport.reason ? (
                      <span className="min-w-0 truncate text-slate-500">
                        {t('translation.queue.validation.reason', {
                          reason: job.validationReport.reason,
                        })}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                <div
                  className="flex flex-wrap items-center gap-1 border-b border-slate-100 px-2.5 py-1.5"
                  role="group"
                  aria-label={t('translation.queue.itemFilterAria')}
                  data-testid="translation-queue-item-filter"
                >
                  <Gauge className="h-3 w-3 text-slate-400" aria-hidden="true" />
                  {(
                    [
                      ['all', 'translation.queue.itemFilter.all'],
                      ['failed', 'translation.queue.itemFilter.failed'],
                      ['alerts', 'translation.queue.itemFilter.alerts'],
                      ['review', 'translation.queue.itemFilter.review'],
                    ] as [QueueItemFilter, MessageKey][]
                  ).map(([value, key]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={itemFilter === value}
                      data-testid={`translation-queue-item-filter-${value}`}
                      onClick={() => setItemFilter(value)}
                      className={`rounded-full border px-1.5 py-[1px] text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
                        itemFilter === value
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700'
                      }`}
                    >
                      {t(key)}
                    </button>
                  ))}
                  <span className="ml-auto text-[10px] tabular-nums text-slate-400">
                    {t('translation.queue.kpi.progressValue', {
                      done: visibleItems.length,
                      total: items.length,
                    })}
                  </span>
                </div>

                <div className="dita-scroller">
                  <table className="w-full border-collapse text-[11.5px]">
                    <thead>
                      <tr className="bg-slate-50 text-left text-[10.5px] uppercase tracking-wide text-slate-500">
                        <th className="px-2 py-1.5 font-medium">{t('translation.files.colPath')}</th>
                        <th className="px-2 py-1.5 font-medium">{t('translation.files.colStatus')}</th>
                        <th className="px-2 py-1.5 font-medium">{t('translation.queue.items')}</th>
                        <th className="px-2 py-1.5 font-medium">QA</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-3 py-5 text-center text-[11.5px] text-slate-500">
                            {t('translation.queue.noItems')}
                          </td>
                        </tr>
                      ) : visibleItems.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-3 py-5 text-center text-[11.5px] text-slate-500">
                            {t('translation.queue.itemFilter.empty')}
                          </td>
                        </tr>
                      ) : (
                        visibleItems.map(renderItemRow)
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          {/* ------------------------------------------------------- detail pane */}
          {detailOpen ? (
            job ? (
              selectedItem ? (
                renderDetail(selectedItem)
              ) : (
                <aside
                  className="min-w-0 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-6 text-center text-[11px] text-slate-500 lg:col-span-2 xl:col-span-1"
                  data-testid="translation-queue-detail"
                >
                  {t('translation.queue.detail.empty')}
                </aside>
              )
            ) : (
              <aside
                className="min-w-0 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-6 text-center text-[11px] text-slate-500 lg:col-span-2 xl:col-span-1"
                data-testid="translation-queue-detail"
              >
                {t('translation.queue.kpi.empty')}
              </aside>
            )
          ) : null}
        </div>
      )}
    </div>
  );
}
