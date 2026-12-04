import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyServerOptions } from 'fastify';
import { DITA_CORE_VERSION } from '@dita/core';
import { openDatabase, checkDatabaseFileIdentity } from './db/client.js';
import { isHttpError, localizeErrorMessage } from './modules/errors.js';
import { resolveRequestLocale } from './i18n/locale.js';
import { AiSettingsService } from './modules/ai/ai-settings-service.js';
import { AiUsageService } from './modules/ai/ai-usage-service.js';
import { createLangChainModelFactory, type AiModelFactory } from './modules/ai/ai-model-factory.js';
import { registerAiRoutes } from './modules/ai/routes.js';
import { registerAssetRoutes } from './modules/files/asset-routes.js';
import { registerWorkspaceFileRoutes } from './modules/files/routes.js';
import {
  WorkspaceManager,
  SAMPLE_PROJECT_DIR_NAME,
  defaultWorkspaceDirFor,
  getBundledSampleDir,
  getDefaultImportsRootDir,
  seedSampleWorkspace,
} from './modules/files/workspace-fs.js';
import { GitManager } from './modules/git/git-manager.js';
import { VersionAuditService } from './modules/git/audit-service.js';
import { MergeService } from './modules/git/merge-service.js';
import { registerGitRoutes } from './modules/git/routes.js';
import { IdentityService } from './modules/identity/identity-service.js';
import { registerIdentityRoutes } from './modules/identity/routes.js';
import { registerSemanticIndexerRoutes } from './modules/indexer/routes.js';
import { registerSearchRoutes } from './modules/search/routes.js';
import { SearchService } from './modules/search/search-service.js';
import { registerRefactorRoutes } from './modules/refactor/routes.js';
import { RefactorService } from './modules/refactor/refactor-service.js';
import { createScopeResolver } from './modules/overlay-scope.js';
import { WorkspaceSemanticIndexer } from './modules/indexer/semantic-indexer.js';
import { DraftService } from './modules/locks/draft-service.js';
import { LockService } from './modules/locks/lock-service.js';
import { registerLockRoutes, type BaselineChangeInfo, type Phase4Scope } from './modules/locks/routes.js';
import { ManualContextResolver } from './modules/manuals/manual-context-resolver.js';
import { ManualExportService } from './modules/manuals/manual-export-service.js';
import { ManualPurgeService } from './modules/manuals/manual-purge-service.js';
import { ManualRegistryService } from './modules/manuals/manual-registry-service.js';
import { registerManualRoutes } from './modules/manuals/routes.js';
import { AssignmentService } from './modules/assignments/assignment-service.js';
import { registerAssignmentRoutes } from './modules/assignments/routes.js';
import { registerPublishRoutes } from './modules/publish/routes.js';
import { PublishProfileService } from './modules/publish/publish-profiles.js';
import { PublishService } from './modules/publish/publish-service.js';
import { ReviewService } from './modules/review/review-service.js';
import { registerReviewRoutes } from './modules/review/routes.js';
import { defaultWebDistDir, registerWebStaticRoutes } from './modules/static/web-static.js';
import { registerStrictValidationRoutes } from './modules/validate/routes.js';
import { IngestService, resolveIngestRootDir } from './modules/ingest/ingest-service.js';
import { ParserSettingsService } from './modules/ingest/parser-settings-service.js';
import { registerIngestRoutes } from './modules/ingest/routes.js';
import type { IngestStrictValidator } from './modules/ingest/agent/types.js';
import type { validateStrict } from './modules/validate/strict-validator.js';
import type { CommandRunner } from './modules/ingest/parsers/types.js';
import { registerRuntimeEnvironmentRoutes } from './modules/runtime/routes.js';
import { IncrementalSyncService } from './modules/translation/sync-service.js';
import { TranslationPreviewService } from './modules/translation/preview-service.js';
import { TranslationLinkService } from './modules/translation/link-service.js';
import { GlossaryService } from './modules/translation/glossary-service.js';
import { AiTranslationOrchestrator } from './modules/translation/ai-translator.js';
import { AiTranslationReviewer } from './modules/translation/ai-reviewer.js';
import { TranslationDitaOtValidator } from './modules/translation/dita-ot-validator.js';
import {
  TranslationQueueService,
  resolveConcurrency as resolveTranslationConcurrency,
} from './modules/translation/queue-service.js';
import { AsyncSemaphore } from './modules/translation/concurrency.js';
import { ReviewApplyService } from './modules/translation/review-apply-service.js';
import { registerTranslationRoutes } from './modules/translation/routes.js';
import type { AutoTranslateTriggerFn } from './modules/translation/types.js';
import {
  resetDitaRuntimeCache,
  type DitaRuntimeInfo,
  type DitaRuntimeOptions,
} from './modules/dita-ot/dita-runtime.js';

/**
 * Desktop settings mutate `ditaRuntime` in place and must drop the 30 s DITA-OT detection
 * cache so `PublishService`, `validateStrict`, `IngestService` and `/api/runtime/environment`
 * pick up the new `ditaHome` / `notoFontDir` immediately.
 */
export { resetDitaRuntimeCache };
export type { DitaRuntimeInfo, DitaRuntimeOptions };
export type { BinaryProbeResult, RuntimeEnvironmentReport } from './modules/runtime/environment-service.js';

/**
 * Phase 16 Stage 4: caps concurrent provider requests across the whole server.
 *
 * `DITA_TRANSLATION_LLM_CONCURRENCY` wins when it parses to a positive number; otherwise the cap
 * scales with the item worker count but never drops below the batch fan-out that makes batching
 * worthwhile (6) and never exceeds 12 so a large worker count cannot flood the provider. The
 * overall clamp is 1..16.
 */
function resolveLlmConcurrency(workerConcurrency: number): number {
  const fromEnv = Number(process.env.DITA_TRANSLATION_LLM_CONCURRENCY);
  const workers = Number.isFinite(workerConcurrency) ? Math.max(1, Math.round(workerConcurrency)) : 1;
  const raw =
    Number.isFinite(fromEnv) && fromEnv > 0
      ? Math.round(fromEnv)
      : Math.max(workers, Math.min(12, Math.max(6, workers * 2)));
  return Math.min(16, Math.max(1, Number.isFinite(raw) ? raw : 6));
}

export interface CreateServerOptions {
  workspaceDir?: string;
  importsRootDir?: string;
  registryPath?: string;
  dbPath?: string;
  worktreesRootDir?: string;
  publishRootDir?: string;
  publishConcurrency?: number;
  /**
   * Phase 16 Stage 3: how many AI translation *job items* run in parallel.
   * Defaults to `DITA_TRANSLATION_CONCURRENCY`, or 4, clamped to 1..12.
   *
   * This is the item-level fan-out. Model calls inside one item are gated separately by the shared
   * `AsyncSemaphore` (`DITA_TRANSLATION_LLM_CONCURRENCY`, see `resolveLlmConcurrency`), so raising
   * the item count cannot multiply the provider request rate without bound.
   */
  translationConcurrency?: number;
  publishTimeoutMs?: number;
  publishRetentionDays?: number;
  /** Overrides the bundled `dita-ot-plugins/html5-themes` asset directory. */
  htmlThemesDir?: string;
  /**
   * Read-only sample project template seeded into the default workspace
   * (`samples/demo-dita-project`). It is never registered as an editable manual.
   */
  sampleTemplateDir?: string;
  /** Overrides the bundled `dita-ot-plugins/pdf-themes` asset directory (Phase 15). */
  pdfThemesDir?: string;
  /**
   * Phase 13: where user draft binary assets live. Defaults to
   * `<data root>/draft-assets`, outside every shared Git worktree.
   */
  draftAssetsRootDir?: string;
  ditaRuntime?: DitaRuntimeOptions;
  webDistDir?: string;
  /** Phase 14: staging root for document ingest jobs (defaults to `<imports>/ingest`). */
  ingestRootDir?: string;
  /** Phase 14: injectable DITA-OT strict validator used by the ingest agent's Layer 2. */
  ingestStrictValidator?: IngestStrictValidator;
  /** Phase 16: injectable DITA-OT strict validator used by job-level translation validation. */
  translationStrictValidator?: typeof validateStrict;
  /** Phase 14: injectable `fetch` for Docling Serve health/upload calls. */
  ingestFetchImpl?: typeof fetch;
  /** Phase 14: injectable command runner for Docling/MarkItDown CLI probes. */
  ingestCommandRunner?: CommandRunner;
  /** Optional reverse-proxy subpath prefix (e.g. `/dita`) stripped before routing. */
  basePath?: string;
  logger?: boolean;
  aiModelFactory?: AiModelFactory;
  /**
   * Release version reported by `GET /health` (and shown by desktop/web UIs). Defaults to
   * `DITA_APP_VERSION`, then this package's `package.json` version, so a release build can
   * override it without touching the source tree.
   */
  appVersion?: string;
}

const APP_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Strip an optional leading `v` and reject empty/garbage versions. */
function normalizeAppVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^v/i, '');
  return APP_VERSION_PATTERN.test(trimmed) ? trimmed : null;
}

/** `apps/api/package.json` version, resolved from both `src/` (tsx) and `dist/`. */
function packageJsonAppVersion(): string | null {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return normalizeAppVersion(parsed.version);
  } catch {
    return null;
  }
}

function resolveAppVersion(override?: string): string {
  return (
    normalizeAppVersion(override) ??
    normalizeAppVersion(process.env.DITA_APP_VERSION) ??
    packageJsonAppVersion() ??
    '0.0.0'
  );
}

export function createServer(options: CreateServerOptions = {}) {
  const appVersion = resolveAppVersion(options.appVersion);
  const normalizedBasePath = (options.basePath ?? process.env.DITA_BASE_PATH ?? '')
    .trim()
    .replace(/\/+$/, '');
  const fastifyOptions: FastifyServerOptions = {
    logger: options.logger ?? true,
  };
  if (normalizedBasePath && normalizedBasePath.startsWith('/')) {
    fastifyOptions.rewriteUrl = (req) => {
      const raw = req.url ?? '/';
      if (raw === normalizedBasePath) return '/';
      if (
        raw.startsWith(`${normalizedBasePath}/`) ||
        raw.startsWith(`${normalizedBasePath}?`)
      ) {
        return raw.slice(normalizedBasePath.length) || '/';
      }
      return raw;
    };
  }
  const app = Fastify(fastifyOptions);
  // The bundled `samples/demo-dita-project` is a read-only template. Dev/first runs get a
  // writable copy under the data root, so editing the built-in manual can never dirty the repo
  // checkout; containers/desktop pass an explicit `workspaceDir` and only re-seed when missing.
  const resolvedWorkspaceDir = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : defaultWorkspaceDirFor(options.importsRootDir ?? getDefaultImportsRootDir());
  const sampleTemplateDir = options.sampleTemplateDir
    ? path.resolve(options.sampleTemplateDir)
    : getBundledSampleDir();
  if (seedSampleWorkspace(resolvedWorkspaceDir, sampleTemplateDir) && options.logger !== false) {
    app.log.info(`Seeded the bundled sample project into ${resolvedWorkspaceDir}`);
  }
  // BUG-08: only the writable copy of the bundled sample (the builtin demo manual) is a
  // "seeded builtin" for the eager startup Git init. An explicitly configured, arbitrarily named
  // workspace keeps the historical lazy behavior (`GET /api/git/status` reports uninitialized
  // until the user runs the init endpoint).
  const eagerBuiltinGitInit =
    resolvedWorkspaceDir !== sampleTemplateDir &&
    path.basename(resolvedWorkspaceDir) === SAMPLE_PROJECT_DIR_NAME &&
    existsSync(sampleTemplateDir);
  const workspace = new WorkspaceManager({
    workspaceDir: resolvedWorkspaceDir,
    importsRootDir: options.importsRootDir,
    registryPath: options.registryPath,
  });
  const dbPath = options.dbPath ?? path.join(workspace.importsRootDir, 'dita-editor.sqlite');
  const database = openDatabase(dbPath);
  const identity = new IdentityService(database.db);
  const aiSettings = new AiSettingsService(database.db);
  const aiUsage = new AiUsageService(database.db);
  const git = new GitManager({
    worktreesRootDir:
      options.worktreesRootDir ?? path.join(workspace.importsRootDir, 'git-worktrees'),
  });
  // Phase 13: user drafts are SQLite rows plus out-of-repo binary assets, so the shared
  // branch worktree can stay permanently clean at HEAD.
  const draftAssetsRootDir =
    options.draftAssetsRootDir ?? path.join(workspace.importsRootDir, 'draft-assets');
  // Phase 14: ingest staging lives under the imports root but is internal data, never a manual.
  const ingestRootDir = resolveIngestRootDir({
    importsRootDir: workspace.importsRootDir,
    ingestRootDir: options.ingestRootDir,
  });
  const drafts = new DraftService({
    db: database.db,
    draftAssetsRootDir,
  });
  const audit = new VersionAuditService(database.db);
  const locks = new LockService(database.db, git, drafts, audit);
  const publishProfiles = new PublishProfileService(database.db);
  // Phase 24: SME review threads are SQLite-only discussion metadata. They never create branches,
  // worktrees, drafts or locks — only the publish pipeline reads them (SME comments).
  const review = new ReviewService({ db: database.db, identity });
  const publish = new PublishService({
    db: database.db,
    workspace,
    publishRootDir: options.publishRootDir,
    concurrency: options.publishConcurrency,
    timeoutMs: options.publishTimeoutMs,
    retentionDays: options.publishRetentionDays,
    htmlThemesDir: options.htmlThemesDir,
    pdfThemesDir: options.pdfThemesDir,
    runtime: options.ditaRuntime,
    git,
    drafts,
    audit,
    review,
    logger: (message, error) => {
      if (options.logger === false) return;
      app.log.warn({ err: error }, message);
    },
  });
  app.addHook('onReady', async () => {
    await registry.syncLegacyWorkspaces();
    await publish.start();
    await ingest.start();
    // Phase 16 Stage 3: recover any AI translation items orphaned by an unclean shutdown.
    translationQueue.start();
  });
  app.addHook('onClose', async () => {
    clearInterval(maintenanceTimer);
    await translationQueue.stop();
    await publish.stop();
    await ingest.stop();
    database.close();
  });
  // Phase 10: one manual = one independent workspace (its own directory + git repository).
  // The registry is the SQLite source of truth; the resolver hands every request its own
  // (manual, branch) workspace + semantic indexer so concurrent manuals never interfere.
  const registry = new ManualRegistryService({
    db: database.db,
    git,
    defaultRootDir: workspace.defaultRootDir,
    importsRootDir: workspace.importsRootDir,
    registryWorkspace: workspace,
    sampleTemplateDir,
    initializeBuiltinRepository: eagerBuiltinGitInit,
    reservedRootDirs: [
      git.worktreesRootDir,
      draftAssetsRootDir,
      publish.rootDir,
      ingestRootDir,
    ],
  });
  const context = new ManualContextResolver({
    registry,
    git,
    importsRootDir: workspace.importsRootDir,
    registryPath: workspace.registryPath,
    defaultRootDir: workspace.defaultRootDir,
    drafts,
  });
  const assignments = new AssignmentService({ db: database.db, identity, git });
  // Phase 16: translation center. Links, watermarks and glossaries are SQLite-only metadata so
  // pairing a manual never pollutes DITA XML or Git history.
  const translationSync = new IncrementalSyncService({
    db: database.db,
    git,
    registry,
    locks,
    drafts,
  });
  // Phase 20: read-only quick-look, change insight and source-change timeline. Wired after the
  // sync service because enrichment lives on the preview side while previews reuse the enriched
  // file list — `attachPreview` closes that loop without a lazy proxy.
  const translationPreview = new TranslationPreviewService({
    db: database.db,
    git,
    registry,
    locks,
    sync: translationSync,
  });
  translationSync.attachPreview(translationPreview);
  const translationLinks = new TranslationLinkService({
    db: database.db,
    git,
    registry,
    sync: translationSync,
  });
  const glossaries = new GlossaryService({ db: database.db });
  // Phase 16 Stage 3: block-level AI translation. The orchestrator is persistence-free — it turns
  // `S0`/`S1`/`T0` into one assembled proposal — so the queue can own all SQLite/Git state.
  const aiModelFactory = options.aiModelFactory ?? createLangChainModelFactory();
  // Phase 16: the reviewer is a *separate role* (review-only prompt, low temperature, optional
  // dedicated endpoint/model/key) but shares the primary settings service and usage log.
  // Phase 16 Stage 4: one semaphore shared by the reviewer and the translator caps the *model
  // request* rate independently of how many items/batches run in parallel, so a wide item fan-out
  // cannot trip the provider's rate limit.
  const translationLlmSemaphore = new AsyncSemaphore(
    resolveLlmConcurrency(resolveTranslationConcurrency(options.translationConcurrency)),
  );
  const translationReviewer = new AiTranslationReviewer({
    aiSettings,
    aiUsage,
    modelFactory: aiModelFactory,
    llmSemaphore: translationLlmSemaphore,
  });
  const translationTranslator = new AiTranslationOrchestrator({
    aiSettings,
    aiUsage,
    modelFactory: aiModelFactory,
    glossaries,
    reviewer: translationReviewer,
    llmSemaphore: translationLlmSemaphore,
  });
  const translationDitaOtValidator = new TranslationDitaOtValidator({
    translator: translationTranslator,
    drafts,
    glossaries,
    runtimeOptions: options.ditaRuntime,
    ...(options.translationStrictValidator
      ? { strictValidator: options.translationStrictValidator }
      : {}),
    logger: (message, error) => {
      if (options.logger === false) return;
      app.log.warn({ err: error }, message);
    },
  });
  const translationQueue = new TranslationQueueService({
    db: database.db,
    git,
    registry,
    links: translationLinks,
    sync: translationSync,
    translator: translationTranslator,
    ditaOtValidator: translationDitaOtValidator,
    identity,
    // Phase 21: the automatic trigger refuses to enqueue when no API key is configured.
    aiSettings,
    concurrency: options.translationConcurrency,
    logger: (message, error) => {
      if (options.logger === false) return;
      app.log.warn({ err: error }, message);
    },
  });
  // Phase 14: document ingest (parse → plan → write → validate → materialize).
  const parserSettings = new ParserSettingsService(database.db);
  const ingest = new IngestService({
    db: database.db,
    settings: parserSettings,
    aiSettings,
    aiUsage,
    modelFactory: options.aiModelFactory ?? createLangChainModelFactory(),
    git,
    registry,
    context,
    identity,
    drafts,
    locks,
    importsRootDir: workspace.importsRootDir,
    ingestRootDir,
    ditaRuntime: options.ditaRuntime,
    strictValidator: options.ingestStrictValidator,
    fetchImpl: options.ingestFetchImpl,
    commandRunner: options.ingestCommandRunner,
    logger: (message, error) => {
      if (options.logger === false) return;
      app.log.warn({ err: error }, message);
    },
  });

  // Phase 18: admin-only physical delete and whole-language-family export. Both read the same
  // data roots as the services above, and the exporter materialises under `<publish>/exports`.
  const manualPurge = new ManualPurgeService({
    db: database.db,
    registry,
    repoRootManager: workspace,
    drafts,
    publish,
    ingest,
    git,
    importsRootDir: workspace.importsRootDir,
    defaultRootDir: workspace.defaultRootDir,
    worktreesRootDir: git.worktreesRootDir,
    publishRootDir: publish.rootDir,
    ingestRootDir: ingest.rootDir,
    draftAssetsRootDir,
  });
  const manualExporter = new ManualExportService({
    registry,
    translationLinks,
    git,
    exportsRootDir: path.join(publish.rootDir, 'exports'),
  });

  const merge = new MergeService({ git, locks, drafts, audit, registry });
  const indexer = new WorkspaceSemanticIndexer(workspace);
  workspace.setMutationCallbacks({
    onFileWritten: (posixPath, content) => indexer.onFileWritten(posixPath, content),
    onAssetAdded: (posixPath) => indexer.onAssetAdded(posixPath),
    onFileDeleted: (posixPath) => indexer.onFileDeleted(posixPath),
    onFileRenamed: (fromPath, toPath) => indexer.onFileRenamed(fromPath, toPath),
    onWorkspaceChanged: (newRootDir) => indexer.onWorkspaceChanged(newRootDir),
  });

  // Phase 13 housekeeping: orphan worktrees, orphan draft blobs and idle manual sessions.
  // A single unref'd timer keeps the process free to exit and never blocks readiness.
  const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const maintenanceTimer = setInterval(() => {
    void git.pruneOrphanWorktrees().catch(() => undefined);
    void drafts.pruneOrphanDraftBlobs().catch(() => undefined);
    void ingest.pruneExpiredJobs().catch(() => undefined);
    context.evictIdleSessions();
  }, MAINTENANCE_INTERVAL_MS);
  maintenanceTimer.unref?.();

  // A deleted/restored data root leaves this process on an unlinked SQLite inode: locks and
  // drafts served over HTTP would no longer match the files on disk. Fail loudly, not silently.
  let databaseFileLost = false;
  const databaseWatchdog = setInterval(() => {
    const state = checkDatabaseFileIdentity(dbPath);
    if (databaseFileLost || state === 'ok' || state === 'unknown') return;
    databaseFileLost = true;
    app.log.error(
      `[db] ${dbPath} was ${state === 'missing' ? 'deleted' : 'replaced'} while this process is ` +
        'running. The server keeps using the old, unlinked database, so locks, drafts and manual ' +
        'records no longer match the data root. Restart the API server.',
    );
  }, 15_000);
  databaseWatchdog.unref?.();

  app.register(cors, { origin: true });
  app.register(multipart, {
    limits: {
      fileSize: 10 * 1024 * 1024,
      files: 1,
    },
  });

  app.get('/health', async () => ({
    status: 'ok',
    version: appVersion,
    coreVersion: DITA_CORE_VERSION,
    workspaceDir: workspace.getRootDir(),
    defaultRootDir: workspace.defaultRootDir,
  }));

  registerIdentityRoutes(app, identity);
  // Phase 10 routes live in their own encapsulated scope so every failure (missing manual,
  // viewer role, duplicate active assignment) answers with one localized `{ error }` shape.
  app.register(async (scope) => {
    scope.setErrorHandler((err, req, reply) => {
      const locale = resolveRequestLocale(req);
      if (isHttpError(err)) {
        return reply
          .status(err.statusCode)
          .send({ error: localizeErrorMessage(err, locale), ...(err.details ?? {}) });
      }
      const statusCode =
        typeof (err as { statusCode?: number }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
      const message = err instanceof Error ? err.message : String(err);
      return reply.status(statusCode).send({ error: message });
    });
    registerManualRoutes(scope, {
      registry,
      resolver: context,
      identity,
      purge: manualPurge,
      exporter: manualExporter,
    });
    registerAssignmentRoutes(scope, { assignments, identity, context });
  });
  // Phase 23: workspace search + structural refactors operate on the caller's draft overlay.
  // They never write to the shared branch worktree, so `workDir` stays clean at HEAD.
  const searchService = new SearchService({ db: database.db, drafts, locks, audit, git });
  const refactorService = new RefactorService({ db: database.db, drafts, locks, audit, git });
  const phase23ScopeFor = createScopeResolver({ workspace, indexer, identity, locks, context });

  registerWorkspaceFileRoutes(app, workspace, indexer, {
    identity,
    locks,
    context,
    registry,
    drafts,
    git,
    refactor: refactorService,
  });
  registerAssetRoutes(app, workspace, identity, context, { drafts, locks, git });
  registerSemanticIndexerRoutes(app, indexer, context, identity);
  registerSearchRoutes(app, searchService, phase23ScopeFor);
  registerRefactorRoutes(app, refactorService, phase23ScopeFor);
  const phase4 = {
    workspace,
    git,
    identity,
    locks,
    context,
    drafts,
    audit,
    onBranchChanged: async (workDir: string) => {
      await indexer.onWorkspaceChanged(workDir);
    },
    // Check-in / merge / restore / revert advance the shared baseline: refresh only
    // that manual's branch baseline index instead of rebuilding every cached session.
    onBaselineChanged: async (scope: Phase4Scope, info?: BaselineChangeInfo) => {
      try {
        if (scope.session) {
          await scope.session.indexer.refreshFromBaselineDisk(scope.branch, info);
          return;
        }
        await indexer.onWorkspaceChanged(scope.workDir);
      } catch {
        // Indexing is advisory; a failed refresh must never fail the commit response.
      }
    },
    // Phase 13: a draft rename only moves topic assignments once the baseline commits it.
    // Phase 24: review threads follow their file too.
    onRenameCommitted: async (input: {
      manualId: string;
      branch: string;
      fromPath: string;
      toPath: string;
    }) => {
      try {
        review.syncRename(input.manualId, input.branch, input.fromPath, input.toPath);
      } catch (error) {
        if (options.logger !== false) {
          app.log.warn({ err: error }, 'review thread rename sync failed');
        }
      }
      return assignments.syncRename(input);
    },
    // Soft assignment linkage: check-out starts the caller's assignment, check-in may close it.
    onCheckout: async ({
      scope,
      filePath,
    }: {
      scope: { manualId?: string; branch: string; user: { id: string } };
      filePath: string;
    }) =>
      scope.manualId
        ? assignments.markInProgressForCheckout({
            manualId: scope.manualId,
            branch: scope.branch,
            topicPath: filePath,
            userId: scope.user.id,
          })
        : null,
    onCheckin: async ({
      scope,
      paths,
      completeAssignmentIds,
      completeMyAssignments,
    }: {
      scope: { manualId?: string; branch: string; user: { id: string } };
      paths: string[];
      completeAssignmentIds?: string[];
      completeMyAssignments?: boolean;
    }) => {
      const explicit = completeAssignmentIds?.length ? completeAssignmentIds : undefined;
      // Phase 16 Stage 3: translation watermarks advance for EVERY committed target manual,
      // independently of assignment completion, and a watermark failure must never fail a
      // check-in whose Git commit already landed.
      if (scope.manualId) {
        try {
          await translationReview.onTargetCheckinCommitted({
            manualId: scope.manualId,
            branch: scope.branch,
            paths,
            userId: scope.user.id,
          });
        } catch (error) {
          if (options.logger !== false) {
            app.log.warn({ err: error }, 'translation watermark sync failed');
          }
        }
      }
      if (!scope.manualId || (!completeMyAssignments && !explicit)) return [];
      return assignments.completeOnCheckin({
        manualId: scope.manualId,
        branch: scope.branch,
        paths: completeMyAssignments ? paths : [],
        userId: scope.user.id,
        ids: explicit,
      });
    },
    // Phase 21: an external commit / restore / revert / merge moves the source baseline without a
    // check-in. Rescan the manual's outgoing translation links and let each one auto-enqueue.
    onSourceBaselineMutated: async ({ scope }: { scope: Phase4Scope; paths: string[] }) => {
      if (!scope.manualId) return;
      try {
        await translationReview.onSourceBaselineChanged({
          manualId: scope.manualId,
          branch: scope.branch,
          userId: scope.user.id,
        });
      } catch (error) {
        if (options.logger !== false) {
          app.log.warn({ err: error }, 'translation source baseline sync failed');
        }
      }
    },
  };
  // Phase 16 Stage 3: bilingual review + the Phase 13 draft bridge. Applying a proposal writes
  // only the caller's `working_drafts` row (never the shared worktree), and batch check-in reuses
  // the exact same atomic commit path as `POST /api/locks/checkin`.
  const translationReview = new ReviewApplyService({
    db: database.db,
    git,
    registry,
    locks,
    drafts,
    audit,
    links: translationLinks,
    sync: translationSync,
    glossaries,
    translator: translationTranslator,
    ditaOtValidator: translationDitaOtValidator,
    identity,
    onTargetBaselineChanged: async (input) => {
      try {
        const session = await context.resolve(input.manualId, input.branch);
        await session.indexer.refreshFromBaselineDisk(input.branch, {
          writtenPaths: input.paths,
        });
      } catch {
        // Indexing is advisory; a failed refresh must never fail a committed check-in.
      }
    },
  });
  // Phase 21: the automatic incremental pipeline. One function is shared by the link service, the
  // review/apply service and the routes, so "should we auto-translate now?" has exactly one answer.
  const triggerAutoTranslate: AutoTranslateTriggerFn = (input) =>
    translationQueue.maybeAutoTranslateLink(input.linkId, {
      user: input.user,
      triggerSource: input.triggerSource,
    });
  translationLinks.attachAutoTrigger(triggerAutoTranslate);
  translationReview.attachAutoTrigger(triggerAutoTranslate);
  registerLockRoutes(app, phase4);
  registerReviewRoutes(app, { review, identity, context });
  registerGitRoutes(app, { ...phase4, merge, registry });
  registerStrictValidationRoutes(app, {
    workspace,
    runtime: options.ditaRuntime,
    context,
    identity,
    drafts,
    locks,
  });
  registerPublishRoutes(app, {
    ...phase4,
    publish,
    profiles: publishProfiles,
    htmlThemesDir: options.htmlThemesDir,
  });
  registerAiRoutes(app, {
    workspace,
    indexer,
    context,
    identity,
    drafts,
    settings: aiSettings,
    usage: aiUsage,
    modelFactory: options.aiModelFactory ?? createLangChainModelFactory(),
    logger: {
      warn: (message: string) => {
        if (options.logger === false) return;
        app.log.warn(message);
      },
    },
  });
  registerIngestRoutes(app, {
    identity,
    settings: parserSettings,
    service: ingest,
    context,
    ...(options.ingestFetchImpl ? { fetchImpl: options.ingestFetchImpl } : {}),
    ...(options.ingestCommandRunner ? { commandRunner: options.ingestCommandRunner } : {}),
  });
  registerTranslationRoutes(app, {
    identity,
    links: translationLinks,
    sync: translationSync,
    glossaries,
    queue: translationQueue,
    review: translationReview,
    preview: translationPreview,
  });
  // Unified runtime & plugin readiness (Git, Java, DITA-OT + CJK fonts, Docling, MarkItDown).
  // `options.ditaRuntime` is passed by reference on purpose: mutating `ditaHome` /
  // `notoFontDir` on that object must be visible here without a server restart.
  registerRuntimeEnvironmentRoutes(app, {
    ditaRuntime: options.ditaRuntime,
    parserSettings,
    fetchImpl: options.ingestFetchImpl,
    commandRunner: options.ingestCommandRunner,
  });
  registerWebStaticRoutes(app, options.webDistDir ?? defaultWebDistDir());

  return app;
}

const entryArg = process.argv[1];
const isEntrypoint =
  typeof entryArg === 'string' && import.meta.url === pathToFileURL(entryArg).href;
if (isEntrypoint) {
  const app = createServer();
  const port = Number(process.env.PORT ?? 3001);
  app.listen({ port, host: '0.0.0.0' }).catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
}
