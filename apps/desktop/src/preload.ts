import { contextBridge, ipcRenderer } from 'electron';
import type { BootstrapComponentId } from './bootstrap/components.js';
import type { DesktopBootstrapState } from './bootstrap/state.js';
import type { DesktopDirInspection } from './paths.js';

/** How `changeDataDir` treats the contents of the newly selected folder. */
export type DataDirSwitchMode = 'migrate' | 'use-existing' | 'fresh';

/** Tabs of the desktop settings dialog (`storage` → `plugins` → `updates`). */
export type DesktopSettingsTab = 'storage' | 'plugins' | 'updates';

/** Coarse phase of the desktop update check. */
export type DesktopUpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'error';

/**
 * Snapshot of the updater, broadcast by the main process on every transition.
 * The renderer never talks to GitHub itself: it reads this snapshot, asks for a re-check,
 * and opens the release page / installer through `openExternal`.
 */
export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  latestTag: string | null;
  releaseName: string | null;
  releaseUrl: string | null;
  downloadUrl: string | null;
  assetName: string | null;
  assetSize: number | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  checkedAt: string | null;
  dismissedVersion: string | null;
  error: string | null;
}

export interface DesktopRuntimeStatus {
  /** Version of the running desktop shell (`--dita-app-version` from the main process). */
  appVersion: string;
  dataDir: string;
  defaultDataDir: string;
  isCustomDataDir: boolean;
  isEnvOverridden: boolean;
  ditaHome: string | null;
  notoFontDir: string | null;
  pluginGuideDismissed: boolean;
  /** Whether the shell checks for updates on launch. */
  autoCheckUpdates: boolean;
  platform: NodeJS.Platform;
  paths: {
    workspaceDir: string;
    importsRootDir: string;
    dbPath: string;
    publishRootDir: string;
  };
}

export interface ChangeDataDirInput {
  targetDir: string | null;
  mode: DataDirSwitchMode;
}

export interface DesktopPreferencesPatch {
  ditaHome?: string | null;
  notoFontDir?: string | null;
  pluginGuideDismissed?: boolean;
  autoCheckUpdates?: boolean;
}

export interface DitaDesktopBridge {
  readonly isDesktop: true;
  readonly platform: NodeJS.Platform;
  /** Version baked into the packaged shell; read synchronously from `process.argv`. */
  readonly appVersion: string;
  pickDirectory: (defaultPath?: string) => Promise<string | null>;
  getStatus: () => Promise<DesktopRuntimeStatus>;
  inspectDataDir: (targetDir: string) => Promise<DesktopDirInspection>;
  changeDataDir: (input: ChangeDataDirInput) => Promise<DesktopRuntimeStatus>;
  updatePreferences: (patch: DesktopPreferencesPatch) => Promise<DesktopRuntimeStatus>;
  openPath: (targetPath: string) => Promise<string>;
  /** Latest updater snapshot (the main process keeps it in memory). */
  getUpdateState: () => Promise<DesktopUpdateState>;
  /** Non-silent update check; the main process broadcasts the result via `onUpdateStateChanged`. */
  checkForUpdates: () => Promise<DesktopUpdateState>;
  /** Hide an available version until a newer one shows up (`null` restores the reminder). */
  dismissUpdate: (version: string | null) => Promise<DesktopUpdateState>;
  /** Open an `http(s)` URL in the OS browser (release page, installer asset). */
  openExternal: (url: string) => Promise<void>;
  onUpdateStateChanged: (listener: (state: DesktopUpdateState) => void) => () => void;
  /**
   * Subscribes to the "Desktop Settings & Plugins…" menu item; returns an unsubscribe fn.
   * `tab` is optional so an older main process that opens the dialog still lands on storage.
   */
  onOpenDesktopSettings: (listener: (tab?: DesktopSettingsTab) => void) => () => void;
  /** First-launch component install snapshot (JRE / DITA-OT / fonts / Git). */
  getBootstrapState: () => Promise<DesktopBootstrapState>;
  /**
   * Re-runs the component install. Omitting `components` retries exactly what the setup wizard
   * asked for; the main process broadcasts progress through `onBootstrapStateChanged`.
   */
  runBootstrap: (components?: readonly BootstrapComponentId[]) => Promise<DesktopBootstrapState>;
  onBootstrapStateChanged: (listener: (state: DesktopBootstrapState) => void) => () => void;
}

const OPEN_SETTINGS_CHANNEL = 'dita:open-desktop-settings';
const UPDATE_STATE_CHANNEL = 'dita:update-state';
const BOOTSTRAP_STATE_CHANNEL = 'dita:bootstrap-state';
const APP_VERSION_ARG_PREFIX = '--dita-app-version=';

const VALID_SETTINGS_TABS: readonly DesktopSettingsTab[] = ['storage', 'plugins', 'updates'];

/**
 * Reads the version the main process appended via `webPreferences.additionalArguments`.
 *
 * `app.getVersion()` is the only trustworthy source in a packaged build, and a sandboxed
 * preload has no `app` module — so the value is carried over on the command line.
 */
function readAppVersionFromArgv(argv: readonly string[]): string {
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.startsWith(APP_VERSION_ARG_PREFIX)) continue;
    const value = arg.slice(APP_VERSION_ARG_PREFIX.length).trim();
    if (value) return value;
  }
  return '';
}

function toSettingsTab(value: unknown): DesktopSettingsTab | undefined {
  return typeof value === 'string' && VALID_SETTINGS_TABS.includes(value as DesktopSettingsTab)
    ? (value as DesktopSettingsTab)
    : undefined;
}

const bridge: DitaDesktopBridge = {
  isDesktop: true,
  platform: process.platform,
  appVersion: readAppVersionFromArgv(process.argv),
  pickDirectory: (defaultPath?: string) => ipcRenderer.invoke('dita:pick-directory', defaultPath),
  getStatus: () => ipcRenderer.invoke('dita:get-desktop-status'),
  inspectDataDir: (targetDir: string) => ipcRenderer.invoke('dita:inspect-data-dir', targetDir),
  changeDataDir: (input: ChangeDataDirInput) => ipcRenderer.invoke('dita:change-data-dir', input),
  updatePreferences: (patch: DesktopPreferencesPatch) =>
    ipcRenderer.invoke('dita:update-preferences', patch),
  openPath: (targetPath: string) => ipcRenderer.invoke('dita:open-path', targetPath),
  getUpdateState: () => ipcRenderer.invoke('dita:get-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('dita:check-for-updates'),
  dismissUpdate: (version: string | null) => ipcRenderer.invoke('dita:dismiss-update', version),
  openExternal: (url: string) => ipcRenderer.invoke('dita:open-external', url),
  onUpdateStateChanged: (listener: (state: DesktopUpdateState) => void) => {
    const handler = (_event: unknown, state: DesktopUpdateState) => {
      listener(state);
    };
    ipcRenderer.on(UPDATE_STATE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(UPDATE_STATE_CHANNEL, handler);
    };
  },
  onOpenDesktopSettings: (listener: (tab?: DesktopSettingsTab) => void) => {
    const handler = (_event: unknown, rawTab: unknown) => {
      listener(toSettingsTab(rawTab));
    };
    ipcRenderer.on(OPEN_SETTINGS_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(OPEN_SETTINGS_CHANNEL, handler);
    };
  },
  getBootstrapState: () => ipcRenderer.invoke('dita:get-bootstrap-state'),
  runBootstrap: (components?: readonly BootstrapComponentId[]) =>
    ipcRenderer.invoke('dita:run-bootstrap', components ?? null),
  onBootstrapStateChanged: (listener: (state: DesktopBootstrapState) => void) => {
    const handler = (_event: unknown, state: DesktopBootstrapState) => {
      listener(state);
    };
    ipcRenderer.on(BOOTSTRAP_STATE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(BOOTSTRAP_STATE_CHANNEL, handler);
    };
  },
};

contextBridge.exposeInMainWorld('ditaDesktop', bridge);
