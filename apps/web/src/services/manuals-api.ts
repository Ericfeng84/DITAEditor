/**
 * Phase 10 — manual (handbook) registry client.
 *
 * Every response here is scoped by the caller's identity only; the per-manual scope
 * headers are applied when an editor session is active (see `active-scope.ts`).
 */
import { getCurrentLocale } from '../i18n/index.js';
import { applyScopeHeaders } from './active-scope.js';
import { apiUrl } from './api-base.js';
import { getCurrentUserId } from './identity-api.js';
import { ApiHttpError, requestJson } from './workspace-api.js';

export interface ManualStats {
  totalTopics: number;
  totalMaps: number;
}

export interface Manual {
  id: string;
  name: string;
  description: string;
  rootDir: string;
  defaultRootMap: string | null;
  isBuiltin: boolean;
  archived: boolean;
  /** False when the folder is missing on disk — the hub explains instead of crashing. */
  exists: boolean;
  /**
   * Phase 16 — BCP 47 source language of this manual (`en`, `zh-CN`). `null` when the manual
   * predates translation support or the registry never inferred it.
   */
  sourceLang?: string | null;
  currentBranch: string;
  stats: ManualStats;
  activeAssignmentCount: number;
  myActiveAssignmentCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt: string | null;
}

export interface ManualListSnapshot {
  defaultRootDir: string;
  importsRootDir: string;
  manuals: Manual[];
  activeManualId: string | null;
}

export type ManualCreateMode = 'create' | 'import' | 'attach';

export interface ManualCreateInput {
  mode?: ManualCreateMode;
  name?: string;
  description?: string;
  rootDir?: string;
  parentDir?: string;
  scaffold?: 'blank' | 'starter';
  /** Phase 25 Stage 3 — starter root map kind: plain `<map>` (default) or `<bookmap>`. */
  rootMapKind?: 'map' | 'bookmap';
  initGit?: boolean;
  /** Phase 16 — the language this manual is authored in. */
  sourceLang?: string | null;
}

export interface ManualUpdateInput {
  name?: string;
  description?: string;
  defaultRootMap?: string | null;
  archived?: boolean;
  /** Phase 16 — the language this manual is authored in. */
  sourceLang?: string | null;
}

export function fetchManuals(options: { includeArchived?: boolean; q?: string } = {}) {
  const params = new URLSearchParams();
  if (options.includeArchived) params.set('includeArchived', '1');
  const query = options.q?.trim();
  if (query) params.set('q', query);
  const suffix = params.toString();
  return requestJson<ManualListSnapshot>(`/api/manuals${suffix ? `?${suffix}` : ''}`);
}

export function fetchManual(id: string): Promise<{ manual: Manual }> {
  return requestJson<{ manual: Manual }>(`/api/manuals/${encodeURIComponent(id)}`);
}

export function createManual(input: ManualCreateInput): Promise<{ manual: Manual }> {
  return requestJson<{ manual: Manual }>('/api/manuals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export function updateManual(id: string, patch: ManualUpdateInput): Promise<{ manual: Manual }> {
  return requestJson<{ manual: Manual }>(`/api/manuals/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function touchManual(id: string): Promise<{ manual: Manual }> {
  return requestJson<{ manual: Manual }>(`/api/manuals/${encodeURIComponent(id)}/touch`, {
    method: 'POST',
  });
}

export function removeManual(id: string): Promise<{ removed: string; manuals: Manual[] }> {
  return requestJson<{ removed: string; manuals: Manual[] }>(
    `/api/manuals/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
}

/* -------------------------------------------------------------------------- */
/* Phase 18 — admin purge preview/purge and multi-language export              */
/* -------------------------------------------------------------------------- */

/** Why the API refuses to physically delete a manual (`null` when nothing blocks it). */
export type ManualPurgeBlockedReason =
  | 'builtin'
  | 'unsafePath'
  | 'externalPath'
  | 'runningJobs';

export interface ManualPurgeOwner {
  userId: string;
  displayName: string;
  count: number;
}

/**
 * Read-only impact report for the destructive purge dialog. Every count is operational data
 * (locks, drafts, publish/ingest jobs, translation links, glossaries) — never DITA content.
 */
export interface ManualPurgePreview {
  manual: {
    id: string;
    name: string;
    rootDir: string;
    isBuiltin: boolean;
    exists: boolean;
  };
  canPurge: boolean;
  blockedReason: ManualPurgeBlockedReason | null;
  externalPath: boolean;
  paths: {
    rootDir: string;
    worktreesRootDir: string | null;
    publishJobDirs: string[];
    ingestDirs: string[];
  };
  counts: {
    activeAssignments: number;
    assignments: number;
    fileLocks: number;
    drafts: number;
    draftOwners: ManualPurgeOwner[];
    publishJobs: number;
    runningPublishJobs: number;
    ingestJobs: number;
    translationLinks: number;
    glossaries: number;
    aiUsageLogs: number;
  };
}

export interface ManualPurgeResult {
  removed: string;
  purged: boolean;
  warnings: string[];
  manuals: Manual[];
}

export interface ManualExportDownload {
  blob: Blob;
  fileName: string;
}

export function fetchPurgePreview(id: string): Promise<ManualPurgePreview> {
  return requestJson<ManualPurgePreview>(
    `/api/manuals/${encodeURIComponent(id)}/purge-preview`,
  );
}

export function purgeManual(
  id: string,
  input: { confirmName: string; allowExternalPath?: boolean },
): Promise<ManualPurgeResult> {
  return requestJson<ManualPurgeResult>(`/api/manuals/${encodeURIComponent(id)}/purge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/**
 * Phase 18 — download the whole language family as a ZIP of DITA sources.
 *
 * `requestJson` cannot be reused: the body is binary, and the file name only exists in the
 * `content-disposition` header. The identity/locale/scope headers are therefore applied by hand,
 * exactly like `requestJson` does, so `viewer` callers can export someone else's manual.
 */
export async function exportManual(id: string): Promise<ManualExportDownload> {
  const headers = new Headers();
  const userId = getCurrentUserId();
  if (userId) headers.set('x-dita-user-id', userId);
  headers.set('x-dita-locale', getCurrentLocale());
  applyScopeHeaders(headers);

  const res = await fetch(apiUrl(`/api/manuals/${encodeURIComponent(id)}/export`), {
    method: 'GET',
    headers,
  });

  if (!res.ok) {
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    const payload = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    const errMsg = 'error' in payload ? String(payload.error) : `HTTP ${res.status}`;
    const { error: _error, ...details } = payload;
    const code = typeof details.code === 'string' ? details.code : null;
    throw new ApiHttpError(res.status, errMsg, code, details);
  }

  return {
    blob: await res.blob(),
    fileName: fileNameFromDisposition(res.headers.get('content-disposition'), id),
  };
}

/**
 * `Content-Disposition: attachment; filename="手册-20261130-1530.zip"` (ASCII fallback) or the
 * RFC 5987 `filename*=UTF-8''<percent-encoded>` form the API prefers for CJK manual names.
 */
function fileNameFromDisposition(header: string | null, fallbackId: string): string {
  const fallback = `${fallbackId}.zip`;
  if (!header) return fallback;

  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  const encoded = extended?.[1]?.trim();
  if (encoded) {
    try {
      const decoded = decodeURIComponent(encoded);
      if (decoded) return decoded;
    } catch {
      // A malformed escape falls through to the plain `filename=` form.
    }
  }

  const quoted = /filename\s*=\s*"([^"]+)"/i.exec(header);
  if (quoted?.[1]) return quoted[1].trim();
  const plain = /filename\s*=\s*([^;]+)/i.exec(header);
  const value = plain?.[1]?.trim();
  return value ? value : fallback;
}
