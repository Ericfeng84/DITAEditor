// ---------------------------------------------------------------------------
// ESLint collector — complexity, size, smell and `any` pressure per package.
//
// Runs the repo's flat config (`eslint.config.mjs`) with `--format json` over
// the five `src` directories and persists the raw array to
// `<rawDir>/eslint.json`. That file is exactly what `sonar.eslint.reportPaths`
// points at, so the SonarQube run reuses it instead of re-linting.
//
// Verified shape (reports/maintainability/tooling-verification.md §2):
//   [{ filePath, messages[], errorCount, warningCount, ... }]
// with `messages[] = { ruleId, severity, message, line, column, ... }` and no
// top-level summary object.
// ---------------------------------------------------------------------------
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { PACKAGES, REPO_ROOT, SOURCE_DIRS, resolvePackageByPath, toRepoRelativePath } from '../packages.mjs';
import { round } from './sloc-collector.mjs';

const ESLINT_RULES = {
  complexity: 'complexity',
  cognitive: 'sonarjs/cognitive-complexity',
  maxLines: 'max-lines',
  maxLinesPerFunction: 'max-lines-per-function',
  maxDepth: 'max-depth',
  maxParams: 'max-params',
  explicitAny: '@typescript-eslint/no-explicit-any',
};

const COMPLEXITY_RULES = new Set([ESLINT_RULES.complexity, ESLINT_RULES.cognitive]);

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {{ cwd?: string, timeoutMs?: number, env?: NodeJS.ProcessEnv }} [options]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string, timedOut: boolean }>}
 */
function runBin(bin, args, { cwd = REPO_ROOT, timeoutMs = 10 * 60_000, env = process.env } = {}) {
  const executable = process.platform === 'win32' ? `${bin}.cmd` : bin;
  const command = resolve(REPO_ROOT, 'node_modules', '.bin', executable);
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
 * @param {Record<string, any>} target
 * @param {string} key
 * @param {{ path: string, ruleId: string, message: string }=} sample
 */
function increment(target, key, sample) {
  if (!target[key]) target[key] = { count: 0, files: new Set(), sample: sample?.message ?? '' };
  target[key].count += 1;
  if (sample) target[key].files.add(sample.path);
}

/**
 * @param {string} message
 * @param {RegExp} pattern
 * @returns {number}
 */
function extractNumber(message, pattern) {
  const match = pattern.exec(message);
  if (!match) return 0;
  const value = Number.parseInt(match[1] ?? '0', 10);
  return Number.isFinite(value) ? value : 0;
}

/**
 * @param {any[]} results raw ESLint JSON results
 * @param {Record<string, any>} slocPackages per-package SLOC metrics (for per-kLOC normalisation)
 */
function aggregate(results, slocPackages) {
  /** @type {Record<string, any>} */
  const packages = {};
  for (const pkg of PACKAGES) {
    packages[pkg.id] = {
      id: pkg.id,
      errorCount: 0,
      warningCount: 0,
      configErrorCount: 0,
      filesAnalyzed: 0,
      filesWithWarnings: 0,
      ruleCounts: {},
      smells: { warnings: 0, byRule: {}, perKLOC: 0 },
      complexity: { warnings: 0, cognitiveWarnings: 0, maxComplexity: 0, maxCognitive: 0, maxLinesPerFunction: 0 },
      size: { maxLines: 0 },
      explicitAny: 0,
      configErrors: [],
      files: [],
    };
  }
  /** @type {Record<string, any>} */
  const repo = {
    errorCount: 0,
    warningCount: 0,
    configErrorCount: 0,
    filesAnalyzed: 0,
    filesWithWarnings: 0,
    ruleCounts: {},
    smells: { warnings: 0, byRule: {}, perKLOC: 0 },
    complexity: { warnings: 0, cognitiveWarnings: 0, maxComplexity: 0, maxCognitive: 0, maxLinesPerFunction: 0 },
    size: { maxLines: 0 },
    explicitAny: 0,
    configErrors: [],
    files: [],
  };

  /** @type {any[]} */
  const analyzedFileList = [];

  for (const result of results) {
    const relPath = toRepoRelativePath(result.filePath);
    const pkg = resolvePackageByPath(relPath);
    if (!pkg) continue;
    const bucket = packages[pkg.id];
    bucket.filesAnalyzed += 1;
    repo.filesAnalyzed += 1;

    /** @type {{ path: string, warnings: number, errors: number, configErrors: number, complexity: number, cognitive: number, maxLines: number, maxFunctionLines: number }} */
    const fileStats = {
      path: relPath,
      warnings: result.warningCount ?? 0,
      errors: result.errorCount ?? 0,
      configErrors: 0,
      complexity: 0,
      cognitive: 0,
      maxLines: 0,
      maxFunctionLines: 0,
    };

    for (const message of result.messages ?? []) {
      const ruleId = message.ruleId ?? '(fatal)';
      const isConfigError =
        message.severity === 2 && /Definition for rule .* was not found/i.test(message.message ?? '');
      if (isConfigError) {
        bucket.configErrorCount += 1;
        repo.configErrorCount += 1;
        fileStats.configErrors += 1;
        if (bucket.configErrors.length < 20) {
          bucket.configErrors.push({ path: relPath, ruleId, message: message.message });
          repo.configErrors.push({ path: relPath, ruleId, message: message.message });
        }
        continue;
      }

      increment(bucket.ruleCounts, ruleId, { path: relPath, ruleId, message: message.message });
      increment(repo.ruleCounts, ruleId, { path: relPath, ruleId, message: message.message });

      if (ruleId === ESLINT_RULES.complexity) {
        bucket.complexity.warnings += 1;
        bucket.complexity.maxComplexity = Math.max(
          bucket.complexity.maxComplexity,
          extractNumber(message.message ?? '', /complexity of (\d+)/i),
        );
        fileStats.complexity = Math.max(
          fileStats.complexity,
          extractNumber(message.message ?? '', /complexity of (\d+)/i),
        );
      } else if (ruleId === ESLINT_RULES.cognitive) {
        bucket.complexity.warnings += 1;
        bucket.complexity.cognitiveWarnings += 1;
        bucket.complexity.maxCognitive = Math.max(
          bucket.complexity.maxCognitive,
          extractNumber(message.message ?? '', /from (\d+) to the/i),
        );
        fileStats.cognitive = Math.max(
          fileStats.cognitive,
          extractNumber(message.message ?? '', /from (\d+) to the/i),
        );
      } else if (ruleId === ESLINT_RULES.maxLines) {
        bucket.size.maxLines = Math.max(
          bucket.size.maxLines,
          extractNumber(message.message ?? '', /too many lines \((\d+)\)/i),
        );
        fileStats.maxLines = Math.max(
          fileStats.maxLines,
          extractNumber(message.message ?? '', /too many lines \((\d+)\)/i),
        );
      } else if (ruleId === ESLINT_RULES.maxLinesPerFunction) {
        bucket.complexity.maxLinesPerFunction = Math.max(
          bucket.complexity.maxLinesPerFunction,
          extractNumber(message.message ?? '', /too many lines \((\d+)\)/i),
        );
        fileStats.maxFunctionLines = Math.max(
          fileStats.maxFunctionLines,
          extractNumber(message.message ?? '', /too many lines \((\d+)\)/i),
        );
      } else if (ruleId === ESLINT_RULES.explicitAny) {
        bucket.explicitAny += 1;
      }

      if (String(ruleId).startsWith('sonarjs/')) {
        bucket.smells.warnings += 1;
        bucket.smells.byRule[ruleId] = (bucket.smells.byRule[ruleId] ?? 0) + 1;
        repo.smells.warnings += 1;
        repo.smells.byRule[ruleId] = (repo.smells.byRule[ruleId] ?? 0) + 1;
      }
    }

    bucket.errorCount += fileStats.errors;
    bucket.warningCount += fileStats.warnings;
    repo.errorCount += fileStats.errors;
    repo.warningCount += fileStats.warnings;
    fileStats.packageId = pkg.id;
    analyzedFileList.push(fileStats);

    if (fileStats.warnings > 0) {
      bucket.filesWithWarnings += 1;
      repo.filesWithWarnings += 1;
    }
    if (fileStats.warnings > 0 || fileStats.complexity > 0 || fileStats.cognitive > 0) {
      bucket.files.push(fileStats);
      repo.files.push(fileStats);
    }
    repo.complexity.warnings = Math.max(repo.complexity.warnings, 0); // initialised below
  }

  /** @type {Record<string, { path: string, packageId: string, warnings: number, errors: number, complexity: number, cognitive: number, maxLines: number, maxFunctionLines: number }>} */
  const fileStats = {};
  for (const file of analyzedFileList) fileStats[file.path] = { ...file };

  // Repo-level maxima and rule histogram come from the per-file data, which is
  // already deduplicated by package (a file belongs to exactly one package).
  for (const bucket of Object.values(packages)) {
    const pkgSloc = slocPackages?.[bucket.id]?.sloc ?? 0;
    bucket.complexity.warnings =
      bucket.complexity.warnings || bucket.ruleCounts[ESLINT_RULES.complexity]?.count || 0;
    bucket.complexity.warnings = Math.max(
      bucket.complexity.warnings,
      bucket.complexity.cognitiveWarnings,
      bucket.ruleCounts[ESLINT_RULES.complexity]?.count ?? 0,
    );
    bucket.warningsPerKLOC = pkgSloc > 0 ? round((bucket.warningCount / pkgSloc) * 1000) : 0;
    bucket.complexityPerKLOC = pkgSloc > 0 ? round((bucket.complexity.warnings / pkgSloc) * 1000) : 0;
    bucket.smells.perKLOC = pkgSloc > 0 ? round((bucket.smells.warnings / pkgSloc) * 1000) : 0;
    bucket.topFiles = [...bucket.files]
      .sort((a, b) => b.warnings - a.warnings || b.complexity - a.complexity)
      .slice(0, 15);
    bucket.topComplexFiles = [...bucket.files]
      .sort((a, b) => Math.max(b.complexity, b.cognitive) - Math.max(a.complexity, a.cognitive))
      .slice(0, 15);
    delete bucket.files;
  }

  repo.complexity.maxComplexity = Math.max(
    0,
    ...Object.values(packages).map((pkg) => pkg.complexity.maxComplexity),
  );
  repo.complexity.maxCognitive = Math.max(0, ...Object.values(packages).map((pkg) => pkg.complexity.maxCognitive));
  repo.complexity.maxLinesPerFunction = Math.max(
    0,
    ...Object.values(packages).map((pkg) => pkg.complexity.maxLinesPerFunction),
  );
  repo.complexity.warnings = Object.values(packages).reduce((sum, pkg) => sum + pkg.complexity.warnings, 0);
  repo.complexity.cognitiveWarnings = Object.values(packages).reduce(
    (sum, pkg) => sum + pkg.complexity.cognitiveWarnings,
    0,
  );
  repo.size.maxLines = Math.max(0, ...Object.values(packages).map((pkg) => pkg.size.maxLines));
  repo.smells.warnings = Object.values(packages).reduce((sum, pkg) => sum + pkg.smells.warnings, 0);
  repo.explicitAny = Object.values(packages).reduce((sum, pkg) => sum + pkg.explicitAny, 0);
  repo.warningCount = Object.values(packages).reduce((sum, pkg) => sum + pkg.warningCount, 0);
  repo.errorCount = Object.values(packages).reduce((sum, pkg) => sum + pkg.errorCount, 0);
  repo.configErrorCount = Object.values(packages).reduce((sum, pkg) => sum + pkg.configErrorCount, 0);
  repo.filesAnalyzed = Object.values(packages).reduce((sum, pkg) => sum + pkg.filesAnalyzed, 0);
  repo.filesWithWarnings = Object.values(packages).reduce((sum, pkg) => sum + pkg.filesWithWarnings, 0);
  repo.ruleCounts = Object.values(packages).reduce((acc, pkg) => {
    for (const [rule, entry] of Object.entries(pkg.ruleCounts)) {
      if (!acc[rule]) acc[rule] = { count: 0, files: new Set(), sample: entry.sample };
      acc[rule].count += entry.count;
    }
    return acc;
  }, {});
  const repoSloc = Object.values(slocPackages ?? {}).reduce((sum, pkg) => sum + (pkg.sloc ?? 0), 0);
  repo.warningsPerKLOC = repoSloc > 0 ? round((repo.warningCount / repoSloc) * 1000) : 0;
  repo.complexityPerKLOC = repoSloc > 0 ? round((repo.complexity.warnings / repoSloc) * 1000) : 0;
  repo.smells.perKLOC = repoSloc > 0 ? round((repo.smells.warnings / repoSloc) * 1000) : 0;
  repo.topFiles = [...repo.files].sort((a, b) => b.warnings - a.warnings).slice(0, 15);
  repo.topComplexFiles = [...repo.files]
    .sort((a, b) => Math.max(b.complexity, b.cognitive) - Math.max(a.complexity, a.cognitive))
    .slice(0, 15);
  delete repo.files;

  // Serialise rule histograms without the Set helper.
  for (const bucket of [repo, ...Object.values(packages)]) {
    /** @type {Record<string, number>} */
    const counts = {};
    for (const [rule, entry] of Object.entries(bucket.ruleCounts)) counts[rule] = entry.count;
    bucket.ruleCounts = counts;
  }

  return {
    status: 'collected',
    generatedAt: new Date().toISOString(),
    fileStats,
    analyzedFiles: analyzedFileList.map((file) => file.path),
    errorCount: repo.errorCount,
    warningCount: repo.warningCount,
    configErrorCount: repo.configErrorCount,
    filesAnalyzed: repo.filesAnalyzed,
    filesWithWarnings: repo.filesWithWarnings,
    configErrors: repo.configErrors,
    ruleCounts: repo.ruleCounts,
    smells: repo.smells,
    complexity: repo.complexity,
    size: repo.size,
    explicitAny: repo.explicitAny,
    warningsPerKLOC: repo.warningsPerKLOC,
    complexityPerKLOC: repo.complexityPerKLOC,
    topFiles: repo.topFiles,
    topComplexFiles: repo.topComplexFiles,
    packages,
  };
}

/**
 * @param {{ rawDir: string, sloc?: any, repoRoot?: string }} options
 */
export async function collectEslint({ rawDir, sloc, repoRoot = REPO_ROOT }) {
  const rawPath = join(rawDir, 'eslint.json');
  const args = [...SOURCE_DIRS, '--format', 'json'];
  const result = await runBin('eslint', args, { cwd: repoRoot });

  /** @type {any[]} */
  let results = [];
  const stdout = result.stdout.trim();
  if (stdout.startsWith('[')) {
    try {
      results = JSON.parse(stdout);
    } catch {
      results = [];
    }
  } else {
    // ESLint can write the JSON report to a file, but here it goes to stdout.
    // Fall back to a cached report when the run failed outright.
    try {
      results = JSON.parse(await readFile(rawPath, 'utf8'));
    } catch {
      results = [];
    }
  }

  await mkdir(rawDir, { recursive: true });
  await writeFile(rawPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8');

  const aggregated = aggregate(results, sloc?.packages ?? {});
  return {
    ...aggregated,
    rawPath: toRepoRelativePath(rawPath),
    exitCode: result.code,
    stderr: result.stderr.trim().slice(0, 2000),
    timedOut: result.timedOut,
  };
}
