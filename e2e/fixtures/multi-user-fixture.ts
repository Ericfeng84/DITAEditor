/**
 * Multi-role fixtures: every role gets its own BrowserContext against the *same* ephemeral server,
 * so lock contention, assignment hand-off and permission checks are exercised with the real
 * identity headers instead of a mocked user.
 *
 * Identity + UI locale are seeded through `storageState`, which Playwright injects before the first
 * script runs — the workbench therefore never renders as `zh-CN` (its default) and never needs a
 * post-load reload to pick up the user.
 */
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import {
  E2E_USERS,
  collectPageDiagnostics,
  type E2EUserId,
  type E2eServer,
  test as serverTest,
} from './server-fixture';

export { expect } from './server-fixture';

/** Pin the workbench UI + browser to one locale so assertions never depend on a machine default. */
export const E2E_LOCALE = 'en-US';
/** `E2E_LOCALE` in the `dita.uiLocale` form the workbench persists. */
export const E2E_UI_LOCALE = 'en-US';

/** The workbench is dense; a 2xl viewport keeps every header chip (e.g. the XML error pill) visible. */
export const E2E_VIEWPORT = { width: 1600, height: 1000 } as const;

/** localStorage keys the workbench reads on boot (`identity-api.ts` / `i18n/locale.ts`). */
export const STORAGE_KEYS = {
  userId: 'dita.currentUserId',
  uiLocale: 'dita.uiLocale',
} as const;

function buildStorageState(origin: string, userId: E2EUserId) {
  return {
    cookies: [],
    origins: [
      {
        origin,
        localStorage: [
          { name: STORAGE_KEYS.userId, value: userId },
          { name: STORAGE_KEYS.uiLocale, value: E2E_UI_LOCALE },
        ],
      },
    ],
  };
}

/** Creates a context for `userId` with the shared viewport/locale/storage seed. */
export async function newUserContext(
  browser: Browser,
  server: E2eServer,
  userId: E2EUserId,
): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: server.pageOrigin,
    locale: E2E_LOCALE,
    timezoneId: 'UTC',
    viewport: { width: E2E_VIEWPORT.width, height: E2E_VIEWPORT.height },
    acceptDownloads: true,
    storageState: buildStorageState(server.pageOrigin, userId),
  });
}

interface RoleArgs {
  browser: Browser;
  e2eServer: E2eServer;
  userId: E2EUserId;
  use: (page: Page) => Promise<void>;
  testInfo: TestInfo;
}

async function runAsRole({ browser, e2eServer, userId, use, testInfo }: RoleArgs): Promise<void> {
  const context = await newUserContext(browser, e2eServer, userId);
  const page = await context.newPage();
  const diagnostics = collectPageDiagnostics(page);
  try {
    await use(page);
  } finally {
    // Flush while the context is still alive so a failure carries the browser-side evidence.
    await diagnostics.flush(testInfo);
    await context.close();
  }
}

export const test = serverTest.extend<{
  adminPage: Page;
  writerLinPage: Page;
  writerChenPage: Page;
  viewerZhouPage: Page;
}>({
  adminPage: async ({ browser, e2eServer }, use, testInfo) => {
    await runAsRole({ browser, e2eServer, userId: E2E_USERS.admin, use, testInfo });
  },
  writerLinPage: async ({ browser, e2eServer }, use, testInfo) => {
    await runAsRole({ browser, e2eServer, userId: E2E_USERS.writerLin, use, testInfo });
  },
  writerChenPage: async ({ browser, e2eServer }, use, testInfo) => {
    await runAsRole({ browser, e2eServer, userId: E2E_USERS.writerChen, use, testInfo });
  },
  viewerZhouPage: async ({ browser, e2eServer }, use, testInfo) => {
    await runAsRole({ browser, e2eServer, userId: E2E_USERS.viewerZhou, use, testInfo });
  },
});
