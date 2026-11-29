import { create } from 'zustand';
import { getAppVersion } from '../lib/app-version.js';
import {
  getDesktopBridge,
  type BootstrapComponentId,
  type DataDirSwitchMode,
  type DesktopBootstrapState,
  type DesktopPreferencesPatch,
  type DesktopRuntimeStatus,
  type DesktopSettingsTab,
  type DesktopUpdateState,
  type RuntimeEnvironmentReport,
  fetchRuntimeEnvironment,
} from '../services/desktop-bridge.js';

export type { DesktopSettingsTab, DesktopUpdateState, DesktopUpdateStatus } from '../services/desktop-bridge.js';

export interface DesktopState {
  dialogOpen: boolean;
  activeTab: DesktopSettingsTab;
  status: DesktopRuntimeStatus | null;
  statusLoading: boolean;
  statusError: string | null;
  env: RuntimeEnvironmentReport | null;
  envLoading: boolean;
  envError: string | null;
  busy: boolean;
  actionError: string | null;
  /** Latest updater snapshot broadcast by the shell (`null` before the first read / in a browser). */
  updateState: DesktopUpdateState | null;
  /** True while this renderer is waiting on an explicit "Check for updates" round-trip. */
  updateChecking: boolean;
  /** First-launch component install progress (`null` before the first read / in a browser). */
  bootstrapState: DesktopBootstrapState | null;
  openDialog: (tab?: DesktopSettingsTab) => void;
  closeDialog: () => void;
  setActiveTab: (tab: DesktopSettingsTab) => void;
  refreshStatus: () => Promise<void>;
  refreshEnvironment: (force?: boolean) => Promise<void>;
  changeDataDir: (input: { targetDir: string | null; mode: DataDirSwitchMode }) => Promise<boolean>;
  updatePreferences: (patch: DesktopPreferencesPatch) => Promise<boolean>;
  dismissPluginBanner: () => Promise<void>;
  setUpdateState: (state: DesktopUpdateState | null) => void;
  setBootstrapState: (state: DesktopBootstrapState | null) => void;
  refreshBootstrapState: () => Promise<void>;
  retryBootstrap: (components?: readonly BootstrapComponentId[]) => Promise<void>;
  refreshUpdateState: () => Promise<void>;
  checkForUpdates: () => Promise<void>;
  dismissUpdate: (version: string | null) => Promise<void>;
  reset: () => void;
}

function toMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Blank snapshot used before the first IPC read and when synthesising an error state. */
export function emptyDesktopUpdateState(currentVersion = getAppVersion()): DesktopUpdateState {
  return {
    status: 'idle',
    currentVersion,
    latestVersion: null,
    latestTag: null,
    releaseName: null,
    releaseUrl: null,
    downloadUrl: null,
    assetName: null,
    assetSize: null,
    publishedAt: null,
    releaseNotes: null,
    checkedAt: null,
    dismissedVersion: null,
    error: null,
  };
}

/**
 * Whether a newer release deserves a badge / banner.
 *
 * Skipping a version must not mute the *next* one, so the dismissal is compared against the
 * currently advertised `latestVersion` instead of being a permanent "hide updates" flag.
 */
export function hasPendingDesktopUpdate(state: DesktopUpdateState | null | undefined): boolean {
  if (!state) return false;
  if (state.status !== 'available') return false;
  if (!state.latestVersion) return false;
  return state.dismissedVersion !== state.latestVersion;
}

function withUpdateError(state: DesktopUpdateState | null, message: string): DesktopUpdateState {
  return {
    ...(state ?? emptyDesktopUpdateState()),
    status: 'error',
    error: message,
  };
}

const EMPTY = {
  status: null,
  statusError: null,
  env: null,
  envError: null,
  busy: false,
  actionError: null,
  updateState: null,
  updateChecking: false,
  bootstrapState: null,
} satisfies Partial<DesktopState>;

/**
 * Desktop-only runtime state (data folder + plugin readiness + updater).
 *
 * Everything degrades to a no-op in the browser: `getDesktopBridge()` is `null`, so `refresh*`
 * clears instead of probing and the mutating actions return `false` without touching `fetch`.
 */
export const useDesktopStore = create<DesktopState>((set, get) => ({
  dialogOpen: false,
  activeTab: 'storage',
  status: null,
  statusLoading: false,
  statusError: null,
  env: null,
  envLoading: false,
  envError: null,
  busy: false,
  actionError: null,
  updateState: null,
  updateChecking: false,
  bootstrapState: null,

  openDialog: (tab = 'storage') => {
    set({ dialogOpen: true, activeTab: tab, actionError: null });
    void get().refreshStatus();
    void get().refreshEnvironment(false);
    void get().refreshUpdateState();
    void get().refreshBootstrapState();
  },

  closeDialog: () => set({ dialogOpen: false, actionError: null }),

  setActiveTab: (tab) => set({ activeTab: tab }),

  refreshStatus: async () => {
    const bridge = getDesktopBridge();
    if (!bridge) {
      set({ status: null, statusLoading: false, statusError: null });
      return;
    }
    set({ statusLoading: true, statusError: null });
    try {
      const status = await bridge.getStatus();
      set({ status, statusLoading: false });
    } catch (error) {
      set({ statusLoading: false, statusError: toMessage(error) });
    }
  },

  refreshEnvironment: async (force = false) => {
    set({ envLoading: true, envError: null });
    try {
      const env = await fetchRuntimeEnvironment(force);
      set({ env, envLoading: false });
    } catch (error) {
      set({ envLoading: false, envError: toMessage(error) });
    }
  },

  changeDataDir: async (input) => {
    const bridge = getDesktopBridge();
    if (!bridge) return false;
    set({ busy: true, actionError: null });
    try {
      const status = await bridge.changeDataDir(input);
      // Electron reloads the window after a successful switch; keep the state coherent anyway
      // so a caller that stays alive (or a test) observes the new folder.
      set({ status, busy: false });
      return true;
    } catch (error) {
      set({ busy: false, actionError: toMessage(error) });
      return false;
    }
  },

  updatePreferences: async (patch) => {
    const bridge = getDesktopBridge();
    if (!bridge) return false;
    set({ busy: true, actionError: null });
    try {
      const status = await bridge.updatePreferences(patch);
      set({ status, busy: false });
      return true;
    } catch (error) {
      set({ busy: false, actionError: toMessage(error) });
      return false;
    }
  },

  dismissPluginBanner: async () => {
    await get().updatePreferences({ pluginGuideDismissed: true });
  },

  setUpdateState: (state) => set({ updateState: state, updateChecking: state?.status === 'checking' }),

  setBootstrapState: (state) => {
    const previous = get().bootstrapState;
    set({ bootstrapState: state });
    // A finished run changes what the machine can do (Java / DITA-OT / fonts / Git): re-probe so
    // the plugin guide and the header badge stop claiming a tool is missing.
    if (previous?.status === 'running' && state && state.status !== 'running') {
      void get().refreshEnvironment(true);
      void get().refreshStatus();
    }
  },

  refreshBootstrapState: async () => {
    const bridge = getDesktopBridge();
    if (!bridge?.getBootstrapState) {
      set({ bootstrapState: null });
      return;
    }
    try {
      set({ bootstrapState: await bridge.getBootstrapState() });
    } catch {
      // A missing snapshot only hides the banner; never surface an IPC hiccup as an error.
      set({ bootstrapState: null });
    }
  },

  retryBootstrap: async (components) => {
    const bridge = getDesktopBridge();
    if (!bridge?.runBootstrap) return;
    try {
      set({ actionError: null, bootstrapState: await bridge.runBootstrap(components) });
    } catch (error) {
      set({ actionError: toMessage(error) });
    }
  },

  refreshUpdateState: async () => {
    const bridge = getDesktopBridge();
    if (!bridge?.getUpdateState) {
      set({ updateState: null, updateChecking: false });
      return;
    }
    try {
      const state = await bridge.getUpdateState();
      get().setUpdateState(state ?? null);
    } catch (error) {
      set({ updateChecking: false, updateState: withUpdateError(get().updateState, toMessage(error)) });
    }
  },

  checkForUpdates: async () => {
    const bridge = getDesktopBridge();
    if (!bridge?.checkForUpdates) return;
    set({
      updateChecking: true,
      actionError: null,
      updateState: { ...(get().updateState ?? emptyDesktopUpdateState()), status: 'checking', error: null },
    });
    try {
      await bridge.checkForUpdates();
      // The main process owns the truth (and broadcasts it); re-read so the tab never guesses.
      await get().refreshUpdateState();
    } catch (error) {
      set({ updateState: withUpdateError(get().updateState, toMessage(error)) });
    } finally {
      set({ updateChecking: false });
    }
  },

  dismissUpdate: async (version) => {
    const bridge = getDesktopBridge();
    if (!bridge?.dismissUpdate) return;
    const previous = get().updateState;
    // Optimistic: the banner disappears immediately, then the broadcast confirms the value.
    set({
      updateState: previous ? { ...previous, dismissedVersion: version } : previous,
    });
    try {
      await bridge.dismissUpdate(version);
      await get().refreshUpdateState();
    } catch (error) {
      set({ updateState: withUpdateError(previous, toMessage(error)) });
    }
  },

  reset: () =>
    set({
      dialogOpen: false,
      activeTab: 'storage',
      ...EMPTY,
    }),
}));
