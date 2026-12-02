# E2E 测试发现的缺陷与工程观察清单

> 生成日期：2026-12-02  
> 来源：阶段 1–4 完整 E2E 套件首次全量运行结果（Web 全栈 12 套 Spec + Site 2 套 + Desktop Electron 1 套 + 真实 DITA-OT 4.2.1 矩阵 1 套，直连 `.env` 真实 LLM 与真实 DITA-OT 4.2.1）。  
> 处理原则：按要求**先完整记录缺陷清单、不擅自修补生产代码、不隐藏失败**；其中 4 项已在 E2E 中以 `test.fail(...)` 显式锁定回归，一旦修复对应 Bug 测试会自动提示反转。

---

## 一、应用缺陷清单（12 项）

| 编号 | 严重度 | 模块 | 缺陷摘要 | 代码定位 | 发现用例 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-01** | **High** | 编辑器双模式切换 | `Split → Visual` 切换绕过非法 XML 拦截，静默丢弃非法源码改动 | `apps/web/src/store/editor-store/slices/editor-sync.ts:36` | `web/02-editor-dual-mode-roundtrip.spec.ts` |
| **BUG-02** | **Medium** | 手册创建 API | `POST /api/manuals` 在 `mode: 'create'` 时 Schema 接受 `files` 但静默丢弃不导入 | `apps/api/src/modules/manuals/routes.ts:14-30`<br>`apps/api/src/modules/manuals/manual-registry-service.ts:722-733` | `web/03-dita-full-syntax-edit-and-convert.spec.ts` |
| **BUG-03** | **Medium** | 无损 XML 往返 | 含块级子元素的 `<p>`（`dita_p_block`）保存时触发多行重排，破坏最小单行 Git Diff 不变量 | `packages/dita-core/src/xml/` & `prosemirror/` | `web/03-dita-full-syntax-edit-and-convert.spec.ts:621` (`test.fail`) |
| **BUG-04** | **Medium** | 可视化编辑器 CDATA | 点击行内 `xml_cdata_inline` 原子标记并键入会替换删除 `<![CDATA[...]]>` 节点 | `packages/dita-core/src/prosemirror/schema.ts:176-188` | `web/03-dita-full-syntax-edit-and-convert.spec.ts:676` (`test.fail`) |
| **BUG-05** | **Medium** | 文档智能导入（Phase 14） | 导入向导用户填写的「手册名称（`manualName`）」已保存但物化时未被消费，始终使用 `plan.title` | `apps/api/src/modules/ingest/ingest-service.ts:281`<br>`apps/api/src/modules/ingest/materializer.ts:296` | `web/09-document-ingest-real-llm.spec.ts` |
| **BUG-06** | **Medium** | 文档智能导入（Phase 14） | 「目标目录（Target directory）」仅作默认值，LLM 返回带文件夹路径（如 `concepts/…`）时文件会落到目标目录之外 | `packages/dita-core/src/ingest/dita-plan-builder.ts:196-204` | `web/09-document-ingest-real-llm.spec.ts` |
| **BUG-07** | **Medium** | 离线静态工作台 | `VITE_STATIC_DEMO=true` 下 Hub 仍无条件调用 `initializeIdentity()`，向静态托管发起 `/api/identity` 产生 404 报错 | `apps/web/src/workbench/WorkbenchHubPage.tsx:83-86` | `site/02-site-roundtrip-and-offline-workbench.spec.ts:147` (`test.fail`) |
| **BUG-08** | **Low-Med** | Git 种子初始化 | 内置种子手册在首次签出前未初始化 Git 仓库，fresh 工作区直接查询 `HEAD` 会失败 | `apps/api/src/modules/locks/lock-service.ts:306`<br>`manual-registry-service.ts:738` | `web/02-editor-dual-mode-roundtrip.spec.ts` |
| **BUG-09** | **Low** | 国际化（i18n） | Hub 路由未调用 `applyDocumentLocale()`，持久化 `en-US` 时 `<html lang>` 仍停留在 `zh-CN` 且缺少 `data-locale` | `apps/web/src/App.tsx:303`（`WorkbenchHubPage` 缺失同步） | `web/12-i18n-routing-and-resilience.spec.ts:85` (`test.fail`) |
| **BUG-10** | **Low** | 手册创建交互 | `ManualFormDialog` 在创建 POST 完成前即关闭弹窗，立即跳转页面会中止请求（`net::ERR_ABORTED`）且静默无提示 | `apps/web/src/workbench/ManualFormDialog.tsx` | `web/01-hub-and-manual-lifecycle.spec.ts` |
| **BUG-11** | **Low** | 签入校验策略 | 签入门禁仅校验 XML 良构性，放行 DTD 违规内容（如 `<conbody>` 内直接放 `<title>`），与 `/api/validate/strict`（`DOTJ012F`）口径不一致 | `apps/api/src/modules/locks/` & `CheckinDialog.tsx` | `web/07-validation-and-publish-themes.spec.ts` |
| **BUG-12** | **Low** | 无障碍 / 文案 | 术语库中删除单条术语的按钮 `aria-label` 误复用为 `Delete glossary`（应为删除术语） | `apps/web/src/translation/GlossaryWorkspacePanel.tsx:1429` | `web/10-glossary-and-translation-setup.spec.ts` |

---

## 二、逐项详细复现与根因说明

### BUG-01：`Split → Visual` 切换绕过非法 XML 拦截
- **预期**：无论从 `Source` 还是 `Split` 切回 `Visual`，只要当前源码 XML 非良构，均应阻断切换并在源码窗格报告 `{ line, column, message }`（见 `AGENTS.md §4.3`）。
- **实际**：`apps/web/src/store/editor-store/slices/editor-sync.ts:36` 仅判断 `active.mode === 'source'`，在 `split` 模式下编辑产生非法 XML 后切回 `visual` 不会拦截，源码编辑内容被静默丢弃。

### BUG-02：`POST /api/manuals` 在 `mode: 'create'` 时静默丢弃 `files`
- **复现**：`POST /api/manuals` 传入 `{ mode: 'create', name: 'X', files: [...] }`，随后 `GET /api/files/tree`。
- **预期**：要么拒绝非法组合返回 400，要么正常写入传入文件。
- **实际**：返回 200/201，但 `manual-registry-service.ts:722-733` 仅在 `mode === 'import'` 分支处理 `files`，结果只生成空脚手架且无任何报错。

### BUG-03：混合内容 `<p>`（`dita_p_block`）保存触发非预期多行重排
- **复现**：打开包含嵌套块级元素（如 `<p>文本<ul>...</ul></p>`）的 DITA 文件，仅修改另一处单行文本并保存。
- **预期**：遵循 `AGENTS.md §4.1` 最小 Git Diff 不变量，仅修改被编辑的那一行。
- **实际**：未触碰的 `dita_p_block` 被重新缩进拆分为多行，导致 Git Diff 出现额外改动。已在 `03-dita-full-syntax-edit-and-convert.spec.ts:621` 中以 `test.fail` 锁定。

### BUG-04：可视化编辑器点击 `xml_cdata_inline` 标记键入导致 CDATA 丢失
- **复现**：打开含行内 `<![CDATA[...]]>` 的主题，在 Visual 模式点击 CDATA 标记并键入文字，随后保存。
- **预期**：保留原 CDATA 节点，输入落到节点前/后文本位置或只读保护。
- **实际**：由于 `xml_cdata_inline` 为 atom 节点，点击后选中整个 atom 节点，键入直接替换删除 `<![CDATA[...]]>`（`@dita/core` 自身往返无损，缺陷在编辑器选区交互层）。已在 `03-dita-full-syntax-edit-and-convert.spec.ts:676` 中以 `test.fail` 锁定。

### BUG-05：文档导入「手册名称」未被物化器消费
- **复现**：在 `DocumentIngestDialog` 中为新建手册模式输入自定义 `Manual name`，执行导入。
- **预期**：新建手册名称为用户输入的 `manualName`。
- **实际**：`materializer.ts:296` 始终采用 `plan.title` 命名手册，忽略 `IngestJobOptions.manualName`。

### BUG-06：文档导入「目标目录」可被模型提议子路径覆盖
- **复现**：导入到已有手册时指定 `Target directory`（例如 `imported/`），LLM 计划项输出 `concepts/overview.dita`。
- **预期**：所有导入文件严格约束在用户指定的 `Target directory` 下。
- **实际**：`packages/dita-core/src/ingest/dita-plan-builder.ts:196-204` 将目标目录仅作缺省前缀，模型自带目录时会落到目标目录外。

### BUG-07：离线静态工作台 Hub 发起 `/api/identity` 404 请求
- **复现**：构建 `VITE_STATIC_DEMO=true` 的静态包并访问 `/workbench/`。
- **预期**：离线模式零后端 `/api/*` 请求与零控制台网络报错。
- **实际**：`WorkbenchHubPage.tsx:83-86` 未判断 `offline`，直接调用 `initializeIdentity()` 请求 `/api/identity` 返回 404。已在 `site/02-site-roundtrip-and-offline-workbench.spec.ts:147` 中以 `test.fail` 锁定。

### BUG-08：内置种子手册首次签出前无 Git 仓库
- **复现**：全新启动服务（fresh workspace），不执行任何签出前直接对种子工作区运行 `git show HEAD:<path>` 或 Git 元数据查询。
- **预期**：种子工作区初始化时即具备有效初始 commit（`HEAD`）。
- **实际**：`GitManager.ensureInitialized()` 仅在首次签出/注册等写路径懒初始化。

### BUG-09：Hub 页面未调用 `applyDocumentLocale()`
- **复现**：将语言切换为 `en-US` 后回到 `/` Hub 页面并刷新，检查 `<html lang>` 与 `data-locale`。
- **预期**：`document.documentElement.lang === 'en-US'` 且 `data-locale="en-US"`。
- **实际**：仅 `App.tsx:303` 调用了 `applyDocumentLocale()`，`WorkbenchHubPage` 未调用，导致 `lang` 停留在 `zh-CN`。已在 `web/12-i18n-routing-and-resilience.spec.ts:85` 中以 `test.fail` 锁定。

### BUG-10：`ManualFormDialog` 未等待创建完成即关闭
- **复现**：点击创建手册提交后立即触发页面导航。
- **预期**：弹窗保持提交中状态直至 `POST /api/manuals` 返回，避免请求被静默中止。
- **实际**：弹窗先行关闭，快速离开页面会中止请求（`net::ERR_ABORTED`）且无错误反馈。

### BUG-11：签入门禁与严格校验口径差异（产品策略待定）
- **现象**：包含 DTD 违规（如 `<conbody><title>...</title></conbody>`）但 XML 良构的草稿可直接通过签入提交，而随后执行 `/api/validate/strict` 会报 `DOTJ012F`。建议评估是否在签入门禁中纳入 `@dita/core` 结构诊断阻断或提供严格门禁开关。

### BUG-12：术语删除按钮 `aria-label` 误复用
- **位置**：`apps/web/src/translation/GlossaryWorkspacePanel.tsx:1429`
- **现象**：删除单条术语的按钮复用 `Delete glossary` 标签，应改为删除术语对应的 i18n 文案。

---

## 三、上游依赖与工程卫生观察项（3 项）

1. **上游 DITA-OT 4.2.1 子目录 Map 输出相对路径行为**：当根 Map 位于子目录（如 `maps/admin-book.ditamap`）引用 `../concepts/*.dita` 时，原生 DITA-OT 4.2.1（含 `vanilla` 主题）会在 `output/index.html` 中生成 `../concepts/*.html` 越界相对链接；可在后续评估为 `PublishService` 补充 `--args.gen.task.lbl` / `generate.copy.outer=3` 选项以规避预览路径越界。
2. **开发脚本注释中的示例 Key 卫生**：`apps/api/scripts/e2e-ai-live.mts:7` 注释中包含与本地代理相同的硬编码示例 Key，建议替换为中性占位符 `sk-your-key`。
3. **既有单元测试高负载偶发超时**：高并发满载时部分既有 Vitest 用例（`bilingual-review-redesign`、`phase16-translation-ui`、`translation-inspector-drawer`、`translation-links-sync`、`phase13-overlay-versioning`）存在偶发 5s/60s 超时或 `EPIPE`，单独运行均稳定通过，后续可适当优化测试并发与清理逻辑。
