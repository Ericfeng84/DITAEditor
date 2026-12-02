import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import type { TranslationLinkRow } from '../src/db/schema.js';
import { createServer } from '../src/index.js';
import {
  collectFamilyLanguages,
  collectFamilyLinkRows,
} from '../src/modules/translation/link-service.js';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER_A = { 'x-dita-user-id': 'u-writer-lin' };
const WRITER_B = { 'x-dita-user-id': 'u-writer-chen' };
const VIEWER = { 'x-dita-user-id': 'u-viewer-zhou' };

const ROOT_MAP = 'product-manual.ditamap';
const KEYS_MAP = 'keys.ditamap';
const DITAVAL = 'filters/product.ditaval';
const TOPIC_INSTALL = 'topics/install.dita';
const TOPIC_CONFIGURE = 'topics/configure.dita';
const TOPIC_RETIRE = 'topics/retire.dita';
const LOGO = 'images/logo.png';
const SCREENSHOT = 'images/screenshot.png';

// 1×1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function rootMap(lang = 'en-US'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="product-manual" xml:lang="${lang}">
  <title>Product Manual</title>
  <topicref href="${TOPIC_INSTALL}"/>
  <topicref href="${TOPIC_CONFIGURE}"/>
  <topicref href="${TOPIC_RETIRE}"/>
</map>
`;
}

function topic(id: string, title: string, lang = 'en-US'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="${id}" xml:lang="${lang}">
  <title>${title}</title>
  <body><p>Body of ${title}.</p></body>
</topic>
`;
}

function keysMap(lang = 'en-US'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<map id="product-keys" xml:lang="${lang}">
  <title>Product keys</title>
  <keydef keys="product_name" href="${TOPIC_INSTALL}"/>
</map>
`;
}

const DITAVAL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<val>
  <prop att="audience" val="admin" action="include"/>
</val>
`;

interface Fixture {
  root: string;
  projectDir: string;
  importsDir: string;
  draftAssetsDir: string;
  dbPath: string;
  worktreesRootDir: string;
  publishRootDir: string;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-translation-'));
  const projectDir = path.join(root, 'workspace');
  const importsDir = path.join(root, 'manuals');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(importsDir, { recursive: true });
  return {
    root,
    projectDir,
    importsDir,
    draftAssetsDir: path.join(root, 'draft-assets'),
    dbPath: path.join(root, 'translation.sqlite'),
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
    logger: false,
  });
}

type App = ReturnType<typeof createApp>;

function git(cwd: string, args: string): string {
  return execSync(`git ${args}`, { cwd, encoding: 'utf8' }).trim();
}

function porcelain(cwd: string): string {
  return git(cwd, 'status --porcelain');
}

function commitAll(cwd: string, message: string): void {
  git(cwd, 'add -A');
  git(cwd, `commit -m "${message}"`);
}

interface ManualLite {
  id: string;
  name: string;
  rootDir: string;
  sourceLang?: string | null;
  defaultRootMap?: string | null;
}

async function createSourceManual(
  app: App,
  lang = 'en-US',
  options: { includeAssets?: boolean } = {},
): Promise<ManualLite> {
  const includeAssets = options.includeAssets ?? true;
  const response = await app.inject({
    method: 'POST',
    url: '/api/manuals',
    headers: ADMIN,
    payload: {
      mode: 'import',
      name: 'Source Manual',
      initGit: true,
      files: [
        { path: ROOT_MAP, content: rootMap(lang) },
        { path: KEYS_MAP, content: keysMap(lang) },
        { path: DITAVAL, content: DITAVAL_XML },
        { path: TOPIC_INSTALL, content: topic('install', 'Install', lang) },
        { path: TOPIC_CONFIGURE, content: topic('configure', 'Configure', lang) },
        { path: TOPIC_RETIRE, content: topic('retire', 'Retire', lang) },
        ...(includeAssets ? [{ path: LOGO, content: PNG_BASE64, encoding: 'base64' as const }] : []),
      ],
    },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { manual: ManualLite }).manual;
}

async function createBareManual(app: App, name: string, lang: string): Promise<ManualLite> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/manuals',
    headers: ADMIN,
    payload: {
      mode: 'import',
      name,
      initGit: true,
      files: [
        { path: ROOT_MAP, content: rootMap(lang) },
        { path: `topics/${lang}-intro.dita`, content: topic(`${lang}-intro`, `${name} intro`, lang) },
      ],
    },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { manual: ManualLite }).manual;
}

async function createLink(app: App, payload: Record<string, unknown>, headers = WRITER_A) {
  // Phase 21: these fixtures enqueue jobs explicitly; keep automatic incremental jobs out of the
  // way even when the shell exports a real `DEEPSEEK_API_KEY`.
  const extra = (payload['options'] as Record<string, unknown> | undefined) ?? {};
  return await app.inject({
    method: 'POST',
    url: '/api/translation/links',
    headers,
    payload: { ...payload, options: { autoTranslateEnabled: false, ...extra } },
  });
}

async function setDefaultRootMap(app: App, manualId: string, defaultRootMap: string | null) {
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/manuals/${manualId}`,
    headers: ADMIN,
    payload: { defaultRootMap },
  });
  expect(response.statusCode).toBe(200);
}

async function scan(app: App, linkId: string, headers = WRITER_A) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/translation/links/${linkId}/scan`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    summary: { total: number; created: number; updated: number; renames: number; deleted: number };
    files: Array<{
      id: string;
      sourcePath: string;
      targetPath: string;
      fileKind: string;
      status: string;
      renamedFromPath: string | null;
      localizedAssetOverride: boolean;
      needsHumanReview: boolean;
    }>;
  };
}

function byPath(
  files: Array<{ sourcePath: string; status: string }>,
  sourcePath: string,
): { sourcePath: string; status: string } | undefined {
  return files.find((file) => file.sourcePath === sourcePath);
}

function draftPaths(dbPath: string): Array<{ file_path: string; op: string; user_id: string }> {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare('select file_path, op, user_id from working_drafts order by file_path')
      .all() as Array<{ file_path: string; op: string; user_id: string }>;
  } finally {
    db.close();
  }
}

interface FileStateRowLite {
  status: string;
  renamed_from_path: string | null;
  localized_asset_override: number;
  last_source_commit: string | null;
  last_target_commit: string | null;
  last_source_blob_hash: string | null;
  last_source_translatable_hash: string | null;
}

function fileStateRow(dbPath: string, linkId: string, sourcePath: string): FileStateRowLite | undefined {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        'select status, renamed_from_path, localized_asset_override, last_source_commit, last_target_commit, last_source_blob_hash, last_source_translatable_hash from translation_file_states where link_id = ? and source_path = ?',
      )
      .get(linkId, sourcePath) as FileStateRowLite | undefined;
  } finally {
    db.close();
  }
}

async function batchCheckin(
  app: App,
  linkId: string,
  payload: { paths?: string[]; message: string },
  headers = WRITER_A,
) {
  return await app.inject({
    method: 'POST',
    url: `/api/translation/links/${linkId}/batch-checkin`,
    headers,
    payload,
  });
}

interface FamilyLink {
  id: string;
  sourceManualId: string;
  targetManualId: string;
  sourceLang: string;
  targetLang: string;
  targetBranch: string;
  targetManual: ManualLite;
}

async function addLink(app: App, sourceManualId: string, targetLang: string): Promise<FamilyLink> {
  const response = await createLink(app, { sourceManualId, targetLang });
  expect(response.statusCode).toBe(201);
  return (response.json() as { link: FamilyLink }).link;
}

async function familyLinks(app: App, manualId: string, branch?: string): Promise<FamilyLink[]> {
  const query = branch ? `?manualId=${manualId}&branch=${branch}` : `?manualId=${manualId}`;
  const response = await app.inject({
    method: 'GET',
    url: `/api/translation/links${query}`,
    headers: ADMIN,
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { links: FamilyLink[] }).links;
}

function familyIds(links: FamilyLink[]): string[] {
  return links.map((link) => link.id).sort();
}

function manualHeaders(manualId: string, branch = 'main'): Record<string, string> {
  return { ...WRITER_A, 'x-dita-manual-id': manualId, 'x-dita-branch': branch };
}

let cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanup.reverse()) await dispose();
  cleanup = [];
});

function boot() {
  const fixture = makeFixture();
  const app = createApp(fixture);
  cleanup.push(async () => {
    await app.close();
    rmSync(fixture.root, { recursive: true, force: true });
  });
  return { fixture, app };
}

/* -------------------------------------------------------------------------- */
/* Pairing                                                                     */
/* -------------------------------------------------------------------------- */

describe('translation links — pairing two manuals', () => {
  it('creates a paired target manual with images and DITAVAL filters only, and no untranslated XML', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);

    const response = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-cn' });
    expect(response.statusCode).toBe(201);
    const { link } = response.json() as {
      link: {
        id: string;
        sourceLang: string;
        targetLang: string;
        sourceBranch: string;
        targetBranch: string;
        targetManualId: string;
        targetManual: ManualLite;
        counts: { total: number; synced: number; untranslated: number };
      };
    };

    expect(link.sourceLang).toBe('en-US');
    expect(link.targetLang).toBe('zh-CN');
    expect(link.sourceBranch).toBe('main');
    expect(link.targetBranch).toBe('main');
    expect(link.targetManual.name).toBe('Source Manual (zh-CN)');
    expect(link.targetManual.id).not.toBe(source.id);
    expect(link.targetManual.sourceLang).toBe('zh-CN');

    const targetRoot = link.targetManual.rootDir;
    // Module 4: the root map is NOT copied — it must start `untranslated` and be translated.
    expect(existsSync(path.join(targetRoot, ROOT_MAP))).toBe(false);
    expect(existsSync(path.join(targetRoot, LOGO))).toBe(true);
    // Passthrough filters carry no translatable content, so they are seeded with the assets and
    // start `synced` instead of showing up as translation work the reviewer cannot do.
    expect(existsSync(path.join(targetRoot, DITAVAL))).toBe(true);
    // §1.2 default #1: topics and every other XML file are deferred until a reviewed check-in.
    expect(existsSync(path.join(targetRoot, TOPIC_INSTALL))).toBe(false);
    expect(existsSync(path.join(targetRoot, KEYS_MAP))).toBe(false);
    expect(git(targetRoot, 'log --oneline')).toContain('seed zh-CN skeleton');

    // Both shared worktrees stay clean at HEAD (Phase 13 boundary).
    expect(porcelain(source.rootDir)).toBe('');
    expect(porcelain(targetRoot)).toBe('');

    // Source language is inferred from the root map and persisted.
    const manual = await app.inject({ method: 'GET', url: `/api/manuals/${source.id}`, headers: ADMIN });
    expect((manual.json() as { manual: ManualLite }).manual.sourceLang).toBe('en-US');

    // The initial scan already populated file states: the seeded image and DITAVAL start `synced`.
    const files = await app.inject({
      method: 'GET',
      url: `/api/translation/links/${link.id}/files`,
      headers: ADMIN,
    });
    expect(files.statusCode).toBe(200);
    const body = files.json() as {
      files: Array<{ sourcePath: string; status: string; fileKind: string; needsHumanReview: boolean }>;
      counts: { total: number; synced: number; untranslated: number };
    };
    expect(body.files).toHaveLength(7);
    expect(byPath(body.files, ROOT_MAP)?.status).toBe('untranslated');
    expect(byPath(body.files, LOGO)?.status).toBe('synced');
    expect(byPath(body.files, TOPIC_INSTALL)?.status).toBe('untranslated');
    expect(byPath(body.files, DITAVAL)?.status).toBe('synced');
    const keys = body.files.find((file) => file.sourcePath === KEYS_MAP);
    expect(keys?.fileKind).toBe('keydef_map');
    expect(keys?.needsHumanReview).toBe(true);
    expect(body.counts.total).toBe(7);
    expect(body.counts.synced).toBe(2);
    expect(body.counts.untranslated).toBe(5);
    expect(fixture.dbPath).toContain('translation.sqlite');
  });

  it('gives the new language manual the source root map as its default root map', async () => {
    const { app } = boot();
    const source = await createSourceManual(app);
    await setDefaultRootMap(app, source.id, ROOT_MAP);

    const response = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-cn' });
    expect(response.statusCode).toBe(201);
    const { link } = response.json() as { link: { targetManualId: string; targetManual: ManualLite } };

    // The translated root map itself is still deferred (Module 4), but the target manual already
    // points at the same relative path so opening the new edition lands on it after check-in.
    expect(existsSync(path.join(link.targetManual.rootDir, ROOT_MAP))).toBe(false);
    const target = await app.inject({
      method: 'GET',
      url: `/api/manuals/${link.targetManualId}`,
      headers: ADMIN,
    });
    expect((target.json() as { manual: ManualLite }).manual.defaultRootMap).toBe(ROOT_MAP);
  });

  it('adopts the source root map when a legacy target manual checks in its translated map', async () => {
    const { app } = boot();
    const source = await createSourceManual(app);
    await setDefaultRootMap(app, source.id, ROOT_MAP);
    const link = await addLink(app, source.id, 'zh-CN');

    // Simulate a target manual created before pairing recorded the root map path.
    await setDefaultRootMap(app, link.targetManualId, null);

    const headers = manualHeaders(link.targetManualId, link.targetBranch);
    const save = await app.inject({
      method: 'PUT',
      url: '/api/files/content',
      headers,
      payload: {
        path: ROOT_MAP,
        content: rootMap('zh-CN').replace('<title>Product Manual</title>', '<title>产品手册</title>'),
      },
    });
    expect(save.statusCode).toBe(200);
    const checkin = await app.inject({
      method: 'POST',
      url: '/api/locks/checkin',
      headers,
      payload: { paths: [ROOT_MAP], message: 'translation: root map' },
    });
    expect(checkin.statusCode).toBe(200);

    const target = await app.inject({
      method: 'GET',
      url: `/api/manuals/${link.targetManualId}`,
      headers: ADMIN,
    });
    expect((target.json() as { manual: ManualLite }).manual.defaultRootMap).toBe(ROOT_MAP);
  });

  it('keeps a clean Git baseline when the source has no assets and marks the root map untranslated', async () => {
    const { app } = boot();
    const source = await createSourceManual(app, 'en-US', { includeAssets: false });

    const response = await createLink(app, { sourceManualId: source.id, targetLang: 'ja-JP' });
    expect(response.statusCode).toBe(201);
    const { link } = response.json() as {
      link: {
        id: string;
        targetManual: ManualLite;
        counts: { total: number; synced: number; untranslated: number };
      };
    };
    const targetRoot = link.targetManual.rootDir;

    // Even without an explicit source default, the obvious root map path is inherited.
    const targetManual = await app.inject({
      method: 'GET',
      url: `/api/manuals/${link.targetManual.id}`,
      headers: ADMIN,
    });
    expect((targetManual.json() as { manual: ManualLite }).manual.defaultRootMap).toBe(ROOT_MAP);

    // Nothing translatable was seeded: no XML, and the source had no image to copy. The
    // non-translatable `.ditaval` filter is still seeded so it starts `synced`.
    expect(existsSync(path.join(targetRoot, ROOT_MAP))).toBe(false);
    expect(existsSync(path.join(targetRoot, LOGO))).toBe(false);
    expect(existsSync(path.join(targetRoot, DITAVAL))).toBe(true);
    expect(porcelain(targetRoot)).toBe('');

    // `git.init()`'s `.gitignore` commit is a legal baseline: `HEAD` and `main` exist, so no
    // skeleton commit is required for `scanLink()` to work.
    expect(git(targetRoot, 'rev-parse --abbrev-ref HEAD')).toBe('main');
    expect(git(targetRoot, 'rev-parse HEAD').length).toBe(40);
    expect(git(targetRoot, 'log --oneline')).toContain('initialize DITA workspace');

    const files = await app.inject({
      method: 'GET',
      url: `/api/translation/links/${link.id}/files`,
      headers: ADMIN,
    });
    expect(files.statusCode).toBe(200);
    const body = files.json() as {
      files: Array<{ sourcePath: string; status: string }>;
      counts: { total: number; synced: number; untranslated: number };
    };
    expect(body.counts.total).toBe(6);
    expect(body.counts.synced).toBe(1);
    expect(body.counts.untranslated).toBe(5);
    expect(byPath(body.files, ROOT_MAP)?.status).toBe('untranslated');
    expect(byPath(body.files, TOPIC_INSTALL)?.status).toBe('untranslated');
    expect(byPath(body.files, DITAVAL)?.status).toBe('synced');
    expect(link.counts.untranslated).toBe(5);
  });

  it('binds an existing manual and rejects self-links, duplicate languages and cycles', async () => {
    const { app } = boot();
    const source = await createSourceManual(app);
    const legacy = await createBareManual(app, 'Legacy Chinese', 'zh-CN');

    const self = await createLink(app, { sourceManualId: source.id, targetManualId: source.id, targetLang: 'zh-CN' });
    expect(self.statusCode).toBe(400);
    expect((self.json() as { error: string }).error).toContain('自身');

    const bound = await createLink(app, {
      sourceManualId: source.id,
      targetLang: 'zh-CN',
      targetManualId: legacy.id,
    });
    expect(bound.statusCode).toBe(201);
    const boundBody = bound.json() as { link: { id: string; targetManualId: string; sourceLang: string } };
    expect(boundBody.link.targetManualId).toBe(legacy.id);

    const legacyRow = await app.inject({
      method: 'GET',
      url: `/api/manuals/${legacy.id}`,
      headers: ADMIN,
    });
    expect((legacyRow.json() as { manual: ManualLite }).manual.sourceLang).toBe('zh-CN');

    const duplicate = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    expect(duplicate.statusCode).toBe(409);
    expect((duplicate.json() as { error: string }).error).toContain('zh-CN');

    const sameLang = await createLink(app, { sourceManualId: source.id, targetLang: 'en-US' });
    expect(sameLang.statusCode).toBe(400);

    // Phase 16 Q3: the root language is already part of the family, so a back-link into the
    // root is rejected by the family-language guard before `findCyclePath()` can speak. The
    // cycle guard stays in place as defence in depth (covered by `collectFamilyLinkRows` tests).
    const cycle = await createLink(app, {
      sourceManualId: legacy.id,
      targetLang: 'en-US',
      targetManualId: source.id,
    });
    expect(cycle.statusCode).toBe(409);
    expect((cycle.json() as { error: string }).error).toContain('当前语言家族中已存在 en-US');

    const family = await app.inject({
      method: 'GET',
      url: `/api/translation/links?manualId=${legacy.id}`,
      headers: ADMIN,
    });
    const familyBody = family.json() as { links: Array<{ id: string }> };
    expect(familyBody.links.map((link) => link.id)).toEqual([boundBody.link.id]);
  });
});

/* -------------------------------------------------------------------------- */
/* Incremental scan                                                            */
/* -------------------------------------------------------------------------- */

describe('translation links — incremental scan', () => {
  it('classifies untranslated, synced, outdated, metadata-only, renamed and deleted files', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    expect(created.statusCode).toBe(201);
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    // Keep the fixture referenced so the temp dir lifetime is explicit in this test.
    expect(existsSync(fixture.dbPath)).toBe(true);

    // Seed a translated topic and root map into the target baseline so the pair starts `synced`.
    writeFileSync(
      path.join(link.targetManual.rootDir, TOPIC_INSTALL),
      topic('install', '安装', 'zh-CN'),
      'utf8',
    );
    writeFileSync(
      path.join(link.targetManual.rootDir, ROOT_MAP),
      rootMap('zh-CN').replace('<title>Product Manual</title>', '<title>产品手册</title>'),
      'utf8',
    );
    commitAll(link.targetManual.rootDir, 'translation: first pass on install');
    const seeded = await scan(app, link.id);
    expect(byPath(seeded.files, TOPIC_INSTALL)?.status).toBe('synced');
    expect(byPath(seeded.files, ROOT_MAP)?.status).toBe('synced');

    // A content change to one topic => `outdated`.
    writeFileSync(
      path.join(source.rootDir, TOPIC_INSTALL),
      topic('install', 'Install the product'),
      'utf8',
    );
    commitAll(source.rootDir, 'docs: edit install topic');
    const afterEdit = await scan(app, link.id);
    expect(byPath(afterEdit.files, TOPIC_INSTALL)?.status).toBe('outdated');
    expect(byPath(afterEdit.files, ROOT_MAP)?.status).toBe('synced');
    expect(afterEdit.summary.renames).toBe(0);

    // A comment-only change keeps the translatable fingerprint => `outdated_metadata_only`.
    const mapPath = path.join(source.rootDir, ROOT_MAP);
    writeFileSync(
      mapPath,
      rootMap().replace('  <topicref href="topics/install.dita"/>', `  <!-- reviewer note -->\n  <topicref href="topics/install.dita"/>`),
      'utf8',
    );
    commitAll(source.rootDir, 'docs: comment only');
    const afterComment = await scan(app, link.id);
    expect(byPath(afterComment.files, ROOT_MAP)?.status).toBe('outdated_metadata_only');

    // A manual verification can accept the metadata-only change.
    const markSynced = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/mark-synced`,
      headers: WRITER_A,
      payload: { paths: [ROOT_MAP] },
    });
    expect(markSynced.statusCode).toBe(200);
    const markBody = markSynced.json() as { marked: string[]; skippedUnknown: string[] };
    expect(markBody.marked).toContain(ROOT_MAP);
    const afterMark = await scan(app, link.id);
    expect(byPath(afterMark.files, ROOT_MAP)?.status).toBe('synced');

    // `git diff -M` rename detection keeps the row and flags `source_renamed`.
    git(source.rootDir, `mv ${TOPIC_CONFIGURE} topics/configure-v2.dita`);
    commitAll(source.rootDir, 'docs: rename configure topic');
    const afterRename = await scan(app, link.id);
    const renamed = byPath(afterRename.files, 'topics/configure-v2.dita') as
      | { status: string; renamedFromPath: string | null }
      | undefined;
    expect(renamed?.status).toBe('source_renamed');
    expect(renamed?.renamedFromPath).toBe(TOPIC_CONFIGURE);
    expect(byPath(afterRename.files, TOPIC_CONFIGURE)).toBeUndefined();
    expect(afterRename.summary.renames).toBe(1);

    // A deleted source file becomes `source_deleted` and is excluded from progress.
    git(source.rootDir, `rm -q ${TOPIC_RETIRE}`);
    commitAll(source.rootDir, 'docs: drop retire topic');
    const afterDelete = await scan(app, link.id);
    expect(byPath(afterDelete.files, TOPIC_RETIRE)?.status).toBe('source_deleted');
    expect(afterDelete.summary.deleted).toBe(1);

    // Viewer cannot trigger a scan (it mutates SQLite).
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/scan`,
      headers: VIEWER,
    });
    expect(forbidden.statusCode).toBe(403);

    // The shared source worktree stays clean: scanning never writes files.
    expect(porcelain(source.rootDir)).toBe('');
    expect(porcelain(link.targetManual.rootDir)).toBe('');
  });
});

/* -------------------------------------------------------------------------- */
/* Asset sync                                                                  */
/* -------------------------------------------------------------------------- */

describe('translation links — asset sync', () => {
  it('writes assets into the target draft overlay only and preserves localized overrides', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    expect(created.statusCode).toBe(201);
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;

    // A brand-new source image starts `untranslated`.
    writeFileSync(path.join(source.rootDir, SCREENSHOT), Buffer.from(PNG_BASE64, 'base64'));
    commitAll(source.rootDir, 'docs: add screenshot');
    const scanned = await scan(app, link.id);
    expect(byPath(scanned.files, SCREENSHOT)?.status).toBe('untranslated');

    const synced = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-assets`,
      headers: WRITER_A,
      payload: { paths: [SCREENSHOT] },
    });
    expect(synced.statusCode).toBe(200);
    expect((synced.json() as { synced: string[] }).synced).toEqual([SCREENSHOT]);

    // Phase 13: the binary lands in `working_drafts`, never in the shared workDir.
    expect(existsSync(path.join(targetRoot, SCREENSHOT))).toBe(false);
    expect(porcelain(targetRoot)).toBe('');
    const drafts = draftPaths(fixture.dbPath);
    expect(drafts.map((draft) => [draft.file_path, draft.op])).toEqual([[SCREENSHOT, 'create']]);
    expect(drafts[0]?.user_id).toBe('u-writer-lin');

    // Another user never steals the lock.
    const stolen = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-assets`,
      headers: WRITER_B,
      payload: { paths: [SCREENSHOT] },
    });
    expect(stolen.statusCode).toBe(200);
    const stolenBody = stolen.json() as {
      synced: string[];
      skippedLocked: Array<{ path: string; userId: string | null }>;
    };
    expect(stolenBody.synced).toEqual([]);
    expect(stolenBody.skippedLocked.map((entry) => entry.path)).toEqual([SCREENSHOT]);
    expect(stolenBody.skippedLocked[0]?.userId).toBe('u-writer-lin');

    // A translator-localised screenshot is preserved on the next scan.
    writeFileSync(path.join(targetRoot, LOGO), Buffer.from('localized-logo-bytes', 'utf8'));
    commitAll(targetRoot, 'translation: localize logo');
    const afterOverride = await scan(app, link.id);
    const logo = afterOverride.files.find((file) => file.sourcePath === LOGO);
    expect(logo?.localizedAssetOverride).toBe(true);

    const skipped = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-assets`,
      headers: WRITER_A,
      payload: {},
    });
    expect(skipped.statusCode).toBe(200);
    const skippedBody = skipped.json() as { synced: string[]; skippedOverride: string[] };
    expect(skippedBody.skippedOverride).toEqual([LOGO]);
    expect(skippedBody.synced).toEqual([SCREENSHOT]);

    // `force: true` is the explicit opt-in that overwrites the localised asset.
    const forced = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-assets`,
      headers: WRITER_A,
      payload: { paths: [LOGO], force: true },
    });
    expect(forced.statusCode).toBe(200);
    expect((forced.json() as { synced: string[] }).synced).toEqual([LOGO]);

    // Nothing leaked into either shared worktree.
    expect(porcelain(targetRoot)).toBe('');
    expect(porcelain(source.rootDir)).toBe('');
  });
});

/* -------------------------------------------------------------------------- */
/* Phase 16 — closed loop: draft_ready → batch check-in → synced               */
/* -------------------------------------------------------------------------- */

describe('translation links — Phase 16 closed loop', () => {
  it('drives an asset from untranslated → draft_ready → synced and lets force reset a localised override', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    expect(created.statusCode).toBe(201);
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;

    writeFileSync(path.join(source.rootDir, SCREENSHOT), Buffer.from(PNG_BASE64, 'base64'));
    commitAll(source.rootDir, 'docs: add screenshot');
    const initial = await scan(app, link.id);
    expect(byPath(initial.files, SCREENSHOT)?.status).toBe('untranslated');

    const synced = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-assets`,
      headers: WRITER_A,
      payload: { paths: [SCREENSHOT] },
    });
    expect(synced.statusCode).toBe(200);
    expect((synced.json() as { synced: string[] }).synced).toEqual([SCREENSHOT]);
    expect(fileStateRow(fixture.dbPath, link.id, SCREENSHOT)?.status).toBe('draft_ready');

    // Rescanning must not clobber the synced asset back to `untranslated`.
    const rescanned = await scan(app, link.id);
    expect(byPath(rescanned.files, SCREENSHOT)?.status).toBe('draft_ready');
    expect(porcelain(targetRoot)).toBe('');

    const checkin = await batchCheckin(app, link.id, {
      paths: [SCREENSHOT],
      message: 'translation: sync screenshot',
    });
    expect(checkin.statusCode).toBe(200);
    const committed = checkin.json() as { checkedInPaths: string[]; syncedFiles: string[] };
    expect(committed.checkedInPaths).toEqual([SCREENSHOT]);
    expect(committed.syncedFiles).toContain(SCREENSHOT);
    expect(existsSync(path.join(targetRoot, SCREENSHOT))).toBe(true);
    expect(porcelain(targetRoot)).toBe('');
    expect(draftPaths(fixture.dbPath)).toEqual([]);
    const afterCheckin = await scan(app, link.id);
    expect(byPath(afterCheckin.files, SCREENSHOT)?.status).toBe('synced');

    // A translator-localised logo — `force: true` is the only way to overwrite and reset the flag.
    writeFileSync(path.join(targetRoot, LOGO), Buffer.from('localized-logo-bytes', 'utf8'));
    commitAll(targetRoot, 'translation: localize logo');
    await scan(app, link.id);
    expect(fileStateRow(fixture.dbPath, link.id, LOGO)?.localized_asset_override).toBe(1);

    const forced = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-assets`,
      headers: WRITER_A,
      payload: { paths: [LOGO], force: true },
    });
    expect(forced.statusCode).toBe(200);
    expect((forced.json() as { synced: string[] }).synced).toEqual([LOGO]);
    expect(fileStateRow(fixture.dbPath, link.id, LOGO)).toMatchObject({
      status: 'draft_ready',
      localized_asset_override: 0,
    });
    expect(porcelain(targetRoot)).toBe('');
    expect(porcelain(source.rootDir)).toBe('');
  });

  it('syncs a modified DITAVAL passthrough file, honours foreign locks and checks it in', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;

    // Q1: the pairing already seeded the filter, so it starts `synced`. Editing it upstream is what
    // makes it real work for the passthrough sync (and keeps the foreign-lock path exercised).
    expect(byPath((await scan(app, link.id)).files, DITAVAL)?.status).toBe('synced');
    const updated = `${DITAVAL_XML.trimEnd().replace('</val>', '')}  <prop att="audience" val="reviewer" action="exclude"/>\n</val>\n`;
    writeFileSync(path.join(source.rootDir, DITAVAL), updated, 'utf8');
    commitAll(source.rootDir, 'docs: add reviewer audience filter');
    const outdated = await scan(app, link.id);
    expect(byPath(outdated.files, DITAVAL)?.status).toBe('outdated');

    const synced = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-passthrough`,
      headers: WRITER_A,
      payload: {},
    });
    expect(synced.statusCode).toBe(200);
    expect((synced.json() as { synced: string[] }).synced).toEqual([DITAVAL]);
    expect(fileStateRow(fixture.dbPath, link.id, DITAVAL)?.status).toBe('draft_ready');
    expect(draftPaths(fixture.dbPath)).toEqual([
      { file_path: DITAVAL, op: 'edit', user_id: 'u-writer-lin' },
    ]);
    expect(porcelain(targetRoot)).toBe('');

    // A second writer never steals the lock.
    const stolen = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-passthrough`,
      headers: WRITER_B,
      payload: { paths: [DITAVAL] },
    });
    expect(stolen.statusCode).toBe(200);
    const stolenBody = stolen.json() as {
      synced: string[];
      skippedLocked: Array<{ path: string; userId: string | null }>;
    };
    expect(stolenBody.synced).toEqual([]);
    expect(stolenBody.skippedLocked).toEqual([
      { path: DITAVAL, userId: 'u-writer-lin', userName: expect.any(String), lockedAt: expect.any(String) },
    ]);

    // A translatable topic is not a passthrough candidate.
    const notPassthrough = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-passthrough`,
      headers: WRITER_A,
      payload: { paths: [TOPIC_INSTALL] },
    });
    expect(notPassthrough.statusCode).toBe(400);
    expect((notPassthrough.json() as { error: string }).error).toContain('DITAVAL');

    const viewer = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/sync-passthrough`,
      headers: VIEWER,
      payload: {},
    });
    expect(viewer.statusCode).toBe(403);

    const rescanned = await scan(app, link.id);
    expect(byPath(rescanned.files, DITAVAL)?.status).toBe('draft_ready');

    const checkin = await batchCheckin(app, link.id, {
      paths: [DITAVAL],
      message: 'translation: sync ditaval filter',
    });
    expect(checkin.statusCode).toBe(200);
    const committed = checkin.json() as { checkedInPaths: string[]; syncedFiles: string[] };
    expect(committed.checkedInPaths).toEqual([DITAVAL]);
    expect(committed.syncedFiles).toContain(DITAVAL);
    expect(existsSync(path.join(targetRoot, DITAVAL))).toBe(true);
    expect(porcelain(targetRoot)).toBe('');
    const finalScan = await scan(app, link.id);
    expect(byPath(finalScan.files, DITAVAL)?.status).toBe('synced');
    // Bug 4: a non-AI (passthrough) check-in must advance all three source watermarks together,
    // otherwise the next edit is compared against a hash from a different revision.
    const committedState = fileStateRow(fixture.dbPath, link.id, DITAVAL);
    expect(committedState?.last_source_commit).toBe(git(source.rootDir, 'rev-parse HEAD'));
    expect(committedState?.last_source_blob_hash).toBe(
      git(source.rootDir, `hash-object ${DITAVAL}`),
    );

    // An unrelated source commit must not turn the synced filter back into work.
    writeFileSync(path.join(source.rootDir, 'topics/extra.dita'), topic('extra', 'Extra'), 'utf8');
    commitAll(source.rootDir, 'docs: add extra topic');
    const unrelated = await scan(app, link.id);
    expect(byPath(unrelated.files, DITAVAL)?.status).toBe('synced');
  }, 60_000);

  it('resolves deleted sources with stage_delete and keep_target', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as {
      link: { id: string; targetBranch: string; targetManual: ManualLite };
    }).link;
    const targetRoot = link.targetManual.rootDir;

    // Both target files exist and are in sync before the sources disappear.
    for (const [file, title] of [
      [TOPIC_CONFIGURE, '配置'],
      [TOPIC_RETIRE, '淘汰'],
    ] as const) {
      mkdirSync(path.dirname(path.join(targetRoot, file)), { recursive: true });
      writeFileSync(path.join(targetRoot, file), topic(file.split('/').pop()!.replace('.dita', ''), title, 'zh-CN'), 'utf8');
    }
    commitAll(targetRoot, 'translation: first pass on configure and retire');
    const syncedScan = await scan(app, link.id);
    expect(byPath(syncedScan.files, TOPIC_CONFIGURE)?.status).toBe('synced');
    expect(byPath(syncedScan.files, TOPIC_RETIRE)?.status).toBe('synced');

    git(source.rootDir, `rm -q ${TOPIC_CONFIGURE} ${TOPIC_RETIRE}`);
    commitAll(source.rootDir, 'docs: drop configure and retire topics');
    const deletedScan = await scan(app, link.id);
    expect(byPath(deletedScan.files, TOPIC_CONFIGURE)?.status).toBe('source_deleted');
    expect(byPath(deletedScan.files, TOPIC_RETIRE)?.status).toBe('source_deleted');

    // Nothing to resolve → 400 instead of a silent no-op.
    const empty = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/resolve-deleted`,
      headers: WRITER_A,
      payload: { paths: [TOPIC_INSTALL], action: 'keep_target' },
    });
    expect(empty.statusCode).toBe(400);

    const viewer = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/resolve-deleted`,
      headers: VIEWER,
      payload: { paths: [TOPIC_CONFIGURE], action: 'keep_target' },
    });
    expect(viewer.statusCode).toBe(403);

    // Another writer already checked the translated file out: never steal that lock.
    const foreignLock = await app.inject({
      method: 'POST',
      url: '/api/locks/checkout',
      headers: {
        ...WRITER_B,
        'x-dita-manual-id': link.targetManual.id,
        'x-dita-branch': link.targetBranch,
      },
      payload: { path: TOPIC_CONFIGURE },
    });
    expect(foreignLock.statusCode).toBe(200);

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/resolve-deleted`,
      headers: WRITER_A,
      payload: { paths: [TOPIC_CONFIGURE, 'topics/ghost.dita'], action: 'stage_delete' },
    });
    expect(blocked.statusCode).toBe(200);
    const blockedBody = blocked.json() as {
      staged: string[];
      dismissed: string[];
      skippedLocked: Array<{ path: string; userId: string | null }>;
      skippedUnknown: string[];
    };
    expect(blockedBody.staged).toEqual([]);
    expect(blockedBody.dismissed).toEqual([]);
    expect(blockedBody.skippedLocked.map((entry) => [entry.path, entry.userId])).toEqual([
      [TOPIC_CONFIGURE, 'u-writer-chen'],
    ]);
    expect(blockedBody.skippedUnknown).toEqual(['topics/ghost.dita']);
    expect(fileStateRow(fixture.dbPath, link.id, TOPIC_CONFIGURE)?.status).toBe('source_deleted');

    // stage_delete: the translated file is marked deleted in the lock owner's overlay only.
    const staged = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/resolve-deleted`,
      headers: WRITER_B,
      payload: { paths: [TOPIC_CONFIGURE], action: 'stage_delete' },
    });
    expect(staged.statusCode).toBe(200);
    const stagedBody = staged.json() as { staged: string[]; dismissed: string[] };
    expect(stagedBody.staged).toEqual([TOPIC_CONFIGURE]);
    expect(stagedBody.dismissed).toEqual([]);
    expect(fileStateRow(fixture.dbPath, link.id, TOPIC_CONFIGURE)?.status).toBe('draft_ready');
    expect(existsSync(path.join(targetRoot, TOPIC_CONFIGURE))).toBe(true);
    expect(porcelain(targetRoot)).toBe('');
    expect(draftPaths(fixture.dbPath)).toEqual([
      { file_path: TOPIC_CONFIGURE, op: 'delete', user_id: 'u-writer-chen' },
    ]);

    // The staged delete survives a rescan.
    const rescanned = await scan(app, link.id);
    expect(byPath(rescanned.files, TOPIC_CONFIGURE)?.status).toBe('draft_ready');

    // keep_target: the tracking row disappears, the translated file stays.
    const kept = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/resolve-deleted`,
      headers: WRITER_A,
      payload: { paths: [TOPIC_RETIRE], action: 'keep_target' },
    });
    expect(kept.statusCode).toBe(200);
    expect((kept.json() as { dismissed: string[] }).dismissed).toEqual([TOPIC_RETIRE]);
    expect(fileStateRow(fixture.dbPath, link.id, TOPIC_RETIRE)).toBeUndefined();
    expect(existsSync(path.join(targetRoot, TOPIC_RETIRE))).toBe(true);
    expect(porcelain(targetRoot)).toBe('');

    // Check-in removes the staged file from the target Git HEAD and drops its row.
    const checkin = await batchCheckin(
      app,
      link.id,
      { paths: [TOPIC_CONFIGURE], message: 'translation: drop configure topic' },
      WRITER_B,
    );
    expect(checkin.statusCode).toBe(200);
    const committed = checkin.json() as { checkedInPaths: string[]; syncedFiles: string[] };
    expect(committed.checkedInPaths).toEqual([TOPIC_CONFIGURE]);
    expect(committed.syncedFiles).toContain(TOPIC_CONFIGURE);
    expect(existsSync(path.join(targetRoot, TOPIC_CONFIGURE))).toBe(false);
    expect(porcelain(targetRoot)).toBe('');
    expect(fileStateRow(fixture.dbPath, link.id, TOPIC_CONFIGURE)).toBeUndefined();
    const finalFiles = await app.inject({
      method: 'GET',
      url: `/api/translation/links/${link.id}/files`,
      headers: ADMIN,
    });
    const finalBody = finalFiles.json() as { files: Array<{ sourcePath: string }> };
    expect(finalBody.files.map((file) => file.sourcePath)).not.toContain(TOPIC_CONFIGURE);
    expect(porcelain(source.rootDir)).toBe('');
  }, 60_000);

  it('markSynced rejects a missing target file and clears renamedFromPath once it exists', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;
    const renamedPath = 'topics/configure-v2.dita';

    git(source.rootDir, `mv ${TOPIC_CONFIGURE} ${renamedPath}`);
    commitAll(source.rootDir, 'docs: rename configure topic');
    const afterRename = await scan(app, link.id);
    expect(byPath(afterRename.files, renamedPath)?.status).toBe('source_renamed');
    expect(fileStateRow(fixture.dbPath, link.id, renamedPath)?.renamed_from_path).toBe(TOPIC_CONFIGURE);

    // No target file exists at the new path yet, so "mark synced" would be a lie that the next
    // scan flips straight back to `untranslated`.
    const missing = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/mark-synced`,
      headers: WRITER_A,
      payload: { paths: [renamedPath] },
    });
    expect(missing.statusCode).toBe(400);
    expect(errorMessage(missing)).toContain('目标译文');
    expect(fileStateRow(fixture.dbPath, link.id, renamedPath)).toMatchObject({
      status: 'source_renamed',
      renamed_from_path: TOPIC_CONFIGURE,
    });

    const untranslated = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/mark-synced`,
      headers: WRITER_A,
      payload: { paths: [TOPIC_INSTALL] },
    });
    expect(untranslated.statusCode).toBe(400);

    mkdirSync(path.dirname(path.join(targetRoot, renamedPath)), { recursive: true });
    writeFileSync(path.join(targetRoot, renamedPath), topic('configure', '配置', 'zh-CN'), 'utf8');
    commitAll(targetRoot, 'translation: configure topic under the new path');

    const marked = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/mark-synced`,
      headers: WRITER_A,
      payload: { paths: [renamedPath] },
    });
    expect(marked.statusCode).toBe(200);
    expect(marked.json() as { marked: string[] }).toEqual({
      marked: [renamedPath],
      skippedUnknown: [],
      skippedMissingTarget: [],
    });
    expect(fileStateRow(fixture.dbPath, link.id, renamedPath)).toMatchObject({
      status: 'synced',
      renamed_from_path: null,
    });
    expect(byPath((await scan(app, link.id)).files, renamedPath)?.status).toBe('synced');
    expect(porcelain(targetRoot)).toBe('');
  }, 60_000);

  it('marks an outdated DITAVAL synced and keeps it synced across unrelated source commits', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;

    // Q1: the filter is seeded into the target skeleton, so it starts `synced`.
    expect(byPath((await scan(app, link.id)).files, DITAVAL)?.status).toBe('synced');

    writeFileSync(
      path.join(source.rootDir, DITAVAL),
      `${DITAVAL_XML.trimEnd().replace('</val>', '')}
  <prop att="audience" val="reviewer" action="exclude"/>
</val>`,
      'utf8',
    );
    commitAll(source.rootDir, 'docs: exclude reviewer audience');
    expect(byPath((await scan(app, link.id)).files, DITAVAL)?.status).toBe('outdated');

    const marked = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/mark-synced`,
      headers: WRITER_A,
      payload: { paths: [DITAVAL] },
    });
    expect(marked.statusCode).toBe(200);
    expect(fileStateRow(fixture.dbPath, link.id, DITAVAL)?.status).toBe('synced');
    expect(porcelain(targetRoot)).toBe('');

    writeFileSync(path.join(source.rootDir, 'topics/extra.dita'), topic('extra', 'Extra'), 'utf8');
    commitAll(source.rootDir, 'docs: add extra topic');
    expect(byPath((await scan(app, link.id)).files, DITAVAL)?.status).toBe('synced');
  }, 60_000);

  it('never rebinds a resolved rename on later unrelated source commits', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;
    const renamedPath = 'topics/configure-v2.dita';

    mkdirSync(path.dirname(path.join(targetRoot, TOPIC_CONFIGURE)), { recursive: true });
    writeFileSync(path.join(targetRoot, TOPIC_CONFIGURE), topic('configure', '配置', 'zh-CN'), 'utf8');
    commitAll(targetRoot, 'translation: configure topic');
    expect(byPath((await scan(app, link.id)).files, TOPIC_CONFIGURE)?.status).toBe('synced');

    git(source.rootDir, `mv ${TOPIC_CONFIGURE} ${renamedPath}`);
    commitAll(source.rootDir, 'docs: rename configure topic');
    expect(byPath((await scan(app, link.id)).files, renamedPath)?.status).toBe('source_renamed');

    // Resolve it the ordinary way (create the target at the new path) so the row becomes `synced`.
    mkdirSync(path.dirname(path.join(targetRoot, renamedPath)), { recursive: true });
    writeFileSync(path.join(targetRoot, renamedPath), topic('configure', '配置', 'zh-CN'), 'utf8');
    commitAll(targetRoot, 'translation: configure topic under the new path');
    expect(byPath((await scan(app, link.id)).files, renamedPath)?.status).toBe('synced');

    // Another translation is checked in, so most rows now sit at an *older* `lastSourceCommit`
    // (and the untouched ones have none at all). The old mode-of-`lastSourceCommit` diff base
    // replayed the rename here and flipped the resolved file back to `source_renamed`.
    mkdirSync(path.dirname(path.join(targetRoot, TOPIC_INSTALL)), { recursive: true });
    writeFileSync(path.join(targetRoot, TOPIC_INSTALL), topic('install', '安装', 'zh-CN'), 'utf8');
    commitAll(targetRoot, 'translation: install topic');
    expect(byPath((await scan(app, link.id)).files, TOPIC_INSTALL)?.status).toBe('synced');

    writeFileSync(path.join(source.rootDir, TOPIC_RETIRE), topic('retire', 'Retire revised'), 'utf8');
    commitAll(source.rootDir, 'docs: revise retire topic');
    const afterUnrelated = await scan(app, link.id);
    expect(byPath(afterUnrelated.files, renamedPath)?.status).toBe('synced');
    expect(fileStateRow(fixture.dbPath, link.id, renamedPath)?.renamed_from_path).toBeNull();
  }, 60_000);

  it('keeps an unresolved source rename across unrelated source commits', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as { link: { id: string } }).link;
    const renamedPath = 'topics/configure-v2.dita';

    git(source.rootDir, `mv ${TOPIC_CONFIGURE} ${renamedPath}`);
    commitAll(source.rootDir, 'docs: rename configure topic');
    expect(byPath((await scan(app, link.id)).files, renamedPath)?.status).toBe('source_renamed');

    writeFileSync(path.join(source.rootDir, 'topics/extra.dita'), topic('extra', 'Extra'), 'utf8');
    commitAll(source.rootDir, 'docs: add extra topic');
    const second = await scan(app, link.id);
    expect(byPath(second.files, renamedPath)?.status).toBe('source_renamed');
    expect(fileStateRow(fixture.dbPath, link.id, renamedPath)?.renamed_from_path).toBe(TOPIC_CONFIGURE);

    writeFileSync(path.join(source.rootDir, 'topics/extra-2.dita'), topic('extra-2', 'Extra two'), 'utf8');
    commitAll(source.rootDir, 'docs: add another topic');
    const third = await scan(app, link.id);
    expect(byPath(third.files, renamedPath)?.status).toBe('source_renamed');
    expect(fileStateRow(fixture.dbPath, link.id, renamedPath)?.renamed_from_path).toBe(TOPIC_CONFIGURE);
  }, 60_000);

  it('resolve-renamed migrates a renamed topic and asset in the overlay and checks the rename in atomically', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;
    const renamedTopic = 'topics/configure-v2.dita';
    const renamedAsset = 'images/brand-logo.png';

    mkdirSync(path.dirname(path.join(targetRoot, TOPIC_CONFIGURE)), { recursive: true });
    writeFileSync(path.join(targetRoot, TOPIC_CONFIGURE), topic('configure', '配置', 'zh-CN'), 'utf8');
    commitAll(targetRoot, 'translation: configure topic');
    expect(byPath((await scan(app, link.id)).files, TOPIC_CONFIGURE)?.status).toBe('synced');

    git(source.rootDir, `mv ${TOPIC_CONFIGURE} ${renamedTopic}`);
    git(source.rootDir, `mv ${LOGO} ${renamedAsset}`);
    commitAll(source.rootDir, 'docs: rename configure topic and logo');
    const renamed = await scan(app, link.id);
    expect(byPath(renamed.files, renamedTopic)?.status).toBe('source_renamed');
    expect(byPath(renamed.files, renamedAsset)?.status).toBe('source_renamed');
    expect(fileStateRow(fixture.dbPath, link.id, renamedTopic)?.renamed_from_path).toBe(TOPIC_CONFIGURE);
    expect(fileStateRow(fixture.dbPath, link.id, renamedAsset)?.renamed_from_path).toBe(LOGO);

    const targetHeadersB = {
      ...WRITER_B,
      'x-dita-manual-id': link.targetManual.id,
      'x-dita-branch': link.targetBranch,
    };
    const foreign = await app.inject({
      method: 'POST',
      url: '/api/locks/checkout',
      headers: targetHeadersB,
      payload: { path: LOGO },
    });
    expect(foreign.statusCode).toBe(200);

    const resolveRenamed = async (headers: Record<string, string>, paths: string[]) =>
      await app.inject({
        method: 'POST',
        url: `/api/translation/links/${link.id}/resolve-renamed`,
        headers,
        payload: { paths },
      });

    expect((await resolveRenamed(VIEWER, [renamedTopic])).statusCode).toBe(403);

    // The foreign lock on the old image is honoured, never stolen, and reported by name.
    const blocked = await resolveRenamed(WRITER_A, [renamedAsset, 'topics/ghost.dita']);
    expect(blocked.statusCode).toBe(200);
    const blockedBody = blocked.json() as {
      migrated: string[];
      skippedLocked: Array<{ path: string; userId: string | null }>;
      skippedUnknown: string[];
    };
    expect(blockedBody.migrated).toEqual([]);
    expect(blockedBody.skippedLocked.map((entry) => [entry.path, entry.userId])).toEqual([
      [LOGO, 'u-writer-chen'],
    ]);

    const resolved = await resolveRenamed(WRITER_A, [renamedTopic, 'topics/ghost.dita']);
    expect(resolved.statusCode).toBe(200);
    const body = resolved.json() as {
      migrated: string[];
      skippedLocked: unknown[];
      skippedMissingSource: string[];
      skippedUnknown: string[];
    };
    expect(body.migrated).toEqual([renamedTopic]);
    expect(body.skippedUnknown).toEqual(['topics/ghost.dita']);
    expect(body.skippedMissingSource).toEqual([]);

    // Phase 13: the migration is a personal draft; the shared worktree stays clean at HEAD.
    expect(porcelain(targetRoot)).toBe('');
    expect(existsSync(path.join(targetRoot, TOPIC_CONFIGURE))).toBe(true);
    expect(existsSync(path.join(targetRoot, renamedTopic))).toBe(false);
    expect(draftPaths(fixture.dbPath)).toContainEqual({
      file_path: renamedTopic,
      op: 'rename',
      user_id: 'u-writer-lin',
    });
    expect(fileStateRow(fixture.dbPath, link.id, renamedTopic)?.status).toBe('draft_ready');
    expect(byPath((await scan(app, link.id)).files, renamedTopic)?.status).toBe('draft_ready');
    expect(porcelain(targetRoot)).toBe('');

    const checkin = await batchCheckin(app, link.id, {
      paths: [renamedTopic],
      message: 'translation: rename configure topic',
    });
    expect(checkin.statusCode).toBe(200);
    expect((checkin.json() as { checkedInPaths: string[] }).checkedInPaths).toEqual([renamedTopic]);
    expect(existsSync(path.join(targetRoot, renamedTopic))).toBe(true);
    expect(existsSync(path.join(targetRoot, TOPIC_CONFIGURE))).toBe(false);
    expect(porcelain(targetRoot)).toBe('');
    expect(draftPaths(fixture.dbPath)).toEqual([]);
    // Pure rename: the moved translation is still complete for the unchanged source blob.
    expect(fileStateRow(fixture.dbPath, link.id, renamedTopic)).toMatchObject({
      status: 'synced',
      renamed_from_path: null,
    });
    expect(byPath((await scan(app, link.id)).files, renamedTopic)?.status).toBe('synced');
  }, 90_000);

  it('resolve-renamed moves a binary asset and marks a rename with translatable edits outdated', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;
    const renamedAsset = 'images/brand-logo.png';

    git(source.rootDir, `mv ${LOGO} ${renamedAsset}`);
    commitAll(source.rootDir, 'docs: rename logo');
    expect(byPath((await scan(app, link.id)).files, renamedAsset)?.status).toBe('source_renamed');

    const resolveRenamed = async (paths: string[]) =>
      await app.inject({
        method: 'POST',
        url: `/api/translation/links/${link.id}/resolve-renamed`,
        headers: WRITER_A,
        payload: { paths },
      });

    const assetResolved = await resolveRenamed([renamedAsset]);
    expect(assetResolved.statusCode).toBe(200);
    expect((assetResolved.json() as { migrated: string[] }).migrated).toEqual([renamedAsset]);
    expect(draftPaths(fixture.dbPath)).toContainEqual({
      file_path: renamedAsset,
      op: 'rename',
      user_id: 'u-writer-lin',
    });
    expect(porcelain(targetRoot)).toBe('');

    const assetCheckin = await batchCheckin(app, link.id, {
      paths: [renamedAsset],
      message: 'translation: rename logo',
    });
    expect(assetCheckin.statusCode).toBe(200);
    expect(existsSync(path.join(targetRoot, renamedAsset))).toBe(true);
    expect(existsSync(path.join(targetRoot, LOGO))).toBe(false);
    expect(fileStateRow(fixture.dbPath, link.id, renamedAsset)?.status).toBe('synced');

    // A rename *with* a translatable source edit must land as `outdated`, never `synced`.
    mkdirSync(path.dirname(path.join(targetRoot, TOPIC_RETIRE)), { recursive: true });
    writeFileSync(path.join(targetRoot, TOPIC_RETIRE), topic('retire', '停用', 'zh-CN'), 'utf8');
    commitAll(targetRoot, 'translation: retire topic');
    expect(byPath((await scan(app, link.id)).files, TOPIC_RETIRE)?.status).toBe('synced');
    const before = fileStateRow(fixture.dbPath, link.id, TOPIC_RETIRE);

    const renamedTopic = 'topics/retire-v2.dita';
    git(source.rootDir, `mv ${TOPIC_RETIRE} ${renamedTopic}`);
    writeFileSync(
      path.join(source.rootDir, renamedTopic),
      topic('retire', 'Retire the old product line'),
      'utf8',
    );
    commitAll(source.rootDir, 'docs: rename and rewrite retire topic');
    expect(byPath((await scan(app, link.id)).files, renamedTopic)?.status).toBe('source_renamed');

    const topicResolved = await resolveRenamed([renamedTopic]);
    expect(topicResolved.statusCode).toBe(200);
    expect((topicResolved.json() as { migrated: string[] }).migrated).toEqual([renamedTopic]);
    const topicCheckin = await batchCheckin(app, link.id, {
      paths: [renamedTopic],
      message: 'translation: rename retire topic',
    });
    expect(topicCheckin.statusCode).toBe(200);
    expect(existsSync(path.join(targetRoot, renamedTopic))).toBe(true);
    expect(existsSync(path.join(targetRoot, TOPIC_RETIRE))).toBe(false);

    const after = fileStateRow(fixture.dbPath, link.id, renamedTopic);
    expect(after).toMatchObject({
      status: 'outdated',
      renamed_from_path: null,
      // The `S0` seed of the next incremental job must stay at the pre-rename source commit.
      last_source_commit: before?.last_source_commit ?? null,
      last_source_blob_hash: before?.last_source_blob_hash ?? null,
      last_source_translatable_hash: before?.last_source_translatable_hash ?? null,
    });
    expect(byPath((await scan(app, link.id)).files, renamedTopic)?.status).toBe('outdated');
    expect(porcelain(targetRoot)).toBe('');
  }, 90_000);

  it('advances source watermarks on a non-AI check-in so a metadata-only edit is detected', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
    const link = (created.json() as { link: { id: string; targetManual: ManualLite } }).link;
    const targetRoot = link.targetManual.rootDir;
    const targetHeaders = manualHeaders(link.targetManual.id, link.targetBranch);

    mkdirSync(path.dirname(path.join(targetRoot, TOPIC_INSTALL)), { recursive: true });
    writeFileSync(path.join(targetRoot, TOPIC_INSTALL), topic('install', '安装', 'zh-CN'), 'utf8');
    commitAll(targetRoot, 'translation: install topic');
    expect(byPath((await scan(app, link.id)).files, TOPIC_INSTALL)?.status).toBe('synced');

    // An unrelated source commit moves the source `HEAD` past this row's watermark.
    writeFileSync(path.join(source.rootDir, 'topics/extra.dita'), topic('extra', 'Extra'), 'utf8');
    commitAll(source.rootDir, 'docs: add extra topic');
    expect(byPath((await scan(app, link.id)).files, TOPIC_INSTALL)?.status).toBe('synced');
    const sourceHead = git(source.rootDir, 'rev-parse HEAD');

    // Manual target edit through the Phase 13 lock / draft / check-in flow: no AI items at all.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/locks/checkout',
          headers: targetHeaders,
          payload: { path: TOPIC_INSTALL },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/files/content',
          headers: targetHeaders,
          payload: { path: TOPIC_INSTALL, content: topic('install', '安装说明', 'zh-CN') },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/locks/checkin',
          headers: targetHeaders,
          payload: { paths: [TOPIC_INSTALL], message: '翻译：更新安装主题' },
        })
      ).statusCode,
    ).toBe(200);

    // `items.length === 0` must advance the *source* watermark to HEAD, otherwise the next scan
    // compares against a stale blob and cannot tell a metadata-only edit from a real one.
    const checkedIn = fileStateRow(fixture.dbPath, link.id, TOPIC_INSTALL);
    expect(checkedIn?.status).toBe('synced');
    expect(checkedIn?.last_source_commit).toBe(sourceHead);
    expect(checkedIn?.last_source_blob_hash).toBe(
      git(source.rootDir, `hash-object ${TOPIC_INSTALL}`).trim(),
    );

    // A comment-only source edit keeps the translatable fingerprint → `outdated_metadata_only`.
    writeFileSync(
      path.join(source.rootDir, TOPIC_INSTALL),
      topic('install', 'Install').replace('</topic>', '  <!-- reviewed -->\n</topic>'),
      'utf8',
    );
    commitAll(source.rootDir, 'docs: comment on install topic');
    expect(byPath((await scan(app, link.id)).files, TOPIC_INSTALL)?.status).toBe(
      'outdated_metadata_only',
    );
  }, 90_000);
});

/* -------------------------------------------------------------------------- */
/* Phase 16: multi-level lineage                                               */
/* -------------------------------------------------------------------------- */

function jobCount(dbPath: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.prepare('select count(*) as c from translation_jobs').get() as { c: number }).c;
  } finally {
    db.close();
  }
}

/** Translation routes answer `{ error: '<localized message>' }` — assert on the text. */
function errorMessage(response: { json: () => unknown }): string {
  return (response.json() as { error: string }).error;
}

function expectFamilyLangConflict(response: { statusCode: number; json: () => unknown }, lang: string): void {
  expect(response.statusCode).toBe(409);
  const message = errorMessage(response);
  expect(message).toContain('当前语言家族中已存在');
  expect(message).toContain(lang);
}

describe('Phase 16 multi-level translation lineage', () => {
  it('returns the whole family from root, middle and leaf, and keeps branches isolated', async () => {
    const { app } = boot();
    const zh = await createSourceManual(app, 'zh-CN');
    const zhToEn = await addLink(app, zh.id, 'en-US');
    const zhToEs = await addLink(app, zh.id, 'es-ES');
    const enToAr = await addLink(app, zhToEn.targetManualId, 'ar-SA');

    expect(zhToEn.sourceLang).toBe('zh-CN');
    expect(zhToEn.targetLang).toBe('en-US');
    expect(enToAr.sourceLang).toBe('en-US');
    expect(enToAr.targetLang).toBe('ar-SA');

    const expected = [zhToEn.id, zhToEs.id, enToAr.id].sort();
    for (const manualId of [zh.id, zhToEn.targetManualId, enToAr.targetManualId]) {
      expect(familyIds(await familyLinks(app, manualId))).toEqual(expected);
      expect(familyIds(await familyLinks(app, manualId, 'main'))).toEqual(expected);
    }

    // `(en-US, feature)` has no edges of its own: the family is (manualId, branch) scoped.
    expect(await familyLinks(app, zhToEn.targetManualId, 'feature')).toEqual([]);

    // An unrelated family never leaks into the answer.
    const fr = await createBareManual(app, 'French Manual', 'fr-FR');
    const frToIt = await addLink(app, fr.id, 'it-IT');
    expect(familyIds(await familyLinks(app, zh.id))).toEqual(expected);
    expect(familyIds(await familyLinks(app, fr.id))).toEqual([frToIt.id]);
  }, 60_000);

  it('rejects a language that already exists anywhere in the family', async () => {
    const { app } = boot();
    const zh = await createSourceManual(app, 'zh-CN');
    const zhToEn = await addLink(app, zh.id, 'en-US');
    const zhToEs = await addLink(app, zh.id, 'es-ES');
    const enToAr = await addLink(app, zhToEn.targetManualId, 'ar-SA');

    // Back-translation into the root language.
    const back = await createLink(app, { sourceManualId: enToAr.targetManualId, targetLang: 'zh-CN' });
    expectFamilyLangConflict(back, 'zh-CN');

    // A sibling branch of the same manual shares the language family.
    git(zh.rootDir, 'branch dev');
    const crossBranch = await createLink(app, {
      sourceManualId: zh.id,
      sourceBranch: 'dev',
      targetLang: 'en-US',
    });
    expectFamilyLangConflict(crossBranch, 'en-US');

    // Binding an existing subtree that overlaps the family must not duplicate a language.
    const it = await createBareManual(app, 'Italian Manual', 'it-IT');
    const itToAr = await addLink(app, it.id, 'ar-SA');
    const bindCollision = await createLink(app, {
      sourceManualId: zh.id,
      targetLang: 'it-IT',
      targetManualId: it.id,
    });
    expectFamilyLangConflict(bindCollision, 'ar-SA');
    expect(familyIds(await familyLinks(app, it.id))).toEqual([itToAr.id]);

    // updateLink cannot move a link onto a language the family already owns, even when the
    // owner sits on another edge (`ar-SA` belongs to `zh-CN -> en-US -> ar-SA`).
    const collision = await app.inject({
      method: 'PATCH',
      url: `/api/translation/links/${zhToEs.id}`,
      headers: WRITER_A,
      payload: { targetLang: 'ar-SA' },
    });
    expectFamilyLangConflict(collision, 'ar-SA');
    expect(zhToEs.targetLang).toBe('es-ES');

    // The narrower same-source duplicate check still answers first on the same branch.
    const sameSource = await app.inject({
      method: 'PATCH',
      url: `/api/translation/links/${zhToEn.id}`,
      headers: WRITER_A,
      payload: { targetLang: 'es-ES' },
    });
    expect(sameSource.statusCode).toBe(409);
    expect(errorMessage(sameSource)).toContain('es-ES');
    expect(zhToEn.targetLang).toBe('en-US');

    // Relabelling to a free language cascades onto the target manual and its direct children.
    const relabel = await app.inject({
      method: 'PATCH',
      url: `/api/translation/links/${zhToEn.id}`,
      headers: WRITER_A,
      payload: { targetLang: 'fr-FR' },
    });
    expect(relabel.statusCode).toBe(200);
    expect((relabel.json() as { link: FamilyLink }).link.targetLang).toBe('fr-FR');

    const middleFamily = await familyLinks(app, zhToEn.targetManualId);
    expect(middleFamily.find((link) => link.id === zhToEn.id)?.targetLang).toBe('fr-FR');
    expect(middleFamily.find((link) => link.id === enToAr.id)?.sourceLang).toBe('fr-FR');

    const middleManual = await app.inject({
      method: 'GET',
      url: `/api/manuals/${zhToEn.targetManualId}`,
      headers: ADMIN,
    });
    expect((middleManual.json() as { manual: ManualLite }).manual.sourceLang).toBe('fr-FR');
  }, 60_000);

  it('deleting an intermediate link keeps the downstream subtree alive as its own family', async () => {
    const { fixture, app } = boot();
    const zh = await createSourceManual(app, 'zh-CN');
    const zhToEn = await addLink(app, zh.id, 'en-US');
    const zhToEs = await addLink(app, zh.id, 'es-ES');
    const enToAr = await addLink(app, zhToEn.targetManualId, 'ar-SA');

    const middleRoot = zhToEn.targetManual.rootDir;

    // Module 4: a new target manual no longer carries the source root map, so seed a translated
    // root map into the middle manual and the leaf before asserting anything survives the unlink.
    writeFileSync(path.join(middleRoot, ROOT_MAP), rootMap('en-US'), 'utf8');
    commitAll(middleRoot, 'translation: first pass on root map');
    writeFileSync(
      path.join(enToAr.targetManual.rootDir, ROOT_MAP),
      rootMap('ar-SA').replace('<title>Product Manual</title>', '<title>دليل المنتج</title>'),
      'utf8',
    );
    commitAll(enToAr.targetManual.rootDir, 'translation: first pass on root map');
    await scan(app, zhToEn.id);
    await scan(app, enToAr.id);
    expect(fileStateRow(fixture.dbPath, zhToEn.id, ROOT_MAP)?.status).toBe('synced');
    expect(fileStateRow(fixture.dbPath, enToAr.id, ROOT_MAP)?.status).toBe('synced');

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/translation/links/${zhToEn.id}`,
      headers: WRITER_A,
    });
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as { deleted: boolean }).deleted).toBe(true);

    expect(familyIds(await familyLinks(app, zh.id))).toEqual([zhToEs.id]);
    expect(familyIds(await familyLinks(app, zhToEn.targetManualId))).toEqual([enToAr.id]);
    expect(familyIds(await familyLinks(app, enToAr.targetManualId))).toEqual([enToAr.id]);

    // Downstream metadata, files and the middle manual itself survive untouched.
    expect(fileStateRow(fixture.dbPath, zhToEn.id, ROOT_MAP)).toBeUndefined();
    expect(fileStateRow(fixture.dbPath, enToAr.id, ROOT_MAP)?.status).toBe('synced');
    expect(existsSync(path.join(middleRoot, ROOT_MAP))).toBe(true);
    const downstream = await app.inject({
      method: 'GET',
      url: `/api/translation/links/${enToAr.id}/files`,
      headers: ADMIN,
    });
    expect((downstream.json() as { files: Array<{ sourcePath: string }> }).files.map((f) => f.sourcePath)).toContain(
      ROOT_MAP,
    );

    // The detached tree is now an independent language family: ar-SA is free again for zh-CN.
    const reAr = await createLink(app, { sourceManualId: zh.id, targetLang: 'ar-SA' });
    expect(reAr.statusCode).toBe(201);
  }, 60_000);

  it('root check-in rescans direct children even though the root has no incoming links', async () => {
    const { fixture, app } = boot();
    const zh = await createSourceManual(app, 'zh-CN');
    const zhToEn = await addLink(app, zh.id, 'en-US');
    const zhToEs = await addLink(app, zh.id, 'es-ES');

    // Module 4: seeded target manuals start without the root map; translate it into both editions
    // first so the check-in below can prove the downstream rescan flips `synced` → `outdated`.
    writeFileSync(path.join(zhToEn.targetManual.rootDir, ROOT_MAP), rootMap('en-US'), 'utf8');
    commitAll(zhToEn.targetManual.rootDir, 'translation: first pass on root map');
    writeFileSync(path.join(zhToEs.targetManual.rootDir, ROOT_MAP), rootMap('es-ES'), 'utf8');
    commitAll(zhToEs.targetManual.rootDir, 'translation: first pass on root map');
    await scan(app, zhToEn.id);
    await scan(app, zhToEs.id);
    expect(fileStateRow(fixture.dbPath, zhToEn.id, ROOT_MAP)?.status).toBe('synced');
    expect(fileStateRow(fixture.dbPath, zhToEs.id, ROOT_MAP)?.status).toBe('synced');

    const headers = manualHeaders(zh.id, 'main');
    const checkout = await app.inject({
      method: 'POST',
      url: '/api/locks/checkout',
      headers,
      payload: { path: ROOT_MAP },
    });
    expect(checkout.statusCode).toBe(200);
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/files/content',
      headers,
      payload: {
        path: ROOT_MAP,
        content: rootMap('zh-CN').replace('<title>Product Manual</title>', '<title>产品手册</title>'),
      },
    });
    expect(saved.statusCode).toBe(200);
    const checkin = await app.inject({
      method: 'POST',
      url: '/api/locks/checkin',
      headers,
      payload: { paths: [ROOT_MAP], message: 'docs: 更新中文手册标题' },
    });
    expect(checkin.statusCode).toBe(200);

    expect(fileStateRow(fixture.dbPath, zhToEn.id, ROOT_MAP)?.status).toBe('outdated');
    expect(fileStateRow(fixture.dbPath, zhToEs.id, ROOT_MAP)?.status).toBe('outdated');
    // Auto-rescan never enqueues AI work.
    expect(jobCount(fixture.dbPath)).toBe(0);
  }, 60_000);
});

/* -------------------------------------------------------------------------- */
/* Phase 16: family graph helpers                                              */
/* -------------------------------------------------------------------------- */

function linkRow(
  id: string,
  sourceManualId: string,
  targetManualId: string,
  sourceLang: string,
  targetLang: string,
  sourceBranch = 'main',
  targetBranch = 'main',
): TranslationLinkRow {
  return {
    id,
    sourceManualId,
    sourceBranch,
    targetManualId,
    targetBranch,
    sourceLang,
    targetLang,
    optionsJson: '{}',
    createdBy: 'u-admin',
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('Phase 16 family graph helpers', () => {
  const rows: TranslationLinkRow[] = [
    linkRow('l-zh-en', 'm-zh', 'm-en', 'zh-CN', 'en-US'),
    linkRow('l-en-ar', 'm-en', 'm-ar', 'en-US', 'ar-SA'),
    linkRow('l-zh-es', 'm-zh', 'm-es', 'zh-CN', 'es-ES'),
    linkRow('l-zh-fr', 'm-zh', 'm-fr', 'zh-CN', 'fr-FR', 'release'),
  ];

  it('walks the family undirected from any node and keeps branches apart', () => {
    const fromMiddle = collectFamilyLinkRows(rows, 'm-en', 'main').map((row) => row.id);
    expect(fromMiddle.sort()).toEqual(['l-en-ar', 'l-zh-en', 'l-zh-es']);

    const fromLeaf = collectFamilyLinkRows(rows, 'm-ar').map((row) => row.id);
    expect(fromLeaf.sort()).toEqual(['l-en-ar', 'l-zh-en', 'l-zh-es']);

    const releaseBranch = collectFamilyLinkRows(rows, 'm-zh', 'release').map((row) => row.id);
    expect(releaseBranch).toEqual(['l-zh-fr']);

    // Without a branch the seed covers every `(m-zh, *)` node, i.e. the union of both branches.
    const everyBranch = collectFamilyLinkRows(rows, 'm-zh').map((row) => row.id);
    expect(everyBranch.sort()).toEqual(['l-en-ar', 'l-zh-en', 'l-zh-es', 'l-zh-fr']);

    expect(collectFamilyLinkRows(rows, 'm-unknown')).toEqual([]);
  });

  it('collects normalized family languages and honours excludeLinkId', () => {
    expect([...collectFamilyLanguages(rows, 'm-en', 'main')].sort()).toEqual([
      'ar-SA',
      'en-US',
      'es-ES',
      'zh-CN',
    ]);
    // A release-branch family is its own tree: excluding its only edge leaves nothing behind.
    expect([...collectFamilyLanguages(rows, 'm-zh', 'release', 'l-zh-fr')]).toEqual([]);
    expect([...collectFamilyLanguages(rows, 'm-zh', 'release')].sort()).toEqual(['fr-FR', 'zh-CN']);
    expect([...collectFamilyLanguages(rows, 'm-zh', 'main', 'l-en-ar')].sort()).toEqual([
      'en-US',
      'es-ES',
      'zh-CN',
    ]);
    // Branch-agnostic (no seedBranch) covers every edition of the manual.
    expect([...collectFamilyLanguages(rows, 'm-zh')].sort()).toEqual([
      'ar-SA',
      'en-US',
      'es-ES',
      'fr-FR',
      'zh-CN',
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Phase 17: map structural sync & active-item lifecycle                       */
/* -------------------------------------------------------------------------- */

/** Raw write helper for seeding historical `translation_items` rows the queue never writes here. */
function sqliteRun(dbPath: string, sql: string, params: unknown[] = []): void {
  const db = new Database(dbPath);
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

/** Seeds one pending proposal built from `sourceCommit` (the revision the reviewer saw). */
function seedReviewItem(
  dbPath: string,
  row: {
    id: string;
    linkId: string;
    sourcePath: string;
    targetPath: string;
    status: string;
    sourceCommit: string;
  },
): void {
  sqliteRun(
    dbPath,
    `INSERT INTO translation_items
       (id, job_id, link_id, source_path, target_path, status, source_commit, qa_report_json,
        reused_segments, translated_segments, retry_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, 0, ?)`,
    [
      row.id,
      `job-${row.id}`,
      row.linkId,
      row.sourcePath,
      row.targetPath,
      row.status,
      row.sourceCommit,
      Date.now(),
    ],
  );
}

function itemStatusRow(dbPath: string, itemId: string): { status: string } | undefined {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare('select status from translation_items where id = ?')
      .get(itemId) as { status: string } | undefined;
  } finally {
    db.close();
  }
}

function setFileStateStatus(dbPath: string, linkId: string, sourcePath: string, status: string): void {
  sqliteRun(
    dbPath,
    'update translation_file_states set status = ? where link_id = ? and source_path = ?',
    [status, linkId, sourcePath],
  );
}

/** A source/target pair already `synced` on the root map and the install topic. */
async function syncedPair(app: App, fixture: Fixture) {
  const source = await createSourceManual(app);
  const created = await createLink(app, { sourceManualId: source.id, targetLang: 'zh-CN' });
  expect(created.statusCode).toBe(201);
  const link = (
    created.json() as { link: { id: string; targetBranch: string; targetManual: ManualLite } }
  ).link;
  writeFileSync(
    path.join(link.targetManual.rootDir, ROOT_MAP),
    rootMap('zh-CN').replace('<title>Product Manual</title>', '<title>产品手册</title>'),
    'utf8',
  );
  writeFileSync(
    path.join(link.targetManual.rootDir, TOPIC_INSTALL),
    topic('install', '安装', 'zh-CN'),
    'utf8',
  );
  commitAll(link.targetManual.rootDir, 'translation: first pass');
  const seeded = await scan(app, link.id);
  expect(byPath(seeded.files, ROOT_MAP)?.status).toBe('synced');
  expect(byPath(seeded.files, TOPIC_INSTALL)?.status).toBe('synced');
  expect(existsSync(fixture.dbPath)).toBe(true);
  return { source, link };
}

describe('Phase 17 — map structural sync and active item lifecycle', () => {
  it('auto-cancels a stale ready_for_review item so a structural map edit is never masked', async () => {
    const { fixture, app } = boot();
    const { source, link } = await syncedPair(app, fixture);
    const c1 = git(source.rootDir, 'rev-parse HEAD');
    const blobC1 = git(source.rootDir, `rev-parse ${c1}:${ROOT_MAP}`);
    const fpC1 = fileStateRow(fixture.dbPath, link.id, ROOT_MAP)?.last_source_translatable_hash;
    expect(fpC1).toBeTruthy();

    // A reviewer's proposal is parked on C1 and the file therefore reports `in_review`.
    const itemId = 'item-stale-map';
    seedReviewItem(fixture.dbPath, {
      id: itemId,
      linkId: link.id,
      sourcePath: ROOT_MAP,
      targetPath: ROOT_MAP,
      status: 'ready_for_review',
      sourceCommit: c1,
    });
    setFileStateStatus(fixture.dbPath, link.id, ROOT_MAP, 'in_review');

    // C2 adds a whole new topicref: pure structure, no new prose for the translator.
    writeFileSync(path.join(source.rootDir, 'topics/extras.dita'), topic('extras', 'Extras'), 'utf8');
    writeFileSync(
      path.join(source.rootDir, ROOT_MAP),
      rootMap().replace('</map>', '  <topicref href="topics/extras.dita"/>\n</map>'),
      'utf8',
    );
    commitAll(source.rootDir, 'docs: add extras topic');
    expect(git(source.rootDir, 'rev-parse HEAD')).not.toBe(c1);

    const after = await scan(app, link.id);
    // The zombie proposal used to keep this file `in_review`; it must report `outdated` instead.
    expect(byPath(after.files, ROOT_MAP)?.status).toBe('outdated');
    expect(itemStatusRow(fixture.dbPath, itemId)?.status).toBe('cancelled');

    const row = fileStateRow(fixture.dbPath, link.id, ROOT_MAP);
    expect(row?.status).toBe('outdated');
    // Source watermarks stay pinned to the revision the stored translation came from.
    expect(row?.last_source_commit).toBe(c1);
    expect(row?.last_source_blob_hash).toBe(blobC1);
    expect(row?.last_source_translatable_hash).toBe(fpC1);
    // Auto-cancel never starts AI work and never touches the shared worktree.
    expect(jobCount(fixture.dbPath)).toBe(0);
    expect(porcelain(source.rootDir)).toBe('');
  }, 60_000);

  it('keeps a ready_for_review item when the newer source only changed comments', async () => {
    const { fixture, app } = boot();
    const { source, link } = await syncedPair(app, fixture);
    const c1 = git(source.rootDir, 'rev-parse HEAD');
    const itemId = 'item-metadata-map';
    seedReviewItem(fixture.dbPath, {
      id: itemId,
      linkId: link.id,
      sourcePath: ROOT_MAP,
      targetPath: ROOT_MAP,
      status: 'ready_for_review',
      sourceCommit: c1,
    });
    setFileStateStatus(fixture.dbPath, link.id, ROOT_MAP, 'in_review');

    writeFileSync(
      path.join(source.rootDir, ROOT_MAP),
      rootMap().replace(
        `  <topicref href="${TOPIC_INSTALL}"/>`,
        `  <!-- reviewer note -->\n  <topicref href="${TOPIC_INSTALL}"/>`,
      ),
      'utf8',
    );
    commitAll(source.rootDir, 'docs: comment only');

    const after = await scan(app, link.id);
    // The blob moved but the translatable fingerprint did not: the proposal is still valid.
    expect(byPath(after.files, ROOT_MAP)?.status).toBe('in_review');
    expect(itemStatusRow(fixture.dbPath, itemId)?.status).toBe('ready_for_review');
  }, 60_000);

  it('refreshes a legacy synced watermark instead of reporting a false outdated', async () => {
    const { fixture, app } = boot();
    const { link } = await syncedPair(app, fixture);
    const head = fileStateRow(fixture.dbPath, link.id, ROOT_MAP);
    expect(head?.status).toBe('synced');
    // Simulate a row written before the map structural signature existed: the blob is right, the
    // translatable hash is a digest the current algorithm would never produce.
    sqliteRun(
      fixture.dbPath,
      'update translation_file_states set last_source_translatable_hash = ? where link_id = ? and source_path = ?',
      ['legacy-topic-only-digest', link.id, ROOT_MAP],
    );

    const after = await scan(app, link.id);
    expect(byPath(after.files, ROOT_MAP)?.status).toBe('synced');
    const row = fileStateRow(fixture.dbPath, link.id, ROOT_MAP);
    expect(row?.status).toBe('synced');
    expect(row?.last_source_translatable_hash).not.toBe('legacy-topic-only-digest');
    expect(row?.last_source_blob_hash).toBe(head?.last_source_blob_hash);
    expect(row?.last_source_commit).toBe(head?.last_source_commit);
  }, 60_000);

  it('POST /api/git/commit advances translation watermarks like a lock check-in', async () => {
    const { fixture, app } = boot();
    const { source, link } = await syncedPair(app, fixture);
    const headers = manualHeaders(link.targetManual.id, link.targetBranch);
    const checkout = await app.inject({
      method: 'POST',
      url: '/api/locks/checkout',
      headers,
      payload: { path: TOPIC_INSTALL },
    });
    expect(checkout.statusCode).toBe(200);
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/files/content',
      headers,
      payload: { path: TOPIC_INSTALL, content: topic('install', '安装指南', 'zh-CN') },
    });
    expect(saved.statusCode).toBe(200);
    // A plain content save keeps the state; the watermark only moves when the commit lands.
    const before = fileStateRow(fixture.dbPath, link.id, TOPIC_INSTALL);
    expect(before?.status).toBe('synced');

    const commit = await app.inject({
      method: 'POST',
      url: '/api/git/commit',
      headers,
      payload: { paths: [TOPIC_INSTALL], message: 'translation: commit via git route' },
    });
    expect(commit.statusCode).toBe(200);
    const hash = (commit.json() as { commit: { hash: string } }).commit.hash;
    expect(hash).toMatch(/^[0-9a-f]{40}$/);

    const row = fileStateRow(fixture.dbPath, link.id, TOPIC_INSTALL);
    // Without the Phase 17 hook this stayed `draft_ready` until somebody pressed "scan".
    expect(row?.status).toBe('synced');
    expect(row?.last_target_commit).toBe(hash);
    expect(row?.last_target_commit).not.toBe(before?.last_target_commit);
    expect(row?.last_source_commit).toBe(git(source.rootDir, 'rev-parse HEAD'));
    expect(porcelain(link.targetManual.rootDir)).toBe('');
  }, 60_000);

  it('POST /api/git/commit rescans the outgoing translation links of the committed source', async () => {
    const { fixture, app } = boot();
    const { source, link } = await syncedPair(app, fixture);
    const headers = manualHeaders(source.id, 'main');
    const checkout = await app.inject({
      method: 'POST',
      url: '/api/locks/checkout',
      headers,
      payload: { path: ROOT_MAP },
    });
    expect(checkout.statusCode).toBe(200);
    // Reordering two topicrefs is a pure structural change: same prose, different navigation.
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/files/content',
      headers,
      payload: {
        path: ROOT_MAP,
        content: rootMap().replace(
          `  <topicref href="${TOPIC_INSTALL}"/>\n  <topicref href="${TOPIC_CONFIGURE}"/>`,
          `  <topicref href="${TOPIC_CONFIGURE}"/>\n  <topicref href="${TOPIC_INSTALL}"/>`,
        ),
      },
    });
    expect(saved.statusCode).toBe(200);

    const commit = await app.inject({
      method: 'POST',
      url: '/api/git/commit',
      headers,
      payload: { paths: [ROOT_MAP], message: 'docs: reorder navigation' },
    });
    expect(commit.statusCode).toBe(200);

    // No explicit scan call: the check-in hook is what rescans the link.
    const mapRow = fileStateRow(fixture.dbPath, link.id, ROOT_MAP);
    expect(mapRow?.status).toBe('outdated');
    expect(mapRow?.last_source_commit).not.toBe(git(source.rootDir, 'rev-parse HEAD'));
    expect(fileStateRow(fixture.dbPath, link.id, TOPIC_INSTALL)?.status).toBe('synced');
    expect(jobCount(fixture.dbPath)).toBe(0);
    expect(porcelain(source.rootDir)).toBe('');
  }, 60_000);
});
