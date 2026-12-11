import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import {
  acceptAllTrackedChanges,
  checkXmlWellFormed,
  collectTopicElementIds,
  countPendingTrackedChanges,
  detectTaskContentModel,
  dirnamePosix,
  findDomElementByPath,
  findElementPathAtOffset,
  generateSemanticElementId,
  getNodeSourceRange,
  getPmDocTitle,
  getPmNodeRawAttrs,
  getPmNodeTagName,
  getInsertableMapChildTags,
  getRawAttr,
  isDitaMapPath,
  pmDocToXml,
  rejectAllTrackedChanges,
  resolveReviewAnchorInPmDoc,
  resolveReviewAnchorInXml,
  slimdomToPmDoc,
  type DitaTopicTemplateType,
  type RawAttrs,
  type XmlDeclaration,
  type XmlPrologItem,
  type IngestJobResult,
} from '@dita/core';
import { FilePlus2, FolderOpen, Network, PanelRightClose, Sparkles } from 'lucide-react';
import {
  CheckinDialog,
  collectCheckinIssues,
  type CheckinCandidate,
} from './components/CheckinDialog';
import { DiffDialog } from './components/DiffDialog';
import { ReviewSidebarTab, type ReviewLocateTarget } from './components/ReviewSidebarTab';
import { EditorTabBar } from './components/EditorTabBar';
import { FileExplorerPanel } from './components/FileExplorerPanel';
import { GitPanel } from './components/GitPanel';
import { MergeDialog } from './components/MergeDialog';
import { TaskModelSwitch } from './components/TaskModelSwitch';
import { InsertKeyrefDialog } from './components/InsertKeyrefDialog';
import { NewKeyDialog, type NewKeyDialogContext } from './components/NewKeyDialog';
import { KeyspacePanel } from './components/KeyspacePanel';
import { LeftSidebar } from './components/LeftSidebar';
import { LockStatusBar } from './components/LockStatusBar';
import { ReadOnlyBanner } from './components/ReadOnlyBanner';
import { NewMapDialog } from './components/NewMapDialog';
import { DitavalVisualEditor } from './components/DitavalVisualEditor';
import { NewDitavalDialog } from './components/NewDitavalDialog';
import { NewTopicDialog, type NewTopicMountContext } from './components/NewTopicDialog';
import {
  CreateReusableSnippetDialog,
  resolveWarehouseTargetValue,
  type ReuseSnippetMode,
  type ReuseSnippetExtractSource,
  type ReuseSnippetSubmission,
} from './components/CreateReusableSnippetDialog';
import { ProblemsPanel } from './components/ProblemsPanel';
import { PublishDialog } from './components/publish/PublishDialog';
import { StrictValidationDialog } from './components/publish/StrictValidationDialog';
import {
  TopicAuthoringGuide,
  TopicGuideChip,
  useAuthoringGuideExpanded,
} from './components/TopicAuthoringGuide';
import { DelegateTopicButton } from './components/DelegateTopicButton';
import { ManualAssignmentsPanel } from './components/ManualAssignmentsPanel';
import type { AssignmentBadge } from './components/FileExplorerPanel';
import { TopicAssignmentBanner } from './components/TopicAssignmentBanner';
import { SaveControls } from './components/SaveControls';
import { WorkbenchAlertBanner } from './workbench/WorkbenchAlertBanner';
import { ContentConflictBanner } from './workbench/ContentConflictBanner';
import { DocumentBar } from './workbench/DocumentBar';
import { TopicInspector, type InspectorTab } from './components/TopicInspector';
import { WorkbenchHeader } from './components/WorkbenchHeader';
import { WorkspaceDialog } from './components/WorkspaceDialog';
import { XrefImageDialog, type ImageDialogValue } from './components/XrefImageDialog';
import { AiAssistantPanel } from './ai/AiAssistantPanel';
import { AiDiffDialog } from './ai/AiDiffDialog';
import { DocumentIngestDialog } from './ingest/DocumentIngestDialog';
import { DesktopBootstrapBanner } from './desktop/DesktopBootstrapBanner.js';
import { DesktopSettingsDialog } from './desktop/DesktopSettingsDialog.js';
import { DesktopUpdateBanner } from './desktop/DesktopUpdateBanner.js';
import { isDesktopApp } from './services/desktop-bridge.js';
import { useDesktopStore } from './store/desktop-store.js';
import type { IngestMountContext } from './ingest/types';
import { applyDocumentLocale, useI18n } from './i18n/index.js';
import { afterFirstPaint } from './lib/after-first-paint.js';
import type { AiTargetSpec } from './ai/ai-types';
import { EditorState } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { useAiStore } from './ai/ai-store';
import { useAiPanelActions } from './ai/use-ai-panel-actions';
import { syncSourceToVisual, syncVisualToSource } from './editor/bridge/xml-bridge';
import { DocumentOutlinePanel } from './editor/outline/DocumentOutlinePanel';
import {
  evaluateOutlineDrop,
  type OutlineDropEvaluation,
  type OutlineDropPlacement,
} from './editor/outline/outline-dnd';
import {
  buildDocumentOutline,
  indexOutlineNodes,
  resolveActiveOutlineId,
  resolveActiveOutlineIdByPath,
  type OutlineNode,
} from './editor/outline/outline-model';
import { SourceEditor } from './editor/source/SourceEditor';
import { AttributesPanel } from './editor/visual/AttributesPanel';
import { BreadcrumbBar } from './editor/visual/BreadcrumbBar';
import { EditorToolbar } from './editor/visual/EditorToolbar';
import type { BreadcrumbItem, EditorSelectionSnapshot } from './editor/visual/selection-info';
import { VisualEditor, type VisualEditorHandle } from './editor/visual/VisualEditor';
import { moveDitaNodeByOutline } from './editor/visual/commands';
import { MapNodeInspector } from './map-tree/MapNodeInspector';
import { MapOverviewPane } from './map-tree/MapOverviewPane';
import { MapTreePanel } from './map-tree/MapTreePanel';
import {
  collectWorkspaceDirectoryPaths,
  collectWorkspaceFilesByKind,
  resolveMapTargetStatus,
  type CompositeMapTreeNode,
} from './map-tree/map-tree-utils';
import { MountExistingDialog } from './map-tree/MountExistingDialog';
import { canManageMapKeys, resolveFileEditability } from './services/lock-helpers';
import {
  mergeProblemDiagnostics,
  type ProblemDiagnostic,
} from './services/problem-diagnostics.js';
import type { PublishDiagnostic, StrictValidationInput } from './services/publish-api';
import {
  resolveWorkspaceAssetUrl,
  uploadWorkspaceImage,
} from './services/workspace-api';
import {
  getTabDiffStats,
  resolveAiApplyMode,
  selectActiveTab,
  useEditorStore,
  type EditorViewMode,
  type TagDisplayMode,
} from './store/editor-store';
import { useAssignmentStore } from './store/assignment-store';
import { useWorkbenchStore } from './store/workbench-store';
import { useGitStore } from './store/git-store';
import { usePublishStore } from './store/publish-store';
import { useReviewStore } from './store/review-store';
import type { ReviewThreadView } from './services/review-api.js';
import { useTranslationStore } from './store/translation-store.js';
import { navigate, editorPath, translationCenterPath } from './router/app-router.js';
import {
  setDetectedTaskContentModel,
  shouldShowTaskModelSwitch,
} from './editor/structure-options';
import { DelegateTopicDialog } from './workbench/DelegateTopicDialog';
import { UnsavedChangesDialog } from './workbench/UnsavedChangesDialog';
import { buildSessionLanguageEditions } from './workbench/manual-language-families.js';
import {
  INITIAL_SEARCH_FORM,
  WorkspaceSearchPanel,
  type SearchFormState,
} from './components/WorkspaceSearchPanel.js';
import { WhereUsedDrawer } from './components/WhereUsedDrawer.js';
import { SafeRefactorDialog, type DirtyTabRef } from './components/SafeRefactorDialog.js';
import { DeleteImpactDialog } from './components/DeleteImpactDialog.js';
import {
  applyMemoryRefactor,
  applyRefactor,
  applyWorkspaceReplace,
  createMemoryWorkspaceIndex,
  fetchWhereUsed,
  fetchWorkspaceHealth,
  lockConflictsOf,
  previewRefactor,
  previewWorkspaceReplace,
  queryWorkspaceSearch,
  runMemoryHealth,
  runMemoryRefactorPreview,
  runMemoryReplacePreview,
  runMemorySearch,
  runMemoryWhereUsed,
  searchRefactorErrorMessage,
  whereUsedTargetFor,
  type MemoryFileWrite,
  type RefactorPreviewResult,
  type ReplaceApplyFileInput,
  type ReplacePreviewResponse,
} from './services/search-refactor-api.js';
import {
  makeRefactorPathRemapper,
  refactorExpectedHashes,
  refactorReloadPaths,
  whereUsedSafeRenameRequest,
} from './services/refactor-sync.js';
import type {
  DitaMapKind,
  DitaMapTreeNode,
  KeyDefinition,
  RefactorRequest,
  WhereUsedResult,
  WhereUsedTarget,
  WorkspaceHealthReport,
  WorkspaceSearchMatch,
  WorkspaceSearchQuery,
  WorkspaceSearchResult,
} from '@dita/core';

/** Bookmap elements that can receive a new `<topicref>` (OASIS `bookmap` navigation containers). */
const BOOKMAP_MOUNT_CONTAINER_TAGS: ReadonlySet<string> = new Set([
  'frontmatter',
  'chapter',
  'part',
  'appendix',
  'backmatter',
]);

/** Phase 23 · Where-Used drawer view state (one drawer, many targets). */
interface WhereUsedViewState {
  open: boolean;
  label: string;
  target: WhereUsedTarget | null;
  result: WhereUsedResult | null;
  loading: boolean;
  error: string | null;
}

const EMPTY_WHERE_USED_VIEW: WhereUsedViewState = {
  open: false,
  label: '',
  target: null,
  result: null,
  loading: false,
  error: null,
};

/** Phase 23 · one dialog, two modes: safe refactor preview or batch search replace. */
type SafeRefactorState =
  | {
      mode: 'refactor';
      kind: RefactorRequest['kind'];
      label: string;
      value: string;
      request: RefactorRequest;
      preview: RefactorPreviewResult | null;
      previewing: boolean;
      previewError: string | null;
      applying: boolean;
      applyError: string | null;
    }
  | {
      mode: 'batch-replace';
      label: string;
      query: WorkspaceSearchQuery;
      replacement: string;
      preview: ReplacePreviewResponse | null;
      previewing: boolean;
      previewError: string | null;
      applying: boolean;
      applyError: string | null;
    };

/** Phase 23 · delete guard: file deletions and key deletions share one impact dialog. */
interface DeleteImpactState {
  open: boolean;
  label: string;
  action: 'delete-file' | 'delete-key';
  filePath: string;
  keyDef: KeyDefinition | null;
  total: number;
  references: WhereUsedResult['references'];
  loading: boolean;
  error: string | null;
}

/** Re-target a refactor request when the author edits the new path/key/id field. */
function withRefactorValue(request: RefactorRequest, value: string): RefactorRequest {
  switch (request.kind) {
    case 'rename-file':
      return { ...request, toPath: value };
    case 'rename-key':
      return { ...request, newKey: value };
    case 'rename-id':
      return { ...request, newId: value };
  }
}

export interface AppProps {
  /** Phase 10: the manual this session is bound to (identical to the scope header value). */
  manualId: string;
  manualName: string;
  /** Phase 16 — registry source language of the session manual (`null` when unknown). */
  manualSourceLang?: string | null;
  branch: string | null;
  /** Deep link from the hub or an assignment card (`?topic=…`). */
  topicPath: string | null;
  /** Manual-level default root map (`manual.defaultRootMap`), used to boot the tree. */
  defaultRootMap?: string | null;
  assignmentId: string | null;
  /** Leaves the session back to the workbench hub; the shell owns the actual navigation. */
  onLeaveSession: () => void;
}

/** Outline column width: clamped so the panel stays usable without starving the editors. */
const OUTLINE_MIN_WIDTH = 180;
const OUTLINE_MAX_WIDTH = 420;
const OUTLINE_DEFAULT_WIDTH = 240;

export function App({
  manualId,
  manualName,
  manualSourceLang = null,
  branch,
  topicPath,
  defaultRootMap = null,
  assignmentId,
  onLeaveSession,
}: AppProps) {
  const { t, locale } = useI18n();
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const workspaceReady = useEditorStore((s) => s.workspaceReady);
  const workspaceRootDir = useEditorStore((s) => s.workspaceRootDir);
  const workspaceDefaultRootDir = useEditorStore((s) => s.workspaceDefaultRootDir);
  const workspaceImportsRootDir = useEditorStore((s) => s.workspaceImportsRootDir);
  const workspaceName = useEditorStore((s) => s.workspaceName);
  const recentWorkspaces = useEditorStore((s) => s.recentWorkspaces);
  const loadingWorkspaces = useEditorStore((s) => s.loadingWorkspaces);
  const fileTree = useEditorStore((s) => s.fileTree);
  const fileSet = useEditorStore((s) => s.fileSet);
  const workspaceMaps = useEditorStore((s) => s.workspaceMaps);
  const workspaceDitavals = useEditorStore((s) => s.workspaceDitavals);
  const topicTitles = useEditorStore((s) => s.topicTitles);
  const topicTypes = useEditorStore((s) => s.topicTypes);
  const activeRootMapPath = useEditorStore((s) => s.activeRootMapPath);
  const activeDitavalPath = useEditorStore((s) => s.activeDitavalPath);
  const activeDitaval = useEditorStore((s) => s.activeDitaval);
  const ditavalDisplayMode = useEditorStore((s) => s.ditavalDisplayMode);
  const keyspace = useEditorStore((s) => s.keyspace);
  const mapPanelView = useEditorStore((s) => s.mapPanelView);
  const setMapPanelView = useEditorStore((s) => s.setMapPanelView);
  const createMapKey = useEditorStore((s) => s.createMapKey);
  const deleteMapKey = useEditorStore((s) => s.deleteMapKey);
  const upsertMapNodeKeyText = useEditorStore((s) => s.upsertMapNodeKeyText);
  const topicIndices = useEditorStore((s) => s.topicIndices);
  const profilingCatalog = useEditorStore((s) => s.profilingCatalog);
  const documentOverlays = useEditorStore((s) => s.documentOverlays);
  const memoryAssets = useEditorStore((s) => s.memoryAssets);
  const mapBuffers = useEditorStore((s) => s.mapBuffers);
  // P2: drives the Map panel's “loading map…” placeholder while a closure bundle is in flight.
  const loadingMapTreePath = useEditorStore((s) => s.loadingMapTreePath);
  const diagnostics = useEditorStore((s) => s.diagnostics);
  const savingPaths = useEditorStore((s) => s.savingPaths);
  // Phase 16: DITA-OT strict validation results live in the publish store, but they must also
  // reach the Problems panel and the header badge — merge once here, not in three components.
  const strictResult = usePublishStore((s) => s.strictResult);
  const clearStrictValidation = usePublishStore((s) => s.clearStrictValidation);

  const openTabs = useEditorStore((s) => s.openTabs);
  const activeTabPath = useEditorStore((s) => s.activeTabPath);

  const leftSidebarOpen = useEditorStore((s) => s.leftSidebarOpen);
  const leftSidebarTab = useEditorStore((s) => s.leftSidebarTab);
  const inspectorOpen = useEditorStore((s) => s.inspectorOpen);
  const inspectorTarget = useEditorStore((s) => s.inspectorTarget);
  const selectedMapNode = useEditorStore((s) => s.selectedMapNode);
  const problemsOpen = useEditorStore((s) => s.problemsOpen);
  const readOnlyTagDisplayMode = useEditorStore((s) => s.readOnlyTagDisplayMode);
  const editTagDisplayMode = useEditorStore((s) => s.editTagDisplayMode);
  const taskModelSetting = useEditorStore((s) => s.taskModelSetting);
  const setTaskModelSetting = useEditorStore((s) => s.setTaskModelSetting);
  const statusMessage = useEditorStore((s) => s.statusMessage);
  const alert = useEditorStore((s) => s.alert);
  const dismissAlert = useEditorStore((s) => s.dismissAlert);
  const contentConflict = useEditorStore((s) => s.contentConflict);
  const dismissContentConflict = useEditorStore((s) => s.dismissContentConflict);
  const resolveContentConflict = useEditorStore((s) => s.resolveContentConflict);
  const saveFileEnsuringLock = useEditorStore((s) => s.saveFileEnsuringLock);
  const pendingSourceOffset = useEditorStore((s) => s.pendingSourceOffset);
  const pendingVisualPmPos = useEditorStore((s) => s.pendingVisualPmPos);

  const initWorkspace = useEditorStore((s) => s.initWorkspace);
  const openLocalWorkspace = useEditorStore((s) => s.openLocalWorkspace);
  const importFolderWorkspace = useEditorStore((s) => s.importFolderWorkspace);
  const createBlankWorkspace = useEditorStore((s) => s.createBlankWorkspace);
  const forgetRecentWorkspace = useEditorStore((s) => s.forgetRecentWorkspace);
  const refreshRecentWorkspaces = useEditorStore((s) => s.refreshRecentWorkspaces);
  const restoreOfflineDemo = useEditorStore((s) => s.restoreOfflineDemo);
  const selectRootMap = useEditorStore((s) => s.selectRootMap);
  const selectDitaval = useEditorStore((s) => s.selectDitaval);
  const setDitavalDisplayMode = useEditorStore((s) => s.setDitavalDisplayMode);
  const refreshDiagnostics = useEditorStore((s) => s.refreshDiagnostics);
  const jumpToSemanticLocation = useEditorStore((s) => s.jumpToSemanticLocation);
  const resolveConrefPreview = useEditorStore((s) => s.resolveConrefPreview);
  const openFileTab = useEditorStore((s) => s.openFileTab);
  const activateTab = useEditorStore((s) => s.activateTab);
  const closeTab = useEditorStore((s) => s.closeTab);
  const closeOtherTabs = useEditorStore((s) => s.closeOtherTabs);
  const closeSavedTabs = useEditorStore((s) => s.closeSavedTabs);
  const saveActiveFile = useEditorStore((s) => s.saveActiveFile);
  const saveAllDirtyFiles = useEditorStore((s) => s.saveAllDirtyFiles);
  const resetCurrentToBaseline = useEditorStore((s) => s.resetCurrentToBaseline);
  const setMode = useEditorStore((s) => s.setMode);
  const updateXmlFromVisual = useEditorStore((s) => s.updateXmlFromVisual);
  const updateXmlFromSource = useEditorStore((s) => s.updateXmlFromSource);
  const setTagDisplayMode = useEditorStore((s) => s.setTagDisplayMode);

  const selectMapNode = useEditorStore((s) => s.selectMapNode);
  const moveMapTreeNodes = useEditorStore((s) => s.moveMapTreeNodes);
  const createTopicAndMountInMap = useEditorStore((s) => s.createTopicAndMountInMap);
  const createMissingMapTarget = useEditorStore((s) => s.createMissingMapTarget);
  const mountExistingFileInMap = useEditorStore((s) => s.mountExistingFileInMap);
  const mountExistingFilesInMap = useEditorStore((s) => s.mountExistingFilesInMap);
  const insertMapStructureNode = useEditorStore((s) => s.insertMapStructureNode);
  const repairMapStructure = useEditorStore((s) => s.repairMapStructure);
  const updateMapAttr = useEditorStore((s) => s.updateMapAttr);
  const updateMapNavtitle = useEditorStore((s) => s.updateMapNavtitle);
  const renameMapKey = useEditorStore((s) => s.renameMapKey);
  const updateMapKeyValue = useEditorStore((s) => s.updateMapKeyValue);
  const updateMapRootTitle = useEditorStore((s) => s.updateMapRootTitle);
  const updateBookmapMetadata = useEditorStore((s) => s.updateBookmapMetadata);
  const deleteMapTreeNode = useEditorStore((s) => s.deleteMapTreeNode);
  const jumpToMapNodeSource = useEditorStore((s) => s.jumpToMapNodeSource);
  const undoMap = useEditorStore((s) => s.undoMap);
  const redoMap = useEditorStore((s) => s.redoMap);

  const createStandaloneTopic = useEditorStore((s) => s.createStandaloneTopic);
  const createNewMapFile = useEditorStore((s) => s.createNewMapFile);
  const createNewDitavalFile = useEditorStore((s) => s.createNewDitavalFile);
  const mutateMapXml = useEditorStore((s) => s.mutateMapXml);
  const createWorkspaceFolder = useEditorStore((s) => s.createWorkspaceFolder);
  const renameWorkspaceFile = useEditorStore((s) => s.renameWorkspaceFile);
  const deleteWorkspaceFile = useEditorStore((s) => s.deleteWorkspaceFile);
  const createWarehouseTopic = useEditorStore((s) => s.createWarehouseTopic);
  const addReusableFragmentToTopic = useEditorStore((s) => s.addReusableFragmentToTopic);

  const setLeftSidebarOpen = useEditorStore((s) => s.setLeftSidebarOpen);
  const setLeftSidebarTab = useEditorStore((s) => s.setLeftSidebarTab);
  const setInspectorOpen = useEditorStore((s) => s.setInspectorOpen);
  const setInspectorTarget = useEditorStore((s) => s.setInspectorTarget);
  const setProblemsOpen = useEditorStore((s) => s.setProblemsOpen);
  const outlineOpen = useEditorStore((s) => s.outlineOpen);
  const outlineDensity = useEditorStore((s) => s.outlineDensity);
  const setOutlineOpen = useEditorStore((s) => s.setOutlineOpen);
  const setOutlineDensity = useEditorStore((s) => s.setOutlineDensity);
  const announce = useEditorStore((s) => s.announce);
  useEffect(() => {
    applyDocumentLocale(locale);
    document.title = t('app.title');
  }, [locale, t]);

  // A locale switch is lossless: no reload, no editor remount. Only the server-authored text
  // (semantic diagnostics, identity role wording) is re-fetched so nothing stays mixed-language.
  const localeForRefresh = useRef(locale);
  useEffect(() => {
    if (localeForRefresh.current === locale) return;
    localeForRefresh.current = locale;
    void refreshDiagnostics();
    void useGitStore.getState().refreshIdentity();
  }, [locale, refreshDiagnostics]);
  const clearPendingSourceOffset = useEditorStore((s) => s.clearPendingSourceOffset);
  const clearPendingVisualPmPos = useEditorStore((s) => s.clearPendingVisualPmPos);
  const requestSourceJump = useEditorStore((s) => s.requestSourceJump);
  const requestVisualJump = useEditorStore((s) => s.requestVisualJump);

  const identity = useGitStore((s) => s.identity);
  const currentUser = useGitStore((s) => s.currentUser);
  const locks = useGitStore((s) => s.locks);
  const gitStatus = useGitStore((s) => s.status);
  const userDrafts = useGitStore((s) => s.userDrafts);
  const gitLoading = useGitStore((s) => s.loading);
  const gitDiff = useGitStore((s) => s.diff);
  const gitDiffLoading = useGitStore((s) => s.diffLoading);
  const initializeGit = useGitStore((s) => s.initialize);
  const loadGitHistory = useGitStore((s) => s.loadHistory);
  const switchUser = useGitStore((s) => s.switchUser);
  const refreshAllGit = useGitStore((s) => s.refreshAll);
  const checkoutFile = useGitStore((s) => s.checkout);
  const releaseFileLock = useGitStore((s) => s.release);
  const cancelFileCheckout = useGitStore((s) => s.cancel);
  const forceUnlockFile = useGitStore((s) => s.forceUnlock);
  const checkinFiles = useGitStore((s) => s.checkin);
  const refreshLocksGit = useGitStore((s) => s.refreshLocks);
  const loadGitDiff = useGitStore((s) => s.loadDiff);
  const clearGitDiff = useGitStore((s) => s.clearDiff);

  // Initialize workspace on mount. A deep-linked topic (`?topic=…`) wins over the first topic, and
  // the manual's default root map wins over the folder-top-level heuristic. The default is read
  // through a ref so pinning a new one later does not re-run the whole boot (that would close tabs).
  const initialRootMapRef = useRef<string | null>(defaultRootMap);
  const [manualRootMap, setManualRootMap] = useState<string | null>(defaultRootMap);
  useEffect(() => {
    void initWorkspace({ topicPath, rootMapPath: initialRootMapRef.current });
  }, [initWorkspace, topicPath]);

  // Phase 10: assignment state is scoped to this session's manual + branch by the shell headers.
  const refreshAssignmentForTopic = useAssignmentStore((state) => state.refreshForTopic);
  const refreshAssignmentLists = useAssignmentStore((state) => state.refreshLists);

  // P0: assignments are bookkeeping, not first paint. They start only after the Map closure
  // and first topic are on screen, then run on idle so they cannot delay the Map bundle.
  useEffect(() => {
    if (import.meta.env.VITE_STATIC_DEMO === 'true') return;
    if (!useEditorStore.getState().workspaceReady) return;
    return afterFirstPaint(() => {
      void refreshAssignmentLists();
    });
  }, [refreshAssignmentLists, workspaceReady, manualId, branch]);

  // The active-topic badge only depends on the topic (and identity). Lock-list identity used
  // to be a dependency, so every status/lock refresh re-read the whole assignment panel;
  // explicit lock operations now refresh the badge themselves (see git-store `checkout`).
  useEffect(() => {
    if (import.meta.env.VITE_STATIC_DEMO === 'true') return;
    if (!useEditorStore.getState().workspaceReady || !currentUser) return;
    void refreshAssignmentForTopic(activeTabPath);
  }, [refreshAssignmentForTopic, workspaceReady, activeTabPath, assignmentId, currentUser?.id]);

  useEffect(() => {
    if (import.meta.env.VITE_STATIC_DEMO === 'true') return;
    if (!useEditorStore.getState().workspaceReady) return;
    return afterFirstPaint(() => {
      void initializeGit();
    });
  }, [initializeGit, workspaceReady]);

  /**
   * Phase 16 — one lazy lookup feeds the header's translation capsule. It only affects the label
   * (`Translations` vs `Translations 2`): a failure stays silent, and the capsule stays clickable so
   * users can always reach the translation center to add a first target language.
   */
  const loadTranslationEntryLinks = useTranslationStore((s) => s.loadEntryLinks);
  const translationEntryLinks = useTranslationStore((s) => s.entryLinks);
  useEffect(() => {
    if (import.meta.env.VITE_STATIC_DEMO === 'true' || !manualId) return;
    if (!useEditorStore.getState().workspaceReady) return;
    return afterFirstPaint(() => {
      void loadTranslationEntryLinks(manualId, branch);
    });
  }, [manualId, branch, loadTranslationEntryLinks, workspaceReady]);

  /**
   * Phase 16 — the header capsule is a language-version picker, not just a shortcut into the
   * translation center. Editions come from the same family-scoped links as the center's pills;
   * the base language is always first and flagged so the source edition stays recognisable.
   */
  const languageEditions = useMemo(
    () =>
      buildSessionLanguageEditions({
        manualId,
        branch,
        manualName,
        sourceLang: manualSourceLang,
        links: translationEntryLinks,
      }),
    [manualId, branch, manualName, manualSourceLang, translationEntryLinks],
  );

  // A different workspace root or branch worktree means entirely new Git state. P0: wait for
  // `workspaceReady` so a remount cannot query the *previous* root before `initWorkspace` swaps
  // the snapshot in, and so Git never starts before the Map closure.
  useEffect(() => {
    if (!useEditorStore.getState().workspaceReady) return;
    if (!currentUser || workspaceMode !== 'api' || !workspaceRootDir) return;
    void refreshAllGit();
  }, [workspaceReady, workspaceRootDir, workspaceMode, currentUser?.id, refreshAllGit]);

  // Newly created files are auto-locked by the API; refresh when the active file changes.
  useEffect(() => {
    if (!useEditorStore.getState().workspaceReady) return;
    if (workspaceMode !== 'api' || !activeTabPath) return;
    void refreshLocksGit();
  }, [workspaceReady, activeTabPath, workspaceMode, refreshLocksGit]);

  // A save is the only moment disk changes, so refresh Git status right after it finishes.
  const wasSavingRef = useRef(false);
  useEffect(() => {
    if (savingPaths.length > 0) {
      wasSavingRef.current = true;
      return;
    }
    if (!wasSavingRef.current) return;
    wasSavingRef.current = false;
    if (workspaceMode === 'api') void refreshAllGit();
  }, [savingPaths.length, workspaceMode, refreshAllGit]);

  // Global Cmd/Ctrl+S shortcut to persist changes cleanly
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        void saveActiveFile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveActiveFile]);

  // Global Cmd/Ctrl+\ shortcut to collapse / expand the 项目 · Map navigation column
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === '\\') {
        ev.preventDefault();
        setLeftSidebarOpen(!leftSidebarOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [leftSidebarOpen, setLeftSidebarOpen]);

  // ---------------------------------------------------------------------------
  // Phase 23 · global search, Where-Used, safe refactor & batch replace
  // ---------------------------------------------------------------------------
  const [searchIntent, setSearchIntent] = useState<{ focus: number; replace: boolean }>({
    focus: 0,
    replace: false,
  });
  /**
   * Phase 23: search and the care report are tools *of the Map panel* — this is the map panel's
   * tool view, so the sidebar keeps its four content tabs.
   */
  const [mapToolView, setMapToolView] = useState<'search' | 'health' | null>(null);
  /**
   * Search intent (mode/scope/filters) lives one level above the panel: switching to the tree or
   * the Keys view unmounts the tool surface, and a panel-local form would silently reset while the
   * old results remain visible.
   */
  const [searchForm, setSearchForm] = useState<SearchFormState>(INITIAL_SEARCH_FORM);
  const [lastExecutedSearchQuery, setLastExecutedSearchQuery] =
    useState<WorkspaceSearchQuery | null>(null);
  const [searchResult, setSearchResult] = useState<WorkspaceSearchResult | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [health, setHealth] = useState<WorkspaceHealthReport | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [whereUsedView, setWhereUsedView] = useState<WhereUsedViewState>(EMPTY_WHERE_USED_VIEW);
  const [safeRefactor, setSafeRefactor] = useState<SafeRefactorState | null>(null);
  const [deleteImpact, setDeleteImpact] = useState<DeleteImpactState | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [savingDirtyTabs, setSavingDirtyTabs] = useState(false);

  // A search form belongs to one manual/branch session; never carry it across a session switch.
  useEffect(() => {
    setSearchForm(INITIAL_SEARCH_FORM);
    setLastExecutedSearchQuery(null);
    setSearchResult(null);
    setSearchError(null);
  }, [manualId, branch]);

  const canWriteWorkspace =
    workspaceMode === 'memory' || currentUser?.role === 'writer' || currentUser?.role === 'admin';

  /** Fresh semantic index over the offline demo workspace (memory mode only). */
  const memorySearchIndex = useCallback(
    () => createMemoryWorkspaceIndex(useEditorStore.getState().memoryFiles),
    [],
  );

  const runWorkspaceSearch = useCallback(
    async (query: WorkspaceSearchQuery) => {
      setLastExecutedSearchQuery(query);
      setSearching(true);
      setSearchError(null);
      try {
        const result =
          useEditorStore.getState().workspaceMode === 'memory'
            ? runMemorySearch(memorySearchIndex(), query)
            : await queryWorkspaceSearch(query);
        setSearchResult(result);
      } catch (err) {
        setSearchResult(null);
        setSearchError(searchRefactorErrorMessage(err, t('sr.status.searchFailed')));
      } finally {
        setSearching(false);
      }
    },
    [memorySearchIndex, t],
  );

  const requestWorkspaceHealth = useCallback(async () => {
    setHealthLoading(true);
    setHealthError(null);
    try {
      const report =
        useEditorStore.getState().workspaceMode === 'memory'
          ? runMemoryHealth(
              memorySearchIndex(),
              useEditorStore.getState().activeRootMapPath ?? null,
              Object.keys(useEditorStore.getState().memoryAssets),
            )
          : await fetchWorkspaceHealth(useEditorStore.getState().activeRootMapPath ?? null);
      setHealth(report);
    } catch (err) {
      setHealthError(searchRefactorErrorMessage(err, t('sr.health.error', { message: '' })));
    } finally {
      setHealthLoading(false);
    }
  }, [memorySearchIndex, t]);

  const loadWhereUsed = useCallback(
    async (target: WhereUsedTarget, label: string) => {
      setWhereUsedView({ open: true, label, target, result: null, loading: true, error: null });
      try {
        const result =
          useEditorStore.getState().workspaceMode === 'memory'
            ? runMemoryWhereUsed(
                memorySearchIndex(),
                target,
                useEditorStore.getState().activeRootMapPath ?? null,
                { includeIndirect: true },
              )
            : await fetchWhereUsed(target, {
                rootMapPath: useEditorStore.getState().activeRootMapPath ?? null,
                includeIndirect: true,
              });
        setWhereUsedView((prev) =>
          prev.open && prev.target === target ? { ...prev, result, loading: false } : prev,
        );
      } catch (err) {
        setWhereUsedView((prev) =>
          prev.open && prev.target === target
            ? {
                ...prev,
                loading: false,
                error: searchRefactorErrorMessage(err, t('sr.status.whereUsedFailed')),
              }
            : prev,
        );
      }
    },
    [memorySearchIndex, t],
  );

  const openFileWhereUsed = useCallback(
    (filePath: string) => void loadWhereUsed({ kind: 'file', filePath }, filePath),
    [loadWhereUsed],
  );

  const openAssetWhereUsed = useCallback(
    (filePath: string) => void loadWhereUsed({ kind: 'asset', filePath }, filePath),
    [loadWhereUsed],
  );

  const openKeyWhereUsed = useCallback(
    (def: KeyDefinition) =>
      void loadWhereUsed(
        { kind: 'key', key: def.key, ...(def.keyscope ? { keyscope: def.keyscope } : {}) },
        `${def.qualifiedKey ?? def.key}`,
      ),
    [loadWhereUsed],
  );

  const openElementWhereUsed = useCallback(
    (target: { filePath: string; topicId: string; elementId: string }) =>
      void loadWhereUsed(
        {
          kind: 'element',
          filePath: target.filePath,
          topicId: target.topicId,
          elementId: target.elementId,
        },
        `${target.filePath}#${target.elementId}`,
      ),
    [loadWhereUsed],
  );

  const runRefactorPreview = useCallback(
    async (request: RefactorRequest) => {
      setSafeRefactor((prev) =>
        prev && prev.mode === 'refactor'
          ? { ...prev, request, previewing: true, previewError: null }
          : prev,
      );
      try {
        const preview =
          useEditorStore.getState().workspaceMode === 'memory'
            ? runMemoryRefactorPreview(memorySearchIndex(), request)
            : await previewRefactor(request);
        setSafeRefactor((prev) =>
          prev && prev.mode === 'refactor' ? { ...prev, request, preview, previewing: false } : prev,
        );
      } catch (err) {
        setSafeRefactor((prev) =>
          prev && prev.mode === 'refactor'
            ? {
                ...prev,
                request,
                preview: null,
                previewing: false,
                previewError: searchRefactorErrorMessage(err, t('sr.status.previewFailed')),
              }
            : prev,
        );
      }
    },
    [memorySearchIndex, t],
  );

  const openSafeRefactor = useCallback(
    (request: RefactorRequest, label: string) => {
      const value =
        request.kind === 'rename-file'
          ? request.toPath
          : request.kind === 'rename-key'
            ? request.newKey
            : request.newId;
      setSafeRefactor({
        mode: 'refactor',
        kind: request.kind,
        label,
        value,
        request,
        preview: null,
        // No preview until the author edits the target and asks for one: previewing the unchanged
        // path would only ever report "Source and target paths are identical".
        previewing: false,
        previewError: null,
        applying: false,
        applyError: null,
      });
    },
    [],
  );

  const openFileSafeRename = useCallback(
    (filePath: string) => {
      const rootMapPath = useEditorStore.getState().activeRootMapPath ?? null;
      openSafeRefactor(
        { kind: 'rename-file', fromPath: filePath, toPath: filePath, rootMapPath },
        filePath,
      );
    },
    [openSafeRefactor],
  );

  const openKeySafeRename = useCallback(
    (def: KeyDefinition) => {
      const rootMapPath = useEditorStore.getState().activeRootMapPath ?? null;
      openSafeRefactor(
        {
          kind: 'rename-key',
          oldKey: def.key,
          newKey: def.key,
          ...(def.keyscope ? { keyscope: def.keyscope } : {}),
          rootMapPath,
        },
        def.qualifiedKey ?? def.key,
      );
    },
    [openSafeRefactor],
  );

  const openIdSafeRename = useCallback(
    (id: string) => {
      const store = useEditorStore.getState();
      const filePath = store.activeTabPath;
      if (!filePath) return;
      const rootTopicId =
        store.topicIndices.find((entry) => entry.filePath === filePath)?.rootTopicId ?? null;
      const isTopicRoot = rootTopicId === id;
      openSafeRefactor(
        {
          kind: 'rename-id',
          filePath,
          oldId: id,
          newId: id,
          targetKind: isTopicRoot ? 'topic' : 'element',
          ...(isTopicRoot ? {} : { topicId: rootTopicId ?? id }),
          rootMapPath: store.activeRootMapPath ?? null,
        },
        `${filePath}#${id}`,
      );
    },
    [openSafeRefactor],
  );

  /** Jump from any reference row (search match, Where-Used edge, health entry) to its source. */
  const jumpToSearchMatch = useCallback(
    (match: WorkspaceSearchMatch) => {
      void jumpToSemanticLocation(match.filePath, { line: match.line });
    },
    [jumpToSemanticLocation],
  );

  /**
   * Phase 23 post-mutation sync. Renames change paths, so tabs, buffers and the root map pointer are
   * remapped *before* reloading contents; everything else is a plain content refresh.
   */
  const syncAfterBatchMutation = useCallback(
    async (input: {
      appliedPaths: string[];
      renamed?: { fromPath: string; toPath: string; isBinary: boolean } | undefined;
      writes?: MemoryFileWrite[] | undefined;
    }) => {
      const store = useEditorStore.getState();
      const renamed = input.renamed;
      const renamePath = makeRefactorPathRemapper(renamed);

      // Path-level remap is shared by both modes so an open tab never points at a dead path.
      useEditorStore.setState((s) => {
        const buffers: typeof s.mapBuffers = {};
        for (const [path, buffer] of Object.entries(s.mapBuffers)) {
          buffers[renamePath(path)] = path === renamePath(path) ? buffer : { ...buffer };
        }
        return {
          openTabs: s.openTabs.map((tab) =>
            tab.path === renamePath(tab.path)
              ? tab
              : {
                  ...tab,
                  path: renamePath(tab.path),
                  fileName: renamePath(tab.path).split('/').pop() ?? tab.fileName,
                },
          ),
          mapBuffers: buffers,
          activeTabPath:
            s.activeTabPath && s.activeTabPath !== renamePath(s.activeTabPath)
              ? renamePath(s.activeTabPath)
              : s.activeTabPath,
          activeRootMapPath:
            s.activeRootMapPath && s.activeRootMapPath !== renamePath(s.activeRootMapPath)
              ? renamePath(s.activeRootMapPath)
              : s.activeRootMapPath,
        };
      });

      if (store.workspaceMode === 'memory') {
        const writes = input.writes ?? [];
        const files = { ...useEditorStore.getState().memoryFiles };
        for (const write of writes) files[write.filePath] = write.content;
        if (renamed) {
          delete files[renamed.fromPath];
          if (!writes.some((write) => write.filePath === renamed.toPath) && store.memoryFiles[renamed.fromPath]) {
            files[renamed.toPath] = store.memoryFiles[renamed.fromPath] as string;
          }
        }
        useEditorStore.setState((s) => ({
          memoryFiles: files,
          openTabs: s.openTabs.map((tab) => {
            const content = files[tab.path];
            if (content === undefined || content === tab.xml) return tab;
            return {
              ...tab,
              xml: content,
              baselineXml: content,
              visualReloadToken: tab.visualReloadToken + 1,
            };
          }),
        }));
        await useEditorStore.getState().refreshSemantics();
        await useEditorStore.getState().refreshDiagnostics();
        return;
      }

      if (renamed) await store.refreshWorkspaceTree().catch(() => undefined);
      // `openTabs`/`mapBuffers` were already remapped above, so a stale `renamed.fromPath` would
      // 404 and the renamed file (whose relative `<image>`/`<xref>` hrefs were just rewritten)
      // would never be reloaded. See `refactorReloadPaths`.
      const reloadPaths = refactorReloadPaths(input);
      await useEditorStore.getState().reloadFilesFromDisk(reloadPaths).catch(() => undefined);
      await useEditorStore.getState().refreshWorkspaceTree().catch(() => undefined);
      await useEditorStore.getState().refreshSemantics().catch(() => undefined);
      await useEditorStore.getState().refreshDiagnostics().catch(() => undefined);
      void refreshAllGit();
    },
    [refreshAllGit],
  );

  const handleApplyRefactor = useCallback(async () => {
    const state = safeRefactor;
    if (!state || state.mode !== 'refactor' || !state.preview) return;
    setSafeRefactor({ ...state, applying: true, applyError: null });
    try {
      if (useEditorStore.getState().workspaceMode === 'memory') {
        const result = applyMemoryRefactor(memorySearchIndex(), state.request);
        if (!result.canApply) {
          setSafeRefactor({
            ...state,
            applying: false,
            applyError: result.warnings[0] ?? t('sr.status.applyFailed'),
          });
          return;
        }
        await syncAfterBatchMutation({
          appliedPaths: result.appliedPaths,
          ...(result.renamed ? { renamed: result.renamed } : {}),
          writes: result.writes,
        });
      } else {
        // Binary files never carry a text `baseHash`; see `refactorExpectedHashes`.
        const expectedHashes = refactorExpectedHashes(state.preview.affectedFiles);
        const result = await applyRefactor({ ...state.request, expectedHashes });
        await syncAfterBatchMutation({
          appliedPaths: result.appliedPaths,
          ...(result.renamed ? { renamed: result.renamed } : {}),
        });
      }
      setSafeRefactor(null);
      setWhereUsedView((prev) => ({ ...prev, open: false }));
      announce(t('sr.status.applied', { count: state.preview.affectedFiles.length }));
    } catch (err) {
      const conflicts = lockConflictsOf(err);
      setSafeRefactor((prev) =>
        prev && prev.mode === 'refactor'
          ? {
              ...prev,
              applying: false,
              applyError: searchRefactorErrorMessage(err, t('sr.status.applyFailed')),
              ...(conflicts.length > 0 && prev.preview
                ? { preview: { ...prev.preview, lockConflicts: conflicts, canApply: false } }
                : {}),
            }
          : prev,
      );
    }
  }, [announce, memorySearchIndex, safeRefactor, syncAfterBatchMutation, t]);

  const handlePreviewReplace = useCallback(
    async (query: WorkspaceSearchQuery, replacement: string) => {
      setSafeRefactor({
        mode: 'batch-replace',
        label: query.query,
        query,
        replacement,
        preview: null,
        previewing: true,
        previewError: null,
        applying: false,
        applyError: null,
      });
      try {
        const preview =
          useEditorStore.getState().workspaceMode === 'memory'
            ? runMemoryReplacePreview(memorySearchIndex(), query, replacement)
            : await previewWorkspaceReplace(query, replacement);
        setSafeRefactor((prev) =>
          prev && prev.mode === 'batch-replace' ? { ...prev, preview, previewing: false } : prev,
        );
      } catch (err) {
        setSafeRefactor((prev) =>
          prev && prev.mode === 'batch-replace'
            ? {
                ...prev,
                previewing: false,
                preview: null,
                previewError: searchRefactorErrorMessage(err, t('sr.status.previewFailed')),
              }
            : prev,
        );
      }
    },
    [memorySearchIndex, t],
  );

  const handleApplyReplace = useCallback(
    async (files: ReplaceApplyFileInput[], options: { skipLockedByOthers: boolean }) => {
      const state = safeRefactor;
      if (!state || state.mode !== 'batch-replace') return;
      setSafeRefactor({ ...state, applying: true, applyError: null });
      try {
        if (useEditorStore.getState().workspaceMode === 'memory') {
          await syncAfterBatchMutation({
            appliedPaths: files.map((file) => file.filePath),
            writes: files.map((file) => ({ filePath: file.filePath, content: file.afterXml })),
          });
        } else {
          const result = await applyWorkspaceReplace({
            files,
            skipLockedByOthers: options.skipLockedByOthers,
            rootMapPath: useEditorStore.getState().activeRootMapPath ?? null,
          });
          await syncAfterBatchMutation({ appliedPaths: result.appliedPaths });
        }
        setSafeRefactor(null);
        announce(t('sr.status.applied', { count: files.length }));
      } catch (err) {
        const conflicts = lockConflictsOf(err);
        setSafeRefactor((prev) =>
          prev && prev.mode === 'batch-replace'
            ? {
                ...prev,
                applying: false,
                applyError: searchRefactorErrorMessage(err, t('sr.status.applyFailed')),
                ...(conflicts.length > 0 && prev.preview
                  ? {
                      preview: {
                        ...prev.preview,
                        lockConflicts: conflicts,
                        canApply: false,
                      },
                    }
                  : {}),
              }
            : prev,
        );
      }
    },
    [announce, safeRefactor, syncAfterBatchMutation, t],
  );

  /** Where-Used → Safe Rename. The drawer hands back the target and the dialog takes over. */
  const handleSafeRenameFromWhereUsed = useCallback(
    (target: WhereUsedTarget) => {
      const rootMapPath = useEditorStore.getState().activeRootMapPath ?? null;
      const { request, label } = whereUsedSafeRenameRequest(target, rootMapPath);
      openSafeRefactor(request, label);
    },
    [openSafeRefactor],
  );

  /**
   * Phase 23 delete guard. The Where-Used check runs *before* anything is shown: an unreferenced
   * target keeps the pre-Phase-23 one-click delete (no modal at all), and only a target that is
   * still referenced opens the impact dialog. A failed check also opens the dialog, so the author
   * can still inspect the error and choose Cancel or Delete anyway.
   */
  const requestDeleteFile = useCallback(
    async (filePath: string) => {
      const rootMapPath = useEditorStore.getState().activeRootMapPath ?? null;
      let result: WhereUsedResult | null = null;
      let error: string | null = null;
      try {
        result =
          useEditorStore.getState().workspaceMode === 'memory'
            ? runMemoryWhereUsed(
                memorySearchIndex(),
                { kind: 'file', filePath },
                rootMapPath,
                { includeIndirect: true },
              )
            : await fetchWhereUsed(
                { kind: 'file', filePath },
                { rootMapPath, includeIndirect: true },
              );
      } catch (err) {
        error = searchRefactorErrorMessage(err, t('sr.status.whereUsedFailed'));
      }
      if (result && result.totalCount === 0) {
        await deleteWorkspaceFile(filePath);
        return;
      }
      setDeleteImpact({
        open: true,
        label: filePath,
        action: 'delete-file',
        filePath,
        keyDef: null,
        total: result?.totalCount ?? 0,
        references: result?.references ?? [],
        loading: false,
        error,
      });
    },
    [deleteWorkspaceFile, memorySearchIndex, t],
  );

  const requestDeleteKey = useCallback(
    async (def: KeyDefinition) => {
      const rootMapPath = useEditorStore.getState().activeRootMapPath ?? null;
      const label = def.qualifiedKey ?? def.key;
      let result: WhereUsedResult | null = null;
      let error: string | null = null;
      try {
        result =
          useEditorStore.getState().workspaceMode === 'memory'
            ? runMemoryWhereUsed(
                memorySearchIndex(),
                { kind: 'key', key: def.key, ...(def.keyscope ? { keyscope: def.keyscope } : {}) },
                rootMapPath,
                { includeIndirect: true },
              )
            : await fetchWhereUsed(
                { kind: 'key', key: def.key, ...(def.keyscope ? { keyscope: def.keyscope } : {}) },
                { rootMapPath, includeIndirect: true },
              );
      } catch (err) {
        error = searchRefactorErrorMessage(err, t('sr.status.whereUsedFailed'));
      }
      if (result && result.totalCount === 0) {
        await deleteMapKey(def);
        return;
      }
      setDeleteImpact({
        open: true,
        label,
        action: 'delete-key',
        filePath: def.sourceMapPath,
        keyDef: def,
        total: result?.totalCount ?? 0,
        references: result?.references ?? [],
        loading: false,
        error,
      });
    },
    [deleteMapKey, memorySearchIndex, t],
  );

  const confirmDeleteImpact = useCallback(async () => {
    const state = deleteImpact;
    if (!state) return;
    setDeleteBusy(true);
    try {
      if (state.action === 'delete-file') await deleteWorkspaceFile(state.filePath);
      else if (state.keyDef) await deleteMapKey(state.keyDef);
      setDeleteImpact(null);
    } catch (err) {
      setDeleteImpact((prev) =>
        prev
          ? { ...prev, error: searchRefactorErrorMessage(err, t('sr.status.deleteFailed')) }
          : prev,
      );
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteImpact, deleteMapKey, deleteWorkspaceFile, t]);

  /** Phase 23 shortcuts: Cmd/Ctrl+Shift+F opens Search, Cmd/Ctrl+Shift+H opens Replace. */
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (!(ev.metaKey || ev.ctrlKey) || !ev.shiftKey || ev.altKey) return;
      const key = ev.key.toLowerCase();
      if (key !== 'f' && key !== 'h') return;
      ev.preventDefault();
      setLeftSidebarOpen(true);
      setLeftSidebarTab('map');
      setMapToolView('search');
      setSearchIntent((prev) => ({ focus: prev.focus + 1, replace: key === 'h' || prev.replace }));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setLeftSidebarOpen, setLeftSidebarTab]);

  /** Open tabs (and map buffers) that the current preview would overwrite while still dirty. */
  const safeRefactorDirtyTabs = useMemo<DirtyTabRef[]>(() => {
    if (!safeRefactor) return [];
    const affected = new Set<string>();
    if (safeRefactor.mode === 'refactor') {
      for (const file of safeRefactor.preview?.affectedFiles ?? []) {
        affected.add(file.filePath);
        if (file.newFilePath) affected.add(file.newFilePath);
      }
    } else {
      for (const file of safeRefactor.preview?.files ?? []) affected.add(file.filePath);
    }
    const dirty: DirtyTabRef[] = [];
    for (const tab of openTabs) {
      if (affected.has(tab.path) && tab.xml !== tab.baselineXml) {
        dirty.push({ path: tab.path, fileName: tab.fileName });
      }
    }
    for (const [path, buffer] of Object.entries(mapBuffers)) {
      if (affected.has(path) && buffer.xml !== buffer.baselineXml) {
        dirty.push({ path, fileName: path.split('/').pop() ?? path });
      }
    }
    return dirty;
  }, [safeRefactor, openTabs, mapBuffers]);

  const handleSaveDirtyTabsForRefactor = useCallback(async () => {
    setSavingDirtyTabs(true);
    try {
      const failed = await useEditorStore.getState().saveAllDirtyFiles({
        refresh: true,
        ensureLocks: true,
      });
      if (failed.length > 0) return;
      if (safeRefactor?.mode === 'refactor') void runRefactorPreview(safeRefactor.request);
      else if (safeRefactor?.mode === 'batch-replace') {
        void handlePreviewReplace(safeRefactor.query, safeRefactor.replacement);
      }
    } finally {
      setSavingDirtyTabs(false);
    }
  }, [handlePreviewReplace, runRefactorPreview, safeRefactor]);

  const activeTab = useMemo(
    () => selectActiveTab({ openTabs, activeTabPath }),
    [openTabs, activeTabPath],
  );
  const diffStats = useMemo(() => getTabDiffStats(activeTab), [activeTab]);
  // Task content model: `auto` follows the open document's <!DOCTYPE>, so mirror the detection into
  // the React-free helper used by commands / block transforms / the Source linter.
  const detectedTaskModel = useMemo(
    () => detectTaskContentModel(activeTab?.xml),
    [activeTab?.xml],
  );
  const resolvedTaskModel = taskModelSetting === 'auto' ? detectedTaskModel : taskModelSetting;
  const showTaskModelSwitch = shouldShowTaskModelSwitch(activeTab?.docType);
  useEffect(() => {
    setDetectedTaskContentModel(detectedTaskModel);
  }, [detectedTaskModel]);

  // Global Cmd/Ctrl+Shift+O toggles the document outline of the open topic.
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (!(ev.metaKey || ev.ctrlKey) || !ev.shiftKey) return;
      if (ev.key.toLowerCase() !== 'o') return;
      if (!activeTab || activeTab.kind !== 'topic') return;
      ev.preventDefault();
      setOutlineOpen(!outlineOpen);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, outlineOpen, setOutlineOpen]);
  const [diffDialogOpen, setDiffDialogOpen] = useState(false);
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [checkinPaths, setCheckinPaths] = useState<string[]>([]);
  const [publishOpen, setPublishOpen] = useState(false);
  const [strictOpen, setStrictOpen] = useState(false);
  const [strictInput, setStrictInput] = useState<StrictValidationInput | null>(null);
  const [strictLabel, setStrictLabel] = useState('');
  const [strictAiApplied, setStrictAiApplied] = useState(false);
  /** Desktop shell only: the storage/plugin dialog and the Electron menu shortcut. */
  const desktop = isDesktopApp();
  const openDesktopDialog = useDesktopStore((state) => state.openDialog);
  const openPluginGuide = useCallback(() => openDesktopDialog('plugins'), [openDesktopDialog]);
  const openSettings = useAiStore((s) => s.openSettings);
  const openParserSettings = useCallback(() => {
    openSettings('parsers');
  }, [openSettings]);
  const openLlmSettings = useCallback(() => {
    openSettings('llm');
  }, [openSettings]);

  // `CmdOrCtrl+,` / the tray menu item are wired once in `AppShell`, which is mounted for every
  // route; a second listener here would open the same dialog twice per keystroke.

  /** Phase 14 — document ingest wizard (targets the current manual). */
  const [ingestOpen, setIngestOpen] = useState(false);
  const [ingestMount, setIngestMount] = useState<IngestMountContext | null>(null);
  const [aiDiffOpen, setAiDiffOpen] = useState(false);
  const [aiTarget, setAiTarget] = useState<AiTargetSpec | null>(null);
  const [sourceReplacementXml, setSourceReplacementXml] = useState<string | null>(null);
  /** Live ProseMirror document behind the outline; refreshed only when the doc really changes. */
  const [visualDoc, setVisualDoc] = useState<PMNode | null>(null);
  /** Width of the outline column; it lives outside the resizable `<Group>` so toggling it never
   * remounts the editors (which would wipe undo history, selection and scroll position). */
  const [outlineWidth, setOutlineWidth] = useState(OUTLINE_DEFAULT_WIDTH);

  /**
   * Pointer-resize for the outline column. The column sits outside the editor `<Group>`, so a drag
   * only moves the panel and lets the editors reflow — no ProseMirror state is touched.
   */
  const handleOutlineResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = outlineWidth;
      const onMove = (moveEvent: PointerEvent) => {
        setOutlineWidth(
          Math.min(
            OUTLINE_MAX_WIDTH,
            Math.max(OUTLINE_MIN_WIDTH, startWidth + (moveEvent.clientX - startX)),
          ),
        );
      };
      const stop = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', stop);
        window.removeEventListener('pointercancel', stop);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', stop);
      window.addEventListener('pointercancel', stop);
    },
    [outlineWidth],
  );
  /** Caret offset mirrored into the outline, only tracked while it is open in Source-only mode. */
  const [outlineSourceCursorOffset, setOutlineSourceCursorOffset] = useState(0);

  // A tab switch always invalidates the previous document's outline snapshot.
  useEffect(() => {
    setVisualDoc(null);
    setOutlineSourceCursorOffset(0);
  }, [activeTabPath, activeTab?.kind]);

  const openStrictValidation = useCallback((input: StrictValidationInput, label: string) => {
    setStrictInput(input);
    setStrictLabel(label);
    setStrictAiApplied(false);
    setStrictOpen(true);
  }, []);

  const activeLock = useMemo(
    () => locks.find((lock) => lock.filePath === activeTabPath) ?? null,
    [locks, activeTabPath],
  );
  const editability = useMemo(
    () =>
      resolveFileEditability({
        role: currentUser?.role,
        userId: currentUser?.id,
        filePath: activeTabPath,
        locks,
      }),
    // `resolveFileEditability` renders its reason in the current UI language, so a locale
    // switch must recompute it — otherwise the admin banner keeps the old language.
    [currentUser?.role, currentUser?.id, activeTabPath, locks, locale],
  );
  const canEdit = workspaceMode === 'memory' ? true : editability.editable;
  /**
   * Tag chrome is mode-adaptive: readers get a clean page (`none` by default), authors get the
   * structural tags they need to steer the DITA model (`tags` by default). Both preferences are
   * persisted separately, so checking a file out never silently changes the reading view.
   */
  const activeTagDisplayMode = canEdit ? editTagDisplayMode : readOnlyTagDisplayMode;
  const changeTagDisplayMode = useCallback(
    (next: TagDisplayMode) => setTagDisplayMode(next, canEdit ? 'edit' : 'readOnly'),
    [canEdit, setTagDisplayMode],
  );
  // Key CRUD writes the `.ditamap`, so it must not follow the open topic's check-out state; the
  // store actions check the map out themselves through `ensureMapEditable(mapPath)`.
  const canManageKeys = canManageMapKeys({ workspaceMode, role: currentUser?.role });

  /** `NewKeyDialog` placement plus the optional binding callback for resolved keyrefs. */
  type NewKeyRequest = NewKeyDialogContext & { onCreated?: (qualifiedKey: string) => void };
  const [newKeyRequest, setNewKeyRequest] = useState<NewKeyRequest | null>(null);
  const openNewKey = useCallback(
    (request: NewKeyRequest) => {
      setNewKeyRequest(request);
    },
    [],
  );
  const availableKeyFiles = useMemo(
    () => collectWorkspaceFilesByKind(fileTree, new Set(['topic', 'ditamap', 'image'])),
    [fileTree],
  );
  const keyCount = keyspace ? Object.keys(keyspace.keys).length : 0;
  const openKeysView = useCallback(() => {
    setLeftSidebarOpen(true);
    setLeftSidebarTab('map');
    setMapPanelView('keys');
  }, [setLeftSidebarOpen, setLeftSidebarTab, setMapPanelView]);
  const aiApplyMode = useMemo(
    () =>
      resolveAiApplyMode({
        role: currentUser?.role,
        userId: currentUser?.id,
        filePath: activeTabPath,
        locks,
        workspaceMode,
      }),
    [currentUser?.role, currentUser?.id, activeTabPath, locks, workspaceMode],
  );
  const aiConfig = useAiStore((state) => state.config);
  const aiProposal = useAiStore((state) => state.proposal);
  const aiApplyOutcome = useAiStore((state) => state.applyOutcome);
  // A historical turn opens its own patch in the diff dialog; without this the dialog would keep
  // showing the newest proposal instead of the card the user clicked.
  const aiPreviewProposal = useAiStore((state) => state.previewProposal);
  const setAiPreviewProposal = useAiStore((state) => state.setPreviewProposal);
  const loadAiConfig = useAiStore((state) => state.loadConfig);
  const aiConfigured = aiConfig?.configured ?? false;
  const currentUserId = currentUser?.id;
  useEffect(() => {
    if (import.meta.env.VITE_STATIC_DEMO === 'true') return;
    if (!useEditorStore.getState().workspaceReady || !currentUserId) return;
    // P0: AI availability is a header affordance, not first paint. Identity must be resolved
    // first, otherwise the effect re-runs when `currentUserId` arrives (three requests in dev).
    return afterFirstPaint(() => {
      void loadAiConfig();
    });
  }, [loadAiConfig, currentUserId, workspaceReady]);
  const dirtyPathSet = useMemo(
    () => new Set((gitStatus?.dirtyFiles ?? []).map((file) => file.path)),
    [gitStatus],
  );
  const dirtyPaths = useMemo(() => {
    const dirty = new Set<string>();
    for (const t of openTabs) {
      if (t.xml !== t.baselineXml) dirty.add(t.path);
    }
    for (const [p, buf] of Object.entries(mapBuffers)) {
      if (buf.xml !== buf.baselineXml) dirty.add(p);
    }
    return Array.from(dirty);
  }, [openTabs, mapBuffers]);
  /**
   * The active document counts as dirty when either side says so: the Git diff of the shared
   * branch, or the in-memory buffer (a map edited in the tree is dirty before it is saved, and its
   * Check In button must already be enabled at that point).
   */
  const activeLockDirty = Boolean(
    activeTabPath && (dirtyPathSet.has(activeTabPath) || dirtyPaths.includes(activeTabPath)),
  );
  /**
   * One dirty view for the Map panel: the Git diff of the shared branch plus every in-memory
   * buffer (topics and maps).
   */
  const mapPanelDirtyPaths = useMemo(() => {
    const merged = new Set<string>(dirtyPaths);
    for (const path of dirtyPathSet) merged.add(path);
    return merged as ReadonlySet<string>;
  }, [dirtyPathSet, dirtyPaths]);
  // Phase 10: assignment wiring for the currently open topic.
  const assignableUsers = useMemo(
    () => (identity?.users ?? []).filter((user) => user.role !== 'viewer'),
    [identity],
  );
  const activeAssignment = useAssignmentStore((state) => state.active);
  const myAssignments = useAssignmentStore((state) => state.mine);
  const openAssignmentCount = useMemo(
    () => myAssignments.filter((item) => item.status === 'pending' || item.status === 'in_progress').length,
    [myAssignments],
  );
  const delegatedAssignments = useAssignmentStore((state) => state.delegated);
  const delegate = useAssignmentStore((state) => state.delegate);
  const assignmentBusy = useAssignmentStore((state) => state.busy);
  const assignmentError = useAssignmentStore((state) => state.error);
  const [delegateTarget, setDelegateTarget] = useState<{ path: string; title: string } | null>(null);

  /** Phase 10: file-explorer badge per assigned topic (mine + delegated, open statuses only). */
  const assignmentBadges = useMemo(() => {
    const badges: Record<string, AssignmentBadge> = {};
    const consider = (item: (typeof myAssignments)[number]) => {
      if (item.status === 'done' || item.status === 'cancelled') return;
      if (!item.assignee) return;
      badges[item.topicPath] = {
        initials: item.assignee.initials,
        displayName: item.assignee.displayName,
        status: item.status,
        overdue: item.overdue,
        mine: item.assignee.id === currentUser?.id,
      };
    };
    myAssignments.forEach(consider);
    delegatedAssignments.forEach(consider);
    if (activeAssignment) consider(activeAssignment);
    return badges;
  }, [myAssignments, delegatedAssignments, activeAssignment, currentUser?.id]);
  /** Topic paths of my open assignments — the check-in dialog offers to close them. */
  const assignedPaths = useMemo(() => {
    const paths = new Set(
      myAssignments
        .filter((item) => item.status === 'pending' || item.status === 'in_progress')
        .map((item) => item.topicPath),
    );
    if (activeAssignment && (activeAssignment.status === 'pending' || activeAssignment.status === 'in_progress')) {
      paths.add(activeAssignment.topicPath);
    }
    return Array.from(paths);
  }, [myAssignments, activeAssignment]);
  const showDelegateButton = Boolean(
    workspaceMode === 'api' &&
      activeTab &&
      activeTab.kind === 'topic' &&
      (currentUser?.role === 'admin' || currentUser?.role === 'writer') &&
      !(
        activeAssignment &&
        activeAssignment.topicPath === activeTab.path &&
        activeAssignment.status !== 'done' &&
        activeAssignment.status !== 'cancelled'
      ),
  );
  const checkinCandidates = useMemo<CheckinCandidate[]>(() => {
    const paths =
      checkinPaths.length > 0
        ? checkinPaths
        : locks
            .filter(
              (lock) =>
                lock.userId === currentUser?.id &&
                // Maps edited from the map tree are dirty in memory long before they are dirty on
                // disk, and `checkin` saves them before committing.
                (dirtyPathSet.has(lock.filePath) || dirtyPaths.includes(lock.filePath)),
            )
            .map((lock) => lock.filePath);
    // Phase 13: creates, renames and deletes never take a check-out lock, yet they are exactly
    // what the caller wants to commit — include every drafts path and let `lock` be optional.
    const draftPaths = userDrafts.map((draft) => draft.filePath);
    const allPaths = Array.from(new Set([...paths, ...draftPaths]));
    return allPaths.map((path) => {
      const lock = locks.find((item) => item.filePath === path);
      return lock ? { path, lock } : { path };
    });
  }, [checkinPaths, locks, userDrafts, currentUser?.id, dirtyPathSet, dirtyPaths]);

  const openGitDiff = useCallback(
    async (options: { path: string; from?: string; to?: string }) => {
      setDiffDialogOpen(true);
      await loadGitDiff(options);
    },
    [loadGitDiff],
  );

  const closeGitDiff = useCallback(() => {
    setDiffDialogOpen(false);
    clearGitDiff();
  }, [clearGitDiff]);

  const openCheckin = useCallback((paths: string[]) => {
    setCheckinPaths(paths);
    setCheckinOpen(true);
  }, []);

  // Phase 14 preflight: validate the drafts about to be committed before the commit is attempted,
  // so a structure error cannot turn into an opaque server-side rejection. Open tabs are re-parsed
  // from their live XML; closed drafts fall back to the indexer's overlay diagnostics.
  const checkinIssuesByPath = useMemo(() => {
    if (!checkinOpen) return {};
    const openXml: Record<string, string | undefined> = {};
    for (const tab of openTabs) openXml[tab.path] = tab.xml;
    for (const [path, buffer] of Object.entries(mapBuffers)) {
      if (openXml[path] === undefined) openXml[path] = buffer.xml;
    }
    return collectCheckinIssues({
      candidates: checkinCandidates.map((item) => item.path),
      openXml,
      drafts: userDrafts,
      diagnostics,
      locale,
    });
  }, [checkinOpen, checkinCandidates, openTabs, mapBuffers, userDrafts, diagnostics, locale]);

  const dirtyCount = dirtyPaths.length;
  const reloadFilesFromDisk = useEditorStore((state) => state.reloadFilesFromDisk);

  // Phase 10: leaving a manual session must not silently drop unsaved buffers.
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  /**
   * Phase 16 — switching language edition replaces the whole session (an edition is its own
   * manual), so it shares the unsaved-buffer guard with `onLeaveSession`. `null` means the hub.
   */
  const pendingLeaveTargetRef = useRef<string | null>(null);
  const finishLeave = useCallback(
    (target: string | null) => {
      pendingLeaveTargetRef.current = null;
      setLeaveOpen(false);
      if (target) navigate(target);
      else onLeaveSession();
    },
    [onLeaveSession],
  );
  const requestLeaveTo = useCallback(
    (target: string | null) => {
      if (dirtyPaths.length === 0) {
        finishLeave(target);
        return;
      }
      pendingLeaveTargetRef.current = target;
      setLeaveError(null);
      setLeaveOpen(true);
    },
    [dirtyPaths.length, finishLeave],
  );
  const requestLeave = useCallback(() => requestLeaveTo(null), [requestLeaveTo]);
  const attemptSaveAndLeave = useCallback(
    async (ensureLocks: boolean) => {
      setLeaving(true);
      setLeaveError(null);
      try {
        // `refresh: false` — leaving the session does not need the index/diagnostics round-trip; it
        // previously left the button spinning forever when that refresh was slow.
        const failed = await saveAllDirtyFiles({ refresh: false, ensureLocks });
        if (failed.length === 0) {
          finishLeave(pendingLeaveTargetRef.current);
          return;
        }
        // A failed save (missing checkout lock, deleted file, network error) used to leave the
        // dialog silently open — surface which files failed, with discard as the escape hatch.
        // The API's own wording is the only reliable hint ("请先检出该文件再编辑保存"), so quote it.
        const reason = useEditorStore
          .getState()
          .lastSaveFailures.filter((failure) => failed.includes(failure.path))
          .map((failure) => failure.message)
          .join('; ');
        setLeaveError(
          reason
            ? t('workbench.leaveSaveFailedDetail', {
                paths: failed.join('、'),
                reason,
              })
            : t('workbench.leaveSaveFailed', { paths: failed.join('、') }),
        );
      } catch (err) {
        setLeaveError(
          t('workbench.leaveSaveFailed', { paths: dirtyPaths.join('、') }) +
            (err instanceof Error ? ` ${err.message}` : ''),
        );
      } finally {
        setLeaving(false);
      }
    },
    [saveAllDirtyFiles, finishLeave, t, dirtyPaths],
  );
  const handleSaveAndLeave = useCallback(() => {
    void attemptSaveAndLeave(false);
  }, [attemptSaveAndLeave]);
  const handleSaveWithCheckoutAndLeave = useCallback(() => {
    void attemptSaveAndLeave(true);
  }, [attemptSaveAndLeave]);
  const handleDiscardAndLeave = useCallback(async () => {
    setLeaving(true);
    setLeaveError(null);
    try {
      if (dirtyPaths.length > 0) await reloadFilesFromDisk(dirtyPaths);
      finishLeave(pendingLeaveTargetRef.current);
    } finally {
      setLeaving(false);
    }
  }, [dirtyPaths, reloadFilesFromDisk, finishLeave]);

  // A stale strict-validation result must never leak across scope changes: it belongs to the
  // manual/branch/workspace (and user) it was produced in.
  useEffect(() => {
    clearStrictValidation();
    return () => clearStrictValidation();
  }, [manualId, branch, workspaceRootDir, currentUser?.id, activeRootMapPath, clearStrictValidation]);

  const allDiagnostics = useMemo(
    () => mergeProblemDiagnostics(diagnostics, strictResult?.diagnostics),
    [diagnostics, strictResult?.diagnostics],
  );

  const errorCount = useMemo(
    () => allDiagnostics.filter((d) => d.severity === 'error').length,
    [allDiagnostics],
  );
  const warningCount = useMemo(
    () => allDiagnostics.filter((d) => d.severity === 'warning').length,
    [allDiagnostics],
  );

  const workspaceDirectories = useMemo(
    () => collectWorkspaceDirectoryPaths(fileTree),
    [fileTree],
  );
  const workspaceTopics = useMemo(
    () => collectWorkspaceFilesByKind(fileTree, new Set(['topic'])),
    [fileTree],
  );
  const workspaceImages = useMemo(
    () => collectWorkspaceFilesByKind(fileTree, new Set(['image'])),
    [fileTree],
  );
  const workspaceMountables = useMemo(
    () => collectWorkspaceFilesByKind(fileTree, new Set(['topic', 'ditamap'])),
    [fileTree],
  );

  /** Reuse target candidates + the ids already taken in each of them (dialog-side validation). */
  const reuseTopicFiles = useMemo(
    () =>
      workspaceTopics.map((path) =>
        topicTitles[path] ? { path, title: topicTitles[path] } : { path },
      ),
    [workspaceTopics, topicTitles],
  );
  const reuseExistingIdsByFile = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const entry of topicIndices) {
      out[entry.filePath] = entry.elements.map((element) => element.elementId);
    }
    return out;
  }, [topicIndices]);

  const visualRef = useRef<VisualEditorHandle | null>(null);
  const sourceCursorOffsetRef = useRef<number>(0);

  const [snapshot, setSnapshot] = useState<EditorSelectionSnapshot | null>(null);
  const [historyFlags, setHistoryFlags] = useState({ canUndo: false, canRedo: false });
  const [docMeta, setDocMeta] = useState<{
    xmlDeclaration: XmlDeclaration | null;
    prolog: XmlPrologItem[];
    epilog: XmlPrologItem[];
  } | null>(null);

  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [topicMountContext, setTopicMountContext] = useState<{
    mount: NewTopicMountContext;
    parentPath: number[] | null;
  } | null>(null);
  const [newMapOpen, setNewMapOpen] = useState(false);
  const [newDitavalOpen, setNewDitavalOpen] = useState(false);
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  const [mountExistingTarget, setMountExistingTarget] = useState<{
    mapPath: string;
    parentPath: number[] | null;
    parentLabel: string;
  } | null>(null);
  const [refDialogMode, setRefDialogMode] = useState<'xref' | 'image' | null>(null);
  /**
   * Phase 26: files the target map already references. The mount dialog badges them and can hide
   * them, so an author re-opening the dialog does not mount the same chapter twice.
   */
  const mountedFiles = useMemo(() => {
    const set = new Set<string>();
    if (!mountExistingTarget) return set;
    const parsed = mapBuffers[mountExistingTarget.mapPath]?.parsed;
    for (const ref of parsed?.references ?? []) {
      const resolved = resolveMapTargetStatus(
        mountExistingTarget.mapPath,
        ref.href,
        fileSet,
        ref.scope,
      );
      if (resolved.targetPath) set.add(resolved.targetPath);
    }
    return set;
  }, [mountExistingTarget, mapBuffers, fileSet]);

  /**
   * Guided Bookmap mounting. `<bookmap>` forbids `<topicref>` / `<mapref>` as direct children, so
   * both mount dialogs need the book's real containers, the root tags that are still legal (a second
   * `<frontmatter>` is not, and `<appendices>` excludes a top-level `<appendix>`) and the book kind.
   */
  const bookmapMountInfo = useCallback(
    (mapPath: string) => {
      const buf = mapBuffers[mapPath];
      const parsed = buf?.parsed;
      if (!buf || !parsed || parsed.kind !== 'bookmap') return null;
      const containers: { label: string; tagName: string; parentPath: number[] }[] = [];
      const walk = (nodes: readonly DitaMapTreeNode[], depth: number) => {
        for (const node of nodes) {
          // Depth 0 = direct bookmap children; depth 1 = `<chapter>` / `<appendix>` inside a `<part>`.
          if (depth <= 1 && BOOKMAP_MOUNT_CONTAINER_TAGS.has(node.tagName)) {
            containers.push({
              label: node.label || node.tagName,
              tagName: node.tagName,
              parentPath: node.elementPath,
            });
          }
          if (node.children?.length) walk(node.children, depth + 1);
        }
      };
      walk(parsed.nodes, 0);
      const rootTags = getInsertableMapChildTags(buf.xml, null, [
        'frontmatter',
        'chapter',
        'part',
        'appendices',
        'appendix',
        'backmatter',
      ]);
      return { containers, rootTags };
    },
    [mapBuffers],
  );

  const mountExistingMapKind: DitaMapKind | undefined = mountExistingTarget
    ? mapBuffers[mountExistingTarget.mapPath]?.parsed?.kind
    : undefined;
  const mountExistingBookInfo = useMemo(
    () =>
      mountExistingTarget && mountExistingTarget.parentPath === null
        ? bookmapMountInfo(mountExistingTarget.mapPath)
        : null,
    [mountExistingTarget, bookmapMountInfo],
  );
  const newKeyTargetMapKind: DitaMapKind | undefined = newKeyRequest
    ? mapBuffers[newKeyRequest.mapPath]?.parsed?.kind
    : undefined;
  /** Edit-mode image dialog target (null = insert mode). */
  const [imageEditTarget, setImageEditTarget] = useState<{
    docPath: string | null;
    nodePos: number;
    node: PMNode;
    value: ImageDialogValue;
  } | null>(null);
  const [keyrefDialogOpen, setKeyrefDialogOpen] = useState(false);
  // The AI assistant is the default inspector tab: it is the first thing a returning author
  // wants, and the attributes / reuse tabs stay one click away.
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('ai');
  const [reuseDialog, setReuseDialog] = useState<{
    mode: ReuseSnippetMode;
    source?: ReuseSnippetExtractSource;
  } | null>(null);
  /** Caret the `/` insert menu was opened at, so a snippet lands there instead of the selection. */
  const pendingReuseInsertPosRef = useRef<number | null>(null);

  const {
    computeAiTarget,
    openAiPanel,
    handleInspectorTabChange,
    handleVisualAiRequest,
    handleAiFixXmlError,
    handleAiFixDiagnostic,
    handleAiFixStrictDiagnostic,
    handleApplyAiProposal,
    handleSourceReplacementApplied,
  } = useAiPanelActions({
    activeTab,
    visualRef,
    sourceCursorOffsetRef,
    aiApplyMode,
    workspaceMode,
    checkoutFile,
    openFileTab,
    announce,
    t,
    setInspectorOpen,
    setInspectorTarget,
    setInspectorTab,
    setAiTarget,
    setStrictOpen,
    setStrictAiApplied,
    setAiDiffOpen,
    setSourceReplacementXml,
  });

  // Retry persisting an AI patch whose draft save failed: the editor still holds the fix, so the
  // only thing missing is the Draft Overlay write (and the resulting lock/draft list refresh).
  const handleRetryAiSaveDraft = useCallback(async () => {
    const outcome = useAiStore.getState().applyOutcome;
    const path = outcome?.filePath ?? activeTabPath;
    if (!path) return;
    const saved = await useEditorStore.getState().saveFile(path);
    await useGitStore.getState().refreshAll().catch(() => undefined);
    const checkedOutAutomatically = outcome?.checkedOutAutomatically ?? false;
    if (saved) {
      useAiStore.getState().setApplyOutcome({
        status: 'saved-draft',
        checkedOutAutomatically,
        filePath: path,
      });
      announce(t('app.aiAppliedSavedDraft'));
      return;
    }
    const saveError =
      useEditorStore.getState().lastSaveFailures?.find((item) => item.path === path)?.message ??
      useEditorStore.getState().statusMessage ??
      '';
    useAiStore.getState().setApplyOutcome({
      status: 'applied-unsaved',
      checkedOutAutomatically,
      filePath: path,
      saveError,
    });
    announce(t('app.aiAppliedSaveFailed', { message: saveError }));
  }, [activeTabPath, announce, t]);

  const handleRevalidateStrictForPatch = useCallback(() => {
    const path = activeTab?.path ?? activeTabPath;
    if (!path) return;
    openStrictValidation(
      {
        paths: [path],
        ditavalPath: activeDitavalPath,
        ...(activeRootMapPath ? { rootMapPath: activeRootMapPath } : {}),
      },
      t('app.checkinStrictLabel', { count: 1 }),
    );
  }, [activeTab?.path, activeTabPath, activeDitavalPath, activeRootMapPath, openStrictValidation, t]);

  const handleSnapshotChange = useCallback(
    (
      nextSnap: EditorSelectionSnapshot,
      nextHistory: { canUndo: boolean; canRedo: boolean },
      nextMeta: {
        xmlDeclaration: XmlDeclaration | null;
        prolog: XmlPrologItem[];
        epilog: XmlPrologItem[];
      },
    ) => {
      setSnapshot(nextSnap);
      setHistoryFlags(nextHistory);
      setDocMeta(nextMeta);
    },
    [],
  );

  const isActiveMapTab =
    activeTab?.kind === 'ditamap';
  const mode: EditorViewMode = activeTab?.mode ?? 'visual';

  const handleChangeMode = useCallback(
    (nextMode: EditorViewMode) => {
      if (!activeTab || nextMode === activeTab.mode) return;

      if (
        !isActiveMapTab &&
        activeTab.kind === 'topic' &&
        activeTab.mode === 'visual' &&
        (nextMode === 'source' || nextMode === 'split')
      ) {
        const pmState = visualRef.current?.getCurrentPmState();
        if (pmState) {
          const synced = syncVisualToSource(pmState.doc, pmState.selection.from);
          updateXmlFromVisual(synced.xml, getPmDocTitle(pmState.doc));
          if (synced.targetOffset !== null) {
            requestSourceJump(synced.targetOffset);
          }
        }
        setMode(nextMode);
        return;
      }

      if (
        !isActiveMapTab &&
        activeTab.kind === 'topic' &&
        activeTab.mode === 'source' &&
        (nextMode === 'visual' || nextMode === 'split')
      ) {
        const res = syncSourceToVisual(activeTab.xml, sourceCursorOffsetRef.current);
        if (!res.ok) {
          setMode(nextMode);
          return;
        }
        const switched = setMode(nextMode);
        if (switched && res.targetPmPos !== null) {
          requestVisualJump(res.targetPmPos);
        }
        return;
      }

      setMode(nextMode);
    },
    [
      activeTab,
      isActiveMapTab,
      setMode,
      updateXmlFromVisual,
      requestSourceJump,
      requestVisualJump,
    ],
  );

  const handleConfirmXref = useCallback((attrs: RawAttrs, linkText: string) => {
    visualRef.current?.toggleInline('xref', attrs, linkText || undefined);
  }, []);

  /** Read the current dialog payload of the `<image>` node at `nodePos` (null when stale). */
  const readImageDialogValue = useCallback((nodePos: number): ImageDialogValue | null => {
    const state = visualRef.current?.getCurrentPmState();
    if (!state) return null;
    const node = state.doc.nodeAt(nodePos);
    if (!node || getPmNodeTagName(node) !== 'image') return null;
    const rawAttrs = getPmNodeRawAttrs(node);
    const children: PMNode[] = [];
    node.forEach((child) => children.push(child));
    const altChild = children.find((child) => getPmNodeTagName(child) === 'alt');
    const alt = altChild ? altChild.textContent : (getRawAttr(rawAttrs, 'alt') ?? '');
    return {
      href: getRawAttr(rawAttrs, 'href') ?? '',
      keyref: getRawAttr(rawAttrs, 'keyref') ?? '',
      alt,
      placement: node.type.name === 'dita_image_block' ? 'break' : 'inline',
    };
  }, []);

  const handleEditImage = useCallback(
    (nodePos: number) => {
      const value = readImageDialogValue(nodePos);
      const node = visualRef.current?.getCurrentPmState()?.doc.nodeAt(nodePos);
      if (!value || !node) {
        announce(t('visual.announce.imageTargetStale'));
        return;
      }
      visualRef.current?.selectNode(nodePos, true);
      setImageEditTarget({ docPath: activeTab?.path ?? null, nodePos, node, value });
      setRefDialogMode('image');
    },
    [readImageDialogValue, activeTab?.path, announce, t],
  );

  const openImageInsertDialog = useCallback(() => {
    setImageEditTarget(null);
    setRefDialogMode('image');
  }, []);

  const handleConfirmImage = useCallback(
    (value: ImageDialogValue) => {
      const target = imageEditTarget;
      setImageEditTarget(null);
      if (target) {
        // Re-validate: the dialog may have been open while the document changed underneath.
        const state = visualRef.current?.getCurrentPmState();
        const node = state?.doc.nodeAt(target.nodePos);
        const stillImage = node
          ? getPmNodeTagName(node) === 'image' && node === target.node
          : false;
        if (!stillImage || activeTab?.path !== target.docPath) {
          announce(t('visual.announce.imageTargetStale'));
          return;
        }
        const ok = visualRef.current?.updateImage(target.nodePos, {
          href: value.href,
          keyref: value.keyref,
          alt: value.alt,
        });
        if (ok === false) {
          announce(t('visual.announce.imageTargetStale'));
        }
        return;
      }

      // Insert path: the legacy `alt` attribute feeds the skeleton helpers, which convert it
      // into an `<alt>` child element (final XML never carries `@alt`).
      const attrs: RawAttrs = [];
      if (value.href) attrs.push({ name: 'href', value: value.href, namespaceURI: null });
      if (value.keyref) attrs.push({ name: 'keyref', value: value.keyref, namespaceURI: null });
      attrs.push({ name: 'placement', value: value.placement, namespaceURI: null });
      if (value.alt) attrs.push({ name: 'alt', value: value.alt, namespaceURI: null });
      if (value.placement === 'inline') {
        visualRef.current?.toggleInline('image', attrs);
      } else {
        visualRef.current?.insertBlock('image', undefined, attrs);
      }
    },
    [imageEditTarget, activeTab?.path, announce, t],
  );

  const handleConfirmKeyref = useCallback(
    (tagName: 'keyword' | 'ph' | 'xref' | 'term', attrs: RawAttrs, fallbackText?: string) => {
      visualRef.current?.toggleInline(tagName, attrs, fallbackText || undefined);
    },
    [],
  );

  /**
   * Right-inspector "复用" tab is the single entry point for conref / conkeyref work. When the
   * caller already knows where the reference belongs (the `/` insert menu), that caret is
   * remembered so the dialog inserts there rather than at the live selection.
   */
  const openReuseTab = useCallback(
    (insertContext?: { insertPos?: number }) => {
      pendingReuseInsertPosRef.current = insertContext?.insertPos ?? null;
      setInspectorOpen(true);
      setInspectorTarget('topic');
      setInspectorTab('reuse');
    },
    [setInspectorOpen, setInspectorTarget],
  );

  // Leaving the reuse tab (or re-selecting something) drops the remembered caret: it only ever
  // belongs to the insert-menu invocation that opened the tab.
  useEffect(() => {
    if (inspectorTab !== 'reuse') pendingReuseInsertPosRef.current = null;
  }, [inspectorTab]);

  const handleConfirmConref = useCallback(
    (opts: {
      action: 'insert-new' | 'bind-selected';
      tagName: string;
      attrName: 'conref' | 'conkeyref';
      value: string;
    }) => {
      const oppositeAttr = opts.attrName === 'conref' ? 'conkeyref' : 'conref';
      if (opts.action === 'bind-selected' && snapshot?.activeItem) {
        const targetPos = snapshot.activeItem.pos;
        visualRef.current?.updateAttr(targetPos, oppositeAttr, null);
        visualRef.current?.updateAttr(targetPos, opts.attrName, opts.value);
        announce(t('app.conrefBound', { tag: snapshot.activeItem.tagName, attr: opts.attrName, value: opts.value }));
        return;
      }

      const editor = visualRef.current;
      const pendingPos = pendingReuseInsertPosRef.current;
      pendingReuseInsertPosRef.current = null;
      if (pendingPos !== null) {
        const insertedAtPos =
          editor?.insertReuseAtPos(opts.tagName, pendingPos, opts.attrName, opts.value) ?? false;
        announce(
          insertedAtPos
            ? t('app.conrefInserted', { tag: opts.tagName, attr: opts.attrName, value: opts.value })
            : t('app.conrefCannotInsert', { tag: opts.tagName }),
        );
        return;
      }

      const initialAttrs: RawAttrs = [{ name: opts.attrName, value: opts.value, namespaceURI: null }];
      const inserted =
        editor === null
          ? false
          : editor.canInsertInline(opts.tagName)
            ? editor.toggleInline(opts.tagName, initialAttrs)
            : editor.insertBlock(opts.tagName, undefined, initialAttrs);

      if (!inserted) {
        announce(t('app.conrefCannotInsert', { tag: opts.tagName }));
        return;
      }
      announce(t('app.conrefInserted', { tag: opts.tagName, attr: opts.attrName, value: opts.value }));
    },
    [snapshot, announce, t],
  );

  /** "Make reusable" assigns a unique semantic id, then leaves the attributes panel open for refining. */
  const handleMakeBlockReusable = useCallback(
    (payload: { pos: number; tagName: string; previewText: string }) => {
      const editor = visualRef.current;
      if (!editor) return;
      // One click must produce a usable reuse target: assign a unique semantic id derived from the
      // block's own text, then keep the attributes panel open so the author can refine it.
      const existingIds = collectTopicElementIds(activeTab?.xml ?? '');
      const nextId = generateSemanticElementId(payload.tagName, payload.previewText, existingIds);
      if (!nextId) {
        announce(t('visual.announce.reuseIdPrompt', { tag: payload.tagName }));
        return;
      }
      editor.updateAttr(payload.pos, 'id', nextId);
      editor.selectNode(payload.pos, true);
      setInspectorOpen(true);
      setInspectorTarget('topic');
      setInspectorTab('attributes');
      announce(t('visual.announce.reuseIdAssigned', { tag: payload.tagName, id: nextId }));
    },
    [activeTab, announce, setInspectorOpen, setInspectorTarget, t],
  );

  const handleExtractBlockToReuse = useCallback(
    (payload: { pos: number; tagName: string; previewText: string; fragmentXml: string }) => {
      setReuseDialog({ mode: 'extract', source: payload });
    },
    [],
  );

  const handleOpenCreateSnippet = useCallback(() => {
    setReuseDialog({ mode: 'create' });
  }, []);

  /** The key (if any) the current Root Map binds to `filePath`, so `conkeyref` wins over `conref`. */
  const keyForFile = useCallback(
    (filePath: string): string | null => {
      if (!keyspace) return null;
      const normalize = (value: string) => value.replace(/^\.\//, '').replace(/\\/g, '/');
      const target = normalize(filePath);
      for (const key of Object.values(keyspace.keys)) {
        if (key.isExternal || !key.resolvedHref) continue;
        if (normalize(key.resolvedHref) === target) return key.qualifiedKey;
      }
      return null;
    },
    [keyspace],
  );

  const handleSubmitReuseSnippet = useCallback(
    async (payload: ReuseSnippetSubmission): Promise<{ ok: boolean; error?: string }> => {
      let targetFilePath: string;
      let keyName: string | null = null;

      if (payload.target.kind === 'new') {
        const created = await createWarehouseTopic({
          filePath: payload.target.filePath,
          mountKeyInRootMap: payload.target.mountKeyInRootMap,
          ...(payload.target.title ? { title: payload.target.title } : {}),
          ...(payload.target.keyName ? { keyName: payload.target.keyName } : {}),
        });
        if (!created.ok || !created.filePath) {
          return { ok: false, error: t('reuseDialog.errorGeneric') };
        }
        targetFilePath = created.filePath;
        keyName = created.keyName ?? (payload.target.keyName || null);
      } else {
        targetFilePath = payload.target.filePath;
        keyName = keyForFile(targetFilePath);
      }

      // A reference inserted into the file we are about to rewrite must go in *before* the write:
      // saving an open tab reloads the ProseMirror doc, which would invalidate a remembered caret.
      let insertedBeforeSave = false;
      if (
        payload.mode === 'create' &&
        payload.insertReference &&
        payload.target.kind === 'existing' &&
        targetFilePath === activeTabPath
      ) {
        const handle = visualRef.current;
        const pendingPos = pendingReuseInsertPosRef.current;
        pendingReuseInsertPosRef.current = null;
        const insertPos = pendingPos ?? handle?.getCurrentPmState()?.selection.from ?? null;
        if (handle && insertPos !== null) {
          const early = resolveWarehouseTargetValue({
            keyName,
            activeDocPath: activeTabPath,
            targetFilePath,
            elementId: payload.elementId,
          });
          insertedBeforeSave = handle.insertReuseAtPos(
            payload.tagName,
            insertPos,
            early.attrName,
            early.value,
          );
        }
      }

      const saved = await addReusableFragmentToTopic({
        targetFilePath,
        tagName: payload.tagName,
        elementId: payload.elementId,
        ...(payload.textContent ? { textContent: payload.textContent } : {}),
        ...(payload.fragmentXml ? { fragmentXml: payload.fragmentXml } : {}),
      });
      if (!saved.ok) return { ok: false, error: saved.error };

      const { attrName, value } = resolveWarehouseTargetValue({
        keyName,
        activeDocPath: activeTabPath,
        targetFilePath: saved.filePath,
        elementId: saved.elementId,
      });

      if (payload.mode === 'extract') {
        if (payload.extractAction === 'replace' && payload.sourcePos !== undefined) {
          visualRef.current?.replaceBlockWithReuse(payload.sourcePos, attrName, value);
        }
        return { ok: true };
      }

      if (payload.insertReference && !insertedBeforeSave && visualRef.current) {
        const handle = visualRef.current;
        const pendingPos = pendingReuseInsertPosRef.current;
        pendingReuseInsertPosRef.current = null;
        const caret = handle.getCurrentPmState()?.selection.from ?? null;
        const insertPos = pendingPos ?? caret;
        if (insertPos !== null) {
          handle.insertReuseAtPos(saved.tagName, insertPos, attrName, value);
        }
      }

      return { ok: true };
    },
    [addReusableFragmentToTopic, activeTabPath, createWarehouseTopic, keyForFile, t],
  );

  const handleSelectBreadcrumb = useCallback((crumb: BreadcrumbItem) => {
    visualRef.current?.selectNode(crumb.pos, true);
    // Every hierarchy level in the footer doubles as the outline entry point: the pane opens on
    // that element (the panel follows `activeOutlineId`) instead of on a fixed toggle button.
    setOutlineOpen(true);
  }, [setOutlineOpen]);

  const resolveImageSrcForActiveTab = useCallback(
    (href: string) => {
      if (!activeTab) return null;
      return resolveWorkspaceAssetUrl(activeTab.path, href, workspaceMode, memoryAssets);
    },
    [activeTab, workspaceMode, memoryAssets],
  );

  const handleOpenCreateAndMount = useCallback(
    (parent: { mapPath: string; parentPath: number[] | null; parentLabel: string }) => {
      const mapDir = dirnamePosix(parent.mapPath);
      const buf = mapBuffers[parent.mapPath];
      const mapKind = buf?.parsed?.kind;
      const isRoot = parent.parentPath === null;
      // A new topic on a `<bookmap>` root becomes its own `<chapter>` (a bare `<topicref>` would be
      // invalid XML), and the dialog offers the book's existing containers as alternatives.
      const bookInfo = isRoot ? bookmapMountInfo(parent.mapPath) : null;
      setTopicMountContext({
        mount: {
          mapPath: parent.mapPath,
          parentLabel: parent.parentLabel,
          defaultDir: mapDir ? `${mapDir}/topics` : 'concepts',
          defaultTagName: isRoot && mapKind === 'bookmap' ? 'chapter' : 'topicref',
          parentPath: parent.parentPath,
          ...(mapKind ? { mapKind } : {}),
          ...(isRoot && buf?.parsed ? { parentTag: buf.parsed.rootTag } : {}),
          ...(bookInfo
            ? {
                allowedMountTags: bookInfo.rootTags.filter(
                  (tag) => tag === 'chapter' || tag === 'appendix',
                ),
                targetContainers: bookInfo.containers,
              }
            : {}),
        },
        parentPath: parent.parentPath,
      });
      setNewTopicOpen(true);
    },
    [mapBuffers, bookmapMountInfo],
  );

  /**
   * Map Tree quick fix: a `topicref` points at a file that does not exist yet. Writing that file
   * needs no map edit, so the node, its `href` and its attributes stay byte-identical.
   */
  const handleCreateMissingTarget = useCallback(
    (node: CompositeMapTreeNode) => {
      if (!node.resolvedTargetPath) return;
      const templateTypes = [
        'concept',
        'task',
        'reference',
        'troubleshooting',
        'glossentry',
        'topic',
      ] as const;
      const declared = templateTypes.find((type) => type === node.topicType);
      void createMissingMapTarget({
        mapPath: node.ownerMapPath,
        targetPath: node.resolvedTargetPath,
        elementPath: node.elementPath,
        title: node.label,
        topicType: declared ?? 'concept',
        lang: locale === 'en' ? 'en-US' : 'zh-CN',
      });
    },
    [createMissingMapTarget, locale],
  );

  const handleOpenMountExisting = useCallback(
    (parent: { mapPath: string; parentPath: number[] | null; parentLabel: string }) => {
      setMountExistingTarget(parent);
    },
    [],
  );

  /** Phase 14 — open the ingest wizard, optionally mounting the generated topics under a Map node. */
  const handleOpenIngest = useCallback((mount: IngestMountContext | null = null) => {
    setIngestMount(mount);
    setIngestOpen(true);
  }, []);

  /**
   * Phase 25 Stage 2 — Smart Paste image upload.
   *
   * Only wired in `api` mode: the clipboard image lands in the caller's Phase 13 binary draft
   * overlay (never in the shared `workDir`), so the tree and the lock list must be refreshed for
   * the new draft asset to appear and resolve through `/api/assets/resolve` with its `userId`.
   * In offline `memory` mode there is no uploader at all — the plugin keeps the `data:` URI
   * inline instead of touching the network.
   */
  const handleSmartPasteUploadImage = useCallback(
    async (file: File): Promise<{ relativeHref: string } | null> => {
      if (workspaceMode !== 'api') return null;
      const fromDocPath = activeTab?.path;
      try {
        const uploaded = await uploadWorkspaceImage(file, 'images', fromDocPath);
        await Promise.all([
          useEditorStore.getState().refreshWorkspaceTree().catch(() => undefined),
          useGitStore.getState().refreshAll().catch(() => undefined),
        ]);
        return { relativeHref: uploaded.relativeHref };
      } catch (err) {
        announce(
          err instanceof Error ? err.message : t('smartPaste.uploadFailed'),
        );
        return null;
      }
    },
    [workspaceMode, activeTab?.path, announce, t],
  );

  /**
   * A finished import already wrote files into the draft overlay: refresh the tree, the map
   * buffers, locks and drafts, then jump into the first generated topic.
   */
  const handleIngestMaterialized = useCallback(
    async (result: IngestJobResult) => {
      await Promise.all([
        useEditorStore.getState().refreshWorkspaceTree().catch(() => undefined),
        useGitStore.getState().refreshAll().catch(() => undefined),
      ]);
      const touchedMaps = [result.mountedMapPath, result.rootMapPath].filter(
        (mapPath): mapPath is string => Boolean(mapPath),
      );
      if (touchedMaps.length > 0) {
        await useEditorStore.getState().reloadFilesFromDisk(touchedMaps).catch(() => undefined);
      }
      const first = result.topics[0];
      if (first) await useEditorStore.getState().openFileTab(first.filePath);
    },
    [],
  );

  const canIngestDocument =
    import.meta.env.VITE_STATIC_DEMO !== 'true' && (currentUser ? currentUser.role !== 'viewer' : false);

  /** Manual-level settings (default root map) need a non-viewer session on the real API. */
  const canEditManualSettings = canIngestDocument;

  const handleSetDefaultRootMap = useCallback(
    async (mapPath: string) => {
      const updated = await useWorkbenchStore
        .getState()
        .updateManual(manualId, { defaultRootMap: mapPath });
      if (!updated) {
        announce(t('status.defaultRootMapFailed'));
        return;
      }
      setManualRootMap(updated.defaultRootMap ?? mapPath);
      announce(t('status.defaultRootMapSet', { path: mapPath }));
    },
    [announce, manualId, t],
  );

  /* Editor-wide shortcut: Ctrl/Cmd + Shift + I opens the import wizard. */
  useEffect(() => {
    if (!canIngestDocument) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
      if (event.key.toLowerCase() !== 'i') return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      if (target?.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      event.preventDefault();
      handleOpenIngest(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canIngestDocument, handleOpenIngest]);

  const handleCreateTopicConfirm = useCallback(
    (
      type: DitaTopicTemplateType,
      id: string,
      title: string,
      lang: string,
      targetDir: string,
      mountTagName: string,
      targetParentPath?: number[] | null,
    ) => {
      if (topicMountContext) {
        void createTopicAndMountInMap({
          mapPath: topicMountContext.mount.mapPath,
          parentPath: targetParentPath !== undefined ? targetParentPath : topicMountContext.parentPath,
          tagName: mountTagName,
          topicType: type,
          id,
          title,
          lang,
          targetDir,
        });
        setTopicMountContext(null);
      } else {
        void createStandaloneTopic(type, id, title, lang, targetDir);
      }
    },
    [topicMountContext, createTopicAndMountInMap, createStandaloneTopic],
  );

  const handleJumpToDiagnostic = useCallback(
    (diag: ProblemDiagnostic) => {
      void openFileTab(diag.filePath, {
        mode: 'source',
        jumpLine: diag.line,
      });
    },
    [openFileTab],
  );

  const rootMapStrictInput = useMemo<StrictValidationInput | null>(() => {
    if (activeRootMapPath) {
      return { rootMapPath: activeRootMapPath, ditavalPath: activeDitavalPath };
    }
    if (activeTabPath) {
      return { paths: [activeTabPath], ditavalPath: activeDitavalPath };
    }
    return null;
  }, [activeRootMapPath, activeDitavalPath, activeTabPath]);

  const handleJumpFromStrictValidation = useCallback(
    (filePath: string, line: number, column: number) => {
      setStrictOpen(false);
      setProblemsOpen(true);
      void openFileTab(filePath, { mode: 'source', jumpLine: line });
      void column;
    },
    [openFileTab, setProblemsOpen],
  );

  const handleCheckinStrictValidate = useCallback(
    (paths: string[]) => {
      setCheckinOpen(false);
      openStrictValidation(
        {
          paths,
          ditavalPath: activeDitavalPath,
          ...(activeRootMapPath ? { rootMapPath: activeRootMapPath } : {}),
        },
        t('app.checkinStrictLabel', { count: paths.length }),
      );
    },
    [activeRootMapPath, activeDitavalPath, openStrictValidation],
  );

  const showTopicVisual =
    Boolean(activeTab) &&
    activeTab!.kind === 'topic' &&
    (mode === 'visual' || mode === 'split');
  const showMapOverview =
    Boolean(activeTab) &&
    isActiveMapTab &&
    (mode === 'visual' || mode === 'split');
  // Phase 25 Stage 4: a `.ditaval` tab gets the same dual-mode treatment as a topic, but its visual
  // surface is the rule editor and it must fall back to Source when the XML is malformed (§4.3 —
  // `setMode` already refuses the switch, and `openFileTab` defaults to `source` in that case).
  const showDitavalVisual =
    Boolean(activeTab) &&
    activeTab!.kind === 'ditaval' &&
    (mode === 'visual' || mode === 'split');
  const showVisualPane = showTopicVisual || showMapOverview || showDitavalVisual;
  const showSourcePane = Boolean(activeTab) && (mode === 'source' || mode === 'split');

  /* --------------------------------------------------------------------------
   * Phase 24 review workbench: one sidebar tab drives Track Changes, Oxygen XML
   * comments and SME threads. Every mutation is a single editor transaction (or a
   * single buffer replacement) so Cmd/Ctrl+Z always lands on the pre-review state.
   * -------------------------------------------------------------------------- */
  const applyAiPatchedXml = useEditorStore((s) => s.applyAiPatchedXml);
  const reviewThreadsByFile = useReviewStore((s) => s.threadsByFile);
  const reviewMembers = useMemo(() => identity?.users ?? [], [identity]);
  const reviewThreadsActive = activeTab ? (reviewThreadsByFile[activeTab.path] ?? []) : [];
  /** A file checked out by somebody else can only preview a suggestion (same rule as AI apply). */
  const reviewLockHolderName = useMemo(() => {
    const path = activeTabPath;
    if (!path) return null;
    const lock = locks.find((entry) => entry.filePath === path && entry.userId !== currentUser?.id);
    return lock?.userName ?? null;
  }, [activeTabPath, locks, currentUser?.id]);

  // Review tab badge: unaccepted tracked changes + open comments (Oxygen PIs and SME threads).
  const activeTrackedSummary = useMemo(() => {
    if (!activeTab?.xml) return null;
    try {
      return countPendingTrackedChanges(activeTab.xml);
    } catch {
      return null;
    }
  }, [activeTab?.xml]);
  const openSmeThreadsInActive = useMemo(
    () => reviewThreadsActive.filter((thread) => thread.status === 'open').length,
    [reviewThreadsActive],
  );
  const reviewBadgeCount =
    (activeTrackedSummary?.total ?? 0) +
    (activeTrackedSummary?.xmlCommentsOpen ?? 0) +
    openSmeThreadsInActive;

  const reviewBadges = useMemo(() => {
    const badges: Record<string, { open: number; mentionedMe: number }> = {};
    for (const [path, threads] of Object.entries(reviewThreadsByFile)) {
      let open = 0;
      let mentionedMe = 0;
      for (const thread of threads) {
        if (thread.status !== 'open') continue;
        open += 1;
        if (thread.mentionedMe) mentionedMe += 1;
      }
      if (open > 0) badges[path] = { open, mentionedMe };
    }
    return badges;
  }, [reviewThreadsByFile]);

  // Check-in carries tracked-change truth per selected draft, so CheckinDialog can warn without
  // re-parsing anything itself (and so the accept-all decision is explicit, never silent).
  const checkinReviewByPath = useMemo(() => {
    const result: Record<string, { pendingChanges: number; openComments: number }> = {};
    for (const candidate of checkinCandidates) {
      const bufferXml =
        openTabs.find((tab) => tab.path === candidate.path)?.xml ??
        (isActiveMapTab || isDitaMapPath(candidate.path)
          ? mapBuffers[candidate.path]?.xml
          : undefined);
      let pendingChanges = 0;
      if (bufferXml) {
        try {
          pendingChanges = countPendingTrackedChanges(bufferXml).total;
        } catch {
          pendingChanges = 0;
        }
      }
      const openComments = (reviewThreadsByFile[candidate.path] ?? []).filter(
        (thread) => thread.status === 'open',
      ).length;
      if (pendingChanges > 0 || openComments > 0) {
        result[candidate.path] = { pendingChanges, openComments };
      }
    }
    return result;
  }, [checkinCandidates, openTabs, mapBuffers, isActiveMapTab, reviewThreadsByFile]);

  const applyReviewXml = useCallback(
    (nextXml: string) => {
      const path = activeTab?.path;
      if (!path) return;
      // `applyAiPatchedXml` is the buffer-replacement path (well-formedness check + visual reload);
      // review XML transforms reuse it so both modes stay in lockstep.
      applyAiPatchedXml(path, nextXml);
    },
    [activeTab?.path, applyAiPatchedXml],
  );

  const handleReviewLocate = useCallback(
    (target: ReviewLocateTarget) => {
      const path = activeTab?.path;
      if (!path) return;
      const handle = visualRef.current;
      // A visual user must never be bounced into XML Source mode: try every visual locator first
      // (anchor quote → review PI → explicit range → element path) before considering the source.
      if (showTopicVisual && handle) {
        if (target.anchor && handle.locateReviewAnchor(target.anchor)) return;
        if (target.piId && handle.locateReviewPiById(target.piId)) return;
        if (target.pmFrom !== undefined) {
          handle.locateReviewRange(target.pmFrom, target.pmTo ?? target.pmFrom);
          return;
        }
        if (target.elementPath && handle.locateByElementPath(target.elementPath)) return;
      }
      // Only a source/split user gets a CodeMirror jump.
      if ((mode === 'source' || mode === 'split') && target.line) {
        void openFileTab(path, { mode: 'source', jumpLine: target.line });
      }
    },
    [activeTab?.path, showTopicVisual, mode, openFileTab],
  );

  const handleCommentCurrentBlock = useCallback(() => {
    const path = activeTab?.path;
    if (!path) return;
    const captured = visualRef.current?.captureCurrentSelectionAnchor({ fallbackToBlock: true });
    if (!captured) {
      announce(t('review.comment.selectBlockFirst'));
      return;
    }
    useReviewStore.getState().openComposer({
      filePath: path,
      anchor: captured.anchor,
      selectedText: captured.selectedText,
    });
    setInspectorTab('review');
    setInspectorOpen(true);
  }, [activeTab?.path, announce, t, setInspectorTab, setInspectorOpen]);

  const handleWriteXmlComment = useCallback(
    (body: string, from: number, to: number) => {
      const written = visualRef.current?.insertXmlOxyComment(from, to, body) ?? false;
      if (!written) announce(t('review.comment.xmlWriteFailed', { message: '' }));
    },
    [announce, t],
  );

  const handleAcceptAllTracked = useCallback(() => {
    if (visualRef.current?.acceptAllTrackedChangesInDoc()) return;
    if (!activeTab?.xml) return;
    applyReviewXml(acceptAllTrackedChanges(activeTab.xml).xml);
  }, [activeTab?.xml, applyReviewXml]);

  const handleRejectAllTracked = useCallback(() => {
    if (visualRef.current?.rejectAllTrackedChangesInDoc()) return;
    if (!activeTab?.xml) return;
    applyReviewXml(rejectAllTrackedChanges(activeTab.xml).xml);
  }, [activeTab?.xml, applyReviewXml]);

  const [applySuggestionThreadId, setApplySuggestionThreadId] = useState<string | null>(null);

  const handleApplyReviewSuggestion = useCallback(
    async (thread: ReviewThreadView) => {
      const path = activeTab?.path;
      if (!path || !thread.suggestedText) return;
      if (aiApplyMode === 'preview-only') {
        announce(t('review.comment.lockedByOther', { name: reviewLockHolderName ?? '' }));
        return;
      }
      setApplySuggestionThreadId(thread.id);
      try {
        if (aiApplyMode === 'checkout-and-apply') {
          const lock = await checkoutFile(path);
          if (!lock) {
            announce(t('gitStatus.checkoutFailed', { message: '' }));
            return;
          }
        }
        if (showTopicVisual && visualRef.current) {
          const applied = visualRef.current.applyReviewSuggestion(
            thread.anchor,
            thread.suggestedText,
          );
          if (applied) {
            // The quoted text is gone now, so the anchor can no longer resolve: offer the
            // one-click "Mark as resolved" banner instead of auto-closing the thread.
            useReviewStore.getState().setRecentlyAppliedThreadId(thread.id);
            return;
          }
        }
        // Source-only mode: resolve the anchor in the ProseMirror projection and persist the
        // replacement through the same buffer path (single undo step at the store level).
        const check = checkXmlWellFormed(activeTab.xml, { position: true });
        if (!check.ok) return;
        const pmDoc = slimdomToPmDoc(check.parsed);
        const resolved = resolveReviewAnchorInPmDoc(pmDoc, thread.anchor);
        if (!resolved.matched || resolved.pmFrom === undefined || resolved.pmTo === undefined) {
          announce(t('review.source.locateFailed'));
          return;
        }
        const state = EditorState.create({ doc: pmDoc });
        const tr = state.tr.insertText(thread.suggestedText, resolved.pmFrom, resolved.pmTo);
        applyReviewXml(pmDocToXml(tr.doc));
        useReviewStore.getState().setRecentlyAppliedThreadId(thread.id);
      } catch (cause) {
        announce(
          t('review.comment.applyFailed', {
            message: cause instanceof Error ? cause.message : String(cause),
          }),
        );
      } finally {
        setApplySuggestionThreadId(null);
      }
    },
    [
      activeTab,
      aiApplyMode,
      announce,
      applyReviewXml,
      checkoutFile,
      reviewLockHolderName,
      showTopicVisual,
      t,
    ],
  );

  const handleReviewAiRewrite = useCallback(
    (thread: ReviewThreadView) => {
      if (!activeTab) return;
      let target: AiTargetSpec = { mode: 'full-document' };
      // Rewrite *the commented element*, not whatever the caret happens to be on: the thread
      // anchor is resolved against the live document (visual PM doc when possible).
      try {
        const check = checkXmlWellFormed(activeTab.xml, { position: true });
        const resolved = check.ok
          ? resolveReviewAnchorInPmDoc(slimdomToPmDoc(check.parsed), thread.anchor)
          : resolveReviewAnchorInXml(activeTab.xml, thread.anchor);
        if (resolved.matched) {
          const elementPath = resolved.elementPath ?? [];
          if (elementPath.length > 0) {
            target = {
              mode: 'element',
              elementPath,
              ...(thread.anchor.textQuote ? { selectedText: thread.anchor.textQuote } : {}),
            };
          }
        }
      } catch {
        target = { mode: 'full-document' };
      }
      if (target.mode === 'full-document') {
        try {
          target = computeAiTarget();
        } catch {
          target = { mode: 'full-document' };
        }
      }
      openAiPanel({
        taskType: 'authoring',
        target,
        instruction: t('review.comment.aiInstruction', { body: thread.body }),
        reviewThread: {
          threadId: thread.id,
          author: thread.author?.displayName ?? '',
          body: thread.body,
          suggestedText: thread.suggestedText,
          textQuote: thread.anchor.textQuote,
          replies: thread.replies.map((reply) => ({
            author: reply.author?.displayName ?? '',
            body: reply.body,
          })),
          resolved: thread.status === 'resolved',
        },
        autoSend: true,
      });
    },
    [activeTab, computeAiTarget, openAiPanel, t],
  );

  /**
   * The review store caches threads per file and the server stamps `mentionedMe` for the
   * *requesting* identity, so switching user / manual / branch must drop every cached thread
   * before reloading. Otherwise `@我` keeps the previous user's (stale) flags.
   */
  const reviewScopeKey = `${currentUser?.id ?? ''}::${manualId ?? ''}::${branch ?? ''}`;
  const reviewScopeRef = useRef<string | null>(null);
  useEffect(() => {
    const store = useReviewStore.getState();
    const firstLoad = reviewScopeRef.current === null;
    const changed = reviewScopeRef.current !== reviewScopeKey;
    reviewScopeRef.current = reviewScopeKey;
    if (changed && !firstLoad) store.resetScope();
    void store.loadSummary();
    const path = activeTab?.path;
    if (changed && path && activeTab?.kind === 'topic') {
      void store.loadThreads(path, { force: true });
    }
    // `activeTab.path` is intentionally read but not depended on: a tab switch is handled by the
    // store's own file loads, this effect is about identity / branch / manual scope changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewScopeKey]);

  /* --------------------------------------------------------------------------
   * Document outline (topic tabs only): a ProseMirror-derived tree in Visual /
   * Split mode and a memoized XML parse in Source-only mode. Nothing here runs
   * while the panel is closed, so the workbench keeps its previous behaviour.
   * -------------------------------------------------------------------------- */
  const showOutlinePane = Boolean(activeTab && activeTab.kind === 'topic' && outlineOpen);
  const outlineSourceXml = showOutlinePane && !showTopicVisual ? (activeTab?.xml ?? null) : null;

  const sourceOutlineParse = useMemo(() => {
    if (outlineSourceXml === null) return null;
    const check = checkXmlWellFormed(outlineSourceXml, { position: true });
    if (!check.ok) return null;
    return { pmDoc: slimdomToPmDoc(check.parsed), domDoc: check.parsed.document };
  }, [outlineSourceXml]);

  const outlinePmDoc: PMNode | null = showOutlinePane
    ? showTopicVisual
      ? (visualDoc ?? visualRef.current?.getCurrentPmState()?.doc ?? null)
      : (sourceOutlineParse?.pmDoc ?? null)
    : null;

  const outlineNodes = useMemo(
    () =>
      outlinePmDoc
        ? buildDocumentOutline(outlinePmDoc, {
            density: outlineDensity,
            taskModel: resolvedTaskModel,
            locale,
          })
        : [],
    [outlinePmDoc, outlineDensity, resolvedTaskModel, locale],
  );
  const outlineNodeMap = useMemo(() => indexOutlineNodes(outlineNodes), [outlineNodes]);

  const activeOutlineId = useMemo(() => {
    if (!showOutlinePane) return null;
    if (showTopicVisual) return resolveActiveOutlineId(snapshot?.breadcrumbs ?? [], outlineNodeMap);
    if (!sourceOutlineParse) return null;
    const path = findElementPathAtOffset(sourceOutlineParse.domDoc, outlineSourceCursorOffset);
    return resolveActiveOutlineIdByPath(path, outlineNodeMap);
  }, [
    showOutlinePane,
    showTopicVisual,
    snapshot?.breadcrumbs,
    outlineNodeMap,
    sourceOutlineParse,
    outlineSourceCursorOffset,
  ]);

  const handleLocateOutlineNode = useCallback(
    (node: OutlineNode) => {
      if (!activeTab) return;
      if (showTopicVisual) {
        visualRef.current?.locateNode(node.pmPos);
        // Split mode keeps the Source pane on the same element instead of leaving it behind.
        if (showSourcePane) {
          const check = checkXmlWellFormed(activeTab.xml, { position: true });
          if (!check.ok) return;
          const element = findDomElementByPath(check.parsed.document, node.elementPath);
          if (!element) return;
          const range = getNodeSourceRange(element);
          if (range.open) requestSourceJump(range.open.start);
        }
        return;
      }
      const domDoc = sourceOutlineParse?.domDoc;
      if (!domDoc) return;
      const element = findDomElementByPath(domDoc, node.elementPath);
      if (!element) return;
      const range = getNodeSourceRange(element);
      if (range.open) requestSourceJump(range.open.start);
    },
    [activeTab, showTopicVisual, showSourcePane, sourceOutlineParse, requestSourceJump],
  );

  const handleEvaluateOutlineDrop = useCallback(
    (sourcePos: number, targetPos: number, placement: OutlineDropPlacement): OutlineDropEvaluation => {
      if (!outlinePmDoc) {
        return { ok: false, placement, sourcePos, targetPos, reason: 'target-not-container' };
      }
      return evaluateOutlineDrop(outlinePmDoc, sourcePos, targetPos, placement, resolvedTaskModel);
    },
    [outlinePmDoc, resolvedTaskModel],
  );

  const handleMoveOutlineNode = useCallback(
    (sourcePos: number, targetPos: number, placement: OutlineDropPlacement): boolean => {
      if (!canEdit) return false;
      if (showTopicVisual) {
        return visualRef.current?.moveOutlineNode(sourcePos, targetPos, placement) ?? false;
      }
      const doc = outlinePmDoc;
      if (!doc) return false;
      // Read the moved element's tag up front: re-evaluating the drop afterwards is both wasteful
      // and wrong, because positions have already shifted inside the new document.
      const sourceNode = doc.nodeAt(sourcePos);
      const sourceTag = sourceNode ? (getPmNodeTagName(sourceNode) ?? '') : '';
      const state = EditorState.create({ doc });
      let nextState = state;
      const moved = moveDitaNodeByOutline(sourcePos, targetPos, placement)(state, (tr) => {
        nextState = state.apply(tr);
      });
      if (!moved) return false;
      const nextXml = pmDocToXml(nextState.doc);
      setSourceReplacementXml(nextXml);
      updateXmlFromSource(nextXml);
      announce(t('outline.announce.moved', { tag: sourceTag }));
      return true;
    },
    [
      canEdit,
      showTopicVisual,
      outlinePmDoc,
      updateXmlFromSource,
      announce,
      t,
    ],
  );

  /**
   * The inspector is reachable for any open topic tab — including source-only mode, where the
   * AI tab still works on the raw buffer — so collapsing and expanding never dead-ends on a
   * handle that cannot bring the panel back.
   */
  const canShowInspector = inspectorTarget === 'map-node' || activeTab?.kind === 'topic';
  const showRightInspector = inspectorOpen && canShowInspector;
  /**
   * The floating launcher must stay available whenever the panel is not actually on screen.
   * Derived from the inspector layout instead of the AI store's `panelOpen` flag: the AI tab can
   * be mounted without ever calling `openPanel()` (it is the default tab), and a map-node
   * inspector renders `MapNodeInspector` even when `inspectorTab === 'ai'`.
   */
  const aiPanelVisible =
    showRightInspector && inspectorTarget !== 'map-node' && inspectorTab === 'ai';

  /** Persisted expand/collapse state of the DITA 1.3 authoring-guide panel. */
  const [guideExpanded, toggleGuideExpanded] = useAuthoringGuideExpanded();
  const activeStructureIssueCount = activeTab
    ? diagnostics.filter((d) => d.filePath === activeTab.path && d.source === 'structure').length
    : 0;
  const showGuideChip = activeTab?.kind === 'topic';
  // Every editable state keeps the chip so checkout / check-in / cancel / release stay on the
  // document toolbar — admins included: a free file needs an explicit check-out and a held lock
  // needs check-in, so hiding the chip for `admin` left admins with no lock verbs at all (Bug 1).
  // Every read-only state is covered by the banner above the canvas instead of a chip.
  // Read-only states (not checked out / held by somebody else / viewer) get a full-width
  // banner above the canvas instead of the compact chip, so the canvas is never silently inert.
  const showReadOnlyBanner = workspaceMode === 'api' && Boolean(activeTab) && !canEdit;
  const showLockStatus =
    workspaceMode === 'api' && Boolean(activeTab) && editability.editable;
  /** In-memory dirty state of the active tab (not the git diff) drives save-active vs save-all. */
  const activeTabDirty = Boolean(activeTab && activeTab.xml !== activeTab.baselineXml);
  // `SaveControls` hides itself when a read-only view has nothing to save, so the element can be
  // handed to every host slot unconditionally.
  const saveControlsNode = (
    <SaveControls
      dirtyCount={dirtyCount}
      isCurrentDirty={activeTabDirty}
      saving={savingPaths.length > 0}
      readOnly={!canEdit}
      onSave={() => {
        if (activeTabDirty) void saveActiveFile();
        else void saveAllDirtyFiles();
      }}
      onResetBaseline={resetCurrentToBaseline}
    />
  );
  /**
   * Path-based lock verbs, shared by every host (document bar, Map panel lock bar, map-tree
   * context menu): the caller decides which file to act on, so a map can be checked out, checked
   * in, cancelled or force-unlocked without first opening it in a tab.
   */
  const handleCheckoutPath = useCallback(
    (filePath: string) => void checkoutFile(filePath),
    [checkoutFile],
  );
  const handleReleasePath = useCallback(
    (filePath: string) => void releaseFileLock(filePath),
    [releaseFileLock],
  );
  const handleCancelCheckoutPath = useCallback(
    (filePath: string) => void cancelFileCheckout(filePath),
    [cancelFileCheckout],
  );
  const handleForceUnlockPath = useCallback(
    (filePath: string) => {
      const reason = window.prompt(
        t('app.forceUnlockPrompt', { path: filePath }),
        t('app.forceUnlockReason'),
      );
      if (reason !== null) void forceUnlockFile(filePath, reason);
    },
    [forceUnlockFile, t],
  );
  /**
   * Maps edited in the tree live in memory long before they reach disk, so the unified check-in
   * dialog gets the map path preselected next to the caller's personal drafts.
   */
  const handleOpenCheckinForPath = useCallback(
    (filePath: string) => openCheckin([filePath]),
    [openCheckin],
  );
  const lockStatusNode =
    showLockStatus && activeTab ? (
      <LockStatusBar
        variant="inline"
        filePath={activeTabPath}
        editability={editability}
        lock={activeLock}
        busy={gitLoading}
        canCheckin={activeLockDirty}
        onCheckout={() => {
          if (activeTabPath) handleCheckoutPath(activeTabPath);
        }}
        onRelease={() => {
          if (activeTabPath) handleReleasePath(activeTabPath);
        }}
        onCancelCheckout={() => {
          if (activeTabPath) handleCancelCheckoutPath(activeTabPath);
        }}
        onOpenCheckin={() => {
          if (activeTabPath) handleOpenCheckinForPath(activeTabPath);
        }}
        onForceUnlock={() => {
          if (activeTabPath) handleForceUnlockPath(activeTabPath);
        }}
      />
    ) : null;

  /**
   * Lock state, assignment chip and the "委派" entry share one slot so they ride on the
   * topic toolbar (visual sub-header, or the compact document bar when there is no visual pane).
   */
  const showTopicAssignment = Boolean(
    workspaceMode === 'api' && activeTab && activeTab.kind === 'topic',
  );
  const topicContextNode = (
    <>
      {showTopicAssignment && activeTab ? (
        <TopicAssignmentBanner
          topicPath={activeTab.path}
          topicTitle={activeTab.title}
          currentUserId={currentUser?.id ?? null}
          role={currentUser?.role ?? null}
          candidates={assignableUsers}
          lockedByMe={Boolean(activeLock && currentUser && activeLock.userId === currentUser.id)}
          busy={gitLoading}
          onCheckout={() => void checkoutFile(activeTab.path)}
        />
      ) : null}
      {showDelegateButton && activeTab ? (
        <DelegateTopicButton
          topicPath={activeTab.path}
          topicTitle={activeTab.title}
          candidates={assignableUsers}
          disabled={gitLoading}
        />
      ) : null}
      {lockStatusNode}
    </>
  );


  /**
   * Read-only canvas nudge: typing into a non-editable document does nothing, so the banner's
   * `检出` button pulses and the hint is announced instead of silently swallowing keystrokes.
   */
  const [readOnlyNudgeToken, setReadOnlyNudgeToken] = useState(0);
  const handleReadOnlyEditAttempt = useCallback(() => {
    setReadOnlyNudgeToken((token) => token + 1);
    announce(t('readOnly.editAttemptHint'));
  }, [announce, t]);

  /**
   * Phase 25 Stage 4 — "Set as active preview": the `.ditaval` being edited becomes the Map
   * panel's profiling filter. `show-all` would render the filter a no-op, so the mode is promoted
   * to `dim-excluded`; any other mode the author already chose is left alone.
   */
  const handleSetActiveDitavalPreview = useCallback(() => {
    const path = activeTabPath;
    if (!path) return;
    void (async () => {
      // Preview the rules the author is looking at: the parsed filter comes from the API, so the
      // in-editor buffer has to reach the Phase 13 draft before it can take effect.
      try {
        await useEditorStore.getState().saveFile(path);
      } catch {
        // A read-only filter still previews its last saved rules.
      }
      await selectDitaval(path);
    })();
    if (ditavalDisplayMode === 'show-all') setDitavalDisplayMode('dim-excluded');
  }, [activeTabPath, selectDitaval, ditavalDisplayMode, setDitavalDisplayMode]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      {/* Desktop-only: "a newer release exists". Renders nothing in a browser, and nothing while
          the advertised version is skipped, so the column never reserves space for it. */}
      <DesktopUpdateBanner compact />
      <DesktopBootstrapBanner compact />

      {/* Accessible live status region */}
      <p role="status" className="sr-only">
        {statusMessage}
      </p>

      {/* Full-height workbench shell: the 项目 / Map navigation column runs to the top
          edge of the window, and collapses back so the header regains the full width. */}
      <div className="min-h-0 flex-1">
      <Group
        key={`outer-${leftSidebarOpen ? 'L' : 'noL'}`}
        orientation="horizontal"
        className="h-full w-full"
      >
        {leftSidebarOpen ? (
          <>
            <Panel id="left-sidebar-pane" defaultSize="22%" minSize="16%" maxSize="36%">
              <LeftSidebar
                activeTab={leftSidebarTab}
                onChangeTab={setLeftSidebarTab}
                onCollapse={() => setLeftSidebarOpen(false)}
                workspaceName={manualName || workspaceName}
                workspaceMode={workspaceMode}
                onOpenWorkspaceDialog={() => setWorkspaceDialogOpen(true)}
                onOpenManualHub={requestLeave}
                mapTreeSlot={
                  <MapTreePanel
                    rootMapPath={activeRootMapPath}
                    mapBuffers={mapBuffers}
                    loading={loadingMapTreePath === activeRootMapPath}
                    fileSet={fileSet}
                    topicTitles={topicTitles}
                    topicTypes={topicTypes}
                    selectedMapNode={selectedMapNode}
                    ditavals={workspaceDitavals}
                    activeDitavalPath={activeDitavalPath}
                    activeDitaval={activeDitaval}
                    ditavalDisplayMode={ditavalDisplayMode}
                    onSelectDitaval={(ditavalPath) => void selectDitaval(ditavalPath)}
                    onChangeDitavalDisplayMode={setDitavalDisplayMode}
                    onNewDitaval={() => setNewDitavalOpen(true)}
                    onOpenDitaval={(ditavalPath) => void openFileTab(ditavalPath, { mode: 'visual' })}
                    {...(canWriteWorkspace ? { onNewMap: () => setNewMapOpen(true) } : {})}
                    onSelectMapNode={(ref) => selectMapNode(ref, true)}
                    maps={workspaceMaps}
                    onSelectRootMap={(mapPath) => void selectRootMap(mapPath)}
                    defaultRootMap={manualRootMap}
                    {...(canEditManualSettings
                      ? { onSetDefaultRootMap: (mapPath: string) => void handleSetDefaultRootMap(mapPath) }
                      : {})}
                    onMoveNodes={moveMapTreeNodes}
                    onOpenTopicOrMap={(path) => void openFileTab(path)}
                    onJumpToSource={(mapPath, line) => void jumpToMapNodeSource(mapPath, line)}
                    onOpenCreateAndMount={handleOpenCreateAndMount}
                    onOpenMountExisting={handleOpenMountExisting}
                    {...(canIngestDocument
                      ? {
                          onOpenIngestTopic: (parent: IngestMountContext) => handleOpenIngest(parent),
                        }
                      : {})}
                    onInsertStructure={(mapPath, parentPath, tagName) =>
                      insertMapStructureNode({
                        mapPath,
                        parentPath,
                        tagName,
                        navtitle: tagName === 'chapter' ? t('app.newChapter') : t('app.newGroup'),
                      })
                    }
                    onRepairStructure={(mapPath) => void repairMapStructure(mapPath)}
                    onDeleteNode={deleteMapTreeNode}
                    onCreateMissingTarget={handleCreateMissingTarget}
                    onShowWhereUsed={(filePath) => openFileWhereUsed(filePath)}
                    onSafeRenameFile={
                      canWriteWorkspace ? (filePath) => openFileSafeRename(filePath) : undefined
                    }
                    onUndoMap={undoMap}
                    onRedoMap={redoMap}
                    onOpenPublish={() => setPublishOpen(true)}
                    {...(workspaceMode === 'api'
                      ? {
                          locks,
                          currentUser,
                          dirtyPaths: mapPanelDirtyPaths,
                          lockBusy: gitLoading,
                          onCheckoutMap: handleCheckoutPath,
                          onCheckinMap: handleOpenCheckinForPath,
                          onCancelMapCheckout: handleCancelCheckoutPath,
                          onReleaseMapLock: handleReleasePath,
                          onForceUnlockMap: handleForceUnlockPath,
                        }
                      : {})}
                    viewMode={mapPanelView}
                    onChangeViewMode={setMapPanelView}
                    activeToolView={mapToolView}
                    onChangeToolView={setMapToolView}
                    toolPanelSlot={
                      <WorkspaceSearchPanel
                        canWrite={canWriteWorkspace}
                        activeView={mapToolView ?? 'search'}
                        hideViewTabs
                        initialReplaceOpen={searchIntent.replace}
                        focusToken={searchIntent.focus}
                        currentFilePath={activeTabPath ?? null}
                        rootMapPath={activeRootMapPath ?? null}
                        form={searchForm}
                        onFormChange={setSearchForm}
                        lastExecutedQuery={lastExecutedSearchQuery}
                        result={searchResult}
                        resultError={searchError}
                        searching={searching}
                        health={health}
                        healthError={healthError}
                        healthLoading={healthLoading}
                        onSearch={(query) => void runWorkspaceSearch(query)}
                        onOpenMatch={(match) => jumpToSearchMatch(match)}
                        onRequestHealth={() => void requestWorkspaceHealth()}
                        onPreviewReplace={(query, replacement) =>
                          void handlePreviewReplace(query, replacement)
                        }
                        onShowTargetReferences={(summary) => {
                          const target = whereUsedTargetFor(summary);
                          if (target) void loadWhereUsed(target, summary.label);
                        }}
                        onOpenHealthFile={(filePath) => void openFileTab(filePath)}
                      />
                    }
                    keyCount={keyCount}
                    keyspaceSlot={
                      <KeyspacePanel
                        embedded
                        rootMapPath={activeRootMapPath}
                        keyspace={keyspace}
                        selectedMapNode={selectedMapNode}
                        canInsertInTopic={Boolean(showTopicVisual && canEdit)}
                        canEditKeys={canManageKeys}
                        onInsertKeyref={(keyName) => {
                          visualRef.current?.toggleInline('keyword', [
                            { name: 'keyref', value: keyName, namespaceURI: null },
                          ]);
                        }}
                        onRenameKey={(def, nextKey) => renameMapKey(def, nextKey)}
                        onUpdateKeyValue={(def, nextValue) => updateMapKeyValue(def, nextValue)}
                        onJumpToKeyDef={(def) =>
                          void jumpToSemanticLocation(def.sourceMapPath, {
                            mode: 'source',
                            line: def.line,
                          })
                        }
                        onInspectKeyDef={(def) => {
                          selectMapNode(
                            { mapPath: def.sourceMapPath, elementPath: def.elementPath },
                            true,
                          );
                          setInspectorOpen(true);
                        }}
                        onRequestDeleteKey={(def) => void requestDeleteKey(def)}
                        onShowWhereUsed={(def) => openKeyWhereUsed(def)}
                        onSafeRenameKey={
                          canWriteWorkspace ? (def) => openKeySafeRename(def) : undefined
                        }
                        onOpenNewKey={() =>
                          openNewKey({
                            mapPath: activeRootMapPath ?? '',
                            parentPath: null,
                            parentLabel: keyspace?.rootMapPath ?? t('keyspace.title'),
                          })
                        }
                      />
                    }
                  />
                }
                fileExplorerSlot={
                  <FileExplorerPanel
                    files={fileTree}
                    activeTabPath={activeTabPath}
                    activeRootMapPath={activeRootMapPath}
                    projectName={manualName || workspaceName}
                    maps={workspaceMaps}
                    topicTitles={topicTitles}
                    onOpenFile={(path) => void openFileTab(path)}
                    onActivateMap={(path) => void selectRootMap(path)}
                    onSelectRootMap={(path) => void selectRootMap(path)}
                    onNewTopic={() => {
                      setTopicMountContext(null);
                      setNewTopicOpen(true);
                    }}
                    onNewMap={() => setNewMapOpen(true)}
                    onNewDitaval={() => setNewDitavalOpen(true)}
                    {...(canIngestDocument ? { onImportFromDocument: () => handleOpenIngest(null) } : {})}
                    onCreateFolder={(dir) => void createWorkspaceFolder(dir)}
                    onRenameFile={(from, to) => void renameWorkspaceFile(from, to)}
                    onDeleteFile={(path) => void requestDeleteFile(path)}
                    onShowWhereUsed={(path) => openFileWhereUsed(path)}
                    onSafeRenameFile={
                      canWriteWorkspace ? (path) => openFileSafeRename(path) : undefined
                    }
                    assignmentBadges={assignmentBadges}
                    reviewBadges={reviewBadges}
                    {...(workspaceMode === 'api'
                      ? { locks, currentUserId: currentUser?.id ?? null }
                      : {})}
                    onDelegateTopic={
                      currentUser?.role === 'admin' || currentUser?.role === 'writer'
                        ? (path) =>
                            setDelegateTarget({
                              path,
                              title: topicTitles[path] ?? path.split('/').pop() ?? path,
                            })
                        : undefined
                    }
                  />
                }
                gitSlot={
                  <GitPanel
                    active={leftSidebarOpen && leftSidebarTab === 'git'}
                    activePath={activeTabPath}
                    onOpenDiff={(options) => void openGitDiff(options)}
                    onOpenCheckin={openCheckin}
                    onOpenMerge={() => setMergeDialogOpen(true)}
                  />
                }
                assignmentBadgeCount={openAssignmentCount}
                assignmentsSlot={
                  <ManualAssignmentsPanel
                    onOpenTopic={(assignment) => void openFileTab(assignment.topicPath)}
                  />
                }
              />
            </Panel>
            <Separator className="dita-resize-handle" aria-label={t('app.resizeSidebar')} />
          </>
        ) : null}

        <Panel id="workbench-main-pane" minSize="38%">
          <div className="flex h-full flex-col overflow-hidden">
            <WorkbenchHeader
              showBrand={!leftSidebarOpen}
              activeTab={activeTab}
              mode={mode}
              xmlError={activeTab?.xmlError ?? null}
              leftSidebarOpen={leftSidebarOpen}
              problemsOpen={problemsOpen}
              errorCount={errorCount}
              warningCount={warningCount}
              dirtyCount={dirtyCount}
              identity={identity}
              currentUser={currentUser}
              onSwitchIdentity={(userId) => void switchUser(userId)}
              onToggleLeftSidebar={() => setLeftSidebarOpen(!leftSidebarOpen)}
              onChangeMode={handleChangeMode}
              onToggleProblems={() => setProblemsOpen(!problemsOpen)}
              showInspectorExpand={!showRightInspector && canShowInspector}
              onExpandInspector={() => setInspectorOpen(true)}
              onOpenPublish={() => setPublishOpen(true)}
              manualName={manualName}
              translationLinkCount={translationEntryLinks.length}
              languageEditions={languageEditions}
              onSelectLanguageEdition={(edition) => {
                if (edition.isBase && edition.isCurrent) return;
                requestLeaveTo(editorPath(edition.manualId, { branch: edition.branch }));
              }}
              onOpenTranslations={
                import.meta.env.VITE_STATIC_DEMO === 'true'
                  ? undefined
                  : () => navigate(translationCenterPath(manualId, { branch }))
              }
              ditavals={workspaceDitavals}
              activeDitavalPath={activeDitavalPath}
              ditavalDisplayMode={ditavalDisplayMode}
              onSelectDitaval={(ditavalPath) => void selectDitaval(ditavalPath)}
              onChangeDitavalDisplayMode={setDitavalDisplayMode}
              {...(canWriteWorkspace ? { onNewDitaval: () => setNewDitavalOpen(true) } : {})}
              onOpenDitaval={(ditavalPath) => void openFileTab(ditavalPath, { mode: 'visual' })}
            />


            <main className="min-h-0 flex-1 overflow-hidden">
              <Group
                key={`main-${showRightInspector ? 'R' : 'noR'}`}
                orientation="horizontal"
                className="h-full w-full"
              >
                {/* Center Column: Tab Bar + Editor + Optional Bottom Problems Panel */}
                <Panel id="center-workbench-pane" defaultSize={showRightInspector ? '76%' : '100%'} minSize="34%">
                  <div className="relative flex h-full flex-col overflow-hidden">
                    <EditorTabBar
                      tabs={openTabs}
                      activeTabPath={activeTabPath}
                      onSelectTab={activateTab}
                      onCloseTab={closeTab}
                      onCloseOtherTabs={closeOtherTabs}
                      onCloseSavedTabs={closeSavedTabs}
                    />

                    {/* Rejected saves and blocked map edits must be visible, not just announced
                        to the screen-reader status line. */}
                    {alert ? (
                      <WorkbenchAlertBanner
                        alert={alert}
                        busy={savingPaths.length > 0}
                        onDismiss={dismissAlert}
                        onAction={
                          alert.action
                            ? () => {
                                for (const path of alert.action!.paths) {
                                  void saveFileEnsuringLock(path);
                                }
                              }
                            : undefined
                        }
                      />
                    ) : null}

                    {/* Phase 13: another writer saved this file first — the buffer is intact and
                        the user chooses between reloading and overwriting. */}
                    {contentConflict ? (
                      <ContentConflictBanner
                        conflict={contentConflict}
                        busy={savingPaths.length > 0}
                        onReload={() => void resolveContentConflict('reload')}
                        onOverwrite={() => void resolveContentConflict('overwrite')}
                        onDismiss={dismissContentConflict}
                      />
                    ) : null}

                    {showReadOnlyBanner ? (
                      <ReadOnlyBanner
                        editability={editability}
                        lock={activeLock}
                        busy={gitLoading}
                        onCheckout={() => {
                          if (activeTabPath) void checkoutFile(activeTabPath);
                        }}
                        onForceUnlock={
                          activeTabPath
                            ? () => {
                                const reason = window.prompt(
                                  t('app.forceUnlockPrompt', { path: activeTabPath }),
                                  t('app.forceUnlockReason'),
                                );
                                if (reason !== null) void forceUnlockFile(activeTabPath, reason);
                              }
                            : undefined
                        }
                        onRefresh={() => void refreshLocksGit()}
                        nudgeToken={readOnlyNudgeToken}
                      />
                    ) : null}

                    {/* Source-only / map-overview layouts get a compact document bar here, since
                        they have no visual sub-header to host the lock and save controls. The
                        authoring-guide chip lives on the footer's right edge (see BreadcrumbBar),
                        so it is never repeated in this strip. */}
                    <DocumentBar
                      showTopicVisual={showTopicVisual}
                      showGuideChip={showGuideChip}
                      showLockStatus={showLockStatus}
                      dirtyCount={dirtyCount}
                      showTopicAssignment={showTopicAssignment}
                      showDelegateButton={showDelegateButton}
                      context={topicContextNode}
                      saveControls={saveControlsNode}
                    />

                    <div className="min-h-0 flex-1 overflow-hidden">
                      <Group
                        key={`center-v-${problemsOpen ? 'prob' : 'noprob'}`}
                        orientation="vertical"
                        className="h-full w-full"
                      >
                        <Panel id="editor-stage-pane" defaultSize={problemsOpen ? '72%' : '100%'} minSize="35%">
                          <div className="relative h-full">
                            {!activeTab ? (
                              <div className="flex h-full flex-col items-center justify-center bg-slate-100/70 p-8 text-center">
                                <Network className="mb-3 h-10 w-10 text-slate-300" aria-hidden="true" />
                                <h2 className="text-sm font-semibold text-slate-800">
                                  {t('app.emptyTitle')}
                                </h2>
                                <p className="mt-1 max-w-md text-xs text-slate-500">
                                  {t('app.emptyBody')}
                                </p>
                                <div className="mt-4 flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setTopicMountContext(null);
                                      setNewTopicOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                                  >
                                    <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    {t('app.newTopic')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setWorkspaceDialogOpen(true)}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                                    {t('app.manageWorkspace')}
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex h-full w-full overflow-hidden">
                                {showOutlinePane && activeTab ? (
                                  <>
                                    <div
                                      className="h-full shrink-0 overflow-hidden"
                                      style={{ width: outlineWidth }}
                                    >
                                      <DocumentOutlinePanel
                                        nodes={outlineNodes}
                                        activeNodeId={activeOutlineId}
                                        density={outlineDensity}
                                        onChangeDensity={setOutlineDensity}
                                        readOnly={!canEdit}
                                        xmlError={showTopicVisual ? null : (activeTab.xmlError ?? null)}
                                        onJumpToXmlError={() => {
                                          void openFileTab(activeTab.path, {
                                            mode: 'source',
                                            jumpLine: activeTab.xmlError?.line ?? 1,
                                          });
                                        }}
                                        onLocateNode={handleLocateOutlineNode}
                                        onEvaluateDrop={handleEvaluateOutlineDrop}
                                        onMoveNode={handleMoveOutlineNode}
                                        onCollapse={() => setOutlineOpen(false)}
                                      />
                                    </div>
                                    <div
                                      role="separator"
                                      aria-orientation="vertical"
                                      aria-label={t('outline.resizeAria')}
                                      title={t('outline.resizeAria')}
                                      className="dita-resize-handle w-1 shrink-0 cursor-col-resize"
                                      onPointerDown={handleOutlineResizeStart}
                                    />
                                  </>
                                ) : null}
                                <div className="min-w-0 flex-1 overflow-hidden">
                                  <Group
                                    key={`editor-${activeTab.path}-${mode}-${showVisualPane ? 'V' : 'noV'}-${showSourcePane ? 'S' : 'noS'}`}
                                    orientation="horizontal"
                                    className="h-full w-full"
                                  >
                                    {showVisualPane ? (
                                      <Panel
                                        id="visual-pane"
                                        defaultSize={showSourcePane ? '52%' : '100%'}
                                        minSize="25%"
                                      >
                                        {showDitavalVisual ? (
                                          <DitavalVisualEditor
                                            filePath={activeTab.path}
                                            xml={activeTab.xml}
                                            readOnly={!canEdit}
                                            onReadOnlyEditAttempt={handleReadOnlyEditAttempt}
                                            onChangeXml={(nextXml) => updateXmlFromVisual(nextXml)}
                                            onOpenSourceMode={() => handleChangeMode('source')}
                                            isActivePreview={activeDitavalPath === activeTab.path}
                                            onSetActivePreview={handleSetActiveDitavalPreview}
                                            profilingCatalog={profilingCatalog}
                                          />
                                        ) : showMapOverview ? (
                                          <MapOverviewPane
                                            mapPath={activeTab.path}
                                            xml={activeTab.xml}
                                            parsedMap={mapBuffers[activeTab.path]?.parsed ?? null}
                                            fileSet={fileSet}
                                            onUpdateRootTitle={updateMapRootTitle}
                                            onActivateRootMap={(p) => void selectRootMap(p)}
                                            onOpenSourceMode={() => handleChangeMode('source')}
                                            onOpenTopic={(p) => void openFileTab(p)}
                                            onCreateAndMount={(mapPath, title) =>
                                              handleOpenCreateAndMount({
                                                mapPath,
                                                parentPath: null,
                                                parentLabel: title,
                                              })
                                            }
                                            canEditKeys={canManageKeys}
                                            onOpenNewKey={(mapPath, title) =>
                                              openNewKey({ mapPath, parentPath: null, parentLabel: title })
                                            }
                                            onInspectNode={(mapPath, elementPath) =>
                                              selectMapNode({ mapPath, elementPath }, true)
                                            }
                                            readOnly={!canEdit}
                                            onReadOnlyEditAttempt={handleReadOnlyEditAttempt}
                                            onUpdateBookmapMetadata={(mapPath, patch) =>
                                              void updateBookmapMetadata(mapPath, patch)
                                            }
                                            onUpdateMapXml={(mapPath, nextXml) =>
                                              mutateMapXml(mapPath, nextXml)
                                            }
                                            topicFiles={workspaceTopics}
                                            topicTitles={topicTitles}
                                            topicTypes={topicTypes}
                                          />
                                        ) : (
                                          <VisualEditor
                                            ref={visualRef}
                                            xml={activeTab.xml}
                                            reloadToken={activeTab.visualReloadToken}
                                            tagDisplayMode={activeTagDisplayMode}
                                            onChangeTagDisplayMode={changeTagDisplayMode}
                                            taskModelSetting={taskModelSetting}
                                            pendingJumpPos={pendingVisualPmPos}
                                            onJumpHandled={clearPendingVisualPmPos}
                                            onXmlChange={updateXmlFromVisual}
                                            onSnapshotChange={handleSnapshotChange}
                                            onDocChange={setVisualDoc}
                                            onAiRequest={handleVisualAiRequest}
                                            onOpenXrefDialog={() => {
                                              setImageEditTarget(null);
                                              setRefDialogMode('xref');
                                            }}
                                            onOpenConrefDialog={openReuseTab}
                                            onMakeBlockReusable={handleMakeBlockReusable}
                                            onExtractBlockToReuse={handleExtractBlockToReuse}
                                            onAnnounce={announce}
                                            filePath={activeTab.path}
                                            onOpenReviewTab={() => {
                                              setInspectorTab('review');
                                              setInspectorOpen(true);
                                            }}
                                            resolveImageSrc={resolveImageSrcForActiveTab}
                                            onEditImage={handleEditImage}
                                            semanticOverlay={documentOverlays[activeTab.path] ?? null}
                                            activeDitaval={activeDitaval}
                                            activeDitavalPath={activeDitavalPath}
                                            ditavalDisplayMode={ditavalDisplayMode}
                                            onJumpToSource={(filePath, line, elementId) =>
                                              void jumpToSemanticLocation(filePath, { line, elementId })
                                            }
                                            onOpenGlossaryEntry={(filePath) => void openFileTab(filePath)}
                                            readOnly={!canEdit}
                                            saveSlot={saveControlsNode}
                                            contextSlot={topicContextNode}
                                            formattingBarSlot={
                                              showTopicVisual && canEdit ? <EditorToolbar
                                                singleLine
                                                snapshot={snapshot}
                                                canUndo={historyFlags.canUndo}
                                                canRedo={historyFlags.canRedo}
                                                canInsertBlock={(tag) =>
                                                  visualRef.current?.canInsertBlock(tag) ?? false
                                                }
                                                canInsertInline={(tag) =>
                                                  visualRef.current?.canInsertInline(tag) ?? false
                                                }
                                                onUndo={() => visualRef.current?.undo()}
                                                onRedo={() => visualRef.current?.redo()}
                                                onOpenInsertMenu={(el) =>
                                                  visualRef.current?.openInsertMenuAtElement(el)
                                                }
                                                onToggleInline={(tag) =>
                                                  visualRef.current?.toggleInline(tag)
                                                }
                                                onOpenXrefDialog={() => {
                                                  setImageEditTarget(null);
                                                  setRefDialogMode('xref');
                                                }}
                                                onOpenImageDialog={openImageInsertDialog}
                                                onOpenKeyrefDialog={() => setKeyrefDialogOpen(true)}
                                                onOpenConrefDialog={openReuseTab}
                                                onTableAction={(action) =>
                                                  visualRef.current?.runTableAction(action)
                                                }
                                              /> : null
                                            }
                                            onReadOnlyEditAttempt={handleReadOnlyEditAttempt}
                                            onUploadImage={handleSmartPasteUploadImage}
                                          />
                                        )}
                                      </Panel>
                                    ) : null}

                                    {showVisualPane && showSourcePane ? (
                                      <Separator
                                        className="dita-resize-handle"
                                        aria-label={t('app.resizeSplit')}
                                      />
                                    ) : null}

                                    {showSourcePane ? (
                                      <Panel
                                        id="source-pane"
                                        defaultSize={showVisualPane ? '48%' : '100%'}
                                        minSize="24%"
                                      >
                                        <SourceEditor
                                          xml={activeTab.xml}
                                          xmlError={activeTab.xmlError}
                                          switchBlockedReason={activeTab.switchBlockedReason}
                                          pendingJumpOffset={pendingSourceOffset}
                                          onJumpHandled={clearPendingSourceOffset}
                                          onChange={updateXmlFromSource}
                                          onCursorOffsetChange={(offset) => {
                                            sourceCursorOffsetRef.current = offset;
                                            // Only mirror the caret while the outline can use it.
                                            if (outlineOpen && !showTopicVisual) {
                                              setOutlineSourceCursorOffset(offset);
                                            }
                                          }}
                                          replacementXml={sourceReplacementXml}
                                          onReplacementApplied={handleSourceReplacementApplied}
                                          onAiFixXmlError={handleAiFixXmlError}
                                          onAnnounce={announce}
                                          keyspace={keyspace}
                                          topicIndices={topicIndices}
                                          profilingCatalog={profilingCatalog}
                                          taskModelSetting={taskModelSetting}
                                          readOnly={!canEdit}
                                        />
                                      </Panel>
                                    ) : null}
                                  </Group>
                                </div>
                              </div>
                            )}
                            {activeTab?.kind === 'topic' && !aiPanelVisible ? (
                              <button
                                type="button"
                                onClick={() => openAiPanel()}
                                aria-label={t('app.openAiFab')}
                                title={t('app.openAiFabTitle')}
                                className="absolute bottom-4 right-4 z-30 inline-flex h-9 w-9 items-center justify-center rounded-full border border-blue-200 bg-white/95 text-blue-600 shadow-lg shadow-blue-900/10 backdrop-blur transition-all hover:-translate-y-0.5 hover:bg-blue-600 hover:text-white"
                              >
                                <Sparkles className="h-4 w-4" aria-hidden="true" />
                                {!aiConfigured ? (
                                  <span
                                    className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white"
                                    aria-hidden="true"
                                  />
                                ) : null}
                              </button>
                            ) : null}
                          </div>
                        </Panel>

                        {problemsOpen ? (
                          <>
                            <Separator
                              className="dita-resize-handle-y"
                              aria-label={t('app.resizeProblems')}
                            />
                            <Panel id="problems-pane" defaultSize="28%" minSize="16%" maxSize="55%">
                              <ProblemsPanel
                                diagnostics={allDiagnostics}
                                onRefresh={() => void refreshDiagnostics()}
                                onJumpToDiagnostic={handleJumpToDiagnostic}
                                onClose={() => setProblemsOpen(false)}
                                onAiFixDiagnostic={(diagnostic) => void handleAiFixDiagnostic(diagnostic)}
                                onClearStrictDiagnostics={clearStrictValidation}
                                onStrictValidate={
                                  rootMapStrictInput
                                    ? () =>
                                        openStrictValidation(
                                          rootMapStrictInput,
                                          t('app.strictLabel', { path: activeRootMapPath ?? activeTabPath ?? '' }),
                                        )
                                    : undefined
                                }
                              />
                            </Panel>
                          </>
                        ) : null}
                      </Group>
                    </div>
                  </div>
                </Panel>

                {showRightInspector ? (
                  <>
                    <Separator className="dita-resize-handle" aria-label={t('app.resizeInspector')} />
                    <Panel id="inspector-pane" defaultSize="24%" minSize="18%" maxSize="38%">
                      <div className="relative h-full">
                        {inspectorTarget === 'map-node' ? (
                          <>
                            <MapNodeInspector
                              selected={selectedMapNode}
                              mapBuffers={mapBuffers}
                              availableFiles={workspaceMountables}
                              activeDitaval={activeDitaval}
                              profilingCatalog={profilingCatalog}
                              onUpdateAttr={updateMapAttr}
                              onUpdateNavtitle={updateMapNavtitle}
                              onUpdateRootTitle={updateMapRootTitle}
                              onOpenTargetFile={(path) => void openFileTab(path)}
                              onJumpToSource={(mapPath, line) => void jumpToMapNodeSource(mapPath, line)}
                              onDeleteNode={deleteMapTreeNode}
                              keyspace={keyspace}
                              canEditKeys={canManageKeys}
                              onUpsertKeyText={(mapPath, elementPath, source, value) =>
                                upsertMapNodeKeyText(mapPath, elementPath, source, value)
                              }
                              onOpenNewKey={(parent) => openNewKey(parent)}
                              onOpenKeysView={openKeysView}
                            />
                            <button
                              type="button"
                              onClick={() => setInspectorOpen(false)}
                              aria-label={t('app.collapseInspector')}
                              title={t('app.collapseInspector')}
                              className="absolute right-1.5 top-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 transition-colors hover:bg-white hover:text-slate-700"
                            >
                              <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </>
                        ) : (
                          <TopicInspector
                            onCollapse={() => setInspectorOpen(false)}
                            tab={inspectorTab}
                            onTabChange={handleInspectorTabChange}
                            attributes={{
                              snapshot,
                              docMetadata: docMeta,
                              semanticOverlay: activeTab
                                ? (documentOverlays[activeTab.path] ?? null)
                                : null,
                              activeDitaval,
                              profilingCatalog,
                              onJumpToSource: (filePath, line, elementId) =>
                                void jumpToSemanticLocation(filePath, { line, elementId }),
                              onOpenConrefDialog: openReuseTab,
                              onMakeReusable: handleMakeBlockReusable,
                              onExtractToReuse: handleExtractBlockToReuse,
                              onUpdateAttr: (pos, name, val) =>
                                visualRef.current?.updateAttr(pos, name, val),
                              onSelectBreadcrumb: (pos) => visualRef.current?.selectNode(pos, true),
                              onMoveNode: (pos, dir) => visualRef.current?.moveNode(pos, dir),
                              onDeleteNode: (pos) => visualRef.current?.deleteNode(pos),
                              readOnly: !canEdit,
                              onEditImage: handleEditImage,
                              keyspace,
                              canEditKeys: canManageKeys && Boolean(activeRootMapPath),
                              onOpenNewKey: (options) => {
                                if (!activeRootMapPath) return;
                                openNewKey({
                                  mapPath: activeRootMapPath,
                                  parentPath: null,
                                  parentLabel: keyspace?.rootMapPath ?? t('keyspace.title'),
                                  initialKeyName: options?.initialKeyName,
                                  initialKind: options?.initialKind,
                                  onCreated: options?.onCreated,
                                });
                              },
                              onUpdateKeyValue: (def, nextValue) => updateMapKeyValue(def, nextValue),
                              onInspectKeyDef: (def) => {
                                selectMapNode(
                                  { mapPath: def.sourceMapPath, elementPath: def.elementPath },
                                  true,
                                );
                                setInspectorOpen(true);
                              },
                              onShowIdWhereUsed: (id) => {
                                if (!activeTab) return;
                                const rootTopicId =
                                  topicIndices.find((e) => e.filePath === activeTab.path)?.rootTopicId ??
                                  id;
                                void openElementWhereUsed({
                                  filePath: activeTab.path,
                                  topicId: rootTopicId,
                                  elementId: id,
                                });
                              },
                              onSafeRenameId: canWriteWorkspace
                                ? (id) => openIdSafeRename(id)
                                : undefined,
                            }}
                            reuse={{
                              activeDocPath: activeTab?.path ?? null,
                              selectedElementTag: snapshot?.activeItem?.tagName ?? null,
                              selectedTopicId: snapshot?.breadcrumbs[0]?.id ?? undefined,
                              selectedElementId: snapshot?.activeItem?.id ?? undefined,
                              keyspace,
                              topicIndices,
                              onResolvePreview: resolveConrefPreview,
                              onConfirm: handleConfirmConref,
                              onConfirmed: () => setInspectorTab('attributes'),
                              onCreateSnippet: handleOpenCreateSnippet,
                              onShowElementWhereUsed: (target) => openElementWhereUsed(target),
                              onDropAtPoint: (clientX, clientY, payload) =>
                                visualRef.current?.insertReuseAtPoint(clientX, clientY, payload) ??
                                false,
                            }}
                            ai={
                              activeTab ? (
                                <AiAssistantPanel
                                  filePath={activeTab.path}
                                  xml={activeTab.xml}
                                  target={aiTarget}
                                  resolveTarget={computeAiTarget}
                                  projectPath={activeTab.path}
                                  rootMapPath={activeRootMapPath ?? undefined}
                                  ditavalPath={activeDitavalPath ?? undefined}
                                  diagnostics={allDiagnostics}
                                  canApply={aiApplyMode !== 'preview-only'}
                                  readOnly={aiApplyMode === 'preview-only'}
                                  applyMode={aiApplyMode}
                                  workspaceMode={workspaceMode}
                                  onOpenCheckin={openCheckin}
                                  onRevalidateStrict={handleRevalidateStrictForPatch}
                                  onRetrySave={() => void handleRetryAiSaveDraft()}
                                  onApplyProposal={(patchedXml) => void handleApplyAiProposal(patchedXml)}
                                  onRequestApply={() => setAiDiffOpen(true)}
                                  onPreviewDiff={() => setAiDiffOpen(true)}
                                  onOpenSettings={openLlmSettings}
                                />
                              ) : null
                            }
                            reviewBadgeCount={reviewBadgeCount}
                            review={
                              activeTab ? (
                                <ReviewSidebarTab
                                  filePath={activeTab.path}
                                  xml={activeTab.xml}
                                  canManageReview={canWriteWorkspace}
                                  canEdit={canEdit}
                                  readOnly={!canEdit}
                                  isAdmin={currentUser?.role === 'admin'}
                                  needsCheckoutToApply={aiApplyMode === 'checkout-and-apply'}
                                  members={reviewMembers}
                                  currentUserId={currentUser?.id ?? null}
                                  applyLockedByName={reviewLockHolderName}
                                  applySuggestionBusyThreadId={applySuggestionThreadId}
                                  onLocate={handleReviewLocate}
                                  onApplyXml={applyReviewXml}
                                  onApplySuggestion={(thread) => void handleApplyReviewSuggestion(thread)}
                                  onAiRewrite={handleReviewAiRewrite}
                                  onCommentCurrentBlock={handleCommentCurrentBlock}
                                  onAcceptAll={handleAcceptAllTracked}
                                  onRejectAll={handleRejectAllTracked}
                                  onWriteXmlComment={handleWriteXmlComment}
                                />
                              ) : (
                                <p className="p-4 text-xs text-slate-500">{t('review.comment.empty')}</p>
                              )
                            }
                          />
                        )}
                      </div>
                    </Panel>
                  </>
                ) : null}
              </Group>
            </main>

            <BreadcrumbBar
              breadcrumbs={showTopicVisual ? (snapshot?.breadcrumbs ?? []) : []}
              activePos={showTopicVisual ? (snapshot?.activeItem?.pos ?? null) : null}
              onSelectCrumb={handleSelectBreadcrumb}
              diffStats={diffStats}
              mode={mode}
              activePath={activeTab?.path ?? activeRootMapPath}
              diagnosticsCount={allDiagnostics.length}
              onToggleProblems={() => setProblemsOpen(!problemsOpen)}
              guideChip={
                showGuideChip && activeTab ? (
                  <TopicGuideChip
                    docType={activeTab.docType}
                    expanded={guideExpanded}
                    onToggle={toggleGuideExpanded}
                    structureIssueCount={activeStructureIssueCount}
                    onOpenProblems={() => setProblemsOpen(true)}
                  />
                ) : null
              }
              topicModelSlot={
                // Placed right of the topic-type chip: "which kind of topic" and "which content
                // model it follows" answer the same question, and one shared home covers visual,
                // split and source modes alike (the source toolbar no longer repeats it).
                showTaskModelSwitch && activeTab ? (
                  <TaskModelSwitch
                    setting={taskModelSetting}
                    resolved={resolvedTaskModel}
                    onChange={setTaskModelSetting}
                  />
                ) : null
              }
              guidePanel={
                showGuideChip && activeTab && guideExpanded ? (
                  <TopicAuthoringGuide docType={activeTab.docType} />
                ) : null
              }
            />
          </div>
        </Panel>
      </Group>
      </div>

      {/* Native Modal Dialogs */}
      <NewTopicDialog
        open={newTopicOpen}
        mountContext={topicMountContext?.mount ?? null}
        directories={workspaceDirectories}
        onClose={() => {
          setNewTopicOpen(false);
          setTopicMountContext(null);
        }}
        onCreate={handleCreateTopicConfirm}
        {...(canIngestDocument ? { onImportFromDocument: () => handleOpenIngest(null) } : {})}
      />

      <NewMapDialog
        open={newMapOpen}
        onClose={() => setNewMapOpen(false)}
        onCreate={(opts) => void createNewMapFile(opts)}
      />

      <NewDitavalDialog
        open={newDitavalOpen}
        onClose={() => setNewDitavalOpen(false)}
        onCreate={(opts) => void createNewDitavalFile(opts)}
      />

      <CreateReusableSnippetDialog
        open={reuseDialog !== null}
        mode={reuseDialog?.mode ?? 'create'}
        source={reuseDialog?.source ?? null}
        activeDocPath={activeTabPath}
        topicFiles={reuseDialog?.mode === 'extract'
          ? reuseTopicFiles.filter((file) => file.path !== activeTabPath)
          : reuseTopicFiles}
        existingIdsByFile={reuseExistingIdsByFile}
        canInsertInActiveDoc={canEdit && Boolean(activeTab) && !isActiveMapTab}
        readOnly={!canEdit}
        activeRootMapPath={activeRootMapPath}
        canManageKeys={canManageKeys}
        onClose={() => setReuseDialog(null)}
        onSubmit={handleSubmitReuseSnippet}
      />

      <WorkspaceDialog
        open={workspaceDialogOpen}
        workspaceMode={workspaceMode}
        rootDir={workspaceRootDir}
        defaultRootDir={workspaceDefaultRootDir}
        importsRootDir={workspaceImportsRootDir}
        recentWorkspaces={recentWorkspaces}
        loadingWorkspaces={loadingWorkspaces}
        onClose={() => setWorkspaceDialogOpen(false)}
        onOpenLocalDir={openLocalWorkspace}
        onCreateWorkspace={createBlankWorkspace}
        onForgetWorkspace={forgetRecentWorkspace}
        onRefreshWorkspaces={refreshRecentWorkspaces}
        onImportFolder={importFolderWorkspace}
        onRestoreOfflineDemo={restoreOfflineDemo}
      />

      {mountExistingTarget ? (
        <MountExistingDialog
          open={Boolean(mountExistingTarget)}
          mapPath={mountExistingTarget.mapPath}
          parentLabel={mountExistingTarget.parentLabel}
          availableFiles={workspaceMountables}
          topicTitles={topicTitles}
          mountedFiles={mountedFiles}
          {...(mountExistingMapKind ? { mapKind: mountExistingMapKind } : {})}
          {...(mountExistingTarget.parentPath === null &&
          mountExistingMapKind === 'bookmap' &&
          mapBuffers[mountExistingTarget.mapPath]?.parsed
            ? { parentTag: mapBuffers[mountExistingTarget.mapPath]?.parsed?.rootTag ?? 'bookmap' }
            : {})}
          {...(mountExistingBookInfo ? { targetContainers: mountExistingBookInfo.containers } : {})}
          {...(mountExistingBookInfo
            ? { allowRootAppendix: mountExistingBookInfo.rootTags.includes('appendix') }
            : {})}
          onClose={() => setMountExistingTarget(null)}
          onConfirm={(opts) => {
            mountExistingFileInMap({
              mapPath: mountExistingTarget.mapPath,
              parentPath: mountExistingTarget.parentPath,
              targetFilePath: opts.targetFilePath,
              tagName: opts.tagName,
              navtitle: opts.navtitle,
            });
            setMountExistingTarget(null);
          }}
          onConfirmBatch={(items, placement) => {
            mountExistingFilesInMap({
              mapPath: mountExistingTarget.mapPath,
              parentPath:
                placement && placement.targetParentPath !== undefined
                  ? placement.targetParentPath
                  : mountExistingTarget.parentPath,
              items,
              ...(placement && placement.wrapInNewChapterTitle !== undefined
                ? { wrapInNewChapterTitle: placement.wrapInNewChapterTitle }
                : {}),
              ...(placement && placement.rootMountTag ? { rootMountTag: placement.rootMountTag } : {}),
            });
            setMountExistingTarget(null);
          }}
        />
      ) : null}

      <XrefImageDialog
        mode={refDialogMode}
        activeDocPath={activeTab?.path ?? null}
        workspaceMode={workspaceMode}
        workspaceTopics={workspaceTopics}
        workspaceImages={workspaceImages}
        topicTitles={topicTitles}
        keyspace={keyspace}
        onUploadImage={uploadWorkspaceImage}
        resolvePreviewUrl={resolveImageSrcForActiveTab}
        initialImage={imageEditTarget?.value ?? null}
        onClose={() => {
          setRefDialogMode(null);
          setImageEditTarget(null);
        }}
        onConfirmXref={handleConfirmXref}
        onConfirmImage={handleConfirmImage}
      />

      <InsertKeyrefDialog
        open={keyrefDialogOpen}
        keyspace={keyspace}
        rootMapPath={activeRootMapPath}
        canEditKeys={canManageKeys && Boolean(activeRootMapPath)}
        onRequestCreateKey={({ initialKeyName, onCreated }) => {
          if (!activeRootMapPath) return;
          openNewKey({
            mapPath: activeRootMapPath,
            parentPath: null,
            parentLabel: keyspace?.rootMapPath ?? t('keyspace.title'),
            initialKeyName,
            onCreated,
          });
        }}
        onClose={() => setKeyrefDialogOpen(false)}
        onConfirm={handleConfirmKeyref}
      />

      <NewKeyDialog
        open={Boolean(newKeyRequest)}
        context={newKeyRequest ?? { mapPath: '', parentPath: null }}
        availableMaps={Object.keys(mapBuffers)}
        availableFiles={availableKeyFiles}
        topicTitles={topicTitles}
        keyspace={keyspace}
        {...(newKeyTargetMapKind ? { targetMapKind: newKeyTargetMapKind } : {})}
        onClose={() => setNewKeyRequest(null)}
        onCreate={(options) => createMapKey(options)}
        onCreated={(qualifiedKey) => newKeyRequest?.onCreated?.(qualifiedKey)}
      />

      <DiffDialog
        open={diffDialogOpen}
        diff={gitDiff}
        loading={gitDiffLoading}
        onClose={closeGitDiff}
      />

      <CheckinDialog
        open={checkinOpen}
        candidates={checkinCandidates}
        issuesByPath={checkinIssuesByPath}
        reviewByPath={checkinReviewByPath}
        onClose={() => setCheckinOpen(false)}
        onStrictValidate={handleCheckinStrictValidate}
        assignedPaths={assignedPaths}
        onJumpToIssue={(issue) => {
          setCheckinOpen(false);
          void openFileTab(issue.filePath, { mode: 'source', jumpLine: issue.line });
        }}
        onAiFixIssue={(issue) => {
          void handleAiFixDiagnostic({
            id: `${issue.filePath}:${issue.line}:${issue.column}:${issue.source}`,
            filePath: issue.filePath,
            line: issue.line,
            column: issue.column,
            severity: issue.severity,
            source: issue.source,
            message: issue.message,
          });
        }}
        onConfirm={async (paths, message, options) => {
          const result = await checkinFiles(paths, message, options);
          if (result) await loadGitHistory(activeTabPath);
          if (result && options?.acceptTrackedChanges) {
            // The committed baseline now carries the accepted text, so every open tab for those
            // paths drops its stale tracked-change overlay and re-reads the new bytes.
            const openPaths = paths.filter((path) =>
              useEditorStore.getState().openTabs.some((tab) => tab.path === path),
            );
            if (openPaths.length > 0) {
              await useEditorStore.getState().reloadFilesFromDisk(openPaths);
            }
          }
          return result !== null;
        }}
      />

      <MergeDialog
        open={mergeDialogOpen}
        onClose={() => setMergeDialogOpen(false)}
      />

      <PublishDialog
        open={publishOpen}
        rootMaps={workspaceMaps}
        ditavals={workspaceDitavals}
        activeRootMapPath={activeRootMapPath}
        activeDitavalPath={activeDitavalPath}
        role={currentUser?.role ?? null}
        onClose={() => setPublishOpen(false)}
        onOpenPluginGuide={desktop ? openPluginGuide : undefined}
      />

      <StrictValidationDialog
        open={strictOpen}
        input={strictInput}
        targetLabel={strictLabel}
        onClose={() => {
          setStrictOpen(false);
          // Closing the dialog must not lose the findings: reveal them in the Problems panel.
          if ((usePublishStore.getState().strictResult?.diagnostics.length ?? 0) > 0) {
            setProblemsOpen(true);
          }
        }}
        onViewInProblems={() => {
          setStrictOpen(false);
          setProblemsOpen(true);
        }}
        onJumpToFile={handleJumpFromStrictValidation}
        onAiFixDiagnostic={(diagnostic) => void handleAiFixStrictDiagnostic(diagnostic)}
        aiApplied={strictAiApplied}
        onOpenPluginGuide={desktop ? openPluginGuide : undefined}
      />

      {desktop ? <DesktopSettingsDialog onOpenParserSettings={openParserSettings} /> : null}

      {canIngestDocument ? (
        <DocumentIngestDialog
          open={ingestOpen}
          origin="editor"
          manualId={manualId}
          {...(branch ? { branch } : {})}
          mountContext={ingestMount}
          defaultTargetMode="multi_topic"
          onClose={() => {
            setIngestOpen(false);
            setIngestMount(null);
          }}
          onOpenSettings={() => {
            setIngestOpen(false);
            openParserSettings();
          }}
          onTopicsMaterialized={(result) => void handleIngestMaterialized(result)}
          onOpenTopic={(filePath) => void openFileTab(filePath)}
        />
      ) : null}

      <AiDiffDialog
        open={aiDiffOpen}
        proposal={aiPreviewProposal ?? aiProposal}
        canApply={aiApplyMode !== 'preview-only'}
        readOnly={aiApplyMode === 'preview-only'}
        applyMode={aiApplyMode}
        workspaceMode={workspaceMode}
        applying={aiApplyOutcome?.status === 'applying'}
        onClose={() => {
          setAiDiffOpen(false);
          // Drop the historical patch so the next open shows the live proposal again.
          setAiPreviewProposal(null);
        }}
        onApply={(patchedXml) => void handleApplyAiProposal(patchedXml)}
      />

      <DelegateTopicDialog
        open={delegateTarget !== null}
        mode="create"
        topicPath={delegateTarget?.path ?? ''}
        topicTitle={delegateTarget?.title ?? null}
        branch={branch}
        candidates={assignableUsers}
        busy={assignmentBusy}
        error={assignmentError}
        onClose={() => setDelegateTarget(null)}
        onSubmit={({ assigneeId, note, dueDate }) => {
          if (!delegateTarget) return;
          void delegate({ topicPath: delegateTarget.path, assigneeId, note, dueDate });
          setDelegateTarget(null);
        }}
      />

      <WhereUsedDrawer
        open={whereUsedView.open}
        targetLabel={whereUsedView.label}
        target={whereUsedView.target}
        result={whereUsedView.result}
        loading={whereUsedView.loading}
        error={whereUsedView.error}
        canRename={canWriteWorkspace}
        onClose={() => setWhereUsedView((prev) => ({ ...prev, open: false }))}
        onJump={(edge) => void jumpToSemanticLocation(edge.sourceFilePath, { line: edge.line })}
        onSafeRename={(target) => handleSafeRenameFromWhereUsed(target)}
      />

      <SafeRefactorDialog
        open={safeRefactor !== null}
        mode={safeRefactor?.mode ?? 'refactor'}
        {...(safeRefactor && safeRefactor.mode === 'refactor'
          ? {
              kind: safeRefactor.kind,
              value: safeRefactor.value,
            }
          : {})}
        preview={safeRefactor && safeRefactor.mode === 'refactor' ? safeRefactor.preview : null}
        replacePreview={
          safeRefactor && safeRefactor.mode === 'batch-replace' ? safeRefactor.preview : null
        }
        previewing={safeRefactor?.previewing ?? false}
        previewError={safeRefactor?.previewError ?? null}
        applying={safeRefactor?.applying ?? false}
        applyError={safeRefactor?.applyError ?? null}
        canWrite={canWriteWorkspace}
        dirtyTabs={safeRefactorDirtyTabs}
        savingDirtyTabs={savingDirtyTabs}
        onSaveDirtyTabs={() => void handleSaveDirtyTabsForRefactor()}
        onChangeValue={(value) =>
          setSafeRefactor((prev) =>
            prev && prev.mode === 'refactor'
              ? {
                  ...prev,
                  value,
                  request: withRefactorValue(prev.request, value),
                  // The diff on screen belongs to the previous value.
                  preview: null,
                  previewError: null,
                  previewing: false,
                }
              : prev,
          )
        }
        onRefreshPreview={() => {
          if (safeRefactor?.mode === 'refactor') void runRefactorPreview(safeRefactor.request);
          else if (safeRefactor?.mode === 'batch-replace')
            void handlePreviewReplace(safeRefactor.query, safeRefactor.replacement);
        }}
        onApplyRefactor={() => void handleApplyRefactor()}
        onApplyReplace={(files, options) => void handleApplyReplace(files, options)}
        onClose={() => setSafeRefactor(null)}
        onJumpToFile={(filePath) => void openFileTab(filePath)}
      />

      <DeleteImpactDialog
        open={deleteImpact !== null}
        targetLabel={deleteImpact?.label ?? ''}
        references={deleteImpact?.references ?? []}
        totalCount={deleteImpact?.total ?? 0}
        loading={deleteImpact?.loading ?? false}
        error={deleteImpact?.error ?? null}
        deleting={deleteBusy}
        onConfirm={() => void confirmDeleteImpact()}
        onCancel={() => setDeleteImpact(null)}
        onViewAll={() => {
          if (!deleteImpact) return;
          const target: WhereUsedTarget =
            deleteImpact.action === 'delete-file'
              ? { kind: 'file', filePath: deleteImpact.filePath }
              : deleteImpact.keyDef
                ? {
                    kind: 'key',
                    key: deleteImpact.keyDef.key,
                    ...(deleteImpact.keyDef.keyscope
                      ? { keyscope: deleteImpact.keyDef.keyscope }
                      : {}),
                  }
                : { kind: 'file', filePath: deleteImpact.filePath };
          setDeleteImpact(null);
          void loadWhereUsed(target, deleteImpact.label);
        }}
        onJumpToReference={(edge) =>
          void jumpToSemanticLocation(edge.sourceFilePath, { line: edge.line })
        }
      />

      <UnsavedChangesDialog
        open={leaveOpen}
        dirtyCount={dirtyPaths.length}
        saving={leaving}
        error={leaveError}
        onSaveAndLeave={handleSaveAndLeave}
        onSaveWithCheckout={workspaceMode === 'api' ? handleSaveWithCheckoutAndLeave : undefined}
        onDiscardAndLeave={() => void handleDiscardAndLeave()}
        onCancel={() => {
          pendingLeaveTargetRef.current = null;
          setLeaveError(null);
          setLeaveOpen(false);
        }}
      />
    </div>
  );
}
