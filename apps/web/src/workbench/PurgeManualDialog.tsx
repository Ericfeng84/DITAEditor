import { Loader2, ShieldAlert, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useI18n, type MessageKey } from '../i18n/index.js';
import type { Manual, ManualPurgePreview } from '../services/manuals-api.js';
import { useWorkbenchStore } from '../store/workbench-store.js';

export interface PurgeManualDialogProps {
  open: boolean;
  manual: Manual | null;
  onClose: () => void;
}

/** `blockedReason` values that forbid the operation outright (no confirm affordance at all). */
type HardBlockedReason = 'builtin' | 'unsafePath' | 'runningJobs';
/** Safety net: `canPurge === false` without a reason we can explain. */
type BlockedReason = HardBlockedReason | 'unknown';

const BLOCKED_MESSAGES: Record<HardBlockedReason, MessageKey> = {
  builtin: 'workbench.purgeBlockedBuiltin',
  unsafePath: 'workbench.purgeBlockedUnsafePath',
  runningJobs: 'workbench.purgeBlockedRunningJobs',
};

function hardBlockedReason(preview: ManualPurgePreview): BlockedReason | null {
  const reason = preview.blockedReason;
  if (reason === 'builtin' || reason === 'unsafePath') return reason;
  // `externalPath` is a consent gate and `runningJobs` a *soft* warning: the API cancels those
  // jobs first and answers 409 only if they refuse to stop, so the user must be able to try.
  if (!preview.canPurge) return reason === 'runningJobs' ? 'runningJobs' : 'unknown';
  return null;
}

/**
 * Phase 18 — the destructive counterpart of "remove from workbench".
 *
 * Design decisions worth keeping:
 * - The preview is re-fetched every time the dialog opens (or the manual changes), never cached:
 *   locks, drafts and running jobs move between opening the menu and confirming.
 * - The dialog is a plain overlay (`role="dialog"` + `aria-modal`) rather than a native `<dialog>`:
 *   jsdom does not implement `showModal()`, and Escape/backdrop close stay testable.
 * - Confirming requires the exact manual name, and an extra opt-in when the folder lives outside
 *   the workspace root.
 */
export function PurgeManualDialog({ open, manual, onClose }: PurgeManualDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const fetchPurgePreview = useWorkbenchStore((state) => state.fetchPurgePreview);
  const purgeManual = useWorkbenchStore((state) => state.purgeManual);
  const busyManualId = useWorkbenchStore((state) => state.busyManualId);
  const error = useWorkbenchStore((state) => state.error);

  const [preview, setPreview] = useState<ManualPurgePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [allowExternalPath, setAllowExternalPath] = useState(false);

  const manualId = manual?.id ?? null;
  const busy = busyManualId !== null && busyManualId === manualId;

  // Fresh impact report on every open: locks and drafts move while the menu is open.
  useEffect(() => {
    if (!open || !manualId) {
      setPreview(null);
      setLoading(false);
      return;
    }
    let active = true;
    setPreview(null);
    setConfirmName('');
    setAllowExternalPath(false);
    setLoading(true);
    void fetchPurgePreview(manualId).then((result) => {
      if (!active) return;
      setPreview(result);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [open, manualId, fetchPurgePreview]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open && preview) inputRef.current?.focus();
  }, [open, preview]);

  if (!open || !manual) return null;

  const blocked = preview ? hardBlockedReason(preview) : null;
  const requiresExternalAck = Boolean(
    preview && (preview.externalPath || preview.blockedReason === 'externalPath'),
  );
  const nameMatches = confirmName.trim() === manual.name.trim();
  const canConfirm =
    preview !== null && blocked === null && nameMatches && (!requiresExternalAck || allowExternalPath) && !busy;

  const handleConfirm = async () => {
    if (!canConfirm) return;
    const purged = await purgeManual(manual.id, {
      confirmName: confirmName.trim(),
      allowExternalPath: requiresExternalAck ? allowExternalPath : undefined,
    });
    if (purged) onClose();
  };

  const counts = preview?.counts;
  const owners = counts?.draftOwners ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="purge-dialog"
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="flex items-center gap-1.5 text-sm font-semibold text-rose-700"
            >
              <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t('workbench.purgeTitle', { name: manual.name })}
            </h2>
            <p
              className="mt-1 truncate font-mono text-[10.5px] text-slate-500"
              title={preview?.paths.rootDir ?? manual.rootDir}
            >
              {preview?.paths.rootDir ?? manual.rootDir}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('workbench.purgeCancel')}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-xs">
          {loading ? (
            <p className="flex items-center gap-2 text-[11.5px] text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              {t('workbench.purgeLoading')}
            </p>
          ) : null}

          {!loading && !preview ? (
            <p role="alert" className="rounded-md bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700">
              {error ?? t('workbench.purgeLoading')}
            </p>
          ) : null}

          {preview ? (
            <>
              <p className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] leading-relaxed text-rose-700">
                {t('workbench.purgeWarning')}
              </p>

              {blocked && blocked !== 'unknown' ? (
                <p
                  role="alert"
                  className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800"
                >
                  {t(BLOCKED_MESSAGES[blocked])}
                </p>
              ) : null}

              {/* Running jobs are cancelled as part of the purge, so this is a warning, not a block. */}
              {blocked === null && preview.blockedReason === 'runningJobs' ? (
                <p
                  role="status"
                  className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800"
                >
                  {t('workbench.purgeBlockedRunningJobs')}
                </p>
              ) : null}

              {blocked === null ? (
                <>
                  <h3 className="mt-3.5 mb-1.5 text-[11.5px] font-semibold text-slate-800">
                    {t('workbench.purgeImpactTitle')}
                  </h3>
                  <dl
                    data-testid="purge-impact"
                    className="grid grid-cols-1 gap-1.5 rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 sm:grid-cols-2"
                  >
                    <ImpactRow
                      label={t('workbench.purgeImpactLocks', { count: counts?.fileLocks ?? 0 })}
                    />
                    <ImpactRow
                      label={t('workbench.purgeImpactDrafts', { count: counts?.drafts ?? 0 })}
                    />
                    <ImpactRow
                      label={t('workbench.purgeImpactPublishJobs', {
                        count: counts?.publishJobs ?? 0,
                        running: counts?.runningPublishJobs ?? 0,
                      })}
                    />
                    <ImpactRow
                      label={t('workbench.purgeImpactIngestJobs', { count: counts?.ingestJobs ?? 0 })}
                    />
                    <ImpactRow
                      label={t('workbench.purgeImpactTranslationLinks', {
                        count: counts?.translationLinks ?? 0,
                      })}
                    />
                    <ImpactRow
                      label={t('workbench.purgeImpactAssignments', {
                        count: counts?.assignments ?? 0,
                      })}
                    />
                    <ImpactRow
                      label={t('workbench.purgeImpactGlossaries', { count: counts?.glossaries ?? 0 })}
                    />
                  </dl>

                  {owners.length > 0 ? (
                    <div data-testid="purge-draft-owners" className="mt-2 flex flex-wrap gap-1.5">
                      {owners.map((owner) => (
                        <span
                          key={owner.userId}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-[1px] text-[10.5px] text-slate-600"
                        >
                          <span className="font-medium text-slate-800">{owner.displayName}</span>
                          <span aria-hidden="true">·</span>
                          {t('workbench.purgeImpactDrafts', { count: owner.count })}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {requiresExternalAck ? (
                    <label className="mt-3 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11.5px] text-amber-900">
                      <input
                        type="checkbox"
                        checked={allowExternalPath}
                        onChange={(event) => setAllowExternalPath(event.target.checked)}
                        data-testid="purge-external-path"
                        className="mt-0.5 h-3.5 w-3.5 rounded border-amber-400 text-rose-600 focus:ring-rose-200"
                      />
                      <span>{t('workbench.purgeExternalPath')}</span>
                    </label>
                  ) : null}

                  <div className="mt-3">
                    <label htmlFor="purge-confirm-name" className="mb-1 block font-medium text-slate-700">
                      {t('workbench.purgeConfirmLabel')}
                    </label>
                    <input
                      ref={inputRef}
                      id="purge-confirm-name"
                      value={confirmName}
                      onChange={(event) => setConfirmName(event.target.value)}
                      placeholder={t('workbench.purgeConfirmPlaceholder', { name: manual.name })}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="purge-confirm-input"
                      className="h-8 w-full rounded-md border border-slate-300 px-2 text-[12px] outline-none focus:border-rose-400 focus:ring-2 focus:ring-rose-100"
                    />
                    {confirmName.trim() && !nameMatches ? (
                      <p role="alert" className="mt-1 text-[10.5px] text-rose-600">
                        {t('workbench.purgeNameMismatch')}
                      </p>
                    ) : null}
                  </div>
                </>
              ) : null}

              {error ? (
                <p role="alert" className="mt-2 rounded-md bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700">
                  {error}
                </p>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="flex items-center justify-end gap-1.5 border-t border-slate-100 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-200 px-3 py-1.5 text-[11.5px] font-medium text-slate-700 hover:bg-slate-50"
          >
            {t('workbench.purgeCancel')}
          </button>
          {preview && blocked === null ? (
            <button
              type="button"
              disabled={!canConfirm}
              onClick={() => void handleConfirm()}
              data-testid="purge-confirm-button"
              className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-3 py-1.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-3 w-3" aria-hidden="true" />
              )}
              {t('workbench.purgeConfirmButton')}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ImpactRow({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-1 text-[11px] text-slate-600">
      <span aria-hidden="true" className="h-1 w-1 shrink-0 rounded-full bg-slate-400" />
      <span>{label}</span>
    </div>
  );
}
