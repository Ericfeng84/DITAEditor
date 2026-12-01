import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  computeTranslatableDocumentFingerprint,
  type TranslationFileStatus,
} from '@dita/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { DitaDatabase } from '../../db/client.js';
import {
  translationFileStates,
  translationItems,
  translationLinks,
  users,
  type TranslationFileStateRow,
  type TranslationItemRow,
  type TranslationLinkRow,
} from '../../db/schema.js';
import type { ApiMessageKey } from '../../i18n/messages.js';
import { httpError, isHttpError } from '../errors.js';
import type { GitManager } from '../git/git-manager.js';
import type { IdentityUser } from '../identity/identity-service.js';
import type { DraftService } from '../locks/draft-service.js';
import type { LockService } from '../locks/lock-service.js';
import type { ManualRegistryService } from '../manuals/manual-registry-service.js';
import { readLinkRow } from './link-service.js';
import type { TranslationPreviewService } from './preview-service.js';
import {
  countFileStatuses,
  type LockedAssetSkip,
  type MarkSyncedResult,
  type ResolveDeletedAction,
  type ResolveDeletedResult,
  type ResolveRenamedResult,
  type SyncAssetsResult,
  type SyncPassthroughResult,
  type TranslationFileKind,
  type TranslationFileReviewer,
  type TranslationFileStateFilter,
  type TranslationFileStateView,
  type TranslationDraftOwner,
  type TranslationScanResult,
  type TranslationScanSummary,
} from './types.js';

/** Directories that never participate in a translation link (mirrors the workspace walker). */
const IGNORED_SEGMENTS = new Set([
  '.git',
  '.ditaeditor',
  'node_modules',
  'dist',
  'out',
  'build',
  '.turbo',
  '.cache',
]);

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp']);

/** `keys.ditamap`, `product-keys.ditamap`, … — key definitions need human review (§1.2 #3). */
const KEYDEF_MAP_PATTERN = /(^|\/)(keys\.ditamap|[^/]*-keys\.ditamap)$/i;

/** Item statuses that own the file's workflow state; a scan must never overwrite them. */
const ACTIVE_ITEM_STATUSES = [
  'queued',
  'ai_translating',
  'ai_reviewing',
  'validating',
  'ready_for_review',
  'in_review',
  'approved_draft',
] as const;

/** Status ordering used by `GET /files` so reviewable work floats to the top. */
const STATUS_ORDER: TranslationFileStatus[] = [
  'in_review',
  'draft_ready',
  'in_queue',
  'outdated',
  'source_renamed',
  'untranslated',
  'outdated_metadata_only',
  'synced',
  'source_deleted',
];

export function isIgnoredTranslationPath(filePath: string): boolean {
  return filePath
    .split('/')
    .some((segment) => segment.startsWith('.') || IGNORED_SEGMENTS.has(segment));
}

/**
 * Maps one repository path (plus the map's content when a sniff is needed) to a translation
 * file kind. Returns `null` for files the translation pipeline does not track at all.
 */
export function classifyTranslationFileKind(
  filePath: string,
  content?: string | null,
): TranslationFileKind | null {
  const lower = filePath.toLowerCase();
  const ext = path.posix.extname(lower);
  if (ext === '.dita') return 'topic';
  if (ext === '.ditaval') return 'ditaval';
  if (ext === '.ditamap' || ext === '.bookmap') {
    if (KEYDEF_MAP_PATTERN.test(filePath)) return 'keydef_map';
    // Only a content sniff is truthful: `keys.ditamap` naming is a convention, not a guarantee.
    if (content && /<keydef[\s/>]/.test(content)) return 'keydef_map';
    return 'map';
  }
  if (IMAGE_EXTENSIONS.has(ext)) return 'asset';
  return null;
}

function fileStatusForItemStatus(itemStatus: string): TranslationFileStatus | null {
  switch (itemStatus) {
    case 'queued':
    case 'ai_translating':
    case 'ai_reviewing':
    case 'validating':
      return 'in_queue';
    case 'ready_for_review':
    case 'in_review':
      return 'in_review';
    case 'approved_draft':
      return 'draft_ready';
    default:
      return null;
  }
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * Asserts that a path string is a safe repository-relative POSIX path. Every path that reaches
 * the filesystem or Git here comes from a Git tree listing or a request body, so traversal and
 * absolute paths must be rejected before they can escape the worktree.
 */
function assertSafePath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').trim();
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.includes('\u0000') ||
    normalized.split('/').some((segment) => segment === '..')
  ) {
    throw httpError(400, 'translation.invalidPath', { path: filePath });
  }
  return normalized;
}

/**
 * Most frequent non-null value — the source commit every row was last scanned against.
 *
 * Only a bootstrap fallback for links created before `translation_links.last_scanned_source_commit`
 * existed: a majority vote is never a safe diff base (one check-in of an unrelated file can move
 * it backwards and replay historical renames), so `scanLink()` prefers the link watermark.
 */
function previousScanCommit(rows: readonly TranslationFileStateRow[]): string | null {
  const tally = new Map<string, number>();
  for (const row of rows) {
    const commit = row.lastSourceCommit;
    if (!commit) continue;
    tally.set(commit, (tally.get(commit) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [commit, count] of tally) {
    if (count > bestCount) {
      best = commit;
      bestCount = count;
    }
  }
  return best;
}

interface ResolvedManualWorkDir {
  rootDir: string;
  workDir: string;
}

interface ComputedFileState {
  row: TranslationFileStateRow;
  created: boolean;
}

export interface IncrementalSyncServiceOptions {
  db: DitaDatabase;
  git: GitManager;
  registry: ManualRegistryService;
  locks: LockService;
  drafts: DraftService;
  /**
   * Phase 20 read-only enrichment. Optional so a sync service can be built in isolation (tests),
   * in which case `GET /files` simply returns the un-enriched rows.
   */
  preview?: TranslationPreviewService;
}

/**
 * Phase 16 Stage 2 — incremental source↔target reconciliation.
 *
 * Every method here is a strict Phase 13 reader: worktrees are resolved with
 * `createIfMissing: false`, the shared baseline is only read through Git, and the single write
 * path for assets goes through the caller's Draft Overlay (`working_drafts` + `file_locks`).
 */
export class IncrementalSyncService {
  private readonly db: DitaDatabase;
  private readonly git: GitManager;
  private readonly registry: ManualRegistryService;
  private readonly locks: LockService;
  private readonly drafts: DraftService;
  private preview: TranslationPreviewService | null;
  /** `git ls-tree` memo keyed by `workDir\u0000commit` (commit trees are immutable). */
  private readonly treeHashCache = new Map<string, Promise<Map<string, string>>>();

  constructor(options: IncrementalSyncServiceOptions) {
    this.db = options.db;
    this.git = options.git;
    this.registry = options.registry;
    this.locks = options.locks;
    this.drafts = options.drafts;
    this.preview = options.preview ?? null;
  }

  /**
   * Phase 20: late-binds the read-only preview service.
   *
   * `TranslationPreviewService` needs this service for the enriched file list while this service
   * needs the preview for enrichment — a circular construction that a setter resolves without a
   * lazy proxy, and without ever making the enrichment path optional at runtime.
   */
  attachPreview(preview: TranslationPreviewService): void {
    this.preview = preview;
  }

  /** Resolves `(manual, branch)` to a worktree without ever creating a ref or a worktree. */
  private async resolveManualWorkDir(
    manualId: string,
    branch: string | null,
    missingKey: ApiMessageKey,
  ): Promise<ResolvedManualWorkDir> {
    const row = await this.registry.requireRow(manualId).catch(() => {
      throw httpError(404, missingKey, { path: manualId });
    });
    const rootDir = path.resolve(row.rootDir);
    if (!existsSync(rootDir)) throw httpError(404, missingKey, { path: row.rootDir });
    if (!this.git.isRepository(rootDir)) return { rootDir, workDir: rootDir };
    const targetBranch = (branch ?? '').trim() || (await this.git.currentBranch(rootDir));
    const workDir = await this.git.ensureWorktree(rootDir, targetBranch, {
      createIfMissing: false,
    });
    return { rootDir, workDir };
  }

  /** Reads the current HEAD of a worktree (never creates one). */
  private async headOf(workDir: string): Promise<string | null> {
    return await this.git.headCommit(workDir);
  }

  private async treeHashes(workDir: string): Promise<Map<string, string>> {
    const files = await this.git.listTreeFiles(workDir, 'HEAD');
    return new Map(files.map((file) => [file.path, file.blobHash]));
  }

  /** Blob hashes of a worktree at an arbitrary revision, memoized per commit. */
  private async treeHashesAt(workDir: string, commit: string): Promise<Map<string, string>> {
    const key = `${workDir}\u0000${commit}`;
    const cached = this.treeHashCache.get(key);
    if (cached) return await cached;
    if (this.treeHashCache.size >= 64) this.treeHashCache.clear();
    const pending = this.git
      .listTreeFiles(workDir, commit)
      .then((files) => new Map(files.map((file) => [file.path, file.blobHash])));
    this.treeHashCache.set(key, pending);
    // Never memoize a failure: a transient Git error must not poison the revision.
    pending.catch(() => this.treeHashCache.delete(key));
    return await pending;
  }

  /** Blob hash of one path at `commit`; `null` when the file did not exist there. */
  private async blobHashAt(
    workDir: string,
    commit: string,
    filePath: string,
  ): Promise<string | null> {
    try {
      const hashes = await this.treeHashesAt(workDir, commit);
      return hashes.get(filePath) ?? null;
    } catch {
      return null;
    }
  }

  /** Translatable fingerprint of one file at `commit`; `null` when unreadable/missing. */
  private async fingerprintAt(
    workDir: string,
    commit: string,
    filePath: string,
  ): Promise<string | null> {
    try {
      const content = await this.git.fileAtRevision(workDir, commit, filePath);
      return content ? computeTranslatableDocumentFingerprint(content) : null;
    } catch {
      return null;
    }
  }

  /**
   * Phase 17 — has a `ready_for_review` proposal been overtaken by its own source?
   *
   * A proposal built from `S1` keeps the file `in_review` no matter what `S2` does. When the source
   * blob (and, for XML, the translatable fingerprint) moved on, the item is stale: it must be
   * cancelled so the scan can report `outdated` instead of masking the upstream edit. `in_review`
   * and `approved_draft` items always belong to a human and are never touched here.
   */
  private async isStaleReadyForReviewItem(input: {
    workDir: string;
    sourceHead: string;
    activeItem: TranslationItemRow | null;
    sourcePath: string;
    isXml: boolean;
    headBlobHash: string;
    headFingerprint: string | null;
  }): Promise<boolean> {
    const { activeItem } = input;
    if (!activeItem || activeItem.status !== 'ready_for_review') return false;
    const pivot = activeItem.sourceCommit;
    if (!pivot || pivot === input.sourceHead) return false;
    const itemBlob = await this.blobHashAt(input.workDir, pivot, input.sourcePath);
    if (itemBlob === null || itemBlob === input.headBlobHash) return false;
    // A binary/asset never has a fingerprint to compare: a changed blob is the whole story.
    if (!input.isXml || !input.headFingerprint) return true;
    const pivotFingerprint = await this.fingerprintAt(input.workDir, pivot, input.sourcePath);
    if (pivotFingerprint === null) return true;
    return pivotFingerprint !== input.headFingerprint;
  }

  /** Active workflow items for a link, newest first, keyed by source path. */
  private loadActiveItems(linkId: string): Map<string, TranslationItemRow> {
    const rows = this.db
      .select()
      .from(translationItems)
      .where(
        and(
          eq(translationItems.linkId, linkId),
          inArray(translationItems.status, [...ACTIVE_ITEM_STATUSES]),
        ),
      )
      .all();
    const byPath = new Map<string, TranslationItemRow>();
    for (const row of rows) {
      const previous = byPath.get(row.sourcePath);
      if (!previous || row.updatedAt >= previous.updatedAt) byPath.set(row.sourcePath, row);
    }
    return byPath;
  }

  /**
   * Newest `checked_in` item per source path, for the read-only review record of a synced pair.
   *
   * Separate from `loadActiveItems` on purpose: a committed item must never be adopted as the
   * file's workflow state, it only stays reachable from the Files table.
   */
  private loadCheckedInItems(linkId: string): Map<string, TranslationItemRow> {
    const rows = this.db
      .select()
      .from(translationItems)
      .where(
        and(eq(translationItems.linkId, linkId), eq(translationItems.status, 'checked_in')),
      )
      .all();
    const byPath = new Map<string, TranslationItemRow>();
    for (const row of rows) {
      const previous = byPath.get(row.sourcePath);
      if (!previous || row.updatedAt >= previous.updatedAt) byPath.set(row.sourcePath, row);
    }
    return byPath;
  }

  private toFileStateView(
    row: TranslationFileStateRow,
    activeItem: TranslationItemRow | null,
    checkedInItem: TranslationItemRow | null = null,
    draftOwner: TranslationDraftOwner | null = null,
    reviewer: TranslationFileReviewer | null = null,
  ): TranslationFileStateView {
    return {
      id: row.id,
      linkId: row.linkId,
      sourcePath: row.sourcePath,
      targetPath: row.targetPath,
      fileKind: row.fileKind,
      status: row.status as TranslationFileStatus,
      lastSourceCommit: row.lastSourceCommit,
      lastSourceBlobHash: row.lastSourceBlobHash,
      lastSourceTranslatableHash: row.lastSourceTranslatableHash,
      lastTargetCommit: row.lastTargetCommit,
      lastTargetBlobHash: row.lastTargetBlobHash,
      renamedFromPath: row.renamedFromPath,
      localizedAssetOverride: row.localizedAssetOverride === 1,
      needsHumanReview: row.fileKind === 'keydef_map',
      updatedAt: toIso(row.updatedAt),
      activeItem: activeItem
        ? {
            id: activeItem.id,
            jobId: activeItem.jobId,
            status: activeItem.status,
            reviewerId: activeItem.reviewerId,
            updatedAt: toIso(activeItem.updatedAt),
          }
        : null,
      checkedInItem: checkedInItem
        ? {
            id: checkedInItem.id,
            jobId: checkedInItem.jobId,
            status: checkedInItem.status,
            reviewerId: checkedInItem.reviewerId,
            updatedAt: toIso(checkedInItem.updatedAt),
          }
        : null,
      draftOwner,
      reviewer,
    };
  }

  /** `users.id → displayName` for one batch of rows (never queried per file). */
  private loadUserNames(): Map<string, string> {
    const userRows = this.db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .all();
    return new Map(userRows.map((row) => [row.id, row.displayName]));
  }

  /** Resolves a stored reviewer id to its display name, falling back to the id itself. */
  private toReviewer(
    reviewerId: string | null,
    names: ReadonlyMap<string, string>,
  ): TranslationFileReviewer | null {
    if (!reviewerId) return null;
    return { userId: reviewerId, userName: names.get(reviewerId) ?? reviewerId };
  }

  /**
   * Draft overlay owner per *target* path (`targetPath` → owner), for the caller's target branch.
   *
   * Phase 13: drafts live per user, so a `draft_ready` row may belong to a colleague. Reads only
   * SQLite — a missing target manual degrades to "no drafts" instead of failing the file list.
   */
  private async loadDraftOwners(
    link: TranslationLinkRow,
    currentUserId?: string,
  ): Promise<Map<string, TranslationDraftOwner>> {
    const owners = new Map<string, TranslationDraftOwner>();
    let projectId: string;
    try {
      const manual = await this.registry.requireRow(link.targetManualId);
      projectId = this.locks.projectIdForManual(manual.rootDir, link.targetManualId);
    } catch {
      return owners;
    }
    const drafts = this.drafts.listBranchDrafts(projectId, link.targetBranch);
    if (drafts.length === 0) return owners;
    const names = this.loadUserNames();
    for (const draft of drafts) {
      owners.set(draft.filePath, {
        userId: draft.userId,
        userName: names.get(draft.userId) ?? draft.userId,
        isMine: Boolean(currentUserId && draft.userId === currentUserId),
        op: draft.op,
      });
    }
    return owners;
  }

  /**
   * Reconciles the source `HEAD` against the target `HEAD` and the stored watermarks.
   *
   * Rules (§3.2 + §1.2 defaults):
   * - active workflow states (`in_queue` / `in_review` / `draft_ready`) win over every heuristic;
   * - a missing target file is `untranslated`, an unchanged source blob is `synced`;
   * - a changed blob that keeps the same translatable fingerprint is `outdated_metadata_only`;
   * - renames are detected with `git diff -M` and keep the old watermarks on the new path;
   * - a locally replaced image is never overwritten (`localizedAssetOverride`).
   */
  async scanLink(linkId: string, currentUserId?: string): Promise<TranslationScanResult> {
    const link = readLinkRow(this.db, linkId);
    const source = await this.resolveManualWorkDir(
      link.sourceManualId,
      link.sourceBranch,
      'translation.sourceManualMissing',
    );
    const target = await this.resolveManualWorkDir(
      link.targetManualId,
      link.targetBranch,
      'translation.targetManualMissing',
    );

    const sourceHead = await this.headOf(source.workDir);
    if (!sourceHead) throw httpError(409, 'translation.noSourceCommit');
    const targetHead = await this.headOf(target.workDir);
    const sourceTree = await this.git.listTreeFiles(source.workDir, 'HEAD');
    const targetHashes = await this.treeHashes(target.workDir);

    const existingRows = this.db
      .select()
      .from(translationFileStates)
      .where(eq(translationFileStates.linkId, linkId))
      .all();
    const byPath = new Map(existingRows.map((row) => [row.sourcePath, row]));
    // The link watermark is the *scan* base. It only advances when a scan succeeds, so a rename
    // lands in exactly one diff range instead of being replayed from stale per-file watermarks.
    const previousCommit = link.lastScannedSourceCommit ?? previousScanCommit(existingRows);

    const renames = new Map<string, string>();
    const deletedPaths = new Set<string>();
    if (previousCommit && previousCommit !== sourceHead) {
      const changes = await this.git.diffNameStatusBetween(
        source.workDir,
        previousCommit,
        sourceHead,
      );
      for (const change of changes) {
        if (change.status === 'D') deletedPaths.add(change.path);
        if (change.status === 'R' && change.oldPath) renames.set(change.path, change.oldPath);
      }
    }

    // Phase 16 §5.1: a file sitting in the caller's Draft Overlay keeps its `draft_ready`
    // status across rescans — otherwise synced assets/ditavals silently fall back to
    // `untranslated` / `outdated` and the check-in loop loses its track. Locks and drafts
    // share `link.targetManualId` as the project id (see `projectIdForManual`).
    const projectId = this.locks.projectIdForManual(target.rootDir, link.targetManualId);
    const draftPaths = new Set(
      this.drafts.listBranchDrafts(projectId, link.targetBranch).map((draft) => draft.filePath),
    );

    const activeByPath = this.loadActiveItems(linkId);
    const now = Date.now();
    const computed: ComputedFileState[] = [];
    const cancelledItemIds: string[] = [];
    const consumedRowIds = new Set<string>();
    const currentPaths = new Set<string>();
    let createdCount = 0;
    let updatedCount = 0;

    for (const file of sourceTree) {
      if (isIgnoredTranslationPath(file.path)) continue;
      const preliminary = classifyTranslationFileKind(file.path);
      if (!preliminary) continue;

      const sourcePath = assertSafePath(file.path);
      currentPaths.add(sourcePath);
      const targetPath = sourcePath; // the target manual mirrors the source layout

      let content: string | null = null;
      let fileKind = preliminary;
      if (preliminary === 'map' || preliminary === 'keydef_map') {
        content = await this.git.fileAtRevision(source.workDir, 'HEAD', sourcePath);
        fileKind = classifyTranslationFileKind(sourcePath, content) ?? preliminary;
      } else if (preliminary === 'topic') {
        content = await this.git.fileAtRevision(source.workDir, 'HEAD', sourcePath);
      }

      // Rename rebinding is deliberately narrow: a `git diff -M` rename may only *migrate an
      // existing tracked row* to its new path. When a row already lives at `sourcePath` the
      // rename is historical (an old diff range still contains it), so applying it again would
      // reset an already-resolved file to `source_renamed` on every unrelated commit.
      const diffRenamedFrom = renames.get(sourcePath) ?? null;
      const previousAtPath = byPath.get(sourcePath) ?? undefined;
      const renamedFrom =
        !previousAtPath && diffRenamedFrom && byPath.has(diffRenamedFrom) ? diffRenamedFrom : null;
      const previous = previousAtPath ?? (renamedFrom ? byPath.get(renamedFrom) : undefined);
      if (renamedFrom && previous) consumedRowIds.add(previous.id);

      const isXml = fileKind === 'topic' || fileKind === 'map' || fileKind === 'keydef_map';
      const sourceBlobHash = file.blobHash;
      const targetBlobHash = targetHashes.get(targetPath) ?? null;
      const fingerprint =
        isXml && content ? computeTranslatableDocumentFingerprint(content) : null;

      let lastSourceBlobHash = previous?.lastSourceBlobHash ?? null;
      let lastSourceTranslatableHash = previous?.lastSourceTranslatableHash ?? null;
      let lastTargetBlobHash = previous?.lastTargetBlobHash ?? null;
      let localizedAssetOverride = previous?.localizedAssetOverride ?? 0;

      // §1.2 default #2: a localised screenshot that the translator replaced wins over the source.
      if (
        fileKind === 'asset' &&
        previous &&
        targetBlobHash &&
        previous.lastTargetBlobHash &&
        targetBlobHash !== previous.lastTargetBlobHash &&
        targetBlobHash !== previous.lastSourceBlobHash
      ) {
        localizedAssetOverride = 1;
      }

      const activeItem = activeByPath.get(sourcePath) ?? null;
      // Phase 17: cancel a proposal that its own source has overtaken, so `activeStatus` no longer
      // masks the upstream change. The status write is applied in the same transaction as the scan.
      const staleReviewItem = await this.isStaleReadyForReviewItem({
        workDir: source.workDir,
        sourceHead,
        activeItem,
        sourcePath,
        isXml,
        headBlobHash: sourceBlobHash,
        headFingerprint: fingerprint,
      });
      if (staleReviewItem && activeItem) cancelledItemIds.push(activeItem.id);
      const effectiveItem = staleReviewItem ? null : activeItem;
      const activeStatus = effectiveItem ? fileStatusForItemStatus(effectiveItem.status) : null;

      let status: TranslationFileStatus;
      if (activeStatus) {
        status = activeStatus;
      } else if (draftPaths.has(targetPath)) {
        // A pending edit/delete already lives in the overlay: never downgrade it.
        status = 'draft_ready';
      } else if (renamedFrom) {
        status = 'source_renamed';
      } else if (
        previous?.status === 'source_renamed' &&
        previous.renamedFromPath !== null &&
        !targetBlobHash
      ) {
        // An unresolved rename is a user decision, not a transient scan artefact: keep asking for
        // it until the target file exists at the new path or the reviewer migrates it. Without
        // this, every unrelated source commit silently downgraded it to `untranslated`.
        status = 'source_renamed';
      } else if (!targetBlobHash) {
        status = 'untranslated';
      } else if (!previous || previous.lastSourceBlobHash === null) {
        // First bind, or the first target file for a previously `untranslated` row: the target
        // file is already there, so the pair starts in sync and the watermarks are initialized.
        status = 'synced';
        lastSourceBlobHash = sourceBlobHash;
        lastSourceTranslatableHash = fingerprint;
        lastTargetBlobHash = targetBlobHash;
      } else if (previous.lastSourceBlobHash === sourceBlobHash) {
        status = 'synced';
        // Phase 17 upgrade path: rows written before the map-structural signature existed carry a
        // fingerprint the current algorithm would never produce. Refreshing it on the (still
        // truthful) `synced` verdict keeps the next metadata-only edit `outdated_metadata_only`
        // instead of a false `outdated`.
        if (fingerprint) lastSourceTranslatableHash = fingerprint;
      } else if (
        fingerprint &&
        previous.lastSourceTranslatableHash &&
        previous.lastSourceTranslatableHash === fingerprint
      ) {
        status = 'outdated_metadata_only';
      } else {
        status = 'outdated';
      }

      /**
       * `lastSourceCommit` is the `S0` seed of the next incremental job: it must keep pointing at
       * the commit whose source content the stored translation actually corresponds to. Advancing
       * it to `sourceHead` for a file whose translatable content just changed makes the next plan
       * diff the new source against itself — every segment looks `unchanged`, the AI is never
       * asked, and the reviewer sees a stale translation labelled 未变更.
       */
      const sourceBaselineSynced =
        previous != null &&
        (previous.lastSourceBlobHash === null ||
          previous.lastSourceBlobHash === sourceBlobHash ||
          (fingerprint !== null && previous.lastSourceTranslatableHash === fingerprint));
      const lastSourceCommit =
        targetBlobHash !== null && (previous == null || sourceBaselineSynced)
          ? sourceHead
          : previous?.lastSourceCommit ?? null;

      const row: TranslationFileStateRow = {
        id: previous?.id ?? randomUUID(),
        linkId,
        sourcePath,
        targetPath,
        fileKind,
        status,
        lastSourceCommit,
        lastSourceBlobHash,
        lastSourceTranslatableHash,
        lastTargetCommit: targetHead,
        lastTargetBlobHash,
        renamedFromPath:
          status === 'synced' ? null : (renamedFrom ?? previous?.renamedFromPath ?? null),
        localizedAssetOverride,
        // A rescan must never drop the soft assignment; a rename carries it to the new path.
        reviewerId: previous?.reviewerId ?? null,
        updatedAt: now,
      };
      if (previous) updatedCount += 1;
      else createdCount += 1;
      computed.push({ row, created: !previous });
    }

    // Source files that disappeared. Renamed rows were re-pointed above and must not be revived.
    let removedCount = 0;
    for (const existing of existingRows) {
      if (currentPaths.has(existing.sourcePath)) continue;
      if (consumedRowIds.has(existing.id)) continue;
      const wasAlreadyDeleted = existing.status === 'source_deleted';
      if (!wasAlreadyDeleted) removedCount += 1;
      // A staged delete in the overlay must survive the rescan, or the user loses the
      // `source_deleted` → `draft_ready` progress from `resolve-deleted`.
      const stagedDelete = draftPaths.has(existing.targetPath);
      computed.push({
        row: {
          ...existing,
          status: stagedDelete ? 'draft_ready' : 'source_deleted',
          // A deleted source is not a translated baseline: keep `S0` for a possible restore.
          lastTargetCommit: targetHead,
          updatedAt: now,
        },
        created: false,
      });
    }

    this.db.transaction((tx) => {
      // Phase 17: stale `ready_for_review` proposals are retired together with the states that
      // replaced them — a failed scan must not leave a cancelled item next to an unmoved status.
      for (const itemId of cancelledItemIds) {
        tx.update(translationItems)
          .set({ status: 'cancelled', updatedAt: now })
          .where(eq(translationItems.id, itemId))
          .run();
      }
      for (const entry of computed) {
        if (entry.created) {
          tx.insert(translationFileStates).values(entry.row).run();
        } else {
          tx
            .update(translationFileStates)
            .set({
              sourcePath: entry.row.sourcePath,
              targetPath: entry.row.targetPath,
              fileKind: entry.row.fileKind,
              status: entry.row.status,
              lastSourceCommit: entry.row.lastSourceCommit,
              lastSourceBlobHash: entry.row.lastSourceBlobHash,
              lastSourceTranslatableHash: entry.row.lastSourceTranslatableHash,
              lastTargetCommit: entry.row.lastTargetCommit,
              lastTargetBlobHash: entry.row.lastTargetBlobHash,
              renamedFromPath: entry.row.renamedFromPath,
              localizedAssetOverride: entry.row.localizedAssetOverride,
              updatedAt: entry.row.updatedAt,
            })
            .where(eq(translationFileStates.id, entry.row.id))
            .run();
        }
      }
      // Commit the diff base only together with the states it produced: a failed scan must not
      // consume the rename it did not record.
      tx.update(translationLinks)
        .set({ lastScannedSourceCommit: sourceHead, updatedAt: now })
        .where(eq(translationLinks.id, linkId))
        .run();
    });

    const files = await this.listFileStates(linkId, {}, currentUserId);
    const summary: TranslationScanSummary = {
      sourceCommit: sourceHead,
      targetCommit: targetHead,
      total: files.length,
      created: createdCount,
      updated: updatedCount,
      removed: removedCount,
      renames: renames.size,
      deleted: deletedPaths.size,
      counts: countFileStatuses(files),
    };
    return { summary, files };
  }

  /**
   * File states of one link, filtered for the translation-center file table.
   *
   * Phase 20: rows are enriched (title, change scale, quality card) before the search filter runs,
   * so `q` matches the DITA `<title>` as well as both paths. Enrichment only reads Git, and every
   * miss is cached by immutable blob hash, so polling the ledger stays cheap.
   */
  async listFileStates(
    linkId: string,
    filter: TranslationFileStateFilter = {},
    currentUserId?: string,
  ): Promise<TranslationFileStateView[]> {
    const link = readLinkRow(this.db, linkId);
    const rows = this.db
      .select()
      .from(translationFileStates)
      .where(eq(translationFileStates.linkId, linkId))
      .all();
    const activeByPath = this.loadActiveItems(linkId);
    const checkedInByPath = this.loadCheckedInItems(linkId);
    const draftOwners = await this.loadDraftOwners(link, currentUserId);
    const reviewerNames = this.loadUserNames();

    const statuses = filter.status
      ? new Set<string>(Array.isArray(filter.status) ? filter.status : [filter.status])
      : null;
    const kinds = filter.kind
      ? new Set<string>(Array.isArray(filter.kind) ? filter.kind : [filter.kind])
      : null;
    const search = filter.search?.trim().toLowerCase() ?? '';

    const views = rows
      .filter((row) => {
        if (statuses && !statuses.has(row.status)) return false;
        if (kinds && !kinds.has(row.fileKind)) return false;
        if (filter.includeRemoved === false && row.status === 'source_deleted') return false;
        return true;
      })
      .map((row) =>
        this.toFileStateView(
          row,
          activeByPath.get(row.sourcePath) ?? null,
          checkedInByPath.get(row.sourcePath) ?? null,
          draftOwners.get(row.targetPath) ?? null,
          this.toReviewer(row.reviewerId, reviewerNames),
        ),
      );

    const enriched = this.preview
      ? await this.preview.enrichFileStates(link, views, {
          activeItemsByPath: activeByPath,
          checkedInItemsByPath: checkedInByPath,
        })
      : views;

    return enriched
      .filter((view) => {
        if (!search) return true;
        const haystack = `${view.sourcePath}\n${view.targetPath}\n${view.sourceTitle ?? ''}`.toLowerCase();
        return haystack.includes(search);
      })
      .sort((a, b) => {
        const orderA = STATUS_ORDER.indexOf(a.status);
        const orderB = STATUS_ORDER.indexOf(b.status);
        if (orderA !== orderB) return orderA - orderB;
        return a.sourcePath.localeCompare(b.sourcePath);
      });
  }

  /**
   * Copies source images into the caller's target Manual Draft Overlay.
   *
   * Phase 13 boundary: nothing is written into the shared target `workDir`; a file locked by
   * another user is reported in `skippedLocked` instead of being stolen.
   */
  async syncAssetsToDrafts(
    linkId: string,
    paths: string[] | undefined,
    user: IdentityUser,
    options: { force?: boolean } = {},
  ): Promise<SyncAssetsResult> {
    if (user.role === 'viewer') throw httpError(403, 'translation.viewerForbidden');
    const link = readLinkRow(this.db, linkId);
    const source = await this.resolveManualWorkDir(
      link.sourceManualId,
      link.sourceBranch,
      'translation.sourceManualMissing',
    );
    const target = await this.resolveManualWorkDir(
      link.targetManualId,
      link.targetBranch,
      'translation.targetManualMissing',
    );

    const requested = paths?.map((entry) => assertSafePath(entry)).filter(Boolean) ?? null;
    const states = this.db
      .select()
      .from(translationFileStates)
      .where(eq(translationFileStates.linkId, linkId))
      .all()
      .filter((row) => row.fileKind === 'asset')
      .filter((row) => !requested || requested.includes(row.sourcePath) || requested.includes(row.targetPath));

    if (states.length === 0) throw httpError(400, 'translation.syncAssetsEmpty');

    const projectId = this.locks.projectIdForManual(target.rootDir, link.targetManualId);
    const baseCommit = await this.headOf(target.workDir);
    const targetHashes = await this.treeHashes(target.workDir);

    const result: SyncAssetsResult = {
      synced: [],
      skippedLocked: [],
      skippedOverride: [],
      skippedUnknown: [],
    };

    for (const state of states) {
      if (state.localizedAssetOverride === 1 && options.force !== true) {
        result.skippedOverride.push(state.targetPath);
        continue;
      }
      const buffer = await this.git.fileBufferAtRevision(
        source.workDir,
        'HEAD',
        state.sourcePath,
      );
      if (!buffer) {
        result.skippedUnknown.push(state.sourcePath);
        continue;
      }

      const existingLock = this.locks.find(projectId, link.targetBranch, state.targetPath);
      if (existingLock && existingLock.userId !== user.id) {
        result.skippedLocked.push(this.lockedSkip(state.targetPath, existingLock));
        continue;
      }
      if (!existingLock) {
        try {
          await this.locks.checkout({
            workDir: target.workDir,
            projectRootDir: target.rootDir,
            filePath: state.targetPath,
            user,
            allowMissing: true,
          });
        } catch (err) {
          if (isHttpError(err) && err.statusCode === 409) {
            result.skippedLocked.push(
              this.lockedSkip(state.targetPath, this.locks.find(projectId, link.targetBranch, state.targetPath)),
            );
            continue;
          }
          throw err;
        }
      }

      this.drafts.upsertBinaryDraft({
        projectId,
        branch: link.targetBranch,
        filePath: state.targetPath,
        userId: user.id,
        op: targetHashes.has(state.targetPath) ? 'edit' : 'create',
        buffer,
        ext: path.posix.extname(state.targetPath).toLowerCase(),
        baseCommit,
      });
      // §5.1 #1: the asset now waits in the overlay, so the row advances to `draft_ready`
      // (previously it stayed `untranslated`/`outdated` and could never reach check-in).
      this.db
        .update(translationFileStates)
        .set({
          status: 'draft_ready',
          updatedAt: Date.now(),
          ...(options.force === true ? { localizedAssetOverride: 0 } : {}),
        })
        .where(eq(translationFileStates.id, state.id))
        .run();
      result.synced.push(state.targetPath);
    }

    return result;
  }

  private lockedSkip(
    filePath: string,
    lock: { userId: string; userName: string; lockedAt: string } | null,
  ): LockedAssetSkip {
    return {
      path: filePath,
      userId: lock?.userId ?? null,
      userName: lock?.userName ?? null,
      lockedAt: lock?.lockedAt ?? null,
    };
  }

  /**
   * Copies non-translatable passthrough files (`*.ditaval`) into the caller's target Draft
   * Overlay so DITAVAL-only edits (a new audience filter, a retargeted `props`) can be
   * checked in through the same Phase 13 flow as topics and assets.
   *
   * Phase 13 boundary: a file locked by another user is reported in `skippedLocked` and is
   * never stolen; nothing is written into the shared target `workDir`.
   */
  async syncPassthroughToDrafts(
    linkId: string,
    paths: string[] | undefined,
    user: IdentityUser,
  ): Promise<SyncPassthroughResult> {
    if (user.role === 'viewer') throw httpError(403, 'translation.viewerForbidden');
    const link = readLinkRow(this.db, linkId);
    const source = await this.resolveManualWorkDir(
      link.sourceManualId,
      link.sourceBranch,
      'translation.sourceManualMissing',
    );
    const target = await this.resolveManualWorkDir(
      link.targetManualId,
      link.targetBranch,
      'translation.targetManualMissing',
    );

    const requested = paths?.map((entry) => assertSafePath(entry)).filter(Boolean) ?? null;
    const states = this.db
      .select()
      .from(translationFileStates)
      .where(eq(translationFileStates.linkId, linkId))
      .all()
      .filter((row) => row.fileKind === 'ditaval')
      .filter((row) => !requested || requested.includes(row.sourcePath) || requested.includes(row.targetPath));

    if (states.length === 0) throw httpError(400, 'translation.syncPassthroughEmpty');

    const projectId = this.locks.projectIdForManual(target.rootDir, link.targetManualId);
    const baseCommit = await this.headOf(target.workDir);
    const targetHashes = await this.treeHashes(target.workDir);
    const result: SyncPassthroughResult = {
      synced: [],
      skippedLocked: [],
      skippedUnknown: [],
    };

    for (const state of states) {
      const content = await this.git.fileAtRevision(source.workDir, 'HEAD', state.sourcePath);
      if (content === null) {
        result.skippedUnknown.push(state.sourcePath);
        continue;
      }

      const existingLock = this.locks.find(projectId, link.targetBranch, state.targetPath);
      if (existingLock && existingLock.userId !== user.id) {
        result.skippedLocked.push(this.lockedSkip(state.targetPath, existingLock));
        continue;
      }
      const existsInTarget = targetHashes.has(state.targetPath);
      if (!existingLock) {
        try {
          await this.locks.checkout({
            workDir: target.workDir,
            projectRootDir: target.rootDir,
            filePath: state.targetPath,
            user,
            allowMissing: !existsInTarget,
          });
        } catch (err) {
          if (isHttpError(err) && err.statusCode === 409) {
            result.skippedLocked.push(
              this.lockedSkip(state.targetPath, this.locks.find(projectId, link.targetBranch, state.targetPath)),
            );
            continue;
          }
          throw err;
        }
      }

      this.drafts.upsertTextDraft({
        projectId,
        branch: link.targetBranch,
        filePath: state.targetPath,
        userId: user.id,
        op: existsInTarget ? 'edit' : 'create',
        content,
        baseCommit,
      });
      this.db
        .update(translationFileStates)
        .set({ status: 'draft_ready', updatedAt: Date.now() })
        .where(eq(translationFileStates.id, state.id))
        .run();
      result.synced.push(state.targetPath);
    }

    return result;
  }

  /**
   * Resolves rows whose source file was deleted upstream.
   *
   * - `keep_target` dismisses the row and leaves the (still useful) translated file alone;
   * - `stage_delete` marks the translated target deleted in the caller's Draft Overlay so the
   *   deletion lands with the next check-in. A target file that already disappeared from the
   *   target `HEAD` just drops its tracking row.
   */
  async resolveDeletedFiles(
    linkId: string,
    input: { paths: string[]; action: ResolveDeletedAction },
    user: IdentityUser,
  ): Promise<ResolveDeletedResult> {
    if (user.role === 'viewer') throw httpError(403, 'translation.viewerForbidden');
    const link = readLinkRow(this.db, linkId);
    const wanted = new Set(input.paths.map((entry) => assertSafePath(entry)).filter(Boolean));
    if (wanted.size === 0) throw httpError(400, 'translation.resolveDeletedEmpty');

    const target = await this.resolveManualWorkDir(
      link.targetManualId,
      link.targetBranch,
      'translation.targetManualMissing',
    );
    const projectId = this.locks.projectIdForManual(target.rootDir, link.targetManualId);
    const targetHead = await this.headOf(target.workDir);
    const targetHashes = await this.treeHashes(target.workDir);

    const states = this.db
      .select()
      .from(translationFileStates)
      .where(
        and(
          eq(translationFileStates.linkId, linkId),
          eq(translationFileStates.status, 'source_deleted'),
        ),
      )
      .all()
      .filter((row) => wanted.has(row.sourcePath) || wanted.has(row.targetPath));

    const now = Date.now();
    const result: ResolveDeletedResult = {
      staged: [],
      dismissed: [],
      skippedLocked: [],
      skippedUnknown: [],
    };
    const matched = new Set<string>();

    for (const state of states) {
      matched.add(state.sourcePath);
      matched.add(state.targetPath);

      if (input.action === 'keep_target') {
        this.db.delete(translationFileStates).where(eq(translationFileStates.id, state.id)).run();
        result.dismissed.push(state.sourcePath);
        continue;
      }

      // Nothing to delete in git: the translated file is already gone from the target HEAD.
      if (!targetHashes.has(state.targetPath)) {
        this.db.delete(translationFileStates).where(eq(translationFileStates.id, state.id)).run();
        result.dismissed.push(state.sourcePath);
        continue;
      }

      const existingLock = this.locks.find(projectId, link.targetBranch, state.targetPath);
      if (existingLock && existingLock.userId !== user.id) {
        result.skippedLocked.push(this.lockedSkip(state.targetPath, existingLock));
        continue;
      }
      if (!existingLock) {
        try {
          await this.locks.checkout({
            workDir: target.workDir,
            projectRootDir: target.rootDir,
            filePath: state.targetPath,
            user,
            allowMissing: false,
          });
        } catch (err) {
          if (isHttpError(err) && err.statusCode === 409) {
            result.skippedLocked.push(
              this.lockedSkip(state.targetPath, this.locks.find(projectId, link.targetBranch, state.targetPath)),
            );
            continue;
          }
          throw err;
        }
      }

      this.drafts.markDeleted({
        projectId,
        branch: link.targetBranch,
        filePath: state.targetPath,
        userId: user.id,
        baseCommit: targetHead,
        existsInBaseline: true,
      });
      this.db
        .update(translationFileStates)
        .set({ status: 'draft_ready', updatedAt: now })
        .where(eq(translationFileStates.id, state.id))
        .run();
      result.staged.push(state.targetPath);
    }

    for (const entry of wanted) {
      if (!matched.has(entry)) result.skippedUnknown.push(entry);
    }

    if (
      result.staged.length === 0 &&
      result.dismissed.length === 0 &&
      result.skippedLocked.length === 0
    ) {
      throw httpError(400, 'translation.resolveDeletedEmpty');
    }
    return result;
  }

  /**
   * Migrates `source_renamed` rows to the new source path in one click.
   *
   * The rename itself (moving the existing translation to the new path) is a Git operation that
   * only a check-in may perform, so this stages a Phase 13 `rename` draft in the caller's overlay
   * and lets `batchCheckin()` move `oldPath → newPath` atomically. Nothing is written into the
   * shared target `workDir`, and a file locked by another user is skipped, never stolen.
   *
   * `renamedFromPath` is kept until the check-in lands (`onTargetCheckinCommitted` clears it) so an
   * abandoned or failed migration can be retried from the same hint.
   */
  async resolveRenamedFiles(
    linkId: string,
    input: { paths: string[] },
    user: IdentityUser,
  ): Promise<ResolveRenamedResult> {
    if (user.role === 'viewer') throw httpError(403, 'translation.viewerForbidden');
    const link = readLinkRow(this.db, linkId);
    const wanted = new Set(input.paths.map((entry) => assertSafePath(entry)).filter(Boolean));
    if (wanted.size === 0) throw httpError(400, 'translation.resolveRenamedEmpty');

    const target = await this.resolveManualWorkDir(
      link.targetManualId,
      link.targetBranch,
      'translation.targetManualMissing',
    );
    const projectId = this.locks.projectIdForManual(target.rootDir, link.targetManualId);
    const targetHead = await this.headOf(target.workDir);
    const targetHashes = await this.treeHashes(target.workDir);

    const states = this.db
      .select()
      .from(translationFileStates)
      .where(
        and(
          eq(translationFileStates.linkId, linkId),
          eq(translationFileStates.status, 'source_renamed'),
        ),
      )
      .all()
      .filter((row) => wanted.has(row.sourcePath) || wanted.has(row.targetPath));

    const now = Date.now();
    const result: ResolveRenamedResult = {
      migrated: [],
      skippedLocked: [],
      skippedMissingSource: [],
      skippedUnknown: [],
    };
    const matched = new Set<string>();

    for (const state of states) {
      matched.add(state.sourcePath);
      matched.add(state.targetPath);

      const oldPath = state.renamedFromPath;
      const newPath = state.targetPath;
      // The old target is the file being moved: without it there is nothing to migrate. A target
      // that already exists at the new path means the rename was resolved by other means.
      if (
        !oldPath ||
        oldPath === newPath ||
        !targetHashes.has(oldPath) ||
        targetHashes.has(newPath)
      ) {
        result.skippedMissingSource.push(state.sourcePath);
        continue;
      }

      const fromLock = this.locks.find(projectId, link.targetBranch, oldPath);
      const toLock = this.locks.find(projectId, link.targetBranch, newPath);
      if (fromLock && fromLock.userId !== user.id) {
        result.skippedLocked.push(this.lockedSkip(oldPath, fromLock));
        continue;
      }
      if (toLock && toLock.userId !== user.id) {
        result.skippedLocked.push(this.lockedSkip(newPath, toLock));
        continue;
      }

      // A rename must own both sides, and `lockForRename` refuses to move a path the caller does
      // not hold (409 `locks.notCheckedOut`) — so a writer pressing "migrate" would never get past
      // it without checking the old file out first. Take the check-out here; `lockForRename` then
      // folds it into the destination lock.
      if (!fromLock) {
        try {
          await this.locks.checkout({
            workDir: target.workDir,
            projectRootDir: target.rootDir,
            filePath: oldPath,
            user,
            allowMissing: false,
          });
        } catch (err) {
          if (isHttpError(err) && err.statusCode === 409) {
            result.skippedLocked.push(
              this.lockedSkip(oldPath, this.locks.find(projectId, link.targetBranch, oldPath)),
            );
            continue;
          }
          throw err;
        }
      }

      try {
        await this.locks.lockForRename({
          projectId,
          branch: link.targetBranch,
          fromPath: oldPath,
          toPath: newPath,
          user,
          workDir: target.workDir,
          projectRootDir: target.rootDir,
        });
      } catch (err) {
        if (isHttpError(err) && err.statusCode === 409) {
          result.skippedLocked.push(
            this.lockedSkip(
              newPath,
              this.locks.find(projectId, link.targetBranch, newPath),
            ),
          );
          continue;
        }
        throw err;
      }

      // Reading the old target from the target `HEAD` keeps this a pure overlay operation: the
      // shared worktree is never touched before check-in.
      const releaseRenameLock = async () => {
        await this.locks
          .cancelCheckout({
            workDir: target.workDir,
            projectId,
            branch: link.targetBranch,
            filePath: newPath,
            user,
          })
          .catch(() => undefined);
      };

      if (state.fileKind === 'asset') {
        const buffer = await this.git.fileBufferAtRevision(target.workDir, 'HEAD', oldPath);
        if (!buffer) {
          await releaseRenameLock();
          result.skippedMissingSource.push(state.sourcePath);
          continue;
        }
        this.drafts.upsertBinaryDraft({
          projectId,
          branch: link.targetBranch,
          filePath: newPath,
          userId: user.id,
          op: 'rename',
          originalPath: oldPath,
          buffer,
          ext: path.posix.extname(newPath).toLowerCase(),
          baseCommit: targetHead,
        });
      } else {
        const content = await this.git.fileAtRevision(target.workDir, 'HEAD', oldPath);
        if (content === null) {
          await releaseRenameLock();
          result.skippedMissingSource.push(state.sourcePath);
          continue;
        }
        this.drafts.markRenamed({
          projectId,
          branch: link.targetBranch,
          fromPath: oldPath,
          toPath: newPath,
          userId: user.id,
          content,
          baseCommit: targetHead,
          existsInBaseline: true,
        });
      }

      this.db
        .update(translationFileStates)
        .set({ status: 'draft_ready', updatedAt: now })
        .where(eq(translationFileStates.id, state.id))
        .run();
      result.migrated.push(newPath);
    }

    for (const entry of wanted) {
      if (!matched.has(entry)) result.skippedUnknown.push(entry);
    }

    if (
      result.migrated.length === 0 &&
      result.skippedLocked.length === 0 &&
      result.skippedMissingSource.length === 0
    ) {
      throw httpError(400, 'translation.resolveRenamedEmpty');
    }
    return result;
  }

  /**
   * Advances the watermarks of already-translated files (a manually verified
   * `outdated_metadata_only` file, or a target file the reviewer approved).
   */
  async markSynced(
    linkId: string,
    paths: string[],
    user: IdentityUser,
  ): Promise<MarkSyncedResult> {
    if (user.role === 'viewer') throw httpError(403, 'translation.viewerForbidden');
    const link = readLinkRow(this.db, linkId);
    const source = await this.resolveManualWorkDir(
      link.sourceManualId,
      link.sourceBranch,
      'translation.sourceManualMissing',
    );
    const target = await this.resolveManualWorkDir(
      link.targetManualId,
      link.targetBranch,
      'translation.targetManualMissing',
    );

    const wanted = new Set(paths.map((entry) => assertSafePath(entry)).filter(Boolean));
    if (wanted.size === 0) throw httpError(400, 'translation.markSyncedEmpty');

    const sourceHead = await this.headOf(source.workDir);
    const targetHead = await this.headOf(target.workDir);
    const sourceHashes = await this.treeHashes(source.workDir);
    const targetHashes = await this.treeHashes(target.workDir);

    const rows = this.db
      .select()
      .from(translationFileStates)
      .where(eq(translationFileStates.linkId, linkId))
      .all()
      .filter((row) => wanted.has(row.sourcePath) || wanted.has(row.targetPath));

    const result: MarkSyncedResult = { marked: [], skippedUnknown: [], skippedMissingTarget: [] };
    const matched = new Set<string>();
    const now = Date.now();

    for (const row of rows) {
      matched.add(row.sourcePath);
      matched.add(row.targetPath);
      // "Already translated" means a target file actually exists in the target `HEAD`. Marking a
      // missing one synced is a lie the next scan has to undo (it has no blob to compare, so it
      // falls back to `untranslated`), which is exactly what made the badge flip after approval.
      if (!targetHashes.has(row.targetPath)) {
        result.skippedMissingTarget.push(row.sourcePath);
        continue;
      }
      const isXml =
        row.fileKind === 'topic' || row.fileKind === 'map' || row.fileKind === 'keydef_map';
      let fingerprint: string | null = null;
      if (isXml) {
        const content = await this.git.fileAtRevision(source.workDir, 'HEAD', row.sourcePath);
        fingerprint = content ? computeTranslatableDocumentFingerprint(content) : null;
      }
      this.db
        .update(translationFileStates)
        .set({
          status: 'synced',
          lastSourceCommit: sourceHead,
          lastSourceBlobHash: sourceHashes.get(row.sourcePath) ?? row.lastSourceBlobHash,
          lastSourceTranslatableHash: fingerprint ?? row.lastSourceTranslatableHash,
          lastTargetCommit: targetHead,
          lastTargetBlobHash: targetHashes.get(row.targetPath) ?? row.lastTargetBlobHash,
          // The source path is authoritative now; a stale rename source would follow the row.
          renamedFromPath: null,
          updatedAt: now,
        })
        .where(eq(translationFileStates.id, row.id))
        .run();
      result.marked.push(row.sourcePath);
    }

    for (const entry of wanted) {
      if (!matched.has(entry)) result.skippedUnknown.push(entry);
    }
    if (result.marked.length === 0) {
      throw httpError(
        400,
        result.skippedMissingTarget.length > 0
          ? 'translation.markSyncedTargetMissing'
          : 'translation.markSyncedEmpty',
      );
    }
    return result;
  }

  /** Convenience for `GET /api/translation/links/:id` style summaries. */
  countLinkFiles(linkId: string) {
    const rows = this.db
      .select({ status: translationFileStates.status })
      .from(translationFileStates)
      .where(eq(translationFileStates.linkId, linkId))
      .all();
    return countFileStatuses(rows);
  }

  /** Narrowed link row accessor shared with the routes (404 when the link vanished). */
  readLink(linkId: string): TranslationLinkRow {
    return readLinkRow(this.db, linkId);
  }
}
