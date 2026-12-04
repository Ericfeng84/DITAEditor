import { createReadStream, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { resolveRequestLocale } from '../../i18n/locale.js';
import { isHttpError, localizeErrorMessage } from '../errors.js';
import type { IdentityService } from '../identity/identity-service.js';
import type { ManualContextResolver } from './manual-context-resolver.js';
import type { ManualPurgeService } from './manual-purge-service.js';
import type { ManualExportService } from './manual-export-service.js';
import type { ManualRegistryService } from './manual-registry-service.js';
import type { WorkspaceScaffold } from '../files/workspace-fs.js';

const createManualSchema = z.object({
  mode: z.enum(['create', 'import', 'attach']).optional(),
  name: z.string().trim().max(120).optional(),
  description: z.string().trim().max(500).optional(),
  rootDir: z.string().trim().min(1).optional(),
  parentDir: z.string().trim().min(1).optional(),
  scaffold: z.enum(['blank', 'starter']).optional(),
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string(),
        encoding: z.enum(['utf8', 'base64']).optional(),
      }),
    )
    .optional(),
  initGit: z.boolean().optional(),
  /** Phase 16: authored language (`en`, `zh-CN`, …); inferred from `xml:lang` when omitted. */
  sourceLang: z.string().trim().min(2).max(35).nullable().optional(),
  /** Phase 25 Stage 3: starter root map kind; `bookmap` scaffolds an OASIS `<bookmap>` root. */
  rootMapKind: z.enum(['map', 'bookmap']).optional(),
});

const updateManualSchema = z.object({
  name: z.string().trim().max(120).optional(),
  description: z.string().trim().max(500).optional(),
  defaultRootMap: z.string().trim().nullable().optional(),
  archived: z.boolean().optional(),
  /** Phase 13: admin-only branch protection policy (`[]` clears protection). */
  protectedBranches: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  /** Phase 16: override or clear the authored language. */
  sourceLang: z.string().trim().min(2).max(35).nullable().optional(),
});

/** Phase 18: admin-only physical delete; `confirmName` must match the manual name. */
const purgeManualSchema = z.object({
  confirmName: z.string(),
  allowExternalPath: z.boolean().optional(),
});

/** ASCII fallback plus RFC 5987 encoding so CJK manual names survive the download. */
function contentDisposition(fileName: string): string {
  const fallback = fileName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  return `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}; filename="${fallback}"`;
}

export interface ManualRouteOptions {
  registry: ManualRegistryService;
  resolver: ManualContextResolver;
  identity: IdentityService;
  /** Phase 18: admin-only physical deletion. */
  purge: ManualPurgeService;
  /** Phase 18: whole-language-family DITA export. */
  exporter: ManualExportService;
}

function flag(value: unknown): boolean {
  return value === true || value === '1' || value === 'true';
}

export function registerManualRoutes(app: FastifyInstance, options: ManualRouteOptions): void {
  const { registry, resolver, identity, purge, exporter } = options;

  app.get('/api/manuals', async (req, reply) => {
    try {
      const user = identity.resolve(req.headers['x-dita-user-id']);
      const query = req.query as Record<string, unknown>;
      const snapshot = await registry.list({
        userId: user.id,
        includeArchived: flag(query.includeArchived),
        query: typeof query.q === 'string' ? query.q : undefined,
      });
      const activeManualId =
        resolver.getActiveManualId() ?? (await registry.findMostRecent())?.id ?? null;
      return { ...snapshot, activeManualId };
    } catch (err) {
      const locale = resolveRequestLocale(req);
      reply.code(500);
      return { message: localizeErrorMessage(err, locale) };
    }
  });

  app.get('/api/manuals/:id', async (req) => {
    const { id } = req.params as { id: string };
    // Phase 16: reading one manual lazily records the language inferred from its `xml:lang`.
    await registry.ensureSourceLang(id).catch(() => null);
    return { manual: await registry.get(id) };
  });

  app.post('/api/manuals', async (req, reply) => {
    const locale = resolveRequestLocale(req);
    const user = identity.resolve(req.headers['x-dita-user-id']);
    const parsed = createManualSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }
    const manual = await registry.create(
      {
        mode: parsed.data.mode ?? 'create',
        name: parsed.data.name,
        description: parsed.data.description,
        rootDir: parsed.data.rootDir,
        parentDir: parsed.data.parentDir,
        scaffold: parsed.data.scaffold as WorkspaceScaffold | undefined,
        files: parsed.data.files,
        initGit: parsed.data.initGit,
        ...(parsed.data.rootMapKind === undefined ? {} : { rootMapKind: parsed.data.rootMapKind }),
        ...(parsed.data.sourceLang === undefined ? {} : { sourceLang: parsed.data.sourceLang }),
      },
      user,
      locale,
    );
    resolver.setActiveManual(manual.id);
    return { manual };
  });

  app.patch('/api/manuals/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = identity.resolve(req.headers['x-dita-user-id']);
    const parsed = updateManualSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }
    const manual = await registry.update(id, parsed.data, user);
    if (manual.archived) resolver.invalidateManual(id);
    return { manual };
  });

  app.post('/api/manuals/:id/touch', async (req) => {
    const { id } = req.params as { id: string };
    const manual = await registry.touch(id);
    resolver.setActiveManual(manual.id);
    return { manual };
  });

  app.get('/api/manuals/:id/purge-preview', async (req, reply) => {
    try {
      const { id } = req.params as { id: string };
      const user = identity.resolve(req.headers['x-dita-user-id']);
      return await purge.preview(id, user);
    } catch (err) {
      // The workbench client (`requestJson`) reads `{ error }`; `{ message }` would surface as a
      // bare `HTTP 4xx` and hide the localized reason.
      const locale = resolveRequestLocale(req);
      reply.code(isHttpError(err) ? err.statusCode : 500);
      return { error: localizeErrorMessage(err, locale) };
    }
  });

  app.post('/api/manuals/:id/purge', async (req, reply) => {
    const { id } = req.params as { id: string };
    const locale = resolveRequestLocale(req);
    try {
      const user = identity.resolve(req.headers['x-dita-user-id']);
      const parsed = purgeManualSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.message });
      }
      const result = await purge.purge(id, parsed.data, user);
      resolver.invalidateManual(id);
      const snapshot = await registry.list({ userId: user.id });
      return {
        removed: result.removed,
        purged: true,
        warnings: result.warnings,
        manuals: snapshot.manuals,
      };
    } catch (err) {
      reply.code(isHttpError(err) ? err.statusCode : 500);
      return { error: localizeErrorMessage(err, locale) };
    }
  });

  app.get('/api/manuals/:id/export', async (req, reply) => {
    const { id } = req.params as { id: string };
    const locale = resolveRequestLocale(req);
    try {
      // Export is intentionally available to every role (including viewer) and never requires a
      // checkout: it reads the clean baseline only, so `createdBy` is irrelevant.
      identity.resolve(req.headers['x-dita-user-id']);
      const { zipPath, fileName, cleanup } = await exporter.createExport(id);
      const size = statSync(zipPath).size;
      const stream = createReadStream(zipPath);
      let cleaned = false;
      const runCleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        void cleanup().catch(() => undefined);
      };
      reply.raw.once('close', runCleanup);
      reply.raw.once('error', runCleanup);
      stream.once('error', (err) => {
        runCleanup();
        reply.raw.destroy(err);
      });
      reply.header('content-type', 'application/zip');
      reply.header('content-disposition', contentDisposition(fileName));
      reply.header('content-length', String(size));
      return reply.send(stream);
    } catch (err) {
      // The web client parses the JSON body when `!res.ok`, so failures must use `error`.
      reply.code(isHttpError(err) ? err.statusCode : 500);
      reply.type('application/json');
      return { error: localizeErrorMessage(err, locale) };
    }
  });

  app.delete('/api/manuals/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = identity.resolve(req.headers['x-dita-user-id']);
    await registry.remove(id, user);
    resolver.invalidateManual(id);
    const snapshot = await registry.list({ userId: user.id });
    reply.code(200);
    return { removed: id, manuals: snapshot.manuals };
  });
}
