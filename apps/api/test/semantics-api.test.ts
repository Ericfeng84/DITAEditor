import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_SOURCE_DIR = path.resolve(__dirname, '../../../samples/demo-dita-project');

describe('Phase 3 Semantic Indexer API (/api/semantics/* & /api/diagnostics)', () => {
  let tempDir: string;
  let importsDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'dita-semantics-api-'));
    importsDir = mkdtempSync(path.join(os.tmpdir(), 'dita-semantics-imports-'));
    cpSync(DEMO_SOURCE_DIR, tempDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    rmSync(importsDir, { recursive: true, force: true });
  });

  it('returns workspace ditavals, root-map keyspaces, conref resolution, and zero demo diagnostics', async () => {
    const app = createServer({ workspaceDir: tempDir, importsRootDir: importsDir, logger: false });
    await app.ready();

    try {
      // 1. Workspace snapshot exposes .ditaval files
      const wsRes = await app.inject({ method: 'GET', url: '/api/workspace' });
      expect(wsRes.statusCode).toBe(200);
      const wsBody = wsRes.json() as {
        ditavals: { path: string; name: string }[];
      };
      expect(wsBody.ditavals.map((d) => d.path)).toEqual(
        expect.arrayContaining(['filters/cloud-edition.ditaval', 'filters/onprem-admin.ditaval']),
      );

      // 2. Semantic context for product-manual.ditamap + cloud-edition.ditaval
      const ctxRes = await app.inject({
        method: 'GET',
        url: '/api/semantics/context?rootMap=product-manual.ditamap&ditaval=filters/cloud-edition.ditaval',
      });
      expect(ctxRes.statusCode).toBe(200);
      const ctx = ctxRes.json() as {
        keyspace: { keys: Record<string, { inlineText?: string; resolvedHref?: string }> };
        activeDitaval: { defaultAction: string } | null;
        topicIndices: { filePath: string }[];
        profilingCatalog: Record<string, string[]>;
      };
      expect(ctx.keyspace.keys['prod_name']?.inlineText).toBe('DITAEditor');
      expect(ctx.keyspace.keys['deployment_mode']?.inlineText).toBe('Web 工作台 · 桌面端 · 自托管 Docker');
      expect(ctx.keyspace.keys['common_reuse']?.resolvedHref).toBe('shared/common-reuse.dita');
      expect(ctx.activeDitaval?.defaultAction).toBe('include');
      expect(ctx.topicIndices.some((t) => t.filePath === 'shared/common-reuse.dita')).toBe(true);
      expect(ctx.profilingCatalog['product']).toEqual(expect.arrayContaining(['cloud', 'onprem']));

      const cleanDiagRes = await app.inject({
        method: 'GET',
        url: '/api/diagnostics?rootMap=product-manual.ditamap',
      });
      expect(cleanDiagRes.statusCode).toBe(200);
      expect((cleanDiagRes.json() as { diagnostics: unknown[] }).diagnostics).toEqual([]);

      // 3. Switching Root Map to maps/admin-book.ditamap swaps key values dynamically
      const bookKsRes = await app.inject({
        method: 'GET',
        url: '/api/semantics/keyspace?rootMap=maps%2Fadmin-book.ditamap',
      });
      expect(bookKsRes.statusCode).toBe(200);
      const bookKs = bookKsRes.json() as {
        keyspace: { keys: Record<string, { inlineText?: string }> };
      };
      expect(bookKs.keyspace.keys['prod_name']?.inlineText).toBe('DITAEditor（私有化部署）');
      expect(bookKs.keyspace.keys['deployment_mode']?.inlineText).toBe('私有化内网 Docker 集群');

      // 4. Resolve document overlay & single conkeyref preview
      const docRes = await app.inject({
        method: 'POST',
        url: '/api/semantics/resolve-document',
        payload: {
          filePath: 'concepts/single-sourcing.dita',
          rootMapPath: 'product-manual.ditamap',
        },
      });
      expect(docRes.statusCode).toBe(200);
      const overlay = docRes.json() as {
        keyrefs: Record<string, { status: string; resolvedText?: string }>;
        conrefs: Record<string, { status: string; resolvedText?: string }>;
        diagnostics: unknown[];
      };
      expect(overlay.keyrefs['prod_name']?.status).toBe('resolved');
      expect(overlay.keyrefs['prod_name']?.resolvedText).toBe('DITAEditor');
      expect(Object.values(overlay.conrefs).some((c) => c.status === 'resolved')).toBe(true);
      expect(overlay.diagnostics).toEqual([]);

      const singleConrefRes = await app.inject({
        method: 'POST',
        url: '/api/semantics/resolve-conref',
        payload: {
          sourceFilePath: 'concepts/single-sourcing.dita',
          sourceTagName: 'note',
          attrName: 'conkeyref',
          rawValue: 'common_reuse/backup_warning',
          rootMapPath: 'product-manual.ditamap',
        },
      });
      expect(singleConrefRes.statusCode).toBe(200);
      const singleConref = singleConrefRes.json() as {
        status: string;
        targetFilePath?: string;
        resolvedText?: string;
      };
      expect(singleConref.status).toBe('resolved');
      expect(singleConref.targetFilePath).toBe('shared/common-reuse.dita');
      expect(singleConref.resolvedText).toContain('DITAEditor');
    } finally {
      await app.close();
    }
  });

  it('incrementally updates keyspace and flags injected conref cycles & undefined keyrefs', async () => {
    const app = createServer({ workspaceDir: tempDir, importsRootDir: importsDir, logger: false });
    await app.ready();

    try {
      // 1. Update product-manual.ditamap keydef -> keyspace refreshes incrementally
      const mapGet = await app.inject({
        method: 'GET',
        url: '/api/files/content?path=product-manual.ditamap',
      });
      const mapXml = (mapGet.json() as { content: string }).content;
      // Rewrite only the prod_name keydef keyword, so the map title stays untouched.
      const updatedMapXml = mapXml.replace(
        /(<keydef keys="prod_name"[\s\S]{0,200}?<keyword>)DITAEditor(<\/keyword>)/,
        '$1DITAEditor NextGen$2',
      );
      expect(updatedMapXml).not.toBe(mapXml);

      const mapPut = await app.inject({
        method: 'PUT',
        url: '/api/files/content',
        payload: { path: 'product-manual.ditamap', content: updatedMapXml },
      });
      expect(mapPut.statusCode).toBe(200);

      const ksRes = await app.inject({
        method: 'GET',
        url: '/api/semantics/keyspace?rootMap=product-manual.ditamap',
      });
      const ksBody = ksRes.json() as {
        keyspace: { keys: Record<string, { inlineText?: string }> };
      };
      expect(ksBody.keyspace.keys['prod_name']?.inlineText).toBe('DITAEditor NextGen');

      // 2. Inject circular conref + undefined keyref in a topic -> /api/diagnostics catches both
      const badTopic = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="bad_loop">
  <title>Broken Topic</title>
  <body>
    <p><keyword keyref="no_such_key"/></p>
    <p id="loop_a" conref="#bad_loop/loop_b"/>
    <p id="loop_b" conref="#bad_loop/loop_a"/>
  </body>
</topic>`;
      const topicPut = await app.inject({
        method: 'PUT',
        url: '/api/files/content',
        payload: { path: 'concepts/broken-loop.dita', content: badTopic },
      });
      expect(topicPut.statusCode).toBe(200);

      const diagRes = await app.inject({
        method: 'GET',
        url: '/api/diagnostics?rootMap=product-manual.ditamap',
      });
      expect(diagRes.statusCode).toBe(200);
      const { diagnostics } = diagRes.json() as {
        diagnostics: {
          filePath: string;
          source: string;
          keyName?: string;
          cycleChain?: string[];
        }[];
      };
      expect(
        diagnostics.some(
          (d) =>
            d.filePath === 'concepts/broken-loop.dita' &&
            d.source === 'keyref' &&
            d.keyName === 'no_such_key',
        ),
      ).toBe(true);
      expect(
        diagnostics.some(
          (d) =>
            d.filePath === 'concepts/broken-loop.dita' &&
            d.source === 'conref-cycle' &&
            (d.cycleChain?.length ?? 0) >= 2,
        ),
      ).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('autoRootMap resolves a top-level root map only when asked to', async () => {
    const app = createServer({ workspaceDir: tempDir, importsRootDir: importsDir, logger: false });
    await app.ready();

    interface OverlayBody {
      rootMapPath: string | null;
      keyrefs: Record<string, { status: string; resolvedText?: string }>;
    }
    const resolve = async (payload: Record<string, unknown>): Promise<OverlayBody> => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/semantics/resolve-document',
        payload: { filePath: 'concepts/single-sourcing.dita', ...payload },
      });
      expect(res.statusCode).toBe(200);
      return res.json() as OverlayBody;
    };

    try {
      // 1. Backwards compatibility: with `autoRootMap` omitted nothing is inferred, exactly like
      //    every pre-Phase-21 caller (the overlay reports `rootMapPath: null`, keys unresolved).
      const legacy = await resolve({ rootMapPath: null });
      expect(legacy.rootMapPath).toBeNull();
      expect(legacy.keyrefs['prod_name']?.status).toBe('unresolved');

      const legacyNoField = await resolve({});
      expect(legacyNoField.rootMapPath).toBeNull();
      expect(legacyNoField.keyrefs['prod_name']?.status).toBe('unresolved');

      // 2. `autoRootMap: true` picks `product-manual.ditamap`: it is the shallowest map and the
      //    only top-level one (maps/getting-started & maps/reference-guide are sub-maps, and
      //    maps/admin-book is deeper), so the demo key resolves to the product-manual value.
      const auto = await resolve({ rootMapPath: null, autoRootMap: true });
      expect(auto.rootMapPath).toBe('product-manual.ditamap');
      expect(auto.keyrefs['prod_name']?.status).toBe('resolved');
      expect(auto.keyrefs['prod_name']?.resolvedText).toBe('DITAEditor');

      // 3. Deterministic across repeated requests (no leaking global state, no mutation).
      const autoAgain = await resolve({ rootMapPath: null, autoRootMap: true });
      expect(autoAgain.rootMapPath).toBe('product-manual.ditamap');

      // 4. An explicit `rootMapPath` always beats `autoRootMap`.
      const explicit = await resolve({
        rootMapPath: 'maps/admin-book.ditamap',
        autoRootMap: true,
      });
      expect(explicit.rootMapPath).toBe('maps/admin-book.ditamap');
      expect(explicit.keyrefs['prod_name']?.resolvedText).toBe('DITAEditor（私有化部署）');

      // 5. The auto-selection left the default (no root map) behaviour untouched.
      const legacyAfter = await resolve({ rootMapPath: null });
      expect(legacyAfter.rootMapPath).toBeNull();
      expect(legacyAfter.keyrefs['prod_name']?.status).toBe('unresolved');
    } finally {
      await app.close();
    }
  });
});

/**
 * Phase 21 `autoRootMap` selection rules, exercised on purpose-built workspaces where the
 * lexicographic / depth tie-break alone would pick the wrong map.
 */
describe('Phase 21 autoRootMap root-map selection', () => {
  let root: string;
  const apps: { close: () => Promise<void> }[] = [];

  afterEach(async () => {
    for (const app of apps.splice(0)) await app.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  async function startApp(files: Record<string, string>) {
    root = mkdtempSync(path.join(os.tmpdir(), 'dita-auto-root-map-'));
    const workspaceDir = path.join(root, 'workspace');
    const importsRootDir = path.join(root, 'manuals');
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(importsRootDir, { recursive: true });
    for (const [relPath, content] of Object.entries(files)) {
      const abs = path.join(workspaceDir, ...relPath.split('/'));
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content, 'utf8');
    }
    const app = createServer({ workspaceDir, importsRootDir, logger: false });
    apps.push(app as unknown as { close: () => Promise<void> });
    await app.ready();
    return app;
  }

  interface OverlayBody {
    rootMapPath: string | null;
    keyrefs: Record<string, { status: string; resolvedText?: string }>;
  }

  async function resolveAuto(
    app: Awaited<ReturnType<typeof startApp>>,
    filePath: string,
  ): Promise<OverlayBody> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/semantics/resolve-document',
      payload: { filePath, rootMapPath: null, autoRootMap: true },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as OverlayBody;
  }

  it('prefers the unreferenced root map over a shallower referenced sub-map', async () => {
    // `chapter.ditamap` is shallowest and sorts first, but `book/root.ditamap` mounts it, so the
    // root map must win: only then does the chapter topic see the book-level keyspace.
    const app = await startApp({
      'chapter.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="chapter"><title>Chapter</title><topicref href="topics/t.dita"/></map>`,
      'book/root.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="root"><title>Root</title>
  <keydef keys="prod_name" processing-role="resource-only"><topicmeta><keywords><keyword>ROOT-BOOK</keyword></keywords></topicmeta></keydef>
  <mapref href="../chapter.ditamap" format="ditamap"/>
  <topicref href="../topics/t.dita"/>
</map>`,
      'topics/t.dita': `<?xml version="1.0" encoding="UTF-8"?>
<topic id="t"><title>T</title><body><p><keyword keyref="prod_name"/></p></body></topic>`,
    });

    const overlay = await resolveAuto(app, 'topics/t.dita');
    expect(overlay.rootMapPath).toBe('book/root.ditamap');
    expect(overlay.keyrefs['prod_name']?.status).toBe('resolved');
    expect(overlay.keyrefs['prod_name']?.resolvedText).toBe('ROOT-BOOK');
  });

  it('falls back to the shallowest, lexicographically first map when every map is referenced', async () => {
    const app = await startApp({
      'x/one.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="one"><title>One</title>
  <keydef keys="prod_name" processing-role="resource-only"><topicmeta><keywords><keyword>ONE</keyword></keywords></topicmeta></keydef>
  <mapref href="../y/two.ditamap" format="ditamap"/>
  <topicref href="../topics/t.dita"/>
</map>`,
      'y/two.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="two"><title>Two</title><mapref href="../x/one.ditamap" format="ditamap"/></map>`,
      'topics/t.dita': `<?xml version="1.0" encoding="UTF-8"?>
<topic id="t"><title>T</title><body><p><keyword keyref="prod_name"/></p></body></topic>`,
    });

    const overlay = await resolveAuto(app, 'topics/t.dita');
    expect(overlay.rootMapPath).toBe('x/one.ditamap');
    expect(overlay.keyrefs['prod_name']?.resolvedText).toBe('ONE');
  });

  it('ignores a workspace with no map at all', async () => {
    const app = await startApp({
      'topics/t.dita': `<?xml version="1.0" encoding="UTF-8"?>
<topic id="t"><title>T</title><body><p><keyword keyref="prod_name"/></p></body></topic>`,
    });

    const overlay = await resolveAuto(app, 'topics/t.dita');
    expect(overlay.rootMapPath).toBeNull();
    expect(overlay.keyrefs['prod_name']?.status).toBe('unresolved');
  });
});
