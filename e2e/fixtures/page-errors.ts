/**
 * Page-failure collection for the *static* E2E projects (`site-e2e`).
 *
 * The `web-e2e` fixture already has `collectPageDiagnostics()`, but it only treats 5xx responses
 * as failures because that suite talks to a real API where a deliberate 400 is normal. A static
 * build instead fails loudly through its *asset* responses: a missing chunk, stylesheet or wasm
 * file answers 404 and the page silently loses functionality. This collector keeps every
 * `>= 400` response (minus an explicit allow-list for specs that assert on a 404 document) and
 * also records console errors, which is where a broken hydration surfaces.
 */
import { expect, type Page, type TestInfo } from '@playwright/test';

export interface PageErrorOptions {
  /** URL + status pairs the spec intentionally produces (e.g. a 404 navigation). */
  allowResponse?: (url: string, status: number) => boolean;
  /** Console error texts to ignore; keep this list empty unless the browser itself is noisy. */
  allowConsole?: (text: string) => boolean;
}

/**
 * The marketing site links Google Fonts from `BaseLayout.astro`, so a blocked or offline font CDN
 * shows up as a console error on *every* page and used to fail all ten site specs on a restricted
 * network (`net::ERR_PROXY_CONNECTION_FAILED`). A third-party CDN says nothing about the built
 * artifact — every local chunk/stylesheet has to answer 2xx regardless — so its failures are
 * ignored by default while a spec can still narrow things down via `allowConsole`.
 */
const THIRD_PARTY_FONT_CDN = /fonts\.(googleapis|gstatic)\.com/;

export interface PageErrorCollector {
  consoleErrors: string[];
  pageErrors: string[];
  failedResponses: string[];
  /** Waits briefly for late errors, attaches diagnostics, and fails on anything unexpected. */
  assertClean: (testInfo: TestInfo, message?: string) => Promise<void>;
}

export function collectPageErrors(page: Page, options: PageErrorOptions = {}): PageErrorCollector {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedResponses: string[] = [];

  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = `${message.location().url}: ${message.text()}`;
    if (THIRD_PARTY_FONT_CDN.test(text)) return;
    if (options.allowConsole?.(text)) return;
    consoleErrors.push(text);
  });
  page.on('pageerror', (error) => {
    pageErrors.push(error.stack ?? error.message);
  });
  page.on('response', (response) => {
    const status = response.status();
    if (status < 400) return;
    const url = response.url();
    if (options.allowResponse?.(url, status)) return;
    failedResponses.push(`${status} ${response.request().method()} ${url}`);
  });

  return {
    consoleErrors,
    pageErrors,
    failedResponses,
    assertClean: async (testInfo, message = 'static page failures') => {
      // Keep the listener alive long enough to catch errors thrown after the last assertion
      // (hydration is scheduled, so an immediately-following assert can still be too early).
      await page.waitForTimeout(200);
      const payload = { consoleErrors, pageErrors, failedResponses };
      if (consoleErrors.length > 0 || pageErrors.length > 0 || failedResponses.length > 0) {
        await testInfo.attach('browser-diagnostics', {
          body: JSON.stringify(payload, null, 2),
          contentType: 'application/json',
        });
      }
      expect(pageErrors, `${message}: uncaught page errors`).toEqual([]);
      expect(consoleErrors, `${message}: console errors`).toEqual([]);
      expect(failedResponses, `${message}: failed requests`).toEqual([]);
    },
  };
}
