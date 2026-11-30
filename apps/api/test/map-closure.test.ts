import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkingDraftRow } from '../src/db/schema.js';
import { buildMapClosureBundle } from '../src/modules/files/map-closure.js';
import {
  WorkspaceManager,
  type WorkspaceManagerOptions,
} from '../src/modules/files/workspace-fs.js';
import { createServer } from '../src/index.js';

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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

interface ClosureProjectOptions {
  withMissing?: boolean;
  withBroken?: boolean;
  cycle?: boolean;
}

/** Small nested map project: root → sub-a → sub-c (depth 2) and a flat sub-b. */
function createClosureProject(prefix: string, options: ClosureProjectOptions = {}): string {
  const dir = createTempDir(prefix);
  mkdirSync(path.join(dir, 'maps'), { recursive: true });
  mkdirSync(path.join(dir, 'topics'), { recursive: true });

  writeFileSync(
    path.join(dir, 'topics', 't1.dita'),
    ['<?xml version="1.0" encoding="UTF-8"?>', '<topic id="t1"><title>T1</title></topic>', ''].join('\n'),
    'utf8',
  );

  const mapShell = (id: string, title: string, refs: string[]) =>
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">',
      `<map id="${id}">`,
      `  <title>${title}</title>`,
      ...refs,
      '</map>',
      '',
    ].join('\n');

  const rootRefs = [
    '  <mapref href="maps/sub-a.ditamap" format="ditamap"/>',
    '  <mapref href="maps/sub-b.ditamap" format="ditamap"/>',
    '  <topicref href="topics/t1.dita"/>',
  ];
  if (options.withMissing) {
    rootRefs.push('  <mapref href="maps/ghost.ditamap" format="ditamap"/>');
  }
  if (options.withBroken) {
    rootRefs.push('  <mapref href="maps/broken.ditamap" format="ditamap"/>');
  }
  writeFileSync(path.join(dir, 'root.ditamap'), mapShell('root_map', 'Root', rootRefs), 'utf8');

  writeFileSync(
    path.join(dir, 'maps', 'sub-a.ditamap'),
    mapShell('sub_a', 'Sub A', ['  <mapref href="sub-c.ditamap" format="ditamap"/>']),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'maps', 'sub-b.ditamap'),
    mapShell('sub_b', 'Sub B', []),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'maps', 'sub-c.ditamap'),
    mapShell('sub_c', 'Sub C', []),
    'utf8',
  );

  if (options.withBroken) {
    // Not well-formed XML: must be returned as an entry but never traversed.
    writeFileSync(path.join(dir, 'maps', 'broken.ditamap'), '<map><title>Broken', 'utf8');
  }

  if (options.cycle) {
    writeFileSync(
      path.join(dir, 'cyc-a.ditamap'),
      mapShell('cyc_a', 'Cycle A', ['  <mapref href="cyc-b.ditamap" format="ditamap"/>']),
      'utf8',
    );
    writeFileSync(
      path.join(dir, 'cyc-b.ditamap'),
      mapShell('cyc_b', 'Cycle B', ['  <mapref href="cyc-a.ditamap" format="ditamap"/>']),
      'utf8',
    );
  }

  return dir;
}

async function boundWorkspace(projectDir: string): Promise<WorkspaceManager> {
  const ws = new WorkspaceManager(workspaceOptions('dita-map-closure-'));
  await ws.bindRootDir(projectDir);
  return ws;
}

describe('GET /api/files/maps — one-request Map closure bundle', () => {
  it('returns the root plus every nested sub-map in one request', async () => {
    const projectDir = createClosureProject('dita-map-closure-route-', { withMissing: true });
    const app = createServer({ importsRootDir: createTempDir('dita-map-closure-imports-'), logger: false });
    const opened = await app.inject({
      method: 'POST',
      url: '/api/workspace/open',
      payload: { rootDir: projectDir },
    });
    expect(opened.statusCode).toBe(200);

    const res = await app.inject({ method: 'GET', url: '/api/files/maps?root=root.ditamap' });
    expect(res.statusCode).toBe(200);
    const bundle = res.json();

    expect(bundle.root).toBe('root.ditamap');
    expect(bundle.truncated).toBe(false);
    expect(bundle.maps.map((m: { path: string }) => m.path)).toEqual([
      'root.ditamap',
      'maps/sub-a.ditamap',
      'maps/sub-b.ditamap',
      'maps/sub-c.ditamap',
    ]);
    expect(bundle.missing).toEqual(['maps/ghost.ditamap']);

    const rootEntry = bundle.maps[0];
    expect(rootEntry.isDraft).toBe(false);
    expect(rootEntry.wellFormed).toBe(true);
    expect(rootEntry.content).toContain('sub-a.ditamap');
    expect(rootEntry.contentHash).toBeTruthy();
    expect(typeof rootEntry.size).toBe('number');
    expect(bundle.totalBytes).toBe(
      bundle.maps.reduce((sum: number, m: { size: number }) => sum + m.size, 0),
    );
  });

  it('answers 400 without a root parameter and 404 for a missing root map', async () => {
    const projectDir = createClosureProject('dita-map-closure-errors-');
    const app = createServer({ importsRootDir: createTempDir('dita-map-closure-imports-'), logger: false });
    await app.inject({
      method: 'POST',
      url: '/api/workspace/open',
      payload: { rootDir: projectDir },
    });

    const noRoot = await app.inject({ method: 'GET', url: '/api/files/maps' });
    expect(noRoot.statusCode).toBe(400);

    const missingRoot = await app.inject({
      method: 'GET',
      url: '/api/files/maps?root=nope.ditamap',
    });
    expect(missingRoot.statusCode).toBe(404);
  });

  it('rejects escaping roots instead of reading outside the workspace', async () => {
    const projectDir = createClosureProject('dita-map-closure-escape-');
    const app = createServer({ importsRootDir: createTempDir('dita-map-closure-imports-'), logger: false });
    await app.inject({
      method: 'POST',
      url: '/api/workspace/open',
      payload: { rootDir: projectDir },
    });
    const res = await app.inject({ method: 'GET', url: '/api/files/maps?root=../secret.ditamap' });
    expect(res.statusCode).toBe(400);
  });
});

describe('buildMapClosureBundle', () => {
  it('follows mapref nesting, skips topicrefs and records missing targets', async () => {
    const projectDir = createClosureProject('dita-map-closure-helper-', { withMissing: true });
    const ws = await boundWorkspace(projectDir);
    const bundle = await buildMapClosureBundle(ws, null, null, 'root.ditamap');

    expect(bundle.maps.map((m) => m.path)).toEqual([
      'root.ditamap',
      'maps/sub-a.ditamap',
      'maps/sub-b.ditamap',
      'maps/sub-c.ditamap',
    ]);
    expect(bundle.missing).toEqual(['maps/ghost.ditamap']);
    expect(bundle.truncated).toBe(false);
  });

  it('survives circular maprefs without duplicates or hangs', async () => {
    const projectDir = createClosureProject('dita-map-closure-cycle-', { cycle: true });
    const ws = await boundWorkspace(projectDir);
    const bundle = await buildMapClosureBundle(ws, null, null, 'cyc-a.ditamap');

    expect(bundle.maps.map((m) => m.path)).toEqual(['cyc-a.ditamap', 'cyc-b.ditamap']);
    expect(bundle.missing).toEqual([]);
    expect(bundle.truncated).toBe(false);
  });

  it('returns malformed maps with wellFormed=false and never traverses their references', async () => {
    const projectDir = createClosureProject('dita-map-closure-broken-', {
      withBroken: true,
      withMissing: true,
    });
    // broken.ditamap references a missing sub-map that must NOT be walked.
    writeFileSync(
      path.join(projectDir, 'maps', 'broken.ditamap'),
      '<map><title>Broken',
      'utf8',
    );
    const ws = await boundWorkspace(projectDir);
    const bundle = await buildMapClosureBundle(ws, null, null, 'root.ditamap');

    const broken = bundle.maps.find((m) => m.path === 'maps/broken.ditamap');
    expect(broken).toBeDefined();
    expect(broken!.wellFormed).toBe(false);
    expect(broken!.xmlError).toBeDefined();
    expect(bundle.missing).toEqual(['maps/ghost.ditamap']);
  });

  it('truncates at maxMaps while always returning the root', async () => {
    const projectDir = createClosureProject('dita-map-closure-limit-');
    const ws = await boundWorkspace(projectDir);
    const bundle = await buildMapClosureBundle(ws, null, null, 'root.ditamap', { maxMaps: 2 });

    expect(bundle.truncated).toBe(true);
    expect(bundle.truncationReason).toBe('maxMaps');
    expect(bundle.maps.map((m) => m.path)).toEqual(['root.ditamap', 'maps/sub-a.ditamap']);
  });

  it('truncates at maxBytes and maxDepth', async () => {
    const projectDir = createClosureProject('dita-map-closure-bytes-');
    const ws = await boundWorkspace(projectDir);
    const bytesBundle = await buildMapClosureBundle(ws, null, null, 'root.ditamap', {
      maxBytes: 1,
    });
    expect(bytesBundle.truncated).toBe(true);
    expect(bytesBundle.truncationReason).toBe('maxBytes');
    expect(bytesBundle.maps).toHaveLength(1);

    const depthBundle = await buildMapClosureBundle(ws, null, null, 'root.ditamap', {
      maxDepth: 1,
    });
    expect(depthBundle.truncated).toBe(true);
    expect(depthBundle.truncationReason).toBe('maxDepth');
    expect(depthBundle.maps.map((m) => m.path)).not.toContain('maps/sub-c.ditamap');
  });

  it('propagates a missing root as 404 material instead of returning an empty bundle', async () => {
    const projectDir = createClosureProject('dita-map-closure-missroot-');
    const ws = await boundWorkspace(projectDir);
    await expect(
      buildMapClosureBundle(ws, null, null, 'ghost-root.ditamap'),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('reads through the Phase 13 draft overlay when drafts are wired', async () => {
    const projectDir = createClosureProject('dita-map-closure-draft-');
    const ws = await boundWorkspace(projectDir);
    const draftRow: WorkingDraftRow = {
      id: 'draft-1',
      projectId: 'p1',
      branch: 'main',
      filePath: 'maps/sub-b.ditamap',
      userId: 'user-1',
      op: 'edit',
      originalPath: null,
      content: '<?xml version="1.0" encoding="UTF-8"?><map id="sub_b_draft"><title>Draft B</title></map>',
      assetBlobPath: null,
      baseCommit: null,
      contentHash: null,
      updatedAt: 1,
    };
    const drafts = {
      getUserDraft: vi.fn(
        (_projectId: string, _branch: string, _userId: string, filePath: string) =>
          filePath === 'maps/sub-b.ditamap' ? draftRow : null,
      ),
      findUserDraftByOriginalPath: vi.fn(() => null),
    };

    const bundle = await buildMapClosureBundle(
      ws,
      drafts as unknown as import('../src/modules/locks/draft-service.js').DraftService,
      { projectId: 'p1', branch: 'main', userId: 'user-1' },
      'root.ditamap',
    );

    const draftEntry = bundle.maps.find((m) => m.path === 'maps/sub-b.ditamap');
    expect(draftEntry?.isDraft).toBe(true);
    expect(draftEntry?.content).toContain('Draft B');
    const baselineEntry = bundle.maps.find((m) => m.path === 'root.ditamap');
    expect(baselineEntry?.isDraft).toBe(false);
  });

  it('is strictly read-only: never writes files', async () => {
    const projectDir = createClosureProject('dita-map-closure-readonly-', { cycle: true, withMissing: true });
    const ws = await boundWorkspace(projectDir);
    const writeFileSpy = vi.spyOn(ws, 'writeFile');

    await buildMapClosureBundle(ws, null, null, 'root.ditamap');
    await buildMapClosureBundle(ws, null, null, 'cyc-a.ditamap');

    expect(writeFileSpy).not.toHaveBeenCalled();
  });
});
