import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import { openDatabase } from '../src/db/client.js';
import { manuals, workingDrafts } from '../src/db/schema.js';

const tempDirs: string[] = [];
const apps: Array<ReturnType<typeof createServer>> = [];

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const SAMPLE_ROOT = path.resolve(__dirname, '../../../samples/demo-dita-project');

interface Fixture {
  root: string;
  builtinDir: string;
  importsDir: string;
  dbPath: string;
  ingestDir: string;
  draftAssetsDir: string;
  worktreesDir: string;
  publishDir: string;
}

interface ManualLite {
  id: string;
  name: string;
  rootDir: string;
  isBuiltin: boolean;
  archived: boolean;
}

function createFixture(): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-manual-internal-dirs-'));
  tempDirs.push(root);
  const builtinDir = path.join(root, 'builtin');
  cpSync(SAMPLE_ROOT, builtinDir, { recursive: true });
  rmSync(path.join(builtinDir, '.git'), { recursive: true, force: true });
  rmSync(path.join(builtinDir, '.gitignore'), { force: true });
  const importsDir = path.join(root, 'imports');
  mkdirSync(importsDir, { recursive: true });
  return {
    root,
    builtinDir,
    importsDir,
    dbPath: path.join(root, 'manual-internal-dirs.sqlite'),
    ingestDir: path.join(importsDir, 'ingest'),
    draftAssetsDir: path.join(importsDir, 'draft-assets'),
    worktreesDir: path.join(importsDir, 'git-worktrees'),
    publishDir: path.join(importsDir, 'publish'),
  };
}

function createApp(fixture: Fixture) {
  // No root overrides on purpose: the defaults (`ingest`, `draft-assets`, `git-worktrees`,
  // `publish` under the imports root) are exactly the folders that must stay unregistered.
  const app = createServer({
    workspaceDir: fixture.builtinDir,
    importsRootDir: fixture.importsDir,
    dbPath: fixture.dbPath,
    logger: false,
  });
  apps.push(app);
  return app;
}

/** Creates the internal staging folders and one ordinary manual folder. */
function createInternalDirs(fixture: Fixture): void {
  mkdirSync(path.join(fixture.ingestDir, 'ing-job-x'), { recursive: true });
  writeFileSync(path.join(fixture.ingestDir, 'ing-job-x', 'source.docx'), 'staging');
  // A root-level sentinel survives the ingest queue's own staging cleanup, so it proves the
  // registry retirement never deletes anything on disk.
  writeFileSync(path.join(fixture.ingestDir, 'keep.txt'), 'keep');
  mkdirSync(fixture.draftAssetsDir, { recursive: true });
  mkdirSync(fixture.worktreesDir, { recursive: true });
  mkdirSync(fixture.publishDir, { recursive: true });

  const realManualDir = path.join(fixture.importsDir, 'real-manual');
  mkdirSync(realManualDir, { recursive: true });
  writeFileSync(
    path.join(realManualDir, 'topic.dita'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<topic id="real"><title>Real</title><body><p>Body.</p></body></topic>\n',
  );

  // A manual whose name merely *contains* a reserved word must still be discovered.
  const lookalikeDir = path.join(fixture.importsDir, 'my-ingest');
  mkdirSync(lookalikeDir, { recursive: true });
  writeFileSync(
    path.join(lookalikeDir, 'topic.dita'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<topic id="look"><title>Look</title><body><p>Body.</p></body></topic>\n',
  );
}

function seedManual(
  dbPath: string,
  row: { id: string; name: string; rootDir: string },
): void {
  const handle = openDatabase(dbPath);
  try {
    handle.db
      .insert(manuals)
      .values({
        id: row.id,
        name: row.name,
        description: '',
        rootDir: row.rootDir,
        defaultRootMap: null,
        isBuiltin: 0,
        archived: 0,
        createdBy: 'u-admin',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        lastOpenedAt: 0,
        protectedBranchesJson: '["main"]',
        sourceLang: null,
      })
      .run();
  } finally {
    handle.close();
  }
}

function seedDraft(dbPath: string, manualId: string): void {
  const handle = openDatabase(dbPath);
  try {
    handle.db
      .insert(workingDrafts)
      .values({
        id: `draft-${manualId}`,
        projectId: manualId,
        branch: 'main',
        filePath: 'topics/guide.dita',
        userId: 'u-writer-lin',
        op: 'edit',
        originalPath: null,
        content: '<topic/>',
        assetBlobPath: null,
        baseCommit: null,
        contentHash: null,
        updatedAt: Date.now(),
      })
      .run();
  } finally {
    handle.close();
  }
}

async function listManuals(
  app: ReturnType<typeof createServer>,
  includeArchived = false,
): Promise<ManualLite[]> {
  const response = await app.inject({
    method: 'GET',
    url: includeArchived ? '/api/manuals?includeArchived=1' : '/api/manuals',
    headers: ADMIN,
  });
  expect(response.statusCode).toBe(200);
  return response.json().manuals as ManualLite[];
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

describe('manual registry internal directories', () => {
  it('skips internal data folders during startup discovery', async () => {
    const fixture = createFixture();
    createInternalDirs(fixture);
    const app = createApp(fixture);
    await app.ready();

    for (const includeArchived of [false, true]) {
      const listed = await listManuals(app, includeArchived);
      const names = listed.map((manual) => manual.name);
      expect(names).not.toContain('ingest');
      expect(names).not.toContain('draft-assets');
      expect(names).not.toContain('git-worktrees');
      expect(names).not.toContain('publish');
      const rootDirs = listed.map((manual) => manual.rootDir);
      expect(rootDirs).not.toContain(fixture.ingestDir);
      expect(rootDirs).not.toContain(fixture.draftAssetsDir);
      expect(rootDirs).not.toContain(fixture.worktreesDir);
      expect(rootDirs).not.toContain(fixture.publishDir);

      // Ordinary manuals are still discovered, including one whose name contains "ingest".
      expect(names).toContain('real-manual');
      expect(names).toContain('my-ingest');
      expect(listed.filter((manual) => manual.isBuiltin)).toHaveLength(1);
    }
  });

  it('allocates a suffixed folder instead of scaffolding into a reserved name', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    // The reserved folder does not exist yet — the name alone must be enough to avoid it.
    expect(existsSync(fixture.publishDir)).toBe(false);

    const created = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: { name: 'publish', scaffold: 'starter' },
    });
    expect(created.statusCode).toBe(200);
    const manual = created.json().manual as ManualLite;
    expect(manual.rootDir).not.toBe(fixture.publishDir);
    expect(realpathSync(manual.rootDir)).toBe(
      realpathSync(path.join(fixture.importsDir, 'publish-2')),
    );
    expect(existsSync(fixture.publishDir)).toBe(false);
    expect((await listManuals(app)).some((entry) => entry.id === manual.id)).toBe(true);

    // The suffixed folder is an ordinary manual path, so attaching it stays idempotent.
    const attached = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: { mode: 'attach', rootDir: manual.rootDir },
    });
    expect(attached.statusCode).toBe(200);
    expect(attached.json().manual.id).toBe(manual.id);
  });

  it('retires a legacy row that points at the ingest staging root', async () => {
    const fixture = createFixture();
    createInternalDirs(fixture);
    seedManual(fixture.dbPath, {
      id: 'manual-staging-ingest',
      name: 'ingest',
      rootDir: fixture.ingestDir,
    });

    const app = createApp(fixture);
    await app.ready();

    const listed = await listManuals(app, true);
    expect(listed.some((manual) => manual.id === 'manual-staging-ingest')).toBe(false);
    expect(listed.some((manual) => manual.rootDir === fixture.ingestDir)).toBe(false);
    // Only the record is retired — the staging folder and its data stay on disk.
    expect(existsSync(fixture.ingestDir)).toBe(true);
    expect(existsSync(path.join(fixture.ingestDir, 'keep.txt'))).toBe(true);
  });

  it('archives an internal row that still owns drafts instead of deleting it', async () => {
    const fixture = createFixture();
    createInternalDirs(fixture);
    const manualId = 'manual-git-worktrees';
    seedManual(fixture.dbPath, {
      id: manualId,
      name: 'git-worktrees',
      rootDir: fixture.worktreesDir,
    });
    seedDraft(fixture.dbPath, manualId);

    const app = createApp(fixture);
    await app.ready();

    // Archived rows stay resolvable for their drafts but are hidden from the default list.
    const visible = await listManuals(app);
    expect(visible.some((manual) => manual.id === manualId)).toBe(false);

    const all = await listManuals(app, true);
    const archived = all.find((manual) => manual.id === manualId);
    expect(archived).toBeTruthy();
    expect(archived?.archived).toBe(true);
    expect(existsSync(fixture.worktreesDir)).toBe(true);
  });

  it('rejects attaching an internal data folder as a manual', async () => {
    const fixture = createFixture();
    createInternalDirs(fixture);
    const app = createApp(fixture);
    await app.ready();

    const response = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: { ...ADMIN, 'x-dita-locale': 'en-US' },
      payload: { mode: 'attach', rootDir: fixture.ingestDir },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain('reserved for internal system data');
    expect(response.json().error).toContain(fixture.ingestDir);

    const localized = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: { ...ADMIN, 'x-dita-locale': 'zh-CN' },
      payload: { mode: 'attach', rootDir: fixture.ingestDir },
    });
    expect(localized.statusCode).toBe(400);
    expect(localized.json().error).toContain('系统内部数据目录');
  });
});
