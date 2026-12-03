/**
 * Phase 23 · Stage 2 acceptance tests.
 *
 * Covers the `@dita/api` surface built on top of the Stage 1 `@dita/core` kernels:
 *
 * 1. `GET /api/semantics/where-used` + `GET /api/semantics/health` read the caller's `User Overlay`
 *    only and are strictly read-only (no branch, worktree or shared `workDir` mutation).
 * 2. `POST /api/search/query` for every role (including `viewer`), across all four modes.
 * 3. `POST /api/search/replace-preview` / `replace-apply`: auto check-out, optimistic hashes,
 *    cross-user lock protection (even for `admin`), `skipLockedByOthers`, malformed XML rejection.
 * 4. `POST /api/refactor/preview` / `apply` for `rename-file` (text + binary), `rename-key` and
 *    `rename-id`, including all-or-nothing rollback when a referencing file is locked by someone
 *    else, followed by a real `POST /api/locks/checkin` proving a clean commit and zero broken
 *    diagnostics.
 * 5. `POST /api/files/rename` with `updateReferences: true` (the Phase 23 delegation path).
 */

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';

const SAMPLE_ROOT = path.resolve(__dirname, '../../../samples/demo-dita-project');
const PLUGIN_DIR = path.resolve(__dirname, '../../../dita-ot-plugins/com.ditaeditor.pdf-cjk');

const ROOT_MAP = 'product-manual.ditamap';
const SINGLE_SOURCING = 'concepts/single-sourcing.dita';
const DITA_ARCHITECTURE = 'concepts/dita-architecture.dita';
const WORKSPACE_MODEL = 'concepts/workspace-model.dita';
const EDITOR_WORKSPACE = 'concepts/editor-workspace.dita';
const REST_ENDPOINTS = 'references/rest-api-endpoints.dita';
const COMMON_REUSE = 'shared/common-reuse.dita';
const ARCHITECTURE_SVG = 'images/architecture.svg';

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER_A = { 'x-dita-user-id': 'u-writer-lin' };
const WRITER_B = { 'x-dita-user-id': 'u-writer-chen' };
const VIEWER = { 'x-dita-user-id': 'u-viewer-zhou' };

/** Minimal DITA-OT stand-in: nothing in this suite publishes, but the server probes `--version`. */
const FAKE_DITA = `#!/usr/bin/env bash
if [ "\${1:-}" = "--version" ]; then
  echo "DITA-OT 4.2.1"
  exit 0
fi
exit 0
`;

const tempDirs: string[] = [];
const originalApiKey = process.env.DEEPSEEK_API_KEY;

interface Fixture {
  root: string;
  projectDir: string;
  importsDir: string;
  draftAssetsDir: string;
  dbPath: string;
  worktreesRootDir: string;
  publishRootDir: string;
}

function createFixture(): Fixture {
  process.env.DEEPSEEK_API_KEY = 'sk-test-1234567890abcd';
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-phase23-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'project');
  cpSync(SAMPLE_ROOT, projectDir, { recursive: true });
  rmSync(path.join(projectDir, '.git'), { recursive: true, force: true });
  rmSync(path.join(projectDir, '.gitignore'), { force: true });
  const fakeDita = path.join(root, 'fake-dita.sh');
  writeFileSync(fakeDita, FAKE_DITA, 'utf8');
  chmodSync(fakeDita, 0o755);
  return {
    root,
    projectDir,
    importsDir: path.join(root, 'imports'),
    draftAssetsDir: path.join(root, 'draft-assets'),
    dbPath: path.join(root, 'phase23.sqlite'),
    worktreesRootDir: path.join(root, 'worktrees'),
    publishRootDir: path.join(root, 'publish'),
  };
}

function createApp(fixture: Fixture) {
  return createServer({
    workspaceDir: fixture.projectDir,
    importsRootDir: fixture.importsDir,
    draftAssetsRootDir: fixture.draftAssetsDir,
    dbPath: fixture.dbPath,
    worktreesRootDir: fixture.worktreesRootDir,
    publishRootDir: fixture.publishRootDir,
    publishConcurrency: 1,
    ditaRuntime: {
      command: path.join(fixture.root, 'fake-dita.sh'),
      pluginDir: PLUGIN_DIR,
      fopConfigPath: path.join(PLUGIN_DIR, 'fop.xconf'),
      notoFontDir: path.join(fixture.root, 'fonts'),
    },
    logger: false,
  });
}

type App = ReturnType<typeof createApp>;

afterEach(() => {
  if (originalApiKey === undefined) delete process.env.DEEPSEEK_API_KEY;
  else process.env.DEEPSEEK_API_KEY = originalApiKey;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(fixture: Fixture, args: string): string {
  return execSync(`git ${args}`, { cwd: fixture.projectDir, encoding: 'utf8' }).trim();
}

function porcelain(fixture: Fixture): string {
  return execSync('git status --porcelain', {
    cwd: fixture.projectDir,
    encoding: 'utf8',
  }).trim();
}

function head(fixture: Fixture): string {
  return git(fixture, 'rev-parse HEAD');
}

function branches(fixture: Fixture): string[] {
  return git(fixture, 'branch --format="%(refname:short)"')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function worktrees(fixture: Fixture): string[] {
  return git(fixture, 'worktree list --porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

async function bootstrap(app: App, fixture: Fixture): Promise<string> {
  const init = await app.inject({ method: 'POST', url: '/api/git/init', headers: ADMIN });
  expect(init.statusCode).toBe(200);
  const manuals = await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN });
  expect(manuals.statusCode).toBe(200);
  const body = manuals.json() as { manuals: { id: string; rootDir: string }[] };
  const match = body.manuals.find((manual) => manual.rootDir === fixture.projectDir);
  expect(match).toBeTruthy();
  return match!.id;
}

function scoped(user: Record<string, string>, manualId: string): Record<string, string> {
  return { ...user, 'x-dita-manual-id': manualId };
}

async function setup(): Promise<{ app: App; fixture: Fixture; manualId: string }> {
  const fixture = createFixture();
  const app = createApp(fixture);
  const manualId = await bootstrap(app, fixture);
  return { app, fixture, manualId };
}

async function getContent(app: App, headers: Record<string, string>, filePath: string) {
  return app.inject({
    method: 'GET',
    url: `/api/files/content?path=${encodeURIComponent(filePath)}`,
    headers,
  });
}

async function checkout(app: App, headers: Record<string, string>, filePath: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/locks/checkout',
    headers,
    payload: { path: filePath },
  });
  expect(response.statusCode).toBe(200);
}

async function release(app: App, headers: Record<string, string>, filePath: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/locks/release',
    headers,
    payload: { path: filePath },
  });
  expect(response.statusCode).toBe(200);
}

async function checkin(
  app: App,
  headers: Record<string, string>,
  paths: string[],
  message = 'feat: phase23 refactor',
) {
  return app.inject({
    method: 'POST',
    url: '/api/locks/checkin',
    headers,
    payload: { paths, message },
  });
}

async function lockState(app: App, headers: Record<string, string>) {
  const response = await app.inject({ method: 'GET', url: '/api/locks', headers });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    locks: { filePath: string; userId: string; userName: string }[];
    drafts: { filePath: string; userId: string; op: string }[];
  };
}

async function diagnostics(app: App, headers: Record<string, string>) {
  const response = await app.inject({ method: 'GET', url: '/api/diagnostics', headers });
  expect(response.statusCode).toBe(200);
  return response.json().diagnostics as {
    filePath: string;
    severity: string;
    message: string;
  }[];
}

async function whereUsed(
  app: App,
  headers: Record<string, string>,
  params: Record<string, string>,
) {
  const search = new URLSearchParams(params).toString();
  return app.inject({
    method: 'GET',
    url: `/api/semantics/where-used?${search}`,
    headers,
  });
}

async function searchQuery(
  app: App,
  headers: Record<string, string>,
  query: Record<string, unknown>,
) {
  return app.inject({
    method: 'POST',
    url: '/api/search/query',
    headers,
    payload: { query },
  });
}

interface SearchResultBody {
  mode: string;
  totalMatches: number;
  totalFiles: number;
  truncated: boolean;
  files: { filePath: string; matches: { id: string; lineText: string }[] }[];
}

/* -------------------------------------------------------------------------- */
/* 1. where-used / health are overlay-aware and strictly read-only             */
/* -------------------------------------------------------------------------- */

describe('Phase 23 §semantics where-used & health', () => {
  it('reads the caller overlay only and never mutates the shared baseline', async () => {
    const { app, fixture, manualId } = await setup();
    const a = scoped(WRITER_A, manualId);
    const b = scoped(WRITER_B, manualId);
    const before = {
      porcelain: porcelain(fixture),
      head: head(fixture),
      branches: branches(fixture),
      worktrees: worktrees(fixture),
    };

    const baseline = await whereUsed(app, b, {
      kind: 'file',
      filePath: SINGLE_SOURCING,
      rootMap: ROOT_MAP,
    });
    expect(baseline.statusCode).toBe(200);
    const baselineBody = baseline.json() as {
      totalCount: number;
      directCount: number;
      indirectCount: number;
      references: { sourceFilePath: string; sourceTagName: string }[];
    };
    expect(baselineBody.totalCount).toBeGreaterThanOrEqual(3);
    const baselineSources = new Set(
      baselineBody.references.map((entry) => entry.sourceFilePath),
    );
    expect(baselineSources.has(ROOT_MAP)).toBe(true);
    expect(baselineSources.has(DITA_ARCHITECTURE)).toBe(true);
    expect(baselineSources.has(WORKSPACE_MODEL)).toBe(false);

    // Writer A adds one more reference to the same target — in their own overlay only.
    await checkout(app, a, WORKSPACE_MODEL);
    const model = (await getContent(app, a, WORKSPACE_MODEL)).json() as {
      content: string;
      contentHash: string;
    };
    const withExtraXref = model.content.replace(
      '</concept>',
      '  <p>另见 <xref href="single-sourcing.dita">单源化</xref>。</p>\n</concept>',
    );
    expect(withExtraXref).not.toBe(model.content);
    const write = await app.inject({
      method: 'PUT',
      url: '/api/files/content',
      headers: a,
      payload: { path: WORKSPACE_MODEL, content: withExtraXref, expectedHash: model.contentHash },
    });
    expect(write.statusCode).toBe(200);

    const withDraft = await whereUsed(app, a, {
      kind: 'file',
      filePath: SINGLE_SOURCING,
      rootMap: ROOT_MAP,
    });
    expect(withDraft.statusCode).toBe(200);
    const draftBody = withDraft.json() as typeof baselineBody;
    expect(draftBody.totalCount).toBe(baselineBody.totalCount + 1);
    expect(new Set(draftBody.references.map((entry) => entry.sourceFilePath)).has(WORKSPACE_MODEL)).toBe(
      true,
    );

    // Writer B never sees A's draft reference.
    const otherUser = await whereUsed(app, b, {
      kind: 'file',
      filePath: SINGLE_SOURCING,
      rootMap: ROOT_MAP,
    });
    expect((otherUser.json() as typeof baselineBody).totalCount).toBe(baselineBody.totalCount);

    // Key targets resolve through the Root Map keyspace and can include indirect key edges.
    const keyDirect = await whereUsed(app, b, { kind: 'key', key: 'api_version', rootMap: ROOT_MAP });
    expect(keyDirect.statusCode).toBe(200);
    const keyDirectBody = keyDirect.json() as { totalCount: number; indirectCount: number };
    expect(keyDirectBody.totalCount).toBeGreaterThan(0);

    // Invalid targets are rejected by the Zod contract instead of silently returning nothing.
    const invalid = await whereUsed(app, b, { kind: 'file' });
    expect(invalid.statusCode).toBe(400);
    const badKind = await whereUsed(app, b, { kind: 'nope', key: 'api_version' });
    expect(badKind.statusCode).toBe(400);

    // Workspace health reports the overlay view without writing anything.
    const health = await app.inject({
      method: 'GET',
      url: `/api/semantics/health?rootMap=${encodeURIComponent(ROOT_MAP)}`,
      headers: b,
    });
    expect(health.statusCode).toBe(200);
    const report = health.json() as {
      rootMapPath: string;
      stats: { totalTopics: number; totalReferences: number; unusedImageCount: number };
      orphanTopics: unknown[];
      unmountedTopics: unknown[];
      unusedImages: unknown[];
      mostReusedTargets: unknown[];
    };
    expect(report.rootMapPath).toBe(ROOT_MAP);
    expect(report.stats.totalTopics).toBeGreaterThanOrEqual(15);
    expect(report.stats.totalReferences).toBeGreaterThan(0);
    expect(Array.isArray(report.orphanTopics)).toBe(true);
    expect(Array.isArray(report.unmountedTopics)).toBe(true);
    expect(Array.isArray(report.unusedImages)).toBe(true);
    expect(report.mostReusedTargets.length).toBeGreaterThan(0);

    const healthNoMap = await app.inject({ method: 'GET', url: '/api/semantics/health', headers: a });
    expect(healthNoMap.statusCode).toBe(200);

    // Read-only guarantee: same HEAD, same branches, same worktrees, clean shared workDir, no locks
    // created for the users that only queried.
    expect(porcelain(fixture)).toBe(before.porcelain);
    expect(head(fixture)).toBe(before.head);
    expect(branches(fixture)).toEqual(before.branches);
    expect(worktrees(fixture)).toEqual(before.worktrees);
    // `/api/locks` is a project-wide view, so assert per owner: querying as B or as `admin`
    // never produced a lock or a draft, and A's only lock is the deliberate check-out above.
    const locksAfter = await lockState(app, b);
    const foreignLocks = locksAfter.locks.filter((lock) => lock.userId !== 'u-writer-lin');
    expect(foreignLocks).toEqual([]);
    expect(locksAfter.locks.map((lock) => lock.filePath)).toEqual([WORKSPACE_MODEL]);
    const adminLocks = await lockState(app, scoped(ADMIN, manualId));
    expect(adminLocks.locks.filter((lock) => lock.userId === 'u-admin')).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. workspace search                                                         */
/* -------------------------------------------------------------------------- */

describe('Phase 23 §search query', () => {
  it('serves all four modes to every role and localizes invalid queries', async () => {
    const { app, fixture, manualId } = await setup();
    const viewer = scoped(VIEWER, manualId);

    const plain = await searchQuery(app, viewer, { mode: 'plain', query: '单一信息源' });
    expect(plain.statusCode).toBe(200);
    const plainBody = plain.json() as SearchResultBody;
    expect(plainBody.mode).toBe('plain');
    expect(plainBody.totalMatches).toBeGreaterThan(0);
    expect(plainBody.files.some((group) => group.filePath === SINGLE_SOURCING)).toBe(true);

    const regex = await searchQuery(app, viewer, {
      mode: 'regex',
      query: 'singl[a-z]-sourcing',
    });
    expect(regex.statusCode).toBe(200);
    expect((regex.json() as SearchResultBody).totalMatches).toBeGreaterThan(0);

    const xpath = await searchQuery(app, viewer, { mode: 'xpath', query: '//xref' });
    expect(xpath.statusCode).toBe(200);
    expect((xpath.json() as SearchResultBody).totalMatches).toBeGreaterThan(0);

    const elementAttr = await searchQuery(app, viewer, {
      mode: 'element-attr',
      query: '',
      elementFilter: { tagName: 'image' },
    });
    expect(elementAttr.statusCode).toBe(200);
    const imageBody = elementAttr.json() as SearchResultBody;
    expect(imageBody.totalMatches).toBeGreaterThan(0);
    expect(imageBody.files.some((group) => group.filePath === EDITOR_WORKSPACE)).toBe(true);

    // Filters narrow the working set without breaking the read-only contract.
    const globbed = await searchQuery(app, viewer, {
      mode: 'plain',
      query: 'DITA',
      pathGlob: 'concepts/*.dita',
      textOnly: true,
    });
    expect(globbed.statusCode).toBe(200);
    expect(
      (globbed.json() as SearchResultBody).files.every((group) =>
        group.filePath.startsWith('concepts/'),
      ),
    ).toBe(true);

    // Invalid inputs map to localized 400s (never 500s).
    const badRegex = await searchQuery(app, viewer, { mode: 'regex', query: '([' });
    expect(badRegex.statusCode).toBe(400);
    expect((badRegex.json() as { code?: string }).code).toBe('invalid-regex');
    expect((badRegex.json() as { error: string }).error).toContain('正则');

    const emptyQuery = await searchQuery(app, viewer, { mode: 'plain', query: '   ' });
    expect(emptyQuery.statusCode).toBe(400);
    expect((emptyQuery.json() as { code?: string }).code).toBe('empty-query');

    const badXpath = await searchQuery(app, viewer, { mode: 'xpath', query: '//[' });
    expect(badXpath.statusCode).toBe(400);
    expect((badXpath.json() as { code?: string }).code).toBe('invalid-xpath');

    const badGlob = await searchQuery(app, viewer, {
      mode: 'plain',
      query: 'DITA',
      pathGlob: '   ',
    });
    expect(badGlob.statusCode).toBe(400);
    expect((badGlob.json() as { code?: string }).code).toBe('invalid-glob');

    // Large result sets are gzipped for clients that advertise gzip.
    const big = await app.inject({
      method: 'POST',
      url: '/api/search/query',
      headers: { ...viewer, 'accept-encoding': 'gzip' },
      payload: { query: { mode: 'regex', query: '[a-zA-Z]', maxMatches: 5000 } },
    });
    expect(big.statusCode).toBe(200);
    expect(big.headers['content-encoding']).toBe('gzip');

    // A viewer query never creates locks, drafts or Git state.
    expect(porcelain(fixture)).toBe('');
    expect((await lockState(app, viewer)).locks).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. batch replace preview / apply                                            */
/* -------------------------------------------------------------------------- */

describe('Phase 23 §search replace', () => {
  it('previews and applies a batch replace through drafts with lock protection', async () => {
    const { app, fixture, manualId } = await setup();
    const a = scoped(WRITER_A, manualId);
    const b = scoped(WRITER_B, manualId);
    const admin = scoped(ADMIN, manualId);
    const viewer = scoped(VIEWER, manualId);
    const query = { mode: 'plain', query: 'DITA', textOnly: true };

    // Viewer can search but never preview or apply.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/search/replace-preview',
          headers: viewer,
          payload: { query, replacement: 'DITA' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/search/replace-apply',
          headers: viewer,
          payload: { files: [{ filePath: WORKSPACE_MODEL, afterXml: '<concept/>' }] },
        })
      ).statusCode,
    ).toBe(403);

    const preview = await app.inject({
      method: 'POST',
      url: '/api/search/replace-preview',
      headers: a,
      payload: { query, replacement: 'DOC-ENGINE' },
    });
    expect(preview.statusCode).toBe(200);
    const previewBody = preview.json() as {
      totalReplacements: number;
      wellFormed: boolean;
      canApply: boolean;
      files: {
        filePath: string;
        beforeXml: string;
        afterXml: string;
        matchCount: number;
        replacedMatchIds: string[];
        baseHash: string;
        wellFormed: boolean;
        lockStatus: string;
      }[];
      lockConflicts: unknown[];
    };
    expect(previewBody.totalReplacements).toBeGreaterThan(0);
    expect(previewBody.wellFormed).toBe(true);
    expect(previewBody.canApply).toBe(true);
    expect(previewBody.lockConflicts).toEqual([]);
    expect(previewBody.files.length).toBeGreaterThan(0);
    for (const file of previewBody.files) {
      expect(file.wellFormed).toBe(true);
      expect(file.lockStatus).toBe('unlocked');
      expect(file.baseHash).toMatch(/^[0-9a-f]{16}$/);
      expect(file.replacedMatchIds.length).toBe(file.matchCount);
      expect(file.afterXml).not.toBe(file.beforeXml);
    }
    // Preview is side-effect free.
    expect(porcelain(fixture)).toBe('');
    expect((await lockState(app, a)).locks).toEqual([]);

    // Writer B holds a lock on a file that A's preview also covers -> 409 for writer *and* admin.
    const blocked = previewBody.files[0]!;
    await checkout(app, b, blocked.filePath);    const conflictPayload = {
      files: [{ filePath: blocked.filePath, afterXml: blocked.afterXml, expectedHash: blocked.baseHash }],
    };
    for (const headers of [a, admin]) {
      const denied = await app.inject({
        method: 'POST',
        url: '/api/search/replace-apply',
        headers,
        payload: conflictPayload,
      });
      expect(denied.statusCode).toBe(409);
      const body = denied.json() as { code?: string; lockConflicts: { userId: string }[] };
      expect(body.code).toBe('search.lockConflicts');
      expect(body.lockConflicts.map((entry) => entry.userId)).toEqual(['u-writer-chen']);
    }
    // Zero writes happened: the shared workDir is untouched and A owns no draft for that file.
    const afterDenied = await lockState(app, a);
    expect(afterDenied.drafts).toEqual([]);
    expect((await getContent(app, a, blocked.filePath)).json().content).toBe(blocked.beforeXml);

    // skipLockedByOthers writes every other file and reports the skipped one.
    const other = previewBody.files.find((file) => file.filePath !== blocked.filePath);
    if (other) {
      const partial = await app.inject({
        method: 'POST',
        url: '/api/search/replace-apply',
        headers: a,
        payload: {
          files: [
            { filePath: blocked.filePath, afterXml: blocked.afterXml, expectedHash: blocked.baseHash },
            { filePath: other.filePath, afterXml: other.afterXml, expectedHash: other.baseHash },
          ],
          skipLockedByOthers: true,
        },
      });
      expect(partial.statusCode).toBe(200);
      const partialBody = partial.json() as {
        appliedPaths: string[];
        autoLockedPaths: string[];
        skippedLockedByOthers: string[];
      };
      expect(partialBody.appliedPaths).toEqual([other.filePath]);
      expect(partialBody.autoLockedPaths).toEqual([other.filePath]);
      expect(partialBody.skippedLockedByOthers).toEqual([blocked.filePath]);
      expect(porcelain(fixture)).toBe('');
      expect((await getContent(app, b, other.filePath)).json().content).not.toContain('DOC-ENGINE');
    }

    // B releases the lock; a fresh preview drops the file already rewritten above, and the
    // remaining files apply with their new base hashes.
    await release(app, b, blocked.filePath);
    const secondPreview = await app.inject({
      method: 'POST',
      url: '/api/search/replace-preview',
      headers: a,
      payload: { query, replacement: 'DOC-ENGINE' },
    });
    expect(secondPreview.statusCode).toBe(200);
    const remaining = secondPreview.json() as typeof previewBody;
    expect(remaining.files.length).toBeGreaterThan(0);
    expect(remaining.files.every((file) => file.filePath !== other?.filePath)).toBe(true);
    const applyPayload = {
      files: remaining.files.map((file) => ({
        filePath: file.filePath,
        afterXml: file.afterXml,
        expectedHash: file.baseHash,
      })),
    };
    const applied = await app.inject({
      method: 'POST',
      url: '/api/search/replace-apply',
      headers: a,
      payload: applyPayload,
    });
    expect(applied.statusCode).toBe(200);
    const appliedBody = applied.json() as {
      appliedPaths: string[];
      autoLockedPaths: string[];
      skippedLockedByOthers: string[];
      contentHashes: Record<string, string>;
    };
    expect(appliedBody.skippedLockedByOthers).toEqual([]);
    expect(new Set(appliedBody.appliedPaths)).toEqual(
      new Set(remaining.files.map((file) => file.filePath)),
    );
    // The file A had already applied via the partial batch keeps its existing lock.
    expect(appliedBody.autoLockedPaths).not.toContain(other?.filePath);
    expect(Object.values(appliedBody.contentHashes).every((hash) => /^[0-9a-f]{16}$/.test(hash))).toBe(
      true,
    );

    const lockedNow = await lockState(app, a);
    for (const filePath of [...appliedBody.appliedPaths, ...(other ? [other.filePath] : [])]) {
      expect(lockedNow.locks.some((lock) => lock.filePath === filePath && lock.userId === 'u-writer-lin')).toBe(
        true,
      );
    }
    // Draft overlay is what the caller now reads, and the baseline stays untouched for others.
    const draftContent = (await getContent(app, a, blocked.filePath)).json() as { content: string };
    expect(draftContent.content).toContain('DOC-ENGINE');
    expect((await getContent(app, b, blocked.filePath)).json().content).toContain('DITA');
    expect((await getContent(app, b, blocked.filePath)).json().content).not.toContain('DOC-ENGINE');
    expect(porcelain(fixture)).toBe('');
    expect(existsSync(path.join(fixture.projectDir, blocked.filePath))).toBe(true);

    // Audit trail records the batch replace.
    const audit = await app.inject({
      method: 'GET',
      url: '/api/git/audit?action=batch_replace',
      headers: a,
    });
    expect(audit.statusCode).toBe(200);
    expect((audit.json().logs as { action: string }[]).some((row) => row.action === 'batch_replace')).toBe(
      true,
    );

    // Stale optimistic hash -> 409 files.staleContent.
    const stale = await app.inject({
      method: 'POST',
      url: '/api/search/replace-apply',
      headers: a,
      payload: {
        files: [
          {
            filePath: blocked.filePath,
            afterXml: blocked.afterXml,
            expectedHash: blocked.baseHash,
          },
        ],
      },
    });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as { code?: string }).code).toBe('files.staleContent');

    // Malformed replacement XML -> 422 before anything is written.
    const broken = await app.inject({
      method: 'POST',
      url: '/api/search/replace-apply',
      headers: a,
      payload: { files: [{ filePath: WORKSPACE_MODEL, afterXml: '<concept id="x"><title>t</title>' }] },
    });
    expect(broken.statusCode).toBe(422);
    expect((broken.json() as { code?: string }).code).toBe('search.malformedXml');

    // Unknown paths and duplicate entries fail loudly.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/search/replace-apply',
          headers: a,
          payload: { files: [{ filePath: 'concepts/missing.dita', afterXml: '<concept id="m"/>' }] },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/search/replace-apply',
          headers: a,
          payload: {
            files: [
              { filePath: WORKSPACE_MODEL, afterXml: '<concept id="m"/>' },
              { filePath: WORKSPACE_MODEL, afterXml: '<concept id="m"/>' },
            ],
          },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/search/replace-apply',
          headers: a,
          payload: { files: [{ filePath: '../escape.dita', afterXml: '<concept id="m"/>' }] },
        })
      ).statusCode,
    ).toBe(400);

    // Everything the batch touched still checks in cleanly as one commit.
    const commit = await checkin(
      app,
      a,
      [...appliedBody.appliedPaths, ...(other ? [other.filePath] : [])],
      'feat: batch replace DITA',
    );
    expect(commit.statusCode).toBe(200);
    expect(commit.json().commit.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(porcelain(fixture)).toBe('');
    expect((await lockState(app, a)).drafts).toEqual([]);
    const errors = (await diagnostics(app, b)).filter((entry) => entry.severity === 'error');
    expect(errors).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* 4. refactor preview / apply                                                 */
/* -------------------------------------------------------------------------- */

describe('Phase 23 §refactor apply', () => {
  it('renames keys, ids, binary assets and files atomically and checks in cleanly', async () => {
    const { app, fixture, manualId } = await setup();
    const a = scoped(WRITER_A, manualId);
    const b = scoped(WRITER_B, manualId);
    const viewer = scoped(VIEWER, manualId);

    const preview = async (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/refactor/preview', headers: a, payload });
    const apply = async (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/refactor/apply', headers: a, payload });

    // Viewers are refused on both endpoints.
    expect(
      (await app.inject({ method: 'POST', url: '/api/refactor/preview', headers: viewer, payload: { kind: 'rename-key', oldKey: 'api_version', newKey: 'x' } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'POST', url: '/api/refactor/apply', headers: viewer, payload: { kind: 'rename-key', oldKey: 'api_version', newKey: 'x' } }))
        .statusCode,
    ).toBe(403);
    // Malformed request bodies are 400s.
    expect((await preview({ kind: 'rename-file', fromPath: SINGLE_SOURCING })).statusCode).toBe(400);

    /* --- 4a. key rename --------------------------------------------------- */

    const keyPreview = await preview({
      kind: 'rename-key',
      oldKey: 'api_version',
      newKey: 'api_release',
      rootMapPath: ROOT_MAP,
    });
    expect(keyPreview.statusCode).toBe(200);
    const keyPlan = keyPreview.json() as {
      kind: string;
      canApply: boolean;
      blockingErrors: string[];
      warnings: string[];
      preservedIndirectCount: number;
      lockConflicts: unknown[];
      affectedFiles: {
        filePath: string;
        role: string;
        editCount: number;
        baseHash: string;
        beforeXml: string;
        afterXml: string;
        edits: {
          line: number;
          column: number;
          tagName: string;
          attrName: string;
          oldValue: string;
          newValue: string;
          reason: string;
        }[];
      }[];
    };
    expect(keyPlan.kind).toBe('rename-key');
    expect(keyPlan.canApply).toBe(true);
    expect(keyPlan.blockingErrors).toEqual([]);
    expect(keyPlan.lockConflicts).toEqual([]);
    expect(keyPlan.affectedFiles.length).toBeGreaterThanOrEqual(2);
    expect(keyPlan.affectedFiles.some((file) => file.filePath === ROOT_MAP)).toBe(true);
    // Every affected file carries the full before/after XML and its edit list so the
    // `SafeRefactorDialog` can render a side-by-side `DiffViewer` plus an edit summary.
    const keyMapFile = keyPlan.affectedFiles.find((file) => file.filePath === ROOT_MAP)!;
    expect(keyMapFile.beforeXml).toContain('api_version');
    expect(keyMapFile.beforeXml).not.toContain('api_release');
    expect(keyMapFile.afterXml).toContain('api_release');
    expect(keyMapFile.afterXml).not.toContain('api_version');
    expect(keyMapFile.afterXml).not.toBe(keyMapFile.beforeXml);
    expect(keyMapFile.edits.length).toBeGreaterThan(0);
    expect(keyMapFile.edits.length).toBe(keyMapFile.editCount);
    expect(keyMapFile.edits[0]).toMatchObject({
      attrName: expect.any(String),
      oldValue: expect.any(String),
      newValue: expect.any(String),
      tagName: expect.any(String),
      reason: expect.any(String),
    });
    expect(keyMapFile.edits[0]!.line).toBeGreaterThan(0);
    expect(keyMapFile.edits.some((edit) => edit.newValue.includes('api_release'))).toBe(true);
    for (const file of keyPlan.affectedFiles) {
      expect(typeof file.beforeXml).toBe('string');
      expect(typeof file.afterXml).toBe('string');
      expect(Array.isArray(file.edits)).toBe(true);
      expect(file.edits.length).toBe(file.editCount);
    }
    // Preview is read-only.
    expect(porcelain(fixture)).toBe('');
    expect((await lockState(app, a)).locks).toEqual([]);

    const keyApply = await apply({
      kind: 'rename-key',
      oldKey: 'api_version',
      newKey: 'api_release',
      rootMapPath: ROOT_MAP,
    });
    expect(keyApply.statusCode).toBe(200);
    const keyResult = keyApply.json() as {
      kind: string;
      appliedPaths: string[];
      autoLockedPaths: string[];
      preservedIndirectCount: number;
    };
    expect(keyResult.kind).toBe('rename-key');
    expect(keyResult.preservedIndirectCount).toBe(keyPlan.preservedIndirectCount);
    expect(new Set(keyResult.appliedPaths)).toEqual(
      new Set(keyPlan.affectedFiles.map((file) => file.filePath)),
    );
    expect(keyResult.autoLockedPaths.length).toBe(keyResult.appliedPaths.length);
    expect(porcelain(fixture)).toBe('');
    const mapDraft = (await getContent(app, a, ROOT_MAP)).json().content as string;
    expect(mapDraft).toContain('api_release');
    expect(mapDraft).not.toContain('"api_version"');
    expect((await getContent(app, b, ROOT_MAP)).json().content).toContain('api_version');

    const keyCommit = await checkin(app, a, keyResult.appliedPaths, 'refactor: rename api_version');
    expect(keyCommit.statusCode).toBe(200);
    expect(porcelain(fixture)).toBe('');
    expect(readFileSync(path.join(fixture.projectDir, ROOT_MAP), 'utf8')).toContain('api_release');
    expect((await diagnostics(app, b)).filter((entry) => entry.severity === 'error')).toEqual([]);

    /* --- 4b. file rename is atomic against another user's lock ------------ */

    const movedTopic = 'references/single-sourcing.dita';
    const filePreview = await preview({
      kind: 'rename-file',
      fromPath: SINGLE_SOURCING,
      toPath: movedTopic,
      rootMapPath: ROOT_MAP,
    });
    expect(filePreview.statusCode).toBe(200);
    const filePlan = filePreview.json() as {
      canApply: boolean;
      blockingErrors: string[];
      lockConflicts: unknown[];
      affectedFiles: {
        filePath: string;
        newFilePath?: string;
        role: string;
        lockStatus: string;
        beforeXml: string;
        afterXml: string;
        edits: { attrName: string; oldValue: string; newValue: string }[];
      }[];
    };
    expect(filePlan.canApply).toBe(true);
    expect(filePlan.blockingErrors).toEqual([]);
    const primary = filePlan.affectedFiles.find((file) => file.role === 'primary');
    expect(primary?.filePath).toBe(SINGLE_SOURCING);
    expect(primary?.newFilePath).toBe(movedTopic);
    // Large multi-file previews are gzipped for clients that advertise gzip.
    const gzippedPreview = await app.inject({
      method: 'POST',
      url: '/api/refactor/preview',
      headers: { ...a, 'accept-encoding': 'gzip' },
      payload: {
        kind: 'rename-file',
        fromPath: SINGLE_SOURCING,
        toPath: movedTopic,
        rootMapPath: ROOT_MAP,
      },
    });
    expect(gzippedPreview.statusCode).toBe(200);
    expect(gzippedPreview.headers['content-encoding']).toBe('gzip');
    const gunzipped = JSON.parse(
      gunzipSync(gzippedPreview.rawPayload).toString('utf8'),
    ) as typeof filePlan;
    expect(gunzipped.affectedFiles.length).toBe(filePlan.affectedFiles.length);
    expect(gunzipped.affectedFiles[0]!.beforeXml).toBe(filePlan.affectedFiles[0]!.beforeXml);

    const referencing = filePlan.affectedFiles.find((file) => file.filePath === DITA_ARCHITECTURE);
    expect(referencing).toBeTruthy();
    // Side-by-side diff payload for the referencing file, before and after the href rewrite.
    expect(referencing!.beforeXml).toContain('single-sourcing.dita');
    expect(referencing!.beforeXml).not.toContain(movedTopic);
    expect(referencing!.afterXml).toContain(movedTopic);
    expect(referencing!.afterXml).not.toBe(referencing!.beforeXml);
    expect(
      referencing!.edits.some(
        (edit) => edit.attrName === 'href' && edit.newValue.includes(movedTopic),
      ),
    ).toBe(true);
    // The primary change also ships a full before/after payload (the dialog renders both panes even
    // when a move between sibling folders leaves the topic's own relative links untouched).
    expect(primary!.beforeXml).toContain('conref="../shared/common-reuse.dita');
    expect(primary!.afterXml).toContain('conref="../shared/common-reuse.dita');
    expect(primary!.beforeXml.trimEnd().endsWith('</concept>')).toBe(true);
    expect(primary!.afterXml.trimEnd().endsWith('</concept>')).toBe(true);
    expect(Array.isArray(primary!.edits)).toBe(true);

    // Writer B locks a referencing file: the whole refactor must roll back untouched.
    await checkout(app, b, DITA_ARCHITECTURE);
    const blockedPreview = await preview({
      kind: 'rename-file',
      fromPath: SINGLE_SOURCING,
      toPath: movedTopic,
      rootMapPath: ROOT_MAP,
    });
    const blockedPlan = blockedPreview.json() as typeof filePlan;
    expect(blockedPlan.canApply).toBe(false);
    expect(blockedPlan.lockConflicts.length).toBeGreaterThan(0);

    const blockedApply = await apply({
      kind: 'rename-file',
      fromPath: SINGLE_SOURCING,
      toPath: movedTopic,
      rootMapPath: ROOT_MAP,
    });
    expect(blockedApply.statusCode).toBe(409);
    const blockedBody = blockedApply.json() as { code?: string; lockConflicts: { userId: string }[] };
    expect(blockedBody.code).toBe('refactor.lockConflicts');
    expect(blockedBody.lockConflicts.map((entry) => entry.userId)).toContain('u-writer-chen');
    // Zero writes: no draft, no lock for A, no file move, clean workDir.
    expect((await lockState(app, a)).drafts).toEqual([]);
    expect(
      (await lockState(app, a)).locks.filter((lock) => lock.userId === 'u-writer-lin'),
    ).toEqual([]);
    expect(existsSync(path.join(fixture.projectDir, SINGLE_SOURCING))).toBe(true);
    expect(existsSync(path.join(fixture.projectDir, movedTopic))).toBe(false);
    expect(porcelain(fixture)).toBe('');
    // `admin` may not steal the lock either.
    const adminBlocked = await app.inject({
      method: 'POST',
      url: '/api/refactor/apply',
      headers: scoped(ADMIN, manualId),
      payload: { kind: 'rename-file', fromPath: SINGLE_SOURCING, toPath: movedTopic, rootMapPath: ROOT_MAP },
    });
    expect(adminBlocked.statusCode).toBe(409);

    await release(app, b, DITA_ARCHITECTURE);
    // Non-normalized `./` paths must be normalized once and reused for locks, `markRenamed`,
    // the audit row and the response - otherwise a lock and a draft would point at two paths.
    const staleApply = await apply({
      kind: 'rename-file',
      fromPath: `./${SINGLE_SOURCING}`,
      toPath: `./${movedTopic}`,
      rootMapPath: ROOT_MAP,
    });
    expect(staleApply.statusCode).toBe(200);
    const fileResult = staleApply.json() as {
      appliedPaths: string[];
      autoLockedPaths: string[];
      updatedHashes: Record<string, string>;
      renamed?: { fromPath: string; toPath: string; isBinary: boolean };
    };
    expect(fileResult.renamed).toEqual({
      fromPath: SINGLE_SOURCING,
      toPath: movedTopic,
      isBinary: false,
    });
    expect(Object.keys(fileResult.updatedHashes).every((key) => !key.startsWith('./'))).toBe(true);
    expect(fileResult.updatedHashes[movedTopic]).toMatch(/^[0-9a-f]{16}$/);
    expect(fileResult.updatedHashes[movedTopic]).toBe(
      (await getContent(app, a, movedTopic)).json().contentHash,
    );
    expect(fileResult.autoLockedPaths.every((entry) => !entry.startsWith('./'))).toBe(true);
    // Every affected file - including both ends of the rename - is locked under its normalized path.
    expect(fileResult.autoLockedPaths).toContain(SINGLE_SOURCING);
    expect(fileResult.autoLockedPaths).toContain(movedTopic);
    expect(fileResult.autoLockedPaths).toContain(DITA_ARCHITECTURE);
    // `appliedPaths` reports drafts by their pre-change path (what check-in resolves), so the
    // rename target is expected to appear only in the lock list.
    expect(new Set(fileResult.autoLockedPaths)).toEqual(
      new Set([...fileResult.appliedPaths, movedTopic]),
    );
    const normalizedLocks = (await lockState(app, a)).locks
      .filter((lock) => lock.userId === 'u-writer-lin')
      .map((lock) => lock.filePath)
      .sort();
    expect(normalizedLocks).toEqual([...fileResult.autoLockedPaths].sort());
    expect(fileResult.appliedPaths).toContain(DITA_ARCHITECTURE);
    // The primary change is reported by its *pre-change* path, which is what check-in resolves.
    expect(fileResult.appliedPaths).toContain(SINGLE_SOURCING);
    expect(porcelain(fixture)).toBe('');
    expect(existsSync(path.join(fixture.projectDir, SINGLE_SOURCING))).toBe(true);
    expect(
      (await getContent(app, a, DITA_ARCHITECTURE)).json().content as string,
    ).toContain('../references/single-sourcing.dita');
    expect((await getContent(app, a, movedTopic)).statusCode).toBe(200);

    const fileCommit = await checkin(app, a, fileResult.appliedPaths, 'refactor: move single-sourcing');
    expect(fileCommit.statusCode).toBe(200);
    expect(porcelain(fixture)).toBe('');
    expect(existsSync(path.join(fixture.projectDir, SINGLE_SOURCING))).toBe(false);
    expect(existsSync(path.join(fixture.projectDir, movedTopic))).toBe(true);
    expect(git(fixture, 'log -1 --name-status --format= -M')).toMatch(
      /^R\d*\s+.*single-sourcing\.dita\s+.*single-sourcing\.dita$/m,
    );
    expect(
      (await diagnostics(app, b)).filter((entry) => entry.severity === 'error'),
    ).toEqual([]);

    /* --- 4c. binary asset rename ----------------------------------------- */

    const movedSvg = 'images/workspace-architecture.svg';
    const svgBytes = readFileSync(path.join(fixture.projectDir, ARCHITECTURE_SVG));
    const binaryPreview = await preview({
      kind: 'rename-file',
      fromPath: ARCHITECTURE_SVG,
      toPath: movedSvg,
      rootMapPath: ROOT_MAP,
    });
    expect(binaryPreview.statusCode).toBe(200);
    const binaryPlan = binaryPreview.json() as typeof filePlan & {
      affectedFiles: { filePath: string; role: string; isBinary: boolean }[];
    };
    expect(binaryPlan.canApply).toBe(true);
    expect(binaryPlan.affectedFiles.find((file) => file.role === 'primary')?.isBinary).toBe(true);
    expect(binaryPlan.affectedFiles.some((file) => file.filePath === EDITOR_WORKSPACE)).toBe(true);

    const binaryApply = await apply({
      kind: 'rename-file',
      fromPath: ARCHITECTURE_SVG,
      toPath: movedSvg,
      rootMapPath: ROOT_MAP,
    });
    expect(binaryApply.statusCode).toBe(200);
    const binaryResult = binaryApply.json() as typeof fileResult;
    expect(binaryResult.renamed).toEqual({
      fromPath: ARCHITECTURE_SVG,
      toPath: movedSvg,
      isBinary: true,
    });
    expect((await getContent(app, a, EDITOR_WORKSPACE)).json().content).toContain(
      '../images/workspace-architecture.svg',
    );
    // Binary hash is taken from the raw bytes and keyed on the NEW path.
    expect(binaryResult.updatedHashes[movedSvg]).toBe(
      createHash('sha256').update(svgBytes).digest('hex').slice(0, 16),
    );
    // Renaming a baseline binary writes a draft blob, never the shared workDir.
    expect(existsSync(path.join(fixture.projectDir, ARCHITECTURE_SVG))).toBe(true);
    expect(existsSync(path.join(fixture.projectDir, movedSvg))).toBe(false);
    expect(porcelain(fixture)).toBe('');

    const binaryCommit = await checkin(app, a, binaryResult.appliedPaths, 'refactor: rename hero image');
    expect(binaryCommit.statusCode).toBe(200);
    expect(porcelain(fixture)).toBe('');
    expect(existsSync(path.join(fixture.projectDir, ARCHITECTURE_SVG))).toBe(false);
    expect(readFileSync(path.join(fixture.projectDir, movedSvg)).equals(svgBytes)).toBe(true);
    expect((await diagnostics(app, b)).filter((entry) => entry.severity === 'error')).toEqual([]);

    /* --- 4d. element id rename ------------------------------------------- */

    const idPreview = await preview({
      kind: 'rename-id',
      filePath: COMMON_REUSE,
      oldId: 'sla_notice',
      newId: 'sla_notice_v2',
      targetKind: 'element',
      rootMapPath: ROOT_MAP,
    });
    expect(idPreview.statusCode).toBe(200);
    const idPlan = idPreview.json() as typeof filePlan & {
      affectedFiles: { filePath: string; role: string; editCount: number }[];
    };
    expect(idPlan.canApply).toBe(true);
    expect(idPlan.affectedFiles.some((file) => file.filePath === COMMON_REUSE)).toBe(true);
    expect(idPlan.affectedFiles.some((file) => file.filePath === movedTopic)).toBe(true);

    const idApply = await apply({
      kind: 'rename-id',
      filePath: COMMON_REUSE,
      oldId: 'sla_notice',
      newId: 'sla_notice_v2',
      targetKind: 'element',
      rootMapPath: ROOT_MAP,
    });
    expect(idApply.statusCode).toBe(200);
    const idResult = idApply.json() as typeof fileResult;
    expect((await getContent(app, a, COMMON_REUSE)).json().content).toContain('id="sla_notice_v2"');
    expect((await getContent(app, a, movedTopic)).json().content).toContain('sla_notice_v2');
    expect((await getContent(app, b, COMMON_REUSE)).json().content).toContain('id="sla_notice"');

    const idCommit = await checkin(app, a, idResult.appliedPaths, 'refactor: rename sla_notice id');
    expect(idCommit.statusCode).toBe(200);
    expect(porcelain(fixture)).toBe('');
    expect((await diagnostics(app, b)).filter((entry) => entry.severity === 'error')).toEqual([]);
    expect((await lockState(app, a)).locks).toEqual([]);
    expect((await lockState(app, a)).drafts).toEqual([]);
  });

  it('ignores empty optimistic hashes for binary renames but still rejects stale text hashes', async () => {
    const { app, fixture, manualId } = await setup();
    const a = scoped(WRITER_A, manualId);
    const apply = async (payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: '/api/refactor/apply', headers: a, payload });

    // The web UI sends `expectedHashes` for every affected file. A binary change has no text hash,
    // so `''` must be skipped instead of being compared against `computeContentHash('')` (which
    // 409'd every image rename from the workbench).
    const binaryApply = await apply({
      kind: 'rename-file',
      fromPath: ARCHITECTURE_SVG,
      toPath: 'images/moved-architecture.svg',
      rootMapPath: ROOT_MAP,
      expectedHashes: { [ARCHITECTURE_SVG]: '' },
    });
    expect(binaryApply.statusCode).toBe(200);
    expect((binaryApply.json() as { renamed?: { isBinary: boolean } }).renamed?.isBinary).toBe(true);

    // A real text hash still guards the optimistic concurrency path.
    const staleApply = await apply({
      kind: 'rename-id',
      filePath: COMMON_REUSE,
      oldId: 'sla_notice',
      newId: 'sla_notice_v3',
      targetKind: 'element',
      expectedHashes: { [COMMON_REUSE]: 'deadbeefdeadbeef' },
    });
    expect(staleApply.statusCode).toBe(409);
    expect((staleApply.json() as { code?: string }).code).toBe('files.staleContent');
    expect(porcelain(fixture)).toBe('');
  });

  /* --- 4e. rename via the files route with updateReferences ------------- */

  it('rewrites references from POST /api/files/rename when updateReferences is true', async () => {
    const { app, fixture, manualId } = await setup();
    const a = scoped(WRITER_A, manualId);
    const b = scoped(WRITER_B, manualId);
    const renamed = 'concepts/dita-1-3-architecture.dita';

    const response = await app.inject({
      method: 'POST',
      url: '/api/files/rename',
      headers: a,
      payload: {
        fromPath: DITA_ARCHITECTURE,
        toPath: renamed,
        updateReferences: true,
        rootMapPath: ROOT_MAP,
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      fromPath: string;
      toPath: string;
      isDraft: boolean;
      appliedPaths: string[];
      autoLockedPaths: string[];
      referenceUpdates: number;
    };
    expect(body.fromPath).toBe(DITA_ARCHITECTURE);
    expect(body.toPath).toBe(renamed);
    expect(body.isDraft).toBe(true);
    expect(body.appliedPaths).toContain(DITA_ARCHITECTURE);
    expect(body.referenceUpdates).toBeGreaterThanOrEqual(1);
    // Shared workDir is untouched until check-in.
    expect(existsSync(path.join(fixture.projectDir, DITA_ARCHITECTURE))).toBe(true);
    expect(existsSync(path.join(fixture.projectDir, renamed))).toBe(false);
    expect(porcelain(fixture)).toBe('');

    const mapDraft = (await getContent(app, a, ROOT_MAP)).json().content as string;
    expect(mapDraft).toContain('concepts/dita-1-3-architecture.dita');
    expect((await getContent(app, b, ROOT_MAP)).json().content).toContain(
      'concepts/dita-architecture.dita',
    );

    const commit = await checkin(app, a, body.appliedPaths, 'refactor: rename architecture topic');
    expect(commit.statusCode).toBe(200);
    expect(porcelain(fixture)).toBe('');
    expect(existsSync(path.join(fixture.projectDir, DITA_ARCHITECTURE))).toBe(false);
    expect(existsSync(path.join(fixture.projectDir, renamed))).toBe(true);
    expect((await diagnostics(app, b)).filter((entry) => entry.severity === 'error')).toEqual([]);

    // Path-only rename (no updateReferences) keeps the pre-Phase-23 behaviour.
    await checkout(app, a, renamed);
    const plain = await app.inject({
      method: 'POST',
      url: '/api/files/rename',
      headers: a,
      payload: { fromPath: renamed, toPath: 'concepts/dita-arch-plain.dita' },
    });
    expect(plain.statusCode).toBe(200);
    expect(plain.json().isDraft).toBe(true);
    expect(plain.json().appliedPaths).toBeUndefined();
    expect((await getContent(app, a, ROOT_MAP)).json().content).toContain(
      'concepts/dita-1-3-architecture.dita',
    );
  });
});
