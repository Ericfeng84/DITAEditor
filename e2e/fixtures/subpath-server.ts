/**
 * Boots a second, fully isolated `@dita/api` server whose SPA is mounted under a sub-path
 * (`basePath: '/dita'`) — the deployment shape used behind a reverse proxy.
 *
 * The sub-path build is produced once per machine into `e2e/.cache/web-base-dita` (gitignored) with
 * `vite build --base /dita/`, which is a ~15–30 s step; the sibling specs keep using the regular
 * `/` build in `apps/web/dist`, so nothing else in the suite changes.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createServer } from '@dita/api';
import { E2E_DIR, REPO_ROOT, SAMPLE_PROJECT_DIR, applyDitaOtEnv, loadEnv } from './env';
import { E2eApi, E2E_USERS, type E2eFileRecord } from './server-fixture';

/** The sub-path the isolated deployment is mounted on. */
export const SUB_PATH = '/dita';

const SUB_PATH_DIST_DIR = path.join(E2E_DIR, '.cache', 'web-base-dita');
const WEB_APP_DIR = path.join(REPO_ROOT, 'apps', 'web');

let buildPromise: Promise<string> | null = null;

/**
 * Builds the workbench with `base: '/dita/'` (cached for the whole run). Returns the dist dir.
 * `E2E_REBUILD_SUBPATH=1` forces a rebuild so local iteration is not stuck with a stale bundle.
 */
export function ensureSubPathWebBuild(): Promise<string> {
  if (buildPromise) return buildPromise;
  buildPromise = (async () => {
    const indexPath = path.join(SUB_PATH_DIST_DIR, 'index.html');
    const isFresh = existsSync(indexPath) && process.env.E2E_REBUILD_SUBPATH !== '1';
    if (!isFresh) {
      mkdirSync(path.dirname(SUB_PATH_DIST_DIR), { recursive: true });
      execFileSync(
        'pnpm',
        ['exec', 'vite', 'build', '--base', `${SUB_PATH}/`, '--outDir', SUB_PATH_DIST_DIR, '--emptyOutDir'],
        { cwd: WEB_APP_DIR, stdio: 'pipe', env: process.env },
      );
    }
    const html = readFileSync(indexPath, 'utf8');
    if (!html.includes(`${SUB_PATH}/assets/`)) {
      throw new Error(
        `[e2e] the sub-path build at ${SUB_PATH_DIST_DIR} does not reference ${SUB_PATH}/assets. ` +
          'Re-run with E2E_REBUILD_SUBPATH=1.',
      );
    }
    return SUB_PATH_DIST_DIR;
  })();
  return buildPromise;
}

export interface SubPathServer {
  /** Server origin without the sub-path, e.g. `http://127.0.0.1:41234`. */
  origin: string;
  /** `${origin}/dita` — what a browser (and the SPA) sees. */
  baseUrl: string;
  distDir: string;
  rootDir: string;
  workspaceDir: string;
  manualId: string;
  manualName: string;
  manualBranch: string;
  /** API client whose relative paths resolve under `${SUB_PATH}/`. */
  api: E2eApi;
  close: () => Promise<void>;
}

/** Builds (cached) then boots a fresh server behind the `/dita` sub-path. */
export async function startSubPathServer(): Promise<SubPathServer> {
  loadEnv();
  applyDitaOtEnv();
  const distDir = await ensureSubPathWebBuild();

  const rootDir = mkdtempSync(path.join(tmpdir(), 'dita-e2e-subpath-'));
  const workspaceDir = path.join(rootDir, 'workspace');
  const importsRootDir = path.join(rootDir, 'imports');
  mkdirSync(importsRootDir, { recursive: true });

  const app = createServer({
    basePath: SUB_PATH,
    workspaceDir,
    importsRootDir,
    dbPath: path.join(rootDir, 'e2e.sqlite'),
    worktreesRootDir: path.join(rootDir, 'git-worktrees'),
    publishRootDir: path.join(rootDir, 'publish'),
    draftAssetsRootDir: path.join(rootDir, 'draft-assets'),
    ingestRootDir: path.join(rootDir, 'ingest'),
    sampleTemplateDir: SAMPLE_PROJECT_DIR,
    webDistDir: distDir,
    logger: false,
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address() as AddressInfo | string | null;
  if (!address || typeof address === 'string') {
    await app.close();
    throw new Error('[e2e] the sub-path server did not expose a TCP port');
  }
  const origin = `http://127.0.0.1:${address.port}`;
  const baseUrl = `${origin}${SUB_PATH}`;

  // Relative paths resolve against `<baseUrl>/`, so `/api/manuals` becomes `/dita/api/manuals`.
  const bootstrapApi = new E2eApi(baseUrl, {
    user: E2E_USERS.admin,
    manualId: '',
    branch: '',
  });
  type Snapshot = { manuals: Array<{ id: string; name: string; currentBranch: string; isBuiltin?: boolean }> };
  const snapshot = await bootstrapApi.get<Snapshot>('api/manuals');
  const seeded =
    snapshot.manuals.find((manual) => manual.isBuiltin && manual.name === 'demo-dita-project') ??
    snapshot.manuals.find((manual) => manual.isBuiltin) ??
    snapshot.manuals[0];
  if (!seeded) {
    await app.close();
    rmSync(rootDir, { recursive: true, force: true });
    throw new Error('[e2e] the sub-path server registered no manual for the seeded sample project');
  }

  const api = new E2eApi(baseUrl, {
    user: E2E_USERS.admin,
    manualId: seeded.id,
    branch: seeded.currentBranch,
  });

  return {
    origin,
    baseUrl,
    distDir,
    rootDir,
    workspaceDir,
    manualId: seeded.id,
    manualName: seeded.name,
    manualBranch: seeded.currentBranch,
    api,
    close: async () => {
      // Fastify's close() waits for idle keep-alive sockets; undici's global agent keeps them
      // around, so a bare close() can stall teardown for a minute. Drop them first.
      app.server.closeAllConnections?.();
      await app.close();
      if (process.env.E2E_KEEP_TMP) {
        console.log(`[e2e] keeping temp sub-path workspace: ${rootDir}`);
        return;
      }
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

export type { E2eFileRecord };
