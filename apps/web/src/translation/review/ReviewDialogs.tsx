/**
 * Review-page modals (Phase 22).
 *
 * Two rules make these dialogs boring on purpose:
 *
 * 1. **No `HTMLDialogElement.showModal()`.** jsdom does not implement it, and the review suite drives
 *    both dialogs directly; the shell is a plain portal-less overlay with `role="dialog"`
 *    `aria-modal="true"`, an Escape listener and a backdrop click, which is also what the rest of the
 *    workbench does (`CheckinDialog`, `WorkspaceDialog`).
 * 2. **Same visual language as the app's other modals** (`bg-slate-900/45 backdrop-blur-[2px]` +
 *    `rounded-xl border border-slate-200 bg-white shadow-2xl`), because a reviewer should not be able
 *    to tell which dialog was written later.
 */
import { useEffect, type ReactNode } from 'react';
import { AlertTriangle, GitCommitHorizontal, Loader2, Upload, X } from 'lucide-react';
import type { Translator } from './review-shared.js';

interface ReviewDialogShellProps {
  t: Translator;
  testId: string;
  title: string;
  description?: string;
  /** Small leading glyph that tells the two dialogs apart at a glance. */
  icon?: ReactNode;
  onCancel: () => void;
  children?: ReactNode;
  footer: ReactNode;
}

function ReviewDialogShell({
  t,
  testId,
  title,
  description,
  icon,
  onCancel,
  children,
  footer,
}: ReviewDialogShellProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  return (
    <div
      data-testid={`${testId}-backdrop`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
        className="w-[min(460px,95vw)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/20"
      >
        <div className="flex items-start gap-2 border-b border-slate-200 px-4 py-3">
          {icon ? <span className="mt-[2px] shrink-0">{icon}</span> : null}
          <div className="min-w-0 flex-1">
            <h2 className="text-[13px] font-semibold text-slate-900">{title}</h2>
            {description ? (
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-500">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label={t('translation.review.dialogClose')}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div className="px-4 py-3">{children}</div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50/70 px-4 py-2.5">
          {footer}
        </div>
      </div>
    </div>
  );
}

export interface ReviewCheckinDialogProps {
  t: Translator;
  /** Source file basename, used by the default commit message. */
  fileName: string;
  message: string;
  autoNext: boolean;
  busy: boolean;
  /** Whether a next pending file exists — the auto-continue box is only meaningful with one. */
  hasNextItem: boolean;
  /**
   * Pre-flight readout of the three quality gates. Deliberately non-blocking: checking in a file with
   * a red gate is a legitimate (and sometimes urgent) choice, the reviewer just must not do it blind.
   */
  qualityWarningSummary?: string | null;
  qualityWarningTone?: 'error' | 'warn' | null;
  onMessageChange: (value: string) => void;
  onAutoNextChange: (checked: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function defaultCheckinMessage(fileName: string): string {
  return `chore(i18n): review ${fileName.split('/').filter(Boolean).at(-1) ?? fileName}`;
}

export function ReviewCheckinDialog({
  t,
  fileName,
  message,
  autoNext,
  busy,
  hasNextItem,
  qualityWarningSummary = null,
  qualityWarningTone = null,
  onMessageChange,
  onAutoNextChange,
  onConfirm,
  onCancel,
}: ReviewCheckinDialogProps) {
  return (
    <ReviewDialogShell
      t={t}
      testId="review-checkin-dialog"
      title={t('translation.review.checkinDialogTitle')}
      description={t('translation.review.checkinDialogBody')}
      icon={<GitCommitHorizontal className="h-4 w-4 text-slate-400" aria-hidden="true" />}
      onCancel={onCancel}
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-600 transition-colors hover:bg-slate-100"
          >
            {t('translation.review.checkinCancel')}
          </button>
          <button
            type="button"
            data-testid="review-checkin-confirm"
            disabled={busy || message.trim().length === 0}
            onClick={onConfirm}
            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="h-3 w-3" aria-hidden="true" />
            )}
            {t('translation.review.checkinConfirm')}
          </button>
        </>
      }
    >
      {qualityWarningSummary ? (
        <p
          data-testid="review-checkin-quality-warning"
          data-tone={qualityWarningTone ?? 'warn'}
          className={`mb-2 flex items-start gap-1.5 rounded-lg border px-2 py-1 text-[11px] leading-snug ${
            qualityWarningTone === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : 'border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          <AlertTriangle className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            <span className="font-medium">{t('translation.review.checkinWarningTitle')} </span>
            {qualityWarningSummary}
          </span>
        </p>
      ) : null}
      <label className="block text-[11.5px] font-medium text-slate-600">
        {t('translation.review.checkinMessage')}
      </label>
      <textarea
        value={message}
        rows={3}
        aria-label={t('translation.review.checkinMessage')}
        placeholder={t('translation.review.checkinPlaceholder')}
        autoFocus
        onChange={(event) => onMessageChange(event.target.value)}
        /* Cmd/Ctrl+Enter commits from the keyboard — the fastest path after editing the message. */
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!busy && message.trim().length > 0) onConfirm();
          }
        }}
        className="mt-1 w-full resize-none rounded-lg border border-slate-200 bg-slate-50/70 px-2 py-1.5 font-mono text-[11.5px] leading-relaxed text-slate-800 outline-none transition-colors focus:border-blue-300 focus:bg-white"
      />
      <p className="mt-1 truncate font-mono text-[10.5px] text-slate-400">{fileName}</p>
      <label className="mt-2 flex items-center gap-1.5 text-[11.5px] text-slate-600">
        <input
          type="checkbox"
          data-testid="review-checkin-auto-next"
          checked={autoNext}
          disabled={!hasNextItem}
          onChange={(event) => onAutoNextChange(event.target.checked)}
          className="h-3 w-3 rounded border-slate-300 accent-blue-600"
        />
        {t('translation.review.checkinAutoNext')}
      </label>
    </ReviewDialogShell>
  );
}

export interface ReviewUnsavedDialogProps {
  t: Translator;
  saving: boolean;
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
}

export function ReviewUnsavedDialog({
  t,
  saving,
  onCancel,
  onDiscard,
  onSave,
}: ReviewUnsavedDialogProps) {
  return (
    <ReviewDialogShell
      t={t}
      testId="review-unsaved-dialog"
      title={t('translation.review.unsavedTitle')}
      description={t('translation.review.unsavedBody')}
      icon={<AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden="true" />}
      onCancel={onCancel}
      footer={
        <>
          <button
            type="button"
            data-testid="review-unsaved-cancel"
            onClick={onCancel}
            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-600 transition-colors hover:bg-slate-100"
          >
            {t('translation.review.cancel')}
          </button>
          <button
            type="button"
            data-testid="review-unsaved-discard"
            onClick={onDiscard}
            className="inline-flex items-center rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-100"
          >
            {t('translation.review.discardAndSwitch')}
          </button>
          <button
            type="button"
            data-testid="review-unsaved-save"
            disabled={saving}
            onClick={onSave}
            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : null}
            {t('translation.review.saveAndSwitch')}
          </button>
        </>
      }
    >
      {null}
    </ReviewDialogShell>
  );
}
