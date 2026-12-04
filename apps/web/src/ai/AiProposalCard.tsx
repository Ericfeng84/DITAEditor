import { useMemo } from 'react';
import {
  Ban,
  CheckCircle2,
  ChevronRight,
  Eye,
  Loader2,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import type { AiTargetMode } from '@dita/core';
import type { AiApplyMode } from '../store/editor-store';
import { useI18n, type MessageKey } from '../i18n/index.js';
import type { AiApplyOutcome } from './ai-store';
import { hasAiProposalChanges } from './ai-proposal';
import type { AiProposal } from './ai-types';

export interface AiProposalCardProps {
  proposal: AiProposal;
  applied: boolean;
  applyOutcome: AiApplyOutcome;
  canApply: boolean;
  readOnly: boolean;
  applyMode: AiApplyMode;
  workspaceMode: 'api' | 'memory';
  filePath: string;
  /** The buffer moved on after this proposal was generated, so applying it would revert work. */
  stale?: boolean;
  onApplyProposal: (patchedXml: string) => void;
  onRequestApply?: (targetMode: AiTargetMode) => void;
  onPreviewDiff?: () => void;
  onDismiss: () => void;
  onRetrySave?: () => void;
  onOpenCheckin?: (paths: string[]) => void;
  onRevalidateStrict?: () => void;
}

const TARGET_MODE_LABEL_KEYS: Record<AiTargetMode, MessageKey> = {
  element: 'ai.targetMode.element',
  'line-window': 'ai.targetMode.lineWindow',
  'full-document': 'ai.targetMode.fullDocument',
};

/**
 * One turn's proposal: verification badges, the model's summary, warnings, and the apply controls.
 * Lifted out of `AiAssistantPanel` so an older turn keeps its own card (with a stale badge) instead
 * of the single global proposal slot the next question would overwrite.
 */
export function AiProposalCard({
  proposal,
  applied,
  applyOutcome,
  canApply,
  readOnly,
  applyMode,
  workspaceMode,
  filePath,
  stale = false,
  onApplyProposal,
  onRequestApply,
  onPreviewDiff,
  onDismiss,
  onRetrySave,
  onOpenCheckin,
  onRevalidateStrict,
}: AiProposalCardProps) {
  const { t } = useI18n();
  // A patch that echoes the target back would "apply" without touching the buffer, so say so
  // instead of offering a button that silently changes nothing.
  const proposalNoChange = !hasAiProposalChanges(proposal);
  const applying = applyOutcome?.status === 'applying';
  const applyBlockedReason = stale
    ? t('ai.proposal.staleHint')
    : !canApply
      ? t('ai.proposal.applyLocked')
      : readOnly
        ? t('ai.proposal.applyReadOnly')
        : proposalNoChange
          ? t('ai.proposal.noChangeHint')
          : applyMode === 'checkout-and-apply'
            ? t('ai.proposal.applyCheckoutDraftHint')
            : workspaceMode === 'api'
              ? t('ai.proposal.applyDraftHint')
              : t('ai.proposal.applyHint');
  // The label must say what the click will actually do (lock, draft, or plain buffer write).
  const applyLabel =
    applyMode === 'checkout-and-apply'
      ? t('ai.proposal.applyCheckoutDraft')
      : applyMode === 'apply' && workspaceMode === 'api'
        ? t('ai.proposal.applyDraft')
        : t('ai.proposal.apply');

  const badges = useMemo(
    () => [
      ...(proposalNoChange ? [{ ok: false, label: t('ai.badge.noChange') }] : []),
      {
        ok: proposal.verification.wellFormed,
        label: proposal.verification.wellFormed
          ? t('ai.badge.wellFormed')
          : t('ai.badge.notWellFormed'),
      },
      {
        ok: proposal.verification.prosemirrorCompatible,
        label: proposal.verification.prosemirrorCompatible
          ? t('ai.badge.visualOk')
          : t('ai.badge.visualFail'),
      },
      {
        ok: proposal.verification.preservedDoctype,
        label: proposal.verification.preservedDoctype
          ? t('ai.badge.doctypeKept')
          : t('ai.badge.doctypeChanged'),
      },
    ],
    [proposalNoChange, proposal.verification, t],
  );

  return (
    <div
      className={`rounded-lg border shadow-xs ${
        stale
          ? 'border-amber-200 bg-amber-50/40'
          : 'border-emerald-200/90 bg-white'
      }`}
    >
      <div
        className={`flex items-center gap-1.5 rounded-t-lg px-2 py-1 ${
          stale ? 'bg-amber-50/70' : 'bg-emerald-50/70'
        }`}
      >
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
        <span className="text-[11px] font-semibold text-slate-800">{t('ai.proposal.title')}</span>
        {stale ? (
          <span
            data-testid="ai-proposal-stale"
            title={t('ai.proposal.staleHint')}
            className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-medium text-amber-800"
          >
            <ShieldAlert className="h-2.5 w-2.5" aria-hidden="true" />
            {t('ai.proposal.stale')}
          </span>
        ) : null}
        <span className="ml-auto rounded bg-white px-1.5 py-0.5 text-[9px] text-slate-500">
          {t(TARGET_MODE_LABEL_KEYS[proposal.targetMode])}
          {proposal.targetTag ? ` · <${proposal.targetTag}>` : ''}
        </span>
      </div>
      <div className="p-2">
        <p className="whitespace-pre-wrap text-[10.5px] leading-relaxed text-slate-700">
          {proposal.explanation}
        </p>
        {proposal.changesSummary.length > 0 ? (
          <ul className="mt-1 space-y-0.5 text-[10px] text-slate-600">
            {proposal.changesSummary.map((item) => (
              <li key={item} className="flex items-start gap-1">
                <ChevronRight
                  className="mt-0.5 h-2.5 w-2.5 shrink-0 text-emerald-600"
                  aria-hidden="true"
                />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-1.5 flex flex-wrap gap-1">
          {badges.map((badge) => (
            <span
              key={badge.label}
              className={`rounded px-1.5 py-0.5 text-[9px] font-medium ${
                badge.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
              }`}
            >
              {badge.label}
            </span>
          ))}
          {proposal.verification.retryCount > 0 ? (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] text-amber-800">
              {t('ai.proposal.retries', { count: proposal.verification.retryCount })}
            </span>
          ) : null}
          {proposal.canRevalidateStrict ? (
            <span className="rounded bg-white px-1.5 py-0.5 text-[9px] text-slate-500">
              {t('ai.proposal.revalidate')}
            </span>
          ) : null}
        </div>
        {proposal.verification.warnings.length > 0 ? (
          <ul className="mt-1 space-y-0.5 text-[9.5px] text-amber-800">
            {proposal.verification.warnings.map((warning) => (
              <li key={warning}>⚠ {warning}</li>
            ))}
          </ul>
        ) : null}
        {applied ? (
          <div className="mt-1.5 space-y-1.5" data-testid="ai-apply-outcome">
            {applyOutcome?.status === 'applied-unsaved' ? (
              <div
                role="alert"
                data-testid="ai-apply-unsaved"
                className="rounded bg-amber-100 px-2 py-1 text-[10px] font-medium text-amber-900"
              >
                <p>{t('ai.proposal.appliedUnsaved', { message: applyOutcome.saveError ?? '' })}</p>
                <p className="mt-0.5 text-[9.5px] font-normal text-amber-800">
                  {t('ai.proposal.saveDraftRetryHint')}
                </p>
                {onRetrySave ? (
                  <button
                    type="button"
                    data-testid="ai-retry-save-draft"
                    onClick={onRetrySave}
                    className="mt-1 inline-flex items-center gap-1 whitespace-nowrap rounded border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-medium text-amber-900 hover:bg-amber-50"
                  >
                    <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                    {t('ai.proposal.retrySaveDraft')}
                  </button>
                ) : null}
              </div>
            ) : (
              <p
                data-testid="ai-apply-saved"
                className="rounded bg-emerald-100 px-2 py-1 text-[10px] font-medium text-emerald-900"
              >
                {applyOutcome?.status === 'saved-draft'
                  ? t(
                      applyOutcome.checkedOutAutomatically
                        ? 'ai.proposal.appliedDraftCheckedOut'
                        : 'ai.proposal.appliedDraft',
                    )
                  : t('ai.proposal.applied')}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {workspaceMode === 'api' && onOpenCheckin ? (
                <button
                  type="button"
                  data-testid="ai-open-checkin"
                  title={t('ai.proposal.checkinHint')}
                  onClick={() => onOpenCheckin([applyOutcome?.filePath ?? filePath])}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-50"
                >
                  <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
                  {t('ai.proposal.checkin')}
                </button>
              ) : null}
              {onRevalidateStrict && proposal.canRevalidateStrict ? (
                <button
                  type="button"
                  data-testid="ai-rerun-strict"
                  onClick={onRevalidateStrict}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-50"
                >
                  <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                  {t('ai.proposal.rerunStrict')}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {onPreviewDiff ? (
              <button
                type="button"
                data-testid="ai-preview-diff"
                onClick={onPreviewDiff}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-50"
              >
                <Eye className="h-2.5 w-2.5" aria-hidden="true" />
                {t('ai.proposal.viewDiff')}
              </button>
            ) : null}
            <button
              type="button"
              data-testid="ai-apply-button"
              disabled={stale || !canApply || readOnly || proposalNoChange || applying}
              title={applyBlockedReason}
              onClick={() => {
                if (onRequestApply) onRequestApply(proposal.targetMode);
                else onApplyProposal(proposal.patchedXml);
              }}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded bg-[#2563eb] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[#1d4ed8] disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {applying ? (
                <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
              )}
              {applying ? t('ai.proposal.applying') : applyLabel}
            </button>
            <button
              type="button"
              onClick={onDismiss}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50"
            >
              <Ban className="h-2.5 w-2.5" aria-hidden="true" />
              {t('ai.proposal.dismiss')}
            </button>
          </div>
        )}
        {!canApply && !applied ? (
          <p className="mt-1 text-[9.5px] text-amber-700">{t('ai.proposal.readOnlyHint')}</p>
        ) : null}
        {proposalNoChange && !applied ? (
          <p className="mt-1 text-[9.5px] text-amber-700">{t('ai.proposal.noChangeHint')}</p>
        ) : null}
      </div>
    </div>
  );
}
