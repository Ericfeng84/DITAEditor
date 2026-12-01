import {
  AlertCircle,
  ArrowUpRight,
  FileCode2,
  FileText,
  GitBranch,
  Image as ImageGlyph,
  Loader2,
  Map as MapGlyph,
  RefreshCw,
  X,
} from 'lucide-react';
import { useMemo } from 'react';

import { formatRelativeTime, useI18n } from '../i18n/index.js';
import type {
  TranslationSourceChangeCommit,
  TranslationSourceChangesPayload,
} from '../services/translation-api.js';
import { FileStatusBadge } from './TranslationFileInspectorDrawer.js';

export interface TranslationSourceChangesDrawerProps {
  open: boolean;
  payload: TranslationSourceChangesPayload | null;
  loading: boolean;
  error: string | null;
  /** `link.sourceBranch` — the branch these commits are being read from. */
  sourceBranch: string | null;
  canEdit: boolean;
  busy: boolean;
  onClose: () => void;
  onRetry: () => void;
  /** "Check the source manual now" — re-scans the source repository. */
  onScan: () => void;
  onJumpToFile: (sourcePath: string) => void;
}

const CHANGE_TONE: Record<string, string> = {
  A: 'bg-emerald-100 text-emerald-800',
  M: 'bg-amber-100 text-amber-800',
  D: 'bg-rose-100 text-rose-800',
  R: 'bg-violet-100 text-violet-800',
};

const CHANGE_KEY = {
  A: 'translation.changeKind.added',
  M: 'translation.changeKind.modified',
  D: 'translation.changeKind.deleted',
  R: 'translation.sourceChanges.renamed',
} as const;

function kindIcon(kind: TranslationSourceChangeCommit['affectedFiles'][number]['fileKind']) {
  if (kind === 'map' || kind === 'keydef_map') return MapGlyph;
  if (kind === 'asset') return ImageGlyph;
  if (kind === 'ditaval') return FileCode2;
  return FileText;
}

/**
 * Phase 20 — "why is my ledger stale?" drawer.
 *
 * The ledger can show a topic as `outdated` without explaining *which* upstream commit caused it.
 * This panel lists the `baseCommit..sourceHead` range and, for every tracked file a commit touches,
 * jumps straight into that row. It reads pre-existing store state only — opening it never scans,
 * re-materialises or writes anything.
 */
export function TranslationSourceChangesDrawer({
  open,
  payload,
  loading,
  error,
  sourceBranch,
  canEdit,
  busy,
  onClose,
  onRetry,
  onScan,
  onJumpToFile,
}: TranslationSourceChangesDrawerProps) {
  const { t } = useI18n();
  const commits = useMemo(() => payload?.commits ?? [], [payload]);
  const ahead = payload?.commitsAhead ?? 0;

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" data-testid="translation-source-changes-drawer">
      <button
        type="button"
        aria-label={t('translation.sourceChanges.close')}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-slate-900/20"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={t('translation.sourceChanges.title')}
        className="relative flex h-full w-full max-w-[420px] flex-col border-l border-slate-200 bg-white shadow-2xl"
      >
        <header className="border-b border-slate-200 px-2.5 py-2">
          <div className="flex items-center gap-1">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
            <h2 className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-slate-900">
              {t('translation.sourceChanges.title')}
            </h2>
            <button
              type="button"
              data-testid="translation-source-changes-refresh"
              onClick={onRetry}
              disabled={loading}
              aria-label={t('translation.sourceChanges.refreshAria')}
              title={t('translation.sourceChanges.refreshAria')}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="translation-source-changes-close"
              onClick={onClose}
              aria-label={t('translation.sourceChanges.close')}
              title={t('translation.sourceChanges.close')}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <p
            className="mt-1 text-[10.5px] text-slate-600"
            data-testid="translation-source-changes-subtitle"
          >
            {ahead > 0
              ? t('translation.sourceChanges.subtitle', { count: ahead })
              : t('translation.sourceChanges.subtitleNone')}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[9.5px] text-slate-500">
            {payload?.baseCommit ? (
              <span className="rounded bg-slate-100 px-1 font-mono">
                {t('translation.sourceChanges.base', {
                  commit: payload.baseCommit.slice(0, 7),
                })}
              </span>
            ) : null}
            {sourceBranch ? (
              <span className="truncate font-mono text-slate-400">{sourceBranch}</span>
            ) : null}
            {ahead > 0 ? (
              <span className="rounded bg-amber-50 px-1 font-medium text-amber-800 tabular-nums">
                {t('translation.sourceChanges.commitsAhead', { count: ahead })}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            data-testid="translation-source-changes-scan"
            onClick={onScan}
            disabled={!canEdit || busy}
            className="mt-1.5 inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[10.5px] font-medium text-slate-800 hover:border-slate-500 disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
            {busy ? t('translation.sourceChanges.scanning') : t('translation.sourceChanges.scan')}
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-2" data-testid="translation-source-changes-body">
          {error ? (
            <div className="flex flex-col items-start gap-1.5 text-[11px] text-rose-700">
              <p className="flex items-start gap-1">
                <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                {t('translation.sourceChanges.error', { message: error })}
              </p>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[10.5px] font-medium text-slate-700 hover:border-slate-300"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                {t('translation.inspector.retry')}
              </button>
            </div>
          ) : loading && commits.length === 0 ? (
            <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              {t('translation.sourceChanges.loading')}
            </p>
          ) : commits.length === 0 ? (
            <div className="rounded border border-slate-200 bg-slate-50/70 p-2">
              <p className="text-[11px] font-semibold text-slate-800">
                {t('translation.sourceChanges.emptyTitle')}
              </p>
              <p className="mt-0.5 text-[10.5px] text-slate-600">
                {t('translation.sourceChanges.emptyBody')}
              </p>
            </div>
          ) : (
            <ol className="flex flex-col gap-1.5">
              {commits.map((commit) => (
                <li key={commit.hash} data-testid={`translation-source-change-${commit.shortHash}`}>
                  <details open className="rounded border border-slate-200 bg-white">
                    <summary className="flex cursor-pointer items-baseline gap-1 px-1.5 py-1">
                      <span className="shrink-0 font-mono text-[9.5px] text-slate-500">
                        {commit.shortHash}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-slate-800">
                        {commit.message}
                      </span>
                      <span className="shrink-0 text-[9px] tabular-nums text-slate-400">
                        {commit.affectedFiles.length}
                      </span>
                    </summary>
                    <p className="px-1.5 pb-1 text-[9.5px] text-slate-400">
                      {t('translation.sourceChanges.meta', {
                        author: commit.authorName,
                        time: formatRelativeTime(commit.date),
                      })}
                    </p>
                    {commit.affectedFiles.length === 0 ? (
                      <p className="px-1.5 pb-1.5 text-[10px] text-slate-400">
                        {t('translation.sourceChanges.affectedEmpty')}
                      </p>
                    ) : (
                      <>
                        <p className="px-1.5 pb-0.5 text-[9.5px] uppercase tracking-wide text-slate-400">
                          {t('translation.sourceChanges.affected', {
                            count: commit.affectedFiles.length,
                          })}
                        </p>
                        <ul className="flex flex-col">
                          {commit.affectedFiles.map((affected) => {
                            const KindIcon = kindIcon(affected.fileKind);
                            return (
                              <li key={`${commit.hash}:${affected.path}`}>
                                <button
                                  type="button"
                                  data-testid={`translation-source-change-file-${affected.path}`}
                                  onClick={() => onJumpToFile(affected.path)}
                                  title={t('translation.sourceChanges.jump')}
                                  className="flex w-full min-w-0 items-center gap-1 border-t border-slate-100 px-1.5 py-1 text-left hover:bg-blue-50/60"
                                >
                                  <span
                                    className={`shrink-0 rounded px-1 text-[9px] font-bold ${
                                      CHANGE_TONE[affected.changeType] ?? 'bg-slate-100 text-slate-600'
                                    }`}
                                  >
                                    {affected.changeType}
                                  </span>
                                  <KindIcon
                                    className="h-2.5 w-2.5 shrink-0 text-slate-400"
                                    aria-hidden="true"
                                  />
                                  <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-slate-700">
                                    {affected.path}
                                  </span>
                                  {affected.translationStatus ? (
                                    <FileStatusBadge status={affected.translationStatus} />
                                  ) : (
                                    <span className="shrink-0 text-[9px] text-slate-400">
                                      {affected.fileKind === null
                                        ? t('translation.sourceChanges.notTracked')
                                        : t('translation.sourceChanges.statusUnknown')}
                                    </span>
                                  )}
                                  <ArrowUpRight
                                    className="h-2.5 w-2.5 shrink-0 text-slate-300"
                                    aria-hidden="true"
                                  />
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </>
                    )}
                  </details>
                </li>
              ))}
            </ol>
          )}
        </div>
      </aside>
    </div>
  );
}
