// ---------------------------------------------------------------------------
// Unit tests for the ISO/IEC 25010 × SIG scoring engine.
// Run with: node --test tools/maintainability/scoring.test.mjs
// ---------------------------------------------------------------------------
import assert from 'node:assert/strict';
import test from 'node:test';

import { round } from './collectors/sloc-collector.mjs';
import {
  DIMENSION_KEYS,
  DIMENSION_WEIGHTS,
  aggregateRepoScore,
  buildDimensionMetrics,
  buildRemediationRoadmap,
  clamp,
  combineDimensions,
  evaluate,
  gradeFor,
  interpolate,
  scorePackage,
} from './scoring.mjs';

/** @returns {any} a healthy package fixture */
function healthyPackage(overrides = {}) {
  return {
    id: 'dita-core',
    name: '@dita/core',
    sloc: {
      fileCount: 100,
      totalLines: 20_000,
      sloc: 16_000,
      commentLines: 2_000,
      commentRatio: 10,
      giantFiles500: 1,
      giantFiles1000: 0,
    },
    eslint: {
      errorCount: 0,
      warningCount: 40,
      complexity: { warnings: 20, cognitiveWarnings: 10, maxComplexity: 18, maxCognitive: 21, maxLinesPerFunction: 90 },
      smells: { warnings: 12 },
    },
    depcruise: {
      moduleCount: 100,
      circularCount: 0,
      architectureViolationCount: 0,
      orphanCount: 1,
      highCouplingUnstableCount: 1,
    },
    clones: { duplicationPct: 2, duplicatedLines: 100, blocks: 5, crossPackageCloneCount: 0 },
    knip: {
      counts: { unusedFiles: 0, unusedExports: 4, unusedTypes: 6, dependencyIssues: 1 },
    },
    coverage: {
      status: 'collected',
      lines: { pct: 88, total: 16_000, covered: 14_080 },
      branches: { pct: 80, total: 4_000, covered: 3_200 },
      functions: { pct: 90, total: 500, covered: 450 },
      statements: { pct: 88, total: 16_000, covered: 14_080 },
      composite: 86,
      files: [],
    },
    hotspots: { hotspotRatio: 4 },
    ...overrides,
  };
}

test('DIMENSION_WEIGHTS sum to exactly 1 and cover every dimension', () => {
  const sum = DIMENSION_KEYS.reduce((total, key) => total + DIMENSION_WEIGHTS[key], 0);
  assert.equal(round(sum, 6), 1);
  assert.deepEqual([...DIMENSION_KEYS].sort(), Object.keys(DIMENSION_WEIGHTS).sort());
});

test('gradeFor maps the documented A–E thresholds', () => {
  assert.equal(gradeFor(100), 'A');
  assert.equal(gradeFor(85), 'A');
  assert.equal(gradeFor(84.99), 'B');
  assert.equal(gradeFor(70), 'B');
  assert.equal(gradeFor(69.99), 'C');
  assert.equal(gradeFor(55), 'C');
  assert.equal(gradeFor(54.99), 'D');
  assert.equal(gradeFor(40), 'D');
  assert.equal(gradeFor(39.99), 'E');
  assert.equal(gradeFor(0), 'E');
  assert.equal(gradeFor(Number.NaN), 'E');
});

test('clamp and interpolate are bounded and monotonic', () => {
  assert.equal(clamp(-5), 0);
  assert.equal(clamp(105), 100);
  assert.equal(clamp(Number.NaN), 0);
  const points = [
    [0, 100],
    [3, 100],
    [5, 80],
  ];
  assert.equal(interpolate(-1, points), 100);
  assert.equal(interpolate(0, points), 100);
  assert.equal(interpolate(4, points), 90);
  assert.equal(interpolate(5, points), 80);
  assert.equal(interpolate(99, points), 80);
  const values = [0, 1, 2, 3, 4, 5, 10].map((value) => interpolate(value, points));
  for (let i = 1; i < values.length; i += 1) assert.ok(values[i] <= values[i - 1]);
});

test('analyzability: zero SLOC is finite, bounded and not NaN', () => {
  const result = scorePackage({
    id: 'empty',
    sloc: { fileCount: 0, totalLines: 0, sloc: 0, commentRatio: 0, giantFiles500: 0 },
  });
  const dimension = result.dimensions.analyzability;
  assert.ok(Number.isFinite(dimension.score));
  assert.ok(dimension.score >= 0 && dimension.score <= 100);
  assert.equal(buildDimensionMetrics({}).sloc, 0);
});

test('analyzability: complexity and giant files strictly reduce the score', () => {
  const base = scorePackage(healthyPackage({ eslint: { complexity: { warnings: 0 }, smells: { warnings: 0 } } }));
  const worse = scorePackage(
    healthyPackage({
      eslint: { complexity: { warnings: 400, cognitiveWarnings: 200 }, smells: { warnings: 300 } },
      sloc: { ...healthyPackage().sloc, giantFiles500: 30 },
    }),
  );
  assert.ok(worse.dimensions.analyzability.score < base.dimensions.analyzability.score);
  assert.ok(worse.dimensions.analyzability.score >= 0);
});

test('modularity: no cycles/violations scores 100; violations dominate', () => {
  const clean = scorePackage(
    healthyPackage({
      depcruise: {
        moduleCount: 100,
        circularCount: 0,
        architectureViolationCount: 0,
        orphanCount: 0,
        highCouplingUnstableCount: 0,
      },
    }),
  );
  assert.equal(clean.dimensions.modularity.score, 100);

  const oneArch = scorePackage(
    healthyPackage({
      depcruise: {
        moduleCount: 100,
        circularCount: 0,
        architectureViolationCount: 1,
        orphanCount: 0,
        highCouplingUnstableCount: 0,
      },
    }),
  );
  assert.equal(oneArch.dimensions.modularity.score, 75);

  const cycles = scorePackage(
    healthyPackage({
      depcruise: {
        moduleCount: 100,
        circularCount: 3,
        architectureViolationCount: 0,
        orphanCount: 0,
        highCouplingUnstableCount: 0,
      },
    }),
  );
  assert.ok(cycles.dimensions.modularity.score < clean.dimensions.modularity.score);
  assert.ok(cycles.dimensions.modularity.score >= 0);
});

test('reusability follows the SIG duplication curve', () => {
  const cases = [
    [0, 100],
    [3, 100],
    [5, 80],
    [10, 55],
    [20, 20],
    [40, 0],
    [80, 0],
  ];
  for (const [pct, expected] of cases) {
    const result = scorePackage(healthyPackage({ clones: { duplicationPct: pct } }));
    assert.equal(result.dimensions.reusability.score, expected, `duplication ${pct}%`);
  }
});

test('reusability and testability become null (not NaN) when data is missing', () => {
  const result = scorePackage(healthyPackage({ clones: {}, coverage: { status: 'skipped' } }));
  assert.equal(result.dimensions.reusability, null);
  assert.equal(result.dimensions.testability, null);
  assert.equal(result.partial, true);
  assert.ok(Number.isFinite(result.overall));
  assert.ok(result.overall >= 0 && result.overall <= 100);
});

test('testability is the documented 0.5/0.35/0.15 composite', () => {
  const result = scorePackage(
    healthyPackage({
      coverage: {
        status: 'collected',
        lines: { pct: 80 },
        branches: { pct: 70 },
        functions: { pct: 90 },
      },
    }),
  );
  const expected = round(80 * 0.5 + 70 * 0.35 + 90 * 0.15);
  assert.equal(result.dimensions.testability.score, expected);
});

test('hygiene: dead code and dependency drift reduce the score monotonically', () => {
  const clean = scorePackage(healthyPackage({ knip: { counts: {} } }));
  assert.equal(clean.dimensions.hygiene.score, 100);

  const dirty = scorePackage(
    healthyPackage({
      knip: {
        counts: { unusedFiles: 10, unusedExports: 100, unusedTypes: 100, dependencyIssues: 8 },
      },
    }),
  );
  assert.ok(dirty.dimensions.hygiene.score < clean.dimensions.hygiene.score);
  assert.ok(dirty.dimensions.hygiene.score >= 0);

  const medium = scorePackage(
    healthyPackage({ knip: { counts: { unusedFiles: 3, unusedExports: 20, unusedTypes: 10, dependencyIssues: 2 } } }),
  );
  assert.ok(medium.dimensions.hygiene.score < clean.dimensions.hygiene.score);
  assert.ok(medium.dimensions.hygiene.score > dirty.dimensions.hygiene.score);
});

test('combineDimensions re-normalises weights when a dimension is missing', () => {
  const dimensions = {};
  for (const key of DIMENSION_KEYS) dimensions[key] = { score: 80 };
  dimensions.testability = null;
  const combined = combineDimensions(dimensions);
  assert.equal(combined.score, 80);
  assert.equal(combined.partial, true);
  assert.deepEqual(combined.missing, ['testability']);

  const weightSum = Object.values(combined.effectiveWeights).reduce((sum, value) => sum + value, 0);
  assert.equal(round(weightSum, 4), 1);
});

test('combineDimensions returns 0 (never NaN) when every dimension is missing', () => {
  const combined = combineDimensions({});
  assert.equal(combined.score, 0);
  assert.equal(combined.grade, 'E');
  assert.equal(combined.partial, true);
});

test('scorePackage keeps every dimension and the overall score inside [0, 100]', () => {
  const result = scorePackage(healthyPackage());
  assert.ok(Number.isFinite(result.overall));
  assert.ok(result.overall >= 0 && result.overall <= 100);
  for (const key of DIMENSION_KEYS) {
    const dimension = result.dimensions[key];
    if (dimension === null) continue;
    assert.ok(Number.isFinite(dimension.score), `${key} score is finite`);
    assert.ok(dimension.score >= 0 && dimension.score <= 100, `${key} score in range`);
  }
  assert.equal(result.grade, gradeFor(result.overall));
});

test('aggregateRepoScore uses SLOC weighting and the arithmetic mean', () => {
  const small = scorePackage(healthyPackage({ id: 'small' }));
  const big = scorePackage(
    healthyPackage({
      id: 'big',
      sloc: { ...healthyPackage().sloc, sloc: 48_000 },
      coverage: {
        status: 'collected',
        lines: { pct: 40 },
        branches: { pct: 40 },
        functions: { pct: 40 },
        statements: { pct: 40 },
      },
    }),
  );
  const repo = scorePackage(healthyPackage({ id: 'repo' }));
  const aggregate = aggregateRepoScore([small, big], repo);

  const expectedWeighted = round((small.overall * 16_000 + big.overall * 48_000) / 64_000);
  const expectedMean = round((small.overall + big.overall) / 2);
  assert.equal(aggregate.slocWeighted.score, expectedWeighted);
  assert.equal(aggregate.arithmeticMean.score, expectedMean);
  assert.equal(aggregate.slocWeighted.grade, gradeFor(expectedWeighted));
  assert.equal(aggregate.totalSloc, 64_000);
});

test('buildRepoMetrics tolerates missing collector slices', () => {
  const result = evaluate({ packages: [{ id: 'x' }, { id: 'y' }], repo: {} });
  assert.ok(Number.isFinite(result.repoScore.overall));
  assert.ok(Number.isFinite(result.aggregate.slocWeighted.score));
  assert.equal(result.aggregate.slocWeighted.score, 0);
});

test('roadmap is grounded: P0 architecture/cycles/CVE, P1 giant+coverage, P2 clones', () => {
  const packages = [
    {
      ...healthyPackage(),
      id: 'api',
      depcruise: {
        moduleCount: 100,
        circularCount: 2,
        circularDependencies: [{ from: 'apps/api/src/a.ts', to: 'apps/api/src/b.ts' }],
        architectureViolationCount: 1,
        architectureViolations: [
          { rule: 'dita-core-no-app-imports', from: 'packages/dita-core/src/x.ts', to: 'apps/api/src/y.ts' },
        ],
        orphanCount: 0,
        highCouplingUnstableCount: 0,
      },
      sloc: {
        ...healthyPackage().sloc,
        giantFiles500: 4,
        giantFileList: [{ path: 'apps/api/src/huge.ts', sloc: 1800, totalLines: 2000 }],
      },
      coverage: {
        ...healthyPackage().coverage,
        lines: { pct: 42 },
        lowCoverageLargeFileCount: 7,
      },
      clones: { duplicationPct: 6, duplicatedLines: 900, blocks: 12 },
      knip: {
        counts: { unusedFiles: 1, unusedExports: 10, unusedTypes: 5, dependencyIssues: 3 },
        unusedFiles: ['apps/api/src/dead.ts'],
        unusedDependencies: ['left-pad'],
        unlisted: ['vite'],
      },
      hotspots: { hotspotRatio: 12, topHotspots: [] },
    },
  ];
  const scored = [scorePackage(packages[0])];
  const repoMetrics = {
    depsHealth: { status: 'ok', critical: 1, high: 2, advisories: [{ name: 'lodash', severity: 'critical' }] },
    clones: { duplicationPct: 4, duplicatedLines: 900, clones: 12 },
  };
  const repoScore = scorePackage(healthyPackage({ id: 'repo' }));
  const roadmap = buildRemediationRoadmap({ packages, packageScores: scored, repoMetrics, repoScore });

  const p0Titles = roadmap.P0.map((item) => item.title).join(' | ');
  assert.match(p0Titles, /架构不变量违规/);
  assert.match(p0Titles, /循环依赖/);
  assert.match(p0Titles, /依赖漏洞/);

  const p1Titles = roadmap.P1.map((item) => item.title).join(' | ');
  assert.match(p1Titles, /体量/);
  assert.match(p1Titles, /行覆盖率/);
  assert.match(p1Titles, /未使用文件/);
  assert.match(p1Titles, /依赖/);

  const p2Titles = roadmap.P2.map((item) => item.title).join(' | ');
  assert.match(p2Titles, /重复率/);
  assert.match(p2Titles, /未使用导出/);
  assert.equal(roadmap.total, roadmap.P0.length + roadmap.P1.length + roadmap.P2.length);
  for (const item of [...roadmap.P0, ...roadmap.P1, ...roadmap.P2]) {
    assert.ok(item.evidence && item.action && item.title, `roadmap item ${item.title} has evidence/action`);
  }
});

test('evaluate produces a fully finite summary for all five healthy packages', () => {
  const ids = ['dita-core', 'api', 'web', 'desktop', 'site'];
  const packages = ids.map((id) => healthyPackage({ id, name: id }));
  const result = evaluate({
    packages,
    repo: {
      depsHealth: { status: 'skipped', critical: 0, high: 0 },
      sloc: { totals: { ...healthyPackage().sloc, fileCount: 500, sloc: 80_000 } },
    },
  });

  const walk = (value, path) => {
    if (typeof value === 'number') {
      assert.ok(Number.isFinite(value), `${path} is finite`);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`);
    }
  };
  walk(result, 'evaluation');

  assert.equal(result.packages.length, 5);
  assert.ok(result.aggregate.slocWeighted.score >= 0 && result.aggregate.slocWeighted.score <= 100);
  assert.ok(result.aggregate.arithmeticMean.score >= 0 && result.aggregate.arithmeticMean.score <= 100);
  assert.equal(result.repoScore.partial, false);
});

test('roadmap promotes >1000 SLOC hot files with low coverage to P0 and dedupes them from P1', () => {
  const pkg = healthyPackage({
    sloc: {
      ...healthyPackage().sloc,
      giantFileList: [
        { path: 'apps/web/src/App.tsx', sloc: 2621, totalLines: 2700 },
        { path: 'apps/web/src/Mid.tsx', sloc: 800, totalLines: 860 },
      ],
    },
    hotspots: {
      hotspotRatio: 6,
      topHotspots: [
        { path: 'apps/web/src/App.tsx', commits: 39, warnings: 15, sloc: 2621, coveragePct: 3.26, hotspotScore: 900 },
        { path: 'apps/web/src/Mid.tsx', commits: 8, warnings: 4, sloc: 800, coveragePct: 12, hotspotScore: 200 },
        { path: 'apps/web/src/Covered.tsx', commits: 9, warnings: 5, sloc: 1400, coveragePct: 91, hotspotScore: 300 },
      ],
    },
    coverage: {
      ...healthyPackage().coverage,
      lines: { pct: 69, total: 16_000, covered: 11_040 },
    },
  });

  const { roadmap } = evaluate({ packages: [pkg], repo: {} });
  const mega = roadmap.P0.filter((item) => item.category === '巨型热点文件');
  assert.equal(mega.length, 1, 'only the >1000 SLOC + low-coverage hot file is P0');
  assert.match(mega[0].evidence, /App\.tsx/);
  assert.match(mega[0].evidence, /3\.26%/);

  const p1GiantTitles = roadmap.P1.filter((item) => item.category === '巨型文件').map((item) => item.title).join(' | ');
  assert.match(p1GiantTitles, /Mid\.tsx/);
  assert.doesNotMatch(p1GiantTitles, /App\.tsx/);
});
