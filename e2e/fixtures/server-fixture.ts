/**
 * Boots one real `@dita/api` server per Playwright worker.
 *
 * Nothing is mocked: the workbench talks to Fastify over HTTP, Fastify talks to SQLite and to the
 * local Git repository. The only thing the fixture controls is *where* that state lives — every
 * data directory sits inside a fresh `fs.mkdtemp()` root, so two parallel workers (or a developer's
 * `pnpm dev` session) can never see each other's manuals, locks or publish output.
 *
 * The workspace is seeded from `samples/demo-dita-project`, which is treated as a read-only
 * template: `seedSampleWorkspace()` copies it (dropping `.git`) into the temp root, and the
 * registry then initialises a throw-away Git repository there. Neither `samples/` nor
 * `.dita-workspaces/` in the checkout is ever written to.
 *
 * The temp root keeps the *basename* of the bundled sample on purpose: `@dita/api` only treats a
 * workspace as the seeded built-in demo manual (and only then initialises its Git repository at
 * boot, BUG-08) when the directory is called `demo-dita-project`. Naming it `workspace` would
 * silently test the "arbitrary configured workspace" path instead of the shipped default layout.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from '@dita/api';
import { test as base, expect, type Page, type TestInfo } from '@playwright/test';
import {
  SAMPLE_PROJECT_DIR,
  WEB_DIST_DIR,
  applyDitaOtEnv,
  loadEnv,
  readWebUrlOverride,
} from './env';

/** Seeded identities; mirrors `apps/api/src/modules/identity/identity-service.ts`. */
export const E2E_USERS = {
  admin: 'u-admin',
  writerLin: 'u-writer-lin',
  writerChen: 'u-writer-chen',
  viewerZhou: 'u-viewer-zhou',
} as const;

export type E2EUserId = (typeof E2E_USERS)[keyof typeof E2E_USERS];

/** Scope headers the workbench sends once an editor session is active. */
export interface ApiScope {
  user?: E2EUserId;
  manualId?: string | null;
  branch?: string | null;
}

export interface E2eFileRecord {
  path: string;
  content: string;
  contentHash: string;
  [key: string]: unknown;
}

/** Thin typed wrapper over `fetch` that always applies the workbench's identity/scope headers. */
export class E2eApi {
  constructor(
    private readonly origin: string,
    private readonly defaults: { user: E2EUserId; manualId: string; branch: string },
  ) {}

  private headers(scope: ApiScope = {}): Record<string, string> {
    const headers: Record<string, string> = {
      'x-dita-user-id': scope.user ?? this.defaults.user,
    };
    const manualId = scope.manualId ?? this.defaults.manualId;
    const branch = scope.branch ?? this.defaults.branch;
    if (manualId) headers['x-dita-manual-id'] = manualId;
    if (branch) headers['x-dita-branch'] = branch;
    return headers;
  }

  url(pathname: string): string {
    return new URL(pathname, `${this.origin}/`).toString();
  }

  async raw(pathname: string, init: RequestInit = {}, scope: ApiScope = {}): Promise<Response> {
    return fetch(this.url(pathname), {
      ...init,
      headers: { ...this.headers(scope), ...(init.headers as Record<string, string> | undefined) },
    });
  }

  async get<T>(pathname: string, scope: ApiScope = {}): Promise<T> {
    const response = await this.raw(pathname, {}, scope);
    return this.readJson<T>(response, pathname);
  }

  async post<T>(pathname: string, body: unknown, scope: ApiScope = {}): Promise<T> {
    const response = await this.raw(
      pathname,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      scope,
    );
    return this.readJson<T>(response, pathname);
  }

  async patch<T>(pathname: string, body: unknown, scope: ApiScope = {}): Promise<T> {
    const response = await this.raw(
      pathname,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      scope,
    );
    return this.readJson<T>(response, pathname);
  }

  async delete<T>(pathname: string, scope: ApiScope = {}): Promise<T> {
    const response = await this.raw(pathname, { method: 'DELETE' }, scope);
    return this.readJson<T>(response, pathname);
  }

  /** `GET /api/files/content` — resolves the caller's overlay (baseline + own drafts). */
  async readFile(filePath: string, scope: ApiScope = {}): Promise<E2eFileRecord> {
    return this.get<E2eFileRecord>(
      `/api/files/content?path=${encodeURIComponent(filePath)}`,
      scope,
    );
  }

  private async readJson<T>(response: Response, pathname: string): Promise<T> {
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`[e2e] ${pathname} failed: ${response.status} ${text.slice(0, 800)}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }
}

export interface E2eServer {
  /** `http://127.0.0.1:<ephemeral>` — reaches both `/api/*` and the built web bundle. */
  origin: string;
  /** Where pages should navigate: {@link origin}, or `E2E_WEB_URL` when that override is set. */
  pageOrigin: string;
  /** Temp root holding workspace/db/worktrees/publish/drafts/ingest. Removed on teardown. */
  rootDir: string;
  /** Shared baseline worktree of the seeded demo manual (a throw-away Git repository). */
  workspaceDir: string;
  importsRootDir: string;
  manualId: string;
  manualName: string;
  manualBranch: string;
  api: E2eApi;
  close: () => Promise<void>;
}

interface ManualSummary {
  id: string;
  name: string;
  isBuiltin: boolean;
  exists: boolean;
  currentBranch: string;
}

interface ManualListSnapshot {
  manuals: ManualSummary[];
}

function makeTempRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'dita-e2e-'));
}

/**
 * Records console errors, uncaught page errors and 5xx API responses for one page.
 *
 * The role fixtures call `flush()` in teardown so a failing test always ships the browser-side
 * evidence (`browser-diagnostics` attachment) next to the Playwright trace.
 */
export interface PageDiagnostics {
  consoleErrors: string[];
  pageErrors: string[];
  serverErrors: string[];
  flush: (testInfo: TestInfo) => Promise<void>;
}

export function collectPageDiagnostics(page: Page): PageDiagnostics {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];

  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    consoleErrors.push(`${message.location().url}: ${message.text()}`);
  });
  page.on('pageerror', (error) => {
    pageErrors.push(error.stack ?? error.message);
  });
  page.on('response', (response) => {
    if (response.status() < 500) return;
    serverErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
  });

  return {
    consoleErrors,
    pageErrors,
    serverErrors,
    flush: async (testInfo: TestInfo) => {
      if (consoleErrors.length === 0 && pageErrors.length === 0 && serverErrors.length === 0) {
        return;
      }
      await testInfo.attach('browser-diagnostics', {
        body: JSON.stringify({ consoleErrors, pageErrors, serverErrors }, null, 2),
        contentType: 'application/json',
      });
    },
  };
}

/** Fails the test when the page logged an uncaught error or the API answered with a 5xx. */
export function expectNoPageFailures(
  diagnostics: { pageErrors: string[]; serverErrors: string[] },
  message = 'browser/API failures',
): void {
  expect(diagnostics.pageErrors, `${message}: uncaught page errors`).toEqual([]);
  expect(diagnostics.serverErrors, `${message}: 5xx API responses`).toEqual([]);
}

async function startServer(): Promise<E2eServer> {
  loadEnv();
  applyDitaOtEnv();

  const pageOverride = readWebUrlOverride();
  if (!pageOverride && !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
    throw new Error(
      `[e2e] apps/web/dist/index.html is missing (${WEB_DIST_DIR}).\n` +
        '  Build the workbench first: pnpm --filter @dita/web build\n' +
        '  Or point the suite at a dev server: E2E_WEB_URL=http://localhost:5173 pnpm test:e2e',
    );
  }

  const rootDir = makeTempRoot();
  // Same basename as the bundled sample: that is what makes it the *built-in demo manual*, and it
  // is the only layout where the API eagerly initialises Git at boot (BUG-08).
  const sampleProjectDirName = path.basename(SAMPLE_PROJECT_DIR);
  const workspaceDir = path.join(rootDir, sampleProjectDirName);
  const importsRootDir = path.join(rootDir, 'imports');
  mkdirSync(importsRootDir, { recursive: true });

  const app = createServer({
    workspaceDir,
    importsRootDir,
    dbPath: path.join(rootDir, 'e2e.sqlite'),
    worktreesRootDir: path.join(rootDir, 'git-worktrees'),
    publishRootDir: path.join(rootDir, 'publish'),
    draftAssetsRootDir: path.join(rootDir, 'draft-assets'),
    ingestRootDir: path.join(rootDir, 'ingest'),
    sampleTemplateDir: SAMPLE_PROJECT_DIR,
    webDistDir: WEB_DIST_DIR,
    // Silence the per-request logger: Playwright already fails the test on real errors and the
    // worker output stays readable with `--reporter=list`.
    logger: false,
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address() as AddressInfo | string | null;
  if (!address || typeof address === 'string') {
    await app.close();
    throw new Error('[e2e] the API server did not expose a TCP port');
  }
  const origin = `http://127.0.0.1:${address.port}`;

  const bootstrapApi = new E2eApi(origin, {
    user: E2E_USERS.admin,
    manualId: '',
    branch: '',
  });
  const snapshot = await bootstrapApi.get<ManualListSnapshot>('/api/manuals');

  // The seeded workspace id is derived from its temp path, so it must be discovered, not assumed.
  const seeded =
    snapshot.manuals.find(
      (manual) => manual.isBuiltin && manual.name === sampleProjectDirName,
    ) ??
    snapshot.manuals.find((manual) => manual.isBuiltin) ??
    snapshot.manuals[0];
  if (!seeded) {
    await app.close();
    rmSync(rootDir, { recursive: true, force: true });
    throw new Error('[e2e] the API server registered no manual for the seeded sample project');
  }
  if (seeded.exists === false) {
    await app.close();
    rmSync(rootDir, { recursive: true, force: true });
    throw new Error(`[e2e] seeded manual "${seeded.name}" is missing on disk: ${workspaceDir}`);
  }

  const api = new E2eApi(origin, {
    user: E2E_USERS.admin,
    manualId: seeded.id,
    branch: seeded.currentBranch,
  });

  return {
    origin,
    pageOrigin: pageOverride ?? origin,
    rootDir,
    workspaceDir,
    importsRootDir,
    manualId: seeded.id,
    manualName: seeded.name,
    manualBranch: seeded.currentBranch,
    api,
    close: async () => {
      await app.close();
      if (process.env.E2E_KEEP_TMP) {
        // Debugging aid: keeps the throw-away workspace + SQLite database for post-mortem
        // inspection (drafts, locks, Git state) instead of deleting the whole temp root.
        console.log(`[e2e] keeping temp workspace for inspection: ${rootDir}`);
        return;
      }
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

export const test = base.extend<Record<never, never>, { e2eServer: E2eServer }>({
  // Worker scope: one server + temp workspace per Playwright worker, torn down when it exits.
  e2eServer: [
    async ({}, use) => {
      const server = await startServer();
      await use(server);
      await server.close();
    },
    { scope: 'worker' },
  ],
});

export { expect };
