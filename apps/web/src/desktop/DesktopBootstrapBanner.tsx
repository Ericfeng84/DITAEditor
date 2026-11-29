/**
 * First-launch progress for the runtime components the Windows setup wizard pre-selected.
 *
 * Desktop only and completely passive: it never blocks editing, it disappears once everything is
 * in place, and a failed download keeps an explicit retry next to the manual install guide. The
 * snapshot itself is owned by the main process (`dita:bootstrap-state`).
 */

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Loader2, PlugZap, X } from 'lucide-react';
import { useI18n } from '../i18n/index.js';
import type { MessageKey } from '../i18n/messages/index.js';
import {
  isDesktopApp,
  type BootstrapComponentId,
  type BootstrapComponentState,
} from '../services/desktop-bridge.js';
import { useDesktopStore } from '../store/desktop-store.js';
import { formatAssetSize } from './DesktopUpdateBanner.js';

export interface DesktopBootstrapBannerProps {
  /** Single-line strip for cramped surfaces (editor, translation pages). */
  compact?: boolean;
}

const COMPONENT_LABEL_KEYS: Record<BootstrapComponentId, MessageKey> = {
  jre: 'desktop.bootstrap.component.jre',
  'dita-ot': 'desktop.bootstrap.component.ditaOt',
  'noto-cjk': 'desktop.bootstrap.component.noto',
  git: 'desktop.bootstrap.component.git',
  markitdown: 'desktop.bootstrap.component.markitdown',
};

const PHASE_LABEL_KEYS: Record<BootstrapComponentState['phase'], MessageKey> = {
  pending: 'desktop.bootstrap.phase.pending',
  downloading: 'desktop.bootstrap.phase.downloading',
  extracting: 'desktop.bootstrap.phase.extracting',
  installing: 'desktop.bootstrap.phase.installing',
  done: 'desktop.bootstrap.phase.done',
  error: 'desktop.bootstrap.phase.error',
};

export function DesktopBootstrapBanner({ compact = false }: DesktopBootstrapBannerProps) {
  const { t } = useI18n();
  const state = useDesktopStore((store) => store.bootstrapState);
  const retryBootstrap = useDesktopStore((store) => store.retryBootstrap);
  const openDialog = useDesktopStore((store) => store.openDialog);
  /** Hides one finished/failed run without forgetting it, so a retry brings the banner back. */
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);

  const desktop = isDesktopApp();
  if (!desktop || !state) return null;

  const running = state.status === 'running';
  const failed = state.status === 'error';
  const unknown = state.unknownComponents;
  if (
    (!running && !failed && unknown.length === 0) ||
    (dismissedAt !== null && state.finishedAt === dismissedAt)
  ) {
    return null;
  }

  const total = state.components.length;
  const finished = state.components.filter(
    (component) => component.phase === 'done' || component.phase === 'error',
  ).length;
  const current = state.components.find((component) => component.id === state.currentId) ?? null;
  const currentLabel = current ? t(COMPONENT_LABEL_KEYS[current.id]) : null;
  const currentPhase = current ? t(PHASE_LABEL_KEYS[current.phase]) : null;
  const bytes =
    current && current.phase === 'downloading'
      ? `${formatAssetSize(current.receivedBytes) ?? '0 B'} / ${
          formatAssetSize(current.totalBytes) ?? t('desktop.bootstrap.unknownSize')
        }`
      : null;
  const percent = Math.max(0, Math.min(100, state.overallPercent));

  const tone = failed
    ? {
        box: 'border-rose-200 bg-rose-50/80 text-rose-900',
        icon: 'text-rose-600',
        bar: 'bg-rose-500',
        track: 'bg-rose-100',
      }
    : {
        box: 'border-sky-200 bg-sky-50/80 text-sky-900',
        icon: 'text-sky-600',
        bar: 'bg-sky-500',
        track: 'bg-sky-100',
      };

  const Icon = failed ? AlertTriangle : running ? Loader2 : CheckCircle2;

  return (
    <div
      data-testid={compact ? 'desktop-bootstrap-banner-compact' : 'desktop-bootstrap-banner'}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border ${tone.box} ${
        compact ? 'mx-2 mt-1.5 px-3 py-1.5' : 'px-3 py-2'
      }`}
    >
      <Icon
        className={`h-3.5 w-3.5 shrink-0 ${tone.icon} ${running ? 'animate-spin' : ''}`}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold">
          {failed
            ? t('desktop.bootstrap.errorTitle')
            : t('desktop.bootstrap.title', { done: String(finished), total: String(total) })}
        </p>
        <p className="text-[10px] leading-relaxed opacity-90">
          {failed
            ? (state.error ?? t('desktop.bootstrap.errorBody'))
            : currentLabel && currentPhase
              ? t('desktop.bootstrap.current', { component: currentLabel, phase: currentPhase })
              : t('desktop.bootstrap.body')}
          {bytes ? <span className="ml-2 font-mono text-[9.5px]">{bytes}</span> : null}
        </p>
        {running ? (
          <div className={`mt-1 h-1 w-full overflow-hidden rounded-full ${tone.track}`}>
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${tone.bar}`}
              style={{ width: `${percent}%` }}
              role="progressbar"
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={t('desktop.bootstrap.progressAria')}
            />
          </div>
        ) : null}
        {unknown.length > 0 ? (
          <p className="mt-0.5 text-[9.5px] leading-relaxed opacity-80">
            {t('desktop.bootstrap.unknown', { list: unknown.join(', ') })}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {failed ? (
          <button
            type="button"
            data-testid="desktop-bootstrap-banner-retry"
            onClick={() => {
              setDismissedAt(null);
              void retryBootstrap();
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-rose-600 px-2.5 text-[10.5px] font-medium text-white transition-colors hover:bg-rose-700"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            {t('desktop.bootstrap.retry')}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="desktop-bootstrap-banner-plugins"
          onClick={() => openDialog('plugins')}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-[10.5px] font-medium text-slate-700 transition-colors hover:bg-slate-50"
        >
          <PlugZap className="h-3.5 w-3.5" aria-hidden="true" />
          {t('desktop.bootstrap.openPlugins')}
        </button>
        {running ? null : (
          <button
            type="button"
            data-testid="desktop-bootstrap-banner-dismiss"
            onClick={() => setDismissedAt(state.finishedAt)}
            aria-label={t('desktop.bootstrap.dismiss')}
            title={t('desktop.bootstrap.dismiss')}
            className="inline-flex h-7 items-center rounded-md px-1.5 text-[10.5px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
