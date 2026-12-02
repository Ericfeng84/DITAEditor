// ---------------------------------------------------------------------------
// jscpd collector — token-level clone detection.
//
// Runs the repo's `.jscpd.json` (minLines 10 / minTokens 70) with the report
// directory overridden to `<rawDir>/jscpd`, then reads
// `<rawDir>/jscpd/jscpd-report.json` (`statistics.total` + `duplicates[]`).
//
// Per-package duplication is derived from each block's two file sides, with
// every duplicated region de-duplicated by `file:start:lines` so a region can
// never push a package above 100 %.
// ---------------------------------------------------------------------------
import { rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';

import { PACKAGES, REPO_ROOT, resolvePackageByPath, toRepoRelativePath } from '../packages.mjs';
import { round } from './sloc-collector.mjs';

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
 * @param {{ rawDir: string, sloc?: any, repoRoot?: string }} options
 */
export async function collectJscpd({ rawDir, sloc, repoRoot = REPO_ROOT }) {
  const outputDir = join(rawDir, 'jscpd');
  const rawPath = join(outputDir, 'jscpd-report.json');
  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });

  const result = await runBin('jscpd', ['--config', '.jscpd.json', '--output', outputDir], { cwd: repoRoot });

  /** @type {any} */
  let report = null;
  try {
    report = JSON.parse(await readFile(rawPath, 'utf8'));
  } catch {
    report = null;
  }

  if (!report || !report.statistics) {
    return {
      status: 'failed',
      generatedAt: new Date().toISOString(),
      error: result.stderr.trim() || 'jscpd-report.json missing or unparsable',
      duplicatedLines: 0,
      duplicationPct: 0,
      clones: 0,
      packages: {},
      topBlocks: [],
      crossPackageClones: [],
    };
  }

  const total = report.statistics.total ?? {};
  const duplicates = Array.isArray(report.duplicates) ? report.duplicates : [];

  /** @type {Record<string, { duplicatedLines: number, regionKeys: Set<string>, totalBlocks: number, totalLines: number }>} */
  const perPackage = {};
  for (const pkg of PACKAGES) {
    perPackage[pkg.id] = { duplicatedLines: 0, regionKeys: new Set(), totalBlocks: 0, totalLines: 0 };
  }

  /** @type {any[]} */
  const crossPackageClones = [];
  const seenRegions = new Set();

  for (const duplicate of duplicates) {
    const sides = [duplicate.firstFile, duplicate.secondFile].filter(Boolean);
    /** @type {(string | null)[]} */
    const sidePackages = [];
    for (const side of sides) {
      const relPath = toRepoRelativePath(side.name ?? '');
      const pkg = resolvePackageByPath(relPath);
      sidePackages.push(pkg?.id ?? null);
      if (!pkg) continue;
      const bucket = perPackage[pkg.id];
      bucket.totalBlocks += 1;
      const regionKey = `${relPath}:${side.start}:${duplicate.lines}`;
      if (!seenRegions.has(regionKey)) {
        seenRegions.add(regionKey);
        bucket.duplicatedLines += Number(duplicate.lines) || 0;
      }
    }
    if (sides.length === 2 && sidePackages[0] && sidePackages[1] && sidePackages[0] !== sidePackages[1]) {
      crossPackageClones.push({
        firstFile: toRepoRelativePath(duplicate.firstFile.name),
        firstPackage: sidePackages[0],
        secondFile: toRepoRelativePath(duplicate.secondFile.name),
        secondPackage: sidePackages[1],
        lines: duplicate.lines,
        tokens: duplicate.tokens,
      });
    }
  }

  /** @type {Record<string, any>} */
  const packages = {};
  for (const pkg of PACKAGES) {
    const bucket = perPackage[pkg.id];
    const pkgSloc = sloc?.packages?.[pkg.id];
    const totalLines = pkgSloc?.totalLines ?? 0;
    packages[pkg.id] = {
      id: pkg.id,
      duplicatedLines: bucket.duplicatedLines,
      totalLines,
      duplicationPct: totalLines > 0 ? round(Math.min(100, (bucket.duplicatedLines / totalLines) * 100)) : 0,
      blocks: bucket.totalBlocks,
      clones: bucket.totalBlocks,
      crossPackageCloneCount: crossPackageClones.filter(
        (clone) => clone.firstPackage === pkg.id || clone.secondPackage === pkg.id,
      ).length,
    };
  }

  const topBlocks = [...duplicates]
    .sort((a, b) => (b.lines ?? 0) - (a.lines ?? 0) || (b.tokens ?? 0) - (a.tokens ?? 0))
    .slice(0, 15)
    .map((duplicate) => {
      const firstFile = toRepoRelativePath(duplicate.firstFile?.name ?? '');
      const secondFile = toRepoRelativePath(duplicate.secondFile?.name ?? '');
      return {
        firstFile,
        secondFile,
        firstPackage: resolvePackageByPath(firstFile)?.id ?? null,
        secondPackage: resolvePackageByPath(secondFile)?.id ?? null,
        lines: duplicate.lines ?? 0,
        tokens: duplicate.tokens ?? 0,
        startLine: duplicate.firstFile?.startLoc?.line ?? duplicate.firstFile?.start ?? 0,
      };
    });

  return {
    status: 'collected',
    generatedAt: new Date().toISOString(),
    detectionDate: report.statistics.detectionDate ?? null,
    duplicatedLines: total.duplicatedLines ?? 0,
    duplicatedTokens: total.duplicatedTokens ?? 0,
    totalLines: total.lines ?? 0,
    totalTokens: total.tokens ?? 0,
    sources: total.sources ?? 0,
    clones: total.clones ?? duplicates.length,
    duplicationPct: round(total.percentage ?? 0),
    tokenDuplicationPct: round(total.percentageTokens ?? 0),
    threshold: { minLines: 10, minTokens: 70 },
    excludedPaths: ['**/i18n/messages/**', '**/data/presets/**', '**/*.test.*', '**/*.spec.*', '**/*.d.ts'],
    packages,
    crossPackageClones: crossPackageClones.slice(0, 50),
    crossPackageCloneCount: crossPackageClones.length,
    topBlocks,
    rawPath: toRepoRelativePath(rawPath),
    exitCode: result.code,
    stderr: result.stderr.trim().slice(0, 2000),
    timedOut: result.timedOut,
  };
}
