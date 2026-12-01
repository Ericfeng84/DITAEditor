/**
 * Read-only strip + inline action feedback for the bilingual review page (Phase 22).
 *
 * Mirrors `components/ReadOnlyBanner` so "why is this surface inert" reads the same in the editor and
 * in review: one strip, one tone per reason (rose = somebody else holds the lock, emerald = already
 * checked in, slate = this account has no review rights). The same strip carries the transient
 * action error/message, because a block of red text floating above the document columns was the only
 * place Phase 16 had to report "the draft lock is stale" — and it pushed the columns down.
 */
import { CheckCircle2, EyeOff, ShieldAlert, X } from 'lucide-react';
import type { TranslationLockInfo } from '../../services/translation-api.js';
import type { Translator } from './review-shared.js';

export type ReviewReadOnlyReason = 'locked' | 'checked_in' | 'viewer';

export interface ReviewReadOnlyBannerProps {
  t: Translator;
  /** `null` while the reviewer may edit — the strip then only carries action feedback. */
  reason: ReviewReadOnlyReason | null;
  lock: TranslationLockInfo | null;
  checkedInHash: string | null;
  error: string | null;
  message: string | null;
  onDismissError: () => void;
  onDismissMessage: () => void;
}

const TONE: Record<ReviewReadOnlyReason, string> = {
  locked: 'border-rose-200 bg-rose-50/90 text-rose-900',
  checked_in: 'border-emerald-200 bg-emerald-50/90 text-emerald-900',
  viewer: 'border-slate-200 bg-slate-100/90 text-slate-700',
};

export function ReviewReadOnlyBanner({
  t,
  reason,
  lock,
  checkedInHash,
  error,
  message,
  onDismissError,
  onDismissMessage,
}: ReviewReadOnlyBannerProps) {
  const showReason = reason !== null && !error;
  if (!showReason && !error && !message) return null;

  const Icon =
    reason === 'locked' ? ShieldAlert : reason === 'checked_in' ? CheckCircle2 : EyeOff;
  const owner = lock?.userName || lock?.userId || t('lock.state.other');
  const title =
    reason === 'locked'
      ? t('translation.review.banner.locked', { name: owner })
      : reason === 'checked_in'
        ? t('translation.review.banner.checkedIn', { hash: checkedInHash ?? '—' })
        : t('translation.review.banner.viewer');
  const hint =
    reason === 'locked'
      ? t('translation.review.banner.lockedHint')
      : reason === 'checked_in'
        ? t('translation.review.banner.checkedInHint')
        : t('translation.review.banner.viewerHint');

  return (
    <div className="shrink-0">
      {showReason && reason ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="review-readonly-banner"
          data-reason={reason}
          className={`flex items-center gap-2 border-b px-3 py-1.5 text-[11.5px] ${TONE[reason]}`}
        >
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="shrink-0 rounded border border-current/20 bg-white/70 px-1.5 py-[1px] text-[10px] font-semibold tracking-wide">
            {t('translation.review.readOnlyPill')}
          </span>
          <span className="min-w-0 truncate font-medium">{title}</span>
          <span className="hidden min-w-0 truncate text-current/70 md:inline">{hint}</span>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          data-testid="review-error"
          className="flex items-center gap-2 border-b border-rose-200 bg-rose-50/90 px-3 py-1.5 text-[11.5px] text-rose-800"
        >
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-medium">{error}</span>
          <button
            type="button"
            data-testid="review-error-dismiss"
            onClick={onDismissError}
            aria-label={t('translation.review.banner.dismiss')}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-rose-500 transition-colors hover:bg-rose-100 hover:text-rose-700"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {message ? (
        <div
          role="status"
          data-testid="review-message"
          className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50/90 px-3 py-1.5 text-[11.5px] text-emerald-800"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-medium">{message}</span>
          <button
            type="button"
            data-testid="review-message-dismiss"
            onClick={onDismissMessage}
            aria-label={t('translation.review.banner.dismiss')}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-emerald-500 transition-colors hover:bg-emerald-100 hover:text-emerald-700"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
