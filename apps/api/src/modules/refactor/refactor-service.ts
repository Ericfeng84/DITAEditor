import { createHash } from 'node:crypto';
import {
  planElementIdRenameRefactor,
  planFileRenameRefactor,
  planKeyRenameRefactor,
  type RefactorEditItem,
  type RefactorFileChange,
  type RefactorPlan,
  type RefactorRequest,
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
  removeLockSync,
  upsertLockSync,
  type LockConflict,
  type LockStatus,
} from '../locks/draft-lock-writes.js';
import type { Phase23Scope } from '../overlay-scope.js';
import {
  fileExistsInOverlay,
  readBinaryAssetWithOverlay,
  type OverlayScope,
} from '../files/overlay-workspace.js';
import { resolveSafeWorkspacePath } from '../files/workspace-fs.js';

/** Discriminated refactor request accepted by the HTTP layer (already path-safe). */
export type RefactorRequestInput = RefactorRequest;

export interface RefactorAffectedFile {
  filePath: string;
  /** Target path for a `rename-file` primary change. */
  newFilePath?: string;
  role: RefactorFileChange['role'];
  isBinary: boolean;
  /** Full pre-change XML so the dialog can render a side-by-side `DiffViewer`. */
  beforeXml: string;
  /** Full post-change XML the client would apply. */
  afterXml: string;
  /** Per-attribute edits (`line`, `column`, `tagName`, `attrName`, old → new value, reason). */
  edits: RefactorEditItem[];
  editCount: number;
  baseHash: string;
  wellFormed: boolean;
  xmlError?: XmlParseError;
  lockStatus: LockStatus;
  lockedBy?: { userId: string; userName: string };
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

export interface RefactorApplyInput {
  request: RefactorRequestInput;
  /** Optimistic-concurrency guard keyed by the *current* (pre-change) file path. */
  expectedHashes?: Record<string, string>;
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

export interface RefactorServiceOptions {
  db: DitaDatabase;
  drafts: DraftService;
  locks: LockService;
  audit?: VersionAuditService;
  git?: GitManager;
}

interface PreparedChange {
  change: RefactorFileChange;
  existsInBaseline: boolean;
}

/**
 * Phase 23 structural refactors (file rename, key rename, id rename) over the caller's
 * **User Overlay**.
 *
 * Every write is a draft write: `file_locks` rows are acquired/refreshed, `working_drafts` rows are
 * upserted (or the primary file is moved through `markRenamed`, binary assets included) and one
 * `version_audit_logs` row records the operation — all inside a single SQLite transaction. The
 * shared branch `workDir` is never touched, so it stays clean at Git `HEAD` (Phase 13 invariant).
 */
export class RefactorService {
  private readonly db: DitaDatabase;
  private readonly drafts: DraftService;
  private readonly locks: LockService;
  private readonly audit?: VersionAuditService;
  private readonly git?: GitManager;

  constructor(options: RefactorServiceOptions) {
    this.db = options.db;
    this.drafts = options.drafts;
    this.locks = options.locks;
    this.audit = options.audit;
    this.git = options.git;
  }

  private overlayOf(scope: Phase23Scope): OverlayScope {
    return { projectId: scope.projectId, branch: scope.branch, userId: scope.user.id };
  }

  /** Read-only preview: plan on `User Overlay`, annotate locks, never write. */
  async preview(
    scope: Phase23Scope,
    request: RefactorRequestInput,
  ): Promise<RefactorPreviewResult> {
    const plan = await this.buildPlan(scope, request);
    return this.describePlan(scope, plan);
  }

  /**
   * Atomic apply. The plan is recomputed server-side so a stale client cannot smuggle a plan that
   * no longer matches the workspace, and every gate (blocking errors, well-formedness, foreign
   * locks, optimistic hashes) runs before the first write.
   */
  async apply(scope: Phase23Scope, input: RefactorApplyInput): Promise<RefactorApplyResult> {
    const request = input.request;
    const plan = await this.buildPlan(scope, request);
    if (plan.blockingErrors.length > 0) {
      throw httpError(
        409,
        'refactor.blocked',
        { count: plan.blockingErrors.length, reason: plan.blockingErrors[0] ?? '' },
        { code: 'refactor.blockingErrors', blockingErrors: plan.blockingErrors },
      );
    }
    const malformed = plan.changes.filter((change) => !change.wellFormed);
    if (malformed.length > 0) {
      throw httpError(
        422,
        'refactor.malformedOutput',
        { count: malformed.length, files: malformed.map((change) => change.filePath).join(', ') },
        {
          code: 'refactor.malformedOutput',
          xmlErrors: malformed
            .map((change) => ({ filePath: change.filePath, xmlError: change.xmlError }))
            .filter((entry): entry is { filePath: string; xmlError: XmlParseError } =>
              Boolean(entry.xmlError),
            ),
        },
      );
    }
    if (plan.changes.length === 0) {
      return {
        kind: plan.kind,
        appliedPaths: [],
        autoLockedPaths: [],
        updatedHashes: {},
        preservedIndirectCount: plan.preservedIndirectCount,
        warnings: plan.warnings,
      };
    }

    const overlay = this.overlayOf(scope);
    const owner = { projectId: scope.projectId, branch: scope.branch, userId: scope.user.id };
    const primary = plan.changes.find((change) => change.role === 'primary') ?? null;
    const rootDir = scope.workspace.getRootDir();
    // Both ends of a rename are normalized once and reused everywhere (locks, `markRenamed`,
    // audit, response) so a client sending `./guides/new.dita` cannot lock one path and write
    // another.
    const renameSource =
      request.kind === 'rename-file'
        ? (await resolveSafeWorkspacePath(rootDir, request.fromPath)).posixPath
        : null;
    const renameTarget =
      request.kind === 'rename-file'
        ? (await resolveSafeWorkspacePath(rootDir, request.toPath)).posixPath
        : null;

    // 1. Path safety for every affected path (and both ends of a rename).
    const lockPaths: string[] = [];
    const lockPathSet = new Set<string>();
    const addLockPath = (filePath: string): void => {
      if (lockPathSet.has(filePath)) return;
      lockPathSet.add(filePath);
      lockPaths.push(filePath);
    };
    const prepared: PreparedChange[] = [];
    for (const change of plan.changes) {
      const safe = await resolveSafeWorkspacePath(rootDir, change.filePath);
      if (change.newFilePath) {
        const safeTarget = await resolveSafeWorkspacePath(rootDir, change.newFilePath);
        addLockPath(safeTarget.posixPath);
      }
      const info = await fileExistsInOverlay(scope.workspace, this.drafts, overlay, safe.posixPath);
      if (!info.exists && !change.isBinary) {
        throw httpError(404, 'refactor.fileNotFound', { path: safe.posixPath });
      }
      prepared.push({ change: { ...change, filePath: safe.posixPath }, existsInBaseline: info.existsInBaseline });
      addLockPath(safe.posixPath);
    }
    if (renameSource) addLockPath(renameSource);
    if (renameTarget) addLockPath(renameTarget);

    // 2. Optimistic hashes: compare against the current overlay content the plan was built from.
    const expectedHashes = input.expectedHashes ?? {};
    const staleFiles: Array<{ filePath: string; currentHash: string; serverContent: string }> = [];
    for (const entry of prepared) {
      const expected = expectedHashes[entry.change.filePath];
      // Binary changes never carry a text hash (`beforeXml` is empty), so an empty/absent
      // expectation must not be compared against `computeContentHash('')`.
      if (entry.change.isBinary || !expected) continue;
      const currentHash = computeContentHash(entry.change.beforeXml);
      if (currentHash !== expected) {
        staleFiles.push({
          filePath: entry.change.filePath,
          currentHash,
          serverContent: entry.change.beforeXml,
        });
      }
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

    // 3. Foreign locks: all-or-nothing, for every role (`admin` included).
    const conflicts = collectLockConflicts(this.locks, owner, lockPaths);
    if (conflicts.length > 0) {
      throw httpError(
        409,
        'refactor.lockedByOther',
        { count: conflicts.length, files: conflicts.map((entry) => entry.filePath).join(', ') },
        { code: 'refactor.lockConflicts', lockConflicts: conflicts },
      );
    }

    // 4. Binary primary needs its bytes before the (synchronous) transaction opens.
    const binaryPrimary =
      primary && primary.isBinary && renameSource
        ? await readBinaryAssetWithOverlay(scope.workspace, this.drafts, overlay, primary.filePath)
        : null;
    const primaryPrepared =
      prepared.find((entry) => entry.change.role === 'primary') ?? null;
    const fromDraft = renameSource
      ? this.drafts.getUserDraft(scope.projectId, scope.branch, scope.user.id, renameSource)
      : null;
    const fromWasCreateOnly = fromDraft?.op === 'create';
    const baseCommit = await this.baseCommitFor(scope);

    // 5. One SQLite transaction: locks + drafts + audit.
    const autoLockedPaths: string[] = [];
    const updatedHashes: Record<string, string> = {};
    this.db.transaction((tx) => {
      for (const filePath of lockPaths) {
        const autoLocked = upsertLockSync(tx, { ...owner, filePath, locks: this.locks });
        if (autoLocked) autoLockedPaths.push(filePath);
      }
      if (primary && renameTarget) {
        this.drafts.markRenamed({
          projectId: scope.projectId,
          branch: scope.branch,
          userId: scope.user.id,
          fromPath: primary.filePath,
          toPath: renameTarget,
          content: binaryPrimary ? null : primary.afterXml,
          baseCommit,
          existsInBaseline: primaryPrepared?.existsInBaseline ?? false,
          ...(binaryPrimary
            ? { binaryBuffer: binaryPrimary.buffer, binaryExt: binaryPrimary.ext }
            : {}),
        });
        if (fromWasCreateOnly) {
          removeLockSync(tx, { ...owner, filePath: primary.filePath });
          const index = autoLockedPaths.indexOf(primary.filePath);
          if (index >= 0) autoLockedPaths.splice(index, 1);
        }
        // The client re-opens the renamed tab at its NEW path, so the hash must be keyed there;
        // binary bytes are hashed raw (never through a UTF-8 decode).
        updatedHashes[renameTarget] = binaryPrimary
          ? createHash('sha256').update(binaryPrimary.buffer).digest('hex').slice(0, 16)
          : computeContentHash(primary.afterXml);
      }
      // A `rename-file` primary was already materialised by `markRenamed`; every other change
      // (including the definition-holding primary of a key/id rename) is a plain text draft.
      const renamedPrimaryPath = primary && renameTarget ? primary.filePath : null;
      for (const entry of prepared) {
        if (renamedPrimaryPath !== null && entry.change.filePath === renamedPrimaryPath) continue;
        this.drafts.upsertTextDraft({
          projectId: scope.projectId,
          branch: scope.branch,
          userId: scope.user.id,
          filePath: entry.change.filePath,
          op: entry.existsInBaseline ? 'edit' : 'create',
          content: entry.change.afterXml,
          baseCommit,
        });
        updatedHashes[entry.change.filePath] = computeContentHash(entry.change.afterXml);
      }
      this.audit?.record({
        projectId: scope.projectId,
        branch: scope.branch,
        actorId: scope.user.id,
        action: 'refactor',
        targetPath: renameSource ?? primary?.filePath ?? plan.changes[0]?.filePath ?? null,
        details: {
          kind: plan.kind,
          request:
            renameSource && renameTarget
              ? { ...request, fromPath: renameSource, toPath: renameTarget }
              : request,
          files: prepared.map((entry) => entry.change.filePath),
          newFiles: plan.changes
            .filter((change) => change.newFilePath)
            .map((change) => change.newFilePath as string),
          autoLockedPaths,
          preservedIndirectCount: plan.preservedIndirectCount,
          warnings: plan.warnings,
        },
      });
    });
    this.drafts.bumpDraftRev(scope.projectId, scope.branch, scope.user.id);

    return {
      kind: plan.kind,
      appliedPaths: prepared.map((entry) => entry.change.filePath),
      autoLockedPaths,
      ...(renameSource && renameTarget
        ? { renamed: { fromPath: renameSource, toPath: renameTarget, isBinary: Boolean(primary?.isBinary) } }
        : {}),
      updatedHashes,
      preservedIndirectCount: plan.preservedIndirectCount,
      warnings: plan.warnings,
    };
  }

  private async buildPlan(scope: Phase23Scope, request: RefactorRequestInput): Promise<RefactorPlan> {
    const snapshot = await scope.indexer.getEffectiveIndexSnapshot(scope.branch, scope.user.id);
    const index = snapshot.index;
    switch (request.kind) {
      case 'rename-file': {
        const rootDir = scope.workspace.getRootDir();
        const from = await resolveSafeWorkspacePath(rootDir, request.fromPath);
        const to = await resolveSafeWorkspacePath(rootDir, request.toPath);
        return planFileRenameRefactor(
          index,
          {
            kind: 'rename-file',
            fromPath: from.posixPath,
            toPath: to.posixPath,
            rootMapPath: request.rootMapPath ?? null,
          },
          { assetPaths: snapshot.assetPaths },
        );
      }
      case 'rename-key':
        return planKeyRenameRefactor(index, {
          kind: 'rename-key',
          oldKey: request.oldKey,
          newKey: request.newKey,
          ...(request.keyscope === undefined ? {} : { keyscope: request.keyscope }),
          rootMapPath: request.rootMapPath ?? null,
        });
      case 'rename-id': {
        const rootDir = scope.workspace.getRootDir();
        const file = await resolveSafeWorkspacePath(rootDir, request.filePath);
        return planElementIdRenameRefactor(index, {
          kind: 'rename-id',
          filePath: file.posixPath,
          oldId: request.oldId,
          newId: request.newId,
          targetKind: request.targetKind,
          ...(request.topicId === undefined ? {} : { topicId: request.topicId }),
          rootMapPath: request.rootMapPath ?? null,
        });
      }
    }
  }

  private describePlan(scope: Phase23Scope, plan: RefactorPlan): RefactorPreviewResult {
    const affectedFiles: RefactorAffectedFile[] = plan.changes.map((change) => {
      const lock = this.locks.find(scope.projectId, scope.branch, change.filePath);
      const status = lockStatusOf(lock, scope.user.id);
      return {
        filePath: change.filePath,
        ...(change.newFilePath ? { newFilePath: change.newFilePath } : {}),
        role: change.role,
        isBinary: Boolean(change.isBinary),
        beforeXml: change.beforeXml,
        afterXml: change.afterXml,
        edits: change.edits,
        editCount: change.edits.length,
        baseHash: change.isBinary ? '' : computeContentHash(change.beforeXml),
        wellFormed: change.wellFormed,
        ...(change.xmlError ? { xmlError: change.xmlError } : {}),
        lockStatus: status,
        ...(status === 'locked-by-other' && lock
          ? { lockedBy: { userId: lock.userId, userName: lock.userName } }
          : {}),
      };
    });
    const lockTargets = new Set<string>();
    for (const change of plan.changes) {
      lockTargets.add(change.filePath);
      if (change.newFilePath) lockTargets.add(change.newFilePath);
    }
    const lockConflicts = collectLockConflicts(this.locks, this.ownerOf(scope), lockTargets);
    return {
      kind: plan.kind,
      canApply: plan.canApply && lockConflicts.length === 0,
      blockingErrors: plan.blockingErrors,
      warnings: plan.warnings,
      notes: plan.notes,
      preservedIndirectCount: plan.preservedIndirectCount,
      lockConflicts,
      affectedFiles,
    };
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
