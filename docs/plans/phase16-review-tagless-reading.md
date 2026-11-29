# Phase 16 补充方案：双语审校台「无标签」阅读体验对齐

> **状态**：✅ 已实现（全工作区 `pnpm -r build && pnpm -r typecheck && pnpm -r test` 全绿）
> **上游基线**：[phase16-translation-center-ux.md](./phase16-translation-center-ux.md)、[phase16-bilingual-review-ux.md](./phase16-bilingual-review-ux.md)、[workbench-ux-architecture.md](../design/workbench-ux-architecture.md)
> **覆盖范围**：`@dita/web` 双语审校台（`BilingualReviewPage` / `ReviewHeader` / `SegmentFilterBar` / `HoverReadingView` / `SideBySideView` / `StackedBilingualView` / `DitaInlineRenderer` / `RichInlineSegmentEditor`）、标签显示模式共享模块与 `translation-review.css`

---

## 1. 背景

主编辑工作台早已确立一条自适应规则（[workbench-ux-architecture.md](../design/workbench-ux-architecture.md) §「阅读态与编辑态自适应」）：

> **只读模式默认 `none`（无标签）**，**编辑模式默认 `tags`（仅标签）**；两套偏好分别持久化到 `localStorage`
> （`ditaeditor.tagDisplayMode.readOnly` / `ditaeditor.tagDisplayMode.edit`）。

落地位置：`apps/web/src/store/editor-store/initial-state.ts`（`readOnlyTagDisplayMode` 默认 `'none'`）与 `apps/web/src/App.tsx`（`canEdit ? editTagDisplayMode : readOnlyTagDisplayMode`）。

**双语审校台是纯只读阅读/审校场景，却没有接入这条规则**：它另造了一个布尔开关 `showTags`（「显示标签」），默认关闭，且沉浸视图的块标签芯片始终在 DOM 中。结果是：同一篇 DITA 内容，在编辑器里是干净文档，切到审校台立刻多出一层标签噪音与不一致的语义。

### 1.1 现状差距

| # | 位置 | 现状 | 编辑器「无标签」 |
| :-- | :--- | :--- | :--- |
| 1 | `review-shared.ts` / `BilingualReviewPage.tsx` | `showTags: boolean` + 单个「显示标签」胶囊 | `TagDisplayMode` 三态：`无标签 / 标签 / 含属性`，只读/编辑分开持久化 |
| 2 | `HoverReadingView.tsx` | 每块左侧始终渲染 `<span class="review-tag"><p></span>`，仅用 `opacity` 0→1 悬停浮现 | `none` 下标签装饰完全不渲染，只保留语义提示（Prerequisites / Context / Result） |
| 3 | `DitaInlineRenderer.tsx` | 徽标只输出 `<tag>`，无法表达属性 | `full` 输出 `<topichead navtitle="…">` 形式 |
| 4 | `RichInlineSegmentEditor.tsx` | 宿主写了 `data-show-tags`，但 `translation-review.css` 无任何规则或插件消费 | 标签模式在真正输入的编辑器里同样生效 |
| 5 | `HoverReadingView.tsx` | 只应用 `typography.rowClassName`，`typography.indent` 计算后从未使用 | 按 `structuralPath` 真实嵌套缩进 |
| 6 | `dita-block-typography.ts` / `translation-review.css` | `.review-prose--li::before` 无条件输出 `•`（`<ol>` 也是）；`<step>/<cmd>` 无序号；`entry/row/table` 被拍平成独立段落；标题也是 `<p>` | 真实 `<ul>/<ol>/<dl>/<table>` 与 `<h1>/<h2>` 语义 |

> 结论：不是「要不要一致」的问题，而是**审校台漏接了既有的只读阅读规则**，同时沉浸视图的文档结构还原不足。

---

## 2. 核心设计决策

| # | 设计维度 | 确认方案 | 理由 |
| :-- | :--- | :--- | :--- |
| 1 | **标签披露模型** | 删除审校台私有的 `showTags: boolean`，改用编辑器同款 `TagDisplayMode`（`none / tags / full`），复用 `TagModeSwitch` 控件与 `visual.tagMode.*` 文案 | 单一词汇、单一控件、单一默认值，避免两套开关继续漂移 |
| 2 | **偏好归属** | 审校台读写 editor-store 的**只读槽位**（`readOnlyTagDisplayMode` / `setTagDisplayMode(mode, 'readOnly')`，键 `ditaeditor.tagDisplayMode.readOnly`） | 审校台属于只读阅读面；一处切换另一处立即一致，符合「读者看干净页面」的既有规则 |
| 3 | **无标签 ≠ 无信号** | `none` 下 gutter 不渲染标签芯片，改为渲染状态点（changeKind / QA / dirty / protected） | 编辑器 `none` 模式仍保留 profiling 徽标与结构诊断；「干净」不能以牺牲可审校性为代价 |
| 4 | **文档结构还原** | 新增纯函数 `buildReadingOutline(segments)`，按 `structuralPath` 建路径树，沉浸视图递归渲染真实列表/步骤/定义列表/表格/标题 | `segments` 是扁平叶子，只有 `structuralPath` 保留容器信息；集中一处派生，避免各视图各写一套 |
| 5 | **叶子锚点不变** | 每个叶块继续携带 `data-testid="review-row-<segmentId>"`、`data-editing`、悬停与钉住交互 | `scrollToRow()`、QA 跳转、既有回归测试全部不破 |
| 6 | **表格保守降级** | 完整行时用 `entry` 的 `namest/nameend/morerows` 还原 `colspan/rowspan`；跨 `tgroup` 或过滤后行不完整时回退现有行式渲染 | 与编辑器 `hasMultipleTgroups()` 的保守策略同源，避免造出错误表格 |
| 7 | **不嵌入只读 VisualEditor** | 不做 PM→segment 位置映射 | 需与逐段 dirty/QA 叠层、双语对照机制共存，投入产出不成立 |

---

## 3. 实施范围

### 3.1 P0 · 统一标签披露模型

1. **共享词汇模块**（新增 `apps/web/src/editor/visual/tag-display-mode.ts`）
   - 导出 `TagDisplayMode`、`TAG_DISPLAY_MODE_STORAGE_KEYS`、`readTagDisplayMode()`、`persistTagDisplayMode()`。
   - `store/editor-store/types.ts` 与 `initial-state.ts` 改为从该模块 re-export，删除本地副本，保证编辑器与审校台共用同一份类型与键。

2. **审校台接线**
   - `BilingualReviewPage.tsx`：删除 `showTags` state，改为读 `useEditorStore((s) => s.readOnlyTagDisplayMode)`，写入 `setTagDisplayMode(mode, 'readOnly')`。
   - `setTagDisplayMode` 增加 `{ silent?: boolean }`，审校台传 `silent`，避免污染返回编辑器后的底栏 `statusMessage`。
   - `SegmentFilterBar.tsx`：用 `TagModeSwitch` 替换「显示标签」胶囊；`xmlDiff` 视图下不渲染（该视图自带 XML）。

3. **三态贯通渲染层**
   - `review-shared.ts`：`SegmentListProps.showTags: boolean` → `tagMode: TagDisplayMode`。
   - `DitaInlineRenderer.tsx`：入参改 `tagMode`；`tags` 输出 `<tag>`，`full` 从 `node.attributes` 输出 `<tag attr="…">`；`none` 保持零徽标。
   - `HoverReadingView.tsx` / `SideBySideView.tsx` / `StackedBilingualView.tsx` / `SegmentEditorPanel.tsx` / `InlineAiRefinePopover.tsx`：全部改传 `tagMode`。
   - `HoverReadingView.tsx`：`none` 时**不渲染** gutter 标签（不是透明度），`tags` 显示 `<p>`，`full` 显示 `<p id="…">`。
   - `RichInlineSegmentEditor.tsx`：用一条轻量 ProseMirror 装饰插件让 `tagMode` 生效（复用 `editor/visual/decorations/tag-dom.ts` 的 `createOxygenTagDom`）；删除无消费者的 `data-show-tags`。

4. **无标签下的状态信号**
   - `HoverReadingView` gutter 在 `none` 下渲染：改动色点（`CHANGE_TONE`）、QA 计数点、dirty 点、protected 标记。

### 3.2 P1 · 沉浸视图还原为连续文档

1. **新增纯函数** `apps/web/src/translation/review/reading-outline.ts`

   ```ts
   type ParsedPathStep = { tag: string; index: number };
   type ReadingNode =
     | { kind: 'leaf'; segment: TranslationSegmentReviewView; role: BlockRole; key: string }
     | { kind: 'group'; tag: string; key: string; children: ReadingNode[] };
   export function buildReadingOutline(segments: TranslationSegmentReviewView[]): ReadingNode[];
   ```

   规则（依据 `packages/dita-core/src/translation/segment-extractor.ts` 的 `TRANSLATABLE_BLOCK_TAGS`：容器本身不产生 segment，只存在于 `structuralPath`）：

   | structuralPath 容器 | 渲染 | 备注 |
   | :--- | :--- | :--- |
   | `ul` / `sl` | `<ul>` | `li` / `sli` → `<li>` |
   | `ol` | `<ol>` | 自动序号，修正「`<ol>` 里也显示 `•`」 |
   | `steps` / `substeps` / `step` | `<ol class="review-reading__steps">` + `<li>` | `cmd` 为步骤正文 |
   | `dl` | `<dl>` | `dt` / `dd` 叶子分别落 `<dt>` / `<dd>` |
   | `section` / `example` / `body` / `conbody` / `taskbody` / `topicmeta` | 透明 `<div>` | 只提供缩进层级 |
   | `table` / `tgroup` / `thead` / `tbody` / `row` | `<table>` 系列 | 完整行才还原，否则整表回退行式 |
   | 属性段（路径以 `/@navtitle` 结尾） | 叶子 | 落在拥有元素位置，不参与容器嵌套 |
   | protected 整段（`elementTag` 本身是容器） | 叶子 | 不展开 |

2. **渲染层**
   - `HoverReadingView` 用递归渲染替换 `segments.map`；叶子保留 `review-row-<id>` 与全部交互。
   - 标题使用 `<h2>` / `<h3>`（页面本身已有 `<h1>`，文档标题从二级开始），补语义与可访问性。
   - 缩进由真实容器嵌套（`ul > li > ul`）提供，不再叠加 `typography.indent` 的数值缩进，避免双重缩进。
   - 过滤器作用在叶子上，空分组折叠，不产生空 `<ul>`。

3. **样式**
   - `translation-review.css` 新增 `.review-reading__list / __steps / __dl / __table / __marker`，沿用既有 `review-prose--*` 色板，不引入新色。
   - 表格按 `entry` 一格渲染为真实 `<table>`，自动列对齐；`colspan/rowspan` 与跨 `tgroup` 不做还原（文本不丢，仅合并单元格按独立单元格展示）。

4. **实现过程中的取舍（与初稿的差异）**
   - 侧栏 `左右对照 / 双语交错` 的行头标签芯片同样跟随三态：`none` 下隐藏 `<p>` 芯片，但**属性段（`@navtitle`）保留**——它说明"正在翻译什么"，属于语义而非标签装饰。
   - 沉浸视图的 `none` 模式 gutter 改为状态点（改动 / QA / 未保存 / 只读），实现「无标签 ≠ 无信号」。

---

## 4. 文件改动清单

| 类型 | 文件 |
| :--- | :--- |
| 新增 | `apps/web/src/editor/visual/tag-display-mode.ts` |
| 新增 | `apps/web/src/translation/review/reading-outline.ts` |
| 新增 | `apps/web/test/reading-outline.test.ts` |
| 修改 | `apps/web/src/store/editor-store/types.ts`、`initial-state.ts`、`slices/editor-sync.ts` |
| 修改 | `apps/web/src/translation/BilingualReviewPage.tsx`、`review/review-shared.ts`、`review/SegmentFilterBar.tsx`、`review/DitaInlineRenderer.tsx`、`review/HoverReadingView.tsx`、`review/SideBySideView.tsx`、`review/StackedBilingualView.tsx`、`review/SegmentEditorPanel.tsx`、`review/InlineAiRefinePopover.tsx`、`review/RichInlineSegmentEditor.tsx` |
| 修改 | `apps/web/src/styles/translation-review.css` |
| 修改 | `apps/web/test/bilingual-review-redesign.test.tsx`、`apps/web/test/phase16-translation-ui.test.tsx` |

---

## 5. 测试与验收

### 5.1 新增

- `reading-outline.test.ts`：嵌套 `ul/ol`、`steps`、`dl`、属性段、protected 段、筛选后子集（不产生空分组）、map 元数据降级。
- `bilingual-review-redesign.test.tsx`：沉浸视图渲染 `<ul><li>` / `<ol>` 序号 / `<h2>`；`tagMode='none'` 无 `.review-tag`，`tags` 有，`full` 带属性；单段 ProseMirror 编辑器在 `tags` 下出现 Oxygen chevron。
- 页面级：筛选栏切换三态 → `useEditorStore.getState().readOnlyTagDisplayMode` 同步，且写入 `ditaeditor.tagDisplayMode.readOnly`。

### 5.2 需要更新的既有断言

- `phase16-translation-ui.test.tsx`：属性段的 `<topichead @navtitle>` 标签保持可见（语义例外），无需切换模式；新增「点击文件路径打开审校中心」断言。
- `bilingual-review-redesign.test.tsx`：`review-toggle-tags` 由二态改三态断言（改为对 `TagModeSwitch` 的 `select` 设值）。

### 5.3 验收命令

```bash
pnpm -r build && pnpm -r typecheck && pnpm -r test
graphify update .
```

---

## 6. 非目标

- 不把 `review.proposedXml` 嵌入只读 `VisualEditor` 追求像素级一致。
- 不在本方案内重做悬停对照卡片的定位（`position: absolute` 覆盖正文 → 右侧预留栏 / 块下原位展开留待后续）。
- 不改 `SegmentEditorPanel` 的「富文本 / XML」双模逻辑，只让 `tagMode` 在其中生效。

---

## 7. 附带修复：翻译中心文件列表

同批次一并交付的两个小改动（`TranslationFilesTab`）：

1. **文件路径可点击进入审校**：有活跃翻译项的行的 `sourcePath` 改为按钮（`data-testid="translation-file-open-review-<fileId>"`），单击直接打开双语审校中心；无活跃项的行保持纯文本，避免给出无效入口。
2. **列宽收敛**：`colgroup` 由 `w-24 / w-40 / w-32 / w-60` 调整为 `5.5rem / 9.5rem / 7.5rem / 13rem`，路径列独占剩余宽度；表格加 `min-w-[60rem]`，窄视口交给 `.dita-scroller` 横向滚动，而不是把六列压成不可读的窄条。

