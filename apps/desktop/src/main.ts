import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';
import { createServer, resetDitaRuntimeCache, type DitaRuntimeOptions } from '@dita/api';
import {
  parseBootstrapComponentIds,
  type BootstrapComponentId,
} from './bootstrap/components.js';
import { runBootstrap } from './bootstrap/bootstrap-service.js';
import { consumeInstallerOptions, INSTALLER_OPTIONS_FILENAME } from './bootstrap/installer-options.js';
import {
  createBootstrapState,
  createIdleBootstrapState,
  type DesktopBootstrapState,
} from './bootstrap/state.js';
import { createCommandRunner } from './bootstrap/system.js';
import {
  augmentDesktopPath,
  ensureInitialWorkspace,
  inspectDataDirCandidate,
  resolveDesktopPaths,
  type DesktopRuntimePaths,
} from './paths.js';
import { migrateDesktopDataDir } from './migration.js';
import { loadDesktopSettings, saveDesktopSettings, type DesktopSettings } from './settings.js';
import { checkForDesktopUpdate, createInitialUpdateState } from './updater.js';
import type {
  DataDirSwitchMode,
  DesktopRuntimeStatus,
  DesktopSettingsTab,
  DesktopUpdateState,
} from './preload.js';

type ApiServer = ReturnType<typeof createServer>;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const VALID_SWITCH_MODES: readonly DataDirSwitchMode[] = ['migrate', 'use-existing', 'fresh'];
const UPDATE_STATE_CHANNEL = 'dita:update-state';
const OPEN_SETTINGS_CHANNEL = 'dita:open-desktop-settings';
const BOOTSTRAP_STATE_CHANNEL = 'dita:bootstrap-state';
/** Delay before the launch-time silent update check (keeps startup and first paint fast). */
const UPDATE_INITIAL_DELAY_MS = 4_000;
/** Background re-check cadence while the shell stays open. */
const UPDATE_POLL_INTERVAL_MS = 12 * 60 * 60 * 1000;

// Finder/Start-Menu launches inherit a minimal PATH; enrich it before any child process
// (`git`, `java`, `dita`, `docling`, `markitdown`) is spawned by the embedded server.
process.env.PATH = augmentDesktopPath(process.env.PATH);

let mainWindow: BrowserWindow | null = null;
let apiServer: ApiServer | null = null;
let serverUrl: string | null = null;
let serverOrigin: string | null = null;
let isShuttingDown = false;

let activeSettings: DesktopSettings = {};
let activePaths: DesktopRuntimePaths;
/** Cached updater snapshot broadcast to the renderer and served by `dita:get-update-state`. */
let updateState: DesktopUpdateState = createInitialUpdateState('', null);
/** In-flight check, so a menu click plus a renderer click only hit GitHub once. */
let updateCheckPromise: Promise<DesktopUpdateState> | null = null;
let updatePollTimer: NodeJS.Timeout | null = null;
/**
 * Mutable runtime options shared with the embedded server. `createServer` keeps this object
 * by reference, so mutating it in place makes new `ditaHome` / `notoFontDir` visible to
 * `PublishService`, `validateStrict` and the ingest agent without a restart.
 */
const ditaRuntimeOptions: DitaRuntimeOptions = { pluginDir: '' };

/** Latest first-launch component run; broadcast on `dita:bootstrap-state`. */
let bootstrapState: DesktopBootstrapState = createIdleBootstrapState();
/** Components requested by the setup wizard (or the last retry), reused when `runBootstrap` is called bare. */
let bootstrapComponents: BootstrapComponentId[] = [];
let bootstrapPromise: Promise<DesktopBootstrapState> | null = null;
let bootstrapAbort: AbortController | null = null;

function envDataDirOverride(): string | undefined {
  const value = process.env.DITA_DESKTOP_DATA_DIR?.trim();
  return value ? value : undefined;
}

function computeDesktopPaths(): DesktopRuntimePaths {
  return resolveDesktopPaths({
    isPackaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
    resourcesDir: process.resourcesPath,
    repoRoot: REPO_ROOT,
    dataDirOverride: envDataDirOverride() ?? activeSettings.dataDir,
  });
}

function defaultDataDir(): string {
  return resolveDesktopPaths({
    isPackaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
    resourcesDir: process.resourcesPath,
    repoRoot: REPO_ROOT,
    dataDirOverride: envDataDirOverride(),
  }).dataDir;
}

/** Installed-by-the-app runtimes: `<toolsDir>/jre` and `<toolsDir>/dita-ot`. */
function bundledToolPaths(): { javaHome: string | null; ditaHome: string | null } {
  if (!activePaths) return { javaHome: null, ditaHome: null };
  const javaExecutable = process.platform === 'win32' ? 'java.exe' : 'java';
  const ditaExecutable = process.platform === 'win32' ? 'dita.bat' : 'dita';
  const javaHome = path.join(activePaths.toolsDir, 'jre');
  const ditaHome = path.join(activePaths.toolsDir, 'dita-ot');
  return {
    javaHome: existsSync(path.join(javaHome, 'bin', javaExecutable)) ? javaHome : null,
    ditaHome: existsSync(path.join(ditaHome, 'bin', ditaExecutable)) ? ditaHome : null,
  };
}

/** Prepends a directory to the process PATH once; every spawned child inherits it. */
function ensureOnProcessPath(directory: string): void {
  const segments = (process.env.PATH ?? '').split(path.delimiter);
  if (segments.includes(directory)) return;
  process.env.PATH = [directory, ...segments].join(path.delimiter);
}

/**
 * Exports JAVA_HOME for every child process (`dita.bat`, Batik, the ingest parsers). An explicit
 * JAVA_HOME set by the user always wins.
 */
function ensureBundledJavaOnPath(javaHome: string): void {
  if (!process.env.JAVA_HOME) {
    process.env.JAVA_HOME = javaHome;
  }
  ensureOnProcessPath(path.join(javaHome, 'bin'));
}

function applyRuntimeOptions(): void {
  ditaRuntimeOptions.pluginDir = activePaths.pluginDir;
  // A configured folder always wins; otherwise fall back to the runtime the first-launch
  // bootstrap unpacked, so DITA-OT "just works" without touching the settings dialog.
  const bundled = bundledToolPaths();
  const configuredHome = activeSettings.ditaHome?.trim();
  if (configuredHome) {
    ditaRuntimeOptions.ditaHome = configuredHome;
  } else if (bundled.ditaHome) {
    ditaRuntimeOptions.ditaHome = bundled.ditaHome;
  } else {
    delete ditaRuntimeOptions.ditaHome;
  }
  if (activeSettings.notoFontDir) {
    ditaRuntimeOptions.notoFontDir = activeSettings.notoFontDir;
  } else {
    delete ditaRuntimeOptions.notoFontDir;
  }
  if (bundled.javaHome) {
    ensureBundledJavaOnPath(bundled.javaHome);
  }
  // `uv tool install` writes console scripts here (`markitdown.exe`), so the MarkItDown probe
  // and the ingest parser find it without a restart.
  ensureOnProcessPath(path.join(activePaths.toolsDir, 'bin'));
}

function buildStatus(): DesktopRuntimeStatus {
  const fallbackDataDir = defaultDataDir();
  return {
    appVersion: currentAppVersion(),
    dataDir: activePaths.dataDir,
    defaultDataDir: fallbackDataDir,
    isCustomDataDir:
      !envDataDirOverride() && activePaths.dataDir !== path.resolve(fallbackDataDir),
    isEnvOverridden: Boolean(envDataDirOverride()),
    ditaHome: ditaRuntimeOptions.ditaHome ?? null,
    notoFontDir: ditaRuntimeOptions.notoFontDir ?? null,
    pluginGuideDismissed: activeSettings.pluginGuideDismissed === true,
    autoCheckUpdates: activeSettings.autoCheckUpdates !== false,
    platform: process.platform,
    paths: {
      workspaceDir: activePaths.workspaceDir,
      importsRootDir: activePaths.importsRootDir,
      dbPath: activePaths.dbPath,
      publishRootDir: activePaths.publishRootDir,
    },
  };
}

function openDesktopSettingsFromMenu(tab?: DesktopSettingsTab): void {
  const target = BrowserWindow.getFocusedWindow() ?? mainWindow;
  if (!target || target.isDestroyed()) return;
  target.webContents.send(OPEN_SETTINGS_CHANNEL, tab);
}

function currentAppVersion(): string {
  try {
    const version = app.getVersion();
    return typeof version === 'string' ? version : '';
  } catch {
    return '';
  }
}

function applyAboutPanelOptions(): void {
  if (typeof app.setAboutPanelOptions !== 'function') return;
  try {
    app.setAboutPanelOptions({
      applicationName: 'DITAEditor',
      applicationVersion: currentAppVersion(),
      copyright: 'Copyright © DITAEditor Contributors',
    });
  } catch {
    // The about panel is cosmetic: never let it block startup.
  }
}

/** Pushes the cached snapshot to the renderer; a closed window simply skips the broadcast. */
function broadcastUpdateState(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  win.webContents.send(UPDATE_STATE_CHANNEL, updateState);
}

/**
 * Runs one update check and caches the result.
 *
 * Silent (background) checks never surface an offline/rate-limit error over an already clean
 * snapshot, so a laptop waking up without network cannot flash an error banner.
 */
async function performUpdateCheck(silent: boolean): Promise<DesktopUpdateState> {
  const previous = updateState;
  if (!silent) {
    updateState = { ...updateState, status: 'checking', error: null };
    broadcastUpdateState();
  }

  let result: DesktopUpdateState;
  try {
    result = await checkForDesktopUpdate({
      currentVersion: previous.currentVersion || currentAppVersion(),
      dismissedVersion: activeSettings.dismissedUpdateVersion ?? null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = {
      ...previous,
      status: 'error',
      error: message,
      checkedAt: new Date().toISOString(),
    };
  }

  if (silent && result.status === 'error') {
    return previous;
  }

  updateState = {
    ...result,
    dismissedVersion: activeSettings.dismissedUpdateVersion ?? null,
  };
  broadcastUpdateState();
  return updateState;
}

/** Deduplicates concurrent checks (menu click + renderer button + background timer). */
function runUpdateCheck(options: { silent: boolean }): Promise<DesktopUpdateState> {
  if (updateCheckPromise) return updateCheckPromise;
  updateCheckPromise = performUpdateCheck(options.silent).finally(() => {
    updateCheckPromise = null;
  });
  return updateCheckPromise;
}

function dismissUpdate(rawVersion: unknown): DesktopUpdateState {
  if (rawVersion !== null && rawVersion !== undefined && typeof rawVersion !== 'string') {
    throw new Error('version must be a string or null.');
  }
  const trimmed = typeof rawVersion === 'string' ? rawVersion.trim() : '';
  const version = trimmed.length > 0 ? trimmed : null;
  activeSettings = saveDesktopSettings(app.getPath('userData'), {
    dismissedUpdateVersion: version,
  });
  updateState = { ...updateState, dismissedVersion: version };
  broadcastUpdateState();
  return updateState;
}

/** Pushes the latest component-install snapshot; a closed window simply skips the broadcast. */
function broadcastBootstrapState(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  win.webContents.send(BOOTSTRAP_STATE_CHANNEL, bootstrapState);
}

/**
 * `net.fetch` instead of Node's global fetch: it honours the Windows/system proxy settings and
 * the OS certificate store, which matters on corporate machines behind an inspecting proxy.
 */
function netFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  return net.fetch(url, init as Parameters<typeof net.fetch>[1]);
}

/**
 * Applies the one-shot choices the Windows installer recorded, before any path is computed.
 *
 * `dataDir` is only written when the wizard produced one (the installer skips the key when the
 * user kept the default), and an explicit `DITA_DESKTOP_DATA_DIR` always wins.
 */
function applyInstallerOptions(userDataDir: string, settings: DesktopSettings): DesktopSettings {
  const options = consumeInstallerOptions(
    path.join(userDataDir, INSTALLER_OPTIONS_FILENAME),
    process.platform,
  );
  if (!options) return settings;

  bootstrapComponents = options.components;
  bootstrapState = {
    ...createIdleBootstrapState(),
    unknownComponents: options.unknownComponents,
  };

  if (!options.dataDir || envDataDirOverride()) return settings;
  const current = path.resolve(settings.dataDir ?? userDataDir);
  const chosen = path.resolve(options.dataDir);
  if (current === chosen) return settings;
  // A folder on a removed drive / read-only share must not turn the first launch into a hard
  // startup failure: fall back to the default data folder and let the user pick it in-app.
  try {
    mkdirSync(chosen, { recursive: true });
    accessSync(chosen, constants.W_OK);
  } catch (error) {
    console.warn(
      `[desktop] Ignoring the installer data folder "${chosen}": ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return settings;
  }
  return saveDesktopSettings(userDataDir, { dataDir: chosen });
}

/**
 * Downloads + installs the selected runtimes. Idempotent: a second call while a run is in flight
 * returns the same promise, and selecting nothing simply resets the snapshot to idle.
 */
function startBootstrap(ids: readonly BootstrapComponentId[]): Promise<DesktopBootstrapState> {
  if (bootstrapPromise) return bootstrapPromise;

  const { ids: components, unknown } = parseBootstrapComponentIds([...ids]);
  bootstrapComponents = components;
  if (components.length === 0) {
    bootstrapState = { ...createIdleBootstrapState(), unknownComponents: unknown };
    broadcastBootstrapState();
    return Promise.resolve(bootstrapState);
  }

  const controller = new AbortController();
  bootstrapAbort = controller;
  bootstrapState = { ...createBootstrapState(components), unknownComponents: unknown };
  broadcastBootstrapState();

  bootstrapPromise = runBootstrap({
    components,
    toolsDir: activePaths.toolsDir,
    platform: process.platform,
    fetchImpl: netFetch as typeof fetch,
    run: createCommandRunner({
      onLog: (message) => {
        if (!app.isPackaged) console.log(`[bootstrap] ${message}`);
      },
    }),
    signal: controller.signal,
    onState: (state) => {
      bootstrapState = state;
      broadcastBootstrapState();
    },
    log: (message) => {
      if (!app.isPackaged) console.log(`[bootstrap] ${message}`);
    },
  })
    .then((state) => {
      // The new JRE / DITA-OT must be visible to PublishService, validateStrict and the
      // environment probe without a restart: mutate the shared options and drop the probe cache.
      applyRuntimeOptions();
      resetDitaRuntimeCache();
      bootstrapState = state;
      broadcastBootstrapState();
      return state;
    })
    .catch((error: unknown) => {
      bootstrapState = {
        ...bootstrapState,
        status: 'error',
        currentId: null,
        error: error instanceof Error ? error.message : String(error),
        finishedAt: new Date().toISOString(),
      };
      broadcastBootstrapState();
      return bootstrapState;
    })
    .finally(() => {
      bootstrapPromise = null;
      bootstrapAbort = null;
    });

  return bootstrapPromise;
}

/**
 * Schedules the launch check (4 s after the first successful load) plus a 12 h poll.
 * `DITA_DISABLE_UPDATE_CHECK=1` disables both, which packaged/offline CI images rely on.
 */
function scheduleAutomaticUpdateChecks(): void {
  if (process.env.DITA_DISABLE_UPDATE_CHECK === '1') return;
  if (updatePollTimer) {
    clearInterval(updatePollTimer);
    updatePollTimer = null;
  }

  const win = mainWindow;
  if (win && !win.isDestroyed()) {
    win.webContents.once('did-finish-load', () => {
      const timer = setTimeout(() => {
        if (activeSettings.autoCheckUpdates === false) return;
        void runUpdateCheck({ silent: true });
      }, UPDATE_INITIAL_DELAY_MS);
      timer.unref();
    });
  }

  updatePollTimer = setInterval(() => {
    if (activeSettings.autoCheckUpdates === false) return;
    void runUpdateCheck({ silent: true });
  }, UPDATE_POLL_INTERVAL_MS);
  updatePollTimer.unref();
}

function buildApplicationMenu(): Menu {
  const isMac = process.platform === 'darwin';
  const settingsItem: MenuItemConstructorOptions = {
    label: 'Desktop Settings & Plugins...',
    accelerator: 'CmdOrCtrl+,',
    click: () => {
      openDesktopSettingsFromMenu();
    },
  };
  const checkForUpdatesItem: MenuItemConstructorOptions = {
    label: 'Check for Updates…',
    click: () => {
      // Mirror the web "version & updates" tab, then start a visible check right away.
      openDesktopSettingsFromMenu('updates');
      void runUpdateCheck({ silent: false });
    },
  };
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              checkForUpdatesItem,
              { type: 'separator' as const },
              settingsItem,
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: isMac
        ? [{ role: 'close' }]
        : [settingsItem, checkForUpdatesItem, { type: 'separator' }, { role: 'quit' }],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'delete' },
        { type: 'separator' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? [{ type: 'separator' as const }, { role: 'front' as const }]
          : [{ role: 'close' as const }]),
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

async function startEmbeddedServer(): Promise<string> {
  const paths = activePaths;

  if (!existsSync(path.join(paths.webDistDir, 'index.html'))) {
    throw new Error(
      `Built web workbench not found at "${paths.webDistDir}". Run "pnpm --filter @dita/web build" first.`,
    );
  }

  mkdirSync(paths.importsRootDir, { recursive: true });
  mkdirSync(paths.worktreesRootDir, { recursive: true });
  mkdirSync(paths.publishRootDir, { recursive: true });
  ensureInitialWorkspace(paths.sampleTemplateDir, paths.workspaceDir);

  apiServer = createServer({
    workspaceDir: paths.workspaceDir,
    importsRootDir: paths.importsRootDir,
    dbPath: paths.dbPath,
    worktreesRootDir: paths.worktreesRootDir,
    publishRootDir: paths.publishRootDir,
    webDistDir: paths.webDistDir,
    // Shared by reference: `dita:update-preferences` mutates this object in place.
    ditaRuntime: ditaRuntimeOptions,
    htmlThemesDir: paths.htmlThemesDir,
    pdfThemesDir: paths.pdfThemesDir,
    // `GET /health` reports the packaged shell version (module A contract).
    appVersion: currentAppVersion(),
    logger: !app.isPackaged,
  });

  const address = await apiServer.listen({ port: 0, host: '127.0.0.1' });
  serverUrl = address;
  serverOrigin = new URL(address).origin;
  return address;
}

/**
 * Closes only the embedded Fastify server (and its SQLite handle) while keeping the window
 * alive. Required before a data-folder migration: the DB must be closed & checkpointed first.
 * Chromium keeps HTTP/1.1 and SSE sockets open, so idle connections are dropped and a
 * lingering stream is force-closed after a short grace period; Fastify's `onClose` hook can
 * therefore always run `database.close()` before we touch the SQLite files.
 */
async function shutdownServerOnly(): Promise<void> {
  if (!apiServer) return;
  const server = apiServer;
  apiServer = null;
  const delay = (ms: number) => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), ms));

  const closePromise = server.close().catch(() => undefined);
  try {
    server.server.closeIdleConnections();
  } catch {
    // Unlistened or already-closed servers have no connections to drop.
  }

  const settled = await Promise.race([
    closePromise.then(() => true),
    delay(2_000).then(() => false),
  ]);
  if (!settled) {
    try {
      server.server.closeAllConnections();
    } catch {
      // Ignore: the server may have finished closing between the race and this call.
    }
    await Promise.race([closePromise, delay(1_000)]);
  }
}

/** Reloads the renderer after the server was restarted on a different port. */
function scheduleWindowReload(url: string): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  // Give the IPC reply a tick to flush before the renderer context is replaced.
  setTimeout(() => {
    if (!win.isDestroyed()) {
      void win.loadURL(url);
    }
  }, 150);
}

/**
 * Restarts the embedded server against freshly resolved paths and reloads the window.
 * Paths are recomputed from `activeSettings`/env so callers only have to persist settings.
 */
async function restartEmbeddedServer(): Promise<void> {
  await shutdownServerOnly();
  activePaths = computeDesktopPaths();
  applyRuntimeOptions();
  const url = await startEmbeddedServer();
  scheduleWindowReload(url);
}

function createMainWindow(targetUrl: string): BrowserWindow {
  const preloadPath = path.join(__dirname, 'preload.cjs');
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'DITAEditor',
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // A sandboxed preload has no `app` module; carry the shell version on the command line.
      additionalArguments: [`--dita-app-version=${currentAppVersion()}`],
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      // Allow same-origin popups (e.g. published HTML5 preview) inside Electron;
      // open external links in the OS default browser.
      if (serverOrigin && parsed.origin === serverOrigin) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 1200,
            height: 820,
            autoHideMenuBar: true,
            webPreferences: {
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        void shell.openExternal(url);
      }
    } catch {
      // Ignore malformed URLs.
    }
    return { action: 'deny' };
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  void win.loadURL(targetUrl);
  return win;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

async function changeDataDir(
  rawInput: unknown,
): Promise<DesktopRuntimeStatus> {
  if (envDataDirOverride()) {
    throw new Error(
      'The data folder is pinned by the DITA_DESKTOP_DATA_DIR environment variable; unset it to change it here.',
    );
  }
  if (isShuttingDown) {
    throw new Error('The application is shutting down.');
  }

  const input =
    rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
  const mode = input.mode;
  if (typeof mode !== 'string' || !VALID_SWITCH_MODES.includes(mode as DataDirSwitchMode)) {
    throw new Error('Invalid data folder switch mode.');
  }
  const switchMode = mode as DataDirSwitchMode;
  const rawTarget = typeof input.targetDir === 'string' ? input.targetDir.trim() : '';
  const previousSettings = activeSettings;

  // `targetDir: null` resets to the default (userData) folder without copying anything.
  if (!rawTarget) {
    if (switchMode === 'migrate') {
      throw new Error('Select a target folder to migrate into.');
    }
    await shutdownServerOnly();
    try {
      activeSettings = saveDesktopSettings(app.getPath('userData'), { dataDir: null });
      await restartEmbeddedServer();
    } catch (error) {
      await recoverFromFailedSwitch(previousSettings);
      throw error;
    }
    return buildStatus();
  }

  const inspection = inspectDataDirCandidate(rawTarget, activePaths.dataDir);
  if (inspection.error && !inspection.writable) {
    throw new Error(inspection.error);
  }
  if (inspection.isSameAsCurrent) {
    throw new Error('That folder is already the active data folder.');
  }
  if (inspection.isNestedConflict) {
    // Migrating into a nested folder would recursively copy data into itself.
    throw new Error(
      'The target folder and the current data folder cannot be nested inside one another.',
    );
  }
  if (!inspection.writable) {
    throw new Error(`The target folder is not writable: ${inspection.path}`);
  }
  if (switchMode === 'migrate' && inspection.hasExistingData) {
    throw new Error(
      'The target folder already contains DITAEditor data. Use "use existing" instead of migrating.',
    );
  }
  if (switchMode === 'fresh' && inspection.hasExistingData) {
    throw new Error(
      'The target folder already contains DITAEditor data. Use "use existing" to keep it.',
    );
  }

  // SQLite must be closed (and checkpointed) before files are copied.
  await shutdownServerOnly();
  try {
    if (switchMode === 'migrate') {
      migrateDesktopDataDir({ fromDir: activePaths.dataDir, toDir: inspection.path });
    }
    activeSettings = saveDesktopSettings(app.getPath('userData'), {
      dataDir: inspection.path,
    });
    await restartEmbeddedServer();
  } catch (error) {
    await recoverFromFailedSwitch(previousSettings);
    throw error;
  }
  return buildStatus();
}

/** Restarts the embedded server on the previous data folder after a failed switch. */
async function recoverFromFailedSwitch(previousSettings: DesktopSettings): Promise<void> {
  try {
    activeSettings = saveDesktopSettings(app.getPath('userData'), {
      dataDir: previousSettings.dataDir ?? null,
    });
    await restartEmbeddedServer();
  } catch {
    // A hard startup failure is surfaced by the caller's original error.
  }
}

function updatePreferences(rawPatch: unknown): DesktopRuntimeStatus {
  const record =
    rawPatch && typeof rawPatch === 'object' ? (rawPatch as Record<string, unknown>) : {};
  const patch: {
    ditaHome?: string | null;
    notoFontDir?: string | null;
    pluginGuideDismissed?: boolean;
    autoCheckUpdates?: boolean;
  } = {};
  if ('ditaHome' in record) {
    patch.ditaHome =
      typeof record.ditaHome === 'string' && record.ditaHome.trim() ? record.ditaHome : null;
  }
  if ('notoFontDir' in record) {
    patch.notoFontDir =
      typeof record.notoFontDir === 'string' && record.notoFontDir.trim()
        ? record.notoFontDir
        : null;
  }
  if (typeof record.pluginGuideDismissed === 'boolean') {
    patch.pluginGuideDismissed = record.pluginGuideDismissed;
  }
  if (typeof record.autoCheckUpdates === 'boolean') {
    patch.autoCheckUpdates = record.autoCheckUpdates;
  }

  activeSettings = saveDesktopSettings(app.getPath('userData'), patch);
  applyRuntimeOptions();
  // Drop the 30 s DITA-OT detection cache so the new ditaHome/notoFontDir is used at once.
  resetDitaRuntimeCache();
  return buildStatus();
}

function registerIpcHandlers(): void {
  ipcMain.handle('dita:pick-directory', async (_event, defaultPath?: string) => {
    const parent = BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined;
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
      ...(defaultPath ? { defaultPath } : {}),
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle('dita:get-desktop-status', () => buildStatus());

  ipcMain.handle('dita:inspect-data-dir', (_event, targetDir?: unknown) => {
    const candidate = requireString(targetDir, 'targetDir');
    return inspectDataDirCandidate(candidate, activePaths.dataDir);
  });

  ipcMain.handle('dita:change-data-dir', (_event, input?: unknown) => changeDataDir(input));

  ipcMain.handle('dita:update-preferences', (_event, patch?: unknown) =>
    updatePreferences(patch),
  );

  ipcMain.handle('dita:open-path', async (_event, targetPath?: unknown) => {
    const resolved = requireString(targetPath, 'targetPath');
    return shell.openPath(resolved);
  });

  ipcMain.handle('dita:get-update-state', () => updateState);

  ipcMain.handle('dita:check-for-updates', () => runUpdateCheck({ silent: false }));

  ipcMain.handle('dita:dismiss-update', (_event, version?: unknown) => dismissUpdate(version));

  ipcMain.handle('dita:open-external', async (_event, url?: unknown) => {
    const target = requireString(url, 'url');
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      throw new Error('Invalid URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only http(s) URLs can be opened externally.');
    }
    await shell.openExternal(target);
  });

  ipcMain.handle('dita:get-bootstrap-state', () => bootstrapState);

  ipcMain.handle('dita:run-bootstrap', (_event, rawComponents?: unknown) => {
    // Bare call = retry exactly what the setup wizard (or the last attempt) asked for.
    if (rawComponents === undefined || rawComponents === null) {
      return startBootstrap(bootstrapComponents);
    }
    return startBootstrap(parseBootstrapComponentIds(rawComponents).ids);
  });
}

async function shutdownServer(): Promise<void> {
  if (!apiServer) return;
  const server = apiServer;
  apiServer = null;
  // Close BrowserWindows first so Chromium drops HTTP/1.1 keep-alive & SSE connections
  // before Fastify drains; race with a short deadline so quitting can never hang.
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.destroy();
    }
  }
  try {
    await Promise.race([
      server.close(),
      new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
    ]);
  } catch {
    // Ignore shutdown errors while quitting.
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('before-quit', (event) => {
    bootstrapAbort?.abort();
    if (!apiServer || isShuttingDown) return;
    event.preventDefault();
    isShuttingDown = true;
    void shutdownServer().finally(() => {
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverUrl) {
      mainWindow = createMainWindow(serverUrl);
      scheduleAutomaticUpdateChecks();
    }
  });

  void app
    .whenReady()
    .then(async () => {
      // Preferences always live in `userData`, never inside the (possibly custom) dataDir.
      const userDataDir = app.getPath('userData');
      activeSettings = loadDesktopSettings(userDataDir);
      // The Windows setup wizard records its one-shot choices here: a data folder and the
      // optional runtimes to download on this very launch.
      activeSettings = applyInstallerOptions(userDataDir, activeSettings);
      updateState = createInitialUpdateState(
        currentAppVersion(),
        activeSettings.dismissedUpdateVersion ?? null,
      );
      activePaths = computeDesktopPaths();
      applyRuntimeOptions();
      applyAboutPanelOptions();
      Menu.setApplicationMenu(buildApplicationMenu());
      registerIpcHandlers();
      const url = await startEmbeddedServer();
      mainWindow = createMainWindow(url);
      scheduleAutomaticUpdateChecks();
      if (bootstrapComponents.length > 0) {
        void startBootstrap(bootstrapComponents);
      }
    })
    .catch((error: unknown) => {
      const detail = error instanceof Error ? error.stack || error.message : String(error);
      dialog.showErrorBox('DITAEditor Failed to Start', detail);
      app.exit(1);
    });
}
