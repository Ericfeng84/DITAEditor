import {
  ArrowRight,
  CheckCheck,
  ClipboardCheck,
  FileWarning,
  Images,
  Languages,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Layers,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useMemo } from 'react';

import { useI18n, type MessageKey } from '../i18n/index.js';
import type { TranslationFileStateView } from '../services/translation-api.js';
import type { RecommendedScenario, ScenarioId } from './translation-workflow.js';

interface BandCopy {
  icon: LucideIcon;
  spin?: boolean;
  title: MessageKey;
  body: MessageKey;
  /** Ink primary button. `null` renders no primary at all (foreign-draft band). */
  cta: MessageKey | null;
  /** Quiet white secondary button on the primary's left. */
  secondary: MessageKey | null;
  /** Left tone bar: blue = in flight, ochre = blocked on someone else, quiet = settled. */
  tone: 'blue' | 'ochre' | 'quiet';
  /** Amber explanation text (title + body) instead of ink/slate. */
  ochreText?: boolean;
}

const SCENARIO_COPY: Record<ScenarioId, BandCopy> = {
  empty: {
    icon: Languages,
    title: 'translation.scenario.empty.title',
    body: 'translation.scenario.empty.body',
    cta: 'translation.scenario.empty.cta',
    secondary: null,
    tone: 'quiet',
  },
  running_job: {
    icon: Loader2,
    spin: true,
    title: 'translation.scenario.runningJob.title',
    body: 'translation.scenario.runningJob.body',
    cta: 'translation.scenario.runningJob.cta',
    secondary: null,
    tone: 'blue',
  },
  draft_ready: {
    icon: ClipboardCheck,
    title: 'translation.scenario.draftReady.title',
    body: 'translation.scenario.draftReady.body',
    cta: 'translation.scenario.draftReady.cta',
    secondary: 'translation.scenario.draftReady.secondary',
    tone: 'ochre',
  },
  in_review: {
    icon: ShieldCheck,
    title: 'translation.scenario.inReview.title',
    body: 'translation.scenario.inReview.body',
    cta: 'translation.scenario.inReview.cta',
    secondary: 'translation.scenario.inReview.secondary',
    tone: 'ochre',
  },
  first_translation: {
    icon: Sparkles,
    title: 'translation.scenario.firstTranslation.title',
    body: 'translation.scenario.firstTranslation.body',
    cta: 'translation.scenario.firstTranslation.cta',
    secondary: null,
    tone: 'blue',
  },
  source_updated: {
    icon: RefreshCw,
    title: 'translation.scenario.sourceUpdated.title',
    body: 'translation.scenario.sourceUpdated.body',
    cta: 'translation.scenario.sourceUpdated.cta',
    secondary: null,
    tone: 'blue',
  },
  assets_or_structure: {
    icon: Images,
    title: 'translation.scenario.assetsOrStructure.title',
    body: 'translation.scenario.assetsOrStructure.body',
    cta: 'translation.scenario.assetsOrStructure.cta',
    secondary: null,
    tone: 'ochre',
  },
  // Fully synced: the primary action is now the source check, not the editor — the editor is
  // demoted to the quiet secondary, and no green banner is painted for the healthy default.
  all_synced: {
    icon: RefreshCw,
    title: 'translation.scenario.allSynced.title',
    body: 'translation.scenario.allSynced.body',
    cta: 'translation.scenario.scan',
    // The editor already sits in the masthead as the quiet white button (comp board B), so the
    // band keeps exactly one action: the source check. Repeating it here would be two identical
    // secondary buttons on one screen.
    secondary: null,
    tone: 'quiet',
  },
};

/**
 * Copy used when every `draft_ready` file belongs to someone else: the band carries only the
 * amber explanation plus a quiet preview — never a primary button for work Phase 13 would reject.
 */
const FOREIGN_DRAFT_COPY: BandCopy = {
  icon: FileWarning,
  title: 'translation.scenario.foreignDraft.title',
  body: 'translation.scenario.foreignDraft.body',
  cta: null,
  secondary: 'translation.scenario.foreignDraft.cta',
  tone: 'ochre',
  ochreText: true,
};

/**
 * Copy used when every own `draft_ready` row is a config/asset/shape draft. Those drafts come from
 * copying a `.ditaval`, reusing a bitmap or staging a delete/rename — never from the AI pipeline —
 * so "the AI drafts are ready" would be a false claim.
 */
const CONFIG_DRAFT_COPY: BandCopy = {
  icon: Layers,
  title: 'translation.scenario.draftReadyConfig.title',
  body: 'translation.scenario.draftReadyConfig.body',
  cta: 'translation.scenario.draftReady.cta',
  secondary: 'translation.scenario.draftReady.secondary',
  tone: 'ochre',
};

export interface TranslationScenarioBannerProps {
  scenario: RecommendedScenario;
  files: readonly TranslationFileStateView[];
  /** Live percent from the link counters; only used when no job snapshot is available. */
  progressPercent: number;
  busy: boolean;
  canEdit: boolean;
  onPrimary: () => void;
  onSecondary: () => void;
  /** Quiet secondary for the running band: cancels the live job. `null` hides it. */
  onCancelJob: (() => void) | null;
}

/**
 * The one thing to do next, as one calm 38px action strip above the ledger / inspector split.
 *
 * While a job is live this strip *is* the progress bar (fed by the Files tab's own SSE
 * subscription). Otherwise it renders the recommended scenario with one ink primary plus an
 * optional quiet secondary. Phase 20 dropped the coloured band that used to sit beside five bulky
 * stage boxes: a scenario is an action, not a hierarchy level, so it now reads as a plain elevated
 * white bar whose only colour cue is the leading icon.
 */
export function TranslationScenarioBanner({
  scenario,
  files,
  progressPercent,
  busy,
  canEdit,
  onPrimary,
  onSecondary,
  onCancelJob,
}: TranslationScenarioBannerProps) {
  const { t } = useI18n();
  const foreignOnly = scenario.foreignOnly === true;
  const nonDocDraftsOnly = scenario.id === 'draft_ready' && scenario.nonDocDraftsOnly === true;
  const copy = foreignOnly
    ? FOREIGN_DRAFT_COPY
    : nonDocDraftsOnly
      ? CONFIG_DRAFT_COPY
      : SCENARIO_COPY[scenario.id];
  const Icon = copy.icon;

  const { done, total, percent } = useMemo(() => {
    const job = scenario.job;
    if (job) {
      const totalItems = Math.max(job.totalItems, 0);
      const completed = Math.min(Math.max(job.completedItems, 0), totalItems);
      return {
        done: completed,
        total: totalItems,
        percent: totalItems > 0 ? Math.round((completed / totalItems) * 100) : 0,
      };
    }
    return { done: 0, total: 0, percent: progressPercent };
  }, [scenario.job, progressPercent]);

  const live = scenario.id === 'running_job';
  const params = {
    count: scenario.count,
    done,
    total,
    files: files.length,
    owners: (scenario.foreignDraftOwners ?? []).join(', '),
  };
  // A foreign-only draft band never mutates anything, so a viewer may still use its preview.
  const primaryDisabled = busy || (!canEdit && !live);
  const secondaryDisabled = busy;

  return (
    <section
      data-testid="translation-scenario-banner"
      data-scenario={scenario.id}
      data-variant={foreignOnly ? 'foreign' : nonDocDraftsOnly ? 'config' : undefined}
      data-tone={copy.tone}
      className="flex min-h-[38px] w-full min-w-0 shrink-0 flex-wrap items-center gap-x-2 rounded-xl border border-slate-200/90 bg-white px-3.5 py-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
    >
      <span
        className={`shrink-0 text-[10px] font-semibold uppercase tracking-[0.06em] ${
          copy.ochreText ? 'text-amber-600' : 'text-slate-400'
        }`}
      >
        {t('translation.band.eyebrow')}
      </span>
      <span className="h-3 w-px shrink-0 bg-slate-200" aria-hidden="true" />
      <Icon
        className={`h-3.5 w-3.5 shrink-0 ${copy.ochreText ? 'text-amber-600' : 'text-slate-400'} ${
          copy.spin ? 'animate-spin' : ''
        }`}
        aria-hidden="true"
      />
      <h2
        className={`shrink-0 text-[12px] font-semibold tracking-tight ${
          copy.ochreText ? 'text-amber-800' : 'text-slate-900'
        }`}
      >
        {t(copy.title, params)}
      </h2>
      {!live ? (
        <span
          className={`shrink-0 text-[10px] ${copy.ochreText ? 'text-amber-400' : 'text-slate-300'}`}
          aria-hidden="true"
        >
          ·
        </span>
      ) : null}
      {live ? (
        <span
          data-testid="translation-scenario-progress"
          className="inline-flex min-w-0 items-center gap-2"
        >
          <span className="h-1 w-28 overflow-hidden rounded-full bg-blue-100">
            <span
              className="block h-full rounded-full bg-blue-600 transition-all"
              style={{ width: `${percent}%` }}
            />
          </span>
          <span className="shrink-0 text-[10.5px] font-medium tabular-nums text-blue-800">
            {t('translation.scenario.runningJob.progress', { done, total })}
          </span>
        </span>
      ) : (
        <span
          className={`min-w-0 truncate text-[10.5px] max-[1025px]:hidden ${
            copy.ochreText ? 'text-amber-700' : 'text-slate-500'
          }`}
        >
          {t(copy.body, params)}
        </span>
      )}

      {!foreignOnly && (scenario.foreignDraftOwners?.length ?? 0) > 0 ? (
        <span
          data-testid="translation-scenario-foreign-note"
          className="inline-flex min-w-0 shrink items-center gap-1 text-[10.5px] text-amber-700"
        >
          <FileWarning className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {t('translation.scenario.foreignDraftNote', {
              count: scenario.foreignDraftCount ?? 0,
              owners: params.owners,
            })}
          </span>
        </span>
      ) : null}

      <span className="min-w-2 flex-1" aria-hidden="true" />
      <span className="flex shrink-0 items-center gap-1.5">
        {copy.secondary ? (
          <button
            type="button"
            data-testid="translation-scenario-secondary"
            onClick={onSecondary}
            disabled={secondaryDisabled}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t(copy.secondary, params)}
          </button>
        ) : null}
        {live && onCancelJob ? (
          <button
            type="button"
            data-testid="translation-scenario-cancel-job"
            onClick={onCancelJob}
            disabled={busy}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('translation.scenario.runningJob.cancel')}
          </button>
        ) : null}
        {copy.cta ? (
          <button
            type="button"
            data-testid="translation-scenario-primary"
            onClick={onPrimary}
            disabled={primaryDisabled}
            className="inline-flex h-6 items-center gap-1 rounded-md bg-slate-900 px-2.5 text-[11px] font-semibold text-white shadow-xs transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy && !live ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : live ? (
              <Layers className="h-3 w-3" aria-hidden="true" />
            ) : (
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            )}
            {t(copy.cta, params)}
          </button>
        ) : null}
        {!canEdit && !live ? (
          <span className="inline-flex items-center gap-1 text-[10.5px] text-amber-700">
            <FileWarning className="h-3 w-3" aria-hidden="true" />
            {t('translation.scenario.blocked')}
          </span>
        ) : null}
      </span>
    </section>
  );
}
