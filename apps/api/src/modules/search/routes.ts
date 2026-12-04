import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { WorkspaceSearchError, type WorkspaceSearchQuery } from '@dita/core';
import { sendMaybeGzipJson } from '../compressed-json.js';
import { httpError } from '../errors.js';
import { handleWorkspaceError } from '../files/routes.js';
import { apiT, type ApiMessageKey } from '../../i18n/messages.js';
import { resolveRequestLocale } from '../../i18n/locale.js';
import type { ScopeResolver } from '../overlay-scope.js';
import type { SearchService } from './search-service.js';

const elementFilterSchema = z.object({
  tagName: z.string().optional(),
  attrName: z.string().optional(),
  attrValue: z.string().optional(),
  attrValueMatch: z.enum(['contains', 'exact', 'regex']).optional(),
  textContains: z.string().optional(),
});

const searchQuerySchema = z.object({
  mode: z.enum(['plain', 'regex', 'xpath', 'element-attr']),
  query: z.string(),
  caseSensitive: z.boolean().optional(),
  wholeWord: z.boolean().optional(),
  textOnly: z.boolean().optional(),
  elementFilter: elementFilterSchema.optional(),
  scope: z.enum(['workspace', 'active-map-closure', 'current-file']).optional(),
  currentFilePath: z.string().nullable().optional(),
  rootMapPath: z.string().nullable().optional(),
  fileKinds: z.array(z.enum(['topic', 'ditamap', 'ditaval'])).optional(),
  topicTypes: z
    .array(z.enum(['concept', 'task', 'reference', 'troubleshooting', 'glossentry', 'topic']))
    .optional(),
  pathGlob: z.string().optional(),
  /** Hard cap mirrors `@dita/core` (`DEFAULT_WORKSPACE_MAX_MATCHES` 2000, clamped to 5000). */
  maxMatches: z.number().int().positive().max(5000).optional(),
});

const searchRequestSchema = z.object({ query: searchQuerySchema });

const replacePreviewSchema = z.object({
  query: searchQuerySchema,
  replacement: z.string(),
  selectedMatchIds: z.array(z.string()).optional(),
});

const replaceApplySchema = z.object({
  files: z
    .array(
      z.object({
        filePath: z.string().min(1),
        afterXml: z.string(),
        expectedHash: z.string().optional(),
      }),
    )
    .min(1),
  skipLockedByOthers: z.boolean().optional(),
  rootMapPath: z.string().nullable().optional(),
});

const localeOf = resolveRequestLocale;

/** `WorkspaceSearchError` codes are locale-neutral; the API localizes them. */
const SEARCH_ERROR_KEYS: Record<WorkspaceSearchError['code'], ApiMessageKey> = {
  'empty-query': 'search.emptyQuery',
  'invalid-regex': 'search.invalidRegex',
  'invalid-xpath': 'search.invalidXpath',
  'invalid-query': 'search.invalidQuery',
  'invalid-glob': 'search.invalidGlob',
};

/**
 * Phase 23 search routes.
 *
 * `query` and `replace-preview` are **read-only** over the caller's `User Overlay`; only
 * `replace-apply` writes (drafts + locks + audit), and it requires `writer`/`admin`.
 */
export function registerSearchRoutes(
  app: FastifyInstance,
  service: SearchService,
  scopeFor: ScopeResolver,
): void {
  const requireWriterOrAdmin = (scope: Awaited<ReturnType<ScopeResolver>>) => {
    if (scope.user.role === 'viewer') {
      throw httpError(403, 'identity.forbidden', { role: scope.user.role });
    }
  };

  app.post('/api/search/query', async (req, reply) => {
    const parsed = searchRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({
        error: apiT(localeOf(req), 'search.invalidQuery'),
        issues: parsed.error.issues,
      });
    }
    try {
      const scope = await scopeFor(req);
      const result = await service.query(scope, parsed.data.query as WorkspaceSearchQuery);
      sendMaybeGzipJson(reply, result);
      return reply;
    } catch (err) {
      return handleSearchError(err, req, reply);
    }
  });

  app.post('/api/search/replace-preview', async (req, reply) => {
    const parsed = replacePreviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({
        error: apiT(localeOf(req), 'search.invalidQuery'),
        issues: parsed.error.issues,
      });
    }
    try {
      const scope = await scopeFor(req);
      requireWriterOrAdmin(scope);
      const preview = await service.preview(
        scope,
        parsed.data.query as WorkspaceSearchQuery,
        parsed.data.replacement,
        parsed.data.selectedMatchIds,
      );
      sendMaybeGzipJson(reply, preview);
      return reply;
    } catch (err) {
      return handleSearchError(err, req, reply);
    }
  });

  app.post('/api/search/replace-apply', async (req, reply) => {
    const parsed = replaceApplySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({
        error: apiT(localeOf(req), 'search.invalidQuery'),
        issues: parsed.error.issues,
      });
    }
    try {
      const scope = await scopeFor(req);
      requireWriterOrAdmin(scope);
      const result = await service.apply(scope, parsed.data);
      return reply.send(result);
    } catch (err) {
      return handleSearchError(err, req, reply);
    }
  });
}

/** Maps `WorkspaceSearchError` to a localized 400 and delegates everything else. */
function handleSearchError(err: unknown, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof WorkspaceSearchError) {
    const key = SEARCH_ERROR_KEYS[err.code] ?? 'search.invalidQuery';
    return reply.status(400).send({
      error: apiT(localeOf(req), key, { detail: err.message }),
      code: err.code,
    });
  }
  return handleWorkspaceError(err, req, reply);
}
