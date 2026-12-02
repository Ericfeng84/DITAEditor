/**
 * Manual-level helpers shared by Stage 2 specs.
 *
 * Creating a manual is pure setup: it uploads fixture files through `POST /api/manuals` instead of
 * clicking the hub form, so a spec that is about the *editor* never spends 20 seconds fighting
 * dialogs. The hub's own creation flow is exercised once, by `01-hub-and-manual-lifecycle`.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './env';
import { E2E_USERS, type E2eServer, type E2EUserId } from './server-fixture';

/** Fixture directories are written repo-relative in the specs; resolve them from the repo root. */
function resolveFixtureDir(dir: string): string {
  return path.isAbsolute(dir) ? dir : path.join(REPO_ROOT, dir);
}

/** Subset of `ManualView` (`apps/api/src/modules/manuals/manual-registry-service.ts`). */
export interface ManualView {
  id: string;
  name: string;
  description: string;
  rootDir: string;
  defaultRootMap: string | null;
  isBuiltin: boolean;
  archived: boolean;
  exists: boolean;
  currentBranch: string;
  stats: { totalTopics: number; totalMaps: number };
  activeAssignmentCount: number;
  myActiveAssignmentCount: number;
  createdBy: string;
  protectedBranches: string[];
  sourceLang: string | null;
}

export interface ManualListSnapshot {
  defaultRootDir: string;
  importsRootDir: string;
  manuals: ManualView[];
  activeManualId: string | null;
}

export interface FixtureFile {
  /** POSIX path inside the manual root (`concepts/a.dita`). */
  path: string;
  /** `utf8` text, or `base64` for binary fixtures such as the PNG. */
  content: string;
  encoding?: 'utf8' | 'base64';
}

/** Every `.dita`/`.ditamap`/`.ditaval`/image under `dir`, ready for `POST /api/manuals`. */
export function readFixtureFiles(dir: string): FixtureFile[] {
  const files: FixtureFile[] = [];
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        const binary = /\.(png|jpg|jpeg|gif|webp)$/i.test(entry.name);
        files.push(
          binary
            ? { path: rel, content: readFileSync(abs).toString('base64'), encoding: 'base64' }
            : { path: rel, content: readFileSync(abs, 'utf8') },
        );
      }
    }
  };
  walk(dir, '');
  return files;
}

/** Reads one text fixture without the `POST /api/manuals` payload wrapper. */
export function readFixtureText(dir: string, relativePath: string): string {
  return readFileSync(path.join(resolveFixtureDir(dir), relativePath), 'utf8');
}

/** Real byte size of a fixture (specs assert on the PNG the editor served). */
export function fixtureSize(dir: string, relativePath: string): number {
  return statSync(path.join(resolveFixtureDir(dir), relativePath)).size;
}

export interface CreateManualOptions {
  name: string;
  description?: string;
  files?: FixtureFile[];
  scaffold?: 'blank' | 'starter';
  /** Defaults to `true`: every Stage 2 spec needs a Git baseline to diff/check-in against. */
  initGit?: boolean;
  sourceLang?: string;
  userId?: E2EUserId;
}

/**
 * Creates a manual and returns its `ManualView`.
 *
 * `initGit: true` gives the manual an initial commit, which is what makes "clean worktree until
 * check-in" assertable (`GET /api/git/status` must report no dirty files).
 */
export async function createManual(
  server: E2eServer,
  options: CreateManualOptions,
): Promise<ManualView> {
  const response = await server.api.post<{ manual: ManualView }>(
    '/api/manuals',
    {
      // `mode: 'create'` always scaffolds and silently ignores `files`; uploading a fixture tree
      // requires the `import` mode (`ManualRegistryService.create` → `importBatchFiles`).
      mode: options.files === undefined ? 'create' : 'import',
      name: options.name,
      ...(options.description === undefined ? {} : { description: options.description }),
      ...(options.scaffold === undefined ? {} : { scaffold: options.scaffold }),
      ...(options.files === undefined ? {} : { files: options.files }),
      ...(options.initGit === undefined ? {} : { initGit: options.initGit }),
      ...(options.sourceLang === undefined ? {} : { sourceLang: options.sourceLang }),
    },
    { user: options.userId ?? E2E_USERS.admin, manualId: '', branch: '' },
  );
  return response.manual;
}

/** Creates a manual whose whole file tree comes from a fixture directory. */
export async function createManualFromFixtureDir(
  server: E2eServer,
  fixtureDir: string,
  name: string,
  options: { initGit?: boolean; sourceLang?: string } = {},
): Promise<ManualView> {
  return createManual(server, {
    name,
    files: readFixtureFiles(resolveFixtureDir(fixtureDir)),
    ...(options.initGit === undefined ? {} : { initGit: options.initGit }),
    ...(options.sourceLang === undefined ? {} : { sourceLang: options.sourceLang }),
  });
}

export async function listManuals(server: E2eServer, userId: E2EUserId = E2E_USERS.admin): Promise<ManualView[]> {
  const snapshot = await server.api.get<ManualListSnapshot>('/api/manuals?includeArchived=1', {
    user: userId,
    manualId: '',
    branch: '',
  });
  return snapshot.manuals;
}

/** Looks a manual up by its (unique) name so a spec never hard-codes a generated id. */
export async function findManualByName(
  server: E2eServer,
  name: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<ManualView> {
  const manual = (await listManuals(server, userId)).find((item) => item.name === name);
  if (!manual) throw new Error(`manual "${name}" is not registered on the e2e server`);
  return manual;
}

/** Unique-but-readable names, so a re-run on a kept temp workspace (`E2E_KEEP_TMP=1`) never clashes. */
export function uniqueName(base: string): string {
  return `${base} ${Date.now().toString(36).slice(-5)}`;
}

/** `GET /api/git/status` for one manual + branch. */
/**
 * `GET /api/git/status` payload (`apps/api/src/modules/git/routes.ts:290-315`): the shared work dir is
 * always clean in Phase 13, so `dirtyFiles` lists the caller's own drafts while `externalDirtyFiles`
 * lists on-disk edits made by external tools.
 */
export interface GitStatusPayload {
  branch: string;
  isClean: boolean;
  dirtyFiles: { path: string; status: string }[];
  externalDirtyFiles: { path: string; status: string }[];
  externalDirtyCount: number;
  userDrafts: { filePath: string; kind?: string }[];
  locks: unknown[];
  workDir: string;
}

export async function readGitStatus(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<GitStatusPayload> {
  return server.api.get<GitStatusPayload>('/api/git/status', {
    user: userId,
    manualId: manual.id,
    branch: manual.currentBranch,
  });
}

/** Flattened workspace file paths (Phase 13: the caller's own overlay is included). */
export async function listWorkspacePaths(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<string[]> {
  interface TreeNode {
    path: string;
    kind: string;
    children?: TreeNode[];
  }
  const tree = await server.api.get<{ files: TreeNode[] }>('/api/files/tree', {
    user: userId,
    manualId: manual.id,
    branch: manual.currentBranch,
  });
  const flatten = (nodes: TreeNode[], into: string[] = []): string[] => {
    for (const node of nodes) {
      into.push(node.path);
      if (node.children) flatten(node.children, into);
    }
    return into;
  };
  return flatten(tree.files);
}

/** One file read back through `GET /api/files/content` (Phase 13: the caller's own overlay). */
export interface ManualFileRecord {
  path: string;
  content: string;
  contentHash?: string;
}

/**
 * Reads a file through the API instead of the UI.
 *
 * Specs assert on the *serialized* XML after a save; switching the UI to Source mode and scraping
 * CodeMirror only proves what is rendered. This is the same payload the source editor loads.
 */
export async function readManualFile(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  filePath: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<ManualFileRecord> {
  const scope = { user: userId, manualId: manual.id, branch: manual.currentBranch };
  return server.api.readFile(filePath, scope);
}

/** Convenience wrapper for specs that assert on the serialized XML text itself. */
export async function readManualText(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  filePath: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<string> {
  const record = await readManualFile(server, manual, filePath, userId);
  return record.content;
}
