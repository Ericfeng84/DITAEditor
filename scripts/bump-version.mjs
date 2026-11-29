#!/usr/bin/env node
/**
 * Single-source release version bump.
 *
 * Usage:
 *   node scripts/bump-version.mjs <version>   # e.g. 1.10.0 or v1.10.0
 *   node scripts/bump-version.mjs --check     # verify all 7 targets agree
 *
 * Zero dependencies: plain Node ESM + `node:fs`. The repository root is resolved from this
 * script's location (`<root>/scripts/bump-version.mjs`), so the same script can be copied into
 * a throwaway fixture tree by tests.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');

const PACKAGE_JSON_TARGETS = [
  'package.json',
  'packages/dita-core/package.json',
  'apps/api/package.json',
  'apps/web/package.json',
  'apps/site/package.json',
  'apps/desktop/package.json',
];

const CORE_INDEX_TARGET = 'packages/dita-core/src/index.ts';
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CORE_VERSION_PATTERN = /(export const DITA_CORE_VERSION = ')([^']*)(')/;

function normalizeVersion(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^v/i, '');
  return SEMVER_PATTERN.test(trimmed) ? trimmed : null;
}

function packageVersionPath(relativePath) {
  return join(repoRoot, relativePath);
}

function readPackageVersion(relativePath) {
  const raw = readFileSync(packageVersionPath(relativePath), 'utf8');
  const match = /"version"\s*:\s*"([^"]*)"/.exec(raw);
  return match?.[1] ?? null;
}

function readCoreVersion() {
  const raw = readFileSync(join(repoRoot, CORE_INDEX_TARGET), 'utf8');
  const match = CORE_VERSION_PATTERN.exec(raw);
  return match?.[2] ?? null;
}

function readAllVersions() {
  return [
    ...PACKAGE_JSON_TARGETS.map((relativePath) => ({
      relativePath,
      version: readPackageVersion(relativePath),
    })),
    { relativePath: CORE_INDEX_TARGET, version: readCoreVersion() },
  ];
}

function writePackageVersion(relativePath, version) {
  const absolutePath = packageVersionPath(relativePath);
  const raw = readFileSync(absolutePath, 'utf8');
  const next = raw.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`);
  if (next !== raw) writeFileSync(absolutePath, next, 'utf8');
}

function writeCoreVersion(version) {
  const absolutePath = join(repoRoot, CORE_INDEX_TARGET);
  const raw = readFileSync(absolutePath, 'utf8');
  if (!CORE_VERSION_PATTERN.test(raw)) {
    throw new Error(`${CORE_INDEX_TARGET} has no "export const DITA_CORE_VERSION = '…';" line`);
  }
  const next = raw.replace(CORE_VERSION_PATTERN, `$1${version}$3`);
  if (next !== raw) writeFileSync(absolutePath, next, 'utf8');
}

function printMismatches(expected, entries) {
  console.error(`release:check expected every target to be ${expected}`);
  console.error('');
  for (const { relativePath, version } of entries) {
    const marker = version === expected ? 'ok  ' : 'FAIL';
    console.error(`  ${marker} ${relativePath}: ${version ?? '<missing>'}`);
  }
  console.error('');
}

function runCheck() {
  const entries = readAllVersions();
  const missing = entries.filter(({ version }) => !version);
  if (missing.length > 0) {
    printMismatches('<unknown>', entries);
    return 1;
  }
  const expected = entries[0].version;
  const mismatched = entries.filter(({ version }) => version !== expected);
  if (mismatched.length > 0) {
    printMismatches(expected, entries);
    return 1;
  }
  console.log(`release:check ok — all ${entries.length} targets are ${expected}`);
  return 0;
}

function runBump(rawVersion) {
  const version = normalizeVersion(rawVersion);
  if (!version) {
    console.error(
      `Invalid version "${rawVersion ?? ''}". Expected semver like 1.10.0 or v1.10.0 ` +
        `(pattern ${SEMVER_PATTERN}).`,
    );
    return 1;
  }

  for (const relativePath of PACKAGE_JSON_TARGETS) {
    const absolutePath = packageVersionPath(relativePath);
    if (!existsSync(absolutePath)) {
      console.error(`Missing ${relativePath} under ${repoRoot}`);
      return 1;
    }
    writePackageVersion(relativePath, version);
  }
  writeCoreVersion(version);

  const entries = readAllVersions();
  console.log(`release:bump ${version}`);
  for (const { relativePath } of entries) console.log(`  updated ${relativePath}`);
  return runCheck();
}

const args = process.argv.slice(2);
if (args.includes('--check')) {
  process.exitCode = runCheck();
} else if (args.length === 1 && !args[0].startsWith('-')) {
  process.exitCode = runBump(args[0]);
} else {
  console.error('Usage: node scripts/bump-version.mjs <version> | --check');
  process.exitCode = 1;
}
