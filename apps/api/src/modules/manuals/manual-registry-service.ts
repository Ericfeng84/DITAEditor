import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, count, desc, eq, inArray, like, or, type SQL } from 'drizzle-orm';
import type { DitaDatabase } from '../../db/client.js';
import { manuals, repositories, topicAssignments, type ManualRow } from '../../db/schema.js';
import {
  fileLocks,
  ingestJobs,
  manualPublishProfiles,
  publishJobs,
  translationLinks,
  versionAuditLogs,
  workingDrafts,
} from '../../db/schema.js';
import type { ApiLocale } from '../../i18n/locale.js';
import { apiT } from '../../i18n/messages.js';
import { httpError } from '../errors.js';
import { repositoryIdFor, validateBranchName, type GitManager } from '../git/git-manager.js';
import type { IdentityUser } from '../identity/identity-service.js';
import { normalizeLangTag } from '../translation/types.js';
import {
  isReservedWorkspaceDirName,
  RESERVED_WORKSPACE_DIR_NAMES,
  WorkspaceManager,
  type WorkspaceScaffold,
} from '../files/workspace-fs.js';

export interface ManualStats {
  totalTopics: number;
  totalMaps: number;
}

export interface ManualView {
  id: string;
  name: string;
  description: string;
  rootDir: string;
  defaultRootMap: string | null;
  isBuiltin: boolean;
  archived: boolean;
  /** False when the folder vanished from disk; the record is kept so the hub can explain it. */
  exists: boolean;
  currentBranch: string;
  stats: ManualStats;
  activeAssignmentCount: number;
  myActiveAssignmentCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt: string | null;
  /** Phase 13: branches whose shared baseline cannot be rewritten/merged into without admin. */
  protectedBranches: string[];
  /**
   * Phase 16: the language this manual is authored in. `null` until a translation link fixes it
   * or the root map / first topic `xml:lang` is inferred lazily.
   */
  sourceLang: string | null;
}

export interface ManualListSnapshot {
  defaultRootDir: string;
  importsRootDir: string;
  manuals: ManualView[];
}

export type ManualCreateMode = 'create' | 'import' | 'attach';

export interface ManualCreateInput {
  mode: ManualCreateMode;
  name?: string;
  description?: string;
  rootDir?: string;
  parentDir?: string;
  scaffold?: WorkspaceScaffold;
  files?: { path: string; content: string; encoding?: 'utf8' | 'base64' }[];
  initGit?: boolean;
  /** Phase 16: authored language for a newly created/imported manual. */
  sourceLang?: string | null;
  /**
   * Phase 25 Stage 3: root map kind for a newly created starter manual. Defaults to `map`;
   * `bookmap` scaffolds an OASIS `<bookmap>` root map.
   */
  rootMapKind?: 'map' | 'bookmap';
}

export interface ManualUpdateInput {
  name?: string;
  description?: string;
  defaultRootMap?: string | null;
  archived?: boolean;
  /** Phase 13: admin-only branch protection policy; `[]` means nothing is protected. */
  protectedBranches?: string[];
  /** Phase 16: explicit authored language; `null` clears it so it can be re-inferred. */
  sourceLang?: string | null;
}

export interface ManualRegistryOptions {
  db: DitaDatabase;
  git: GitManager;
  defaultRootDir: string;
  importsRootDir: string;
  /** Legacy registry file loader/writer (workspaces.json) used for upgrade + tombstones. */
  registryWorkspace: WorkspaceManager;
  /**
   * Bundled read-only sample project (`samples/demo-dita-project`). It is never registered as an
   * editable manual and never scanned as an import, because editing it would dirty the checkout
   * (or a read-only container/desktop bundle); the builtin manual is its writable copy instead.
   */
  sampleTemplateDir?: string;
  /**
   * Directories that hold internal system data (ingest staging, draft assets, branch worktrees,
   * publish output) and must never be registered as manuals. Named children of the imports root
   * are always reserved; extra absolute paths can be passed for custom deployments.
   */
  reservedRootDirs?: string[];
  /**
   * BUG-08: eagerly create the Git repository of the writable builtin demo workspace during the
   * startup sync, so `HEAD` queries on a freshly seeded manual work before the first check-out.
   * Only `createServer()` enables this, and only for the writable copy of the bundled sample — an
   * explicitly configured arbitrary workspace keeps its lazy, uninitialized state.
   */
  initializeBuiltinRepository?: boolean;
}

const BUILTIN_SCOPE_DIRS = new Set(['git-worktrees', 'publish']);
const STATS_CACHE_TTL_MS = 15_000;
const DEFAULT_MANUAL_CREATOR = 'u-admin';
const MANUAL_ID_MARKER_FILE = 'ditaeditor-id';
const MANUAL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_PROTECTED_BRANCHES = ['main'];

/**
 * Phase 13: the manual identity is persisted inside `.git/` (never in the working tree, so it
 * can never show up in a diff) and survives moving/renaming the manual folder or its worktrees.
 */
export function manualIdMarkerPath(rootDir: string): string {
  return path.join(rootDir, '.git', MANUAL_ID_MARKER_FILE);
}

async function gitDirectoryFor(rootDir: string): Promise<string | null> {
  try {
    const info = await stat(path.join(rootDir, '.git'));
    // Worktrees and submodules use a `.git` *file*; only real repos can carry the marker.
    return info.isDirectory() ? path.join(rootDir, '.git') : null;
  } catch {
    return null;
  }
}

export async function readManualIdMarker(rootDir: string): Promise<string | null> {
  const gitDir = await gitDirectoryFor(rootDir);
  if (!gitDir) return null;
  try {
    const raw = await readFile(path.join(gitDir, MANUAL_ID_MARKER_FILE), 'utf8');
    const id = raw.trim();
    return MANUAL_ID_PATTERN.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Best-effort: writing the marker must never fail registration of an otherwise valid manual. */
export async function writeManualIdMarker(rootDir: string, id: string): Promise<boolean> {
  if (!MANUAL_ID_PATTERN.test(id)) return false;
  const gitDir = await gitDirectoryFor(rootDir);
  if (!gitDir) return false;
  try {
    await writeFile(path.join(gitDir, MANUAL_ID_MARKER_FILE), `${id}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function normalizeProtectedBranches(branches: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of branches) {
    const branch = raw.trim();
    if (branch) seen.add(validateBranchName(branch));
  }
  return [...seen];
}

export function parseProtectedBranches(raw: string | null | undefined): string[] {
  if (!raw) return [...DEFAULT_PROTECTED_BRANCHES];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_PROTECTED_BRANCHES];
    return normalizeProtectedBranches(parsed.filter((entry): entry is string => typeof entry === 'string'));
  } catch {
    return [...DEFAULT_PROTECTED_BRANCHES];
  }
}

function nowIso(ms: number | null | undefined): string | null {
  return typeof ms === 'number' && ms > 0 ? new Date(ms).toISOString() : null;
}

/** Cheap directory census: counts topics/maps without parsing XML or building a file tree. */
export async function countManualFiles(rootDir: string): Promise<ManualStats> {
  const stats: ManualStats = { totalTopics: 0, totalMaps: 0 };

  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (entry.isDirectory()) {
        if (!BUILTIN_SCOPE_DIRS.has(entry.name)) await walk(path.join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (lower.endsWith('.dita')) stats.totalTopics += 1;
      else if (lower.endsWith('.ditamap') || lower.endsWith('.bookmap')) stats.totalMaps += 1;
    }
  };

  await walk(rootDir);
  return stats;
}

/**
 * Registers manuals (one manual = one independent workspace + Git repository) and keeps the
 * `manuals` table in sync with what actually exists on disk. Records are never deleted when a
 * folder goes missing, and `remove()` only unregisters — the folder and its Git history survive.
 */
export class ManualRegistryService {
  private readonly db: DitaDatabase;
  private readonly git: GitManager;
  private readonly registryWorkspace: WorkspaceManager;
  private readonly creationManager: WorkspaceManager;
  readonly defaultRootDir: string;
  readonly importsRootDir: string;
  private readonly statsCache = new Map<string, { at: number; stats: ManualStats }>();
  private readonly sampleTemplateDir: string | null;
  private readonly reservedRootDirs: string[];
  private readonly initializeBuiltinRepository: boolean;

  constructor(options: ManualRegistryOptions) {
    this.db = options.db;
    this.git = options.git;
    this.registryWorkspace = options.registryWorkspace;
    this.defaultRootDir = path.resolve(options.defaultRootDir);
    this.importsRootDir = path.resolve(options.importsRootDir);
    this.sampleTemplateDir = options.sampleTemplateDir
      ? path.resolve(options.sampleTemplateDir)
      : null;
    this.reservedRootDirs = [
      ...[...RESERVED_WORKSPACE_DIR_NAMES].map((name) => path.join(this.importsRootDir, name)),
      ...(options.reservedRootDirs ?? []).map((dir) => path.resolve(dir)),
    ];
    this.initializeBuiltinRepository = options.initializeBuiltinRepository === true;
    // Dedicated manager so creating a manual never repoints a live request session.
    this.creationManager = new WorkspaceManager({
      workspaceDir: this.defaultRootDir,
      importsRootDir: this.importsRootDir,
      registryPath: this.registryWorkspace.registryPath,
    });
  }

  /**
   * Idempotent startup sync: default sample workspace, `workspaces.json` entries (hidden
   * tombstones excluded) and unregistered folders under the imports root become manuals.
   * Existing rows are never overwritten, so user edits to name/description/archive survive.
   */
  async syncLegacyWorkspaces(locale: ApiLocale = 'zh-CN'): Promise<void> {
    const candidates: Array<{ rootDir: string; name: string; lastOpenedAt: number; builtin?: boolean }> =
      [];

    await this.retireInternalWorkspaceRows();
    await this.rehomeBuiltinSampleManual();
    await this.ensureBuiltinWorkspaceRepository();

    if (existsSync(this.defaultRootDir)) {
      candidates.push({
        rootDir: path.resolve(this.defaultRootDir),
        name: path.basename(this.defaultRootDir),
        lastOpenedAt: 0,
        builtin: true,
      });
    }

    const entries = await this.registryWorkspace.listRegistryEntries().catch(() => []);
    const hidden = new Set<string>();
    for (const entry of entries) {
      const real = await realpath(entry.path).catch(() => entry.path);
      if (entry.hidden) {
        hidden.add(entry.path);
        hidden.add(real);
        continue;
      }
      if (!existsSync(entry.path)) continue;
      if (await this.isReadOnlySampleTemplate(entry.path)) continue;
      candidates.push({
        rootDir: path.resolve(entry.path),
        name: entry.name || path.basename(entry.path),
        lastOpenedAt: entry.lastOpenedAt,
        builtin: real === this.defaultRootDir,
      });
    }

    try {
      const dirents = await readdir(this.importsRootDir, { withFileTypes: true });
      for (const dirent of dirents) {
        if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue;
        const candidate = path.join(this.importsRootDir, dirent.name);
        if (await this.isReservedRoot(candidate)) continue;
        const real = await realpath(candidate).catch(() => candidate);
        if (hidden.has(real) || hidden.has(candidate)) continue;
        if (await this.isReadOnlySampleTemplate(candidate)) continue;
        candidates.push({ rootDir: candidate, name: dirent.name, lastOpenedAt: 0 });
      }
    } catch {
      // The imports root may not exist yet on a fresh install.
    }

    for (const candidate of candidates) {
      // Registry entries can also point at internal folders; never let them reach registration.
      // The builtin (configured default) workspace is exempt so a custom data root still starts.
      if (candidate.builtin !== true && (await this.isReservedRoot(candidate.rootDir))) continue;
      await this.registerDirectory(candidate.rootDir, {
        name: candidate.name,
        lastOpenedAt: candidate.lastOpenedAt,
        isBuiltin: candidate.builtin === true,
        locale,
      });
    }
  }

  /**
   * True for internal data folders that must never become manuals: a named child of the imports
   * root (`ingest`, `draft-assets`, `git-worktrees`, `publish`), or any configured reserved root.
   * Purely path-based — a manual may legitimately be called "my-ingest", so never substring-match.
   */
  private async isReservedRoot(dir: string): Promise<boolean> {
    const resolved = path.resolve(dir);
    const real = await realpath(resolved).catch(() => resolved);

    if (isReservedWorkspaceDirName(path.basename(resolved))) {
      if (path.dirname(resolved) === this.importsRootDir) return true;
    }

    const importsReal = await realpath(this.importsRootDir).catch(() => this.importsRootDir);
    if (
      isReservedWorkspaceDirName(path.basename(real)) &&
      path.dirname(real) === importsReal
    ) {
      return true;
    }

    for (const reserved of this.reservedRootDirs) {
      if (resolved === reserved || real === reserved) return true;
      const reservedReal = await realpath(reserved).catch(() => reserved);
      if (resolved === reservedReal || real === reservedReal) return true;
    }
    return false;
  }

  /**
   * Retires legacy manual rows that point at internal data directories (earlier builds
   * auto-registered every child of the imports root). Nothing on disk is touched: a row with no
   * history is deleted and tombstoned in `workspaces.json`; a row with activity is archived so
   * its locks, drafts, assignments and jobs keep resolving.
   */
  private async retireInternalWorkspaceRows(): Promise<void> {
    const rows = await this.db.select().from(manuals).where(eq(manuals.isBuiltin, 0));
    for (const row of rows) {
      if (!(await this.isReservedRoot(row.rootDir))) continue;
      this.statsCache.delete(row.rootDir);

      if (await this.hasManualActivity(row.id)) {
        if (row.archived !== 1) {
          await this.db
            .update(manuals)
            .set({ archived: 1, updatedAt: Date.now() })
            .where(eq(manuals.id, row.id));
        }
        continue;
      }

      await this.db.delete(topicAssignments).where(eq(topicAssignments.manualId, row.id));
      await this.db.delete(manuals).where(eq(manuals.id, row.id));
      await this.deleteRepositoryRow(row.id);
      await this.registryWorkspace.hideWorkspaceDir(row.rootDir);
    }
  }

  /** True for the bundled read-only sample template, unless it *is* the configured workspace. */
  private async isReadOnlySampleTemplate(candidateDir: string): Promise<boolean> {
    if (!this.sampleTemplateDir) return false;
    const realCandidate = await realpath(candidateDir).catch(() => candidateDir);
    const realTemplate = await realpath(this.sampleTemplateDir).catch(
      () => this.sampleTemplateDir as string,
    );
    if (realCandidate !== realTemplate) return false;
    const realDefault = await realpath(this.defaultRootDir).catch(() => this.defaultRootDir);
    return realCandidate !== realDefault;
  }

  /**
   * Dev-upgrade safety: earlier builds opened `samples/demo-dita-project` itself as the builtin
   * manual, so every edit dirtied the repository checkout. Re-point that row at the writable
   * copy seeded under the imports root, keeping its id (and with it locks, drafts, assignments
   * and audit history) intact. Explicit `DITA_WORKSPACE_DIR` setups are left untouched.
   *
   * `manuals.root_dir` is UNIQUE, so when a previous startup already registered the copy, the
   * template entry is retired instead (deleted while it has no history, archived when it does).
   * Best-effort by design: a stale row must never keep the server from starting.
   */
  private async rehomeBuiltinSampleManual(): Promise<void> {
    const template = this.sampleTemplateDir;
    if (!template) return;
    try {
      const realTemplate = await realpath(template).catch(() => template);
      const realDefault = await realpath(this.defaultRootDir).catch(() => this.defaultRootDir);
      if (realTemplate === realDefault || realDefault.startsWith(`${realTemplate}${path.sep}`)) {
        return;
      }
      if (!existsSync(this.defaultRootDir)) return;

      const rows = await this.db.select().from(manuals).where(eq(manuals.isBuiltin, 1));
      for (const row of rows) {
        const realRow = await realpath(row.rootDir).catch(() => row.rootDir);
        if (realRow !== realTemplate) continue;
        this.statsCache.delete(row.rootDir);

        const owner = await this.rowByRootDir(this.defaultRootDir, realDefault);
        if (owner && owner.id !== row.id) {
          if (await this.hasManualActivity(row.id)) {
            await this.db
              .update(manuals)
              .set({ isBuiltin: 0, archived: 1, updatedAt: Date.now() })
              .where(eq(manuals.id, row.id));
          } else {
            await this.db.delete(manuals).where(eq(manuals.id, row.id));
            await this.deleteRepositoryRow(row.id);
          }
          if (owner.isBuiltin !== 1) {
            await this.db.update(manuals).set({ isBuiltin: 1 }).where(eq(manuals.id, owner.id));
          }
          continue;
        }

        await this.db
          .update(manuals)
          .set({ rootDir: this.defaultRootDir, updatedAt: Date.now() })
          .where(eq(manuals.id, row.id));
        await this.syncRepositoryRootDir(row.id, this.defaultRootDir);
      }
    } catch {
      // Legacy `workspaces.json` registration below is idempotent; never block startup here.
    }
  }

  /**
   * BUG-08: the writable builtin workspace (the seeded copy of the bundled sample) must already
   * have a valid `HEAD` when the server starts, otherwise `git show HEAD:<path>`, status and
   * history queries fail until the first check-out lazily initializes the repository.
   *
   * This runs exactly once during the startup sync — read-only `GET` routes still never create
   * repositories or branches (AGENTS.md §4.10) — and NEVER touches the read-only bundled template.
   */
  private async ensureBuiltinWorkspaceRepository(): Promise<void> {
    if (!this.initializeBuiltinRepository) return;
    const template = this.sampleTemplateDir;
    if (template) {
      const realTemplate = await realpath(template).catch(() => template);
      const realDefault = await realpath(this.defaultRootDir).catch(() => this.defaultRootDir);
      if (realDefault === realTemplate || realDefault.startsWith(`${realTemplate}${path.sep}`)) {
        return;
      }
    }
    if (!existsSync(this.defaultRootDir)) return;
    try {
      await this.git.ensureInitialized(this.defaultRootDir);
    } catch {
      // Best-effort: the lazy initialization on the first check-out still recovers.
    }
  }

  /** Whether a manual already owns locks, drafts, audit, assignment or publish history. */
  private async hasManualActivity(manualId: string): Promise<boolean> {
    const probes = [
      this.db.select({ n: count() }).from(fileLocks).where(eq(fileLocks.projectId, manualId)),
      this.db.select({ n: count() }).from(workingDrafts).where(eq(workingDrafts.projectId, manualId)),
      this.db
        .select({ n: count() })
        .from(versionAuditLogs)
        .where(eq(versionAuditLogs.projectId, manualId)),
      this.db
        .select({ n: count() })
        .from(topicAssignments)
        .where(eq(topicAssignments.manualId, manualId)),
      this.db.select({ n: count() }).from(publishJobs).where(eq(publishJobs.projectId, manualId)),
      this.db
        .select({ n: count() })
        .from(manualPublishProfiles)
        .where(eq(manualPublishProfiles.manualId, manualId)),
      this.db.select({ n: count() }).from(ingestJobs).where(eq(ingestJobs.projectId, manualId)),
      this.db
        .select({ n: count() })
        .from(ingestJobs)
        .where(eq(ingestJobs.createdManualId, manualId)),
      // Phase 16: a translation family referencing the row must survive retirement as archived.
      this.db
        .select({ n: count() })
        .from(translationLinks)
        .where(
          or(
            eq(translationLinks.sourceManualId, manualId),
            eq(translationLinks.targetManualId, manualId),
          ),
        ),
    ];
    for (const probe of probes) {
      const rows = await probe.catch(() => [{ n: 0 }]);
      if ((rows[0]?.n ?? 0) > 0) return true;
    }
    return false;
  }

  /** Drops the legacy `repositories` mirror row of a retired manual (best-effort). */
  private async deleteRepositoryRow(id: string): Promise<void> {
    await this.db
      .delete(repositories)
      .where(eq(repositories.id, id))
      .catch(() => undefined);
  }

  /**
   * Inserts the manual when the directory is unknown, otherwise refreshes bookkeeping only.
   * Used by the legacy workspace endpoints so old clients keep working after the upgrade.
   *
   * Phase 13: identity is resolved marker-first (`.git/ditaeditor-id`), so a manual keeps its id
   * when its folder is moved or renamed. Legacy rows registered by path/`repositoryIdFor(real)`
   * are recovered in place and get their marker backfilled on the next successful lookup.
   */
  async registerDirectory(
    rootDir: string,
    options: {
      name?: string;
      description?: string;
      lastOpenedAt?: number;
      isBuiltin?: boolean;
      createdBy?: string;
      locale?: ApiLocale;
      /** Phase 13: id chosen at creation time (fresh UUID) instead of the legacy path hash. */
      manualId?: string;
      /** Phase 16: authored language recorded on insert. */
      sourceLang?: string | null;
    } = {},
  ): Promise<ManualView> {
    const resolvedRootDir = path.resolve(rootDir);
    // The builtin default workspace is user-configured, so it may legitimately live in a folder
    // whose name is otherwise reserved; only ordinary manuals are rejected.
    if (options.isBuiltin !== true && (await this.isReservedRoot(resolvedRootDir))) {
      throw httpError(400, 'manuals.pathReserved', { path: resolvedRootDir });
    }
    const real = await realpath(resolvedRootDir).catch(() => resolvedRootDir);
    const timestamp = Date.now();
    const markerId = await readManualIdMarker(real);

    if (markerId) {
      const byMarker = await this.rowById(markerId);
      if (byMarker) {
        return this.recoverManual(byMarker, resolvedRootDir, options, timestamp);
      }
      const legacyRow = await this.rowById(repositoryIdFor(real));
      if (legacyRow) {
        await writeManualIdMarker(real, legacyRow.id);
        return this.recoverManual(legacyRow, resolvedRootDir, options, timestamp);
      }
      return this.insertManual(markerId, resolvedRootDir, options, timestamp);
    }

    const existing =
      (await this.rowById(repositoryIdFor(real))) ??
      (await this.rowByRootDir(resolvedRootDir, real));
    if (existing) {
      await writeManualIdMarker(real, existing.id);
      return this.recoverManual(existing, resolvedRootDir, options, timestamp);
    }

    const id = options.manualId ?? repositoryIdFor(real);
    const clash = await this.rowById(id);
    if (clash) {
      await writeManualIdMarker(real, clash.id);
      return this.recoverManual(clash, resolvedRootDir, options, timestamp);
    }
    await writeManualIdMarker(real, id);
    return this.insertManual(id, resolvedRootDir, options, timestamp);
  }

  private async rowById(id: string): Promise<ManualRow | null> {
    const rows = await this.db.select().from(manuals).where(eq(manuals.id, id)).limit(1);
    return rows[0] ?? null;
  }

  private async rowByRootDir(resolvedRootDir: string, real: string): Promise<ManualRow | null> {
    const rows = await this.db
      .select()
      .from(manuals)
      .where(or(eq(manuals.rootDir, resolvedRootDir), eq(manuals.rootDir, real)))
      .limit(1);
    return rows[0] ?? null;
  }

  private async recoverManual(
    row: ManualRow,
    resolvedRootDir: string,
    options: { lastOpenedAt?: number },
    timestamp: number,
  ): Promise<ManualView> {
    const lastOpenedAt = options.lastOpenedAt ?? timestamp;
    const moved = row.rootDir !== resolvedRootDir;
    await this.db
      .update(manuals)
      .set(moved ? { rootDir: resolvedRootDir, lastOpenedAt } : { lastOpenedAt })
      .where(eq(manuals.id, row.id));
    if (moved) {
      this.statsCache.delete(row.rootDir);
      await this.syncRepositoryRootDir(row.id, resolvedRootDir);
    }
    return this.toView({ ...row, rootDir: resolvedRootDir, lastOpenedAt });
  }

  /** Keeps the legacy `repositories` row aligned so old endpoints resolve the same folder. */
  private async syncRepositoryRootDir(id: string, rootDir: string): Promise<void> {
    try {
      const rows = await this.db
        .select()
        .from(repositories)
        .where(eq(repositories.id, id))
        .limit(1);
      const row = rows[0];
      if (!row || row.rootDir === rootDir) return;
      await this.db.update(repositories).set({ rootDir }).where(eq(repositories.id, id));
    } catch {
      // Another repository row may already own the path; the manual itself is still correct.
    }
  }

  private async insertManual(
    id: string,
    resolvedRootDir: string,
    options: {
      name?: string;
      description?: string;
      lastOpenedAt?: number;
      isBuiltin?: boolean;
      createdBy?: string;
      sourceLang?: string | null;
    },
    timestamp: number,
  ): Promise<ManualView> {
    const row: ManualRow = {
      id,
      name: options.name?.trim() || (await this.suggestName(resolvedRootDir)),
      description: options.description ?? '',
      rootDir: resolvedRootDir,
      defaultRootMap: null,
      isBuiltin: options.isBuiltin ? 1 : 0,
      archived: 0,
      createdBy: options.createdBy ?? DEFAULT_MANUAL_CREATOR,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastOpenedAt: options.lastOpenedAt ?? timestamp,
      protectedBranchesJson: JSON.stringify(DEFAULT_PROTECTED_BRANCHES),
      sourceLang: options.sourceLang ?? null,
    };
    await this.db.insert(manuals).values(row);
    return this.toView(row);
  }

  /** Phase 13: branch protection policy for a manual (defaults to `["main"]`). */
  getProtectedBranches(manualId: string): string[] {
    const row = this.db.select().from(manuals).where(eq(manuals.id, manualId)).get();
    return parseProtectedBranches(row?.protectedBranchesJson);
  }

  isBranchProtected(manualId: string, branch: string): boolean {
    return this.getProtectedBranches(manualId).includes(branch);
  }

  async list(options: {
    userId?: string;
    includeArchived?: boolean;
    query?: string;
  } = {}): Promise<ManualListSnapshot> {
    const filters: SQL[] = [];
    if (!options.includeArchived) filters.push(eq(manuals.archived, 0));
    const query = options.query?.trim();
    if (query) {
      const pattern = `%${query.replace(/[%_]/g, (match) => `\\${match}`)}%`;
      const clause = or(
        like(manuals.name, pattern),
        like(manuals.description, pattern),
        like(manuals.rootDir, pattern),
      );
      if (clause) filters.push(clause);
    }

    const rows = await this.db
      .select()
      .from(manuals)
      .where(filters.length > 0 ? and(...filters) : undefined)
      .orderBy(manuals.archived, desc(manuals.lastOpenedAt), manuals.name);

    const counts = await this.assignmentCounts(
      rows.map((row) => row.id),
      options.userId,
    );

    const views: ManualView[] = [];
    for (const row of rows) {
      views.push(await this.toView(row, counts));
    }
    return {
      defaultRootDir: this.defaultRootDir,
      importsRootDir: this.importsRootDir,
      manuals: views,
    };
  }

  async get(id: string): Promise<ManualView> {
    const row = await this.requireRow(id);
    return this.toView(row);
  }

  async requireRow(id: string): Promise<ManualRow> {
    const rows = await this.db.select().from(manuals).where(eq(manuals.id, id)).limit(1);
    if (rows.length === 0) throw httpError(404, 'manuals.notFound', { id });
    return rows[0]!;
  }

  async create(input: ManualCreateInput, user: IdentityUser, locale: ApiLocale): Promise<ManualView> {
    if (user.role === 'viewer') throw httpError(403, 'manuals.viewerCannotManage');
    // BUG-02: `files` is only consumed by the import branch; silently dropping a supplied file
    // list for `create`/`attach` would report success while writing nothing.
    if (input.mode !== 'import' && input.files && input.files.length > 0) {
      throw httpError(400, 'manuals.filesOnlyForImport');
    }

    let snapshotRoot: string;
    let displayName: string;

    if (input.mode === 'attach') {
      const target = input.rootDir?.trim();
      if (!target) throw httpError(400, 'manuals.rootDirMissing', { path: '' });
      const resolved = path.resolve(target);
      const dirStat = await stat(resolved).catch(() => null);
      if (!dirStat?.isDirectory()) {
        throw httpError(404, 'manuals.rootDirMissing', { path: resolved });
      }
      snapshotRoot = resolved;
      displayName = input.name?.trim() || (await this.suggestName(resolved));
      await this.creationManager.recordWorkspace(resolved, displayName);
    } else if (input.mode === 'import') {
      displayName = input.name?.trim() || '';
      if (!displayName) throw httpError(400, 'manuals.nameRequired');
      if (!input.files || input.files.length === 0) throw httpError(400, 'manuals.createFailed');
      const snapshot = await this.creationManager.importBatchFiles(displayName, input.files);
      snapshotRoot = snapshot.rootDir;
    } else {
      displayName = input.name?.trim() || '';
      if (!displayName) throw httpError(400, 'manuals.nameRequired');
      const snapshot = await this.creationManager.createWorkspace({
        name: displayName,
        parentDir: input.parentDir?.trim() || this.importsRootDir,
        scaffold: input.scaffold ?? 'starter',
        locale,
        ...(input.rootMapKind ? { rootMapKind: input.rootMapKind } : {}),
      });
      snapshotRoot = snapshot.rootDir;
    }

    if (input.initGit) {
      await this.git.ensureInitialized(snapshotRoot).catch(() => undefined);
    }

    // Phase 13: create/import get a fresh path-independent id; attach keeps whatever the
    // repository already carries (marker) or falls back to the legacy path hash.
    const manualId = input.mode === 'attach' ? undefined : randomUUID();
    if (manualId && this.git.isRepository(snapshotRoot)) {
      await writeManualIdMarker(snapshotRoot, manualId);
    }

    const view = await this.registerDirectory(snapshotRoot, {
      name: displayName,
      description: input.description?.trim() || '',
      createdBy: user.id,
      locale,
      ...(manualId ? { manualId } : {}),
      ...(input.sourceLang === undefined ? {} : { sourceLang: input.sourceLang }),
    });
    // An attached manual already has a row; record the requested language explicitly.
    if (input.sourceLang !== undefined && view.sourceLang !== input.sourceLang) {
      await this.setSourceLang(view.id, input.sourceLang);
      return this.get(view.id);
    }
    return view;
  }

  async update(
    id: string,
    patch: ManualUpdateInput,
    user: IdentityUser,
  ): Promise<ManualView> {
    const row = await this.requireRow(id);
    if (user.role === 'viewer') throw httpError(403, 'manuals.viewerCannotManage');
    if (typeof patch.archived === 'boolean' && row.isBuiltin !== 1) {
      if (user.role !== 'admin' && user.id !== row.createdBy) {
        throw httpError(403, 'manuals.adminOrCreatorOnly');
      }
    }
    if (typeof patch.archived === 'boolean' && row.isBuiltin === 1 && patch.archived) {
      throw httpError(403, 'manuals.builtinNotRemovable');
    }

    const nextName = patch.name?.trim();
    if (nextName !== undefined && nextName.length === 0) {
      throw httpError(400, 'manuals.nameRequired');
    }

    let protectedBranchesJson = row.protectedBranchesJson ?? null;
    if (patch.protectedBranches !== undefined) {
      if (user.role !== 'admin') throw httpError(403, 'manuals.adminOrCreatorOnly');
      protectedBranchesJson = JSON.stringify(normalizeProtectedBranches(patch.protectedBranches));
    }

    await this.db
      .update(manuals)
      .set({
        name: nextName ?? row.name,
        description: patch.description?.trim() ?? row.description,
        defaultRootMap:
          patch.defaultRootMap === undefined ? row.defaultRootMap : patch.defaultRootMap,
        archived:
          typeof patch.archived === 'boolean' ? (patch.archived ? 1 : 0) : row.archived,
        ...(protectedBranchesJson === null ? {} : { protectedBranchesJson }),
        ...(patch.sourceLang === undefined
          ? {}
          : { sourceLang: normalizeLangTag(patch.sourceLang) }),
        updatedAt: Date.now(),
      })
      .where(eq(manuals.id, id));

    return this.get(id);
  }

  /** Phase 16: current authored language, or `null` when it was never recorded. */
  getSourceLang(manualId: string): string | null {
    const row = this.db.select().from(manuals).where(eq(manuals.id, manualId)).get();
    return row?.sourceLang ?? null;
  }

  /** Phase 16: persists the authored language (`null` clears it). */
  async setSourceLang(manualId: string, sourceLang: string | null): Promise<string | null> {
    const normalized = normalizeLangTag(sourceLang);
    await this.db
      .update(manuals)
      .set({ sourceLang: normalized, updatedAt: Date.now() })
      .where(eq(manuals.id, manualId));
    return normalized;
  }

  /**
   * Internal write of the manual default root map (no permission check).
   *
   * Translation pairing uses it to make a new language manual inherit the source manual's root
   * map path: the translated map lands at the same relative path, so the target edition opens on
   * its own root map instead of falling back to a folder-top-level heuristic.
   */
  async setDefaultRootMap(manualId: string, defaultRootMap: string | null): Promise<void> {
    const next = defaultRootMap?.trim().replace(/\\/g, '/') || null;
    await this.db
      .update(manuals)
      .set({ defaultRootMap: next, updatedAt: Date.now() })
      .where(eq(manuals.id, manualId));
  }

  /**
   * Phase 16 lazy inference: keep the recorded language when present, otherwise read the root
   * map's (or first topic's) `xml:lang`, persist it and return it. A manual whose content never
   * declares a language stays `null` — guessing `en` would silently mistranslate.
   */
  async ensureSourceLang(manualId: string): Promise<string | null> {
    const row = await this.requireRow(manualId).catch(() => null);
    if (!row) return null;
    const existing = normalizeLangTag(row.sourceLang ?? null);
    if (existing) return existing;
    const inferred = await inferSourceLangFromDirectory(row.rootDir, row.defaultRootMap);
    if (!inferred) return null;
    await this.db
      .update(manuals)
      .set({ sourceLang: inferred, updatedAt: Date.now() })
      .where(eq(manuals.id, manualId));
    return inferred;
  }

  async touch(id: string): Promise<ManualView> {
    const row = await this.requireRow(id);
    const timestamp = Date.now();
    await this.db
      .update(manuals)
      .set({ lastOpenedAt: timestamp })
      .where(eq(manuals.id, id));
    return this.toView({ ...row, lastOpenedAt: timestamp });
  }

  /** Removes the manual from the workbench; the folder and its Git repository are untouched. */
  async remove(id: string, user: IdentityUser): Promise<void> {
    const row = await this.requireRow(id);
    if (user.role === 'viewer') throw httpError(403, 'manuals.viewerCannotManage');
    if (row.isBuiltin === 1) throw httpError(403, 'manuals.builtinNotRemovable');
    if (user.role !== 'admin' && user.id !== row.createdBy) {
      throw httpError(403, 'manuals.adminOrCreatorOnly');
    }

    await this.db.delete(topicAssignments).where(eq(topicAssignments.manualId, id));
    await this.db.delete(manuals).where(eq(manuals.id, id));
    this.statsCache.delete(row.rootDir);
    await this.registryWorkspace.hideWorkspaceDir(row.rootDir);
  }

  /** Most recently opened non-archived manual — the header-less fallback for legacy clients. */
  async findMostRecent(): Promise<ManualRow | null> {
    const rows = await this.db
      .select()
      .from(manuals)
      .where(eq(manuals.archived, 0))
      .orderBy(desc(manuals.lastOpenedAt), desc(manuals.updatedAt))
      .limit(1);
    return rows[0] ?? null;
  }

  private async suggestName(realRoot: string): Promise<string> {
    const base = path.basename(realRoot);
    return base || 'manual';
  }

  private async assignmentCounts(
    manualIds: readonly string[],
    userId?: string,
  ): Promise<Map<string, { active: number; mine: number }>> {
    const result = new Map<string, { active: number; mine: number }>();
    if (manualIds.length === 0) return result;
    for (const id of manualIds) result.set(id, { active: 0, mine: 0 });

    const activeRows = await this.db
      .select({ manualId: topicAssignments.manualId, total: count() })
      .from(topicAssignments)
      .where(
        and(
          inArray(topicAssignments.manualId, [...manualIds]),
          inArray(topicAssignments.status, ['pending', 'in_progress']),
        ),
      )
      .groupBy(topicAssignments.manualId);
    for (const row of activeRows) {
      const entry = result.get(row.manualId);
      if (entry) entry.active = Number(row.total);
    }

    if (userId) {
      const mineRows = await this.db
        .select({ manualId: topicAssignments.manualId, total: count() })
        .from(topicAssignments)
        .where(
          and(
            inArray(topicAssignments.manualId, [...manualIds]),
            eq(topicAssignments.assigneeId, userId),
            inArray(topicAssignments.status, ['pending', 'in_progress']),
          ),
        )
        .groupBy(topicAssignments.manualId);
      for (const row of mineRows) {
        const entry = result.get(row.manualId);
        if (entry) entry.mine = Number(row.total);
      }
    }

    return result;
  }

  private async statsFor(rootDir: string, exists: boolean): Promise<ManualStats> {
    if (!exists) return { totalTopics: 0, totalMaps: 0 };
    const cached = this.statsCache.get(rootDir);
    if (cached && Date.now() - cached.at < STATS_CACHE_TTL_MS) return cached.stats;
    const stats = await countManualFiles(rootDir);
    this.statsCache.set(rootDir, { at: Date.now(), stats });
    return stats;
  }

  private async toView(
    row: ManualRow,
    counts?: Map<string, { active: number; mine: number }>,
  ): Promise<ManualView> {
    const exists = existsSync(row.rootDir);
    const branch = exists ? await this.git.currentBranch(row.rootDir) : gitFallbackBranch();
    const stats = await this.statsFor(row.rootDir, exists);
    const counters = counts?.get(row.id);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      rootDir: row.rootDir,
      defaultRootMap: row.defaultRootMap,
      isBuiltin: row.isBuiltin === 1,
      archived: row.archived === 1,
      exists,
      currentBranch: branch,
      stats,
      activeAssignmentCount: counters?.active ?? 0,
      myActiveAssignmentCount: counters?.mine ?? 0,
      createdBy: row.createdBy,
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
      lastOpenedAt: nowIso(row.lastOpenedAt),
      protectedBranches: parseProtectedBranches(row.protectedBranchesJson),
      sourceLang: row.sourceLang ?? null,
    };
  }
}

function gitFallbackBranch(): string {
  return 'main';
}

/** Directories that never carry authored DITA content (same skip list as the Phase 16 scan). */
const IGNORED_DIRS = new Set([
  '.git',
  '.ditaeditor',
  'node_modules',
  'dist',
  'out',
  'build',
  '.turbo',
  '.cache',
]);

/** Root element `xml:lang` of one XML file, or `null` when absent/unreadable. */
async function readXmllangAt(filePath: string): Promise<string | null> {
  const text = await readFile(filePath, 'utf8').catch(() => null);
  if (!text) return null;
  const match = /<([A-Za-z_][\w.:-]*)([^<>]*?)\sxml:lang\s*=\s*(["'])([^"']+)\3/.exec(text);
  return match ? normalizeLangTag(match[4]) : null;
}

/** Depth-limited search for the first file whose extension is in `extensions`. */
async function findFirstFileByExtension(
  rootDir: string,
  extensions: readonly string[],
  maxDepth = 4,
): Promise<string | null> {
  const walk = async (dir: string, depth: number): Promise<string | null> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!entries) return null;
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      if (entry.isFile() && extensions.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
        return path.join(dir, entry.name);
      }
    }
    if (depth >= maxDepth) return null;
    for (const entry of sorted) {
      if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) {
        continue;
      }
      const found = await walk(path.join(dir, entry.name), depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(rootDir, 0);
}

/**
 * Phase 16 lazy language inference: the root map wins, then any root-level map, then the first
 * topic. Reading content is the only truthful source — a manual that declares no `xml:lang`
 * stays `null` instead of being assumed English.
 */
export async function inferSourceLangFromDirectory(
  rootDir: string,
  defaultRootMap?: string | null,
): Promise<string | null> {
  const rootStat = await stat(rootDir).catch(() => null);
  if (!rootStat?.isDirectory()) return null;

  const mapCandidates: string[] = [];
  if (defaultRootMap?.trim()) mapCandidates.push(defaultRootMap.trim());
  const rootEntries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  for (const entry of rootEntries) {
    if (
      entry.isFile() &&
      (entry.name.toLowerCase().endsWith('.ditamap') ||
        entry.name.toLowerCase().endsWith('.bookmap'))
    ) {
      mapCandidates.push(entry.name);
      continue;
    }
    if (
      entry.isFile() &&
      (entry.name.toLowerCase().endsWith('.dita') || entry.name.toLowerCase().endsWith('.xml'))
    ) {
      mapCandidates.push(entry.name);
    }
  }

  for (const candidate of mapCandidates) {
    const lang = await readXmllangAt(path.join(rootDir, candidate));
    if (lang) return lang;
  }

  const topic = await findFirstFileByExtension(rootDir, ['.dita']);
  if (topic) return await readXmllangAt(topic);
  return null;
}

/** i18n-aware helper used by the route layer when a manual folder disappeared. */
export function manualMissingMessage(locale: ApiLocale, rootDir: string): string {
  return apiT(locale, 'manuals.rootDirMissing', { path: rootDir });
}
