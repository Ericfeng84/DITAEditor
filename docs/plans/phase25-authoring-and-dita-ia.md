# Phase 25 详细设计方案与实施计划：高频写作体验与完整 DITA 1.3 信息架构补齐

> **状态**：✅ 已实现（Stage 1–4 全链路落地；Web 全栈 E2E、真实 DITA-OT 4.2.1 严格发布矩阵与真浏览器 QA 走查全部通过）  
> **阶段编号说明**：延续 [roadmap.md](../roadmap.md) 既定 Phase 25 规划；已落地的 [phase25-assistant-ui-refactor.md](./phase25-assistant-ui-refactor.md) 保留原文件名并在 [docs/README.md](../README.md) 标注为 AI UI 专项重构，不顺延后续 Phase 26–28 编号。  
> **基线对照**：[docs/roadmap.md](../roadmap.md) · [docs/design/versioning-model.md](../design/versioning-model.md) · [docs/design/dita-authoring-compliance.md](../design/dita-authoring-compliance.md) · [docs/design/workbench-ux-architecture.md](../design/workbench-ux-architecture.md) · [AGENTS.md](../../AGENTS.md)

---

## 一、目标说明（Goal Description）

**Phase 25** 补齐商业级技术文档团队在日常高频写作与大型手册信息架构维护中的最后一环，包含四大垂直支柱：

1. **`troubleshooting` 与 `glossentry` 精细建模及术语悬停释义**：将一等公民 Topic 从 4 类扩展至 6 类，完整支持 OASIS DITA 1.3 故障排查与术语词条内容模型，并打通正文 `<term keyref>` / `<abbreviated-form keyref>` 悬停释义预览闭环。
2. **Smart Paste 智能粘贴引擎**：在可视化编辑器中自动识别来自 Word / Google Docs / Confluence / 飞书 / Notion / 网页 HTML 及 Markdown 剪贴板内容，结合光标所在容器的 `DITA_SEQUENCE_MODEL` 转换为合规 DITA 1.3 结构（含合并单元格 CALS 表格、步骤映射与 Phase 13 草稿图片落盘）。
3. **Bookmap 一等公民支持**：从内核解析、模板、Map 树导航、引导式槽位拖拽到 `<booktitle>` / `<bookmeta>` 书籍元数据可视化编辑全面支持 `<bookmap>`，充分释放 Phase 15 印刷级 PDF 主题的封面与章节排版能力。
4. **`.ditaval` 双模可视化编辑器与 `<reltable>` 矩阵可视化编辑器**：消除条件过滤规则和关联表必须手写 XML 的门槛，提供与主工作台风格一致的可视化编辑体验并严守 100% 无损最小 Git Diff。

### 全局架构与工程不变量

```mermaid
flowchart TB
    subgraph Core["@dita/core (纯同构内核 · 零 Node 依赖 · node.nodeType 检查)"]
        S1Core["Stage 1: Topic 模型扩展\ndita-elements / dita-rules / dita-structure\nschema / converter / topic-templates\nsemantic-engine (GlossaryEntrySummary)"]
        S2Core["Stage 2: Smart Paste 引擎\npaste/html-normalizer (parse5)\npaste/markdown-heuristic\npaste/cals-builder · paste/smart-paste"]
        S3Core["Stage 3: Bookmap 内核\nmap/dita-map (BookmapMetadata & 槽位校验)\nmap/path-utils (.ditamap / .bookmap)\ntemplates/map-templates"]
        S4Core["Stage 4: 无损 DOM 写回器\nditaval/ditaval-editor\nmap/reltable"]
    end

    subgraph API["@dita/api (Phase 13 Draft Overlay & 真实 DITA-OT)"]
        FileAPI["modules/files/routes.ts\nkind 扩展: troubleshooting / glossentry / bookmap\n复用 POST /api/assets/upload (Phase 13 草稿图)"]
        PubAPI["modules/publish/\n允许 .bookmap 入口 · Phase 15 PDF Bookmap 验证"]
        ManualAPI["modules/manuals/ & translation/\n新建手册支持 Bookmap · 识别 .bookmap"]
    end

    subgraph Web["@dita/web (+ @dita/desktop 自动继承)"]
        S1Web["NewTopicDialog · NodeViews\nGlossaryHoverCard (<term> / <abbreviated-form>)\n帮助中心速查自动派生"]
        S2Web["smart-paste-plugin.ts\nSmartPasteToast (一键切纯文本)\n联动 Track Changes & onUploadImage"]
        S3Web["NewMapDialog · MapTreePanel\nBookmap 引导式拖拽 · BookmapMetadataCard"]
        S4Web["DitavalVisualEditor · NewDitavalDialog\nFileExplorer .ditaval 锁支持\nMapOverviewPane + ReltableEditorPane"]
    end

    S1Core --> FileAPI --> S1Web
    S1Core --> S2Core --> S2Web
    FileAPI --> S2Web
    S1Core --> S3Core --> PubAPI
    S3Core --> ManualAPI
    S3Core --> S3Web
    S4Core --> S4Web
```

全链路严格遵守 [AGENTS.md](../../AGENTS.md) 全部不变量：
- **100% 无损 XML 往返与最小 Git Diff**：Bookmap 元数据、`.ditaval` 规则、`<reltable>` 矩阵的所有可视化编辑均基于既有 `slimdom` 树定向变更 + `serializeXml()`，绝不丢失 `<?xml?>`、`<!DOCTYPE>`、注释、PI、命名空间与属性顺序。
- **同构零 Node 依赖**：`@dita/core` 仅引入已在 `pnpm-lock.yaml` 解析的纯 JS `parse5@^8.1.1`（零 Node 内置模块），全部 DOM 判断严守 `node.nodeType` 常量（绝不用 `instanceof slimdom.*`）。
- **Inline 节点建模原则**：`<abbreviated-form>` 与 `<term>` 一律建模为 ProseMirror inline node（非 Mark），保留精确 `rawAttrs` 与空元素形态。
- **Phase 13 干净基线与个人草稿叠加层**：剪贴板图片全部经 `POST /api/assets/upload` 落入调用者 `working_drafts` 二进制草稿层；`.ditaval` 与 Bookmap / `<reltable>` 编辑全面受 Check-out 锁与 `working_drafts` 保护，共享 `workDir` 始终 clean。
- **Source ↔ Visual 切换安全门禁**：`.ditaval` 与 Map 切回可视化视图前均执行 `checkXmlWellFormed()`，语法错误时阻断切换并定位报错行列。
- **双语国际化零退化**：所有新增文案同步维护 `zh-CN` / `en`，满足 `i18n-parity` 与 `no-hardcoded-cjk` 门禁。

---

## 二、已确认的产品与架构契约（Confirmed Decisions）

下表汇总 3 轮访谈确认的 **18 项决策**：

| 编号 | 决策主题 | 已确认契约 |
| :---: | :--- | :--- |
| **Q1** | 范围与阶段编号 | 目标为 `docs/roadmap.md` Phase 25（四大支柱）；归档至 `docs/plans/phase25-authoring-and-dita-ia.md`，保留 `phase25-assistant-ui-refactor.md` 原名作 AI UI 专项重构。 |
| **Q2** | 拆分节奏 | 全部四大支柱纳入同一份方案，拆分为 **4 个可独立测试、独立验收的垂直 Stage** 递进交付。 |
| **Q3** | Smart Paste 默认交互 | `Cmd/Ctrl+V` 默认静默智能粘贴（单步 `Cmd/Ctrl+Z` 撤销）+ 非阻塞底角提示条一键「改为纯文本粘贴」；`Cmd/Ctrl+Shift+V` 始终纯文本粘贴。 |
| **Q4** | 多端覆盖范围 | 聚焦 `@dita/web`（`@dita/desktop` 自动继承）+ `@dita/core` + 帮助中心速查 + 双语 i18n；`@dita/site` 沙箱仅自然继承内核能力并保证零回归。 |
| **Q5** | 交付门禁 | 对标 Phase 23/24 蓝图深度，明确批准前不改业务代码。 |
| **Q6** | Markdown 启发式识别 | 仅含 `text/plain` 且具明显块级 Markdown 特征时自动转为 DITA；普通单行/纯文本段落不误触发；同样支持一键切回纯文本。 |
| **Q7** | 剪贴板图片与外链 `<img>` | 剪贴板二进制图片与 `data:image/*` 自动上传至 Phase 13 草稿资产层（`images/`）；第三方 `http(s)://` 图片不做静默后端抓取，按 `<image href="..." scope="external"/>` 保留并提示。 |
| **Q8** | Smart Paste 与修订模式协同 | 开启 Track Changes 时，纯文本粘贴仍由 `track-changes-plugin` 拦截生成 `oxy_insert_*`；复杂结构化 Smart Paste 正常落位并触发 `onStructuralBypass` 提示，确保 DTD 合法。 |
| **Q9** | Bookmap 扩展名与入口 | 新建默认 `.ditamap`（`<bookmap>` 根 + `bookmap.dtd`），全链路同时兼容读取外部 `.bookmap`；「新建 Map」与「新建手册」入口均支持选择 Map / Bookmap。 |
| **Q10** | Bookmap 元数据表单 | 在 `MapOverviewPane` 为 `<bookmap>` 提供专属「书籍元数据」表单（`<booktitle>` + `<bookmeta>`），联动 Phase 15 印刷级 PDF 封面，无损保留未知子元素与注释。 |
| **Q11** | `.ditaval` 双模范围 | 可视化 ↔ XML 源码双模切换，覆盖全局默认、`<style-conflict>`、`<prop>`（联动 `profilingCatalog`）、`<revprop>` 及完整 `flag` 样式（含 `startflag`/`endflag`/`changebar`），基于 `slimdom` 增量无损写回。 |
| **Q12** | `glossentry` 与翻译术语库边界 | `<glossentry>` 保持为独立 DITA 1.3 读者侧术语 Topic，与 Phase 16 SQLite 翻译术语库解耦；打通新建、`<glossarylist>` 绑 `keys` 及正文 `<term>`/`<abbreviated-form>` 悬停释义。 |
| **Q13** | `<reltable>` 矩阵编辑能力 | `MapOverviewPane` 新增关联表 Tab：多表管理、默认 3 列模板（Concept/Task/Reference）、列 `@type`/`@linking` 编辑、行列增删、Map 树/文件树拖拽 + 下拉选择器双入口填入单元格、单条 `linking` 配置与无损写回。 |
| **Q14** | `.ditaval` 闭环入口 | 文件树新建菜单与 Map 树条件过滤条均新增「新建 `.ditaval`」；可视化顶栏提供一键「设为当前预览条件」；同步修复文件树 `.ditaval` 锁标记。 |
| **Q15** | Bookmap 引导式拖拽约束 | 节点新建仅推荐合法子标签，拖拽落位按 OASIS `<bookmap>` 槽位顺序插入并对非法目标高亮禁放提示；源码模式保留完全自由。 |
| **Q16** | `troubleshooting` / `glossentry` 粒度 | 完整建模 OASIS DITA 1.3 `troublebody`/`condition`/`troubleSolution`/`cause`/`remedy`/`responsibleParty` 与 `glossterm`/`glossdef`/`glossBody`/`glossAlt`/`glossAcronym` 等；正文 `<term keyref>` 与 `<abbreviated-form keyref>` 悬停弹出释义卡片。 |
| **Q17** | 同构 HTML 解析器 | `@dita/core` 显式依赖锁文件已存在的 `parse5@^8.1.1`（纯 JS，零 Node 依赖），保障浏览器与 Node Vitest 单测 100% 确定性一致。 |
| **Q18** | 4-Stage 实施顺序 | **Stage 1（`troubleshooting` & `glossentry`）→ Stage 2（Smart Paste）→ Stage 3（Bookmap）→ Stage 4（`.ditaval` & `<reltable>`）**。 |

---

## 三、分阶段实施与变更清单（Proposed Changes）

> **执行纪律**：每个 Stage 结束后均运行 `pnpm -r build && pnpm -r typecheck && pnpm -r test`，全部 4 个 Stage 完成后执行 Playwright Web E2E、真实 DITA-OT 4.2.1 发布校验及真浏览器 QA 巡检。

---

### Stage 1：`troubleshooting` & `glossentry` 全链路建模 + 悬停释义

> **目标**：补齐 6 类完整 DITA 1.3 Topic 体系，修复 `<glossterm>` 标题提取缺口，扩展语义索引与正文 `<term keyref>` / `<abbreviated-form keyref>` 悬停释义体验。

#### 1.1 `@dita/core` 内核模型与语义索引

##### [MODIFY] `packages/dita-core/src/model/dita-elements.ts`
- `DITA_TOPIC_ROOT_TAGS` 新增 `'troubleshooting'`、`'glossentry'`。
- `DITA_BLOCK_TAGS` 补齐缺失的术语块级标签：`'glossPartOfSpeech'`、`'glossStatus'`、`'glossUsage'`、`'glossScopeNote'`、`'glossSymbol'`、`'glossAbbreviation'`、`'glossShortForm'`、`'glossSynonym'`、`'glossProperty'`、`'glossAlternateFor'`。
- `DITA_STRUCTURAL_ELEMENT_CONTAINERS` 新增 `'troublebody'`、`'troubleSolution'`、`'glossBody'`、`'glossAlt'`。
- `MODELED_INLINE_TAGS` 新增 `'abbreviated-form'`；`PM_NODE_TO_DITA_TAG` 完整映射新增 20 个块节点与 `dita_abbreviated_form: 'abbreviated-form'`。

##### [MODIFY] `packages/dita-core/src/model/dita-rules.ts` & `dita-attr-docs.ts`
- 在 `DITA_CONTENT_MODEL`、`ELEMENT_SPEC_LIST`、`ELEMENT_SPECIFIC_ATTRS` 中补充：
  - `troubleshooting` 家族：`troubleshooting`、`troublebody`、`condition`、`troubleSolution`、`cause`、`remedy`、`responsibleParty`。
  - `glossentry` 家族：`glossentry`、`glossterm`、`glossdef`、`glossBody`、`glossPartOfSpeech`（`@value`）、`glossStatus`（`@value`）、`glossSurfaceForm`、`glossUsage`、`glossScopeNote`、`glossAlt`、`glossAcronym`、`glossAbbreviation`、`glossShortForm`、`glossSynonym`、`glossProperty`、`glossAlternateFor`。
  - `abbreviated-form`：允许出现在所有行内 prose 容器内，专属属性 `@keyref`、`@outputclass` + 通用过滤属性（OASIS 内容模型为 `EMPTY`）。
- 在 `xref`/`link`/`topicref`/`relcolspec` 的 `@type` 推荐枚举中补充 `'troubleshooting'`。

##### [MODIFY] `packages/dita-core/src/model/dita-structure.ts`
新增严格对齐 OASIS DITA 1.3 DTD 的顺序与基数规则（同步自动派生至应用内帮助中心）：

```ts
troubleshooting: [
  required('title'),
  optional('titlealts'),
  optional('shortdesc', 'abstract'),
  optional('prolog'),
  optional('troublebody'),
  optional('related-links'),
  many('troubleshooting'),
],
troublebody: [
  optional('condition'),
  some('troubleSolution'),
],
troubleSolution: [
  many('cause'),
  optional('remedy'),
],
remedy: [
  optional('title'),
  optional('responsibleParty'),
  required('steps', 'steps-unordered', 'steps-informal'),
],
glossentry: [
  required('glossterm'),
  optional('glossdef'),
  optional('prolog'),
  optional('glossBody'),
  optional('related-links'),
  many('glossentry'),
],
glossBody: [
  optional('glossPartOfSpeech'),
  optional('glossStatus'),
  optional('glossSurfaceForm'),
  optional('glossUsage'),
  optional('glossScopeNote'),
  many('glossSymbol'),
  many('glossAlt'),
  many('glossProperty'),
],
glossAlt: [
  optional('glossAbbreviation', 'glossAcronym', 'glossShortForm', 'glossSynonym'),
  optional('glossStatus'),
  many('glossProperty'),
  optional('glossUsage'),
  optional('glossScopeNote'),
  many('glossAlternateFor'),
],
```
并将 `condition`、`cause` 注册至 `OPEN_TAIL_CONTAINERS`。

##### [MODIFY] `packages/dita-core/src/prosemirror/{schema,converter,helpers}.ts`
- 新增对应的 ProseMirror 块节点及行内节点 `dita_abbreviated_form`（`inline: true, group: 'inline', content: 'inline*'`，确保空元素与属性 100% 无损往返）。
- `<glossPartOfSpeech value="noun"/>` 与 `<glossStatus value="approved"/>` 建模为无子文本的原子块节点（`atom: true`），通过属性面板编辑 `@value`。
- 修复 `getPmDocTitle()`：兼容首节点为 `dita_glossterm` 时提取标题。

##### [MODIFY] `packages/dita-core/src/templates/topic-templates.ts`
- 扩展 `DitaTopicTemplateType = 'concept' | 'task' | 'reference' | 'topic' | 'troubleshooting' | 'glossentry'`。
- 新增中英双语模板，使用 OASIS DITA 1.3 标准 DOCTYPE：
  - `troubleshooting`: `<!DOCTYPE troubleshooting PUBLIC "-//OASIS//DTD DITA Troubleshooting//EN" "troubleshooting.dtd">`
  - `glossentry`: `<!DOCTYPE glossentry PUBLIC "-//OASIS//DTD DITA Glossary Entry//EN" "glossentry.dtd">`

##### [MODIFY] `packages/dita-core/src/map/dita-map.ts` & `packages/dita-core/src/semantics/{conref,reference-graph,types,semantic-engine}.ts`
- 修复全链路标题提取（`extractDitaDocumentTitleFromDocument`、`indexTopicElements`、`reference-graph.ts:titleOf`）：当根元素为 `glossentry` 时读取 `<glossterm>`（并为 Stage 3 预埋 `bookmap` 读取 `<booktitle>/<mainbooktitle>`）。
- `CONREF_SPECIALIZATION_PARENT` 补充 `troubleshooting: 'topic'`、`glossentry: 'topic'`。
- `reference-graph.ts` 确保 `<abbreviated-form keyref="...">` 作为 `'keyref'` 边纳入反向引用（Where-Used）与安全重构。
- `semantics/types.ts` 新增 `GlossaryEntrySummary` 并挂载至 `ResolvedKeyrefResult.glossary`：

```ts
export interface GlossaryEntrySummary {
  filePath: string;
  id?: string;
  term: string;
  definition?: string;
  surfaceForm?: string;
  acronym?: string;
  abbreviation?: string;
  shortForm?: string;
  synonyms?: string[];
  usage?: string;
  partOfSpeech?: string;
  status?: string;
}
```
- `DitaSemanticIndex` 在索引 `glossentry` 文件时缓存 `GlossaryEntrySummary`（同步随 `cloneWithOverlay()` 继承个人草稿修改），并在解析 `DocumentSemanticOverlay.keyrefs` 时：
  - 若目标为 `glossentry`，自动填充 `resolved.glossary`；
  - 对 `<abbreviated-form keyref>`，其解析显示文本优先级遵循 OASIS DITA 1.3 规范：`glossSurfaceForm` > `glossAcronym` / `glossAbbreviation` > `glossterm`。

#### 1.2 `@dita/api` 文件创建接口扩展

##### [MODIFY] `apps/api/src/modules/files/{routes,workspace-fs,overlay-workspace}.ts`
- `createFileSchema.kind` 扩展为 `z.enum(['concept', 'task', 'reference', 'topic', 'troubleshooting', 'glossentry', 'map', 'bookmap', 'ditaval'])`。
- 模板分发路由接入 `createTopicTemplate('troubleshooting' | 'glossentry', ...)`（并在 Stage 3 接入 `'bookmap'`）。

#### 1.3 `@dita/web` 界面、骨架插入与术语悬停释义

##### [NEW] `apps/web/src/editor/visual/GlossaryHoverCard.tsx`
- 采用 `position: fixed` + 锚点 `getBoundingClientRect()` 视口边界自动翻转定位。
- 悬停于绑定有效 `glossentry` 的 `<term keyref>` 或 `<abbreviated-form keyref>`（约 180ms 防抖，移入卡片不消失）时展示词条名、词性/状态、首现形式/缩写、定义正文与「打开词条」按钮。

##### [MODIFY] `apps/web/src/editor/visual/node-views.ts`
- 将 `dita_abbreviated_form` 接入 `DitaRefInlineNodeView`。
- 为 `dita_term` 与 `dita_abbreviated_form` 绑定悬停事件回调驱动 `GlossaryHoverCard`。
- 为 `dita_glossPartOfSpeech` / `dita_glossStatus` 提供紧凑语义徽章渲染。

##### [MODIFY] `apps/web/src/components/{NewTopicDialog,EditorTabBar,TopicAuthoringGuide}.tsx`, `apps/web/src/map-tree/MapTreeNodeRenderer.tsx`, `apps/web/src/editor/outline/outline-model.ts`, `apps/web/src/editor/visual/commands/element-skeleton.ts`
- 新建 Topic 对话框扩展至 6 类（默认目录：`troubleshooting`、`glossary`），同步标签页图标徽标、大纲面板识别、作者指引及骨架插入。
- 视觉样式为 `condition`、`cause`、`remedy` 及 `glossterm`/`glossdef` 添加语义容器样式。
- `apps/web/src/i18n/messages/{zh-CN,en}/` 补齐全部中英文键。

---

### Stage 2：Smart Paste 智能粘贴引擎

> **目标**：让用户从 Word / Google Docs / Confluence / 飞书 / Notion / 网页 / Markdown 直接 `Cmd/Ctrl+V` 即可产出 100% 合规的 DITA 1.3 结构，含合并单元格 CALS 表格与 Phase 13 草稿图片，支持一键切纯文本与单步撤销。

#### 2.1 `@dita/core` 同构智能粘贴管线

##### [MODIFY] `packages/dita-core/package.json`
- 新增直接依赖 `"parse5": "^8.1.1"`（已存在于 `pnpm-lock.yaml`，纯 JS 零 Node 依赖）。

##### [NEW] `packages/dita-core/src/paste/types.ts`
定义核心跨包接口契约：

```ts
export type SmartPasteSourceKind = 'html' | 'markdown' | 'plain' | 'image';

export interface SmartPasteContext {
  parentTag: string;
  ancestorTags: readonly string[];
  topicRootTag: string;
  taskModel?: TaskContentModel;
  siblingTagsBefore?: readonly string[];
  siblingTagsAfter?: readonly string[];
  preserveWhitespace?: boolean;
}

export interface SmartPasteImagePlaceholder {
  placeholderId: string;
  sourceKind: 'data-uri' | 'external-url' | 'clipboard-file';
  src: string;
  mimeType?: string;
  alt?: string;
  placement: 'break' | 'inline';
}

export interface SmartPasteResult {
  sourceKind: SmartPasteSourceKind;
  ditaXmlFragments: string[];
  images: SmartPasteImagePlaceholder[];
  externalImageCount: number;
  warnings: Array<{ code: 'external-image' | 'table-flattened' | 'section-downgraded' | 'structure-adapted'; detail?: string }>;
  stats: { paragraphs: number; lists: number; tables: number; codeblocks: number; images: number };
}
```

##### [NEW] `packages/dita-core/src/paste/html-normalizer.ts`
- 使用 `parse5.parseFragment()` 解析剪贴板 HTML，清洗 Word（`mso-*`、`<o:p>`、条件注释）、Google Docs（`docs-internal-guid` 伪粗体）、飞书/Notion/Confluence 噪声，还原 `mso-list` 伪列表与含 `colspan`/`rowspan` 的表格 IR。

##### [NEW] `packages/dita-core/src/paste/markdown-heuristic.ts`
- `looksLikeMarkdown(plainText: string): boolean`：保守块级启发式判定（围栏代码块、ATX 标题、连续列表、GFM 表格、引用块或独立图片），普通纯文本不误触发；将 Markdown 转为同构 `PasteBlock` / `PasteInline` IR。

##### [NEW] `packages/dita-core/src/paste/cals-builder.ts`
- 基于占位网格算法将含 `colspan` / `rowspan` 的表格 IR 构建为 OASIS CALS `<table><tgroup cols="N"><colspec .../><thead>...</thead><tbody>...</tbody></tgroup></table>`（与 `cals-table.ts` 的 `parseCalsTgroup()` 互逆兼容）。

##### [NEW] `packages/dita-core/src/paste/smart-paste.ts`
- `convertClipboardToDita(input, context)`：驱动于 `isChildAllowed` & `DITA_SEQUENCE_MODEL`，覆盖：
  - 空白保留容器纯文本退化；
  - 纯行内/标题容器压平；
  - `<steps>`/`<steps-unordered>` 内列表自动映射 `<step><cmd>`；
  - **块结构提升**（`hasBlockStructure(blocks)`：多个块或首块非段落）：光标位于 `<p>` 时不再压平，而是提升到最近的块容器（`body`/`conbody`/`section`/`li`/`entry`/`note` …），`SmartPasteResult.promotion = 'block-container'`；`<step><cmd>` 内粘列表时提升为同级 `<step>`，`promotion = 'steps'`；单个纯行内段落仍走 inline 分支，保证 `<p>` 不被拆分；
  - 隐藏剪贴板节点（`hidden` 属性、`display:none`、`visibility:hidden`、`mso-hide:all`）一律丢弃；
  - 正文容器内标题转 `<section><title>`（不可用时降级 `<p><b>`）、合并单元格表格转 CALS `<table>`、代码块带 `outputclass="language-*"`、外链 `<a>` 补 `format="html" scope="external"`；
  - `data:image/*` 输出占位符待上传、`http(s)://` 输出 `<image href="..." scope="external"/>` 并记录 `externalImageCount`。
- 导出 `replaceSmartPasteImagePlaceholders(fragments, resolvedMap)`。

#### 2.2 `@dita/web` 编辑器集成与 Phase 13 图片闭环

##### [NEW] `apps/web/src/editor/visual/smart-paste-plugin.ts` & `SmartPasteToast.tsx`
- ProseMirror Plugin 挂载于 `use-visual-editor-view.ts`（位于 `createReviewPlugin()` 之后）：
  - `Cmd/Ctrl+Shift+V` 一次性强制纯文本粘贴；
  - 开启 Track Changes 时纯文本粘贴交由 `track-changes-plugin` 包裹 `oxy_insert_*`，结构化粘贴放行并触发 `onStructuralBypass()`；
  - 剪贴板二进制图片及 `data:image/*` 经 `onUploadImage` 走 Phase 13 `POST /api/assets/upload` 写入调用者草稿资产层，替换为 `relativeHref` 后以 **单笔原子事务** 落位（单步 `Cmd/Ctrl+Z` 撤销）；
  - `SmartPasteToast` 展示转换摘要（及外链图片提醒）与一键 **「改为纯文本粘贴」** 按钮；
  - `dispatchSmartPaste()` 在块提升时按选区形态落位（整段替换 / 段首插入 / 段尾插入 / 段中一分为二），`Cmd/Ctrl+Z` 与「改为纯文本粘贴」仍为单步。

##### [MODIFY] `apps/web/src/editor/visual/{use-visual-editor-view.ts,VisualEditor.tsx}` & `apps/web/src/App.tsx`
- 透传 `onUploadImage`（API 模式复用 `uploadWorkspaceImage` 并刷新草稿状态；`memory` 离线模式保留 data-URI）。

---

### Stage 3：Bookmap 一等公民支持

> **目标**：让 `<bookmap>` 享有与 `<map>` 同等完整的树形导航、槽位合规拖拽、书籍元数据可视化编辑与 Phase 15 印刷级 PDF 发布体验，默认 `.ditamap` 并兼容读取 `.bookmap`。

#### 3.1 `@dita/core` Bookmap 模型与解析/变异器

##### [MODIFY] `packages/dita-core/src/model/{dita-elements,dita-rules,dita-structure}.ts`
- `DITA_MAP_ROOT_TAGS` 新增 `'bookmap'`；`DITA_MAP_TREE_NODE_TAGS`、`DITA_MAP_CONTAINER_NODE_TAGS`、`DITA_BLOCK_TAGS`、`DITA_STRUCTURAL_ELEMENT_CONTAINERS` 完整补齐 Bookmap 结构与元数据标签。
- `DITA_SEQUENCE_MODEL` 新增 `bookmap`、`booktitle`、`frontmatter`、`booklists`、`part`、`backmatter` 顺序与基数规则。

##### [MODIFY] `packages/dita-core/src/map/{path-utils,dita-map}.ts`, `packages/dita-core/src/semantics/keyspace.ts`, `packages/dita-core/src/templates/map-templates.ts`
- `classifyDitaFileKind()` 将 `.bookmap` 与 `.ditamap` 统一归类为 `'ditamap'`，导出 `isDitaMapPath(path)`；`keyspace.ts:isSubmapReference()` 同步兼容 `.bookmap`。
- `DitaMapKind = 'map' | 'bookmap'`；`ParsedDitaMap` 新增 `bookMeta?: BookmapMetadata`。
- `extractDitaDocumentTitleFromDocument()` 与 `updateMapTitle()` 完整支持 `<booktitle>/<mainbooktitle>`。
- 新增 `updateBookmapMetadata(xml, patch)` 无损更新 `<booktitle>` 与 `<bookmeta>`。
- 新增 `getAllowedMapChildTags` / `canMapNodeAcceptChild` 与槽位感知的 `findDomInsertionAnchor()`。
- `map-templates.ts` 扩展 `DitaMapTemplateType = 'map' | 'bookmap'` 并提供双语 `bookmap` 模板。

#### 3.2 `@dita/api` 兼容性补齐

##### [MODIFY] `apps/api/src/modules/publish/{routes,publish-service}.ts`, `apps/api/src/modules/manuals/manual-registry-service.ts`, `apps/api/src/modules/translation/root-map.ts`
- 发布入口与 `REVIEW_SKIP_EXTENSIONS` 兼容 `.bookmap`；新建手册支持可选 `rootMapKind?: 'map' | 'bookmap'`。
- 使用真实 DITA-OT 4.2.1 实测 Phase 15 4 套 PDF 主题渲染 `<bookmap>`。

#### 3.3 `@dita/web` Bookmap 树、引导拖拽与元数据面板

##### [NEW] `apps/web/src/map-tree/BookmapMetadataCard.tsx`
- 挂载于 `MapOverviewPane.tsx`（`map.kind === 'bookmap'` 时呈现），可视化编辑 `<booktitle>` 与 `<bookmeta>`，联动只读态与 Check-out 锁引导。

##### [MODIFY] `apps/web/src/components/NewMapDialog.tsx`, `apps/web/src/map-tree/{MapTreeNodeRenderer,MapNodeContextMenu,MapTreePanel,MapTargetFixPopover}.tsx`, `apps/web/src/store/editor-store/slices/files.ts`, `apps/web/src/App.tsx`
- `NewMapDialog`（与新建手册）增加 Map / Bookmap 选择器；`MapTreeNodeRenderer` 补全 Bookmap 图标与标签；`MapNodeContextMenu` 与拖拽按 `getAllowedMapChildTags` / `canMapNodeAcceptChild` 引导式约束。
- 统一替换硬编码 `.ditamap` 判定为 `isDitaMapPath()`。

---

### Stage 4：`.ditaval` 双模可视化编辑器 & `<reltable>` 矩阵可视化编辑器

> **目标**：把 `.ditaval` 与 `<reltable>` 从源码级功能升级为可视化企业工作台能力，100% 保持无损往返、最小 Git Diff 与 Phase 13 锁/草稿隔离。

#### 4.1 `@dita/core` 无损编辑内核

##### [NEW] `packages/dita-core/src/ditaval/ditaval-editor.ts`
- 导出 `EditableDitavalDocument`、`parseEditableDitaval`、`setDitavalDefaultAction`、`setDitavalStyleConflict`、`addDitavalRule`、`updateDitavalRule`、`deleteDitavalRule`、`reorderDitavalRule`，基于 `slimdom` 定向变更并保留全部注释、PI、DOCTYPE 与未知属性。

##### [NEW] `packages/dita-core/src/map/reltable.ts`
- 导出 `ParsedReltable`、`parseMapReltables`、`createReltable`、`deleteReltable`、`addReltableColumn` / `updateReltableColumn` / `deleteReltableColumn`、`addReltableRow` / `deleteReltableRow`、`addReltableCellEntry` / `updateReltableCellEntry` / `removeReltableCellEntry`，基于 `slimdom` 无损写回并天然联动 `ReferenceGraph`。

#### 4.2 `@dita/web` `.ditaval` 双模编辑器与新建/预览闭环

##### [NEW] `apps/web/src/components/DitavalVisualEditor.tsx` & `NewDitavalDialog.tsx`
- 提供「可视化规则表 ↔ XML 源码」双模切换、一键「设为当前预览条件」、全局默认与 `<style-conflict>` 配置、联动 `profilingCatalog` 的 `<prop>` / `<revprop>` 规则表与完整 `flag` 样式面板。
- 文件树新建菜单与 `MapTreePanel` 条件过滤条均接入「新建 `.ditaval`」。

##### [MODIFY] `apps/web/src/components/FileExplorerPanel.tsx`, `apps/web/src/store/editor-store/slices/tabs.ts`, `apps/web/src/App.tsx`, `apps/web/src/map-tree/MapTreePanel.tsx`
- 修复 `FileExplorerPanel.tsx:210` 使 `node.kind === 'ditaval'` 纳入 `lockable`。
- `tabs.ts` 与 `App.tsx` 支持 `.ditaval` 文件的 `'visual'` / `'source'` / `'split'` 模式切换（遵循 `checkXmlWellFormed()` 门禁）。

#### 4.3 `@dita/web` `<reltable>` 矩阵可视化编辑器

##### [NEW] `apps/web/src/map-tree/ReltableEditorPane.tsx`
- 嵌入 `MapOverviewPane.tsx` 顶部分段切换（「概览与元数据」｜「关联表 `<reltable>` (N)」）。
- 支持多表管理、默认 3 列模板、列 `@type`/`@linking` 与行列增删、左侧 Map 树/文件树拖拽落入单元格 + 内联「+ 添加 Topic」搜索选择器双入口、单条引用 `linking` 编辑及只读态锁引导。

---

## 四、验证与验收计划（Verification Plan）

### 4.1 自动化测试门禁
```bash
pnpm -r build && pnpm -r typecheck && pnpm -r test && pnpm audit:deps
```
分模块新增 Vitest 单测：
- `packages/dita-core/test/troubleshooting-glossentry.test.ts`
- `packages/dita-core/test/smart-paste.test.ts`
- `packages/dita-core/test/bookmap.test.ts`
- `packages/dita-core/test/ditaval-reltable.test.ts`
- `@dita/api` 集成测试（新文件创建、Phase 13 草稿图片隔离、`.bookmap` 校验发布）与 `@dita/web` 组件/i18n 门禁测试。

### 4.2 E2E 测试与真实 DITA-OT 4.2.1 验收
```bash
pnpm test:e2e:web
pnpm test:e2e:publish-real
```
覆盖真实交互、几何边界（`GlossaryHoverCard` `boundingBox`）、剪贴板粘贴（CALS 合并表 + 草稿图片 + 一键切纯文本 + Track Changes 协同）、Bookmap 引导拖拽 + 真实 DITA-OT Phase 15 PDF 发布、`.ditaval` 锁/新建/即刻预览与 `<reltable>` 拖拽入格 + `Where-Used` 同步。

### 4.3 交付前真浏览器 QA 巡检
全部测试通过后派发只读 Browser QA `pi` 代理在真实浏览器逐项走查并截图核验 UI 对齐、交互反馈与零 Console/Network 错误，最后刷新 `graphify update .` 并归档文档状态。
