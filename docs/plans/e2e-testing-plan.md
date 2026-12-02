# DITAEditor 完整 E2E 测试体系实施计划

> 状态：**📝 待实施（计划已定稿）**
> 适用范围：Web 全栈工作台（`@dita/web` + `@dita/api` + `@dita/core`）、静态官网与离线沙箱（`@dita/site`）、Electron 桌面端（`@dita/desktop`）、真实 DITA-OT 4.2.1 校验与多格式转换、真实 LLM API 集成与 GitHub Actions 自动 CI。

---

## 1. 目标与背景

目前 DITAEditor 已有覆盖广泛的单元与组件测试基础（`packages/dita-core`、`apps/api` 39 份、`apps/web` 61 份、`apps/desktop` 4 份、`apps/site` 4 份），但缺少**真实浏览器 + 真实后端 + 真实 SQLite / Git Worktree + 真实 DITA-OT + 真实 LLM API** 串联的端到端（E2E）测试闭环。

本计划一次性覆盖全部 **4 个交付阶段**，构建高稳定度、可并行隔离、自动触发的完整 E2E 质量体系：

1. **Web 全栈工作台（含 DITA 1.3 全语法编辑/修改/转换专项 + Phase 0–22 核心能力）**
2. **真实 DITA-OT 4.2.1 严格校验与 HTML5 / PDF 转换验证**（本机与 CI 均直接运行真实 DITA-OT）
3. **真实 LLM API 端到端验证**（从 `.env` 读取参数，覆盖 AI 辅助编写、文档智能导入、双语 AI 翻译与双 AI 审校）
4. **静态官网与离线沙箱（`@dita/site`）+ Electron 桌面端（`@dita/desktop`）+ GitHub Actions 自动 CI**

---

## 2. 核心架构与环境策略

```mermaid
flowchart TB
    subgraph Runner["Playwright Test Runner (@dita/e2e)"]
        P1["Project: web-e2e\n(Chromium · 全栈工作台 12 套 Spec)"]
        P2["Project: site-e2e\n(Chromium · Astro 官网 + 离线 /workbench/)"]
        P3["Project: desktop-e2e\n(Playwright _electron.launch · Electron 桌面端)"]
        P4["Project: publish-real-e2e\n(真实 DITA-OT 4.2.1 · 严格校验 + HTML5/PDF 转换)"]
    end

    subgraph Env[".env 参数加载 (dotenv, 绝不入库)"]
        ENV_LLM["LLM 参数\nDEEPSEEK_BASE_URL / DEEPSEEK_MODEL / DEEPSEEK_API_KEY\nAI_REVIEWER_* / AI_TIMEOUT_MS"]
        ENV_DITA["DITA-OT 与字体参数\nDITA_OT_HOME / DITA_CMD / DITAEDITOR_NOTO_CJK_DIR"]
    end

    subgraph Harness["Worker 级完全隔离测试夹具"]
        TMP["os.tmpdir()/dita-e2e-xxxx/\n(独立 SQLite + Worktrees + Drafts + Publish + Ingest)"]
        API["真实 @dita/api Fastify 实例\ncreateServer({ port: 0, webDistDir })"]
        DITA_REAL["真实 DITA-OT 4.2.1 + Java + Noto CJK"]
        LLM_REAL["真实 OpenAI 兼容 LLM API\n(经 @langchain/openai 真实调用)"]
    end

    subgraph Contexts["多角色并发浏览器上下文"]
        U1["u-admin (系统管理员)"]
        U2["u-writer-lin (林知远)"]
        U3["u-writer-chen (陈可欣)"]
        U4["u-viewer-zhou (周怀安)"]
    end

    Env --> Harness
    P1 & P4 --> Harness
    TMP --> API
    API --> DITA_REAL
    API --> LLM_REAL
    U1 & U2 & U3 & U4 --> API
```

### 2.1 Worker 级零污染隔离

- 每个 Playwright Worker（或需要独立状态空间的测试套件）直接调用 `@dita/api` 导出的 `createServer(options)` 启动真实 Fastify 实例，监听 `127.0.0.1:0`（OS 动态分配空闲端口）。
- 所有持久化路径（`workspaceDir`、`importsRootDir`、`dbPath`、`worktreesRootDir`、`publishRootDir`、`draftAssetsRootDir`、`ingestRootDir`）均创建在 `fs.mkdtemp()` 临时目录下，种子数据从只读 `samples/demo-dita-project` 复制，**绝不触碰仓库内的 `.dita-workspaces/` 或 `samples/`**。
- 默认由 Fastify 同源托管构建后的 `apps/web/dist`（与 Docker 生产容器、Electron 桌面端完全一致，消除 Vite HMR 抖动）；支持通过 `E2E_WEB_URL=http://localhost:5173` 在本地开发调试时对接 Vite 热重载服务。
- 失败诊断保障：Playwright 开启 `trace: 'on-first-retry'`、`screenshot: 'only-on-failure'`、`video: 'retain-on-failure'`，夹具自动收集浏览器 `console.error` / `pageerror` 与服务端 5xx 日志作为附件。

### 2.2 真实 DITA-OT 4.2.1 运行策略（本机与 CI 一致）

- **默认直连真实 DITA-OT**：本机与 CI 均优先使用真实的 DITA-OT 4.2.1 + Java + Noto CJK。
- 解析顺序完全复用 `apps/api/src/modules/dita-ot/dita-runtime.ts`：
  1. `.env` 或环境中的 `DITA_CMD`
  2. `.env` 或环境中的 `DITA_OT_HOME` / `DITA_HOME`
  3. 系统常见安装目录与 `PATH` 中的 `dita`（含本机已安装路径）
- 字体路径读取 `DITAEDITOR_NOTO_CJK_DIR`（默认自动探测系统 Noto CJK 目录），确保 PDF 转换可完整验证 FOP 2.9 字体提取与中文嵌入。
- 启动校验：在运行依赖 DITA-OT 的测试前自动调用 `/api/runtime/environment` 探测 `ditaOt.available`；若缺失则立即以清晰错误信息失败（不静默降级）。

### 2.3 真实 LLM API 配置与防抖动断言策略

#### `.env` 参数约定（对齐 `apps/api/src/modules/ai/ai-settings-service.ts`）

在仓库根目录提供模板文件 `.env.example`（仅含占位符，实际 `.env` 已在 `.gitignore` 中被忽略；`e2e/` 启动时自动按 `e2e/.env` → 根目录 `.env` 顺序加载并注入 `process.env`，已存在的外部环境变量优先）：

```dotenv
# === 主 LLM API（OpenAI 兼容接口，必填）===
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
DEEPSEEK_MODEL=deepseek-chat
DEEPSEEK_API_KEY=sk-your-real-api-key
AI_TIMEOUT_MS=90000
AI_MAX_CONTEXT_CHARS=24000

# === Phase 16 独立 AI 审校模型（可选；留空则自动继承主模型配置）===
AI_REVIEWER_BASE_URL=
AI_REVIEWER_MODEL=
AI_REVIEWER_API_KEY=
AI_REVIEWER_TEMPERATURE=0.1

# === 本机 DITA-OT 与 Noto CJK 字体（若不在默认探测路径/PATH 中则填写）===
DITA_OT_HOME=
DITA_CMD=
DITAEDITOR_NOTO_CJK_DIR=

# === E2E 运行调优（可选）===
E2E_LLM_TIMEOUT_MS=120000
```

#### 真实 LLM 非确定性处理原则（核心防 Flaky 设计）

由于使用真实 LLM API，输出文案具有天然随机性，因此所有 LLM 相关 E2E 遵循以下工程准则：

1. **严禁精确字符串匹配**：绝不断言 AI 返回逐字等于某段固定文本，改为验证**结构契约、XML 良构性、元数据无损保留与状态流转**：
   - **AI 辅助编辑（Spec 08）**：断言 SSE 流收到增量数据并正常结束 → 候选 XML 经 `normalizeCandidateXml` + `spliceAndVerifyAiXml` 验证良构 → 原始 `<?xml?>`、`<!DOCTYPE>`、注释与 PI 100% 完好 → `AiDiffDialog` 展示真实变更并成功应用 → `Cmd/Ctrl+Z` 单步撤销 100% 还原 → `ai_usage` 记录非零 token 消耗。
   - **文档智能导入（Spec 09）**：使用精简清晰（2–3 节 + 1 张内联 data-URI 图片）的 `.md` 样本控制耗时与成本，断言生成良构 DITA Topic 与 `.ditamap` → 通过真实 DITA-OT 严格校验 → 图片相对引用解析正常 → 导入已有手册时仅落入调用者 Phase 13 草稿叠加层。
   - **多语言翻译与双语审校（Spec 11）**：限定短文档（1–2 个小型 Topic + 2–3 条术语），断言翻译队列完成 → 目标语言生成良构 DITA XML 且行内语义标签（如 `<codeph>`/`<uicontrol>`/`<keyword>`）与结构完整性保留 → 双 AI 审查结果正常落盘 → 双语审校编辑与检入推进同步水位线。
2. **专用超时与重试边界**：LLM 相关用例显式设置 `test.setTimeout(E2E_LLM_TIMEOUT_MS)`（默认 120s），且控制并发数（`workers: 1` 或串行 `test.describe.serial`）以避免触发上游 API 限流（429）。
3. **凭据缺失显式提示**：若未配置 `DEEPSEEK_API_KEY`（如外部 Fork PR 无 GitHub Secrets 权限），明确抛出配置指引错误（本地）或在 CI Fork 场景显式标注 skip 原因，绝不静默伪造通过。

### 2.4 多角色并发上下文与选择器策略

- **多角色并发**：基于 `apps/web/src/services/identity-api.ts` 的 `x-dita-user-id` 与 `sessionStorage`/`localStorage` 机制，通过多个独立的 Playwright `BrowserContext` 同时扮演 `u-admin`、`u-writer-lin`、`u-writer-chen`、`u-viewer-zhou` 访问同一个隔离后端实例。
- **选择器稳定度**：充分复用 `apps/web/src/` 已内置的 **511 个 `data-testid`** + ARIA 语义定位器（`getByRole` / `getByLabel`），仅对少数缺失稳定锚点的高频交互控件（如手册卡片、Visual/Source/Split 切换、保存/检出按钮、发布与导入提交按钮）做最小化非破坏性补充。

---

## 3. 专项重点：本项目支持 DITA 1.3 语法的完整编辑、修改与转换 E2E

为满足「完整验证本项目支持的 DITA 语法编辑、修改与转换」要求，设立独立的核心专项套件 **`e2e/tests/web/03-dita-full-syntax-edit-and-convert.spec.ts`**，以 `packages/dita-core/src/prosemirror/schema.ts` 和 `packages/dita-core/src/model/dita-elements.ts` 为唯一清单源，形成一条端到端全语法验证闭环：

### 3.1 DITA 1.3 语法全覆盖矩阵

| 语法分类 | 覆盖元素与特性（基于 `@dita/core` 真实 Schema） | 编辑与修改动作 |
|---|---|---|
| **4 大主题类型** | `topic`（通用主题 + Warehouse 复用仓库）、`concept`、`task`（Strict Task 与 General Task）、`reference` | 通过 UI 创建与打开 4 类主题，在 `TaskModelSwitch` 中验证 Strict ↔ General 任务模型切换及对应结构诊断 |
| **主题头部与元数据** | `<title>`, `<titlealts>`（`<navtitle>`, `<searchtitle>`）, `<shortdesc>`, `<abstract>`, `<prolog>`（`<author>`, `<metadata>`, `<keywords>`, `<prodinfo>`, `<othermeta>`） | Visual 修改标题/短描述、Attributes 面板编辑 `id` / `xml:lang` / `audience` / `product` / `platform` 等属性，Source 修改 `<prolog>` 并验证 Visual 无损保留 |
| **Concept 结构** | `<conbody>`, `<conbodydiv>`, `<section>`, `<sectiondiv>`, `<example>` | 插入与编辑 `<section>` / `<example>`，通过文档大纲（`DocumentOutlinePanel`）跳转并拖拽重排章节顺序 |
| **Task 结构** | `<prereq>`, `<context>`, `<steps>` / `<steps-unordered>` / `<steps-informal>`, `<stepsection>`, `<step>`, `<cmd>`, `<info>`, `<substeps>`/`<substep>`, `<stepxmp>`, `<choices>`/`<choice>`, `<choicetable>`, `<stepresult>`, `<steptroubleshooting>`, `<tutorialinfo>`, `<itemgroup>`, `<result>`, `<tasktroubleshooting>`, `<postreq>` | Visual 新增/修改步骤与命令、添加 `<info>` / `<stepresult>` / `<substeps>` / `<choices>`，验证有序内容模型（`DITA_SEQUENCE_MODEL`）实时告警与引导插入 |
| **Reference 结构** | `<refbody>`, `<refsyn>`, `<refbodydiv>`, `<properties>`（`<prophead>`, `<property>`, `<proptype>`, `<propvalue>`, `<propdesc>`） | 编辑参考语法段与属性表，验证结构与属性无损 round-trip |
| **通用块级与富媒体** | `<p>`（含嵌套块 `<p>` → `dita_p_block`）、`<note type="note\|tip\|warning\|caution\|important">`、`<ul>`/`<ol>`/`<li>`（含裸文本 `xml_text_block` 混排）、`<dl>`/`<dlentry>`/`<dt>`/`<dd>`、`<fig>`/`<title>`/`<desc>`/`<image placement="break">` + `<alt>`、`<codeblock>` / `<pre>` / `<screen>` / `<lines>`（空白严格保留） | Visual 插入/修改列表、定义列表、不同 `type` 的 `<note>`、通过 `XrefImageDialog` 上传并插入带 `<alt>` 的 `<fig><image>`；编辑 `<codeblock>` 验证缩进与换行 100% 保留 |
| **双表格体系** | `<simpletable>`（`<sthead>`, `<strow>`, `<stentry>`）与 **OASIS CALS `<table>`**（`<tgroup>`, `<colspec>`, `<thead>`, `<tbody>`, `<row>`, `<entry>` 含 `namest`/`nameend`/`morerows`） | Visual 对 CALS 表格执行增删行列、跨列/跨行合并与拆分、单元格文本修改，验证 `<colspec>` 节点顺序及原始 CALS 属性完整保留 |
| **行内语义元素** | `<b>`, `<i>`, `<u>`, `<codeph>`, `<uicontrol>`, `<filepath>`, `<varname>`, `<ph>`, `<keyword keyref="..."/>`, `<xref>`, `<fn>`（含块级脚注）, `<image placement="inline">`, `<cmdname>`, `<parmname>`, `<userinput>`, `<systemoutput>`, `<wintitle>`, `<menucascade>`, `<term>`, `<option>`, `<apiname>`, `<cite>`, `<msgnum>` | 通过 `InlineBubbleToolbar` 与指令包裹/嵌套行内元素，验证精确嵌套顺序（`<b><i>` ≠ `<i><b>`）与空元素（`<keyword keyref="..."/>`）不丢失 |
| **关联链接与 Map / Reuse / 条件过滤** | `<related-links>`/`<linklist>`/`<linkpool>`/`<link>`/`<linkinfo>`；`.ditamap`（`<topicref>`, `<mapref>`, `<topichead>`, `<topicgroup>`, `<keydef>`, `<reltable>`, `<ditavalref>`）；`keyref` / `conref` / `conkeyref`；`.ditaval` 条件过滤 | 在 Map Tree 检出并挂载全部主题 + 新增 `<keydef>`；在主题中插入 `keyref`、`xref` 与经 `CreateReusableSnippetDialog` 抽取的 `conref` 复用片段；切换 `.ditaval` 预览条件过滤效果 |
| **无损 XML 与特化透传** | `<?xml ...?>`、`<!DOCTYPE ...>`、块/行内注释 `<!-- -->`、处理指令 `<?...?>`、`<![CDATA[...]]>`、命名空间与未知/特化元素（`unknown_block` / `unknown_pre_block` / `unknown_inline`）、原始属性顺序 | 在 Visual 修改单行文本后切回 Source 并检入，验证所有 XML 元数据与未知元素 100% 字节级保留、格式幂等、**Git Diff 仅变动修改的那一行**；在 Source 故意制造非法 XML 验证**阻断切回 Visual 并精确报告行列错误** |

### 3.2 端到端转换与产物验证闭环

上述包含全套 DITA 1.3 语法的手册完成编辑修改并检入 Git 基线后，在同一工作流中连续执行 **真实 DITA-OT 4.2.1** 验证与多格式转换：

1. **真实 DITA-OT 严格校验（`StrictValidationDialog`）**：
   - 正向验证：全套语法手册通过 `processingMode: 'strict'` 零错误通过；
   - 反向验证：引入一个受控的 DTD 违规草稿，验证 DITA-OT 真实拦截报错并联动 `ProblemsPanel` 跳转定位，随后丢弃草稿恢复干净基线。
2. **HTML5 转换与产物断言（`PublishDialog`）**：
   - 分别发布 `vanilla` 与主题样式（如 `docs` + 自定义品牌标题/主色 + `.ditaval` 条件过滤）；
   - 打开真实预览页 `/preview/<jobId>/index.html`，断言：
     - 4 类主题章节全部正确渲染，无断链；
     - CALS 合并单元格输出正确的 `colspan`/`rowspan`；
     - `<codeblock>` 缩进保留、`<fig><image>` 图片 HTTP 200 加载；
     - `<keyword keyref>` 与 `conref` 复用片段已由 DITA-OT 真实展开为目标文本；
     - `.ditaval` 排除的内容未出现在输出 HTML 中；
     - 离线检索脚本 `_ditaeditor/search-index.js`（`window.__DITA_SEARCH_INDEX__`）可搜到新修改的中文/英文关键词，且页面内资源均为相对路径；
     - ZIP 下载包完整非空。
3. **PDF 转换与产物断言（`PublishDialog`）**：
   - 选择 Phase 15 PDF 主题（如 `modern` / `corporate`）执行发布；
   - 断言构建状态 `succeeded`、构建日志无 FOP 字体嵌入错误（`[PDFX013F]`）或 Fontconfig 错误、下载的 PDF 文件以 `%PDF-` 开头且体积大于阈值（确认中英混排页面成功渲染）。

---

## 4. 全量测试用例矩阵（16 套 Spec）

### 4.1 分层执行脚本

| 层级 | 命令 | 覆盖内容 |
|---|---|---|
| **Tier 0: Smoke** | `pnpm test:e2e:smoke` (`@smoke`) | 核心主链路快速冒烟：Hub → 打开手册 → 检出 → Visual/Source 编辑 → 无损校验 → 检入 → 刷新持久化 |
| **Tier 1: Web Full** | `pnpm test:e2e:web` | 全栈 Web 工作台 12 套 Spec（含全语法编辑修改与转换、并发版本控制、真实 LLM AI/导入/翻译） |
| **Tier 2: Site** | `pnpm test:e2e:site` | `@dita/site` 双语官网、文档与搜索、`MiniRoundTripDemo`、`/workbench/` 离线工作台 |
| **Tier 3: Desktop** | `pnpm test:e2e:desktop` | `@dita/desktop` Electron 壳层启动、嵌入式服务端、IPC 桥接、设置弹窗与编辑闭环 |
| **Tier 4: Real DITA-OT** | `pnpm test:e2e:publish-real` | 真实 DITA-OT 4.2.1 多主题 HTML5 / PDF（含 CJK 字体与自定义 Logo 降级）深度转换门禁 |
| **全量一键** | `pnpm test:e2e` | 顺序/分 Project 跑完全部 E2E 套件 |

### 4.2 Web 全栈 12 套核心 Spec 清单 (`e2e/tests/web/`)

| 编号 | Spec 文件 | 核心验证路径 |
|---|---|---|
| 01 | `01-hub-and-manual-lifecycle.spec.ts` | 种子手册展示与检索；新建手册（blank / starter）；编辑元信息；归档与恢复；多语言源文件 ZIP 导出；物理删除 `PurgeManualDialog`（影响面统计 + 输入确认）；语言家族折叠 |
| 02 | `02-editor-dual-mode-roundtrip.spec.ts` | `@smoke` Visual（ProseMirror）键入、`InlineBubbleToolbar`、`BlockHandle`、Tag 显示模式切换（无标签/仅标签/完整）；Source（CodeMirror 6）与 Split 分屏；非法 XML 阻断切换；无损往返与单行最小 Git Diff |
| 03 | `03-dita-full-syntax-edit-and-convert.spec.ts` | **★ 核心专项**：第 3 节定义的 DITA 1.3 全语法完整创建、Visual/Source 编辑修改、属性与大纲调整、复用/Keyref/DITAVAL、真实 DITA-OT 严格校验 + HTML5/PDF 多格式转换与产物内容验证 |
| 04 | `04-map-tree-and-file-ops.spec.ts` | Map 显式签出锁保护（`map-lock-bar`）；新建 Concept/Task/Reference Topic 并挂载；`MountExistingDialog` 挂载已有主题；新建子 Map 与 `RootMapSwitcher` 切换；`FileExplorerPanel` 新建/重命名/删除文件落入个人草稿 |
| 05 | `05-versioning-overlay-concurrency.spec.ts` | **Phase 13 多人并发隔离**：`writerLin` 检出并保存草稿 → 并发 `writerChen` 仅见干净 Baseline 且触发 Lin 持锁只读提示 → 草稿图片权限隔离 → Lin 检入（含 `CheckinDialog` 校验门禁）→ Chen 刷新见新基线与 `DiffDialog`；`viewerZhou` 只读全拦截；分支创建/切换（worktree 隔离）；双分支分叉合并与 `MergeDialog` 冲突解决（确认 worktree 不残留 `MERGING`）；提交还原（Restore）与撤销（Revert） |
| 06 | `06-assignments-and-delegation.spec.ts` | 委派 Topic 给 `writerLin`（`DelegateTopicDialog`）；Lin 在 Hub `MyAssignmentsPanel` 看到任务并深链跳转（`?topic=&assignment=`）；编辑并检入自动完成指派 |
| 07 | `07-validation-and-publish-themes.spec.ts` | 真实 DITA-OT 4.2.1 驱动：HTML5 4 套主题 + `vanilla` 对照、品牌配置持久化至 `manual_publish_profiles`（不污染 Git）、离线搜索与相对路径；PDF 4 套主题 + 异常 Logo 优雅降级告警；严格校验问题面板跳转 |
| 08 | `08-ai-assistant-real-llm.spec.ts` | **真实 LLM（`.env`）**：验证 `AiSettingsDialog` 从环境加载/保存配置（掩码不泄露明文 Key）；未检出文件锁保护；检出后通过 `AiAssistantPanel` 发起真实 SSE 流式改写/扩写 → `AiDiffDialog` 预览并应用 → 校验 XML 良构与 `<?xml?>`/`<!DOCTYPE>`/注释无损保留 → `Cmd/Ctrl+Z` 单步完整撤销 → 用量统计更新 |
| 09 | `09-document-ingest-real-llm.spec.ts` | **真实 LLM（`.env`）+ 真实 DITA-OT**：上传含章节与内联 data-URI 图片的 `.md` 文档 → `IngestPlanReviewStep` 调整大纲 → 真实 LLM 生成 DITA Topic/Map + DITA-OT Repair 校验 → 分别验证导入为**新手册**与导入到**已有手册**（落入 Phase 13 个人草稿不脏基线） |
| 10 | `10-glossary-and-translation-setup.spec.ts` | **Phase 16 术语与翻译中心配置**：`/glossaries` 新建术语库、增删术语、批量导入 dry-run + commit；`/manuals/:id/translation` 新增目标语言（`AddTargetLanguageDialog`）与多级血缘树；源变更抽屉与文件检视抽屉；批量指派审阅人与筛选 |
| 11 | `11-translation-ai-and-bilingual-review.spec.ts` | **真实 LLM（`.env`）+ Phase 16/21/22 双语审校闭环**：绑定术语库后触发真实 AI 翻译队列（含双 AI 审查配置）→ 观察进度与完成 → 进入 `/manuals/:id/translation/review/:itemId` 切换 5 种视图（沉浸对照 / 左右分栏 / 上下堆叠 / 悬浮阅读 / XML 对比）、编辑目标句段、校验行内标签无损保留、保存 Phase 13 草稿、执行审校检入并验证目标手册 Git 提交与水位线推进 |
| 12 | `12-i18n-routing-and-resilience.spec.ts` | `zh-CN` ↔ `en-US` 双语切换与刷新持久化；浏览器前进/后退（`popstate`）与深链；错误手册 ID 恢复；子路径 `DITA_BASE_PATH=/dita` 独立反向代理路径冒烟 |

### 4.3 Site / Desktop / Real DITA-OT 专项 Spec 清单

- **`e2e/tests/site/`**：
  - `01-site-navigation-and-search.spec.ts`：`/` 与 `/en/` 渲染、语言切换、文档页导航、404、Pagefind `SearchModal` 真实搜索跳转、`QuickStartTabs`。
  - `02-site-roundtrip-and-offline-workbench.spec.ts`：首页 `MiniRoundTripDemo` 真实 `@dita/core` 往返编辑；`/workbench/`（`VITE_STATIC_DEMO=true`）离线工作台完整加载与内存编辑（零 API 报错）。
- **`e2e/tests/desktop/`**：
  - `01-desktop-electron-smoke.spec.ts`：设置独立 `DITA_DESKTOP_DATA_DIR=<tmp>`，通过 Playwright `_electron.launch()` 启动 `apps/desktop/dist/main.mjs` → 验证主窗口无未捕获异常、内嵌 `@dita/api` `/health` 正常、`window.ditaDesktop` IPC 桥接返回隔离路径、`DesktopSettingsDialog`（存储/插件/更新 3 标签）正常交互、在 Electron 窗口内完成一次手册打开与基础编辑，进程优雅退出。
- **`e2e/tests/publish-real/`**：
  - `01-real-dita-ot-matrix.spec.ts`：独立高强度转换门禁，覆盖完整示例项目 `samples/demo-dita-project` 的全部主 Map（`product-manual.ditamap` / `admin-book.ditamap`）、DITAVAL 组合、多套 HTML5/PDF 主题与 CJK 字体嵌入完整性校验。

---

## 5. 目录结构与文件变更清单

### 5.1 根工作区与配置变更

| 变更 | 文件 | 说明 |
|---|---|---|
| `[MODIFY]` | `pnpm-workspace.yaml` | 增加 `"e2e"` 工作区成员 |
| `[MODIFY]` | `package.json` | 增加 `test:e2e`、`test:e2e:smoke`、`test:e2e:web`、`test:e2e:site`、`test:e2e:desktop`、`test:e2e:publish-real` 脚本（保持 `pnpm test` 为纯单测） |
| `[MODIFY]` | `Dockerfile` | `build` 阶段补一行 `COPY e2e/package.json e2e/`，保持 `--frozen-lockfile` 一致且生产镜像不安装 Playwright |
| `[MODIFY]` | `.gitignore` | 增加 `e2e/playwright-report/`、`e2e/test-results/`、`e2e/.env`、`e2e/.cache/` |
| `[NEW]` | `.env.example` | 汇总真实 LLM API 与本机 DITA-OT / 字体环境变量模板（零真实密钥） |

### 5.2 新建 `@dita/e2e` 包 (`e2e/`)

```text
e2e/
├── package.json                      # @dita/e2e (private, @playwright/test, dotenv, @dita/api, @dita/core)
├── tsconfig.json
├── playwright.config.ts              # 4 个 Projects + .env 加载 + 超时/重试/Trace 配置
├── fixtures/
│   ├── env.ts                        # 加载 .env，提供 LLM 与 DITA-OT 环境变量校验工具
│   ├── server-fixture.ts             # Worker/Test 级隔离 Fastify createServer + tmpdir + 日志附件
│   ├── multi-user-fixture.ts         # admin / writerLin / writerChen / viewerZhou 多上下文夹具
│   ├── static-server.ts              # 托管 apps/site/dist (+ /workbench/ 离线包) 的本地静态服务
│   └── sample-files/                 # 全语法 DITA 测试数据、精简 Markdown（含 data-URI 图片）、测试 PNG、DTD 违规样例
├── pages/                            # 组合式 Page Object Models
│   ├── hub.page.ts
│   ├── editor.page.ts
│   ├── dialogs.page.ts
│   └── translation.page.ts
└── tests/
    ├── web/
    │   ├── 01-hub-and-manual-lifecycle.spec.ts
    │   ├── 02-editor-dual-mode-roundtrip.spec.ts
    │   ├── 03-dita-full-syntax-edit-and-convert.spec.ts
    │   ├── 04-map-tree-and-file-ops.spec.ts
    │   ├── 05-versioning-overlay-concurrency.spec.ts
    │   ├── 06-assignments-and-delegation.spec.ts
    │   ├── 07-validation-and-publish-themes.spec.ts
    │   ├── 08-ai-assistant-real-llm.spec.ts
    │   ├── 09-document-ingest-real-llm.spec.ts
    │   ├── 10-glossary-and-translation-setup.spec.ts
    │   ├── 11-translation-ai-and-bilingual-review.spec.ts
    │   └── 12-i18n-routing-and-resilience.spec.ts
    ├── site/
    │   ├── 01-site-navigation-and-search.spec.ts
    │   └── 02-site-roundtrip-and-offline-workbench.spec.ts
    ├── desktop/
    │   └── 01-desktop-electron-smoke.spec.ts
    └── publish-real/
        └── 01-real-dita-ot-matrix.spec.ts
```

### 5.3 前端 `apps/web` 最小化可测性补强

仅在缺乏稳定定位锚点的高频控件上补充语义化 `data-testid`（不改变样式、文案和任何交互行为，保持 61 份既有前端单测零回归）：
- `apps/web/src/workbench/ManualCard.tsx` / `ManualFormDialog.tsx`
- `apps/web/src/workbench/DocumentBar.tsx` / `SaveControls.tsx`
- `apps/web/src/components/publish/PublishDialog.tsx`
- `apps/web/src/ingest/IngestUploadStep.tsx` / `IngestPlanReviewStep.tsx`

### 5.4 GitHub Actions 自动 CI 工作流

#### `[NEW]` `.github/workflows/ci-e2e.yml`

自动触发条件：
```yaml
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:
```

作业编排（全部自动执行）：
1. **`unit-and-build`**：`pnpm -r build && pnpm -r typecheck && pnpm -r test && pnpm release:check`。
2. **`e2e-web-and-publish`**（`needs: unit-and-build`，Ubuntu + Java 21 + 缓存 DITA-OT 4.2.1 + `fonts-noto-cjk` + `fontconfig` + 缓存 Playwright Chromium）：
   - 注入 Repository Secrets（`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`AI_REVIEWER_*`）；
   - 运行 `pnpm test:e2e:web` 与 `pnpm test:e2e:publish-real`（当外部 Fork PR 无法访问 Secrets 时，仅 LLM 标注的用例自动 skip 并打印明确提示，其余所有 Web + 真实 DITA-OT 用例 100% 自动执行）；
   - 失败时上传 `playwright-report/` 与 `test-results/`（含 Trace / 截图 / 视频 / 服务端日志）。
3. **`e2e-site`**（`needs: unit-and-build`，与 Job 2 并行）：
   - 按 `deploy-site.yml` 相同方式构建 `@dita/site` + `VITE_STATIC_DEMO=true` 离线工作台并挂载至 `apps/site/dist/workbench/`；
   - 运行 `pnpm test:e2e:site`。
4. **`e2e-desktop`**（`needs: unit-and-build`，与 Job 2/3 并行）：
   - 在 Ubuntu（`xvfb-run`）或 macOS runner 上构建 `@dita/desktop` 并运行 `pnpm test:e2e:desktop`。

### 5.5 工程文档同步

- 实施完成后新增活文档 `docs/design/e2e-testing.md`（使用说明、`.env` 配置、调试指南、CI 说明），更新 `docs/README.md` 状态标记，并运行 `graphify update .`。

---

## 6. 分阶段实施路线（全部 4 阶段均纳入交付）

| 阶段 | 交付内容 | 阶段验收标准 |
|---|---|---|
| **阶段 1：基础设施与 Smoke 闭环** | 搭建 `e2e/` 包、`.env.example`、`.env` 加载器、`server-fixture`、`multi-user-fixture`、核心 Page Objects，补齐基础 `data-testid`，接入本机真实 DITA-OT 探测 | `pnpm test:e2e:smoke` 绿灯，且反复运行 3 次零抖动、仓库工作区零残留 |
| **阶段 2：全栈核心作者、全语法编辑转换与并发（Spec 01–07）** | 落地手册生命周期、双模式无损回写、**DITA 1.3 全语法编辑/修改与真实 DITA-OT HTML5/PDF 转换专项**、Map Tree、Phase 13 多人并发隔离与 Git 合并、任务指派、主题发布矩阵 | Spec 01–07 全部绿灯，真实 HTML5/PDF 产物及 Git Diff 最小化断言通过 |
| **阶段 3：真实 LLM API 链路与多语言翻译/i18n（Spec 08–12）** | 落地真实 `.env` LLM 驱动的 AI 助手 SSE + Diff + 撤销、Markdown 文档导入、术语库管理、翻译中心、AI 翻译与双语审校 5 视图闭环、i18n/路由/子路径 | Spec 08–12 在配置 `.env` 后全绿，LLM 非确定性契约断言稳定通过 |
| **阶段 4：Site + Desktop Electron + Real DITA-OT 矩阵 + 自动 CI + 文档** | 落地 `@dita/site`（含离线工作台）、`@dita/desktop` Electron E2E、`publish-real-e2e` 矩阵、`.github/workflows/ci-e2e.yml`、`docs/design/e2e-testing.md` | 4 个 Playwright Project 本地全绿、`pnpm -r build && pnpm -r typecheck && pnpm -r test && pnpm release:check` 零回归 |

---

## 7. Verification Plan

### 7.1 自动化验证命令

实施完成并配置好根目录 `.env`（含真实 LLM API 参数与本机 `DITA_OT_HOME` 如需要）后，依次执行：

```bash
# 1. 全仓构建、类型检查、既有单元测试与版本一致性检查
pnpm -r build && pnpm -r typecheck && pnpm -r test && pnpm release:check

# 2. 首次安装 Playwright Chromium
pnpm --filter @dita/e2e exec playwright install chromium

# 3. 逐层验证全部 4 个目标
pnpm test:e2e:smoke
pnpm test:e2e:web
pnpm test:e2e:site
pnpm test:e2e:desktop
pnpm test:e2e:publish-real

# 4. 防抖动回归验证（Smoke 连续重复 3 次）
pnpm --filter @dita/e2e exec playwright test --repeat-each=3 -g "@smoke"
```

### 7.2 人工核查项

1. 执行完全部 E2E 后检查 `git status`，确认 `samples/demo-dita-project/` 与 `.dita-workspaces/` 完全干净、无任何临时文件或未忽略的报告残留。
2. 检查 `.env` 未被 Git 追踪且测试日志/Trace/报告中未泄露 `DEEPSEEK_API_KEY` 明文。
3. 抽查一次失败回放（故意触发断言失败），确认 Playwright HTML 报告完整附带截图、Trace、视频与 Fastify 服务端日志。
