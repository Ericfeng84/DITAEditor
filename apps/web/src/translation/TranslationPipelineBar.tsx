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
 * `全部` is not a stage — it lives outside the rail as a "clear the stage filter" control.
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
    rail: 'bg-amber-300',
    dot: 'bg-amber-400',
  },
  {
    id: 'checkin',
    label: 'translation.pipeline.checkin',
    hint: 'translation.pipeline.hint.checkin',
    rail: 'bg-amber-500',
    dot: 'bg-amber-500',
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
 * The lifecycle as a proportion, not as a second tab bar.
 *
 * Phase 16 originally rendered five underlined tabs directly under the workspace tabs. Two
 * identical `border-b-2` rows stacked 8px apart read as one broken railing, so a translator had
 * to learn twice that "this row filters the table". The rail now carries the proportion in one
 * glance and the legend underneath is the filter: dots, labels and counts, no underline, no
 * `全部` tab competing for the same slot.
 *
 * Counts stay per workspace scope, so the rail always describes exactly the rows in the table
 * below it.
 */
export function TranslationPipelineBar({ counts, stage, onChange }: TranslationPipelineBarProps) {
  const { t } = useI18n();
  const active = stage === 'all' ? null : (STAGES.find((entry) => entry.id === stage) ?? null);

  return (
    <div data-testid="translation-pipeline-bar" className="space-y-1.5">
      <div className="flex items-center gap-2.5">
        <div
          data-testid="translation-pipeline-rail"
          aria-hidden="true"
          className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-100 ring-1 ring-inset ring-slate-200/70"
        >
          {STAGES.map((entry) => {
            const value = counts[entry.id];
            if (value <= 0) return null;
            return (
              <span
                key={entry.id}
                data-stage={entry.id}
                className={`h-full ${entry.rail}`}
                style={{ flexGrow: value, flexBasis: 0, minWidth: 3 }}
              />
            );
          })}
        </div>
        <span className="shrink-0 text-[10px] font-medium tabular-nums text-slate-500">
          {counts.all > 0
            ? t('translation.pipeline.railSummary', { done: counts.synced, total: counts.all })
            : null}
        </span>
      </div>

      <div
        role="group"
        aria-label={t('translation.pipeline.aria')}
        className="flex flex-wrap items-center gap-1"
      >
        {STAGES.map((entry) => {
          const isActive = stage === entry.id;
          const empty = counts[entry.id] === 0;
          return (
            <button
              key={entry.id}
              type="button"
              aria-pressed={isActive}
              data-testid={`translation-pipeline-${entry.id}`}
              onClick={() => onChange(entry.id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
                isActive
                  ? 'bg-blue-50 text-blue-800 ring-1 ring-inset ring-blue-200'
                  : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${entry.dot} ${empty ? 'opacity-40' : ''}`}
                aria-hidden="true"
              />
              {t(entry.label)}
              <span
                className={`rounded px-1 text-[10px] font-semibold tabular-nums ${
                  empty
                    ? 'text-slate-400'
                    : isActive
                      ? 'bg-blue-100 text-blue-800'
                      : 'bg-slate-100 text-slate-600'
                }`}
              >
                {counts[entry.id]}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          aria-pressed={stage === 'all'}
          data-testid="translation-pipeline-all"
          onClick={() => onChange('all')}
          className={`ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
            stage === 'all'
              ? 'bg-blue-50 text-blue-800 ring-1 ring-inset ring-blue-200'
              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
          }`}
        >
          {t('translation.pipeline.all')}
          <span className="tabular-nums text-slate-500">{counts.all}</span>
        </button>
      </div>

      <p className="text-[10.5px] text-slate-500">
        {t(active ? active.hint : 'translation.pipeline.hint.all')}
      </p>
    </div>
  );
}
