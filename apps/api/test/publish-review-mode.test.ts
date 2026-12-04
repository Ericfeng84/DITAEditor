import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkXmlWellFormed } from '@dita/core';
import { createServer } from '../src/index.js';
import { resetDitaRuntimeCache } from '../src/modules/dita-ot/dita-runtime.js';
import { normalizeReviewMode, preprocessSnapshotReviewMarkup } from '../src/modules/publish/publish-service.js';

/**
 * Phase 24 Stage 2 — publish-time review markup.
 *
 * Two invariants are exercised here:
 * 1. `reviewMode` rewrites *only* the job snapshot (never `workDir`), before DITA-OT runs.
 * 2. `vanilla` + `clean-*` stays byte-identical to pre-Phase-24 output (§4.9 / §4.13), while
 *    `review-highlight` adds exactly one stylesheet (HTML5) or one minimal customization dir (PDF).
 */

const SAMPLE_ROOT = path.resolve(__dirname, '../../../samples/demo-dita-project');
const HTML_THEMES_DIR = path.resolve(__dirname, '../../../dita-ot-plugins/html5-themes');
const PDF_THEMES_DIR = path.resolve(__dirname, '../../../dita-ot-plugins/pdf-themes');
const PDF_PLUGIN_DIR = path.resolve(__dirname, '../../../dita-ot-plugins/com.ditaeditor.pdf-cjk');
const ROOT_MAP = 'product-manual.ditamap';

const ADMIN = { 'x-dita-user-id': 'u-admin' };
const WRITER = { 'x-dita-user-id': 'u-writer-lin' };

const TRACKED_PATH = 'concepts/tracked-review.dita';
const TRACKED_TOPIC = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="tracked_review">
  <title>Tracked review</title>
  <body>
    <p>Deployment <?oxy_insert_start author="林知远" timestamp="20260101T090000+0800"?>is<?oxy_insert_end?> supported <?oxy_delete author="林知远" timestamp="20260101T090000+0800" content="only"?>on Linux.</p>
  </body>
</topic>
`;

const FAKE_HTML = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Manual</title></head><body><main role="main"><h1>Manual</h1><p>Body text</p></main></body></html>\n';
const FAKE_NESTED_HTML = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Intro</title></head><body><main role="main"><h1>Intro</h1><p>Intro body</p></main></body></html>\n';

const FAKE_DITA = `#!/usr/bin/env bash
set -u
if [ "\${1:-}" = "--version" ]; then
  echo "DITA-OT 4.2.1"
  exit 0
fi
input=""
format="html5"
output=""
for arg in "$@"; do
  case "$arg" in
    --input=*) input="\${arg#--input=}" ;;
    --format=*) format="\${arg#--format=}" ;;
    --output=*) output="\${arg#--output=}" ;;
  esac
done
echo "fake-dita: input=$input format=$format"
mkdir -p "$output"
if [ "$format" = "pdf" ]; then
  printf '%%PDF-1.4\\nfake pdf\\n' > "$output/manual.pdf"
else
  cat > "$output/index.html" <<'HTML'
${FAKE_HTML}HTML
  mkdir -p "$output/concepts"
  cat > "$output/concepts/intro.html" <<'HTML'
${FAKE_NESTED_HTML}HTML
fi
exit 0
`;

const tempDirs: string[] = [];

function createFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-publish-review-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'project');
  cpSync(SAMPLE_ROOT, projectDir, { recursive: true });
  rmSync(path.join(projectDir, '.git'), { recursive: true, force: true });
  rmSync(path.join(projectDir, '.gitignore'), { force: true });
  writeFileSync(path.join(projectDir, TRACKED_PATH), TRACKED_TOPIC, 'utf8');
  const fakeDita = path.join(root, 'fake-dita.sh');
  writeFileSync(fakeDita, FAKE_DITA, 'utf8');
  chmodSync(fakeDita, 0o755);
  return {
    root,
    projectDir,
    fakeDita,
    importsDir: path.join(root, 'imports'),
    draftAssetsDir: path.join(root, 'draft-assets'),
    dbPath: path.join(root, 'publish-review.sqlite'),
    worktreesRootDir: path.join(root, 'worktrees'),
    publishRootDir: path.join(root, 'publish'),
  };
}

type Fixture = ReturnType<typeof createFixture>;

function createApp(fixture: Fixture) {
  resetDitaRuntimeCache();
  return createServer({
    workspaceDir: fixture.projectDir,
    importsRootDir: fixture.importsDir,
    draftAssetsRootDir: fixture.draftAssetsDir,
    dbPath: fixture.dbPath,
    worktreesRootDir: fixture.worktreesRootDir,
    publishRootDir: fixture.publishRootDir,
    publishConcurrency: 1,
    htmlThemesDir: HTML_THEMES_DIR,
    pdfThemesDir: PDF_THEMES_DIR,
    ditaRuntime: { command: fixture.fakeDita, pluginDir: PDF_PLUGIN_DIR },
    logger: false,
  });
}

type App = ReturnType<typeof createApp>;

interface JobJson {
  id: string;
  status: string;
  format: string;
  reviewMode: string;
  includeSmeComments: boolean;
  error: string | null;
  artifactUrl: string | null;
}

function jobDir(fixture: Fixture, id: string): string {
  return path.join(fixture.publishRootDir, 'jobs', id);
}

function readJobFile(fixture: Fixture, id: string, ...segments: string[]): string {
  return readFileSync(path.join(jobDir(fixture, id), ...segments), 'utf8');
}

async function bootstrap(app: App, fixture: Fixture): Promise<string> {
  expect((await app.inject({ method: 'POST', url: '/api/git/init', headers: ADMIN })).statusCode).toBe(200);
  const manuals = await app.inject({ method: 'GET', url: '/api/manuals', headers: ADMIN });
  const match = (manuals.json() as { manuals: { id: string; rootDir: string }[] }).manuals.find(
    (manual) => manual.rootDir === fixture.projectDir,
  );
  expect(match).toBeTruthy();
  return match!.id;
}

async function waitForJob(app: App, id: string, timeoutMs = 15_000): Promise<JobJson> {
  const deadline = Date.now() + timeoutMs;
  let last: JobJson | null = null;
  while (Date.now() < deadline) {
    const response = await app.inject({ method: 'GET', url: `/api/publish/jobs/${id}`, headers: WRITER });
    if (response.statusCode !== 200) throw new Error(response.body);
    last = response.json().job as JobJson;
    if (['succeeded', 'failed', 'cancelled'].includes(last.status)) return last;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`job did not finish: ${JSON.stringify(last)}`);
}

async function publish(
  app: App,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
): Promise<JobJson> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/publish/jobs',
    headers,
    payload: { rootMap: ROOT_MAP, ...payload },
  });
  expect(created.statusCode).toBe(202);
  const job = await waitForJob(app, (created.json().job as JobJson).id);
  expect(job.status).toBe('succeeded');
  return job;
}

afterEach(() => {
  resetDitaRuntimeCache();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 24 publish review preprocessing', () => {
  it('accepts every revision in the snapshot and never touches the workDir', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const manualId = await bootstrap(app, fixture);

    const job = await publish(app, WRITER, { format: 'html5', reviewMode: 'clean-accept' });
    expect(job.reviewMode).toBe('clean-accept');
    expect(job.includeSmeComments).toBe(false);

    const snapshot = readJobFile(fixture, job.id, 'snapshot', TRACKED_PATH);
    expect(snapshot).toContain('<p>Deployment is supported on Linux.</p>');
    expect(snapshot).not.toContain('<?oxy_');
    expect(snapshot).not.toContain('content="only"');
    // Everything else in the topic is byte-identical.
    expect(snapshot.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE topic')).toBe(true);

    // The shared workDir copy of the topic is untouched (Phase 13 boundary).
    const onDisk = readFileSync(path.join(fixture.projectDir, TRACKED_PATH), 'utf8');
    expect(onDisk).toBe(TRACKED_TOPIC);
    expect(onDisk).toContain('<?oxy_insert_start');

    const log = await app.inject({ method: 'GET', url: `/api/publish/jobs/${job.id}/log`, headers: WRITER });
    expect(log.json().content).toContain('review: clean-accept');

    await app.close();
  }, 40_000);

  it('rejects every revision by default', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await bootstrap(app, fixture);

    const job = await publish(app, WRITER, { format: 'html5' });
    expect(job.reviewMode).toBe('clean-reject');

    const snapshot = readJobFile(fixture, job.id, 'snapshot', TRACKED_PATH);
    expect(snapshot).not.toContain('<?oxy_');
    expect(snapshot).not.toContain('Deployment is');
    expect(snapshot).toContain('only');

    await app.close();
  }, 40_000);

  it('highlights revisions with outputclass wrappers and appends SME comments', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    const manualId = await bootstrap(app, fixture);

    const thread = await app.inject({
      method: 'POST',
      url: '/api/review/threads',
      headers: { ...WRITER, 'x-dita-manual-id': manualId },
      payload: {
        filePath: TRACKED_PATH,
        anchor: {
          elementId: 'tracked_review',
          structuralPath: '/0',
          textQuote: 'Deployment is supported on Linux.',
          quoteOffset: 11,
        },
        body: '请确认这条 Linux 限制是否仍然成立。',
        suggestedText: 'Deployment is supported on Linux and macOS.',
      },
    });
    expect(thread.statusCode).toBe(201);

    const job = await publish(app, WRITER, {
      format: 'html5',
      reviewMode: 'review-highlight',
      includeSmeComments: true,
    });
    expect(job.includeSmeComments).toBe(true);

    const snapshot = readJobFile(fixture, job.id, 'snapshot', TRACKED_PATH);
    expect(snapshot).not.toContain('<?oxy_');
    expect(snapshot).toContain('ditaeditor-oxy-insert');
    expect(snapshot).toContain('ditaeditor-oxy-delete');
    // The anchor resolves to a trailing summary section when it cannot be placed inline.
    expect(snapshot).toMatch(/ditaeditor-sme-(note|summary)/);
    expect(snapshot).toContain('请确认这条 Linux 限制是否仍然成立。');
    expect(checkXmlWellFormed(snapshot).ok).toBe(true);

    const log = await app.inject({ method: 'GET', url: `/api/publish/jobs/${job.id}/log`, headers: WRITER });
    expect(log.json().content).toContain('review: review-highlight + sme comments');

    await app.close();
  }, 40_000);

  it('leaves vanilla clean output byte-identical to the pre-Phase-24 result', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await bootstrap(app, fixture);

    const job = await publish(app, WRITER, { format: 'html5', themeId: 'vanilla', reviewMode: 'clean-accept' });
    const outputDir = path.join(jobDir(fixture, job.id), 'output');
    expect(existsSync(path.join(outputDir, '_ditaeditor'))).toBe(false);
    expect(readFileSync(path.join(outputDir, 'index.html'), 'utf8')).toBe(FAKE_HTML);
    expect(readFileSync(path.join(outputDir, 'concepts', 'intro.html'), 'utf8')).toBe(FAKE_NESTED_HTML);

    await app.close();
  }, 40_000);

  it('injects only the review stylesheet for vanilla + review-highlight', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await bootstrap(app, fixture);

    const job = await publish(app, WRITER, { format: 'html5', themeId: 'vanilla', reviewMode: 'review-highlight' });
    const outputDir = path.join(jobDir(fixture, job.id), 'output');
    const assetDir = path.join(outputDir, '_ditaeditor');
    expect(readdirSync(assetDir)).toEqual(['review-highlight.css']);

    const root = readFileSync(path.join(outputDir, 'index.html'), 'utf8');
    expect(root).toContain('<link rel="stylesheet" type="text/css" href="./_ditaeditor/review-highlight.css">');
    const nested = readFileSync(path.join(outputDir, 'concepts', 'intro.html'), 'utf8');
    expect(nested).toContain('href="../_ditaeditor/review-highlight.css"');
    // No absolute URLs, no theme chrome.
    expect(root).not.toContain('href="/_ditaeditor');
    expect(root).not.toContain('theme-base.css');

    await app.close();
  }, 40_000);

  it('keeps themed output unchanged for review-highlight (rules live in theme-base.css)', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await bootstrap(app, fixture);

    const job = await publish(app, WRITER, { format: 'html5', themeId: 'tech-docs', reviewMode: 'review-highlight' });
    const outputDir = path.join(jobDir(fixture, job.id), 'output');
    const root = readFileSync(path.join(outputDir, 'index.html'), 'utf8');
    expect(root).toContain('theme-base.css');
    expect(root).not.toContain('review-highlight.css');
    expect(existsSync(path.join(outputDir, '_ditaeditor', 'review-highlight.css'))).toBe(false);

    await app.close();
  }, 40_000);

  it('leaves vanilla PDF without a customization dir for clean modes', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await bootstrap(app, fixture);

    const job = await publish(app, WRITER, { format: 'pdf', pdfThemeId: 'vanilla', reviewMode: 'clean-accept' });
    expect(existsSync(path.join(jobDir(fixture, job.id), 'customization'))).toBe(false);
    expect(existsSync(path.join(jobDir(fixture, job.id), 'output', 'manual.pdf'))).toBe(true);

    const snapshot = readJobFile(fixture, job.id, 'snapshot', TRACKED_PATH);
    expect(snapshot).not.toContain('<?oxy_');

    await app.close();
  }, 40_000);

  it('materializes a minimal, well-formed customization dir for vanilla PDF + review-highlight', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await bootstrap(app, fixture);

    const job = await publish(app, WRITER, { format: 'pdf', pdfThemeId: 'vanilla', reviewMode: 'review-highlight' });
    const dir = path.join(jobDir(fixture, job.id), 'customization');

    const customXsl = readFileSync(path.join(dir, 'fo', 'xsl', 'custom.xsl'), 'utf8');
    expect(checkXmlWellFormed(customXsl).ok).toBe(true);
    expect(customXsl).toContain('review-highlight.xsl');

    const catalog = readFileSync(path.join(dir, 'catalog.xml'), 'utf8');
    expect(checkXmlWellFormed(catalog).ok).toBe(true);
    // The vanilla theme must not override pdf2 attribute sets.
    expect(catalog).not.toContain('attrs/custom.xsl');
    expect(catalog).toContain('font-mappings.xml');

    const fontMappings = readFileSync(path.join(dir, 'cfg', 'fo', 'font-mappings.xml'), 'utf8');
    expect(checkXmlWellFormed(fontMappings).ok).toBe(true);
    expect(fontMappings).toContain('Noto Sans CJK SC');

    await app.close();
  }, 40_000);

  it('rejects an unknown review mode', async () => {
    const fixture = createFixture();
    const app = createApp(fixture);
    await bootstrap(app, fixture);

    const response = await app.inject({
      method: 'POST',
      url: '/api/publish/jobs',
      headers: WRITER,
      payload: { rootMap: ROOT_MAP, format: 'html5', reviewMode: 'highlight-everything' },
    });
    expect(response.statusCode).toBe(400);

    await app.close();
  }, 40_000);
});

describe('Phase 24 preprocessSnapshotReviewMarkup helper', () => {
  it('skips untouched topics and reports rewritten files', async () => {
    const fixture = createFixture();
    const dir = path.join(fixture.root, 'helper-snapshot');
    cpSync(fixture.projectDir, dir, { recursive: true });

    const untouched = await preprocessSnapshotReviewMarkup(dir, {
      reviewMode: 'clean-accept',
      includeSmeComments: false,
      smeComments: new Map(),
    });
    expect(untouched.files).toBeGreaterThan(1);
    // Two sample topics carry `<?oxy_` markup (the tracked fixture + specialized-passthrough).
    expect(untouched.changed).toBe(2);

    const again = await preprocessSnapshotReviewMarkup(dir, {
      reviewMode: 'clean-accept',
      includeSmeComments: false,
      smeComments: new Map(),
    });
    expect(again.changed).toBe(0);
  });

  it('normalizes unknown modes to clean-reject', () => {
    expect(normalizeReviewMode('review-highlight')).toBe('review-highlight');
    expect(normalizeReviewMode('clean-accept')).toBe('clean-accept');
    expect(normalizeReviewMode('nonsense')).toBe('clean-reject');
    expect(normalizeReviewMode(null)).toBe('clean-reject');
  });
});
