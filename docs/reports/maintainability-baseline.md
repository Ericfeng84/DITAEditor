# DITAEditor 可维护性基线报告

> 状态：**基线已建立** · 评估时间 2026-12-02T07:58:26.787Z · 完整（重跑测试覆盖率） · 联网（含供应链审计） · 分支 `main` · 提交 `24c99725` · 工作区有未提交改动 · Node v24.16.0 · 耗时 177.6s
>
> 本文件由 `pnpm audit:maintainability --write-baseline docs/reports` 自动生成，是后续增量对比与 CI 门禁的比较基准，请勿手工编辑。
> 机器可读快照：[`maintainability-baseline.json`](./maintainability-baseline.json)（`--compare` 的输入） · 交互式离线仪表盘：`reports/maintainability/index.html`（由同一次评估生成，不随仓库提交）。

## 1. 执行摘要

本次评估覆盖 **5** 个产品包、**453** 个源文件、**140866** 行有效代码（SLOC），共分析 435 个文件的 ESLint 结果、492 个依赖模块。

- **总体分数（SLOC 加权）**：**84.00 / 100**，等级 **🔵 B**；**算术平均** 86.11（🟢 A）。
- **架构与依赖**：架构不变量违规 **0** 项，循环依赖 **9** 组，孤儿模块 0 个。
- **复杂度与体量**：ESLint 警告 1584 条（复杂度 684 / 认知复杂度 273），>500 SLOC 巨型文件 86 个（>1000 SLOC 19 个）。
- **测试覆盖**：行 75.66%、分支 75.68%、函数 72.59%。
- **重复与死代码**：代码重复率 **0.86%**（62 处克隆），未使用文件 1 个、未使用导出 182 个。
- **演化与供应链**：演化热点 21/453 个文件（4.64%）；供应链审计已跳过（ERR_PNPM_AUDIT_ENDPOINT_NOT_EXISTS: The audit endpoint (at https://registry.npmmirror.com/-/npm/v1/security/advisories/bulk) doesn't exist.）。

整改路线图共 **26** 项：**P0 5**、P1 16、P2 5。评估为 Advisory 模式，分数不阻塞 CI，但 P0 事项应优先排期。

## 2. 总体六维仪表盘

总体得分 **84.00 / 100**（🔵 B，SLOC 加权）；算术平均 86.11（🟢 A）；仓库直接计算 79.43（🔵 B）。

| 维度 | ISO/IEC 25010 特性 | 权重 | 得分 | 等级 |
| --- | --- | --- | --- | --- |
| 易分析性与复杂度 | Analyzability | 25% | **83.02** | 🔵 B |
| 模块化与架构合规 | Modularity | 20% | **62.50** | 🟡 C |
| 可复用性与重复率 | Reusability | 15% | **100.00** | 🟢 A |
| 代码洁净与冗余度 | Modifiability | 10% | **61.37** | 🟡 C |
| 可测试性与覆盖率 | Testability | 20% | **75.21** | 🔵 B |
| 演化热点与供应链健康 | Evolvability | 10% | **100.00** | 🟢 A |
| **综合** | — | 100% | **79.43** | 🔵 B |

## 3. 包 × 维度矩阵

| 包 | SLOC | 易分析性与复杂度 | 模块化与架构合规 | 可复用性与重复率 | 代码洁净与冗余度 | 可测试性与覆盖率 | 演化热点与供应链健康 | 综合分 | 等级 | 行覆盖率 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `@dita/core` | 14683 | 71.4 | 93.0 | 100.0 | 100.0 | 85.0 | 100.0 | **88.45** | 🟢 A | 88.6% |
| `@dita/api` | 40527 | 70.2 | 60.5 | 100.0 | 80.2 | 81.3 | 100.0 | **78.91** | 🔵 B | 85.6% |
| `@dita/web` | 79531 | 86.4 | 81.0 | 100.0 | 84.5 | 70.9 | 100.0 | **85.41** | 🟢 A | 69.4% |
| `@dita/desktop` | 2883 | 95.7 | 100.0 | 100.0 | 78.0 | 69.2 | 100.0 | **90.56** | 🟢 A | 58.1% |
| `@dita/site` | 3242 | 100.0 | 100.0 | 100.0 | 57.5 | 61.9 | 91.2 | **87.24** | 🟢 A | 55.5% |

## 4. 架构不变量合规性

- 模块总数：**492**，依赖边 **2571** 条，平均 fan-out 3.62，平均不稳定性 0.53。
- 架构不变量违规：**0**；循环依赖：**9**；孤儿模块：0（0.00%）；已弃用依赖：0；重复依赖类型：0。
- 高耦合且不稳定模块（fanOut ≥ 15 且 instability ≥ 0.8）：**16**（3.25%）。

### 架构不变量合规矩阵

| 规则 | 约束 | 违规数 | 结论 |
| --- | --- | --- | --- |
| `dita-core-no-node-builtins` | `@dita/core` 不引入 Node 内置模块（同构要求） | 0 | ✅ 通过 |
| `dita-core-no-app-imports` | `@dita/core` 不依赖应用层代码 | 0 | ✅ 通过 |
| `site-strict-isolation` | `@dita/site` 仅依赖 `@dita/core` | 0 | ✅ 通过 |
| `web-no-api-or-langchain` | `@dita/web` 不依赖 API 或 LangChain | 0 | ✅ 通过 |
| `no-direct-cross-app-src` | 应用之间不直接引用其他包 `src` | 0 | ✅ 通过 |

✅ 未发现架构不变量违规。

## 5. 循环依赖

| # | 起点 | 终点 | 循环路径 |
| --- | --- | --- | --- |
| 1 | `packages/dita-core/src/model/dita-attr-docs.ts` | `packages/dita-core/src/model/dita-rules.ts` | `packages/dita-core/src/model/dita-rules.ts` → `packages/dita-core/src/model/dita-attr-docs.ts` |
| 2 | `apps/api/src/modules/ingest/agent/dita-ot-repair-agent.ts` | `apps/api/src/modules/ingest/agent/validator-repair-agent.ts` | `apps/api/src/modules/ingest/agent/validator-repair-agent.ts` → `apps/api/src/modules/ingest/agent/dita-ot-repair-agent.ts` |
| 3 | `apps/api/src/modules/translation/ai-reviewer.ts` | `apps/api/src/modules/translation/ai-translator.ts` | `apps/api/src/modules/translation/ai-translator.ts` → `apps/api/src/modules/translation/ai-reviewer.ts` |
| 4 | `apps/api/src/modules/translation/link-service.ts` | `apps/api/src/modules/translation/sync-service.ts` | `apps/api/src/modules/translation/sync-service.ts` → `apps/api/src/modules/translation/link-service.ts` |
| 5 | `apps/api/src/modules/translation/preview-service.ts` | `apps/api/src/modules/translation/link-service.ts` | `apps/api/src/modules/translation/link-service.ts` → `apps/api/src/modules/translation/sync-service.ts` → `apps/api/src/modules/translation/preview-service.ts` |
| 6 | `apps/api/src/modules/translation/preview-service.ts` | `apps/api/src/modules/translation/sync-service.ts` | `apps/api/src/modules/translation/sync-service.ts` → `apps/api/src/modules/translation/preview-service.ts` |
| 7 | `apps/web/src/store/editor-store/index.ts` | `apps/web/src/store/editor-store/slices/files.ts` | `apps/web/src/store/editor-store/slices/files.ts` → `apps/web/src/store/git-store.ts` → `apps/web/src/store/editor-store/index.ts` |
| 8 | `apps/web/src/store/editor-store/index.ts` | `apps/web/src/store/editor-store/slices/map-tree.ts` | `apps/web/src/store/editor-store/slices/map-tree.ts` → `apps/web/src/store/git-store.ts` → `apps/web/src/store/editor-store/index.ts` |
| 9 | `apps/web/src/store/editor-store/index.ts` | `apps/web/src/store/editor-store/slices/tabs.ts` | `apps/web/src/store/editor-store/slices/tabs.ts` → `apps/web/src/store/git-store.ts` → `apps/web/src/store/editor-store/index.ts` |

## 6. 演化热点与巨型文件

统计窗口：最近 90 天（共 91 次提交），覆盖 453 个现行源文件；演化热点 **21** 个（4.64%）。

### Top 15 演化热点（Churn × Complexity × Size）

| # | 文件 | 包 | 提交数 | 90 天提交 | 变更行数 | 作者数 | ESLint 警告 | SLOC | 行覆盖率 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `apps/web/src/App.tsx` | `web` | 39 | 39 | 5296 | 1 | 15 | 2621 | 3.26% |
| 2 | `apps/web/src/translation/TranslationFilesTab.tsx` | `web` | 9 | 9 | 5247 | 1 | 27 | 2104 | 85.68% |
| 3 | `apps/api/src/modules/translation/review-apply-service.ts` | `api` | 6 | 6 | 1839 | 1 | 22 | 1456 | 91.14% |
| 4 | `apps/api/src/modules/translation/ai-translator.ts` | `api` | 2 | 2 | 1833 | 1 | 25 | 1505 | 86.37% |
| 5 | `apps/api/src/modules/files/workspace-fs.ts` | `api` | 12 | 12 | 1542 | 1 | 16 | 1193 | 67.42% |
| 6 | `apps/api/src/modules/translation/sync-service.ts` | `api` | 7 | 7 | 1548 | 1 | 21 | 1211 | 89.59% |
| 7 | `apps/web/src/editor/visual/VisualEditor.tsx` | `web` | 22 | 22 | 2711 | 1 | 9 | 1013 | 3.03% |
| 8 | `apps/web/src/translation/TranslationQueueTab.tsx` | `web` | 4 | 4 | 1528 | 1 | 25 | 970 | 91.84% |
| 9 | `apps/web/src/components/publish/PublishDialog.tsx` | `web` | 9 | 9 | 1381 | 1 | 14 | 1202 | 64.36% |
| 10 | `packages/dita-core/src/map/dita-map.ts` | `dita-core` | 7 | 7 | 1427 | 1 | 18 | 976 | 92.30% |
| 11 | `apps/web/src/translation/GlossaryWorkspacePanel.tsx` | `web` | 4 | 4 | 1832 | 1 | 13 | 1389 | 82.70% |
| 12 | `apps/api/src/modules/git/git-manager.ts` | `api` | 7 | 7 | 1468 | 1 | 13 | 1223 | 77.01% |
| 13 | `apps/web/src/editor/visual/AttributesPanel.tsx` | `web` | 9 | 9 | 1975 | 1 | 16 | 757 | 62.26% |
| 14 | `apps/web/src/map-tree/MapTreePanel.tsx` | `web` | 17 | 17 | 2094 | 1 | 8 | 943 | 84.82% |
| 15 | `apps/web/src/editor/visual/node-views.ts` | `web` | 9 | 9 | 1236 | 1 | 16 | 840 | 75.77% |

### 巨型文件（> 500 SLOC）

| # | 文件 | 包 | SLOC | 总行数 | ESLint 警告 |
| --- | --- | --- | --- | --- | --- |
| 1 | `apps/web/src/App.tsx` | `web` | 2621 | 2952 | 15 |
| 2 | `apps/web/src/translation/TranslationFilesTab.tsx` | `web` | 2104 | 2345 | 27 |
| 3 | `apps/api/src/modules/translation/ai-translator.ts` | `api` | 1505 | 1733 | 25 |
| 4 | `apps/api/src/modules/translation/review-apply-service.ts` | `api` | 1456 | 1775 | 22 |
| 5 | `apps/web/src/translation/GlossaryWorkspacePanel.tsx` | `web` | 1389 | 1470 | 13 |
| 6 | `apps/api/src/modules/ingest/ingest-service.ts` | `api` | 1385 | 1582 | 9 |
| 7 | `apps/api/src/modules/git/git-manager.ts` | `api` | 1223 | 1408 | 13 |
| 8 | `apps/api/src/modules/translation/sync-service.ts` | `api` | 1211 | 1498 | 21 |
| 9 | `apps/web/src/components/publish/PublishDialog.tsx` | `web` | 1202 | 1253 | 14 |
| 10 | `apps/api/src/modules/files/workspace-fs.ts` | `api` | 1193 | 1326 | 16 |
| 11 | `apps/api/src/modules/publish/publish-service.ts` | `api` | 1162 | 1266 | 9 |
| 12 | `apps/api/src/modules/translation/queue-service.ts` | `api` | 1139 | 1314 | 14 |
| 13 | `apps/web/src/services/translation-api.ts` | `web` | 1138 | 1474 | 2 |
| 14 | `apps/web/src/i18n/messages/en/translation.ts` | `web` | 1050 | 1123 | 1 |
| 15 | `apps/web/src/translation/BilingualReviewPage.tsx` | `web` | 1020 | 1221 | 14 |

### 时间耦合 Top 10（同一提交内共同变更）

| # | 文件 A | 文件 B | 共同变更次数 |
| --- | --- | --- | --- |
| 1 | `apps/web/src/i18n/messages/en/translation.ts` | `apps/web/src/i18n/messages/zh-CN/translation.ts` | 9 |
| 2 | `apps/web/src/i18n/messages/en/structure.ts` | `apps/web/src/i18n/messages/zh-CN/structure.ts` | 9 |
| 3 | `apps/web/src/i18n/messages/en/common.ts` | `apps/web/src/i18n/messages/zh-CN/common.ts` | 8 |
| 4 | `apps/web/src/translation/TranslationFilesTab.tsx` | `apps/web/src/translation/translation-workflow.ts` | 7 |
| 5 | `apps/web/src/i18n/messages/en/translation.ts` | `apps/web/src/translation/TranslationFilesTab.tsx` | 7 |
| 6 | `apps/web/src/i18n/messages/zh-CN/translation.ts` | `apps/web/src/translation/TranslationFilesTab.tsx` | 7 |
| 7 | `apps/web/src/App.tsx` | `apps/web/src/i18n/messages/en/common.ts` | 7 |
| 8 | `apps/web/src/App.tsx` | `apps/web/src/i18n/messages/zh-CN/common.ts` | 7 |
| 9 | `apps/web/src/App.tsx` | `apps/web/src/i18n/messages/en/structure.ts` | 7 |
| 10 | `apps/web/src/App.tsx` | `apps/web/src/i18n/messages/zh-CN/structure.ts` | 7 |

## 7. 代码克隆

- 全仓重复率：**0.86%**（token 重复率 0.88%），克隆 62 处，重复行 1268 / 147871。
- 跨包克隆：**9** 处。检测阈值：≥10 行或 ≥70 token。
- 已排除（按 `.jscpd.json`）：`**/i18n/messages/**`、`**/data/presets/**`、`**/*.test.*`、`**/*.spec.*`、`**/*.d.ts`。其中 `i18n/messages/**` 与 `data/presets/**` 属于结构化静态数据，计入会系统性高估重复率。

| 包 | 重复率 | 重复行 | 克隆块 |
| --- | --- | --- | --- |
| `@dita/core` | 1.04% | 188 | 9 |
| `@dita/api` | 0.97% | 460 | 24 |
| `@dita/web` | 2.10% | 1906 | 88 |
| `@dita/desktop` | 0.49% | 18 | 1 |
| `@dita/site` | 1.29% | 46 | 2 |

### Top 15 重复块

| # | 文件 A | 文件 B | 行数 | Token 数 |
| --- | --- | --- | --- | --- |
| 1 | `apps/web/src/components/publish/HtmlThemeSelector.tsx` | `apps/web/src/components/publish/PdfThemeSelector.tsx` | 56 | 672 |
| 2 | `apps/web/src/components/publish/PdfThemePreviewModal.tsx` | `apps/web/src/components/publish/ThemePreviewModal.tsx` | 49 | 492 |
| 3 | `apps/web/src/components/publish/HtmlThemeSelector.tsx` | `apps/web/src/components/publish/PdfThemeSelector.tsx` | 39 | 295 |
| 4 | `apps/web/src/translation/review/SideBySideView.tsx` | `apps/web/src/translation/review/StackedBilingualView.tsx` | 38 | 273 |
| 5 | `apps/api/src/modules/assignments/assignment-service.ts` | `apps/web/src/services/assignments-api.ts` | 37 | 253 |
| 6 | `apps/web/src/translation/review/SideBySideView.tsx` | `apps/web/src/translation/review/StackedBilingualView.tsx` | 34 | 253 |
| 7 | `apps/web/src/components/publish/PdfThemePreviewModal.tsx` | `apps/web/src/components/publish/ThemePreviewModal.tsx` | 34 | 180 |
| 8 | `apps/web/src/map-tree/MapNodeInspector.tsx` | `apps/web/src/editor/visual/AttributesPanel.tsx` | 33 | 325 |
| 9 | `apps/web/src/components/publish/HtmlThemeSelector.tsx` | `apps/web/src/components/publish/PdfThemeSelector.tsx` | 33 | 271 |
| 10 | `apps/api/src/modules/git/audit-service.ts` | `apps/web/src/services/git-api.ts` | 30 | 171 |
| 11 | `apps/web/src/components/CreateReusableSnippetDialog.tsx` | `apps/web/src/components/NewTopicDialog.tsx` | 29 | 300 |
| 12 | `apps/web/src/components/publish/HtmlThemeSelector.tsx` | `apps/web/src/components/publish/PdfThemeSelector.tsx` | 29 | 189 |
| 13 | `apps/web/src/editor/visual/table-commands/columns.ts` | `apps/web/src/editor/visual/table-commands/columns.ts` | 27 | 223 |
| 14 | `apps/api/src/modules/publish/html-themes.ts` | `apps/api/src/modules/publish/pdf-themes.ts` | 27 | 187 |
| 15 | `packages/dita-core/src/model/dita-attr-docs.ts` | `packages/dita-core/src/model/dita-attr-docs.ts` | 27 | 167 |

## 8. 死代码与依赖卫生（knip）

- 未使用文件 **1** 个，未使用导出 **182** 个，未使用类型 478 个，未使用枚举成员 0 个。
- 依赖卫生：未使用的运行时依赖 21 个、开发依赖 1 个、未声明（unlisted）1 个、无法解析 0 个、重复声明 0 个。

| 范围 | 未使用文件 | 未使用导出 | 未使用类型 | 依赖问题 | 死代码合计 |
| --- | --- | --- | --- | --- | --- |
| `root` | 0 | 0 | 0 | 1 | 0 |
| `dita-core` | 0 | 0 | 0 | 0 | 0 |
| `api` | 1 | 91 | 180 | 0 | 272 |
| `web` | 0 | 84 | 263 | 2 | 347 |
| `desktop` | 0 | 5 | 18 | 0 | 23 |
| `site` | 0 | 2 | 17 | 20 | 19 |

### 未使用文件（前 10 个）

- `apps/api/src/modules/ingest/index.ts`

## 9. 测试覆盖率

- 行覆盖率 **75.66%**、分支 **75.68%**、函数 **72.59%**、语句 75.66%，复合得分 75.21。

| 包 | 状态 | 行 | 分支 | 函数 | 低覆盖大文件 |
| --- | --- | --- | --- | --- | --- |
| `@dita/core` | collected | 88.56% | 78.18% | 89.31% | 1 |
| `@dita/api` | collected | 85.62% | 70.34% | 92.17% | 1 |
| `@dita/web` | collected | 69.39% | 78.99% | 56.78% | 33 |
| `@dita/desktop` | collected | 58.07% | 76.23% | 89.66% | 1 |
| `@dita/site` | collected | 55.52% | 70.00% | 64.00% | 2 |

### 低覆盖大文件（行数 ≥ 150 且行覆盖率 < 50%）

| # | 文件 | 包 | 总行数 | 行覆盖率 |
| --- | --- | --- | --- | --- |
| 1 | `packages/dita-core/src/prosemirror/block-convert.ts` | `dita-core` | 158 | 24.1% |
| 2 | `apps/api/src/modules/ingest/parsers/command-runner.ts` | `api` | 156 | 48.7% |
| 3 | `apps/web/src/App.tsx` | `web` | 2455 | 3.3% |
| 4 | `apps/web/src/editor/visual/VisualEditor.tsx` | `web` | 892 | 3.0% |
| 5 | `apps/web/src/components/WorkspaceDialog.tsx` | `web` | 653 | 5.8% |
| 6 | `apps/web/src/components/KeyspacePanel.tsx` | `web` | 526 | 41.4% |
| 7 | `apps/web/src/components/CreateReusableSnippetDialog.tsx` | `web` | 517 | 10.6% |
| 8 | `apps/web/src/ingest/IngestUploadStep.tsx` | `web` | 507 | 1.8% |
| 9 | `apps/web/src/components/TopicAuthoringGuide.tsx` | `web` | 499 | 31.5% |
| 10 | `apps/web/src/ingest/DocumentIngestDialog.tsx` | `web` | 453 | 26.7% |
| 11 | `apps/web/src/components/MergeDialog.tsx` | `web` | 411 | 32.9% |
| 12 | `apps/web/src/editor/source/SourceEditor.tsx` | `web` | 397 | 18.9% |
| 13 | `apps/web/src/ingest/IngestPlanReviewStep.tsx` | `web` | 381 | 2.1% |
| 14 | `apps/web/src/ai/use-ai-panel-actions.ts` | `web` | 367 | 27.8% |
| 15 | `apps/web/src/components/NewTopicDialog.tsx` | `web` | 306 | 13.7% |
| 16 | `apps/web/src/store/editor-store/slices/files.ts` | `web` | 303 | 7.3% |
| 17 | `apps/web/src/editor/visual/EditorToolbar.tsx` | `web` | 302 | 1.7% |
| 18 | `apps/web/src/editor/visual/InsertElementMenu.tsx` | `web` | 296 | 1.7% |
| 19 | `apps/web/src/editor/visual/commands/enter-commands.ts` | `web` | 295 | 42.0% |
| 20 | `apps/web/src/editor/visual/use-visual-editor-view.ts` | `web` | 292 | 6.2% |

## 10. 供应链安全

⚠️ 供应链审计已跳过：ERR_PNPM_AUDIT_ENDPOINT_NOT_EXISTS: The audit endpoint (at https://registry.npmmirror.com/-/npm/v1/security/advisories/bulk) doesn't exist。

建议在联网环境执行 `pnpm audit` 或接入 SCA 平台补全该维度。

## 11. 整改路线图

### P0 — 立即处理（架构 / 稳定性 / 安全）

- **消除 5 条循环依赖** · 范围 `api`
  - 证据：apps/api/src/modules/ingest/agent/dita-ot-repair-agent.ts ↔ apps/api/src/modules/ingest/agent/validator-repair-agent.ts
  - 动作：抽取共享契约/类型到更底层模块，或改为依赖注入，打断环。
- **消除 1 条循环依赖** · 范围 `dita-core`
  - 证据：packages/dita-core/src/model/dita-attr-docs.ts ↔ packages/dita-core/src/model/dita-rules.ts
  - 动作：抽取共享契约/类型到更底层模块，或改为依赖注入，打断环。
- **拆分 1013 SLOC 的高 Churn × 高复杂度文件** · 范围 `web`
  - 证据：apps/web/src/editor/visual/VisualEditor.tsx：22 次提交 / 9 条告警 / 行覆盖 3.03%
  - 动作：先补特征测试锁定行为，再按职责拆分为多个模块，并抽离纯函数。
- **拆分 2621 SLOC 的高 Churn × 高复杂度文件** · 范围 `web`
  - 证据：apps/web/src/App.tsx：39 次提交 / 15 条告警 / 行覆盖 3.26%
  - 动作：先补特征测试锁定行为，再按职责拆分为多个模块，并抽离纯函数。
- **消除 3 条循环依赖** · 范围 `web`
  - 证据：apps/web/src/store/editor-store/index.ts ↔ apps/web/src/store/editor-store/slices/files.ts
  - 动作：抽取共享契约/类型到更底层模块，或改为依赖注入，打断环。

### P1 — 本迭代内处理（体量 / 覆盖率 / 死代码）

- **删除 1 个未使用文件** · 范围 `api`
  - 证据：apps/api/src/modules/ingest/index.ts
  - 动作：确认无外部引用后删除，或补充显式入口声明。
- **降低 apps/api/src/modules/files/workspace-fs.ts 体量（1193 SLOC > 500）** · 范围 `api`
  - 证据：max-lines 告警阈值 500，该文件 1326 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **降低 apps/api/src/modules/git/git-manager.ts 体量（1223 SLOC > 500）** · 范围 `api`
  - 证据：max-lines 告警阈值 500，该文件 1408 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **降低 apps/api/src/modules/ingest/ingest-service.ts 体量（1385 SLOC > 500）** · 范围 `api`
  - 证据：max-lines 告警阈值 500，该文件 1582 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **降低 apps/api/src/modules/publish/publish-service.ts 体量（1162 SLOC > 500）** · 范围 `api`
  - 证据：max-lines 告警阈值 500，该文件 1266 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **降低 apps/api/src/modules/translation/ai-translator.ts 体量（1505 SLOC > 500）** · 范围 `api`
  - 证据：max-lines 告警阈值 500，该文件 1733 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **降低 apps/api/src/modules/translation/review-apply-service.ts 体量（1456 SLOC > 500）** · 范围 `api`
  - 证据：max-lines 告警阈值 500，该文件 1775 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **降低 apps/api/src/modules/translation/sync-service.ts 体量（1211 SLOC > 500）** · 范围 `api`
  - 证据：max-lines 告警阈值 500，该文件 1498 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **将行覆盖率从 58.07% 提升到 70%+** · 范围 `desktop`
  - 证据：1 个 ≥150 行文件低于 50% 行覆盖
  - 动作：优先为核心服务/纯函数补单测，再覆盖 React 交互路径。
- **将行覆盖率从 55.52% 提升到 70%+** · 范围 `site`
  - 证据：2 个 ≥150 行文件低于 50% 行覆盖
  - 动作：优先为核心服务/纯函数补单测，再覆盖 React 交互路径。
- **清理 20 项未使用/未声明的依赖** · 范围 `site`
  - 证据：@codemirror/autocomplete、@codemirror/commands、@codemirror/lang-xml、vite
  - 动作：从 package.json 移除未使用依赖，补齐实际 import 的未声明依赖。
- **将行覆盖率从 69.39% 提升到 70%+** · 范围 `web`
  - 证据：33 个 ≥150 行文件低于 50% 行覆盖
  - 动作：优先为核心服务/纯函数补单测，再覆盖 React 交互路径。
- **清理 2 项未使用/未声明的依赖** · 范围 `web`
  - 证据：@lezer/highlight、prosemirror-inputrules
  - 动作：从 package.json 移除未使用依赖，补齐实际 import 的未声明依赖。
- **降低 apps/web/src/components/publish/PublishDialog.tsx 体量（1202 SLOC > 500）** · 范围 `web`
  - 证据：max-lines 告警阈值 500，该文件 1253 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **降低 apps/web/src/translation/GlossaryWorkspacePanel.tsx 体量（1389 SLOC > 500）** · 范围 `web`
  - 证据：max-lines 告警阈值 500，该文件 1470 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。
- **降低 apps/web/src/translation/TranslationFilesTab.tsx 体量（2104 SLOC > 500）** · 范围 `web`
  - 证据：max-lines 告警阈值 500，该文件 2345 行
  - 动作：按单一职责拆分组件/服务，优先抽离无状态工具与子视图。

### P2 — 持续改善（重复 / 导出 / 坏味道）

- **收敛 271 个未使用导出/类型** · 范围 `api`
  - 证据：unused exports 91 / types 180
  - 动作：降级为模块私有或删除；如属公共 API 则补充测试与文档。
- **收敛 23 个未使用导出/类型** · 范围 `desktop`
  - 证据：unused exports 5 / types 18
  - 动作：降级为模块私有或删除；如属公共 API 则补充测试与文档。
- **分阶段收敛 626 条 SonarJS 代码异味** · 范围 `repo`
  - 证据：626 条计入评分
  - 动作：优先处理 no-nested-conditional / no-collapsible-if / no-duplicated-branches。
- **收敛 19 个未使用导出/类型** · 范围 `site`
  - 证据：unused exports 2 / types 17
  - 动作：降级为模块私有或删除；如属公共 API 则补充测试与文档。
- **收敛 347 个未使用导出/类型** · 范围 `web`
  - 证据：unused exports 84 / types 263
  - 动作：降级为模块私有或删除；如属公共 API 则补充测试与文档。

## 12. 复现与工具链

```bash
# 完整评估（重跑 5 个包的 V8 覆盖率）
pnpm audit:maintainability

# 快速 / 离线评估（复用缓存覆盖率，跳过 pnpm audit）
pnpm audit:maintainability:fast --skip-network

# 与历史基线对比
pnpm audit:maintainability:fast --skip-network --compare docs/reports/maintainability-baseline.json

# 单元测试（评分引擎）
node --test tools/maintainability/scoring.test.mjs
```

SonarQube：

```bash
pnpm audit:sonar:up        # 启动本地 SonarQube
pnpm audit:sonar:scan      # 校验 token / 健康检查 / 复用 ESLint + LCOV 报告后启动扫描
pnpm audit:sonar:down      # 停止
```

> 本次运行模式：完整覆盖率；原始工具输出保存在 `reports/maintainability/raw/`。

---

_本报告由 `tools/maintainability/run-evaluation.mjs` 自动生成，评分模型见 `docs/plans/maintainability-evaluation-plan.md` §3.2（ISO/IEC 25010 × SIG）。_
