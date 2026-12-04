# DITAEditor 产品路线图：商业化对标差距分析与核心功能迭代规划

> 文档状态：规划草案（Roadmap · 待逐阶段排期确认）  
> 基线版本：Phase 0–24 已实现基线（参考 [architecture-and-plan.md](./architecture-and-plan.md)）  
> 最后更新：2026-12-03

---

## 一、背景与当前基线评估

经过 Phase 0–22 的密集迭代，**DITAEditor** 已经具备完整的全栈工程闭环，并在 AI 原生写作、文档智能导入与多语言增量翻译上形成了对传统商业 CCMS 的差异化优势。

通过逐模块核验当前代码基线（`@dita/core`、`@dita/api`、`@dita/web`、`@dita/desktop`、`@dita/site`），以下为 DITAEditor 与主流商业 DITA 编辑器/CCMS（**Oxygen XML Editor / Web Author**、**Adobe FrameMaker / AEM Guides**、**Paligo**、**Heretto**、**Ixiasoft CCMS**、**Fonto Editor**）的真实能力对标矩阵：

| 能力维度 | DITAEditor 现状（基线核验） | 商业标杆能力 | 差距等级 |
| :--- | :--- | :--- | :---: |
| **无损 XML 双模编辑** | `slimdom` + ProseMirror + CodeMirror 6，100% 无损往返、最小 Git Diff、未知元素透传、CALS 表格 | Oxygen / Fonto（同款底层栈） | ✅ **已达标** |
| **DITA 1.3 实时校验与引导** | 有序容器 `DITA_SEQUENCE_MODEL` 引导插入 + 跨文件语义索引 + DITA-OT 4.2.1 严格校验 | Oxygen DTD/RNG + 实时引导 | ✅ **已达标** |
| **核心复用与条件过滤** | Root Map BFS `keydef/keyref`/`keyscope`、`conref`/`conkeyref`/`conrefend` + Warehouse + DITAVAL 3 态预览 | Oxygen / Paligo / Heretto | ✅ **已达标** |
| **AI 写作 / 导入 / 翻译** | LangChain 靶向无损改写 + Docling/MarkItDown + 修复 Agent + Git 三方增量翻译/双 AI 审查/沉浸双语审校 | 多数商业产品仍在叠加外挂 AI，体验较割裂 | 🌟 **领先** |
| **发布与样式主题** | DITA-OT HTML5（4 主题 + 离线搜索）& PDF（4 XSLT 主题 + Noto CJK） | Oxygen WebHelp / PDF Chemistry / Paligo | 🟡 **良好（缺 DOCX/自定义插件/RAG）** |
| **搜索替换 / Where-Used / 安全重构** | 仅源码视图有单文件查找；**可视化编辑器无查找替换**；**无全库搜索/XPath 搜索**；**无反向引用（Where-Used）**；**重命名文件/ID/Key 不自动重写引用** | Oxygen「Find/Replace in Files + Search References + Refactoring」；Heretto/Paligo「Where-Used 影响分析」 | 🔴 **P0 关键短板** |
| **审阅批注与修订追踪（Track Changes）** | 仅被动透传 `<?oxy_comment_start?>` PI；**无可视化批注、无修订红线（增删接受/拒绝）、无 SME 免锁评审流程** | Oxygen Web Author（`oxy_*` PI 互通 + 评审侧栏）；Heretto/Paligo/AEM Guides（SME 浏览器评审 + 审批流） | 🔴 **P0 关键短板** |
| **高频写作与 DITA 完整信息架构** | **无 Smart Paste**（Word/HTML/Markdown 粘贴）；仅支持 `map` + 4 类基础 Topic；**无 Bookmap 树、`troubleshooting`、`glossentry`、无 `.ditaval` 与 `<reltable>` 可视化编辑器** | Oxygen Smart Paste；全系商业工具均标配 Bookmap / Reltable / DITAVAL 可视化编辑与 Glossary/Troubleshooting | 🔴 **P0 关键短板** |
| **真实认证与外部 Git 远端协同** | 仅免密码本地身份切换（4 个预置角色）；**Git 仅本地仓库，无 `remote`/`push`/`pull`/PR 对接** | 全系商业 Web 工具标配 SSO/OIDC/RBAC；Oxygen Web Author 原生直连 GitHub/GitLab/Bitbucket | 🟠 **P1 生产准入门槛** |
| **写作期质量治理（Schematron / 术语 / 媒体库）** | 术语库仅在翻译中心生效，写作期不校验；**无自定义规则（Schematron/XPath Lint）与 Quick Fix**；**无媒体资产库/未用图片与孤儿 Topic 治理报告** | Oxygen Schematron + SQF Quick Fix、Acrolinx/Vale 集成；Paligo/Heretto DAM 与健康度看板 | 🟠 **P1 团队规模化短板** |
| **本地化与发布生态纵深** | 翻译闭环强依赖内置 AI，**无 XLIFF 1.2/2.1 导出导入**与**跨手册翻译记忆库（TM）**；发布仅 HTML5/PDF，缺 DOCX/EPUB/RAG 问答门户 | Paligo/Heretto/Ixiasoft 标配 XLIFF 对接 Trados/Phrase + TM 模糊匹配；Zoomin/Heretto Portal AI 问答 | 🟡 **P2 生态扩展** |

---

## 二、总体演进路线（P0–P2）

要从「单人/极客好用的轻量工具」跨越到「真正能替代 Oxygen / Paligo / Heretto 的商业级团队 DITA 工作台」，优先聚焦补齐真实技术文档团队在**维护存量手册与多人评审协作**中最先触碰瓶颈的三大 P0 支柱，随后夯实 P1 生产安全底座与 P2 生态纵深：

```mermaid
flowchart LR
    subgraph P0["P0：商业级日常写作与协作核心闭环（最优先）"]
        P23["Phase 23\n全库搜索替换 · Where-Used · 安全重构"]
        P24["Phase 24 ✅\n批注 · Track Changes · SME 审阅闭环"]
        P25["Phase 25 ✅\nSmart Paste · Bookmap · DITAVAL/Reltable 可视化"]
    end

    subgraph P1["P1：企业团队生产落地底座"]
        P26["Phase 26\n真实认证 (Local/OIDC) · 权限 · Git Remote 同步"]
        P27["Phase 27\n写作期规则引擎 (XPath/术语/QuickFix) · 媒体库与健康报告"]
    end

    subgraph P2["P2：外部生态与知识门户"]
        P28["Phase 28\nXLIFF 导出导入 · 跨手册 TM · DOCX/RAG 门户"]
    end

    P23 --> P24
    P23 --> P27
    P24 --> P26
    P25 --> P28
```

### 为什么先做这三个 P0？
1. **Phase 23（搜索替换 + Where-Used + 安全重构）是“能写”到“敢维护大手册”的分水岭**：
   - 当手册增长到 100+ Topic 时，修改目录、重命名 Topic、调整 Warehouse 片段或 Key 名之前，作者必须能立刻查清 **“哪些地方引用了它”** 并 **“一键安全更新全部引用”**。
   - **工程性价比极高**：`@dita/core` 已有 `DitaSemanticIndex` + `fontoxpath` + `slimdom`，后端已有 Phase 13 `DraftService`（个人草稿叠加层），复用度超过 70%。
2. **Phase 24（批注 + Track Changes + SME 审阅）是“个人编辑器”到“团队生产工作台”的分水岭**：
   - 技术文档写作中 40% 以上的时间耗在研发/产品（SME）审阅与修改定稿上。
   - 采用 **Oxygen 兼容 Processing Instructions**（`<?oxy_comment_start?>` / `<?oxy_insert_start?>` / `<?oxy_delete_start?>`）作为修订追踪载体，**100% 合法通过 OASIS DITA 1.3 DTD 校验**，并能与商业 Oxygen XML Editor 双向无损互通。
3. **Phase 25（Smart Paste + Bookmap / DITAVAL / Reltable / Troubleshooting / Glossentry）是“高频写作顺手”与“DITA 1.3 信息架构完整”的分水岭**：
   - 日常写作高频动作是从需求文档/Word/飞书/网页复制片段粘贴为合规 DITA；同时 Phase 15 的 4 套印刷级 PDF 主题需要 **Bookmap**（封面元数据/前言/章节/附录/索引）才能完全释放商业排版能力。

---

## 三、待确认的产品与架构决策（Open Decisions）

各阶段正式立项前，需要明确以下关键方向选择：

1. **首期启动顺序**：按 Phase 23 → 24 → 25 顺序推进，或根据团队场景将 Phase 24（SME 评审）/ Phase 26（真实认证与 Git Remote）前置。
2. **Phase 24 批注与修订追踪存储模型**：
   - **推荐 · 混合模型**：Track Changes 与作者级批注采用 Oxygen 兼容 `<?oxy_*?>` XML PI（合法 DITA、进 Git、与 Oxygen 互通，受 Check-out 锁保护）；SME（`viewer`）免锁评审批注落 SQLite `review_threads`（锚定 `elementId + structuralPath + textQuote`），让研发/产品无需检出即可提建议，不污染 Git Diff。
   - 备选：纯 XML PI 或纯 SQLite。
3. **Phase 26 真实认证演进定位**：建议保持双模式开关 `DITA_AUTH_MODE=none|local|oidc`（桌面端与内网轻量演示默认免密，企业团队部署可一键开启密码登录或 SSO/OIDC）。

---

## 四、P0 三大核心 Phase 详细规划

> 以下设计严格遵循 [AGENTS.md](../AGENTS.md) 全部工程不变量：100% 无损 XML 往返、最小 Git Diff、`@dita/core` 零 Node 依赖、严守 `node.nodeType` 检查、严守 Phase 13 干净基线与个人草稿叠加层边界。

---

### Phase 23：全库搜索替换、Where-Used 影响分析与安全引用重构

#### 目标
补齐商业级 DITA 维护铁三角：**可视化编辑器内查找替换** + **跨文件全文/正则/XPath 3.1 搜索与批量替换** + **Where-Used 反向引用图与安全重构（移动/重命名文件、重命名 Key、重命名 Topic/Element ID 自动更新全库引用）**。

#### 架构设计

```mermaid
flowchart TB
    subgraph Core["@dita/core (纯同构内核)"]
        RefGraph["semantics/reference-graph.ts\n反向引用索引 (topicref/xref/link/conref/conkeyref/keyref/image)"]
        Search["semantics/workspace-search.ts\n全文 / 正则 / XPath 3.1 (fontoxpath) 搜索与预览"]
        Refactor["semantics/refactor-engine.ts\n基于 slimdom 的无损引用重写 (Rename File / Key / ID)"]
    end

    subgraph API["@dita/api (Phase 13 Draft Overlay 守门)"]
        SearchAPI["POST /api/search/query\nPOST /api/search/replace-preview\nPOST /api/search/replace-apply"]
        WhereAPI["GET /api/semantics/where-used\nGET /api/semantics/health (孤儿 Topic / 未用图片)"]
        RefactorAPI["POST /api/refactor/preview\nPOST /api/refactor/apply\n(校验锁 → 写入 caller working_drafts → 永不污染 workDir)"]
    end

    subgraph Web["@dita/web (工作台集成)"]
        DocFind["editor/visual/VisualFindBar.tsx\n可视化编辑器内 Cmd+F / Cmd+H (ProseMirror Decoration)"]
        GlobalSearch["components/WorkspaceSearchPanel.tsx\n左侧栏「搜索」Tab (文本/正则/XPath/按类型过滤/批量替换 Diff)"]
        WherePanel["components/WhereUsedDrawer.tsx\nMap 树/文件树/Warehouse/Keyspace/属性面板右键「查看引用」"]
        RefactorDlg["components/SafeRefactorDialog.tsx\n重命名文件/Key/ID 时展示受影响文件列表 + MergeView 预览 + 一键应用"]
    end

    RefGraph --> WhereAPI --> WherePanel
    Search --> SearchAPI --> GlobalSearch
    Refactor --> RefactorAPI --> RefactorDlg
    RefGraph --> Refactor
```

#### 核心模块清单

- **`@dita/core`（同构层，零 Node 依赖）**
  - `[NEW] packages/dita-core/src/semantics/reference-graph.ts`：增量提取全库引用出边（`map-topicref` / `map-mapref` / `map-keydef` / `xref` / `link` / `conref` / `conkeyref` / `keyref` / `image` / `ditavalref`），提供按文件 / 元素 ID / Key / 图片资产的 O(1) 反向查询，以及孤儿 Topic 与未引用图片统计。
  - `[NEW] packages/dita-core/src/semantics/workspace-search.ts`：支持 `plain`（大小写/整词）、`regex`、`xpath`（复用 `fontoxpath` 定位源码行列号）与 `element-attr`（按标签/属性筛选）四种查询模式及过滤范围。
  - `[NEW] packages/dita-core/src/semantics/refactor-engine.ts`：`planFileRenameRefactor`（同时重写外部引用路径与被移动文件自身的相对路径）、`planKeyRenameRefactor`、`planElementIdRenameRefactor`，基于 `slimdom` + `serializeXml()` 保证确定性最小 Diff。
  - `[MODIFY] packages/dita-core/src/semantics/semantic-engine.ts`：将 `ReferenceGraph` 纳入 `DitaSemanticIndex` 增量更新与 `cloneWithOverlay()`。
- **`@dita/api`**
  - `[NEW] apps/api/src/modules/search/{search-service,routes}.ts`：读取 `User Overlay` 执行搜索、替换预览与落盘草稿（严守 `file_locks`，遇他人锁明确告警不越权）。
  - `[NEW] apps/api/src/modules/refactor/{refactor-service,routes}.ts`：`POST /api/refactor/preview`（返回 MergeView Diff 与锁冲突清单）与 `POST /api/refactor/apply`（单事务写入调用者 `working_drafts`）；`POST /api/files/rename` 向下兼容并支持 `updateReferences: true`。
  - `[MODIFY] apps/api/src/modules/indexer/routes.ts`：新增 `GET /api/semantics/where-used` 与 `GET /api/semantics/health`。
- **`@dita/web`**
  - `[NEW] apps/web/src/editor/visual/{VisualFindBar.tsx,find-plugin.ts}`：ProseMirror 装饰高亮查找与替换（`Cmd/Ctrl+F` / `Cmd/Ctrl+H`，单步可撤销）。
  - `[NEW] apps/web/src/components/WorkspaceSearchPanel.tsx`：左侧栏「搜索」Tab（`Cmd/Ctrl+Shift+F`），支持文本/正则/XPath 3.1 与批量替换预览。
  - `[NEW] apps/web/src/components/{WhereUsedDrawer,SafeRefactorDialog}.tsx`：在文件树、Map 树、`KeyspacePanel`、`ConrefReusePanel`、`AttributesPanel` 挂接「查看引用（N）」与「安全重命名」，删除高复用目标前自动弹出影响预警。

---

### Phase 24：批注（Comments）、修订追踪（Track Changes）与 SME 审阅闭环

> ✅ 已实现：[plans/phase24-comments-track-changes-review.md](./plans/phase24-comments-track-changes-review.md)（Stage 1–4 全部完成，含 Web 全栈 E2E 与真实 DITA-OT 4.2.1 发布矩阵）

#### 目标
打通「**作者起草 → 研发/产品（SME）浏览器批注与修订建议 → 作者逐条审阅接受/拒绝 → Check-in 定稿**」团队评审闭环，并与商业 Oxygen XML 的 PI 规范双向互通。

#### 关键数据模型

1. **修订追踪（Oxygen 兼容 XML PI）**：
   - 插入：`<?oxy_insert_start author="..." timestamp="..."?>新文本<?oxy_insert_end?>`
   - 删除：`<?oxy_delete author="..." timestamp="..." content="被删文本"?>`
   - XML 级批注：`<?oxy_comment_start author="..." timestamp="..." comment="..." id="..."?>...<?oxy_comment_end?>`
   - 天然兼容 OASIS DITA 1.3 DTD/RNG 严格校验，不污染元素内容模型，DITA-OT 发布时自动忽略（可选审阅版高亮）。
2. **SME 免锁批注（SQLite `review_threads` & `review_replies`）**：
   - 允许 `viewer` 角色无需 Check-out 即可高亮段落/文字发表批注、回复与 `@提及`；通过 `elementId + structuralPath + textQuote` 三信号锚定，文档微调后不飘移。

#### 核心模块清单

- **`@dita/core`**
  - `[NEW] packages/dita-core/src/review/oxy-pi.ts`：解析、序列化、Accept / Reject 与发布剥离工具函数。
  - `[MODIFY] packages/dita-core/src/prosemirror/{schema,converter}.ts`：识别配对 `oxy_*` PI 映射为可交互评审标记，其余未知 PI 继续原样透传。
- **`@dita/api`**
  - `[MODIFY] apps/api/src/db/schema.ts`：新增 `review_threads` 与 `review_replies` 表。
  - `[NEW] apps/api/src/modules/review/{review-service,routes}.ts`：面向全角色开放批注读写与状态流转接口；`CheckinDialog` 签入前检测未决 Track Changes PI 并提供「接受全部修订后签入 / 保留修订签入」选项。
- **`@dita/web`**
  - `[NEW] apps/web/src/editor/visual/track-changes-plugin.ts`：工具栏修订模式开关、三态显示（最终稿 / 全部修订 / 原稿）及气泡内单条接受/拒绝。
  - `[NEW] apps/web/src/components/ReviewSidebarTab.tsx`：右侧 `TopicInspector` 新增「审阅」Tab，统一聚合修订与 SME 批注线程，支持一键 **「带批注发起 AI 修改」**（将评审意见直传 Phase 6 AI 助手生成改写 Diff）。

---

### Phase 25：高频写作体验与完整 DITA 1.3 信息架构补齐

> ✅ 已实现：[plans/phase25-authoring-and-dita-ia.md](./plans/phase25-authoring-and-dita-ia.md)（Stage 1–4 全部完成，含 Web 全栈 E2E、真实 DITA-OT 4.2.1 Bookmap + `.ditaval` + `<reltable>` 发布矩阵与多轮真浏览器 QA 走查）

#### 目标
消除日常写作最大摩擦（Smart Paste），并补齐企业技术文档核心 DITA 1.3 结构化资产的可视化能力：**Bookmap**、**`<reltable>`**、**`.ditaval`** 与 **`troubleshooting` / `glossentry`**。

#### 核心模块清单

1. **Smart Paste（智能粘贴引擎）**
   - `[NEW] packages/dita-core/src/paste/smart-paste.ts`：识别 Word / Google Docs / Confluence / 飞书 / Notion / Markdown 剪贴板 HTML，结合光标所在父容器的 `DITA_SEQUENCE_MODEL` 与 `isChildAllowed()` 智能转换为合规 DITA 1.3 节点（标题→`<section><title>`、步骤容器内列表→`<step><cmd>`、合并单元格表格→CALS `<table>`、代码/链接/内联样式自动映射）；剪贴板图片自动落入 Phase 13 草稿资产层并插入 `<fig><image>`。
   - `[MODIFY] apps/web/src/editor/visual/use-visual-editor-view.ts`：挂载 `handlePaste`，支持智能粘贴与 `Cmd/Ctrl+Shift+V` 纯文本粘贴一键切换。
2. **Bookmap 一等公民支持**
   - `[MODIFY] packages/dita-core/src/model/dita-elements.ts` & `map/dita-map.ts`：支持 `bookmap` 根及 `booktitle` / `bookmeta` / `frontmatter` / `booklists` / `part` / `chapter` / `appendix` / `backmatter` / `notices` / `preface` / `glossarylist` / `indexlist` 节点树解析与编辑，完整联动 Phase 15 印刷级 PDF 主题。
   - `[MODIFY] packages/dita-core/src/templates/map-templates.ts` & `apps/web/src/components/NewMapDialog.tsx` & `apps/web/src/map-tree/`：支持新建 Bookmap、专属章节图标与合法层级拖拽。
3. **`.ditaval` 与 `<reltable>` 可视化编辑器**
   - `[NEW] packages/dita-core/src/ditaval/ditaval-serializer.ts` & `apps/web/src/components/DitavalVisualEditor.tsx`：`.ditaval` 文件支持「可视化规则表 ↔ XML 源码」双模编辑，复用 `profilingCatalog` 自动提示属性与取值，可视化配置 `include/exclude/passthrough/flag` 与配色/变更条。
   - `[NEW] packages/dita-core/src/map/reltable.ts` & `apps/web/src/map-tree/ReltableEditorPane.tsx`：在 `MapOverviewPane` 新增多列矩阵式关联表编辑器，支持从 Map 树拖拽 Topic 填入单元格并无损写回 `<reltable>`。
4. **`troubleshooting` 与 `glossentry` 建模**
   - `[MODIFY] packages/dita-core/src/model/{dita-elements,dita-rules,dita-structure}.ts` & `templates/topic-templates.ts`：精细建模故障排查（`<troublebody>` / `<condition>` / `<troubleSolution>` / `<cause>` / `<remedy>`）与术语词条（`<glossentry>` / `<glossterm>` / `<glossdef>` / `<glossAcronym>`），并在编辑器中支持 `<abbreviated-form keyref>` 与 `<term keyref>` 悬停释义卡片。

---

## 五、P1 & P2 后续商业化演进规划

| 阶段 | 核心交付 | 解决的商业化痛点 |
| :--- | :--- | :--- |
| **Phase 26（P1）**<br>真实认证与 Git 远端协同 | • 可选鉴权模式 `DITA_AUTH_MODE=none\|local\|oidc`（Argon2 密码 + HttpOnly Session / OIDC SSO）<br>• 手册级成员与权限管理（ACL）<br>• **Git Remote Sync**（配置 GitHub/GitLab/Gitee HTTPS Token 或 SSH，支持 `Fetch` / `Pull` / `Push` / 分支推送与远程变更感知） | 消除免密切换管理员的企业安全红线；打通 Docs-as-Code 团队的 GitHub/GitLab CI/CD 与 PR 评审流程。 |
| **Phase 27（P1）**<br>写作期质量规则与媒体/健康治理 | • **作者端术语与自定义规则引擎（Schematron 风格 XPath Rules + Deterministic Quick Fix）**：复用 `fontoxpath` + Phase 16 术语库，在写作期实时标出禁用词、术语不统一、缺失 `<alt>`、超长 `shortdesc`，并提供确定性一键 Quick Fix<br>• **媒体资产库（DAM）**：缩略图浏览、拖拽插图、被引用次数、未引用清理、全库替换单张图片<br>• **内容健康看板**：复用率（Conref/Keyref 覆盖率）、断链趋势、孤儿 Topic、未译/过期文件一览 | 补齐 Oxygen Schematron/Acrolinx 与 Paligo/Heretto 内容治理能力，让团队能以数据度量文档资产质量。 |
| **Phase 28（P2）**<br>本地化外部互通与发布生态 | • **XLIFF 1.2 / 2.1 导出与回导**（无缝对接 Trados / Phrase / memoQ 等外部 LSP 翻译公司）+ **SQLite 跨手册翻译记忆库（TM 模糊匹配）**<br>• **多格式发布扩展**：DOCX (Word) / EPUB / Markdown 输出与自定义 DITA-OT 插件目录挂载<br>• **发布后手册 RAG AI 问答门户**（兑现 `architecture-and-plan.md` 预留的 LangChain `BaseRetriever` 底座，为 HTML5 发布包提供带章节引用的 AI 问答助手） | 同时覆盖「企业外部专业翻译供应商」与「现代自助文档门户 AI 问答」两大高溢价商业场景。 |

---

## 六、验证与验收标准（各阶段通用门禁）

1. **内核单元测试（`@dita/core`）**：`pnpm --filter @dita/core test`
   - Phase 23：反向引用全类型覆盖、跨目录重命名相对路径重算、ID/Key 重命名最小 Diff 黄金样本、XPath 3.1 搜索。
   - Phase 24：Oxygen PI 双向往返无损、Accept/Reject 语义正确性、DITA-OT DTD 严格校验兼容。
   - Phase 25：Smart Paste（Word/Confluence/Markdown/合并单元格表格）结构合规、Bookmap / `.ditaval` / `<reltable>` 无损往返。
2. **后端集成测试（`@dita/api`）**：`pnpm --filter @dita/api test`
   - 严守 Phase 13 隔离不变量：批量替换与安全重构仅落调用者 `working_drafts`，共享 `workDir` 始终 clean，遇他人锁绝不越权；SME 批注对 `viewer` 开放且零磁盘污染。
3. **全仓门禁与端到端测试**：
   - `pnpm -r build && pnpm -r typecheck && pnpm -r test`（含 `i18n-parity` 与 `no-hardcoded-cjk` 双语防退化门禁）。
   - `pnpm test:e2e:web` 与 `pnpm test:e2e:publish-real`（真实 DITA-OT 4.2.1 校验与 Bookmap PDF 发布验收）。
