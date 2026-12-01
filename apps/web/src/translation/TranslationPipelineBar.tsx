import { CircleHelp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useI18n, type MessageKey } from '../i18n/index.js';
import type { FileStage, PipelineStage, StageCounts } from './translation-workflow.js';

interface StageMeta {
  id: FileStage;
  label: MessageKey;
  hint: MessageKey;
  /**
   * Rail fill. Colours follow the semantic palette rather than one hue per stage: slate is
   * untouched, blue is in flight, ochre is waiting on a human, green is done.
   */
  rail: string;
  dot: string;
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
    rail: 'bg-slate-400',
    dot: 'bg-slate-400',
  },
  {
    id: 'translating',
    label: 'translation.pipeline.translating',
    hint: 'translation.pipeline.hint.translating',
    rail: 'bg-blue-500',
    dot: 'bg-blue-500',
  },
  {
    id: 'review',
    label: 'translation.pipeline.review',
    hint: 'translation.pipeline.hint.review',
    rail: 'bg-amber-400',
    dot: 'bg-amber-400',
  },
  {
    id: 'checkin',
    label: 'translation.pipeline.checkin',
    hint: 'translation.pipeline.hint.checkin',
    rail: 'bg-amber-600',
    dot: 'bg-amber-600',
  },
  {
    id: 'synced',
    label: 'translation.pipeline.synced',
    hint: 'translation.pipeline.hint.synced',
    rail: 'bg-emerald-500',
    dot: 'bg-emerald-500',
  },
];

export interface TranslationPipelineBarProps {
  counts: StageCounts;
  stage: PipelineStage;
  onChange: (stage: PipelineStage) => void;
}

/**
 * The lifecycle as a proportion, not as a tab bar.
 *
 * Proof-desk pass: the 6px rail is the only permanently visible element. Its segments are the
 * filter (click a segment to isolate that stage), the `?` popover holds the stage legend, and the
 * dot-legend row of the previous revision is gone — the ledger group heads below repeat the same
 * names, so a second row would read as one broken railing.
 */
export function TranslationPipelineBar({ counts, stage, onChange }: TranslationPipelineBarProps) {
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

  return (
    <div data-testid="translation-pipeline-bar" className="px-4 pt-2 pb-1.5">
      <div className="flex items-center gap-2">
        <div
          data-testid="translation-pipeline-rail"
          className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-100 ring-1 ring-inset ring-slate-200/70"
        >
          {STAGES.map((entry) => {
            const value = counts[entry.id];
            if (value <= 0) return null;
            const active = stage === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                data-stage={entry.id}
                data-testid={`translation-pipeline-${entry.id}`}
                aria-pressed={active}
                aria-label={t('translation.pipeline.stageTitle', {
                  name: t(entry.label),
                  count: value,
                })}
                title={t('translation.pipeline.stageTitle', { name: t(entry.label), count: value })}
                onClick={() => onChange(active ? 'all' : entry.id)}
                className={`h-full cursor-pointer transition-opacity ${entry.rail} ${
                  stage === 'all' || active ? '' : 'opacity-45'
                } hover:opacity-100`}
                style={{ flexGrow: value, flexBasis: 0, minWidth: 6 }}
              />
            );
          })}
        </div>
        <button
          type="button"
          aria-pressed={stage === 'all'}
          data-testid="translation-pipeline-all"
          onClick={() => onChange('all')}
          title={t('translation.pipeline.stageTitle', { name: t('translation.pipeline.all'), count: counts.all })}
          className={`inline-flex h-[18px] shrink-0 items-center gap-1 rounded border px-1.5 text-[10px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
            stage === 'all'
              ? 'border-blue-200 bg-blue-50 text-blue-800'
              : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-700'
          }`}
        >
          {t('translation.pipeline.all')}
          <span>{counts.all}</span>
        </button>
        <div ref={legendRef} className="relative shrink-0">
          <button
            type="button"
            data-testid="translation-status-legend-button"
            onClick={() => setLegendOpen((open) => !open)}
            aria-expanded={legendOpen}
            aria-label={t('translation.pipeline.helpAria')}
            title={t('translation.pipeline.helpAria')}
            className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
          >
            <CircleHelp className="h-3 w-3" aria-hidden="true" />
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
      </div>
    </div>
  );
}

/** Re-exported for the ledger group heads so both surfaces share one stage list. */
export { STAGES as PIPELINE_STAGE_META };
export type { StageMeta };
