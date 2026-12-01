# Phase 21：双语审校「沉浸对照」复用可视化编辑器无标签渲染

> **状态**：✅ 已实现  
> **关联阶段**：
> - [Phase 16：多语言翻译、增量同步、翻译队列、术语库与 AI 协同工作台](./phase16-translation.md)
> - [Phase 16 补充：双语审校多视图对照、无损行内富文本编辑与连续审校重构](./phase16-bilingual-review-ux.md)
> - [Phase 16 补充：双语审校台「无标签」阅读体验对齐](./phase16-review-tagless-reading.md)
> - [Phase 20：翻译中心信息架构重构、变更点洞察与全 Tab 快速阅览工作台](./phase20-translation-center-ia-redesign.md)
> - [工作台信息结构与交互设计规范](../design/workbench-ux-architecture.md)
>
> **覆盖范围**：`@dita/core`（ProseMirror `structuralPath` 精确索引）、`@dita/api`（语义叠加层按需自动根 Map 解析）、`@dita/web`（`HoverReadingView` / `VisualDocumentReadingCanvas` / `SegmentFilterBar` / `BilingualReviewPage` / `DitaImageNodeView` 图片回退 / 请求级 scope 透传与 `translation-review.css`）

---

## 1. 背景与问题诊断

在 [Phase 16 补充方案](./phase16-review-tagless-reading.md) 中，为快速消除双语审校台的标签噪音，沉浸视图（`HoverReadingView.tsx`）采用了基于扁平 `segments` 列表通过 `buildReadingOutline()` 反推简化 HTML 骨架的折中方案（当时刻意未嵌入只读 ProseMirror 文档渲染）。

在真实翻译审校场景中，用户切换到 **「沉浸对照」** 的核心诉求是**直接看到与主编辑器「无标签」模式完全一致的译后真实排版效果**。基于 `segments` 反推骨架的方案暴露出明显体验落差：

| # | 视觉 / 语义维度 | 现有「沉浸对照」（`buildReadingOutline`） | 主编辑器「无标签」模式（`dita-paper dita-tag-mode-none`） |
| :-- | :--- | :--- | :--- |
| 1 | **画布与排版基调** | 48rem 纯流式列 + 左侧 5rem 悬停 gutter | 880px 白色纸张画布（`.dita-paper`、圆角、阴影、15px / 1.72 行高） |
| 2 | **Topic 根结构与元数据** | 仅渲染标题与正文的扁平叶子；无 Topic 类型徽章、无 `<prolog>`、无 `<titlealts>` | 顶部 `CONCEPT / TASK / REFERENCE` 徽章、1.75rem `<h1>`、左框浅灰 `<shortdesc>`、可折叠 `<prolog>` 抽屉、胶囊样式 `<titlealts>` |
| 3 | **非文本块元素** | **完全缺失**：`<image>`、`<fig>`、`<related-links>` 等不产生翻译分段，在沉浸视图中直接消失 | 通过 `createDitaNodeViews()` 完整渲染真实图片、图题与所有非分段结构 |
| 4 | **CALS 表格** | 普通 `<table>`/`<td>`，无 `<colspec>` 列宽、无 `namest/nameend/morerows` 合并单元格 | `CalsTableNodeView` 完整还原列宽与 `colspan`/`rowspan` 合并单元格 |
| 5 | **语义化结构卡片** | `<note>` 仅浅蓝左边框；`<steps>` 仅蓝色数字；`<dl>` 仅普通缩进；`<codeblock>` 仅等宽浅框 | `<note type="warning/tip/caution/...">` 分色警示卡片；`<prereq>/<context>/<result>/<postreq>` 带标题区块；深色圆形编号 `<step>` 卡片；无标签下双栏网格表格样式 `<dl>`；带语言标头的 `<codeblock>` |
| 6 | **`keyref` / `conref` 预览** | 仅显示原始 key 芯片，非分段 `<ph conref>` 直接丢失 | 通过 `DocumentSemanticOverlay` 直接呈现解析后的真实文本与引用预览 |
| 7 | **标签模式干扰** | 复用全局 `readOnlyTagDisplayMode`；若用户在「左右对照」切到 `标签`/`含属性`，切到「沉浸对照」仍会带出标签噪音 | 纯净无标签成稿预览 |

同时，代码库已具备直接复用真实渲染管线的全部基础设施：
- `BilingualReviewPage` 已完整持有 `review.sourceXml`、`review.proposedXml` 以及实时 `drafts` / `xmlDraft`；
- `@dita/core` 已提供浏览器端同构可用的 `assembleTranslatedXml()` 与 `xmlToPmDoc()`；
- `apps/web/src/editor/visual/` 的 `createDitaNodeViews()`、`createDitaDecorationsPlugin()`、`createPrologCollapsePlugin()` 均原生支持只读模式（`isReadOnly: () => true`）。

---

## 2. 已确认设计决策（Design Tree 共识）

| 编号 | 决策维度 | 已确认方案 | 核心约束与理由 |
| :-- | :--- | :--- | :--- |
| **Q1** | **渲染底层架构** | **复用编辑器只读 ProseMirror 渲染完整 DITA Topic 文档**；`.ditamap` / `.bookmap` 或非法 / 不完整片段 XML 自动降级回现有分段大纲视图 | 100% 像素级复刻主编辑器无标签模式，且后续编辑器样式演进自动同步；地图与容错场景零退化 |
| **Q2** | **标签显示模式** | **强制锁定纯无标签（`none`）**，并在「沉浸对照」视图下隐藏筛选栏中的 `TagModeSwitch`（`无标签 / 标签 / 含属性`） | 让「沉浸对照」职责纯粹，专注译后成稿预览；查看标签仍由「左右对照 / 双语交错」承担 |
| **Q3** | **对照与编辑交互层级** | **悬停对照浮卡 + 点击按段编辑**（保留富文本 / XML 切换、QA 一键修复、单段 AI 润色），编辑后纸面预览实时刷新；图片/元数据等非分段区域只读 | 兼顾沉浸阅读与即时修订，不丢失审校工作台的分段级 QA 与变更追踪能力 |
| **Q4** | **主语言切换** | **保留 `译文为主 / 原文为主` 切换**（默认 `译文为主`） | 同时支持沉浸式通读原文并悬停对照译文 |
| **Q5** | **筛选器表现** | **保持完整文档结构不变**；激活 `有变更 / QA 问题 / 已编辑` 筛选时**柔化淡出非匹配段落**，突出匹配段落，保留 `Alt+↑/↓` 与右侧检查器跳转 | 绝不破坏表格、步骤列表与上下文结构，同时一眼聚焦待处理句段 |
| **Q6** | **点击编辑形态** | **锚定在当前段落附近的悬浮编辑卡片（Popover）**，正文段高亮描边，点空白处或按 `Esc` 关闭 | 避免原地替换 DOM 撑变形 CALS 表格列宽或 `<dl>` 双栏网格，同时视线无需在纸面与页底间跳转 |
| **Q7** | **纸面审校状态标识** | **默认极简洁净**：普通已翻段落零常驻装饰；悬停时轻柔高亮；仅对 **QA 错误/警告** 或 **本次未保存修改** 的段落以极细微左侧饰线标示 | 日常通读与主编辑器无标签一样干净，关键问题与刚改过的段落不会在长文中隐身 |
| **Q8** | **图片回退与语义解析** | **完整还原**：`<image>` 优先按当前主语言所属手册/分支加载，译文侧 404 时自动回退加载源手册图片；同时请求当前手册/分支的 `DocumentSemanticOverlay`，还原 `keyref`/`conref` 解析文本 | 解决译文审校时尚未同步图片导致的裂图问题，并消除满屏未解析 key 名 |

---

## 3. 总体架构

```mermaid
flowchart TD
  Page["BilingualReviewPage"] -->|"allSegments, activeSegmentIds, filterActive, drafts, dirtySegments, xmlDraft, xmlDirty, sourceXml, proposedXml, link, sourcePath, targetPath"| HoverView["HoverReadingView"]
  HoverView --> Eligibility{"DITA Topic 且 XML 合法且可映射到 PM?"}
  Eligibility -->|"是"| VisualCanvas["VisualDocumentReadingCanvas (ProseMirror 只读)"]
  Eligibility -->|"否 (.ditamap / bookmap / 非法 XML / 片段)"| OutlineFallback["ReadingOutlineFallback (强制 tagMode=none)"]

  VisualCanvas --> Assembly["assembleReviewDocumentXml() — @dita/core assembleTranslatedXml"]
  Assembly --> Parse["xmlToPmDoc() + indexPmStructuralPaths()"]
  Parse --> PMView["ProseMirror EditorView (editable: false, .dita-paper.dita-tag-mode-none)"]

  PMView --> NodeViews["createDitaNodeViews(isReadOnly=true, resolveImageSrc + resolveFallbackImageSrc, semanticOverlay)"]
  PMView --> EditorDeco["createDitaDecorationsPlugin(tagMode='none', readOnly=true, semanticOverlay)"]
  PMView --> SegDeco["createReviewSegmentDecorationsPlugin(pathMap, filter, qa, dirty, hovered, pinned)"]
  PMView --> Prolog["createPrologCollapsePlugin()"]

  VisualCanvas --> OverlayHook["useReviewSemanticOverlay() — resolveDocumentSemantics(autoRootMap: true)"]
  OverlayHook -->|"notifyAll + meta tr"| PMView

  VisualCanvas --> HoverCard["悬浮对照卡片 (按段 DOM Rect 锚定)"]
  VisualCanvas --> EditPopover["悬浮编辑 Popover (原文参考 + SegmentEditorPanel)"]
```

---

## 4. 非破坏性工程红线

1. **严格无损 XML 与同构约束（`AGENTS.md §4.1 / §4.5`）**：
   - 实时拼装译文预览优先以 `review.proposedXml` 为基底、仅对 `dirtySegments` 调用 `assembleTranslatedXml()`，保留未编辑段落、注释、PI、`<!DOCTYPE>` 与 `xml:lang` 字节级无损。
   - `@dita/core` 新增的 `indexPmStructuralPaths()` 必须保持纯同构（零 `node:*` 导入），不依赖任何 `instanceof slimdom.*`。
2. **严格只读与 Phase 13 隔离边界（`AGENTS.md §4.10`）**：
   - 语义解析请求携带显式目标/源手册 scope（`x-dita-manual-id`、`x-dita-branch`），不得篡改全局 `activeScope`，服务端不得隐式创建分支或 worktree。
   - 图片资源 URL 必须通过 `/api/assets/resolve` 携带 `manualId`、`branch`、`userId`，确保 Phase 13 个人草稿图片仅对拥有者可见。
3. **只读编辑器零副作用**：
   - ProseMirror `EditorView` 恒定 `editable: () => false`，`createDitaNodeViews` 恒定 `isReadOnly: () => true`，`createDitaDecorationsPlugin` 恒定 `tagMode = 'none'`、`readOnly = true`（不生成块间 `+` 插入器、不启用 `<note>` 下拉修改、不显示图片编辑按钮）。
4. **既有审校锚点与导航兼容**：
   - 每个匹配分段节点继续携带 `data-testid="review-row-<segmentId>"`、`data-change-kind`、`data-editing`，保证 `scrollToRow()`、`Alt+↑/↓` 与右侧检查器跳转无缝衔接。
5. **向后兼容 API 契约**：
   - `POST /api/semantics/resolve-document` 的 `autoRootMap?: boolean` 默认为 `false`，不影响主编辑器所有既有调用。

---

## 5. 分模块详细实施方案

### 5.1 Module 1：`@dita/core` — ProseMirror `structuralPath` 精确索引

#### [MODIFY] `packages/dita-core/src/prosemirror/helpers.ts`
#### [MODIFY] `packages/dita-core/src/index.ts`

新增 `PmStructuralPathEntry` 与 `indexPmStructuralPaths(pmDoc: PMNode)`，以 O(N) 单次遍历建立与 `extractTranslatableSegments()`（`packages/dita-core/src/translation/segment-extractor.ts`）完全一致的 `structuralPath → { pos, nodeSize, tagName }` 索引：

```ts
export interface PmStructuralPathEntry {
  pos: number;
  nodeSize: number;
  tagName: string;
}

/**
 * Build a deterministic map from translation `structuralPath` (e.g.
 * `/task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]`) to ProseMirror node positions.
 *
 * Skips XML metadata nodes (comments/PIs/CDATA/text) and flattens virtual `xml_text_block`
 * wrappers into their enclosing DITA element's sibling counters so indices match `slimdom`.
 */
export function indexPmStructuralPaths(pmDoc: PMNode): Map<string, PmStructuralPathEntry> {
  const index = new Map<string, PmStructuralPathEntry>();

  const walkChildren = (
    parent: PMNode,
    contentStart: number,
    parentPath: string,
    sharedCounters?: Map<string, number>,
  ): void => {
    const counters = sharedCounters ?? new Map<string, number>();
    let offset = 0;
    for (let i = 0; i < parent.childCount; i += 1) {
      const child = parent.child(i);
      const childPos = contentStart + offset;
      offset += child.nodeSize;

      const tag = getPmNodeTagName(child);
      if (tag !== null) {
        const nth = counters.get(tag) ?? 0;
        counters.set(tag, nth + 1);
        const childPath = `${parentPath}/${tag}[${nth}]`;
        index.set(childPath, { pos: childPos, nodeSize: child.nodeSize, tagName: tag });
        if (child.childCount > 0) {
          walkChildren(child, childPos + 1, childPath);
        }
        continue;
      }

      if (child.type.name === 'xml_text_block' && child.childCount > 0) {
        walkChildren(child, childPos + 1, parentPath, counters);
      }
    }
  };

  walkChildren(pmDoc, 0, '');
  return index;
}
```

关键边界说明：
- 无论 `<p>` 映射为 `dita_p` 还是 `dita_p_block`，`getPmNodeTagName()` 均返回 `'p'`；
- `<colspec>`（`cals_colspec`）、`<fn>`（`dita_fn_block`）与全部未知/特化元素（`unknown_block` / `unknown_pre_block` / `unknown_inline` / `unknown_inline_block`）均通过 `getPmNodeTagName()` 精确计入同名兄弟序号；
- 混合内容包裹层 `xml_text_block` 透明展开并共享父元素 `counters`，保证索引与 `slimdom` 元素树 1:1 对齐。

#### [NEW] `packages/dita-core/test/pm-structural-paths.test.ts`
- 遍历 `packages/dita-core/test/fixtures/` 中所有 Topic golden fixtures（concept、task/steps、reference/properties、CALS 表格合并单元格、混合内容 `<li>`/`<note>`、`<dl>`、`<codeblock>`、`<fig>`/`<image>`），断言 `extractTranslatableSegments(xml)` 产出的每一个非属性分段均能精确命中 `indexPmStructuralPaths(xmlToPmDoc(xml).pmDoc)` 且 `tagName` 一致。

---

### 5.2 Module 2：`@dita/api` — 按需自动根 Map `keyspace` 解析

#### [MODIFY] `apps/api/src/modules/indexer/semantic-indexer.ts`
#### [MODIFY] `apps/api/src/modules/indexer/routes.ts`

在 `resolveDocumentSchema` 与 `WorkspaceSemanticIndexer.resolveDocument()` 中新增可选字段 `autoRootMap?: boolean`（默认 `false`）：
- 当 `params.rootMapPath` 未传或为 `null` 且 `params.autoRootMap === true` 时：
  1. 从 `state.index.getFilePaths()` 筛选全部 `classifyDitaFileKind(p) === 'ditamap'`；
  2. 收集所有被其他 `.ditamap` 通过 `<mapref>` / `<topicref format="ditamap">` 引用的子 map 路径，优先在未被其他 map 引用的顶层根 map 中选取（按目录层级最浅、字典序最前排序；若全被互引则退回全部 map 中最浅最前者）；
  3. 以选出的 `activeMap` 调用 `state.index.buildDocumentOverlay(params.filePath, activeMap, params.xml)`。
- 优势：双语审校台只需一次 `POST /api/semantics/resolve-document` 即可解析目标手册或源手册的 `keyref` / `conkeyref` / `conref`，无需先拉取整个目标手册的工作区快照。
- 配套测试：在 `apps/api/test/` 增加针对 `autoRootMap: true` 自动解析 `keyref` 的单元测试。

---

### 5.3 Module 3：`@dita/web` 基础服务与 `DitaImageNodeView` 回退扩展

#### [MODIFY] `apps/web/src/services/active-scope.ts`
- 调整 `applyScopeHeaders(headers)`：仅在 `!headers.has('x-dita-manual-id')` / `!headers.has('x-dita-branch')` 时回填全局 `activeScope`，确保显式请求头不被覆盖（与 `withAssetScope` 的 `!params.has(...)` 约定一致）。

#### [MODIFY] `apps/web/src/services/workspace-api.ts`
- `resolveDocumentSemantics(payload, scope?)`：
  - `payload` 新增可选 `autoRootMap?: boolean`；
  - 新增可选 `scope?: { manualId?: string | null; branch?: string | null }`，传入时设置 `x-dita-manual-id` / `x-dita-branch` 请求头。
- `resolveWorkspaceAssetUrl(docPath, href, mode, memoryAssets?, scope?)`：
  - 新增可选 `scope?: { manualId?: string | null; branch?: string | null }`，在调用 `withAssetScope(params)` 前写入显式 `manualId` / `branch` 查询参数（保留 `userId`）。

#### [MODIFY] `apps/web/src/editor/visual/node-views.ts`
- `CreateDitaNodeViewsOptions` 新增可选 `resolveFallbackImageSrc?: (href: string) => string | null`。
- `DitaImageNodeView.renderPreview()` 中 `img.onerror` 增加单次回退：
  - 若 `resolveFallbackImageSrc` 存在且尚未尝试回退，尝试解析源手册图片 URL（且与当前 `img.src` 不同）并赋值重试；
  - 若回退加载成功，正常挂上 `dita-nv-image-loaded`；若回退亦失败，再回退为缺失图片占位芯片。

---

### 5.4 Module 4：`@dita/web` 沉浸对照真实文档渲染与交互

#### [NEW] `apps/web/src/translation/review/review-document-assembly.ts`
- 提供纯函数 `resolveReviewDocument(params)`：
  - `primary === 'source'`：使用 `sourceXml`；
  - `primary === 'target'`：
    - `xmlDirty === true` 时直接使用 `xmlDraft`；
    - 否则以 `proposedXml` 为基底，若 `dirtySegments.size > 0` 则仅将 `dirtySegments` 对应的 `structuralPath → buildTargetXmlForSave(segment, drafts[segmentId])` 通过 `assembleTranslatedXml()` 拼回；
    - 若 `proposedXml` 为空，则以 `sourceXml` 为基底结合全部分段草稿拼装。
  - 真实文档模式准入判定：
    1. `classifyDitaFileKind(activePath) !== 'ditamap'`；
    2. `checkXmlWellFormed(xml, { position: false }).ok` 且根元素非 `map` / `bookmap`；
    3. `xmlToPmDoc(xml, { position: false })` 成功；
    4. 通过 `indexPmStructuralPaths(pmDoc)` 建立路径索引；在 `!xmlDirty` 时要求所有非属性分段均能在索引中命中（防止不完整的 mock/stub 片段丢失句段；用户主动在 `XML 差异` 修改全文结构时允许部分偏移并继续展示真实文档）。
  - 返回判别联合类型 `{ kind: 'visual', xml, pmDoc, pathIndex }` 或 `{ kind: 'fallback', reason }`。

#### [NEW] `apps/web/src/translation/review/review-segment-decorations.ts`
- 独立 ProseMirror 插件 `createReviewSegmentDecorationsPlugin()`（`REVIEW_SEGMENT_DECORATIONS_KEY`）：
  - 遍历 `allSegments`，在 `pathIndex` 命中 `(pos, nodeSize)` 后添加 `Decoration.node(pos, pos + nodeSize, attrs)`：
    - `class: 'review-doc-seg'`（ProseMirror 自动与节点原有类名合并，不覆盖 `dita-nv-*` 等类）；
    - `data-review-segment-id={segment.segmentId}`；
    - `data-testid={`review-row-${segment.segmentId}`}`；
    - `data-change-kind={segment.changeKind}`；
    - `data-editing={isPinned ? 'true' : 'false'}`；
    - `data-review-dimmed={filterActive && !activeSegmentIds.has(segmentId) ? 'true' : undefined}`（Q5）；
    - `data-review-qa={hasError ? 'error' : hasWarning ? 'warning' : undefined}`（Q7）；
    - `data-review-dirty={isDirty ? 'true' : undefined}`（Q7）；
    - `data-review-hovered={hoveredSegmentId === segmentId ? 'true' : undefined}`；
    - `data-review-pinned={pinnedSegmentId === segmentId ? 'true' : undefined}`。
  - 交互状态变更仅通过 `tr.setMeta(REVIEW_SEGMENT_DECORATIONS_KEY, nextMeta)` 轻量更新装饰集，绝不重建文档或视图。

#### [NEW] `apps/web/src/translation/review/use-review-semantic-overlay.ts`
- 封装审校文档语义叠加层加载 Hook：
  - 仅在真实文档模式且 `VITE_STATIC_DEMO !== 'true'` 时启用；
  - 按 `primary` 选择 `(targetManualId, targetBranch, targetPath)` 或 `(sourceManualId, sourceBranch, sourcePath)`；
  - 首次进入或切换文件/主语言时立即请求，实时编辑引发的 XML 变更做 250ms 防抖；
  - 内置递增请求号防竞态乱序；接口失败或测试未 mock 该路由时静默降级为 `null`。

#### [NEW] `apps/web/src/translation/review/VisualDocumentReadingCanvas.tsx`
- 复用可视化编辑器无标签渲染管线：
  - 外层纸张容器完全复刻 `VisualEditor.tsx` 的无标签纸面类：`dita-paper dita-tag-mode-none review-reading-paper`，并绑定 `dir={primaryDir}`、`lang={primaryLang || undefined}`；
  - 挂载只读 `EditorView`（`editable: () => false`，`class: 'dita-prosemirror-doc'`），组装：
    - `createDitaNodeViews({ isReadOnly: () => true, resolveImageSrc, resolveFallbackImageSrc, getSemanticOverlay, semanticRegistry })`
    - `createDitaDecorationsPlugin('none', noopCallbacks, { overlay }, locale, true)`
    - `createPrologCollapsePlugin()`
    - `createReviewSegmentDecorationsPlugin(...)`
  - **原地更新防闪烁**：当编辑段落导致 `pmDoc` 变更且 `!view.state.doc.eq(nextPmDoc)` 时，使用 `tr.replaceWith(0, state.doc.content.size, nextPmDoc.content)` 原地替换内容，保留滚动位置、已展开 `<prolog>` 状态与已加载图片缓存。
  - **事件委托与精准锚定**：
    - `onMouseMove` / `onMouseLeave` 委托匹配 `[data-review-segment-id]`（排除 `.dita-nv-prolog-header` 与悬浮 Popover 区域），基于目标节点 `getBoundingClientRect()` 相对画布容器计算悬浮对照卡位置，支持视口上下自动翻转（`below` / `above`）与水平宽度夹紧；
    - `onClick` 命中 `[data-review-segment-id]` 时固定 `pinnedId` 并调用 `onStartEditing(segmentId)`，渲染锚定悬浮编辑 Popover（含原文对照参考区 + `SegmentEditorPanel` + 关闭按钮；编辑引发段落高度变化或窗口 resize 时自动重算位置；点击外部或按 `Esc` 关闭）；
    - 响应外部 `editingSegmentId` 变更（`Alt+↑/↓` 快捷键或检查器点击定位），同步滚动并打开对应段的锚定编辑 Popover。

#### [MODIFY] `apps/web/src/translation/review/HoverReadingView.tsx`
- 接收扩展 props：`allSegments`、`filterActive`、`sourceXml`、`proposedXml`、`xmlDraft`、`xmlDirty`、`link`、`sourcePath`、`targetPath`。
- 调用 `resolveReviewDocument()` 分流：
  - `kind === 'visual'`：渲染 `VisualDocumentReadingCanvas`；若 `filterActive && segments.length === 0`，在纸张上方展示紧凑非破坏性空筛提示（`data-testid="review-filter-empty"`），下方保留完整柔化文档上下文；
  - `kind === 'fallback'`：保留现有 `buildReadingOutline` 渲染并强制传入 `tagMode="none"`（严格遵守 Q2）。

#### [MODIFY] `apps/web/src/translation/review/SegmentFilterBar.tsx`
- 当 `viewMode === 'xmlDiff' || viewMode === 'hoverReading'` 时隐藏 `<TagModeSwitch>`（Q2）。

#### [MODIFY] `apps/web/src/translation/BilingualReviewPage.tsx`
- 向 `HoverReadingView` 传入 `allSegments={segments}`、`filterActive={filter !== 'all'}`、`sourceXml={review.sourceXml}`、`proposedXml={review.proposedXml}`、`xmlDraft={xmlDraft}`、`xmlDirty={xmlDirty}`、`link={review.link}`、`sourcePath={review.sourcePath}`、`targetPath={review.targetPath}`。
- 当 `viewMode === 'hoverReading'` 且 `activeSegments.length === 0` 时，将 `review-filter-empty` 交由 `HoverReadingView` 统一展示，避免纸张下方重复出现空态文本。

#### [MODIFY] `apps/web/src/styles/translation-review.css`
- 新增沉浸对照纸张、状态饰线、筛选淡化与悬浮 Popover 样式：
  - `.review-reading-canvas`（居中 `max-width: 880px`，`position: relative`）与 `.review-reading-paper`（复刻 `.dita-paper.dita-tag-mode-none` 的白底、圆角、细边框、阴影与响应式内边距）；
  - `.review-doc-seg`：默认零视觉噪音；悬停轻柔底色高亮与手型光标；钉住编辑态柔和蓝色描边；
  - **Q7 极简左侧饰线**：仅 `[data-review-qa='error']`（细红）、`[data-review-qa='warning']`（细琥珀）、`[data-review-dirty='true']`（细蓝/琥珀）使用不占布局宽度的 `box-shadow: inset ...` 或安全边框提示，兼容 `<td>`、`<aside>`、`<p>`、`<li>`、`<h1>`；
  - **Q5 筛选柔化**：`[data-review-dimmed='true'] { opacity: 0.34; transition: opacity 140ms ease; }`，悬停或编辑时恢复 `opacity: 1`；
  - **Q6 锚定悬浮卡与编辑 Popover**：`.review-hover-card--anchored`（`pointer-events: none`）与 `.review-pinned-popover`（`width: min(100%, 42rem)`、`z-index: 25`、固定 `direction: ltr` 防 RTL 镜像编辑工具栏、支持内部滚动防溢出）。

---

## 6. 建议垂直切片实施顺序

| 切片 | 目标 | 核心交付物 | 切片验收 |
| :-- | :--- | :--- | :--- |
| **Slice 1** | 路径索引与后端语义自动根 Map | `indexPmStructuralPaths()` + `@dita/core` golden 单测；`resolveDocument(autoRootMap)` + `@dita/api` 单测 | `pnpm --filter @dita/core test && pnpm --filter @dita/api test` 全绿 |
| **Slice 2** | 请求级 scope 透传与图片回退 | `active-scope.ts`、`workspace-api.ts`、`DitaImageNodeView` 404 回退 | 现有编辑器与资产单测零回归 |
| **Slice 3** | 沉浸对照 ProseMirror 纸面与交互闭环 | `review-document-assembly.ts`、`review-segment-decorations.ts`、`use-review-semantic-overlay.ts`、`VisualDocumentReadingCanvas.tsx`、`HoverReadingView.tsx`、`SegmentFilterBar.tsx`、`BilingualReviewPage.tsx`、`translation-review.css` | 真实 Topic 渲染、筛选淡化、悬停对照、锚定编辑、图片回退、keyref 解析、RTL、Map/非法 XML 降级全部跑通 |
| **Slice 4** | 单测更新扩充与全仓门禁 | 更新 `bilingual-review-redesign.test.tsx`（含 Q2 隐藏开关断言与完整 Topic 用例）+ 全仓校验 + `graphify update .` | `pnpm -r build && pnpm -r typecheck && pnpm -r test` 全绿 |

---

## 7. 验证与验收计划

### 7.1 自动化测试

```bash
pnpm --filter @dita/core test
pnpm --filter @dita/api test
pnpm --filter @dita/web test
pnpm -r build && pnpm -r typecheck && pnpm -r test
```

重点覆盖用例：
1. **`@dita/core`**：所有 Topic golden fixtures 中 `extractTranslatableSegments` 与 `indexPmStructuralPaths` 100% 映射一致；
2. **`@dita/api`**：`POST /api/semantics/resolve-document` 在 `autoRootMap: true` 时自动命中根 `.ditamap` 并解析 `keyref`；
3. **`@dita/web`（`bilingual-review-redesign.test.tsx`）**：
   - 真实 DITA Topic（含 `<title>`、`<shortdesc>`、`<image>`、`<note type="warning">`、`<steps>/<step>/<cmd>`、CALS 合并单元格 `<table>`、`<dl>`、`<codeblock>`、`<prolog>`、`<keyword keyref>`）渲染为 `.dita-paper.dita-tag-mode-none` + `.dita-prosemirror-doc`；
   - `TagModeSwitch` 在 `hoverReading` 下隐藏，切回 `sideBySide` 后正常出现；
   - `<image>` 优先加载译文手册资产并在 404 时自动回退加载源手册资产；
   - `resolveDocumentSemantics` 携带目标/源手册 scope 与 `autoRootMap: true`，正确渲染解析后的 `keyref` 文本；
   - 激活 `有变更` / `QA 问题` 筛选时文档完整保留、非匹配段带 `data-review-dimmed="true"`；
   - 悬停段落弹出对照浮卡、点击段落弹出锚定悬浮编辑面板，修改内容后纸面文本实时刷新；
   - 阿语（`ar-SA`）译文纸面带 `dir="rtl"` 且浮层工具栏保持 `ltr`；
   - `.ditamap` 或非法 XML 自动降级为无标签大纲视图。

### 7.2 手动验收清单

1. 打开包含图片、`<note>`、CALS 合并表格、`<steps>`、`<dl>`、`<codeblock>` 与 `<keyword keyref>` 的翻译审校页，切到 **「沉浸对照」**：
   - 对比同一文件在主可视化编辑器 **无标签** 模式下的显示效果，确认纸张、字体、标题层级、步骤卡片、警示卡片、双栏 `<dl>`、表格合并单元格、图片与 keyref 文本一致；
   - 确认顶部筛选栏已隐藏 `无标签 / 标签 / 含属性` 下拉框。
2. 悬停不同段落、表格单元格与步骤命令，确认浮现不遮挡正文的原文对照浮卡。
3. 点击表格单元格或 `<dl>` 中的段落，确认弹出锚定悬浮编辑框且表格/网格不变形；修改译文后确认纸面实时刷新；按 `Esc` 或点击空白处关闭。
4. 切换 `有变更` / `QA 问题` / `已编辑` 筛选，确认完整文档保留且非匹配段柔和淡化；点击右侧检查器问题项可平滑滚动定位。
5. 切换 `原文为主 / 译文为主`，确认双语切换流畅；打开 `.ditamap` 审校项，确认优雅降级为无标签大纲显示。
