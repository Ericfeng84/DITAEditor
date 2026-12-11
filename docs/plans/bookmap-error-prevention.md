# 防止 Bookmap 编辑产生结构错误的专项方案

## 1. 背景与根因分析

用户在编辑 `<bookmap>`（例如工作区中的 Bookmap `.ditamap` / `.bookmap`）时，在签入前运行 DITA-OT 严格校验，往往需要等待数十秒才暴露 `DOTJ012F` 致命错误：

```text
The content of element type "bookmap" must match
"((title|booktitle)?,bookmeta?,frontmatter?,chapter*,part*,(appendices?|appendix*),backmatter?,reltable*)".
```

经全链路排查，根因来自 **四层防线同时缺失**：

1. **核心内容模型与 OASIS DITA 1.3 `bookmap.mod` 存在多处偏差**
   - `packages/dita-core/src/model/dita-structure.ts` 与 `packages/dita-core/src/map/dita-map.ts` 将 `chapter*, part*` 错写为可混排的 `many('part', 'chapter')`，且遗漏 `title` 和 `(appendices? | appendix*)` 互斥规则。
   - `bookmap` 及其子容器未加入 `EXHAUSTIVE_MEMBERSHIP_CONTAINERS`，导致 `<bookmap>` 下直接写入 `<topicref>`/`<mapref>`/`<keydef>` 被误当成“未知扩展元素”静默放行。
   - `frontmatter` / `backmatter` / `booklists` 在 OASIS DTD 中是无序可重复容器，却被误建为有序单次槽位；`backmatter` 被错误允许直接包含 `<glossarylist>`/`<indexlist>`（规范要求放在 `<booklists>` 内）；`<abbrevlist>` 被拼写错为 `<abbreviatedlist>`；`<toc>` / `<indexlist>` / `<colophon>` 等 12 个 `EMPTY` 元素在 `dita-rules.ts` 中被错误允许包含子节点。
   - `canMapNodeAcceptChild()` 把 `allowed.length === 0` 一律当作“未知标签放行（返回 `true`）”，导致 `EMPTY` 元素无法拦截非法子节点。
2. **多个 UI / Store / 导入入口直接向 `<bookmap>` 根节点写入非法标签**
   - **Map 树顶部「挂载」菜单**（`MapTreePanel.tsx`）以 `parentPath: null` 触发「新建并挂载 Topic」和「挂载已有文件」，`mountExistingFilesInMap` 强制插入 `<topicref>`/`<mapref>`，全选挂载后直接追加到 `<backmatter>` 之后。
   - **Map 概览页**（`MapOverviewPane.tsx`）的「新建并挂载」和「新建 Key」同样直接写到 `parentPath: null`。
   - **新建 Key / 仓库主题自动挂 Key**（`slices/map-tree.ts`、`slices/files.ts`）在 `<bookmap>` 根下直接插入 `<keydef>`（规范应放在 `<frontmatter>` 等支持 `%topicref;` 的容器内）。
   - **文档导入（Ingest）**（`dita-plan-builder.ts`）向已有 `<bookmap>` 根挂载时默认生成 `<topicref>` 而非 `<chapter>`。
   - **树节点右键菜单 & 悬停 `+` 按钮**（`MapNodeContextMenu.tsx`、`MapTreeNodeRenderer.tsx`）对 `<booklists>` 及 `<toc>`/`<indexlist>` 等 `EMPTY` 节点仍开放新建/挂载 `<topicref>`；顶部「分组」菜单未按基数过滤，可重复插入多个 `<frontmatter>`/`<backmatter>` 或混插 `<appendices>` 与 `<appendix>`。
   - **拖拽重排**（`dita-map.ts`、`map-tree-utils.ts`）：`findSlotOrderedAnchor` 忽略同槽位内的 `adjustedTreeIndex`（导致同级 `<chapter>` 拖拽排序失效），且 `planMapNodeMove` 未校验目标 Map 自身的 `kind`、基数与互斥约束。
3. **实时校验与快速签入检查跳过了 Map/Bookmap**
   - `semantic-engine.ts` 与 `checkin-validate.ts` 均对 `kind !== 'topic'` 跳过结构校验，导致「问题面板」和「快速签入前校验」对 `<bookmap>` 结构错误完全失明。
4. **缺少对已损坏 Bookmap（如手动改源码或历史文件）的即时可视化提示与无损一键修复**。

---

## 2. 总体架构（四层纵深防御）

```mermaid
flowchart TD
    U[用户操作: 挂载/新建/导入/建Key/拖拽/改源码] --> L3[Layer 3: 引导式 UI 防错\n合法目标容器与标签选择 / 基数过滤 / 禁用非法入口]
    L3 --> L2[Layer 2: @dita/core 安全变更引擎\n按槽位自动对齐 / Bookmap 路由 / 移动校验 / 无损一键修复]
    L2 --> L1[Layer 1: 权威 OASIS DITA 1.3 Bookmap 模型\ndita-structure + dita-rules + dita-elements 单一事实源]
    U -.源码手动编辑 / 历史损坏文件.-> L4[Layer 4: 毫秒级实时诊断与签入拦截\nSource Linter + Problems 面板 + Map 树警告条 + Check-in Gate]
    L1 --> L4
    L4 -->|一键修复| L2
```

---

## 3. 核心设计决策

1. **在 `<bookmap>` 根节点执行「挂载已有文件」时采用智能目标容器选择器**：
   - 在 `MountExistingDialog` 展示「挂载目标位置」选择：可选已有合法容器（`<chapter>` / `<part>` / `<appendix>` / `<frontmatter>` / `<backmatter>`）、新建章节 `<chapter>` 并放入其中（多选或包含 `.ditamap` 子 Map 时默认），或当且仅当全部为 `.dita` Topic 时直接作为顶级 `<chapter>` / `<appendix>` 挂载。
2. **在 `<bookmap>` 中新建 Key（`<keydef>`）自动落入 `<frontmatter>`**：
   - 未指定父节点（`parentPath: null`）时自动复用已有 `<frontmatter>` 或按 OASIS 槽位自动创建 `<frontmatter>`，并在 `NewKeyDialog` 中明确提示「将挂载到 `<frontmatter>` 内（Bookmap 规范位置）」。
3. **统一修正 `abbreviatedlist` → `abbrevlist` 并支持无损一键修复**：
   - 严格遵循 OASIS DITA 1.3 `bookmap.mod`，对已损坏的 Bookmap 提供确定性无损修复 `repairBookmapStructure()`（保留 XML 声明、DOCTYPE、注释、PI 与属性顺序，支持单步撤销）。

---

## 4. 分层实施方案

### 4.1 Layer 1：权威 OASIS DITA 1.3 Bookmap 内容模型（`@dita/core`）

- **`packages/dita-core/src/model/dita-elements.ts`**
  - 将 `abbreviatedlist` 修正为 `abbrevlist`；补充 `appendices`、`booklist`、`bookpartno`、`volume`、`maintainer`、`bookrestriction`、`year`、`month`、`day`、`started`、`completed`、`revisionid`、`reviewed`、`edited`、`tested`、`approved`（移除无效的 `maintname`）。
  - 将 `appendices`、`draftintro` 加入 `DITA_STRUCTURAL_ELEMENT_CONTAINERS`、`DITA_MAP_TREE_NODE_TAGS`、`DITA_MAP_CONTAINER_NODE_TAGS`、`DITA_BLOCK_TAGS`。
  - 导出 `DITA_BOOKMAP_EMPTY_TAGS`（12 个 OASIS `EMPTY` 元素：`bookabstract`, `dedication`, `amendments`, `colophon`, `toc`, `figurelist`, `tablelist`, `abbrevlist`, `trademarklist`, `bibliolist`, `indexlist`, `booklist`）。
- **`packages/dita-core/src/model/dita-rules.ts`**
  - `DITA_CONTENT_MODEL` 严格对齐 OASIS `bookmap.mod`：`bookmap` 补全 `title` / `appendices`；`frontmatter` 补全全部 `%topicref;`；`backmatter` 移除直接的 `glossarylist`/`indexlist` 并补全 `%topicref;`；`booklists` 修正 `abbrevlist` + 补充 `booklist`；新增 `appendices` 与 `draftintro`；12 个 `EMPTY` 元素显式映射为 `[]`。
  - 补充 `DITA_ELEMENT_SPECS` 中 `appendices`、`abbrevlist`、`booklist` 的中英文元数据。
- **`packages/dita-core/src/model/dita-structure.ts`**
  - 在 `DitaSequenceSlot` 增加向后兼容的可选字段 `exclusive?: boolean` 与 `tagOccurrences?: Readonly<Record<string, SequenceOccurrence>>`，精确建模 `(appendices? | appendix*)`。
  - 修正 `DITA_SEQUENCE_MODEL`：`bookmap` 严格为 `(title|booktitle)?, bookmeta?, frontmatter?, chapter*, part*, (appendices?|appendix*), backmatter?, reltable*`；修正 `booktitle`、`bookrights`、`bookchangehistory`、`bookevent`、`part`、`appendices`、`draftintro`；移除 `frontmatter` / `backmatter` / `booklists` 的错误顺序约束，改为在 `EXHAUSTIVE_MEMBERSHIP_CONTAINERS` 中做严格成员校验。
  - 将 Bookmap 全套封闭容器与 12 个 `EMPTY` 元素加入 `EXHAUSTIVE_MEMBERSHIP_CONTAINERS`（仅校验 `DITA_BLOCK_TAGS` 内的已知 DITA 标签，保持自定义/未知特化元素 100% 无损透传）。
  - 在 `getInsertionSlot()` 中联动校验 `EXHAUSTIVE_MEMBERSHIP_CONTAINERS`，使代码补全与菜单过滤完全一致。

### 4.2 Layer 2：安全变更引擎与一键无损修复（`@dita/core`）

- **`packages/dita-core/src/map/dita-map.ts`**
  - 同步 `MAP_CHILD_SLOT_GROUPS.bookmap` 为 `[['title', 'booktitle'], ['bookmeta'], ['frontmatter'], ['chapter'], ['part'], ['appendices', 'appendix'], ['backmatter'], ['reltable']]`。
  - 修复 `canMapNodeAcceptChild()`，区分「已建模的 `EMPTY` 元素（返回 `false`）」与「未知/特化元素（返回 `true`）」。
  - 新增 `checkMapChildInsertion()`、`getInsertableMapChildTags()`、`insertBookmapKeydef()`（或 `insertMapNode` 支持 Bookmap 安全路由）。
  - 修复 `findDomInsertionAnchor()`：将同槽位内的 `adjustedTreeIndex` 钳位在合法槽位区间 `[minTreeIdx, maxTreeIdx]` 内，既支持 `<chapter>` 之间自由拖拽排序，又保证跨槽位拖拽自动吸附到 OASIS 合法位置。
  - `moveMapNodes()` / `transferMapNode()` 在执行 DOM 变更前按目标 Map 实际 `kind` 与父节点状态校验成员、基数与互斥约束。
- **`packages/dita-core/src/map/bookmap-repair.ts`**（新建）
  - 导出确定性无损修复引擎 `repairBookmapStructure(xml)`：
    1. `<bookmap>` 根下直接 `<keydef>` → 移入 `<frontmatter>`（复用或按槽位创建）。
    2. `<bookmap>` 根下直接 `<topicref>`/`<mapref>`/`<topichead>`/`<topicgroup>`/`<topicset>`/`<ditavalref>` → 按原有相对顺序打包放入 `<chapter>`（插在 `chapter*` 槽位末尾），完整保留所有属性与子树。
    3. `<backmatter>` 下直接 `<glossarylist>`/`<indexlist>` → 移入 `<backmatter>/<booklists>`。
    4. `<bookmap>` 顶层子元素乱序 → 按 OASIS 槽位稳定排序。
    5. 严格保留 XML 声明、DOCTYPE、注释、PI 与属性顺序，返回 `{ xml, changed, actions, remainingIssues }`。
- **`packages/dita-core/src/ingest/dita-plan-builder.ts`**
  - `mountTopicsIntoExistingMap()` 在目标父节点为 `<bookmap>` 根时默认使用 `<chapter>` 并按 Bookmap 槽位插入。
- **`packages/dita-core/src/semantics/semantic-engine.ts` & `packages/dita-core/src/xml/checkin-validate.ts`**
  - 对 `kind === 'ditamap'`（`<map>` 与 `<bookmap>`）同步启用 `collectXmlStructureIssues()` / `checkXmlStructure()`，消除 Problems 面板与快速签入校验的盲区。

### 4.3 Layer 3 & 4：引导式 UI 防错、实时告警与一键修复（`@dita/web`）

- **Map 树工具栏与菜单**（`MapTreePanel.tsx`、`MapNodeContextMenu.tsx`、`MapTreeNodeRenderer.tsx`、`map-tag-labels.ts`）
  - 顶部「分组」菜单按 `getInsertableMapChildTags()` 动态过滤/置灰（已达基数上限或互斥冲突项显示禁用与原因）。
  - 节点行悬停 `+` 按钮仅对可接受 `<topicref>`（或子 Map 引用）的节点展示；对命中结构错误的节点显示错误标识。
  - 右键菜单区分「挂载 Topic/子 Map/导入」与「插入合法子结构标签」，`EMPTY` 元素禁止新增任何子节点，`<booklists>` 仅允许插入列表元素。
  - 拖拽（`map-tree-utils.ts` + `MapTreePanel.tsx`）按目标 Map 自身 `kind` 校验成员、基数与互斥约束，非法拖拽拦截并显示清晰原因，自动吸附槽位时给出温和提示。
  - 当 `<bookmap>` 存在结构错误时，在 Map 树顶部展示结构告警条，提供 **「一键修复结构」**（单步可撤销）与 **「定位源码」** 按钮。
- **对话框与 Store 防线**（`NewTopicDialog.tsx`、`MountExistingDialog.tsx`、`NewKeyDialog.tsx`、`MapOverviewPane.tsx`、`slices/map-tree.ts`、`App.tsx`）
  - `NewTopicDialog` 在 `<bookmap>` 根挂载时默认 `<chapter>`（可选 `<appendix>` 或切换挂入已有章节/篇/前言/后附容器）。
  - `MountExistingDialog` 在 `<bookmap>` 根挂载时提供目标容器选择（新建 `<chapter>` / 已有容器 / 仅全 `.dita` 时直接作为 `<chapter>` 或 `<appendix>`），杜绝根下直接插入 `<topicref>`/`<mapref>`。
  - `createMapKey` 与 `NewKeyDialog` 在目标为 `<bookmap>` 根时自动路由至 `<frontmatter>` 并明确提示。
  - `dita-completion.ts` 补充所有 Bookmap `EMPTY` 标签的自闭合补全。

---

## 5. 验证计划

1. **核心与前端自动化测试**：补齐 `@dita/core`（OASIS 模型、槽位排序、跨 Map 拖拽、无损修复、语义引擎、签入校验、Ingest 挂载）与 `@dita/web`（对话框、菜单、Store、树面板）测试，运行 `pnpm -r build && pnpm -r typecheck && pnpm -r test`。
2. **真实 DITA-OT 4.2.1 严格校验**：对经一键修复后的 `map_xow2.ditamap` 结构样本以及各路径变更生成的 Bookmap 运行真实 `dita --validate=yes --processing-mode=strict`，验证 0 错误通过。
3. **E2E 与真浏览器 Walkthrough**：在真实浏览器中演练 Bookmap 新建、挂载 Topic/已有文件、新建 Key、分组基数禁用、EMPTY 节点拦截、拖拽排序与拦截、损坏文件一键修复全流程并截图核验。
