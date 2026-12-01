/**
 * Right-hand review inspector (Phase 22).
 *
 * Phase 16 stacked every gate card in one long column, below the document and above nothing: a
 * reviewer had to scroll past QA to reach the glossary and past the glossary to find out who owned
 * the file. The inspector answers the three questions separately — `quality` (does this file pass?),
 * `glossary` (which terms must I use?) and `info` (who owns it, what am I looking at?) — inside one
 * resizable pane whose tab defaults to whichever gate is actually red.
 *
 * The tab strip is a view switch, not a data switch: all three panels stay mounted and the inactive
 * ones carry `hidden`, so a QA issue stays in the accessibility tree (and a jump target does not
 * unmount the list the reviewer is about to click).
 */
import type { TranslationQaIssue } from '@dita/core';
import type {
  TranslationAiReviewReport,
  TranslationDitaOtItemReport,
  TranslationGlossaryHitView,
  TranslationLockInfo,
} from '../../services/translation-api.js';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  Languages,
  Loader2,
  PanelRightClose,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  AI_REVIEW_CATEGORY_KEYS,
  CHANGE_TONE,
  DITAOT_STATUS_KEYS,
  type ReviewInspectorTab,
  type Translator,
} from './review-shared.js';

export interface ReviewInspectorPanelProps {
  t: Translator;
  glossaryHits: TranslationGlossaryHitView[];
  issues: TranslationQaIssue[];
  errorCount: number;
  warningCount: number;
  onInsertTerm: (hit: TranslationGlossaryHitView) => void;
  onSelectSegment: (segmentId: string) => void;
  onClose: () => void;
  aiReview: TranslationAiReviewReport | null;
  ditaOtReport: TranslationDitaOtItemReport | null;
  validatingStrict: boolean;
  onRerunStrict: () => void;
  /* Phase 22 — tab, size and metadata. */
  tab: ReviewInspectorTab;
  onTabChange: (tab: ReviewInspectorTab) => void;
  width: number;
  onWidthChange: (width: number) => void;
  /** Below 1024px the pane floats over the columns instead of shrinking them. */
  overlay: boolean;
  /** Jump to a segment and prefill the AI refine instruction — never auto-sends. */
  onRefineIssue?: (segmentId: string, instruction: string) => void;
  reviewerId: string | null;
  reviewerOptions: Array<{ id: string; displayName: string }>;
  canAssignReviewer: boolean;
  onAssignReviewer: (reviewerId: string | null) => void;
  lock: TranslationLockInfo | null;
  sourceLang: string | null;
  targetLang: string | null;
  branch: string;
  sourcePath: string;
  targetPath: string;
  onOpenTargetEditor: (() => void) | null;
}

const TABS: Array<{
  id: ReviewInspectorTab;
  labelKey:
    | 'translation.review.inspectorTab.quality'
    | 'translation.review.inspectorTab.glossary'
    | 'translation.review.inspectorTab.info';
  Icon: typeof ShieldCheck;
}> = [
  { id: 'quality', labelKey: 'translation.review.inspectorTab.quality', Icon: ShieldCheck },
  { id: 'glossary', labelKey: 'translation.review.inspectorTab.glossary', Icon: Languages },
  { id: 'info', labelKey: 'translation.review.inspectorTab.info', Icon: Info },
];

function Card({
  title,
  aside,
  children,
  testId,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white" data-testid={testId}>
      <div className="flex items-center gap-1.5 border-b border-slate-200 bg-slate-50/70 px-2 py-1">
        <h2 className="text-[11.5px] font-semibold text-slate-700">{title}</h2>
        {aside ? <span className="ml-auto flex items-center gap-1">{aside}</span> : null}
      </div>
      <div className="space-y-1.5 p-1.5 text-[11px]">{children}</div>
    </section>
  );
}

/** One of the three compact gate summaries; the colour is the whole message. */
function SummaryCard({
  label,
  value,
  tone,
  testId,
}: {
  label: string;
  value: string;
  tone: 'ok' | 'warn' | 'error' | 'muted';
  testId: string;
}) {
  const toneClass = {
    ok: 'border-emerald-200 bg-emerald-50/80 text-emerald-700',
    warn: 'border-amber-200 bg-amber-50/80 text-amber-700',
    error: 'border-rose-200 bg-rose-50/80 text-rose-700',
    muted: 'border-slate-200 bg-slate-50 text-slate-500',
  }[tone];
  return (
    <div
      data-testid={testId}
      data-tone={tone}
      className={`rounded-lg border px-1.5 py-1 text-center ${toneClass}`}
    >
      <div className="text-[9.5px] font-medium uppercase tracking-wide opacity-75">{label}</div>
      <div className="truncate text-[11.5px] font-semibold">{value}</div>
    </div>
  );
}

function formatPath(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

export function ReviewInspectorPanel({
  t,
  glossaryHits,
  issues,
  errorCount,
  warningCount,
  onInsertTerm,
  onSelectSegment,
  onClose,
  aiReview,
  ditaOtReport,
  validatingStrict,
  onRerunStrict,
  tab,
  onTabChange,
  width,
  onWidthChange,
  overlay,
  onRefineIssue,
  reviewerId,
  reviewerOptions,
  canAssignReviewer,
  onAssignReviewer,
  lock,
  sourceLang,
  targetLang,
  branch,
  sourcePath,
  targetPath,
  onOpenTargetEditor,
}: ReviewInspectorPanelProps) {
  const reviewerName =
    reviewerOptions.find((user) => user.id === reviewerId)?.displayName ?? null;
  const lockLabel = lock
    ? lock.isMine
      ? t('translation.review.lockedMine')
      : t('translation.review.lockedBy', {
          name: lock.userName || lock.userId || t('lock.state.other'),
        })
    : t('translation.review.lockFree');

  const aiTone = aiReview
    ? aiReview.verdict === 'pass'
      ? 'ok'
      : aiReview.verdict === 'revise'
        ? 'warn'
        : aiReview.verdict === 'error'
          ? 'error'
          : 'muted'
    : 'muted';
  const ditaOtTone = ditaOtReport
    ? ditaOtReport.status === 'passed'
      ? 'ok'
      : ditaOtReport.status === 'failed'
        ? 'error'
        : 'muted'
    : 'muted';
  const qaTone = errorCount > 0 ? 'error' : warningCount > 0 ? 'warn' : 'ok';

  /* The tab badge counts *gates*, not QA issues: a clean QA report with a failed DITA-OT run is
     exactly the case this dot exists for, so 0 issues can still be a red badge. */
  const qualityBadgeTone: 'error' | 'warn' | null =
    errorCount > 0 || aiTone === 'error' || ditaOtTone === 'error'
      ? 'error'
      : warningCount > 0 || aiTone === 'warn'
        ? 'warn'
        : null;
  const qualityBadgeCount =
    errorCount > 0 || warningCount > 0
      ? errorCount + warningCount
      : qualityBadgeTone === 'error'
        ? 1
        : qualityBadgeTone === 'warn'
          ? 1
          : 0;

  /* Resize by dragging the left edge; the pane grows as the pointer moves left. */
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const onMove = (moveEvent: PointerEvent) => {
      onWidthChange(startWidth + (startX - moveEvent.clientX));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const containerClass = overlay
    ? 'fixed inset-y-0 right-0 z-40 flex w-[340px] max-w-[92vw] flex-col border-l border-slate-200 bg-white shadow-2xl shadow-slate-900/20'
    : 'relative flex shrink-0 flex-col border-l border-slate-200 bg-white';

  return (
    <aside
      data-testid="review-inspector"
      data-tab={tab}
      aria-label={t('translation.review.inspectorTabsAria')}
      style={overlay ? undefined : { width }}
      className={containerClass}
    >
      {overlay ? null : (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('translation.review.inspectorResize')}
          data-testid="review-inspector-resize"
          onPointerDown={startResize}
          className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-blue-500/20"
        />
      )}

      {/* Tab strip + single close affordance. */}
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-slate-200 bg-slate-50/80 px-1.5">
        <div
          role="tablist"
          aria-label={t('translation.review.inspectorTabsAria')}
          className="flex items-center gap-0.5"
        >
          {TABS.map(({ id, labelKey, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`review-inspector-tab-${id}`}
                onClick={() => onTabChange(id)}
                className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                  active
                    ? 'bg-white text-blue-700 shadow-sm ring-1 ring-inset ring-blue-200'
                    : 'text-slate-500 hover:bg-white/70 hover:text-slate-800'
                }`}
              >
                <Icon className="h-3 w-3" aria-hidden="true" />
                {t(labelKey)}
                {id === 'quality' && qualityBadgeCount > 0 ? (
                  <span
                    data-testid="review-inspector-quality-badge"
                    data-tone={qualityBadgeTone}
                    className={`ml-0.5 rounded px-1 font-mono text-[9.5px] ${
                      qualityBadgeTone === 'error'
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {qualityBadgeCount}
                  </span>
                ) : null}
                {id === 'glossary' && glossaryHits.length > 0 ? (
                  <span className="ml-0.5 rounded bg-slate-200 px-1 font-mono text-[9.5px] text-slate-600">
                    {glossaryHits.length}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          data-testid="review-inspector-close"
          onClick={onClose}
          title={t('translation.review.inspectorClose')}
          aria-label={t('translation.review.inspectorClose')}
          className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700"
        >
          <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="dita-scroller min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
        {/* ---------------------------------------------------------------- quality */}
        <div
          data-testid="review-inspector-quality"
          hidden={tab !== 'quality'}
          className="space-y-2"
        >
          <div className="grid grid-cols-3 gap-1.5">
            <SummaryCard
              testId="review-quality-summary-qa"
              label={t('translation.review.qualitySummary.qa')}
              value={
                errorCount + warningCount === 0
                  ? t('translation.review.qualitySummary.clean')
                  : t('translation.review.qualitySummary.issues', {
                      errors: errorCount,
                      warnings: warningCount,
                    })
              }
              tone={qaTone}
            />
            <SummaryCard
              testId="review-quality-summary-ai"
              label={t('translation.review.qualitySummary.ai')}
              value={
                aiReview
                  ? t(`translation.aiReview.verdict.${aiReview.verdict}` as never)
                  : t('translation.review.qualitySummary.pending')
              }
              tone={aiTone}
            />
            <SummaryCard
              testId="review-quality-summary-ditaot"
              label={t('translation.review.qualitySummary.ditaot')}
              value={
                ditaOtReport
                  ? t(DITAOT_STATUS_KEYS[ditaOtReport.status])
                  : t('translation.review.qualitySummary.pending')
              }
              tone={ditaOtTone}
            />
          </div>

          <Card title={t('translation.review.qaIssues')}>
            {/* The list container always exists so a passing gate keeps its live region address. */}
            <div data-testid="review-qa-list">
              {issues.length === 0 ? (
                <p className="text-slate-400">{t('translation.review.qaClean')}</p>
              ) : (
                <ul className="space-y-1">
                {issues.map((issue, index) => (
                  <li key={`${issue.segmentId}-${issue.code}-${index}`}>
                    <button
                      type="button"
                      data-testid={`review-qa-issue-${index}`}
                      data-severity={issue.severity}
                      onClick={() => issue.segmentId && onSelectSegment(issue.segmentId)}
                      className="flex w-full items-start gap-1 rounded px-1 py-0.5 text-left transition-colors hover:bg-slate-50"
                    >
                      {issue.severity === 'error' ? (
                        <XCircle
                          className="mt-[1px] h-3 w-3 shrink-0 text-rose-600"
                          aria-hidden="true"
                        />
                      ) : (
                        <AlertTriangle
                          className="mt-[1px] h-3 w-3 shrink-0 text-amber-600"
                          aria-hidden="true"
                        />
                      )}
                      <span className="min-w-0 flex-1 leading-snug text-slate-700">
                        {issue.message}
                      </span>
                    </button>
                  </li>
                ))}
                </ul>
              )}
            </div>
          </Card>

          <Card
            title={t('translation.review.aiReviewTitle')}
            testId="review-ai-review"
            aside={
              aiReview ? (
                <>
                  <span
                    data-testid="review-ai-verdict"
                    className={`rounded border px-1 py-[0.5px] text-[10px] font-medium ${
                      aiReview.verdict === 'pass' ? CHANGE_TONE.added : CHANGE_TONE.modified
                    }`}
                  >
                    {t(`translation.aiReview.verdict.${aiReview.verdict}` as never)}
                  </span>
                  {aiReview.stale ? (
                    <span
                      data-testid="review-ai-stale"
                      className={`rounded border px-1 py-[0.5px] text-[10px] font-medium ${CHANGE_TONE.unchanged}`}
                    >
                      {t('translation.aiReview.stale')}
                    </span>
                  ) : null}
                </>
              ) : null
            }
          >
            {!aiReview ? (
              <p className="text-slate-400">{t('translation.review.aiReviewEmpty')}</p>
            ) : (
              <>
                <p className="text-[10.5px] text-slate-500">
                  <span className="font-mono text-slate-600">{aiReview.model}</span>{' '}
                  {aiReview.isDedicatedModel
                    ? t('translation.review.aiReviewDedicated')
                    : t('translation.review.aiReviewInherited')}
                </p>
                <p
                  data-testid="review-ai-qa-stats"
                  className="font-mono text-[10.5px] text-slate-500"
                >
                  {t('translation.review.aiReviewQaStats', {
                    initial: aiReview.initialQaErrors,
                    remaining: aiReview.remainingQaErrors,
                  })}
                </p>
                <p data-testid="review-ai-summary" className="leading-relaxed text-slate-700">
                  {aiReview.summary}
                </p>
                {aiReview.issues.length === 0 ? (
                  <p className="text-slate-400">{t('translation.review.aiReviewIssuesEmpty')}</p>
                ) : (
                  <ul className="space-y-1">
                    {aiReview.issues.map((issue, index) => (
                      <li
                        key={`${issue.segmentId}-${index}`}
                        className="rounded border border-slate-200 bg-slate-50/60 p-1"
                      >
                        <button
                          type="button"
                          data-testid={`review-ai-issue-${index}`}
                          onClick={() => onSelectSegment(issue.segmentId)}
                          className="flex w-full items-start gap-1 text-left"
                        >
                          {issue.severity === 'error' ? (
                            <AlertTriangle
                              className="mt-[1px] h-3 w-3 shrink-0 text-rose-600"
                              aria-hidden="true"
                            />
                          ) : (
                            <Info
                              className="mt-[1px] h-3 w-3 shrink-0 text-amber-600"
                              aria-hidden="true"
                            />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                              {t(AI_REVIEW_CATEGORY_KEYS[issue.category])}
                            </span>
                            <span className="block leading-snug text-slate-700">
                              {issue.message}
                            </span>
                            {issue.suggestion ? (
                              <span className="mt-0.5 block leading-snug text-slate-500">
                                {issue.suggestion}
                              </span>
                            ) : null}
                          </span>
                        </button>
                        {issue.segmentId && onRefineIssue ? (
                          <button
                            type="button"
                            data-testid={`review-ai-issue-refine-${index}`}
                            onClick={() =>
                              onRefineIssue(
                                issue.segmentId,
                                issue.suggestion
                                  ? `${issue.message} — ${issue.suggestion}`
                                  : issue.message,
                              )
                            }
                            className="mt-1 inline-flex h-6 items-center gap-1 rounded-md border border-blue-200 bg-white px-1.5 text-[10.5px] font-medium text-blue-700 transition-colors hover:bg-blue-50"
                          >
                            <Sparkles className="h-3 w-3" aria-hidden="true" />
                            {t('translation.review.aiRefineIssue')}
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Card>

          <Card
            title={t('translation.review.ditaOtTitle')}
            testId="review-ditaot"
            aside={
              ditaOtReport ? (
                <button
                  type="button"
                  data-testid="review-rerun-strict"
                  disabled={validatingStrict}
                  onClick={onRerunStrict}
                  className="inline-flex h-5 items-center gap-1 rounded border border-slate-200 bg-white px-1.5 text-[10.5px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {validatingStrict ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  )}
                  {validatingStrict
                    ? t('translation.review.ditaOtRunning')
                    : t('translation.review.ditaOtRerun')}
                </button>
              ) : null
            }
          >
            {!ditaOtReport ? (
              <p className="text-slate-400">{t('translation.review.ditaOtEmpty')}</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1">
                  <span
                    data-testid="review-ditaot-status"
                    className={`rounded border px-1.5 py-[0.5px] text-[10px] font-medium ${
                      ditaOtReport.status === 'passed'
                        ? CHANGE_TONE.added
                        : ditaOtReport.status === 'failed'
                          ? CHANGE_TONE.deleted
                          : CHANGE_TONE.unchanged
                    }`}
                  >
                    {t(DITAOT_STATUS_KEYS[ditaOtReport.status])}
                  </span>
                  {ditaOtReport.repaired ? (
                    <span
                      data-testid="review-ditaot-repaired"
                      className={`rounded border px-1.5 py-[0.5px] text-[10px] font-medium ${CHANGE_TONE.added}`}
                    >
                      {t('translation.review.ditaOtRepaired')}
                    </span>
                  ) : null}
                  {ditaOtReport.stale ? (
                    <span
                      data-testid="review-ditaot-stale"
                      className={`rounded border px-1.5 py-[0.5px] text-[10px] font-medium ${CHANGE_TONE.unchanged}`}
                    >
                      {t('translation.review.ditaOtStale')}
                    </span>
                  ) : null}
                  <span data-testid="review-ditaot-counts" className="font-mono text-[10px] text-slate-500">
                    {t('translation.review.ditaOtCounts', {
                      errors: ditaOtReport.errorCount,
                      warnings: ditaOtReport.warningCount,
                    })}
                  </span>
                </div>
                {ditaOtReport.reason ? (
                  <p data-testid="review-ditaot-reason" className="leading-snug text-slate-500">
                    {t('translation.review.ditaOtReason', { reason: ditaOtReport.reason })}
                  </p>
                ) : null}
                {ditaOtReport.diagnostics.length === 0 ? (
                  <p className="text-slate-400">{t('translation.review.ditaOtNoDiagnostics')}</p>
                ) : (
                  <ul className="space-y-1">
                    {ditaOtReport.diagnostics.map((diagnostic, index) => (
                      <li
                        key={`${diagnostic.message}-${index}`}
                        data-testid={`review-ditaot-diagnostic-${index}`}
                        className="rounded border border-slate-200 bg-slate-50/60 px-1 py-0.5 font-mono text-[10px] leading-snug text-slate-600"
                      >
                        {diagnostic.code ? (
                          <span className="mr-1 font-semibold text-slate-700">{diagnostic.code}</span>
                        ) : null}
                        {diagnostic.line ? (
                          <span className="mr-1 text-slate-500">
                            {diagnostic.line}
                            {diagnostic.column ? `:${diagnostic.column}` : ''}
                          </span>
                        ) : null}
                        {diagnostic.message}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Card>
        </div>

        {/* --------------------------------------------------------------- glossary */}
        <div
          data-testid="review-inspector-glossary"
          hidden={tab !== 'glossary'}
          className="space-y-1.5"
        >
          <p className="text-[10.5px] text-slate-500">
            {t('translation.review.glossaryMatched', { count: glossaryHits.length })}
          </p>
          <div data-testid="review-glossary-hits" className="space-y-1.5">
            {glossaryHits.length === 0 ? (
              <p className="text-[11px] text-slate-400">{t('translation.review.glossaryNone')}</p>
            ) : (
              glossaryHits.map((hit) => (
                <div
                  key={hit.termId}
                  data-testid={`review-glossary-${hit.termId}`}
                  className="rounded-lg border border-slate-200 bg-white p-1.5 text-[11px]"
                >
                  <div className="flex items-center gap-1">
                    <span className="font-semibold text-slate-700">{hit.sourceTerm}</span>
                    <span className="text-slate-400">→</span>
                    <span className="font-medium text-blue-700">{hit.targetTerm}</span>
                    {hit.forbiddenTargets.length > 0 ? (
                      <span className="ml-auto rounded border border-rose-200 bg-rose-50 px-1 text-[9.5px] font-medium text-rose-700">
                        {t('translation.review.dnt')}
                      </span>
                    ) : null}
                  </div>
                  {hit.forbiddenTargets.length > 0 ? (
                    <p className="mt-0.5 font-mono text-[10px] text-rose-600">
                      {hit.forbiddenTargets.join(' / ')}
                    </p>
                  ) : null}
                  {hit.contextNote ? (
                    <p className="mt-0.5 leading-snug text-slate-500">
                      <span className="text-slate-400">{t('translation.review.contextNote')}</span>{' '}
                      {hit.contextNote}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    data-testid={`review-insert-${hit.termId}`}
                    onClick={() => onInsertTerm(hit)}
                    className="mt-1 inline-flex h-5 items-center rounded border border-blue-200 bg-blue-50 px-1.5 text-[10.5px] font-medium text-blue-700 transition-colors hover:bg-blue-100"
                  >
                    {/* Phase 16 testid kept as an alias so older suites keep resolving. */}
                    <span data-testid={`review-insert-term-${hit.termId}`}>
                      {t('translation.review.insert')}
                    </span>
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* ------------------------------------------------------------------- info */}
        <div
          data-testid="review-inspector-info"
          hidden={tab !== 'info'}
          className="space-y-2 text-[11px]"
        >
          <Card title={t('translation.review.infoReviewer')}>
            {canAssignReviewer ? (
              <select
                data-testid="review-assign-reviewer"
                aria-label={t('translation.review.assignReviewerAria')}
                value={reviewerId ?? ''}
                onChange={(event) => onAssignReviewer(event.target.value || null)}
                className="h-6 w-full rounded border border-slate-200 bg-white px-1 text-[11px] font-medium text-slate-700 focus-visible:border-blue-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
              >
                <option value="">{t('translation.review.infoUnassigned')}</option>
                {reviewerOptions.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.displayName}
                  </option>
                ))}
              </select>
            ) : (
              <span
                data-testid="review-assign-reviewer"
                title={t('translation.review.assignReviewerAria')}
                className="inline-flex items-center rounded border border-slate-200 bg-white px-1 py-[1px] text-[11px] font-medium text-slate-600"
              >
                {reviewerName ?? t('translation.review.infoUnassigned')}
              </span>
            )}
          </Card>

          <Card title={t('translation.review.infoLock')}>
            <div data-testid="review-info-lock" className="space-y-0.5">
              <p
                className={`font-medium ${
                  lock ? (lock.isMine ? 'text-blue-700' : 'text-rose-700') : 'text-slate-500'
                }`}
              >
                {lockLabel}
              </p>
              {lock?.lockedAt ? (
                <p className="font-mono text-[10px] text-slate-400">
                  {t('translation.review.infoLockedAt', { time: lock.lockedAt })}
                </p>
              ) : null}
            </div>
          </Card>

          <Card title={t('translation.review.infoLanguagePair')}>
            <dl className="space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-400">{t('translation.review.infoLanguagePair')}</dt>
                <dd data-testid="review-info-language-pair" className="font-mono text-slate-700">
                  {sourceLang ?? '—'} → {targetLang ?? '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-400">{t('translation.review.infoBranch')}</dt>
                <dd className="font-mono text-slate-700">{branch}</dd>
              </div>
            </dl>
          </Card>

          <Card title={t('translation.review.infoPaths')}>
            <p data-testid="review-info-source-path" className="break-all font-mono text-[10.5px] text-slate-500">
              {sourcePath}
            </p>
            <p data-testid="review-info-target-path" className="break-all font-mono text-[10.5px] text-blue-700">
              {targetPath}
            </p>
            <p className="truncate text-[10px] text-slate-400">{formatPath(targetPath)}</p>
          </Card>

          {onOpenTargetEditor ? (
            <button
              type="button"
              data-testid="review-info-open-editor"
              onClick={onOpenTargetEditor}
              className="inline-flex h-6 w-full items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
            >
              {t('translation.review.infoOpenEditor')}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : (
            <p className="flex items-center gap-1 text-[10.5px] text-slate-400">
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              {t('translation.review.appliedHint', { path: targetPath })}
            </p>
          )}
        </div>
      </div>
    </aside>
  );
}
