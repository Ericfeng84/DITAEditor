import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { handleWorkspaceError } from '../files/routes.js';
import { sendMaybeGzipJson } from '../compressed-json.js';
import type { WorkspaceSemanticIndexer } from './semantic-indexer.js';
import type { ManualContextResolver } from '../manuals/manual-context-resolver.js';
import type { IdentityService } from '../identity/identity-service.js';

const resolveDocumentSchema = z.object({
  filePath: z.string().min(1),
  rootMapPath: z.string().nullable().optional(),
  /**
   * Phase 21: allow the server to pick the workspace's top-level `.ditamap` when
   * `rootMapPath` is absent/`null`. Defaults to `false`, so every pre-Phase-21 caller keeps
   * the old "no root map => no keyspace" behaviour.
   */
  autoRootMap: z.boolean().optional(),
  xml: z.string().optional(),
  branch: z.string().optional(),
});

const resolveConrefSchema = z.object({
  sourceFilePath: z.string().min(1),
  sourceTagName: z.string().min(1),
  attrName: z.enum(['conref', 'conkeyref']),
  rawValue: z.string(),
  conrefend: z.string().optional(),
  sourceTopicId: z.string().optional(),
  sourceElementId: z.string().optional(),
  rootMapPath: z.string().nullable().optional(),
  branch: z.string().optional(),
});

export function registerSemanticIndexerRoutes(
  app: FastifyInstance,
  indexer: WorkspaceSemanticIndexer,
  context?: ManualContextResolver,
  identity?: IdentityService,
): void {
  /** Phase 10: every manual + branch owns its own semantic index instance. */
  const indexerFor = async (req: FastifyRequest) =>
    context ? (await context.resolveRequest(req)).indexer : indexer;

  /**
   * Phase 13: semantics are read through the caller's `User Overlay` (baseline + own drafts)
   * whenever an identity is wired; header-less legacy clients stay on the clean baseline.
   */
  const userIdFor = (req: FastifyRequest): string | undefined => {
    if (!identity) return undefined;
    return identity.resolve(req.headers['x-dita-user-id']).id;
  };

  app.get('/api/semantics/context', async (req, reply) => {
    const query = req.query as {
      rootMap?: string;
      ditaval?: string;
      branch?: string;
      includeTopics?: string;
    };
    // P4: `includeTopics=0|false|no` first-paint requests skip the (large) topicIndices array.
    const rawInclude = (query.includeTopics ?? '').toLowerCase();
    const includeTopics = !(rawInclude === '0' || rawInclude === 'false' || rawInclude === 'no');
    try {
      const context = await (await indexerFor(req)).getSemanticContext(
        query.rootMap ?? null,
        query.ditaval ?? null,
        query.branch,
        userIdFor(req),
        { includeTopics },
      );
      // P4: this payload reaches multi-MB sizes; gzip it when the client opts in.
      sendMaybeGzipJson(reply, context);
      return reply;
    } catch (err) {
      return handleWorkspaceError(err, req, reply);
    }
  });

  app.get('/api/semantics/keyspace', async (req, reply) => {
    const query = req.query as { rootMap?: string; branch?: string };
    if (!query.rootMap) {
      return reply.status(400).send({ error: 'Missing required query parameter: rootMap' });
    }
    try {
      const keyspace = await (await indexerFor(req)).getKeyspace(
        query.rootMap,
        query.branch,
        userIdFor(req),
      );
      if (!keyspace) {
        return reply.status(404).send({ error: `Root map not found: ${query.rootMap}` });
      }
      return { keyspace };
    } catch (err) {
      return handleWorkspaceError(err, req, reply);
    }
  });

  app.get('/api/semantics/ids', async (req, reply) => {
    const query = req.query as { filePath?: string; branch?: string };
    try {
      const topics = await (await indexerFor(req)).getTopicIndices(
        query.filePath,
        query.branch,
        userIdFor(req),
      );
      return { topics };
    } catch (err) {
      return handleWorkspaceError(err, req, reply);
    }
  });

  app.get('/api/semantics/ditaval', async (req, reply) => {
    const query = req.query as { path?: string; branch?: string };
    if (!query.path) {
      return reply.status(400).send({ error: 'Missing required query parameter: path' });
    }
    try {
      const res = await (await indexerFor(req)).getDitaval(
        query.path,
        query.branch,
        userIdFor(req),
      );
      if (!res) {
        return reply.status(404).send({ error: `DITAVAL file not found: ${query.path}` });
      }
      if (!res.ok) {
        return reply.status(422).send({ error: res.error.message, xmlError: res.error });
      }
      return { path: query.path, ditaval: res.parsed };
    } catch (err) {
      return handleWorkspaceError(err, req, reply);
    }
  });

  app.post('/api/semantics/resolve-document', async (req, reply) => {
    const parsed = resolveDocumentSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }
    try {
      return await (await indexerFor(req)).resolveDocument({
        filePath: parsed.data.filePath,
        rootMapPath: parsed.data.rootMapPath ?? null,
        autoRootMap: parsed.data.autoRootMap ?? false,
        xml: parsed.data.xml,
        branch: parsed.data.branch,
        userId: userIdFor(req),
      });
    } catch (err) {
      return handleWorkspaceError(err, req, reply);
    }
  });

  app.post('/api/semantics/resolve-conref', async (req, reply) => {
    const parsed = resolveConrefSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.message });
    }
    try {
      return await (await indexerFor(req)).resolveConref({
        sourceFilePath: parsed.data.sourceFilePath,
        sourceTagName: parsed.data.sourceTagName,
        attrName: parsed.data.attrName,
        rawValue: parsed.data.rawValue,
        conrefend: parsed.data.conrefend,
        sourceTopicId: parsed.data.sourceTopicId,
        sourceElementId: parsed.data.sourceElementId,
        rootMapPath: parsed.data.rootMapPath ?? null,
        branch: parsed.data.branch,
        userId: userIdFor(req),
      });
    } catch (err) {
      return handleWorkspaceError(err, req, reply);
    }
  });
}
