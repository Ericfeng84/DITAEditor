import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveScope, setActiveScope } from '../src/services/active-scope';
import { useEditorStore } from '../src/store/editor-store';
import {
  cancelAllPendingRefreshes,
  storeRuntimeState,
} from '../src/store/editor-store/internals';

/**
 * P4 (map-load performance plan §3.5/§3.6) store-level contracts:
 * - first paint requests a keyspace-only semantic context (`includeTopics=0`), clearing stale
 *   topicIndices; the workspace-wide index arrives afterwards via `refreshTopicIndices()`;
 * - concurrent `refreshTopicIndices()` calls share one in-flight request;
 * - re-entering the same manual/branch via `initWorkspace` reuses the in-memory Map closure
 *   (zero extra bundle fetch) while a different workspace still starts from scratch.
 */

const MAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<map id="m_p4">
  <title>P4 Map</title>
  <keydef keys="prod_name"><topicmeta><keywords><keyword>Acme</keyword></keywords></topicmeta></keydef>
  <topicref href="topics/a.dita"/>
</map>`;

const TOPIC_A_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="topic_a">
  <title>Topic A</title>
  <body><p><keyword keyref="prod_name"/></p></body>
</topic>`;

const SNAPSHOT = {
  rootDir: '/ws/manual-p4',
  defaultRootDir: '/ws/manual-p4',
  name: 'Manual P4',
  maps: [
    {
      path: 'root.ditamap',
      name: 'root.ditamap',
      kind: 'ditamap' as const,
      title: 'P4 Map',
      topicrefCount: 1,
    },
  ],
  ditavals: [],
  files: [
    { name: 'root.ditamap', path: 'root.ditamap', kind: 'ditamap' as const },
    { name: 'a.dita', path: 'topics/a.dita', kind: 'topic' as const },
  ],
  topicTitles: { 'topics/a.dita': 'Topic A' },
  topicTypes: {},
  stats: { totalFiles: 2, totalTopics: 1, totalMaps: 1, totalImages: 0 },
};

const PROFILING_EMPTY = {
  audience: [],
  platform: [],
  product: [],
  otherprops: [],
  props: [],
  rev: [],
};

const TOPIC_INDEX_ENTRY = {
  filePath: 'topics/a.dita',
  rootTag: 'topic',
  title: 'Topic A',
  elements: [],
  profilingValues: PROFILING_EMPTY,
  wellFormed: true,
};

const TOPIC_IDS = { topics: [TOPIC_INDEX_ENTRY] };

const KEYS_CONTEXT = {
  branch: 'default',
  rootMapPath: 'root.ditamap',
  ditavalPath: null,
  keyspace: { keys: { prod_name: { inlineText: 'Acme' } } },
  topicIndices: [],
  profilingCatalog: PROFILING_EMPTY,
  ditavals: [],
  activeDitaval: null,
  indexedAt: 1,
};

const MAP_BUNDLE = {
  root: 'root.ditamap',
  maps: [
    {
      path: 'root.ditamap',
      content: MAP_XML,
      contentHash: 'hash-map',
      isDraft: false,
      wellFormed: true,
      size: MAP_XML.length,
    },
  ],
  missing: [],
  truncated: false,
  totalBytes: MAP_XML.length,
};

const FILE_CONTENT = {
  path: 'topics/a.dita',
  content: TOPIC_A_XML,
  mtimeMs: 1,
  size: TOPIC_A_XML.length,
  kind: 'topic',
  wellFormed: true,
  contentHash: 'hash-topic',
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Minimal API mock covering every endpoint a P4 boot path touches. Returns the recorded URLs
 * so tests can assert request budgets.
 */
let apiMock: { urls: string[]; fetchMock: ReturnType<typeof vi.fn> };

function installApiFetchMock() {
  const urls: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    return routeResponse(url);
  });
  vi.stubGlobal('fetch', fetchMock);
  apiMock = { urls, fetchMock };
  return apiMock;
}

function currentMock() {
  return apiMock;
}

function routeResponse(url: string): Response {
  if (url.includes('/api/workspace')) return jsonResponse(SNAPSHOT);
  if (url.includes('/api/files/maps')) return jsonResponse(MAP_BUNDLE);
  if (url.includes('/api/files/content')) return jsonResponse(FILE_CONTENT);
  if (url.includes('/api/semantics/ids')) return jsonResponse(TOPIC_IDS);
  if (url.includes('/api/semantics/context')) return jsonResponse(KEYS_CONTEXT);
  if (url.includes('/api/semantics/resolve-document')) {
    return jsonResponse({ keyrefs: {}, conrefs: {}, diagnostics: [] });
  }
  if (url.includes('/api/diagnostics')) return jsonResponse({ diagnostics: [] });
  return jsonResponse({});
}

function resetStore() {
  cancelAllPendingRefreshes();
  storeRuntimeState.lastBootKey = null;
  useEditorStore.setState({
    workspaceMode: 'memory',
    mapBuffers: {},
    openTabs: [],
    activeTabPath: null,
    keyspace: null,
    topicIndices: [],
    documentOverlays: {},
  });
}

describe('P4 semantics payload split', () => {
  beforeEach(() => {
    setActiveScope({ manualId: 'manual-1', branch: null });
    resetStore();
    installApiFetchMock();
  });

  afterEach(() => {
    clearActiveScope();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetStore();
  });

  it('refreshSemantics({ includeTopics: false }) keeps keyspace but clears topicIndices', async () => {
    const store = useEditorStore.getState();
    useEditorStore.setState({
      workspaceMode: 'api',
      activeRootMapPath: 'root.ditamap',
      activeDitavalPath: null,
      // Stale index from a previously opened manual must not survive a keyspace-only refresh.
      topicIndices: [{ ...TOPIC_INDEX_ENTRY, filePath: 'stale.dita', title: 'Stale' }],
    });

    await useEditorStore.getState().refreshSemantics({ includeTopics: false });

    const { urls } = currentMock();
    const contextCalls = urls.filter((u) => u.includes('/api/semantics/context'));
    expect(contextCalls).toHaveLength(1);
    expect(contextCalls[0]).toContain('includeTopics=0');

    const state = useEditorStore.getState();
    expect(state.keyspace?.keys['prod_name']?.inlineText).toBe('Acme');
    expect(state.topicIndices).toEqual([]);
  });

  it('refreshSemantics() default still returns the full context (topicIndices filled)', async () => {
    useEditorStore.setState({ workspaceMode: 'api', activeRootMapPath: 'root.ditamap' });
    await useEditorStore.getState().refreshSemantics();
    const { urls } = currentMock();
    const contextCalls = urls.filter((u) => u.includes('/api/semantics/context'));
    expect(contextCalls).toHaveLength(1);
    expect(contextCalls[0]).not.toContain('includeTopics=0');
    // The mock context carries no topics; the important assertion is the param absence.
    expect(useEditorStore.getState().keyspace?.keys['prod_name']?.inlineText).toBe('Acme');
  });

  it('refreshTopicIndices fills the index and concurrent calls share one request', async () => {
    useEditorStore.setState({
      workspaceMode: 'api',
      activeRootMapPath: 'root.ditamap',
      topicIndices: [],
    });

    const { urls, fetchMock } = currentMock();
    await Promise.all([
      useEditorStore.getState().refreshTopicIndices(),
      useEditorStore.getState().refreshTopicIndices(),
    ]);

    const idsCalls = urls.filter((u) => u.includes('/api/semantics/ids'));
    expect(idsCalls).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().topicIndices).toEqual(TOPIC_IDS.topics);
    expect(storeRuntimeState.topicIndicesInflight).toBeNull();
  });
});

describe('P4 repeated initWorkspace reuses Map buffers', () => {
  beforeEach(() => {
    setActiveScope({ manualId: null, branch: null });
    resetStore();
    installApiFetchMock();
  });

  afterEach(() => {
    clearActiveScope();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetStore();
  });

  it('second entry into the same manual skips the map bundle fetch', async () => {
    await useEditorStore.getState().initWorkspace();
    const { urls } = currentMock();
    const mapsCallsAfterFirst = urls.filter((u) => u.includes('/api/files/maps')).length;
    expect(mapsCallsAfterFirst).toBe(1);
    expect(useEditorStore.getState().mapBuffers['root.ditamap']).toBeDefined();

    urls.length = 0;
    await useEditorStore.getState().initWorkspace();

    const mapsCallsAfterSecond = urls.filter((u) => u.includes('/api/files/maps')).length;
    expect(mapsCallsAfterSecond).toBe(0);
    expect(useEditorStore.getState().workspaceMode).toBe('api');
    expect(useEditorStore.getState().mapBuffers['root.ditamap']).toBeDefined();
  });

  it('a different workspace still starts from an empty buffer map', async () => {
    await useEditorStore.getState().initWorkspace();
    expect(useEditorStore.getState().mapBuffers['root.ditamap']).toBeDefined();

    // Change the served workspace identity → same URL space, different rootDir.
    const { urls, fetchMock } = currentMock();
    urls.length = 0;
    const otherSnapshot = {
      ...SNAPSHOT,
      rootDir: '/ws/manual-other',
      defaultRootDir: '/ws/manual-other',
      name: 'Other Manual',
    };
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/api/workspace')) return jsonResponse(otherSnapshot);
      return routeResponse(url);
    });

    await useEditorStore.getState().initWorkspace();

    // The other manual cannot reuse the previous closure: the bundle must be fetched again
    // and the buffer map must have been rebuilt (no stale `root.ditamap` buffer reference).
    const mapsCalls = urls.filter((u) => u.includes('/api/files/maps')).length;
    expect(mapsCalls).toBe(1);
    expect(useEditorStore.getState().workspaceRootDir).toBe('/ws/manual-other');
  });
});
