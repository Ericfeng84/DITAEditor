#!/usr/bin/env node
/**
 * Builds everything the `site-e2e` Playwright project serves, without ever touching
 * `apps/web/dist` (that directory is reserved for the full-stack build used by `web-e2e`,
 * `desktop-e2e` and the runtime smoke test).
 *
 * Two artifacts are produced:
 *
 * 1. `apps/site/dist/` — the Astro marketing site plus the Pagefind index (`astro build &&
 *    pagefind --site dist`). Pagefind must run while `dist/` is otherwise empty so the workbench
 *    bundle is not indexed as marketing pages.
 * 2. `apps/site/dist/workbench/` — the offline workbench, built from `apps/web` with
 *    `VITE_BASE=/workbench/` (so its assets resolve under the sub-path) and
 *    `VITE_STATIC_DEMO=true` (in-memory demo workspace, no `/api` calls).
 *
 * Usage:
 *   node e2e/scripts/build-site-for-e2e.mjs
 *   E2E_SKIP_SITE_BUILD=1 pnpm test:e2e:site   # reuse the last build
 */
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SITE_DIST = path.join(REPO_ROOT, 'apps', 'site', 'dist');
const WORKBENCH_DIST = path.join(SITE_DIST, 'workbench');
const WORKBENCH_BASE = '/workbench/';

function log(message) {
  console.log(`[site-e2e] ${message}`);
}

function run(command, args, env = {}) {
  log(`$ ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status ?? 'null'}`);
  }
}

function assertFile(filePath, hint) {
  if (!existsSync(filePath)) {
    throw new Error(`[site-e2e] expected ${filePath}\n  ${hint}`);
  }
}

if (process.env.E2E_SKIP_SITE_BUILD === '1') {
  log('E2E_SKIP_SITE_BUILD=1 — reusing the existing apps/site/dist build');
  assertFile(path.join(SITE_DIST, 'index.html'), 'Run without E2E_SKIP_SITE_BUILD=1 first.');
  assertFile(
    path.join(WORKBENCH_DIST, 'index.html'),
    'The offline workbench is missing; run `pnpm build:site-e2e`.',
  );
  process.exit(0);
}

// 1) Marketing site + Pagefind index.
run('pnpm', ['--filter', '@dita/site', 'build']);

// 2) Offline workbench inside the site's `dist/workbench`, never `apps/web/dist`.
//    `emptyOutDir` is explicit: Vite refuses to clean a directory outside its own root otherwise.
run(
  'pnpm',
  [
    '--filter',
    '@dita/web',
    'exec',
    'vite',
    'build',
    '--outDir',
    '../site/dist/workbench',
    '--emptyOutDir',
  ],
  { VITE_BASE: WORKBENCH_BASE, VITE_STATIC_DEMO: 'true' },
);

assertFile(path.join(SITE_DIST, 'index.html'), 'The Astro build produced no index.html.');
assertFile(path.join(SITE_DIST, 'en', 'index.html'), 'The English homepage is missing.');
assertFile(path.join(SITE_DIST, 'docs', 'index.html'), 'The docs index is missing.');
assertFile(path.join(SITE_DIST, 'pagefind', 'pagefind.js'), 'The Pagefind index is missing.');
assertFile(path.join(WORKBENCH_DIST, 'index.html'), 'The offline workbench was not built.');
assertFile(
  path.join(WORKBENCH_DIST, 'assets'),
  'The offline workbench has no bundled assets directory.',
);
const assetCount = readdirSync(path.join(WORKBENCH_DIST, 'assets')).length;
if (assetCount === 0) {
  throw new Error('[site-e2e] the offline workbench assets directory is empty');
}

log(`ready: ${path.relative(REPO_ROOT, SITE_DIST)} (workbench assets: ${assetCount})`);
