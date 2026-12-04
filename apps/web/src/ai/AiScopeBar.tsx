import { Eraser, History, Quote, Settings2 } from 'lucide-react';
import { useI18n } from '../i18n/index.js';
import { AI_TARGET_SCOPE_LABELS, type AiTargetScope } from './ai-target';

export interface AiScopeBarProps {
  scope: AiTargetScope;
  onScopeChange: (scope: AiTargetScope) => void;
  /** Resolved model id, already falling back from `meta` to `config`. */
  modelLabel: string | null;
  onOpenSettings?: () => void;
  /** Fragment-mode detail: either the fallback warning or `mode · target` summary. */
  scopeDetail: string;
  /** Set when a fragment target could not be resolved and the scope silently fell back. */
  scopeFallback: boolean;
  targetTag?: string | null;
  subAction?: string | null;
  contextBadges?: string[];
  selectedText?: string | null;
  historyOpen: boolean;
  historyCount: number;
  onToggleHistory: () => void;
  onClearThread: () => void;
  canClearThread: boolean;
}

const SCOPE_OPTIONS: AiTargetScope[] = ['fragment', 'document'];

/**
 * The chrome row above the thread: scope segmented control, model pill, target/context badges and
 * the history + clear-thread actions. Pulled out of the panel so the composer modules below stay
 * focused on messaging instead of carrying a dozen scope props each.
 */
export function AiScopeBar({
  scope,
  onScopeChange,
  modelLabel,
  onOpenSettings,
  scopeDetail,
  scopeFallback,
  targetTag,
  subAction,
  contextBadges,
  selectedText,
  historyOpen,
  historyCount,
  onToggleHistory,
  onClearThread,
  canClearThread,
}: AiScopeBarProps) {
  const { t } = useI18n();
  // An empty badge row still consumed vertical space and pushed the thread down on every fresh
  // session, so render it only when it actually carries information.
  const hasBadges =
    scopeFallback ||
    scope === 'fragment' ||
    Boolean(targetTag) ||
    Boolean(subAction) ||
    Boolean(contextBadges && contextBadges.length > 0) ||
    Boolean(selectedText);
  return (
    <div className="flex flex-col gap-1 border-b border-slate-200 bg-white px-2 py-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <div
          role="group"
          aria-label={t('ai.scopeAria')}
          className="flex shrink-0 items-center gap-0.5 rounded-md border border-slate-300/90 bg-slate-100 p-0.5"
        >
          {SCOPE_OPTIONS.map((option) => {
            const active = scope === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                onClick={() => onScopeChange(option)}
                className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] transition ${
                  active
                    ? 'bg-white font-medium text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t(AI_TARGET_SCOPE_LABELS[option])}
              </button>
            );
          })}
        </div>
        {modelLabel ? (
          onOpenSettings ? (
            <button
              type="button"
              data-testid="ai-model-pill"
              title={t('ai.modelPill')}
              aria-label={t('ai.settings')}
              onClick={onOpenSettings}
              className="inline-flex min-w-0 flex-1 items-center gap-1 truncate rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[9.5px] text-slate-600 hover:bg-slate-50"
            >
              <Settings2 className="h-2.5 w-2.5 text-slate-400" aria-hidden="true" />
              <span className="truncate">{modelLabel}</span>
            </button>
          ) : (
            <span
              data-testid="ai-model-pill"
              title={t('ai.modelPill')}
              className="inline-flex min-w-0 flex-1 items-center gap-1 truncate rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[9.5px] text-slate-600"
            >
              <Settings2 className="h-2.5 w-2.5 text-slate-400" aria-hidden="true" />
              <span className="truncate">{modelLabel}</span>
            </span>
          )
        ) : onOpenSettings ? (
          // Before a model is configured the pill would render nothing at all, which removed the
          // only in-panel way into settings. Keep a compact gear in that case.
          <button
            type="button"
            data-testid="ai-model-settings"
            title={t('ai.settings')}
            aria-label={t('ai.settings')}
            onClick={onOpenSettings}
            className="inline-flex items-center rounded border border-slate-300 bg-white p-1 text-slate-500 hover:bg-slate-50 hover:text-slate-700"
          >
            <Settings2 className="h-2.5 w-2.5" aria-hidden="true" />
          </button>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {historyCount > 0 ? (
            // Icon + count keeps the whole top row on one line at ~290px; the full label lives in
            // the accessible name and the tooltip.
            <button
              type="button"
              data-testid="ai-history-toggle"
              title={t('ai.history.title')}
              aria-label={
                historyOpen ? t('ai.historyHide') : t('ai.historyShow', { count: historyCount })
              }
              aria-pressed={historyOpen}
              onClick={onToggleHistory}
              className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border px-1 py-0.5 text-[9.5px] ${
                historyOpen
                  ? 'border-slate-300 bg-slate-100 text-slate-800'
                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <History className="h-2.5 w-2.5" aria-hidden="true" />
              <span className="font-mono tabular-nums">{historyCount}</span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="ai-clear-thread"
            title={t('ai.clearThreadHint')}
            aria-label={t('ai.clearThread')}
            disabled={!canClearThread}
            onClick={onClearThread}
            className="inline-flex shrink-0 items-center rounded border border-slate-300 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Eraser className="h-2.5 w-2.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      {hasBadges ? (
        <div data-testid="ai-scope-badges" className="flex flex-wrap items-center gap-1">
          {scopeFallback ? (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] text-amber-800">
              {t('ai.scopeBanner.fallback')}
            </span>
          ) : scope === 'fragment' ? (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-600">
              {scopeDetail}
            </span>
      ) : null}
        {targetTag ? (
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-600">
            &lt;{targetTag}&gt;
          </span>
        ) : null}
        {subAction ? (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] text-amber-800">
            {subAction}
          </span>
        ) : null}
        {contextBadges?.map((badge) => (
          <span
            key={badge}
            className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-600"
          >
            {badge}
          </span>
        ))}
        {selectedText ? (
          <span
            className="inline-flex max-w-[14rem] items-center gap-1 truncate rounded bg-[#eff6ff] px-1.5 py-0.5 text-[9px] text-[#1e3a8a]"
            title={selectedText}
          >
            <Quote className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{selectedText}</span>
          </span>
        ) : null}
      </div>
      ) : null}
    </div>
  );
}
