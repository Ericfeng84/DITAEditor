// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopSettingsButton, DesktopSettingsDialog } from '../src/desktop/DesktopSettingsDialog';
import { DesktopUpdateBanner } from '../src/desktop/DesktopUpdateBanner';
import { DesktopUpdatesTab } from '../src/desktop/DesktopUpdatesTab';
import { t } from '../src/i18n/index.js';
import { APP_VERSION, getAppVersion, getAppVersionTag, getReleaseUrl } from '../src/lib/app-version.js';
import { LeftSidebar } from '../src/components/LeftSidebar';
import { SessionSettingsMenu } from '../src/components/SessionSettingsMenu';
import {
  isDesktopApp,
  type DesktopRuntimeStatus,
  type DesktopUpdateState,
  type DitaDesktopBridge,
  type RuntimeEnvironmentReport,
} from '../src/services/desktop-bridge';
import { hasPendingDesktopUpdate, useDesktopStore } from '../src/store/desktop-store';
import { HubHeader } from '../src/workbench/HubHeader';

/**
 * Phase 16 Module C: the app version must be readable everywhere a user looks for it, and the
 * desktop updater must surface a pending release without ever firing IPC in the browser build.
 *
 * The rule under test is the same in both modes: read `window.ditaDesktop` once, gate every
 * desktop affordance on `isDesktopApp()`, and let the store (fed by the shell's broadcasts) own
 * the "is there a newer version" truth so the banner, the header dots and the tab cannot disagree.
 */

const CURRENT = '1.9.0';
const LATEST = '2.0.0';
const DESKTOP_APP_VERSION = '9.9.9';

const STATUS: DesktopRuntimeStatus = {
  appVersion: CURRENT,
  dataDir: '/Users/tester/Library/Application Support/DITAEditor',
  defaultDataDir: '/Users/tester/Library/Application Support/DITAEditor',
  isCustomDataDir: false,
  isEnvOverridden: false,
  ditaHome: null,
  notoFontDir: null,
  pluginGuideDismissed: false,
  autoCheckUpdates: true,
  platform: 'darwin',
  paths: {
    workspaceDir: '/tmp/workspace',
    importsRootDir: '/tmp/imports',
    dbPath: '/tmp/ditaeditor.sqlite',
    publishRootDir: '/tmp/publish',
  },
};

const ENV: RuntimeEnvironmentReport = {
  checkedAt: '2026-11-27T10:00:00.000Z',
  platform: 'darwin',
  arch: 'arm64',
  git: { available: true, command: 'git', version: 'git version 2.45.0' },
  java: { available: true, command: 'java', version: 'openjdk 21.0.4' },
  ditaOt: {
    available: true,
    command: 'dita',
    ditaHome: '/opt/dita-ot',
    version: 'DITA-OT 4.2.1',
    pluginInstalled: true,
    pluginPath: null,
    fopConfigPath: null,
    fontsAvailable: true,
    fontsPath: '/usr/share/fonts/noto-cjk',
    checkedAt: '2026-11-27T10:00:00.000Z',
  },
  parsers: {
    direct: { available: true, extensions: ['.md', '.txt'] },
    doclingServe: { available: false, version: null, details: null, url: 'http://localhost:5001' },
    doclingCli: { available: false, version: null, details: null, command: 'docling' },
    markitdownCli: { available: false, version: null, details: null, command: 'markitdown', enabled: true },
    supportedExtensions: ['.md', '.txt', '.docx', '.pdf'],
  },
};

function updateState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    status: 'idle',
    currentVersion: CURRENT,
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
    ...overrides,
  };
}

/** A release with a macOS asset: the banner then offers the installer, not the release page. */
const AVAILABLE: DesktopUpdateState = updateState({
  status: 'available',
  latestVersion: LATEST,
  latestTag: `v${LATEST}`,
  releaseName: `DITAEditor v${LATEST}`,
  releaseUrl: `https://github.com/Ericfeng84/DITAEditor/releases/tag/v${LATEST}`,
  downloadUrl: `https://github.com/Ericfeng84/DITAEditor/releases/download/v${LATEST}/DITAEditor-${LATEST}-arm64.dmg`,
  assetName: `DITAEditor-${LATEST}-arm64.dmg`,
  assetSize: 18_400_000,
  publishedAt: '2026-12-01T08:30:00.000Z',
  releaseNotes: `## ${LATEST}\n\n- Crisp new banner\n- Faster publish`,
  checkedAt: '2026-12-02T09:00:00.000Z',
});

const UP_TO_DATE: DesktopUpdateState = updateState({
  status: 'up-to-date',
  latestVersion: CURRENT,
  latestTag: `v${CURRENT}`,
  checkedAt: '2026-12-02T09:00:00.000Z',
});

const ERRORED: DesktopUpdateState = updateState({
  status: 'error',
  error: 'net::ERR_INTERNET_DISCONNECTED',
  checkedAt: '2026-12-02T09:00:00.000Z',
});

function installBridge(overrides: Partial<DitaDesktopBridge> = {}): DitaDesktopBridge {
  const bridge: DitaDesktopBridge = {
    isDesktop: true,
    platform: 'darwin',
    appVersion: DESKTOP_APP_VERSION,
    pickDirectory: vi.fn(async () => null),
    getStatus: vi.fn(async () => STATUS),
    inspectDataDir: vi.fn(async () => ({
      path: '/tmp/target',
      exists: true,
      writable: true,
      hasExistingData: false,
      isSameAsCurrent: false,
      isNestedConflict: false,
    })),
    changeDataDir: vi.fn(async () => STATUS),
    updatePreferences: vi.fn(async (patch) => ({
      ...STATUS,
      ...(patch.autoCheckUpdates === undefined ? {} : { autoCheckUpdates: patch.autoCheckUpdates }),
    })),
    openPath: vi.fn(async () => ''),
    onOpenDesktopSettings: vi.fn(() => () => {}),
    getUpdateState: vi.fn(async () => updateState()),
    checkForUpdates: vi.fn(async () => updateState()),
    dismissUpdate: vi.fn(async () => updateState()),
    openExternal: vi.fn(async () => {}),
    onUpdateStateChanged: vi.fn(() => () => {}),
    ...overrides,
  };
  window.ditaDesktop = bridge;
  return bridge;
}

/** `requestJson` only needs `ok`, `status` and `text()`. */
function mockFetch(payload: unknown) {
  const fn = vi.fn(
    async () =>
      ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
      }) as unknown as Response,
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

const HUB_PROPS = {
  identity: null,
  currentUser: null,
  onSwitchIdentity: () => {},
  onRefresh: () => {},
  loading: false,
  offline: false,
};

const LEFT_SIDEBAR_PROPS = {
  activeTab: 'map' as const,
  onChangeTab: () => {},
  onCollapse: () => {},
  workspaceName: 'demo-manual',
  workspaceMode: 'api' as const,
  onOpenWorkspaceDialog: () => {},
  mapTreeSlot: null,
  fileExplorerSlot: null,
  gitSlot: null,
};

beforeEach(() => {
  delete window.ditaDesktop;
  useDesktopStore.getState().reset();
  mockFetch(ENV);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.ditaDesktop;
  useDesktopStore.getState().reset();
});

describe('app version helpers', () => {
  it('derives the injected build version and its GitHub release tag', () => {
    // Vite injects `import.meta.env.VITE_APP_VERSION` from apps/web/package.json at build time;
    // jsdom sees the literal `0.0.0` fallback, so assert the shape rather than the number.
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(getAppVersionTag()).toBe(`v${APP_VERSION}`);
    expect(getReleaseUrl()).toBe(`https://github.com/Ericfeng84/DITAEditor/releases/tag/v${APP_VERSION}`);
    expect(getReleaseUrl('2.0.0')).toBe('https://github.com/Ericfeng84/DITAEditor/releases/tag/v2.0.0');
    expect(getReleaseUrl('v2.0.0')).toBe('https://github.com/Ericfeng84/DITAEditor/releases/tag/v2.0.0');
  });

  it('prefers the desktop shell version and ignores a blank one', () => {
    expect(getAppVersion()).toBe(APP_VERSION);
    installBridge({ appVersion: '4.2.0' });
    expect(getAppVersion()).toBe('4.2.0');
    expect(getAppVersionTag()).toBe('v4.2.0');
    installBridge({ appVersion: '   ' });
    expect(getAppVersion()).toBe(APP_VERSION);
  });
});

describe('version badges in the browser', () => {
  it('links the hub pill to the GitHub release tag', () => {
    expect(isDesktopApp()).toBe(false);
    render(<HubHeader {...HUB_PROPS} />);

    const pill = screen.getByTestId('hub-version-pill');
    expect(pill.tagName).toBe('A');
    expect(pill.textContent).toBe(`v${APP_VERSION}`);
    expect(pill.getAttribute('href')).toBe(getReleaseUrl());
    expect(pill.getAttribute('target')).toBe('_blank');
  });

  it('shows the version at the bottom of the session settings menu', () => {
    render(
      <SessionSettingsMenu identity={null} currentUser={null} onChangeIdentity={() => {}} testId="settings-trigger" />,
    );

    fireEvent.click(screen.getByTestId('settings-trigger'));

    const row = screen.getByTestId('session-settings-version');
    expect(row.tagName).toBe('A');
    expect(row.getAttribute('href')).toBe(getReleaseUrl());
    expect(row.textContent).toContain(`v${APP_VERSION}`);
    // No updater in the browser, so no "new version" pill can appear.
    expect(screen.queryByTestId('session-settings-update-pill')).toBeNull();
  });

  it('labels the sidebar brand strip with the version', () => {
    render(<LeftSidebar {...LEFT_SIDEBAR_PROPS} />);
    expect(screen.getByTestId('sidebar-version-pill').textContent).toBe(`v${APP_VERSION}`);
  });

  it('never renders the update banner, even with a pending state cached', () => {
    useDesktopStore.getState().setUpdateState(AVAILABLE);
    render(<DesktopUpdateBanner />);
    expect(screen.queryByTestId('desktop-update-banner')).toBeNull();
    expect(screen.queryByTestId('desktop-update-banner-compact')).toBeNull();
  });
});

describe('version badges in the desktop shell', () => {
  it('shows the shell app version and routes the pill to the updates tab', async () => {
    installBridge();
    expect(isDesktopApp()).toBe(true);
    // The dialog is mounted by the app shell, not by the header, so mount the pair here.
    render(
      <>
        <HubHeader {...HUB_PROPS} />
        <DesktopSettingsDialog />
      </>,
    );

    const pill = screen.getByTestId('hub-version-pill');
    expect(pill.tagName).toBe('BUTTON');
    expect(pill.textContent).toBe('v9.9.9');

    fireEvent.click(pill);
    await waitFor(() => expect(screen.getByTestId('desktop-settings-dialog')).toBeTruthy());
    expect(screen.getByTestId('desktop-settings-tab-updates').getAttribute('aria-selected')).toBe('true');
  });

  it('opens the updates tab from the session settings menu', async () => {
    installBridge();
    render(
      <>
        <SessionSettingsMenu identity={null} currentUser={null} onChangeIdentity={() => {}} testId="settings-trigger" />
        <DesktopSettingsDialog />
      </>,
    );
    fireEvent.click(screen.getByTestId('settings-trigger'));
    fireEvent.click(screen.getByTestId('session-settings-version'));

    await waitFor(() => expect(screen.getByTestId('desktop-settings-dialog')).toBeTruthy());
    expect(screen.getByTestId('desktop-settings-tab-updates').getAttribute('aria-selected')).toBe('true');
  });
});

describe('DesktopUpdateBanner', () => {
  beforeEach(() => {
    installBridge();
    useDesktopStore.getState().setUpdateState(AVAILABLE);
  });

  it('summarises the release and downloads the matching asset', () => {
    const bridge = window.ditaDesktop;
    render(<DesktopUpdateBanner />);

    const banner = screen.getByTestId('desktop-update-banner');
    expect(banner.textContent).toContain(t('desktop.update.title', { version: LATEST }));
    expect(banner.textContent).toContain(t('desktop.update.body', { current: CURRENT, latest: LATEST }));
    // 18 400 000 bytes ≈ 17.5 MB, rendered as "name · size".
    expect(banner.textContent).toContain(`DITAEditor-${LATEST}-arm64.dmg`);
    expect(banner.textContent).toContain('MB');

    fireEvent.click(screen.getByTestId('desktop-update-banner-download'));
    expect(bridge?.openExternal).toHaveBeenCalledWith(AVAILABLE.downloadUrl);

    fireEvent.click(screen.getByTestId('desktop-update-banner-notes'));
    expect(bridge?.openExternal).toHaveBeenCalledWith(AVAILABLE.releaseUrl);
  });

  it('falls back to the release page when the release has no downloadable asset', () => {
    const bridge = window.ditaDesktop;
    useDesktopStore.getState().setUpdateState({ ...AVAILABLE, downloadUrl: null });
    render(<DesktopUpdateBanner compact />);

    const banner = screen.getByTestId('desktop-update-banner-compact');
    expect(banner.textContent).toContain(t('desktop.update.openRelease'));

    fireEvent.click(screen.getByTestId('desktop-update-banner-download'));
    expect(bridge?.openExternal).toHaveBeenCalledWith(AVAILABLE.releaseUrl);

    fireEvent.click(screen.getByTestId('desktop-update-banner-details'));
    expect(useDesktopStore.getState()).toMatchObject({ dialogOpen: true, activeTab: 'updates' });
  });

  it('skips the advertised version and comes back for the next release', async () => {
    const bridge = window.ditaDesktop;
    if (bridge) bridge.getUpdateState = vi.fn(async () => useDesktopStore.getState().updateState ?? AVAILABLE);
    render(<DesktopUpdateBanner />);

    fireEvent.click(screen.getByTestId('desktop-update-banner-skip'));
    expect(bridge?.dismissUpdate).toHaveBeenCalledWith(LATEST);
    await waitFor(() => expect(screen.queryByTestId('desktop-update-banner')).toBeNull());
    expect(hasPendingDesktopUpdate(useDesktopStore.getState().updateState)).toBe(false);

    // A newer release must ignore the earlier skip: dismissal is per version, not permanent.
    useDesktopStore.getState().setUpdateState({ ...AVAILABLE, latestVersion: '2.1.0', latestTag: 'v2.1.0' });
    await waitFor(() => expect(screen.getByTestId('desktop-update-banner')).toBeTruthy());
  });
});

describe('DesktopSettingsDialog updates tab', () => {
  it('shows the current version, platform and last check', async () => {
    installBridge({ getUpdateState: vi.fn(async () => ({ ...UP_TO_DATE, checkedAt: null })) });
    useDesktopStore.getState().openDialog('updates');
    render(<DesktopSettingsDialog />);

    await waitFor(() => expect(screen.getByTestId('desktop-settings-version').textContent).toBe(`v${CURRENT}`));
    expect(screen.getByTestId('desktop-updates-current').textContent).toBe(`v${CURRENT}`);
    expect(screen.getByTestId('desktop-updates-platform').textContent).toContain('macOS');
    expect(screen.getByTestId('desktop-updates-last-checked').textContent).toBe(
      t('desktop.updates.neverChecked'),
    );
  });

  it('checks for updates and reports "up to date"', async () => {
    let current = updateState({ checkedAt: null });
    const bridge = installBridge({
      getUpdateState: vi.fn(async () => current),
      checkForUpdates: vi.fn(async () => {
        current = UP_TO_DATE;
        return current;
      }),
    });
    useDesktopStore.getState().openDialog('updates');
    render(<DesktopSettingsDialog />);

    fireEvent.click(await screen.findByTestId('desktop-updates-check'));
    await waitFor(() => expect(screen.getByTestId('desktop-updates-up-to-date')).toBeTruthy());
    expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('desktop-updates-last-checked').textContent).not.toBe(
      t('desktop.updates.neverChecked'),
    );
  });

  it('renders an available release with notes, asset and CTAs', async () => {
    const bridge = installBridge({ getUpdateState: vi.fn(async () => AVAILABLE) });
    useDesktopStore.getState().openDialog('updates');
    render(<DesktopSettingsDialog />);

    expect((await screen.findByTestId('desktop-updates-status')).textContent).toContain(
      t('desktop.updates.available', { version: LATEST }),
    );
    expect(screen.getByTestId('desktop-updates-notes').textContent).toContain('Crisp new banner');
    expect(screen.getByTestId('desktop-updates-release-link').getAttribute('href')).toBe(AVAILABLE.releaseUrl);

    fireEvent.click(screen.getByTestId('desktop-updates-download'));
    expect(bridge.openExternal).toHaveBeenCalledWith(AVAILABLE.downloadUrl);

    fireEvent.click(screen.getByTestId('desktop-updates-skip'));
    expect(bridge.dismissUpdate).toHaveBeenCalledWith(LATEST);
  });

  it('offers a restore action after skipping', async () => {
    const skipped = { ...AVAILABLE, dismissedVersion: LATEST };
    const bridge = installBridge({
      getUpdateState: vi.fn(async () => skipped),
      dismissUpdate: vi.fn(async () => ({ ...AVAILABLE, dismissedVersion: null })),
    });
    useDesktopStore.getState().openDialog('updates');
    render(<DesktopSettingsDialog />);

    expect((await screen.findByTestId('desktop-updates-dismissed')).textContent).toContain(LATEST);
    fireEvent.click(screen.getByTestId('desktop-updates-restore'));
    expect(bridge.dismissUpdate).toHaveBeenCalledWith(null);
  });

  it('surfaces a failed check with its message and a retry', async () => {
    const bridge = installBridge({
      getUpdateState: vi.fn(async () => ERRORED),
      checkForUpdates: vi.fn(async () => ERRORED),
    });
    useDesktopStore.getState().openDialog('updates');
    render(<DesktopSettingsDialog />);

    expect((await screen.findByTestId('desktop-updates-error')).textContent).toBe(
      'net::ERR_INTERNET_DISCONNECTED',
    );
    fireEvent.click(screen.getByTestId('desktop-updates-retry'));
    expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('toggles the launch-time check preference', async () => {
    const bridge = installBridge();
    useDesktopStore.getState().openDialog('updates');
    render(<DesktopSettingsDialog />);

    const toggle = await screen.findByTestId('desktop-updates-auto-check');
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);
    await waitFor(() => expect(bridge.updatePreferences).toHaveBeenCalledWith({ autoCheckUpdates: false }));
    expect(useDesktopStore.getState().status?.autoCheckUpdates).toBe(false);
  });

  it('explains that updater settings are desktop-only when rendered in a browser', () => {
    delete window.ditaDesktop;
    render(<DesktopUpdatesTab />);
    expect(screen.getByText(t('desktop.updates.desktopOnly'))).toBeTruthy();
  });
});

describe('DesktopSettingsButton update indicator', () => {
  it('turns the dot emerald and lands on the updates tab when a release is pending', async () => {
    installBridge({ getUpdateState: vi.fn(async () => AVAILABLE) });
    useDesktopStore.getState().setUpdateState(AVAILABLE);
    render(
      <>
        <DesktopSettingsButton />
        <DesktopSettingsDialog />
      </>,
    );

    const dot = screen.getByTestId('desktop-settings-button-update-dot');
    expect(dot.className).toContain('bg-emerald-500');
    expect(screen.getByTestId('desktop-settings-button').getAttribute('title')).toBe(
      t('desktop.headerButtonUpdate', { version: LATEST }),
    );

    fireEvent.click(screen.getByTestId('desktop-settings-button'));
    await waitFor(() => expect(screen.getByTestId('desktop-settings-dialog')).toBeTruthy());
    expect(screen.getByTestId('desktop-settings-tab-updates').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('desktop-settings-updates-dot')).toBeTruthy();
  });

  it('keeps the storage tab and the neutral dot when nothing is pending', async () => {
    installBridge({ getUpdateState: vi.fn(async () => UP_TO_DATE) });
    useDesktopStore.getState().setUpdateState(UP_TO_DATE);
    render(
      <>
        <DesktopSettingsButton />
        <DesktopSettingsDialog />
      </>,
    );

    expect(screen.queryByTestId('desktop-settings-button-update-dot')).toBeNull();
    fireEvent.click(screen.getByTestId('desktop-settings-button'));
    await waitFor(() => expect(screen.getByTestId('desktop-settings-dialog')).toBeTruthy());
    expect(screen.getByTestId('desktop-settings-tab-storage').getAttribute('aria-selected')).toBe('true');
  });
});
