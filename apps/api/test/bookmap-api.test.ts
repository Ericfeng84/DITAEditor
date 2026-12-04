import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractBookmapMetadata, parseDitaMap } from '@dita/core';
import { createServer } from '../src/index.js';

const tempDirs: string[] = [];
const WRITER = { 'x-dita-user-id': 'u-writer-lin' };

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 25 Stage 3 — Bookmap file API', () => {
  it('POST /api/files/create with kind=bookmap writes a real OASIS <bookmap>', async () => {
    const workspaceDir = createTempDir('dita-bookmap-ws-');
    const app = createServer({
      workspaceDir,
      importsRootDir: createTempDir('dita-bookmap-imports-'),
      logger: false,
    });
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/files/create',
      payload: {
        path: 'manual.ditamap',
        kind: 'bookmap',
        id: 'product_book',
        title: '产品手册',
        lang: 'zh-CN',
        subtitle: '第二版',
        edition: '2nd',
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.wellFormed).toBe(true);
    expect(body.kind).toBe('ditamap');

    // Phase 13: a headerless create lands in the caller's Draft Overlay, so read it back via the
    // API (which merges baseline + drafts) instead of touching the shared `workDir`.
    const readRes = await app.inject({
      method: 'GET',
      url: '/api/files/content?path=manual.ditamap',
    });
    expect(readRes.statusCode).toBe(200);
    const onDisk = readRes.json().content as string;
    expect(onDisk).toContain(
      '<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">',
    );
    expect(onDisk).toContain('<mainbooktitle>产品手册</mainbooktitle>');
    expect(onDisk).toContain('<booktitlealt>第二版</booktitlealt>');
    expect(onDisk).toContain('<edition>2nd</edition>');
    expect(onDisk).toContain('<toc/>');

    const parsed = parseDitaMap(onDisk);
    expect(parsed.kind).toBe('bookmap');
    expect(parsed.title).toBe('产品手册');
    expect(parsed.bookMeta).toMatchObject({
      mainbooktitle: '产品手册',
      booktitlealt: '第二版',
      edition: '2nd',
    });

    await app.close();
  });

  it('keeps an explicitly supplied .bookmap extension and classifies it as a map', async () => {
    const workspaceDir = createTempDir('dita-bookmap-ext-');
    const app = createServer({
      workspaceDir,
      importsRootDir: createTempDir('dita-bookmap-imports-'),
      logger: false,
    });
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/files/create',
      payload: { path: 'manual.bookmap', kind: 'bookmap', id: 'book', title: 'Book' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().path).toBe('manual.bookmap');
    expect(res.json().kind).toBe('ditamap');

    // The workspace scan must treat a `.bookmap` exactly like a `.ditamap`.
    const ws = await app.inject({ method: 'GET', url: '/api/workspace' });
    expect(ws.statusCode).toBe(200);
    const maps = ws.json().maps as { path: string; title: string }[];
    const book = maps.find((entry) => entry.path === 'manual.bookmap');
    expect(book).toBeTruthy();
    expect(book?.title).toBe('Book');

    // A path without any map extension defaults to `.ditamap`.
    const bare = await app.inject({
      method: 'POST',
      url: '/api/files/create',
      payload: { path: 'second', kind: 'bookmap', id: 'second', title: 'Second' },
    });
    expect(bare.statusCode).toBe(200);
    expect(bare.json().path).toBe('second.ditamap');
    const bareRead = await app.inject({
      method: 'GET',
      url: '/api/files/content?path=second.ditamap',
    });
    expect(bareRead.statusCode).toBe(200);
    expect(bareRead.json().content).toContain(
      '<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">',
    );

    await app.close();
  });

  it('rejects an existing bookmap path without overwrite', async () => {
    const workspaceDir = createTempDir('dita-bookmap-conflict-');
    const app = createServer({
      workspaceDir,
      importsRootDir: createTempDir('dita-bookmap-imports-'),
      logger: false,
    });
    await app.ready();

    const first = await app.inject({
      method: 'POST',
      url: '/api/files/create',
      payload: { path: 'manual.ditamap', kind: 'bookmap', id: 'book', title: 'Book' },
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: 'POST',
      url: '/api/files/create',
      payload: { path: 'manual.ditamap', kind: 'bookmap', id: 'book', title: 'Other' },
    });
    expect(second.statusCode).toBe(409);

    await app.close();
  });
});

describe('Phase 25 Stage 3 — Bookmap manual scaffolding', () => {
  it('creates a starter manual with rootMapKind=bookmap', async () => {
    const root = createTempDir('dita-bookmap-manual-');
    const app = createServer({
      workspaceDir: path.join(root, 'builtin'),
      importsRootDir: path.join(root, 'imports'),
      dbPath: path.join(root, 'bookmap.sqlite'),
      worktreesRootDir: path.join(root, 'worktrees'),
      logger: false,
    });
    await app.ready();

    const created = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: WRITER,
      payload: { name: 'Book Manual', scaffold: 'starter', rootMapKind: 'bookmap' },
    });
    expect(created.statusCode).toBe(200);
    const manual = created.json().manual;
    expect(manual.exists).toBe(true);

    const rootMapPath = path.join(manual.rootDir, 'index.ditamap');
    expect(existsSync(rootMapPath)).toBe(true);
    const xml = readFileSync(rootMapPath, 'utf8');
    expect(xml).toContain(
      '<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">',
    );

    const parsed = parseDitaMap(xml);
    expect(parsed.kind).toBe('bookmap');
    expect(extractBookmapMetadata(xml).mainbooktitle).toBe('Book Manual');
    // The starter topic must land inside the first chapter, not directly under <bookmap>.
    const chapter = parsed.nodes.find((node) => node.tagName === 'chapter');
    expect(chapter?.children?.[0]?.href).toBe('topics/introduction.dita');

    // The default stays a plain map.
    const plain = await app.inject({
      method: 'POST',
      url: '/api/manuals',
      headers: WRITER,
      payload: { name: 'Plain Manual', scaffold: 'starter' },
    });
    expect(plain.statusCode).toBe(200);
    const plainXml = readFileSync(path.join(plain.json().manual.rootDir, 'index.ditamap'), 'utf8');
    expect(plainXml).toContain('<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">');
    expect(parseDitaMap(plainXml).kind).toBe('map');

    await app.close();
  });
});
