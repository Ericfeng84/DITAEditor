/**
 * Electron desktop shell smoke test.
 *
 * This launches the *real* packaged-main-process bundle (`apps/desktop/dist/main.mjs`) through
 * Playwright's Electron driver: Chromium, the preload bridge, the embedded `@dita/api` Fastify
 * server, SQLite and Git all come up exactly as they do for a user double-clicking the app.
 *
 * The user's own data folder is never touched: `DITA_DESKTOP_DATA_DIR` points at a fresh
 * `fs.mkdtemp()` directory and the app treats it as an environment override (it also refuses to
 * switch folders while it is set). The directory is removed afterwards unless `E2E_KEEP_TMP=1`.
 *
 * Prerequisites (the helper below repairs the Electron binary, which is notoriously half-installed
 * on macOS arm64 — see `apps/desktop/scripts/ensure-electron.mjs`):
 *   pnpm --filter @dita/desktop build
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { REPO_ROOT } from '../../fixtures/env';
import { EditorPage } from '../../pages/editor.page';

const DESKTOP_ROOT = path.join(REPO_ROOT, 'apps', 'desktop');
const MAIN_ENTRY = path.join(DESKTOP_ROOT, 'dist', 'main.mjs');
const ENSURE_ELECTRON = path.join(DESKTOP_ROOT, 'scripts', 'ensure-electron.mjs');

interface DesktopRuntimeStatus {
  appVersion: string;
  dataDir: string;
  defaultDataDir: string;
  isCustomDataDir: boolean;
  isEnvOverridden: boolean;
  platform: string;
  paths: { workspaceDir: string; importsRootDir: string; dbPath: string; publishRootDir: string };
}

/** `electron` resolves to the path of the binary in this package layout. */
function electronExecutable(): string {
  const desktopRequire = createRequire(path.join(DESKTOP_ROOT, 'package.json'));
  const resolved = desktopRequire('electron') as unknown;
  if (typeof resolved !== 'string' || !existsSync(resolved)) {
    throw new Error(
      '[desktop-e2e] the Electron binary is missing. Run: node apps/desktop/scripts/ensure-electron.mjs',
    );
  }
  return resolved;
}

test('desktop shell boots, serves /health, opens settings, and edits inside Electron', async ({
}, testInfo) => {
  test.setTimeout(240_000);
  expect(
    existsSync(MAIN_ENTRY),
    `missing ${MAIN_ENTRY} — run: pnpm --filter @dita/desktop build`,
  ).toBe(true);

  // Repair a half-installed Electron before Playwright tries to spawn it.
  execFileSync(process.execPath, [ENSURE_ELECTRON], { stdio: 'inherit' });

  const dataDir = mkdtempSync(path.join(tmpdir(), 'dita-desktop-e2e-'));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // Never forward a leaked Electron-as-Node switch or a second instance lock from the parent.
    if (value === undefined || key === 'ELECTRON_RUN_AS_NODE') continue;
    env[key] = value;
  }
  env.DITA_DESKTOP_DATA_DIR = dataDir;
  // Keep the smoke test offline and deterministic: no GitHub release polling on launch.
  env.DITA_DISABLE_UPDATE_CHECK = '1';

  let electronApp: ElectronApplication | undefined;
  let appWindow: Page | undefined;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  try {
    electronApp = await electron.launch({
      executablePath: electronExecutable(),
      args: [MAIN_ENTRY],
      cwd: DESKTOP_ROOT,
      env,
      timeout: 60_000,
    });

    appWindow = await electronApp.firstWindow({ timeout: 60_000 });
    await appWindow.waitForLoadState('domcontentloaded');
    appWindow.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
    appWindow.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(`${message.location().url}: ${message.text()}`);
      }
    });

    // The desktop UI defaults to zh-CN. Pin English so the shared page objects (English
    // aria-labels such as "checked out") and the rest of the suite agree on one locale.
    await appWindow.evaluate(() => window.localStorage.setItem('dita.uiLocale', 'en'));
    await appWindow.reload();
    await appWindow.waitForLoadState('domcontentloaded');

    // The renderer is the real workbench served from the embedded Fastify server.
    const origin = new URL(appWindow.url()).origin;
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const health = (await appWindow.evaluate(async () =>
      (await fetch('/health')).json(),
    )) as { status: string; version: string; workspaceDir: string };
    expect(health.status).toBe('ok');

    const status = (await appWindow.evaluate(() =>
      // `getStatus()` is the bridge method exposed by `apps/desktop/src/preload.ts`.
      (window as unknown as { ditaDesktop: { getStatus: () => Promise<DesktopRuntimeStatus> } })
        .ditaDesktop.getStatus(),
    )) as DesktopRuntimeStatus;

    const mainVersion = (await electronApp.evaluate(({ app }) => app.getVersion())) as string;
    expect(status.appVersion).toBe(mainVersion);
    expect(health.version).toBe(status.appVersion);

    // Isolated data folder: the exact temp directory, flagged as an environment override.
    expect(realpathSync(status.dataDir)).toBe(realpathSync(dataDir));
    expect(status.isEnvOverridden).toBe(true);
    expect(realpathSync(status.paths.dbPath).startsWith(realpathSync(dataDir))).toBe(true);
    expect(existsSync(status.paths.dbPath)).toBe(true);

    // ------- Desktop settings dialog: storage → plugins → updates ------------------------------
    await appWindow.getByTestId('desktop-settings-button').click();
    const dialog = appWindow.getByTestId('desktop-settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(appWindow.getByTestId('desktop-settings-version')).toContainText(status.appVersion);

    for (const tab of ['storage', 'plugins', 'updates'] as const) {
      await appWindow.getByTestId(`desktop-settings-tab-${tab}`).click();
      await expect(appWindow.getByTestId(`desktop-settings-tab-${tab}`)).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(appWindow.getByTestId('desktop-settings-body')).toBeVisible();
    }
    await appWindow.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // ------- Open the seeded manual and edit a topic ------------------------------------------
    const card = appWindow.locator('[data-testid^="manual-card-"]').first();
    await expect(card).toBeVisible({ timeout: 60_000 });
    await appWindow.locator('[data-testid^="manual-open-"]').first().click();

    const editor = new EditorPage(appWindow);
    await editor.waitForReady();
    await expect(appWindow.getByTestId('header-mode-source')).toBeVisible();
    expect(appWindow.url()).toContain('/manuals/');

    // The seeded project starts unlocked; check out the file, then type into the visual editor.
    await editor.checkout();
    const marker = 'Desktop E2E edit';
    await editor.focusFirstBodyParagraph();
    await editor.typeText(marker);
    await expect.poll(() => editor.visualText(), { timeout: 15_000 }).toContain(marker);

    expect(pageErrors, 'renderer page errors').toEqual([]);
    expect(consoleErrors, 'renderer console errors').toEqual([]);
  } finally {
    if (appWindow && !appWindow.isClosed()) {
      await appWindow
        .screenshot({ path: testInfo.outputPath('desktop-smoke.png') })
        .catch(() => undefined);
    }
    await electronApp?.close().catch(() => undefined);
    if (process.env.E2E_KEEP_TMP !== '1') {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
});
