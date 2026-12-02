/**
 * Phase 13 collaboration helpers: check-out locks, the per-user draft overlay, branches, merges and
 * revision restore. These talk to the real API with the caller's identity headers, so a spec can
 * prepare multi-user state (Lin holds a lock, Chen has a divergent commit) without driving five UI
 * flows, and then verify the same state through the UI.
 */
import { E2E_USERS, type E2EUserId, type E2eServer } from './server-fixture';
import type { ManualView } from './manuals';

export interface LockView {
  filePath: string;
  userId: string;
  userName?: string;
  branch: string;
  dirty?: boolean;
}

export interface CommitView {
  hash: string;
  shortHash: string;
  message: string;
  authorName: string;
  date: string;
}

export interface MergePreviewConflict {
  path: string;
  ours?: string;
  theirs?: string;
  base?: string;
}

export interface MergePreviewView {
  ahead: number;
  behind: number;
  canFastForward: boolean;
  hasConflicts: boolean;
  alreadyUpToDate: boolean;
  conflicts: MergePreviewConflict[];
}

/** Paths of the files a merge would conflict on. */
export function conflictPaths(preview: MergePreviewView): string[] {
  return preview.conflicts.map((conflict) => conflict.path);
}

function scope(
  manual: ManualView,
  userId: E2EUserId = E2E_USERS.admin,
  branch = manual.currentBranch,
) {
  return { user: userId, manualId: manual.id, branch };
}

export async function checkoutFile(
  server: E2eServer,
  manual: ManualView,
  filePath: string,
  userId: E2EUserId,
  branch?: string,
): Promise<void> {
  await server.api.post('/api/locks/checkout', { path: filePath }, scope(manual, userId, branch));
}

export async function checkinFiles(
  server: E2eServer,
  manual: ManualView,
  paths: string[],
  message: string,
  userId: E2EUserId,
  branch?: string,
): Promise<CommitView> {
  const result = await server.api.post<{ commit: CommitView }>(
    '/api/locks/checkin',
    { paths, message },
    scope(manual, userId, branch),
  );
  return result.commit;
}

/** Writes a draft through the ordinary save path (creates the overlay entry for `userId`). */
export async function writeDraft(
  server: E2eServer,
  manual: ManualView,
  filePath: string,
  content: string,
  userId: E2EUserId,
  branch?: string,
): Promise<void> {
  const response = await server.api.raw(
    '/api/files/content',
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: filePath, content, createDirs: true }),
    },
    scope(manual, userId, branch),
  );
  if (!response.ok) {
    throw new Error(`[e2e] PUT /api/files/content ${filePath} failed: ${response.status}`);
  }
}

/** Reads a file as one user sees it (baseline + that user's own drafts). */
export async function readFileAs(
  server: E2eServer,
  manual: ManualView,
  filePath: string,
  userId: E2EUserId,
  branch?: string,
): Promise<string> {
  const record = await server.api.readFile(filePath, scope(manual, userId, branch));
  return record.content;
}

export interface UploadedAsset {
  path: string;
  fileName: string;
  mimeType: string;
  isDraft: boolean;
  previewUrl: string;
}

/** Uploads a binary asset through the real multipart endpoint (writer/admin only). */
export async function uploadAsset(
  server: E2eServer,
  manual: ManualView,
  options: {
    fileName: string;
    bytes: Buffer;
    mimeType: string;
    targetDir?: string;
    userId?: E2EUserId;
  },
): Promise<UploadedAsset> {
  const form = new FormData();
  form.append('targetDir', options.targetDir ?? 'images');
  form.append(
    'file',
    new Blob([new Uint8Array(options.bytes)], { type: options.mimeType }),
    options.fileName,
  );
  const response = await server.api.raw(
    '/api/assets/upload',
    { method: 'POST', body: form },
    scope(manual, options.userId ?? E2E_USERS.writerLin),
  );
  if (!response.ok) {
    throw new Error(`[e2e] asset upload failed: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as UploadedAsset;
}

/**
 * Status of `GET /api/assets/raw` for one user. The endpoint answers 404 when the path only exists
 * in somebody else's draft overlay — that is the Phase 13 isolation contract.
 */
export async function assetStatus(
  server: E2eServer,
  manual: ManualView,
  assetPath: string,
  userId: E2EUserId,
): Promise<number> {
  const query = new URLSearchParams({ path: assetPath, userId });
  const response = await server.api.raw(
    `/api/assets/raw?${query.toString()}`,
    {},
    scope(manual, userId),
  );
  return response.status;
}

export async function listBranches(
  server: E2eServer,
  manual: ManualView,
): Promise<{ name: string; current?: boolean; worktreePath?: string; primary?: boolean }[]> {
  const result = await server.api.get<{ branches?: unknown }>('/api/git/branches', scope(manual));
  const raw = result.branches ?? result;
  return raw as { name: string; current?: boolean; worktreePath?: string; primary?: boolean }[];
}

export async function createBranch(
  server: E2eServer,
  manual: ManualView,
  name: string,
  baseBranch?: string,
): Promise<void> {
  await server.api.post('/api/git/branches', { name, baseBranch }, scope(manual));
}

export async function switchBranch(
  server: E2eServer,
  manual: ManualView,
  branch: string,
): Promise<void> {
  await server.api.post('/api/git/switch-branch', { branch }, scope(manual));
}

export function mergePreview(
  server: E2eServer,
  manual: ManualView,
  sourceBranch: string,
  targetBranch: string,
): Promise<MergePreviewView> {
  // The merge endpoints use `source` / `target`, not `sourceBranch` / `targetBranch`.
  const query = new URLSearchParams({ source: sourceBranch, target: targetBranch });
  return server.api.get<MergePreviewView>(`/api/git/merge-preview?${query.toString()}`, scope(manual));
}

export interface MergeConflictView {
  path: string;
  ours?: string;
  theirs?: string;
  base?: string;
}

export function readMergeConflict(
  server: E2eServer,
  manual: ManualView,
  filePath: string,
  sourceBranch: string = manual.currentBranch,
): Promise<MergeConflictView> {
  const query = new URLSearchParams({ source: sourceBranch, path: filePath });
  return server.api.get<MergeConflictView>(
    `/api/git/merge-conflict?${query.toString()}`,
    scope(manual),
  );
}

export async function mergeBranches(
  server: E2eServer,
  manual: ManualView,
  body: {
    sourceBranch: string;
    targetBranch?: string;
    message?: string;
    resolutions?: Record<string, string>;
  },
): Promise<{ commit?: CommitView; merged?: boolean; conflicts?: string[] }> {
  return server.api.post('/api/git/merge', body, scope(manual));
}

export async function readLog(
  server: E2eServer,
  manual: ManualView,
  options: { path?: string; branch?: string } = {},
): Promise<CommitView[]> {
  const query = new URLSearchParams();
  if (options.path) query.set('path', options.path);
  if (options.branch) query.set('branch', options.branch);
  const result = await server.api.get<{ commits?: CommitView[] } | CommitView[]>(
    `/api/git/log${query.toString() ? `?${query.toString()}` : ''}`,
    scope(manual),
  );
  return Array.isArray(result) ? result : (result.commits ?? []);
}

export async function restoreFile(
  server: E2eServer,
  manual: ManualView,
  body: { path: string; revision: string; mode?: 'draft' | 'commit'; message?: string },
): Promise<void> {
  await server.api.post('/api/git/restore-file', body, scope(manual));
}

export async function revertCommit(
  server: E2eServer,
  manual: ManualView,
  commitHash: string,
): Promise<void> {
  await server.api.post('/api/git/revert-commit', { commitHash }, scope(manual));
}

/**
 * Replaces one element's text content, so two branches can diverge on exactly one line.
 * The closing tag must be the opening tag's own name (a backreference) — fixture paragraphs
 * contain inline children, so a generic `</[a-z]+>` would cut the document at the first `</b>`.
 */
export function setElementText(xml: string, id: string, text: string): string {
  const pattern = new RegExp(
    `(<([a-z][a-z0-9-]*)[^>]*\\bid="${id}"[^>]*>)([\\s\\S]*?)(</\\2>)`,
  );
  if (!pattern.test(xml)) throw new Error(`[e2e] no element with id="${id}"`);
  // Groups: 1 = opening tag, 2 = tag name, 3 = inner content, 4 = closing tag.
  return xml.replace(pattern, (_match, open, _tag, _inner, close) => `${open}${text}${close}`);
}

/** Drops the caller's draft for one file (Phase 13: never touches the shared baseline). */
export async function discardDraft(
  server: E2eServer,
  manual: ManualView,
  filePath: string,
  userId: E2EUserId,
  branch?: string,
): Promise<void> {
  await server.api.post('/api/git/discard', { path: filePath }, scope(manual, userId, branch));
}
