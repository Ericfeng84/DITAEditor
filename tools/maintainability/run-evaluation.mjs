#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Maintainability evaluation runner.
//
//   node tools/maintainability/run-evaluation.mjs [options]
//
// Options:
//   --skip-coverage          reuse cached coverage reports (fast / offline mode)
//   --skip-network           skip `pnpm audit` supply-chain collection
//   --output <dir>           artifact directory (default reports/maintainability)
//   --write-baseline <dir>   also write <dir>/maintainability-baseline.{md,json}
//   --compare <path>         diff the run against a previous baseline/summary JSON
//   --no-html                skip the offline HTML dashboard
//   --help                   show this help
//
// Advisory mode: the process exits 0 even when the score is poor. Only a fatal
// runtime error (missing collector binary, unreadable output dir) is non-zero.
// ---------------------------------------------------------------------------
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

import { PACKAGES, REPO_ROOT, toRepoRelativePath } from './packages.mjs';
import { collectSloc, round } from './collectors/sloc-collector.mjs';
import { collectEslint } from './collectors/eslint-collector.mjs';
import { collectDepcruise } from './collectors/depcruise-collector.mjs';
import { collectJscpd } from './collectors/jscpd-collector.mjs';
import { collectKnip } from './collectors/knip-collector.mjs';
import { collectCoverage } from './collectors/coverage-collector.mjs';
import { collectGitHotspots } from './collectors/git-hotspots-collector.mjs';
import { collectDepsHealth } from './collectors/deps-health-collector.mjs';
import { evaluate, DIMENSION_KEYS } from './scoring.mjs';
import { renderMarkdownReport, renderBaselineMarkdown } from './report-markdown.mjs';
import { renderHtmlReport } from './report-html.mjs';

const execFileAsync = promisify(execFile);

const HELP = `DITAEditor 可维护性评估（ISO/IEC 25010 × SIG）

用法:
  node tools/maintainability/run-evaluation.mjs [options]

选项:
  --skip-coverage          跳过重新运行测试，复用已有 coverage/ 报告（快速模式）
  --skip-network           跳过 pnpm audit 供应链审计（离线模式）
  --output <dir>           产物目录（默认 reports/maintainability）
  --write-baseline <dir>   额外写出 <dir>/maintainability-baseline.{md,json}
  --compare <path>         与历史 baseline/summary JSON 对比并输出增量
  --no-html                跳过离线 HTML 仪表盘
  --help, -h               显示帮助

说明:
  评估为 Advisory（建议）模式，分数偏低不会导致非 0 退出码；
  只有收集器运行失败等致命错误才会以非 0 退出。
`;

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const options = {
    skipCoverage: false,
    skipNetwork: false,
    output: 'reports/maintainability',
    writeBaseline: null,
    compare: null,
    html: true,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--skip-coverage') {
      options.skipCoverage = true;
    } else if (arg === '--skip-network') {
      options.skipNetwork = true;
    } else if (arg === '--no-html') {
      options.html = false;
    } else if (arg === '--output') {
      options.output = readValue(argv, ++index, '--output');
    } else if (arg === '--write-baseline') {
      options.writeBaseline = readValue(argv, ++index, '--write-baseline');
    } else if (arg === '--compare') {
      options.compare = readValue(argv, ++index, '--compare');
    } else if (arg.startsWith('--output=')) {
      options.output = arg.slice('--output='.length);
    } else if (arg.startsWith('--write-baseline=')) {
      options.writeBaseline = arg.slice('--write-baseline='.length);
    } else if (arg.startsWith('--compare=')) {
      options.compare = arg.slice('--compare='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return options;
}

/**
 * @param {string[]} argv
 * @param {number} index
 * @param {string} flag
 */
function readValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith('--')) throw new Error(`${flag} 需要一个路径参数`);
  return value;
}

/**
 * @param {string} command
 * @param {string[]} args
 */
async function tryExec(command, args) {
  try {
    const { stdout } = await execFileAsync(command, args, { cwd: REPO_ROOT, timeout: 10_000 });
    return stdout.trim();
  } catch {
    return '';
  }
}

async function collectMetadata(startedAt) {
  const [commit, branch, status, nodeVersion] = await Promise.all([
    tryExec('git', ['rev-parse', 'HEAD']),
    tryExec('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    tryExec('git', ['status', '--porcelain']),
    Promise.resolve(process.version),
  ]);

  return {
    repository: 'DITAEditor',
    packageManager: 'pnpm',
    nodeVersion,
    platform: `${process.platform}-${process.arch}`,
    commit: commit || null,
    commitShort: commit ? commit.slice(0, 8) : null,
    branch: branch || null,
    dirty: status.length > 0,
    evaluatedAt: startedAt,
    mode: 'advisory',
  };
}

/**
 * Project the raw collector output into a compact, report-friendly summary.
 * The heavy raw payloads (per-file ESLint messages, dependency-cruiser modules)
 * stay in <output>/raw/ so SonarQube and follow-up analysis can reuse them.
 *
 * @param {{
 *   sloc: any, eslint: any, depcruise: any, jscpd: any, knip: any,
 *   coverage: any, hotspots: any, depsHealth: any,
 *   evaluation: any, metadata: any, durationMs: number,
 *   mode: { skipCoverage: boolean, skipNetwork: boolean },
 *   compare: any,
 * }} input
 */
function buildSummary(input) {
  const { sloc, eslint, depcruise, jscpd, knip, coverage, hotspots, depsHealth } = input;
  const { evaluation, metadata, durationMs, mode, compare } = input;

  const packageSloc = PACKAGES.map((pkg) => {
    const slocPkg = sloc.packages?.[pkg.id] ?? {};
    return {
      id: pkg.id,
      name: pkg.name,
      dir: pkg.dir,
      srcDir: pkg.srcDir,
      role: pkg.role,
      fileCount: slocPkg.fileCount ?? 0,
      totalLines: slocPkg.totalLines ?? 0,
      sloc: slocPkg.sloc ?? 0,
      commentLines: slocPkg.commentLines ?? 0,
      commentRatio: slocPkg.commentRatio ?? 0,
      avgFileLines: slocPkg.avgFileLines ?? 0,
      maxFileLines: slocPkg.maxFileLines ?? 0,
      maxFileSloc: slocPkg.maxFileSloc ?? 0,
      maxFile: slocPkg.maxFile ?? null,
      giantFiles500: slocPkg.giantFiles500 ?? 0,
      giantFiles1000: slocPkg.giantFiles1000 ?? 0,
    };
  });

  const scoredById = new Map(evaluation.packages.map((pkg) => [pkg.id, pkg]));

  const packages = packageSloc.map((slocPkg) => {
    const scored = scoredById.get(slocPkg.id);
    const coveragePkg = coverage.packages?.[slocPkg.id] ?? { status: 'skipped' };
    const depcruisePkg = depcruise.packages?.[slocPkg.id] ?? {};
    const eslintPkg = eslint.packages?.[slocPkg.id] ?? {};
    const knipPkg = knip.packages?.[slocPkg.id] ?? { counts: {} };
    const jscpdPkg = jscpd.packages?.[slocPkg.id] ?? {};
    const hotspotPkg = hotspots.packages?.[slocPkg.id] ?? {};

    return {
      ...slocPkg,
      score: scored?.overall ?? 0,
      grade: scored?.grade ?? 'E',
      partial: scored?.partial ?? false,
      missingDimensions: scored?.missingDimensions ?? [],
      dimensions: Object.fromEntries(
        DIMENSION_KEYS.map((key) => [key, scored?.dimensions?.[key]?.score ?? null]),
      ),
      metrics: scored?.metrics ?? {},
      coverage: {
        status: coveragePkg.status ?? 'skipped',
        lines: coveragePkg.lines?.pct ?? null,
        branches: coveragePkg.branches?.pct ?? null,
        functions: coveragePkg.functions?.pct ?? null,
        statements: coveragePkg.statements?.pct ?? null,
        composite: coveragePkg.composite ?? null,
        lowCoverageLargeFileCount: coveragePkg.lowCoverageLargeFileCount ?? 0,
        lowCoverageLargeFiles: coveragePkg.lowCoverageLargeFiles ?? [],
      },
      quality: {
        warnings: eslintPkg.warningCount ?? 0,
        errors: eslintPkg.errorCount ?? 0,
        configErrors: eslintPkg.configErrorCount ?? 0,
        complexityWarnings: eslintPkg.complexity?.warnings ?? 0,
        maxComplexity: eslintPkg.complexity?.maxComplexity ?? 0,
        maxCognitive: eslintPkg.complexity?.maxCognitive ?? 0,
        maxLinesPerFunction: eslintPkg.complexity?.maxLinesPerFunction ?? 0,
        smellWarnings: eslintPkg.smells?.warnings ?? 0,
      },
      dependencies: {
        moduleCount: depcruisePkg.moduleCount ?? 0,
        circularCount: depcruisePkg.circularCount ?? 0,
        architectureViolationCount: depcruisePkg.architectureViolationCount ?? 0,
        orphanCount: depcruisePkg.orphanCount ?? 0,
        highCouplingUnstableCount: depcruisePkg.highCouplingUnstableCount ?? 0,
        avgFanOut: depcruisePkg.avgFanOut ?? 0,
        avgInstability: depcruisePkg.avgInstability ?? 0,
      },
      duplication: {
        duplicationPct: jscpdPkg.duplicationPct ?? null,
        duplicatedLines: jscpdPkg.duplicatedLines ?? 0,
        blocks: jscpdPkg.blocks ?? 0,
      },
      deadCode: {
        unusedFiles: knipPkg.counts?.unusedFiles ?? 0,
        unusedExports: knipPkg.counts?.unusedExports ?? 0,
        unusedTypes: knipPkg.counts?.unusedTypes ?? 0,
        dependencyIssues: knipPkg.counts?.dependencyIssues ?? 0,
        deadCodeTotal: knipPkg.deadCodeTotal ?? 0,
      },
      evolution: {
        hotspotCount: hotspotPkg.hotspotCount ?? 0,
        hotspotRatio: hotspotPkg.hotspotRatio ?? 0,
        avgCommits: hotspotPkg.avgCommits ?? 0,
        singleAuthorFiles: hotspotPkg.singleAuthorFiles ?? 0,
        singleAuthorRatio: hotspotPkg.singleAuthorRatio ?? 0,
      },
    };
  });

  return {
    schemaVersion: 1,
    kind: 'evaluation',
    generatedAt: new Date().toISOString(),
    durationMs,
    metadata,
    mode,
    totals: {
      packages: packages.length,
      files: sloc.totals?.fileCount ?? 0,
      totalLines: sloc.totals?.totalLines ?? 0,
      sloc: sloc.totals?.sloc ?? 0,
      commentLines: sloc.totals?.commentLines ?? 0,
      commentRatio: sloc.totals?.commentRatio ?? 0,
      avgFileLines: sloc.totals?.avgFileLines ?? 0,
      maxFileLines: sloc.totals?.maxFileLines ?? 0,
      giantFiles500: sloc.totals?.giantFiles500 ?? 0,
      giantFiles1000: sloc.totals?.giantFiles1000 ?? 0,
      commits: hotspots.totalCommits ?? 0,
      hotspotCount: hotspots.hotspotCount ?? 0,
      hotspotRatio: hotspots.hotspotRatio ?? 0,
    },
    aggregate: {
      slocWeighted: {
        score: evaluation.aggregate.slocWeighted.score,
        grade: evaluation.aggregate.slocWeighted.grade,
        partial: evaluation.aggregate.slocWeighted.partial ?? false,
      },
      arithmeticMean: {
        score: evaluation.aggregate.arithmeticMean.score,
        grade: evaluation.aggregate.arithmeticMean.grade,
        partial: evaluation.aggregate.arithmeticMean.partial ?? false,
      },
      totalSloc: evaluation.aggregate.totalSloc ?? 0,
    },
    repo: {
      score: evaluation.repoScore.overall,
      grade: evaluation.repoScore.grade,
      partial: evaluation.repoScore.partial,
      missingDimensions: evaluation.repoScore.missingDimensions,
      dimensions: Object.fromEntries(
        DIMENSION_KEYS.map((key) => [
          key,
          evaluation.repoScore.dimensions?.[key]
            ? {
                score: evaluation.repoScore.dimensions[key].score,
                inputs: evaluation.repoScore.dimensions[key].inputs ?? {},
                penalties: evaluation.repoScore.dimensions[key].penalties ?? {},
              }
            : null,
        ]),
      ),
      metrics: evaluation.repoScore.metrics ?? {},
    },
    packages,
    collectors: {
      sloc: {
        generatedAt: sloc.generatedAt ?? null,
        totals: sloc.totals ?? {},
        packages: sloc.packages ?? {},
        giantFiles: collectGiantFiles(sloc, eslint),
      },
      eslint: {
        status: eslint.status ?? 'unknown',
        errorCount: eslint.errorCount ?? 0,
        warningCount: eslint.warningCount ?? 0,
        configErrorCount: eslint.configErrorCount ?? 0,
        filesAnalyzed: eslint.filesAnalyzed ?? 0,
        filesWithWarnings: eslint.filesWithWarnings ?? 0,
        ruleCounts: eslint.ruleCounts ?? {},
        smells: eslint.smells ?? { warnings: 0, byRule: {}, perKLOC: 0 },
        complexity: eslint.complexity ?? {},
        size: eslint.size ?? {},
        explicitAny: eslint.explicitAny ?? 0,
        warningsPerKLOC: eslint.warningsPerKLOC ?? 0,
        complexityPerKLOC: eslint.complexityPerKLOC ?? 0,
        topFiles: eslint.topFiles ?? [],
        topComplexFiles: eslint.topComplexFiles ?? [],
        configErrors: eslint.configErrors ?? [],
        packages: eslint.packages ?? {},
        rawPath: eslint.rawPath ?? null,
      },
      depcruise: {
        status: depcruise.status ?? 'unknown',
        moduleCount: depcruise.moduleCount ?? 0,
        dependencyCount: depcruise.dependencyCount ?? 0,
        architectureViolationCount: depcruise.architectureViolationCount ?? 0,
        architectureRuleCounts: depcruise.architectureRuleCounts ?? {},
        architectureViolations: depcruise.architectureViolations ?? [],
        circularCount: depcruise.circularCount ?? 0,
        circularDependencies: depcruise.circularDependencies ?? [],
        orphanCount: depcruise.orphanCount ?? 0,
        orphanRatio: depcruise.orphanRatio ?? 0,
        deprecatedCount: depcruise.deprecatedCount ?? 0,
        duplicateDepTypeCount: depcruise.duplicateDepTypeCount ?? 0,
        otherViolationCount: depcruise.otherViolationCount ?? 0,
        highCouplingUnstableCount: depcruise.highCouplingUnstableCount ?? 0,
        highCouplingUnstableRatio: depcruise.highCouplingUnstableRatio ?? 0,
        avgFanOut: depcruise.avgFanOut ?? 0,
        avgInstability: depcruise.avgInstability ?? 0,
        topCoupledModules: depcruise.topCoupledModules ?? [],
        packages: depcruise.packages ?? {},
        rawPath: depcruise.rawPath ?? null,
      },
      jscpd: {
        status: jscpd.status ?? 'unknown',
        duplicationPct: jscpd.duplicationPct ?? 0,
        tokenDuplicationPct: jscpd.tokenDuplicationPct ?? 0,
        duplicatedLines: jscpd.duplicatedLines ?? 0,
        duplicatedTokens: jscpd.duplicatedTokens ?? 0,
        totalLines: jscpd.totalLines ?? 0,
        clones: jscpd.clones ?? 0,
        sources: jscpd.sources ?? 0,
        threshold: jscpd.threshold ?? null,
        excludedPaths: jscpd.excludedPaths ?? [],
        crossPackageCloneCount: jscpd.crossPackageCloneCount ?? 0,
        crossPackageClones: jscpd.crossPackageClones ?? [],
        topBlocks: jscpd.topBlocks ?? [],
        packages: jscpd.packages ?? {},
        rawPath: jscpd.rawPath ?? null,
      },
      knip: {
        status: knip.status ?? 'unknown',
        totals: knip.totals ?? {},
        packages: knip.packages ?? {},
        root: knip.root ?? null,
        rawPath: knip.rawPath ?? null,
      },
      coverage: {
        status: coverage.status ?? 'unknown',
        skipped: Boolean(coverage.skipped),
        totals: coverage.totals ?? {},
        packages: coverage.packages ?? {},
        warnings: coverage.warnings ?? [],
      },
      hotspots: {
        status: hotspots.status ?? 'unknown',
        windowDays: hotspots.windowDays ?? 90,
        totalCommits: hotspots.totalCommits ?? 0,
        commitWindow: hotspots.commitWindow ?? null,
        fileCount: hotspots.fileCount ?? 0,
        hotspotCount: hotspots.hotspotCount ?? 0,
        hotspotRatio: hotspots.hotspotRatio ?? 0,
        avgCommits: hotspots.avgCommits ?? 0,
        singleAuthorFiles: hotspots.singleAuthorFiles ?? 0,
        topHotspots: hotspots.topHotspots ?? [],
        temporalCoupling: hotspots.temporalCoupling ?? [],
        temporalCouplingTotal: hotspots.temporalCouplingTotal ?? 0,
        packages: hotspots.packages ?? {},
      },
      depsHealth: {
        status: depsHealth.status ?? 'unknown',
        reason: depsHealth.reason ?? null,
        critical: depsHealth.critical ?? 0,
        high: depsHealth.high ?? 0,
        moderate: depsHealth.moderate ?? 0,
        low: depsHealth.low ?? 0,
        info: depsHealth.info ?? 0,
        total: depsHealth.total ?? 0,
        advisories: depsHealth.advisories ?? [],
      },
    },
    roadmap: evaluation.roadmap,
    compare: compare ?? null,
  };
}

/**
 * @param {any} sloc
 */
function collectGiantFiles(sloc, eslint) {
  /** @type {Record<string, { warnings?: number }>} */
  const eslintFiles = eslint?.fileStats ?? {};
  /** @type {any[]} */
  const files = [];
  for (const [id, pkg] of Object.entries(sloc.packages ?? {})) {
    for (const file of pkg.giantFileList ?? []) {
      const stats = eslintFiles[file.path];
      files.push({
        packageId: id,
        ...file,
        // `null` means "not analysed by ESLint" (e.g. .astro) and renders as n/a,
        // while a measured 0 renders as a real zero count.
        warnings: stats ? (stats.warnings ?? 0) : null,
      });
    }
  }
  return files.sort((a, b) => b.sloc - a.sloc).slice(0, 30);
}

/**
 * @param {string} baselinePath
 */
async function loadComparison(baselinePath) {
  const absolute = resolve(REPO_ROOT, baselinePath);
  const raw = await readFile(absolute, 'utf8');
  const parsed = JSON.parse(raw);
  const aggregate = parsed.aggregate ?? {};
  const slocWeighted = aggregate.slocWeighted ?? { score: parsed.overall ?? 0, grade: parsed.grade ?? null };
  const packages = Array.isArray(parsed.packages)
    ? parsed.packages.map((pkg) => ({
        id: pkg.id,
        score: pkg.score ?? 0,
        grade: pkg.grade ?? null,
      }))
    : Object.entries(parsed.packages ?? {}).map(([id, pkg]) => ({
        id,
        score: pkg?.overall ?? pkg?.score ?? 0,
        grade: pkg?.grade ?? null,
      }));

  return {
    path: toRepoRelativePath(absolute),
    generatedAt: parsed.generatedAt ?? parsed.metadata?.evaluatedAt ?? null,
    slocWeighted: { score: Number(slocWeighted.score) || 0, grade: slocWeighted.grade ?? null },
    arithmeticMean: {
      score: Number(aggregate.arithmeticMean?.score ?? 0) || 0,
      grade: aggregate.arithmeticMean?.grade ?? null,
    },
    packages,
  };
}

/**
 * @param {any} current
 * @param {any} baseline
 */
function compareSummaries(current, baseline) {
  const currentPackages = new Map(current.packages.map((pkg) => [pkg.id, pkg]));
  const packageDeltas = baseline.packages.map((previous) => {
    const now = currentPackages.get(previous.id);
    const score = Number(now?.score ?? 0);
    const delta = round(score - (Number(previous.score) || 0));
    return { id: previous.id, previous: Number(previous.score) || 0, current: score, delta, grade: now?.grade ?? 'E' };
  });

  const weightedDelta = round(current.aggregate.slocWeighted.score - baseline.slocWeighted.score);
  const meanDelta = round(current.aggregate.arithmeticMean.score - baseline.arithmeticMean.score);

  return {
    baseline: {
      path: baseline.path,
      generatedAt: baseline.generatedAt,
      slocWeighted: baseline.slocWeighted,
      arithmeticMean: baseline.arithmeticMean,
    },
    delta: {
      slocWeighted: weightedDelta,
      arithmeticMean: meanDelta,
      direction: weightedDelta > 0.5 ? 'improved' : weightedDelta < -0.5 ? 'regressed' : 'stable',
    },
    packages: packageDeltas,
  };
}

/**
 * @param {string} absolutePath
 * @param {string} content
 */
async function writeArtifact(absolutePath, content) {
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content, 'utf8');
  const size = Buffer.byteLength(content, 'utf8');
  console.log(`  ✓ ${toRepoRelativePath(absolutePath)} (${(size / 1024).toFixed(1)} KB)`);
}

function printSummary(summary) {
  const { aggregate, repo, packages, collectors, roadmap } = summary;
  console.log('');
  console.log('── 可维护性评估结果 ─────────────────────────────────────────');
  console.log(
    `  总体（SLOC 加权） : ${aggregate.slocWeighted.score.toFixed(2)} / 100  等级 ${aggregate.slocWeighted.grade}` +
      (aggregate.slocWeighted.partial ? '  (部分维度缺失)' : ''),
  );
  console.log(
    `  总体（算术平均） : ${aggregate.arithmeticMean.score.toFixed(2)} / 100  等级 ${aggregate.arithmeticMean.grade}`,
  );
  console.log(`  仓库综合（直接计算）: ${repo.score.toFixed(2)} / 100  等级 ${repo.grade}`);
  console.log('  维度: ' +
    DIMENSION_KEYS.map((key) => {
      const dimension = repo.dimensions?.[key];
      return `${key}=${dimension ? dimension.score : 'n/a'}`;
    }).join('  '));
  console.log('');
  console.log('  包                分数   等级   覆盖率   循环依赖  架构违规  重复率');
  for (const pkg of packages) {
    console.log(
      `  ${pkg.name.padEnd(18)} ${pkg.score.toFixed(2).padStart(6)}  ${pkg.grade}   ` +
        `${pkg.coverage.lines === null ? '  n/a' : `${pkg.coverage.lines.toFixed(1)}%`}`.padStart(7) +
        `  ${String(pkg.dependencies.circularCount).padStart(8)}  ${String(pkg.dependencies.architectureViolationCount).padStart(8)}  ` +
        `${pkg.duplication.duplicationPct === null ? ' n/a' : `${pkg.duplication.duplicationPct.toFixed(2)}%`}`,
    );
  }
  console.log('');
  console.log(
    `  架构违规 ${collectors.depcruise.architectureViolationCount} · 循环依赖 ${collectors.depcruise.circularCount} · ` +
      `重复率 ${collectors.jscpd.duplicationPct}% · 未使用文件 ${collectors.knip.totals?.unusedFiles ?? 0} · ` +
      `未使用导出 ${collectors.knip.totals?.unusedExports ?? 0}`,
  );
  console.log(
    `  演化热点 ${collectors.hotspots.hotspotCount}/${collectors.hotspots.fileCount} (${collectors.hotspots.hotspotRatio}%) · ` +
      `供应链 ${collectors.depsHealth.status === 'ok' ? `critical=${collectors.depsHealth.critical} high=${collectors.depsHealth.high}` : `已跳过（${collectors.depsHealth.reason ?? 'n/a'}）`}`,
  );
  console.log(
    `  整改路线图: P0 ${roadmap.P0.length} · P1 ${roadmap.P1.length} · P2 ${roadmap.P2.length}`,
  );
  if (summary.compare) {
    const { delta } = summary.compare;
    console.log(
      `  对比基线 ${summary.compare.baseline.path}: ${delta.slocWeighted >= 0 ? '+' : ''}${delta.slocWeighted.toFixed(2)} 分 (${delta.direction})`,
    );
  }
  console.log('────────────────────────────────────────────────────────────');
}

async function main() {
  const startedAt = new Date().toISOString();
  const startedAtMs = Date.now();
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  const outputDir = resolve(REPO_ROOT, options.output);
  const rawDir = resolve(outputDir, 'raw');
  await mkdir(rawDir, { recursive: true });

  console.log('▶ DITAEditor 可维护性评估');
  console.log(`  输出目录: ${toRepoRelativePath(outputDir)}`);
  console.log(
    `  模式: ${options.skipCoverage ? '快速（复用覆盖率）' : '完整（重跑测试覆盖率）'} · ${
      options.skipNetwork ? '离线（跳过 pnpm audit）' : '联网'
    }`,
  );

  const metadata = await collectMetadata(startedAt);

  console.log('  [1/8] SLOC 统计 …');
  const sloc = await collectSloc({ repoRoot: REPO_ROOT });
  console.log(`        ${sloc.totals.fileCount} 个源文件 · ${sloc.totals.totalLines} 行 · SLOC ${sloc.totals.sloc}`);

  console.log('  [2/8] ESLint 复杂度与坏味道 …');
  const eslint = await collectEslint({ rawDir, sloc, repoRoot: REPO_ROOT });
  console.log(`        ${eslint.filesAnalyzed} 个文件 · ${eslint.warningCount} 警告 · ${eslint.errorCount} 错误`);

  console.log('  [3/8] dependency-cruiser 依赖与循环 …');
  const depcruise = await collectDepcruise({ rawDir, repoRoot: REPO_ROOT });
  console.log(
    `        ${depcruise.moduleCount} 个模块 · 架构违规 ${depcruise.architectureViolationCount} · 循环 ${depcruise.circularCount}`,
  );

  console.log('  [4/8] jscpd 代码克隆 …');
  const jscpd = await collectJscpd({ rawDir, sloc, repoRoot: REPO_ROOT });
  console.log(`        重复率 ${jscpd.duplicationPct}% · ${jscpd.clones} 处克隆`);

  console.log('  [5/8] knip 无效代码与依赖 …');
  const knip = await collectKnip({ rawDir, sloc, repoRoot: REPO_ROOT });
  console.log(
    `        未使用文件 ${knip.totals?.unusedFiles ?? 0} · 未使用导出 ${knip.totals?.unusedExports ?? 0} · 依赖问题 ${knip.totals?.dependencyIssues ?? 0}`,
  );

  console.log(`  [6/8] Vitest 覆盖率 ${options.skipCoverage ? '（复用缓存）' : '（运行测试，可能耗时较久）'} …`);
  const coverage = await collectCoverage({ skipCoverage: options.skipCoverage, repoRoot: REPO_ROOT });
  console.log(
    `        行 ${coverage.totals?.lines?.pct ?? 0}% · 分支 ${coverage.totals?.branches?.pct ?? 0}% · 函数 ${coverage.totals?.functions?.pct ?? 0}% · 状态 ${coverage.status}`,
  );

  console.log('  [7/8] Git 演化热点 …');
  const hotspots = await collectGitHotspots({ sloc, eslint, coverage, repoRoot: REPO_ROOT });
  console.log(
    `        ${hotspots.totalCommits} 次提交 · 热点 ${hotspots.hotspotCount}/${hotspots.fileCount} (${hotspots.hotspotRatio}%)`,
  );

  console.log('  [8/8] 供应链审计 …');
  const depsHealth = await collectDepsHealth({ skipNetwork: options.skipNetwork, repoRoot: REPO_ROOT });
  console.log(
    `        ${depsHealth.status === 'ok' ? `critical ${depsHealth.critical} · high ${depsHealth.high} · total ${depsHealth.total}` : `跳过（${depsHealth.reason}）`}`,
  );

  const evaluation = evaluate({
    packages: PACKAGES.map((pkg) => ({
      id: pkg.id,
      name: pkg.name,
      role: pkg.role,
      sloc: sloc.packages?.[pkg.id],
      eslint: eslint.packages?.[pkg.id],
      depcruise: depcruise.packages?.[pkg.id],
      clones: jscpd.packages?.[pkg.id],
      knip: knip.packages?.[pkg.id],
      coverage: coverage.packages?.[pkg.id],
      hotspots: hotspots.packages?.[pkg.id],
    })),
    repo: { sloc, eslint, depcruise, clones: jscpd, knip, coverage, hotspots, depsHealth },
  });

  const compare = options.compare ? await loadComparison(options.compare) : null;
  const summary = buildSummary({
    sloc,
    eslint,
    depcruise,
    jscpd,
    knip,
    coverage,
    hotspots,
    depsHealth,
    evaluation,
    metadata,
    durationMs: Date.now() - startedAtMs,
    mode: { skipCoverage: options.skipCoverage, skipNetwork: options.skipNetwork },
    compare: null,
  });

  if (compare) {
    summary.compare = compareSummaries(summary, compare);
  }

  printSummary(summary);

  console.log('');
  console.log('▶ 写出产物');
  await writeArtifact(resolve(outputDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  await writeArtifact(resolve(outputDir, 'report.md'), renderMarkdownReport(summary, { variant: 'report' }));
  if (options.html) {
    await writeArtifact(resolve(outputDir, 'index.html'), renderHtmlReport(summary));
  }

  if (options.writeBaseline) {
    const baselineDir = resolve(REPO_ROOT, options.writeBaseline);
    await writeArtifact(resolve(baselineDir, 'maintainability-baseline.md'), renderBaselineMarkdown(summary));
    await writeArtifact(
      resolve(baselineDir, 'maintainability-baseline.json'),
      `${JSON.stringify({ ...summary, kind: 'baseline' }, null, 2)}\n`,
    );
  }

  console.log('');
  console.log(
    `✔ 完成，用时 ${(summary.durationMs / 1000).toFixed(1)}s · 总体 ${summary.aggregate.slocWeighted.score.toFixed(2)} (${summary.aggregate.slocWeighted.grade})`,
  );
}

main().catch((error) => {
  console.error('✖ 可维护性评估失败:', error instanceof Error ? error.message : error);
  if (error instanceof Error && error.stack) console.error(error.stack);
  process.exitCode = 1;
});

export { buildSummary, parseArgs, compareSummaries, loadComparison };
