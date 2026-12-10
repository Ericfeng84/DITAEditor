# 智能粘贴（Smart Paste）支持标签外插入与选中能力优化方案

> **状态**：✅ 已实现（Phase 25 Stage 2 专项增强）  
> **关联蓝图**：[phase25-authoring-and-dita-ia.md](./phase25-authoring-and-dita-ia.md)

## 1. 目标与问题根因

针对当前可视化编辑器中智能粘贴功能反馈的 **“不支持在标签外插入”** 与 **“无法选中”** 两个核心痛点，经源码核查，根因由 **ProseMirror Schema 边界配置、GapCursor 样式与交互缺失、标签装饰强制入内选区、以及 Smart Paste 上下文提取与容器降级漏洞** 共同导致：

1. **为什么“无法选中”**
   - **块级标签外间隙无法成光标（`GapCursor` 失效）**：`packages/dita-core/src/prosemirror/schema.ts` 中除 `dita_image_block` 外，`<section>`、`<table>`（`cals_table` / `dita_simpletable`）、`<codeblock>`、`<pre>`、`<note>`、`<fig>`、`<ul>`、`<ol>`、`<dl>`、`<steps>`、`<prolog>` 等块级卡片/容器均未设置 `isolating: true`，导致 `prosemirror-gapcursor` 的 `GapCursor.valid($pos)` 判定为 `false`，用户无法用方向键或点击将光标落到这些标签外侧。
   - **`GapCursor` 视觉样式完全缺失**：`apps/web/src/editor/visual/use-visual-editor-view.ts` 注册了 `gapCursor()` 插件，但 `apps/web/src/styles/` 未引入 `prosemirror-gapcursor/style/gapcursor.css`，`.dita-prosemirror-doc` 也缺少 `position: relative`，即使产生了 `GapCursor` 在页面上也完全不可见。
   - **无法选中非图片标签节点 / 点击标签徽章总被推入内部**：`apps/web/src/editor/visual/commands/node-helpers.ts` 的 `isNodeSelectionPreferred` 仅对 `image` 与 `atom` 返回 `true`，点击 `[section▸]`、`[table▸]`、`[codeblock▸]`、`[note▸]`、`[ul▸]`、`[p▸]` 等标签徽章会强制调用 `Selection.near(pos + 1)` 把光标塞进标签内部；`DitaCodeblockNodeView` / `DitaNoteNodeView` 等非编辑头部也无法选中节点。
   - **内联标签外侧难选中、粘贴后选区/焦点丢失**：内联标签 `[b▸]` / `[◂b]` 装饰挂在节点内部（`pos + 1` / `pos + nodeSize - 1`），点击末尾大概率停在标签内；`smart-paste-plugin.ts` 的 `async` 插入流未恢复 `view.focus()`，段首块提升插入（`insertAt(nodeStart)`）把光标留在旧段落，粘贴 `<fig><image/></fig>` 后选区可能落入不可输入文本的 `dita_image_block` 内部。

2. **为什么“不支持在标签外插入”**
   - **`extractSmartPasteContext` 容器深度与兄弟计算 Bug（`smart-paste-plugin.ts:127-153`）**：当光标在标签外（`GapCursor` 直接位于 `<body>`、`<conbody>`、`<section>`、`<taskbody>` 等容器内，`paragraphDepthFor($from) === null`）时，`nodeDepth` 已经是容器自身，但代码却用 `containerDepth = Math.max(0, nodeDepth - 1)` 向上越级取了祖父节点（例如把 `<topic>` 当作 `<body>`），且 `childIndex > index` 漏掉了间隙位置原本紧邻的后继节点，导致 `DITA_SEQUENCE_MODEL` 序列与插槽校验失真。
   - **标签外纯文本粘贴绕过 Smart Paste**：`isStructural` 对普通纯文本返回 `false`，在 `<body>` / `<section>` 等非 `inlineContent` 容器外间隙粘贴纯文本时直接落入 ProseMirror 默认粘贴；由于 `schema.ts` 中 `xml_text_block` 排在 `dita_p` 之前，ProseMirror 会自动包裹出 `xml_text_block`（序列化为非法的 `<body>裸文本</body>`），而非 `<p>`。
   - **结构容器外间隙误退化为 `inlinePlan`（`smart-paste.ts:740`）**：在 `<taskbody>`、`<ul>`/`<ol>`、`<steps>`、`<fig>`、`<topic>`/`<concept>`/`<task>` 根层等不允许直接放 `<p>` 的容器间隙，`resolvePlan` 直接返回 `inlinePlan(parentTag)`，产出无法插入的裸内联片段；同时 `ditaFragmentsToPmNodes` 在 `block` 模式下又会把降级文本包成 `<p>`，造成序错。
   - **间隙条（`.dita-block-inserter`）与 `NodeSelection` 缺少“在标签外插入/粘贴”通道**：块间 `+` 分隔条目前只能插空标签，点击空白线不落位 `GapCursor`，选中标签节点后粘贴会覆盖原节点，缺少便捷的外部定位与节点选中反馈。

```mermaid
flowchart TD
    A["用户点击间隙 / 闭合标签外侧 / 方向键移出节点"] --> B{"选区类型"}
    B -->|"块间/块外间隙 (GapCursor)"| C["正确提取容器层 context<br/>(containerDepth = nodeDepth, 含 index 后继兄弟)"]
    B -->|"内联标签外侧 (TextSelection in p)"| D["在标签外精确落位/粘贴<br/>不误吞入 b/codeph/xref"]
    B -->|"整块选中 (NodeSelection)"| E["高亮整块并支持：<br/>替换选中块 OR 通过闭合标签/间隙在标签外插入"]
    C --> F["Smart Paste 引擎<br/>纯文本/HTML/MD/图片全路径接管"]
    F --> G["DITA_SEQUENCE_MODEL 校验 + 智能包装<br/>(taskbody->context, ul->li, steps->step, topic->body)"]
    G --> H["原子事务插入 + 聚焦 + 合理落点<br/>(可选中/可连续在后方 GapCursor 编辑)"]
```

---

## 2. 关键交互与设计决策

1. **Schema 隔离边界调整（`isolating: true`）**：
   - 在 `packages/dita-core/src/prosemirror/schema.ts` 中为结构性块容器与卡片节点（`<section>`、`<example>`、`<refsyn>`、`<note>`、`<codeblock>`、`<pre>`、`<ul>`、`<ol>`、`<dl>`、`<fig>`、`<table>`、`<simpletable>`、`<steps>`、`<steps-unordered>`、`<prereq>`、`<context>`、`<result>`、`<postreq>`、`<prolog>`、`unknown_block`、`unknown_pre_block` 等，以及单元格 `cals_entry` / `dita_stentry`）启用 `isolating: true`。
   - `dita_p` 与 `xml_text_block` **保持非 isolating**，以保留段落间自然的 Backspace 合并与 Enter 切分；`xml_cdata_inline` 保持 `selectable: false`（BUG-04 契约）。
2. **标签外纯文本粘贴全接管**：
   - 当选区位于非 `inlineContent` 容器（如 `<body>`、`<conbody>`、`<section>` 等标签外 `GapCursor`）时，纯文本粘贴同样由 `smart-paste-plugin` 接管并走 `insertPlainTextAt` / `convertClipboardToDita` 生成合规 `<p>`（或对应容器包装），杜绝裸 `xml_text_block`。
3. **标签徽章与 `NodeSelection` 语义**：
   - **开始标签 `[tag▸]`**（或卡片非编辑头）：点击创建 `NodeSelection` 选中整个节点（`.ProseMirror-selectednode` 清晰高亮 + 属性面板同步）；再次点击已选中节点或双击可进入内部编辑；`NodeSelection` 下直接按 `Cmd/Ctrl+V` 保持标准替换语义。
   - **闭合标签 `[◂tag]`**：点击将光标精确放到该标签**外部紧邻后方**（内联标签 → `TextSelection(pos + nodeSize)`；块级标签 → `GapCursor` 或 `Selection.near`）。
   - **内联标签键盘跳出**：在 `<b>`/`<codeph>`/`<xref>` 等内联节点首/尾按 `ArrowLeft`/`ArrowRight` 或按 `Esc` 可直接移出到标签外。
4. **块间「粘贴」按钮为主、无闪烁横线静默定位兜底**：
   - 去掉 `.ProseMirror-gapcursor` 的整行闪烁横线动画，避免干扰阅读与编辑注意力。
   - 在块间 `.dita-block-inserter` 的 `+` 按钮旁新增显式 **「粘贴」** 按钮（读取 `navigator.clipboard.read()` / `readText()` 并复用 `applySmartPasteAtPos` 直接插入对应间隙）；当浏览器拒绝剪贴板读取或处于非安全上下文时，自动将静默 `GapCursor` 定位到该间隙并提示用户按 `Cmd/Ctrl+V` 完成粘贴。

---

## 3. 分模块实施方案

### 3.1 `@dita/core` — Schema 间隙边界与 Smart Paste 内核

- **`packages/dita-core/src/prosemirror/schema.ts`**：
  - 为 `makeBlockContainerSpec` 增加可选 `isolating?: boolean`（透传至 `NodeSpec`），对结构性容器与块级卡片启用 `isolating: true`。
  - 保持 `dita_p`、`xml_text_block` 为 `isolating: false`，保留 `xml_cdata_inline` 的 `selectable: false`。
- **`packages/dita-core/src/paste/types.ts`**：
  - `SmartPasteContext` 新增可选字段 `inContainerGap?: boolean`。
- **`packages/dita-core/src/paste/smart-paste.ts`**：
  - 修正 `resolvePlan()` 在非 `<p>` 容器（`ul`/`ol`、`taskbody`、`topic`/`concept`/`task`/`reference`/`troubleshooting` 根层、`fig`、`dl`、`steps`/`steps-unordered`）外间隙的发射方案，包装为合法子元素（`<li>`、`<context>`/`<steps>`、`<body>` 包装、`<dlentry>`），避免误走 `inlinePlan(parentTag)`。
  - 保证在有序容器无法直接插入 `<p>` 时合理降级或归位，不与 `pm-fragments.ts` 的兜底包装冲突。
- **`packages/dita-core/src/paste/pm-fragments.ts`**：
  - 扩展 `ditaFragmentsToPmNodes(fragments, insertion, targetParentTag?)`，针对 `<li>`、`<step>`、`<dlentry>`、`<body/conbody/taskbody/refbody/troublebody>` 等特定容器子片段选用匹配的脚手架解析，保证无损转换为对应 ProseMirror 节点。

### 3.2 `@dita/web` — GapCursor 视觉样式、标签外定位与节点选中

- **`apps/web/src/styles/visual-document.css`**：
  - `.dita-prosemirror-doc` 添加 `position: relative;`。
  - 增加 `.ProseMirror-gapcursor` 与 `.ProseMirror-focused .ProseMirror-gapcursor` 样式（清晰的蓝色闪烁水平光标与动画，兼容代码块/表格边缘）。
  - 完善 `.ProseMirror-selectednode` 对块级容器/卡片/内联节点的选中描边与底色反馈。
- **`apps/web/src/editor/visual/smart-paste-plugin.ts`**：
  - 修复 `extractSmartPasteContext`：`textBlockDepth === null` 时 `containerDepth = nodeDepth`，且 `isGapCursor` 时 `childIndex >= index`（含 `index`）全部计入 `siblingTagsAfter`；透传 `inContainerGap`。
  - 在 `handlePaste` 中，当 `!view.state.selection.$from.parent.inlineContent` 时即便是普通纯文本也纳入 Smart Paste 处理。
  - 异步上传图片前保存校验/重映射或安全校验；`dispatchSmartPaste` 完成后确保合理选区落点（段首插入不留在旧段、卡片/图片结尾不困入 `dita_image_block` 或 `<alt>`）并调用 `view.focus()`。
- **`apps/web/src/editor/visual/decorations/gap-inserter.ts`、`collect.ts`、`types.ts`、`apps/web/src/styles/gap-block-handles.css`**：
  - 点击 `.dita-block-inserter` 空白线/行触发 `onFocusGapPos(resolveInsertPos())`：若 `GapCursor.valid` 则设 `GapCursor` 并聚焦，否则在相邻段落间提示/定位到可读写的间隙选区。
  - 当 `state.selection instanceof GapCursor` 时，`collect.ts` 激活对应间隙条高亮（`dita-gap-active`），提示已选中该标签外间隙。
- **`apps/web/src/editor/visual/decorations/tag-dom.ts`、`VisualEditor.tsx`、`use-visual-editor-view.ts`、`commands/node-helpers.ts`、`commands/node-edit-commands.ts`**：
  - 区分开始标签（选中节点 `NodeSelection`）与闭合标签（将光标置于标签外部紧邻后方）。
  - 在 `keymap.ts` 增加内联节点边界 `ArrowLeft` / `ArrowRight` / `Escape` 逃逸命令，并在 `tag-chrome.css` 增强当前内联节点激活边界视觉提示。
  - 在 `node-views.ts` 为 `DitaCodeblockNodeView`、`DitaNoteNodeView` 头部增加单击选中节点能力；在 `use-visual-editor-view.ts` 支持点击 `.dita-paper` 尾部空白落位尾部 `GapCursor`。
- **`apps/web/src/i18n/messages/{zh-CN,en}/decor.ts` / `smart-paste.ts`（或相关消息文件）**：
  - 补充开始/闭合标签操作提示与间隙定位提示的国际化文案。

---

## 4. 验证计划

1. **单元测试**：
   - `packages/dita-core/test/smart-paste.test.ts` 与 `mixed-content-compact-layout.test.ts`：覆盖 `isolating` 配置、golden 往返、`taskbody`/`ul`/`topic` 根层/`dl`/`fig` 间隙粘贴。
   - `apps/web/test/smart-paste.test.ts` 及编辑器交互测试：覆盖 `GapCursor` 上下文兄弟提取、块间间隙纯文本/HTML/Markdown 粘贴、开始/闭合标签点击（`NodeSelection` vs 标签外光标）、内联标签边界逃逸与粘贴后焦点/选区。
2. **全量编译与静态检查**：
   ```bash
   pnpm -r build && pnpm -r typecheck && pnpm -r test
   ```
3. **E2E 与浏览器实机走查**：
   - 扩充 `e2e/tests/web/15-phase25-authoring-and-dita-ia.spec.ts`，验证标签外间隙落位与 `.ProseMirror-gapcursor` 可见性、块级 `NodeSelection` 高亮、内联标签外粘贴、块外粘贴后内容可选中与 XML 合法性。
   - 由浏览器 QA `pi` worker 启动开发服务器在真实浏览器中完成交互走查并截图核验。
