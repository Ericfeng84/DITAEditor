import { useEffect } from 'react';
import { AlertTriangle, ExternalLink, Trash2, X } from 'lucide-react';
import type { ReferenceEdge } from '@dita/core';
import { useI18n } from '../i18n/index.js';

export interface DeleteImpactDialogProps {
  open: boolean;
  /** Human label of the thing being deleted (file path, key name, …). */
  targetLabel: string;
  references: ReferenceEdge[];
  totalCount: number;
  loading?: boolean;
  error?: string | null;
  deleting?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Optional: open the full Where-Used drawer (all references, not just the first ten). */
  onViewAll?: () => void;
  onJumpToReference?: (edge: ReferenceEdge) => void;
}

const MAX_INLINE_REFERENCES = 10;

/**
 * Phase 23 delete guard. Shown before deleting a file or a key that is still referenced, so the
 * author sees the blast radius (references + indirect key usage) instead of silently breaking links.
 */
export function DeleteImpactDialog({
  open,
  targetLabel,
  references,
  totalCount,
  loading = false,
  error = null,
  deleting = false,
  onConfirm,
  onCancel,
  onViewAll,
  onJumpToReference,
}: DeleteImpactDialogProps) {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const visible = references.slice(0, MAX_INLINE_REFERENCES);
  const hidden = Math.max(0, totalCount - visible.length);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4"
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('sr.deleteImpact.title')}
        data-testid="delete-impact-dialog"
        className="flex max-h-[min(560px,88vh)] w-[min(520px,96vw)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
      >
        <header className="flex shrink-0 items-start gap-2 border-b border-slate-200 px-3 py-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-slate-900">{t('sr.deleteImpact.title')}</h2>
            <p className="mt-0.5 break-words text-[11px] leading-snug text-slate-600">
              {t('sr.deleteImpact.body', { target: targetLabel, count: totalCount })}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label={t('sr.deleteImpact.cancel')}
            className="shrink-0 rounded border border-slate-200 p-1 text-slate-500 hover:bg-slate-50"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
          {loading ? (
            <p className="py-2 text-[11px] text-slate-500">{t('sr.whereUsed.loading')}</p>
          ) : error ? (
            <p role="alert" className="py-2 text-[11px] text-rose-700">
              {t('sr.whereUsed.error', { message: error })}
            </p>
          ) : (
            <>
              <p className="mb-1 text-[10px] font-semibold text-slate-500">
                {t('sr.deleteImpact.listTitle', { count: visible.length })}
              </p>
              <ul className="space-y-0.5">
                {visible.map((edge) => (
                  <li key={edge.id}>
                    <button
                      type="button"
                      data-testid="delete-impact-reference"
                      data-file-path={edge.sourceFilePath}
                      onClick={() => onJumpToReference?.(edge)}
                      className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-rose-50"
                    >
                      <ExternalLink className="h-2.5 w-2.5 shrink-0 text-slate-400" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-700">
                        {edge.sourceFilePath}
                      </span>
                      <span className="shrink-0 font-mono text-[9px] text-slate-400">L{edge.line}</span>
                      <span className="shrink-0 rounded bg-slate-100 px-1 font-mono text-[8.5px] text-slate-500">
                        {edge.kind}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {hidden > 0 && onViewAll ? (
                <button
                  type="button"
                  onClick={onViewAll}
                  data-testid="delete-impact-view-all"
                  className="mt-1 text-[10.5px] font-semibold text-blue-700 hover:underline"
                >
                  {t('sr.deleteImpact.viewAll')} (+{hidden})
                </button>
              ) : null}
            </>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
          >
            {t('sr.deleteImpact.cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            data-testid="delete-impact-confirm"
            className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            {deleting ? t('sr.deleteImpact.deleting') : t('sr.deleteImpact.confirm')}
          </button>
        </footer>
      </div>
    </div>
  );
}
