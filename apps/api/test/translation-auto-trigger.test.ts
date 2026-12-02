import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AIMessage } from '@langchain/core/messages';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import type { AiModelFactory } from '../src/modules/ai/ai-model-factory.js';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER_A = { 'x-dita-user-id': 'u-writer-lin' };
const VIEWER = { 'x-dita-user-id': 'u-viewer-zhou' };

const ROOT_MAP = 'product-manual.ditamap';
const KEYS_MAP = 'keys.ditamap';
const TASK = 'topics/task-install.dita';
const CONCEPT = 'topics/concept-overview.dita';
const DITAVAL = 'filters/product.ditaval';
const LOGO = 'images/logo.png';

// 1×1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function rootMap(lang = 'zh-CN'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="product-manual" xml:lang="${lang}">
  <title>产品手册</title>
  <topicref href="${TASK}"/>
  <topicref href="${CONCEPT}"/>
</map>
`;
}

function taskSource(lang = 'zh-CN', variant: 1 | 2 = 1): string {
  const second =
    variant === 1 ? '以管理员身份运行安装程序。' : '以管理员身份运行已签名的安装程序。';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">
<task id="task-install" xml:lang="${lang}">
  <title>安装产品</title>
  <taskbody>
    <steps>
      <step><cmd>下载安装程序包。</cmd></step>
      <step><cmd>${second}</cmd></step>
      <step><cmd>确认<b>许可协议</b>以继续。</cmd></step>
    </steps>
  </taskbody>
</task>
`;
}

const CONCEPT_SOURCE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept-overview" xml:lang="zh-CN">
  <title>产品概述</title>
  <conbody>
    <p>产品提供向导式安装程序。</p>
  </conbody>
</concept>
`;

/** Same translatable content as `CONCEPT_SOURCE`, plus one comment the fingerprint ignores. */
const CONCEPT_SOURCE_COMMENTED = CONCEPT_SOURCE.replace(
  '<concept id="concept-overview"',
  '<!-- reviewed by product marketing -->\n<concept id="concept-overview"',
);

function keysMap(lang = 'zh-CN'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<map id="product-keys" xml:lang="${lang}">
  <title>产品键值</title>
  <keydef keys="product_name" href="${TASK}"/>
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
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-translation-auto-'));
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

function createApp(fixture: Fixture, aiModelFactory: AiModelFactory) {
  return createServer({
    workspaceDir: fixture.projectDir,
    importsRootDir: fixture.importsDir,
    draftAssetsRootDir: fixture.draftAssetsDir,
    dbPath: fixture.dbPath,
    worktreesRootDir: fixture.worktreesRootDir,
    publishRootDir: fixture.publishRootDir,
    publishConcurrency: 1,
    aiModelFactory,
    logger: false,
  });
}

type App = ReturnType<typeof createApp>;

/* -------------------------------------------------------------------------- */
/* Git / SQLite helpers                                                        */
/* -------------------------------------------------------------------------- */

function git(cwd: string, args: string): string {
  return execSync(`git ${args}`, { cwd, encoding: 'utf8' }).trim();
}

function commitAll(cwd: string, message: string): void {
  git(cwd, 'add -A');
  git(cwd, `commit -m "${message}"`);
}

function sqliteRows<T>(dbPath: string, sql: string, params: unknown[] = []): T[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* -------------------------------------------------------------------------- */
/* Scripted model                                                              */
/* -------------------------------------------------------------------------- */

function humanText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return JSON.stringify(content);
  return String(content ?? '');
}

function segmentIds(prompt: string): string[] {
  return [...prompt.matchAll(/<tsegment id="([^"]+)"/g)].map((match) => match[1] ?? '');
}

function currentSource(prompt: string, segmentId: string): string {
  const escaped = segmentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<tsegment id="${escaped}"[^>]*>\\s*(?:<prev_source>[\\s\\S]*?</prev_source>\\s*)?<curr_source>([\\s\\S]*?)</curr_source>`,
  );
  return pattern.exec(prompt)?.[1] ?? '';
}

/** Default reply: one well-formed `<tblock>` per requested segment. */
function replyAll(prompt: string, translate: (segmentId: string, sourceXml: string) => string): string {
  return segmentIds(prompt)
    .map((id) => `<tblock id="${id}">${translate(id, currentSource(prompt, id))}</tblock>`)
    .join('\n');
}

/** Echoes the source back, which is a structurally valid (no glossary → no QA error) translation. */
function identityReply(prompt: string): string {
  return replyAll(prompt, (_id, sourceXml) => sourceXml);
}

function scriptedModel(
  handler: (prompt: string, callIndex: number) => string | Promise<string>,
  options: { delayMs?: number } = {},
): AiModelFactory {
  const prompts: string[] = [];
  return () => ({
    // eslint-disable-next-line require-yield
    async *stream() {
      throw new Error('streaming is not used by the translation orchestrator');
    },
    async invoke(messages) {
      const last = messages[messages.length - 1];
      const prompt = humanText(last?.content);
      prompts.push(prompt);
      if (options.delayMs) await sleep(options.delayMs);
      const content = await handler(prompt, prompts.length - 1);
      return new AIMessage({
        content,
        usage_metadata: { input_tokens: 60, output_tokens: 30, total_tokens: 90 },
      });
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Manual / link helpers                                                       */
/* -------------------------------------------------------------------------- */

interface ManualLite {
  id: string;
  name: string;
  rootDir: string;
  sourceLang?: string | null;
}

interface LinkLite {
  id: string;
  sourceManualId: string;
  targetManualId: string;
  sourceBranch: string;
  targetBranch: string;
  sourceLang: string;
  targetLang: string;
  targetManual: ManualLite;
}

function manualHeaders(manualId: string, branch = 'main'): Record<string, string> {
  return { ...WRITER_A, 'x-dita-manual-id': manualId, 'x-dita-branch': branch };
}

type LinkOptionPatch = Record<string, unknown>;

const BASE_OPTIONS: LinkOptionPatch = {
  aiReviewEnabled: false,
  ditaOtStrictEnabled: false,
  maxQaRepairRounds: 0,
};

async function createSourceManual(
  app: App,
  files?: Array<{ path: string; content: string; encoding?: string }>,
): Promise<ManualLite> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/manuals',
    headers: ADMIN,
    payload: {
      mode: 'import',
      name: 'Source Manual',
      initGit: true,
      files: files ?? [
        { path: ROOT_MAP, content: rootMap() },
        { path: KEYS_MAP, content: keysMap() },
        { path: TASK, content: taskSource('zh-CN', 1) },
        { path: CONCEPT, content: CONCEPT_SOURCE },
        { path: DITAVAL, content: DITAVAL_XML },
        { path: LOGO, content: PNG_BASE64, encoding: 'base64' },
      ],
    },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { manual: ManualLite }).manual;
}

async function createLink(
  app: App,
  sourceManualId: string,
  options: LinkOptionPatch = {},
  extra: Record<string, unknown> = {},
): Promise<LinkLite> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/translation/links',
    headers: WRITER_A,
    payload: {
      sourceManualId,
      targetLang: 'en-US',
      ...extra,
      options: { ...BASE_OPTIONS, ...options },
    },
  });
  expect(response.statusCode, JSON.stringify(response.json())).toBe(201);
  return (response.json() as { link: LinkLite }).link;
}

async function patchLink(app: App, linkId: string, options: LinkOptionPatch): Promise<void> {
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/translation/links/${linkId}`,
    headers: WRITER_A,
    payload: { options: { ...BASE_OPTIONS, ...options } },
  });
  expect(response.statusCode).toBe(200);
}

async function markSynced(app: App, linkId: string, paths: string[]): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/translation/links/${linkId}/mark-synced`,
    headers: WRITER_A,
    payload: { paths },
  });
  expect(response.statusCode).toBe(200);
}

interface FileStateView {
  id: string;
  sourcePath: string;
  targetPath: string;
  fileKind: string;
  status: string;
}

async function listFiles(app: App, linkId: string): Promise<FileStateView[]> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/translation/links/${linkId}/files`,
    headers: ADMIN,
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { files: FileStateView[] }).files;
}

function statusOf(files: FileStateView[], sourcePath: string): string | undefined {
  return files.find((file) => file.sourcePath === sourcePath)?.status;
}

interface AutoTriggerResultBody {
  triggered: boolean;
  reason?: string;
  enqueuedCount: number;
  excludedByRuleCount: number;
  suppressedCount: number;
  jobSnapshot: { job: JobView } | null;
}

interface ScanResponse {
  summary: Record<string, unknown>;
  files?: FileStateView[];
  autoTrigger?: AutoTriggerResultBody;
}

async function scan(app: App, linkId: string): Promise<ScanResponse> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/translation/links/${linkId}/scan`,
    headers: WRITER_A,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as ScanResponse;
}

async function autoTranslate(
  app: App,
  linkId: string,
  headers: Record<string, string> = WRITER_A,
): Promise<AutoTriggerResultBody> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/translation/links/${linkId}/auto-translate`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as AutoTriggerResultBody;
}

interface JobView {
  id: string;
  status: string;
  mode: string;
  trigger?: string;
  triggerSource?: string | null;
  totalItems: number;
  completedItems: number;
  failedItems: number;
}

interface JobItemView {
  id: string;
  sourcePath: string;
  status: string;
  translatedSegments: number;
}

interface JobSnapshot {
  job: JobView;
  items: JobItemView[];
}

async function awaitJob(app: App, jobId: string, timeoutMs = 25_000): Promise<JobSnapshot> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const response = await app.inject({
      method: 'GET',
      url: `/api/translation/jobs/${jobId}`,
      headers: WRITER_A,
    });
    expect(response.statusCode).toBe(200);
    const snapshot = response.json() as JobSnapshot;
    if (['completed', 'completed_with_errors', 'failed', 'cancelled'].includes(snapshot.job.status)) {
      return snapshot;
    }
    if (Date.now() > deadline) {
      throw new Error(`job ${jobId} did not finish: ${snapshot.job.status}`);
    }
    await sleep(20);
  }
}

interface JobRow {
  id: string;
  status: string;
  mode: string;
  optionsJson: string;
  trigger: string;
  triggerSource: string | null;
}

function jobRows(dbPath: string, linkId: string): JobRow[] {
  const rows = sqliteRows<{ id: string; status: string; mode: string; options_json: string }>(
    dbPath,
    'select id, status, mode, options_json from translation_jobs where link_id = ? order by created_at asc',
    [linkId],
  );
  return rows.map((row) => {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(row.options_json) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    return {
      id: row.id,
      status: row.status,
      mode: row.mode,
      optionsJson: row.options_json,
      trigger: typeof parsed['trigger'] === 'string' ? parsed['trigger'] : 'manual',
      triggerSource: typeof parsed['triggerSource'] === 'string' ? parsed['triggerSource'] : null,
    };
  });
}

function jobCount(dbPath: string, linkId: string): number {
  return jobRows(dbPath, linkId).length;
}

/** Newest job for the link; fails loudly instead of returning `undefined` into an assertion. */
function latestJob(dbPath: string, linkId: string): JobRow {
  const rows = jobRows(dbPath, linkId);
  const job = rows[rows.length - 1];
  if (!job) throw new Error(`link ${linkId} has no translation job`);
  return job;
}

interface FileStateRowLite {
  status: string;
  last_source_commit: string | null;
  last_source_blob_hash: string | null;
}

function fileStateRow(dbPath: string, linkId: string, sourcePath: string): FileStateRowLite | undefined {
  return sqliteRows<FileStateRowLite>(
    dbPath,
    'select status, last_source_commit, last_source_blob_hash from translation_file_states where link_id = ? and source_path = ?',
    [linkId, sourcePath],
  )[0];
}

/* -------------------------------------------------------------------------- */
/* Source editing through the real lock/check-in API                           */
/* -------------------------------------------------------------------------- */

async function checkout(app: App, headers: Record<string, string>, filePath: string): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/locks/checkout',
    headers,
    payload: { path: filePath },
  });
  expect(response.statusCode).toBe(200);
}

async function saveContent(
  app: App,
  headers: Record<string, string>,
  filePath: string,
  content: string,
): Promise<void> {
  const response = await app.inject({
    method: 'PUT',
    url: '/api/files/content',
    headers,
    payload: { path: filePath, content },
  });
  expect(response.statusCode).toBe(200);
}

async function checkin(
  app: App,
  headers: Record<string, string>,
  paths: string[],
  message: string,
): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/locks/checkin',
    headers,
    payload: { paths, message },
  });
  expect(response.statusCode).toBe(200);
}

/** Edits files through the Phase 13 flow: checkout → save → one check-in commit. */
async function editViaApi(
  app: App,
  headers: Record<string, string>,
  edits: Array<{ path: string; content: string }>,
  message: string,
): Promise<void> {
  for (const edit of edits) await checkout(app, headers, edit.path);
  for (const edit of edits) await saveContent(app, headers, edit.path, edit.content);
  await checkin(
    app,
    headers,
    edits.map((edit) => edit.path),
    message,
  );
}

/**
 * Writes already-translated files into a target manual and commits them, which is what the review
 * pipeline produces once a proposal is applied and checked in. Needed before `mark-synced`, which
 * refuses to lie about a target file that does not exist.
 */
function seedTargetFiles(link: LinkLite, files: Array<{ path: string; content: string }>, message: string): void {
  for (const file of files) {
    const destination = path.join(link.targetManual.rootDir, file.path);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, file.content, 'utf8');
  }
  commitAll(link.targetManual.rootDir, message);
}

/* -------------------------------------------------------------------------- */
/* Harness                                                                     */
/* -------------------------------------------------------------------------- */

let cleanup: Array<() => Promise<void>> = [];
const ORIGINAL_ENV_KEY = process.env['DEEPSEEK_API_KEY'];

beforeEach(() => {
  // The auto-trigger gate requires a configured provider key. A dummy value never reaches the
  // network because every test injects `aiModelFactory`.
  process.env['DEEPSEEK_API_KEY'] = 'sk-dummy';
});

afterEach(async () => {
  if (ORIGINAL_ENV_KEY === undefined) delete process.env['DEEPSEEK_API_KEY'];
  else process.env['DEEPSEEK_API_KEY'] = ORIGINAL_ENV_KEY;
  for (const dispose of cleanup.reverse()) await dispose();
  cleanup = [];
});

function boot(aiModelFactory: AiModelFactory) {
  const fixture = makeFixture();
  const app = createApp(fixture, aiModelFactory);
  cleanup.push(async () => {
    await app.close();
    rmSync(fixture.root, { recursive: true, force: true });
  });
  return { fixture, app };
}

/* -------------------------------------------------------------------------- */
/* 1 — link creation                                                           */
/* -------------------------------------------------------------------------- */

describe('Phase 21 — automatic translation triggers', () => {
  it('auto-enqueues topics, maps and keydef maps on link creation while skipping assets, DITAVAL and do-not-translate paths', async () => {
    const { fixture, app } = boot(scriptedModel(identityReply));
    const source = await createSourceManual(app);

    const link = await createLink(app, source.id, {
      doNotTranslatePaths: ['topics/concept-*.dita'],
    });

    const job = latestJob(fixture.dbPath, link.id);
    expect(job.trigger).toBe('auto');
    expect(job.triggerSource).toBe('link_created');
    expect(job.mode).toBe('incremental');

    const snapshot = await awaitJob(app, job.id);
    expect(snapshot.job.status).toBe('completed');
    expect(snapshot.job.trigger).toBe('auto');
    expect(snapshot.job.triggerSource).toBe('link_created');
    expect(snapshot.items.map((item) => item.sourcePath).sort()).toEqual(
      [ROOT_MAP, KEYS_MAP, TASK].sort(),
    );
    // `asset` and `ditaval` are seeded as synced skeletons and never reach the model.
    expect(snapshot.items.some((item) => item.sourcePath === LOGO)).toBe(false);
    expect(snapshot.items.some((item) => item.sourcePath === DITAVAL)).toBe(false);
    // The do-not-translate concept is neither queued nor touched.
    expect(snapshot.items.some((item) => item.sourcePath === CONCEPT)).toBe(false);

    // The queue stops at `ready_for_review`; the files wait for a human in review.
    expect(snapshot.items.every((item) => item.status === 'ready_for_review')).toBe(true);
    const files = await listFiles(app, link.id);
    expect(statusOf(files, TASK)).toBe('in_review');
    expect(statusOf(files, ROOT_MAP)).toBe('in_review');
    expect(statusOf(files, KEYS_MAP)).toBe('in_review');
    expect(statusOf(files, CONCEPT)).toBe('untranslated');

    // Nothing is pending any more, and the excluded file is reported instead of being queued.
    const again = await autoTranslate(app, link.id);
    expect(again.triggered).toBe(false);
    expect(again.reason).toBe('no_pending_docs');
    expect(again.excludedByRuleCount).toBe(1);
    expect(again.enqueuedCount).toBe(0);
    expect(jobCount(fixture.dbPath, link.id)).toBe(1);
  }, 60_000);

  /* ------------------------------------------------------------------------ */
  /* 2 — source check-in                                                      */
  /* ------------------------------------------------------------------------ */

  it('auto-scans on source check-in and only re-translates genuinely outdated documents', async () => {
    const { fixture, app } = boot(scriptedModel(identityReply));
    const source = await createSourceManual(app);

    const link = await createLink(app, source.id, { autoTranslateEnabled: false });
    expect(jobCount(fixture.dbPath, link.id)).toBe(0);

    seedTargetFiles(
      link,
      [
        { path: ROOT_MAP, content: rootMap('zh-CN') },
        { path: KEYS_MAP, content: keysMap('zh-CN') },
        { path: TASK, content: taskSource('zh-CN', 1) },
        { path: CONCEPT, content: CONCEPT_SOURCE },
      ],
      'seed translated target',
    );
    await markSynced(app, link.id, [ROOT_MAP, KEYS_MAP, TASK, CONCEPT]);
    expect(statusOf(await listFiles(app, link.id), TASK)).toBe('synced');

    // Switching the gate on with nothing pending must not enqueue an empty job.
    await patchLink(app, link.id, { autoTranslateEnabled: true });
    expect(jobCount(fixture.dbPath, link.id)).toBe(0);

    // One check-in commit: TASK changes a translatable sentence, CONCEPT only gains a comment.
    await editViaApi(
      app,
      manualHeaders(source.id),
      [
        { path: TASK, content: taskSource('zh-CN', 2) },
        { path: CONCEPT, content: CONCEPT_SOURCE_COMMENTED },
      ],
      'update install step',
    );

    const job = latestJob(fixture.dbPath, link.id);
    expect(job.trigger).toBe('auto');
    expect(job.triggerSource).toBe('source_checkin');
    const snapshot = await awaitJob(app, job.id);
    expect(snapshot.items.map((item) => item.sourcePath)).toEqual([TASK]);

    const files = await listFiles(app, link.id);
    expect(statusOf(files, CONCEPT)).toBe('outdated_metadata_only');
    expect(statusOf(files, TASK)).toBe('in_review');
    expect(statusOf(files, ROOT_MAP)).toBe('synced');
  }, 60_000);

  /* ------------------------------------------------------------------------ */
  /* 3 — baseline mutation (revert)                                            */
  /* ------------------------------------------------------------------------ */

  it('auto-scans and re-translates downstream links after a baseline revert', async () => {
    const { fixture, app } = boot(scriptedModel(identityReply));
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id, { autoTranslateEnabled: false });

    seedTargetFiles(
      link,
      [
        { path: ROOT_MAP, content: rootMap('zh-CN') },
        { path: KEYS_MAP, content: keysMap('zh-CN') },
        { path: TASK, content: taskSource('zh-CN', 1) },
        { path: CONCEPT, content: CONCEPT_SOURCE },
      ],
      'seed translated target',
    );

    // A real content change lands outside the review API (fast-forward source edit)…
    writeFileSync(path.join(source.rootDir, TASK), taskSource('zh-CN', 2), 'utf8');
    commitAll(source.rootDir, 'sharpen install step');
    const changed = git(source.rootDir, 'rev-parse HEAD');

    // …and the translation is declared in sync with it, so undoing the commit is a new change.
    await markSynced(app, link.id, [ROOT_MAP, KEYS_MAP, TASK, CONCEPT]);
    // Turning the gate on with nothing pending must stay a no-op.
    await patchLink(app, link.id, { autoTranslateEnabled: true });
    expect(jobCount(fixture.dbPath, link.id)).toBe(0);

    const reverted = await app.inject({
      method: 'POST',
      url: '/api/git/revert-commit',
      headers: manualHeaders(source.id),
      payload: { commitHash: changed },
    });
    expect(reverted.statusCode).toBe(200);

    const job = latestJob(fixture.dbPath, link.id);
    expect(job.trigger).toBe('auto');
    expect(job.triggerSource).toBe('source_baseline');
    const snapshot = await awaitJob(app, job.id);
    expect(snapshot.items.map((item) => item.sourcePath)).toEqual([TASK]);
  }, 60_000);

  /* ------------------------------------------------------------------------ */
  /* 4 — multi-level lineage                                                  */
  /* ------------------------------------------------------------------------ */

  it('triggers one level at a time in a zh-CN → en-US → ar-SA lineage', async () => {
    const { fixture, app } = boot(scriptedModel(identityReply));
    const zh = await createSourceManual(app);

    // zh-CN → en-US
    const zhToEn = await createLink(app, zh.id, {}, { targetLang: 'en-US' });
    const enJob = latestJob(fixture.dbPath, zhToEn.id);
    expect(enJob.trigger).toBe('auto');
    await awaitJob(app, enJob.id);

    // The en-US manual is now a fully translated source of its own.
    seedTargetFiles(
      zhToEn,
      [
        { path: ROOT_MAP, content: rootMap('en-US') },
        { path: TASK, content: taskSource('en-US', 1) },
        { path: CONCEPT, content: CONCEPT_SOURCE },
      ],
      'translate to en-US',
    );
    await markSynced(app, zhToEn.id, [ROOT_MAP, TASK, CONCEPT]);

    // en-US → ar-SA
    const enToAr = await createLink(app, zhToEn.targetManualId, {}, { targetLang: 'ar-SA' });
    const arFirst = latestJob(fixture.dbPath, enToAr.id);
    expect(arFirst.trigger).toBe('auto');
    await awaitJob(app, arFirst.id);

    // ar-SA reviews are done: declare the target in sync so a later en-US change is meaningful.
    seedTargetFiles(
      enToAr,
      [
        { path: ROOT_MAP, content: rootMap('ar-SA') },
        { path: TASK, content: taskSource('ar-SA', 1) },
        { path: CONCEPT, content: CONCEPT_SOURCE },
      ],
      'translate to ar-SA',
    );
    await markSynced(app, enToAr.id, [ROOT_MAP, TASK, CONCEPT]);
    const arJobsBefore = jobCount(fixture.dbPath, enToAr.id);

    // A zh-CN change reaches en-US only: ar-SA waits for the en-US translation to be checked in.
    await editViaApi(
      app,
      manualHeaders(zh.id),
      [{ path: TASK, content: taskSource('zh-CN', 2) }],
      'update zh-CN install step',
    );
    const enSecond = latestJob(fixture.dbPath, zhToEn.id);
    expect(enSecond.id).not.toBe(enJob.id);
    expect(enSecond.triggerSource).toBe('source_checkin');
    const enSnapshot = await awaitJob(app, enSecond.id);
    expect(enSnapshot.items.map((item) => item.sourcePath)).toEqual([TASK]);
    expect(jobCount(fixture.dbPath, enToAr.id)).toBe(arJobsBefore);

    // Checking in the en-US translation is what finally wakes ar-SA up.
    await editViaApi(
      app,
      manualHeaders(zhToEn.targetManualId),
      [{ path: TASK, content: taskSource('en-US', 2) }],
      'translate updated install step',
    );
    const arSecond = latestJob(fixture.dbPath, enToAr.id);
    expect(arSecond.id).not.toBe(arFirst.id);
    expect(arSecond.triggerSource).toBe('source_checkin');
    const arSnapshot = await awaitJob(app, arSecond.id);
    expect(arSnapshot.items.map((item) => item.sourcePath)).toEqual([TASK]);
  }, 90_000);

  /* ------------------------------------------------------------------------ */
  /* 5 — anti-loop guard                                                      */
  /* ------------------------------------------------------------------------ */

  it('never re-triggers a cancelled or failed attempt for the same source blob', async () => {
    // Every model call fails, so the automatic attempt lands in `failed` — the state the guard
    // exists for (otherwise a broken provider would retry forever on every scan).
    const { fixture, app } = boot(
      scriptedModel(() => {
        throw new Error('provider unavailable');
      }),
    );
    const source = await createSourceManual(app);
    // Everything except the install task is deliberately out of scope, so the automatic attempt
    // that fails is unambiguously the task itself.
    const link = await createLink(app, source.id, {
      doNotTranslatePaths: [ROOT_MAP, KEYS_MAP, CONCEPT],
    });

    const failedJob = latestJob(fixture.dbPath, link.id);
    expect(failedJob.trigger).toBe('auto');
    expect(failedJob.triggerSource).toBe('link_created');
    const failedSnapshot = await awaitJob(app, failedJob.id);
    expect(failedSnapshot.items.map((item) => item.sourcePath)).toEqual([TASK]);
    expect(failedSnapshot.items.every((item) => item.status === 'failed')).toBe(true);

    // Same blob hash, same head: the previous failure suppresses the retry.
    const second = await scan(app, link.id);
    expect(second.autoTrigger?.triggered).toBe(false);
    expect(second.autoTrigger?.reason).toBe('suppressed_previous_attempt');
    expect(second.autoTrigger?.suppressedCount).toBe(1);
    expect(jobCount(fixture.dbPath, link.id)).toBe(1);

    // Even an unrelated commit on another file must not resurrect the suppressed attempt…
    writeFileSync(path.join(source.rootDir, CONCEPT), CONCEPT_SOURCE_COMMENTED, 'utf8');
    commitAll(source.rootDir, 'touch unrelated concept');
    const third = await autoTranslate(app, link.id);
    expect(third.triggered).toBe(false);
    expect(third.reason).toBe('suppressed_previous_attempt');
    expect(jobCount(fixture.dbPath, link.id)).toBe(1);

    // …but a genuinely new blob hash for the suppressed file re-enables the trigger.
    writeFileSync(path.join(source.rootDir, TASK), taskSource('zh-CN', 2), 'utf8');
    commitAll(source.rootDir, 'new install step');
    const fourth = await autoTranslate(app, link.id);
    expect(fourth.triggered).toBe(true);
    expect(fourth.enqueuedCount).toBe(1);
    expect(jobCount(fixture.dbPath, link.id)).toBe(2);
  }, 60_000);

  /* ------------------------------------------------------------------------ */
  /* 6 — the switch                                                           */
  /* ------------------------------------------------------------------------ */

  it('honours autoTranslateEnabled: no work while off, immediate work when flipped on', async () => {
    const { fixture, app } = boot(scriptedModel(identityReply));
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id, { autoTranslateEnabled: false });

    expect(jobCount(fixture.dbPath, link.id)).toBe(0);
    const scanned = await scan(app, link.id);
    expect(scanned.autoTrigger?.triggered).toBe(false);
    expect(scanned.autoTrigger?.reason).toBe('disabled');
    expect(jobCount(fixture.dbPath, link.id)).toBe(0);

    await patchLink(app, link.id, { autoTranslateEnabled: true });
    const job = latestJob(fixture.dbPath, link.id);
    expect(job.trigger).toBe('auto');
    expect(job.triggerSource).toBe('settings_enabled');
    const snapshot = await awaitJob(app, job.id);
    expect(snapshot.items.map((item) => item.sourcePath).sort()).toEqual(
      [ROOT_MAP, KEYS_MAP, TASK, CONCEPT].sort(),
    );
  }, 60_000);

  /* ------------------------------------------------------------------------ */
  /* 7 — no provider configured                                               */
  /* ------------------------------------------------------------------------ */

  it('skips gracefully when no AI key is configured and creates no job', async () => {
    delete process.env['DEEPSEEK_API_KEY'];
    const { fixture, app } = boot(scriptedModel(identityReply));
    const source = await createSourceManual(app);

    const link = await createLink(app, source.id);
    expect(jobCount(fixture.dbPath, link.id)).toBe(0);

    const result = await autoTranslate(app, link.id);
    expect(result.triggered).toBe(false);
    expect(result.reason).toBe('ai_unconfigured');
    expect(result.enqueuedCount).toBe(0);
    expect(result.jobSnapshot).toBeNull();
    expect(jobCount(fixture.dbPath, link.id)).toBe(0);
  }, 60_000);

  /* ------------------------------------------------------------------------ */
  /* 8 — concurrency & permissions                                            */
  /* ------------------------------------------------------------------------ */

  it('creates at most one job for concurrent requests and rejects viewers', async () => {
    const { fixture, app } = boot(scriptedModel(identityReply, { delayMs: 120 }));
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id, { autoTranslateEnabled: false });
    seedTargetFiles(
      link,
      [
        { path: ROOT_MAP, content: rootMap('zh-CN') },
        { path: KEYS_MAP, content: keysMap('zh-CN') },
        { path: TASK, content: taskSource('zh-CN', 1) },
        { path: CONCEPT, content: CONCEPT_SOURCE },
      ],
      'seed fully translated target',
    );
    await markSynced(app, link.id, [ROOT_MAP, KEYS_MAP, TASK, CONCEPT]);
    // Enabling the gate with nothing pending must not create work.
    await patchLink(app, link.id, { autoTranslateEnabled: true });
    expect(jobCount(fixture.dbPath, link.id)).toBe(0);

    // A source edit that does not go through the review API leaves pending work and no job,
    // so the three concurrent calls below are genuinely racing for the same attempt.
    writeFileSync(path.join(source.rootDir, TASK), taskSource('zh-CN', 2), 'utf8');
    commitAll(source.rootDir, 'new install step');

    const results = await Promise.all([
      autoTranslate(app, link.id),
      autoTranslate(app, link.id),
      autoTranslate(app, link.id),
    ]);
    expect(results.filter((result) => result.triggered)).toHaveLength(1);
    expect(results.filter((result) => result.reason === 'already_running')).toHaveLength(2);
    expect(jobCount(fixture.dbPath, link.id)).toBe(1);

    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/translation/links/${link.id}/auto-translate`,
      headers: VIEWER,
    });
    expect(forbidden.statusCode).toBe(403);
    expect(jobCount(fixture.dbPath, link.id)).toBe(1);
  }, 60_000);
});
