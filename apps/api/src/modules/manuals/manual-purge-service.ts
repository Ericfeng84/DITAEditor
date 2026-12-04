import { existsSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { and, count, eq, inArray, or, type SQL } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { DitaDatabase } from '../../db/client.js';
import {
  aiUsageLogs,
  fileLocks,
  glossaries,
  glossaryTerms,
  glossaryTranslations,
  ingestJobs,
  lockBackups,
  manualPublishProfiles,
  manuals,
  publishJobs,
  repositories,
  reviewReplies,
  reviewThreads,
  topicAssignments,
  translationFileStates,
  translationItems,
  translationJobs,
  translationLinks,
  users,
  versionAuditLogs,
  workingDrafts,
  type ManualRow,
} from '../../db/schema.js';
import { httpError, isHttpError } from '../errors.js';
import { repositoryIdFor, type GitManager } from '../git/git-manager.js';
import type { IdentityUser } from '../identity/identity-service.js';
import type { WorkspaceManager } from '../files/workspace-fs.js';
import type { DraftService } from '../locks/draft-service.js';
import type { PublishService } from '../publish/publish-service.js';
import type { IngestService } from '../ingest/ingest-service.js';
import { readManualIdMarker, type ManualRegistryService } from './manual-registry-service.js';

export type ManualPurgeBlockedReason =
  | 'builtin'
  | 'unsafePath'
  | 'externalPath'
  | 'runningJobs';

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
    draftOwners: Array<{ userId: string; displayName: string; count: number }>;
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
  warnings: string[];
}

export interface ManualPurgeInput {
  confirmName: string;
  allowExternalPath?: boolean;
}

export interface ManualPurgeServiceOptions {
  db: DitaDatabase;
  registry: ManualRegistryService;
  /** The legacy `workspaces.json` manager, used to drop the purged path entirely. */
  repoRootManager: WorkspaceManager;
  drafts: DraftService;
  publish: PublishService;
  ingest: IngestService;
  git: GitManager;
  importsRootDir: string;
  defaultRootDir: string;
  worktreesRootDir: string;
  publishRootDir: string;
  ingestRootDir: string;
  draftAssetsRootDir: string;
  /** Overrides the home directory rejected as an unsafe purge target (tests). */
  homeDir?: string;
}

const TERMINAL_INGEST_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent}${path.sep}`);
}

/**
 * Phase 18 — admin-only physical manual deletion.
 *
 * This is deliberately *not* `ManualRegistryService.remove()`: safe removal only drops the
 * registration, while a purge deletes the directory, every linked worktree, and all operational
 * SQLite rows (locks, drafts, publish artifacts, ingest staging, translation links, glossaries).
 * The target folder is atomically renamed into a quarantine directory before the DB transaction,
 * so a failed transaction can restore it instead of leaving "directory gone but row still there".
 */
export class ManualPurgeService {
  private readonly db: DitaDatabase;
  private readonly registry: ManualRegistryService;
  private readonly repoRootManager: WorkspaceManager;
  private readonly drafts: DraftService;
  private readonly publish: PublishService;
  private readonly ingest: IngestService;
  private readonly git: GitManager;
  private readonly importsRootDir: string;
  private readonly defaultRootDir: string;
  private readonly worktreesRootDir: string;
  private readonly publishRootDir: string;
  private readonly ingestRootDir: string;
  private readonly draftAssetsRootDir: string;
  private readonly homeDir: string;

  constructor(options: ManualPurgeServiceOptions) {
    this.db = options.db;
    this.registry = options.registry;
    this.repoRootManager = options.repoRootManager;
    this.drafts = options.drafts;
    this.publish = options.publish;
    this.ingest = options.ingest;
    this.git = options.git;
    this.importsRootDir = path.resolve(options.importsRootDir);
    this.defaultRootDir = path.resolve(options.defaultRootDir);
    this.worktreesRootDir = path.resolve(options.worktreesRootDir);
    this.publishRootDir = path.resolve(options.publishRootDir);
    this.ingestRootDir = path.resolve(options.ingestRootDir);
    this.draftAssetsRootDir = path.resolve(options.draftAssetsRootDir);
    this.homeDir = path.resolve(options.homeDir ?? os.homedir());
  }

  // ------------------------------------------------------------------------------------------
  // Preview (read-only)
  // ------------------------------------------------------------------------------------------

  async preview(manualId: string, user: IdentityUser): Promise<ManualPurgePreview> {
    if (user.role !== 'admin') throw httpError(403, 'manuals.adminOnlyPurge');
    const row = await this.registry.requireRow(manualId);
    const { projectIds, realRoot } = await this.projectIdsFor(row);
    const exists = await stat(realRoot).then((info) => info.isDirectory()).catch(() => false);
    const externalPath = this.isExternal(realRoot);

    const publishRows = this.db
      .select()
      .from(publishJobs)
      .where(inArray(publishJobs.projectId, projectIds))
      .all();
    const ingestRows = this.db
      .select()
      .from(ingestJobs)
      .where(this.ingestScope(manualId))
      .all();
    const runningPublishJobs = publishRows.filter(
      (job) => job.status === 'queued' || job.status === 'running',
    ).length;
    const activeIngestJobs = ingestRows.filter(
      (job) => !TERMINAL_INGEST_STATUSES.has(job.status),
    ).length;

    const ownerRows = this.db
      .select({
        userId: workingDrafts.userId,
        displayName: users.displayName,
        total: count(),
      })
      .from(workingDrafts)
      .leftJoin(users, eq(users.id, workingDrafts.userId))
      .where(inArray(workingDrafts.projectId, projectIds))
      .groupBy(workingDrafts.userId)
      .all();

    // `externalPath` is a consent gate, not a hard refusal: the dialog shows an opt-in checkbox,
    // so it reports the reason while keeping `canPurge` true. Running jobs are likewise only a
    // warning here — the purge cancels them first and answers 409 only when they refuse to stop —
    // so only `builtin` and `unsafePath` actually block the action.
    const blockedReason: ManualPurgeBlockedReason | null =
      row.isBuiltin === 1
        ? 'builtin'
        : this.isUnsafe(realRoot)
          ? 'unsafePath'
          : externalPath
            ? 'externalPath'
            : runningPublishJobs + activeIngestJobs > 0
              ? 'runningJobs'
              : null;
    const canPurge = blockedReason !== 'builtin' && blockedReason !== 'unsafePath';

    const worktreeParent = path.join(
      this.worktreesRootDir,
      `${path.basename(row.rootDir).replace(/[^A-Za-z0-9._-]+/g, '-')}-${repositoryIdFor(row.rootDir)}`,
    );

    return {
      manual: {
        id: row.id,
        name: row.name,
        rootDir: row.rootDir,
        isBuiltin: row.isBuiltin === 1,
        exists,
      },
      canPurge,
      blockedReason,
      externalPath,
      paths: {
        rootDir: row.rootDir,
        worktreesRootDir: existsSync(worktreeParent) ? worktreeParent : null,
        publishJobDirs: [
          ...new Set(
            publishRows.map((job) =>
              job.logPath ? path.dirname(job.logPath) : path.join(this.publishRootDir, 'jobs', job.id),
            ),
          ),
        ],
        ingestDirs: ingestRows.map((job) => this.ingest.stagingDirFor(job.id)),
      },
      counts: {
        activeAssignments: this.countRows(
          topicAssignments,
          and(
            eq(topicAssignments.manualId, manualId),
            inArray(topicAssignments.status, ['pending', 'in_progress']),
          ),
        ),
        assignments: this.countRows(topicAssignments, eq(topicAssignments.manualId, manualId)),
        fileLocks: this.countRows(fileLocks, inArray(fileLocks.projectId, projectIds)),
        drafts: this.countRows(workingDrafts, inArray(workingDrafts.projectId, projectIds)),
        draftOwners: ownerRows.map((owner) => ({
          userId: owner.userId,
          displayName: owner.displayName ?? owner.userId,
          count: Number(owner.total),
        })),
        publishJobs: publishRows.length,
        runningPublishJobs,
        ingestJobs: ingestRows.length,
        translationLinks: this.countRows(
          translationLinks,
          or(
            eq(translationLinks.sourceManualId, manualId),
            eq(translationLinks.targetManualId, manualId),
          ),
        ),
        glossaries: this.countRows(glossaries, eq(glossaries.manualId, manualId)),
        aiUsageLogs: this.countRows(aiUsageLogs, inArray(aiUsageLogs.projectId, projectIds)),
      },
    };
  }

  // ------------------------------------------------------------------------------------------
  // Purge
  // ------------------------------------------------------------------------------------------

  async purge(
    manualId: string,
    input: ManualPurgeInput,
    user: IdentityUser,
  ): Promise<ManualPurgeResult> {
    try {
      return await this.purgeInternal(manualId, input, user);
    } catch (error) {
      if (isHttpError(error)) throw error;
      throw httpError(500, 'manuals.purgeFailed', undefined, {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async purgeInternal(
    manualId: string,
    input: ManualPurgeInput,
    user: IdentityUser,
  ): Promise<ManualPurgeResult> {
    if (user.role !== 'admin') throw httpError(403, 'manuals.adminOnlyPurge');
    const row = await this.registry.requireRow(manualId);
    if (row.isBuiltin === 1) throw httpError(403, 'manuals.builtinNotRemovable');
    if (input.confirmName.trim() !== row.name.trim()) {
      throw httpError(400, 'manuals.purgeConfirmMismatch');
    }

    const { projectIds, realRoot } = await this.projectIdsFor(row);

    // 1. Path safety — nothing has been touched yet.
    if (this.isUnsafe(realRoot)) throw httpError(400, 'manuals.purgeUnsafePath');
    if (this.isExternal(realRoot)) {
      if (input.allowExternalPath !== true) throw httpError(409, 'manuals.purgeExternalPath');
      // A missing external folder can only leave stale DB rows behind, so there is no directory
      // left to authenticate; an existing one must still prove it belongs to this manual.
      if (existsSync(realRoot)) {
        const marker = await readManualIdMarker(row.rootDir);
        if (marker !== row.id) throw httpError(409, 'manuals.purgeExternalPath');
      }
    }

    // 2. Stop running work before any DB write; if it refuses to stop, abort cleanly.
    const remainingPublish = await this.publish.cancelAndWaitForProject(projectIds);
    if (remainingPublish > 0) throw httpError(409, 'manuals.purgeRunningJobs');
    const remainingIngest = await this.ingest.cancelAndWaitForManual(manualId);
    if (remainingIngest > 0) throw httpError(409, 'manuals.purgeRunningJobs');

    // 3. Worktrees reference the repository, so they must go before the root is renamed.
    await this.git.removeAllWorktrees(row.rootDir).catch(() => []);

    // 4. Atomically quarantine the folder. A failed rename aborts before the transaction.
    const stamp = Date.now();
    const warnings: string[] = [];
    let quarantine: string | null = null;
    if (existsSync(realRoot)) {
      const trashRoot = path.join(this.importsRootDir, '.trash');
      const primary = path.join(trashRoot, `${manualId}-${stamp}`);
      try {
        mkdirSync(trashRoot, { recursive: true });
        renameSync(realRoot, primary);
        quarantine = primary;
      } catch {
        const fallback = path.join(
          path.dirname(realRoot),
          `.ditaeditor-trash-${manualId}-${stamp}`,
        );
        try {
          renameSync(realRoot, fallback);
          quarantine = fallback;
        } catch (error) {
          throw httpError(500, 'manuals.purgeFailed', undefined, {
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    // 5. Cascade inside one SQLite transaction. Service cleanup helpers run on the same
    //    better-sqlite3 connection, so their statements are part of this transaction.
    let draftCleanup: { count: number; blobPaths: string[] } = { count: 0, blobPaths: [] };
    let publishCleanup: { count: number; jobDirs: string[] } = { count: 0, jobDirs: [] };
    let ingestCleanup: { count: number; stagingDirs: string[] } = { count: 0, stagingDirs: [] };
    try {
      this.db.transaction((tx) => {
        const linkRows = tx
          .select()
          .from(translationLinks)
          .where(
            or(
              eq(translationLinks.sourceManualId, row.id),
              eq(translationLinks.targetManualId, row.id),
            ),
          )
          .all();
        const linkIds = linkRows.map((link) => link.id);
        if (linkIds.length > 0) {
          tx.delete(translationItems)
            .where(inArray(translationItems.linkId, linkIds))
            .run();
          tx.update(translationJobs)
            .set({ cancelRequested: 1 })
            .where(
              and(
                inArray(translationJobs.linkId, linkIds),
                inArray(translationJobs.status, ['queued', 'running']),
              ),
            )
            .run();
          tx.delete(translationJobs)
            .where(inArray(translationJobs.linkId, linkIds))
            .run();
          tx.delete(translationFileStates)
            .where(inArray(translationFileStates.linkId, linkIds))
            .run();
          tx.delete(translationLinks).where(inArray(translationLinks.id, linkIds)).run();
        }

        const glossaryRows = tx
          .select({ id: glossaries.id })
          .from(glossaries)
          .where(eq(glossaries.manualId, row.id))
          .all();
        const glossaryIds = glossaryRows.map((glossary) => glossary.id);
        if (glossaryIds.length > 0) {
          const termRows = tx
            .select({ id: glossaryTerms.id })
            .from(glossaryTerms)
            .where(inArray(glossaryTerms.glossaryId, glossaryIds))
            .all();
          const termIds = termRows.map((term) => term.id);
          if (termIds.length > 0) {
            tx.delete(glossaryTranslations)
              .where(inArray(glossaryTranslations.termId, termIds))
              .run();
          }
          tx.delete(glossaryTerms).where(inArray(glossaryTerms.glossaryId, glossaryIds)).run();
          tx.delete(glossaries).where(inArray(glossaries.id, glossaryIds)).run();
        }

        // Phase 24: review threads are keyed by manual id, so they go before the manual row.
        // Replies are deleted explicitly (no SQLite FK cascade) in the same transaction.
        const reviewThreadRows = tx
          .select({ id: reviewThreads.id })
          .from(reviewThreads)
          .where(eq(reviewThreads.manualId, row.id))
          .all();
        const reviewThreadIds = reviewThreadRows.map((thread) => thread.id);
        if (reviewThreadIds.length > 0) {
          tx.delete(reviewReplies)
            .where(inArray(reviewReplies.threadId, reviewThreadIds))
            .run();
        }
        tx.delete(reviewThreads).where(eq(reviewThreads.manualId, row.id)).run();

        tx.delete(topicAssignments).where(eq(topicAssignments.manualId, row.id)).run();
        tx.delete(fileLocks).where(inArray(fileLocks.projectId, projectIds)).run();

        for (const projectId of projectIds) {
          const deleted = this.drafts.deleteDraftsForProject(projectId);
          draftCleanup = {
            count: draftCleanup.count + deleted.count,
            blobPaths: [...draftCleanup.blobPaths, ...deleted.blobPaths],
          };
        }

        tx.delete(lockBackups).where(inArray(lockBackups.projectId, projectIds)).run();
        tx.delete(versionAuditLogs)
          .where(inArray(versionAuditLogs.projectId, projectIds))
          .run();
        publishCleanup = this.publish.deleteProjectJobs(projectIds);
        tx.delete(manualPublishProfiles)
          .where(eq(manualPublishProfiles.manualId, row.id))
          .run();
        tx.delete(aiUsageLogs).where(inArray(aiUsageLogs.projectId, projectIds)).run();
        ingestCleanup = this.ingest.deleteJobsForManual(row.id);
        tx.delete(manuals).where(eq(manuals.id, row.id)).run();
        tx.delete(repositories)
          .where(
            and(
              inArray(repositories.id, projectIds),
              or(
                eq(repositories.rootDir, row.rootDir),
                eq(repositories.rootDir, realRoot),
              ),
            ),
          )
          .run();
      });
    } catch (error) {
      // Restore the folder so a failed transaction never leaves a "deleted on disk but still
      // registered" manual behind.
      if (quarantine) {
        try {
          renameSync(quarantine, realRoot);
        } catch {
          warnings.push(`restore quarantine ${quarantine}`);
        }
      }
      throw error;
    }

    // 6. Post-commit filesystem cleanup; any failure is a warning, never a rollback.
    const quarantineDir = quarantine;
    this.attempt(warnings, 'draft assets', () =>
      this.drafts.removeDraftBlobs(draftCleanup.blobPaths),
    );
    for (const dir of publishCleanup.jobDirs) {
      this.attempt(warnings, `publish job dir ${dir}`, () =>
        rmSync(dir, { recursive: true, force: true }),
      );
    }
    for (const dir of ingestCleanup.stagingDirs) {
      this.attempt(warnings, `ingest staging dir ${dir}`, () =>
        rmSync(dir, { recursive: true, force: true }),
      );
    }
    if (quarantineDir) {
      this.attempt(warnings, `quarantine dir ${quarantineDir}`, () =>
        rmSync(quarantineDir, { recursive: true, force: true }),
      );
    }

    // 7. Drop the registry entry entirely (visible + hidden) so the path can be reused.
    try {
      await this.repoRootManager.removeRegistryEntry(row.rootDir);
    } catch (error) {
      warnings.push(
        `workspaces.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return { removed: manualId, warnings };
  }

  // ------------------------------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------------------------------

  private ingestScope(manualId: string): SQL | undefined {
    return or(eq(ingestJobs.projectId, manualId), eq(ingestJobs.createdManualId, manualId));
  }

  private countRows(table: SQLiteTable, where: SQL | undefined): number {
    const rows = this.db.select({ n: count() }).from(table).where(where).all();
    return Number(rows[0]?.n ?? 0);
  }

  private dataRoots(): string[] {
    // `path.resolve` keeps the configured spelling, but manual folders are registered through
    // `realpath` (macOS `/var` → `/private/var`), so containment must consider both spellings.
    const roots = [
      this.importsRootDir,
      this.defaultRootDir,
      this.worktreesRootDir,
      this.publishRootDir,
      this.ingestRootDir,
      this.draftAssetsRootDir,
    ];
    const unique = new Set<string>();
    for (const root of roots) {
      unique.add(root);
      try {
        unique.add(realpathSync(root));
      } catch {
        // A root that does not exist yet has only its resolved spelling.
      }
    }
    return [...unique];
  }

  private isUnsafe(target: string): boolean {
    if (path.parse(target).root === target) return true;
    if (target === this.homeDir) return true;
    for (const root of this.dataRoots()) {
      if (root === target) return true;
      if (root.startsWith(`${target}${path.sep}`)) return true;
    }
    return false;
  }

  private isExternal(target: string): boolean {
    return !this.dataRoots().some((root) => isInside(root, target));
  }

  private attempt(warnings: string[], label: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      warnings.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Every operation row is keyed by a "project id", which is either the manual id (Phase 10+) or
   * the legacy `repositoryIdFor(rootDir)` hash. Include both plus any `repositories` row that owns
   * this folder so a mixed-history manual is cleaned completely.
   */
  private async projectIdsFor(
    row: ManualRow,
  ): Promise<{ projectIds: string[]; resolvedRoot: string; realRoot: string }> {
    const resolvedRoot = path.resolve(row.rootDir);
    const realRoot = await realpath(resolvedRoot).catch(() => resolvedRoot);
    const ids = new Set<string>([
      row.id,
      repositoryIdFor(row.rootDir),
      repositoryIdFor(resolvedRoot),
      repositoryIdFor(realRoot),
    ]);
    const repoRows = this.db
      .select()
      .from(repositories)
      .where(
        or(
          eq(repositories.rootDir, row.rootDir),
          eq(repositories.rootDir, resolvedRoot),
          eq(repositories.rootDir, realRoot),
        ),
      )
      .all();
    for (const repo of repoRows) ids.add(repo.id);
    return { projectIds: [...ids], resolvedRoot, realRoot };
  }
}
