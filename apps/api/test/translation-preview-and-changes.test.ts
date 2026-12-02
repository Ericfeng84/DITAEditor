import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import type { TranslationFileStateView } from '../src/modules/translation/types.js';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER_A = { 'x-dita-user-id': 'u-writer-lin' };
const VIEWER = { 'x-dita-user-id': 'u-viewer-zhou' };

const ROOT_MAP = 'product-manual.ditamap';
const DITAVAL = 'filters/product.ditaval';
const TASK = 'topics/install.dita';
const CONCEPT = 'topics/concept-overview.dita';
const RETIRE = 'topics/retire.dita';
const RETIRE_RENAMED = 'topics/retire-legacy.dita';
const LOGO = 'images/logo.png';

// 1×1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const TASK_TITLE_V1 = 'Getting Started';
const TASK_TITLE_V2 = 'Getting Started Fast';

function taskSource(title: string, secondStep = 'Run the installer as an administrator.'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">
<task id="install" xml:lang="en-US">
  <title>${title}</title>
  <taskbody>
    <steps>
      <step><cmd>Download the installer package.</cmd></step>
      <step><cmd>${secondStep}</cmd></step>
    </steps>
  </taskbody>
</task>
`;
}

/** Three paragraphs; V2 edits the second and drops the third (a real deleted segment). */
const CONCEPT_V1 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept-overview" xml:lang="en-US">
  <title>Configure Devices</title>
  <conbody>
    <p>Alpha device guideline.</p>
    <p>Beta device guideline.</p>
    <p>Gamma device guideline.</p>
  </conbody>
</concept>
`;

const CONCEPT_V2 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept-overview" xml:lang="en-US">
  <title>Configure Devices</title>
  <conbody>
    <p>Alpha device guideline.</p>
    <p>Beta device guideline updated.</p>
  </conbody>
</concept>
`;

const CONCEPT_TARGET_V0 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept-overview" xml:lang="zh-CN">
  <title>配置设备</title>
  <conbody>
    <p>Alpha 设备指南。</p>
    <p>Beta 设备指南。</p>
    <p>Gamma 设备指南。</p>
  </conbody>
</concept>
`;

function rootMap(lang = 'en-US'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="product-manual" xml:lang="${lang}">
  <title>Product Manual</title>
  <topicref href="${TASK}"/>
  <topicref href="${CONCEPT}"/>
  <topicref href="${RETIRE}"/>
</map>
`;
}

function retireSource(lang = 'en-US'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="retire" xml:lang="${lang}">
  <title>Retire Legacy Nodes</title>
  <body><p>Retiring a node frees its license.</p></body>
</topic>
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
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-translation-preview-'));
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

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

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

function worktreeCount(cwd: string): number {
  return git(cwd, 'worktree list --porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree ')).length;
}

function sqliteRun(dbPath: string, sql: string, params: unknown[] = []): void {
  const db = new Database(dbPath);
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

interface ManualLite {
  id: string;
  name: string;
  rootDir: string;
  sourceLang?: string | null;
}

interface LinkLite {
  id: string;
  sourceManualId: string;
  sourceBranch: string;
  targetManualId: string;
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
        { path: DITAVAL, content: DITAVAL_XML },
        { path: TASK, content: taskSource(TASK_TITLE_V1) },
        { path: CONCEPT, content: CONCEPT_V1 },
        { path: RETIRE, content: retireSource() },
        { path: LOGO, content: PNG_BASE64, encoding: 'base64' as const },
      ],
    },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { manual: ManualLite }).manual;
}

async function seedLink(app: App): Promise<{ source: ManualLite; link: LinkLite }> {
  const source = await createSourceManual(app);
  const response = await app.inject({
    method: 'POST',
    url: '/api/translation/links',
    headers: WRITER_A,
    payload: {
      sourceManualId: source.id,
      targetLang: 'zh-CN',
      options: {
        aiReviewEnabled: false,
        ditaOtStrictEnabled: false,
        maxQaRepairRounds: 0,
        autoTranslateEnabled: false,
      },
    },
  });
  expect(response.statusCode).toBe(201);
  return { source, link: (response.json() as { link: LinkLite }).link };
}

async function scan(app: App, linkId: string) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/translation/links/${linkId}/scan`,
    headers: WRITER_A,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as { files: TranslationFileStateView[] };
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

interface FilesResponse {
  files: TranslationFileStateView[];
  counts: { total: number; progressPercent: number };
  sourceChangesAhead: number;
}

async function listFiles(
  app: App,
  linkId: string,
  query = '',
  headers: Record<string, string> = WRITER_A,
): Promise<FilesResponse> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/translation/links/${linkId}/files${query}`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as FilesResponse;
}

interface PreviewResponse {
  file: TranslationFileStateView;
  mode: string;
  sourceTitle: string | null;
  targetTitle: string | null;
  changeStats: {
    total: number;
    unchanged: number;
    modified: number;
    added: number;
    deleted: number;
    protected: number;
    reused: number;
    translated: number;
  };
  segments: Array<{
    segmentId: string;
    changeKind: string;
    prevSourceText: string | null;
    currSourceText: string;
    targetXml: string | null;
    targetText: string | null;
    qaIssues: Array<{ message: string }>;
    aiIssues: Array<{ message: string }>;
  }>;
  deletedSegments: Array<{ segmentId: string; prevSourceXml: string }>;
  commits: Array<{ hash: string; message: string }>;
  qaReport: { errorCount: number } | null;
  aiReview: { verdict: string } | null;
  ditaOtReport: { status: string } | null;
  lock: unknown;
  assetPreview?: {
    sourceUrl: string;
    targetUrl: string | null;
    sourceBytes: number | null;
    targetBytes: number | null;
    localizedOverride: boolean;
    isSvg: boolean;
  } | null;
  metadataDiff?: string | null;
}

async function getPreview(
  app: App,
  linkId: string,
  sourcePath: string | null,
  headers: Record<string, string> = WRITER_A,
): Promise<PreviewResponse> {
  const query = sourcePath === null ? '' : `?path=${encodeURIComponent(sourcePath)}`;
  const response = await app.inject({
    method: 'GET',
    url: `/api/translation/links/${linkId}/files/preview${query}`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as PreviewResponse;
}

interface ChangesResponse {
  linkId: string;
  sourceBranch: string;
  sourceHead: string | null;
  baseCommit: string | null;
  commitsAhead: number;
  commits: Array<{
    hash: string;
    shortHash: string;
    authorName: string;
    date: string;
    message: string;
    affectedFiles: Array<{
      path: string;
      changeType: string;
      fileKind: string | null;
      translationStatus: string | null;
    }>;
  }>;
}

async function listChanges(
  app: App,
  linkId: string,
  query = '',
  headers: Record<string, string> = WRITER_A,
): Promise<ChangesResponse> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/translation/links/${linkId}/changes${query}`,
    headers,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as ChangesResponse;
}

function seedReviewItem(
  dbPath: string,
  input: { linkId: string; sourcePath: string; targetPath: string; sourceCommit: string | null },
): void {
  const segments = [
    {
      segmentId: 'install[0]/title[0]',
      changeKind: 'unchanged',
      elementTag: 'title',
      elementId: '',
      structuralPath: 'install[0]/title[0]',
      currSourceXml: `<title>${TASK_TITLE_V1}</title>`,
      currSourceText: TASK_TITLE_V1,
      sourceContentHash: 'hash-title',
      protected: false,
      prevSourceXml: `<title>${TASK_TITLE_V1}</title>`,
      prevSourceText: TASK_TITLE_V1,
      prevTargetXml: '<title>快速入门</title>',
      prevTargetText: '快速入门',
      proposedTargetXml: '<title>快速入门</title>',
      proposedTargetText: '快速入门',
    },
    {
      segmentId: 'install[0]/taskbody[0]/steps[0]/step[1]/cmd[0]',
      changeKind: 'modified',
      elementTag: 'cmd',
      elementId: '',
      structuralPath: 'install[0]/taskbody[0]/steps[0]/step[1]/cmd[0]',
      currSourceXml: '<cmd>Run the signed installer as an administrator.</cmd>',
      currSourceText: 'Run the signed installer as an administrator.',
      sourceContentHash: 'hash-step-2',
      protected: false,
      prevSourceXml: '<cmd>Run the installer as an administrator.</cmd>',
      prevSourceText: 'Run the installer as an administrator.',
      prevTargetXml: '<cmd>以管理员身份运行安装程序。</cmd>',
      prevTargetText: '以管理员身份运行安装程序。',
      proposedTargetXml: '<cmd>以管理员身份运行已签名安装程序。</cmd>',
      proposedTargetText: '以管理员身份运行已签名安装程序。',
    },
  ];
  const qaReport = {
    issues: [
      {
        code: 'term.forbidden',
        severity: 'error',
        segmentId: 'install[0]/taskbody[0]/steps[0]/step[1]/cmd[0]',
        message: 'Forbidden glossary target used',
      },
    ],
    errorCount: 1,
    warningCount: 0,
    checkedSegments: 2,
  };
  const aiReview = {
    verdict: 'revise',
    model: 'review-model',
    isDedicatedModel: false,
    summary: 'One segment needs a glossary check.',
    reviewRounds: 1,
    qaRepairRounds: 1,
    repairedSegments: 2,
    initialQaErrors: 2,
    remainingQaErrors: 1,
    issues: [
      {
        segmentId: 'install[0]/taskbody[0]/steps[0]/step[1]/cmd[0]',
        severity: 'warning',
        category: 'accuracy',
        message: 'Double-check the installer wording',
        suggestion: 'Use 安装程序',
      },
    ],
    updatedAt: new Date().toISOString(),
  };
  const ditaOtReport = {
    status: 'passed',
    repaired: false,
    repairAttempts: 0,
    errorCount: 0,
    warningCount: 1,
    diagnostics: [],
    updatedAt: new Date().toISOString(),
  };
  const now = Date.now();
  sqliteRun(
    dbPath,
    `insert into translation_items
       (id, job_id, link_id, source_path, target_path, status, mode_used, source_commit, prev_source_commit,
        reviewer_id, proposed_xml, segments_json, qa_report_json, ai_review_json, dita_ot_report_json,
        reused_segments, translated_segments, retry_count, error, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'item-preview-1',
      'job-preview-1',
      input.linkId,
      input.sourcePath,
      input.targetPath,
      'in_review',
      'incremental',
      input.sourceCommit,
      input.sourceCommit,
      'u-writer-lin',
      '<task/>',
      JSON.stringify(segments),
      JSON.stringify(qaReport),
      JSON.stringify(aiReview),
      JSON.stringify(ditaOtReport),
      1,
      1,
      0,
      'QA error remains on one segment',
      now,
    ],
  );
  sqliteRun(
    dbPath,
    'update translation_file_states set status = ?, updated_at = ? where link_id = ? and source_path = ?',
    ['in_review', now, input.linkId, input.sourcePath],
  );
}

function seedCheckedInItem(
  dbPath: string,
  input: {
    id: string;
    linkId: string;
    sourcePath: string;
    targetPath: string;
    sourceCommit: string;
    /** Segment ids of the *already translated* revision; they must not leak into an S0→S1 delta. */
    segmentIds: string[];
    reusedSegments: number;
    translatedSegments: number;
  },
): void {
  const segments = input.segmentIds.map((segmentId) => ({
    segmentId,
    changeKind: 'added',
    elementTag: 'p',
    elementId: '',
    structuralPath: segmentId,
    currSourceXml: '<p>Old revision text.</p>',
    currSourceText: 'Old revision text.',
    sourceContentHash: `hash-${segmentId}`,
    protected: false,
    prevSourceXml: null,
    prevSourceText: null,
    prevTargetXml: '<p>旧版本译文。</p>',
    prevTargetText: '旧版本译文。',
    proposedTargetXml: '<p>旧版本译文。</p>',
    proposedTargetText: '旧版本译文。',
  }));
  // A historical report on purpose: the payload may keep it, but its segment ids belong to the
  // old revision and must never label the segments of a fresh delta.
  const qaReport = {
    issues: [
      {
        code: 'term.forbidden',
        severity: 'error',
        segmentId: input.segmentIds[0] ?? 'stale-segment',
        message: 'Forbidden glossary target used',
      },
    ],
    errorCount: 1,
    warningCount: 0,
    checkedSegments: segments.length,
  };
  const now = Date.now();
  sqliteRun(
    dbPath,
    `insert into translation_items
       (id, job_id, link_id, source_path, target_path, status, mode_used, source_commit, prev_source_commit,
        reviewer_id, proposed_xml, segments_json, qa_report_json, ai_review_json, dita_ot_report_json,
        reused_segments, translated_segments, retry_count, error, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      'job-checked-in-old',
      input.linkId,
      input.sourcePath,
      input.targetPath,
      'checked_in',
      'initial',
      input.sourceCommit,
      input.sourceCommit,
      'u-writer-lin',
      '<concept/>',
      JSON.stringify(segments),
      JSON.stringify(qaReport),
      null,
      null,
      input.reusedSegments,
      input.translatedSegments,
      0,
      null,
      now,
    ],
  );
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
/* Enriched file list                                                          */
/* -------------------------------------------------------------------------- */

describe('Phase 20 — enriched GET /files', () => {
  it('adds sourceTitle, changeSummary, qualitySummary and sourceChangesAhead', async () => {
    const { app } = boot();
    const { link } = await seedLink(app);

    const body = await listFiles(app, link.id);
    expect(body.sourceChangesAhead).toBe(0);
    expect(body.files.length).toBeGreaterThan(0);

    const task = body.files.find((file) => file.sourcePath === TASK);
    expect(task?.status).toBe('untranslated');
    expect(task?.sourceTitle).toBe(TASK_TITLE_V1);
    expect(task?.changeSummary).toEqual({ kind: 'untranslated', totalSegments: expect.any(Number) });
    expect(task?.changeSummary?.totalSegments).toBeGreaterThan(0);
    // No workflow item yet: no quality card and no failure signal.
    expect(task?.qualitySummary ?? null).toBeNull();

    const ditaval = body.files.find((file) => file.sourcePath === DITAVAL);
    expect(ditaval?.status).toBe('synced');
    expect(ditaval?.changeSummary).toEqual({ kind: 'structural' });

    const logo = body.files.find((file) => file.sourcePath === LOGO);
    expect(logo?.status).toBe('synced');
    expect(logo?.changeSummary ?? null).toBeNull();
  });

  it('matches the search query against the DITA title, not only the paths', async () => {
    const { app } = boot();
    const { link } = await seedLink(app);

    // "Devices" only exists in `Configure Devices`, never in a path.
    const byTitle = await listFiles(app, link.id, '?q=Devices');
    expect(byTitle.files.map((file) => file.sourcePath)).toEqual([CONCEPT]);

    const byPath = await listFiles(app, link.id, '?q=retire');
    expect(byPath.files.map((file) => file.sourcePath)).toEqual([RETIRE]);
  });

  it('serves cached titles and invalidates them when the source blob changes', async () => {
    const { app } = boot();
    const { source, link } = await seedLink(app);

    const first = await listFiles(app, link.id);
    expect(first.files.find((file) => file.sourcePath === TASK)?.sourceTitle).toBe(TASK_TITLE_V1);

    // Cache hit: a second read returns the same title without a Git re-read.
    const second = await listFiles(app, link.id);
    expect(second.files.find((file) => file.sourcePath === TASK)?.sourceTitle).toBe(TASK_TITLE_V1);

    writeFileSync(path.join(source.rootDir, TASK), taskSource(TASK_TITLE_V2), 'utf8');
    commitAll(source.rootDir, 'retitle install topic');

    // A new source blob hash must invalidate the cached title even before a re-scan.
    const afterEdit = await listFiles(app, link.id);
    expect(afterEdit.files.find((file) => file.sourcePath === TASK)?.sourceTitle).toBe(
      TASK_TITLE_V2,
    );
    expect(afterEdit.sourceChangesAhead).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Preview modes                                                               */
/* -------------------------------------------------------------------------- */

describe('Phase 20 — GET /files/preview', () => {
  it('previews an untranslated topic and an asset without touching the workspace', async () => {
    const { fixture, app } = boot();
    const { source, link } = await seedLink(app);
    const beforeWorktrees = worktreeCount(source.rootDir);
    const beforeStatus = porcelain(source.rootDir);

    const untranslated = await getPreview(app, link.id, TASK, VIEWER);
    expect(untranslated.mode).toBe('untranslated');
    expect(untranslated.sourceTitle).toBe(TASK_TITLE_V1);
    expect(untranslated.targetTitle).toBeNull();
    expect(untranslated.segments.length).toBeGreaterThan(0);
    expect(untranslated.changeStats.total).toBe(untranslated.segments.length);
    expect(untranslated.segments.every((segment) => segment.changeKind === 'added')).toBe(true);
    expect(untranslated.segments[0]?.targetXml).toBeNull();
    expect(untranslated.commits.length).toBeGreaterThan(0);
    expect(untranslated.lock).toBeNull();
    expect(untranslated.qaReport).toBeNull();

    const asset = await getPreview(app, link.id, LOGO);
    expect(asset.mode).toBe('asset');
    expect(asset.assetPreview?.sourceBytes).toBeGreaterThan(0);
    expect(asset.assetPreview?.isSvg).toBe(false);
    expect(asset.assetPreview?.localizedOverride).toBe(false);
    const sourceUrl = new URL(asset.assetPreview?.sourceUrl ?? '', 'http://localhost');
    expect(sourceUrl.pathname).toBe('/api/assets/raw');
    expect(sourceUrl.searchParams.get('manualId')).toBe(source.id);
    expect(sourceUrl.searchParams.get('branch')).toBe(link.sourceBranch);
    expect(sourceUrl.searchParams.get('path')).toBe(LOGO);
    // Owner-scoped: a personal draft asset must never render for a colleague.
    expect(sourceUrl.searchParams.get('userId')).toBe('u-writer-lin');
    expect(asset.commits.length).toBeGreaterThan(0);
    expect(statSync(path.join(source.rootDir, LOGO)).isFile()).toBe(true);

    // Read-only contract: no new worktrees, no dirty tree, no new branch.
    expect(worktreeCount(source.rootDir)).toBe(beforeWorktrees);
    expect(porcelain(source.rootDir)).toBe(beforeStatus);
    expect(git(source.rootDir, 'branch --show-current')).toBe(link.sourceBranch);
    expect(fixture.dbPath.length).toBeGreaterThan(0);

    // `path` is required, unknown paths are 404.
    const missing = await app.inject({
      method: 'GET',
      url: `/api/translation/links/${link.id}/files/preview`,
      headers: WRITER_A,
    });
    expect(missing.statusCode).toBe(400);
    const unknown = await app.inject({
      method: 'GET',
      url: `/api/translation/links/${link.id}/files/preview?path=topics/nope.dita`,
      headers: WRITER_A,
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('previews an outdated topic as an S0→S1 source delta with commits', async () => {
    const { app } = boot();
    const { source, link } = await seedLink(app);

    // T0: a complete zh-CN translation of the concept, then mark the pair synced.
    const targetRoot = link.targetManual.rootDir;
    mkdirSync(path.join(targetRoot, path.dirname(CONCEPT)), { recursive: true });
    writeFileSync(path.join(targetRoot, CONCEPT), CONCEPT_TARGET_V0, 'utf8');
    commitAll(targetRoot, 'translate concept');
    await markSynced(app, link.id, [CONCEPT]);

    // S0 → S1: the second paragraph is edited and the third is removed.
    writeFileSync(path.join(source.rootDir, CONCEPT), CONCEPT_V2, 'utf8');
    commitAll(source.rootDir, 'update concept guideline');
    const scanned = await scan(app, link.id);
    expect(scanned.files.find((file) => file.sourcePath === CONCEPT)?.status).toBe('outdated');

    const list = await listFiles(app, link.id);
    const row = list.files.find((file) => file.sourcePath === CONCEPT);
    expect(row?.changeSummary?.kind).toBe('source_delta');
    expect(row?.changeSummary?.modifiedSegments).toBeGreaterThanOrEqual(1);
    expect(row?.changeSummary?.deletedSegments).toBe(1);

    const targetBefore = porcelain(targetRoot);
    const sourceBefore = porcelain(source.rootDir);
    const preview = await getPreview(app, link.id, CONCEPT);
    expect(preview.mode).toBe('source_delta');
    expect(preview.sourceTitle).toBe('Configure Devices');
    expect(preview.changeStats.unchanged).toBeGreaterThanOrEqual(1);
    expect(preview.changeStats.modified).toBeGreaterThanOrEqual(1);
    expect(preview.changeStats.deleted).toBe(preview.deletedSegments.length);
    expect(preview.deletedSegments.length).toBe(1);
    expect(preview.deletedSegments[0]?.prevSourceXml).toContain('Gamma');

    const modified = preview.segments.find((segment) => segment.changeKind === 'modified');
    expect(modified?.currSourceText).toContain('updated');
    expect(modified?.prevSourceText).toContain('Beta device guideline');
    // The unchanged segment keeps its existing translation visible next to the source.
    const unchanged = preview.segments.find((segment) => segment.changeKind === 'unchanged');
    expect(unchanged?.targetXml ?? unchanged?.targetText).toBeTruthy();
    expect(preview.commits[0]?.message).toBe('update concept guideline');

    // Strictly read-only: the delta preview never mutates either worktree.
    expect(porcelain(targetRoot)).toBe(targetBefore);
    expect(porcelain(source.rootDir)).toBe(sourceBefore);
  });

  it('previews a review item with QA, AI review and DITA-OT signals', async () => {
    const { fixture, app } = boot();
    const { source, link } = await seedLink(app);
    seedReviewItem(fixture.dbPath, {
      linkId: link.id,
      sourcePath: TASK,
      targetPath: TASK,
      sourceCommit: git(source.rootDir, 'rev-parse HEAD'),
    });

    const list = await listFiles(app, link.id);
    const row = list.files.find((file) => file.sourcePath === TASK);
    expect(row?.status).toBe('in_review');
    expect(row?.changeSummary).toEqual({
      kind: 'translated',
      totalSegments: 2,
      reusedSegments: 1,
      translatedSegments: 1,
      modeUsed: 'incremental',
    });
    expect(row?.qualitySummary).toMatchObject({
      qaErrorCount: 1,
      qaWarningCount: 0,
      qaRepairedCount: 2,
      aiReviewVerdict: 'revise',
      aiReviewErrorCount: 0,
      aiReviewWarningCount: 1,
      ditaOtStatus: 'passed',
      ditaOtErrorCount: 0,
      ditaOtWarningCount: 1,
      hasFailure: true,
      errorSnippet: 'QA error remains on one segment',
    });

    const preview = await getPreview(app, link.id, TASK);
    expect(preview.mode).toBe('active_item');
    expect(preview.segments).toHaveLength(2);
    expect(preview.changeStats.reused).toBe(1);
    expect(preview.changeStats.translated).toBe(1);
    expect(preview.qaReport?.errorCount).toBe(1);
    expect(preview.aiReview?.verdict).toBe('revise');
    expect(preview.ditaOtReport?.status).toBe('passed');
    expect(preview.segments[1]?.targetText).toBe('以管理员身份运行已签名安装程序。');
    expect(preview.segments[1]?.qaIssues).toHaveLength(1);
    expect(preview.segments[1]?.aiIssues).toHaveLength(1);
    expect(preview.qualitySummary ?? preview.file.qualitySummary?.hasFailure).toBe(true);
    expect(Array.isArray(preview.commits)).toBe(true);
  });

  it('previews structural files (DITAVAL and a renamed topic)', async () => {
    const { app } = boot();
    const { source, link } = await seedLink(app);

    const ditaval = await getPreview(app, link.id, DITAVAL);
    expect(ditaval.mode).toBe('structural');
    expect(ditaval.segments).toEqual([]);
    expect(ditaval.metadataDiff ?? null).toBeNull();

    git(source.rootDir, `mv ${RETIRE} ${RETIRE_RENAMED}`);
    writeFileSync(path.join(source.rootDir, ROOT_MAP), rootMap().replace(RETIRE, RETIRE_RENAMED));
    commitAll(source.rootDir, 'rename retire topic');
    const scanned = await scan(app, link.id);
    const renamed = scanned.files.find((file) => file.sourcePath === RETIRE_RENAMED);
    expect(renamed?.status).toBe('source_renamed');
    expect(renamed?.renamedFromPath).toBe(RETIRE);

    const preview = await getPreview(app, link.id, RETIRE_RENAMED);
    expect(preview.mode).toBe('structural');
    expect(preview.metadataDiff).toContain(RETIRE);
    expect(preview.metadataDiff).toContain(RETIRE_RENAMED);
    expect(preview.segments).toEqual([]);
    expect(preview.commits.length).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Outdated rows that also own a historical checked-in item                    */
/* -------------------------------------------------------------------------- */

describe('Phase 20 — an outdated row with a historical checked-in item', () => {
  it('shows the live S0→S1 delta instead of the first check-in', async () => {
    const { fixture, app } = boot();
    const { source, link } = await seedLink(app);
    const targetRoot = link.targetManual.rootDir;

    // T0: a complete zh-CN translation, marked synced so the row's source baseline is S0.
    mkdirSync(path.join(targetRoot, path.dirname(CONCEPT)), { recursive: true });
    writeFileSync(path.join(targetRoot, CONCEPT), CONCEPT_TARGET_V0, 'utf8');
    commitAll(targetRoot, 'translate concept');
    await markSynced(app, link.id, [CONCEPT]);

    // The first translation was checked in: `reused 0 · new 33` describes *that* revision only.
    const s0 = git(source.rootDir, 'rev-parse HEAD');
    seedCheckedInItem(fixture.dbPath, {
      id: 'item-checked-in-old',
      linkId: link.id,
      sourcePath: CONCEPT,
      targetPath: CONCEPT,
      sourceCommit: s0,
      segmentIds: [
        'concept-overview[0]/title[0]',
        'concept-overview[0]/conbody[0]/p[0]',
        'concept-overview[0]/conbody[0]/p[1]',
        'concept-overview[0]/conbody[0]/p[2]',
      ],
      reusedSegments: 0,
      translatedSegments: 33,
    });

    // S0 → S1: the second paragraph is edited and the third is removed.
    writeFileSync(path.join(source.rootDir, CONCEPT), CONCEPT_V2, 'utf8');
    commitAll(source.rootDir, 'update concept guideline');
    const scanned = await scan(app, link.id);
    expect(scanned.files.find((file) => file.sourcePath === CONCEPT)?.status).toBe('outdated');

    const list = await listFiles(app, link.id);
    const row = list.files.find((file) => file.sourcePath === CONCEPT);
    expect(row?.status).toBe('outdated');
    // The historical item is still attached, so its quality card stays visible …
    expect(row?.checkedInItem?.id).toBe('item-checked-in-old');
    expect(row?.qualitySummary?.qaErrorCount).toBe(1);
    // … but the change scale must be the live delta, never the stale `reused 0 · new 33`.
    expect(row?.changeSummary?.kind).toBe('source_delta');
    expect(row?.changeSummary).toMatchObject({
      kind: 'source_delta',
      modifiedSegments: 1,
      addedSegments: 0,
      deletedSegments: 1,
    });
    expect(row?.changeSummary?.reusedSegments ?? null).toBeNull();
    expect(row?.changeSummary?.translatedSegments ?? null).toBeNull();
    expect(row?.changeSummary?.totalSegments).not.toBe(33);

    const preview = await getPreview(app, link.id, CONCEPT);
    // The delta wins over the historical check-in, which would label every segment `added`.
    expect(preview.mode).toBe('source_delta');
    expect(preview.changeStats.modified).toBe(1);
    expect(preview.changeStats.deleted).toBe(1);
    expect(preview.changeStats.reused).toBe(0);
    expect(preview.changeStats.translated).toBe(0);
    expect(preview.deletedSegments).toHaveLength(1);
    expect(preview.deletedSegments[0]?.prevSourceXml).toContain('Gamma');
    const modified = preview.segments.find((segment) => segment.changeKind === 'modified');
    expect(modified?.currSourceText).toContain('updated');
    expect(preview.segments.some((segment) => segment.changeKind === 'added')).toBe(false);
    // The historical report summary survives, but its segment ids belong to the old revision and
    // must never attach to segments of the new delta.
    expect(preview.qaReport?.errorCount).toBe(1);
    expect(preview.segments.length).toBeGreaterThan(0);
    expect(preview.segments.every((segment) => segment.qaIssues.length === 0)).toBe(true);
    expect(preview.segments.every((segment) => segment.aiIssues.length === 0)).toBe(true);
    // Only commits after the stored S0 belong to the delta timeline.
    expect(preview.commits.map((commit) => commit.message)).toEqual(['update concept guideline']);
  });
});

/* -------------------------------------------------------------------------- */
/* Source changes                                                              */
/* -------------------------------------------------------------------------- */

describe('Phase 20 — GET /changes', () => {
  it('aggregates source commits with the tracked files they touched', async () => {
    const { app } = boot();
    const { source, link } = await seedLink(app);

    writeFileSync(path.join(source.rootDir, CONCEPT), CONCEPT_V2, 'utf8');
    commitAll(source.rootDir, 'update concept guideline');

    const changes = await listChanges(app, link.id, '', VIEWER);
    expect(changes.linkId).toBe(link.id);
    expect(changes.sourceBranch).toBe(link.sourceBranch);
    expect(changes.commitsAhead).toBe(1);
    expect(changes.commits).toHaveLength(1);
    expect(changes.commits[0]?.message).toBe('update concept guideline');
    expect(changes.commits[0]?.affectedFiles).toEqual([
      {
        path: CONCEPT,
        changeType: 'M',
        fileKind: 'topic',
        translationStatus: 'untranslated',
      },
    ]);

    // The bounded page size is honoured, and the masthead counter agrees with it.
    const limited = await listChanges(app, link.id, '?limit=1');
    expect(limited.commits).toHaveLength(1);
    expect(limited.commitsAhead).toBe(1);

    const files = await listFiles(app, link.id);
    expect(files.sourceChangesAhead).toBe(1);
  });

  it('rejects a page size outside 1..50', async () => {
    const { app } = boot();
    const { link } = await seedLink(app);

    const tooLarge = await app.inject({
      method: 'GET',
      url: `/api/translation/links/${link.id}/changes?limit=99`,
      headers: WRITER_A,
    });
    expect(tooLarge.statusCode).toBe(400);
  });
});
