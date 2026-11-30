# 方案评估与实施蓝图：`<fig>` 图片块级渲染、`<alt>` 元素建模与图片可编辑性修复

> **状态**：✅ 已实施（C1–C5 + W1–W9 + 样式/i18n）  
> **上游架构基线**：[architecture-and-plan.md](../architecture-and-plan.md)  
> **触发场景**：手册 `653633ae-623a-4dc1-9dd7-ff49ed6f00c0` 中 `concepts/assembly-composition.dita` 的 `<fig><image>` 显示异常，以及"插入新 `<image>` 后无法编辑"  
> **评估方式**：在运行中的工作台（localhost:5173）实机复现 + 全链路静态代码走查 + ProseMirror 位置/选择/键盘/句柄行为核查 + DITA 1.3 规范与本地 DTD 交叉核对

---

## 1. 问题现象与复现结论

| 现象 | 实机验证结果 |
| :--- | :--- |
| `<fig>` 内图片"无法正常显示" | **不是资源 404**。`/api/assets/resolve?...img_001.png` 实际返回 968×737 PNG（HTTP 200，393 KB）；但编辑器把它渲染成 `max-height: 18px` 的行内缩略图（`apps/web/src/styles/panels.css:157`）+ `IMG · ../images/img_001.png` 元数据条 |
| `<alt>` 子元素显示为黄色 unknown 徽标 | `<alt>` 未建模，落入 `unknown_inline`，即使在"无标签"模式也显示 `<alt>` 徽标（`UnknownPassthroughNodeView`） |
| 插入新 `<image>` 后无法编辑 | 空图片节点无法被选中：属性检查器始终显示 `<p>`/`<fig>`，点击预览区、点击 `<image>` 标签胶囊、点击面包屑均无法让 `<image>` 成为 `activeItem` |

被复现文档的 XML 形态（来自导入/AI 生成链路，**没有 `@placement`**）：

```xml
<fig>
  <title>图1.1 电驱系统总成</title>
  <image href="../images/img_001.png">
    <alt>电驱系统总成构成示意图，包含控制器总成、电机总成和减速器总成</alt>
  </image>
</fig>
```

---

## 2. 根因（全部已验证）

### 2.1 块级判定只认 `@placement`，漏掉 "fig 直接子元素" 规则

`packages/dita-core/src/prosemirror/converter.ts:123-128`：

```ts
function isBlockChildElement(el: slimdom.Element): boolean {
  if (el.tagName === 'image') {
    return el.getAttribute('placement') === 'break';
  }
  return isBlockElementName(el.tagName);
}
```

而同文件 `:463` 的注释明确写着 *"Block `<image>` (e.g., `placement="break"` **or direct child of `<fig>`**)"* —— 注释与实现不一致，第二条规则从未实现。同时 `serializer.ts`（`:94`、`:121`、`:248`）也仅认 `placement === 'break'`。无 `@placement` 的 fig 图片被塞进 `xml_text_block`，以 `dita_image_inline`（行内）渲染。

### 2.2 `<alt>` 子元素未建模，读写走已弃用的 `@alt`

- `alt` 在 `DITA_BLOCK_TAGS`（`dita-elements.ts`），不在 `MODELED_INLINE_TAGS` → PM 侧成为 `unknown_inline`。
- `DitaImageNodeView.renderPreview()` 只读 `getRawAttr(attrs, 'alt')`（`node-views.ts:380`），读不到 `<alt>` 子元素文本 → 元数据条与 `img.alt` 均缺失。
- `XrefImageDialog` 确认时把 alt 写成 `attrs` 里的 `alt` 属性（`XrefImageDialog.tsx:153`）。
- **规范核对**：DITA 1.3 规范 `image` 元素页明确标注 `@alt` 为 **(DEPRECATED)**，"use the `alt` element instead"；本地 DITA-OT 1.3 DTD（`commonElements.mod`）中 `image.content = ((alt)?, (longdescref)?)`、`image.attributes` 仍兼容 `alt CDATA #IMPLIED`。即：`@alt` 合法但弃用，`<alt>` 子元素是推荐写法。

### 2.3 图片节点无法被选中（"插入后无法编辑"的直接原因）

图片在 Schema 中是非 atom 容器（`schema.ts:273` `dita_image_block: any_block*`、`:372` `dita_image_inline: inline*`），而：

- `selectNodeAtPos()`（`node-edit-commands.ts:295-309`）只对 `node.isAtom` 使用 `NodeSelection`，其余一律 `Selection.near(resolve(pos+1))`；
- 脚本级验证：对一个空 `dita_image_block`（`any_block*` 内容），`Selection.near(doc.resolve(imgPos+1), 1)` **落到前一个 `<p>` 的末尾**（而非图片内部）——因为图片不是 textblock，ProseMirror 会向别处搜索合法文本位置；
- `selectFirstEditablePos()`（`node-helpers.ts:30-47`）找不到内部 textblock 后同样落入 `Selection.near()` → 结果相同；
- `DitaImageNodeView` 的预览区没有任何点击选中逻辑。

三者的叠加效果：空图片插入后光标回到前一个段落；唯一能选中的入口（标签胶囊 / 面包屑）走同一条 `selectNodeAtPos`，同样失效。

> 对照实验：空 `dita_p`（textblock）执行 `Selection.near(resolve(pos+1))` 会正确落在段落内部。说明问题完全出在 "image 不是 textblock" 这一点上。

---

## 3. 评估结论：核心修正与关键补充

全链路走查后，以下 **3 处修正** 与 **6 处补充** 均已并入第 4 节最终实施清单。

### 3.1 修正一：**不要** 把 `alt` 在 `DITA_BLOCK_TAGS` / `DITA_INLINE_TAGS` 之间搬动

1. **翻译链路保护**：`DITA_INLINE_TAGS` 的成员资格直接影响翻译分词（`segment-extractor.ts:348,361,491,527`、`translation-qa.ts:72`、`incremental-diff.ts:532`）。若把 `alt` 移入 inline 集合，`<alt>` 将不再作为独立可翻译段，违背 DITA 推荐 `<alt>` 便于独立翻译的设计初衷。
2. **PM 转换不依赖 taxonomy 集合**：`convertInlineNode()` 查的是 `MODELED_INLINE_TAGS`（`converter.ts:207`），`dita_alt` 建模仅需 `MODELED_INLINE_TAGS` + Schema 节点 + `PM_NODE_TO_DITA_TAG`。
3. **`<object>` 内 `<alt>` 零回归**：`alt` 保留在 `DITA_BLOCK_TAGS`，使 `<object>` 内的 `<alt>` 仍走 `unknown_block` 原路径。

> **结论**：`DITA_BLOCK_TAGS` / `DITA_INLINE_TAGS` 完全不动。"XML 层块/行内分类" 与 "PM 节点建模" 允许分歧（`image` 在 `DITA_INLINE_TAGS` 却拥有块级 `dita_image_block`，即为先例）。

### 3.2 修正二：放弃 `selectFirstEditablePos` 空 textblock 自检泛化，统一所有块操作命令的 `NodeSelection`

- `Selection.near` 对普通空 textblock 本来就有效；而对图片来说，光标落在图片内部意味着打字会写入 **`<image>` 直下的非法裸文本**，正确选区必须是 **`NodeSelection`**。
- 除 `selectNodeAtPos()`、`selectFirstEditablePos()` 外，走查发现 `moveDitaNodeSibling`、`duplicateDitaBlockAtPos`、`moveDitaBlockToGap`、`moveDitaNodeByOutline`（`node-edit-commands.ts:201,242,286,347`）在操作后同样调用 `Selection.near(resolve(pos+1), 1)`，拖拽/复制 `dita_image_block` 后会把光标掉进裸 `<image>`。
- **要求**：在 `node-helpers.ts` 抽统一辅助函数 `isImagePmNode(node)` / `isNodeSelectionPreferred(node)` / `selectNodeTarget(tr, pos, node)`，上述 6 处选区逻辑全部复用；`selectFirstEditablePos` 遍历子树时跳过 `isImagePmNode`（例如插入 `<fig>` 骨架时聚焦在 `<title>` 而非进入 `<image>`）。

### 3.3 修正三：对齐 `serializer.ts` 块级判定并过滤 `dita_image_block` 内的纯格式空白（阻断序列化缩进污染）

原设想让 `convertBlockElement()` 的 image 分支直接调用 `convertInlineChildren()`，存在严重隐患：

- `<image href="...">\n    <alt>...</alt>\n  </image>` 经 `convertInlineChildren()` 后，会把 `\n    ` 和 `\n  ` 作为**字面文本节点**直接留在 PM 的 `dita_image_block` 内；
- 这会在 `contentDOM` 中产生多余首尾空格与非法光标停靠位，且在 `updateImageNode` 把 `<alt>` 置顶并保留其余子节点时，若 `serializer.ts` 仍把无 `@placement` 的 `<fig><image>` 当行内节点原样输出，将产出 `<image href="..."><alt>new</alt>\n    \n  </image>` 的错乱缩进；
- 事实上，改前 `convertBlockContainerChildren()` 对 `dita_image_block` **原本就会丢弃纯格式空白**，且 DITA 1.3 中 `<image>` 是 element-only 内容模型 `(alt?, longdescref?)`。

**要求**：

1. 在 `dita-elements.ts` 抽共享纯函数：
   ```ts
   export function isBlockImageElement(
     placement: string | null | undefined,
     parentTagName?: string | null,
   ): boolean {
     if (placement === 'break') return true;
     if (placement === 'inline') return false;
     return parentTagName === 'fig' || parentTagName === 'figgroup';
   }
   ```
2. `converter.ts`（`isBlockChildElement`）与 `serializer.ts`（`hasBlockChildren`、`hasNonWhitespaceTextOrInline`、混合内容循环）**同步使用 `isBlockImageElement`**；
3. `converter.ts` 的 `convertBlockElement` image 分支使用 `convertImageBlockChildren(el, ctx)`：跳过 `isPureWhitespaceText(child)`，其余节点交 `convertInlineNode`（保留 `dita_alt`、注释、PI、`longdescref` 及任何非空白文本）。

> **逐字节推演**：多行 `<fig><title>...</title><image href="..."><alt>...</alt></image></fig>`（无 `@placement`）、无标题 `<fig><image href="..."><alt>...</alt></image></fig>`（`concept-elements.test.ts`）以及 fixture 09 均达到 **100% 逐字节精确往返**；编辑 `<alt>` 仅产生 1 行最小 Git Diff；全部 10 个 golden fixture 零冲突。单行手写 `<fig><image ...><alt>...</alt></image></fig>`（如旧 demo）保存时会与 `placement="break"` 一致地格式化为标准多行缩进。

### 3.4 补充一：`isolating: true` + 完整的 `Enter` / `Backspace` / 文本输入守卫

`dita_image_block` 变为 textblock 后，走查定位到 4 类必须兜底的编辑陷阱：

1. **边界隔离**：`dita_image_block` 增加 `isolating: true`，防止 ProseMirror 内置 `joinBackward` / `splitBlock` / `lift` 跨图片边界吞并节点；
2. **`handleDitaEnter`（`enter-commands.ts`）**：
   - `selection instanceof NodeSelection && selection.node.type.name === 'dita_image_block'`：若父容器允许 `<p>`，在图片后插入新 `<p>` 并聚焦；否则移动光标到图片后并吞掉按键（防止落入 `baseKeymap` 的 `createParagraphNear` 生成非法 `xml_text_block`）；
   - 光标在 `dita_image_block` 或其内部 `dita_alt` 中：不要落入规则 9（`parent.isInline`）导致退出到裸 `<image>`，也不要 `splitBlock` 拆出两个 `<image>` —— 直接将选区设为所属 `dita_image_block` 的 `NodeSelection` 并返回 `true`；
   - 光标在 `dita_image_inline` 或其内部 `dita_alt` 中：将光标跳至 `dita_image_inline` **之后**回到外层段落；
   - `<title>` 规则（行 60–64）：若下一兄弟是 `dita_image_block`，按 `selectNodeTarget` 选中图片而非 `Selection.near` 掉进裸 `<image>`；
3. **`handleDitaBackspace`（`node-edit-commands.ts`）**：
   - 空 `dita_alt` 删除后若父节点为图片，将选区转为该图片的 `NodeSelection`（不留在裸 `<image>`）；
   - 若 `parent` 为 `dita_image_block` / `dita_image_inline` 且偏移为 0，直接转为该图片的 `NodeSelection` 并返回 `true`（阻断 `joinBackward` 把图片合并进前一段落/标题）；
4. **`handleTextInput`（`use-visual-editor-view.ts`）**：
   - 当 `$pos.parent` 直接是 `dita_image_block` / `dita_image_inline`（非 `dita_alt` 内部）时返回 `true` 拦截裸文本输入；在 `dita_alt` 内不触发 `/` 插入菜单。

### 3.5 补充二：通用菜单排除 `alt` + 核心内容模型闭环

- 按 `AGENTS.md §4.8` 单一事实源要求，在 `dita-structure.ts` 的 `DITA_SEQUENCE_MODEL` 补 `image: [optional('alt'), optional('longdescref')]`，使可视化结构诊断、CodeMirror 6 XML linter 与 XML 补全自动获得单 `<alt>` 基数与顺序校验；
- 在 `dita-rules.ts` 的 `DITA_CONTENT_MODEL` 补 `alt: ['b', 'i', 'u', 'ph', 'keyword', 'term', 'varname', 'codeph']`（符合 DITA 1.3 `alt.content`）；
- 在可视化行内气泡（`inline-selection.ts:200`）与 `/` 插入菜单的 inline 分组（`selection-info.ts:191`）中排除 `alt`（与 `image` 同等待遇），`<alt>` 的创建/编辑由图片弹窗与画布 `<alt>` caption 承担。

### 3.6 补充三：强类型更新载荷、失效目标校验与弹窗/骨架细节修复

- **强类型更新载荷（不碰 `@placement`）**：`updateImageNode(nodePos, payload)` 采用强类型 `ImageUpdatePayload = { href?: string; keyref?: string; alt?: string }`，显式只改 `href`/`keyref`/`<alt>` 并移除已弃用 `@alt`，**绝不写入或改动 `placement` 及其他属性**（满足最小 Diff 红线）；编辑模式禁用 `placement` 切换。仅在 `createDitaElementSkeleton` / `insertInlineImage` 入口保留 `splitImageAltAttrs` 兼容旧 `RawAttrs` 传参；
- **目标失效校验**：确认编辑前重新 `doc.nodeAt(pos)` 校验节点仍存在且为图片，失效则提示并安全中止/降级，绝不写脏数据；
- **弹窗表单重置缺陷修复**：`XrefImageDialog.tsx:55-91` 的 `useEffect` 目前依赖 `workspaceImages` / `topicTitles` 等引用，上传图片刷新列表时会意外清空用户已填写的 `href`/`alt`；改为仅在弹窗打开或 `mode`/`initialImage` 变化时初始化，并补齐 `href` 为空时通过 `keyspace` 回退解析 `keyref` 预览图；
- **骨架 `keyref` 缺陷修复**：`element-skeleton.ts:277` 仅在 `!hasHref && !hasKeyref` 时才补默认占位 `href="../images/diagram.svg"`。

### 3.7 补充四：`VisualEditor.tsx` 块句柄对齐修复

- `resolveHandleAnchor`（`VisualEditor.tsx:390`）：`isTextblock` 默认用 `coordsAtPos(blockPos + 1)` 对齐文本基线，对 280px 高的 `dita_image_block` 会把左侧句柄错位到图片底部的 `contentDOM`；需排除 `dita_image_block`（改用 `rect.top` 对齐卡片顶部）；
- `syncBlockHandle`（`VisualEditor.tsx:421`）：当 `pinned === null` 且选区为块级 `NodeSelection` 时，优先调用 `findBlockHandleTargetForNode(view.state, selection.from)`，使点击图片直接把句柄定位在图片本身而非父容器。

### 3.8 补充五：`DitaImageNodeView` 预览防重建与显式编辑入口

- **缓存渲染签名防闪烁/防打断 `dblclick`**：`renderPreview()` 目前每次 `update()` 都清空并重建 `<img>`，可能在双击间隙或行内编辑 `<alt>` 时引发图片闪烁甚至破坏浏览器 `dblclick` 触发；缓存渲染签名（`href|keyref|resolvedSrc|alt|hasAltChild|isBlock`），签名未变时不重建 DOM；
- **加载态样式控制**：通过 `dita-nv-image-loaded` 类（在 `img.onload` 及 `img.complete && img.naturalWidth > 0` 时添加，`onerror` 时移除）同时隐藏块级与行内图片的 `IMG · path` 元数据条；缺图时保留错误条，且若已存在 `dita_alt` 子元素则错误条不重复拼接 alt 文本；
- **显式可发现入口**：除 `previewEl` 上的 `mousedown`（选中）+ `dblclick`（编辑）外，在 `previewEl` 右上角提供悬停/选中可见的紧凑“编辑”按钮（只读隐藏），并在 `AttributesPanel` 选中 `<image>` 时提供“编辑图片…”按钮，兼顾发现性与键盘可访问性。

---

## 4. 最终实施方案（已并入全部修正与补充）

### 4.1 Core（`@dita/core`）

| # | 文件 | 改动 |
| :--- | :--- | :--- |
| C1 | `model/dita-elements.ts` + `src/index.ts` | 新增 `MODELED_INLINE_TAGS` 项 `['alt','dita_alt']`、`PM_NODE_TO_DITA_TAG` 项 `['dita_alt','alt']`；新增并导出 `isBlockImageElement(placement, parentTagName)`。**`DITA_BLOCK_TAGS` / `DITA_INLINE_TAGS` 保持不动（修正一）** |
| C2 | `prosemirror/schema.ts` | `makeTextBlockSpec` 支持 `isolating?: boolean`；`dita_image_block` 改为 `makeTextBlockSpec('image','figure',{ isolating: true })`（`content: 'inline*'`, `group: 'any_block'`）；新增 `dita_alt: makeInlineNodeSpec('alt','span')` |
| C3 | `prosemirror/converter.ts` | `isBlockChildElement(el, parentTagName?)` 改调 `isBlockImageElement`；`elementContainsBlockChild()`、`convertBlockContainerChildren()` 透传父 tag；新增 `convertImageBlockChildren(el, ctx)` 跳过 `isPureWhitespaceText`；`convertBlockElement()` image 分支改用 `convertImageBlockChildren()` 并同步修正 `:463` 注释 |
| C4 | `xml/serializer.ts` | `hasBlockChildren()`、`hasNonWhitespaceTextOrInline()` 及混合内容循环将 `placement === 'break'` 升级为 `childEl.tagName === 'image' && isBlockImageElement(childEl.getAttribute('placement'), element.tagName)`（修正三） |
| C5 | `model/dita-rules.ts` + `model/dita-attr-docs.ts` + `model/dita-structure.ts` | `alt` 规格补 `pmNodeType: 'dita_alt'` 并更新中英文描述；`DITA_CONTENT_MODEL` 补 `alt` 允许的行内子元素；`ELEMENT_SPECIFIC_ATTRS.image` 移除已弃用 `alt`；`dita-attr-docs.ts` 更新 `alt` 为已弃用说明；`DITA_SEQUENCE_MODEL` 新增 `image: [optional('alt'), optional('longdescref')]` |

### 4.2 Web 编辑链路（`@dita/web`）

| # | 文件 | 改动 |
| :--- | :--- | :--- |
| W1 | `visual/commands/node-helpers.ts` | 新增 `isImagePmNode()`、`isNodeSelectionPreferred()`、`selectNodeTarget()`；`selectFirstEditablePos()` 在遍历前对图片走 `NodeSelection`，遍历子孙时跳过 `isImagePmNode`（修正二） |
| W2 | `visual/commands/node-edit-commands.ts` | `selectNodeAtPos`、`moveDitaNodeSibling`、`duplicateDitaBlockAtPos`、`moveDitaBlockToGap`、`moveDitaNodeByOutline` 全部复用 `selectNodeTarget()`；新增 `updateImageNode(nodePos, payload: ImageUpdatePayload)`（单事务更新 `href`/`keyref`/`<alt>`、移除旧 `@alt`、**绝不触碰 `placement` 及其他属性**、保留注释/`longdescref`、过滤残留纯空白、维持 `NodeSelection`）；增强 `handleDitaBackspace` 守卫空 `dita_alt` 删除与图片首位置防 `joinBackward` |
| W3 | `visual/commands/element-skeleton.ts` + `visual/commands/inline-commands.ts` | 抽公共 `splitImageAltAttrs` / `makeAltNode` / `makeImageNode`；`fig` / `image` 骨架与 `insertInlineImage()` 产出 `<alt>` 子元素、无 `@alt`；`image` 骨架仅在 `!hasHref && !hasKeyref` 时补默认占位 `href`；行内插入保持光标在图片之后 |
| W4 | `visual/commands/enter-commands.ts` + `commands/index.ts` | `handleDitaEnter` 处理块级图片 `NodeSelection`（插 `<p>` 或跳出）、光标在 `dita_image_block`/`dita_alt`（转 `NodeSelection`）、光标在 `dita_image_inline`/`dita_alt`（跳到行内图后）、`<title>` 后紧跟图片块；导出 `updateImageNode` 与 `ImageUpdatePayload` |
| W5 | `visual/selection-info.ts` + `visual/inline-selection.ts` | 行内插入分组与气泡排除 `alt`；`findLegalAncestorDepthForBlock` 跳过 `'image'`（或 `node.isTextblock`） |
| W6 | `visual/node-views.ts` | `DitaImageNodeView`：接收 `view`/`getPos`/`onEditImage`/`isReadOnly`；`extractImageAltText()` 按 `dita_alt` → `unknown_inline[alt]` → `@alt` 取值；缓存 `lastPreviewKey` 防无关重建；`previewEl` 绑定 `mousedown`（`NodeSelection` + `focus`）、`dblclick`（编辑弹窗）及显式编辑按钮（只读隐藏）；`stopEvent` 仅拦截 `previewEl`，不拦截 `contentDOM`；加载成功切 `dita-nv-image-loaded` 类隐藏元数据条、失败保留缺图提示（有 `dita_alt` 时不重复拼 alt） |
| W7 | `visual/VisualEditor.tsx` + `visual/use-visual-editor-view.ts` + `visual/editor-handle.ts` | `use-visual-editor-view.ts` 透传 `onEditImageRef` 并在 `handleTextInput` 拦截裸 `<image>` 文本输入与 `<alt>` 内 `/` 菜单；`VisualEditor.tsx` 透传 `onEditImage` 并修复 `resolveHandleAnchor`（图片块按 `rect.top`）与 `syncBlockHandle`（块级 `NodeSelection` 命中图片本身）；`editor-handle.ts` 新增 `updateImage()` |
| W8 | `components/XrefImageDialog.tsx` + `visual/AttributesPanel.tsx` + `App.tsx` | `XrefImageDialog` 支持 `initialImage` 编辑模式（禁用 `placement`、区分标题/按钮、修复 `useEffect` 依赖避免上传重置表单、支持 `keyref` 预览回退、结构化 `onConfirmImage` 回调）；`AttributesPanel` 选中 `<image>` 且非只读时展示“编辑图片…”按钮；`App.tsx` 维护 `imageEditTarget` 并在确认前重校验目标节点仍为图片 |
| W9 | `services/demo-workspace.ts` | 示例 `<image ... alt="…">` 改为 `<image ...><alt>…</alt></image>` |

### 4.3 样式与 i18n

- `styles/visual-blocks.css`：
  - `.dita-nv-image-block`：`position: relative` 与 `.ProseMirror-selectednode` 蓝色选中外框；
  - `.dita-nv-image-block.dita-nv-image-loaded .dita-nv-image-meta` 与 `.dita-nv-image-inline.dita-nv-image-loaded .dita-nv-image-meta` 隐藏已加载图片的冗余路径条；
  - `.dita-nv-image-block .dita-nv-image-alt-slot`：块级图片下方柔和 caption 排版（空时 `:empty` 隐藏不占高）；
  - `.dita-nv-image-inline:not(.ProseMirror-selectednode) .dita-nv-image-alt-slot`：无标签模式下隐藏行内 alt 槽降低噪音，选中或显示标签时展开；
  - `.dita-nv-image-edit-btn`：预览右上角紧凑编辑按钮（悬停/选中显示，只读不渲染）。
- i18n（`zh-CN` / `en` 双语，parity 测试强制）：
  - `structure.ts`：`xref.dialogTitleImageEdit`、`xref.updateImage`；
  - `editor.ts`：`nodeView.imageEdit`、`nodeView.imageEditHint`、`attributes.editImage`。

---

## 5. 兼容性与风险矩阵

| 风险 | 等级 | 评估依据 | 缓解 |
| :--- | :--- | :--- | :--- |
| fixture 09 及全部 golden fixture 回归 | 🟢 低 | 已全量扫描 `packages/dita-core/test/fixtures/`，仅 fixture 09 含 `<fig><image>`（已有 `placement="break"`） | 实施时优先跑 `roundtrip.golden.test.ts` |
| 无 `@placement` `<fig><image>` 保存空白污染 | 🟢 低 | 修正三对齐 `converter.ts` 与 `serializer.ts` 并过滤纯格式空白 → 多行文档逐字节无损，编辑 `<alt>` 仅 1 行 Diff | 补专测覆盖有/无 `<title>` 与编辑后往返 |
| 翻译分词/增量 Diff 行为变化 | 🟢 低 | `DITA_BLOCK_TAGS` / `DITA_INLINE_TAGS` 不动 → `segment-extractor` / `incremental-diff` / `translation-qa` 输入零变化 | 跑 `@dita/core` 全量测试确认 |
| `dita_image_block` 变 textblock 的连带（Enter/Backspace/句柄/拖放） | 🟢 低 | 已定位全部消费点：`isolating: true` + Enter/Backspace/TextInput 守卫 + `resolveHandleAnchor`/`syncBlockHandle` 修复 + 6 处命令统一 `selectNodeTarget` | 补齐对应单元与交互用例 |
| `<image>` 内直接打字产生非法裸文本 | 🟢 低 | `NodeSelection` 覆盖插入/点击/移动 + `handleTextInput` 拦截裸 `<image>` 输入 + `Enter`/`Backspace` 不滞留裸 `<image>` | 自动化覆盖 `dita_alt` 与裸 `<image>` 场景 |
| 旧文档仅含 `@alt`（如 fixture 06 `hazardsymbol`、fixture 09） | 🟢 低 | `@alt` 合法（弃用）；`rawAttrs` 无损透传；`extractImageAltText()` 自动回退读取 | 不做自动迁移，仅用户编辑该图时迁移为 `<alt>` |
| `<object>` 内 `<alt>`（unknown_block 容器） | 🟢 低 | `alt` 仍在 `DITA_BLOCK_TAGS` → `<object>` 内 `<alt>` 维持原路径，零变化 | 现有 passthrough 测试覆盖 |
| 双击与 `mousedown` / DOM 重建冲突 | 🟢 低 | `lastPreviewKey` 缓存避免重建 `<img>` + 预览显式“编辑”按钮 + 属性面板“编辑图片…”按钮三重保障 | 浏览器实测点击、双击与按钮入口 |

---

## 6. 测试与验收清单

### 6.1 自动化

| 层 | 用例 |
| :--- | :--- |
| core | `<fig><title/><image href><alt>…</alt></image></fig>`（无 `@placement`）与 `<figgroup><image/></figgroup>` → `dita_image_block` + `dita_alt`（无残留空白文本子节点），round-trip **逐字节精确一致** |
| core | `<fig><image href placement="inline"/></fig>` 仍为 `dita_image_inline` |
| core | `concept-elements.test.ts:191` 按新设计更新（**唯一有意变更的既有断言**）：`<alt>` 建模为 `dita_alt` 且整段 XML 逐字节往返 |
| core | `<image>` 内双 `<alt>` 或 `<longdescref>` 位于 `<alt>` 之前触发 `DITA_SEQUENCE_MODEL` 诊断 |
| core | fixture 09 golden（含 `@alt` + `<alt>` 双写）逐字节通过；`dita-structure` / `segment-extractor` / `incremental-diff` 全量回归 |
| web | 插入块级图片 → `selection instanceof NodeSelection` 且 `activeItem.tagName === 'image'`；`createDitaElementSkeleton('image'\|'fig')` 与 `insertInlineImage` 产出 `<alt>` 且无 `@alt`；`keyref` 图片不误补占位 `href` |
| web | `updateImageNode` 原地更新 `href`/`keyref`/`<alt>`、迁移删除旧 `@alt`、**不新增/改动 `@placement`**、保留注释/`longdescref`、单事务单步撤销 |
| web | `selectNodeAtPos`、`moveDitaNodeSibling`、`duplicateDitaBlockAtPos`、`moveDitaBlockToGap`、`moveDitaNodeByOutline` 对 `dita_image_block` 均维持 `NodeSelection` |
| web | `handleDitaEnter`（`NodeSelection`、光标在 `dita_alt`、光标在 `dita_image_block`/`dita_image_inline`）与 `handleDitaBackspace`（空 `dita_alt` 删除、图片首位置防 `joinBackward`）全覆盖 |
| web | `buildInsertContextGroups` 与 `getInlineBubbleInfo` 在 `<image>` 上下文排除 `alt`；`document-outline.test.ts` 与 i18n parity 测试通过 |
| 全仓 | `pnpm -r build && pnpm -r typecheck && pnpm -r test` |

### 6.2 手动验收（以触发文档为准）

1. `<fig>` 图片以大图显示（`max-height: 280px`），加载成功后隐藏 `IMG · path` 元数据条，`<alt>` 显示为底部 caption，无黄色 `<alt>` 徽标；
2. 工具栏插入块级图片后立即选中，右侧属性检查器显示 `<image>` 及“编辑图片…”按钮，左侧块句柄对齐图片顶部；
3. 点击图片预览、`<image>` 标签胶囊、面包屑均可重新选中；
4. 双击图片、点击预览编辑按钮或属性面板“编辑图片…”按钮均可打开编辑弹窗，正确预填 `href` 与 `alt`（`placement` 禁用）；上传替换图片不清空当前表单；修改 `alt` 确认后源码仅更新 `<alt>` 行、无新增 `@alt` 或 `@placement`，`Cmd+Z` 单步撤销；
5. 在 `<alt>` 内直接编辑、按 `Enter`/`Backspace` 均不产生非法裸文本且不拆分/吞并 `<image>`；源码 / 可视化往返无意外 diff；检出（Check-out）→ 编辑 → 保存 → DITA-OT 严格校验 0 问题。

---

## 7. Non-Goals（本期明确不做）

- **`longdescref` / `longdesc` 建模**：保持 passthrough 无损；
- **inline ↔ block placement 转换命令**：涉及节点类型转换与插入位置重解析，删除后重插即可；
- **存量 `@alt` 自动迁移**：仅在用户主动编辑对应图片时迁移为 `<alt>` 子元素；
- **发布链路 / DITA-OT / ingest 提示词改动**：XML 输出与 Phase 14 提示词（已是 `<alt>` 子元素写法）均不变；
- **可视化 placement 编辑器 / 图片尺寸拖拽**等增强 UX。

---

## 8. 实施顺序建议

1. **C1–C5**（core 判定共享、Schema + `isolating`、转换器与序列化器对齐、规则/序列模型）→ 跑 `@dita/core` 全量测试，确认 golden fixture 与翻译用例零回归；
2. **W1–W5**（选区统一、骨架/更新命令、Enter/Backspace 守卫、菜单排除）→ 跑 `@dita/web` 命令与选区测试；
3. **W6–W7**（NodeView 预览缓存/交互/编辑按钮 + `handleTextInput` 守卫 + 块句柄修复）→ 浏览器实测点击、双击、按键与句柄对齐；
4. **W8–W9**（编辑弹窗 + `AttributesPanel` 按钮 + `App.tsx` 接线 + demo 修正）→ 走完手动验收清单；
5. 样式与双语 i18n 收尾 → 全仓 `pnpm -r build && pnpm -r typecheck && pnpm -r test` → `graphify update .` 保鲜知识图谱。
