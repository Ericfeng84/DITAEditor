// ---------------------------------------------------------------------------
// knip collector — unused files, exports, types and dependency drift.
//
// `knip --config knip.json --reporter json` exits 1 whenever it finds issues,
// so the JSON on stdout (not the exit code) is the source of truth. Verified
// shape (reports/maintainability/tooling-verification.md §5):
//   { files: string[], issues: [{ file, dependencies[], devDependencies[],
//     optionalPeerDependencies[], unlisted[], binaries[], unresolved[],
//     exports[], types[], enumMembers{}, duplicates[], catalog[] }] }
// where every item is `{ name, line, col, pos }`.
// ---------------------------------------------------------------------------
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { PACKAGES, REPO_ROOT, resolvePackageByPath, toRepoRelativePath } from '../packages.mjs';

/**
 * @param {string[]} args
 * @param {{ cwd?: string, timeoutMs?: number }} [options]
 */
function runBin(bin, args, { cwd = REPO_ROOT, timeoutMs = 10 * 60_000 } = {}) {
  const executable = process.platform === 'win32' ? `${bin}.cmd` : bin;
  const command = resolve(REPO_ROOT, 'node_modules', '.bin', executable);
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolvePromise({ code: null, stdout, stderr: `${stderr}${String(error)}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr, timedOut });
    });
  });
}

/**
 * `enumMembers` is an object of `enumName -> items[]` in knip 5, but older
 * reporters emitted a flat array. Normalise both to a flat name list.
 *
 * @param {any} value
 * @returns {{ name: string, line?: number }[]}
 */
function flattenEnumMembers(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter((item) => item && typeof item.name === 'string');
  if (typeof value === 'object') {
    return Object.values(value).flatMap((items) => (Array.isArray(items) ? flattenEnumMembers(items) : []));
  }
  return [];
}

/**
 * @param {any[]} list
 * @returns {string[]}
 */
function names(list) {
  if (!Array.isArray(list)) return [];
  return list.map((item) => (typeof item === 'string' ? item : item?.name)).filter((name) => typeof name === 'string');
}

/**
 * @param {{ rawDir: string, sloc?: any, repoRoot?: string }} options
 */
export async function collectKnip({ rawDir, sloc, repoRoot = REPO_ROOT }) {
  const rawPath = join(rawDir, 'knip.json');
  const result = await runBin('knip', ['--config', 'knip.json', '--reporter', 'json'], { cwd: repoRoot });

  /** @type {any} */
  let report = null;
  const stdout = result.stdout.trim();
  if (stdout.startsWith('{')) {
    try {
      report = JSON.parse(stdout);
    } catch {
      report = null;
    }
  }
  if (!report) {
    try {
      report = JSON.parse(await readFile(rawPath, 'utf8'));
    } catch {
      report = null;
    }
  }

  await mkdir(rawDir, { recursive: true });
  if (report) await writeFile(rawPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  if (!report) {
    return {
      status: 'failed',
      generatedAt: new Date().toISOString(),
      error: result.stderr.trim() || 'knip produced no JSON output',
      packages: {},
      root: null,
      totals: {},
    };
  }

  /** @type {Record<string, any>} */
  const packages = {};
  for (const pkg of PACKAGES) {
    packages[pkg.id] = {
      id: pkg.id,
      unusedFiles: [],
      unusedExports: [],
      unusedTypes: [],
      unusedEnumMembers: [],
      unusedDependencies: [],
      unusedDevDependencies: [],
      optionalPeerDependencies: [],
      unlisted: [],
      unresolved: [],
      binaries: [],
      duplicates: [],
      catalog: [],
    };
  }
  const root = {
    id: 'root',
    unusedFiles: [],
    unusedExports: [],
    unusedTypes: [],
    unusedEnumMembers: [],
    unusedDependencies: [],
    unusedDevDependencies: [],
    optionalPeerDependencies: [],
    unlisted: [],
    unresolved: [],
    binaries: [],
    duplicates: [],
    catalog: [],
  };

  /**
   * @param {string} filePath
   */
  const bucketFor = (filePath) => {
    const pkg = resolvePackageByPath(filePath);
    return pkg ? packages[pkg.id] : root;
  };

  for (const file of Array.isArray(report.files) ? report.files : []) {
    const relPath = toRepoRelativePath(file);
    bucketFor(relPath).unusedFiles.push(relPath);
  }

  for (const issue of Array.isArray(report.issues) ? report.issues : []) {
    const relPath = toRepoRelativePath(issue.file ?? '');
    const bucket = bucketFor(relPath);
    bucket.unusedExports.push(...names(issue.exports));
    bucket.unusedTypes.push(...names(issue.types));
    bucket.unusedEnumMembers.push(...flattenEnumMembers(issue.enumMembers).map((item) => item.name));
    bucket.unusedDependencies.push(...names(issue.dependencies));
    bucket.unusedDevDependencies.push(...names(issue.devDependencies));
    bucket.optionalPeerDependencies.push(...names(issue.optionalPeerDependencies));
    bucket.unlisted.push(...names(issue.unlisted));
    bucket.unresolved.push(...names(issue.unresolved));
    bucket.binaries.push(...names(issue.binaries));
    bucket.duplicates.push(...names(issue.duplicates));
    bucket.catalog.push(...names(issue.catalog));
  }

  /**
   * @param {any} bucket
   * @param {string | null} pkgSloc
   */
  const finalise = (bucket, pkgSloc) => {
    bucket.counts = {
      unusedFiles: bucket.unusedFiles.length,
      unusedExports: bucket.unusedExports.length,
      unusedTypes: bucket.unusedTypes.length,
      unusedEnumMembers: bucket.unusedEnumMembers.length,
      unusedDependencies: bucket.unusedDependencies.length,
      unusedDevDependencies: bucket.unusedDevDependencies.length,
      unlisted: bucket.unlisted.length,
      unresolved: bucket.unresolved.length,
      duplicates: bucket.duplicates.length,
      dependencyIssues:
        bucket.unusedDependencies.length +
        bucket.unusedDevDependencies.length +
        bucket.unlisted.length +
        bucket.unresolved.length +
        bucket.duplicates.length,
    };
    bucket.deadCodeTotal = bucket.counts.unusedFiles + bucket.counts.unusedExports + bucket.counts.unusedTypes + bucket.counts.unusedEnumMembers;
    bucket.exportsPerKLOC =
      pkgSloc && pkgSloc > 0
        ? Math.round(((bucket.counts.unusedExports + bucket.counts.unusedTypes) / pkgSloc) * 1000 * 100) / 100
        : 0;
    return bucket;
  };

  for (const pkg of PACKAGES) {
    finalise(packages[pkg.id], sloc?.packages?.[pkg.id]?.sloc ?? 0);
  }
  finalise(root, sloc?.totals?.sloc ?? 0);

  const all = [root, ...Object.values(packages)];
  const totals = all.reduce(
    (acc, bucket) => {
      for (const [key, value] of Object.entries(bucket.counts)) acc[key] = (acc[key] ?? 0) + value;
      acc.deadCodeTotal += bucket.deadCodeTotal;
      return acc;
    },
    {
      unusedFiles: 0,
      unusedExports: 0,
      unusedTypes: 0,
      unusedEnumMembers: 0,
      unusedDependencies: 0,
      unusedDevDependencies: 0,
      unlisted: 0,
      unresolved: 0,
      duplicates: 0,
      dependencyIssues: 0,
      deadCodeTotal: 0,
    },
  );

  return {
    status: 'collected',
    generatedAt: new Date().toISOString(),
    totals,
    packages,
    root,
    rawPath: toRepoRelativePath(rawPath),
    exitCode: result.code,
    stderr: result.stderr.trim().slice(0, 2000),
    timedOut: result.timedOut,
  };
}
