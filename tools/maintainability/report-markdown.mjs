// ---------------------------------------------------------------------------
// Markdown reporter: renders the evaluation summary as a Chinese Markdown
// report (reports/maintainability/report.md) and a condensed baseline document
// (docs/reports/maintainability-baseline.md).
// ---------------------------------------------------------------------------
import { DIMENSION_KEYS, DIMENSION_LABELS, DIMENSION_WEIGHTS } from './scoring.mjs';

const GRADE_EMOJI = { A: '🟢 A', B: '🔵 B', C: '🟡 C', D: '🟠 D', E: '🔴 E' };

/** AGENTS.md §4 invariants rendered in the compliance matrix. */
const ARCHITECTURE_RULE_FALLBACK = Object.freeze([
  { id: 'dita-core-no-node-builtins', description: '`@dita/core` 不引入 Node 内置模块（同构要求）' },
  { id: 'dita-core-no-app-imports', description: '`@dita/core` 不依赖应用层代码' },
  { id: 'site-strict-isolation', description: '`@dita/site` 仅依赖 `@dita/core`' },
  { id: 'web-no-api-or-langchain', description: '`@dita/web` 不依赖 API 或 LangChain' },
  { id: 'no-direct-cross-app-src', description: '应用之间不直接引用其他包 `src`' },
]);

/** @param {unknown} value */
function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** @param {unknown} value @param {number} [digits] */
function num(value, digits = 2) {
  return isNumber(value) ? Number(value).toFixed(digits) : 'n/a';
}

/** @param {unknown} value @param {number} [digits] */
function pct(value, digits = 2) {
  return isNumber(value) ? `${Number(value).toFixed(digits)}%` : 'n/a';
}

/** @param {unknown} value */
function count(value) {
  return isNumber(value) ? String(Number(value)) : '0';
}

/** @param {unknown} value @param {string} [fallback] */
function text(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  return String(value);
}

/** @param {unknown} value */
function safe(value, fallback = '—') {
  return text(value, fallback).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** @param {string} grade */
function gradeCell(grade) {
  return GRADE_EMOJI[grade] ?? text(grade);
}

/** @param {any} dimension */
function dimensionScore(dimension) {
  return dimension && isNumber(dimension.score) ? dimension.score : null;
}

/**
 * @param {any[]} rows
 * @param {string[]} headers
 */
function table(rows, headers) {
  const lines = [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const row of rows) lines.push(`| ${row.join(' | ')} |`);
  return lines.join('\n');
}

/**
 * @param {any} summary
 */
function modeLine(summary) {
  const { mode, metadata } = summary;
  const coverage = mode.skipCoverage ? '快速（复用覆盖率）' : '完整（重跑测试覆盖率）';
  const network = mode.skipNetwork ? '离线（跳过 pnpm audit）' : '联网（含供应链审计）';
  return `${coverage} · ${network} · 分支 \`${text(metadata.branch, 'detached')}\` · 提交 \`${text(metadata.commitShort, 'n/a')}\`${metadata.dirty ? ' · 工作区有未提交改动' : ''}`;
}

/**
 * @param {any} summary
 */
function executiveSummary(summary) {
  const { aggregate, repo, totals, collectors, roadmap } = summary;
  const lines = [];
  lines.push(
    `本次评估覆盖 **${count(totals.packages)}** 个产品包、**${count(totals.files)}** 个源文件、**${count(totals.sloc)}** 行有效代码（SLOC），` +
      `共分析 ${count(collectors.eslint.filesAnalyzed)} 个文件的 ESLint 结果、${count(collectors.depcruise.moduleCount)} 个依赖模块。`,
  );
  lines.push('');
  lines.push(
    `- **总体分数（SLOC 加权）**：**${num(aggregate.slocWeighted.score)} / 100**，等级 **${gradeCell(aggregate.slocWeighted.grade)}**` +
      (aggregate.slocWeighted.partial ? '（部分维度缺失，已按剩余权重归一化）' : '') +
      `；**算术平均** ${num(aggregate.arithmeticMean.score)}（${gradeCell(aggregate.arithmeticMean.grade)}）。`,
  );
  lines.push(
    `- **架构与依赖**：架构不变量违规 **${count(collectors.depcruise.architectureViolationCount)}** 项，循环依赖 **${count(collectors.depcruise.circularCount)}** 组，孤儿模块 ${count(collectors.depcruise.orphanCount)} 个。`,
  );
  lines.push(
    `- **复杂度与体量**：ESLint 警告 ${count(collectors.eslint.warningCount)} 条（复杂度 ${count(collectors.eslint.complexity.warnings)} / 认知复杂度 ${count(collectors.eslint.complexity.cognitiveWarnings)}），` +
      `>500 SLOC 巨型文件 ${count(totals.giantFiles500)} 个（>1000 SLOC ${count(totals.giantFiles1000)} 个）。`,
  );
  lines.push(
    `- **测试覆盖**：行 ${pct(collectors.coverage.totals?.lines?.pct)}、分支 ${pct(collectors.coverage.totals?.branches?.pct)}、函数 ${pct(collectors.coverage.totals?.functions?.pct)}` +
      `${collectors.coverage.status === 'cached' ? '（复用缓存报告）' : ''}${collectors.coverage.status === 'skipped' ? '（已跳过）' : ''}。`,
  );
  lines.push(
    `- **重复与死代码**：代码重复率 **${pct(collectors.jscpd.duplicationPct)}**（${count(collectors.jscpd.clones)} 处克隆），未使用文件 ${count(collectors.knip.totals?.unusedFiles)} 个、未使用导出 ${count(collectors.knip.totals?.unusedExports)} 个。`,
  );
  lines.push(
    `- **演化与供应链**：演化热点 ${count(collectors.hotspots.hotspotCount)}/${count(collectors.hotspots.fileCount)} 个文件（${pct(collectors.hotspots.hotspotRatio)}）；` +
      (collectors.depsHealth.status === 'ok'
        ? `已知漏洞 critical ${count(collectors.depsHealth.critical)} / high ${count(collectors.depsHealth.high)} / 合计 ${count(collectors.depsHealth.total)}。`
        : `供应链审计已跳过（${safe(collectors.depsHealth.reason, '无网络或镜像源不支持')}）。`),
  );
  lines.push('');
  lines.push(
    `整改路线图共 **${count(roadmap?.total)}** 项：**P0 ${count(roadmap?.P0?.length)}**、P1 ${count(roadmap?.P1?.length)}、P2 ${count(roadmap?.P2?.length)}。` +
      `评估为 Advisory 模式，分数不阻塞 CI，但 P0 事项应优先排期。`,
  );
  return lines.join('\n');
}

/**
 * @param {any} summary
 */
function dimensionDashboard(summary) {
  const rows = DIMENSION_KEYS.map((key) => {
    const meta = DIMENSION_LABELS[key] ?? {};
    const dimension = summary.repo.dimensions?.[key];
    const score = dimensionScore(dimension);
    return [
      text(meta.zh, key),
      text(meta.iso, '—'),
      `${(DIMENSION_WEIGHTS[key] * 100).toFixed(0)}%`,
      score === null ? 'n/a（数据缺失）' : `**${num(score)}**`,
      score === null ? '—' : gradeCell(gradeOf(score)),
    ];
  });
  const overall = summary.repo.score;
  rows.push(['**综合**', '—', '100%', `**${num(overall)}**`, gradeCell(summary.repo.grade)]);
  return table(rows, ['维度', 'ISO/IEC 25010 特性', '权重', '得分', '等级']);
}

/** @param {number} score */
function gradeOf(score) {
  if (score >= 85) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  if (score >= 40) return 'D';
  return 'E';
}

/**
 * @param {any} summary
 */
function packageMatrix(summary) {
  const header = [
    '包',
    'SLOC',
    ...DIMENSION_KEYS.map((key) => text(DIMENSION_LABELS[key]?.zh, key)),
    '综合分',
    '等级',
    '行覆盖率',
  ];
  const rows = summary.packages.map((pkg) => [
    `\`${pkg.name}\``,
    count(pkg.sloc),
    ...DIMENSION_KEYS.map((key) => {
      const score = pkg.dimensions?.[key];
      return isNumber(score) ? num(score, 1) : 'n/a';
    }),
    `**${num(pkg.score)}**`,
    gradeCell(pkg.grade),
    pkg.coverage.lines === null ? 'n/a' : pct(pkg.coverage.lines, 1),
  ]);
  return table(rows, header);
}

/**
 * @param {any} summary
 */
function architectureSection(summary) {
  const { depcruise } = summary.collectors;
  const lines = [];
  lines.push(
    `- 模块总数：**${count(depcruise.moduleCount)}**，依赖边 **${count(depcruise.dependencyCount)}** 条，平均 fan-out ${num(depcruise.avgFanOut)}，平均不稳定性 ${num(depcruise.avgInstability)}。`,
  );
  lines.push(
    `- 架构不变量违规：**${count(depcruise.architectureViolationCount)}**；循环依赖：**${count(depcruise.circularCount)}**；孤儿模块：${count(depcruise.orphanCount)}（${pct(depcruise.orphanRatio)}）；` +
      `已弃用依赖：${count(depcruise.deprecatedCount)}；重复依赖类型：${count(depcruise.duplicateDepTypeCount)}。`,
  );
  lines.push(
    `- 高耦合且不稳定模块（fanOut ≥ 15 且 instability ≥ 0.8）：**${count(depcruise.highCouplingUnstableCount)}**（${pct(depcruise.highCouplingUnstableRatio)}）。`,
  );
  lines.push('');
  const ruleCounts = depcruise.architectureRuleCounts ?? {};
  const rules = Object.keys(ruleCounts).length ? Object.keys(ruleCounts) : ARCHITECTURE_RULE_FALLBACK.map((rule) => rule.id);
  lines.push('### 架构不变量合规矩阵');
  lines.push('');
  lines.push(
    table(
      rules.map((rule) => {
        const violations = isNumber(ruleCounts[rule]) ? ruleCounts[rule] : 0;
        const description = ARCHITECTURE_RULE_FALLBACK.find((entry) => entry.id === rule)?.description ?? '依赖规则';
        return [`\`${rule}\``, description, count(violations), violations === 0 ? '✅ 通过' : '❌ 违规'];
      }),
      ['规则', '约束', '违规数', '结论'],
    ),
  );
  lines.push('');
  if ((depcruise.architectureViolations ?? []).length === 0) {
    lines.push('✅ 未发现架构不变量违规。');
  } else {
    lines.push('### 架构不变量违规明细');
    lines.push('');
    lines.push(
      table(
        depcruise.architectureViolations.map((violation) => [
          `\`${safe(violation.rule)}\``,
          safe(violation.severity),
          `\`${safe(violation.from)}\``,
          `\`${safe(violation.to)}\``,
        ]),
        ['规则', '严重度', '来源', '目标'],
      ),
    );
  }
  return lines.join('\n');
}

/**
 * @param {any} summary
 */
function circularSection(summary) {
  const { depcruise } = summary.collectors;
  const cycles = depcruise.circularDependencies ?? [];
  if (cycles.length === 0) return '✅ 未发现循环依赖。';
  const rows = cycles.slice(0, 30).map((cycle, index) => [
    String(index + 1),
    `\`${safe(cycle.from)}\``,
    `\`${safe(cycle.to)}\``,
    cycle.cycle && cycle.cycle.length > 0 ? cycle.cycle.map((step) => `\`${safe(step)}\``).join(' → ') : '—',
  ]);
  const note =
    cycles.length > 30 ? `\n\n> 仅展示前 30 组，完整列表见 \`summary.json\` 的 \`collectors.depcruise.circularDependencies\`。` : '';
  return `${table(rows, ['#', '起点', '终点', '循环路径'])}${note}`;
}

/**
 * @param {any} summary
 */
function hotspotSection(summary) {
  const { hotspots, sloc } = summary.collectors;
  const lines = [];
  lines.push(
    `统计窗口：最近 ${count(hotspots.windowDays)} 天（共 ${count(hotspots.totalCommits)} 次提交），` +
      `覆盖 ${count(hotspots.fileCount)} 个现行源文件；演化热点 **${count(hotspots.hotspotCount)}** 个（${pct(hotspots.hotspotRatio)}）。`,
  );
  lines.push('');
  lines.push('### Top 15 演化热点（Churn × Complexity × Size）');
  lines.push('');
  const top = (hotspots.topHotspots ?? []).slice(0, 15);
  if (top.length === 0) {
    lines.push('_无提交历史数据或未检出热点。_');
  } else {
    lines.push(
      table(
        top.map((file, index) => [
          String(index + 1),
          `\`${safe(file.path)}\``,
          `\`${safe(file.packageId)}\``,
          count(file.commits),
          count(file.commits90d),
          count(file.linesChanged),
          count(file.authors),
          count(file.warnings),
          count(file.sloc),
          file.coveragePct === null || file.coveragePct === undefined ? 'n/a' : pct(file.coveragePct),
        ]),
        ['#', '文件', '包', '提交数', '90 天提交', '变更行数', '作者数', 'ESLint 警告', 'SLOC', '行覆盖率'],
      ),
    );
  }
  lines.push('');
  lines.push('### 巨型文件（> 500 SLOC）');
  lines.push('');
  const giants = (sloc.giantFiles ?? []).slice(0, 15);
  if (giants.length === 0) {
    lines.push('✅ 没有超过 500 SLOC 的源文件。');
  } else {
    lines.push(
      table(
        giants.map((file, index) => [
          String(index + 1),
          `\`${safe(file.path)}\``,
          `\`${safe(file.packageId)}\``,
          count(file.sloc),
          count(file.totalLines),
          file.warnings === null || file.warnings === undefined ? 'n/a' : count(file.warnings),
        ]),
        ['#', '文件', '包', 'SLOC', '总行数', 'ESLint 警告'],
      ),
    );
  }
  const coupling = (hotspots.temporalCoupling ?? []).slice(0, 10);
  if (coupling.length > 0) {
    lines.push('');
    lines.push('### 时间耦合 Top 10（同一提交内共同变更）');
    lines.push('');
    lines.push(
      table(
        coupling.map((pair, index) => [
          String(index + 1),
          `\`${safe(pair.firstFile)}\``,
          `\`${safe(pair.secondFile)}\``,
          count(pair.commits),
        ]),
        ['#', '文件 A', '文件 B', '共同变更次数'],
      ),
    );
  }
  return lines.join('\n');
}

/**
 * @param {any} summary
 */
function cloneSection(summary) {
  const { jscpd } = summary.collectors;
  const lines = [];
  lines.push(
    `- 全仓重复率：**${pct(jscpd.duplicationPct)}**（token 重复率 ${pct(jscpd.tokenDuplicationPct)}），克隆 ${count(jscpd.clones)} 处，重复行 ${count(jscpd.duplicatedLines)} / ${count(jscpd.totalLines)}。`,
  );
  lines.push(
    `- 跨包克隆：**${count(jscpd.crossPackageCloneCount)}** 处。检测阈值：≥${count(jscpd.threshold?.minLines)} 行或 ≥${count(jscpd.threshold?.minTokens)} token。`,
  );
  if ((jscpd.excludedPaths ?? []).length > 0) {
    lines.push(
      `- 已排除（按 \`.jscpd.json\`）：${jscpd.excludedPaths.map((item) => `\`${item}\``).join('、')}。` +
        `其中 \`i18n/messages/**\` 与 \`data/presets/**\` 属于结构化静态数据，计入会系统性高估重复率。`,
    );
  }
  const rows = summary.packages.map((pkg) => [
    `\`${pkg.name}\``,
    pkg.duplication.duplicationPct === null ? 'n/a' : pct(pkg.duplication.duplicationPct),
    count(pkg.duplication.duplicatedLines),
    count(pkg.duplication.blocks),
  ]);
  lines.push('');
  lines.push(table(rows, ['包', '重复率', '重复行', '克隆块']));
  const blocks = (jscpd.topBlocks ?? []).slice(0, 15);
  if (blocks.length > 0) {
    lines.push('');
    lines.push('### Top 15 重复块');
    lines.push('');
    lines.push(
      table(
        blocks.map((block, index) => [
          String(index + 1),
          `\`${safe(block.firstFile)}\``,
          `\`${safe(block.secondFile)}\``,
          count(block.lines),
          count(block.tokens),
        ]),
        ['#', '文件 A', '文件 B', '行数', 'Token 数'],
      ),
    );
  }
  return lines.join('\n');
}

/**
 * @param {any} summary
 */
function knipSection(summary) {
  const { knip } = summary.collectors;
  const totals = knip.totals ?? {};
  const lines = [];
  lines.push(
    `- 未使用文件 **${count(totals.unusedFiles)}** 个，未使用导出 **${count(totals.unusedExports)}** 个，未使用类型 ${count(totals.unusedTypes)} 个，未使用枚举成员 ${count(totals.unusedEnumMembers)} 个。`,
  );
  lines.push(
    `- 依赖卫生：未使用的运行时依赖 ${count(totals.unusedDependencies)} 个、开发依赖 ${count(totals.unusedDevDependencies)} 个、未声明（unlisted）${count(totals.unlisted)} 个、无法解析 ${count(totals.unresolved)} 个、重复声明 ${count(totals.duplicates)} 个。`,
  );
  const rows = [];
  const bucketRows = [
    ['root', knip.root],
    ...Object.entries(knip.packages ?? {}).map(([id, value]) => [id, value]),
  ];
  for (const [id, bucket] of bucketRows) {
    if (!bucket?.counts) continue;
    rows.push([
      `\`${id}\``,
      count(bucket.counts.unusedFiles),
      count(bucket.counts.unusedExports),
      count(bucket.counts.unusedTypes),
      count(bucket.counts.dependencyIssues),
      count(bucket.deadCodeTotal),
    ]);
  }
  lines.push('');
  lines.push(table(rows, ['范围', '未使用文件', '未使用导出', '未使用类型', '依赖问题', '死代码合计']));
  const unusedFiles = [
    ...(knip.root?.unusedFiles ?? []),
    ...Object.values(knip.packages ?? {}).flatMap((bucket) => bucket.unusedFiles ?? []),
  ].slice(0, 10);
  if (unusedFiles.length > 0) {
    lines.push('');
    lines.push('### 未使用文件（前 10 个）');
    lines.push('');
    for (const file of unusedFiles) lines.push(`- \`${safe(file)}\``);
  }
  return lines.join('\n');
}

/**
 * @param {any} summary
 */
function coverageSection(summary) {
  const { coverage } = summary.collectors;
  const lines = [];
  if (coverage.status === 'skipped') {
    lines.push('⚠️ 覆盖率维度已跳过（快速模式且无缓存报告），总体分数已按剩余权重归一化。');
  } else {
    lines.push(
      `- 行覆盖率 **${pct(coverage.totals?.lines?.pct)}**、分支 **${pct(coverage.totals?.branches?.pct)}**、函数 **${pct(coverage.totals?.functions?.pct)}**、语句 ${pct(coverage.totals?.statements?.pct)}，复合得分 ${num(coverage.totals?.composite)}。` +
        `${coverage.status === 'cached' ? '（复用缓存报告，未重跑测试）' : ''}`,
    );
  }
  const rows = summary.packages.map((pkg) => [
    `\`${pkg.name}\``,
    text(pkg.coverage.status),
    pkg.coverage.lines === null ? 'n/a' : pct(pkg.coverage.lines),
    pkg.coverage.branches === null ? 'n/a' : pct(pkg.coverage.branches),
    pkg.coverage.functions === null ? 'n/a' : pct(pkg.coverage.functions),
    count(pkg.coverage.lowCoverageLargeFileCount),
  ]);
  lines.push('');
  lines.push(table(rows, ['包', '状态', '行', '分支', '函数', '低覆盖大文件']));
  const gaps = [];
  for (const pkg of summary.packages) {
    for (const file of pkg.coverage.lowCoverageLargeFiles ?? []) {
      gaps.push({ packageId: pkg.id, ...file });
    }
  }
  if (gaps.length > 0) {
    lines.push('');
    lines.push('### 低覆盖大文件（行数 ≥ 150 且行覆盖率 < 50%）');
    lines.push('');
    lines.push(
      table(
        gaps.slice(0, 20).map((file, index) => [
          String(index + 1),
          `\`${safe(file.path)}\``,
          `\`${safe(file.packageId)}\``,
          count(file.linesTotal ?? file.lines?.total),
          pct(file.linesPct ?? file.lines?.pct, 1),
        ]),
        ['#', '文件', '包', '总行数', '行覆盖率'],
      ),
    );
  }
  return lines.join('\n');
}

/**
 * @param {any} summary
 */
function supplyChainSection(summary) {
  const { depsHealth } = summary.collectors;
  if (depsHealth.status !== 'ok') {
    const reason = safe(depsHealth.reason, '离线模式或镜像源不提供 audit 接口').replace(/[.。]$/, '');
    return `⚠️ 供应链审计已跳过：${reason}。\n\n建议在联网环境执行 \`pnpm audit\` 或接入 SCA 平台补全该维度。`;
  }
  const lines = [];
  lines.push(
    `- 漏洞总数 **${count(depsHealth.total)}**：critical ${count(depsHealth.critical)} · high ${count(depsHealth.high)} · moderate ${count(depsHealth.moderate)} · low ${count(depsHealth.low)} · info ${count(depsHealth.info)}。`,
  );
  const advisories = (depsHealth.advisories ?? []).filter(
    (advisory) => advisory.severity === 'critical' || advisory.severity === 'high',
  );
  if (advisories.length > 0) {
    lines.push('');
    lines.push('### Critical / High 漏洞');
    lines.push('');
    lines.push(
      table(
        advisories.slice(0, 15).map((advisory, index) => [
          String(index + 1),
          `\`${safe(advisory.name ?? advisory.module_name)}\``,
          safe(advisory.severity),
          safe(advisory.title ?? advisory.via?.[0]?.title),
          safe(advisory.range ?? advisory.vulnerable_versions),
        ]),
        ['#', '依赖', '严重度', '摘要', '影响范围'],
      ),
    );
  } else {
    lines.push('✅ 未发现 critical / high 漏洞。');
  }
  return lines.join('\n');
}

/**
 * @param {any} summary
 */
function roadmapSection(summary) {
  /** @type {{ key: string, title: string }[]} */
  const groups = [
    { key: 'P0', title: 'P0 — 立即处理（架构 / 稳定性 / 安全）' },
    { key: 'P1', title: 'P1 — 本迭代内处理（体量 / 覆盖率 / 死代码）' },
    { key: 'P2', title: 'P2 — 持续改善（重复 / 导出 / 坏味道）' },
  ];
  const lines = [];
  for (const group of groups) {
    const items = summary.roadmap?.[group.key] ?? [];
    lines.push(`### ${group.title}`);
    lines.push('');
    if (items.length === 0) {
      lines.push('✅ 无待办事项。');
      lines.push('');
      continue;
    }
    for (const item of items) {
      const scope = item.scope ? ` · 范围 \`${safe(item.scope)}\`` : '';
      lines.push(`- **${safe(item.title)}**${scope}`);
      lines.push(`  - 证据：${safe(item.evidence)}`);
      lines.push(`  - 动作：${safe(item.action)}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

/**
 * @param {any} summary
 */
function compareSection(summary) {
  const compare = summary.compare;
  if (!compare) return null;
  const { delta, baseline, packages } = compare;
  const lines = [];
  lines.push(
    `对比基线 \`${safe(baseline.path)}\`（${safe(baseline.generatedAt, '未知时间')}）：` +
      `SLOC 加权 **${delta.slocWeighted >= 0 ? '+' : ''}${num(delta.slocWeighted)}** 分（${safe(delta.direction)}），` +
      `算术平均 ${delta.arithmeticMean >= 0 ? '+' : ''}${num(delta.arithmeticMean)} 分。`,
  );
  lines.push('');
  lines.push(
    table(
      packages.map((pkg) => [
        `\`${safe(pkg.id)}\``,
        num(pkg.previous),
        num(pkg.current),
        `${pkg.delta >= 0 ? '+' : ''}${num(pkg.delta)}`,
        gradeCell(pkg.grade),
      ]),
      ['包', '基线', '当前', '变化', '当前等级'],
    ),
  );
  return lines.join('\n');
}

function reproduceSection(summary) {
  const mode = summary.mode;
  return [
    '```bash',
    '# 完整评估（重跑 5 个包的 V8 覆盖率）',
    'pnpm audit:maintainability',
    '',
    '# 快速 / 离线评估（复用缓存覆盖率，跳过 pnpm audit）',
    'pnpm audit:maintainability:fast --skip-network',
    '',
    '# 与历史基线对比',
    'pnpm audit:maintainability:fast --skip-network --compare docs/reports/maintainability-baseline.json',
    '',
    '# 单元测试（评分引擎）',
    'node --test tools/maintainability/scoring.test.mjs',
    '```',
    '',
    'SonarQube：',
    '',
    '```bash',
    'pnpm audit:sonar:up        # 启动本地 SonarQube',
    'pnpm audit:sonar:scan      # 校验 token / 健康检查 / 复用 ESLint + LCOV 报告后启动扫描',
    'pnpm audit:sonar:down      # 停止',
    '```',
    '',
    `> 本次运行模式：${mode.skipCoverage ? '--skip-coverage' : '完整覆盖率'}${mode.skipNetwork ? ' · --skip-network' : ''}；原始工具输出保存在 \`reports/maintainability/raw/\`。`,
  ].join('\n');
}

/**
 * Full Markdown report.
 *
 * @param {any} summary
 * @param {{ variant?: 'report' | 'baseline' }} [options]
 */
export function renderMarkdownReport(summary, options = {}) {
  const variant = options.variant ?? 'report';
  const title = variant === 'baseline' ? '# DITAEditor 可维护性基线报告' : '# DITAEditor 可维护性评估报告';
  const meta =
    variant === 'baseline'
      ? [
          `> 状态：**基线已建立** · 评估时间 ${text(summary.metadata.evaluatedAt ?? summary.generatedAt)} · ${modeLine(summary)} · Node ${text(summary.metadata.nodeVersion)} · 耗时 ${(Number(summary.durationMs) / 1000).toFixed(1)}s`,
          '>',
          '> 本文件由 `pnpm audit:maintainability --write-baseline docs/reports` 自动生成，是后续增量对比与 CI 门禁的比较基准，请勿手工编辑。',
          '> 机器可读快照：[`maintainability-baseline.json`](./maintainability-baseline.json)（`--compare` 的输入） · 交互式离线仪表盘：`reports/maintainability/index.html`（由同一次评估生成，不随仓库提交）。',
        ]
      : [
          `> 评估时间：${text(summary.metadata.evaluatedAt ?? summary.generatedAt)} · ${modeLine(summary)} · Node ${text(summary.metadata.nodeVersion)} · 耗时 ${(Number(summary.durationMs) / 1000).toFixed(1)}s`,
        ];
  const body = fullReportBody(summary);
  return [title, '', ...meta, '', ...body].join('\n');
}

/**
 * Shared 12-section diagnostic body used by both the run report and the
 * committed baseline document.
 *
 * @param {any} summary
 */
function fullReportBody(summary) {
  const compare = compareSection(summary);
  const sections = [
    '## 1. 执行摘要',
    '',
    executiveSummary(summary),
    '',
    '## 2. 总体六维仪表盘',
    '',
    `总体得分 **${num(summary.aggregate.slocWeighted.score)} / 100**（${gradeCell(summary.aggregate.slocWeighted.grade)}，SLOC 加权）；` +
      `算术平均 ${num(summary.aggregate.arithmeticMean.score)}（${gradeCell(summary.aggregate.arithmeticMean.grade)}）；` +
      `仓库直接计算 ${num(summary.repo.score)}（${gradeCell(summary.repo.grade)}）。`,
    '',
    dimensionDashboard(summary),
    '',
    '## 3. 包 × 维度矩阵',
    '',
    packageMatrix(summary),
    '',
    '## 4. 架构不变量合规性',
    '',
    architectureSection(summary),
    '',
    '## 5. 循环依赖',
    '',
    circularSection(summary),
    '',
    '## 6. 演化热点与巨型文件',
    '',
    hotspotSection(summary),
    '',
    '## 7. 代码克隆',
    '',
    cloneSection(summary),
    '',
    '## 8. 死代码与依赖卫生（knip）',
    '',
    knipSection(summary),
    '',
    '## 9. 测试覆盖率',
    '',
    coverageSection(summary),
    '',
    '## 10. 供应链安全',
    '',
    supplyChainSection(summary),
    '',
    '## 11. 整改路线图',
    '',
    roadmapSection(summary),
    '',
  ];

  if (compare) {
    sections.push('## 12. 基线对比', '', compare, '');
  }

  sections.push(
    `## ${compare ? '13' : '12'}. 复现与工具链`,
    '',
    reproduceSection(summary),
    '',
    '---',
    '',
    `_本报告由 \`tools/maintainability/run-evaluation.mjs\` 自动生成，评分模型见 \`docs/plans/maintainability-evaluation-plan.md\` §3.2（ISO/IEC 25010 × SIG）。_`,
    '',
  );

  return sections;
}

/**
 * Self-contained baseline document for docs/reports/: the full 12-section
 * diagnostic report with a baseline header, because reports/maintainability/
 * is gitignored and readers only see this committed Markdown.
 *
 * @param {any} summary
 */
export function renderBaselineMarkdown(summary) {
  return renderMarkdownReport(summary, { variant: 'baseline' });
}
