import { CircleHelp } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { useI18n, type MessageKey } from '../i18n/index.js';
import type {
  FileStage,
  PipelineStage,
  StageCounts,
  TodoSubCounts,
} from './translation-workflow.js';

interface StageMeta {
  id: FileStage;
  label: MessageKey;
  hint: MessageKey;
  /**
   * Stage accents follow the semantic palette rather than one hue per stage: slate is untouched,
   * blue is in flight, ochre is waiting on a human, green is done.
   */
  dot: string;
  sub: MessageKey;
}

/**
 * Visual order is the lifecycle itself (`待处理 → 翻译中 → 待审校 → 待签入 → 已同步`).
 * `全部` is not a stage — it clears the stage filter.
 */
const STAGES: readonly StageMeta[] = [
  {
    id: 'todo',
    label: 'translation.pipeline.todo',
    hint: 'translation.pipeline.hint.todo',
    dot: 'bg-slate-400',
    sub: 'translation.stageCards.sub.todo',
  },
  {
    id: 'translating',
    label: 'translation.pipeline.translating',
    hint: 'translation.pipeline.hint.translating',
    dot: 'bg-blue-500',
    sub: 'translation.stageCards.sub.translating',
  },
  {
    id: 'review',
    label: 'translation.pipeline.review',
    hint: 'translation.pipeline.hint.review',
    dot: 'bg-amber-400',
    sub: 'translation.stageCards.sub.review',
  },
  {
    id: 'checkin',
    label: 'translation.pipeline.checkin',
    hint: 'translation.pipeline.hint.checkin',
    dot: 'bg-amber-600',
    sub: 'translation.stageCards.sub.checkin',
  },
  {
    id: 'synced',
    label: 'translation.pipeline.synced',
    hint: 'translation.pipeline.hint.synced',
    dot: 'bg-emerald-500',
    sub: 'translation.stageCards.sub.synced',
  },
];

export interface TranslationPipelineBarProps {
  counts: StageCounts;
  stage: PipelineStage;
  onChange: (stage: PipelineStage) => void;
  /** Fine-grained split of the `todo` pill (untranslated / outdated / structural). */
  todoSub?: TodoSubCounts;
  /** Sibling controls that belong to the same filter row (quality toggle, grouping switch). */
  rightSlot?: ReactNode;
}

/**
 * Phase 20 IA pass — the lifecycle as one compact stage-filter pill strip.
 *
 * The previous revision painted five bulky cards (each with its own dot, name, count, sub-label
 * and micro-bar). Two layers of chrome said the same thing: the stage boxes sat *above* the
 * scope tabs even though scope is the parent selector, and their `全部 25` contradicted the
 * masthead's `已同步 22/29`. The bar is now a child-level filter: a single `h-7` pill row where
 * `待处理 7` still carries its untranslated / outdated / structural split inline, and empty
 * stages shrink into quiet muted chips instead of hollow boxes.
 */
export function TranslationPipelineBar({
  counts,
  stage,
  onChange,
  todoSub,
  rightSlot,
}: TranslationPipelineBarProps) {
  const { t } = useI18n();
  const [legendOpen, setLegendOpen] = useState(false);
  const legendRef = useRef<HTMLDivElement | null>(null);

  // Transient popover: an outside pointer or Escape closes it, mirroring the row menus.
  useEffect(() => {
    if (!legendOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!legendRef.current?.contains(event.target as Node)) setLegendOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLegendOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [legendOpen]);

  const todoBreakdown = t('translation.stageCards.sub.todo', {
    untranslated: todoSub?.untranslated ?? 0,
    outdated: todoSub?.outdated ?? 0,
    structural: todoSub?.structural ?? 0,
  });

  return (
    <div data-testid="translation-pipeline-bar" className="flex min-w-0 flex-1 items-center gap-1.5">
      <div
        data-testid="translation-pipeline-rail"
        role="group"
        aria-label={t('translation.stageCards.aria')}
        className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {STAGES.map((entry) => {
          const value = counts[entry.id];
          const active = stage === entry.id;
          const empty = value <= 0;
          const share = counts.all > 0 ? Math.round((value / counts.all) * 100) : 0;
          const title = t('translation.pipeline.stageTitle', {
            name: t(entry.label),
            count: value,
          });
          const shareLabel = t('translation.stageCards.share', { percent: share });
          // The todo pill carries its split in the tooltip once the row is too narrow to print it.
          const titleWithDetail =
            entry.id === 'todo' && !empty
              ? `${title} · ${todoBreakdown} · ${shareLabel}`
              : `${title} · ${shareLabel}`;
          return (
            <button
              key={entry.id}
              type="button"
              data-stage={entry.id}
              data-testid={`translation-pipeline-${entry.id}`}
              aria-pressed={active}
              aria-label={title}
              title={titleWithDetail}
              onClick={() => onChange(active ? 'all' : entry.id)}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
                active
                  ? 'border-blue-300 bg-blue-50 text-blue-900'
                  : empty
                    ? 'border-transparent bg-transparent text-slate-400 hover:text-slate-600'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-800'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${entry.dot} ${empty ? 'opacity-40' : ''}`}
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">{t(entry.label)}</span>
              <span
                className={`shrink-0 tabular-nums ${
                  empty ? 'text-slate-300' : active ? 'text-blue-900' : 'text-slate-900'
                } font-semibold`}
              >
                {value}
              </span>
              {entry.id === 'todo' && !empty ? (
                /* The split is a detail, not a second row: it only appears once the ledger is wide
                   enough to hold it, and never costs the synced pill its right edge. */
                <span className="hidden shrink-0 text-[9.5px] font-normal text-slate-400 min-[1800px]:inline">
                  · {todoBreakdown}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        aria-pressed={stage === 'all'}
        data-testid="translation-pipeline-all"
        onClick={() => onChange('all')}
        title={t('translation.stageCards.allTitle')}
        className={`inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
          stage === 'all'
            ? 'border-blue-200 bg-blue-50 text-blue-800'
            : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-700'
        }`}
      >
        {t('translation.stageCards.all', { count: counts.all })}
      </button>
      <div ref={legendRef} className="relative shrink-0">
        <button
          type="button"
          data-testid="translation-status-legend-button"
          onClick={() => setLegendOpen((open) => !open)}
          aria-expanded={legendOpen}
          aria-label={t('translation.pipeline.helpAria')}
          title={t('translation.pipeline.helpAria')}
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
        >
          <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {legendOpen ? (
          <div
            data-testid="translation-status-legend"
            role="dialog"
            aria-label={t('translation.pipeline.legendTitle')}
            className="absolute right-0 top-full z-30 mt-1.5 w-[364px] max-w-[90vw] rounded-lg border border-slate-200 bg-white p-2.5 shadow-lg"
          >
            <p className="mb-1 text-[11px] font-semibold text-slate-900">
              {t('translation.pipeline.legendTitle')}
            </p>
            <div>
              {STAGES.map((entry) => (
                <div key={entry.id} className="border-t border-slate-100 py-1.5 first:border-t-0">
                  <div className="flex items-center gap-1.5">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${entry.dot}`} aria-hidden="true" />
                    <span className="text-[10.5px] font-semibold text-slate-800">{t(entry.label)}</span>
                    <span className="ml-auto font-mono text-[10px] tabular-nums text-slate-500">
                      {counts[entry.id]}
                    </span>
                  </div>
                  <p className="mt-0.5 pl-3 text-[10px] leading-relaxed text-slate-500">
                    {t(entry.hint)}
                  </p>
                </div>
              ))}
            </div>
            <p className="mt-1.5 border-t border-slate-100 pt-1.5 text-[10px] text-slate-400">
              {t('translation.pipeline.legendFoot')}
            </p>
          </div>
        ) : null}
      </div>
      {rightSlot ? <div className="ml-auto flex shrink-0 items-center gap-1.5">{rightSlot}</div> : null}
    </div>
  );
}

/** Re-exported for the ledger group heads so both surfaces share one stage list. */
export { STAGES as PIPELINE_STAGE_META };
export type { StageMeta };
