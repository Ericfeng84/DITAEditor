import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Loader2,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlink,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { editorPath, navigate, translationCenterPath } from '../router/app-router.js';
import type { TranslationLinkView } from '../services/translation-api.js';
import { useTranslationStore } from '../store/translation-store.js';

function boolOption(options: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = options[key];
  return typeof value === 'boolean' ? value : fallback;
}

function stringOption(options: Record<string, unknown>, key: string): string {
  const value = options[key];
  return typeof value === 'string' ? value : '';
}

function stringListOption(options: Record<string, unknown>, key: string): string[] {
  const value = options[key];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

export const MAX_REPAIR_ROUNDS = 3;
/** Mirrors the pipeline's own default (`queue-service.ts` / `ai-translator.ts` use 2). */
export const DEFAULT_MAX_REPAIR_ROUNDS = 2;

function numberOption(
  options: Record<string, unknown>,
  key: string,
  fallback: number,
  max = MAX_REPAIR_ROUNDS,
): number {
  const value = options[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < 0) return 0;
  return rounded > max ? max : rounded;
}

/** The four target-style presets; the pill writes its localised label into `targetLocaleStyle`. */
export const STYLE_PRESET_KEYS = [
  'translation.settings.stylePreset.technical',
  'translation.settings.stylePreset.concise',
  'translation.settings.stylePreset.marketing',
  'translation.settings.stylePreset.formal',
] as const;

export type StylePresetKey = (typeof STYLE_PRESET_KEYS)[number];

/** One normalised snapshot of every persisted field, so dirty tracking is a plain comparison. */
export interface SettingsDraft {
  segmentReuse: boolean;
  autoTranslateEnabled: boolean;
  qaStrict: boolean;
  aiReviewEnabled: boolean;
  ditaOtStrictEnabled: boolean;
  targetLocaleStyle: string;
  doNotTranslatePaths: string[];
  maxQaRepairRounds: number;
}

export function readSettingsDraft(options: Record<string, unknown>): SettingsDraft {
  return {
    segmentReuse: boolOption(options, 'segmentReuse', true),
    // Phase 21 — opt-out, not opt-in: a fresh pair starts translating as soon as work appears.
    autoTranslateEnabled: boolOption(options, 'autoTranslateEnabled', true),
    qaStrict: boolOption(options, 'qaStrict', false),
    aiReviewEnabled: boolOption(options, 'aiReviewEnabled', true),
    ditaOtStrictEnabled: boolOption(options, 'ditaOtStrictEnabled', true),
    targetLocaleStyle: stringOption(options, 'targetLocaleStyle').trim(),
    doNotTranslatePaths: stringListOption(options, 'doNotTranslatePaths'),
    maxQaRepairRounds: numberOption(options, 'maxQaRepairRounds', DEFAULT_MAX_REPAIR_ROUNDS),
  };
}

/** A do-not-translate rule is rejected only for a leading space or for being empty. */
export function validateDoNotTranslateRule(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  return trimmed === value;
}

export function settingsDraftsEqual(left: SettingsDraft, right: SettingsDraft): boolean {
  if (
    left.segmentReuse !== right.segmentReuse ||
    left.autoTranslateEnabled !== right.autoTranslateEnabled ||
    left.qaStrict !== right.qaStrict ||
    left.aiReviewEnabled !== right.aiReviewEnabled ||
    left.ditaOtStrictEnabled !== right.ditaOtStrictEnabled ||
    left.targetLocaleStyle !== right.targetLocaleStyle ||
    left.maxQaRepairRounds !== right.maxQaRepairRounds ||
    left.doNotTranslatePaths.length !== right.doNotTranslatePaths.length
  ) {
    return false;
  }
  return left.doNotTranslatePaths.every((rule, index) => rule === right.doNotTranslatePaths[index]);
}

export interface TranslationSettingsTabProps {
  link: TranslationLinkView;
  manualId: string;
  /** Phase 16 Q5: target languages hanging below this pair, so unlinking can warn first. */
  descendantLangs?: readonly string[];
  /** Called after a successful unlink so the center refreshes the family lineage. */
  onUnlinked?: () => void;
}

const toggleRowClass =
  'flex items-start gap-2 rounded-md border border-slate-100 bg-slate-50/40 px-2 py-1.5';
const checkboxClass =
  'mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

/**
 * Phase 16 — per-pair options; Phase 20 — two-column workbench layout.
 *
 * Everything here lands in `translation_links.options_json`; the pipeline reads it on the next
 * scan/job. Nothing writes into the DITA source or the target worktree, which is why the tab can
 * be edited, saved and reverted freely.
 */
export function TranslationSettingsTab({
  link,
  manualId,
  descendantLangs,
  onUnlinked,
}: TranslationSettingsTabProps) {
  const { t } = useI18n();
  const patchLink = useTranslationStore((state) => state.patchLink);
  const removeLink = useTranslationStore((state) => state.removeLink);
  const actionError = useTranslationStore((state) => state.actionError);

  const [segmentReuse, setSegmentReuse] = useState(true);
  /** Phase 21 — default `true`: pending documents are translated without a manual enqueue. */
  const [autoTranslateEnabled, setAutoTranslateEnabled] = useState(true);
  const [qaStrict, setQaStrict] = useState(false);
  /** Phase 16 — both default to `true`: the dual-AI loop and the strict gate are opt-out, not opt-in. */
  const [aiReviewEnabled, setAiReviewEnabled] = useState(true);
  const [ditaOtStrictEnabled, setDitaOtStrictEnabled] = useState(true);
  const [targetLocaleStyle, setTargetLocaleStyle] = useState('');
  const [doNotTranslatePaths, setDoNotTranslatePaths] = useState<string[]>([]);
  const [maxQaRepairRounds, setMaxQaRepairRounds] = useState(DEFAULT_MAX_REPAIR_ROUNDS);
  const [ruleDraft, setRuleDraft] = useState('');
  const [ruleInvalid, setRuleInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  /** What the server currently holds — updated on save so a stale `link` prop cannot stay dirty. */
  const [baseline, setBaseline] = useState<SettingsDraft>(() => readSettingsDraft(link.options));
  const downstreamLangs = descendantLangs ?? [];

  const applyDraft = (draft: SettingsDraft) => {
    setSegmentReuse(draft.segmentReuse);
    setAutoTranslateEnabled(draft.autoTranslateEnabled);
    setQaStrict(draft.qaStrict);
    setAiReviewEnabled(draft.aiReviewEnabled);
    setDitaOtStrictEnabled(draft.ditaOtStrictEnabled);
    setTargetLocaleStyle(draft.targetLocaleStyle);
    setDoNotTranslatePaths([...draft.doNotTranslatePaths]);
    setMaxQaRepairRounds(draft.maxQaRepairRounds);
    setRuleDraft('');
    setRuleInvalid(false);
  };

  useEffect(() => {
    const next = readSettingsDraft(link.options);
    setBaseline(next);
    applyDraft(next);
    setSaved(false);
    setUnlinkOpen(false);
  }, [link.id, link.options]);

  const draft: SettingsDraft = {
    segmentReuse,
    autoTranslateEnabled,
    qaStrict,
    aiReviewEnabled,
    ditaOtStrictEnabled,
    targetLocaleStyle: targetLocaleStyle.trim(),
    doNotTranslatePaths,
    maxQaRepairRounds,
  };
  const dirty = !settingsDraftsEqual(draft, baseline);

  const save = async () => {
    setBusy(true);
    setSaved(false);
    try {
      const updated = await patchLink(link.id, {
        options: {
          ...link.options,
          segmentReuse,
          autoTranslateEnabled,
          qaStrict,
          aiReviewEnabled,
          ditaOtStrictEnabled,
          targetLocaleStyle: targetLocaleStyle.trim(),
          doNotTranslatePaths,
          maxQaRepairRounds,
        },
      });
      if (updated) {
        setBaseline({ ...draft, doNotTranslatePaths: [...draft.doNotTranslatePaths] });
        setSaved(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    applyDraft(baseline);
    setSaved(false);
  };

  const addRule = () => {
    if (!validateDoNotTranslateRule(ruleDraft)) {
      setRuleInvalid(true);
      return;
    }
    const rule = ruleDraft.trim();
    setRuleInvalid(false);
    setRuleDraft('');
    if (doNotTranslatePaths.includes(rule)) return;
    setDoNotTranslatePaths([...doNotTranslatePaths, rule]);
  };

  const activePreset = STYLE_PRESET_KEYS.find((key) => t(key) === targetLocaleStyle.trim()) ?? null;
  const syncTotal = link.counts?.total ?? 0;
  const syncSynced = link.counts?.synced ?? 0;
  const syncPercent = syncTotal > 0 ? Math.min(100, Math.round((syncSynced / syncTotal) * 100)) : 0;

  const gateSteps: { key: MessageKey; on: boolean }[] = [
    { key: 'translation.settings.pipeline.step1', on: qaStrict || maxQaRepairRounds > 0 },
    { key: 'translation.settings.pipeline.step2', on: aiReviewEnabled },
    { key: 'translation.settings.pipeline.step3', on: ditaOtStrictEnabled },
  ];

  return (
    <div className="dita-scroller space-y-2.5" data-testid="translation-settings-tab">
      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* ------------------------------------------------------- main column */}
        <div className="min-w-0 space-y-2.5">
          <section className="rounded-lg border border-slate-200 bg-white p-3" data-testid="translation-settings-engine">
            <h3 className="text-[12px] font-semibold text-slate-900">
              {t('translation.settings.engineCard.title')}
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {t('translation.settings.engineCard.subtitle')}
            </p>

            <div className="mt-2.5 space-y-2 text-[11.5px]">
              <label className={toggleRowClass}>
                <input
                  type="checkbox"
                  checked={segmentReuse}
                  onChange={(event) => setSegmentReuse(event.target.checked)}
                  className={checkboxClass}
                />
                <span>
                  <span className="font-medium text-slate-800">
                    {t('translation.settings.segmentReuse')}
                  </span>
                  <span className="mt-0.5 block text-[10.5px] text-slate-500">
                    {t('translation.settings.segmentReuseHint')}
                  </span>
                </span>
              </label>

              <label className={toggleRowClass} data-testid="translation-settings-auto-translate">
                <input
                  type="checkbox"
                  checked={autoTranslateEnabled}
                  onChange={(event) => setAutoTranslateEnabled(event.target.checked)}
                  className={checkboxClass}
                />
                <span>
                  <span className="font-medium text-slate-800">
                    {t('translation.settings.autoTranslate')}
                  </span>
                  <span className="mt-0.5 block text-[10.5px] text-slate-500">
                    {t('translation.settings.autoTranslateHint')}
                  </span>
                </span>
              </label>

              <div>
                <label
                  htmlFor="translation-locale-style"
                  className="mb-1 block font-medium text-slate-800"
                >
                  {t('translation.settings.targetLocaleStyle')}
                </label>
                <div
                  role="group"
                  aria-label={t('translation.settings.stylePreset.aria')}
                  className="mb-1 flex flex-wrap items-center gap-1"
                >
                  {STYLE_PRESET_KEYS.map((key) => {
                    const active = activePreset === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={active}
                        data-testid={`translation-settings-preset-${key.split('.').at(-1)}`}
                        onClick={() => setTargetLocaleStyle(t(key))}
                        className={`rounded-full border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors ${
                          active
                            ? 'border-blue-300 bg-blue-50 text-blue-700'
                            : 'border-slate-200 bg-white text-slate-500 hover:border-blue-200 hover:text-blue-700'
                        }`}
                      >
                        {t(key)}
                      </button>
                    );
                  })}
                  {targetLocaleStyle.trim().length > 0 && activePreset === null ? (
                    <span
                      data-testid="translation-settings-preset-custom"
                      className="rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500"
                    >
                      {t('translation.settings.stylePreset.custom')}
                    </span>
                  ) : null}
                </div>
                <textarea
                  id="translation-locale-style"
                  value={targetLocaleStyle}
                  onChange={(event) => setTargetLocaleStyle(event.target.value)}
                  placeholder={t('translation.settings.targetLocaleStylePlaceholder')}
                  rows={2}
                  spellCheck={false}
                  className="w-full resize-y rounded-md border border-slate-300 px-2 py-1 text-[11.5px] leading-snug outline-none transition-colors focus-visible:border-blue-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
                />
              </div>

              <div data-testid="translation-settings-dnt">
                <h4 className="font-medium text-slate-800">{t('translation.settings.dnt.title')}</h4>
                <p className="mt-0.5 text-[10.5px] text-slate-500">
                  {t('translation.settings.dnt.hint')}
                </p>
                <div className="mt-1 flex items-center gap-1">
                  <input
                    value={ruleDraft}
                    onChange={(event) => {
                      setRuleDraft(event.target.value);
                      if (ruleInvalid) setRuleInvalid(false);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addRule();
                      }
                    }}
                    placeholder={t('translation.settings.dnt.placeholder')}
                    aria-label={t('translation.settings.dnt.title')}
                    aria-invalid={ruleInvalid}
                    spellCheck={false}
                    className={`h-7 w-64 rounded-md border px-2 font-mono text-[11px] outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 ${
                      ruleInvalid
                        ? 'border-rose-400 focus-visible:outline-rose-500'
                        : 'border-slate-300 focus-visible:border-blue-500 focus-visible:outline-blue-600'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={addRule}
                    data-testid="translation-settings-dnt-add"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                  >
                    <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                    {t('translation.settings.dnt.add')}
                  </button>
                </div>
                {ruleInvalid ? (
                  <p
                    data-testid="translation-settings-dnt-invalid"
                    className="mt-1 text-[10.5px] text-rose-600"
                  >
                    {t('translation.settings.dnt.invalid')}
                  </p>
                ) : null}
                {doNotTranslatePaths.length === 0 ? (
                  <p
                    data-testid="translation-settings-dnt-empty"
                    className="mt-1 text-[10.5px] text-slate-400"
                  >
                    {t('translation.settings.dnt.empty')}
                  </p>
                ) : (
                  <ul className="mt-1 flex flex-wrap gap-1" data-testid="translation-settings-dnt-list">
                    {doNotTranslatePaths.map((rule) => (
                      <li key={rule}>
                        <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 py-0.5 pl-1.5 pr-0.5 font-mono text-[10.5px] text-slate-700">
                          {rule}
                          <button
                            type="button"
                            onClick={() =>
                              setDoNotTranslatePaths(doNotTranslatePaths.filter((entry) => entry !== rule))
                            }
                            aria-label={t('translation.settings.dnt.remove', { rule })}
                            data-testid={`translation-settings-dnt-remove-${rule}`}
                            className="rounded-full p-0.5 text-slate-400 hover:bg-white hover:text-rose-600"
                          >
                            <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-3" data-testid="translation-settings-pipeline">
            <h3 className="text-[12px] font-semibold text-slate-900">
              {t('translation.settings.pipelineCard.title')}
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {t('translation.settings.pipelineCard.subtitle')}
            </p>

            <ol
              className="mt-2 flex flex-wrap items-center gap-1"
              data-testid="translation-settings-pipeline-diagram"
            >
              {gateSteps.map((step, index) => (
                <li key={step.key} className="flex items-center gap-1">
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-[10.5px] font-medium ${
                      step.on
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-slate-200 bg-slate-50 text-slate-400'
                    }`}
                    data-state={step.on ? 'on' : 'off'}
                  >
                    <span className="tabular-nums opacity-70">{index + 1}.</span>
                    {t(step.key)}
                  </span>
                  {index < gateSteps.length - 1 ? (
                    <ArrowRight className="h-2.5 w-2.5 shrink-0 text-slate-300" aria-hidden="true" />
                  ) : null}
                </li>
              ))}
            </ol>

            <div className="mt-2.5 space-y-2 text-[11.5px]">
              <label className={toggleRowClass}>
                <input
                  type="checkbox"
                  checked={qaStrict}
                  onChange={(event) => setQaStrict(event.target.checked)}
                  className={checkboxClass}
                />
                <span>
                  <span className="font-medium text-slate-800">{t('translation.settings.qaStrict')}</span>
                  <span className="mt-0.5 block text-[10.5px] text-slate-500">
                    {t('translation.settings.qaStrictHint')}
                  </span>
                </span>
              </label>

              <label className={toggleRowClass}>
                <input
                  type="checkbox"
                  checked={aiReviewEnabled}
                  data-testid="translation-settings-ai-review"
                  onChange={(event) => setAiReviewEnabled(event.target.checked)}
                  className={checkboxClass}
                />
                <span>
                  <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                    <ShieldCheck className="h-3 w-3 text-slate-400" aria-hidden="true" />
                    {t('translation.settings.aiReview')}
                  </span>
                  <span className="mt-0.5 block text-[10.5px] text-slate-500">
                    {t('translation.settings.aiReviewHint')}
                  </span>
                </span>
              </label>

              <label className={toggleRowClass}>
                <input
                  type="checkbox"
                  checked={ditaOtStrictEnabled}
                  data-testid="translation-settings-ditaot-strict"
                  onChange={(event) => setDitaOtStrictEnabled(event.target.checked)}
                  className={checkboxClass}
                />
                <span>
                  <span className="inline-flex items-center gap-1 font-medium text-slate-800">
                    <Sparkles className="h-3 w-3 text-slate-400" aria-hidden="true" />
                    {t('translation.settings.ditaOtStrict')}
                  </span>
                  <span className="mt-0.5 block text-[10.5px] text-slate-500">
                    {t('translation.settings.ditaOtStrictHint')}
                  </span>
                </span>
              </label>

              <div className={toggleRowClass}>
                <div className="w-full">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-slate-800">
                      {t('translation.settings.maxQaRepairRounds')}
                    </span>
                    <div
                      role="group"
                      aria-label={t('translation.settings.maxQaRepairRoundsAria')}
                      className="ml-auto flex items-center gap-1"
                      data-testid="translation-settings-repair-rounds"
                    >
                      {[0, 1, 2, 3].map((rounds) => (
                        <button
                          key={rounds}
                          type="button"
                          aria-pressed={maxQaRepairRounds === rounds}
                          onClick={() => setMaxQaRepairRounds(rounds)}
                          data-testid={`translation-settings-repair-rounds-${rounds}`}
                          className={`h-6 w-6 rounded-md border text-[11px] font-semibold tabular-nums transition-colors ${
                            maxQaRepairRounds === rounds
                              ? 'border-blue-300 bg-blue-600 text-white'
                              : 'border-slate-200 bg-white text-slate-600 hover:border-blue-200 hover:text-blue-700'
                          }`}
                        >
                          {rounds}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="mt-1 text-[10.5px] text-slate-500">
                    {maxQaRepairRounds === 0
                      ? t('translation.settings.maxQaRepairRoundsHint')
                      : t('translation.settings.pipeline.repairRounds', { rounds: maxQaRepairRounds })}
                  </p>
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* ------------------------------------------------------ info column */}
        <div className="min-w-0 space-y-2.5">
          <section
            className="rounded-lg border border-slate-200 bg-white p-3"
            data-testid="translation-settings-lineage"
          >
            <h3 className="text-[12px] font-semibold text-slate-900">
              {t('translation.settings.lineageCard.title')}
            </h3>

            <dl className="mt-2 space-y-1.5 text-[11px]">
              <div className="flex items-baseline gap-1.5">
                <dt className="w-20 shrink-0 text-slate-500">
                  {t('translation.settings.lineageCard.sourceManual')}
                </dt>
                <dd className="min-w-0 truncate font-medium text-slate-800">
                  {link.sourceManual?.name ?? link.sourceManualId}
                </dd>
              </div>
              <div className="flex items-baseline gap-1.5">
                <dt className="w-20 shrink-0 text-slate-500">
                  {t('translation.settings.lineageCard.sourceBranch')}
                </dt>
                <dd className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-[10.5px] text-slate-700">
                  <GitBranch className="h-2.5 w-2.5 shrink-0 text-slate-400" aria-hidden="true" />
                  {link.sourceBranch}
                </dd>
              </div>
              <div className="flex items-baseline gap-1.5">
                <dt className="w-20 shrink-0 text-slate-500">
                  {t('translation.settings.lineageCard.targetManual')}
                </dt>
                <dd className="min-w-0 truncate font-medium text-slate-800">
                  {link.targetManual?.name ?? link.targetManualId}
                </dd>
              </div>
              <div className="flex items-baseline gap-1.5">
                <dt className="w-20 shrink-0 text-slate-500">
                  {t('translation.settings.lineageCard.targetBranch')}
                </dt>
                <dd className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-[10.5px] text-slate-700">
                  <GitBranch className="h-2.5 w-2.5 shrink-0 text-slate-400" aria-hidden="true" />
                  {link.targetBranch}
                </dd>
              </div>
              <div>
                <div className="flex items-baseline gap-1.5">
                  <dt className="w-20 shrink-0 text-slate-500">
                    {t('translation.settings.lineageCard.syncRate')}
                  </dt>
                  <dd
                    className="font-medium tabular-nums text-slate-800"
                    data-testid="translation-settings-sync-rate"
                  >
                    {t('translation.settings.lineageCard.syncRateValue', {
                      synced: syncSynced,
                      total: syncTotal,
                    })}
                  </dd>
                </div>
                <div className="mt-1 ml-[86px] h-1 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-emerald-500"
                    style={{ width: `${syncPercent}%` }}
                  />
                </div>
              </div>
              <div>
                <dt className="text-slate-500">{t('translation.settings.lineageCard.downstream')}</dt>
                <dd className="mt-1 flex flex-wrap gap-1" data-testid="translation-settings-downstream">
                  {downstreamLangs.length === 0 ? (
                    <span className="text-[10.5px] text-slate-400">
                      {t('translation.settings.lineageCard.downstreamEmpty')}
                    </span>
                  ) : (
                    downstreamLangs.map((lang) => (
                      <span
                        key={lang}
                        className="rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-600"
                      >
                        {lang}
                      </span>
                    ))
                  )}
                </dd>
              </div>
            </dl>

            <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2">
              <button
                type="button"
                onClick={() => navigate(editorPath(link.sourceManualId, { branch: link.sourceBranch }))}
                data-testid="translation-settings-open-source"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                {t('translation.settings.lineageCard.openSource')}
              </button>
              <button
                type="button"
                onClick={() => navigate(editorPath(link.targetManualId, { branch: link.targetBranch }))}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                {t('translation.settings.lineageCard.openTarget')}
              </button>
            </div>
          </section>

          <section
            className="rounded-lg border border-rose-200 bg-rose-50/40 p-3"
            data-testid="translation-settings-danger"
          >
            <h3 className="inline-flex items-center gap-1 text-[12px] font-semibold text-rose-700">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {t('translation.settings.danger.title')}
            </h3>
            <p className="mt-1 text-[10.5px] leading-snug text-rose-700/80">
              {t('translation.settings.danger.hint')}
            </p>
            {downstreamLangs.length > 0 ? (
              <p
                data-testid="translation-settings-danger-impact"
                className="mt-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[10.5px] font-medium text-amber-800"
              >
                {t('translation.settings.danger.impact', { count: downstreamLangs.length })}
              </p>
            ) : null}

            <div className="mt-2">
              {unlinkOpen ? (
                <div className="space-y-1.5">
                  <p className="text-[11px] text-slate-600">{t('translation.settings.unlinkBody')}</p>
                  {downstreamLangs.length > 0 ? (
                    <p
                      data-testid="translation-unlink-downstream-warning"
                      className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[10.5px] text-amber-800"
                    >
                      {t('translation.settings.unlinkDownstreamWarning', {
                        count: downstreamLangs.length,
                        langs: downstreamLangs.join(', '),
                      })}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="translation-unlink-confirm"
                      onClick={() => {
                        void removeLink(link.id).then((removed) => {
                          if (!removed) return;
                          // The family shrinks by one node: refresh links *before* leaving the page
                          // so the lineage tree no longer lists the removed branch.
                          onUnlinked?.();
                          navigate(translationCenterPath(manualId, { tab: 'settings' }));
                        });
                      }}
                      className="rounded-md border border-rose-600 bg-rose-600 px-2.5 py-1 text-[11.5px] font-semibold text-white shadow-xs transition-colors hover:bg-rose-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
                    >
                      {t('translation.settings.unlinkConfirm')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setUnlinkOpen(false)}
                      className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                    >
                      {t('translation.settings.unlinkCancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="translation-unlink-start"
                  onClick={() => setUnlinkOpen(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-600 transition-colors hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
                >
                  <Unlink className="h-2.5 w-2.5" aria-hidden="true" />
                  {t('translation.settings.unlink')}
                </button>
              )}
            </div>
          </section>
        </div>
      </div>

      {actionError ? (
        <p className="rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] text-rose-700">
          {t('translation.error', { message: actionError })}
        </p>
      ) : null}

      {/* Sticky save bar: one save affordance for the whole tab, emphasised while dirty. */}
      <div
        data-testid="translation-settings-save-bar"
        data-dirty={dirty ? 'true' : 'false'}
        className={`sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2 backdrop-blur transition-colors ${
          dirty
            ? 'border-amber-300 bg-amber-50/95 shadow-md'
            : 'border-slate-200 bg-white/95'
        }`}
      >
        {dirty ? (
          <div className="min-w-0">
            <p className="text-[11.5px] font-semibold text-amber-900" data-testid="translation-settings-unsaved">
              {t('translation.settings.unsaved.title')}
            </p>
            <p className="text-[10.5px] text-amber-800/80">
              {t('translation.settings.unsaved.body')}
            </p>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500">{t('translation.settings.description')}</p>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {saved && !dirty ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              {t('translation.settings.saved')}
            </span>
          ) : null}
          {dirty ? (
            <button
              type="button"
              onClick={discard}
              data-testid="translation-settings-discard"
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
              {t('translation.settings.unsaved.reset')}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy}
            data-testid="translation-settings-save"
            className="inline-flex items-center gap-1 rounded-md border border-blue-600 bg-blue-600 px-2.5 py-1 text-[11.5px] font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
            {t('translation.settings.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
