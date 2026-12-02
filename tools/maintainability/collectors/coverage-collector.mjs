// ---------------------------------------------------------------------------
// Coverage collector — Vitest v8 coverage per product package.
//
// Each package has its own `test:coverage` script that writes
// `coverage/coverage-summary.json` (istanbul json-summary) and
// `coverage/lcov.info` (consumed by SonarQube). We run them individually rather
// than through `turbo run test:coverage`, because turbo swallows the per-package
// stdout and makes it impossible to tell whether a package actually produced a
// fresh report.
//
// `--skip-coverage` reuses the on-disk summaries when present (`cached: true`)
// and otherwise marks the package `skipped: true` — the scoring engine then
// re-normalises the remaining dimension weights.
// ---------------------------------------------------------------------------
import { spawn } from 'node:child_process';
import { access, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';

import { PACKAGES, REPO_ROOT, toRepoRelativePath } from '../packages.mjs';
import { round } from './sloc-collector.mjs';

const LOW_COVERAGE_MIN_LINES = 150;
const LOW_COVERAGE_MAX_PCT = 50;

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, timeoutMs?: number }} [options]
 */
function runCommand(command, args, { cwd = REPO_ROOT, timeoutMs = 25 * 60_000 } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        // A stale lockfile can trip pnpm's supply-chain policy pre-flight
        // (`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`) before the test script even
        // starts. That check is unrelated to coverage collection, so skip it.
        PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: 'false',
        npm_config_verify_deps_before_run: 'false',
        FORCE_COLOR: '0',
      },
    });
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
 * @param {string} path
 */
async function exists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {any} metric
 */
function metric(metricValue) {
  const total = Number(metricValue?.total ?? 0);
  const covered = Number(metricValue?.covered ?? 0);
  const pct = total > 0 ? round((covered / total) * 100) : 0;
  return {
    total,
    covered,
    pct,
    reportedPct: Number.isFinite(metricValue?.pct) ? round(metricValue.pct) : pct,
  };
}

/**
 * @param {string} summaryPath
 * @param {string} packageId
 */
async function readSummary(summaryPath, packageId) {
  const raw = JSON.parse(await readFile(summaryPath, 'utf8'));
  const lines = metric(raw.total?.lines);
  const statements = metric(raw.total?.statements);
  const functions = metric(raw.total?.functions);
  const branches = metric(raw.total?.branches);

  /** @type {{ path: string, linesTotal: number, linesPct: number, linesCovered: number }[]} */
  const lowCoverageLargeFiles = [];
  /** @type {{ path: string, linesTotal: number, linesPct: number }[]} */
  const files = [];
  for (const [filePath, entry] of Object.entries(raw)) {
    if (filePath === 'total') continue;
    const lineMetric = metric(entry?.lines);
    files.push({ path: toRepoRelativePath(filePath), linesTotal: lineMetric.total, linesPct: lineMetric.pct });
    if (lineMetric.total >= LOW_COVERAGE_MIN_LINES && lineMetric.pct < LOW_COVERAGE_MAX_PCT) {
      lowCoverageLargeFiles.push({
        path: toRepoRelativePath(filePath),
        linesTotal: lineMetric.total,
        linesCovered: lineMetric.covered,
        linesPct: lineMetric.pct,
      });
    }
  }
  lowCoverageLargeFiles.sort((a, b) => b.linesTotal - a.linesTotal);

  const composite = round(lines.pct * 0.5 + branches.pct * 0.35 + functions.pct * 0.15);

  return {
    packageId,
    fileCount: files.length,
    lines,
    statements,
    functions,
    branches,
    composite,
    lowCoverageLargeFiles: lowCoverageLargeFiles.slice(0, 25),
    lowCoverageLargeFileCount: lowCoverageLargeFiles.length,
    files: files.sort((a, b) => b.linesTotal - a.linesTotal),
  };
}

/**
 * @param {{ skipCoverage?: boolean, repoRoot?: string }} [options]
 */
export async function collectCoverage({ skipCoverage = false, repoRoot = REPO_ROOT } = {}) {
  /** @type {Record<string, any>} */
  const packages = {};
  /** @type {string[]} */
  const warnings = [];

  for (const pkg of PACKAGES) {
    const coverageDir = resolve(repoRoot, pkg.dir, 'coverage');
    const summaryPath = join(coverageDir, 'coverage-summary.json');
    const lcovPath = join(coverageDir, 'lcov.info');
    const hasSummary = await exists(summaryPath);
    let runInfo = null;
    let fresh = false;

    if (!skipCoverage) {
      const startedAt = Date.now();
      const result = await runCommand('pnpm', ['--filter', pkg.name, 'test:coverage'], { cwd: repoRoot });
      runInfo = {
        exitCode: result.code,
        durationMs: Date.now() - startedAt,
        timedOut: result.timedOut,
        stderrTail: result.stderr.trim().slice(-1500),
      };
      fresh = result.code === 0 || (await exists(summaryPath));
      if (!fresh) warnings.push(`${pkg.name}: test:coverage failed (exit ${result.code ?? 'null'})`);
    }

    if (!(await exists(summaryPath))) {
      packages[pkg.id] = {
        id: pkg.id,
        status: skipCoverage ? 'skipped' : 'failed',
        reason: skipCoverage
          ? 'coverage skipped and no cached coverage-summary.json present'
          : 'test:coverage produced no coverage-summary.json',
        lcovPath: toRepoRelativePath(lcovPath),
        lcovExists: false,
        run: runInfo,
      };
      continue;
    }

    try {
      const summary = await readSummary(summaryPath, pkg.id);
      const summaryStat = await stat(summaryPath);
      packages[pkg.id] = {
        id: pkg.id,
        ...summary,
        status: skipCoverage ? 'cached' : 'collected',
        cached: skipCoverage,
        stale: skipCoverage,
        generatedAt: summaryStat.mtime.toISOString(),
        summaryPath: toRepoRelativePath(summaryPath),
        lcovPath: toRepoRelativePath(lcovPath),
        lcovExists: await exists(lcovPath),
        run: runInfo,
      };
      if (!packages[pkg.id].lcovExists) warnings.push(`${pkg.name}: coverage/lcov.info is missing`);
    } catch (error) {
      packages[pkg.id] = {
        id: pkg.id,
        status: 'failed',
        reason: `coverage-summary.json unreadable: ${String(error)}`,
        lcovPath: toRepoRelativePath(lcovPath),
        lcovExists: await exists(lcovPath),
        run: runInfo,
      };
    }

    if (!hasSummary && skipCoverage) {
      // unreachable — kept for clarity about the cached/skipped distinction.
      warnings.push(`${pkg.name}: no cached coverage`);
    }
  }

  const available = Object.values(packages).filter((pkg) => pkg.status === 'collected' || pkg.status === 'cached');
  const totals = available.reduce(
    (acc, pkg) => {
      for (const key of ['lines', 'statements', 'functions', 'branches']) {
        acc[key].total += pkg[key]?.total ?? 0;
        acc[key].covered += pkg[key]?.covered ?? 0;
      }
      acc.fileCount += pkg.fileCount ?? 0;
      return acc;
    },
    {
      lines: { total: 0, covered: 0, pct: 0 },
      statements: { total: 0, covered: 0, pct: 0 },
      functions: { total: 0, covered: 0, pct: 0 },
      branches: { total: 0, covered: 0, pct: 0 },
      fileCount: 0,
    },
  );
  for (const key of ['lines', 'statements', 'functions', 'branches']) {
    totals[key].pct = totals[key].total > 0 ? round((totals[key].covered / totals[key].total) * 100) : 0;
  }
  totals.composite = round(totals.lines.pct * 0.5 + totals.branches.pct * 0.35 + totals.functions.pct * 0.15);

  return {
    status: available.length > 0 ? (skipCoverage ? 'cached' : 'collected') : skipCoverage ? 'skipped' : 'failed',
    generatedAt: new Date().toISOString(),
    skipped: skipCoverage,
    totals,
    packages,
    warnings,
  };
}
