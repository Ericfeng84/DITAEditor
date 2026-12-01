/**
 * In-pane toolbar above the segment list (Phase 22).
 *
 * Everything that used to live in the header's `review-subbar` and re-flowed the whole page now
 * belongs to the document pane it actually filters: segment filters, the disclosure controls of the
 * current view, the lock toggle, and one quality pill.
 *
 * The quality pill is the single gate readout on purpose. Phase 16 had three independent bad numbers
 * (QA badge, AI verdict pill, DITA-OT pill) competing in the header, so a reviewer could not tell
 * whether the file was deliverable. One pill answers that ("0", "3 warnings", "2 errors") and opens
 * the inspector `quality` tab, where the three gates are broken down.
 */
import { Lock, ShieldAlert, ShieldCheck, TriangleAlert } from 'lucide-react';
import type { TagDisplayMode } from '../../editor/visual/tag-display-mode.js';
import { TagModeSwitch } from '../../editor/visual/TagModeSwitch.js';
import type {
  TranslationAiReviewReport,
  TranslationDitaOtStatus,
  TranslationLockInfo,
} from '../../services/translation-api.js';
import type {
  ReviewInspectorTab,
  ReviewViewMode,
  SegmentFilter,
  Translator,
} from './review-shared.js';

export interface SegmentFilterCounts {
  all: number;
  changed: number;
  qa: number;
  edited: number;
}

export interface SegmentFilterBarProps {
  t: Translator;
  filter: SegmentFilter;
  counts: SegmentFilterCounts;
  /** Same three-state disclosure as the visual editor, bound to the read-only preference. */
  tagMode: TagDisplayMode;
  viewMode: ReviewViewMode;
  order: 'targetTop' | 'sourceTop';
  primary: 'target' | 'source';
  onFilterChange: (filter: SegmentFilter) => void;
  onTagModeChange: (mode: TagDisplayMode) => void;
  onOrderChange: (order: 'targetTop' | 'sourceTop') => void;
  onPrimaryChange: (primary: 'target' | 'source') => void;
  /** Phase 22 — current target-file lock; `null` when the reviewer has not locked it yet. */
  lock?: TranslationLockInfo | null;
  /** Live QA gate, mirrored from the inspector so the pill and the cards can never disagree. */
  errorCount?: number;
  warningCount?: number;
  /**
   * Phase 22 review finding: the gate is *three* gates. Live QA can be perfectly clean while the
   * reviewer demanded a rewrite or DITA-OT rejected the file, so the pill has to read all of them or
   * it turns green on an undeliverable document.
   */
  aiVerdict?: TranslationAiReviewReport['verdict'] | null;
  ditaOtStatus?: TranslationDitaOtStatus | null;
  onOpenInspectorTab?: (tab: ReviewInspectorTab) => void;
}

const FILTERS: Array<{ id: SegmentFilter; labelKey: 'translation.review.filterAll' | 'translation.review.filterChanged' | 'translation.review.filterQa' | 'translation.review.filterEdited' }> = [
  { id: 'all', labelKey: 'translation.review.filterAll' },
  { id: 'changed', labelKey: 'translation.review.filterChanged' },
  { id: 'qa', labelKey: 'translation.review.filterQa' },
  { id: 'edited', labelKey: 'translation.review.filterEdited' },
];

const SEGMENTED = 'inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5';
const SEGMENT_BUTTON =
  'inline-flex h-6 items-center rounded-md px-1.5 text-[11px] font-medium transition-colors';

function segmentedClass(active: boolean): string {
  return `${SEGMENT_BUTTON} ${
    active ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
  }`;
}

export function SegmentFilterBar({
  t,
  filter,
  counts,
  tagMode,
  viewMode,
  order,
  primary,
  onFilterChange,
  onTagModeChange,
  onOrderChange,
  onPrimaryChange,
  lock = null,
  errorCount = 0,
  warningCount = 0,
  aiVerdict = null,
  ditaOtStatus = null,
  onOpenInspectorTab,
}: SegmentFilterBarProps) {
  const lockLabel = !lock
    ? t('translation.review.lockFree')
    : lock.isMine
      ? t('translation.review.lockedMine')
      : t('translation.review.lockedBy', { name: lock.userName ?? lock.userId });
  /* One verdict for three gates: a hard failure beats a soft one, and a soft one beats the
   * absence of QA numbers (a clean QA report says nothing about DITA-OT or the reviewer). */
  const hasError = errorCount > 0 || ditaOtStatus === 'failed' || aiVerdict === 'error';
  const hasWarn = !hasError && (warningCount > 0 || aiVerdict === 'revise');
  const gateState: 'error' | 'warn' | 'pass' = hasError ? 'error' : hasWarn ? 'warn' : 'pass';
  const gateTone =
    gateState === 'error'
      ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
      : gateState === 'warn'
        ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
        : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100';
  const GateIcon = gateState === 'error' ? ShieldAlert : gateState === 'warn' ? TriangleAlert : ShieldCheck;
  /* QA counts win the label when they exist (they are the actionable number); otherwise the pill
   * names whichever non-QA gate is blocking delivery. */
  const gateLabel =
    errorCount > 0 || warningCount > 0
      ? null
      : ditaOtStatus === 'failed'
        ? t('translation.review.qualityGateDitaOtFailed')
        : aiVerdict === 'error'
          ? t('translation.review.qualityGateAiError')
          : aiVerdict === 'revise'
            ? t('translation.review.qualityGateAiRevise')
            : t('translation.review.qualityGateClean');

  return (
    <div
      data-testid="review-segment-filter-bar"
      className="flex h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-200 bg-white px-3"
    >
      <div
        role="group"
        aria-label={t('translation.review.filterLabel')}
        className={SEGMENTED}
      >
        {FILTERS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={segmentedClass(filter === entry.id)}
            data-testid={`review-filter-${entry.id}`}
            aria-pressed={filter === entry.id}
            onClick={() => onFilterChange(entry.id)}
          >
            {t(entry.labelKey)}
            <span
              className={`ml-0.5 font-mono text-[10px] ${
                filter === entry.id ? 'text-slate-300' : 'text-slate-400'
              }`}
            >
              {counts[entry.id]}
            </span>
          </button>
        ))}
      </div>

      {/* Tag disclosure is redundant in the raw XML diff and off-message in the immersive
          reading surface, which shows the published document (Phase 21 Q2). */}
      {viewMode === 'xmlDiff' || viewMode === 'hoverReading' ? null : (
        <TagModeSwitch tagDisplayMode={tagMode} onChangeTagDisplayMode={onTagModeChange} />
      )}

      {viewMode === 'stacked' ? (
        <div className={SEGMENTED} role="group">
          <button
            type="button"
            className={segmentedClass(order === 'targetTop')}
            data-testid="review-order-target-top"
            aria-pressed={order === 'targetTop'}
            onClick={() => onOrderChange('targetTop')}
          >
            {t('translation.review.targetOnTop')}
          </button>
          <button
            type="button"
            className={segmentedClass(order === 'sourceTop')}
            data-testid="review-order-source-top"
            aria-pressed={order === 'sourceTop'}
            onClick={() => onOrderChange('sourceTop')}
          >
            {t('translation.review.sourceOnTop')}
          </button>
        </div>
      ) : null}

      {viewMode === 'hoverReading' ? (
        <div className={SEGMENTED} role="group">
          <button
            type="button"
            className={segmentedClass(primary === 'target')}
            data-testid="review-primary-target"
            aria-pressed={primary === 'target'}
            onClick={() => onPrimaryChange('target')}
          >
            {t('translation.review.primaryTarget')}
          </button>
          <button
            type="button"
            className={segmentedClass(primary === 'source')}
            data-testid="review-primary-source"
            aria-pressed={primary === 'source'}
            onClick={() => onPrimaryChange('source')}
          >
            {t('translation.review.primarySource')}
          </button>
        </div>
      ) : null}

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="review-lock"
          data-mine={lock?.isMine ? 'true' : 'false'}
          title={lockLabel}
          onClick={() => onOpenInspectorTab?.('info')}
          className={`inline-flex h-6 items-center gap-1 rounded-lg border px-1.5 text-[11px] font-medium transition-colors ${
            lock
              ? lock.isMine
                ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                : 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
              : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-100'
          }`}
        >
          <Lock className="h-3 w-3" aria-hidden="true" />
          <span className="max-w-[11rem] truncate">{lockLabel}</span>
        </button>

        <button
          type="button"
          data-testid="review-quality-pill"
          data-state={gateState}
          aria-label={
            gateLabel
              ? t('translation.review.qualityGateAriaStatus', { status: gateLabel })
              : t('translation.review.qualityGateAria', {
                  errors: errorCount,
                  warnings: warningCount,
                })
          }
          title={t('translation.review.qualityGate')}
          onClick={() => onOpenInspectorTab?.('quality')}
          className={`inline-flex h-6 items-center gap-1 rounded-lg border px-1.5 text-[11px] font-medium transition-colors ${gateTone}`}
        >
          <GateIcon className="h-3 w-3" aria-hidden="true" />
          {gateLabel ? <span>{gateLabel}</span> : null}
          {/* The two counters stay separately addressable: Phase 16 suites read them directly and
              a reviewer needs to know which gate is red, not just that one is. */}
          {errorCount > 0 ? (
            <span data-testid="review-qa-errors" className="font-mono">
              {errorCount}
            </span>
          ) : (
            <span data-testid="review-qa-errors" className="hidden font-mono">
              {errorCount}
            </span>
          )}
          {errorCount > 0 ? <span>{t('translation.review.qaError')}</span> : null}
          {warningCount > 0 ? (
            <>
              <span data-testid="review-qa-warnings" className="font-mono">
                {warningCount}
              </span>
              <span>{t('translation.review.qaWarning')}</span>
            </>
          ) : (
            <span data-testid="review-qa-warnings" className="hidden font-mono">
              {warningCount}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}
