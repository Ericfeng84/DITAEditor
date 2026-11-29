/**
 * Ambient "a newer release exists" notice.
 *
 * Two densities: the default block sits at the top of the manual hub, `compact` is a single-line
 * strip used above the editor and the translation screens. Both are desktop-only and stay hidden
 * while the advertised version is skipped — see `hasPendingDesktopUpdate()`.
 */

import { useEffect } from 'react';
import { ArrowUpCircle, Download, ExternalLink, X } from 'lucide-react';
import { useI18n } from '../i18n/index.js';
import { getAppVersion } from '../lib/app-version.js';
import { getDesktopBridge, isDesktopApp } from '../services/desktop-bridge.js';
import { hasPendingDesktopUpdate, useDesktopStore } from '../store/desktop-store.js';

export interface DesktopUpdateBannerProps {
  /** Single-line strip for cramped surfaces (editor, translation pages). */
  compact?: boolean;
}

/** `18.4 MB` / `940 KB`; `null` when the release asset carries no usable size. */
export function formatAssetSize(bytes: number | null | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit] ?? 'B'}`;
}

/**
 * Open a release page / installer asset in the user's browser.
 *
 * Desktop goes through `shell.openExternal` (the main process validates the scheme); the browser
 * fallback only exists so a shared component can be reused without a bridge.
 */
export function openExternalUrl(url: string | null | undefined): void {
  if (!url) return;
  const bridge = getDesktopBridge();
  if (bridge?.openExternal) {
    void bridge.openExternal(url);
    return;
  }
  if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer');
}

export function DesktopUpdateBanner({ compact = false }: DesktopUpdateBannerProps) {
  const { t } = useI18n();
  const updateState = useDesktopStore((state) => state.updateState);
  const refreshUpdateState = useDesktopStore((state) => state.refreshUpdateState);
  const dismissUpdate = useDesktopStore((state) => state.dismissUpdate);
  const openDialog = useDesktopStore((state) => state.openDialog);
  const desktop = isDesktopApp();
  const pending = desktop && hasPendingDesktopUpdate(updateState);

  // A banner mounted on a route the settings dialog never visited still needs a snapshot to know
  // whether it should render; the shell usually got there first, so this is a one-shot fallback.
  useEffect(() => {
    if (!desktop) return;
    if (useDesktopStore.getState().updateState) return;
    void refreshUpdateState();
  }, [desktop, refreshUpdateState]);

  if (!pending || !updateState) return null;

  const current = updateState.currentVersion || getAppVersion();
  const latest = updateState.latestVersion ?? '';
  const size = formatAssetSize(updateState.assetSize);
  const assetLine =
    updateState.assetName && size
      ? t('desktop.update.asset', { name: updateState.assetName, size })
      : (updateState.assetName ?? size);
  const downloadUrl = updateState.downloadUrl;
  const primaryUrl = downloadUrl ?? updateState.releaseUrl;
  const primaryLabel = downloadUrl ? t('desktop.update.download') : t('desktop.update.openRelease');

  return (
    <div
      data-testid={compact ? 'desktop-update-banner-compact' : 'desktop-update-banner'}
      className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-blue-200 bg-blue-50/80 text-blue-900 ${
        compact ? 'mx-2 mt-1.5 px-3 py-1.5' : 'px-3 py-2'
      }`}
    >
      <ArrowUpCircle className="h-3.5 w-3.5 shrink-0 text-blue-600" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold">
          {t('desktop.update.title', { version: latest })}
        </p>
        <p className="text-[10px] text-blue-800/90">
          {t('desktop.update.body', { current, latest })}
          {assetLine ? <span className="ml-2 font-mono text-[9.5px]">{assetLine}</span> : null}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {primaryUrl ? (
          <button
            type="button"
            data-testid="desktop-update-banner-download"
            onClick={() => openExternalUrl(primaryUrl)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-blue-600 px-2.5 text-[10.5px] font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            {primaryLabel}
          </button>
        ) : null}
        {compact ? (
          <button
            type="button"
            data-testid="desktop-update-banner-details"
            onClick={() => openDialog('updates')}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-blue-200 bg-white px-2.5 text-[10.5px] font-medium text-blue-800 transition-colors hover:bg-blue-50"
          >
            {t('desktop.update.details')}
          </button>
        ) : updateState.releaseUrl ? (
          <button
            type="button"
            data-testid="desktop-update-banner-notes"
            onClick={() => openExternalUrl(updateState.releaseUrl)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-blue-200 bg-white px-2.5 text-[10.5px] font-medium text-blue-800 transition-colors hover:bg-blue-50"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            {t('desktop.update.notes')}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="desktop-update-banner-skip"
          onClick={() => void dismissUpdate(latest)}
          title={t('desktop.update.skipHint', { version: latest })}
          aria-label={t('desktop.update.skip')}
          className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[10.5px] font-medium text-blue-700/80 transition-colors hover:bg-blue-100 hover:text-blue-900"
        >
          {compact ? <X className="h-3.5 w-3.5" aria-hidden="true" /> : t('desktop.update.skip')}
        </button>
      </div>
    </div>
  );
}
