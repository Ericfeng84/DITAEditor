import {
  checkXmlWellFormed,
  DitaSemanticIndex,
  extractDitaDocumentTitle,
  extractDitaDocumentTitleFromDocument,
} from '@dita/core';
import type { DitaFileKind, DitaProfilingAttrName } from '@dita/core';
import { getCurrentLocale, onLocaleChange } from '../../i18n/index.js';
import { createInMemoryDemoWorkspace } from '../../services/demo-workspace.js';
import type { WorkspaceDiagnostic, WorkspaceFileNode } from '../../services/workspace-api';
import type { EditorWorkbenchState, OpenEditorTab, WorkbenchAlert } from './types.js';

let alertSequence = 0;

/**
 * Build a `WorkbenchAlert` with a fresh id.
 * The id is what lets the banner re-announce a repeated failure (e.g. two saves on the same
 * file) instead of looking like nothing happened.
 */
export function nextWorkbenchAlert(alert: Omit<WorkbenchAlert, 'id'>): WorkbenchAlert {
  alertSequence += 1;
  return { id: alertSequence, ...alert };
}

export function collectFileSetFromTree(nodes: readonly WorkspaceFileNode[]): Set<string> {
  const set = new Set<string>();
  const walk = (list: readonly WorkspaceFileNode[]) => {
    for (const n of list) {
      if (n.kind === 'directory') {
        if (n.children) walk(n.children);
      } else {
        set.add(n.path);
      }
    }
  };
  walk(nodes);
  return set;
}

export function detectTopicTypeFromXml(xml: string, fallbackKind: DitaFileKind): OpenEditorTab['docType'] {
  if (fallbackKind === 'ditamap') return 'map';
  if (fallbackKind === 'ditaval') return 'ditaval';
  // `troubleshooting` / `glossentry` are Stage 1 topic types: they must NOT collapse to `topic`,
  // otherwise the breadcrumb chip and the authoring guide render the generic topic copy.
  const m = /<(concept|task|reference|troubleshooting|glossentry|topic|map|bookmap)\b/.exec(xml);
  if (!m) return 'topic';
  switch (m[1]) {
    case 'concept':
    case 'task':
    case 'reference':
    case 'troubleshooting':
    case 'glossentry':
    case 'topic':
    case 'map':
    // Phase 25 Stage 3: `<bookmap>` is a first-class root, so a tab opens as `bookmap`
    // (own glyph + badge) instead of collapsing into the plain `map` docType.
    case 'bookmap':
      return m[1];
    default:
      return 'topic';
  }
}

export function extractTitleSafe(xml: string, fallback: string): string {
  return extractDitaDocumentTitle(xml) ?? fallback;
}

export function extractTitleFromCheck(
  check: ReturnType<typeof checkXmlWellFormed>,
  fallback: string,
): string {
  return check.ok
    ? (extractDitaDocumentTitleFromDocument(check.parsed.document) ?? fallback)
    : fallback;
}

/**
 * P3: derive an editor tab title from a `tryParseDitaMap` result instead of parsing again.
 * `ParsedDitaMap.title` collapses a missing `<title>` to the `'Untitled Map'` sentinel, which
 * maps back to the caller's fallback (a map literally titled "Untitled Map" keeps its title).
 */
export function extractMapTitleFromTryParse(
  result: { ok: true; parsed: { title: string } } | { ok: false },
  fallback: string,
): string {
  return result.ok && result.parsed.title !== 'Untitled Map' ? result.parsed.title : fallback;
}

export function lineNumberToOffset(text: string, line: number): number {
  if (line <= 1) return 0;
  let current = 1;
  let idx = 0;
  while (current < line && idx < text.length) {
    const nl = text.indexOf('\n', idx);
    if (nl === -1) return text.length;
    idx = nl + 1;
    current++;
  }
  return idx;
}

export const EMPTY_PROFILING_CATALOG: Record<DitaProfilingAttrName, string[]> = {
  audience: [],
  platform: [],
  product: [],
  otherprops: [],
  props: [],
  rev: [],
};

export const memorySemanticIndex = new DitaSemanticIndex();
memorySemanticIndex.setUiLocale(getCurrentLocale());
onLocaleChange((locale) => memorySemanticIndex.setUiLocale(locale));
/**
 * Mutable module-level runtime state shared by `runtime.ts` and the demo semantic index.
 * Kept in one holder so both modules observe the same generation counter and timers.
 */
export const storeRuntimeState = {
  overlayDebounceTimers: new Map<string, ReturnType<typeof setTimeout>>(),
  semanticsDebounceTimer: null as ReturnType<typeof setTimeout> | null,
  /** P3: pending 250ms Map-closure reload (see `createStoreRuntime.scheduleMapTreeReload`). */
  mapTreeReloadTimer: null as ReturnType<typeof setTimeout> | null,
  /** P4: pending post-first-paint `refreshTopicIndices()` (generation-guarded). */
  topicIndicesTimer: null as ReturnType<typeof setTimeout> | null,
  /** P4: shared in-flight `refreshTopicIndices()` so concurrent callers fetch `/semantics/ids` once. */
  topicIndicesInflight: null as Promise<void> | null,
  /** P4: pending 2s background re-validation of reused Map buffers (dirty buffers protected). */
  mapRevalidationTimer: null as ReturnType<typeof setTimeout> | null,
  /**
   * P4: boot key (`<rootDir>::<branch>`) of the last completed API boot. A Hub re-entry into
   * the same manual/branch compares against it to reuse the in-memory Map closure.
   */
  lastBootKey: null as string | null,
  /**
   * P0: the in-flight `initWorkspace` run. React StrictMode (and a topic deep link racing the
   * first paint) calls boot twice; both callers share one Promise instead of downloading and
   * applying the workspace twice.
   */
  workspaceBoot: null as {
    key: string;
    generation: number;
    promise: Promise<void>;
  } | null,
  /** P0: pending post-first-paint keyspace/diagnostics/topic-id load. */
  bootRefreshTimer: null as ReturnType<typeof setTimeout> | null,
  workspaceGeneration: 0,
};

/** Content last pushed into `memorySemanticIndex`, so incremental sync can diff. */
const memoryIndexContents = new Map<string, string>();

export function cancelOverlayRefresh(filePath: string): void {
  const timer = storeRuntimeState.overlayDebounceTimers.get(filePath);
  if (timer) {
    clearTimeout(timer);
    storeRuntimeState.overlayDebounceTimers.delete(filePath);
  }
}

export function cancelAllPendingRefreshes(): void {
  storeRuntimeState.workspaceGeneration += 1;
  // P0: a workspace switch invalidates the in-flight boot too. Dropping it here lets a later
  // `initWorkspace` for the same key start a fresh run instead of joining a stale Promise.
  storeRuntimeState.workspaceBoot = null;
  for (const timer of storeRuntimeState.overlayDebounceTimers.values()) {
    clearTimeout(timer);
  }
  storeRuntimeState.overlayDebounceTimers.clear();
  if (storeRuntimeState.semanticsDebounceTimer) {
    clearTimeout(storeRuntimeState.semanticsDebounceTimer);
    storeRuntimeState.semanticsDebounceTimer = null;
  }
  if (storeRuntimeState.mapTreeReloadTimer) {
    clearTimeout(storeRuntimeState.mapTreeReloadTimer);
    storeRuntimeState.mapTreeReloadTimer = null;
  }
  // P0: post-first-paint boot work belongs to the workspace being left.
  if (storeRuntimeState.bootRefreshTimer) {
    clearTimeout(storeRuntimeState.bootRefreshTimer);
    storeRuntimeState.bootRefreshTimer = null;
  }
  // P4: a pending topic-index fetch or buffer re-validation belongs to the previous workspace.
  if (storeRuntimeState.topicIndicesTimer) {
    clearTimeout(storeRuntimeState.topicIndicesTimer);
    storeRuntimeState.topicIndicesTimer = null;
  }
  storeRuntimeState.topicIndicesInflight = null;
  if (storeRuntimeState.mapRevalidationTimer) {
    clearTimeout(storeRuntimeState.mapRevalidationTimer);
    storeRuntimeState.mapRevalidationTimer = null;
  }
}

/**
 * Reset the demo-mode semantic index and mirror cache together on workspace reload/import.
 */
export function resetMemorySemanticIndex(files: Record<string, string>): void {
  memoryIndexContents.clear();
  memorySemanticIndex.loadFiles(files);
  for (const [filePath, content] of Object.entries(files)) {
    memoryIndexContents.set(filePath, content);
  }
}

/**
 * Overlay live unsaved map buffers and open tab buffers onto `memoryFiles` so semantic refreshes
 * in demo mode reflect in-progress edits rather than reverting them to the last saved snapshot.
 */
export function collectMemoryIndexFiles(
  state: Pick<EditorWorkbenchState, 'memoryFiles' | 'mapBuffers' | 'openTabs'>,
): Record<string, string> {
  const merged: Record<string, string> = { ...state.memoryFiles };
  for (const [filePath, buf] of Object.entries(state.mapBuffers)) {
    merged[filePath] = buf.xml;
  }
  for (const tab of state.openTabs) {
    merged[tab.path] = tab.xml;
  }
  return merged;
}

/**
 * Incrementally reconcile the demo-mode semantic index with the workspace file
 * map. Editing a large project used to re-parse every file on each keystroke.
 */
export function syncMemorySemanticIndex(files: Record<string, string>): void {
  for (const [filePath, content] of Object.entries(files)) {
    if (memoryIndexContents.get(filePath) === content) continue;
    memoryIndexContents.set(filePath, content);
    memorySemanticIndex.updateFile(filePath, content);
  }
  for (const filePath of Array.from(memoryIndexContents.keys())) {
    if (filePath in files) continue;
    memoryIndexContents.delete(filePath);
    memorySemanticIndex.removeFile(filePath);
  }
}

export function updateMemoryIndexFile(filePath: string, content: string): void {
  memoryIndexContents.set(filePath, content);
  memorySemanticIndex.updateFile(filePath, content);
}

export function computeMemoryDiagnostics(
  files: Record<string, string>,
  assets: Record<string, string>,
  rootMapPath: string | null,
): WorkspaceDiagnostic[] {
  syncMemorySemanticIndex(files);
  return memorySemanticIndex.collectSemanticDiagnostics(rootMapPath, {
    assetPaths: new Set(Object.keys(assets)),
  });
}

export const initialMemoryDemo = createInMemoryDemoWorkspace();
export const initialFileSet = collectFileSetFromTree(initialMemoryDemo.snapshot.files);
resetMemorySemanticIndex(initialMemoryDemo.files);

