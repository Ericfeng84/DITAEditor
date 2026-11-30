import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DitaSemanticIndex } from '@dita/core';
import { createServer } from '../src/index.js';
import {
  WorkspaceManager,
  type WorkspaceManagerOptions,
} from '../src/modules/files/workspace-fs.js';
import { WorkspaceSemanticIndexer } from '../src/modules/indexer/semantic-indexer.js';

/**
 * P4 (map-load performance plan §3.5/§3.6):
 * - the cold semantic index must enumerate the workspace with readdir only (never
 *   `scanWorkspace`), read each DITA file exactly once and be single-flight under
 *   concurrent first requests;
 * - `/api/semantics/context` supports `includeTopics=0` and gzips large bodies;
 * - diagnostics are cached per index state and deduplicated while in flight.
 */

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function workspaceOptions(prefix: string): WorkspaceManagerOptions {
  const importsRoot = createTempDir(prefix);
  return {
    workspaceDir: createTempDir(`${prefix}-ws-`),
    importsRootDir: importsRoot,
    registryPath: path.join(importsRoot, 'registry.json'),
  };
}

function topicXml(id: string, title: string, body: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">`,
    `<topic id="${id}">`,
    `  <title>${title}</title>`,
    `  <body><p>${body}</p></body>`,
    '</topic>',
    '',
  ].join('\n');
}

function mapXml(refs: string[], keydef = true): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">`,
    '<map id="cold_map">',
    '  <title>Cold Index Map</title>',
    ...(keydef
      ? [
          '  <keydef keys="prod_name"><topicmeta><keywords><keyword>DITAEditor</keyword></keywords></topicmeta></keydef>',
        ]
      : []),
    ...refs,
    '</map>',
    '',
  ].join('\n');
}

/** Small manual: one map + 2 topics + 1 ditaval + 1 image asset. */
function writeSampleWorkspace(dir: string): void {
  mkdirSync(path.join(dir, 'topics'), { recursive: true });
  mkdirSync(path.join(dir, 'filters'), { recursive: true });
  mkdirSync(path.join(dir, 'images'), { recursive: true });
  writeFileSync(
    path.join(dir, 'index.ditamap'),
    mapXml(['  <topicref href="topics/a.dita"/>', '  <topicref href="topics/b.dita"/>']),
    'utf8',
  );
  writeFileSync(path.join(dir, 'topics', 'a.dita'), topicXml('topic_a', 'A', 'Alpha'), 'utf8');
  writeFileSync(path.join(dir, 'topics', 'b.dita'), topicXml('topic_b', 'B', 'Beta'), 'utf8');
  writeFileSync(
    path.join(dir, 'filters', 'ed.ditaval'),
    ['<?xml version="1.0" encoding="UTF-8"?>', '<val>', '  <prop att="platform" val="web" action="include"/>', '</val>', ''].join('\n'),
    'utf8',
  );
  writeFileSync(path.join(dir, 'images', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
}

interface ContextSummary {
  keyspace: { keys: Record<string, { inlineText?: string }> } | null;
  topicIndices: { filePath: string }[];
  ditavals: { path: string }[];
}

/** readFile spy calls whose target lives under `root` (the workspace itself, realpath'd). */
function workspaceReads(root: string): string[] {
  const real = realpathSync(root);
  return (fs.readFile as unknown as { mock: { calls: unknown[][] } }).mock.calls
    .map((call) => String(call[0]))
    .filter((p) => p.startsWith(real));
}

beforeEach(() => {
  vi.spyOn(fs, 'readFile');
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('P4 cold semantic index', () => {
  it('never calls scanWorkspace and reads each DITA file exactly once', async () => {
    const ws = new WorkspaceManager(workspaceOptions('dita-cold-'));
    writeSampleWorkspace(ws.getRootDir());
    const indexer = new WorkspaceSemanticIndexer(ws, 'default');

    const scanSpy = vi.spyOn(ws, 'scanWorkspace');
    const ctx = await indexer.getSemanticContext('index.ditamap', null);

    expect(scanSpy).not.toHaveBeenCalled();
    // Exactly one readFile per DITA file (map + 2 topics + 1 ditaval); the image is never read.
    const realRoot = realpathSync(ws.getRootDir());
    const reads = workspaceReads(ws.getRootDir());
    expect(reads.sort()).toEqual([
      path.join(realRoot, 'filters', 'ed.ditaval'),
      path.join(realRoot, 'index.ditamap'),
      path.join(realRoot, 'topics', 'a.dita'),
      path.join(realRoot, 'topics', 'b.dita'),
    ]);

    const summary = ctx as unknown as ContextSummary;
    expect(summary.keyspace?.keys['prod_name']?.inlineText).toBe('DITAEditor');
    expect(summary.topicIndices.map((t) => t.filePath).sort()).toEqual([
      'topics/a.dita',
      'topics/b.dita',
    ]);
    expect(summary.ditavals.map((d) => d.path)).toEqual(['filters/ed.ditaval']);
    expect(ctx.profilingCatalog['platform']).toEqual(['web']);
  });

  it('shares one build across concurrent getSemanticContext calls (single loadFiles)', async () => {
    const ws = new WorkspaceManager(workspaceOptions('dita-cold-conc-'));
    writeSampleWorkspace(ws.getRootDir());
    const indexer = new WorkspaceSemanticIndexer(ws, 'default');

    const loadFilesSpy = vi.spyOn(DitaSemanticIndex.prototype, 'loadFiles');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => indexer.getSemanticContext('index.ditamap', null)),
    );

    expect(loadFilesSpy).toHaveBeenCalledTimes(1);
    // 4 DITA files read exactly once across all 5 concurrent callers.
    expect(workspaceReads(ws.getRootDir())).toHaveLength(4);
    for (const ctx of results) {
      expect((ctx as unknown as ContextSummary).keyspace?.keys['prod_name']?.inlineText).toBe(
        'DITAEditor',
      );
    }
  });

  it('caches diagnostics per index state, invalidates on baselineRev and dedupes in-flight calls', async () => {
    const ws = new WorkspaceManager(workspaceOptions('dita-cold-diag-'));
    writeSampleWorkspace(ws.getRootDir());
    const indexer = new WorkspaceSemanticIndexer(ws, 'default');

    const diagSpy = vi.spyOn(DitaSemanticIndex.prototype, 'collectSemanticDiagnostics');
    await indexer.getSemanticContext('index.ditamap', null); // warm the branch index

    const first = await indexer.collectDiagnostics('index.ditamap');
    const second = await indexer.collectDiagnostics('index.ditamap');
    expect(first).toBe(second); // cache hit returns the identical array
    expect(diagSpy).toHaveBeenCalledTimes(1);

    // A concurrent miss shares one computation.
    const [c1, c2] = await Promise.all([
      indexer.collectDiagnostics('index.ditamap'),
      indexer.collectDiagnostics('index.ditamap'),
    ]);
    expect(diagSpy).toHaveBeenCalledTimes(1);
    expect(c2).toBe(c1);

    // Any baseline write bumps baselineRev → the cache must rebuild.
    await indexer.onFileWritten(
      'topics/a.dita',
      topicXml('topic_a', 'A edited', 'Alpha changed'),
    );
    const third = await indexer.collectDiagnostics('index.ditamap');
    expect(third).not.toBe(first);
    expect(diagSpy).toHaveBeenCalledTimes(2);
  });
});

describe('P4 semantics context & diagnostics transport', () => {
  it('honours includeTopics=0 and gzips large context bodies when the client opts in', async () => {
    const options = workspaceOptions('dita-cold-api-');
    const wsDir = options.workspaceDir!;
    mkdirSync(path.join(wsDir, 'topics'), { recursive: true });
    const filler = 'Long body paragraph used to push the semantic context payload size up. ';
    const refs: string[] = [];
    for (let i = 0; i < 60; i++) {
      const p = `topics/t${i}.dita`;
      writeFileSync(path.join(wsDir, 'topics', `t${i}.dita`), topicXml(`t_${i}`, `T${i}`, filler.repeat(6)), 'utf8');
      refs.push(`  <topicref href="${p}"/>`);
    }
    writeFileSync(path.join(wsDir, 'index.ditamap'), mapXml(refs), 'utf8');

    const app = createServer({ ...options, logger: false });
    await app.ready();
    try {
      // 1. Uncompressed baseline (no accept-encoding) → plain JSON, full topicIndices.
      const plain = await app.inject({
        method: 'GET',
        url: '/api/semantics/context?rootMap=index.ditamap',
      });
      expect(plain.statusCode).toBe(200);
      expect(plain.headers['content-encoding']).toBeUndefined();
      const plainBody = plain.json() as ContextSummary;
      expect(plainBody.topicIndices).toHaveLength(60);
      expect(plainBody.keyspace?.keys['prod_name']?.inlineText).toBe('DITAEditor');

      // 2. includeTopics=0 → keyspace kept, topicIndices emptied.
      const lean = await app.inject({
        method: 'GET',
        url: '/api/semantics/context?rootMap=index.ditamap&includeTopics=0',
      });
      expect(lean.statusCode).toBe(200);
      const leanBody = lean.json() as ContextSummary;
      expect(leanBody.topicIndices).toEqual([]);
      expect(leanBody.keyspace?.keys['prod_name']?.inlineText).toBe('DITAEditor');
      expect(leanBody.ditavals).toEqual([]);

      // 3. gzip round-trip: gunzipped payload equals the uncompressed payload.
      const gz = await app.inject({
        method: 'GET',
        url: '/api/semantics/context?rootMap=index.ditamap',
        headers: { 'accept-encoding': 'gzip' },
      });
      expect(gz.statusCode).toBe(200);
      expect(gz.headers['content-encoding']).toBe('gzip');
      expect(String(gz.headers['vary'])).toContain('Accept-Encoding');
      const gunzipped = gunzipSync(gz.rawPayload);
      expect(JSON.parse(gunzipped.toString('utf8'))).toEqual(plainBody);
    } finally {
      await app.close();
    }
  });

  it('gzips large diagnostics payloads and keeps small ones plain', async () => {
    const options = workspaceOptions('dita-cold-diag-api-');
    const wsDir = options.workspaceDir!;
    // 120 broken topicrefs → >4KB of diagnostics, enough to trip the gzip threshold.
    const refs: string[] = [];
    for (let i = 0; i < 120; i++) {
      refs.push(`  <topicref href="topics/missing-${i}.dita"/>`);
    }
    writeFileSync(path.join(wsDir, 'index.ditamap'), mapXml(refs, false), 'utf8');

    const app = createServer({ ...options, logger: false });
    await app.ready();
    try {
      const gz = await app.inject({
        method: 'GET',
        url: '/api/diagnostics?rootMap=index.ditamap',
        headers: { 'accept-encoding': 'gzip' },
      });
      expect(gz.statusCode).toBe(200);
      expect(gz.headers['content-encoding']).toBe('gzip');
      const gunzipped = gunzipSync(gz.rawPayload);
      const gzBody = JSON.parse(gunzipped.toString('utf8')) as { diagnostics: unknown[] };
      expect(gzBody.diagnostics.length).toBe(120);

      const plain = await app.inject({ method: 'GET', url: '/api/diagnostics' });
      expect(plain.statusCode).toBe(200);
      expect(plain.headers['content-encoding']).toBeUndefined();
      const plainBody = plain.json() as { diagnostics: unknown[] };
      expect(plainBody.diagnostics.length).toBe(120);
      expect(plainBody.diagnostics).toEqual(gzBody.diagnostics);
    } finally {
      await app.close();
    }
  });
});
