/**
 * Phase 23 — typed client for workspace search, Where-Used, safe refactor and batch replace.
 *
 * Every route below is read-only except `replace-apply` / `refactor/apply`; the caller's role is
 * enforced server-side. The same module also exports **memory-mode** helpers built on
 * `@dita/core`'s `DitaSemanticIndex` so the offline demo (`workspaceMode === 'memory'`) exercises
 * exactly the same search/refactor semantics without any HTTP round-trip.
 */
import {
  DitaSemanticIndex,
  planElementIdRenameRefactor,
  planFileRenameRefactor,
  planKeyRenameRefactor,
  planWorkspaceReplace,
  searchWorkspace,
  type RefactorEditItem,
  type RefactorPlan,
  type RefactorRequest,
  type WhereUsedQueryOptions,
  type WhereUsedResult,
  type WhereUsedTarget,
  type WorkspaceHealthReport,
  type WorkspaceHealthTargetSummary,
  type WorkspaceReplacePlan,
  type WorkspaceSearchFileGroup,
  type WorkspaceSearchMatch,
  type WorkspaceSearchQuery,
  type WorkspaceSearchResult,
} from '@dita/core';
import { requestJson } from './workspace-api.js';

export type {
  ReferenceEdge,
  ReferenceKind,
  WorkspaceHealthReport,
  WorkspaceHealthTargetSummary,
  WorkspaceSearchFileGroup,
  WorkspaceSearchMatch,
  WorkspaceSearchMode,
  WorkspaceSearchQuery,
  WorkspaceSearchResult,
  WorkspaceSearchScope,
  WhereUsedResult,
  WhereUsedTarget,
} from '@dita/core';

/** Lock posture of one affected file, as the API reports it for the caller. */
export type LockStatus = 'owned' | 'unlocked' | 'locked-by-other';

export interface LockConflict {
  filePath: string;
  userId: string;
  userName: string;
}

export interface LockOwner {
  userId: string;
  userName: string;
}

/** One file of a safe-refactor preview (`POST /api/refactor/preview`). */
export interface RefactorAffectedFile {
  filePath: string;
  newFilePath?: string;
  role: 'primary' | 'reference' | 'keydef';
  isBinary: boolean;
  beforeXml: string;
  afterXml: string;
  edits: RefactorEditItem[];
  editCount: number;
  baseHash: string;
  wellFormed: boolean;
  xmlError?: { line: number; column: number; offset: number; message: string };
  lockStatus: LockStatus;
  lockedBy?: LockOwner;
}

export interface RefactorPreviewResult {
  kind: RefactorRequest['kind'];
  canApply: boolean;
  blockingErrors: string[];
  warnings: string[];
  notes: string[];
  preservedIndirectCount: number;
  lockConflicts: LockConflict[];
  affectedFiles: RefactorAffectedFile[];
}

export interface RefactorApplyResult {
  kind: RefactorRequest['kind'];
  appliedPaths: string[];
  autoLockedPaths: string[];
  renamed?: { fromPath: string; toPath: string; isBinary: boolean };
  updatedHashes: Record<string, string>;
  preservedIndirectCount: number;
  warnings: string[];
}

export interface ReplacePreviewFile {
  filePath: string;
  beforeXml: string;
  afterXml: string;
  matchCount: number;
  replacedMatchIds: string[];
  baseHash: string;
  wellFormed: boolean;
  xmlError?: { line: number; column: number; offset: number; message: string };
  lockStatus: LockStatus;
  lockedBy?: LockOwner;
}

export interface ReplacePreviewResponse {
  mode: WorkspaceSearchQuery['mode'];
  replacement: string;
  totalReplacements: number;
  wellFormed: boolean;
  canApply: boolean;
  warnings: string[];
  files: ReplacePreviewFile[];
  lockConflicts: LockConflict[];
}

export interface ReplaceApplyFileInput {
  filePath: string;
  afterXml: string;
  expectedHash?: string;
}

export interface ReplaceApplyResult {
  appliedPaths: string[];
  autoLockedPaths: string[];
  skippedLockedByOthers: string[];
  lockConflicts: LockConflict[];
  contentHashes: Record<string, string>;
}

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

function postJson<T>(path: string, body: unknown): Promise<T> {
  return requestJson<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** `POST /api/search/query` — read-only across the caller's `User Overlay`. */
export function queryWorkspaceSearch(query: WorkspaceSearchQuery): Promise<WorkspaceSearchResult> {
  return postJson<WorkspaceSearchResult>('/api/search/query', { query });
}

/** `POST /api/search/replace-preview` — never writes; returns per-file before/after XML. */
export function previewWorkspaceReplace(
  query: WorkspaceSearchQuery,
  replacement: string,
  selectedMatchIds?: string[],
): Promise<ReplacePreviewResponse> {
  return postJson<ReplacePreviewResponse>('/api/search/replace-preview', {
    query,
    replacement,
    ...(selectedMatchIds ? { selectedMatchIds } : {}),
  });
}

/** `POST /api/search/replace-apply` — atomically writes drafts + auto-locks. */
export function applyWorkspaceReplace(input: {
  files: ReplaceApplyFileInput[];
  skipLockedByOthers?: boolean;
  rootMapPath?: string | null;
}): Promise<ReplaceApplyResult> {
  return postJson<ReplaceApplyResult>('/api/search/replace-apply', input);
}

/** `GET /api/semantics/where-used` — file / element / key / asset references. */
export function fetchWhereUsed(
  target: WhereUsedTarget,
  options: { rootMapPath?: string | null; includeIndirect?: boolean } = {},
): Promise<WhereUsedResult> {
  const params = new URLSearchParams({ kind: target.kind });
  if (target.kind === 'key') {
    params.set('key', target.key);
    if (target.keyscope) params.set('keyscope', target.keyscope);
  } else if (target.kind === 'element') {
    params.set('filePath', target.filePath);
    params.set('topicId', target.topicId);
    if (target.elementId) params.set('elementId', target.elementId);
  } else {
    params.set('filePath', target.filePath);
  }
  if (options.rootMapPath) params.set('rootMap', options.rootMapPath);
  if (options.includeIndirect !== undefined) {
    params.set('includeIndirect', String(options.includeIndirect));
  }
  return requestJson<WhereUsedResult>(`/api/semantics/where-used?${params.toString()}`);
}

/** `GET /api/semantics/health` — orphan / unmounted topics, unused images, most reused targets. */
export function fetchWorkspaceHealth(rootMapPath?: string | null): Promise<WorkspaceHealthReport> {
  const qs = rootMapPath ? `?rootMap=${encodeURIComponent(rootMapPath)}` : '';
  return requestJson<WorkspaceHealthReport>(`/api/semantics/health${qs}`);
}

/** `POST /api/refactor/preview` — read-only plan with per-file before/after XML and locks. */
export function previewRefactor(request: RefactorRequest): Promise<RefactorPreviewResult> {
  return postJson<RefactorPreviewResult>('/api/refactor/preview', request);
}

/** `POST /api/refactor/apply` — all-or-nothing draft write with optimistic hashes. */
export function applyRefactor(
  request: RefactorRequest & { expectedHashes?: Record<string, string> },
): Promise<RefactorApplyResult> {
  return postJson<RefactorApplyResult>('/api/refactor/apply', request);
}

// ---------------------------------------------------------------------------
// Error helpers
// ---------------------------------------------------------------------------

/**
 * Pull `lockConflicts` out of a structured API error (400/403/409/422) so the dialogs can show the
 * exact blockers instead of a generic message. Returns an empty array for any other failure.
 */
export function lockConflictsOf(error: unknown): LockConflict[] {
  if (!error || typeof error !== 'object') return [];
  const details = (error as { details?: unknown }).details;
  if (!details || typeof details !== 'object') return [];
  const conflicts = (details as { lockConflicts?: unknown }).lockConflicts;
  if (!Array.isArray(conflicts)) return [];
  return conflicts.filter(
    (entry): entry is LockConflict =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      typeof (entry as LockConflict).filePath === 'string' &&
      typeof (entry as LockConflict).userId === 'string',
  );
}

/** Human-readable message for any thrown API/search error, without leaking `[object Object]`. */
export function searchRefactorErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}

// ---------------------------------------------------------------------------
// Memory mode (offline demo / static site)
// ---------------------------------------------------------------------------

const ASSET_PATTERN = /\.(?:png|jpe?g|gif|svg|webp|bmp|pdf)$/i;

/** Build a throwaway semantic index over the in-memory demo files. */
export function createMemoryWorkspaceIndex(files: Record<string, string>): DitaSemanticIndex {
  const index = new DitaSemanticIndex();
  index.loadFiles(files);
  return index;
}

function memoryAssetPaths(index: DitaSemanticIndex): Set<string> {
  return new Set(index.getFilePaths().filter((filePath) => ASSET_PATTERN.test(filePath)));
}

export function runMemorySearch(
  index: DitaSemanticIndex,
  query: WorkspaceSearchQuery,
): WorkspaceSearchResult {
  return searchWorkspace(index, query);
}

export function runMemoryReplacePreview(
  index: DitaSemanticIndex,
  query: WorkspaceSearchQuery,
  replacement: string,
  selectedMatchIds?: string[],
): ReplacePreviewResponse {
  const plan: WorkspaceReplacePlan = planWorkspaceReplace(
    index,
    query,
    replacement,
    selectedMatchIds,
  );
  const files: ReplacePreviewFile[] = plan.files.map((file) => ({
    filePath: file.filePath,
    beforeXml: file.beforeXml,
    afterXml: file.afterXml,
    matchCount: file.matchCount,
    replacedMatchIds: file.replacedMatchIds,
    baseHash: '',
    wellFormed: file.wellFormed,
    ...(file.xmlError ? { xmlError: file.xmlError } : {}),
    lockStatus: 'unlocked' as const,
  }));
  return {
    mode: plan.mode,
    replacement: plan.replacement,
    totalReplacements: plan.totalReplacements,
    wellFormed: plan.wellFormed,
    canApply: plan.wellFormed && files.length > 0,
    warnings: plan.warnings,
    files,
    lockConflicts: [],
  };
}

export function runMemoryWhereUsed(
  index: DitaSemanticIndex,
  target: WhereUsedTarget,
  rootMapPath: string | null,
  options: WhereUsedQueryOptions = {},
): WhereUsedResult {
  return index.queryWhereUsed(target, rootMapPath, options);
}

export function runMemoryHealth(
  index: DitaSemanticIndex,
  rootMapPath: string | null,
  /**
   * Extra asset paths that live in the draft overlay rather than the XML index (e.g. freshly
   * uploaded images tracked by `memoryAssets`), so offline mode reports unused binaries too.
   */
  extraAssetPaths: Iterable<string> = [],
): WorkspaceHealthReport {
  const assets = memoryAssetPaths(index);
  for (const filePath of extraAssetPaths) {
    if (ASSET_PATTERN.test(filePath)) assets.add(filePath);
  }
  return index.computeWorkspaceHealth(rootMapPath, assets);
}

function planForMemoryRequest(index: DitaSemanticIndex, request: RefactorRequest): RefactorPlan {
  switch (request.kind) {
    case 'rename-file':
      return planFileRenameRefactor(index, request, { assetPaths: memoryAssetPaths(index) });
    case 'rename-key':
      return planKeyRenameRefactor(index, request);
    case 'rename-id':
      return planElementIdRenameRefactor(index, request);
  }
}

export function runMemoryRefactorPreview(
  index: DitaSemanticIndex,
  request: RefactorRequest,
): RefactorPreviewResult {
  const plan = planForMemoryRequest(index, request);
  const affectedFiles: RefactorAffectedFile[] = plan.changes.map((change) => ({
    filePath: change.filePath,
    ...(change.newFilePath ? { newFilePath: change.newFilePath } : {}),
    role: change.role,
    isBinary: Boolean(change.isBinary),
    beforeXml: change.beforeXml,
    afterXml: change.afterXml,
    edits: change.edits,
    editCount: change.edits.length,
    baseHash: '',
    wellFormed: change.wellFormed,
    ...(change.xmlError ? { xmlError: change.xmlError } : {}),
    lockStatus: 'unlocked' as const,
  }));
  return {
    kind: plan.kind,
    canApply: plan.canApply,
    blockingErrors: plan.blockingErrors,
    warnings: plan.warnings,
    notes: plan.notes,
    preservedIndirectCount: plan.preservedIndirectCount,
    lockConflicts: [],
    affectedFiles,
  };
}

export interface MemoryFileWrite {
  filePath: string;
  content: string;
}

export interface MemoryRefactorApplyResult extends RefactorApplyResult {
  canApply: boolean;
  writes: MemoryFileWrite[];
}

/**
 * Apply a refactor plan against the in-memory index only. The caller mirrors `writes` into
 * `memoryFiles` and the open tabs, which is exactly what `replace-apply` does server-side.
 */
export function applyMemoryRefactor(
  index: DitaSemanticIndex,
  request: RefactorRequest,
): MemoryRefactorApplyResult {
  const plan = planForMemoryRequest(index, request);
  if (!plan.canApply) {
    return {
      kind: plan.kind,
      canApply: false,
      appliedPaths: [],
      autoLockedPaths: [],
      updatedHashes: {},
      preservedIndirectCount: plan.preservedIndirectCount,
      warnings: [...plan.warnings, ...plan.blockingErrors],
      writes: [],
    };
  }

  const writes: MemoryFileWrite[] = [];
  let renamed: RefactorApplyResult['renamed'];
  for (const change of plan.changes) {
    if (change.isBinary) {
      if (change.newFilePath) {
        index.renameFile(change.filePath, change.newFilePath);
        renamed = { fromPath: change.filePath, toPath: change.newFilePath, isBinary: true };
      }
      continue;
    }
    if (change.newFilePath) {
      index.updateFile(change.filePath, change.afterXml);
      index.renameFile(change.filePath, change.newFilePath);
      renamed = { fromPath: change.filePath, toPath: change.newFilePath, isBinary: false };
      writes.push({ filePath: change.newFilePath, content: change.afterXml });
      continue;
    }
    index.updateFile(change.filePath, change.afterXml);
    writes.push({ filePath: change.filePath, content: change.afterXml });
  }

  return {
    kind: plan.kind,
    canApply: true,
    appliedPaths: writes.map((write) => write.filePath),
    autoLockedPaths: [],
    ...(renamed ? { renamed } : {}),
    updatedHashes: {},
    preservedIndirectCount: plan.preservedIndirectCount,
    warnings: plan.warnings,
    writes,
  };
}

/** Health summary row helper shared by the panel and the drawer entry points. */
export function whereUsedTargetFor(
  summary: WorkspaceHealthTargetSummary,
): WhereUsedTarget | null {
  switch (summary.kind) {
    case 'key':
      return summary.key ? { kind: 'key', key: summary.key } : null;
    case 'element':
      return summary.filePath && summary.topicId
        ? {
            kind: 'element',
            filePath: summary.filePath,
            topicId: summary.topicId,
            ...(summary.elementId ? { elementId: summary.elementId } : {}),
          }
        : null;
    case 'file':
    case 'asset':
      return summary.filePath ? { kind: summary.kind, filePath: summary.filePath } : null;
  }
}

/** Group matches by file for the collapsed result list (already grouped by the engine). */
export function flattenMatches(groups: WorkspaceSearchFileGroup[]): WorkspaceSearchMatch[] {
  return groups.flatMap((group) => group.matches);
}
