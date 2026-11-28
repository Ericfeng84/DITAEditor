import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import {
  SAMPLE_PROJECT_DIR_NAME,
  defaultWorkspaceDirFor,
  seedSampleWorkspace,
} from '../src/modules/files/workspace-fs.js';

const tempDirs: string[] = [];
const ADMIN = { 'x-dita-user-id': 'u-admin' };
const SAMPLE_ROOT = path.resolve(__dirname, '../../../samples/demo-dita-project');

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** A pristine template: sample content plus the per-install `.git` the app used to create. */
function createTemplate(): string {
  const template = path.join(tempDir('dita-sample-template-'), SAMPLE_PROJECT_DIR_NAME);
  cpSync(SAMPLE_ROOT, template, { recursive: true });
  mkdirSync(path.join(template, '.git'), { recursive: true });
  writeFileSync(path.join(template, '.git', 'ditaeditor-id'), '31e5b1624ad30fc3\n', 'utf8');
  return template;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('bundled sample project is a read-only template', () => {
  it('defaults to a writable copy under the imports root instead of samples/', () => {
    const importsDir = tempDir('dita-sample-imports-');
    expect(defaultWorkspaceDirFor(importsDir)).toBe(path.join(importsDir, SAMPLE_PROJECT_DIR_NAME));
  });

  it('seeds a copy without .git and never overwrites existing edits', () => {
    const template = createTemplate();
    const target = path.join(tempDir('dita-sample-seed-'), 'workspaces', SAMPLE_PROJECT_DIR_NAME);

    expect(seedSampleWorkspace(target, template)).toBe(true);
    expect(existsSync(path.join(target, 'product-manual.ditamap'))).toBe(true);
    expect(existsSync(path.join(target, '.git'))).toBe(false);

    writeFileSync(path.join(target, 'edited.dita'), '<topic/>', 'utf8');
    expect(seedSampleWorkspace(target, template)).toBe(false);
    expect(existsSync(path.join(target, 'edited.dita'))).toBe(true);
    expect(readdirSync(target)).not.toContain('.git');
  });

  it('does not create an empty workspace when the template is missing', () => {
    const target = path.join(tempDir('dita-sample-missing-'), 'workspace');
    expect(seedSampleWorkspace(target, path.join(target, 'no-template'))).toBe(false);
    expect(existsSync(target)).toBe(false);
  });

  it('refuses to register the template as an editable manual', async () => {
    const template = createTemplate();
    const root = tempDir('dita-sample-registry-');
    const importsDir = path.join(root, 'imports');
    const workspaceCopy = path.join(importsDir, SAMPLE_PROJECT_DIR_NAME);
    cpSync(template, workspaceCopy, { recursive: true });
    rmSync(path.join(workspaceCopy, '.git'), { recursive: true, force: true });
    // A legacy registry file recorded the template path itself.
    writeFileSync(
      path.join(importsDir, 'workspaces.json'),
      JSON.stringify({ workspaces: [{ path: template, name: 'DITA 产品文档手册', lastOpenedAt: 1 }] }),
      'utf8',
    );

    const app = createServer({
      workspaceDir: workspaceCopy,
      importsRootDir: importsDir,
      sampleTemplateDir: template,
      dbPath: path.join(root, 'seed.sqlite'),
      worktreesRootDir: path.join(root, 'worktrees'),
      logger: false,
    });
    await app.ready();

    const list = (await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN })).json();
    expect(list.manuals).toHaveLength(1);
    expect(list.manuals[0]).toMatchObject({ isBuiltin: true, rootDir: workspaceCopy });
    expect(list.manuals.map((manual: { rootDir: string }) => manual.rootDir)).not.toContain(template);

    await app.close();
  }, 30_000);

  it('retires the template entry when the writable copy is already registered', async () => {
    const template = createTemplate();
    const root = tempDir('dita-sample-duplicate-');
    const importsDir = path.join(root, 'imports');
    const dbPath = path.join(root, 'duplicate.sqlite');
    const worktreesRootDir = path.join(root, 'worktrees');
    const workspaceCopy = path.join(importsDir, SAMPLE_PROJECT_DIR_NAME);
    cpSync(template, workspaceCopy, { recursive: true });
    rmSync(path.join(workspaceCopy, '.git'), { recursive: true, force: true });

    // `manuals.root_dir` is UNIQUE: a startup that ran before the migration left a copy row
    // behind, while the legacy template row still exists. It must not crash the boot.
    const copyServer = createServer({
      workspaceDir: workspaceCopy,
      importsRootDir: importsDir,
      sampleTemplateDir: template,
      dbPath,
      worktreesRootDir,
      logger: false,
    });
    await copyServer.ready();
    await copyServer.close();

    const templateServer = createServer({
      workspaceDir: template,
      importsRootDir: importsDir,
      dbPath,
      worktreesRootDir,
      logger: false,
    });
    await templateServer.ready();
    await templateServer.close();

    const app = createServer({
      workspaceDir: workspaceCopy,
      importsRootDir: importsDir,
      sampleTemplateDir: template,
      dbPath,
      worktreesRootDir,
      logger: false,
    });
    await app.ready();

    const list = (await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN })).json();
    expect(list.manuals).toHaveLength(1);
    expect(list.manuals[0]).toMatchObject({ isBuiltin: true, rootDir: workspaceCopy });

    await app.close();
  }, 60_000);

  it('re-points a legacy builtin manual from the template to the writable copy', async () => {
    const template = createTemplate();
    const root = tempDir('dita-sample-rehome-');
    const importsDir = path.join(root, 'imports');
    const dbPath = path.join(root, 'rehome.sqlite');
    const worktreesRootDir = path.join(root, 'worktrees');

    // Legacy state: the builtin manual *was* the sample directory inside the checkout.
    const legacy = createServer({
      workspaceDir: template,
      importsRootDir: importsDir,
      dbPath,
      worktreesRootDir,
      logger: false,
    });
    await legacy.ready();
    const legacyList = (await legacy.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN })).json();
    expect(legacyList.manuals).toHaveLength(1);
    const legacyId: string = legacyList.manuals[0].id;
    await legacy.close();

    const workspaceCopy = path.join(importsDir, SAMPLE_PROJECT_DIR_NAME);
    cpSync(template, workspaceCopy, { recursive: true });
    rmSync(path.join(workspaceCopy, '.git'), { recursive: true, force: true });

    const app = createServer({
      workspaceDir: workspaceCopy,
      importsRootDir: importsDir,
      sampleTemplateDir: template,
      dbPath,
      worktreesRootDir,
      logger: false,
    });
    await app.ready();

    const list = (await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN })).json();
    expect(list.manuals).toHaveLength(1);
    expect(list.manuals[0]).toMatchObject({
      id: legacyId,
      isBuiltin: true,
      rootDir: workspaceCopy,
      exists: true,
    });

    await app.close();
  }, 30_000);
});
