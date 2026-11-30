import { useEffect, useRef, useState } from 'react';
import { CircleHelp, Settings, Sparkles } from 'lucide-react';
import type { IdentityResponse, IdentityUser } from '../services/identity-api';
import { isDesktopApp } from '../services/desktop-bridge.js';
import { useAiStore } from '../ai/ai-store';
import { useHelpCenterStore } from '../store/help-center-store';
import { hasPendingDesktopUpdate, useDesktopStore } from '../store/desktop-store.js';
import { useI18n } from '../i18n/index.js';
import { getAppVersionTag, getReleaseUrl } from '../lib/app-version.js';
import { HELP_OFFLINE } from '../lib/help-links.js';
import { IdentitySwitcher } from './IdentitySwitcher';
import { LocaleSwitcher } from './LocaleSwitcher';

export interface SessionSettingsMenuProps {
  identity: IdentityResponse | null;
  currentUser: IdentityUser | null;
  onChangeIdentity: (userId: string) => void;
  /** Trigger test id — one per surface so screens keep their existing anchors. */
  testId?: string;
  menuTestId?: string;
  /** Optional override for the menu's accessible name. */
  menuAriaLabel?: string;
}

/**
 * Session chrome (identity, interface language, help center) behind one gear.
 *
 * Every workbench surface already spends its header pixels on document state, so these three
 * controls must look and behave identically in the editor, the translation center and the review
 * workbench: one trigger, one popover, one dismissal contract (outside pointerdown or Escape).
 */
export function SessionSettingsMenu({
  identity,
  currentUser,
  onChangeIdentity,
  testId,
  menuTestId,
  menuAriaLabel,
}: SessionSettingsMenuProps) {
  const { t } = useI18n();
  const openHelp = useHelpCenterStore((state) => state.open);
  const openAiSettings = useAiStore((state) => state.openSettings);
  const aiConfig = useAiStore((state) => state.config);
  const openDesktopDialog = useDesktopStore((state) => state.openDialog);
  const updateState = useDesktopStore((state) => state.updateState);
  const desktop = isDesktopApp();
  /** The offline demo has no API, so an AI settings entry there could only open an empty form. */
  const staticDemo = import.meta.env.VITE_STATIC_DEMO === 'true';
  const aiUnconfigured = aiConfig !== null && !aiConfig.configured;
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const versionTag = getAppVersionTag();
  const pendingUpdateVersion = hasPendingDesktopUpdate(updateState) ? updateState?.latestVersion : null;
  const versionTitle = pendingUpdateVersion
    ? t('header.settings.updateAvailableTitle', { version: pendingUpdateVersion })
    : t('header.settings.versionTitle', { version: versionTag });
  const versionRowClass =
    'flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-50 hover:text-slate-700';
  const versionRowBody = (
    <>
      <span className="truncate">DITAEditor</span>
      <span className="font-mono text-[10px] text-slate-400">{versionTag}</span>
      {pendingUpdateVersion ? (
        <span
          data-testid="session-settings-update-pill"
          title={t('header.settings.updateAvailableTitle', { version: pendingUpdateVersion })}
          className="ml-auto shrink-0 rounded-full bg-blue-50 px-1.5 py-[1px] text-[9px] font-semibold text-blue-700"
        >
          {t('header.settings.updateAvailable')}
        </span>
      ) : null}
    </>
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid={testId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('header.settings.aria')}
        title={t('header.settings.title')}
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex items-center justify-center rounded-md border p-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
          open
            ? 'border-blue-300 bg-blue-50 text-blue-700'
            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
        }`}
      >
        <Settings className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={menuAriaLabel ?? t('header.settings.title')}
          data-testid={menuTestId}
          className="absolute right-0 top-full z-50 mt-1 min-w-[280px] rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 rounded px-1 py-1">
            <span className="text-[11px] font-medium text-slate-500">
              {t('header.settings.identity')}
            </span>
            <IdentitySwitcher
              identity={identity}
              currentUser={currentUser}
              onChange={onChangeIdentity}
            />
          </div>
          <div className="flex items-center justify-between gap-2 rounded px-1 py-1">
            <span className="text-[11px] font-medium text-slate-500">
              {t('header.settings.language')}
            </span>
            <LocaleSwitcher />
          </div>
          {!staticDemo ? (
            <button
              type="button"
              role="menuitem"
              data-testid="session-settings-ai"
              onClick={() => {
                setOpen(false);
                openAiSettings('llm');
              }}
              title={t('header.settings.ai')}
              className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] font-medium text-slate-700 transition-colors hover:bg-blue-50 hover:text-blue-800"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {t('header.settings.ai')}
              {aiUnconfigured ? (
                <span
                  data-testid="session-settings-ai-unconfigured"
                  aria-hidden="true"
                  title={t('header.settings.aiUnconfigured')}
                  className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                />
              ) : null}
            </button>
          ) : null}
          <div className="my-1 h-px bg-slate-100" aria-hidden="true" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              openHelp();
            }}
            title={t('help.openTitle')}
            aria-label={t('help.openAria')}
            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] font-medium text-slate-700 transition-colors hover:bg-blue-50 hover:text-blue-800"
          >
            <CircleHelp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t('header.settings.help')}
          </button>
          <div className="my-1 h-px bg-slate-100" aria-hidden="true" />
          {desktop ? (
            <button
              type="button"
              role="menuitem"
              data-testid="session-settings-version"
              title={versionTitle}
              onClick={() => {
                setOpen(false);
                openDesktopDialog('updates');
              }}
              className={versionRowClass}
            >
              {versionRowBody}
            </button>
          ) : HELP_OFFLINE ? (
            <div data-testid="session-settings-version" title={versionTitle} className={versionRowClass}>
              {versionRowBody}
            </div>
          ) : (
            <a
              data-testid="session-settings-version"
              href={getReleaseUrl()}
              target="_blank"
              rel="noopener noreferrer"
              title={versionTitle}
              className={versionRowClass}
            >
              {versionRowBody}
            </a>
          )}
        </div>
      ) : null}
    </div>
  );
}
