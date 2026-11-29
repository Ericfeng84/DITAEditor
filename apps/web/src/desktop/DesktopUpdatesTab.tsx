/**
 * "Version & updates" pane of the desktop settings dialog.
 *
 * Read-only facts (current version, platform) plus the two user controls the main process owns:
 * the launch-time auto-check preference and an explicit non-silent check. Everything the updater
 * reports — up to date, available, error — is rendered from `DesktopUpdateState`, so the pane can
 * never disagree with the banner or the header dot.
 */

import { useEffect } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { formatDateTime, useI18n } from '../i18n/index.js';
import { getAppVersion } from '../lib/app-version.js';
import { getDesktopBridge, isDesktopApp } from '../services/desktop-bridge.js';
import { hasPendingDesktopUpdate, useDesktopStore } from '../store/desktop-store.js';
import { formatAssetSize, openExternalUrl } from './DesktopUpdateBanner.js';

const PRIMARY_BTN =
  'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 text-[11.5px] ' +
  'font-semibold text-white shadow-sm shadow-blue-600/20 transition-colors hover:bg-blue-700 ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 disabled:cursor-not-allowed disabled:opacity-45';

const SECONDARY_BTN =
  'inline-flex h-7 items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 ' +
  'text-[11px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 disabled:cursor-not-allowed disabled:opacity-45';

const PLATFORM_LABELS: Record<string, string> = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux',
};

/** Release notes are Markdown; a one-paragraph plain-text preview is all this pane shows. */
function notesPreview(notes: string | null): string | null {
  if (!notes) return null;
  const flattened = notes.replace(/\s+/g, ' ').trim();
  if (!flattened) return null;
  return flattened.length > 420 ? `${flattened.slice(0, 420)}…` : flattened;
}

export function DesktopUpdatesTab() {
  const { t, locale } = useI18n();
  const status = useDesktopStore((state) => state.status);
  const updateState = useDesktopStore((state) => state.updateState);
  const updateChecking = useDesktopStore((state) => state.updateChecking);
  const busy = useDesktopStore((state) => state.busy);
  const checkForUpdates = useDesktopStore((state) => state.checkForUpdates);
  const refreshUpdateState = useDesktopStore((state) => state.refreshUpdateState);
  const dismissUpdate = useDesktopStore((state) => state.dismissUpdate);
  const updatePreferences = useDesktopStore((state) => state.updatePreferences);
  const desktop = isDesktopApp();
  const bridge = getDesktopBridge();

  useEffect(() => {
    if (!desktop) return;
    void refreshUpdateState();
  }, [desktop, refreshUpdateState]);

  if (!desktop) {
    return <p className="text-[11px] text-slate-500">{t('desktop.updates.desktopOnly')}</p>;
  }

  const currentVersion = status?.appVersion || getAppVersion();
  const rawPlatform = status?.platform ?? bridge?.platform ?? '';
  const platformLabel = PLATFORM_LABELS[rawPlatform] ?? rawPlatform;
  const autoCheck = status?.autoCheckUpdates ?? true;
  const phase = updateState?.status ?? 'idle';
  const checking = updateChecking || phase === 'checking';
  const latest = updateState?.latestVersion ?? null;
  const pending = hasPendingDesktopUpdate(updateState);
  const skipped = Boolean(latest) && updateState?.dismissedVersion === latest;
  const notes = notesPreview(updateState?.releaseNotes ?? null);
  const size = formatAssetSize(updateState?.assetSize);
  const primaryUrl = updateState?.downloadUrl ?? updateState?.releaseUrl ?? null;
  const primaryLabel = updateState?.downloadUrl
    ? t('desktop.updates.download')
    : t('desktop.updates.openRelease');

  return (
    <div className="space-y-3">
      <section className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[11px] font-semibold text-slate-700">{t('desktop.updates.current')}</h3>
            <p className="mt-0.5 font-mono text-[16px] font-semibold text-slate-900" data-testid="desktop-updates-current">
              v{currentVersion}
            </p>
            <p className="mt-0.5 text-[10.5px] text-slate-500" data-testid="desktop-updates-platform">
              {t('desktop.updates.platform')} · {platformLabel || '—'}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <button
              type="button"
              data-testid="desktop-updates-check"
              onClick={() => void checkForUpdates()}
              disabled={checking}
              aria-label={t('desktop.updates.checkAria')}
              className={SECONDARY_BTN}
            >
              {checking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {checking ? t('desktop.updates.checking') : t('desktop.updates.check')}
            </button>
            <p className="text-[10px] text-slate-500" data-testid="desktop-updates-last-checked">
              {updateState?.checkedAt
                ? t('desktop.updates.lastChecked', { time: formatDateTime(updateState.checkedAt, locale) })
                : t('desktop.updates.neverChecked')}
            </p>
          </div>
        </div>

        <div className="mt-3 flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 px-2 py-1.5">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-slate-700">{t('desktop.updates.autoCheck')}</p>
            <p className="text-[10px] text-slate-500">{t('desktop.updates.autoCheckHint')}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoCheck}
            aria-label={t('desktop.updates.autoCheck')}
            data-testid="desktop-updates-auto-check"
            disabled={busy}
            onClick={() => void updatePreferences({ autoCheckUpdates: !autoCheck })}
            className={`relative mt-0.5 inline-flex h-4 w-8 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
              autoCheck ? 'bg-blue-600' : 'bg-slate-300'
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${
                autoCheck ? 'translate-x-4' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-3" data-testid="desktop-updates-status">
        <h3 className="text-[11px] font-semibold text-slate-700">{t('desktop.updates.statusTitle')}</h3>

        {checking ? (
          <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-600">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" aria-hidden="true" />
            {t('desktop.updates.checking')}
          </div>
        ) : phase === 'error' ? (
          <div className="mt-2 rounded-md border border-rose-200 bg-rose-50/80 px-2 py-1.5">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-rose-800">
              <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
              {t('desktop.updates.error')}
            </p>
            <p className="mt-0.5 break-words font-mono text-[10px] text-rose-700" data-testid="desktop-updates-error">
              {updateState?.error ?? '—'}
            </p>
            <button
              type="button"
              data-testid="desktop-updates-retry"
              onClick={() => void checkForUpdates()}
              className={`${SECONDARY_BTN} mt-1.5`}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('desktop.updates.retry')}
            </button>
          </div>
        ) : pending && latest ? (
          <div className="mt-2 rounded-md border border-blue-200 bg-blue-50/70 px-2.5 py-2">
            <p className="flex items-center gap-1.5 text-[11.5px] font-semibold text-blue-900">
              <ArrowUpCircle className="h-4 w-4 text-blue-600" aria-hidden="true" />
              {t('desktop.updates.available', { version: latest })}
            </p>
            {updateState?.publishedAt ? (
              <p className="mt-0.5 text-[10px] text-blue-800/90">
                {t('desktop.updates.releasedAt', {
                  date: formatDateTime(updateState.publishedAt, locale),
                })}
              </p>
            ) : null}

            {notes ? (
              <div className="mt-1.5 rounded border border-blue-100 bg-white/80 px-2 py-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-blue-800/70">
                  {t('desktop.updates.notesTitle')}
                </p>
                <p className="mt-0.5 text-[10.5px] leading-relaxed text-slate-700" data-testid="desktop-updates-notes">
                  {notes}
                </p>
              </div>
            ) : (
              <p className="mt-1 text-[10.5px] text-blue-800/80">{t('desktop.updates.notesEmpty')}</p>
            )}

            {updateState?.assetName ? (
              <p className="mt-1 flex items-center gap-1.5 font-mono text-[9.5px] text-blue-900/80">
                <Package className="h-3 w-3" aria-hidden="true" />
                {size
                  ? t('desktop.updates.asset', { name: updateState.assetName, size })
                  : updateState.assetName}
              </p>
            ) : (
              <p className="mt-1 text-[10px] text-blue-800/80">{t('desktop.updates.noAsset')}</p>
            )}

            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {primaryUrl ? (
                <button
                  type="button"
                  data-testid="desktop-updates-download"
                  onClick={() => openExternalUrl(primaryUrl)}
                  className={PRIMARY_BTN}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  {primaryLabel}
                </button>
              ) : null}
              {updateState?.releaseUrl ? (
                <a
                  href={updateState.releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="desktop-updates-release-link"
                  className={SECONDARY_BTN}
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('desktop.updates.githubRelease')}
                </a>
              ) : null}
              <button
                type="button"
                data-testid="desktop-updates-skip"
                onClick={() => void dismissUpdate(latest)}
                title={t('desktop.update.skipHint', { version: latest })}
                className={`${SECONDARY_BTN} ml-auto`}
              >
                {t('desktop.updates.skip')}
              </button>
            </div>
          </div>
        ) : phase === 'available' && skipped && latest ? (
          <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2">
            <p className="text-[11px] text-slate-700" data-testid="desktop-updates-dismissed">
              {t('desktop.updates.dismissed', { version: latest })}
            </p>
            <button
              type="button"
              data-testid="desktop-updates-restore"
              onClick={() => void dismissUpdate(null)}
              className={`${SECONDARY_BTN} mt-1.5`}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {t('desktop.updates.restore')}
            </button>
          </div>
        ) : phase === 'up-to-date' ? (
          <div className="mt-2 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-2" data-testid="desktop-updates-up-to-date">
            <p className="flex items-center gap-1.5 text-[11.5px] font-semibold text-emerald-800">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              {t('desktop.updates.upToDate')}
            </p>
            <p className="mt-0.5 text-[10.5px] text-emerald-800/80">
              {t('desktop.updates.upToDateHint', { current: `v${currentVersion}` })}
            </p>
          </div>
        ) : (
          <div className="mt-2 flex items-start gap-2 text-[11px] text-slate-600" data-testid="desktop-updates-idle">
            <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            <div>
              <p className="font-medium text-slate-700">{t('desktop.updates.idle')}</p>
              <p className="text-[10.5px] text-slate-500">{t('desktop.updates.idleHint')}</p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
