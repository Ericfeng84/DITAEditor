import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DITA_CORE_VERSION } from '@dita/core';
import { createServer } from '../src/index.js';

const tempDirs: string[] = [];
const originalAppVersion = process.env.DITA_APP_VERSION;

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-health-version-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'workspace');
  const importsDir = path.join(root, 'manuals');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(importsDir, { recursive: true });
  return {
    root,
    projectDir,
    importsDir,
    dbPath: path.join(root, 'health.sqlite'),
    worktreesRootDir: path.join(root, 'worktrees'),
  };
}

function createApp(overrides: { appVersion?: string } = {}) {
  const fixture = makeFixture();
  const app = createServer({
    workspaceDir: fixture.projectDir,
    importsRootDir: fixture.importsDir,
    dbPath: fixture.dbPath,
    worktreesRootDir: fixture.worktreesRootDir,
    publishRootDir: path.join(fixture.root, 'publish'),
    logger: false,
    ...overrides,
  });
  return { app, fixture };
}

function packageVersion(): string {
  const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { version: string }).version;
}

afterEach(() => {
  if (originalAppVersion === undefined) delete process.env.DITA_APP_VERSION;
  else process.env.DITA_APP_VERSION = originalAppVersion;
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('GET /health version reporting', () => {
  it('reports the package version and core version by default', async () => {
    delete process.env.DITA_APP_VERSION;
    const { app } = createApp();

    try {
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(response.statusCode).toBe(200);
      const body = response.json() as { status: string; version?: string; coreVersion?: string };
      expect(body.status).toBe('ok');
      expect(body.version).toBe(packageVersion());
      expect(body.coreVersion).toBe(DITA_CORE_VERSION);
    } finally {
      await app.close();
    }
  });

  it('prefers an explicit appVersion (normalising a leading v)', async () => {
    delete process.env.DITA_APP_VERSION;
    const { app } = createApp({ appVersion: 'v2.3.4' });

    try {
      const response = await app.inject({ method: 'GET', url: '/health' });
      const body = response.json() as { version?: string };
      expect(body.version).toBe('2.3.4');
    } finally {
      await app.close();
    }
  });

  it('falls back through DITA_APP_VERSION and ignores invalid values', async () => {
    process.env.DITA_APP_VERSION = '3.1.0' as string;
    const { app } = createApp({ appVersion: 'not-a-version' });

    try {
      const response = await app.inject({ method: 'GET', url: '/health' });
      const body = response.json() as { version?: string };
      expect(body.version).toBe('3.1.0');
    } finally {
      await app.close();
    }
  });
});
