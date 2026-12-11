import {
  classifyDitaFileKind,
  resolveDitaHref,
  tryParseDitaMap,
  type ParsedDitaMap,
} from '@dita/core';
import { t } from '../../i18n/index.js';
import type { MapBufferState } from '../../map-tree/map-tree-utils';
import {
  isMapClosureLoaded,
  mergeMapClosureEntries,
  toMapClosureEntryInput,
  walkMapClosureByFile,
  withLocalParse,
  type MapClosureEntryInput,
} from '../../map-tree/map-closure';
import { createInMemoryDemoWorkspace } from '../../services/demo-workspace.js';
import { fetchFileContent, fetchMapClosure } from '../../services/workspace-api';
import type { WorkspaceSnapshot } from '../../services/workspace-api';
import { getActiveScope } from '../../services/active-scope.js';
import {
  cancelAllPendingRefreshes,
  cancelOverlayRefresh,
  collectFileSetFromTree,
  memorySemanticIndex,
  resetMemorySemanticIndex,
  storeRuntimeState,
  updateMemoryIndexFile,
} from './internals.js';
import type { StoreGet, StoreSet } from './types.js';

/**
 * Store-internal helpers that need both `set`/`get` and the shared debounce/semantic-index
 * state. Extracted from the store factory so the action slices below stay purely action-shaped.
 */
export function createStoreRuntime(set: StoreSet, get: StoreGet) {
  /** P2: one shared load per `(rootMapPath, forceReload)` — StrictMode / double clicks dedupe. */
  const mapClosureInflight = new Map<string, Promise<void>>();

  /**
   * Per-file debounced document-overlay refresh. In demo (memory) mode this also
   * pushes the newest XML into the semantic index, so neither the index nor the
   * overlay re-parses the whole document on every keystroke.
   */
  const scheduleOverlayRefresh = (filePath: string, xml: string) => {
    cancelOverlayRefresh(filePath);
    const generation = storeRuntimeState.workspaceGeneration;
    const timer = setTimeout(() => {
      storeRuntimeState.overlayDebounceTimers.delete(filePath);
      if (generation !== storeRuntimeState.workspaceGeneration) return;
      const current = get();
      const openTab = current.openTabs.find((t) => t.path === filePath);
      if (openTab && openTab.xml !== xml) return;
      if (current.workspaceMode === 'memory') updateMemoryIndexFile(filePath, xml);
      void current.refreshDocumentOverlay(filePath, xml);
    }, 180);
    storeRuntimeState.overlayDebounceTimers.set(filePath, timer);
  };

  /** Debounced keyspace/overlay rebuild for edits that change project semantics (map/ditaval files). */
  const scheduleSemanticsRefresh = () => {
    if (storeRuntimeState.semanticsDebounceTimer) clearTimeout(storeRuntimeState.semanticsDebounceTimer);
    const generation = storeRuntimeState.workspaceGeneration;
    storeRuntimeState.semanticsDebounceTimer = setTimeout(() => {
      storeRuntimeState.semanticsDebounceTimer = null;
      if (generation !== storeRuntimeState.workspaceGeneration) return;
      void get().refreshSemantics();
      // A map / DITAVAL edit changes keyspace and structure diagnostics too, so the Problems panel
      // must refresh on the same debounce — previously only topics were reactive.
      void get().refreshDiagnostics();
    }, 400);
  };

  /**
   * P4: debounced Map-closure reload for source-mode / tree edits. Repeated calls reset the
   * timer, so a burst of keystrokes triggers exactly one reload; a workspace switch bumps
   * `workspaceGeneration` (and clears the timer in `cancelAllPendingRefreshes`), so a stale
   * reload can never land in the new workspace.
   */
  const scheduleMapTreeReload = (rootMapPath: string, delayMs = 250) => {
    if (storeRuntimeState.mapTreeReloadTimer) clearTimeout(storeRuntimeState.mapTreeReloadTimer);
    const generation = storeRuntimeState.workspaceGeneration;
    storeRuntimeState.mapTreeReloadTimer = setTimeout(() => {
      storeRuntimeState.mapTreeReloadTimer = null;
      if (generation !== storeRuntimeState.workspaceGeneration) return;
      void loadMapTreeBuffers(rootMapPath, false);
    }, Math.max(0, delayMs));
  };

  /**
   * P4: post-first-paint topic-index fetch. Startup calls `refreshSemantics({ includeTopics:
   * false })` to keep the boot payload keyspace-sized; the workspace-wide `topicIndices`
   * arrive via `/api/semantics/ids` once the first screen has rendered.
   */
  const scheduleTopicIndicesRefresh = () => {
    if (storeRuntimeState.topicIndicesTimer) clearTimeout(storeRuntimeState.topicIndicesTimer);
    const generation = storeRuntimeState.workspaceGeneration;
    storeRuntimeState.topicIndicesTimer = setTimeout(() => {
      storeRuntimeState.topicIndicesTimer = null;
      if (generation !== storeRuntimeState.workspaceGeneration) return;
      void get().refreshTopicIndices();
    }, 0);
  };

  /**
   * P0: post-first-paint boot work. The Map closure and the first topic now own the critical
   * path; the keyspace context, diagnostics and topic-id index are requested only after
   * `workspaceReady` has rendered. All three are generation-guarded so a workspace switch
   * cannot let stale responses land in the new session.
   */
  const scheduleBootRefresh = () => {
    if (storeRuntimeState.bootRefreshTimer) {
      clearTimeout(storeRuntimeState.bootRefreshTimer);
    }
    const generation = storeRuntimeState.workspaceGeneration;
    storeRuntimeState.bootRefreshTimer = setTimeout(() => {
      storeRuntimeState.bootRefreshTimer = null;
      if (generation !== storeRuntimeState.workspaceGeneration) return;
      void get().refreshSemantics({ includeTopics: false, refreshActiveOverlay: false });
      void get().refreshDiagnostics();
      scheduleTopicIndicesRefresh();
    }, 0);
  };

  /**
   * P4: background re-validation of reused Map buffers, 2s after first paint. A
   * `forceReload` bundle refetch refreshes stale `contentHash`es; P2's merge keeps any
   * dirty buffer (`xml !== baselineXml`) byte-for-byte, so unsaved edits survive.
   */
  const scheduleMapRevalidation = (rootMapPath: string) => {
    if (storeRuntimeState.mapRevalidationTimer) {
      clearTimeout(storeRuntimeState.mapRevalidationTimer);
    }
    const generation = storeRuntimeState.workspaceGeneration;
    storeRuntimeState.mapRevalidationTimer = setTimeout(() => {
      storeRuntimeState.mapRevalidationTimer = null;
      if (generation !== storeRuntimeState.workspaceGeneration) return;
      void loadMapTreeBuffers(rootMapPath, true);
    }, 2000);
  };

  const applySnapshotToState = (snapshot: WorkspaceSnapshot) => {
    const nextFileSet = collectFileSetFromTree(snapshot.files);
    set({
      workspaceRootDir: snapshot.rootDir,
      workspaceDefaultRootDir: snapshot.defaultRootDir,
      workspaceName: snapshot.name,
      fileTree: snapshot.files,
      fileSet: nextFileSet,
      workspaceMaps: snapshot.maps,
      workspaceDitavals: snapshot.ditavals ?? [],
      topicTitles: snapshot.topicTitles,
      topicTypes: snapshot.topicTypes ?? {},
    });
    return nextFileSet;
  };

  /**
   * Phase 13: read a file plus the hash of the bytes it was read from. The hash travels back on
   * save as `expectedHash`, which is how the API detects that another editor saved in between.
   */
  const readTextMetaFromActiveSource = async (
    filePath: string,
  ): Promise<{ xml: string | null; contentHash: string | null }> => {
    const state = get();
    // Prefer open tab or loaded map buffer if already in memory
    const openTab = state.openTabs.find((t) => t.path === filePath);
    if (openTab) return { xml: openTab.xml, contentHash: openTab.contentHash ?? null };
    const mapBuf = state.mapBuffers[filePath];
    if (mapBuf) return { xml: mapBuf.xml, contentHash: mapBuf.contentHash ?? null };

    if (state.workspaceMode === 'memory') {
      return { xml: state.memoryFiles[filePath] ?? null, contentHash: null };
    }

    try {
      const res = await fetchFileContent(filePath);
      return { xml: res.content, contentHash: res.contentHash ?? null };
    } catch {
      return { xml: null, contentHash: null };
    }
  };

  const readTextFromActiveSource = async (filePath: string): Promise<string | null> =>
    (await readTextMetaFromActiveSource(filePath)).xml;

  /** Memory (offline demo) mode keeps its original serial walk over `memoryFiles`. */
  const loadMemoryMapTreeBuffers = async (rootMapPath: string, forceReload: boolean) => {
    const visited = new Set<string>();
    const nextBuffers: Record<string, MapBufferState> = { ...get().mapBuffers };

    const loadRecursive = async (mapPath: string) => {
      if (visited.has(mapPath)) return;
      visited.add(mapPath);

      const existing = nextBuffers[mapPath];
      let xml: string | null = existing && !forceReload ? existing.xml : null;
      let contentHash: string | null = existing?.contentHash ?? null;

      if (xml === null) {
        if (get().workspaceMode === 'memory') {
          xml = get().memoryFiles[mapPath] ?? null;
        } else {
          try {
            const res = await fetchFileContent(mapPath);
            xml = res.content;
            contentHash = res.contentHash ?? null;
          } catch {
            xml = null;
          }
        }
      }

      if (xml === null) return;

      // P3: one parse decides wellFormed/xmlError, the parsed cache, and the sub-map walk.
      const res = tryParseDitaMap(xml);
      if (!existing || forceReload) {
        nextBuffers[mapPath] = {
          path: mapPath,
          baselineXml: existing?.baselineXml ?? xml,
          xml,
          undoStack: existing?.undoStack ?? [],
          redoStack: existing?.redoStack ?? [],
          xmlError: res.ok ? null : res.error,
          parsed: res.ok ? res.parsed : undefined,
          contentHash,
        };
      }

      if (res.ok) {
        const parsed: ParsedDitaMap = res.parsed;
        for (const ref of parsed.references) {
          if (!ref.isSubmapRef) continue;
          const resolved = resolveDitaHref(mapPath, ref.href);
          if (!resolved.isExternal && !resolved.escapesRoot && resolved.targetPath) {
            await loadRecursive(resolved.targetPath);
          }
        }
      }
    };

    await loadRecursive(rootMapPath);
    set({ mapBuffers: nextBuffers });
  };

  /** Per-file fetch for the fallback walk; clean cached buffers never hit the network again. */
  const fetchMapFileForFallback = async (
    mapPath: string,
    forceReload: boolean,
  ): Promise<{ content: string; contentHash: string | null } | null> => {
    const existing = get().mapBuffers[mapPath];
    if (!forceReload && existing && existing.xml === existing.baselineXml) {
      return { content: existing.xml, contentHash: existing.contentHash ?? null };
    }
    try {
      const res = await fetchFileContent(mapPath);
      return { content: res.content, contentHash: res.contentHash ?? null };
    } catch {
      return null;
    }
  };

  /** Commit the root map buffer on its own so the Map tree paints before the closure lands. */
  const commitRootMapBuffer = (entry: MapClosureEntryInput) => {
    if (get().mapBuffers[entry.path]) return;
    const merged = mergeMapClosureEntries(get().mapBuffers, [entry]);
    set({ mapBuffers: merged.buffers });
  };

  const runLoadMapTreeBuffers = async (rootMapPath: string, forceReload: boolean) => {
    if (get().workspaceMode === 'memory') {
      await loadMemoryMapTreeBuffers(rootMapPath, forceReload);
      return;
    }

    // Already-loaded closure (e.g. switching back to a root map): zero network.
    if (!forceReload && isMapClosureLoaded(rootMapPath, get().mapBuffers)) return;

    const shouldAnnounceLoading = !get().mapBuffers[rootMapPath];
    if (shouldAnnounceLoading) set({ loadingMapTreePath: rootMapPath });

    try {
      // Preferred path: one bundle request for the whole `<mapref>` closure.
      let bundleEntries: MapClosureEntryInput[] = [];
      let bundleComplete = false;
      try {
        const bundle = await fetchMapClosure(rootMapPath);
        // P3: the wire protocol carries no parsed tree, so parse each entry exactly once
        // here; buffers then hold a ready-to-use AST for the tree/closure/inspector.
        bundleEntries = bundle.maps.map((map) =>
          withLocalParse({
            path: map.path,
            content: map.content,
            contentHash: map.contentHash,
            wellFormed: map.wellFormed,
            xmlError: map.xmlError ?? null,
          }),
        );
        // Progressive render: the root buffer alone, then everything in one commit.
        const rootEntry = bundleEntries.find((entry) => entry.path === bundle.root);
        if (rootEntry) commitRootMapBuffer(rootEntry);
        bundleComplete = !bundle.truncated;
      } catch {
        // Old server (404) or a transient failure → fall back to per-file fetching below.
        bundleEntries = [];
        bundleComplete = false;
      }

      if (bundleComplete) {
        const merged = mergeMapClosureEntries(get().mapBuffers, bundleEntries);
        set({ mapBuffers: merged.buffers });
        return;
      }

      if (bundleEntries.length > 0) {
        // Truncated bundle: keep the partial contents (clean buffers act as a fetch cache
        // in the walk below) and fill the remaining closure per file.
        const partial = mergeMapClosureEntries(get().mapBuffers, bundleEntries);
        set({ mapBuffers: partial.buffers });
      }

      // Fallback: BFS by file with a bounded worker pool (root commits first).
      const walked = await walkMapClosureByFile(
        rootMapPath,
        (mapPath) => fetchMapFileForFallback(mapPath, forceReload),
        {
          concurrency: 6,
          onRootEntry: (rootEntry) => commitRootMapBuffer(rootEntry),
        },
      );
      const merged = mergeMapClosureEntries(get().mapBuffers, walked.entries);
      set({ mapBuffers: merged.buffers });
    } finally {
      if (get().loadingMapTreePath === rootMapPath) set({ loadingMapTreePath: null });
    }
  };

  /**
   * Load the `<mapref>` closure of `rootMapPath` into `mapBuffers`.
   *
   * API mode prefers the one-request bundle (`/api/files/maps`); failures and truncated
   * bundles fall back to a 6-worker per-file BFS. Concurrent calls for the same
   * `(rootMapPath, forceReload)` share a single in-flight promise.
   */
  const loadMapTreeBuffers = (rootMapPath: string, forceReload = false): Promise<void> => {
    const inflightKey = `${forceReload ? 'force' : 'soft'}\u0000${rootMapPath}`;
    const existingRun = mapClosureInflight.get(inflightKey);
    if (existingRun) return existingRun;
    const run = runLoadMapTreeBuffers(rootMapPath, forceReload).finally(() => {
      if (mapClosureInflight.get(inflightKey) === run) mapClosureInflight.delete(inflightKey);
    });
    mapClosureInflight.set(inflightKey, run);
    return run;
  };

  /** Optional pre-parsed map tree so callers holding a buffer skip the re-parse. */
  const findFirstTopicInWorkspace = (
    mapXml: string | null,
    mapPath: string | null,
    fileSet: Set<string>,
    parsed?: ParsedDitaMap,
  ): string | null => {
    if (mapXml && mapPath) {
      let parsedMap = parsed;
      if (!parsedMap) {
        const res = tryParseDitaMap(mapXml);
        if (res.ok) parsedMap = res.parsed;
      }
      if (parsedMap) {
        for (const ref of parsedMap.references) {
          if (ref.isSubmapRef) continue;
          const res = resolveDitaHref(mapPath, ref.href);
          if (!res.isExternal && !res.escapesRoot && res.targetPath && fileSet.has(res.targetPath)) {
            const kind = classifyDitaFileKind(res.targetPath);
            if (kind === 'topic') return res.targetPath;
          }
        }
      }
    }
    for (const path of fileSet) {
      if (classifyDitaFileKind(path) === 'topic') return path;
    }
    return mapPath;
  };

  /** Adopt an API workspace snapshot and open its first map/topic. */
  const adoptApiWorkspaceSnapshot = async (
    snapshot: WorkspaceSnapshot,
    statusMessage: string,
  ): Promise<void> => {
    cancelAllPendingRefreshes();
    const fSet = applySnapshotToState(snapshot);
    const firstMap = snapshot.maps[0]?.path ?? null;
    set({
      workspaceMode: 'api',
      mapBuffers: {},
      openTabs: [],
      activeTabPath: null,
      activeRootMapPath: firstMap,
      activeDitavalPath: null,
      activeDitaval: null,
      documentOverlays: {},
      selectedMapNode: firstMap ? { mapPath: firstMap, elementPath: null } : null,
      loadingWorkspace: false,
      statusMessage,
    });
    // P4: record the boot key so a later Hub re-entry into the same manual/branch can reuse
    // buffers (adopt itself always starts from an empty buffer map).
    storeRuntimeState.lastBootKey = `${snapshot.rootDir}::${getActiveScope().branch ?? ''}`;

    if (firstMap) {
      await loadMapTreeBuffers(firstMap, true);
      const rootBuffer = get().mapBuffers[firstMap];
      const firstTopic = findFirstTopicInWorkspace(
        rootBuffer?.xml ?? null,
        firstMap,
        fSet,
        rootBuffer?.parsed,
      );
      if (firstTopic) await get().openFileTab(firstTopic);
    } else {
      const firstTopic = findFirstTopicInWorkspace(null, null, fSet);
      if (firstTopic) await get().openFileTab(firstTopic);
    }

    // Opening/importing a project cancels any in-flight boot; this snapshot is now the live
    // workspace, so startup effects must stop waiting for the cancelled boot.
    set({ workspaceReady: true });
    // P4: keyspace-only semantics on first paint; the topic-index lands right after.
    await get().refreshSemantics({ includeTopics: false });
    await get().refreshDiagnostics();
    scheduleTopicIndicesRefresh();
    await get().refreshRecentWorkspaces().catch(() => undefined);
  };

  const activateMemoryFallback = (reason?: string) => {
    cancelAllPendingRefreshes();
    const demo = createInMemoryDemoWorkspace();
    const fSet = collectFileSetFromTree(demo.snapshot.files);
    const defaultRootMap = demo.snapshot.maps[0]?.path ?? null;
    resetMemorySemanticIndex(demo.files);

    set({
      workspaceMode: 'memory',
      workspaceRootDir: demo.snapshot.rootDir,
      workspaceDefaultRootDir: demo.snapshot.rootDir,
      workspaceName: demo.snapshot.name,
      fileTree: demo.snapshot.files,
      fileSet: fSet,
      workspaceMaps: demo.snapshot.maps,
      workspaceDitavals: demo.snapshot.ditavals,
      topicTitles: demo.snapshot.topicTitles,
      topicTypes: demo.snapshot.topicTypes ?? {},
      activeRootMapPath: defaultRootMap,
      activeDitavalPath: null,
      activeDitaval: null,
      keyspace: defaultRootMap ? memorySemanticIndex.getKeyspace(defaultRootMap) : null,
      topicIndices: memorySemanticIndex.getAllTopicIndices(),
      profilingCatalog: memorySemanticIndex.getProfilingCatalog(),
      documentOverlays: {},
      memoryFiles: { ...demo.files },
      memoryAssets: { ...demo.assets },
      mapBuffers: {},
      openTabs: [],
      activeTabPath: null,
      loadingWorkspace: false,
      statusMessage: reason ?? t('status.loadedOfflineDemo'),
    });

    if (defaultRootMap) {
      void get()
        .selectRootMap(defaultRootMap)
        .then(async () => {
          const firstTopic = findFirstTopicInWorkspace(
            demo.files[defaultRootMap] ?? null,
            defaultRootMap,
            fSet,
            get().mapBuffers[defaultRootMap]?.parsed,
          );
          if (firstTopic) {
            await get().openFileTab(firstTopic);
          }
          await get().refreshDiagnostics();
        });
    }
  };

  return {
    scheduleOverlayRefresh,
    scheduleSemanticsRefresh,
    scheduleMapTreeReload,
    scheduleTopicIndicesRefresh,
    scheduleBootRefresh,
    scheduleMapRevalidation,
    applySnapshotToState,
    readTextFromActiveSource,
    readTextMetaFromActiveSource,
    loadMapTreeBuffers,
    findFirstTopicInWorkspace,
    adoptApiWorkspaceSnapshot,
    activateMemoryFallback,
  };
}

export type StoreRuntime = ReturnType<typeof createStoreRuntime>;
