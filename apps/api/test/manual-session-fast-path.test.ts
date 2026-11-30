import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { FastifyRequest } from 'fastify';
import type { ManualRow } from '../src/db/schema.js';
import { httpError } from '../src/modules/errors.js';
import type { GitManager } from '../src/modules/git/git-manager.js';
import type { ManualRegistryService } from '../src/modules/manuals/manual-registry-service.js';
import { ManualContextResolver } from '../src/modules/manuals/manual-context-resolver.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

/** Minimal DITA project so `WorkspaceManager.bindRootDir()` + sessions can bind. */
function createProjectDir(prefix: string): string {
  const dir = createTempDir(prefix);
  writeFileSync(
    path.join(dir, 'index.ditamap'),
    ['<?xml version="1.0" encoding="UTF-8"?>', '<map id="index"><title>Fast Path</title></map>', ''].join('\n'),
    'utf8',
  );
  return dir;
}

interface FakeGitOptions {
  /** Whether the project root looks like a Git repository. */
  isRepository: boolean;
  /** Branch currently checked out in the primary (project root) checkout. */
  primaryBranch: string;
  /** Branches that do not exist → `ensureWorktree` throws 404 like the real manager. */
  missingBranches?: string[];
}

interface FakeGitHarness {
  git: GitManager;
  calls: { isRepository: number; currentBranch: number; ensureWorktree: number };
  /** Worktree directories "created" by the fake `ensureWorktree` (real temp dirs). */
  createdWorktrees: string[];
  /** Raw vi mocks for call-argument assertions. */
  mocks: {
    isRepository: Mock;
    currentBranch: Mock;
    ensureWorktree: Mock;
  };
}

/**
 * Spy `GitManager` double: only the three members `ManualContextResolver` touches are
 * implemented. Non-primary branches reuse a stable per-branch temp directory, mirroring the
 * real worktree semantics (primary branch → project root, others → dedicated worktree).
 */
function createFakeGit(options: FakeGitOptions): FakeGitHarness {
  const calls = { isRepository: 0, currentBranch: 0, ensureWorktree: 0 };
  const createdWorktrees: string[] = [];
  const fake = {
    isRepository: vi.fn(() => {
      calls.isRepository += 1;
      return options.isRepository;
    }),
    currentBranch: vi.fn(async () => {
      calls.currentBranch += 1;
      return options.primaryBranch;
    }),
    ensureWorktree: vi.fn(
      async (rootDir: string, branch: string, opts?: { createIfMissing?: boolean }) => {
        calls.ensureWorktree += 1;
        void opts;
        if (options.missingBranches?.includes(branch)) {
          // Real semantics: a missing branch is a 404 and no worktree/ref is created.
          throw httpError(404, 'git.branchNotFound', { branch });
        }
        if (branch === options.primaryBranch) return rootDir;
        const worktree = path.join(
          path.dirname(rootDir),
          `${path.basename(rootDir)}--wt-${branch}`,
        );
        mkdirSync(worktree, { recursive: true });
        createdWorktrees.push(worktree);
        return worktree;
      },
    ),
  };
  return {
    git: fake as unknown as GitManager,
    calls,
    createdWorktrees,
    mocks: fake,
  };
}

function createFakeRegistry(manual: ManualRow): { registry: ManualRegistryService; requireRow: Mock } {
  const requireRow = vi.fn(async () => manual);
  const registry = {
    requireRow,
    findMostRecent: vi.fn(async () => manual),
  };
  return { registry: registry as unknown as ManualRegistryService, requireRow };
}

function createManualRow(rootDir: string): ManualRow {
  const now = Date.now();
  return {
    id: 'manual-fast-path',
    name: 'Fast Path Manual',
    description: '',
    rootDir,
    defaultRootMap: null,
    isBuiltin: 0,
    archived: 0,
    createdBy: 'tester',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
  };
}

function createResolver(projectRootDir: string, harness: FakeGitHarness): ManualContextResolver {
  const { registry } = createFakeRegistry(createManualRow(projectRootDir));
  return new ManualContextResolver({
    registry,
    git: harness.git,
    importsRootDir: createTempDir('dita-fast-path-imports-'),
    registryPath: path.join(tempDirs[tempDirs.length - 1]!, 'registry.json'),
    defaultRootDir: projectRootDir,
  });
}

function fakeRequest(headers: Record<string, string>): FastifyRequest {
  return { headers, query: {} } as unknown as FastifyRequest;
}

describe('ManualContextResolver P1 fast path', () => {
  it('serves a warm resolve without calling currentBranch or ensureWorktree again', async () => {
    const projectRoot = createProjectDir('dita-fast-path-repo-');
    const harness = createFakeGit({ isRepository: true, primaryBranch: 'main' });
    const resolver = createResolver(projectRoot, harness);

    const first = await resolver.resolve('manual-fast-path', 'feature/x');
    expect(harness.calls.ensureWorktree).toBe(1);
    expect(harness.calls.currentBranch).toBe(0);
    expect(first.workDir).toBe(harness.createdWorktrees[0]);
    expect(first.isPrimaryBranch).toBe(false);

    const second = await resolver.resolve('manual-fast-path', 'feature/x');
    expect(second).toBe(first);
    expect(harness.calls.ensureWorktree).toBe(1);
    expect(harness.calls.currentBranch).toBe(0);
  });

  it('never calls currentBranch for the fallback when the request names a branch', async () => {
    const projectRoot = createProjectDir('dita-fast-path-explicit-');
    const harness = createFakeGit({ isRepository: true, primaryBranch: 'main' });
    const resolver = createResolver(projectRoot, harness);

    const session = await resolver.resolve('manual-fast-path', 'feature/first');
    expect(session.branch).toBe('feature/first');
    expect(harness.calls.currentBranch).toBe(0);
    // Exactly one worktree probe is allowed on the cold path.
    expect(harness.calls.ensureWorktree).toBe(1);
  });

  it('resolves a request only once even when several helpers share the same FastifyRequest', async () => {
    const projectRoot = createProjectDir('dita-fast-path-memo-');
    const harness = createFakeGit({ isRepository: true, primaryBranch: 'main' });
    const resolver = createResolver(projectRoot, harness);
    const req = fakeRequest({
      'x-dita-manual-id': 'manual-fast-path',
      'x-dita-branch': 'feature/x',
    });

    const [a, b] = await Promise.all([
      resolver.resolveRequest(req),
      resolver.resolveRequest(req),
    ]);
    expect(b).toBe(a);
    expect(harness.calls.ensureWorktree).toBe(1);
    expect(harness.calls.currentBranch).toBe(0);

    // A different request object resolves (and memoizes) independently.
    const other = await resolver.resolveRequest(fakeRequest({
      'x-dita-manual-id': 'manual-fast-path',
      'x-dita-branch': 'feature/x',
    }));
    expect(other).toBe(a);
    expect(harness.calls.ensureWorktree).toBe(1);
  });

  it('re-probes the workDir after evictBranch and invalidateManual', async () => {
    const projectRoot = createProjectDir('dita-fast-path-evict-');
    const harness = createFakeGit({ isRepository: true, primaryBranch: 'main' });
    const resolver = createResolver(projectRoot, harness);

    await resolver.resolve('manual-fast-path', 'feature/x');
    expect(harness.calls.ensureWorktree).toBe(1);

    resolver.evictBranch('manual-fast-path', 'feature/x');
    const afterEvict = await resolver.resolve('manual-fast-path', 'feature/x');
    expect(harness.calls.ensureWorktree).toBe(2);
    expect(afterEvict.workDir).toBe(harness.createdWorktrees[0]);

    resolver.invalidateManual('manual-fast-path');
    const afterInvalidate = await resolver.resolve('manual-fast-path', 'feature/x');
    expect(harness.calls.ensureWorktree).toBe(3);
    expect(afterInvalidate.workDir).toBe(harness.createdWorktrees[0]);
  });

  it('keeps a missing branch a 404 without creating any worktree', async () => {
    const projectRoot = createProjectDir('dita-fast-path-missing-');
    const harness = createFakeGit({
      isRepository: true,
      primaryBranch: 'main',
      missingBranches: ['ghost'],
    });
    const resolver = createResolver(projectRoot, harness);

    await expect(resolver.resolve('manual-fast-path', 'ghost')).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(harness.createdWorktrees).toHaveLength(0);
    expect(harness.calls.ensureWorktree).toBe(1);
    // Read-only resolution must always probe with createIfMissing: false.
    const firstCall = harness.mocks.ensureWorktree.mock.calls[0] as [
      string,
      string,
      { createIfMissing?: boolean },
    ];
    expect(firstCall[2]?.createIfMissing).toBe(false);
    expect(resolver.sessionCount()).toBe(0);
  });

  it('does not touch git for a manual without a repository', async () => {
    const projectRoot = createProjectDir('dita-fast-path-plain-');
    const harness = createFakeGit({ isRepository: false, primaryBranch: 'main' });
    const resolver = createResolver(projectRoot, harness);

    const session = await resolver.resolve('manual-fast-path', 'main');
    expect(session.workDir).toBe(projectRoot);
    expect(session.isPrimaryBranch).toBe(true);
    expect(harness.calls.currentBranch).toBe(0);
    expect(harness.calls.ensureWorktree).toBe(0);
    // `isRepository` is the detection itself, not a Git subprocess.
    expect(harness.calls.isRepository).toBeGreaterThanOrEqual(1);
  });

  it('uses the remembered default branch for header-less requests without git', async () => {
    const projectRoot = createProjectDir('dita-fast-path-default-');
    const harness = createFakeGit({ isRepository: true, primaryBranch: 'main' });
    const resolver = createResolver(projectRoot, harness);

    resolver.setDefaultBranch('manual-fast-path', 'feature/x');
    const session = await resolver.resolve('manual-fast-path', null);
    expect(session.branch).toBe('feature/x');
    expect(harness.calls.currentBranch).toBe(0);
    expect(harness.calls.ensureWorktree).toBe(1);
  });
});
