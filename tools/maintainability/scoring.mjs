// ---------------------------------------------------------------------------
// ISO/IEC 25010 × SIG maintainability scoring engine (pure functions).
//
// Six weighted dimensions (weights from docs/plans/maintainability-evaluation-plan.md §3.2):
//   analyzability 0.25 · modularity 0.20 · reusability 0.15
//   hygiene 0.10        · testability 0.20 · evolvability 0.10
//
// Every scorer is smooth, monotonic and bounded to [0, 100]; no scorer throws or
// returns NaN on edge cases (zero SLOC, empty file lists, failed/skipped
// collectors). When a dimension has no data (e.g. coverage skipped) the
// remaining weights are re-normalised and the result is flagged `partial`.
// ---------------------------------------------------------------------------
import { round } from './collectors/sloc-collector.mjs';

/** Ordered dimension keys. */
export const DIMENSION_KEYS = Object.freeze([
  'analyzability',
  'modularity',
  'reusability',
  'hygiene',
  'testability',
  'evolvability',
]);

/** Weights from the plan (§3.2). Sums to exactly 1. */
export const DIMENSION_WEIGHTS = Object.freeze({
  analyzability: 0.25,
  modularity: 0.2,
  reusability: 0.15,
  hygiene: 0.1,
  testability: 0.2,
  evolvability: 0.1,
});

/** Display labels (Chinese report + English HTML dashboard). */
export const DIMENSION_LABELS = Object.freeze({
  analyzability: { zh: '易分析性与复杂度', en: 'Analyzability', iso: 'Analyzability' },
  modularity: { zh: '模块化与架构合规', en: 'Modularity', iso: 'Modularity' },
  reusability: { zh: '可复用性与重复率', en: 'Reusability', iso: 'Reusability' },
  hygiene: { zh: '代码洁净与冗余度', en: 'Hygiene', iso: 'Modifiability' },
  testability: { zh: '可测试性与覆盖率', en: 'Testability', iso: 'Testability' },
  evolvability: { zh: '演化热点与供应链健康', en: 'Evolvability', iso: 'Evolvability' },
});

/** A ≥85, B 70–84.99, C 55–69.99, D 40–54.99, E <40. */
export const GRADE_THRESHOLDS = Object.freeze([
  { min: 85, grade: 'A' },
  { min: 70, grade: 'B' },
  { min: 55, grade: 'C' },
  { min: 40, grade: 'D' },
  { min: 0, grade: 'E' },
]);

/** @typedef {'A' | 'B' | 'C' | 'D' | 'E'} Grade */

/**
 * @param {number} value
 * @param {number} [min]
 * @param {number} [max]
 */
export function clamp(value, min = 0, max = 100) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Piecewise-linear interpolation over ascending control points. Values outside
 * the range clamp to the first / last y. Returns 0 for non-finite input.
 *
 * @param {number} value
 * @param {[number, number][]} points
 */
export function interpolate(value, points) {
  if (!Number.isFinite(value) || points.length === 0) return 0;
  if (value <= points[0][0]) return points[0][1];
  const last = points[points.length - 1];
  if (value >= last[0]) return last[1];
  for (let i = 1; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x0, y0] = points[i - 1];
    if (value <= x1) {
      if (x1 === x0) return y1;
      const ratio = (value - x0) / (x1 - x0);
      return y0 + (y1 - y0) * ratio;
    }
  }
  return last[1];
}

/**
 * @param {number} score
 * @returns {Grade}
 */
export function gradeFor(score) {
  if (!Number.isFinite(score)) return 'E';
  for (const threshold of GRADE_THRESHOLDS) {
    if (score >= threshold.min) return threshold.grade;
  }
  return 'E';
}

/**
 * @param {number} value
 * @returns {number}
 */
function safeRatio(part, whole) {
  const p = Number(part);
  const w = Number(whole);
  if (!Number.isFinite(p) || !Number.isFinite(w) || w <= 0) return 0;
  return p / w;
}

/**
 * @param {any} metrics
 */
function scoreAnalyzability(metrics = {}) {
  const sloc = Number(metrics.sloc) || 0;
  const fileCount = Number(metrics.fileCount) || 0;
  const kLoc = Math.max(sloc / 1000, 0.001);
  const complexityWarnings = Number(metrics.complexityWarnings) || 0;
  const smellWarnings = Number(metrics.smellWarnings) || 0;
  const giantFiles500 = Number(metrics.giantFiles500) || 0;

  const complexityPerKLOC = round(complexityWarnings / kLoc);
  const smellsPerKLOC = round(smellWarnings / kLoc);
  const giantRatio = safeRatio(giantFiles500, fileCount) * 100;

  const penaltyComplexity = interpolate(complexityPerKLOC, [
    [0, 0],
    [5, 0],
    [10, 12],
    [20, 25],
    [40, 40],
  ]);
  const penaltySmells = interpolate(smellsPerKLOC, [
    [0, 0],
    [5, 0],
    [10, 7],
    [25, 16],
    [50, 28],
  ]);
  const penaltyGiants = interpolate(giantRatio, [
    [0, 0],
    [5, 0],
    [10, 8],
    [20, 18],
    [40, 32],
  ]);

  const score = clamp(100 - penaltyComplexity - penaltySmells - penaltyGiants);
  return {
    score: round(score),
    inputs: { sloc, fileCount, complexityPerKLOC, smellsPerKLOC, giantFileRatio: round(giantRatio) },
    penalties: {
      complexity: round(penaltyComplexity),
      smells: round(penaltySmells),
      giantFiles: round(penaltyGiants),
    },
    source: 'eslint+sloc',
  };
}

/**
 * @param {any} metrics
 */
function scoreModularity(metrics = {}) {
  const cycles = Number(metrics.cycles) || 0;
  const architectureViolations = Number(metrics.architectureViolations) || 0;
  const moduleCount = Number(metrics.moduleCount) || 0;
  const highCouplingUnstableCount = Number(metrics.highCouplingUnstableCount) || 0;
  const orphanCount = Number(metrics.orphanCount) || 0;

  const couplingRatio = safeRatio(highCouplingUnstableCount, moduleCount) * 100;
  const orphanRatio = safeRatio(orphanCount, moduleCount) * 100;

  const penaltyCycles = Math.min(35, cycles * 6);
  const penaltyArchitecture = Math.min(45, architectureViolations * 25);
  const penaltyCoupling = interpolate(couplingRatio, [
    [0, 0],
    [2, 0],
    [5, 6],
    [10, 14],
    [20, 25],
  ]);
  const penaltyOrphans = interpolate(orphanRatio, [
    [0, 0],
    [2, 0],
    [5, 4],
    [15, 12],
  ]);

  const score = clamp(100 - penaltyCycles - penaltyArchitecture - penaltyCoupling - penaltyOrphans);
  return {
    score: round(score),
    inputs: {
      cycles,
      architectureViolations,
      moduleCount,
      highCouplingUnstableCount,
      couplingRatio: round(couplingRatio),
      orphanRatio: round(orphanRatio),
    },
    penalties: {
      cycles: round(penaltyCycles),
      architecture: round(penaltyArchitecture),
      coupling: round(penaltyCoupling),
      orphans: round(penaltyOrphans),
    },
    source: 'dependency-cruiser',
  };
}

/**
 * Duplication curve: ≤3 % full marks, 5 % → 80, 10 % → 55, 20 % → 20, 40 % → 0.
 *
 * @param {any} metrics
 */
function scoreReusability(metrics = {}) {
  if (metrics.duplicationPct === null || metrics.duplicationPct === undefined) return null;
  const duplicationPct = Number(metrics.duplicationPct);
  if (!Number.isFinite(duplicationPct)) return null;
  const score = interpolate(duplicationPct, [
    [0, 100],
    [3, 100],
    [5, 80],
    [10, 55],
    [20, 20],
    [40, 0],
  ]);
  return {
    score: round(clamp(score)),
    inputs: { duplicationPct: round(duplicationPct) },
    penalties: { duplication: round(100 - clamp(score)) },
    source: 'jscpd',
  };
}

/**
 * @param {any} metrics
 */
function scoreHygiene(metrics = {}) {
  const fileCount = Number(metrics.fileCount) || 0;
  const sloc = Number(metrics.sloc) || 0;
  const kLoc = Math.max(sloc / 1000, 0.001);
  const unusedFiles = Number(metrics.unusedFiles) || 0;
  const unusedExports = Number(metrics.unusedExports) || 0;
  const unusedTypes = Number(metrics.unusedTypes) || 0;
  const dependencyIssues = Number(metrics.dependencyIssues) || 0;

  const unusedFileRatio = safeRatio(unusedFiles, fileCount) * 100;
  const exportsPerKLOC = round((unusedExports + unusedTypes) / kLoc);

  const penaltyFiles = interpolate(unusedFileRatio, [
    [0, 0],
    [1, 0],
    [3, 8],
    [8, 18],
    [20, 30],
  ]);
  const penaltyExports = interpolate(exportsPerKLOC, [
    [0, 0],
    [1, 0],
    [3, 8],
    [6, 18],
    [12, 30],
  ]);
  const penaltyDependencies = Math.min(25, dependencyIssues * 1.5);

  const score = clamp(100 - penaltyFiles - penaltyExports - penaltyDependencies);
  return {
    score: round(score),
    inputs: {
      fileCount,
      unusedFiles,
      unusedFileRatio: round(unusedFileRatio),
      unusedExports,
      unusedTypes,
      exportsPerKLOC,
      dependencyIssues,
    },
    penalties: {
      unusedFiles: round(penaltyFiles),
      unusedExports: round(penaltyExports),
      dependencies: round(penaltyDependencies),
    },
    source: 'knip',
  };
}

/**
 * Testability = 0.5 × lines + 0.35 × branches + 0.15 × functions (0–100 direct).
 *
 * @param {any} metrics
 */
function scoreTestability(metrics = {}) {
  if (metrics.linesPct === null || metrics.linesPct === undefined) return null;
  const lines = Number(metrics.linesPct);
  const branches = Number(metrics.branchesPct);
  const functions = Number(metrics.functionsPct);
  if (![lines, branches, functions].every((value) => Number.isFinite(value))) return null;

  const composite = clamp(lines) * 0.5 + clamp(branches) * 0.35 + clamp(functions) * 0.15;
  return {
    score: round(composite),
    inputs: { linesPct: round(lines), branchesPct: round(branches), functionsPct: round(functions) },
    penalties: { coverageGap: round(100 - composite) },
    source: 'vitest-v8',
  };
}

/**
 * @param {any} metrics
 */
function scoreEvolvability(metrics = {}) {
  const hotspotRatio = Number(metrics.hotspotRatio) || 0;
  const critical = Number(metrics.criticalVulnerabilities) || 0;
  const high = Number(metrics.highVulnerabilities) || 0;
  const auditSkipped = Boolean(metrics.auditSkipped);

  const penaltyHotspots = interpolate(hotspotRatio, [
    [0, 0],
    [5, 0],
    [10, 10],
    [20, 22],
    [40, 40],
  ]);
  const penaltyVulnerabilities = auditSkipped ? 0 : Math.min(35, critical * 15 + high * 6);

  const score = clamp(100 - penaltyHotspots - penaltyVulnerabilities);
  return {
    score: round(score),
    inputs: {
      hotspotRatio: round(hotspotRatio),
      criticalVulnerabilities: critical,
      highVulnerabilities: high,
      auditSkipped,
    },
    penalties: { hotspots: round(penaltyHotspots), vulnerabilities: round(penaltyVulnerabilities) },
    source: 'git+deps-audit',
    partial: auditSkipped,
  };
}

/**
 * @type {Record<string, (metrics: any) => any>}
 */
const SCORERS = {
  analyzability: scoreAnalyzability,
  modularity: scoreModularity,
  reusability: scoreReusability,
  hygiene: scoreHygiene,
  testability: scoreTestability,
  evolvability: scoreEvolvability,
};

/**
 * Combine available dimensions, re-normalising the weights when any dimension
 * is missing (e.g. coverage skipped). Never returns NaN.
 *
 * @param {Record<string, any>} dimensions
 * @returns {{ score: number, grade: Grade, partial: boolean, effectiveWeights: Record<string, number>, missing: string[] }}
 */
export function combineDimensions(dimensions) {
  let weighted = 0;
  let weightSum = 0;
  const effectiveWeights = {};
  const missing = [];

  for (const key of DIMENSION_KEYS) {
    const dimension = dimensions?.[key];
    const weight = DIMENSION_WEIGHTS[key];
    if (dimension && Number.isFinite(dimension.score)) {
      weighted += dimension.score * weight;
      weightSum += weight;
      effectiveWeights[key] = weight;
    } else {
      missing.push(key);
      effectiveWeights[key] = 0;
    }
  }

  if (weightSum > 0) {
    for (const key of Object.keys(effectiveWeights)) {
      effectiveWeights[key] = effectiveWeights[key] > 0 ? round(effectiveWeights[key] / weightSum, 4) : 0;
    }
  }

  const score = weightSum > 0 ? round(weighted / weightSum) : 0;
  return {
    score,
    grade: gradeFor(score),
    partial: missing.length > 0,
    missing,
    effectiveWeights,
  };
}

/**
 * Normalise a collector slice into the flat metric contract used by the scorers.
 *
 * @param {any} input
 */
export function buildDimensionMetrics(input = {}) {
  const sloc = input.sloc ?? {};
  const eslint = input.eslint ?? {};
  const depcruise = input.depcruise ?? {};
  const clones = input.clones ?? {};
  const knip = input.knip ?? {};
  const coverage = input.coverage ?? {};
  const hotspots = input.hotspots ?? {};
  const depsHealth = input.depsHealth ?? {};
  const knipCounts = knip.counts ?? knip.totals ?? {};

  const coverageAvailable =
    coverage.lines && Number.isFinite(coverage.lines.pct) && coverage.status !== 'skipped' && coverage.status !== 'failed';

  return {
    sloc: Number(sloc.sloc) || 0,
    fileCount: Number(sloc.fileCount) || 0,
    totalLines: Number(sloc.totalLines) || 0,
    commentRatio: Number(sloc.commentRatio) || 0,
    giantFiles500: Number(sloc.giantFiles500) || 0,
    giantFiles1000: Number(sloc.giantFiles1000) || 0,
    complexityWarnings: Number(eslint.complexity?.warnings) || 0,
    cognitiveWarnings: Number(eslint.complexity?.cognitiveWarnings) || 0,
    maxComplexity: Number(eslint.complexity?.maxComplexity) || 0,
    maxCognitive: Number(eslint.complexity?.maxCognitive) || 0,
    smellWarnings: Number(eslint.smells?.warnings) || 0,
    cycles: Number(depcruise.circularCount) || 0,
    architectureViolations: Number(depcruise.architectureViolationCount) || 0,
    moduleCount: Number(depcruise.moduleCount) || 0,
    highCouplingUnstableCount: Number(depcruise.highCouplingUnstableCount) || 0,
    orphanCount: Number(depcruise.orphanCount) || 0,
    duplicationPct: clones.duplicationPct === undefined || clones.duplicationPct === null
      ? null
      : Number(clones.duplicationPct),
    unusedFiles: Number(knipCounts.unusedFiles) || 0,
    unusedExports: Number(knipCounts.unusedExports) || 0,
    unusedTypes: Number(knipCounts.unusedTypes) || 0,
    dependencyIssues: Number(knipCounts.dependencyIssues) || 0,
    linesPct: coverageAvailable ? Number(coverage.lines.pct) : null,
    branchesPct: coverageAvailable ? Number(coverage.branches?.pct) : null,
    functionsPct: coverageAvailable ? Number(coverage.functions?.pct) : null,
    statementsPct: coverageAvailable ? Number(coverage.statements?.pct) : null,
    hotspotRatio: Number(hotspots.hotspotRatio) || 0,
    criticalVulnerabilities: Number(depsHealth.critical) || 0,
    highVulnerabilities: Number(depsHealth.high) || 0,
    auditSkipped: depsHealth.status === 'skipped',
  };
}

/**
 * Score one package (or the repository pseudo-package).
 *
 * @param {any} input `{ id, name, sloc, eslint, depcruise, clones, knip, coverage, hotspots, depsHealth }`
 */
export function scorePackage(input) {
  const metrics = buildDimensionMetrics(input);
  /** @type {Record<string, any>} */
  const dimensions = {};
  for (const key of DIMENSION_KEYS) {
    dimensions[key] = SCORERS[key](metrics);
  }
  const combined = combineDimensions(dimensions);
  return {
    id: input.id,
    name: input.name ?? input.id,
    metrics,
    dimensions,
    overall: combined.score,
    grade: combined.grade,
    partial: combined.partial,
    missingDimensions: combined.missing,
    effectiveWeights: combined.effectiveWeights,
    coverage: input.coverage?.lines
      ? {
          lines: Number(input.coverage.lines.pct) || 0,
          branches: Number(input.coverage.branches?.pct) || 0,
          functions: Number(input.coverage.functions?.pct) || 0,
          statements: Number(input.coverage.statements?.pct) || 0,
          composite: Number(input.coverage.composite) || 0,
          status: input.coverage.status ?? 'unknown',
        }
      : null,
  };
}

/**
 * Aggregate repo-level collector metrics. Values from the full collector runs
 * (`repoCollectors`) win; per-package sums are the fallback.
 *
 * @param {any[]} packages
 * @param {{ depsHealth?: any, repoCollectors?: any }} [options]
 */
export function buildRepoMetrics(packages, { depsHealth, repoCollectors = {} } = {}) {
  const sum = (values) => values.reduce((total, value) => total + (Number(value) || 0), 0);

  const slocTotals = repoCollectors.sloc?.totals
    ? { ...repoCollectors.sloc.totals }
    : {
        fileCount: sum(packages.map((pkg) => pkg.sloc?.fileCount)),
        totalLines: sum(packages.map((pkg) => pkg.sloc?.totalLines)),
        sloc: sum(packages.map((pkg) => pkg.sloc?.sloc)),
        commentLines: sum(packages.map((pkg) => pkg.sloc?.commentLines)),
        giantFiles500: sum(packages.map((pkg) => pkg.sloc?.giantFiles500)),
        giantFiles1000: sum(packages.map((pkg) => pkg.sloc?.giantFiles1000)),
      };
  if (!Number.isFinite(slocTotals.commentRatio)) {
    slocTotals.commentRatio =
      slocTotals.totalLines > 0 ? round((slocTotals.commentLines / slocTotals.totalLines) * 100) : 0;
  }

  const eslint = repoCollectors.eslint
    ? {
        errorCount: repoCollectors.eslint.errorCount,
        warningCount: repoCollectors.eslint.warningCount,
        complexity: repoCollectors.eslint.complexity,
        smells: repoCollectors.eslint.smells,
        explicitAny: repoCollectors.eslint.explicitAny,
        filesAnalyzed: repoCollectors.eslint.filesAnalyzed,
      }
    : {
        errorCount: sum(packages.map((pkg) => pkg.eslint?.errorCount)),
        warningCount: sum(packages.map((pkg) => pkg.eslint?.warningCount)),
        complexity: {
          warnings: sum(packages.map((pkg) => pkg.eslint?.complexity?.warnings)),
          cognitiveWarnings: sum(packages.map((pkg) => pkg.eslint?.complexity?.cognitiveWarnings)),
          maxComplexity: Math.max(0, ...packages.map((pkg) => Number(pkg.eslint?.complexity?.maxComplexity) || 0)),
          maxCognitive: Math.max(0, ...packages.map((pkg) => Number(pkg.eslint?.complexity?.maxCognitive) || 0)),
          maxLinesPerFunction: Math.max(
            0,
            ...packages.map((pkg) => Number(pkg.eslint?.complexity?.maxLinesPerFunction) || 0),
          ),
        },
        smells: {
          warnings: sum(packages.map((pkg) => pkg.eslint?.smells?.warnings)),
          perKLOC: 0,
        },
        explicitAny: sum(packages.map((pkg) => pkg.eslint?.explicitAny)),
        filesAnalyzed: sum(packages.map((pkg) => pkg.eslint?.filesAnalyzed)),
      };

  const depcruise = repoCollectors.depcruise
    ? {
        moduleCount: repoCollectors.depcruise.moduleCount,
        circularCount: repoCollectors.depcruise.circularCount,
        architectureViolationCount: repoCollectors.depcruise.architectureViolationCount,
        orphanCount: repoCollectors.depcruise.orphanCount,
        highCouplingUnstableCount: repoCollectors.depcruise.highCouplingUnstableCount,
        deprecatedCount: repoCollectors.depcruise.deprecatedCount,
        duplicateDepTypeCount: repoCollectors.depcruise.duplicateDepTypeCount,
      }
    : {
        moduleCount: sum(packages.map((pkg) => pkg.depcruise?.moduleCount)),
        circularCount: sum(packages.map((pkg) => pkg.depcruise?.circularCount)),
        architectureViolationCount: sum(packages.map((pkg) => pkg.depcruise?.architectureViolationCount)),
        orphanCount: sum(packages.map((pkg) => pkg.depcruise?.orphanCount)),
        highCouplingUnstableCount: sum(packages.map((pkg) => pkg.depcruise?.highCouplingUnstableCount)),
        deprecatedCount: sum(packages.map((pkg) => pkg.depcruise?.deprecatedCount)),
        duplicateDepTypeCount: sum(packages.map((pkg) => pkg.depcruise?.duplicateDepTypeCount)),
      };

  const clonesPackageMetrics = packages.map((pkg) => pkg.clones).filter(Boolean);
  const totalClonedLines = sum(clonesPackageMetrics.map((clone) => clone.duplicatedLines));
  const clones = repoCollectors.clones
    ? {
        duplicationPct: repoCollectors.clones.duplicationPct ?? null,
        duplicatedLines: repoCollectors.clones.duplicatedLines ?? 0,
        clones: repoCollectors.clones.clones ?? 0,
        crossPackageCloneCount: repoCollectors.clones.crossPackageCloneCount ?? 0,
      }
    : {
        duplicationPct:
          clonesPackageMetrics.length > 0
            ? round(Math.min(100, (totalClonedLines / Math.max(1, slocTotals.totalLines)) * 100))
            : null,
        duplicatedLines: totalClonedLines,
        clones: sum(clonesPackageMetrics.map((clone) => clone.clones)),
        crossPackageCloneCount: sum(clonesPackageMetrics.map((clone) => clone.crossPackageCloneCount)),
      };

  const knipTotals = repoCollectors.knip?.totals
    ? { ...repoCollectors.knip.totals }
    : {
        unusedFiles: sum(packages.map((pkg) => pkg.knip?.counts?.unusedFiles)),
        unusedExports: sum(packages.map((pkg) => pkg.knip?.counts?.unusedExports)),
        unusedTypes: sum(packages.map((pkg) => pkg.knip?.counts?.unusedTypes)),
        dependencyIssues: sum(packages.map((pkg) => pkg.knip?.counts?.dependencyIssues)),
      };

  const coveredPackages = packages.filter(
    (pkg) => pkg.coverage && (pkg.coverage.status === 'collected' || pkg.coverage.status === 'cached'),
  );
  const coverageTotals = repoCollectors.coverage?.totals
    ? { ...repoCollectors.coverage.totals, status: repoCollectors.coverage.status ?? 'collected' }
    : {
        lines: { total: 0, covered: 0, pct: 0 },
        branches: { total: 0, covered: 0, pct: 0 },
        functions: { total: 0, covered: 0, pct: 0 },
        statements: { total: 0, covered: 0, pct: 0 },
        composite: 0,
        status: coveredPackages.length > 0 ? 'collected' : 'skipped',
      };
  if (!repoCollectors.coverage?.totals) {
    for (const key of ['lines', 'branches', 'functions', 'statements']) {
      coverageTotals[key].total = sum(coveredPackages.map((pkg) => pkg.coverage[key]?.total));
      coverageTotals[key].covered = sum(coveredPackages.map((pkg) => pkg.coverage[key]?.covered));
      coverageTotals[key].pct =
        coverageTotals[key].total > 0 ? round((coverageTotals[key].covered / coverageTotals[key].total) * 100) : 0;
    }
    coverageTotals.composite = round(
      coverageTotals.lines.pct * 0.5 + coverageTotals.branches.pct * 0.35 + coverageTotals.functions.pct * 0.15,
    );
  }

  const hotspotRatio = Number.isFinite(repoCollectors.hotspots?.hotspotRatio)
    ? repoCollectors.hotspots.hotspotRatio
    : round(sum(packages.map((pkg) => pkg.hotspots?.hotspotRatio)) / Math.max(1, packages.length));

  return {
    sloc: slocTotals,
    eslint,
    depcruise,
    clones,
    knip: { totals: knipTotals },
    coverage: coverageTotals,
    hotspots: { hotspotRatio: round(Number(hotspotRatio) || 0) },
    depsHealth: depsHealth ?? { status: 'skipped' },
  };
}

/**
 * Repo-level scores: SLOC-weighted overall plus arithmetic mean of package scores.
 *
 * @param {any[]} packageScores scored packages (output of `scorePackage`)
 * @param {any} repoScore scored repository pseudo-package
 */
export function aggregateRepoScore(packageScores, repoScore) {
  const totalSloc = packageScores.reduce((sum, pkg) => sum + (Number(pkg.metrics?.sloc) || 0), 0);
  const slocWeighted =
    totalSloc > 0
      ? round(
          packageScores.reduce((sum, pkg) => sum + pkg.overall * (Number(pkg.metrics?.sloc) || 0), 0) / totalSloc,
        )
      : 0;
  const arithmeticMean =
    packageScores.length > 0 ? round(packageScores.reduce((sum, pkg) => sum + pkg.overall, 0) / packageScores.length) : 0;

  return {
    slocWeighted: { score: slocWeighted, grade: gradeFor(slocWeighted) },
    arithmeticMean: { score: arithmeticMean, grade: gradeFor(arithmeticMean) },
    repoOverall: { score: repoScore.overall, grade: repoScore.grade, partial: repoScore.partial },
    totalSloc,
  };
}

/**
 * Build the P0 / P1 / P2 remediation roadmap strictly from measured findings.
 *
 * @param {{ packages: any[], packageScores: any[], repoMetrics: any, repoScore: any }} input
 */
export function buildRemediationRoadmap({ packages = [], packageScores = [], repoMetrics = {}, repoScore = {} } = {}) {
  /** @type {{ priority: 'P0'|'P1'|'P2', category: string, scope: string, title: string, evidence: string, action: string }[]} */
  const items = [];
  const scoreById = new Map(packageScores.map((pkg) => [pkg.id, pkg]));
  const coverageByPackage = new Map(packages.map((pkg) => [pkg.id, pkg.coverage]));
  const hotspotFiles = packages.flatMap((pkg) =>
    (pkg.hotspots?.topHotspots ?? pkg.hotspots?.topFiles ?? []).slice(0, 10).map((file) => ({ ...file, packageId: pkg.id })),
  );

  // ---- P0: structural / security risks ------------------------------------
  for (const pkg of packages) {
    const depcruise = pkg.depcruise ?? {};
    for (const violation of depcruise.architectureViolations ?? []) {
      items.push({
        priority: 'P0',
        category: '架构不变量',
        scope: pkg.id,
        title: `修复架构不变量违规：${violation.rule}`,
        evidence: `${violation.from} → ${violation.to}`,
        action: '按 AGENTS.md §4 移除该跨层/跨包导入，改由 workspace 包导出或 HTTP/SSE 边界通信。',
      });
    }
    if ((depcruise.circularCount ?? 0) > 0) {
      const cycle = depcruise.circularDependencies?.[0];
      items.push({
        priority: 'P0',
        category: '循环依赖',
        scope: pkg.id,
        title: `消除 ${depcruise.circularCount} 条循环依赖`,
        evidence: cycle ? `${cycle.from} ↔ ${cycle.to}` : `${depcruise.circularCount} 条 no-circular 违规`,
        action: '抽取共享契约/类型到更底层模块，或改为依赖注入，打断环。',
      });
    }
  }

  if ((repoMetrics.depsHealth?.critical ?? 0) + (repoMetrics.depsHealth?.high ?? 0) > 0) {
    const advisories = (repoMetrics.depsHealth.advisories ?? [])
      .slice(0, 3)
      .map((advisory) => `${advisory.name} (${advisory.severity})`)
      .join('、');
    items.push({
      priority: 'P0',
      category: '供应链安全',
      scope: 'repo',
      title: `修复 ${repoMetrics.depsHealth.critical} 个严重 / ${repoMetrics.depsHealth.high} 个高危依赖漏洞`,
      evidence: advisories || 'pnpm audit 报告 high/critical 漏洞',
      action: '升级或替换受影响依赖，并在 CI 中保留 `pnpm audit` 报告。',
    });
  }

  const megaFiles = hotspotFiles
    .filter((file) => (file.sloc ?? 0) > 1000)
    .filter((file) => {
      // Prefer the file-level coverage joined by the git-hotspots collector;
      // fall back to the package aggregate, then to `unknown` (still actionable).
      if (Number.isFinite(file.coveragePct)) return file.coveragePct < 50;
      const coverage = coverageByPackage.get(file.packageId);
      const packagePct = Number.isFinite(coverage?.lines?.pct) ? coverage.lines.pct : Number(coverage?.lines);
      if (Number.isFinite(packagePct) && coverage?.status !== 'skipped' && coverage?.status !== 'failed') {
        return packagePct < 50;
      }
      return true;
    })
    .slice(0, 8);
  for (const file of megaFiles) {
    items.push({
      priority: 'P0',
      category: '巨型热点文件',
      scope: file.packageId,
      title: `拆分 ${file.sloc} SLOC 的高 Churn × 高复杂度文件`,
      evidence: `${file.path}：${file.commits} 次提交 / ${file.warnings} 条告警 / 行覆盖 ${
        Number.isFinite(file.coveragePct) ? `${file.coveragePct}%` : '未采集或偏低'
      }`,
      action: '先补特征测试锁定行为，再按职责拆分为多个模块，并抽离纯函数。',
    });
  }

  // ---- P1: size + coverage + hygiene --------------------------------------
  const p0MegaPaths = new Set(megaFiles.map((file) => file.path));
  const giantFiles = packages
    .flatMap((pkg) => (pkg.sloc?.giantFileList ?? []).map((file) => ({ ...file, packageId: pkg.id })))
    .filter((file) => file.sloc > 500 && !p0MegaPaths.has(file.path))
    .sort((a, b) => b.sloc - a.sloc)
    .slice(0, 10);
  for (const file of giantFiles) {
    items.push({
      priority: 'P1',
      category: '巨型文件',
      scope: file.packageId,
      title: `降低 ${file.path} 体量（${file.sloc} SLOC > 500）`,
      evidence: `max-lines 告警阈值 500，该文件 ${file.totalLines} 行`,
      action: '按单一职责拆分组件/服务，优先抽离无状态工具与子视图。',
    });
  }

  for (const pkg of packages) {
    const coverage = coverageByPackage.get(pkg.id);
    if (!coverage || coverage.status === 'skipped' || coverage.status === 'failed') {
      if (pkg.id !== 'site') continue;
      items.push({
        priority: 'P1',
        category: '覆盖率缺口',
        scope: pkg.id,
        title: '建立可执行的覆盖率基线',
        evidence: '未采集到覆盖率数据',
        action: '补齐 vitest 覆盖率配置并纳入基线与 CI。',
      });
      continue;
    }
    if ((coverage.lines?.pct ?? 0) < 70) {
      items.push({
        priority: 'P1',
        category: '覆盖率缺口',
        scope: pkg.id,
        title: `将行覆盖率从 ${coverage.lines.pct}% 提升到 70%+`,
        evidence: `${coverage.lowCoverageLargeFileCount ?? 0} 个 ≥150 行文件低于 50% 行覆盖`,
        action: '优先为核心服务/纯函数补单测，再覆盖 React 交互路径。',
      });
    }
  }

  for (const pkg of packages) {
    const counts = pkg.knip?.counts;
    if (!counts) continue;
    if (counts.unusedFiles > 0) {
      items.push({
        priority: 'P1',
        category: '死代码',
        scope: pkg.id,
        title: `删除 ${counts.unusedFiles} 个未使用文件`,
        evidence: (pkg.knip.unusedFiles ?? []).slice(0, 3).join('、') || 'knip files[]',
        action: '确认无外部引用后删除，或补充显式入口声明。',
      });
    }
    if (counts.dependencyIssues > 0) {
      items.push({
        priority: 'P1',
        category: '依赖声明漂移',
        scope: pkg.id,
        title: `清理 ${counts.dependencyIssues} 项未使用/未声明的依赖`,
        evidence: [
          ...(pkg.knip.unusedDependencies ?? []).slice(0, 3),
          ...(pkg.knip.unlisted ?? []).slice(0, 2),
        ].join('、'),
        action: '从 package.json 移除未使用依赖，补齐实际 import 的未声明依赖。',
      });
    }
  }

  // ---- P2: clones, dead exports, moderate smells --------------------------
  for (const pkg of packages) {
    if ((pkg.clones?.duplicationPct ?? 0) >= 3) {
      items.push({
        priority: 'P2',
        category: '代码重复',
        scope: pkg.id,
        title: `包内重复率 ${pkg.clones.duplicationPct}% 超过 3% 目标`,
        evidence: `${pkg.clones.duplicatedLines} 行重复 / ${pkg.clones.blocks} 个克隆块`,
        action: '抽取共享 hook/工具函数，避免跨文件复制粘贴。',
      });
    }
    const counts = pkg.knip?.counts;
    if (counts && counts.unusedExports + counts.unusedTypes > 0) {
      items.push({
        priority: 'P2',
        category: '未使用导出',
        scope: pkg.id,
        title: `收敛 ${counts.unusedExports + counts.unusedTypes} 个未使用导出/类型`,
        evidence: `unused exports ${counts.unusedExports} / types ${counts.unusedTypes}`,
        action: '降级为模块私有或删除；如属公共 API 则补充测试与文档。',
      });
    }
  }

  if ((repoMetrics.clones?.duplicationPct ?? 0) >= 3) {
    items.push({
      priority: 'P2',
      category: '代码重复',
      scope: 'repo',
      title: `仓库重复率 ${repoMetrics.clones.duplicationPct}% 超过 3% 目标`,
      evidence: `${repoMetrics.clones.duplicatedLines} 行重复，${repoMetrics.clones.clones} 个克隆块`,
      action: '按 Top 重复块清单逐项抽取共享实现。',
    });
  }

  const p2SmellTotal = packages.reduce((sum, pkg) => sum + (pkg.eslint?.smells?.warnings ?? 0), 0);
  if (p2SmellTotal > 0) {
    items.push({
      priority: 'P2',
      category: '代码异味',
      scope: 'repo',
      title: `分阶段收敛 ${p2SmellTotal} 条 SonarJS 代码异味`,
      evidence: (repoScore.metrics?.smellWarnings ?? 0) + ' 条计入评分',
      action: '优先处理 no-nested-conditional / no-collapsible-if / no-duplicated-branches。',
    });
  }

  const priorityOrder = { P0: 0, P1: 1, P2: 2 };
  items.sort(
    (a, b) => priorityOrder[a.priority] - priorityOrder[b.priority] || a.scope.localeCompare(b.scope) || a.title.localeCompare(b.title),
  );

  return {
    P0: items.filter((item) => item.priority === 'P0'),
    P1: items.filter((item) => item.priority === 'P1'),
    P2: items.filter((item) => item.priority === 'P2'),
    total: items.length,
  };
}

/**
 * Full evaluation: score every package, the repository, then build the roadmap.
 *
 * @param {{ packages: any[], repo?: any }} input `repo` carries the full
 *   collector outputs (sloc/eslint/depcruise/clones/knip/coverage/hotspots) plus
 *   `depsHealth`.
 */
export function evaluate({ packages = [], repo = {} } = {}) {
  const scoredPackages = packages.map((pkg) => scorePackage(pkg));
  const repoMetrics = buildRepoMetrics(packages, {
    depsHealth: repo.depsHealth,
    repoCollectors: {
      sloc: repo.sloc,
      eslint: repo.eslint,
      depcruise: repo.depcruise,
      clones: repo.clones,
      knip: repo.knip,
      coverage: repo.coverage,
      hotspots: repo.hotspots,
    },
  });
  const repoScore = scorePackage({ id: 'repo', name: 'DITAEditor', ...repoMetrics });
  const aggregate = aggregateRepoScore(scoredPackages, repoScore);
  const roadmap = buildRemediationRoadmap({ packages, packageScores: scoredPackages, repoMetrics, repoScore });

  return {
    packages: scoredPackages,
    repoMetrics,
    repoScore,
    aggregate,
    roadmap,
  };
}
