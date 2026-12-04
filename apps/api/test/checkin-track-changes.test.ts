import { execSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import { openDatabase } from '../src/db/client.js';
import { versionAuditLogs } from '../src/db/schema.js';

/**
 * Phase 24 Stage 2 — `POST /api/locks/checkin` with `acceptTrackedChanges`.
 *
 * The invariant: accepting revisions is an *input transformation* that happens inside
 * `git.withWorkDirLock()` before validation and materialization. It never rewrites
 * `working_drafts` rows, so a failed accept/validate keeps the reviewer's draft (and its
 * `<?oxy_*?>` markup) exactly as it was.
 */

const SAMPLE_ROOT = path.resolve(__dirname, '../../../samples/demo-dita-project');
const TOPIC = 'tasks/create-map-structure.dita';

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER = { 'x-dita-user-id': 'u-writer-lin' };

const CMD = '<cmd>在顶栏选择要编辑的根地图。</cmd>';
const TRACKED_CMD =
  '<cmd><?oxy_insert_start author="林知远" timestamp="20260101T090000+0800"?>先<?oxy_insert_end?>' +
  '在顶栏选择要编辑的根地图。' +
  '<?oxy_delete author="林知远" timestamp="20260101T090000+0800" content="（待补充）"?></cmd>';
const ACCEPTED_CMD = '<cmd>先在顶栏选择要编辑的根地图。</cmd>';

const tempDirs: string[] = [];

interface Fixture {
  root: string;
  projectDir: string;
  importsDir: string;
  draftAssetsDir: string;
  worktreesRootDir: string;
  dbPath: string;
}

function createFixture(): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-checkin-tracked-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'project');
  cpSync(SAMPLE_ROOT, projectDir, { recursive: true });
  rmSync(path.join(projectDir, '.git'), { recursive: true, force: true });
  rmSync(path.join(projectDir, '.gitignore'), { force: true });
  return {
    root,
    projectDir,
    importsDir: path.join(root, 'imports'),
    draftAssetsDir: path.join(root, 'draft-assets'),
    worktreesRootDir: path.join(root, 'worktrees'),
    dbPath: path.join(root, 'checkin-tracked.sqlite'),
  };
}

function createApp(fixture: Fixture) {
  return createServer({
    workspaceDir: fixture.projectDir,
    importsRootDir: fixture.importsDir,
    draftAssetsRootDir: fixture.draftAssetsDir,
    dbPath: fixture.dbPath,
    worktreesRootDir: fixture.worktreesRootDir,
    logger: false,
  });
}

type App = ReturnType<typeof createApp>;

function git(fixture: Fixture, args: string): string {
  return execSync(`git ${args}`, { cwd: fixture.projectDir, encoding: 'utf8' }).trim();
}

function disk(fixture: Fixture, filePath: string): string {
  return readFileSync(path.join(fixture.projectDir, filePath), 'utf8');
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

async function checkout(app: App, headers: Record<string, string>, filePath: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/locks/checkout',
    headers,
    payload: { path: filePath },
  });
  expect(response.statusCode).toBe(200);
}

async function getContent(app: App, headers: Record<string, string>, filePath: string) {
  const response = await app.inject({
    method: 'GET',
    url: `/api/files/content?path=${encodeURIComponent(filePath)}`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { content: string }).content;
}

async function save(app: App, headers: Record<string, string>, content: string) {
  const response = await app.inject({
    method: 'PUT',
    url: '/api/files/content',
    headers,
    payload: { path: TOPIC, content, createDirs: true },
  });
  expect(response.statusCode).toBe(200);
}

async function checkin(
  app: App,
  headers: Record<string, string>,
  options: { acceptTrackedChanges?: boolean; message?: string } = {},
) {
  return app.inject({
    method: 'POST',
    url: '/api/locks/checkin',
    headers,
    payload: {
      paths: [TOPIC],
      message: options.message ?? 'feat: tracked changes',
      ...(options.acceptTrackedChanges === undefined
        ? {}
        : { acceptTrackedChanges: options.acceptTrackedChanges }),
    },
  });
}

/** Opens the same SQLite file the server uses and returns the latest check-in audit row. */
function latestCheckinDetail(fixture: Fixture): Record<string, unknown> {
  const db = openDatabase(fixture.dbPath);
  try {
    const rows = db.db
      .select()
      .from(versionAuditLogs)
      .all()
      .filter((row) => row.action === 'checkin');
    expect(rows.length).toBeGreaterThan(0);
    return JSON.parse(rows[rows.length - 1]!.detailsJson) as Record<string, unknown>;
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('check-in acceptTrackedChanges', () => {
  it('keeps the tracking PIs when acceptTrackedChanges is omitted', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const manualId = await bootstrap(app, fixture);
    const headers = scoped(WRITER, manualId);

    await checkout(app, headers, TOPIC);
    const baseline = await getContent(app, headers, TOPIC);
    expect(baseline).toContain(CMD);
    await save(app, headers, baseline.replace(CMD, TRACKED_CMD));

    const response = await checkin(app, headers);
    expect(response.statusCode).toBe(200);
    const body = response.json() as { acceptedChangesCount: number };
    expect(body.acceptedChangesCount).toBe(0);

    const committed = disk(fixture, TOPIC);
    expect(committed).toContain('<?oxy_insert_start');
    expect(committed).toContain('<?oxy_insert_end?>');
    expect(committed).toContain('<?oxy_delete');
    expect(committed).toBe(baseline.replace(CMD, TRACKED_CMD));
    expect(latestCheckinDetail(fixture).acceptedChangesCount).toBe(0);
    // The commit is a single-line change: only the edited `<cmd>` moved.
    const diff = git(fixture, 'diff --numstat HEAD~1 HEAD');
    expect(diff.split('\n')).toHaveLength(1);
    expect(diff.startsWith('1\t1\t')).toBe(true);

    await app.close();
  }, 30_000);

  it('accepts every tracked change atomically when acceptTrackedChanges is true', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const manualId = await bootstrap(app, fixture);
    const headers = scoped(WRITER, manualId);

    await checkout(app, headers, TOPIC);
    const baseline = await getContent(app, headers, TOPIC);
    const tracked = baseline.replace(CMD, TRACKED_CMD);
    await save(app, headers, tracked);

    const response = await checkin(app, headers, {
      acceptTrackedChanges: true,
      message: 'feat: accept revisions',
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      acceptedChangesCount: number;
      commit: { hash: string };
      deletedPaths: string[];
    };
    expect(body.acceptedChangesCount).toBe(2);
    expect(body.commit.hash).toBe(git(fixture, 'rev-parse HEAD'));

    const committed = disk(fixture, TOPIC);
    expect(committed).toContain(ACCEPTED_CMD);
    expect(committed).not.toContain('<?oxy_insert_start');
    expect(committed).not.toContain('<?oxy_insert_end');
    expect(committed).not.toContain('<?oxy_delete');
    expect(committed).not.toContain('（待补充）');
    // Untouched regions are byte-identical (minimal diff).
    expect(committed.replace(ACCEPTED_CMD, CMD)).toBe(baseline);

    const detail = latestCheckinDetail(fixture);
    expect(detail.acceptedChangesCount).toBe(2);
    expect(detail.paths).toEqual([TOPIC]);

    // Overlay state is gone: the draft was consumed by the commit.
    const state = await app.inject({
      method: 'GET',
      url: '/api/locks',
      headers,
    });
    expect(state.json()).toMatchObject({ locks: [], drafts: [] });

    await app.close();
  }, 30_000);

  it('keeps the draft untouched when the accepted content still fails validation', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const manualId = await bootstrap(app, fixture);
    const headers = scoped(WRITER, manualId);

    await checkout(app, headers, TOPIC);
    const baseline = await getContent(app, headers, TOPIC);
    const headBefore = git(fixture, 'rev-parse HEAD');
    // Accepting revisions cannot fix a duplicated `<cmd>`: the structure gate must still fail.
    const tracked = baseline.replace(CMD, `${TRACKED_CMD}${TRACKED_CMD}`);
    await save(app, headers, tracked);

    const response = await checkin(app, headers, { acceptTrackedChanges: true });
    expect(response.statusCode).toBe(422);
    const body = response.json() as { code: string; issues: { source: string }[] };
    expect(body.code).toBe('checkin_validation_failed');
    expect(body.issues.some((issue) => issue.source === 'structure')).toBe(true);

    // No commit and no draft loss: the PIs are still in the caller's draft and on re-read.
    expect(git(fixture, 'rev-parse HEAD')).toBe(headBefore);
    expect(disk(fixture, TOPIC)).toBe(baseline);
    const reread = await getContent(app, headers, TOPIC);
    expect(reread).toBe(tracked);
    expect(reread).toContain('<?oxy_insert_start');

    const state = await app.inject({
      method: 'GET',
      url: '/api/locks',
      headers,
    });
    const overlay = state.json() as { locks: { filePath: string }[]; drafts: { filePath: string }[] };
    expect(overlay.locks.map((lock) => lock.filePath)).toContain(TOPIC);
    expect(overlay.drafts.map((draft) => draft.filePath)).toContain(TOPIC);

    await app.close();
  }, 30_000);

  it('rejects a non-boolean acceptTrackedChanges value', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const manualId = await bootstrap(app, fixture);
    const headers = scoped(WRITER, manualId);
    const response = await app.inject({
      method: 'POST',
      url: '/api/locks/checkin',
      headers,
      payload: { paths: [TOPIC], message: 'x', acceptTrackedChanges: 'yes' },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });
});
