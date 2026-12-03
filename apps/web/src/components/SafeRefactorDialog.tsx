import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Lock, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type { RefactorRequest } from '@dita/core';
import { DiffViewer } from './DiffViewer.js';
import { useI18n } from '../i18n/index.js';
import type { MessageKey } from '../i18n/index.js';
import type {
  LockConflict,
  RefactorAffectedFile,
  RefactorPreviewResult,
  ReplaceApplyFileInput,
  ReplacePreviewFile,
  ReplacePreviewResponse,
} from '../services/search-refactor-api.js';

export interface DirtyTabRef {
  path: string;
  fileName: string;
}

type RefactorKind = RefactorRequest['kind'];

export interface SafeRefactorDialogProps {
  open: boolean;
  /** `batch-replace` shares this shell so both flows get the same diff + guard rails. */
  mode: 'refactor' | 'batch-replace';
  kind?: RefactorKind;
  /** New path / key / ID (refactor mode only). */
  value?: string;
  onChangeValue?: (value: string) => void;
  preview?: RefactorPreviewResult | null;
  replacePreview?: ReplacePreviewResponse | null;
  previewing: boolean;
  previewError: string | null;
  applying?: boolean;
  applyError?: string | null;
  canWrite: boolean;
  /** Open tabs whose in-memory XML diverges from the baseline. */
  dirtyTabs?: DirtyTabRef[];
  savingDirtyTabs?: boolean;
  onSaveDirtyTabs?: () => void;
  onRefreshPreview: () => void;
  onApplyRefactor?: () => void;
  onApplyReplace?: (
    files: ReplaceApplyFileInput[],
    options: { skipLockedByOthers: boolean },
  ) => void;
  onClose: () => void;
  onJumpToFile?: (filePath: string) => void;
}

const VALUE_LABEL: Record<RefactorKind, MessageKey> = {
  'rename-file': 'sr.refactor.newPath',
  'rename-key': 'sr.refactor.newKey',
  'rename-id': 'sr.refactor.newId',
};

const TITLE: Record<RefactorKind, MessageKey> = {
  'rename-file': 'sr.refactor.title.renameFile',
  'rename-key': 'sr.refactor.title.renameKey',
  'rename-id': 'sr.refactor.title.renameId',
};

const ROLE_LABEL: Record<RefactorAffectedFile['role'], MessageKey> = {
  primary: 'sr.refactor.role.primary',
  reference: 'sr.refactor.role.reference',
  keydef: 'sr.refactor.role.keydef',
};

function xmlErrorText(error: unknown): string | undefined {
  if (!error) return undefined;
  if (typeof error === 'string') return error;
  const e = error as { line?: number; column?: number; message?: string };
  const where = e.line !== undefined ? `${e.line}:${e.column ?? 1}` : null;
  return [where, e.message ?? ''].filter(Boolean).join(' ') || undefined;
}

interface DiffEntry {
  filePath: string;
  role?: RefactorAffectedFile['role'];
  beforeXml: string;
  afterXml: string;
  editCount: number;
  wellFormed: boolean;
  xmlError?: string;
  binary?: boolean;
  lockStatus: RefactorAffectedFile['lockStatus'];
  lockedBy?: { userId: string; userName: string };
}

function conflictPaths(conflicts: LockConflict[] | undefined): Set<string> {
  return new Set((conflicts ?? []).map((entry) => entry.filePath));
}

/**
 * Phase 23 unified apply dialog. One shell, two flows:
 * - Safe refactor (`rename-file` / `rename-key` / `rename-id`) — strict: any foreign lock blocks apply.
 * - Batch search replace — per-file opt-in with an explicit "skip locked" switch.
 * Both flows intercept unsaved open tabs before letting the user apply, because applying would
 * otherwise silently overwrite the in-memory XML the editor still holds.
 */
export function SafeRefactorDialog({
  open,
  mode,
  kind = 'rename-file',
  value = '',
  onChangeValue,
  preview = null,
  replacePreview = null,
  previewing = false,
  previewError = null,
  applying = false,
  applyError = null,
  canWrite,
  dirtyTabs = [],
  savingDirtyTabs = false,
  onSaveDirtyTabs,
  onRefreshPreview,
  onApplyRefactor,
  onApplyReplace,
  onClose,
  onJumpToFile,
}: SafeRefactorDialogProps) {
  const { t } = useI18n();
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [skipLocked, setSkipLocked] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const refactorFiles = preview?.affectedFiles ?? [];
  const replaceFiles = replacePreview?.files ?? [];

  const entries: DiffEntry[] = useMemo(() => {
    if (mode === 'batch-replace') {
      return replaceFiles
        .filter((file) => selectedFiles.has(file.filePath))
        .map((file) => ({
          filePath: file.filePath,
          beforeXml: file.beforeXml,
          afterXml: file.afterXml,
          editCount: file.matchCount,
          wellFormed: file.wellFormed,
          xmlError: xmlErrorText(file.xmlError),
          lockStatus: file.lockStatus,
          lockedBy: file.lockedBy,
        }));
    }
    return refactorFiles.map((file) => ({
      filePath: file.filePath,
      role: file.role,
      beforeXml: file.beforeXml,
      afterXml: file.afterXml,
      editCount: file.editCount,
      wellFormed: file.wellFormed,
      xmlError: xmlErrorText(file.xmlError),
      binary: file.isBinary,
      lockStatus: file.lockStatus,
      lockedBy: file.lockedBy,
    }));
  }, [mode, refactorFiles, replaceFiles, selectedFiles]);

  // Reset the batch selection whenever a new preview arrives; malformed files start unchecked.
  useEffect(() => {
    if (!open || mode !== 'batch-replace') return;
    setSelectedFiles(new Set(replaceFiles.filter((file) => file.wellFormed).map((file) => file.filePath)));
    setSkipLocked(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, replacePreview]);

  useEffect(() => {
    if (entries.length === 0) {
      setSelectedPath(null);
      return;
    }
    setSelectedPath((prev) =>
      prev && entries.some((entry) => entry.filePath === prev) ? prev : entries[0]?.filePath ?? null,
    );
  }, [entries]);

  if (!open) return null;

  const malformed = (mode === 'batch-replace' ? replaceFiles : refactorFiles).filter(
    (file) => !file.wellFormed,
  );
  const lockConflicts = (mode === 'batch-replace' ? replacePreview?.lockConflicts : preview?.lockConflicts) ?? [];
  const foreignLockPaths = conflictPaths(lockConflicts);
  const blockingErrors = preview?.blockingErrors ?? [];
  const warnings = (mode === 'batch-replace' ? replacePreview?.warnings : preview?.warnings) ?? [];
  const notes = preview?.notes ?? [];
  const activeEntry = entries.find((entry) => entry.filePath === selectedPath) ?? null;

  // A batch replace is only blocked by locks the user actually selected: unchecking a
  // foreign-locked file is a legitimate way to proceed without touching someone else's draft.
  const selectedConflicts = lockConflicts.filter((conflict) => selectedFiles.has(conflict.filePath));
  const applicableFiles = replaceFiles.filter(
    (file) =>
      selectedFiles.has(file.filePath) && !(skipLocked && foreignLockPaths.has(file.filePath)),
  );
  const dirtyBlocked = dirtyTabs.length > 0;
  const lockBlocked =
    mode === 'batch-replace'
      ? selectedConflicts.length > 0 && !skipLocked
      : lockConflicts.length > 0;
  const selectionBlocked = mode === 'batch-replace' && applicableFiles.length === 0;
  const canApply =
    canWrite &&
    !applying &&
    !previewing &&
    !dirtyBlocked &&
    !lockBlocked &&
    !selectionBlocked &&
    previewError === null &&
    (mode === 'batch-replace' ? applicableFiles.length > 0 : Boolean(preview?.canApply));

  const title = t(mode === 'batch-replace' ? 'sr.refactor.title.batchReplace' : TITLE[kind]);

  const toggleFile = (file: ReplacePreviewFile) => {
    if (!file.wellFormed) return;
    setSelectedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(file.filePath)) next.delete(file.filePath);
      else next.add(file.filePath);
      return next;
    });
  };

  const handleApply = () => {
    if (!canApply) return;
    if (mode === 'batch-replace') {
      onApplyReplace?.(
        applicableFiles.map((file) => ({
          filePath: file.filePath,
          afterXml: file.afterXml,
          expectedHash: file.baseHash,
        })),
        { skipLockedByOthers: skipLocked },
      );
      return;
    }
    onApplyRefactor?.();
  };

  const totalReplacements = replacePreview?.totalReplacements ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4"
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="safe-refactor-dialog"
        data-mode={mode}
        className="flex h-[min(720px,88vh)] w-[min(1080px,96vw)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
      >
        <header className="flex shrink-0 items-start gap-2 border-b border-slate-200 px-3 py-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold text-slate-900">{title}</h2>
            <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{t('sr.refactor.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('sr.refactor.close')}
            data-testid="safe-refactor-close"
            className="shrink-0 rounded border border-slate-200 p-1 text-slate-500 hover:bg-slate-50"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-3">
          {mode === 'refactor' ? (
            <div className="flex shrink-0 items-end gap-2">
              <label className="min-w-0 flex-1">
                <span className="block text-[10px] font-semibold text-slate-500">{t(VALUE_LABEL[kind])}</span>
                <input
                  type="text"
                  value={value}
                  data-testid="sr-refactor-value"
                  aria-label={t(VALUE_LABEL[kind])}
                  onChange={(ev) => onChangeValue?.(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' && !previewing) {
                      ev.preventDefault();
                      onRefreshPreview();
                    }
                  }}
                  readOnly={!canWrite}
                  className="mt-0.5 w-full rounded-md border border-slate-200 px-1.5 py-1 font-mono text-[11px] focus:border-blue-400 focus:outline-none"
                />
              </label>
              <button
                type="button"
                onClick={onRefreshPreview}
                disabled={previewing || !canWrite}
                data-testid="sr-refresh-preview"
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <RefreshCw
                  className={`h-3 w-3 ${previewing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {previewing ? t('sr.refactor.previewing') : t('sr.refactor.refresh')}
              </button>
            </div>
          ) : (
            <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] text-slate-600">
              <span className="font-semibold text-slate-700">
                {t('sr.refactor.batch.selected', {
                  count: selectedFiles.size,
                  replacements: totalReplacements,
                })}
              </span>
              {lockConflicts.length > 0 ? (
                <label className="inline-flex items-center gap-1 text-[10.5px] font-medium text-amber-800">
                  <input
                    type="checkbox"
                    checked={skipLocked}
                    data-testid="sr-skip-locked"
                    onChange={(ev) => setSkipLocked(ev.target.checked)}
                    className="h-3 w-3 accent-amber-600"
                  />
                  {t('sr.refactor.batch.skipLocked')}
                </label>
              ) : null}
            </div>
          )}

          {dirtyBlocked ? (
            <div
              role="alert"
              data-testid="sr-dirty-tabs"
              className="shrink-0 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10.5px] text-amber-900"
            >
              <div className="flex items-center gap-1 font-semibold">
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                {t('sr.refactor.dirtyTitle')}
              </div>
              <p className="mt-0.5 leading-snug">{t('sr.refactor.dirtyBody')}</p>
              <ul className="mt-1 space-y-0.5">
                {dirtyTabs.map((tab) => (
                  <li key={tab.path} title={tab.path} className="truncate font-mono text-[10px]">
                    {tab.fileName}
                  </li>
                ))}
              </ul>
              {onSaveDirtyTabs ? (
                <button
                  type="button"
                  onClick={onSaveDirtyTabs}
                  disabled={savingDirtyTabs}
                  data-testid="sr-save-dirty"
                  className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-amber-600 px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                >
                  <Check className="h-3 w-3" aria-hidden="true" />
                  {savingDirtyTabs ? t('sr.refactor.dirtySaving') : t('sr.refactor.dirtySave')}
                </button>
              ) : null}
            </div>
          ) : null}

          {lockBlocked ? (
            <p
              role="alert"
              data-testid="sr-lock-banner"
              className="flex shrink-0 items-start gap-1 rounded-md border border-rose-300 bg-rose-50 px-2 py-1.5 text-[10.5px] text-rose-800"
            >
              <Lock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-all">
                {t('sr.refactor.lockedBanner', { paths: lockConflicts.map((c) => c.filePath).join(', ') })}
              </span>
            </p>
          ) : null}

          {blockingErrors.length > 0 ? (
            <p
              role="alert"
              data-testid="sr-blocked-banner"
              className="flex shrink-0 items-start gap-1 rounded-md border border-rose-300 bg-rose-50 px-2 py-1.5 text-[10.5px] text-rose-800"
            >
              <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-all">
                {t('sr.refactor.blockedBanner', { message: blockingErrors.join(' · ') })}
              </span>
            </p>
          ) : null}

          {malformed.length > 0 ? (
            <ul
              data-testid="sr-malformed-banner"
              className="shrink-0 space-y-0.5 rounded-md border border-rose-300 bg-rose-50 px-2 py-1.5 text-[10px] text-rose-800"
            >
              {malformed.map((file) => (
                <li key={file.filePath} className="break-all">
                  {t('sr.refactor.malformed', {
                    path: file.filePath,
                    message: xmlErrorText(file.xmlError) ?? '',
                  })}
                </li>
              ))}
            </ul>
          ) : null}

          {previewError ? (
            <p role="alert" className="shrink-0 rounded-md border border-rose-300 bg-rose-50 px-2 py-1 text-[10.5px] text-rose-800">
              {previewError}
            </p>
          ) : null}
          {applyError ? (
            <p role="alert" className="shrink-0 rounded-md border border-rose-300 bg-rose-50 px-2 py-1 text-[10.5px] text-rose-800">
              {t('sr.refactor.failed', { message: applyError })}
            </p>
          ) : null}

          <div className="flex min-h-0 flex-1 gap-2">
            <div className="flex w-[260px] shrink-0 flex-col overflow-hidden rounded-lg border border-slate-200">
              <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-slate-50 px-2 py-1">
                <span className="text-[10px] font-semibold text-slate-600">
                  {t('sr.refactor.affectedFiles', {
                    count: mode === 'batch-replace' ? replaceFiles.length : refactorFiles.length,
                  })}
                </span>
                {mode === 'batch-replace' && lockConflicts.length > 0 ? (
                  <span className="rounded-full bg-amber-100 px-1 text-[9px] font-semibold text-amber-800">
                    {t('sr.refactor.batch.partialLocked', { count: lockConflicts.length })}
                  </span>
                ) : null}
              </div>
              <ul className="min-h-0 flex-1 overflow-auto">
                {mode === 'batch-replace'
                  ? replaceFiles.map((file) => {
                      const foreign = foreignLockPaths.has(file.filePath);
                      return (
                        <li key={file.filePath} data-testid="sr-file-row" data-file-path={file.filePath}>
                          <label
                            className={`flex cursor-pointer items-start gap-1 px-2 py-1 ${
                              selectedPath === file.filePath ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                            } ${file.wellFormed ? '' : 'opacity-60'}`}
                          >
                            <input
                              type="checkbox"
                              checked={selectedFiles.has(file.filePath)}
                              disabled={!file.wellFormed || !canWrite}
                              data-testid="sr-file-checkbox"
                              aria-label={t('sr.refactor.batch.include', { path: file.filePath })}
                              onChange={() => toggleFile(file)}
                              className="mt-0.5 h-3 w-3 shrink-0 accent-blue-600"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-mono text-[10px] text-slate-700">
                                {file.filePath}
                              </span>
                              <span className="flex items-center gap-1 text-[9px] text-slate-400">
                                <span>{t('sr.refactor.edits', { count: file.matchCount })}</span>
                                {foreign ? (
                                  <span className="inline-flex items-center gap-0.5 text-amber-700">
                                    <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                                    {file.lockedBy
                                      ? t('sr.refactor.lock.foreign', { user: file.lockedBy.userName })
                                      : t('sr.refactor.lock.foreign', { user: '…' })}
                                  </span>
                                ) : null}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.preventDefault();
                                setSelectedPath(file.filePath);
                              }}
                              className="shrink-0 rounded px-1 text-[9px] font-semibold text-blue-700 hover:underline"
                            >
                              {t('sr.refactor.selectFile')}
                            </button>
                          </label>
                        </li>
                      );
                    })
                  : refactorFiles.map((file) => (
                      <li key={file.filePath} data-testid="sr-file-row" data-file-path={file.filePath}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedPath(file.filePath);
                            onJumpToFile?.(file.filePath);
                          }}
                          className={`flex w-full flex-col gap-0.5 px-2 py-1 text-left ${
                            selectedPath === file.filePath ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-1">
                            <span className="truncate font-mono text-[10px] text-slate-700">
                              {file.filePath}
                            </span>
                            <span className="shrink-0 rounded bg-slate-100 px-1 text-[8.5px] text-slate-500">
                              {t(ROLE_LABEL[file.role])}
                            </span>
                          </span>
                          <span className="flex flex-wrap items-center gap-1 text-[9px] text-slate-400">
                            {file.isBinary ? (
                              <span>{t('sr.refactor.binary')}</span>
                            ) : (
                              <span>{t('sr.refactor.edits', { count: file.editCount })}</span>
                            )}
                            <LockBadge
                              lockStatus={file.lockStatus}
                              userName={file.lockedBy?.userName}
                            />
                          </span>
                        </button>
                      </li>
                    ))}
              </ul>
              {notes.length > 0 || warnings.length > 0 ? (
                <div className="shrink-0 space-y-0.5 border-t border-slate-200 bg-slate-50/70 px-2 py-1 text-[9px] leading-snug">
                  {warnings.map((warning) => (
                    <p key={warning} className="text-amber-800">
                      {warning}
                    </p>
                  ))}
                  {notes.map((note) => (
                    <p key={note} className="text-slate-500">
                      {note}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
              {activeEntry ? (
                <div className="flex items-center gap-1 text-[10px] text-slate-500">
                  <span className="min-w-0 flex-1 truncate font-mono text-slate-700">
                    {activeEntry.filePath}
                  </span>
                  <span className="shrink-0">{t('sr.refactor.edits', { count: activeEntry.editCount })}</span>
                </div>
              ) : (
                <p className="text-[10.5px] text-slate-400">{t('sr.refactor.selectFile')}</p>
              )}
              <div className="min-h-0 flex-1" data-testid="sr-diff">
                {activeEntry ? (
                  <DiffViewer
                    oldText={activeEntry.beforeXml}
                    newText={activeEntry.afterXml}
                    fromLabel={t('sr.refactor.diffOld')}
                    toLabel={t('sr.refactor.diffNew')}
                  />
                ) : null}
              </div>
            </div>
          </div>

          {preview && preview.preservedIndirectCount > 0 ? (
            <p className="shrink-0 text-[10px] text-slate-500">
              {t('sr.refactor.preservedIndirect', { count: preview.preservedIndirectCount })}
            </p>
          ) : null}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
          >
            {t('sr.refactor.cancel')}
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={!canApply}
            data-testid="sr-apply"
            className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Check className="h-3 w-3" aria-hidden="true" />
            {applying ? t('sr.refactor.applying') : t('sr.refactor.apply')}
          </button>
        </footer>
      </div>
    </div>
  );
}

function LockBadge({
  lockStatus,
  userName,
}: {
  lockStatus: RefactorAffectedFile['lockStatus'];
  userName?: string;
}) {
  const { t } = useI18n();
  if (lockStatus === 'owned') {
    return <span className="text-emerald-700">{t('sr.refactor.lock.mine')}</span>;
  }
  if (lockStatus === 'locked-by-other') {
    return (
      <span className="inline-flex items-center gap-0.5 text-amber-700">
        <Lock className="h-2.5 w-2.5" aria-hidden="true" />
        {t('sr.refactor.lock.foreign', { user: userName ?? '…' })}
      </span>
    );
  }
  return <span className="text-slate-400">{t('sr.refactor.lock.free')}</span>;
}
