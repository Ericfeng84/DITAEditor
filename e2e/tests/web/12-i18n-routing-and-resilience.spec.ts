/**
 * Stage 3 · Stage 6 §12 — locale switching, history/deep links, error recovery and sub-path
 * deployment. Fully deterministic: no LLM and no parser sidecar is involved, so this spec runs in
 * every environment.
 */
import { randomUUID } from 'node:crypto';
import { expect, test } from '../../fixtures/multi-user-fixture';
import { EditorPage } from '../../pages/editor.page';
import { startSubPathServer, SUB_PATH, type SubPathServer } from '../../fixtures/subpath-server';

const LOCALE_STORAGE_KEY = 'dita.uiLocale';

test.describe('i18n, routing and resilience', () => {
  test.setTimeout(300_000);

  test('locale switches between zh-CN and en-US and survives a reload', async ({ adminPage }) => {
    const page = adminPage;
    // the switcher lives in the hub's session settings menu, so start there and open it
    await page.goto('/');
    await expect(page.getByTestId('hub-import-manual')).toBeVisible();
    await page.getByTestId('hub-settings-button').click();

    // the group's accessible name is localized ("Interface language" / "界面语言"), so anchor on
    // the two language buttons it always renders instead
    const switcher = page
      .getByRole('group')
      .filter({ has: page.getByRole('button', { name: 'EN', exact: true }) });
    await expect(switcher).toBeVisible();
    await expect(switcher).toHaveAttribute('aria-label', 'Interface language');
    const zhButton = switcher.getByRole('button', { name: '中文', exact: true });
    const enButton = switcher.getByRole('button', { name: 'EN', exact: true });

    // the fixture seeds en-US, which normalizes to 'en'
    await expect(enButton).toHaveAttribute('aria-pressed', 'true');
    const englishLabel = (await page.getByTestId('hub-new-manual').innerText()).trim();

    await zhButton.click();
    await expect(page.locator('html')).toHaveAttribute('data-locale', 'zh-CN');
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), LOCALE_STORAGE_KEY))
      .toBe('zh-CN');
    const chineseLabel = (await page.getByTestId('hub-new-manual').innerText()).trim();
    expect(chineseLabel, 'the UI copy must actually re-render in Chinese').not.toBe(englishLabel);
    // the menu stays open across a switch, and the toggle re-renders in the new language
    await expect(switcher).toHaveAttribute('aria-label', '界面语言');
    await expect(switcher.getByRole('button', { name: '中文', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('Escape');

    // persistence across a full reload (the settings menu itself is transient state)
    await page.reload();
    await expect(page.getByTestId('hub-import-manual')).toBeVisible();
    await expect(page.getByTestId('hub-new-manual')).toHaveText(chineseLabel);
    await page.getByTestId('hub-settings-button').click();
    await expect(switcher.getByRole('button', { name: '中文', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await switcher.getByRole('button', { name: 'EN', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-locale', 'en');
    await expect(page.getByTestId('hub-new-manual')).toHaveText(englishLabel);

    await page.reload();
    await expect(page.getByTestId('hub-new-manual')).toHaveText(englishLabel);
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), LOCALE_STORAGE_KEY))
      .toBe('en');
  });

  /**
   * BUG (severity: low, UI metadata only) — the resolved locale is not applied to the document on
   * a cold boot that lands on the workbench hub: `applyDocumentLocale()` is only called from
   * `apps/web/src/App.tsx:303` (the editor shell), so `WorkbenchHubPage` keeps the static
   * `<html lang="zh-CN">` from `apps/web/index.html` and never sets `data-locale`.
   * Expected: `<html data-locale="en" lang="en">` with an `en` persisted locale.
   * Actual: `data-locale` is absent and `lang` stays `zh-CN` until the user switches languages.
   */
  test('the initial locale is reflected on <html> before any switch happens', async ({
    adminPage,
  }) => {
    test.fail(
      true,
      'BUG: apps/web/src/App.tsx:303 is the only applyDocumentLocale() caller, so the hub ' +
        'route boots with a stale <html lang> and no data-locale',
    );
    const page = adminPage;
    await page.goto('/');
    await expect(page.getByTestId('hub-import-manual')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-locale', 'en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });

  test('deep links carry branch and topic, and browser back/forward restore the route', async ({
    adminPage,
    e2eServer,
  }) => {
    const page = adminPage;
    const editor = new EditorPage(page);

    const { manuals } = await e2eServer.api.get<{
      manuals: Array<{ id: string; currentBranch: string }>;
    }>('/api/manuals');
    const manual = manuals.find((entry) => entry.id === e2eServer.manualId)!;
    const listing = await e2eServer.api.get<{ files: Array<{ path: string }> }>('/api/files/tree', {
      manualId: manual.id,
      branch: manual.currentBranch,
    });
    const topicPath = listing.files.find((entry) => entry.path.endsWith('.dita'));

    const query = new URLSearchParams({ branch: manual.currentBranch });
    if (topicPath) query.set('topic', topicPath.path);
    await page.goto(`/manuals/${manual.id}?${query.toString()}`);
    await editor.waitForReady();
    expect(new URL(page.url()).searchParams.get('branch')).toBe(manual.currentBranch);
    if (topicPath) {
      // the deep link really opened that topic: the workbench announces the opened file
      const fileName = topicPath.path.split('/').pop()!;
      await expect(page.getByRole('status').filter({ hasText: fileName }).first()).toContainText(
        fileName,
        { timeout: 30_000 },
      );
    }

    // in-app navigation to the hub (pushState), then history traversal back and forward
    await page.getByRole('button', { name: /Back to the manual workbench/ }).first().click();
    await expect(page.getByTestId('hub-import-manual')).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).pathname).toBe('/');

    await page.goBack();
    await editor.waitForReady();
    expect(new URL(page.url()).searchParams.get('branch')).toBe(manual.currentBranch);

    await page.goForward();
    await expect(page.getByTestId('hub-import-manual')).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).pathname).toBe('/');
  });

  test('an unknown manual id renders the recovery screen and returns to the hub', async ({ adminPage }) => {
    const page = adminPage;
    const missingId = `missing-${randomUUID()}`;

    await page.goto(`/manuals/${missingId}`);
    const errorHeading = page.getByTestId('manual-load-error');
    await expect(errorHeading).toBeVisible({ timeout: 30_000 });
    await expect(errorHeading).toContainText(missingId);

    const home = page.getByTestId('manual-load-error-home');
    await expect(home).toBeVisible();
    await home.click();
    await expect(page.getByTestId('hub-import-manual')).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).pathname).toBe('/');
  });

  test('the workbench and its API work when mounted under a sub-path', async ({ browser }) => {
    let server: SubPathServer | null = null;
    try {
      server = await startSubPathServer();

      // 1. the SPA shell is served from the sub-path and points at sub-path assets
      const indexResponse = await fetch(`${server.baseUrl}/`);
      expect(indexResponse.status).toBe(200);
      expect(indexResponse.headers.get('content-type')).toContain('text/html');
      const html = await indexResponse.text();
      expect(html).toContain(`${SUB_PATH}/assets/`);

      const assetPath = html.match(new RegExp(`${SUB_PATH}/assets/[^"']+\\.js`))?.[0];
      expect(assetPath, 'the built index.html must reference a sub-path asset').toBeTruthy();
      const assetResponse = await fetch(`${server.origin}${assetPath}`);
      expect(assetResponse.status).toBe(200);
      expect(assetResponse.headers.get('content-type')).toContain('javascript');

      // 2. a client-side route falls back to the SPA shell
      const routeResponse = await fetch(`${server.baseUrl}/manuals/${server.manualId}`);
      expect(routeResponse.status).toBe(200);
      expect(await routeResponse.text()).toContain(`${SUB_PATH}/assets/`);

      // 3. the API answers under the same prefix and keeps its identity headers
      const snapshot = await server.api.get<{ manuals: Array<{ id: string }> }>('api/manuals');
      expect(snapshot.manuals.length).toBeGreaterThan(0);
      expect(snapshot.manuals.some((manual) => manual.id === server!.manualId)).toBe(true);
      type TreeNode = { path: string; name: string; kind: string; children?: TreeNode[] };
      const tree = await server.api.get<{ files: TreeNode[] }>('api/files/tree');
      const flatten = (nodes: readonly TreeNode[]): TreeNode[] =>
        nodes.flatMap((node) => [node, ...(node.children ? flatten(node.children) : [])]);
      const topicPath = flatten(tree.files).find((entry) => entry.path.endsWith('.dita'));
      expect(topicPath, 'the seeded manual must expose a topic').toBeTruthy();
      const file = await server.api.get<{ path: string; content: string }>(
        `api/files/content?path=${encodeURIComponent(topicPath!.path)}`,
      );
      expect(file.content).toMatch(/<(topic|concept|task|reference|bookmap)[\s>]/);

      // 4. the real SPA boots, routes and talks to the prefixed API
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      await page.goto(`${server.baseUrl}/manuals/${server.manualId}`);
      const editor = new EditorPage(page);
      await editor.waitForReady();
      await expect(page.locator('.ProseMirror')).toBeVisible();
      // the topic list came from `/dita/api/...`, proving the API prefix works in the browser
      await expect
        .poll(async () => (await page.locator('.ProseMirror').innerText()).trim().length, {
          timeout: 30_000,
        })
        .toBeGreaterThan(0);
      expect(pageErrors, 'no uncaught errors in the sub-path deployment').toEqual([]);

      await page.goto(`${server.baseUrl}/`);
      await expect(page.getByTestId('hub-import-manual')).toBeVisible({ timeout: 30_000 });
      await context.close();
    } finally {
      await server?.close();
    }
  });
});
