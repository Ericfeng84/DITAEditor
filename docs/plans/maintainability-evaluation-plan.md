# DITAEditor 基于开源软件的项目可维护性评价体系实施计划

> 状态：**✅ 已实施（基线报告已产出）**
> 执行结果：[`../reports/maintainability-baseline.md`](../reports/maintainability-baseline.md) · 机器可读基线 [`../reports/maintainability-baseline.json`](../reports/maintainability-baseline.json)
> 适用范围：全部 5 个产品包（`@dita/core`、`@dita/api`、`@dita/web`、`@dita/desktop`、`@dita/site`），采用「轻量开源 CLI 工具链 + 可选 Docker SonarQube CE」混合模式与 Advisory（仅报告/基线留存）策略。

---

## 1. 目标与背景

DITAEditor 当前已演进至 **v1.14.0（Phase 0–22）**，5 个核心产品包累计 **454 个源码文件、约 163,163 行代码（LOC）、136 个单元测试文件**：

| Workspace 包 | 职责定位 | 源码文件数 | 源码行数 (LOC) | 测试文件数 |
| :--- | :--- | :---: | :---: | :---: |
| `packages/dita-core` | 同构 DITA 1.3 XML / ProseMirror / CALS / AI / 翻译内核 | 48 | 17,893 | 24 |
| `apps/api` | Fastify REST/SSE API、Git Worktree、SQLite 草稿层、DITA-OT 发布与导入 Agent | 90 | 47,386 | 39 |
| `apps/web` | React 19 双模编辑器、工作台、发布与双语审校界面 | 270 | 90,671 | 65 |
| `apps/desktop` | Electron 35 桌面端壳层与首次启动组件引导 | 13 | 3,653 | 4 |
| `apps/site` | Astro 5 官网、浏览器 DITA 沙箱与双语文档站 | 33 | 3,560 | 4 |
| **合计** | **全部 5 个产品包** | **454** | **163,163** | **136** |

当前仓库具备严格的 TypeScript 类型检查（`tsc --noEmit`）与 Vitest 单元测试，但尚未建立系统化的**可维护性度量与架构治理工具链**（局部已出现超过 2,000 行的巨型组件与 1,500+ 行的核心服务文件）。

本方案基于成熟的**开源软件生态**与国际标准 **ISO/IEC 25010:2023（Maintainability）× SIG 可维护性模型 × CodeScene 演化热点方法论**，构建**混合模式（轻量 CLI 工具链 + 可选 Docker SonarQube CE）**的可维护性评价体系，并对当前仓库执行一次基线评价，产出分包 + 总评诊断报告与优先级整改清单。

---

## 2. 核心设计决策与约束

1. **Advisory（仅报告）模式**：评价命令（`pnpm audit:maintainability`）默认以退出码 `0` 结束（仅当工具本身执行异常时非零），**不影响现有 `pnpm build` / `pnpm typecheck` / `pnpm test` 流程**，也不阻塞开发与合并，后续可按需演进为棘轮（Ratchet）门禁。
2. **零侵入生产构建**：所有 CLI 分析工具安装在根 `package.json` 的 `devDependencies`，仅 `@vitest/coverage-v8` 添加至 5 个包的 `devDependencies`（保证 pnpm 严格隔离下可解析）；`.dockerignore` 排除 `tools/maintainability/`、`reports/`、`docker-compose.sonarqube.yml` 与 `sonar-project.properties`，**不增加生产 Docker 镜像体积与桌面端打包体积**。
3. **基线产物留存策略**：日常临时运行产物输出至 `reports/maintainability/`（加入 `.gitignore`）；正式基线报告提交至 `docs/reports/maintainability-baseline.md` 与 `docs/reports/maintainability-baseline.json`（便于后续对比演进趋势）。
4. **SonarQube CE 完全可选**：采用独立编排文件 `docker-compose.sonarqube.yml`（端口 `127.0.0.1:9000`），与生产 `docker-compose.yml`（端口 `3001`/`5001`）零冲突；与 CLI 共享同一套 `@vitest/coverage-v8` 产出的 `lcov.info` 与 ESLint JSON 报告。

---

## 3. 混合模式开源工具链架构与评价模型

### 3.1 总体架构

```mermaid
flowchart TD
    REPO["DITAEditor Monorepo<br/>5 Product Packages (~163k LOC)"]

    subgraph CLI["轻量开源 CLI 工具链 (pnpm audit:maintainability)"]
        T1["ESLint 9 + typescript-eslint<br/>+ eslint-plugin-sonarjs<br/>(认知/圈复杂度 · 函数/文件体量 · Smells)"]
        T2["dependency-cruiser<br/>(循环依赖 · 架构不变量 · 耦合度/不稳定性)"]
        T3["jscpd<br/>(Token 级代码重复率 · 跨包克隆)"]
        T4["knip<br/>(未使用文件/导出/依赖)"]
        T5["@vitest/coverage-v8<br/>(行/分支/函数覆盖率 · LCOV)"]
        T6["Git History + pnpm audit<br/>(变更频次×复杂度热点 · 依赖漏洞)"]
    end

    subgraph AGG["统一聚合与评分引擎 (tools/maintainability/)"]
        SCORE["ISO/IEC 25010 × SIG 加权评分器<br/>(0-100 分 · A-E 等级 · 分包 + SLOC 加权总评)"]
        MD["Markdown 诊断报告<br/>(基线对比 + 整改优先级清单)"]
        HTML["单文件离线 HTML 看板<br/>(雷达图/热力图/热点表)"]
        JSON["结构化基线快照 JSON"]
    end

    subgraph SONAR["可选深度审计平台 (docker-compose.sonarqube.yml)"]
        SQ["SonarQube Community Edition<br/>(PostgreSQL 16 + Web UI :9000)"]
        SC["SonarScanner CLI<br/>(SQALE 技术债 · 趋势追踪)"]
    end

    REPO --> T1 & T2 & T3 & T4 & T5 & T6
    T1 & T2 & T3 & T4 & T5 & T6 --> SCORE
    SCORE --> MD & HTML & JSON

    T5 -. "共享 coverage/lcov.info" .-> SC
    T1 -. "共享 eslint-report.json" .-> SC
    REPO -. "可选: pnpm audit:sonar:scan" .-> SC
    SC --> SQ
```

### 3.2 ISO/IEC 25010 六维加权评分模型

每个产品包独立计算 6 个子维度分值（0–100），再按权重汇总为包得分；仓库总评按各包有效代码行数（SLOC）加权计算（同时展示算术均值，避免大包掩盖小包问题）。

| 维度 (ISO/IEC 25010 映射) | 权重 | 开源软件 | 核心指标与扣分函数 | A 级参考基准 (≥85) |
| :--- | :---: | :--- | :--- | :--- |
| **1. 易分析性与复杂度**<br/>(Analyzability) | **25%** | ESLint 9 + `typescript-eslint` + `eslint-plugin-sonarjs` | • 认知复杂度超标（`>15`）密度<br/>• 圈复杂度超标（`>12`）与函数过长（`>60` 行）密度<br/>• 巨型文件占比（`>500` 行）<br/>• SonarJS Code Smell 密度（/kLOC） | 复杂度告警 < 5/kLOC，巨型文件占比 < 5% |
| **2. 模块化与架构合规**<br/>(Modularity) | **20%** | `dependency-cruiser` (`--metrics`) | • 循环依赖（`no-circular`）条数<br/>• `AGENTS.md` 架构不变量违规条数（高权重扣分）<br/>• 高耦合不稳定模块占比（Fan-out ≥ 15 且 Instability ≥ 0.8）<br/>• 孤立模块占比 | 0 循环依赖，0 架构不变量违规 |
| **3. 可复用性与重复率**<br/>(Reusability) | **15%** | `jscpd` (`minLines: 10, minTokens: 70`) | • 代码重复行占比（Duplication %，采用 SIG 分段曲线：≤3% 满分，5% 80 分，10% 55 分，≥20% ≤20 分） | 重复率 ≤ 3% |
| **4. 代码洁净与冗余度**<br/>(Modifiability / Hygiene) | **10%** | `knip` | • 未使用文件占比<br/>• 未使用导出（exports/types）密度<br/>• 未使用依赖 & 未声明依赖数 | 0 未使用文件，0 依赖声明漂移 |
| **5. 可测试性与覆盖率**<br/>(Testability) | **20%** | `@vitest/coverage-v8` | • 综合覆盖率 = `0.5 × Lines + 0.35 × Branches + 0.15 × Functions`（0–100 直接映射，80%+ 达 A 级） | 行覆盖率 ≥ 80%，分支 ≥ 70% |
| **6. 演化热点与供应链健康**<br/>(Evolvability) | **10%** | `git log --numstat` + `pnpm audit --json` | • 高频变更（Top 20% Churn）∩ 高复杂度（Top 20% 告警/LOC）文件占比（Hotspot Risk）<br/>• 高危/严重依赖漏洞数（High/Critical CVE，离线时自动降级跳过并标注） | 热点占比 < 5%，0 High/Critical CVE |

**等级映射（对齐 SIG / SonarQube A–E 五级标准）**：
- **A（85–100）**：优秀 — 结构清晰、低技术债、演进成本低
- **B（70–84）**：良好 — 整体健康，存在局部可控热点
- **C（55–69）**：中等 — 存在明显结构性技术债，建议排期专项重构
- **D（40–54）**：偏弱 — 修改风险与理解成本偏高，核心热点需优先治理
- **E（< 40）**：严重 — 存在系统性可维护性风险

---

## 4. 详细实施拆解

### 4.1 根配置、忽略清单与 5 包测试覆盖率接入

确保 Vitest 覆盖率（`json-summary` + `lcov`）可按包一键产出，同时保持默认 `pnpm test` 零额外开销，以及生产 Docker / Desktop 构建零污染。

- **[MODIFY] `package.json`**：
  在根 `devDependencies` 添加开源评价工具链，并注册快捷脚本：
  ```json
  {
    "scripts": {
      "test:coverage": "turbo run test:coverage",
      "audit:maintainability": "node tools/maintainability/run-evaluation.mjs",
      "audit:maintainability:fast": "node tools/maintainability/run-evaluation.mjs --skip-coverage",
      "audit:deps": "depcruise --config .dependency-cruiser.mjs packages/dita-core/src apps/api/src apps/web/src apps/desktop/src apps/site/src",
      "audit:clones": "jscpd --config .jscpd.json",
      "audit:deadcode": "knip --config knip.json",
      "audit:sonar:up": "docker compose -f docker-compose.sonarqube.yml up -d",
      "audit:sonar:scan": "node tools/maintainability/run-sonar-scan.mjs",
      "audit:sonar:down": "docker compose -f docker-compose.sonarqube.yml down"
    },
    "devDependencies": {
      "dependency-cruiser": "^16.10.0",
      "eslint": "^9.22.0",
      "eslint-plugin-sonarjs": "^3.0.2",
      "jscpd": "^4.0.5",
      "knip": "^5.46.0",
      "typescript-eslint": "^8.26.0"
    }
  }
  ```
- **[MODIFY] `turbo.json`**：新增 `test:coverage` 任务（依赖 `^build`，缓存 `coverage/**` 输出）。
- **[MODIFY] `.gitignore` & `.dockerignore`**：
  - `.gitignore` 新增：`reports/`、`.scannerwork/`。
  - `.dockerignore` 新增：`reports`、`tools/maintainability`、`docker-compose.sonarqube.yml`、`sonar-project.properties`、`.scannerwork`。
- **[MODIFY] 5 个产品包的 `package.json` 与 Vitest 配置**：
  - 在 `packages/dita-core/package.json`、`apps/api/package.json`、`apps/web/package.json`、`apps/desktop/package.json`、`apps/site/package.json` 中新增 `"@vitest/coverage-v8": "^3.1.0"`（与 `vitest@^3.1.0` 对齐）与 `"test:coverage": "vitest run --coverage --passWithNoTests"`。
  - 在 `packages/dita-core/vitest.config.ts`、`apps/api/vitest.config.ts`、`apps/web/vite.config.ts`（保留 `browserStreamStubPlugin()` 不变）、`apps/site/vitest.config.ts` 中新增 `test.coverage` 配置（仅 `--coverage` 时激活）。
- **[NEW] `apps/desktop/vitest.config.ts`**：为 `@dita/desktop` 补充显式 Vitest 与 V8 覆盖率配置（`text-summary`、`json-summary`、`lcov`）。

### 4.2 开源静态分析与架构规则配置

将 DITAEditor 在 `AGENTS.md` 中沉淀的非妥协工程不变量编码为可执行、可度量的开源规则：

- **[NEW] `eslint.config.mjs`**：
  采用 ESLint 9 Flat Config，覆盖 5 包 `src/**/*.{ts,tsx}`，Advisory 级别统一为 `warn`：
  - `sonarjs/cognitive-complexity`: `['warn', 15]`
  - `complexity`: `['warn', 12]`
  - `max-lines`: `['warn', { max: 500, skipBlankLines: true, skipComments: true }]`
  - `max-lines-per-function`: `['warn', { max: 60, skipBlankLines: true, skipComments: true }]`
  - `max-depth`: `['warn', 4]`、`max-params`: `['warn', 5]`
  - `@typescript-eslint/no-explicit-any`: `'warn'`
  - 精选 `sonarjs` 可维护性 Code Smells（如 `no-identical-functions`、`no-collapsible-if`、`no-duplicated-branches`、`no-redundant-boolean`、`no-nested-conditional`、`no-ignored-return` 等）。
- **[NEW] `.dependency-cruiser.mjs`**：
  开启 `tsPreCompilationDeps: true` 与 `--metrics` 耦合度统计，配置规则：
  - 通用模块化：`no-circular`、`no-orphans`（豁免入口文件与 Astro 页面/内容集合）、`not-to-deprecated`、`no-duplicate-dep-types`。
  - DITAEditor 架构不变量（源自 `AGENTS.md` §4）：
    - `dita-core-no-node-builtins`：`packages/dita-core/src` 禁止导入 `node:*`（§4.5）。
    - `dita-core-no-app-imports`：`packages/dita-core/src` 禁止反向依赖 `apps/*`。
    - `site-strict-isolation`：`apps/site/src` 禁止导入 `apps/web`、`apps/api`、`apps/desktop` 源码（§4.6）。
    - `web-no-api-or-langchain`：`apps/web/src` 禁止导入 `apps/api` 源码或 `@langchain/*`（§4.7）。
    - `no-direct-cross-app-src`：禁止 `apps/*` 绕过 workspace 包导出直接相对路径跨包导入 `src/`。
- **[NEW] `.jscpd.json`**：
  Token 级克隆检测（`minLines: 10`, `minTokens: 70`），覆盖 5 包源码，排除 `dist/`、`coverage/`、`*.test.*`、`i18n/messages/**` 与 `data/presets/**`（避免字典与 XML 示例样例导致虚高，报告中明示排除范围）。
- **[NEW] `knip.json`**：
  按 pnpm Monorepo 5 包声明入口（含 `apps/web/src/main.tsx`、`apps/api/src/index.ts`、`apps/desktop/src/{main,preload}.ts`、`apps/site/src/pages/**/*.astro`、`apps/site/src/content/config.ts`），启用 Vite / Vitest / Astro / TypeScript 插件。

### 4.3 统一指标聚合、评分引擎与双格式报告生成器

全部存放于 `tools/maintainability/`，纯 Node.js ESM（无需额外编译）：

- **[NEW] `tools/maintainability/packages.mjs`**：定义 5 包元数据及路径归属映射函数。
- **[NEW] `tools/maintainability/collectors/`**（7 个采集器）：
  1. `sloc-collector.mjs`：统计各包文件数、总行数、SLOC、注释率与巨型文件清单（`>500` / `>1000` 行）。
  2. `eslint-collector.mjs`：运行 `eslint --format json`，汇总复杂度/体量/Smells/`any` 并留存原始报告供 SonarQube 复用。
  3. `depcruise-collector.mjs`：运行 `depcruise --output-type json --metrics`，解析循环依赖、架构违规、孤立模块与 Fan-in/Fan-out/Instability。
  4. `jscpd-collector.mjs`：运行 `jscpd`，解析包内与跨包克隆率及 Top 重复块。
  5. `knip-collector.mjs`：运行 `knip --reporter json`，按包汇总未使用文件/导出/依赖。
  6. `coverage-collector.mjs`：运行 `test:coverage`（支持 `--skip-coverage` 读取缓存或跳过），采集 5 包覆盖率并校验 `lcov.info`。
  7. `git-hotspots-collector.mjs` & `deps-health-collector.mjs`：解析 `git log --numstat`（全量 + 近 90 天）计算 Churn、Bus Factor、逻辑耦合及 `Churn × Complexity` Hotspot 风险分；运行 `pnpm audit --json`（支持 `--skip-network` 优雅降级）。
- **[NEW] `tools/maintainability/scoring.mjs`**：纯函数实现 ISO/IEC 25010 六维评分公式、A–E 等级映射、包级 & SLOC 加权总评、以及 P0/P1/P2 重构优先级排序。
- **[NEW] `tools/maintainability/scoring.test.mjs`**：针对评分边界条件、分段插值、权重重归一化与 SLOC 加权的单元测试（`node --test`）。
- **[NEW] `tools/maintainability/report-markdown.mjs` & `report-html.mjs`**：
  - Markdown 报告：执行摘要、总评仪表盘、5 包六维矩阵、架构不变量合规表、Top 15 演化热点、循环依赖、Top 重复块、死代码与覆盖率短板、P0/P1/P2 整改路线图。
  - 单文件离线 HTML 看板：内联 SVG 雷达图/柱状图与 Churn×Complexity 散点图，零外链 CDN，支持 `file://` 直接打开交互筛选。
- **[NEW] `tools/maintainability/run-evaluation.mjs`**：主控 CLI，输出至 `reports/maintainability/{summary.json,report.md,index.html,raw/*.json}`，支持 `--skip-coverage`、`--skip-network`、`--write-baseline docs/reports`。

### 4.4 可选 Dockerized SonarQube CE 深度审计栈

- **[NEW] `docker-compose.sonarqube.yml`**：
  独立编排 `postgres:16-alpine` + `sonarqube:community`（映射 `127.0.0.1:9000:9000`，持久化 volumes），不修改生产 `docker-compose.yml`。
- **[NEW] `sonar-project.properties`**：
  配置 5 包 `sonar.sources` / `sonar.tests` / `tsconfigPaths`，直接接入 Vitest 产出的 `lcov.info` 与 ESLint JSON 报告。
- **[NEW] `tools/maintainability/run-sonar-scan.mjs`**：
  通过官方 `sonarsource/sonar-scanner-cli` 容器执行扫描（校验 `SONAR_TOKEN` 与服务连通性），宿主机免装 Java/SonarScanner。

### 4.5 首份基线诊断报告产出

工具链落地后，在当前仓库实际执行一次全量评价，生成并提交：
- **[NEW] `docs/reports/maintainability-baseline.md`**：DITAEditor 可维护性基线评价报告与 P0/P1/P2 整改清单。
- **[NEW] `docs/reports/maintainability-baseline.json`**：机器可读基线快照。
- **[MODIFY] `docs/README.md`**：在文档导航中补充基线报告入口链接。

---

## 5. 验证计划

### 5.1 自动化验证
1. **评分引擎单元测试**：
   ```bash
   node --test tools/maintainability/scoring.test.mjs
   ```
2. **单项开源工具冒烟验证**：
   ```bash
   pnpm audit:deps
   pnpm audit:clones
   pnpm audit:deadcode
   ```
3. **完整可维护性基线评价执行（含 5 包真实覆盖率）**：
   ```bash
   pnpm audit:maintainability --write-baseline docs/reports
   ```
   核验 `reports/maintainability/{summary.json,report.md,index.html}` 与 `docs/reports/maintainability-baseline.{md,json}` 全部完整生成且无 `NaN` 或解析异常。
4. **Docker SonarQube 编排语法校验**：
   ```bash
   docker compose -f docker-compose.sonarqube.yml config --quiet
   ```
5. **仓库全量回归验证（`AGENTS.md` §3 要求）**：
   ```bash
   pnpm -r build && pnpm -r typecheck && pnpm -r test
   ```
6. **知识图谱同步**：
   ```bash
   graphify update .
   ```

### 5.2 人工核验
1. 审阅 `docs/reports/maintainability-baseline.md`，核对 5 包 SLOC、测试覆盖率、Top 热点文件（如 `apps/web/src/App.tsx` 等已知大文件是否准确命中）、循环依赖与架构不变量检查结果。
2. 浏览器离线打开 `reports/maintainability/index.html`，核验图表渲染与分包筛选交互。
3. （可选）执行 `pnpm audit:sonar:up` 启动本地 SonarQube CE，配置 Token 后执行 `SONAR_TOKEN=... pnpm audit:sonar:scan` 验证 Web 端 SQALE 技术债看板。
