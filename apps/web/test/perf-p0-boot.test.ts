import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveScope, setActiveScope } from '../src/services/active-scope';
import { useEditorStore } from '../src/store/editor-store';
import {
  cancelAllPendingRefreshes,
  storeRuntimeState,
} from '../src/store/editor-store/internals';
import { useGitStore } from '../src/store/git-store';

/**
 * P0 startup orchestration contracts (map-load performance plan §4.P0):
 * - React StrictMode / a topic deep link shares one `initWorkspace` run, not two downloads;
 * - the Map closure starts before keyspace context / diagnostics / topic ids, which wait for
 *   the post-first-paint timer;
 * - Git identity is single-flight, `refreshGit` no longer pulls `/api/git/branches` on every
 *   status refresh, and the branch list is loaded explicitly by the Git panel.
 */

const USER = {
  id: 'u-p0',
  displayName: 'P0 User',
  initials: 'P0',
  email: 'p0@dita.local',
  color: '#0f766e',
  role: 'writer' as const,
};

const IDENTITY = { currentUser: USER, users: [USER], roles: [] };

const MAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<map id="m_p0">
  <title>P0 Map</title>
  <topicref href="topics/a.dita"/>
</map>`;

const TOPIC_A_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="topic_a"><title>Topic A</title><body><p>Body</p></body></topic>`;

const SNAPSHOT = {
  rootDir: '/ws/manual-p0',
  defaultRootDir: '/ws/manual-p0',
  name: 'Manual P0',
  maps: [
    {
      path: 'root.ditamap',
      name: 'root.ditamap',
      kind: 'ditamap' as const,
      title: 'P0 Map',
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

const KEYS_CONTEXT = {
  branch: 'main',
  rootMapPath: 'root.ditamap',
  ditavalPath: null,
  keyspace: { keys: {} },
  topicIndices: [],
  profilingCatalog: {
    audience: [],
    platform: [],
    product: [],
    otherprops: [],
    props: [],
    rev: [],
  },
  ditavals: [],
  activeDitaval: null,
  indexedAt: 1,
};

const GIT_STATUS = {
  initialized: true,
  branch: 'main',
  projectId: 'manual-p0',
  workDir: '/ws/manual-p0',
  projectRootDir: '/ws/manual-p0',
  locks: [],
  userDrafts: [],
  externalDirtyFiles: [],
  dirtyFiles: [],
  lastCommit: null,
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  });
}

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
  if (url.includes('/api/semantics/ids')) return jsonResponse({ topics: [] });
  if (url.includes('/api/semantics/context')) return jsonResponse(KEYS_CONTEXT);
  if (url.includes('/api/semantics/resolve-document')) {
    return jsonResponse({ keyrefs: {}, conrefs: {}, diagnostics: [] });
  }
  if (url.includes('/api/diagnostics')) return jsonResponse({ diagnostics: [] });
  if (url.includes('/api/identity')) return jsonResponse(IDENTITY);
  if (url.includes('/api/git/status')) return jsonResponse(GIT_STATUS);
  if (url.includes('/api/git/branches')) return jsonResponse({ branches: [] });
  return jsonResponse({});
}

function resetStore() {
  cancelAllPendingRefreshes();
  storeRuntimeState.lastBootKey = null;
  useEditorStore.setState({
    workspaceMode: 'memory',
    workspaceReady: false,
    mapBuffers: {},
    openTabs: [],
    activeTabPath: null,
    keyspace: null,
    topicIndices: [],
    documentOverlays: {},
  });
}

function callsTo(fragment: string): string[] {
  return currentMock().urls.filter((url) => url.includes(fragment));
}

describe('P0 workspace boot single-flight', () => {
  beforeEach(() => {
    setActiveScope({ manualId: 'manual-p0', branch: 'main' });
    resetStore();
    installApiFetchMock();
  });

  afterEach(() => {
    clearActiveScope();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetStore();
  });

  it('shares one boot between StrictMode double invocations', async () => {
    const first = useEditorStore.getState().initWorkspace();
    const second = useEditorStore.getState().initWorkspace();

    await Promise.all([first, second]);

    expect(callsTo('/api/workspace')).toHaveLength(1);
    expect(callsTo('/api/files/maps')).toHaveLength(1);
    expect(useEditorStore.getState().workspaceReady).toBe(true);
    expect(useEditorStore.getState().mapBuffers['root.ditamap']).toBeDefined();
  });

  it('loads the Map closure before the post-first-paint keyspace/diagnostics work', async () => {
    await useEditorStore.getState().initWorkspace();

    // The Map bundle, the first topic and its overlay are done; the heavy semantic payloads
    // are not on the wire yet.
    expect(callsTo('/api/files/maps')).toHaveLength(1);
    expect(callsTo('/api/files/content')).not.toHaveLength(0);
    expect(callsTo('/api/semantics/context')).toHaveLength(0);
    expect(callsTo('/api/diagnostics')).toHaveLength(0);
    expect(callsTo('/api/semantics/ids')).toHaveLength(0);
    // The first tab already resolved its overlay; the deferred keyspace refresh must not
    // post the same document a second time.
    expect(callsTo('/api/semantics/resolve-document')).toHaveLength(1);

    // The deferred work is a nested `setTimeout(0)`: poll instead of sleeping a fixed 10ms,
    // which raced the timer on slower/loaded CI runners (`[]` instead of one `/semantics/ids`).
    await vi.waitFor(() => expect(callsTo('/api/semantics/ids')).toHaveLength(1));

    const contextCalls = callsTo('/api/semantics/context');
    expect(contextCalls).toHaveLength(1);
    expect(contextCalls[0]).toContain('includeTopics=0');
    expect(callsTo('/api/diagnostics')).toHaveLength(1);
    expect(callsTo('/api/semantics/ids')).toHaveLength(1);
    expect(callsTo('/api/semantics/resolve-document')).toHaveLength(1);

    // The Map request must precede the deferred payloads.
    const all = currentMock().urls;
    expect(all.indexOf(contextCalls[0]!)).toBeGreaterThan(
      all.findIndex((url) => url.includes('/api/files/maps')),
    );
  });
});

describe('P0 Git boot orchestration', () => {
  beforeEach(() => {
    setActiveScope({ manualId: 'manual-p0', branch: 'main' });
    useGitStore.setState({
      identity: null,
      currentUser: null,
      status: null,
      branches: [],
      locks: [],
      loading: false,
      error: null,
    });
    installApiFetchMock();
  });

  afterEach(() => {
    clearActiveScope();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares one identity request between concurrent initialize calls', async () => {
    await Promise.all([
      useGitStore.getState().initialize(),
      useGitStore.getState().initialize(),
    ]);

    expect(callsTo('/api/identity')).toHaveLength(1);
    expect(useGitStore.getState().currentUser?.id).toBe(USER.id);
  });

  it('refreshes status without pulling the branch list', async () => {
    await useGitStore.getState().refreshGit();

    expect(callsTo('/api/git/status')).toHaveLength(1);
    expect(callsTo('/api/git/branches')).toHaveLength(0);

    await useGitStore.getState().loadBranches();
    expect(callsTo('/api/git/branches')).toHaveLength(1);
  });
});
