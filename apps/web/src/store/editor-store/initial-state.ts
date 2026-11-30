import { initialFileSet, initialMemoryDemo, memorySemanticIndex } from './internals.js';
import type { EditorStateValues } from './types.js';
import type { OutlineDensity } from '../../editor/outline/outline-model.js';
import {
  TAG_DISPLAY_MODE_STORAGE_KEYS,
  readTagDisplayMode,
} from '../../editor/visual/tag-display-mode.js';

const OUTLINE_OPEN_STORAGE_KEY = 'ditaeditor.outlineOpen';
const OUTLINE_DENSITY_STORAGE_KEY = 'ditaeditor.outlineDensity';

/** localStorage is unavailable in tests/private modes — never let hydration break the boot. */
function readOutlineOpen(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(OUTLINE_OPEN_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function readOutlineDensity(): OutlineDensity {
  try {
    if (typeof localStorage === 'undefined') return 'structure';
    const raw = localStorage.getItem(OUTLINE_DENSITY_STORAGE_KEY);
    return raw === 'all' || raw === 'structure' ? raw : 'structure';
  } catch {
    return 'structure';
  }
}

/** Fresh workbench state for the offline demo workspace. */
export function createInitialEditorState(): EditorStateValues {
  return {
    workspaceMode: 'memory',
    workspaceRootDir: initialMemoryDemo.snapshot.rootDir,
    workspaceDefaultRootDir: initialMemoryDemo.snapshot.rootDir,
    workspaceName: initialMemoryDemo.snapshot.name,
    workspaceImportsRootDir: '',
    recentWorkspaces: [],
    loadingWorkspaces: false,
    fileTree: initialMemoryDemo.snapshot.files,
    fileSet: initialFileSet,
    workspaceMaps: initialMemoryDemo.snapshot.maps,
    workspaceDitavals: initialMemoryDemo.snapshot.ditavals,
    topicTitles: initialMemoryDemo.snapshot.topicTitles,
    topicTypes: initialMemoryDemo.snapshot.topicTypes ?? {},
    activeRootMapPath: initialMemoryDemo.snapshot.maps[0]?.path ?? null,
    activeDitavalPath: null,
    activeDitaval: null,
    ditavalDisplayMode: 'dim-excluded',
    keyspace: initialMemoryDemo.snapshot.maps[0]?.path
      ? memorySemanticIndex.getKeyspace(initialMemoryDemo.snapshot.maps[0]!.path)
      : null,
    topicIndices: memorySemanticIndex.getAllTopicIndices(),
    profilingCatalog: memorySemanticIndex.getProfilingCatalog(),
    documentOverlays: {},
    memoryFiles: { ...initialMemoryDemo.files },
    memoryAssets: { ...initialMemoryDemo.assets },
    mapBuffers: {},
    loadingMapTreePath: null,
    diagnostics: [],
    loadingWorkspace: false,
    workspaceReady: true,
    savingPaths: [],

    openTabs: [],
    activeTabPath: null,

    leftSidebarOpen: true,
    leftSidebarTab: 'map',
    mapPanelView: 'tree',
    inspectorOpen: true,
    inspectorTarget: 'topic',
    selectedMapNode: null,
    problemsOpen: false,
    outlineOpen: readOutlineOpen(),
    outlineDensity: readOutlineDensity(),
    tagDisplayMode: readTagDisplayMode(TAG_DISPLAY_MODE_STORAGE_KEYS.edit, 'tags'),
    readOnlyTagDisplayMode: readTagDisplayMode(TAG_DISPLAY_MODE_STORAGE_KEYS.readOnly, 'none'),
    editTagDisplayMode: readTagDisplayMode(TAG_DISPLAY_MODE_STORAGE_KEYS.edit, 'tags'),
    taskModelSetting: 'auto',
    statusMessage: '',
    alert: null,
    contentConflict: null,
    lastSaveFailures: [],
    pendingSourceOffset: null,
    pendingVisualPmPos: null,
  };
}
