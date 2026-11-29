import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { DESKTOP, SITE } from '../src/lib/site.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const bumpScript = path.join(repoRoot, 'scripts/bump-version.mjs');

interface PackageJson {
  name: string;
  version: string;
}

function readJson(filePath: string): PackageJson {
  return JSON.parse(readFileSync(filePath, 'utf8')) as PackageJson;
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function createFixtureRepo(): { root: string; script: string; targets: string[] } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dita-bump-version-'));
  tempDirs.push(root);
  const targets = [
    'package.json',
    'packages/dita-core/package.json',
    'apps/api/package.json',
    'apps/web/package.json',
    'apps/site/package.json',
    'apps/desktop/package.json',
  ];
  for (const relativePath of targets) {
    const absolutePath = path.join(root, relativePath);
    mkdirSync(path.dirname(absolutePath), { recursive: true });
    writeFileSync(absolutePath, `${JSON.stringify({ name: relativePath, version: '1.0.0' }, null, 2)}\n`);
  }
  const coreIndex = path.join(root, 'packages/dita-core/src/index.ts');
  mkdirSync(path.dirname(coreIndex), { recursive: true });
  writeFileSync(coreIndex, "export const DITA_CORE_VERSION = '1.0.0';\n");
  const script = path.join(root, 'scripts/bump-version.mjs');
  mkdirSync(path.dirname(script), { recursive: true });
  copyFileSync(bumpScript, script);
  return { root, script, targets };
}

function runScript(script: string, args: string[]) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: path.dirname(path.dirname(script)),
    encoding: 'utf8',
  });
}

describe('site release version', () => {
  it('derives DESKTOP/SITE versions from the root package.json', () => {
    const rootPackage = readJson(path.join(repoRoot, 'package.json'));
    expect(SITE.version).toBe(rootPackage.version);
    expect(SITE.tag).toBe(`v${rootPackage.version}`);
    expect(DESKTOP.version).toBe(rootPackage.version);
    expect(DESKTOP.tag).toBe(`v${rootPackage.version}`);
    expect(DESKTOP.dmg.name).toContain(`-${rootPackage.version}-`);
  });

  it('keeps bump-version.mjs in sync across every target, including --check', () => {
    const { root, script, targets } = createFixtureRepo();

    const bump = runScript(script, ['v2.0.0']);
    expect(bump.status, bump.stderr).toBe(0);
    for (const relativePath of targets) {
      expect(readJson(path.join(root, relativePath)).version).toBe('2.0.0');
    }
    expect(readFileSync(path.join(root, 'packages/dita-core/src/index.ts'), 'utf8')).toContain(
      "export const DITA_CORE_VERSION = '2.0.0';",
    );

    const check = runScript(script, ['--check']);
    expect(check.status, check.stderr).toBe(0);

    writeFileSync(
      path.join(root, 'apps/api/package.json'),
      `${JSON.stringify({ name: '@dita/api', version: '2.0.1' }, null, 2)}\n`,
    );
    const mismatch = runScript(script, ['--check']);
    expect(mismatch.status).not.toBe(0);
    expect(`${mismatch.stderr}${mismatch.stdout}`).toContain('apps/api/package.json: 2.0.1');
  });

  it('rejects malformed versions without touching any file', () => {
    const { root, script } = createFixtureRepo();

    const result = runScript(script, ['not-a-version']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Invalid version');
    expect(readJson(path.join(root, 'package.json')).version).toBe('1.0.0');
  });
});
