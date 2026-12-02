import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AIMessage } from '@langchain/core/messages';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import type { AiModelFactory } from '../src/modules/ai/ai-model-factory.js';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER_A = { 'x-dita-user-id': 'u-writer-lin' };
const WRITER_B = { 'x-dita-user-id': 'u-writer-chen' };
const VIEWER = { 'x-dita-user-id': 'u-viewer-zhou' };

const LIN = 'u-writer-lin';
const CHEN = 'u-writer-chen';

const ROOT_MAP = 'product-manual.ditamap';
const TASK = 'topics/task-install.dita';
const CONCEPT = 'topics/concept-overview.dita';
/** Seeded into the target manual by link creation, so it starts `synced` (pre-assignment case). */
const LOGO = 'images/logo.png';

// 1×1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const TASK_SOURCE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">
<task id="task-install" xml:lang="en-US">
  <title>Install the product</title>
  <taskbody>
    <steps>
      <step><cmd>Download the installer package.</cmd></step>
      <step><cmd>Run the installer as an administrator.</cmd></step>
    </steps>
  </taskbody>
</task>
`;

const CONCEPT_SOURCE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept-overview" xml:lang="en-US">
  <title>Product overview</title>
  <conbody>
    <p>The product ships with a guided installer.</p>
  </conbody>
</concept>
`;

/** Whole-file replacement used by `saveReviewEdits` (no segment ids needed). */
const TASK_EDITED = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">
<task id="task-install" xml:lang="zh-CN">
  <title>安装产品</title>
  <taskbody>
    <steps>
      <step><cmd>保存的人工译文。</cmd></step>
      <step><cmd>以管理员身份运行安装程序。</cmd></step>
    </steps>
  </taskbody>
</task>
`;

function rootMap(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="product-manual" xml:lang="en-US">
  <title>Product Manual</title>
  <topicref href="${TASK}"/>
  <topicref href="${CONCEPT}"/>
</map>
`;
}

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
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-translation-reviewer-'));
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
    translationConcurrency: 1,
    aiModelFactory,
    logger: false,
  });
}

type App = ReturnType<typeof createApp>;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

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

function humanText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return JSON.stringify(content);
  return String(content ?? '');
}

function segmentIds(prompt: string): string[] {
  return [...prompt.matchAll(/<tsegment id="([^"]+)"/g)].map((match) => match[1] ?? '');
}

/** Scripted translator: mirrors every source block into a marker translation. */
function translationModel(options: { delayMs?: number } = {}): {
  prompts: string[];
  factory: AiModelFactory;
} {
  const prompts: string[] = [];
  const factory: AiModelFactory = () => ({
    // eslint-disable-next-line require-yield
    async *stream() {
      throw new Error('streaming is not used by the translation orchestrator');
    },
    async invoke(messages) {
      const prompt = humanText(messages[messages.length - 1]?.content);
      prompts.push(prompt);
      if (options.delayMs) await sleep(options.delayMs);
      const blocks = segmentIds(prompt).map((id) => {
        const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const inner =
          new RegExp(`<tsegment id="${escaped}"[^>]*>[\\s\\S]*?<curr_source>([\\s\\S]*?)</curr_source>`)
            .exec(prompt)?.[1] ?? '';
        return `<tblock id="${id}">译文：${inner.replace(/<[^>]+>/g, '')}</tblock>`;
      });
      return new AIMessage({
        content: blocks.join('\n'),
        usage_metadata: { input_tokens: 90, output_tokens: 30, total_tokens: 120 },
      });
    },
  });
  return { prompts, factory };
}

interface ManualLite {
  id: string;
  name: string;
  rootDir: string;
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

async function createSourceManual(app: App): Promise<ManualLite> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/manuals',
    headers: ADMIN,
    payload: {
      mode: 'import',
      name: 'Source Manual',
      initGit: true,
      files: [
        { path: ROOT_MAP, content: rootMap() },
        { path: TASK, content: TASK_SOURCE },
        { path: CONCEPT, content: CONCEPT_SOURCE },
        { path: LOGO, content: PNG_BASE64, encoding: 'base64' },
      ],
    },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { manual: ManualLite }).manual;
}

async function createLink(app: App, sourceManualId: string): Promise<LinkLite> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/translation/links',
    headers: WRITER_A,
    payload: {
      sourceManualId,
      targetLang: 'zh-CN',
      // Reviewer assignment is orthogonal to the dual-AI loop / DITA-OT gate.
      options: {
        aiReviewEnabled: false,
        ditaOtStrictEnabled: false,
        maxQaRepairRounds: 0,
        autoTranslateEnabled: false,
      },
    },
  });
  expect(response.statusCode).toBe(201);
  return (response.json() as { link: LinkLite }).link;
}

interface JobItem {
  id: string;
  jobId: string;
  sourcePath: string;
  targetPath: string;
  status: string;
  reviewerId: string | null;
  error: string | null;
}

interface JobSnapshot {
  job: { id: string; status: string; totalItems: number };
  items: JobItem[];
}

async function enqueueJob(
  app: App,
  linkId: string,
  paths: string[],
  reviewerId?: string,
): Promise<JobSnapshot> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/translation/jobs',
    headers: WRITER_A,
    payload: { linkId, paths, ...(reviewerId ? { reviewerId } : {}) },
  });
  expect(created.statusCode).toBe(201);
  return created.json() as JobSnapshot;
}

async function awaitJob(app: App, jobId: string): Promise<JobSnapshot> {
  const deadline = Date.now() + 20_000;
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
    if (Date.now() > deadline) throw new Error(`job ${jobId} stuck in ${snapshot.job.status}`);
    await sleep(20);
  }
}

async function runJob(app: App, linkId: string, paths: string[], reviewerId?: string): Promise<JobSnapshot> {
  const snapshot = await enqueueJob(app, linkId, paths, reviewerId);
  return await awaitJob(app, snapshot.job.id);
}

interface FileStateLite {
  sourcePath: string;
  targetPath: string;
  status: string;
  reviewer: { userId: string; userName: string } | null;
  activeItem: { id: string; status: string; reviewerId: string | null } | null;
}

async function fileStates(
  app: App,
  linkId: string,
  headers: Record<string, string> = ADMIN,
): Promise<FileStateLite[]> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/translation/links/${linkId}/files`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { files: FileStateLite[] }).files;
}

function stateOf(files: FileStateLite[], sourcePath: string): FileStateLite | undefined {
  return files.find((file) => file.sourcePath === sourcePath);
}

async function assignLinkReviewer(
  app: App,
  linkId: string,
  payload: { paths: string[]; reviewerId: string | null },
  headers: Record<string, string> = WRITER_A,
) {
  return await app.inject({
    method: 'PATCH',
    url: `/api/translation/links/${linkId}/reviewer`,
    headers,
    payload,
  });
}

async function assignItemReviewer(
  app: App,
  itemId: string,
  reviewerId: string | null,
  headers: Record<string, string> = WRITER_A,
) {
  return await app.inject({
    method: 'PATCH',
    url: `/api/translation/items/${itemId}/assign`,
    headers,
    payload: { reviewerId },
  });
}

interface ReviewPayloadLite {
  item: JobItem;
  sourcePath: string;
  targetPath: string;
  proposedXml: string;
  segments: Array<{ segmentId: string }>;
}

async function getReview(
  app: App,
  itemId: string,
  headers: Record<string, string> = WRITER_A,
): Promise<ReviewPayloadLite> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/translation/items/${itemId}/review`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as ReviewPayloadLite;
}

function fileStateRow(
  dbPath: string,
  linkId: string,
  sourcePath: string,
): { status: string; reviewer_id: string | null } | undefined {
  return sqliteRows<{ status: string; reviewer_id: string | null }>(
    dbPath,
    'select status, reviewer_id from translation_file_states where link_id = ? and source_path = ?',
    [linkId, sourcePath],
  )[0];
}

function jobOptions(dbPath: string, jobId: string): Record<string, unknown> {
  const row = sqliteRows<{ options_json: string }>(
    dbPath,
    'select options_json from translation_jobs where id = ?',
    [jobId],
  )[0];
  expect(row).toBeDefined();
  return JSON.parse(row!.options_json) as Record<string, unknown>;
}

/* ------------------------------- SSE client -------------------------------- */

interface SseEvent {
  event: string;
  data: string;
}

interface SseClient {
  next(timeoutMs?: number): Promise<SseEvent | null>;
  close(): Promise<void>;
}

async function openSse(
  url: string,
  headers: Record<string, string>,
): Promise<SseClient> {
  const controller = new AbortController();
  const response = await fetch(url, { headers, signal: controller.signal });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const readEvent = async (): Promise<SseEvent | null> => {
    for (;;) {
      const split = buffer.indexOf('\n\n');
      if (split >= 0) {
        const raw = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        const event = /^event: (.+)$/m.exec(raw)?.[1];
        const data = /^data: (.+)$/m.exec(raw)?.[1];
        if (event && data) return { event, data };
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) return null;
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };

  return {
    next: async (timeoutMs = 10_000) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          readEvent(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('SSE event timed out')), timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    close: async () => {
      controller.abort();
      await reader.cancel().catch(() => undefined);
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Lifecycle                                                                   */
/* -------------------------------------------------------------------------- */

let cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanup.reverse()) await dispose();
  cleanup = [];
});

function boot(options: { delayMs?: number } = {}) {
  const model = translationModel(options);
  const fixture = makeFixture();
  const app = createApp(fixture, model.factory);
  cleanup.push(async () => {
    await app.close();
    rmSync(fixture.root, { recursive: true, force: true });
  });
  return { fixture, app, model };
}

/* -------------------------------------------------------------------------- */
/* Batch assignment                                                            */
/* -------------------------------------------------------------------------- */

describe('translation reviewer — file-level batch assignment', () => {
  it('assigns a reviewer to an already synced file and reports unknown paths as skipped', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id);

    const before = await fileStates(app, link.id);
    expect(stateOf(before, LOGO)?.status).toBe('synced');

    const response = await assignLinkReviewer(app, link.id, {
      paths: [LOGO, 'topics/does-not-exist.dita'],
      reviewerId: CHEN,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      assigned: [LOGO],
      skipped: ['topics/does-not-exist.dita'],
      reviewerId: CHEN,
    });

    // Soft assignment: the workflow status is untouched.
    const after = await fileStates(app, link.id);
    const logo = stateOf(after, LOGO);
    expect(logo?.status).toBe('synced');
    expect(logo?.reviewer).toEqual({ userId: CHEN, userName: '陈可欣' });
    expect(fileStateRow(fixture.dbPath, link.id, LOGO)?.reviewer_id).toBe(CHEN);
  });

  it('synchronises active queue items and emits item.updated over SSE', async () => {
    const { fixture, app } = boot({ delayMs: 150 });
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id);
    const created = await enqueueJob(app, link.id, [TASK, CONCEPT]);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const sse = await openSse(
      `${address}/api/translation/jobs/${created.job.id}/stream`,
      WRITER_A,
    );
    const snapshot = await sse.next();
    expect(snapshot?.event).toBe('job.snapshot');

    const assigned = await assignLinkReviewer(app, link.id, {
      paths: [TASK, CONCEPT],
      reviewerId: CHEN,
    });
    expect(assigned.statusCode).toBe(200);
    expect((assigned.json() as { assigned: string[] }).assigned.sort()).toEqual([TASK, CONCEPT].sort());

    let reviewerEvent: { id: string; reviewerId: string | null } | null = null;
    for (;;) {
      const event = await sse.next(15_000);
      if (!event) break;
      if (event.event !== 'item.updated') continue;
      const data = JSON.parse(event.data) as { id: string; reviewerId: string | null };
      if (data.reviewerId === CHEN) {
        reviewerEvent = data;
        break;
      }
    }
    await sse.close();
    expect(reviewerEvent).not.toBeNull();

    const finished = await awaitJob(app, created.job.id);
    expect(finished.items.map((item) => item.reviewerId)).toEqual([CHEN, CHEN]);
    const files = await fileStates(app, link.id);
    expect(stateOf(files, TASK)?.reviewer?.userName).toBe('陈可欣');
    expect(fileStateRow(fixture.dbPath, link.id, CONCEPT)?.reviewer_id).toBe(CHEN);
  });

  it('rejects viewers (403), unknown reviewers (404) and an empty path list (400)', async () => {
    const { app } = boot();
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id);

    const viewer = await assignLinkReviewer(
      app,
      link.id,
      { paths: [TASK], reviewerId: CHEN },
      VIEWER,
    );
    expect(viewer.statusCode).toBe(403);

    const unknown = await assignLinkReviewer(app, link.id, {
      paths: [TASK],
      reviewerId: 'u-nobody',
    });
    expect(unknown.statusCode).toBe(404);

    const empty = await assignLinkReviewer(app, link.id, { paths: [], reviewerId: CHEN });
    expect(empty.statusCode).toBe(400);

    const missingLink = await assignLinkReviewer(app, 'link-nope', {
      paths: [TASK],
      reviewerId: CHEN,
    });
    expect(missingLink.statusCode).toBe(404);

    const uncleared = await assignLinkReviewer(app, link.id, {
      paths: [TASK],
      reviewerId: null,
    });
    expect(uncleared.statusCode).toBe(200);
  });
});

/* -------------------------------------------------------------------------- */
/* Single assignment / automatic claim                                         */
/* -------------------------------------------------------------------------- */

describe('translation reviewer — single item assignment and automatic claims', () => {
  it('writes the reviewer back to the file row when one queue item is assigned', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id);
    const snapshot = await runJob(app, link.id, [TASK]);
    const item = snapshot.items[0]!;
    expect(item.status).toBe('ready_for_review');
    expect(stateOf(await fileStates(app, link.id), TASK)?.reviewer).toBeNull();
    const statusBefore = stateOf(await fileStates(app, link.id), TASK)?.status;

    const assigned = await assignItemReviewer(app, item.id, CHEN);
    expect(assigned.statusCode).toBe(200);
    expect((assigned.json() as { item: JobItem }).item.reviewerId).toBe(CHEN);

    const files = await fileStates(app, link.id);
    expect(stateOf(files, TASK)?.reviewer).toEqual({ userId: CHEN, userName: '陈可欣' });
    expect(stateOf(files, TASK)?.status).toBe(statusBefore);
    expect(fileStateRow(fixture.dbPath, link.id, TASK)?.reviewer_id).toBe(CHEN);

    const cleared = await assignItemReviewer(app, item.id, null);
    expect(cleared.statusCode).toBe(200);
    expect(stateOf(await fileStates(app, link.id), TASK)?.reviewer).toBeNull();
    expect(fileStateRow(fixture.dbPath, link.id, TASK)?.reviewer_id).toBeNull();
  });

  it('claims the reviewer on the file row when a reviewer opens the proposal', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id);
    const snapshot = await runJob(app, link.id, [TASK]);
    const item = snapshot.items[0]!;
    expect(item.status).toBe('ready_for_review');
    expect(item.reviewerId).toBeNull();
    expect(fileStateRow(fixture.dbPath, link.id, TASK)?.reviewer_id).toBeNull();

    const payload = await getReview(app, item.id, WRITER_A);
    expect(payload.item.status).toBe('in_review');
    expect(payload.item.reviewerId).toBe(LIN);

    expect(fileStateRow(fixture.dbPath, link.id, TASK)?.reviewer_id).toBe(LIN);
    const files = await fileStates(app, link.id);
    expect(stateOf(files, TASK)?.reviewer).toEqual({ userId: LIN, userName: '林知远' });
    expect(stateOf(files, TASK)?.status).toBe('in_review');
  });

  it('keeps the file reviewer when edits are saved and when the draft is applied', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id);
    const taskJob = await runJob(app, link.id, [TASK]);
    const taskItem = taskJob.items[0]!;

    // `saveReviewEdits` runs without a prior GET, so the claim happens right there.
    const saved = await app.inject({
      method: 'PUT',
      url: `/api/translation/items/${taskItem.id}/review`,
      headers: WRITER_B,
      payload: { proposedXml: TASK_EDITED },
    });
    expect(saved.statusCode).toBe(200);
    const savedPayload = saved.json() as ReviewPayloadLite;
    expect(savedPayload.item.reviewerId).toBe(CHEN);
    expect(fileStateRow(fixture.dbPath, link.id, TASK)?.reviewer_id).toBe(CHEN);
    expect(stateOf(await fileStates(app, link.id), TASK)?.status).toBe('in_review');

    // `applyToDraft` claims and moves the file row to `draft_ready` in the same write.
    const conceptJob = await runJob(app, link.id, [CONCEPT]);
    const conceptItem = conceptJob.items[0]!;
    const applied = await app.inject({
      method: 'POST',
      url: `/api/translation/items/${conceptItem.id}/apply-draft`,
      headers: WRITER_B,
    });
    expect(applied.statusCode).toBe(200);
    const appliedBody = applied.json() as { item: JobItem };
    expect(appliedBody.item.status).toBe('approved_draft');
    expect(appliedBody.item.reviewerId).toBe(CHEN);

    const concept = stateOf(await fileStates(app, link.id), CONCEPT);
    expect(concept?.status).toBe('draft_ready');
    expect(concept?.reviewer).toEqual({ userId: CHEN, userName: '陈可欣' });
    expect(fileStateRow(fixture.dbPath, link.id, CONCEPT)?.reviewer_id).toBe(CHEN);
  });
});

/* -------------------------------------------------------------------------- */
/* Enqueue inheritance                                                         */
/* -------------------------------------------------------------------------- */

describe('translation reviewer — enqueue inheritance', () => {
  it('inherits a pre-assigned file reviewer and lets a task-level reviewer override it', async () => {
    const { fixture, app } = boot();
    const source = await createSourceManual(app);
    const link = await createLink(app, source.id);

    const preAssigned = await assignLinkReviewer(app, link.id, {
      paths: [TASK],
      reviewerId: LIN,
    });
    expect(preAssigned.statusCode).toBe(200);

    // No task-level reviewer: the new item inherits the file-level pre-assignment.
    const inherited = await runJob(app, link.id, [TASK]);
    expect(inherited.items[0]?.reviewerId).toBe(LIN);
    expect(fileStateRow(fixture.dbPath, link.id, TASK)?.reviewer_id).toBe(LIN);
    // The job options keep the task-level value only — inheritance must not pollute them.
    expect(jobOptions(fixture.dbPath, inherited.job.id)).not.toHaveProperty('reviewerId');

    // An explicit task-level reviewer wins and is reflected on the file row.
    const overridden = await runJob(app, link.id, [TASK], CHEN);
    expect(overridden.items[0]?.reviewerId).toBe(CHEN);
    expect(fileStateRow(fixture.dbPath, link.id, TASK)?.reviewer_id).toBe(CHEN);
    expect(jobOptions(fixture.dbPath, overridden.job.id).reviewerId).toBe(CHEN);
  });
});
