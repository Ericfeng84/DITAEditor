import { execSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';

const tempDirs: string[] = [];
const apps: Array<ReturnType<typeof createServer>> = [];

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER = { 'x-dita-user-id': 'u-writer-lin' };
const OTHER_WRITER = { 'x-dita-user-id': 'u-writer-chen' };
const VIEWER = { 'x-dita-user-id': 'u-viewer-zhou' };

const SAMPLE_ROOT = path.resolve(__dirname, '../../../samples/demo-dita-project');
const TOPIC = 'topics/guide.dita';
const DRAFT_MARKER = 'DRAFT_ONLY_MARKER_9f2c';

interface ManualLite {
  id: string;
  name: string;
  rootDir: string;
  currentBranch: string;
  isBuiltin: boolean;
  sourceLang: string | null;
}

interface Fixture {
  root: string;
  builtinDir: string;
  importsDir: string;
  externalDir: string;
  dbPath: string;
  worktreesRootDir: string;
  draftAssetsDir: string;
  publishRootDir: string;
  ingestRootDir: string;
}

function mapXml(lang: string, title = 'Product Manual'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<map id="product-manual" xml:lang="${lang}">
  <title>${title}</title>
  <topicref href="${TOPIC}"/>
</map>
`;
}

function topicXml(id: string, title: string, lang: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<topic id="${id}" xml:lang="${lang}">
  <title>${title}</title>
  <body><p>Body of ${title}.</p></body>
</topic>
`;
}

function createFixture(): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-manual-lifecycle-'));
  tempDirs.push(root);
  const builtinDir = path.join(root, 'builtin');
  cpSync(SAMPLE_ROOT, builtinDir, { recursive: true });
  rmSync(path.join(builtinDir, '.git'), { recursive: true, force: true });
  rmSync(path.join(builtinDir, '.gitignore'), { force: true });
  const importsDir = path.join(root, 'manuals');
  mkdirSync(importsDir, { recursive: true });
  return {
    root,
    builtinDir,
    importsDir,
    externalDir: path.join(root, 'external-manual'),
    dbPath: path.join(root, 'manual-lifecycle.sqlite'),
    worktreesRootDir: path.join(root, 'worktrees'),
    draftAssetsDir: path.join(root, 'draft-assets'),
    publishRootDir: path.join(root, 'publish'),
    ingestRootDir: path.join(root, 'ingest'),
  };
}

function createApp(fixture: Fixture) {
  const app = createServer({
    workspaceDir: fixture.builtinDir,
    importsRootDir: fixture.importsDir,
    dbPath: fixture.dbPath,
    worktreesRootDir: fixture.worktreesRootDir,
    draftAssetsRootDir: fixture.draftAssetsDir,
    publishRootDir: fixture.publishRootDir,
    ingestRootDir: fixture.ingestRootDir,
    logger: false,
  });
  apps.push(app);
  return app;
}

function git(cwd: string, args: string): string {
  return execSync(`git ${args}`, { cwd, encoding: 'utf8' }).trim();
}

function scoped(manualId: string, headers: Record<string, string> = ADMIN): Record<string, string> {
  return { ...headers, 'x-dita-manual-id': manualId };
}

async function createManual(
  app: ReturnType<typeof createServer>,
  name: string,
  lang = 'en-US',
  owner: Record<string, string> = WRITER,
): Promise<ManualLite> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/manuals',
    headers: owner,
    payload: {
      mode: 'import',
      name,
      initGit: true,
      sourceLang: lang,
      files: [
        { path: 'product.ditamap', content: mapXml(lang, name) },
        { path: TOPIC, content: topicXml('guide', `${name} Guide`, lang) },
      ],
    },
  });
  expect(response.statusCode).toBe(200);
  return response.json().manual as ManualLite;
}

async function listManuals(
  app: ReturnType<typeof createServer>,
): Promise<Array<{ id: string; name: string; rootDir: string; isBuiltin: boolean }>> {
  const response = await app.inject({
    method: 'GET',
    url: '/api/manuals?includeArchived=1',
    headers: ADMIN,
  });
  expect(response.statusCode).toBe(200);
  return response.json().manuals;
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

describe('Phase 18 manual export and purge', () => {
  it('lets a viewer export a manual created by a writer as a ZIP', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    const manual = await createManual(app, 'Viewer Export Manual');

    const response = await app.inject({
      method: 'GET',
      url: `/api/manuals/${manual.id}/export`,
      headers: VIEWER,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/zip');
    expect(response.headers['content-disposition']).toContain('attachment;');
    expect(response.headers['content-disposition']).toContain('.zip');
    expect(response.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(response.rawPayload.includes(Buffer.from('manifest.json', 'utf8'))).toBe(true);
    expect(response.rawPayload.includes(Buffer.from(`${TOPIC}`, 'utf8'))).toBe(true);
  }, 30_000);

  it('exports every language of a translation family with manifest.json', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    const source = await createManual(app, 'Multi Source', 'en-US');
    const target = await createManual(app, 'Multi Target', 'zh-CN');

    const link = await app.inject({
      method: 'POST',
      url: '/api/translation/links',
      headers: WRITER,
      payload: {
        sourceManualId: source.id,
        sourceLang: 'en-US',
        targetManualId: target.id,
        targetLang: 'zh-CN',
      },
    });
    expect(link.statusCode).toBe(201);

    const response = await app.inject({
      method: 'GET',
      url: `/api/manuals/${source.id}/export`,
      headers: VIEWER,
    });
    expect(response.statusCode).toBe(200);
    const zip = response.rawPayload;
    expect(zip.includes(Buffer.from('manifest.json', 'utf8'))).toBe(true);
    expect(zip.includes(Buffer.from('en-US/', 'utf8'))).toBe(true);
    expect(zip.includes(Buffer.from('zh-CN/', 'utf8'))).toBe(true);
    expect(zip.includes(Buffer.from('"role": "source"', 'utf8'))).toBe(true);
    expect(zip.includes(Buffer.from('"role": "translation"', 'utf8'))).toBe(true);

    // Exporting from the translated edition still anchors the package on the family root.
    const fromTarget = await app.inject({
      method: 'GET',
      url: `/api/manuals/${target.id}/export`,
      headers: VIEWER,
    });
    expect(fromTarget.statusCode).toBe(200);
    expect(fromTarget.rawPayload.includes(Buffer.from('en-US/', 'utf8'))).toBe(true);
  }, 30_000);

  it('never exports another user draft overlay', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    const manual = await createManual(app, 'Baseline Only Manual');

    const checkout = await app.inject({
      method: 'POST',
      url: '/api/locks/checkout',
      headers: scoped(manual.id, OTHER_WRITER),
      payload: { path: TOPIC },
    });
    expect(checkout.statusCode).toBe(200);
    const write = await app.inject({
      method: 'PUT',
      url: '/api/files/content',
      headers: scoped(manual.id, OTHER_WRITER),
      payload: { path: TOPIC, content: topicXml('guide', DRAFT_MARKER, 'en-US') },
    });
    expect(write.statusCode).toBe(200);

    // The draft is visible to its author only …
    const asAuthor = await app.inject({
      method: 'GET',
      url: `/api/files/content?path=${encodeURIComponent(TOPIC)}`,
      headers: scoped(manual.id, OTHER_WRITER),
    });
    expect(asAuthor.json().content).toContain(DRAFT_MARKER);

    // … and never reaches the export package.
    const response = await app.inject({
      method: 'GET',
      url: `/api/manuals/${manual.id}/export`,
      headers: VIEWER,
    });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload.includes(Buffer.from(DRAFT_MARKER, 'utf8'))).toBe(false);
    expect(response.rawPayload.includes(Buffer.from(`${manual.name} Guide`, 'utf8'))).toBe(true);
  }, 30_000);

  it('restricts purge to admins and never purges the builtin manual', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    const manual = await createManual(app, 'Permission Manual');
    const builtin = (await listManuals(app)).find((entry) => entry.isBuiltin);
    expect(builtin).toBeTruthy();

    for (const headers of [WRITER, VIEWER]) {
      const purge = await app.inject({
        method: 'POST',
        url: `/api/manuals/${manual.id}/purge`,
        headers,
        payload: { confirmName: manual.name },
      });
      expect(purge.statusCode).toBe(403);

      const preview = await app.inject({
        method: 'GET',
        url: `/api/manuals/${manual.id}/purge-preview`,
        headers,
      });
      expect(preview.statusCode).toBe(403);
    }

    const builtinPurge = await app.inject({
      method: 'POST',
      url: `/api/manuals/${builtin!.id}/purge`,
      headers: ADMIN,
      payload: { confirmName: builtin!.name },
    });
    expect(builtinPurge.statusCode).toBe(403);

    const builtinPreview = await app.inject({
      method: 'GET',
      url: `/api/manuals/${builtin!.id}/purge-preview`,
      headers: ADMIN,
    });
    expect(builtinPreview.statusCode).toBe(200);
    expect(builtinPreview.json().canPurge).toBe(false);
    expect(builtinPreview.json().blockedReason).toBe('builtin');
    // The manual itself is untouched.
    expect(existsSync(manual.rootDir)).toBe(true);
  }, 30_000);

  it('validates confirmName and requires an explicit opt-in for external folders', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    const manual = await createManual(app, 'Confirm Manual');
    const mismatch = await app.inject({
      method: 'POST',
      url: `/api/manuals/${manual.id}/purge`,
      headers: ADMIN,
      payload: { confirmName: 'not the name' },
    });
    expect(mismatch.statusCode).toBe(400);

    // External Git folder: attach records `.git/ditaeditor-id`, so an explicit opt-in works.
    cpSync(SAMPLE_ROOT, fixture.externalDir, { recursive: true });
    rmSync(path.join(fixture.externalDir, '.git'), { recursive: true, force: true });
    rmSync(path.join(fixture.externalDir, '.gitignore'), { force: true });
    git(fixture.externalDir, 'init -b main');
    git(fixture.externalDir, 'config user.name DITAEditor');
    git(fixture.externalDir, 'config user.email dita-editor@local');
    git(fixture.externalDir, 'add -A');
    git(fixture.externalDir, 'commit --no-gpg-sign -m "chore: external baseline"');

    const attached = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: { mode: 'attach', rootDir: fixture.externalDir },
    });
    expect(attached.statusCode).toBe(200);
    const external = attached.json().manual as ManualLite;

    const preview = await app.inject({
      method: 'GET',
      url: `/api/manuals/${external.id}/purge-preview`,
      headers: ADMIN,
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().externalPath).toBe(true);
    // External path is a consent gate: the dialog shows the opt-in checkbox but can still submit.
    expect(preview.json().canPurge).toBe(true);
    expect(preview.json().blockedReason).toBe('externalPath');

    const refused = await app.inject({
      method: 'POST',
      url: `/api/manuals/${external.id}/purge`,
      headers: ADMIN,
      payload: { confirmName: external.name },
    });
    expect(refused.statusCode).toBe(409);

    const allowed = await app.inject({
      method: 'POST',
      url: `/api/manuals/${external.id}/purge`,
      headers: ADMIN,
      payload: { confirmName: external.name, allowExternalPath: true },
    });
    expect(allowed.statusCode).toBe(200);
    expect(existsSync(fixture.externalDir)).toBe(false);
  }, 30_000);

  it('cascades locks, drafts, assignments, translation links, glossaries and worktrees', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    const source = await createManual(app, 'Cascade Source');
    const target = await createManual(app, 'Cascade Target', 'zh-CN');

    const link = await app.inject({
      method: 'POST',
      url: '/api/translation/links',
      headers: WRITER,
      payload: {
        sourceManualId: source.id,
        sourceLang: 'en-US',
        targetManualId: target.id,
        targetLang: 'zh-CN',
      },
    });
    expect(link.statusCode).toBe(201);

    // Another member's lock + draft must be cleaned up too.
    const checkout = await app.inject({
      method: 'POST',
      url: '/api/locks/checkout',
      headers: scoped(source.id, OTHER_WRITER),
      payload: { path: TOPIC },
    });
    expect(checkout.statusCode).toBe(200);
    const write = await app.inject({
      method: 'PUT',
      url: '/api/files/content',
      headers: scoped(source.id, OTHER_WRITER),
      payload: { path: TOPIC, content: topicXml('guide', 'cascade draft', 'en-US') },
    });
    expect(write.statusCode).toBe(200);

    const assignment = await app.inject({
      method: 'POST',
      url: '/api/assignments',
      headers: scoped(source.id, ADMIN),
      payload: { manualId: source.id, topicPath: TOPIC, assigneeId: 'u-writer-chen' },
    });
    expect(assignment.statusCode).toBe(200);

    const glossary = await app.inject({
      method: 'POST',
      url: '/api/glossaries',
      headers: ADMIN,
      payload: {
        scope: 'manual',
        manualId: source.id,
        name: 'Cascade Glossary',
        sourceLang: 'en-US',
      },
    });
    expect(glossary.statusCode).toBe(201);
    const glossaryId: string = glossary.json().glossary.id;

    // A real branch worktree under the configured worktrees root.
    const branch = await app.inject({
      method: 'POST',
      url: '/api/git/branches',
      headers: scoped(source.id, ADMIN),
      payload: { name: 'feature/cascade' },
    });
    expect(branch.statusCode).toBe(200);
    const switched = await app.inject({
      method: 'POST',
      url: '/api/git/switch-branch',
      headers: scoped(source.id, ADMIN),
      payload: { branch: 'feature/cascade' },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json().workDir).not.toBe(source.rootDir);
    const worktreeDir: string = switched.json().workDir;
    expect(existsSync(worktreeDir)).toBe(true);
    expect(readdirSync(fixture.worktreesRootDir).length).toBeGreaterThan(0);

    const preview = await app.inject({
      method: 'GET',
      url: `/api/manuals/${source.id}/purge-preview`,
      headers: ADMIN,
    });
    expect(preview.statusCode).toBe(200);
    const body = preview.json();
    expect(body.externalPath).toBe(false);
    expect(body.canPurge).toBe(true);
    expect(body.counts.fileLocks).toBeGreaterThanOrEqual(1);
    expect(body.counts.drafts).toBeGreaterThanOrEqual(1);
    expect(body.counts.assignments).toBeGreaterThanOrEqual(1);
    expect(body.counts.translationLinks).toBe(1);
    expect(body.counts.glossaries).toBe(1);
    expect(body.counts.runningPublishJobs).toBe(0);
    expect(body.paths.worktreesRootDir).toBeTruthy();

    const purged = await app.inject({
      method: 'POST',
      url: `/api/manuals/${source.id}/purge`,
      headers: ADMIN,
      payload: { confirmName: source.name },
    });
    expect(purged.statusCode).toBe(200);
    expect(purged.json()).toMatchObject({ removed: source.id, purged: true });
    expect(Array.isArray(purged.json().manuals)).toBe(true);

    expect(existsSync(source.rootDir)).toBe(false);
    expect((await listManuals(app)).some((entry) => entry.id === source.id)).toBe(false);
    // The other language version survives as an isolated manual.
    expect((await listManuals(app)).some((entry) => entry.id === target.id)).toBe(true);

    const family = await app.inject({
      method: 'GET',
      url: `/api/translation/links?manualId=${encodeURIComponent(target.id)}`,
      headers: ADMIN,
    });
    expect(family.statusCode).toBe(200);
    expect(family.json().links).toHaveLength(0);

    const glossaries = await app.inject({
      method: 'GET',
      url: `/api/glossaries?manualId=${encodeURIComponent(source.id)}`,
      headers: ADMIN,
    });
    expect(glossaries.statusCode).toBe(200);
    expect(
      glossaries.json().glossaries.some((entry: { id: string }) => entry.id === glossaryId),
    ).toBe(false);

    // The branch worktree was removed before the root folder was quarantined.
    expect(existsSync(worktreeDir)).toBe(false);
  }, 30_000);

  it('removes the registry entry and allows re-registering the same path', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    const manual = await createManual(app, 'Registry Manual');
    const registryPath = path.join(fixture.importsDir, 'workspaces.json');
    expect(existsSync(registryPath)).toBe(true);
    expect(readFileSync(registryPath, 'utf8')).toContain(manual.rootDir);

    // No running jobs, nothing to cancel.
    const preview = await app.inject({
      method: 'GET',
      url: `/api/manuals/${manual.id}/purge-preview`,
      headers: ADMIN,
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().counts.runningPublishJobs).toBe(0);
    expect(preview.json().counts.ingestJobs).toBe(0);

    const purged = await app.inject({
      method: 'POST',
      url: `/api/manuals/${manual.id}/purge`,
      headers: ADMIN,
      payload: { confirmName: manual.name },
    });
    expect(purged.statusCode).toBe(200);
    expect(existsSync(manual.rootDir)).toBe(false);

    // No hidden tombstone is left behind: the purged path is gone from workspaces.json.
    const registry = existsSync(registryPath) ? readFileSync(registryPath, 'utf8') : '';
    expect(registry).not.toContain(manual.rootDir);

    // Re-registering the exact path works (purge removed the row instead of tombstoning it).
    mkdirSync(manual.rootDir, { recursive: true });
    const reattached = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: { mode: 'attach', rootDir: manual.rootDir },
    });
    expect(reattached.statusCode).toBe(200);
    expect(reattached.json().manual.rootDir).toBe(manual.rootDir);
  }, 30_000);

  it('rejects unsafe data-root ancestors before touching anything', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    // Attaching the fixture root succeeds, but that folder is an ancestor of the imports/data
    // roots, which the purge path guard must reject with 400 (not merely "external").
    const attached = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: { mode: 'attach', rootDir: fixture.root },
    });
    expect(attached.statusCode).toBe(200);
    const ancestor = attached.json().manual as ManualLite;

    const preview = await app.inject({
      method: 'GET',
      url: `/api/manuals/${ancestor.id}/purge-preview`,
      headers: ADMIN,
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().canPurge).toBe(false);
    expect(preview.json().blockedReason).toBe('unsafePath');

    const purged = await app.inject({
      method: 'POST',
      url: `/api/manuals/${ancestor.id}/purge`,
      headers: ADMIN,
      payload: { confirmName: ancestor.name, allowExternalPath: true },
    });
    expect(purged.statusCode).toBe(400);
    expect(existsSync(fixture.root)).toBe(true);
    expect(existsSync(fixture.importsDir)).toBe(true);
  }, 30_000);

  it('returns 409 exportEmpty instead of an empty ZIP when the baseline is gone', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await app.ready();

    const manual = await createManual(app, 'Missing Baseline Manual');
    rmSync(manual.rootDir, { recursive: true, force: true });

    const response = await app.inject({
      method: 'GET',
      url: `/api/manuals/${manual.id}/export`,
      headers: VIEWER,
    });
    expect(response.statusCode).toBe(409);
    expect(typeof response.json().error).toBe('string');
  }, 30_000);
});
