import {
  classifyDitaFileKind,
  createMapTemplate,
  DITA_SAMPLE_DOCUMENTS,
  extractDitaDocumentTitle,
  parseDitaMap,
  parseDitaval,
  resolveDitaHref,
  type DitaFileKind,
  type DitaMapTemplateType,
  type DitaProfilingAttrName,
  type DitaTopicTemplateType,
  type DocumentSemanticOverlay,
  type KeyspaceResult,
  type ParsedDitaval,
  type ResolvedConrefResult,
  type SemanticDiagnostic,
  type TopicIdIndexEntry,
  type XmlParseError,
} from '@dita/core';
import { getCurrentLocale } from '../i18n/index.js';
import { applyScopeHeaders, getActiveScope } from './active-scope.js';
import { apiUrl } from './api-base.js';
import { getCurrentUserId } from './identity-api.js';

export interface WorkspaceFileNode {
  name: string;
  path: string;
  kind: 'directory' | DitaFileKind;
  size?: number;
  mtimeMs?: number;
  children?: WorkspaceFileNode[];
}

export interface WorkspaceMapSummary {
  path: string;
  name: string;
  kind: 'ditamap';
  title: string;
  topicrefCount: number;
  parseError?: XmlParseError;
}

export interface WorkspaceDitavalSummary {
  path: string;
  name: string;
  ruleCount: number;
  parseError?: XmlParseError;
}

export interface WorkspaceSnapshot {
  projectRootDir?: string;
  rootDir: string;
  defaultRootDir: string;
  name: string;
  maps: WorkspaceMapSummary[];
  ditavals: WorkspaceDitavalSummary[];
  files: WorkspaceFileNode[];
  topicTitles: Record<string, string>;
  topicTypes?: Record<string, DitaTopicTemplateType>;
  stats: {
    totalFiles: number;
    totalTopics: number;
    totalMaps: number;
    totalImages: number;
  };
}

export type WorkspaceScaffold = 'blank' | 'starter';

export interface WorkspaceListItem {
  path: string;
  name: string;
  lastOpenedAt: number;
  /** True when the directory was discovered under the imports root but never opened. */
  unregistered?: boolean;
  exists: boolean;
  isDefault: boolean;
  isCurrent: boolean;
}

export interface WorkspacePickerSnapshot {
  current: { path: string; name: string } | null;
  defaultRootDir: string;
  importsRootDir: string;
  workspaces: WorkspaceListItem[];
}

export interface FileContentResult {
  path: string;
  content: string;
  mtimeMs: number;
  size: number;
  kind: DitaFileKind;
  wellFormed: boolean;
  xmlError?: XmlParseError;
  /**
   * Phase 13: hash of the bytes that were read. Sent back as `expectedHash` on save so two
   * editors (two identities, or the same identity in two browsers) cannot silently overwrite
   * each other's draft.
   */
  contentHash?: string;
  /** Phase 13: true when this content came from the caller's personal draft overlay. */
  isDraft?: boolean;
  /** Phase 13: `edit` | `create` | `delete` | `rename` for a draft row. */
  draftOp?: 'edit' | 'create' | 'delete' | 'rename';
}

/**
 * Typed transport error for the JSON API.
 *
 * The API answers failures with `{ error, ...details }`; `code` carries the machine-readable
 * reason (e.g. `files.staleContent`) so callers never have to match localized prose.
 */
export class ApiHttpError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly details: Record<string, unknown>;

  constructor(status: number, message: string, code: string | null = null, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** Phase 13: another writer saved the same file first (`409 files.staleContent`). */
  get isStaleContent(): boolean {
    return this.status === 409 && this.code === 'files.staleContent';
  }
}

export function isApiHttpError(error: unknown): error is ApiHttpError {
  return error instanceof ApiHttpError;
}

export type WorkspaceDiagnostic = SemanticDiagnostic;

export interface SemanticContextResponse {
  branch: string;
  rootMapPath: string | null;
  ditavalPath: string | null;
  keyspace: KeyspaceResult | null;
  topicIndices: TopicIdIndexEntry[];
  profilingCatalog: Record<DitaProfilingAttrName, string[]>;
  ditavals: WorkspaceDitavalSummary[];
  activeDitaval: ParsedDitaval | null;
  ditavalError?: XmlParseError;
  indexedAt: number;
}

export interface UploadAssetResult {
  path: string;
  fileName: string;
  relativeHref: string;
  previewUrl: string;
  mimeType: string;
  size: number;
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers ?? {});
  const userId = getCurrentUserId();
  if (userId) headers.set('x-dita-user-id', userId);
  headers.set('x-dita-locale', getCurrentLocale());
  applyScopeHeaders(headers);
  const res = await fetch(apiUrl(url), { ...init, headers });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const payload = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    const errMsg = 'error' in payload ? String(payload.error) : `HTTP ${res.status}`;
    const { error: _error, ...details } = payload;
    const code = typeof details.code === 'string' ? details.code : null;
    throw new ApiHttpError(res.status, errMsg, code, details);
  }
  return data as T;
}

export function fetchWorkspace(): Promise<WorkspaceSnapshot> {
  return requestJson<WorkspaceSnapshot>('/api/workspace');
}

export function openWorkspaceDir(
  target: { rootDir: string } | { useDefault: true },
): Promise<WorkspaceSnapshot> {
  return requestJson<WorkspaceSnapshot>('/api/workspace/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(target),
  });
}

export function fetchWorkspaces(): Promise<WorkspacePickerSnapshot> {
  return requestJson<WorkspacePickerSnapshot>('/api/workspaces');
}

export function createWorkspaceProject(payload: {
  name: string;
  parentDir?: string;
  scaffold?: WorkspaceScaffold;
}): Promise<WorkspaceSnapshot> {
  return requestJson<WorkspaceSnapshot>('/api/workspaces/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function forgetWorkspaceProject(
  dirPath: string,
): Promise<{ workspaces: WorkspaceListItem[] }> {
  return requestJson<{ workspaces: WorkspaceListItem[] }>('/api/workspaces/forget', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: dirPath }),
  });
}

export function importWorkspaceProject(
  projectName: string,
  files: { path: string; content: string; encoding?: 'utf8' | 'base64' }[],
): Promise<WorkspaceSnapshot> {
  return requestJson<WorkspaceSnapshot>('/api/workspace/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectName, files }),
  });
}

export function fetchFileContent(filePath: string): Promise<FileContentResult> {
  return requestJson<FileContentResult>(
    `/api/files/content?path=${encodeURIComponent(filePath)}`,
  );
}

/** P2: one map entry inside a `/api/files/maps` closure bundle. */
export interface MapClosureEntry {
  path: string;
  content: string;
  contentHash: string;
  isDraft: boolean;
  wellFormed: boolean;
  xmlError?: XmlParseError;
  size: number;
  mtimeMs?: number;
}

export type MapClosureTruncationReason = 'maxMaps' | 'maxBytes' | 'maxDepth';

/** P2: the whole `<mapref>` closure of a root map, fetched in a single read-only request. */
export interface MapClosureBundle {
  root: string;
  maps: MapClosureEntry[];
  missing: string[];
  truncated: boolean;
  truncationReason?: MapClosureTruncationReason;
  totalBytes: number;
}

export function fetchMapClosure(rootMapPath: string): Promise<MapClosureBundle> {
  return requestJson<MapClosureBundle>(
    `/api/files/maps?root=${encodeURIComponent(rootMapPath)}`,
  );
}

export function saveFileContent(
  filePath: string,
  content: string,
  createDirs = true,
  expectedHash?: string | null,
): Promise<FileContentResult> {
  return requestJson<FileContentResult>('/api/files/content', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: filePath,
      content,
      createDirs,
      ...(expectedHash ? { expectedHash } : {}),
    }),
  });
}

export function createWorkspaceFile(payload: {
  path: string;
  kind: DitaTopicTemplateType | DitaMapTemplateType | 'ditaval';
  id?: string;
  title?: string;
  lang?: string;
  content?: string;
  overwrite?: boolean;
}): Promise<FileContentResult> {
  return requestJson<FileContentResult>('/api/files/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function createWorkspaceDir(dirPath: string): Promise<{ path: string }> {
  return requestJson<{ path: string }>('/api/files/mkdir', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: dirPath }),
  });
}

export function renameWorkspaceEntry(
  fromPath: string,
  toPath: string,
): Promise<{ fromPath: string; toPath: string }> {
  return requestJson<{ fromPath: string; toPath: string }>('/api/files/rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fromPath, toPath }),
  });
}

export function deleteWorkspaceEntry(filePath: string): Promise<{ path: string }> {
  return requestJson<{ path: string }>(`/api/files?path=${encodeURIComponent(filePath)}`, {
    method: 'DELETE',
  });
}

export function fetchWorkspaceDiagnostics(
  rootMapPath?: string,
): Promise<{ diagnostics: WorkspaceDiagnostic[] }> {
  const qs = rootMapPath ? `?rootMap=${encodeURIComponent(rootMapPath)}` : '';
  return requestJson<{ diagnostics: WorkspaceDiagnostic[] }>(`/api/diagnostics${qs}`);
}

export function fetchSemanticContext(
  rootMapPath: string | null,
  ditavalPath: string | null,
  options?: { includeTopics?: boolean },
): Promise<SemanticContextResponse> {
  const params = new URLSearchParams();
  if (rootMapPath) params.set('rootMap', rootMapPath);
  if (ditavalPath) params.set('ditaval', ditavalPath);
  // P4: first-paint requests skip the large topicIndices array server-side.
  if (options?.includeTopics === false) params.set('includeTopics', '0');
  const qs = params.toString();
  return requestJson<SemanticContextResponse>(`/api/semantics/context${qs ? `?${qs}` : ''}`);
}

/**
 * P4: fetch the workspace-wide topic-id index (`/api/semantics/ids`, no filePath → all topics).
 * Delayed until after first paint so `semantics/context` stays keyspace-sized at boot.
 */
export function fetchTopicIndices(): Promise<{ topics: TopicIdIndexEntry[] }> {
  return requestJson<{ topics: TopicIdIndexEntry[] }>('/api/semantics/ids');
}

/** Explicit manual/branch scope for one request (bilingual review reads two manuals at once). */
export interface RequestScope {
  manualId?: string | null;
  branch?: string | null;
}

/**
 * Phase 21: `autoRootMap` lets the server pick the owning map; `scope` pins the request to the
 * source or the target manual instead of the workbench's currently active scope.
 */
export function resolveDocumentSemantics(
  payload: {
    filePath: string;
    rootMapPath: string | null;
    xml?: string;
    autoRootMap?: boolean;
  },
  scope?: RequestScope,
): Promise<DocumentSemanticOverlay> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (scope?.manualId) headers['x-dita-manual-id'] = scope.manualId;
  if (scope?.branch) headers['x-dita-branch'] = scope.branch;
  return requestJson<DocumentSemanticOverlay>('/api/semantics/resolve-document', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
}

export function resolveSingleConref(payload: {
  sourceFilePath: string;
  sourceTagName: string;
  attrName: 'conref' | 'conkeyref';
  rawValue: string;
  conrefend?: string;
  sourceTopicId?: string;
  sourceElementId?: string;
  rootMapPath: string | null;
}): Promise<ResolvedConrefResult> {
  return requestJson<ResolvedConrefResult>('/api/semantics/resolve-conref', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function fetchParsedDitaval(
  ditavalPath: string,
): Promise<{ path: string; ditaval: ParsedDitaval }> {
  return requestJson<{ path: string; ditaval: ParsedDitaval }>(
    `/api/semantics/ditaval?path=${encodeURIComponent(ditavalPath)}`,
  );
}

export async function uploadWorkspaceImage(
  file: File,
  targetDir = 'images',
  fromDocPath?: string,
): Promise<UploadAssetResult> {
  const form = new FormData();
  form.append('targetDir', targetDir);
  if (fromDocPath) {
    form.append('fromDocPath', fromDocPath);
  }
  form.append('file', file);

  const res = await fetch(apiUrl('/api/assets/upload'), {
    method: 'POST',
    body: form,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Upload failed (${res.status})`;
    throw new Error(errMsg);
  }
  const preview = data as UploadAssetResult;
  // Phase 13: asset URLs cannot send the identity header, so manual/branch/user travel as query
  // parameters — a draft image then renders only for the writer who owns it.
  if (!preview.previewUrl) return preview;
  const [base, search = ''] = preview.previewUrl.split('?');
  const params = withAssetScope(new URLSearchParams(search));
  return { ...preview, previewUrl: apiUrl(`${base}?${params.toString()}`) };
}

/**
 * Resolve a DITA `href` image target into a live preview URL in either API or in-memory fallback mode.
 */
export function resolveWorkspaceAssetUrl(
  docPath: string,
  href: string,
  mode: 'api' | 'memory',
  memoryAssets?: Record<string, string>,
  scope?: RequestScope,
): string | null {
  const trimmed = href.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:image/')
  ) {
    return trimmed;
  }

  if (mode === 'api') {
    if (trimmed.startsWith('/api/')) return apiUrl(trimmed);
    const params = new URLSearchParams({ from: docPath, href: trimmed });
    // An explicit scope (source-vs-target manual) is applied first so `withAssetScope` keeps it
    // while it only adds the missing active-scope values and the draft-overlay `userId`.
    if (scope?.manualId) params.set('manualId', scope.manualId);
    if (scope?.branch) params.set('branch', scope.branch);
    return apiUrl(`/api/assets/resolve?${withAssetScope(params).toString()}`);
  }

  const resolved = resolveDitaHref(docPath, trimmed);
  if (resolved.isExternal || resolved.escapesRoot || !resolved.targetPath) {
    return null;
  }
  return memoryAssets?.[resolved.targetPath] ?? null;
}

/**
 * Phase 13: `<img src>` cannot carry request headers, so the manual/branch scope and the draft
 * overlay owner are repeated as query parameters. Without `userId` a writer's uncommitted draft
 * image would resolve against the clean baseline and 404.
 */
function withAssetScope(params: URLSearchParams): URLSearchParams {
  const scope = getActiveScope();
  if (scope.manualId && !params.has('manualId')) params.set('manualId', scope.manualId);
  if (scope.branch && !params.has('branch')) params.set('branch', scope.branch);
  const userId = getCurrentUserId();
  if (userId && !params.has('userId')) params.set('userId', userId);
  return params;
}

export interface InMemoryDemoWorkspace {
  snapshot: WorkspaceSnapshot;
  files: Record<string, string>;
  assets: Record<string, string>;
}
