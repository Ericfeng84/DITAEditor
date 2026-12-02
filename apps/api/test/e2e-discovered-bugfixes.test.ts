/**
 * Regression tests for the E2E-discovered bug list (`docs/plans/e2e-discovered-bugs.md`):
 *
 * - BUG-02: `POST /api/manuals` must reject a `files` payload outside `mode: 'import'` instead of
 *   silently returning success without importing anything.
 * - BUG-05: the ingest wizard's `manualName` / `manualDescription` must reach the materializer.
 * - BUG-08: the writable builtin workspace has a valid `HEAD` right after the startup sync, while
 *   the read-only bundled template never gains a `.git`.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IngestOutlinePlan } from '@dita/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import { GitManager } from '../src/modules/git/git-manager.js';
import type { DraftService } from '../src/modules/locks/draft-service.js';
import type { LockService } from '../src/modules/locks/lock-service.js';
import type { ManualRegistryService } from '../src/modules/manuals/manual-registry-service.js';
import { SAMPLE_PROJECT_DIR_NAME } from '../src/modules/files/workspace-fs.js';
import type { IdentityUser } from '../src/modules/identity/identity-service.js';
import {
  materializeNewManual,
  type MaterializerDeps,
} from '../src/modules/ingest/materializer.js';
import type { GeneratedTopicArtifact } from '../src/modules/ingest/agent/types.js';

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const INGEST_USER: IdentityUser = {
  id: 'u-admin',
  displayName: 'Admin',
  role: 'admin',
  email: 'admin@example.com',
  color: '#123456',
  initials: 'AD',
};
const SAMPLE_ROOT = path.resolve(__dirname, '../../../samples/demo-dita-project');

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** A pristine read-only template: the bundled sample without any `.git`. */
function createTemplate(): string {
  const template = path.join(tempDir('dita-bugfix-template-'), SAMPLE_PROJECT_DIR_NAME);
  cpSync(SAMPLE_ROOT, template, { recursive: true });
  rmSync(path.join(template, '.git'), { recursive: true, force: true });
  return template;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------------------------------ */
/* BUG-02                                                                                     */
/* ------------------------------------------------------------------------------------------ */

describe('BUG-02: files are only accepted for import mode', () => {
  function createApp(root: string) {
    const workspaceDir = path.join(root, 'workspace');
    cpSync(SAMPLE_ROOT, workspaceDir, { recursive: true });
    rmSync(path.join(workspaceDir, '.git'), { recursive: true, force: true });
    const importsDir = path.join(root, 'imports');
    const app = createServer({
      workspaceDir,
      importsRootDir: importsDir,
      sampleTemplateDir: path.join(root, 'no-template'),
      dbPath: path.join(root, 'bug02.sqlite'),
      worktreesRootDir: path.join(root, 'worktrees'),
      logger: false,
    });
    return { app, importsDir };
  }

  function importsEntries(importsDir: string): string[] {
    return existsSync(importsDir) ? readdirSync(importsDir).sort() : [];
  }

  it('rejects `files` with the default create mode and writes nothing', async () => {
    const root = tempDir('dita-bug02-create-');
    const { app, importsDir } = createApp(root);
    await app.ready();
    const before = (await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN })).json()
      .manuals as unknown[];
    const importsBefore = importsEntries(importsDir);

    const response = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: {
        mode: 'create',
        name: 'Rejected Manual',
        files: [{ path: 'a.dita', content: '<topic id="a"><title>A</title></topic>' }],
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain('import');
    const after = (await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN })).json()
      .manuals as unknown[];
    expect(after).toHaveLength(before.length);
    expect(importsEntries(importsDir)).toEqual(importsBefore);
    await app.close();
  }, 30_000);

  it('rejects `files` when mode is omitted and when attaching a folder', async () => {
    const root = tempDir('dita-bug02-omitted-');
    const { app } = createApp(root);
    await app.ready();
    const files = [{ path: 'a.dita', content: '<topic id="a"><title>A</title></topic>' }];

    const omitted = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: { name: 'Omitted Mode', files },
    });
    expect(omitted.statusCode).toBe(400);
    expect(omitted.json().error).toContain('import');

    const attachDir = path.join(root, 'attachable');
    mkdirSync(attachDir, { recursive: true });
    const attached = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: { mode: 'attach', rootDir: attachDir, files },
    });
    expect(attached.statusCode).toBe(400);
    expect(attached.json().error).toContain('import');
    await app.close();
  }, 30_000);

  it('still imports files when mode is `import`', async () => {
    const root = tempDir('dita-bug02-import-');
    const { app } = createApp(root);
    await app.ready();

    const imported = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: {
        mode: 'import',
        name: 'Imported Manual',
        files: [{ path: 'a.dita', content: '<topic id="a"><title>A</title></topic>' }],
      },
    });
    expect(imported.statusCode).toBe(200);
    const manual = imported.json().manual as { name: string; rootDir: string };
    expect(manual.name).toBe('Imported Manual');
    expect(existsSync(path.join(manual.rootDir, 'a.dita'))).toBe(true);
    await app.close();
  }, 30_000);
});

/* ------------------------------------------------------------------------------------------ */
/* BUG-05                                                                                     */
/* ------------------------------------------------------------------------------------------ */

describe('BUG-05: materializer consumes manualName / manualDescription', () => {
  interface RegisterCall {
    rootDir: string;
    name?: string;
    description?: string;
  }

  function plan(title: string, summary: string): IngestOutlinePlan {
    return {
      title,
      mapKind: 'map',
      rootMapPath: 'manual.ditamap',
      topicType: 'auto',
      summary,
      createKeysMap: false,
      suggestedKeys: [],
      topics: [],
    };
  }

  function buildDeps(root: string, calls: RegisterCall[]): MaterializerDeps {
    const importsRootDir = path.join(root, 'imports');
    const registry = {
      registerDirectory: async (
        rootDir: string,
        options: { name?: string; description?: string } = {},
      ) => {
        calls.push({ rootDir, name: options.name, description: options.description });
        return {
          id: `manual-${calls.length}`,
          rootDir,
          name: options.name ?? '',
          description: options.description ?? '',
          defaultRootMap: null,
        };
      },
      update: async (id: string) => ({ id }),
    } as unknown as ManualRegistryService;
    return {
      git: new GitManager({ worktreesRootDir: path.join(root, 'worktrees') }),
      registry,
      drafts: {} as unknown as DraftService,
      locks: {} as unknown as LockService,
      importsRootDir,
    };
  }

  const artifacts: GeneratedTopicArtifact[] = [];

  it('uses the wizard name/description for both the folder slug and the registry row', async () => {
    const root = tempDir('dita-bug05-custom-');
    const calls: RegisterCall[] = [];
    const deps = buildDeps(root, calls);

    const result = await materializeNewManual(
      {
        plan: plan('Plan Title', 'Plan summary'),
        artifacts,
        assets: [],
        assetsDir: path.join(root, 'assets'),
        user: INGEST_USER,
        locale: 'en',
        sourceFilename: 'source.md',
        manualName: '  Custom Manual Name  ',
        manualDescription: '  A custom description  ',
      },
      deps,
    );

    expect(calls).toHaveLength(1);
    expect(path.basename(calls[0]!.rootDir)).toBe('Custom-Manual-Name');
    expect(calls[0]!.name).toBe('Custom Manual Name');
    expect(calls[0]!.description).toBe('A custom description');
    expect(existsSync(path.join(deps.importsRootDir, 'Custom-Manual-Name', 'manual.ditamap'))).toBe(
      true,
    );
    expect(result.manualId).toBe('manual-1');
    expect(result.commitHash).toBeTruthy();
  }, 30_000);

  it('falls back to the plan title/summary when the wizard values are absent or blank', async () => {
    const root = tempDir('dita-bug05-fallback-');
    const calls: RegisterCall[] = [];
    const deps = buildDeps(root, calls);

    await materializeNewManual(
      {
        plan: plan('Plan Title', 'Plan summary'),
        artifacts,
        assets: [],
        assetsDir: path.join(root, 'assets'),
        user: INGEST_USER,
        locale: 'en',
        sourceFilename: 'source.md',
        manualName: '   ',
        manualDescription: '   ',
      },
      deps,
    );

    expect(calls).toHaveLength(1);
    expect(path.basename(calls[0]!.rootDir)).toBe('Plan-Title');
    expect(calls[0]!.name).toBe('Plan Title');
    expect(calls[0]!.description).toBe('Plan summary');
  }, 30_000);

  it('falls back to plan.title when no manualName is supplied at all', async () => {
    const root = tempDir('dita-bug05-absent-');
    const calls: RegisterCall[] = [];
    const deps = buildDeps(root, calls);

    await materializeNewManual(
      {
        plan: plan('Plan Title', 'Plan summary'),
        artifacts,
        assets: [],
        assetsDir: path.join(root, 'assets'),
        user: INGEST_USER,
        locale: 'en',
        sourceFilename: 'source.md',
      },
      deps,
    );

    expect(calls[0]!.name).toBe('Plan Title');
    expect(calls[0]!.description).toBe('Plan summary');
  }, 30_000);
});

/* ------------------------------------------------------------------------------------------ */
/* BUG-08                                                                                     */
/* ------------------------------------------------------------------------------------------ */

describe('BUG-08: builtin workspace gets a Git repository during the startup sync', () => {
  it('initializes the writable builtin copy and leaves the template untouched', async () => {
    const template = createTemplate();
    const root = tempDir('dita-bug08-');
    const importsDir = path.join(root, 'imports');
    const workspaceDir = path.join(importsDir, SAMPLE_PROJECT_DIR_NAME);
    const worktreesRootDir = path.join(root, 'worktrees');

    const git = new GitManager({ worktreesRootDir });
    expect(git.isRepository(workspaceDir)).toBe(false);

    const app = createServer({
      workspaceDir,
      importsRootDir: importsDir,
      sampleTemplateDir: template,
      dbPath: path.join(root, 'bug08.sqlite'),
      worktreesRootDir,
      logger: false,
    });
    await app.ready();

    // No checkout happened: the repository must already exist with a valid HEAD commit.
    expect(git.isRepository(workspaceDir)).toBe(true);
    expect(await git.headCommit(workspaceDir)).toBeTruthy();
    expect(git.isRepository(template)).toBe(false);
    expect(existsSync(path.join(template, '.git'))).toBe(false);

    const list = (await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN })).json();
    expect(list.manuals.some((manual: { rootDir: string }) => manual.rootDir === workspaceDir)).toBe(
      true,
    );
    await app.close();
  }, 60_000);

  it('never creates a repository when the configured workspace *is* the template', async () => {
    const template = createTemplate();
    const root = tempDir('dita-bug08-template-workspace-');

    const app = createServer({
      workspaceDir: template,
      importsRootDir: path.join(root, 'imports'),
      sampleTemplateDir: template,
      dbPath: path.join(root, 'bug08-template.sqlite'),
      worktreesRootDir: path.join(root, 'worktrees'),
      logger: false,
    });
    await app.ready();

    expect(existsSync(path.join(template, '.git'))).toBe(false);
    await app.close();
  }, 60_000);
});
