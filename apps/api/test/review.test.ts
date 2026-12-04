import { execSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import { openDatabase } from '../src/db/client.js';
import { reviewReplies, reviewThreads } from '../src/db/schema.js';

/**
 * Phase 24 Stage 2 — SME review threads over `/api/review/*`.
 *
 * The contract under test:
 * - every role (including `viewer`) may comment, and **nothing** here touches Git, `file_locks`
 *   or `working_drafts` — a reviewer annotates a topic without checking it out;
 * - `@mention` scanning, `summary`, branch isolation, role checks and rename/purge cascades.
 */

const SAMPLE_ROOT = path.resolve(__dirname, '../../../samples/demo-dita-project');
const TOPIC = 'tasks/create-map-structure.dita';
const TOPIC_B = 'references/publish-themes.dita';

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER = { 'x-dita-user-id': 'u-writer-lin' };
const VIEWER = { 'x-dita-user-id': 'u-viewer-zhou' };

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
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-review-'));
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
    dbPath: path.join(root, 'review.sqlite'),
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

interface ThreadView {
  id: string;
  manualId: string;
  branch: string;
  filePath: string;
  status: 'open' | 'resolved';
  anchor: { structuralPath: string; textQuote: string; elementId?: string };
  body: string;
  suggestedText: string | null;
  mentionedUserIds: string[];
  mentionedMe: boolean;
  author: { id: string; displayName: string; color: string; initials: string; role: string } | null;
  resolvedByPerson: { id: string; displayName: string } | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  replies: {
    id: string;
    threadId: string;
    body: string;
    suggestedText: string | null;
    mentionedUserIds: string[];
    author: { id: string; displayName: string } | null;
    createdAt: string;
  }[];
}

interface Summary {
  totalOpen: number;
  mentionedMeOpen: number;
  byFile: Record<string, { open: number; mentionedMe: number }>;
}

function git(fixture: Fixture, args: string): string {
  return execSync(`git ${args}`, { cwd: fixture.projectDir, encoding: 'utf8' }).trim();
}

async function bootstrap(app: App, fixture: Fixture): Promise<{ manualId: string; name: string }> {
  const init = await app.inject({ method: 'POST', url: '/api/git/init', headers: ADMIN });
  expect(init.statusCode).toBe(200);
  const manuals = await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN });
  expect(manuals.statusCode).toBe(200);
  const body = manuals.json() as { manuals: { id: string; rootDir: string; name: string }[] };
  const match = body.manuals.find((manual) => manual.rootDir === fixture.projectDir);
  expect(match).toBeTruthy();
  return { manualId: match!.id, name: match!.name };
}

function scoped(
  user: Record<string, string>,
  manualId: string,
  branch = 'main',
): Record<string, string> {
  return { ...user, 'x-dita-manual-id': manualId, 'x-dita-branch': branch };
}

const ANCHOR = {
  structuralPath: '/task/taskbody/p[1]',
  elementId: 'de-p-1',
  textQuote: 'The map structure defines the deliverable.',
};

async function createThread(
  app: App,
  headers: Record<string, string>,
  payload: Record<string, unknown> = {},
) {
  return app.inject({
    method: 'POST',
    url: '/api/review/threads',
    headers,
    payload: {
      filePath: TOPIC,
      anchor: ANCHOR,
      body: 'Please tighten this paragraph.',
      ...payload,
    },
  });
}

async function listThreads(app: App, headers: Record<string, string>, query = '') {
  const response = await app.inject({
    method: 'GET',
    url: `/api/review/threads${query}`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { threads: ThreadView[] }).threads;
}

async function summary(app: App, headers: Record<string, string>): Promise<Summary> {
  const response = await app.inject({ method: 'GET', url: '/api/review/summary', headers });
  expect(response.statusCode).toBe(200);
  return (response.json() as { summary: Summary }).summary;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------------------- */
/* API-1: viewer CRUD without any Git / lock / draft side effect               */
/* -------------------------------------------------------------------------- */

describe('review threads: viewer participation', () => {
  it('lets a viewer open and reply to a thread without touching workDir, locks or drafts', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const { manualId } = await bootstrap(app, fixture);
    const headBefore = git(fixture, 'rev-parse HEAD');

    const headers = scoped(VIEWER, manualId);
    const created = await createThread(app, headers, {
      body: '请 @林知远 和 @u-admin 看一下这段。',
      suggestedText: 'The map structure defines the deliverable scope.',
    });
    expect(created.statusCode).toBe(201);
    const thread = (created.json() as { thread: ThreadView }).thread;
    expect(thread.id.startsWith('rt-')).toBe(true);
    expect(thread.status).toBe('open');
    expect(thread.author).toMatchObject({
      id: 'u-viewer-zhou',
      displayName: '周怀安',
      role: 'viewer',
    });
    expect(thread.anchor).toEqual(ANCHOR);
    expect(thread.suggestedText).toBe('The map structure defines the deliverable scope.');
    // `@<displayName>` and `@<userId>` both resolve, sorted by id.
    expect(thread.mentionedUserIds).toEqual(['u-admin', 'u-writer-lin']);

    const replied = await app.inject({
      method: 'POST',
      url: `/api/review/threads/${thread.id}/replies`,
      headers: scoped(WRITER, manualId),
      payload: { body: '同意，@周怀安 我改一下。' },
    });
    expect(replied.statusCode).toBe(201);
    const reply = (replied.json() as { reply: ThreadView['replies'][number] }).reply;
    expect(reply.id.startsWith('rr-')).toBe(true);
    expect(reply.author?.id).toBe('u-writer-lin');
    expect(reply.mentionedUserIds).toEqual(['u-viewer-zhou']);

    const threads = await listThreads(app, headers);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.replies).toHaveLength(1);
    expect(threads[0]!.updatedAt >= threads[0]!.createdAt).toBe(true);
    // `mentionedMe` is computed per caller: the thread body mentions 林知远/u-admin, the reply
    // mentions the viewer.
    expect(threads[0]!.mentionedMe).toBe(false);
    expect((await listThreads(app, scoped(ADMIN, manualId)))[0]!.mentionedMe).toBe(true);
    expect((await listThreads(app, scoped(WRITER, manualId)))[0]!.mentionedMe).toBe(true);

    // Zero side effects: no commit, no dirty worktree, no locks, no drafts.
    expect(git(fixture, 'rev-parse HEAD')).toBe(headBefore);
    expect(git(fixture, 'status --porcelain')).toBe('');
    const locks = await app.inject({
      method: 'GET',
      url: '/api/locks',
      headers: scoped(VIEWER, manualId),
    });
    expect(locks.statusCode).toBe(200);
    expect(locks.json()).toMatchObject({ locks: [], drafts: [] });

    await app.close();
  });
});

/* -------------------------------------------------------------------------- */
/* API-2: summary + filters                                                    */
/* -------------------------------------------------------------------------- */

describe('review summary and filters', () => {
  it('counts open threads per file and per caller', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const { manualId } = await bootstrap(app, fixture);
    const viewer = scoped(VIEWER, manualId);

    const first = (await createThread(app, viewer, { body: 'Tighten @林知远' }))
      .json() as { thread: ThreadView };
    await createThread(app, viewer, {
      filePath: TOPIC_B,
      body: 'Second file, no mention.',
    });
    await createThread(app, scoped(ADMIN, manualId), {
      filePath: TOPIC_B,
      body: 'Admin thread mentioning @u-viewer-zhou',
    });

    const open = await summary(app, viewer);
    expect(open.totalOpen).toBe(3);
    expect(open.mentionedMeOpen).toBe(1);
    expect(open.byFile[TOPIC]).toEqual({ open: 1, mentionedMe: 0 });
    expect(open.byFile[TOPIC_B]).toEqual({ open: 2, mentionedMe: 1 });

    // Resolving removes it from the open summary but keeps the row.
    const resolved = await app.inject({
      method: 'PATCH',
      url: `/api/review/threads/${first.thread.id}`,
      headers: viewer,
      payload: { status: 'resolved' },
    });
    expect(resolved.statusCode).toBe(200);
    const resolvedThread = (resolved.json() as { thread: ThreadView }).thread;
    expect(resolvedThread.status).toBe('resolved');
    expect(resolvedThread.resolvedByPerson?.id).toBe('u-viewer-zhou');
    expect(resolvedThread.resolvedAt).not.toBeNull();

    const afterResolve = await summary(app, viewer);
    expect(afterResolve.totalOpen).toBe(2);
    expect(afterResolve.byFile[TOPIC]).toBeUndefined();

    expect((await listThreads(app, viewer, '?status=open')).length).toBe(2);
    expect((await listThreads(app, viewer, '?status=resolved')).length).toBe(1);
    expect((await listThreads(app, viewer, '?status=all')).length).toBe(3);
    expect((await listThreads(app, viewer, `?filePath=${encodeURIComponent(TOPIC_B)}`)).length).toBe(
      2,
    );
    const mine = await listThreads(app, viewer, '?mentionedMe=true');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.mentionedUserIds).toContain('u-viewer-zhou');
    expect(await listThreads(app, viewer, '?mentionedMe=false')).toHaveLength(2);

    await app.close();
  });
});

/* -------------------------------------------------------------------------- */
/* API-3: branch isolation                                                     */
/* -------------------------------------------------------------------------- */

describe('review threads: branch isolation', () => {
  it('keeps threads per (manual, branch)', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const { manualId } = await bootstrap(app, fixture);

    const branchResponse = await app.inject({
      method: 'POST',
      url: '/api/git/branches',
      headers: ADMIN,
      payload: { name: 'release-2.0' },
    });
    expect(branchResponse.statusCode).toBe(200);

    const mainThread = (await createThread(app, scoped(VIEWER, manualId, 'main')))
      .json() as { thread: ThreadView };
    const releaseThread = (
      await createThread(app, scoped(VIEWER, manualId, 'release-2.0'), {
        filePath: TOPIC_B,
        body: 'Release branch note.',
      })
    ).json() as { thread: ThreadView };

    expect(releaseThread.thread.branch).toBe('release-2.0');
    expect((await listThreads(app, scoped(VIEWER, manualId, 'main'))).map((t) => t.id)).toEqual([
      mainThread.thread.id,
    ]);
    expect(
      (await listThreads(app, scoped(VIEWER, manualId, 'release-2.0'))).map((t) => t.id),
    ).toEqual([releaseThread.thread.id]);

    // A thread of another branch is invisible to GET and unreachable by id (404, not 403).
    const crossBranch = await app.inject({
      method: 'GET',
      url: `/api/review/threads?filePath=${encodeURIComponent(TOPIC_B)}`,
      headers: scoped(VIEWER, manualId, 'main'),
    });
    expect((crossBranch.json() as { threads: ThreadView[] }).threads).toEqual([]);
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/review/threads/${releaseThread.thread.id}`,
      headers: scoped(VIEWER, manualId, 'main'),
      payload: { status: 'resolved' },
    });
    expect(patch.statusCode).toBe(404);

    expect((await summary(app, scoped(VIEWER, manualId, 'main'))).totalOpen).toBe(1);
    expect((await summary(app, scoped(VIEWER, manualId, 'release-2.0'))).totalOpen).toBe(1);

    await app.close();
  });
});

/* -------------------------------------------------------------------------- */
/* API-4: role permissions                                                     */
/* -------------------------------------------------------------------------- */

describe('review thread permissions', () => {
  it('restricts status changes, body edits and deletes to the documented roles', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const { manualId } = await bootstrap(app, fixture);
    const viewer = scoped(VIEWER, manualId);
    const writer = scoped(WRITER, manualId);
    const admin = scoped(ADMIN, manualId);

    const thread = (await createThread(app, viewer)).json() as { thread: ThreadView };

    // The author may always resolve their own thread (and re-open it again).
    const authorResolve = await app.inject({
      method: 'PATCH',
      url: `/api/review/threads/${thread.thread.id}`,
      headers: viewer,
      payload: { status: 'resolved' },
    });
    expect(authorResolve.statusCode).toBe(200);
    const resolvedThread = (authorResolve.json() as { thread: ThreadView }).thread;
    expect(resolvedThread.status).toBe('resolved');
    expect(resolvedThread.resolvedByPerson?.id).toBe('u-viewer-zhou');
    expect(resolvedThread.resolvedAt).not.toBeNull();

    const reopened = await app.inject({
      method: 'PATCH',
      url: `/api/review/threads/${thread.thread.id}`,
      headers: viewer,
      payload: { status: 'open' },
    });
    expect((reopened.json() as { thread: ThreadView }).thread.resolvedByPerson).toBeNull();

    // A writer may resolve anyone's thread; a plain viewer authoring nothing may not.
    const adminThread = (
      await createThread(app, admin, { filePath: TOPIC_B, body: 'Admin authored thread.' })
    ).json() as { thread: ThreadView };
    const writerResolve = await app.inject({
      method: 'PATCH',
      url: `/api/review/threads/${adminThread.thread.id}`,
      headers: writer,
      payload: { status: 'resolved' },
    });
    expect(writerResolve.statusCode).toBe(200);
    expect((writerResolve.json() as { thread: ThreadView }).thread.resolvedByPerson?.id).toBe(
      'u-writer-lin',
    );

    const viewerResolves = await app.inject({
      method: 'PATCH',
      url: `/api/review/threads/${adminThread.thread.id}`,
      headers: viewer,
      payload: { status: 'open' },
    });
    expect(viewerResolves.statusCode).toBe(403);

    // Body / suggested text edits are author-only.
    const writerEdit = await app.inject({
      method: 'PATCH',
      url: `/api/review/threads/${thread.thread.id}`,
      headers: writer,
      payload: { body: 'Rewritten by a writer.' },
    });
    expect(writerEdit.statusCode).toBe(403);
    expect((writerEdit.json() as { error: string }).error).toContain('批注作者');

    const authorEdit = await app.inject({
      method: 'PATCH',
      url: `/api/review/threads/${thread.thread.id}`,
      headers: viewer,
      payload: { body: 'Rewritten by the author.', suggestedText: 'New suggestion.' },
    });
    expect(authorEdit.statusCode).toBe(200);
    expect((authorEdit.json() as { thread: ThreadView }).thread).toMatchObject({
      body: 'Rewritten by the author.',
      suggestedText: 'New suggestion.',
    });

    // Replies: creator or admin may delete, everybody else is rejected.
    const reply = (
      await app.inject({
        method: 'POST',
        url: `/api/review/threads/${thread.thread.id}/replies`,
        headers: writer,
        payload: { body: 'Writer reply.' },
      })
    ).json() as { reply: ThreadView['replies'][number] };

    const viewerDeletesWriterReply = await app.inject({
      method: 'DELETE',
      url: `/api/review/replies/${reply.reply.id}`,
      headers: viewer,
    });
    expect(viewerDeletesWriterReply.statusCode).toBe(403);

    const adminDeletesReply = await app.inject({
      method: 'DELETE',
      url: `/api/review/replies/${reply.reply.id}`,
      headers: admin,
    });
    expect(adminDeletesReply.statusCode).toBe(200);
    expect((await listThreads(app, viewer, `?filePath=${encodeURIComponent(TOPIC)}`))[0]!.replies).toEqual(
      [],
    );

    // Admin may delete another author's thread; a writer may not.
    const writerDeletes = await app.inject({
      method: 'DELETE',
      url: `/api/review/threads/${thread.thread.id}`,
      headers: writer,
    });
    expect(writerDeletes.statusCode).toBe(403);

    const second = (await createThread(app, viewer, { body: 'Delete me.' }))
      .json() as { thread: ThreadView };
    const selfDelete = await app.inject({
      method: 'DELETE',
      url: `/api/review/threads/${second.thread.id}`,
      headers: viewer,
    });
    expect(selfDelete.statusCode).toBe(200);

    const third = (await createThread(app, viewer, { body: 'Admin deletes this.' }))
      .json() as { thread: ThreadView };
    const adminDelete = await app.inject({
      method: 'DELETE',
      url: `/api/review/threads/${third.thread.id}`,
      headers: admin,
    });
    expect(adminDelete.statusCode).toBe(200);
    expect(
      (await listThreads(app, viewer, `?filePath=${encodeURIComponent(TOPIC)}`)).map((t) => t.id),
    ).toEqual([thread.thread.id]);
    expect(
      (await listThreads(app, viewer, `?filePath=${encodeURIComponent(TOPIC_B)}`)).map(
        (t) => t.id,
      ),
    ).toEqual([adminThread.thread.id]);

    await app.close();
  });

  it('validates the request body', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const { manualId } = await bootstrap(app, fixture);

    const missingAnchor = await app.inject({
      method: 'POST',
      url: '/api/review/threads',
      headers: scoped(VIEWER, manualId),
      payload: { filePath: TOPIC, body: 'No anchor.' },
    });
    expect(missingAnchor.statusCode).toBe(400);

    const emptyBody = await createThread(app, scoped(VIEWER, manualId), { body: '   ' });
    expect(emptyBody.statusCode).toBe(400);

    const noOpPatch = await app.inject({
      method: 'PATCH',
      url: '/api/review/threads/does-not-exist',
      headers: scoped(VIEWER, manualId),
      payload: {},
    });
    expect(noOpPatch.statusCode).toBe(400);

    await app.close();
  });
});

/* -------------------------------------------------------------------------- */
/* API-5: rename sync + purge cascade                                          */
/* -------------------------------------------------------------------------- */

describe('review thread lifecycle hooks', () => {
  it('follows a committed draft rename', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const { manualId } = await bootstrap(app, fixture);
    const writer = scoped(WRITER, manualId);
    const viewer = scoped(VIEWER, manualId);

    const thread = (await createThread(app, viewer, { body: 'Follows the rename.' }))
      .json() as { thread: ThreadView };

    const checkout = await app.inject({
      method: 'POST',
      url: '/api/locks/checkout',
      headers: writer,
      payload: { path: TOPIC },
    });
    expect(checkout.statusCode).toBe(200);

    const renamed = await app.inject({
      method: 'POST',
      url: '/api/files/rename',
      headers: writer,
      payload: { fromPath: TOPIC, toPath: 'tasks/create-map-structure-renamed.dita' },
    });
    expect(renamed.statusCode).toBe(200);

    const checkin = await app.inject({
      method: 'POST',
      url: '/api/locks/checkin',
      headers: writer,
      payload: { paths: ['tasks/create-map-structure-renamed.dita'], message: 'chore: rename topic' },
    });
    expect(checkin.statusCode).toBe(200);

    const threads = await listThreads(app, viewer);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.id).toBe(thread.thread.id);
    expect(threads[0]!.filePath).toBe('tasks/create-map-structure-renamed.dita');
    expect(
      await listThreads(app, viewer, `?filePath=${encodeURIComponent(TOPIC)}`),
    ).toEqual([]);

    await app.close();
  });

  it('deletes threads and replies when a manual is purged', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await bootstrap(app, fixture);

    // The seeded sample is builtin (never purgeable), so the cascade is exercised on a manual
    // created through the public API.
    const created = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: ADMIN,
      payload: {
        mode: 'import',
        name: 'Review Purge Manual',
        initGit: true,
        sourceLang: 'en-US',
        files: [
          {
            path: 'product.ditamap',
            content: '<?xml version="1.0" encoding="UTF-8"?>\n<map id="pm"><title>PM</title><topicref href="guide.dita"/></map>\n',
          },
          {
            path: 'guide.dita',
            content:
              '<?xml version="1.0" encoding="UTF-8"?>\n<topic id="guide"><title>Guide</title><body><p>Body.</p></body></topic>\n',
          },
        ],
      },
    });
    expect(created.statusCode).toBe(200);
    const manual = (created.json() as { manual: { id: string; name: string } }).manual;

    const thread = (
      await createThread(app, scoped(VIEWER, manual.id), {
        filePath: 'guide.dita',
        body: 'Purge me @林知远',
      })
    ).json() as { thread: ThreadView };
    await app.inject({
      method: 'POST',
      url: `/api/review/threads/${thread.thread.id}/replies`,
      headers: scoped(WRITER, manual.id),
      payload: { body: 'A reply that must disappear with the manual.' },
    });

    const db = openDatabase(fixture.dbPath);
    expect(db.db.select().from(reviewThreads).all()).toHaveLength(1);
    expect(db.db.select().from(reviewReplies).all()).toHaveLength(1);
    db.close();

    // A viewer may never purge; the admin confirm-name purge removes the rows atomically.
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/manuals/${manual.id}/purge`,
      headers: VIEWER,
      payload: { confirmName: manual.name },
    });
    expect(forbidden.statusCode).toBe(403);

    const purged = await app.inject({
      method: 'POST',
      url: `/api/manuals/${manual.id}/purge`,
      headers: ADMIN,
      payload: { confirmName: manual.name },
    });
    expect(purged.statusCode).toBe(200);

    const check = openDatabase(fixture.dbPath);
    expect(check.db.select().from(reviewThreads).all()).toEqual([]);
    expect(check.db.select().from(reviewReplies).all()).toEqual([]);
    check.close();

    await app.close();
  });
});
