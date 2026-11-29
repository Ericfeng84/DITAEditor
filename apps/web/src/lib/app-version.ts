/**
 * One source of truth for the version string the workbench renders.
 *
 * `vite.config.ts` injects `import.meta.env.VITE_APP_VERSION` from `apps/web/package.json`
 * (overridable through `VITE_APP_VERSION` / `RELEASE_VERSION` so a release build can stamp the
 * tag it is shipping). Inside DITAEditor Desktop the packaged shell is authoritative — a stale
 * renderer bundle must never claim a different version than the app it runs in — so
 * `getAppVersion()` prefers `window.ditaDesktop.appVersion`.
 */

import { getDesktopBridge } from '../services/desktop-bridge.js';
import { HELP_REPO_URL } from './help-links.js';

/** Strips a leading `v`/`V` and surrounding whitespace so `v1.9.0` and `1.9.0` compare equal. */
export function normalizeAppVersion(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/^v/i, '');
}

/** Version injected at build time; `0.0.0` only if the injection silently failed. */
export const APP_VERSION = normalizeAppVersion(import.meta.env.VITE_APP_VERSION) || '0.0.0';

/** `v1.9.0` — the shape rendered by the version pills. */
export const APP_VERSION_TAG = `v${APP_VERSION}`;

/** Desktop shell version when available, otherwise the bundled renderer version. */
export function getAppVersion(): string {
  const bridge = getDesktopBridge();
  const shellVersion = typeof bridge?.appVersion === 'string' ? normalizeAppVersion(bridge.appVersion) : '';
  return shellVersion || APP_VERSION;
}

/** `v1.9.0` for the running app (shell version in desktop). */
export function getAppVersionTag(): string {
  return `v${getAppVersion()}`;
}

/**
 * GitHub release page for a version. Used by the browser build (no updater) so the version pill
 * links to the matching release notes, and by the desktop updater when no asset matches.
 */
export function getReleaseUrl(version?: string): string {
  const target = normalizeAppVersion(version ?? getAppVersion()) || APP_VERSION;
  return `${HELP_REPO_URL}/releases/tag/v${target}`;
}
