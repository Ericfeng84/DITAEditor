import {
  checkXmlWellFormed,
  planWorkspaceReplace,
  searchWorkspace,
  type WorkspaceSearchQuery,
  type WorkspaceSearchResult,
  type XmlParseError,
} from '@dita/core';
import type { DitaDatabase } from '../../db/client.js';
import { httpError } from '../errors.js';
import type { GitManager } from '../git/git-manager.js';
import type { VersionAuditService } from '../git/audit-service.js';
import { computeContentHash, type DraftService } from '../locks/draft-service.js';
import type { LockService } from '../locks/lock-service.js';
import {
  collectLockConflicts,
  lockStatusOf,
  upsertLockSync,
  type LockConflict,
  type LockStatus,
} from '../locks/draft-lock-writes.js';
import type { Phase23Scope } from '../overlay-scope.js';
import { fileExistsInOverlay, readFileWithOverlay } from '../files/overlay-workspace.js';
import { resolveSafeWorkspacePath } from '../files/workspace-fs.js';

export type { LockConflict, LockStatus };

export interface ReplacePreviewFile {
  filePath: string;
  beforeXml: string;
  afterXml: string;
  matchCount: number;
  replacedMatchIds: string[];
  baseHash: string;
  wellFormed: boolean;
  xmlError?: XmlParseError;
  lockStatus: LockStatus;
  lockedBy?: { userId: string; userName: string };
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

export interface ReplaceApplyInput {
  files: ReplaceApplyFileInput[];
  skipLockedByOthers?: boolean;
  rootMapPath?: string | null;
}

export interface ReplaceApplyResult {
  appliedPaths: string[];
  autoLockedPaths: string[];
  skippedLockedByOthers: string[];
  lockConflicts: LockConflict[];
  contentHashes: Record<string, string>;
}

export interface SearchServiceOptions {
  db: DitaDatabase;
  drafts: DraftService;
  locks: LockService;
  audit?: VersionAuditService;
  git?: GitManager;
}

interface CheckedFile {
  filePath: string;
  afterXml: string;
  beforeXml: string;
  currentHash: string;
  existsInBaseline: boolean;
}

/**
 * Phase 23 workspace search & batch replace over the caller's **personal draft overlay**.
 *
 * Reads (`query`, `preview`) never write anything. `apply` is the single write path: it
 * auto-checks-out every unlocked target, upserts one `working_drafts` row per file and appends
 * one `version_audit_logs` row — all inside **one SQLite transaction** — and never touches the
 * shared branch `workDir`, which stays clean at Git `HEAD` (Phase 13 invariant).
 */
export class SearchService {
  private readonly db: DitaDatabase;
  private readonly drafts: DraftService;
  private readonly locks: LockService;
  private readonly audit?: VersionAuditService;
  private readonly git?: GitManager;

  constructor(options: SearchServiceOptions) {
    this.db = options.db;
    this.drafts = options.drafts;
    this.locks = options.locks;
    this.audit = options.audit;
    this.git = options.git;
  }

  private overlayOf(scope: Phase23Scope) {
    return { projectId: scope.projectId, branch: scope.branch, userId: scope.user.id };
  }

  /** Read-only workspace search over the caller's `User Overlay`. */
  async query(scope: Phase23Scope, query: WorkspaceSearchQuery): Promise<WorkspaceSearchResult> {
    const snapshot = await scope.indexer.getEffectiveIndexSnapshot(scope.branch, scope.user.id);
    return searchWorkspace(snapshot.index, query);
  }

  /**
   * Read-only replacement preview: every match is rewritten in memory only, each generated
   * document is re-checked for well-formedness, and the live lock owner is reported per file so
   * the UI can warn before applying.
   */
  async preview(
    scope: Phase23Scope,
    query: WorkspaceSearchQuery,
    replacement: string,
    selectedMatchIds?: readonly string[],
  ): Promise<ReplacePreviewResponse> {
    const snapshot = await scope.indexer.getEffectiveIndexSnapshot(scope.branch, scope.user.id);
    const plan = planWorkspaceReplace(snapshot.index, query, replacement, selectedMatchIds);
    const files: ReplacePreviewFile[] = plan.files.map((file) => {
      const lock = this.locks.find(scope.projectId, scope.branch, file.filePath);
      const status = lockStatusOf(lock, scope.user.id);
      return {
        filePath: file.filePath,
        beforeXml: file.beforeXml,
        afterXml: file.afterXml,
        matchCount: file.matchCount,
        replacedMatchIds: file.replacedMatchIds,
        baseHash: computeContentHash(file.beforeXml),
        wellFormed: file.wellFormed,
        ...(file.xmlError ? { xmlError: file.xmlError } : {}),
        lockStatus: status,
        ...(status === 'locked-by-other' && lock
          ? { lockedBy: { userId: lock.userId, userName: lock.userName } }
          : {}),
      };
    });
    const lockConflicts = this.conflictsFor(
      scope,
      files.filter((file) => file.lockStatus === 'locked-by-other').map((file) => file.filePath),
    );
    return {
      mode: plan.mode,
      replacement: plan.replacement,
      totalReplacements: plan.totalReplacements,
      wellFormed: plan.wellFormed,
      canApply: plan.wellFormed && lockConflicts.length === 0,
      warnings: plan.warnings,
      files,
      lockConflicts,
    };
  }

  /**
   * Atomic batch replace. All pre-flight checks (path safety, XML well-formedness, foreign locks,
   * optimistic hashes) run **before** anything is written, then one SQLite transaction acquires
   * the locks, writes the drafts and records the audit row.
   */
  async apply(scope: Phase23Scope, input: ReplaceApplyInput): Promise<ReplaceApplyResult> {
    if (input.files.length === 0) {
      throw httpError(400, 'search.filesRequired');
    }
    const overlay = this.overlayOf(scope);
    const rootDir = scope.workspace.getRootDir();

    // 1. Path safety + duplicate rejection.
    const targets: Array<{ posixPath: string; afterXml: string; expectedHash?: string }> = [];
    const seen = new Set<string>();
    for (const file of input.files) {
      const safe = await resolveSafeWorkspacePath(rootDir, file.filePath);
      if (seen.has(safe.posixPath)) {
        throw httpError(409, 'search.duplicatePath', { path: safe.posixPath });
      }
      seen.add(safe.posixPath);
      targets.push({
        posixPath: safe.posixPath,
        afterXml: file.afterXml,
        ...(file.expectedHash === undefined ? {} : { expectedHash: file.expectedHash }),
      });
    }

    // 2. Every generated document must be well-formed before any write happens.
    const xmlErrors: Array<{ filePath: string; xmlError: XmlParseError }> = [];
    for (const target of targets) {
      const check = checkXmlWellFormed(target.afterXml);
      if (!check.ok) xmlErrors.push({ filePath: target.posixPath, xmlError: check.error });
    }
    if (xmlErrors.length > 0) {
      throw httpError(
        422,
        'search.replaceMalformedXml',
        { count: xmlErrors.length, files: xmlErrors.map((entry) => entry.filePath).join(', ') },
        { code: 'search.malformedXml', xmlErrors },
      );
    }

    // 3. Read current overlay state, live locks and optimistic hashes.
    const checked: CheckedFile[] = [];
    const staleFiles: Array<{
      filePath: string;
      currentHash: string;
      serverContent: string;
    }> = [];
    for (const target of targets) {
      const info = await fileExistsInOverlay(scope.workspace, this.drafts, overlay, target.posixPath);
      if (!info.exists) {
        // A batch replace only ever edits existing drafts/baseline files.
        throw httpError(404, 'search.fileNotFound', { path: target.posixPath });
      }
      const current = await readFileWithOverlay(
        scope.workspace,
        this.drafts,
        overlay,
        target.posixPath,
      );
      if (target.expectedHash !== undefined && target.expectedHash !== current.contentHash) {
        staleFiles.push({
          filePath: target.posixPath,
          currentHash: current.contentHash,
          serverContent: current.content,
        });
        continue;
      }
      checked.push({
        filePath: target.posixPath,
        afterXml: target.afterXml,
        beforeXml: current.content,
        currentHash: current.contentHash,
        existsInBaseline: info.existsInBaseline,
      });
    }
    if (staleFiles.length > 0) {
      const first = staleFiles[0]!;
      throw httpError(
        409,
        'files.staleContent',
        { path: first.filePath },
        {
          code: 'files.staleContent',
          path: first.filePath,
          currentHash: first.currentHash,
          serverContent: first.serverContent,
          staleFiles,
        },
      );
    }

    // 4. Foreign locks: never overwrite another user's active lock, for ANY role (admin included).
    const conflicts = this.conflictsFor(scope, checked.map((file) => file.filePath));
    const conflictPaths = new Set(conflicts.map((conflict) => conflict.filePath));
    if (conflicts.length > 0 && input.skipLockedByOthers !== true) {
      throw httpError(
        409,
        'search.lockedByOther',
        { count: conflicts.length, files: conflicts.map((entry) => entry.filePath).join(', ') },
        { code: 'search.lockConflicts', lockConflicts: conflicts },
      );
    }
    const writable = checked.filter((file) => !conflictPaths.has(file.filePath));
    const skipped = checked
      .filter((file) => conflictPaths.has(file.filePath))
      .map((file) => file.filePath);

    // 5. One SQLite transaction: locks + drafts + audit. `baseCommit` is read before it opens
    //    because better-sqlite3 transaction callbacks must stay synchronous.
    const baseCommit = await this.baseCommitFor(scope);
    const autoLockedPaths: string[] = [];
    if (writable.length > 0) {
      this.db.transaction((tx) => {
        for (const file of writable) {
          const autoLocked = upsertLockSync(tx, {
            projectId: scope.projectId,
            branch: scope.branch,
            filePath: file.filePath,
            userId: scope.user.id,
            locks: this.locks,
          });
          if (autoLocked) autoLockedPaths.push(file.filePath);
          this.drafts.upsertTextDraft({
            projectId: scope.projectId,
            branch: scope.branch,
            filePath: file.filePath,
            userId: scope.user.id,
            op: file.existsInBaseline ? 'edit' : 'create',
            content: file.afterXml,
            baseCommit,
          });
        }
        this.audit?.record({
          projectId: scope.projectId,
          branch: scope.branch,
          actorId: scope.user.id,
          action: 'batch_replace',
          targetPath: writable[0]?.filePath ?? null,
          details: {
            fileCount: writable.length,
            paths: writable.map((file) => file.filePath),
            autoLockedPaths,
            skippedLockedByOthers: skipped,
            replacedBytes: writable.reduce((total, file) => total + file.beforeXml.length, 0),
            rootMapPath: input.rootMapPath ?? null,
          },
        });
      });
      this.drafts.bumpDraftRev(scope.projectId, scope.branch, scope.user.id);
    }

    return {
      appliedPaths: writable.map((file) => file.filePath),
      autoLockedPaths,
      skippedLockedByOthers: skipped,
      lockConflicts: conflicts,
      contentHashes: Object.fromEntries(
        writable.map((file) => [file.filePath, computeContentHash(file.afterXml)]),
      ),
    };
  }

  private conflictsFor(scope: Phase23Scope, filePaths: readonly string[]): LockConflict[] {
    return collectLockConflicts(this.locks, this.ownerOf(scope), filePaths);
  }

  private ownerOf(scope: Phase23Scope) {
    return { projectId: scope.projectId, branch: scope.branch, userId: scope.user.id };
  }

  private async baseCommitFor(scope: Phase23Scope): Promise<string | null> {
    if (!this.git) return null;
    try {
      return await this.git.headCommit(scope.workDir);
    } catch {
      return null;
    }
  }
}
