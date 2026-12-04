import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IdentityService, IdentityUser } from '../identity/identity-service.js';
import type { ManualContextResolver } from '../manuals/manual-context-resolver.js';
import { handlePhase4Error } from '../locks/routes.js';
import { httpError } from '../errors.js';
import type { ReviewService } from './review-service.js';
import {
  createReviewReplySchema,
  createReviewThreadSchema,
  reviewThreadStatusFilterSchema,
  updateReviewThreadSchema,
  type ReviewScope,
  type ReviewThreadListQuery,
} from './types.js';

/**
 * Phase 24 Stage 2 — `/api/review/*` routes.
 *
 * Scope comes from the usual Phase 4 headers (`x-dita-manual-id`, `x-dita-branch`,
 * `x-dita-user-id`) resolved through `ManualContextResolver.resolveRequest()`, which is strictly
 * read-only (`ensureWorktree(..., { createIfMissing: false })`): a `GET` never creates a branch or
 * a worktree, and no handler here touches `workDir`, `file_locks` or `working_drafts`.
 */

export interface ReviewRouteOptions {
  review: ReviewService;
  identity: IdentityService;
  context?: ManualContextResolver;
}

interface ResolvedReviewScope {
  user: IdentityUser;
  scope: ReviewScope;
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function firstHeader(req: FastifyRequest, name: string): string | undefined {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

async function resolveReviewScope(
  req: FastifyRequest,
  options: ReviewRouteOptions,
): Promise<ResolvedReviewScope> {
  const user = options.identity.resolve(req.headers['x-dita-user-id']);
  if (options.context) {
    const session = await options.context.resolveRequest(req);
    return { user, scope: { manualId: session.manualId, branch: session.branch } };
  }
  const manualId = firstHeader(req, 'x-dita-manual-id');
  if (!manualId) throw httpError(400, 'review.scopeRequired');
  return { user, scope: { manualId, branch: firstHeader(req, 'x-dita-branch') ?? 'main' } };
}

function parseMentionedMe(value: string | undefined): boolean | undefined {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

export function registerReviewRoutes(app: FastifyInstance, options: ReviewRouteOptions): void {
  const { review } = options;

  app.get('/api/review/threads', async (req, reply) => {
    try {
      const { user, scope } = await resolveReviewScope(req, options);
      const query = req.query as Record<string, unknown>;
      const status = reviewThreadStatusFilterSchema.safeParse(queryString(query.status));
      const listQuery: ReviewThreadListQuery = {
        filePath: queryString(query.filePath),
        status: status.success ? status.data : 'all',
        mentionedMe: parseMentionedMe(queryString(query.mentionedMe)),
      };
      return { threads: review.list(scope, user, listQuery) };
    } catch (err) {
      return handlePhase4Error(err, req, reply);
    }
  });

  app.get('/api/review/summary', async (req, reply) => {
    try {
      const { user, scope } = await resolveReviewScope(req, options);
      return { summary: review.summary(scope, user) };
    } catch (err) {
      return handlePhase4Error(err, req, reply);
    }
  });

  app.post('/api/review/threads', async (req, reply) => {
    const parsed = createReviewThreadSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }
    try {
      const { user, scope } = await resolveReviewScope(req, options);
      const thread = review.createThread(scope, user, parsed.data);
      return reply.status(201).send({ thread });
    } catch (err) {
      return handlePhase4Error(err, req, reply);
    }
  });

  app.post<{ Params: { id: string } }>('/api/review/threads/:id/replies', async (req, reply) => {
    const parsed = createReviewReplySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }
    try {
      const { user, scope } = await resolveReviewScope(req, options);
      const replyView = review.addReply(scope, user, req.params.id, parsed.data);
      return reply.status(201).send({ reply: replyView });
    } catch (err) {
      return handlePhase4Error(err, req, reply);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/review/threads/:id', async (req, reply) => {
    const parsed = updateReviewThreadSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }
    try {
      const { user, scope } = await resolveReviewScope(req, options);
      return { thread: review.updateThread(scope, user, req.params.id, parsed.data) };
    } catch (err) {
      return handlePhase4Error(err, req, reply);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/review/threads/:id', async (req, reply) => {
    try {
      const { user, scope } = await resolveReviewScope(req, options);
      return review.deleteThread(scope, user, req.params.id);
    } catch (err) {
      return handlePhase4Error(err, req, reply);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/review/replies/:id', async (req, reply) => {
    try {
      const { user, scope } = await resolveReviewScope(req, options);
      return review.deleteReply(scope, user, req.params.id);
    } catch (err) {
      return handlePhase4Error(err, req, reply);
    }
  });
}
