import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { httpError } from '../errors.js';
import { handleWorkspaceError } from '../files/routes.js';
import { sendMaybeGzipJson } from '../compressed-json.js';
import { apiT } from '../../i18n/messages.js';
import { resolveRequestLocale } from '../../i18n/locale.js';
import type { ScopeResolver } from '../overlay-scope.js';
import type { RefactorRequestInput, RefactorService } from './refactor-service.js';

const rootMapField = {
  rootMapPath: z.string().nullable().optional(),
};

const renameFileSchema = z.object({
  kind: z.literal('rename-file'),
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
  ...rootMapField,
});

const renameKeySchema = z.object({
  kind: z.literal('rename-key'),
  oldKey: z.string().min(1),
  newKey: z.string().min(1),
  keyscope: z.string().optional(),
  ...rootMapField,
});

const renameIdSchema = z.object({
  kind: z.literal('rename-id'),
  filePath: z.string().min(1),
  oldId: z.string().min(1),
  newId: z.string().min(1),
  targetKind: z.enum(['topic', 'element']),
  topicId: z.string().optional(),
  ...rootMapField,
});

const refactorRequestSchema = z.discriminatedUnion('kind', [
  renameFileSchema,
  renameKeySchema,
  renameIdSchema,
]);

const refactorApplySchema = refactorRequestSchema.and(
  z.object({ expectedHashes: z.record(z.string(), z.string()).optional() }),
);

/**
 * Phase 23 refactor routes.
 *
 * `preview` is read-only (it plans on the caller's `User Overlay`); `apply` writes drafts, locks
 * and an audit row in one SQLite transaction and is restricted to `writer`/`admin`.
 */
export function registerRefactorRoutes(
  app: FastifyInstance,
  service: RefactorService,
  scopeFor: ScopeResolver,
): void {
  const requireWriterOrAdmin = (scope: Awaited<ReturnType<ScopeResolver>>) => {
    if (scope.user.role === 'viewer') {
      throw httpError(403, 'identity.forbidden', { role: scope.user.role });
    }
  };

  app.post('/api/refactor/preview', async (req, reply) => {
    const parsed = refactorRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return invalidRequest(req, reply, parsed.error);
    }
    try {
      const scope = await scopeFor(req);
      requireWriterOrAdmin(scope);
      const preview = await service.preview(scope, parsed.data as RefactorRequestInput);
      // Multi-file XML previews are large: gzip like `/api/search/replace-preview`.
      return sendMaybeGzipJson(reply, preview);
    } catch (err) {
      return handleWorkspaceError(err, req, reply);
    }
  });

  app.post('/api/refactor/apply', async (req, reply) => {
    const parsed = refactorApplySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return invalidRequest(req, reply, parsed.error);
    }
    const { expectedHashes, ...request } = parsed.data;
    try {
      const scope = await scopeFor(req);
      requireWriterOrAdmin(scope);
      const result = await service.apply(scope, {
        request: request as RefactorRequestInput,
        ...(expectedHashes ? { expectedHashes } : {}),
      });
      return reply.send(result);
    } catch (err) {
      return handleWorkspaceError(err, req, reply);
    }
  });
}

function invalidRequest(
  req: FastifyRequest,
  reply: FastifyReply,
  error: { issues: unknown },
) {
  return reply.status(400).send({
    error: apiT(resolveRequestLocale(req), 'refactor.invalidRequest'),
    issues: error.issues,
  });
}
