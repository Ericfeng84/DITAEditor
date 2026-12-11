# DITAEditor 文档导航

本目录存放 **DITAEditor** 的工程架构、专题设计、架构决策记录（ADR）、部署运维指南、DITA 1.3 编写参考与历史阶段规划归档。

> 面向终端用户的中英双语产品文档（简介、Docker 快速开始、本地开发、功能导览、AI 配置、架构概览）位于 [`apps/site/src/content/docs/`](../apps/site/src/content/docs/)。

---

## 一、现行架构与设计（活文档 · 唯一真相源）

| 文档 | 说明 |
| :--- | :--- |
| [architecture-and-plan.md](./architecture-and-plan.md) | **总架构基线与实施路线图**：系统总体架构、核心难点攻关、技术选型矩阵与 Phase 0–20 演进记录 |
| [roadmap.md](./roadmap.md) | **产品路线图（商业化对标规划）**：对标主流商业 DITA 编辑器/CCMS 的能力差距矩阵与 Phase 23–28（P0–P2）核心功能迭代路线 |
| [design/versioning-model.md](./design/versioning-model.md) | **版本管理与并发协作模型（现状）**：Git 干净基线 + 个人草稿叠加层、独占锁、签入、合并、回滚与发布溯源 |
| [design/dita-authoring-compliance.md](./design/dita-authoring-compliance.md) | **DITA 1.3 结构化写作合规实现**：规则单一来源、引导式插入与三处同源结构诊断 |
| [design/content-reuse-workflow.md](./design/content-reuse-workflow.md) | **内容复用工作流设计**：Warehouse 复用仓库、新建/提取复用片段与全入口插入闭环 |
| [design/ai-contract.md](./design/ai-contract.md) | **AI 辅助跨包接口契约**：`@dita/core` / `@dita/api` / `@dita/web` 间的类型、SSE 协议与安全边界真相源 |
| [design/help-center.md](./design/help-center.md) | **应用内帮助中心与 DITA 规范文档**：七章信息架构、派生式速查（`DITA_SEQUENCE_MODEL`）、外链/离线降级与文档站两页扩展 |
| [design/workbench-ux-architecture.md](./design/workbench-ux-architecture.md) | **工作台信息结构与交互设计规范**：壳层包含层级、左栏降噪、自适应标签显示模式（只读无标签/编辑仅标签）、单一信源与 AI/只读交互引导 |
| [design/e2e-testing.md](./design/e2e-testing.md) | **E2E 测试体系（现状）**：四层 Project 架构（Web/Site/Electron/真实 DITA-OT）、`.env` 契约、本机与 CI 命令、真实 DITA-OT 与真实 LLM 断言、调试与排障、已知缺陷登记 |

## 二、架构决策记录（ADR）

位于 [`adr/`](./adr/)，记录已采纳的关键架构权衡：

- [0001-manual-as-independent-workspace.md](./adr/0001-manual-as-independent-workspace.md) — 每本手册映射为独立工作区与独立 Git 仓库
- [0002-per-request-manual-isolation.md](./adr/0002-per-request-manual-isolation.md) — 请求级按 Manual ID 与 Branch 隔离工作区与语义索引
- [0003-soft-assignments-in-sqlite.md](./adr/0003-soft-assignments-in-sqlite.md) — Topic 任务委派以软引导形式存储于 SQLite，与 XML 和文件锁解耦
- [0004-baseline-and-draft-overlay.md](./adr/0004-baseline-and-draft-overlay.md) — 分支 worktree 保持干净基线（`HEAD`），未检入改动隔离至个人草稿叠加层
- [0005-paired-manuals-translation-model.md](./adr/0005-paired-manuals-translation-model.md) — 多语言版本采用跨手册配对（语言家族）模型，SQLite 追踪路径映射与同步水位

## 三、部署与运维指南

位于 [`deploy/`](./deploy/)：

- [deploy/gcp-cloudrun.md](./deploy/gcp-cloudrun.md) — GCP Cloud Run 低成本试用部署（子路径反代 + WIF 自动发布）
- [deploy/github-pages.md](./deploy/github-pages.md) — GitHub Pages 免费托管官网、沙箱与纯前端离线三栏工作台
- [deploy/huggingface-spaces.md](./deploy/huggingface-spaces.md) — Hugging Face Spaces 单容器完整版部署

## 四、DITA 1.3 编写参考与工程资产

- **DITA 1.3 主题编写规范（[`dita/`](./dita/)）**：
  - [dita_topic.md](./dita/dita_topic.md)（通用 Topic 与 Warehouse 复用仓库）
  - [dita_concept.md](./dita/dita_concept.md)（Concept 概念主题）
  - [dita_task.md](./dita/dita_task.md)（Task 任务主题）
  - [dita_reference.md](./dita/dita_reference.md)（Reference 参考主题）
- **AI Agent 协作约定（[`agents/`](./agents/)）**：[domain.md](./agents/domain.md)、[issue-tracker.md](./agents/issue-tracker.md)、[triage-labels.md](./agents/triage-labels.md)
- **工作台截图资产（[`pic/`](./pic/)）**：供根目录 [README.md](../README.md) 与 [README.en.md](../README.en.md) 使用的中英双语 UI 截图

## 五、阶段规划与专项方案归档

位于 [`plans/`](./plans/)，记录各阶段落地前的详细设计蓝图与专项方案。其中 Phase 6–24 **均已实现**（细节演进以源码与上方「现行架构与设计」为准）；另附 1 份已完成的性能专项方案（P0–P4 全部实施）：

| 文档 | 状态 | 覆盖范围 |
| :--- | :--- | :--- |
| [plans/phase06-ai-implementation.md](./plans/phase06-ai-implementation.md) | ✅ 已实现 | Phase 6：AI 辅助编写、标签优化与错误处理实施蓝图 |
| [plans/phase07-site.md](./plans/phase07-site.md) | ✅ 已实现 | Phase 7：官网、浏览器 DITA 沙箱与双语文档站蓝图 |
| [plans/phase08-i18n.md](./plans/phase08-i18n.md) | ✅ 已实现 | Phase 8：全栈中英双语国际化（i18n）蓝图 |
| [plans/phase10-workbench-assignments.md](./plans/phase10-workbench-assignments.md) | ✅ 已实现 | Phase 10：手册编辑工作台（Workbench Hub）与 Topic 任务委派蓝图 |
| [plans/phase12-html-themes.md](./plans/phase12-html-themes.md) | ✅ 已实现 | Phase 12：HTML5 发布样式主题与多套专业文档模板蓝图 |
| [plans/phase13-versioning-overlay.md](./plans/phase13-versioning-overlay.md) | ✅ 已实现 | Phase 13：Git 干净基线 + 个人草稿叠加层与合并闭环蓝图 |
| [plans/phase13-restore-revert-fix.md](./plans/phase13-restore-revert-fix.md) | ✅ 已实现 | Phase 13 补充修复：还原此版本（Restore）与撤销该提交（Revert）前端联动 |
| [plans/key-management-integration.md](./plans/key-management-integration.md) | ✅ 已实现 | v1.5.0：Key 管理整合至「Map 管理」与「属性」及新建 Key 工作流 |
| [plans/checkin-validation-ai-fix.md](./plans/checkin-validation-ai-fix.md) | ✅ 已实现 | v1.5.0：签入前置校验门禁与 AI 修复「检出—草稿—提交」闭环 |
| [plans/phase14-docling-agent.md](./plans/phase14-docling-agent.md) | ✅ 已实现 | Phase 14：文档智能导入与工具化 DITA-OT Repair Agent 闭环 |
| [plans/phase15-pdf-themes.md](./plans/phase15-pdf-themes.md) | ✅ 已实现 | Phase 15：PDF 发布样式主题与多套专业印刷排版模板 |
| [plans/phase16-translation.md](./plans/phase16-translation.md) | ✅ 已实现 | Phase 16：多语言翻译、增量同步、翻译队列、术语库与 AI 协同工作台 |
| [plans/phase16-bilingual-review-ux.md](./plans/phase16-bilingual-review-ux.md) | ✅ 已实现 | Phase 16 补充方案：双语审校多视图对照、无损行内富文本编辑与连续审校重构 |
| [plans/phase16-translation-center-ux.md](./plans/phase16-translation-center-ux.md) | ✅ 已实现 | Phase 16 补充方案：翻译中心场景化工作流重构、图资/结构变动闭环与编辑器 UI 风格统一 |
| [plans/phase16-translation-dual-ai-qa-strict.md](./plans/phase16-translation-dual-ai-qa-strict.md) | ✅ 已实现 | Phase 16 补充方案：翻译双 AI 独立审查、QA 自动修复、审查模型配置与整批 DITA-OT 严格校验闭环 |
| [plans/phase16-translation-lineage.md](./plans/phase16-translation-lineage.md) | ✅ 已实现 | Phase 16 补充方案：多级翻译血缘（树形/分支本地化链路）、全家族查询、下游签入重扫与左侧血缘树 UI |
| [plans/phase16-reviewer-assignment.md](./plans/phase16-reviewer-assignment.md) | ✅ 已实现 | Phase 16 补充方案：文件级审阅人软指派、批量指派/筛选与审阅未保存提示 |
| [plans/phase16-review-tagless-reading.md](./plans/phase16-review-tagless-reading.md) | ✅ 已实现 | Phase 16 补充方案：双语审校台「无标签」阅读体验对齐（三态标签模型 + 沉浸视图文档结构还原） |
| [plans/phase17-map-checkout-and-translation-sync.md](./plans/phase17-map-checkout-and-translation-sync.md) | ✅ 已实现 | Phase 17：Map 文件显式签出/签入闭环与翻译中心 Map 结构同步修复 |
| [plans/phase18-manual-export-and-purge.md](./plans/phase18-manual-export-and-purge.md) | ✅ 已实现 | Phase 18：管理员物理删除手册与多语言源文件 ZIP 导出 |
| [plans/phase19-markitdown-media-extraction.md](./plans/phase19-markitdown-media-extraction.md) | ✅ 已实现 | Phase 19：文档导入（MarkItDown）Word / PDF 图片提取与全链路资产修复 |
| [plans/phase20-translation-center-ia-redesign.md](./plans/phase20-translation-center-ia-redesign.md) | ✅ 已实现 | Phase 20：翻译中心信息架构重构、变更点洞察与全 Tab 快速阅览工作台 |
| [plans/phase21-review-immersive-visual-parity.md](./plans/phase21-review-immersive-visual-parity.md) | ✅ 已实现 | Phase 21：双语审校「沉浸对照」复用可视化编辑器无标签渲染（ProseMirror 只读纸面、图片回退、语义解析与悬浮按段编辑） |
| [plans/phase22-bilingual-review-ui-alignment.md](./plans/phase22-bilingual-review-ui-alignment.md) | ✅ 已实现 | Phase 22：双语审校工作台 UI/UX 规范统一与场景化重构（视口锁定三栏、单行三段顶栏、3-Tab 检查器、标准签入弹窗与 CodeMirror XML 对比） |
| [plans/phase23-search-where-used-refactor.md](./plans/phase23-search-where-used-refactor.md) | ✅ 已实现 | Phase 23：全库搜索替换（文本/正则/XPath 3.1；Web 端由 XPath 覆盖元素属性检索）、可视化编辑器查找替换、Where-Used 反向引用影响分析与安全引用重构 |
| [plans/phase24-comments-track-changes-review.md](./plans/phase24-comments-track-changes-review.md) | ✅ 已实现 | Phase 24：批注（Comments）、修订追踪（Track Changes · Oxygen XML PI 双向互通）与 SME 免锁审阅闭环（含 Check-in 告警一键接受、Publish 洁净/审阅高亮双格式发布与 AI 按批注改写） |
| [plans/phase25-assistant-ui-refactor.md](./plans/phase25-assistant-ui-refactor.md) | ✅ 已实现 | AI UI 专项重构（历史文件名沿用 `phase25-*`）：基于 `@assistant-ui/react` 重构 AI 助手 UI（Tier 1 + Tier 2：流式 Markdown 与 DITA 标签防吞、粘性滚动、Enter 发送、按 Topic 独立会话、编辑器配色对齐） |
| [plans/phase25-authoring-and-dita-ia.md](./plans/phase25-authoring-and-dita-ia.md) | ✅ 已实现 | Phase 25：高频写作体验与完整 DITA 1.3 信息架构补齐（`troubleshooting`/`glossentry` 建模与术语悬停释义、Smart Paste 智能粘贴、Bookmap 一等公民、`.ditaval` 双模与 `<reltable>` 矩阵可视化编辑器） |
| [plans/smart-paste-outside-tags-and-selection.md](./plans/smart-paste-outside-tags-and-selection.md) | ✅ 已实现 | Phase 25 Stage 2 专项增强：智能粘贴支持块级/内联标签外插入、GapCursor 可视化定位、标签节点 `NodeSelection` 选中与粘贴后选区/焦点闭环 |
| [plans/bookmap-error-prevention.md](./plans/bookmap-error-prevention.md) | ✅ 已实现 | Bookmap 结构防错与一键无损修复专项：OASIS DITA 1.3 `bookmap.mod` 完整建模、安全变更引擎、引导式挂载/建 Key/拖拽 UI 与实时校验/签入拦截 |
| [plans/translation-auto-incremental.md](./plans/translation-auto-incremental.md) | ✅ 已实现 | 翻译中心自动触发 AI 增量翻译：全链路自动入队（签入/基线变更/建对/扫描/打开兜底）、`doNotTranslatePaths` 同构匹配、Blob 级防死循环与按语言对开关 |
| [plans/map-load-performance-optimization.md](./plans/map-load-performance-optimization.md) | ✅ 已实现（P0–P4） | v1.13.x 性能专项：启动编排、会话快路径、Map 闭包批量加载、解析缓存、冷索引/语义上下文 |
| [plans/release-version-and-desktop-update.md](./plans/release-version-and-desktop-update.md) | ✅ 已实现 | Release 版本号展示、发版自动同步（CI + 脚本）与桌面端更新下载提醒 |
| [plans/e2e-testing-plan.md](./plans/e2e-testing-plan.md) | ✅ 已实现 | 完整 E2E 测试体系：Web 全栈（含 DITA 1.3 全语法编辑/修改/转换）、真实 DITA-OT 4.2.1、真实 LLM（`.env`）、Site、Electron 桌面端与自动 CI（现状见 [design/e2e-testing.md](./design/e2e-testing.md)） |
| [plans/e2e-discovered-bugs.md](./plans/e2e-discovered-bugs.md) | 📋 待排期修复 | E2E 全量测试首轮运行识别的 12 项应用缺陷与 3 项工程观察清单（按要求先清单化、未擅自修改业务代码） |
| [plans/maintainability-evaluation-plan.md](./plans/maintainability-evaluation-plan.md) | ✅ 已实施（基线报告已产出） | 基于开源软件的项目可维护性评价体系规划：ISO/IEC 25010 六维 CLI 工具链（ESLint/SonarJS、dependency-cruiser、jscpd、knip、Vitest V8 覆盖率、Git 演化热点）、可选 Docker SonarQube CE 与 5 包基线诊断报告（执行结果见 [reports/maintainability-baseline.md](./reports/maintainability-baseline.md)） |

## 六、质量与可维护性基线报告

位于 [`reports/`](./reports/)，由 `tools/maintainability/` 下的纯 Node.js 工具链自动生成（Advisory 模式，仅报告与基线留存，不阻塞 CI）：

| 文档 | 说明 |
| :--- | :--- |
| [reports/maintainability-baseline.md](./reports/maintainability-baseline.md) | **可维护性基线报告（Markdown）**：5 包 × ISO/IEC 25010 六维得分与等级、架构不变量合规、循环依赖、演化热点、代码克隆、无效代码、覆盖率缺口、供应链审计与 P0/P1/P2 整改路线图 |
| [reports/maintainability-baseline.json](./reports/maintainability-baseline.json) | 同一次评估的机器可读基线（`--compare` 回归对比与 CI 门禁的输入） |
| [plans/maintainability-evaluation-plan.md](./plans/maintainability-evaluation-plan.md) | 评价体系实施计划（已实施）：指标定义、评分曲线、权重模型与工具链约束 |

复现与回归对比（指标定义与评分曲线见计划文档）：

```bash
pnpm audit:maintainability --write-baseline docs/reports   # 完整评估（重跑 V8 覆盖率 + 供应链审计）
pnpm audit:maintainability:fast --skip-network              # 快速评估（复用缓存覆盖率 + 跳过 pnpm audit）
pnpm audit:maintainability --compare docs/reports/maintainability-baseline.json  # 与基线对比
node --test tools/maintainability/scoring.test.mjs         # 评分引擎单元测试
pnpm audit:sonar:scan --dry-run                            # 可选：SonarQube CE 扫描预演
```

