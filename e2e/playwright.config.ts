import { defineConfig, devices } from '@playwright/test';
import { E2E_DIR, loadEnv, readLlmTimeoutMs } from './fixtures/env';

// `e2e/.env` then repo-root `.env`; values already present in process.env always win, so CI can
// inject secrets as real environment variables without them being shadowed by a developer's file.
loadEnv();

/**
 * Four projects, each with the policy its environment needs:
 *
 * - `web-e2e` / `site-e2e` — deterministic and parallel. Every worker boots its own API server and
 *   temp workspace, so a fully parallel run cannot leak state between tests.
 * - `desktop-e2e` — a single Electron window per worker; serial like every Electron suite.
 * - `publish-real-e2e` — drives the real DITA-OT and a real LLM, so it is serial and its per-test
 *   timeout follows `E2E_LLM_TIMEOUT_MS` (default 120s) instead of the 30s default.
 *
 * Stage 1 only ships the web smoke spec; `_stage-gate.spec.ts` in the other three project dirs
 * keeps `--project=site-e2e` etc. selectable (and green) until Stage 4 fills them in.
 */
export default defineConfig({
  testDir: E2E_DIR,
  testMatch: '**/*.spec.ts',
  outputDir: `${E2E_DIR}/test-results`,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [
    ['list'],
    ['html', { outputFolder: `${E2E_DIR}/playwright-report`, open: 'never' }],
  ],
  expect: {
    timeout: 10_000,
  },
  use: {
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    testIdAttribute: 'data-testid',
  },
  projects: [
    {
      name: 'web-e2e',
      testDir: `${E2E_DIR}/tests/web`,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1600, height: 1000 },
        locale: 'en-US',
        timezoneId: 'UTC',
      },
    },
    {
      name: 'site-e2e',
      testDir: `${E2E_DIR}/tests/site`,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 960 },
        // The marketing site has no server-side state to seed; it is served statically in-test.
        locale: 'en-US',
      },
    },
    {
      name: 'desktop-e2e',
      testDir: `${E2E_DIR}/tests/desktop`,
      fullyParallel: false,
      workers: 1,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1600, height: 1000 },
        locale: 'en-US',
      },
    },
    {
      name: 'publish-real-e2e',
      testDir: `${E2E_DIR}/tests/publish-real`,
      fullyParallel: false,
      workers: 1,
      timeout: readLlmTimeoutMs() * 2,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1600, height: 1000 },
        locale: 'en-US',
      },
    },
  ],
});
