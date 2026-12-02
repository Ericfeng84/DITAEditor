# E2E 测试发现的缺陷与工程观察清单

> 生成日期：2026-12-02  
> 修复复验日期：2026-12-02  
> 来源：阶段 1–4 完整 E2E 套件首次全量运行结果（Web 全栈 12 套 Spec + Site 2 套 + Desktop Electron 1 套 + 真实 DITA-OT 4.2.1 矩阵 1 套，直连 `.env` 真实 LLM 与真实 DITA-OT 4.2.1）。  
> 处理原则：按要求**先完整记录缺陷清单、不擅自修补生产代码、不隐藏失败**。**当前状态：12 项应用缺陷已全部修复**（生产代码 + 单元回归测试），E2E 中 4 处 `test.fail(...)` 标记已全部移除并升级为正向断言（`grep -rn "test\.fail" e2e/tests/` 零匹配），缺陷清单仅作为历史记录与回归依据保留。

---

## 一、应用缺陷清单（12 项，全部 ✅ 已修复）

| 编号 | 严重度 | 模块 | 缺陷摘要 | 修复位置 | 状态 | E2E 复验用例 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-01** | **High** | 编辑器双模式切换 | `Split → Visual` 切换绕过非法 XML 拦截，静默丢弃非法源码改动 | `apps/web/src/store/editor-store/slices/editor-sync.ts` | ✅ 已修复 | `web/02-editor-dual-mode-roundtrip.spec.ts:154` 步骤 7 / 7b |
| **BUG-02** | **Medium** | 手册创建 API | `POST /api/manuals` 在 `mode: 'create'` 时 Schema 接受 `files` 但静默丢弃不导入 | `apps/api/src/modules/manuals/manual-registry-service.ts`（`create()`） | ✅ 已修复 | `web/01-hub-and-manual-lifecycle.spec.ts:205` |
| **BUG-03** | **Medium** | 无损 XML 往返 | 含块级子元素的 `<p>`（`dita_p_block`）保存时触发多行重排，破坏最小单行 Git Diff 不变量 | `packages/dita-core/src/xml/serializer.ts`、`prosemirror/{schema,converter}.ts`（`compactLayout`） | ✅ 已修复 | `web/03-dita-full-syntax-edit-and-convert.spec.ts:617` |
| **BUG-04** | **Medium** | 可视化编辑器 CDATA | 点击行内 `xml_cdata_inline` 原子标记并键入会替换删除 `<![CDATA[...]]>` 节点 | `packages/dita-core/src/prosemirror/schema.ts`、`apps/web/src/editor/visual/cdata-input-guard.ts` | ✅ 已修复 | `web/03-dita-full-syntax-edit-and-convert.spec.ts:674` |
| **BUG-05** | **Medium** | 文档智能导入（Phase 14） | 导入向导用户填写的「手册名称（`manualName`）」已保存但物化时未被消费，始终使用 `plan.title` | `apps/api/src/modules/ingest/ingest-service.ts`、`materializer.ts` | ✅ 已修复 | `web/09-document-ingest-real-llm.spec.ts:77` |
| **BUG-06** | **Medium** | 文档智能导入（Phase 14） | 「目标目录（Target directory）」仅作默认值，LLM 返回带文件夹路径（如 `concepts/…`）时文件会落到目标目录之外 | `packages/dita-core/src/ingest/dita-plan-builder.ts` | ✅ 已修复 | `web/09-document-ingest-real-llm.spec.ts:187` |
| **BUG-07** | **Medium** | 离线静态工作台 | `VITE_STATIC_DEMO=true` 下 Hub 仍无条件调用 `initializeIdentity()`，向静态托管发起 `/api/identity` 产生 404 报错 | `apps/web/src/workbench/WorkbenchHubPage.tsx` | ✅ 已修复 | `site/02-site-roundtrip-and-offline-workbench.spec.ts:142` |
| **BUG-08** | **Low-Med** | Git 种子初始化 | 内置种子手册在首次签出前未初始化 Git 仓库，fresh 工作区直接查询 `HEAD` 会失败 | `apps/api/src/index.ts`（启动期 `ensureBuiltinWorkspaceRepository()`） | ✅ 已修复 | `web/02-editor-dual-mode-roundtrip.spec.ts:216` |
| **BUG-09** | **Low** | 国际化（i18n） | Hub 路由未调用 `applyDocumentLocale()`，持久化 `en-US` 时 `<html lang>` 仍停留在 `zh-CN` 且缺少 `data-locale` | `apps/web/src/AppShell.tsx`（`locale` 副作用） | ✅ 已修复 | `web/12-i18n-routing-and-resilience.spec.ts:79` |
| **BUG-10** | **Low** | 手册创建交互 | `ManualFormDialog` 在创建 POST 完成前即关闭弹窗，立即跳转页面会中止请求（`net::ERR_ABORTED`）且静默无提示 | `apps/web/src/workbench/ManualFormDialog.tsx`、`WorkbenchHubPage.tsx` | ✅ 已修复 | `web/01-hub-and-manual-lifecycle.spec.ts:159` |
| **BUG-11** | **Low** | 签入校验策略 | 签入门禁仅校验 XML 良构性，放行 DTD 违规内容（如 `<conbody>` 内直接放 `<title>`），与 `/api/validate/strict`（`DOTJ012F`）口径不一致 | `packages/dita-core/src/model/dita-rules.ts`、`dita-structure.ts`（复用既有 422 签入门禁） | ✅ 已修复 | `web/07-validation-and-publish-themes.spec.ts:237` |
| **BUG-12** | **Low** | 无障碍 / 文案 | 术语库中删除单条术语的按钮 `aria-label` 误复用为 `Delete glossary`（应为删除术语） | `apps/web/src/translation/GlossaryWorkspacePanel.tsx` | ✅ 已修复 | `web/10-glossary-and-translation-setup.spec.ts:25` |

---

## 二、逐项根因、修复与复验证据

### BUG-01：`Split → Visual` 切换绕过非法 XML 拦截
- **预期**：无论从 `Source` 还是 `Split` 切回 `Visual`，只要当前源码 XML 非良构，均应阻断切换，并在源码窗格报告 `{ line, column, message }`（见 `AGENTS.md §4.3`）。
- **根因**：`editor-sync.ts` 的守卫只判断 `active.mode === 'source'`，`split` 模式下编辑产生非法 XML 后切回 `visual` 不会拦截，源码改动被静默丢弃。
- **修复**：守卫条件扩展为「目标模式为 `visual` 或 `split`，且当前模式为 `source` 或 `split`」，统一走 `checkXmlWellFormed()`；失败时保持原模式并写入 `switchBlockedReason`（含 `line`/`column`/`message`）。
- **复验**：`web/02-editor-dual-mode-roundtrip.spec.ts:154` 步骤 7（Source → Visual）先断言源码窗格 `XML well-formedness error · line … column …` 提示，再断言 `Switching to Visual mode was blocked` 横幅 + 大纲 `L<line>:<column>` 徽标，并 poll 校验源码**逐字符未被改写**；步骤 7b 用同样断言覆盖 Split → Visual；步骤 8 修复 XML 后 `setMode('visual')` 成功且横幅消失。

### BUG-02：`POST /api/manuals` 在 `mode: 'create'` 时静默丢弃 `files`
- **复现**：`POST /api/manuals` 传入 `{ mode: 'create', name: 'X', files: [...] }`，随后 `GET /api/files/tree`。
- **根因**：`manual-registry-service.ts` 仅在 `mode === 'import'` 分支处理 `files`，其余分支静默忽略。
- **修复**：`create()` 在 `mode !== 'import'` 且 `files` 非空时抛 `400 manuals.filesOnlyForImport`（新增 i18n 文案）；`fixtures/manuals.ts` 的 `createManual()` 按有无 `files` 自动选择 `create` / `import` 模式，避免测试助手误触新契约。
- **复验**：`web/01-hub-and-manual-lifecycle.spec.ts:205` 直接 `POST /api/manuals`（含 `files`）断言 `status === 400`、错误消息非空，且手册列表不出现该名称。

### BUG-03：混合内容 `<p>`（`dita_p_block`）保存触发非预期多行重排
- **复现**：打开包含嵌套块级元素（如 `<p>文本<ul>...</ul></p>`）的 DITA 文件，仅修改其中一处文本并保存。
- **根因**：序列化器对所有 `dita_p_block` 一律按「块级子元素换行」重排，即便原始 XML 是单行，违反 `AGENTS.md §4.1` 的最小 Git Diff 不变量。
- **修复**：schema 新增 `dita_p_block` 属性 `compactLayout`（默认 `false`），解析时用 `elementSubtreeHasLineBreak()` 记录原始子树是否含换行（`markCompactElement()` / `getCompactLayoutHint()` WeakMap），序列化时对「原始单行」子树保持单行输出。
- **复验**：`web/03-dita-full-syntax-edit-and-convert.spec.ts:617`（原 `test.fail` 已移除）点击段落的虚拟文本块 → `End` → 输入 `' touched'` → 保存，断言**行数不变**且唯一改动行等于
  `    <p id="p_nested_blocks">A paragraph that owns block children. touched<ul><li>Nested bullet inside the paragraph</li></ul></p>`。

### BUG-04：可视化编辑器点击 `xml_cdata_inline` 标记键入导致 CDATA 丢失
- **复现**：打开含行内 `<![CDATA[...]]>` 的主题，在 Visual 模式点击 CDATA 标记并键入文字，随后保存。
- **根因**：`xml_cdata_inline` 为 atom 节点，点击产生 `NodeSelection`，键入直接替换整个节点（`@dita/core` 自身往返无损，缺陷在编辑器选区交互层）。
- **修复**：`schema.ts` 中 `xml_cdata_inline` 设为 `selectable: false`；新增 `apps/web/src/editor/visual/cdata-input-guard.ts`，由 `use-visual-editor-view.ts` 的 `handleTextInput` 将落入 CDATA 边界的输入改写为 `cdataSafeTextInputTransaction()`，不会再删除节点。
- **复验**：`web/03-dita-full-syntax-edit-and-convert.spec.ts:674`（原 `test.fail` 已移除）点击 `[data-xml-cdata="true"]` 原子 → `End` → 输入 `' touched'` → 保存，断言 `<![CDATA[if (a < b) { return "raw & unescaped"; }]]>` 完整保留、行数不变，唯一改动行（归一化 contenteditable 产生的 `U+00A0` 后）为
  `    <p id="p_cdata">CDATA example:  touched<![CDATA[if (a < b) { return "raw & unescaped"; }]]> end of CDATA.</p>`。

### BUG-05：文档导入「手册名称」未被物化器消费
- **复现**：在 `DocumentIngestDialog` 中为新建手册模式输入自定义 `Manual name`，执行导入。
- **根因**：`materializer.ts` 始终采用 `plan.title` 命名手册，忽略 `IngestJobOptions.manualName`。
- **修复**：`ingest-service.ts` 将 `manualName` / `manualDescription` 透传给物化器；`materializer.ts` 以 `effectiveName = input.manualName?.trim() || plan.title` 统一用于手册名、目录名与文件 stem。
- **复验**：`web/09-document-ingest-real-llm.spec.ts:77` 断言新建手册名**严格等于**向导中输入的 `manualName`（不再接受 `plan.title` 兜底）。

### BUG-06：文档导入「目标目录」可被模型提议子路径覆盖
- **复现**：导入到已有手册时指定 `Target directory`（例如 `topics/imported/`），模型计划项输出 `concepts/overview.dita`。
- **根因**：`dita-plan-builder.ts` 将目标目录仅作缺省前缀，模型自带目录时会落到目标目录外。
- **修复**：`targetDir` 存在时对每个计划项路径强制加前缀（已带该前缀的保持不变），使最终路径恒定落在 `${targetDir}/` 下。
- **复验**：`web/09-document-ingest-real-llm.spec.ts:187` 断言每个生成的 `.dita` 都匹配 `^topics/imported/.+\.dita$`。

### BUG-07：离线静态工作台 Hub 发起 `/api/identity` 404 请求
- **复现**：构建 `VITE_STATIC_DEMO=true` 的静态包并访问 `/workbench/`。
- **根因**：`WorkbenchHubPage.tsx` 的身份初始化副作用未判断 `offline` / 静态演示标记。
- **修复**：引入 `const STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === 'true'`，身份初始化副作用改为 `if (STATIC_DEMO || offline) return`。
- **复验**：`site/02-site-roundtrip-and-offline-workbench.spec.ts:142` 用例更名为 `offline hub makes no backend calls`（原 `test.fail` 与 `KNOWN BUG` 注释已删除），`trackApiRequests()` 收集到的 `/api/*` 请求断言为 `[]`。

### BUG-08：内置种子手册首次签出前无 Git 仓库
- **复现**：全新启动服务（fresh workspace），不执行任何签出前直接查询种子工作区的 Git 元数据。
- **根因**：`GitManager.ensureInitialized()` 仅在首次签出等写路径懒初始化。
- **修复**：`apps/api/src/index.ts` 在启动期判定「工作区目录名等于内置示例工程目录名且示例模板存在」时，通过 `createServer({ initializeBuiltinRepository })` → `ensureBuiltinWorkspaceRepository()` 主动完成初始提交；读路径（`GET`）仍不创建分支/工作树。
- **复验**：`web/02-editor-dual-mode-roundtrip.spec.ts:216` 在**未做任何签出**的 fresh 服务上请求 `/api/git/status`，断言 `initialized === true`、`hasCommits === true`、`lastCommit.hash` 形如 `[0-9a-f]{7,40}`、`isClean === true`，并断言 `/api/git/log` 至少 1 条提交。E2E 夹具工作区目录名同步改为内置示例工程名（`e2e/fixtures/server-fixture.ts`），以覆盖生产默认布局。

### BUG-09：Hub 页面未调用 `applyDocumentLocale()`
- **复现**：将语言切换为 `en` 后回到 `/` Hub 页面并刷新，检查 `<html lang>` 与 `data-locale`。
- **根因**：仅 `App.tsx` 的编辑器路由同步了文档语言，Hub 等路由未同步。
- **修复**：`AppShell.tsx` 以 `useEffect` 在 `locale` 变化（含冷启动）时调用 `applyDocumentLocale(locale)` 并同步 `document.title`。
- **复验**：`web/12-i18n-routing-and-resilience.spec.ts:79`（原 `test.fail` 已移除）在 Hub 首次渲染前即断言 `<html data-locale="en" lang="en">`，随后才等待 Hub 内容出现。

### BUG-10：`ManualFormDialog` 未等待创建完成即关闭
- **复现**：点击创建手册提交后立即触发页面导航。
- **根因**：弹窗自行关闭，父组件的 `POST /api/manuals` 仍在飞行，导航会中止请求（`net::ERR_ABORTED`）且无错误反馈。
- **修复**：`ManualFormDialog` 不再自行关闭，改由父组件在成功后关闭；新增 `busy` 守卫（提交/取消按钮 `disabled`、`onCancel` 阻止关闭、新增 `data-testid="manual-form-cancel"`），失败时保留弹窗与错误提示。
- **复验**：`web/01-hub-and-manual-lifecycle.spec.ts:159` 用 `page.route()` 挂住 `POST /api/manuals`，断言弹窗仍可见且提交/取消按钮均为 `disabled`，放行后弹窗关闭并跳转到 `/manuals/:id`，手册已注册；同一文件的创建流程还收集 `requestfailed` 事件断言无 `net::ERR_ABORTED`。

### BUG-11：签入门禁与严格校验口径差异
- **现象**：包含 DTD 违规（如 `<conbody><title>...</title></conbody>`）但 XML 良构的草稿可直接通过签入提交，而随后执行 `/api/validate/strict` 报 `DOTJ012F`。
- **根因**：`@dita/core` 的 `BODY_CONTENT_BLOCKS` / `DITA_SEQUENCE_MODEL` 未把 `conbody`（及 `body`、`bodydiv`、`conbodydiv`）声明为「成员穷举」容器，`<title>` 直接被当作合法子元素，因此既有签入门禁（`validateDitaFileForCheckin()` → `checkXmlStructure()`）无告警。
- **修复**：`dita-rules.ts` 明确 `body` / `bodydiv` / `conbody` / `conbodydiv` / `abstract` 的块级成员集合，`dita-structure.ts` 增加对应序列模型并把上述容器纳入 `EXHAUSTIVE_MEMBERSHIP_CONTAINERS`；签入即返回 `422 checkin_validation_failed`（`issues` 含 `child-not-allowed`），而 `my_drafts` 严格校验继续由 DITA-OT 兜底。
- **复验**：`web/07-validation-and-publish-themes.spec.ts:237` 先断言 `POST /api/locks/checkin` 返回 `422` + `issues` 中 `code === 'child-not-allowed'` 且 `filePath` 指向该主题，随后断言 `externalDirtyFiles` 为空（坏草稿仍只在作者个人草稿层，未物化到共享工作区）且提交数未增加；再打开编辑器，Problems 面板的 `DITA-OT Strict Validation` 仍复现 `DOTJ012F`，修好草稿后严格校验通过。

### BUG-12：术语删除按钮 `aria-label` 误复用
- **位置**：`apps/web/src/translation/GlossaryWorkspacePanel.tsx`
- **根因**：删除单条术语的按钮复用了 `Delete glossary` 文案。
- **修复**：改用新增 i18n 键 `translation.glossary.deleteTerm`（`Delete term` / `删除术语`）并补 `data-testid="glossary-term-delete"`。
- **复验**：`web/10-glossary-and-translation-setup.spec.ts:25` 通过 `glossary-term-delete`（等价 `aria-label="Delete term"`）删除术语，并断言术语详情面板内不再出现 `Delete glossary` 按钮。

---

## 三、上游依赖与工程卫生观察项（3 项）

1. **（观察项，未修复）上游 DITA-OT 4.2.1 子目录 Map 输出相对路径行为**：当根 Map 位于子目录（如 `maps/admin-book.ditamap`）引用 `../concepts/*.dita` 时，原生 DITA-OT 4.2.1（含 `vanilla` 主题）会在 `output/index.html` 中生成 `../concepts/*.html` 越界相对链接；可在后续评估为 `PublishService` 补充 `--args.gen.task.lbl` / `generate.copy.outer=3` 选项以规避预览路径越界。E2E 中对应断言仍以「记录观察」的方式保留，不视为产品缺陷。
2. **✅ 已修复：开发脚本注释中的示例 Key 卫生**：`apps/api/scripts/e2e-ai-live.mts` 注释中与本地代理同形的硬编码示例 Key 已替换为中性占位符 `sk-your-key`。
3. **（观察项，跟进中）既有单元测试高负载偶发超时**：高并发满载时部分既有 Vitest 用例（`bilingual-review-redesign`、`phase16-translation-ui`、`translation-inspector-drawer`、`translation-links-sync`、`phase13-overlay-versioning`）存在偶发 5s/60s 超时或 `EPIPE`，单独运行均稳定通过，后续可适当优化测试并发与清理逻辑。本轮 E2E 复验期间同样观察到两处**测试自身**的时序脆弱点（已就地加固，未修改生产代码）：AI 单步撤销用例的撤销快捷键需先把焦点显式落进 ProseMirror 正文；翻译血缘树在满载下需要更长的首次渲染等待。

---

## 四、复验记录（2026-12-02）

- `grep -rn "test\.fail" e2e/tests/` → **零匹配**（4 处 `test.fail(...)` 全部升级为正向断言）。
- `pnpm test:e2e:web` → **64 passed**（真实 `.env` LLM + 真实 DITA-OT 4.2.1，4 workers，约 3 分钟）。
- `pnpm test:e2e:site` → **10 passed**（含 `offline hub makes no backend calls`，`apiRequests` 断言为空数组）。
- `pnpm test:e2e:desktop` → **1 passed**（Electron 冒烟；首轮曾因渲染进程随窗口提前关闭而失败一次，随后连续 3 次全绿，属既有环境抖动，非本次改动引入）。
- `pnpm test:e2e:publish-real` → **3 passed**（真实 DITA-OT 4.2.1：严格校验 / HTML5 主题矩阵 / PDF Noto CJK 主题矩阵）。
- 断言加固（仅测试侧，未改生产代码）：`08-ai-assistant-real-llm.spec.ts` 在按撤销快捷键前显式点击正文并断言 ProseMirror 获得焦点；`10-glossary-and-translation-setup.spec.ts` 为 Git 血缘树首次渲染补 30s 等待；`07-…` 改用 `/api/git/status` 的 `externalDirtyFiles` / `externalDirtyCount`（`dirtyFiles` 在 Phase 13 表示调用者草稿层）。
