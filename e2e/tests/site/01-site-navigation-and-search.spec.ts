/**
 * Static marketing site: navigation, locale switching, docs, 404, QuickStart tabs and the real
 * Pagefind search modal.
 *
 * Everything here runs against the *built* `apps/site/dist` output served by a plain static file
 * server (no Astro dev server, no Vite HMR), which is exactly what GitHub Pages serves. That makes
 * the suite a truthful check of the published artifact: a broken relative asset path or a missing
 * Pagefind index fails here, not in production.
 *
 * Build first (the `test:e2e:site` script does it): `pnpm build:site-e2e`.
 */
import { expect, test } from '@playwright/test';

import { SITE_DIST_DIR } from '../../fixtures/env';
import { collectPageErrors } from '../../fixtures/page-errors';
import { startStaticServer, type StaticServer } from '../../fixtures/static-server';

let server: StaticServer;

test.beforeAll(async () => {
  server = await startStaticServer({ root: SITE_DIST_DIR });
});

test.afterAll(async () => {
  await server?.close();
});

function url(pathname: string): string {
  return `${server.origin}${pathname}`;
}

test('zh homepage renders cleanly with the expected shell', async ({ page }, testInfo) => {
  const diagnostics = collectPageErrors(page);

  const response = await page.goto(url('/'));
  expect(response?.status()).toBe(200);

  // Exactly one h1 (a duplicated document outline is a real SEO/a11y regression).
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1').first()).toBeVisible();
  await expect(page.locator('.site-header .brand')).toBeVisible();
  // Chinese is the default locale: its own switch entry is marked current.
  await expect(page.locator('.locale-switch a[aria-current="true"]')).toHaveText('中文');
  await expect(page.locator('html')).toHaveAttribute('lang', /zh/);

  await diagnostics.assertClean(testInfo, 'zh homepage');
});

test('locale switcher round-trips between zh and en', async ({ page }, testInfo) => {
  const diagnostics = collectPageErrors(page);

  await page.goto(url('/'));
  await page.locator('.locale-switch a[hreflang="en"]').click();
  await page.waitForURL('**/en/');
  await expect(page.locator('html')).toHaveAttribute('lang', /en/);
  await expect(page.locator('.locale-switch a[hreflang="en"]')).toHaveAttribute(
    'aria-current',
    'true',
  );

  await page.locator('.locale-switch a[hreflang="zh"]').click();
  await page.waitForURL(/\/$/);
  await expect(page.locator('.locale-switch a[hreflang="zh"]')).toHaveAttribute(
    'aria-current',
    'true',
  );

  await diagnostics.assertClean(testInfo, 'locale switch');
});

test('zh docs index lists every doc and navigates to a slug', async ({ page }, testInfo) => {
  const diagnostics = collectPageErrors(page);

  await page.goto(url('/docs/'));
  await expect(page.locator('.docs-card')).toHaveCount(9);
  await expect(page.locator('.docs-card').first()).toBeVisible();

  await page.locator('.docs-card').first().click();
  await page.waitForURL(/\/docs\/[a-z-]+$/);
  await expect(page.locator('[data-pagefind-body]')).toBeVisible();
  await expect(page.locator('.docs-header h1')).toHaveText(/.+/);
  await expect(page.locator('.prose-docs')).toContainText(/.+/);

  await diagnostics.assertClean(testInfo, 'zh docs navigation');
});

test('en docs index and deep link render in English', async ({ page }, testInfo) => {
  const diagnostics = collectPageErrors(page);

  await page.goto(url('/en/docs/'));
  await expect(page.locator('html')).toHaveAttribute('lang', /en/);
  await expect(page.locator('.docs-card')).toHaveCount(9);

  await page.locator('.docs-card[href$="/en/docs/architecture"]').click();
  await page.waitForURL('**/en/docs/architecture');
  await expect(page.locator('.docs-header h1')).toBeVisible();
  await expect(page.locator('.docs-sidebar')).toBeVisible();

  await diagnostics.assertClean(testInfo, 'en docs navigation');
});

test('unknown paths serve the custom 404 page', async ({ page }, testInfo) => {
  const diagnostics = collectPageErrors(page, {
    // The test navigates to a deliberately missing document; the 404 response is the assertion.
    allowResponse: (responseUrl, status) =>
      status === 404 && responseUrl.endsWith('/definitely-not-a-page'),
    // Chromium logs the failed document load itself; it is the expected 404, not a broken asset.
    allowConsole: (text) => text.includes('/definitely-not-a-page') && text.includes('404'),
  });

  const response = await page.goto(url('/definitely-not-a-page'));
  expect(response?.status()).toBe(404);
  await expect(page.locator('.not-found')).toBeVisible();
  await expect(page.locator('.not-found__code')).toHaveText('HTTP 404');
  await expect(page.locator('.not-found__actions a').first()).toHaveAttribute('href', /\/$/);

  await diagnostics.assertClean(testInfo, 'custom 404');
});

test('QuickStart tabs switch the real install commands', async ({ page }, testInfo) => {
  const diagnostics = collectPageErrors(page);

  await page.goto(url('/'));
  const quickStart = page.locator('#quick-start');
  await quickStart.scrollIntoViewIfNeeded();

  const tabs = quickStart.getByRole('tab');
  await expect(tabs).toHaveCount(3);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(quickStart.locator('pre code')).toContainText('docker build');

  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(quickStart.locator('pre code')).toContainText('pnpm install');

  await tabs.nth(2).click();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  const envTabCode = await quickStart.locator('pre code').innerText();
  expect(envTabCode).not.toContain('pnpm install');
  expect(envTabCode).not.toContain('docker build');

  await diagnostics.assertClean(testInfo, 'quick start tabs');
});

test('Pagefind search returns results and navigates to a doc', async ({ page }, testInfo) => {
  const diagnostics = collectPageErrors(page);

  await page.goto(url('/en/'));
  await page.locator('[data-search-open]').first().click();

  const overlay = page.locator('[data-search-overlay]');
  await expect(overlay).toBeVisible();

  const input = overlay.locator('[data-search-input]');
  await input.fill('architecture');

  const results = overlay.locator('.search-result');
  // Pagefind loads its wasm index on the first query; 20 s covers a cold static server.
  await expect(results.first()).toBeVisible({ timeout: 20_000 });
  expect(await results.count()).toBeGreaterThan(0);
  await expect(results.first()).toHaveAttribute('href', /\/docs\//);

  await results.first().click();
  await page.waitForURL(/\/docs\/[a-z-]+\/?$/);
  await expect(page.locator('[data-pagefind-body]')).toBeVisible();

  await diagnostics.assertClean(testInfo, 'pagefind search');
});
