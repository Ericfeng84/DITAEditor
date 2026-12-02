// ---------------------------------------------------------------------------
// Offline HTML dashboard. Zero external requests: no CDN, no web fonts, no
// images — the whole page is one self-contained document that opens over
// file:// and works behind an air-gapped network.
//
// Charts are hand-rolled inline SVG (radar / bars / scatter) so the artifact
// stays dependency-free.
// ---------------------------------------------------------------------------
import { DIMENSION_KEYS, DIMENSION_LABELS, DIMENSION_WEIGHTS } from './scoring.mjs';

const RADAR_LABELS = {
  analyzability: '易分析性',
  modularity: '模块化',
  reusability: '可复用性',
  hygiene: '洁净度',
  testability: '可测试性',
  evolvability: '演化健康',
};

const CHART_COLORS = ['#2563eb', '#0d9488', '#c2410c', '#7c3aed', '#be123c', '#0369a1'];

/** @param {unknown} value @param {number} [digits] */
function num(value, digits = 2) {
  return typeof value === 'number' && Number.isFinite(value) ? Number(value).toFixed(digits) : '—';
}

/** @param {string} value */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** @param {unknown} value */
function jsonForScript(value) {
  // `</script` inside JSON would terminate the inline script block.
  return JSON.stringify(value ?? null).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** @param {number} score */
function gradeOf(score) {
  if (!Number.isFinite(score)) return 'E';
  if (score >= 85) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  if (score >= 40) return 'D';
  return 'E';
}

/**
 * @param {any} summary
 */
function buildDataset(summary) {
  const collectors = summary.collectors;
  const radarPackages = {};
  for (const pkg of summary.packages) {
    radarPackages[pkg.id] = Object.fromEntries(DIMENSION_KEYS.map((key) => [key, pkg.dimensions?.[key] ?? null]));
  }

  const coverageGaps = [];
  for (const pkg of summary.packages) {
    for (const file of pkg.coverage.lowCoverageLargeFiles ?? []) {
      coverageGaps.push({
        path: file.path,
        packageId: pkg.id,
        linesTotal: file.linesTotal ?? file.lines?.total ?? 0,
        linesPct: file.linesPct ?? file.lines?.pct ?? 0,
      });
    }
  }

  const roadmap = { P0: [], P1: [], P2: [] };
  for (const priority of ['P0', 'P1', 'P2']) {
    roadmap[priority] = (summary.roadmap?.[priority] ?? []).map((item) => ({
      category: item.category,
      scope: item.scope,
      title: item.title,
      evidence: item.evidence,
      action: item.action,
    }));
  }

  return {
    meta: {
      generatedAt: summary.metadata?.evaluatedAt ?? summary.generatedAt,
      branch: summary.metadata?.branch ?? null,
      commit: summary.metadata?.commitShort ?? null,
      dirty: Boolean(summary.metadata?.dirty),
      node: summary.metadata?.nodeVersion ?? null,
      mode: summary.mode,
      durationMs: summary.durationMs ?? 0,
      coverageStatus: collectors.coverage.status,
    },
    aggregate: summary.aggregate,
    repo: {
      score: summary.repo.score,
      grade: summary.repo.grade,
      dimensions: Object.fromEntries(
        DIMENSION_KEYS.map((key) => [key, summary.repo.dimensions?.[key]?.score ?? null]),
      ),
      metrics: summary.repo.metrics ?? {},
    },
    totals: summary.totals,
    dimensions: DIMENSION_KEYS.map((key) => ({
      key,
      zh: DIMENSION_LABELS[key]?.zh ?? key,
      short: RADAR_LABELS[key] ?? key,
      iso: DIMENSION_LABELS[key]?.iso ?? key,
      weight: DIMENSION_WEIGHTS[key],
    })),
    packages: summary.packages.map((pkg) => ({
      id: pkg.id,
      name: pkg.name,
      role: pkg.role,
      sloc: pkg.sloc,
      fileCount: pkg.fileCount,
      score: pkg.score,
      grade: pkg.grade,
      dimensions: pkg.dimensions,
      coverageLines: pkg.coverage.lines,
      coverageBranches: pkg.coverage.branches,
      coverageFunctions: pkg.coverage.functions,
      coverageStatus: pkg.coverage.status,
      lowCoverageLargeFileCount: pkg.coverage.lowCoverageLargeFileCount,
      circularCount: pkg.dependencies.circularCount,
      architectureViolationCount: pkg.dependencies.architectureViolationCount,
      orphanCount: pkg.dependencies.orphanCount,
      duplicationPct: pkg.duplication.duplicationPct,
      unusedFiles: pkg.deadCode.unusedFiles,
      unusedExports: pkg.deadCode.unusedExports,
      hotspotCount: pkg.evolution.hotspotCount,
      hotspotRatio: pkg.evolution.hotspotRatio,
      warnings: pkg.quality.warnings,
    })),
    radar: {
      repo: Object.fromEntries(DIMENSION_KEYS.map((key) => [key, summary.repo.dimensions?.[key]?.score ?? null])),
      packages: radarPackages,
    },
    hotspots: (collectors.hotspots.topHotspots ?? []).map((file) => ({
      path: file.path,
      packageId: file.packageId,
      commits: file.commits ?? 0,
      commits90d: file.commits90d ?? 0,
      linesChanged: file.linesChanged ?? 0,
      authors: file.authors ?? 0,
      warnings: file.warnings ?? 0,
      cognitive: file.cognitive ?? 0,
      sloc: file.sloc ?? 0,
      coveragePct: file.coveragePct === null || file.coveragePct === undefined ? null : file.coveragePct,
    })),
    circular: (collectors.depcruise.circularDependencies ?? []).map((cycle) => ({
      from: cycle.from,
      to: cycle.to,
      cycle: cycle.cycle ?? [],
    })),
    clones: (collectors.jscpd.topBlocks ?? []).map((block) => ({
      firstFile: block.firstFile,
      secondFile: block.secondFile,
      lines: block.lines ?? 0,
      tokens: block.tokens ?? 0,
    })),
    coverageGaps,
    roadmap,
    counters: {
      architectureViolations: collectors.depcruise.architectureViolationCount ?? 0,
      circularDependencies: collectors.depcruise.circularCount ?? 0,
      duplicationPct: collectors.jscpd.duplicationPct ?? 0,
      duplicatedLines: collectors.jscpd.duplicatedLines ?? 0,
      clones: collectors.jscpd.clones ?? 0,
      unusedFiles: collectors.knip.totals?.unusedFiles ?? 0,
      unusedExports: collectors.knip.totals?.unusedExports ?? 0,
      unusedTypes: collectors.knip.totals?.unusedTypes ?? 0,
      dependencyIssues: collectors.knip.totals?.dependencyIssues ?? 0,
      hotspotCount: collectors.hotspots.hotspotCount ?? 0,
      hotspotFiles: collectors.hotspots.fileCount ?? 0,
      hotspotRatio: collectors.hotspots.hotspotRatio ?? 0,
      eslintWarnings: collectors.eslint.warningCount ?? 0,
      eslintErrors: collectors.eslint.errorCount ?? 0,
      configErrors: collectors.eslint.configErrorCount ?? 0,
      giantFiles500: summary.totals.giantFiles500 ?? 0,
      giantFiles1000: summary.totals.giantFiles1000 ?? 0,
      coverageLines: collectors.coverage.totals?.lines?.pct ?? null,
      coverageBranches: collectors.coverage.totals?.branches?.pct ?? null,
      coverageFunctions: collectors.coverage.totals?.functions?.pct ?? null,
      coverageComposite: collectors.coverage.totals?.composite ?? null,
      auditStatus: collectors.depsHealth.status,
      auditCritical: collectors.depsHealth.critical ?? 0,
      auditHigh: collectors.depsHealth.high ?? 0,
      auditReason: collectors.depsHealth.reason ?? null,
    },
    configErrors: collectors.eslint.configErrors ?? [],
    compare: summary.compare ?? null,
  };
}

const STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f8fafc;
  --panel: #ffffff;
  --ink: #0f172a;
  --muted: #64748b;
  --line: #e2e8f0;
  --accent: #2563eb;
  --ok: #15803d;
  --warn: #b45309;
  --bad: #b91c1c;
  --radius: 14px;
  --shadow: 0 1px 2px rgba(15, 23, 42, .06), 0 8px 24px -12px rgba(15, 23, 42, .18);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b1120;
    --panel: #111827;
    --ink: #e2e8f0;
    --muted: #94a3b8;
    --line: #1f2937;
    --accent: #60a5fa;
    --shadow: 0 1px 2px rgba(0, 0, 0, .4), 0 12px 32px -16px rgba(0, 0, 0, .8);
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
}
code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.wrap { max-width: 1280px; margin: 0 auto; padding: 28px 24px 64px; }
header.hero { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-end; justify-content: space-between; margin-bottom: 24px; }
h1 { font-size: 24px; margin: 0 0 6px; letter-spacing: -.02em; }
.sub { color: var(--muted); font-size: 13px; }
.badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); font-size: 12px; color: var(--muted); }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(168px, 1fr)); gap: 12px; margin-bottom: 22px; }
.kpi { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; box-shadow: var(--shadow); }
.kpi .label { font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
.kpi .value { font-size: 26px; font-weight: 650; letter-spacing: -.02em; margin-top: 4px; font-variant-numeric: tabular-nums; }
.kpi .hint { font-size: 11px; color: var(--muted); }
.grid2 { display: grid; grid-template-columns: 1.05fr .95fr; gap: 16px; }
@media (max-width: 980px) { .grid2 { grid-template-columns: 1fr; } }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 18px 20px; box-shadow: var(--shadow); margin-bottom: 16px; }
.panel h2 { font-size: 15px; margin: 0 0 4px; letter-spacing: -.01em; }
.panel .note { color: var(--muted); font-size: 12px; margin: 0 0 14px; }
.grade { display: inline-block; min-width: 26px; text-align: center; padding: 1px 7px; border-radius: 6px; font-weight: 650; font-size: 12px; }
.grade.A { background: #dcfce7; color: #14532d; }
.grade.B { background: #dbeafe; color: #1e3a8a; }
.grade.C { background: #fef9c3; color: #713f12; }
.grade.D { background: #ffedd5; color: #7c2d12; }
.grade.E { background: #fee2e2; color: #7f1d1d; }
@media (prefers-color-scheme: dark) {
  .grade.A { background: #052e16; color: #86efac; }
  .grade.B { background: #172554; color: #93c5fd; }
  .grade.C { background: #422006; color: #fde68a; }
  .grade.D { background: #431407; color: #fdba74; }
  .grade.E { background: #450a0a; color: #fca5a5; }
}
.tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.tab { border: 1px solid var(--line); background: transparent; color: var(--muted); border-radius: 8px; padding: 5px 11px; font: inherit; font-size: 12px; cursor: pointer; }
.tab:hover { color: var(--ink); border-color: var(--accent); }
.tab[aria-selected="true"] { background: var(--accent); border-color: var(--accent); color: #fff; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
th { text-align: left; font-weight: 600; color: var(--muted); font-size: 11px; letter-spacing: .03em; text-transform: uppercase; padding: 8px 10px; border-bottom: 1px solid var(--line); white-space: nowrap; }
td { padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
tbody tr:hover td { background: rgba(37, 99, 235, .05); }
.tbl-wrap { max-height: 420px; overflow: auto; }
.empty { color: var(--muted); font-size: 12.5px; padding: 16px 2px; }
svg text { fill: var(--ink); font-size: 11px; }
svg .axis { stroke: var(--line); stroke-width: 1; }
svg .gridline { stroke: var(--line); stroke-width: 1; stroke-dasharray: 2 4; opacity: .8; }
.legend { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; font-size: 11.5px; color: var(--muted); }
.legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px; }
#tooltip { position: fixed; pointer-events: none; z-index: 40; background: var(--panel); color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; font-size: 11.5px; box-shadow: var(--shadow); display: none; max-width: 340px; line-height: 1.5; }
.pill { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11px; border: 1px solid var(--line); color: var(--muted); }
.p0 { color: var(--bad); border-color: currentColor; }
.p1 { color: var(--warn); border-color: currentColor; }
.p2 { color: var(--muted); }
.roadmap-item { border-left: 3px solid var(--line); padding: 8px 0 8px 12px; margin-bottom: 10px; }
.roadmap-item.p0 { border-color: var(--bad); }
.roadmap-item.p1 { border-color: var(--warn); }
.roadmap-item.p2 { border-color: var(--muted); }
.roadmap-item .t { font-weight: 600; }
.roadmap-item .m { color: var(--muted); font-size: 12px; }
footer { margin-top: 28px; color: var(--muted); font-size: 11.5px; }
.warnbox { border: 1px solid var(--warn); color: var(--warn); border-radius: 10px; padding: 10px 12px; font-size: 12.5px; margin-top: 12px; }
.delta-up { color: var(--ok); font-weight: 600; }
.delta-down { color: var(--bad); font-weight: 600; }
`;

const BODY = `
<div class="wrap">
  <header class="hero">
    <div>
      <h1>DITAEditor 可维护性仪表盘</h1>
      <div class="sub" id="meta-line"></div>
    </div>
    <div class="tabs" id="package-tabs" role="tablist" aria-label="按包筛选"></div>
  </header>

  <section class="kpis" id="kpis"></section>

  <div class="grid2">
    <section class="panel">
      <h2>六维雷达（ISO/IEC 25010 × SIG）</h2>
      <p class="note">实线为仓库整体，虚线为当前选中的包；轴为 0–100 分。</p>
      <div id="radar"></div>
    </section>
    <section class="panel">
      <h2>包得分对比</h2>
      <p class="note">柱高为综合得分，颜色区分等级；点击柱体可切换筛选。</p>
      <div id="bars"></div>
    </section>
  </div>

  <section class="panel">
    <h2>演化热点散点图（Churn × Complexity）</h2>
    <p class="note">X 轴为提交次数（churn），Y 轴为 ESLint 警告数（复杂度），气泡面积为 SLOC。悬停查看详情。</p>
    <div id="scatter"></div>
    <div class="legend" id="scatter-legend"></div>
  </section>

  <section class="panel">
    <h2>诊断明细</h2>
    <div class="tabs" role="tablist" aria-label="诊断分类" id="table-tabs">
      <button class="tab" role="tab" data-table="hotspots" aria-selected="true">演化热点</button>
      <button class="tab" role="tab" data-table="circular" aria-selected="false">循环依赖</button>
      <button class="tab" role="tab" data-table="clones" aria-selected="false">代码克隆</button>
      <button class="tab" role="tab" data-table="coverage" aria-selected="false">覆盖缺口</button>
      <button class="tab" role="tab" data-table="roadmap" aria-selected="false">整改路线图</button>
    </div>
    <div class="tbl-wrap" id="table-body"></div>
  </section>

  <section class="panel" id="config-errors-panel" hidden>
    <h2>ESLint 配置错误</h2>
    <p class="note">这些错误不代表代码质量问题，而是 ESLint 规则未注册（例如缺少 eslint-plugin-react-hooks）；已从健康指标中剔除。</p>
    <div class="tbl-wrap" id="config-errors"></div>
  </section>

  <footer>
    由 <code>tools/maintainability/run-evaluation.mjs</code> 生成 · 离线自包含页面，无外部 CDN / 字体 / 图片请求 ·
    评分模型见 <code>docs/plans/maintainability-evaluation-plan.md</code> §3.2
  </footer>
</div>
<div id="tooltip" role="status" aria-live="polite"></div>
`;

const SCRIPT = `
const DATA = window.__MAINTAINABILITY__;
const DIM = DATA.dimensions;
const COLORS = ${JSON.stringify(CHART_COLORS)};

const fmt = (value, digits = 2) =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—';
const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const gradeSpan = (grade) => '<span class="grade ' + esc(grade) + '">' + esc(grade) + '</span>';

let activePackage = 'repo';

const packageList = [{ id: 'repo', name: '仓库整体' }, ...DATA.packages.map((pkg) => ({ id: pkg.id, name: pkg.name }))];

function metaLine() {
  const meta = DATA.meta;
  const parts = [
    '生成于 ' + esc(meta.generatedAt || '未知时间'),
    '分支 ' + esc(meta.branch || 'detached'),
    '提交 ' + esc(meta.commit || 'n/a'),
    'Node ' + esc(meta.node || 'n/a'),
    (meta.mode && meta.mode.skipCoverage ? '快速模式（复用覆盖率）' : '完整覆盖率') +
      (meta.mode && meta.mode.skipNetwork ? ' · 离线' : ''),
    '耗时 ' + fmt((meta.durationMs || 0) / 1000, 1) + 's',
  ];
  if (meta.dirty) parts.push('工作区有未提交改动');
  document.getElementById('meta-line').textContent = parts.join(' · ');
}

function renderKpis() {
  const c = DATA.counters;
  const cards = [
    ['总体得分（SLOC 加权）', fmt(DATA.aggregate.slocWeighted.score), '等级 ' + DATA.aggregate.slocWeighted.grade],
    ['算术平均', fmt(DATA.aggregate.arithmeticMean.score), '等级 ' + DATA.aggregate.arithmeticMean.grade],
    ['有效代码 SLOC', String(DATA.totals.sloc), DATA.totals.files + ' 个文件 · ' + DATA.totals.packages + ' 个包'],
    ['行覆盖率', c.coverageLines === null ? 'n/a' : fmt(c.coverageLines, 1) + '%', '分支 ' + (c.coverageBranches === null ? 'n/a' : fmt(c.coverageBranches, 1) + '%') + ' · 函数 ' + (c.coverageFunctions === null ? 'n/a' : fmt(c.coverageFunctions, 1) + '%')],
    ['架构违规 / 循环', c.architectureViolations + ' / ' + c.circularDependencies, '架构不变量 · no-circular'],
    ['代码重复率', fmt(c.duplicationPct) + '%', c.clones + ' 处克隆 · ' + c.duplicatedLines + ' 行'],
    ['未使用文件 / 导出', c.unusedFiles + ' / ' + c.unusedExports, '类型 ' + c.unusedTypes + ' · 依赖问题 ' + c.dependencyIssues],
    ['演化热点', c.hotspotCount + ' / ' + c.hotspotFiles, fmt(c.hotspotRatio) + '% 文件'],
    ['巨型文件（>500）', String(c.giantFiles500), '>1000 SLOC ' + c.giantFiles1000 + ' 个'],
    ['ESLint 警告', String(c.eslintWarnings), '错误 ' + c.eslintErrors + ' · 配置错误 ' + c.configErrors],
    ['供应链', c.auditStatus === 'ok' ? ('C ' + c.auditCritical + ' / H ' + c.auditHigh) : '已跳过', c.auditStatus === 'ok' ? 'critical / high' : (c.auditReason || '离线')],
  ];
  document.getElementById('kpis').innerHTML = cards.map(([label, value, hint]) =>
    '<div class="kpi"><div class="label">' + esc(label) + '</div><div class="value">' + esc(value) +
    '</div><div class="hint">' + esc(hint) + '</div></div>').join('');
}

function renderPackageTabs() {
  const host = document.getElementById('package-tabs');
  host.innerHTML = packageList.map((pkg) =>
    '<button class="tab" role="tab" data-package="' + esc(pkg.id) + '" aria-selected="' +
    (pkg.id === activePackage) + '">' + esc(pkg.name) + '</button>').join('');
  host.querySelectorAll('button').forEach((button) => {
    button.addEventListener('click', () => {
      activePackage = button.dataset.package;
      renderPackageTabs();
      renderRadar();
      renderBars();
      renderTable();
    });
  });
}

function activeDims() {
  if (activePackage === 'repo') return DATA.radar.repo;
  return DATA.radar.packages[activePackage] || DATA.radar.repo;
}

function polar(cx, cy, radius, index, total, value) {
  const angle = (Math.PI * 2 * index) / total - Math.PI / 2;
  const r = (Math.max(0, Math.min(100, value)) / 100) * radius;
  return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
}

function radarSvg(dims, color, dashed) {
  const size = 300, cx = 150, cy = 150, radius = 108;
  const total = DIM.length;
  let parts = [];
  for (const ring of [25, 50, 75, 100]) {
    const points = DIM.map((_, index) => polar(cx, cy, radius, index, total, ring).map((value) => value.toFixed(1)).join(',')).join(' ');
    parts.push('<polygon points="' + points + '" fill="none" class="gridline" />');
  }
  for (let index = 0; index < total; index += 1) {
    const [x, y] = polar(cx, cy, radius, index, total, 100);
    parts.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + x.toFixed(1) + '" y2="' + y.toFixed(1) + '" class="axis" />');
    const [lx, ly] = polar(cx, cy, radius + 22, index, total, 100);
    const anchor = lx > cx + 4 ? 'start' : lx < cx - 4 ? 'end' : 'middle';
    parts.push('<text x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) + '" text-anchor="' + anchor + '" dominant-baseline="middle">' +
      esc(DIM[index].short || DIM[index].zh) + '</text>');
  }
  const pts = DIM.map((dimension, index) => {
    const value = dims && typeof dims[dimension.key] === 'number' ? dims[dimension.key] : 0;
    return polar(cx, cy, radius, index, total, value).map((value2) => value2.toFixed(1)).join(',');
  }).join(' ');
  parts.push('<polygon points="' + pts + '" fill="' + color + '22" stroke="' + color + '" stroke-width="2"' +
    (dashed ? ' stroke-dasharray="5 4"' : '') + ' />');
  return '<svg viewBox="-52 -12 ' + (size + 104) + ' ' + (size + 24) + '" width="100%" height="300" role="img" aria-label="六维雷达图">' +
    parts.join('') + '</svg>';
}

function renderRadar() {
  const svg = radarSvg(DATA.radar.repo, '#2563eb', false) +
    (activePackage === 'repo' ? '' : radarSvg(DATA.radar.packages[activePackage] || {}, COLORS[1], true));
  const legend = '<div class="legend"><span><i style="background:#2563eb"></i>仓库整体</span>' +
    (activePackage === 'repo' ? '' : '<span><i style="background:' + COLORS[1] + '"></i>' + esc(activePackage) + '</span>') + '</div>';
  document.getElementById('radar').innerHTML = svg + legend;
}

function renderBars() {
  const width = 520, height = 300, padLeft = 46, padBottom = 44, padTop = 16;
  const innerW = width - padLeft - 16, innerH = height - padTop - padBottom;
  const barSlot = innerW / DATA.packages.length;
  const barWidth = Math.min(58, barSlot * 0.56);
  let parts = [];
  for (const tick of [0, 25, 50, 75, 100]) {
    const y = padTop + innerH - (tick / 100) * innerH;
    parts.push('<line x1="' + padLeft + '" y1="' + y + '" x2="' + (width - 16) + '" y2="' + y + '" class="gridline" />');
    parts.push('<text x="' + (padLeft - 8) + '" y="' + (y + 3) + '" text-anchor="end">' + tick + '</text>');
  }
  DATA.packages.forEach((pkg, index) => {
    const x = padLeft + barSlot * index + (barSlot - barWidth) / 2;
    const h = Math.max(1, (pkg.score / 100) * innerH);
    const y = padTop + innerH - h;
    const selected = activePackage === pkg.id;
    const color = selected ? COLORS[1] : COLORS[0];
    parts.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barWidth.toFixed(1) + '" height="' + h.toFixed(1) +
      '" rx="4" fill="' + color + '" opacity="' + (selected || activePackage === 'repo' ? 1 : 0.55) + '" data-pkg="' + esc(pkg.id) + '" style="cursor:pointer"></rect>');
    parts.push('<text x="' + (x + barWidth / 2).toFixed(1) + '" y="' + (y - 6).toFixed(1) + '" text-anchor="middle">' + fmt(pkg.score, 1) + '</text>');
    parts.push('<text x="' + (x + barWidth / 2).toFixed(1) + '" y="' + (height - 20) + '" text-anchor="middle">' + esc(pkg.name.replace('@dita/', '')) + '</text>');
    parts.push('<text x="' + (x + barWidth / 2).toFixed(1) + '" y="' + (height - 6) + '" text-anchor="middle">' + esc(pkg.grade) + '</text>');
  });
  const svg = '<svg viewBox="0 0 ' + width + ' ' + height + '" width="100%" height="300" role="img" aria-label="包得分对比">' + parts.join('') + '</svg>';
  const host = document.getElementById('bars');
  host.innerHTML = svg;
  host.querySelectorAll('rect[data-pkg]').forEach((rect) => {
    rect.addEventListener('click', () => { activePackage = rect.dataset.pkg; renderPackageTabs(); renderRadar(); renderBars(); renderTable(); });
  });
}

function renderScatter() {
  const points = DATA.hotspots;
  const host = document.getElementById('scatter');
  if (!points.length) { host.innerHTML = '<div class="empty">无演化热点数据（可能缺少 git 历史）。</div>'; return; }
  const width = 900, height = 340, padLeft = 52, padBottom = 42, padTop = 16;
  const innerW = width - padLeft - 20, innerH = height - padTop - padBottom;
  const maxX = Math.max(1, ...points.map((p) => p.commits));
  const maxY = Math.max(1, ...points.map((p) => p.warnings));
  const maxR = Math.max(1, ...points.map((p) => p.sloc));
  let parts = [];
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const x = padLeft + innerW * t;
    const y = padTop + innerH * (1 - t);
    parts.push('<line x1="' + x.toFixed(1) + '" y1="' + padTop + '" x2="' + x.toFixed(1) + '" y2="' + (padTop + innerH) + '" class="gridline" />');
    parts.push('<line x1="' + padLeft + '" y1="' + y.toFixed(1) + '" x2="' + (padLeft + innerW) + '" y2="' + y.toFixed(1) + '" class="gridline" />');
    parts.push('<text x="' + x.toFixed(1) + '" y="' + (padTop + innerH + 16) + '" text-anchor="middle">' + Math.round(maxX * t) + '</text>');
    parts.push('<text x="' + (padLeft - 8) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end">' + Math.round(maxY * t) + '</text>');
  }
  parts.push('<line x1="' + padLeft + '" y1="' + (padTop + innerH) + '" x2="' + (padLeft + innerW) + '" y2="' + (padTop + innerH) + '" class="axis" />');
  parts.push('<line x1="' + padLeft + '" y1="' + padTop + '" x2="' + padLeft + '" y2="' + (padTop + innerH) + '" class="axis" />');
  parts.push('<text x="' + (padLeft + innerW / 2) + '" y="' + (height - 6) + '" text-anchor="middle">提交次数（churn）</text>');
  parts.push('<text x="14" y="' + (padTop + innerH / 2) + '" text-anchor="middle" transform="rotate(-90 14 ' + (padTop + innerH / 2) + ')">ESLint 警告数（复杂度）</text>');
  points.forEach((point, index) => {
    const x = padLeft + (point.commits / maxX) * innerW;
    const y = padTop + innerH - (point.warnings / maxY) * innerH;
    const r = 4 + Math.sqrt(point.sloc / maxR) * 12;
    const color = COLORS[Math.max(0, DATA.packages.findIndex((pkg) => pkg.id === point.packageId)) % COLORS.length];
    parts.push('<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + r.toFixed(1) + '" fill="' + color +
      '" fill-opacity="0.55" stroke="' + color + '" data-point="' + index + '" style="cursor:pointer"></circle>');
  });
  host.innerHTML = '<svg viewBox="0 0 ' + width + ' ' + height + '" width="100%" height="340" role="img" aria-label="热点散点图">' + parts.join('') + '</svg>';
  document.getElementById('scatter-legend').innerHTML = DATA.packages.map((pkg, index) =>
    '<span><i style="background:' + COLORS[index % COLORS.length] + '"></i>' + esc(pkg.name) + '</span>').join('');

  const tooltip = document.getElementById('tooltip');
  host.querySelectorAll('circle[data-point]').forEach((circle) => {
    const point = points[Number(circle.dataset.point)];
    circle.addEventListener('mousemove', (event) => {
      tooltip.hidden = false;
      tooltip.style.display = 'block';
      tooltip.innerHTML = '<strong>' + esc(point.path) + '</strong><br>' +
        '包 ' + esc(point.packageId) + ' · SLOC ' + point.sloc + '<br>' +
        '提交 ' + point.commits + '（90 天 ' + point.commits90d + '） · 变更行 ' + point.linesChanged + '<br>' +
        'ESLint 警告 ' + point.warnings + ' · 作者 ' + point.authors + '<br>' +
        '行覆盖率 ' + (point.coveragePct === null ? 'n/a' : fmt(point.coveragePct, 2) + '%');
      const x = Math.min(event.clientX + 14, window.innerWidth - 350);
      tooltip.style.left = x + 'px';
      tooltip.style.top = Math.max(12, event.clientY - 24) + 'px';
    });
    circle.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });
  });
}

let activeTable = 'hotspots';

function filterRows(rows) {
  if (activePackage === 'repo') return rows;
  return rows.filter((row) => row.packageId === activePackage || row.scope === activePackage);
}

function tableHtml(headers, rows, renderRow, emptyText) {
  if (!rows.length) return '<div class="empty">' + esc(emptyText) + '</div>';
  return '<table><thead><tr>' + headers.map((header) => '<th>' + esc(header) + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map((row, index) => '<tr>' + renderRow(row, index) + '</tr>').join('') + '</tbody></table>';
}

function renderRoadmap() {
  const host = document.getElementById('table-body');
  const priority = activePackage === 'repo' ? 'P0' : 'P0';
  const blocks = ['P0', 'P1', 'P2'].map((key) => {
    const items = DATA.roadmap[key] || [];
    const filtered = activePackage === 'repo' ? items : items.filter((item) => item.scope === activePackage || item.scope === 'repo');
    if (!filtered.length) return '';
    return '<h3 style="font-size:13px;margin:12px 0 8px">' + key + ' · ' + filtered.length + ' 项</h3>' +
      filtered.map((item) => '<div class="roadmap-item ' + key.toLowerCase() + '">' +
        '<div class="t">' + esc(item.title) + ' <span class="pill ' + key.toLowerCase() + '">' + key + '</span>' +
        (item.scope ? ' <span class="pill">' + esc(item.scope) + '</span>' : '') + '</div>' +
        '<div class="m">证据：' + esc(item.evidence) + '</div>' +
        '<div class="m">动作：' + esc(item.action) + '</div></div>').join('');
  }).join('');
  host.innerHTML = blocks || '<div class="empty">无整改事项。</div>';
  void priority;
}

function renderTable() {
  const host = document.getElementById('table-body');
  document.querySelectorAll('#table-tabs .tab').forEach((tab) => {
    tab.setAttribute('aria-selected', String(tab.dataset.table === activeTable));
  });
  if (activeTable === 'roadmap') { renderRoadmap(); return; }
  if (activeTable === 'hotspots') {
    const rows = filterRows(DATA.hotspots.map((row) => ({ ...row, packageId: row.packageId })));
    host.innerHTML = tableHtml(
      ['#', '文件', '包', '提交', '90 天', '变更行', '作者', '警告', 'SLOC', '行覆盖率'],
      rows.slice(0, 60),
      (row, index) => '<td>' + (index + 1) + '</td><td class="mono">' + esc(row.path) + '</td><td>' + esc(row.packageId) +
        '</td><td>' + row.commits + '</td><td>' + row.commits90d + '</td><td>' + row.linesChanged +
        '</td><td>' + row.authors + '</td><td>' + row.warnings + '</td><td>' + row.sloc + '</td><td>' +
        (row.coveragePct === null ? 'n/a' : fmt(row.coveragePct, 2) + '%') + '</td>',
      '当前筛选下没有热点文件。');
  } else if (activeTable === 'circular') {
    const rows = filterRows(DATA.circular.map((row) => ({ ...row, packageId: (row.from || '').split('/src/')[0].split('/').pop() })));
    host.innerHTML = tableHtml(
      ['#', '起点', '终点', '循环路径'],
      rows,
      (row, index) => '<td>' + (index + 1) + '</td><td class="mono">' + esc(row.from) + '</td><td class="mono">' + esc(row.to) +
        '</td><td class="mono">' + esc((row.cycle || []).join(' → ')) + '</td>',
      '当前筛选下没有循环依赖。');
  } else if (activeTable === 'clones') {
    const rows = filterRows(DATA.clones.map((row) => ({ ...row, packageId: null })));
    host.innerHTML = tableHtml(
      ['#', '文件 A', '文件 B', '行数', 'Token'],
      rows,
      (row, index) => '<td>' + (index + 1) + '</td><td class="mono">' + esc(row.firstFile) + '</td><td class="mono">' +
        esc(row.secondFile) + '</td><td>' + row.lines + '</td><td>' + row.tokens + '</td>',
      '当前筛选下没有检出克隆块。');
  } else {
    const rows = filterRows(DATA.coverageGaps);
    host.innerHTML = tableHtml(
      ['#', '文件', '包', '总行数', '行覆盖率'],
      rows,
      (row, index) => '<td>' + (index + 1) + '</td><td class="mono">' + esc(row.path) + '</td><td>' + esc(row.packageId) +
        '</td><td>' + row.linesTotal + '</td><td>' + fmt(row.linesPct, 1) + '%</td>',
      '当前筛选下没有低覆盖大文件（行数 ≥ 150 且覆盖率 < 50%）。');
  }
}

function renderConfigErrors() {
  if (!DATA.configErrors.length) return;
  document.getElementById('config-errors-panel').hidden = false;
  document.getElementById('config-errors').innerHTML = tableHtml(
    ['文件', '规则', '消息'],
    DATA.configErrors,
    (row) => '<td class="mono">' + esc(row.path) + '</td><td class="mono">' + esc(row.ruleId) + '</td><td>' + esc(row.message) + '</td>',
    '无');
}

function wireTableTabs() {
  document.querySelectorAll('#table-tabs .tab').forEach((tab) => {
    tab.addEventListener('click', () => { activeTable = tab.dataset.table; renderTable(); });
  });
}

metaLine();
renderKpis();
renderPackageTabs();
renderRadar();
renderBars();
renderScatter();
wireTableTabs();
renderTable();
renderConfigErrors();
`;

/**
 * @param {any} summary
 */
export function renderHtmlReport(summary) {
  const dataset = buildDataset(summary);
  const title = 'DITAEditor 可维护性仪表盘';
  const generated = escapeHtml(dataset.meta.generatedAt ?? '');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<meta name="description" content="DITAEditor 可维护性评估离线仪表盘（生成于 ${generated}）" />
<meta name="generator" content="tools/maintainability/run-evaluation.mjs" />
<style>${STYLES}</style>
</head>
<body>
${BODY}
<script>
window.__MAINTAINABILITY__ = ${jsonForScript(dataset)};
</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

export { buildDataset, escapeHtml, gradeOf, num };
