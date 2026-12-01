# Phase 22：双语审校工作台 UI/UX 规范统一与场景化重构方案

> **状态**：✅ 已实现  
> **关联阶段**：
> - [工作台信息结构与交互设计规范](../design/workbench-ux-architecture.md)
> - [Phase 16：多语言翻译、增量同步、翻译队列、术语库与 AI 协同工作台](./phase16-translation.md)
> - [Phase 16 补充：双语审校多视图对照、无损行内富文本编辑与连续审校重构](./phase16-bilingual-review-ux.md)
> - [Phase 16 补充：双语审校台「无标签」阅读体验对齐](./phase16-review-tagless-reading.md)
> - [Phase 20：翻译中心信息架构重构、变更点洞察与全 Tab 快速阅览工作台](./phase20-translation-center-ia-redesign.md)
> - [Phase 21：双语审校「沉浸对照」复用可视化编辑器无标签渲染](./phase21-review-immersive-visual-parity.md)
>
> **覆盖范围**：`@dita/api`（`TranslationReviewSiblingView` 可选元数据补齐）、`@dita/web`（`BilingualReviewPage` 及 `translation/review/` 全部组件、`translation-review.css` 瘦身与色标统一、中英 i18n 字典与回归测试）

---

## 1. 背景与问题诊断

双语审校工作台（`/manuals/:manualId/translation/review/:itemId`）作为多语言翻译流程的核心精校界面，早期采用独立编写的 2,318 行 BEM 样式表（`apps/web/src/styles/translation-review.css`）和页面级滚动外壳。随着主编辑器（`App.tsx` + `WorkbenchHeader` + `TopicInspector`）与翻译中心（`TranslationCenterPage` + `TranslationFileInspectorDrawer`）陆续完成规范化升级，双语审校页在视觉语言、信息架构与高频审校场景上暴露出明显断层：

1. **视口壳层与滚动模型割裂**：
   - 整页采用 `min-height: 100vh` 文档流滚动，而非全站工作台统一的 `h-screen min-h-0 flex-col overflow-hidden` 分栏独立滚动；
   - 顶部叠放 3–4 层控制条（`ReviewHeader` 48px + `review-subbar` + `SegmentFilterBar` + 展开的 `review-checkin-bar`），严重压缩正文可视高度，且吸顶顶栏、双栏列头与右侧检查器滚动相互干扰。
2. **顶栏信息架构偏离《工作台信息结构与交互设计规范》**：
   - 4 种审校视图切换器被压在第二层 `review-subbar`，未能置于单行 `h-12` 顶栏居中视觉焦点（偏离主编辑器 `可视化 / 双栏 / 源码` 与翻译中心 4-Tab 规范）；
   - 顶栏右侧同时拥挤摆放文件下拉切换器、步骤说明、`1 保存修订` / `2 应用到目标草稿` / `3 签入目标分支` 与重复的检查器切换按钮，且缺失桌面端 `<DesktopSettingsButton />`；
   - 「隐藏检查器」在顶栏与检查器内重复出现，违背「左右面板对称折叠、单一信源」原则。
3. **右侧检查器形态脱节且无法直达排障**：
   - `ReviewInspectorPanel` 固定宽度 `20rem`、无 Tab、不可调宽，将「命中术语」「实时 QA」「AI 审校报告」「DITA-OT 严格校验」四个大区块纵向硬堆；
   - 点击顶部散落的 QA / AI / DITA-OT 胶囊只能整体开关面板，无法定位到对应区块；
   - AI 审校问题卡片只能跳转句段，无法将修改建议一键带入单段 AI 润色。
4. **视觉体系、语义色标与组件复用断层**：
   - `CHANGE_TONE` / 状态色标与翻译中心存在冲突（如翻译中心 `added=绿 / unchanged=灰 / protected=紫`，审校页却是 `unchanged=绿 / added=蓝 / protected=灰`；`approved_draft` 审校页用琥珀色、翻译中心用靛蓝）；QA 计数为 `0` 时仍亮红/黄底色；
   - Phase 21 沉浸对照中引入了全站唯一的 Teal (`#0d9488`) 悬停/钉选/未保存高亮（全站强调色为 Drafting Blue `#2563eb`，未保存状态为 Amber `#f59e0b`，Teal 专用于 DITAVAL）；
   - `XmlDiffView` 仍是两个原生 `<textarea>`，未复用仓库已有的 CodeMirror 6 `@codemirror/merge`（`MergeView`）+ `@codemirror/lang-xml`；
   - 签入条采用页面顶部原始 `<input>` 横条，未保存切篇确认也未使用全站统一的模态弹窗视觉。
5. **批量连续审校场景存在断点**：
   - 多文件集中审校时只能通过顶栏很小的 `1/N` 下拉切篇，缺少可折叠的左侧待审文件队列栏；签入完成后也没有「自动进入下一待审文件」的连续闭环。

---

## 2. 已确认设计决策（Design Tree 共识 · Q1–Q10）

| 编号 | 决策维度 | 已确认方案 | 核心约束与理由 |
| :--- | :--- | :--- | :--- |
| **Q1** | **整体壳层与左栏队列** | **视口锁定三栏工作台**（`h-screen overflow-hidden`、独立 `dita-scroller` 滚动 + 拖拽调宽）；左侧新增**可折叠「待审文件队列栏」**（仅 1 个文件或 `<1280px` 默认折叠并持久化，折叠时顶栏左侧对称显示展开钮） | 兼顾宽屏批量审校的全局视野与窄屏/单文件的大画布空间，壳层与主编辑器/翻译中心完全同构 |
| **Q2** | **顶部层级收敛** | 3–4 层收敛为标准两层：**L1 单行 `h-12` 三段式全局顶栏**（左上下文 / 中 4 视图分段切换 / 右交付 CTA + `DesktopSettingsButton` + `SessionSettingsMenu` + 折叠态检查器展开钮）+ **L2 中栏内嵌文档控制条** | 严格遵循《工作台设计规范》的包含层级与单一信源原则，彻底消除 `review-subbar`，释放垂直阅读空间 |
| **Q3** | **右侧 3-Tab 检查器** | 对齐 `TopicInspector` / `TranslationFileInspectorDrawer`：浅灰顶置 **3 Tab（质量门禁 / 术语 / 信息）** + 右上角唯一 `PanelRightClose` + 左缘拖拽调宽并持久化 | 聚合排障链路（QA → AI 审校 → DITA-OT），消除无限纵向滚动与多处重复开关，同时把审阅人/锁详情等低频元数据从顶栏解放出来 |
| **Q4** | **交付动作与标准弹窗** | 顶栏收敛为**状态驱动单主 CTA + 轻量次动作**；签入与未保存提示升级为与主工作台视觉 1:1 对齐的**标准模态弹窗**（jsdom-safe） | 消除顶栏 3 个编号按钮的拥挤与顶部原始签入横条，完整保留 Phase 13/16 交付状态机 |
| **Q5** | **视觉规范与四视图范围** | 壳层/控件全面迁移 Tailwind 4 + `slate`/`blue-600` 体系；沉浸对照 Teal 高亮归蓝、未保存饰线归琥珀；精简 `translation-review.css`；同步精修四视图 | 一次性完成全站视觉语言对齐，不留半成品混搭 |
| **Q6** | **左栏队列数据深度** | 后端 `TranslationReviewSiblingView` 轻量补充可选字段 `aiVerdict?` / `ditaOtStatus?` / `reviewerId?`（零额外 Git/DB 开销），支持「全部 / 未签入 / 指派给我」筛选与完整质量告警点 | 直接读取 `translation_items` 已有字段，零性能与 Schema 迁移成本，让多人分工审校与质量告警在队列中一目了然 |
| **Q7** | **交付状态机与连续闭环** | `dirty → 保存修订`、`saved → 应用草稿`、`approved_draft → 签入…`、`checked_in → 已签入徽标 + 在编辑器打开 + 下一待审文件`；签入弹窗预填默认提交说明并附带**「签入后自动打开下一待审文件」**勾选项 | 打通「编辑 → 审改 → 签入确认 → 下一篇」的批量连续审校闭环 |
| **Q8** | **质量单一信源与 AI 修复** | L2 文档条右侧保留**一枚统一质量门禁胶囊**（0 问题绿、警告黄、错误红，点击直达检查器「质量门禁」Tab）；他人锁/只读态复用 `ReadOnlyBanner` 风格提示条；AI 审校问题卡片新增**「按建议 AI 润色」**快捷预填按钮 | 彻底收敛分散的 4 枚状态胶囊，将只读 AI 审校建议打通为一步可执行的单段润色体验（确认后发请求，不自动消耗 Token） |
| **Q9** | **纸张化容器与底栏状态条** | 中栏 `bg-slate-100/90` 底面上，「左右对照 / 双语交错」收进连贯的 `rounded-xl bg-white` 白纸容器；`CHANGE_TONE` 与翻译中心完全统一且「未变更」默认降噪；中栏底部新增对齐 `BreadcrumbBar` 的 `h-7` 紧凑状态条 | 消除卡片碎片化与色标漂移，让四视图具备统一的文档阅读质感与底栏节奏 |
| **Q10** | **XML 对比视图升级** | 基于现有 `@codemirror/merge` (`MergeView`) + `@codemirror/lang-xml` 升级为**左侧 `T0` 只读 + 右侧 `T1` 原地可编辑**的双栏语法高亮 Diff 编辑器，支持折叠未变更行与实时 `checkXmlWellFormed()` 提示 | 零新依赖引入，审校员排查/修复标签时边看红绿 Diff 边直接编辑，零模式切换成本 |

---

## 3. 总体信息架构

```mermaid
flowchart TB
  L1["L1 全局顶栏 ReviewHeader（单行 h-12，三段式）<br/>左：队列展开钮(仅折叠时) · 返回翻译中心 · 页面图标 · 语言对(zh-CN→en-US) + 目标文件名 + 状态胶囊<br/>中：4 视图分段切换器（左右对照 | 双语交错 | 沉浸对照 | XML 对比）<br/>右：状态驱动交付区（主 CTA + 次动作）· DesktopSettingsButton · SessionSettingsMenu · 检查器展开钮(仅折叠时)"]

  subgraph Body["视口锁定三栏工作台（flex-1 min-h-0 overflow-hidden bg-slate-100/90）"]
    direction LR
    Left["左侧：待审文件队列栏 ReviewQueueSidebar（可折叠，220–300px）<br/>顶栏：队列计数 + PanelLeftClose<br/>筛选：搜索框 + 全部 / 未签入 / 指派给我<br/>列表：文件名/路径 · 状态胶囊 · QA/AI/DITA-OT 告警点<br/>底部：上一篇 (Alt+←) / 下一篇 (Alt+→)"]

    subgraph Center["中栏：审校主工作区（flex-1 min-w-0 flex-col）"]
      RO["条件渲染：ReviewReadOnlyBanner（仅他人持锁 / viewer / checked_in 或操作反馈时显示）"]
      L2["L2 文档控制条 SegmentFilterBar（内嵌中栏，白底细边）<br/>左：句段筛选胶囊（全部 / 有变更 / QA 问题 / 已编辑）<br/>右：视图专属控件（TagModeSwitch / 交错顺序 / 沉浸主语）· 极简锁图标 · 统一质量门禁胶囊"]
      Canvas["独立滚动工作纸（dita-scroller）<br/>• 左右对照：连贯 rounded-xl 白纸双栏表（吸顶列头、行间细线、激活蓝框）<br/>• 双语交错：居中 rounded-xl 白纸书页流<br/>• 沉浸对照：Phase 21 ProseMirror 只读纸张（高亮统一 Blue/Amber）<br/>• XML 对比：CodeMirror 6 MergeView（左 T0 只读 / 右 T1 可编辑 + 实时良构提示）"]
      Foot["底栏状态条 ReviewStatusBar（h-7，对齐 BreadcrumbBar）<br/>左：选中句段 DITA 结构路径（task › steps › cmd）· 句段进度<br/>右：快捷键轻提示 · 无损 XML 校验绿标"]
      RO --> L2 --> Canvas --> Foot
    end

    Right["右侧：3-Tab 检查器 ReviewInspectorPanel（可折叠/拖拽调宽，300–560px）<br/>顶栏（bg-slate-100/90）：Tab 切换（质量门禁[红/黄角标] | 术语[N] | 信息）+ 唯一 PanelRightClose<br/>• 质量门禁：实时 QA → AI 审校（含「按建议 AI 润色」）→ DITA-OT 严格校验（含重跑）<br/>• 术语：命中术语卡 + 一键插入当前句段<br/>• 信息：审阅人指派 · 锁详情 · 语言对/分支/路径 · 在目标编辑器打开"]
  end

  Modals["标准模态弹窗（ReviewDialogs，jsdom-safe，视觉 1:1 对齐 UnsavedChangesDialog / CheckinDialog）<br/>• ReviewCheckinDialog：预填提交说明 + 「签入后自动打开下一待审文件」<br/>• ReviewUnsavedDialog：保存并切换 / 放弃并切换 / 取消"]

  L1 --> Body
  Body -.-> Modals
```

---

## 4. 非破坏性工程红线

1. **无损 XML 与 Phase 13 边界（`AGENTS.md §4.1 / §4.10`）**：不改动 `buildTargetXmlForSave`、`extractInnerXml`、`assembleTranslatedXml`、草稿叠加层与文件锁提交逻辑；切换 4 个视图继续共享同一份 `drafts` / `dirtySegments` / `xmlDraft` 状态，零丢稿。
2. **向后兼容 API 契约**：`TranslationReviewSiblingView` 新增的 `aiVerdict?`、`ditaOtStatus?`、`reviewerId?` 均为可选字段，不涉及 SQLite Schema 迁移，旧客户端与离线演示模式兼容运行。
3. **RTL 与无障碍语义**：保留 `sourceDir`/`targetDir`、`dir`/`lang` 在所有双语内容容器中的精确标注；UI 壳层、工具条与编辑面板 chrome 恒定 `dir="ltr"`。
4. **双语零硬编码**：全部新增与修改文案严格成对写入 `apps/web/src/i18n/messages/zh-CN/translation.ts` 与 `en/translation.ts`，通过 `i18n-parity.test.ts` 与 `no-hardcoded-cjk.test.ts` 校验。
5. **同构与 `nodeType` 约束**：不向 `@dita/core` 引入 Node 依赖，不新增 `instanceof slimdom.*` 检查。

---

## 5. 分模块详细实施方案

### Module 1：后端审校队列元数据轻量增强（`@dita/api`）

#### [MODIFY] `apps/api/src/modules/translation/types.ts`
扩展 `TranslationReviewSiblingView`，新增三个可选字段：

```ts
export interface TranslationReviewSiblingView {
  itemId: string;
  jobId: string;
  sourcePath: string;
  targetPath: string;
  status: TranslationItemStatus;
  qaErrorCount: number;
  qaWarningCount: number;
  /** Phase 22 — optional quality & ownership signals for the review queue rail. */
  aiVerdict?: TranslationAiReviewReport['verdict'] | null;
  ditaOtStatus?: TranslationDitaOtStatus | null;
  reviewerId?: string | null;
}
```

#### [MODIFY] `apps/api/src/modules/translation/review-apply-service.ts`
在 `reviewSiblingView()` 中复用已导入的 `parseAiReviewReport` / `parseDitaOtItemReport` 直接从已查询的 `row` 投影字段：

```ts
private reviewSiblingView(
  row: TranslationItemRow,
  qaReport: TranslationQaReport | null = parseQaReport(row.qaReportJson),
): TranslationReviewSiblingView {
  const aiReview = parseAiReviewReport(row.aiReviewJson);
  const ditaOt = parseDitaOtItemReport(row.ditaOtReportJson);
  return {
    itemId: row.id,
    jobId: row.jobId,
    sourcePath: row.sourcePath,
    targetPath: row.targetPath,
    status: row.status as TranslationItemStatus,
    qaErrorCount: qaReport?.errorCount ?? 0,
    qaWarningCount: qaReport?.warningCount ?? 0,
    aiVerdict: aiReview?.verdict ?? null,
    ditaOtStatus: ditaOt?.status ?? null,
    reviewerId: row.reviewerId ?? null,
  };
}
```

#### [MODIFY] `apps/api/test/translation-review-and-strict.test.ts`
补充接口返回断言，验证 `siblings` 条目携带 `aiVerdict`、`ditaOtStatus` 与 `reviewerId`。

---

### Module 2：前端类型与全站统一审校语义表（`@dita/web`）

#### [MODIFY] `apps/web/src/services/translation-api.ts`
同步 `TranslationReviewSiblingView` 的 `aiVerdict?`、`ditaOtStatus?`、`reviewerId?` 定义。

#### [MODIFY] `apps/web/src/translation/review/review-shared.ts`
1. **统一 `CHANGE_TONE` 对齐翻译中心（`TranslationFileInspectorDrawer`）**：
   ```ts
   export const CHANGE_TONE: Record<string, string> = {
     added: 'border-emerald-200 bg-emerald-50 text-emerald-700',
     modified: 'border-amber-200 bg-amber-50 text-amber-800',
     deleted: 'border-rose-200 bg-rose-50 text-rose-700',
     protected: 'border-violet-200 bg-violet-50 text-violet-700',
     unchanged: 'border-slate-200 bg-slate-50 text-slate-500',
   };
   ```
2. **统一 `ITEM_TONE`**：`approved_draft` 统一为靛蓝（`border-indigo-200 bg-indigo-50 text-indigo-800`），与翻译中心 `draft_ready` 保持一致。
3. **新增共享类型与纯函数**：
   - `export type ReviewInspectorTab = 'quality' | 'glossary' | 'info';`
   - `export type QueueFilterMode = 'all' | 'pending' | 'mine';`
   - `hasSiblingQualityAlert(entry: TranslationReviewSiblingView): boolean`
   - `formatStructuralBreadcrumb(structuralPath: string): string[]`（将 `/task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]` 转为 `['task', 'taskbody', 'steps', 'step', 'cmd']`）。

---

### Module 3：顶栏、左栏队列、只读条、文档控制条、底栏与标准弹窗

#### [MODIFY] `apps/web/src/translation/review/ReviewHeader.tsx`
重构为与 `WorkbenchHeader` / `TranslationCenterPage` 严格一致的**单行 `h-12` 三段式 Tailwind 顶栏**（彻底移除 `.review-subbar`）：
- **左区（`flex min-w-0 flex-1 items-center gap-2`）**：
  - 当 `!queueOpen` 且 `siblings.length > 0` 时显示对称的左栏展开按钮（`<PanelLeft />`，`data-testid="review-expand-queue"`）。
  - 返回翻译中心按钮（`ArrowLeft`）+ `h-5 w-px bg-slate-200` 分隔线 + `h-7 w-7 rounded-lg bg-slate-900 text-white` `Languages` 图标块。
  - 两行紧凑标题上下文：
    - 第一行：语言对微胶囊（`zh-CN → en-US`，目标语复用翻译中心 `bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-200/80`）+ 目标文件名 + 状态胶囊（`data-testid="review-item-status"`）+ 未保存胶囊（`data-testid="review-dirty-pill"`）+ 只读胶囊（`data-testid="review-readonly-pill"`）。
    - 第二行：`sourcePath → targetPath` 单行截断（`font-mono text-[10.5px] text-slate-400`）。
- **中区（居中视觉焦点，复刻 `WorkbenchHeader` 分段模式切换器）**：
  - `rounded-lg border border-slate-200 bg-slate-100/90 p-0.5`，4 枚带 `lucide-react` 图标的分段按钮（`Columns2` 左右对照 / `AlignJustify` 双语交错 / `BookOpen` 沉浸对照 / `FileDiff` XML 对比），保持 `data-testid="review-view-${id}"` 与 `aria-pressed`。
- **右区（`flex flex-1 shrink-0 items-center justify-end gap-1.5`）**：
  - **状态驱动交付区**（保留 `data-testid="review-save"`、`review-apply-draft`、`review-checkin"` 与 `data-step` / `data-step-state` 属性）：
    - `dirty`：主 CTA（`bg-blue-600 text-white`）为「保存修订」；次按钮为「应用草稿」「签入…」。
    - `!dirty && !draftApplied`：主 CTA 为「应用草稿」；次按钮为「签入…」（干净态不占位渲染置灰保存按钮）。
    - `!dirty && draftApplied`：主 CTA 为「签入…」；次按钮为「在编辑器打开」（`data-testid="review-open-target-editor"`）及刷新草稿轻量按钮。
    - `checked_in`（只读态）：绿色「已签入 `<hash>`」胶囊 +「在编辑器打开」+ 若有下一待审文件则显示蓝色主 CTA「下一待审文件 →」（`data-testid="review-next-after-apply"`）。
  - 系统工具簇：补齐 `<DesktopSettingsButton />` + `<SessionSettingsMenu />`。
  - 仅在 `!inspectorOpen` 时渲染对称的右栏检查器展开按钮（`<PanelRightOpen />`，含问题计数小红/黄点，`data-testid="review-toggle-inspector"`）。

#### [NEW] `apps/web/src/translation/review/ReviewQueueSidebar.tsx`
左侧可折叠「待审文件队列栏」（样式对齐 `LeftSidebar` + `TranslationLineageSidebar`）：
- **顶栏**：标题「审校队列」+ 进度统计（`i / N`）+ 唯一收起按钮 `<PanelLeftClose />`（`data-testid="review-collapse-queue"`）。
- **筛选区**：路径搜索框 + 三态紧凑筛选胶囊（`全部` / `未签入` / `指派给我`）。
- **列表区**（`dita-scroller flex-1 overflow-y-auto p-1.5 space-y-1`）：文件名、目录路径、状态微胶囊、质量告警点（QA 错/警、AI `revise`/`error`、DITA-OT `failed`）；当前项 `border-blue-200 bg-blue-50/80 ring-1 ring-inset ring-blue-200/70`；切换经未保存守卫保护。
- **底部翻页条**：紧凑 `上一篇 (Alt+←)` / `下一篇 (Alt+→)`（保持 `data-testid="review-prev-item"` / `review-next-item"`）。

#### [NEW] `apps/web/src/translation/review/ReviewReadOnlyBanner.tsx`
对齐 `ReadOnlyBanner.tsx` 规范的条件提示条（仅在 `!editable` 或存在 `actionError` / `actionMessage` 时渲染于中栏顶部）：
- 他人持锁：`border-rose-200 bg-rose-50/90 text-rose-900`（`ShieldAlert` + 持锁人）；
- 已签入只读：`border-emerald-200 bg-emerald-50/90 text-emerald-900`（`CheckCircle2` + 打开目标编辑器/下一待审快捷按钮）；
- 无审校权限：`border-slate-200 bg-slate-100/90 text-slate-700`（`EyeOff`）；
- 瞬时操作错误/应用提示（`data-testid="review-error"` / `review-message"`）以简洁可关闭的 inline alert 条呈现。

#### [MODIFY] `apps/web/src/translation/review/SegmentFilterBar.tsx`
重构为严格内嵌中栏的 **L2 文档控制条**（白底细底边 `border-b border-slate-200 bg-white px-3 py-1.5`）：
- **左侧**：4 枚句段筛选胶囊（全部 / 有变更 / QA 问题 / 已编辑，统一圆角与 `font-mono tabular-nums` 计数，保持 `data-testid="review-filter-*"`）。
- **右侧**：
  - 视图专属控件：`TagModeSwitch`（非 `xmlDiff` / `hoverReading`）、交错顺序切换（`stacked`）、主语言切换（`hoverReading`）；
  - 分隔线 + 极简锁状态图标按钮（`data-testid="review-lock"`，点击跳转检查器「信息」Tab）；
  - **统一质量门禁胶囊**（`data-testid="review-quality-pill"`，样式对齐 `WorkbenchHeader` 问题诊断胶囊）：聚合实时 QA、AI 审校与 DITA-OT 结论，有错误红底、仅警告黄底、全通过绿底，点击展开检查器并直达「质量门禁」Tab。

#### [NEW] `apps/web/src/translation/review/ReviewStatusBar.tsx`
对齐 `BreadcrumbBar.tsx`（`flex h-7 shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-3 text-[11px] text-slate-600`）：
- **左侧**：当前选中句段标签徽标 + DITA 结构路径面包屑（`task › steps › step › cmd`）+ 句段进度（`data-testid="review-segment-progress"`）。
- **右侧**：快捷键轻提示（`Alt+↑/↓ 切段 · Alt+←/→ 切篇 · ⌘S 保存`）+ 无损 XML 校验绿标 `<ShieldCheck />`。

#### [NEW] `apps/web/src/translation/review/ReviewDialogs.tsx`
两个与主工作台模态弹窗视觉 1:1 对齐、且 jsdom 友好的标准对话框（`fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-4` + `rounded-xl border border-slate-200 bg-white shadow-2xl`，支持 `Esc` 与背景点击关闭）：
1. **`ReviewCheckinDialog`**：
   - `GitCommitHorizontal` 图标标题栏 + 目标路径/分支标识；
   - 非阻塞 QA/AI/DITA-OT 告警摘要条（存在告警时）；
   - 自动预填默认提交说明（`chore(i18n): review <basename>`，自动聚焦并支持 `Cmd/Ctrl+Enter` 提交）；
   - 勾选框：**「签入后自动打开下一个待审文件」**（有下一待审项时默认勾选，`data-testid="review-checkin-auto-next"`）；
   - 取消 + 确认签入按钮（`data-testid="review-checkin-confirm"`）。
2. **`ReviewUnsavedDialog`**：
   - 视觉 1:1 复刻 `UnsavedChangesDialog.tsx`（`AlertTriangle` 琥珀图标 + 保存并切换 / 放弃改动并切换 / 取消，保留既有 `data-testid`）。

---

### Module 4：右侧 3-Tab 可拖拽调宽检查器

#### [MODIFY] `apps/web/src/translation/review/ReviewInspectorPanel.tsx`
重构为与 `TopicInspector` / `TranslationFileInspectorDrawer` 一致的面板架构：
- **左缘拖拽调宽把手**：宽度区间 `300px–560px`（默认 `340px`，持久化键 `ditaeditor.review.inspector.width`），`<1024px` 自动切换为全高右侧滑出抽屉 + 半透明遮罩。
- **统一浅灰顶置 Tab 栏**（`border-b border-slate-200 bg-slate-100/90 px-2 py-1.5`）：
  - **Tab 1：`质量门禁` (`quality`)**：`ShieldCheck` + 红/黄问题计数微标；
  - **Tab 2：`术语` (`glossary`)**：`BookMarked` + 命中数微标；
  - **Tab 3：`信息` (`info`)**：`Info`；
  - 最右侧唯一收起按钮：`<PanelRightClose />`（对齐 `TopicInspector.tsx`）。
- **Tab 1「质量门禁」**：
  - 顶部 3 格紧凑总览卡片（实时 QA / AI 审校 / DITA-OT），零问题区块默认紧凑折叠；
  - 实时 QA 问题卡片：点击定位并激活对应句段编辑；
  - AI 审校报告：展示结论徽标、模型/轮次、摘要与问题列表；每条问题卡新增 **「按建议 AI 润色」** 按钮（`data-testid="review-ai-issue-refine-${index}"`），调用 `onRefineWithAiIssue(issue)` 跳转该段并预填润色指令（不自动发请求）；
  - DITA-OT 严格校验：展示状态、修复标记、诊断明细与 `重新运行严格校验` 按钮（保留 `data-testid="review-rerun-strict"`）。
- **Tab 2「术语」**：命中术语白底圆角卡片 + 禁译/禁用标记 + 一键插入当前编辑句段（保留 `data-testid="review-glossary-hits"` 与 `review-insert-${termId}`）。
- **Tab 3「信息」**：审阅人指派（`<select data-testid="review-assign-reviewer">` 或只读胶囊）、Phase 13 锁详情、语言对/分支/源与目标完整路径、`在目标编辑器中打开` 按钮。

---

### Module 5：四审校视图视觉精修、XML `MergeView` 升级与 CSS 瘦身

#### [MODIFY] `apps/web/src/translation/review/SideBySideView.tsx`
- 中栏 `bg-slate-100/90` 底面上收敛为**专业 CAT 三列紧凑白纸网格**（`mx-auto my-2.5 w-full max-w-[1140px] rounded-xl border border-slate-200/90 bg-white shadow-sm overflow-hidden`）：`92px 左侧元信息槽 | 源文 | 译文`；
- 吸顶列头明确标注语言代码（`#` / `源语言 zh-CN` / `目标语言 ru-RU`），支持**语系自适应默认列宽比**（CJK → 字母语系默认 `42% / 58%`，反向 `58% / 42%`，同语系 `50% / 50%`）及**可拖拽列头中缝**（`30%–70%`，持久化至 `ditaeditor.review.split`，双击重置）；
- 行号 `#N`、变更标签、脏点与 `<tag>` 统一收进左侧 `92px` 槽（并配 `3px` 左侧变更色条），使左右正文**顶边基线绝对齐平**；译文侧取消中缝后的重复嵌套缩进，空闲态行内操作浮于右上角（编辑态切回流式避免遮挡）；整行悬停统一蓝底带辅助横扫对照；
- `unchanged` 变更标签默认弱化降噪（仅悬停或选中时显色）；保留全部既有 `data-testid` 与 RTL `dir`/`lang`。

#### [MODIFY] `apps/web/src/translation/review/StackedBilingualView.tsx`
- 收进居中圆角白纸容器（`mx-auto my-3 w-full max-w-[860px] rounded-xl border border-slate-200/90 bg-white shadow-sm`，块内 `padding: 0.9rem 2rem` 对齐主编辑器纸面留白）；统一色标与激活态，并补齐行内 AI 润色 / XML 快捷入口。

#### [MODIFY] `apps/web/src/translation/review/HoverReadingView.tsx`
#### [MODIFY] `apps/web/src/translation/review/VisualDocumentReadingCanvas.tsx`
- 保持 Phase 21 ProseMirror 只读真文档、图片回退与语义叠加层逻辑不变；
- 画布外底色统一 `bg-slate-100/90`，`.review-reading-paper` 与大纲回退 `.review-reading` 均采用与主可视化编辑器一致的**圆角白纸卡片**（`#ffffff` + `1px` 细边 + 轻阴影 + 纸面内边距），与桌面清晰分层；悬浮对照卡与钉选编辑 Popover 对齐全站圆角、阴影、蓝灰边框与图标尺度。

#### [MODIFY] `apps/web/src/translation/review/XmlDiffView.tsx`
基于现有 `@codemirror/merge` (`MergeView`) + `@codemirror/lang-xml` + `@dita/core` `checkXmlWellFormed()` 重构：
- 顶部紧凑工具条：`基线 XML (T0, 只读)` vs `译文 XML (T1, 可编辑/只读)` 标题、**「折叠未变更行」** 开关（`data-testid="review-xml-collapse-unchanged"`）、实时 `checkXmlWellFormed(xmlDraft)` 状态胶囊（绿/红 + 行列定位，`data-testid="review-xml-wellformed"`）；
- 主对比区实例化 `MergeView`：左侧 `a` 只读带 XML 语法高亮与行号；右侧 `b` 根据 `editable` 控制可编辑态，配置 `history()`、`defaultKeymap`、`historyKeymap`、`EditorView.updateListener`（带防循环外部值同步）实时驱动 `onXmlDraftChange`；卸载时可靠调用 `merge.destroy()`。

#### [MODIFY] `apps/web/src/styles/translation-review.css`
大幅瘦身（预计从 2,318 行缩减至 ~900 行以内）：
- 移除被 Tailwind 取代的壳层、顶栏、子栏、筛选栏、按钮、分段器、切换器、检查器、弹窗、签入条与 XML 文本框 BEM 规则（以及未定义的 `--review-canvas` 与硬编码 `ui-monospace`）；
- 保留并校准 DITA 正文块排版（`.review-prose*`、`.review-indent-*`）、行内渲染语义与测试钩子（`.review-inline-*`、`.review-glossary-mark`、`.review-tag`）、段编辑与 QA 修复盒（`.review-segment-editor*`、`.review-qa-box*`、`.review-refine*`）、以及 Phase 21 沉浸纸面装饰（`.review-reading*`、`.review-doc-seg`、`.review-hover-card--anchored`、`.review-pinned-popover`）；
- 将沉浸纸面的 Teal (`#0d9488`) 悬停/钉选高亮统一替换为全站 **Blue (`rgba(37, 99, 235, 0.06 / 0.12)`)**，未保存左侧饰线替换为 **Amber (`#f59e0b`)**。

---

### Module 6：页面状态协调器重构（`BilingualReviewPage.tsx`）

#### [MODIFY] `apps/web/src/translation/BilingualReviewPage.tsx`
- 根节点切换为 `flex h-screen min-h-0 flex-col overflow-hidden bg-slate-100/90 text-slate-900`（保留 `data-testid="bilingual-review-page"`）；
- 持久化面板状态：`ditaeditor.review.queue`（单文件或 `<1280px` 默认折叠）、`ditaeditor.review.inspector`、`ditaeditor.review.inspector.width`、`ditaeditor.review.view`；
- 检查器智能默认 Tab：有 QA/AI/DITA-OT 问题 → `'quality'`，否则有命中术语 → `'glossary'`，全无 → `'info'`；
- 新增 `openInspectorTab(tab)`、`refineWithAiIssue(issue)`、以及支持 `autoNext` 的 `checkIn(message, autoNext)`（签入成功后自动跳转下一待审文件或刷新当前已签入态）；
- 完整保留 `Cmd/Ctrl+S`、`Esc`、`Alt+↑/↓`、`Alt+←/→` 快捷键与 `beforeunload` 未保存守卫。

---

### Module 7：中英双语国际化与回归测试

#### [MODIFY] `apps/web/src/i18n/messages/zh-CN/translation.ts`
#### [MODIFY] `apps/web/src/i18n/messages/en/translation.ts`
成对补充队列栏、检查器 3 Tab、统一质量门禁胶囊、AI 审校「按建议 AI 润色」、签入弹窗预填文案与自动进下一篇、XML 对比折叠未变更行与良构提示、底栏快捷键提示等全部双语键。

#### [MODIFY] `apps/web/test/review-step-handoff.test.tsx`
#### [MODIFY] `apps/web/test/bilingual-review-redesign.test.tsx`
同步更新涉及旧 3 按钮顶栏/内联签入条/旧 BEM 类的测试断言，并新增覆盖左栏队列筛选、3-Tab 检查器跳转、AI 审校一键转入润色、签入弹窗自动跳转下一篇与 `XmlDiffView` 良构提示的回归测试。

---

## 6. 验证与验收计划

### 自动化验证
```bash
# 定向单测与双语契约守护
pnpm --filter @dita/api test -- test/translation-review-and-strict.test.ts
pnpm --filter @dita/web test -- test/bilingual-review-redesign.test.tsx test/review-step-handoff.test.tsx test/phase16-translation-ui.test.tsx test/i18n-parity.test.ts test/no-hardcoded-cjk.test.ts

# 全仓构建、类型检查与全量回归
pnpm -r build && pnpm -r typecheck && pnpm -r test

# 代码知识图谱增量更新
graphify update .
```

### 人工验收清单
1. **壳层与响应式（1440px / 1280px / 900px）**：无外层双滚动条，三栏独立流畅滚动；左右面板折叠/展开按钮严格对称；拖拽调宽检查器刷新后记忆生效；单文件或 `<1280px` 左队列默认折叠。
2. **顶栏与两层结构对齐**：L1 顶栏单行 `h-12`，4 视图分段切换居中对齐，桌面端展示 `<DesktopSettingsButton />`；L2 文档条严格内嵌中栏不跨栏。
3. **四视图体验**：左右对照/双语交错白纸容器连贯、色标与翻译中心一致；沉浸对照高亮已统一为 Blue/Amber；XML 对比使用 CodeMirror 6 `MergeView` 支持语法高亮、折叠未变更行、右侧原地编辑与实时良构校验。
4. **检查器 3-Tab 与 AI 快捷修复**：点击 L2 质量胶囊直达「质量门禁」Tab；AI 审校卡片「按建议 AI 润色」自动跳转并预填指令；「信息」Tab 可指派审阅人、查锁并跳转目标编辑器。
5. **交付闭环与守卫**：完整走通 `编辑 → 保存修订 → 应用草稿 → 签入弹窗（勾选自动进下一篇）`；未保存切篇弹出标准确认弹窗；他人持锁与 `checked_in` 态展示 `ReadOnlyBanner` 风格提示条。
