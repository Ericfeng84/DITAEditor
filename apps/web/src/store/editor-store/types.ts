import type {
  BookmapMetadata,
  DitaFileKind,
  DitaMapTemplateType,
  DitaProfilingAttrName,
  DitaTopicTemplateType,
  DitavalDisplayMode,
  DocumentSemanticOverlay,
  KeyDefinition,
  KeyspaceResult,
  ParsedDitaval,
  ResolvedConrefResult,
  TaskContentModelSetting,
  TopicIdIndexEntry,
  XmlParseError,
} from '@dita/core';
import type { CompositeMapTreeNode, MapBufferState } from '../../map-tree/map-tree-utils';
import type { OutlineDensity } from '../../editor/outline/outline-model.js';
import type { TagDisplayMode } from '../../editor/visual/tag-display-mode.js';
import type {
  WorkspaceDiagnostic,
  WorkspaceDitavalSummary,
  WorkspaceFileNode,
  WorkspaceListItem,
  WorkspaceMapSummary,
  WorkspaceScaffold,
  WorkspaceSnapshot,
} from '../../services/workspace-api';

export type EditorViewMode = 'visual' | 'split' | 'source';
/** Shared with the visual editor and (later) read-only review surfaces via `tag-display-mode.ts`. */
export type { TagDisplayMode };
/** `auto` follows each document's DOCTYPE, otherwise the task content model is forced. */
export type { TaskContentModelSetting };
export type LeftSidebarTab =
  | 'map'
  | 'files'
  | 'git'
  | 'assignments';
/**
 * The `Map 管理` sidebar hosts both the structure tree and the Keyspace.
 * A segmented toggle switches between them so keys no longer need their own tab.
 */
export type MapPanelView = 'tree' | 'keys';
export type InspectorTarget = 'topic' | 'map-node';

/** Everything `NewKeyDialog` collects before the store writes a `<keydef>` into the map. */
export interface CreateMapKeyOptions {
  mapPath: string;
  parentPath: number[] | null;
  keyName: string;
  bindingKind: 'text' | 'file' | 'external';
  textValue?: string;
  targetFilePath?: string;
  externalUrl?: string;
  linkText?: string;
  format?: string;
  keyscope?: string;
  selectCreated?: boolean;
}

export interface OpenEditorTab {
  path: string;
  fileName: string;
  title: string;
  kind: DitaFileKind;
  docType: DitaTopicTemplateType | DitaMapTemplateType | 'ditaval' | 'other';
  baselineXml: string;
  xml: string;
  mode: EditorViewMode;
  xmlError: XmlParseError | null;
  switchBlockedReason: string | null;
  visualReloadToken: number;
  /** Phase 13: hash of the bytes this buffer was read from / last saved to (`expectedHash`). */
  contentHash?: string | null;
}

export interface SelectedMapNodeRef {
  mapPath: string;
  elementPath: number[] | null; // null represents the Root Map element itself
}

/** One failed save attempt, kept so dialogs can show the server's real reason. */
export interface SaveFailure {
  path: string;
  message: string;
}

/** Recovery offered from the alert banner (currently: take the check-out lock, then save). */
export interface WorkbenchAlertAction {
  kind: 'save-with-checkout';
  paths: string[];
}

/**
 * A blocking problem that must not be hidden in the screen-reader-only status line:
 * a rejected save, or a map/structure edit that could not take its check-out lock.
 */
/**
 * Phase 13 optimistic-concurrency conflict: another writer (or another browser tab) saved the
 * same file first, so this buffer's save was rejected with `409 files.staleContent`.
 *
 * The user chooses explicitly — load the newer server version, or overwrite it.
 */
export interface ContentConflict {
  path: string;
  message: string;
  /** Hash the server reported as current (best effort; `null` when absent). */
  currentHash: string | null;
  /** Hash this buffer was based on, when known. */
  baseHash: string | null;
}

export interface WorkbenchAlert {
  id: number;
  tone: 'error' | 'warning';
  message: string;
  action?: WorkbenchAlertAction;
}

/**
 * Phase 26 — one file selected in the multi-select “mount existing files” dialog.
 * `tagName` is the author's reference-tag choice; the store still resolves a `.ditamap` /
 * `.bookmap` target to `<mapref>` regardless of what was passed.
 */
export interface MountExistingBatchItem {
  targetFilePath: string;
  tagName: string;
  navtitle?: string;
}

export interface EditorWorkbenchState {
  // Workspace
  workspaceMode: 'api' | 'memory';
  workspaceRootDir: string;
  workspaceDefaultRootDir: string;
  workspaceName: string;
  workspaceImportsRootDir: string;
  recentWorkspaces: WorkspaceListItem[];
  loadingWorkspaces: boolean;
  fileTree: WorkspaceFileNode[];
  fileSet: Set<string>;
  workspaceMaps: WorkspaceMapSummary[];
  workspaceDitavals: WorkspaceDitavalSummary[];
  topicTitles: Record<string, string>;
  /** Root-element topic type per file path (concept/task/reference/topic) for map-tree icons. */
  topicTypes: Record<string, DitaTopicTemplateType>;
  activeRootMapPath: string | null;
  activeDitavalPath: string | null;
  activeDitaval: ParsedDitaval | null;
  ditavalDisplayMode: DitavalDisplayMode;
  keyspace: KeyspaceResult | null;
  topicIndices: TopicIdIndexEntry[];
  profilingCatalog: Record<DitaProfilingAttrName, string[]>;
  documentOverlays: Record<string, DocumentSemanticOverlay>;
  memoryFiles: Record<string, string>;
  memoryAssets: Record<string, string>;
  mapBuffers: Record<string, MapBufferState>;
  /**
   * P2: root map whose closure is currently being fetched (root buffer not painted yet).
   * `null` when nothing is loading or the root already rendered.
   */
  loadingMapTreePath: string | null;
  diagnostics: WorkspaceDiagnostic[];
  loadingWorkspace: boolean;
  /**
   * P0: true once the workspace tree, root Map closure and first topic have been applied.
   * Startup effects (Git identity/status, assignments, translation links) wait for this flag;
   * keyspace context, diagnostics and topic ids are scheduled one paint later.
   */
  workspaceReady: boolean;
  savingPaths: string[];

  // Multi-tab editor
  openTabs: OpenEditorTab[];
  activeTabPath: string | null;

  // Workbench UI state
  leftSidebarOpen: boolean;
  leftSidebarTab: LeftSidebarTab;
  /** Which pane of `Map 管理` is showing: the structure tree or the Keyspace. */
  mapPanelView: MapPanelView;
  inspectorOpen: boolean;
  inspectorTarget: InspectorTarget;
  selectedMapNode: SelectedMapNodeRef | null;
  problemsOpen: boolean;
  /**
   * Legacy single knob kept for backward compatibility: `setTagDisplayMode(mode)` without a
   * `scope` writes both scoped values so existing callers keep working.
   */
  tagDisplayMode: TagDisplayMode;
  /** Read-only documents default to `none` — tag chrome is noise when nothing can be edited. */
  readOnlyTagDisplayMode: TagDisplayMode;
  /** Editable documents default to `tags` — chevrons on, attributes folded away. */
  editTagDisplayMode: TagDisplayMode;
  /** Collapsible document outline panel (persisted per browser in localStorage). */
  outlineOpen: boolean;
  /** Outline detail level: document skeleton (`structure`) or every block element (`all`). */
  outlineDensity: OutlineDensity;
  /** Task content model preference: `auto` (per-document DOCTYPE) / `strict` (task.dtd) / `general`. */
  taskModelSetting: TaskContentModelSetting;
  statusMessage: string;
  /** Unsolved, user-visible problem (rejected save / rejected map edit). */
  alert: WorkbenchAlert | null;
  /** Phase 13: another writer saved the open file first — reload or overwrite explicitly. */
  contentConflict: ContentConflict | null;
  /** Failures of the most recent save attempt, with the API's localized reason. */
  lastSaveFailures: SaveFailure[];
  pendingSourceOffset: number | null;
  pendingVisualPmPos: number | null;

  // Workspace actions
  /**
   * Boot the session. `options.topicPath` is the Phase 10 deep link target
   * (`/manuals/:id?topic=…`); the manual/branch themselves arrive via request headers.
   * `options.rootMapPath` is the manual's default root map, preferred over the first map found.
   */
  initWorkspace: (options?: {
    topicPath?: string | null;
    rootMapPath?: string | null;
  }) => Promise<void>;
  refreshWorkspaceTree: () => Promise<void>;
  reloadWorkspaceFromSnapshot: (snapshot: WorkspaceSnapshot, statusMessage?: string) => Promise<void>;
  reloadFilesFromDisk: (filePaths: string[]) => Promise<void>;
  openLocalWorkspace: (target: { rootDir: string } | { useDefault: true }) => Promise<void>;
  refreshRecentWorkspaces: () => Promise<void>;
  createBlankWorkspace: (options: {
    name: string;
    parentDir: string;
    scaffold: WorkspaceScaffold;
  }) => Promise<void>;
  forgetRecentWorkspace: (dirPath: string) => Promise<void>;
  importFolderWorkspace: (
    projectName: string,
    files: { path: string; content: string; encoding?: 'utf8' | 'base64' }[],
  ) => Promise<void>;
  restoreOfflineDemo: () => void;
  selectRootMap: (mapPath: string) => Promise<void>;
  selectDitaval: (ditavalPath: string | null) => Promise<void>;
  setDitavalDisplayMode: (mode: DitavalDisplayMode) => void;
  refreshSemantics: (options?: {
    includeTopics?: boolean;
    /** P0: boot already resolved the active document's overlay from `openFileTab`. */
    refreshActiveOverlay?: boolean;
  }) => Promise<void>;
  /**
   * P4: fetch the workspace-wide topic-id index after first paint (`/api/semantics/ids`).
   * Concurrent calls share one in-flight request; stale results (workspace switched while
   * in flight) are discarded via the generation guard.
   */
  refreshTopicIndices: () => Promise<void>;
  refreshDocumentOverlay: (filePath: string, overrideXml?: string) => Promise<void>;
  refreshDiagnostics: () => Promise<void>;
  jumpToSemanticLocation: (
    filePath: string,
    options?: { line?: number; elementId?: string; mode?: EditorViewMode },
  ) => Promise<void>;
  resolveConrefPreview: (params: {
    sourceFilePath: string;
    sourceTagName: string;
    attrName: 'conref' | 'conkeyref';
    rawValue: string;
    conrefend?: string;
    sourceTopicId?: string;
    sourceElementId?: string;
  }) => Promise<ResolvedConrefResult>;

  // Multi-tab & file actions
  openFileTab: (
    filePath: string,
    options?: { mode?: EditorViewMode; jumpOffset?: number; jumpLine?: number },
  ) => Promise<void>;
  activateTab: (filePath: string) => void;
  closeTab: (filePath: string) => void;
  closeOtherTabs: (filePath: string) => void;
  closeSavedTabs: () => void;
  saveFile: (
    filePath: string,
    options?: { refresh?: boolean; force?: boolean },
  ) => Promise<boolean>;
  saveActiveFile: () => Promise<boolean>;
  /**
   * Saves one file, taking its check-out lock first when the API workspace requires one.
   * On failure the reason is surfaced through `alert` (with a retry action).
   */
  saveFileEnsuringLock: (
    filePath: string,
    options?: { refresh?: boolean; force?: boolean },
  ) => Promise<boolean>;
  /**
   * Saves several files, taking each missing check-out lock first.
   * @returns the paths that failed to save (empty when everything landed).
   */
  saveFilesEnsuringLocks: (
    filePaths: string[],
    options?: { refresh?: boolean; force?: boolean },
  ) => Promise<string[]>;
  /** True when the file has edits that are not on disk yet (tab or map buffer). */
  isPathDirty: (filePath: string) => boolean;
  /**
   * Saves every dirty tab and map buffer.
   * `ensureLocks` takes the check-out lock for files the current user has not locked yet.
   * @returns the paths that failed to save (empty when everything landed).
   */
  saveAllDirtyFiles: (options?: { refresh?: boolean; ensureLocks?: boolean }) => Promise<string[]>;
  dismissAlert: () => void;
  /** Phase 13: drop the stale-content banner without touching the buffer. */
  dismissContentConflict: () => void;
  /**
   * Resolve a stale-content conflict:
   * - `reload` replaces the buffer with the newer server content (local edits are discarded);
   * - `overwrite` saves this buffer on top of the server version (no `expectedHash`).
   */
  resolveContentConflict: (strategy: 'reload' | 'overwrite') => Promise<boolean>;
  resetCurrentToBaseline: () => void;

  // Editor mode & content sync
  setMode: (nextMode: EditorViewMode) => boolean;
  updateXmlFromVisual: (xml: string, title?: string | null) => void;
  updateXmlFromSource: (xml: string) => void;
  /** `skipVisualReload` keeps the live ProseMirror history when the editor already applied the doc. */
  applyAiPatchedXml: (
    filePath: string,
    xml: string,
    options?: { skipVisualReload?: boolean },
  ) => boolean;
  /**
   * Updates the tag display mode. `scope` picks which adaptive slot is written; omitting it writes
   * both (legacy behaviour) so older call sites keep working.
   *
   * Read-only review surfaces (e.g. the bilingual translation review page) pass
   * `{ silent: true }` so they do not announce a status message the user never asked for in the
   * editor — the preference is still persisted and applied.
   */
  setTagDisplayMode: (
    mode: TagDisplayMode,
    scope?: 'readOnly' | 'edit',
    options?: { silent?: boolean },
  ) => void;
  setTaskModelSetting: (setting: TaskContentModelSetting) => void;

  // Map Tree actions
  mutateMapXml: (mapPath: string, nextXml: string, announcement?: string) => void;
  /**
   * Makes sure the current user may write this map (memory mode, admin, or holds the lock;
   * otherwise the check-out is taken first). Returns false when the edit must not proceed and
   * already reported why through `alert`.
   */
  ensureMapEditable: (mapPath: string) => Promise<boolean>;
  undoMap: (mapPath: string) => void;
  redoMap: (mapPath: string) => void;
  selectMapNode: (ref: SelectedMapNodeRef | null, switchInspector?: boolean) => void;
  moveMapTreeNodes: (
    dragNodes: CompositeMapTreeNode[],
    targetParent: CompositeMapTreeNode | null,
    index: number,
  ) => Promise<void>;
  createTopicAndMountInMap: (options: {
    mapPath: string;
    parentPath: number[] | null;
    tagName: string;
    topicType: DitaTopicTemplateType;
    id: string;
    title: string;
    lang: string;
    targetDir: string;
  }) => Promise<void>;
  /**
   * Creates the file a dangling `topicref` points at, leaving the node and its `href` untouched.
   * One-click repair for the Map Tree “target not created yet” state; writing the file needs no
   * map edit, so it never checks out or rewrites the map itself.
   */
  createMissingMapTarget: (options: {
    mapPath: string;
    targetPath: string;
    elementPath: number[];
    title: string;
    topicType: DitaTopicTemplateType;
    lang: string;
  }) => Promise<void>;
  mountExistingFileInMap: (options: {
    mapPath: string;
    parentPath: number[] | null;
    targetFilePath: string;
    tagName: string;
    navtitle?: string;
  }) => Promise<void>;
  /**
   * Phase 26 — mount several existing workspace files in one atomic map edit (single undo step).
   * `mountExistingFileInMap` is the one-item convenience wrapper over this method.
   */
  mountExistingFilesInMap: (options: {
    mapPath: string;
    parentPath: number[] | null;
    items: MountExistingBatchItem[];
    /**
     * Bookmap-safe batch placement: create this `<chapter>` first and mount every item inside it
     * (one atomic, single-undo edit). Required when the target is a `<bookmap>` root and the batch
     * mixes `.ditamap` / `.bookmap` files.
     */
    wrapInNewChapterTitle?: string;
    /** Bookmap-safe batch placement: mount every `.dita` topic directly as `<chapter>` / `<appendix>`. */
    rootMountTag?: 'chapter' | 'appendix';
  }) => Promise<void>;
  /**
   * One-click Bookmap structure repair (`repairBookmapStructure`): stray `<keydef>`, direct
   * navigation entries, backmatter lists and child order are fixed in ONE undoable map edit.
   */
  repairMapStructure: (mapPath: string) => Promise<void>;
  insertMapStructureNode: (options: {
    mapPath: string;
    parentPath: number[] | null;
    tagName: string;
    navtitle?: string;
    keys?: string;
    keydefKeyword?: string;
  }) => Promise<void>;
  updateMapAttr: (
    mapPath: string,
    elementPath: number[] | null,
    attrName: string,
    value: string | null,
  ) => Promise<void>;
  updateMapNavtitle: (mapPath: string, elementPath: number[], navtitle: string) => Promise<void>;
  /**
   * Rename the `keys` token of one Keyspace definition in its source map.
   * Returns false when the definition is no longer present (map unloaded / key already renamed)
   * or when the source map could not be checked out for editing.
   */
  renameMapKey: (def: KeyDefinition, nextKey: string) => Promise<boolean>;
  /**
   * Rewrite the displayed value of one Keyspace definition (keyword/linktext/navtitle text or `@href`)
   * directly in its source map. Returns false when the value cannot be rewritten losslessly
   * or when the source map could not be checked out for editing.
   */
  updateMapKeyValue: (def: KeyDefinition, nextValue: string) => Promise<boolean>;
  /**
   * Create a `<keydef>` under `parentPath` (or the map root) and, in API mode, check the map
   * into the caller's Draft Overlay. Returns the freshly resolved qualified key when found.
   */
  createMapKey: (
    options: CreateMapKeyOptions,
  ) => Promise<{ ok: boolean; qualifiedKey?: string; elementPath?: number[] }>;
  /** Delete one key token; removes the whole `<keydef>` only when it was its last key. */
  deleteMapKey: (def: KeyDefinition) => Promise<boolean>;
  /** Write or clear the inline `<keyword>` / `<linktext>` value of one map node. */
  upsertMapNodeKeyText: (
    mapPath: string,
    elementPath: number[],
    source: 'keyword' | 'linktext',
    value: string | null,
  ) => Promise<boolean>;
  updateMapRootTitle: (mapPath: string, title: string) => Promise<void>;
  /** Phase 25 Stage 3: patch `<booktitle>` / `<bookmeta>` leaves of a `<bookmap>`. */
  updateBookmapMetadata: (mapPath: string, patch: Partial<BookmapMetadata>) => Promise<void>;
  deleteMapTreeNode: (mapPath: string, elementPath: number[]) => Promise<void>;
  jumpToMapNodeSource: (mapPath: string, line?: number) => Promise<void>;

  // Standalone File / Folder / Import CRUD
  createStandaloneTopic: (
    type: DitaTopicTemplateType,
    id: string,
    title: string,
    lang: string,
    targetDir?: string,
  ) => Promise<void>;
  createNewMapFile: (options: {
    kind: DitaMapTemplateType;
    fileName: string;
    id: string;
    title: string;
    lang: string;
    targetDir?: string;
    /** Bookmap-only `<booktitlealt>`. */
    subtitle?: string;
  }) => Promise<void>;
  /**
   * Phase 25 Stage 4: create a `.ditaval` profiling filter (default folder `ditaval/`) and open it
   * straight into the visual rule editor.
   */
  createNewDitavalFile: (options: {
    fileName: string;
    targetDir?: string;
    /** Optional `<!-- description -->` comment written into the file. */
    description?: string;
    /** `false` writes an empty `<val/>` instead of the starter rule set. */
    starterRules?: boolean;
  }) => Promise<void>;
  importSingleLocalFile: (fileName: string, content: string) => Promise<void>;
  createWorkspaceFolder: (dirPath: string) => Promise<void>;
  renameWorkspaceFile: (fromPath: string, toPath: string) => Promise<void>;
  deleteWorkspaceFile: (filePath: string) => Promise<void>;

  // Reuse warehouse (snippet creation + extraction)
  /**
   * Create a resource-only reuse warehouse topic (`reuse/common-snippets.dita` by default) and,
   * optionally, mount a `keydef` for it in the active root map so `conkeyref` works right away.
   */
  createWarehouseTopic: (options: {
    filePath?: string;
    title?: string;
    keyName?: string;
    lang?: string;
    mountKeyInRootMap?: boolean;
  }) => Promise<{ ok: boolean; filePath?: string; keyName?: string }>;
  /**
   * Append a reusable element (with a stable semantic id) to a topic and persist it — the caller's
   * open tab when the file is open, otherwise a single hash-guarded save.
   */
  addReusableFragmentToTopic: (options: {
    targetFilePath: string;
    tagName: string;
    elementId: string;
    textContent?: string;
    fragmentXml?: string;
  }) => Promise<
    | { ok: true; filePath: string; topicId: string; elementId: string; tagName: string }
    | { ok: false; error: string }
  >;

  // Layout & Cursor Jump UI state
  setLeftSidebarOpen: (open: boolean) => void;
  setLeftSidebarTab: (tab: LeftSidebarTab) => void;
  setMapPanelView: (view: MapPanelView) => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorTarget: (target: InspectorTarget) => void;
  setProblemsOpen: (open: boolean) => void;
  setOutlineOpen: (open: boolean) => void;
  setOutlineDensity: (density: OutlineDensity) => void;
  announce: (msg: string) => void;
  clearPendingSourceOffset: () => void;
  clearPendingVisualPmPos: () => void;
  requestSourceJump: (offset: number) => void;
  requestVisualJump: (pmPos: number) => void;
  clearSwitchBlockedReason: () => void;
}

type FunctionKeys<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T];

/** The data half of the workbench state: everything except the action functions. */
export type EditorStateValues = Omit<EditorWorkbenchState, FunctionKeys<EditorWorkbenchState>>;

/** Minimal zustand `set` surface every slice/runtime needs. */
export type StoreSet = (
  partial:
    | Partial<EditorWorkbenchState>
    | ((state: EditorWorkbenchState) => Partial<EditorWorkbenchState>),
) => void;

export type StoreGet = () => EditorWorkbenchState;
