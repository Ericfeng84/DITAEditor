import type { FastifyRequest } from 'fastify';
import type { WorkspaceManager } from './files/workspace-fs.js';
import type { WorkspaceSemanticIndexer } from './indexer/semantic-indexer.js';
import type { IdentityService, IdentityUser } from './identity/identity-service.js';
import type { LockService } from './locks/lock-service.js';
import type { ManualContextResolver } from './manuals/manual-context-resolver.js';

/**
 * Phase 23: the exact `(manual, branch, user)` view a search/refactor request operates on.
 *
 * Every Phase 23 endpoint is a **write to the caller's personal draft overlay** (or a pure
 * read), never a write to the shared branch worktree. This resolver hands out the matching
 * workspace, semantic index, project id, branch and lock scope so the services never have to
 * guess which of those values belong together.
 */
export interface Phase23Scope {
  user: IdentityUser;
  projectId: string;
  branch: string;
  /** Branch worktree root — inspected only, never written. */
  workDir: string;
  /** Manual/project root (contains `.git`). */
  projectRootDir: string;
  workspace: WorkspaceManager;
  indexer: WorkspaceSemanticIndexer;
}

export interface OverlayScopeDeps {
  workspace: WorkspaceManager;
  indexer: WorkspaceSemanticIndexer;
  identity: IdentityService;
  locks: LockService;
  context?: ManualContextResolver;
}

export type ScopeResolver = (req: FastifyRequest) => Promise<Phase23Scope>;

export function createScopeResolver(deps: OverlayScopeDeps): ScopeResolver {
  return async (req) => {
    const user = deps.identity.resolve(req.headers['x-dita-user-id']);
    const session = deps.context ? await deps.context.resolveRequest(req) : null;
    const workDir = session?.workDir ?? deps.workspace.getRootDir();
    const projectRootDir = session?.projectRootDir ?? deps.workspace.getProjectRootDir();
    const projectId = deps.locks.ensureRepository(projectRootDir);
    const branch = session?.branch ?? (await deps.locks.currentBranch(workDir));
    return {
      user,
      projectId,
      branch,
      workDir,
      projectRootDir,
      workspace: session?.workspace ?? deps.workspace,
      indexer: session?.indexer ?? deps.indexer,
    };
  };
}
