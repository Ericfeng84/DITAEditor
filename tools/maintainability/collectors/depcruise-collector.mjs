// ---------------------------------------------------------------------------
// dependency-cruiser collector — architecture invariants, cycles and coupling.
//
// Runs `depcruise --config .dependency-cruiser.mjs --output-type json --metrics`
// over the five `src` directories and stores the raw report at
// `<rawDir>/depcruise.json`.
//
// Verified quirk (reports/maintainability/tooling-verification.md §3): there is
// NO `modules[].violations`; every violation lives in `summary.violations[]`
// shaped `{ type, from, to, rule: { name, severity }, cycle[]? }`.
// ---------------------------------------------------------------------------
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { PACKAGES, REPO_ROOT, SOURCE_DIRS, resolvePackageByPath, toRepoRelativePath } from '../packages.mjs';
import { round } from './sloc-collector.mjs';

/** `AGENTS.md` §4 invariants expressed as dependency-cruiser rules. */
export const ARCHITECTURE_RULES = Object.freeze([
  'dita-core-no-node-builtins',
  'dita-core-no-app-imports',
  'site-strict-isolation',
  'web-no-api-or-langchain',
  'no-direct-cross-app-src',
]);

const HIGH_COUPLING_FAN_OUT = 15;
const HIGH_COUPLING_INSTABILITY = 0.8;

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
 * @param {any} module
 * @returns {{ path: string, fanOut: number, fanIn: number, instability: number, orphan: boolean }}
 */
function moduleMetrics(module) {
  const dependencies = Array.isArray(module.dependencies) ? module.dependencies : [];
  const dependents = Array.isArray(module.dependents) ? module.dependents : [];
  // Internal (non-npm, non-core) fan-out is the coupling that matters for
  // maintainability; npm/core imports are stable and dominate otherwise.
  const internalFanOut = dependencies.filter((dep) => Array.isArray(dep.dependencyTypes) && dep.dependencyTypes.includes('local')).length;
  return {
    path: toRepoRelativePath(module.source),
    fanOut: internalFanOut,
    fanIn: dependents.length,
    instability: Number.isFinite(module.instability) ? round(module.instability, 4) : 0,
    orphan: Boolean(module.orphan),
  };
}

/**
 * @param {any} report depcruise JSON report
 */
function aggregate(report) {
  const modules = Array.isArray(report.modules) ? report.modules : [];
  const violations = Array.isArray(report.summary?.violations) ? report.summary.violations : [];

  /** @type {Record<string, any>} */
  const packages = {};
  for (const pkg of PACKAGES) {
    packages[pkg.id] = {
      id: pkg.id,
      moduleCount: 0,
      dependencyCount: 0,
      orphanCount: 0,
      orphanRatio: 0,
      architectureViolationCount: 0,
      architectureRuleCounts: Object.fromEntries(ARCHITECTURE_RULES.map((rule) => [rule, 0])),
      circularCount: 0,
      deprecatedCount: 0,
      duplicateDepTypeCount: 0,
      otherViolationCount: 0,
      architectureViolations: [],
      circularDependencies: [],
      highCouplingUnstableCount: 0,
      highCouplingUnstableRatio: 0,
      avgFanOut: 0,
      avgInstability: 0,
      topCoupledModules: [],
      modules: [],
    };
  }

  for (const module of modules) {
    const metrics = moduleMetrics(module);
    const pkg = resolvePackageByPath(metrics.path);
    if (!pkg) continue;
    const bucket = packages[pkg.id];
    bucket.moduleCount += 1;
    bucket.dependencyCount += Array.isArray(module.dependencies) ? module.dependencies.length : 0;
    if (metrics.orphan) bucket.orphanCount += 1;
    if (metrics.fanOut >= HIGH_COUPLING_FAN_OUT && metrics.instability >= HIGH_COUPLING_INSTABILITY) {
      bucket.highCouplingUnstableCount += 1;
    }
    bucket.modules.push(metrics);
  }

  for (const violation of violations) {
    const ruleName = violation.rule?.name ?? violation.type ?? 'unknown';
    const fromPath = toRepoRelativePath(violation.from ?? '');
    const pkg = resolvePackageByPath(fromPath);
    if (!pkg) continue;
    const bucket = packages[pkg.id];

    if (ARCHITECTURE_RULES.includes(ruleName)) {
      bucket.architectureViolationCount += 1;
      bucket.architectureRuleCounts[ruleName] = (bucket.architectureRuleCounts[ruleName] ?? 0) + 1;
      bucket.architectureViolations.push({
        rule: ruleName,
        severity: violation.rule?.severity ?? 'error',
        from: fromPath,
        to: toRepoRelativePath(violation.to ?? ''),
      });
    } else if (ruleName === 'no-circular') {
      bucket.circularCount += 1;
      bucket.circularDependencies.push({
        from: fromPath,
        to: toRepoRelativePath(violation.to ?? ''),
        cycle: Array.isArray(violation.cycle) ? violation.cycle.map((step) => toRepoRelativePath(step.name ?? '')) : [],
      });
    } else if (ruleName === 'no-orphans') {
      // Orphan count is derived from `modules[].orphan` for accuracy.
    } else if (ruleName === 'not-to-deprecated') {
      bucket.deprecatedCount += 1;
    } else if (ruleName === 'no-duplicate-dep-types') {
      bucket.duplicateDepTypeCount += 1;
    } else {
      bucket.otherViolationCount += 1;
    }
  }

  for (const bucket of Object.values(packages)) {
    const count = bucket.modules.length;
    bucket.orphanRatio = count > 0 ? round((bucket.orphanCount / count) * 100) : 0;
    bucket.highCouplingUnstableRatio = count > 0 ? round((bucket.highCouplingUnstableCount / count) * 100) : 0;
    bucket.avgFanOut =
      count > 0 ? round(bucket.modules.reduce((sum, module) => sum + module.fanOut, 0) / count) : 0;
    bucket.avgInstability =
      count > 0 ? round(bucket.modules.reduce((sum, module) => sum + module.instability, 0) / count, 4) : 0;
    bucket.topCoupledModules = [...bucket.modules]
      .sort((a, b) => b.fanOut - a.fanOut || b.instability - a.instability)
      .slice(0, 10);
    delete bucket.modules;
  }

  const repo = {
    moduleCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.moduleCount, 0),
    dependencyCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.dependencyCount, 0),
    orphanCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.orphanCount, 0),
    architectureViolationCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.architectureViolationCount, 0),
    architectureRuleCounts: Object.fromEntries(
      ARCHITECTURE_RULES.map((rule) => [
        rule,
        Object.values(packages).reduce((sum, pkg) => sum + (pkg.architectureRuleCounts?.[rule] ?? 0), 0),
      ]),
    ),
    circularCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.circularCount, 0),
    deprecatedCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.deprecatedCount, 0),
    duplicateDepTypeCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.duplicateDepTypeCount, 0),
    otherViolationCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.otherViolationCount, 0),
    highCouplingUnstableCount: Object.values(packages).reduce((sum, pkg) => sum + pkg.highCouplingUnstableCount, 0),
    architectureViolations: Object.values(packages).flatMap((pkg) => pkg.architectureViolations),
    circularDependencies: Object.values(packages).flatMap((pkg) => pkg.circularDependencies),
    topCoupledModules: Object.values(packages)
      .flatMap((pkg) => pkg.topCoupledModules)
      .sort((a, b) => b.fanOut - a.fanOut)
      .slice(0, 20),
  };
  repo.moduleCount = repo.moduleCount || 0;
  repo.orphanRatio = repo.moduleCount > 0 ? round((repo.orphanCount / repo.moduleCount) * 100) : 0;
  repo.highCouplingUnstableRatio =
    repo.moduleCount > 0 ? round((repo.highCouplingUnstableCount / repo.moduleCount) * 100) : 0;
  repo.avgFanOut =
    repo.moduleCount > 0
      ? round(
          Object.values(packages).reduce((sum, pkg) => sum + pkg.avgFanOut * pkg.moduleCount, 0) / repo.moduleCount,
        )
      : 0;
  repo.avgInstability =
    repo.moduleCount > 0
      ? round(
          Object.values(packages).reduce((sum, pkg) => sum + pkg.avgInstability * pkg.moduleCount, 0) / repo.moduleCount,
          4,
        )
      : 0;
  repo.totalCruised = report.summary?.totalCruised ?? repo.moduleCount;
  repo.totalDependenciesCruised = report.summary?.totalDependenciesCruised ?? repo.dependencyCount;

  return {
    status: 'collected',
    generatedAt: new Date().toISOString(),
    severity: { error: report.summary?.error ?? 0, warn: report.summary?.warn ?? 0, info: report.summary?.info ?? 0 },
    ...repo,
    packages,
  };
}

/**
 * @param {{ rawDir: string, repoRoot?: string }} options
 */
export async function collectDepcruise({ rawDir, repoRoot = REPO_ROOT }) {
  const rawPath = join(rawDir, 'depcruise.json');
  const result = await runBin('depcruise', [
    '--config',
    '.dependency-cruiser.mjs',
    '--output-type',
    'json',
    '--metrics',
    ...SOURCE_DIRS,
  ], { cwd: repoRoot });

  let report = null;
  if (result.stdout.trim().startsWith('{')) {
    try {
      report = JSON.parse(result.stdout);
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
      error: result.stderr.trim() || 'depcruise produced no JSON output',
      packages: {},
    };
  }

  return {
    ...aggregate(report),
    rawPath: toRepoRelativePath(rawPath),
    exitCode: result.code,
    stderr: result.stderr.trim().slice(0, 2000),
    timedOut: result.timedOut,
  };
}
