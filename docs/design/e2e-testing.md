# E2E 测试体系（活文档）

> 现状真相源：本文件描述 `e2e/`（`@dita/e2e`）已落地的四层端到端测试体系、`.env` 契约、本机与 CI 运行方式、调试手段与排障手册。规划蓝图见 [`../plans/e2e-testing-plan.md`](../plans/e2e-testing-plan.md)（已实现归档）。

E2E 与单元测试的边界：`pnpm test`（Turborepo）只跑各包单测；**所有浏览器 / Electron / 真实 DITA-OT / 真实 LLM 的验证都在 `@dita/e2e`**，通过根脚本 `pnpm test:e2e:*` 触发。

---

## 1. 架构总览

```text
e2e/
├── playwright.config.ts   # 4 个 Project + .env 加载 + trace/video/超时策略
├── fixtures/
│   ├── env.ts             # .env 加载、LLM/DITA-OT/Noto 配置读取、超时与降级判定
│   ├── server-fixture.ts  # worker 级隔离 Fastify createServer + mkdtemp 工作区
│   ├── static-server.ts   # 托管 apps/site/dist（含 /workbench/ 的 SPA 回退）
│   ├── publish.ts         # 发布/预览/下载/日志的 API 帮助函数
│   ├── validate.ts        # validateStrict 严格校验帮助函数
│   ├── page-errors.ts     # 站点层的 console/pageerror/失败响应收集器
│   └── zip.ts             # 纯 Node ZIP 目录读取（无外部依赖）
├── pages/                 # Page Object：hub / editor / dialogs / files / git / map-tree / translation
├── scripts/build-site-for-e2e.mjs
└── tests/{web,site,desktop,publish-real}/
```

| Project | Spec 目录 | 运行目标 | 并行度 |
| :--- | :--- | :--- | :--- |
| `web-e2e` | `tests/web/` | 真实 `@dita/api` + `apps/web/dist`（Vite 构建产物） | 默认并行 |
| `site-e2e` | `tests/site/` | 本地静态服务托管 `apps/site/dist` | 默认并行 |
| `desktop-e2e` | `tests/desktop/` | Playwright `_electron` 启动 `apps/desktop/dist/main.mjs` | 1 worker（Electron 单实例） |
| `publish-real-e2e` | `tests/publish-real/` | 真实 DITA-OT 4.2.1 + Noto CJK | 1 worker（共享 DITA-OT 进程资源） |

隔离原则：

- **零污染**：`server-fixture.ts` 为每个 worker 创建 `fs.mkdtemp()` 工作区、SQLite 库、`worktrees/`、`publish/` 与日志目录；桌面端强制注入临时 `DITA_DESKTOP_DATA_DIR`。任何测试都不得读写用户的真实数据目录、仓库内 `.dita-workspaces` 或 `samples/demo-dita-project`。
- **真实优先**：Site 层断言真实 Astro/Pagefind 产物，桌面层启动真实 Electron 主进程与内嵌 API，publish-real 层调用真实 `dita` 可执行文件；不使用 mock 产物。
- **不隐藏缺陷**：发现产品代码缺陷时保留失败用例（`test.fail()` + `annotations`）并在第 7 节登记，**不修改生产代码、不改断言绕过**。

---

## 2. `.env` 配置契约

`e2e/fixtures/env.ts` 依次读取仓库根 `.env` 与 `e2e/.env`（后者优先），并只补齐未被 shell 覆盖的变量。

| 变量 | 必填 | 用途 |
| :--- | :--- | :--- |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` | 真实 LLM 用例必填 | `tests/web/08`、`09` 的 AI 助手与文档摄取；缺失时这些用例 `test.skip` 并打印原因，其余用例照常执行 |
| `AI_REVIEWER_API_KEY` / `AI_REVIEWER_BASE_URL` / `AI_REVIEWER_MODEL` | 可选 | Phase 16 独立审校模型；留空自动继承主模型 |
| `AI_TIMEOUT_MS` / `AI_MAX_CONTEXT_CHARS` | 可选 | 透传给内嵌 API 的 AI 运行参数 |
| `DITA_OT_HOME` | 本机 / CI 已装则填 | DITA-OT 4.2.1 安装目录；未设置时 API 依次探测 `DITA_CMD`、`<home>/bin/dita`、PATH 中的 `dita` 与常见安装路径 |
| `DITAEDITOR_NOTO_CJK_DIR` | 可选 | Noto CJK 字体目录；未设置时探测系统字体目录（Debian: `/usr/share/fonts`） |
| `E2E_LLM_TIMEOUT_MS` | 可选（默认 120000） | 单次真实 LLM 往返预算；publish-real project 超时 = 该值 × 2 |
| `E2E_WEB_URL` | 可选 | 指向已运行的 Web 服务（`pnpm --filter @dita/web dev` 或容器），跳过 worker 内嵌 API |
| `E2E_SKIP_SITE_BUILD` | 可选 | `1` 时复用已有 `apps/site/dist`，跳过 Astro + Pagefind 全量构建 |
| `E2E_KEEP_TMP` | 可选 | `1` 时保留桌面端临时数据目录与 Playwright 临时产物，便于事后检查 |

**绝不要提交 `.env` 或真实密钥**：仓库 `.gitignore` 已忽略根 `.env` 与 `e2e/.env`，`.env.example` 仅列变量名。

---

## 3. 本地命令

先安装一次浏览器（CI 中由 workflow 负责）：

```bash
pnpm --filter @dita/e2e install:browsers     # playwright install chromium
```

```bash
# 全仓质量门禁（E2E 的前置条件）
pnpm -r build && pnpm -r typecheck && pnpm -r test && pnpm release:check

# Web 全栈 14 套（真实 API + 真实 DITA-OT；含 @real-llm 用例）
pnpm test:e2e:web

# 冒烟子集（@smoke 标记，回归用）
pnpm test:e2e:smoke

# Site + 离线工作台（脚本会先构建 Astro/Pagefind 与 apps/site/dist/workbench）
pnpm test:e2e:site

# 桌面端（先构建桌面主进程）
pnpm --filter @dita/desktop build
pnpm test:e2e:desktop

# 独立真实 DITA-OT 发布矩阵（HTML5 主题 + DITAVAL + PDF 主题）
pnpm test:e2e:publish-real
```

### 3.1 Site 构建脚本（`e2e/scripts/build-site-for-e2e.mjs`）

`pnpm test:e2e:site` 通过 `pretest` 等价的脚本串联两步构建，**永远不写 `apps/web/dist`**：

1. `pnpm --filter @dita/site build` —— Astro 静态站 + Pagefind 索引（产出 `apps/site/dist`）。
2. `VITE_BASE=/workbench/ VITE_STATIC_DEMO=true pnpm --filter @dita/web exec vite build --outDir ../site/dist/workbench --emptyOutDir` —— 离线纯前端三栏工作台，挂在站点的 `/workbench/` 子路径。

脚本最后校验 `apps/site/dist/{index.html,en,docs,pagefind/pagefind.js,workbench/index.html,workbench/assets}` 均非空，避免“站点起来了但工作台是空壳”的假绿。`E2E_SKIP_SITE_BUILD=1` 可跳过构建（仅校验既有产物）。

> 为什么必须另建目录：`apps/web/dist` 是 Docker / 桌面端 / `web-e2e` 使用的**全栈**产物；用 `VITE_STATIC_DEMO=true` 覆盖它会让 `pnpm test:e2e:smoke` 与实际部署全部失真。

### 3.2 Site 专项断言要点

- `01-site-navigation-and-search.spec.ts`：`/` 与 `/en/` 各只有一个 `<h1>`、`html[lang]` 正确、语言开关 `aria-current`、`/docs/` 与 `/en/docs/` 的 9 张 `.docs-card` 与 slug 直达、自定义 404（HTTP 404 + `.not-found`）、`QuickStartTabs` 三标签切换（docker / pnpm / env 文案互斥）、Pagefind 真实搜索（`architecture` → `.search-result` 首项点击后落到 `/docs/<slug>`）。
- `02-site-roundtrip-and-offline-workbench.spec.ts`：首页 `MiniRoundTripDemo` 真实改一行 → 状态变“仅变动”、diff 恰为 1 增 1 删、序列化结果仍保留 `<?xml?>` / `<!DOCTYPE>` / 注释 / PI，重置后回到“尚未改动”；`/workbench/` 在 `VITE_STATIC_DEMO=true` 下打开离线手册、切换 Source/Visual、在内存中编辑并看到文本变化，页面 console/pageerror 为零。

### 3.3 桌面端专属约定

- `apps/desktop/scripts/ensure-electron.mjs` 先于启动执行（修复 electron 缓存解压半成品导致的 “Electron failed to install correctly”）。
- 数据目录：`fs.mkdtempSync(path.join(os.tmpdir(), 'dita-desktop-e2e-'))` → `DITA_DESKTOP_DATA_DIR`；`DITA_DISABLE_UPDATE_CHECK=1` 阻断联网更新检查。测试结束 `electronApp.close()` 后删除该目录（`E2E_KEEP_TMP=1` 除外）。
- 断言链路：主窗口无未捕获异常 → `fetch('/health')` 返回 `{status:'ok', version}` → `window.ditaDesktop.getStatus()` 的 `appVersion` 与 `electronApp.evaluate(({app}) => app.getVersion())`、`/health.version` 三者一致 → `status.dataDir` 的 `realpath` 等于临时目录 → 设置对话框 `storage` / `plugins` / `updates` 三标签 + `Escape` 关闭 → 打开种子手册、`checkout()`、输入文本 → 进程退出。
- 界面语言：Electron 默认跟随系统（macOS 常为 `zh-CN`），因此用例在首个窗口加载后写入 `localStorage['dita.uiLocale'] = 'en'` 并 reload，再走依赖英文 `aria-label` 的 Page Object；这是测试稳定性设定，不是产品缺陷。

### 3.4 真实 DITA-OT 矩阵（`publish-real-e2e`）

对 `samples/demo-dita-project`（只读使用，绝不修改）执行：

| 维度 | 取值 |
| :--- | :--- |
| 严格校验 | `product-manual.ditamap`、`maps/admin-book.ditamap`，`scope: 'baseline'`，断言 `available && ok`、入口正确、无 `error`/`fatal` 诊断 |
| HTML5 主题 | `vanilla`、`tech-docs`（文档站风格）、`editorial-paper`（编辑排版风格） |
| DITAVAL | `filters/cloud-edition.ditaval` 与 `filters/onprem-admin.ditaval` 交叉组合；`admin-book` 中唯一 `product="onprem"` 的 `workspace-model.dita` 必须只在 onprem 构建出现，`otherprops="internal"` 段落必须被排除 |
| 产物断言 | 预览 `index.html`/主题 CSS 可达、`_ditaeditor/search-index.js` 含正文关键词与 `__DITA_SEARCH_INDEX__`、所有 `src`/`href` 无根绝对路径、根 Map 的 ToC 链接逐个 200、ZIP 含 `index.html` + `_ditaeditor/*` + 主题 CSS + 主题页 |
| PDF 主题 | `vanilla`、`tech-manual`（现代手册）、`enterprise-spec`（企业规范）；中文正文 + Noto CJK 嵌入 |
| PDF 断言 | `status === 'succeeded'`、`exitCode` 为 0、日志无 `Fontconfig head is null` / 字体或字形缺失 / `PDFX013F`、文件头 `%PDF-`、体积 > 60 KB、以 `%%EOF` 结尾且与任务 `artifactSize` 一致 |

> 任务书中的主题别名与真实 ID 的映射：`docs → tech-docs`、`editorial → editorial-paper`、`modern → tech-manual`、`corporate → enterprise-spec`（真相源：`apps/api/src/modules/publish/html-themes.ts`、`pdf-themes.ts`）。

**审阅发布矩阵（`02-review-highlight-publish.spec.ts`，Phase 24）**：临时手册内含 `<?oxy_insert_start?>…<?oxy_insert_end?>`、`<?oxy_delete content="…"?>` 与 `<?oxy_comment_start?>…<?oxy_comment_end?>`，外加一条 SQLite SME 批注线程（`POST /api/review/threads`，`viewer` 身份），随后按发布档案的 `reviewMode` 真实执行：

| 维度 | 取值 | 断言 |
| :--- | :--- | :--- |
| `clean-reject`（默认） | HTML5 | 未接受的新增文本不出现、被删原文由 `content` 还原、无 `ditaeditor-oxy-*` 类名、日志无 `# review warning:` |
| `clean-accept` | HTML5 | 新增文本保留、被删文本消失 |
| `review-highlight` + `includeSmeComments: true` | HTML5（`vanilla`） | 含 `.ditaeditor-oxy-insert` / `.ditaeditor-oxy-delete` / `.ditaeditor-sme-note`，`_ditaeditor/review-highlight.css` 可达且被相对路径引用 |
| `review-highlight` + `includeSmeComments: true` | PDF（`vanilla`） | `%PDF-` 头、> 20 KB、`%%EOF` 结尾、`# exit code: 0` |

所有三个模式都必须通过 `--validate=yes --processing-mode=strict`——这正是审阅预处理的回归点，因为 `review-highlight` 会注入 `<ph>`/`<div>` 包装元素，破坏内容模型时会自动降级为 `clean-reject` 并写入 `# review warning:`。

---

## 4. 真实 DITA-OT 与真实 LLM 的契约断言

**DITA-OT 契约**（不 mock 二进制）：

1. 运行时可发现：`readValidationRuntime()` 返回 `available: true` 且版本以 `4.` 开头；发布日志含 `# exit code: 0`。
2. 条件处理是内容语义，而非样式：DITAVAL 决定某 Topic 是否出现、`otherprops` 段落是否出现；断言基于**产物文件是否存在**与正文关键词，而非导航文字（DITA-OT 的 ToC 使用主题 `<title>`，不使用 map `navtitle`）。
3. 路径完整性：主题增强器只输出相对路径（`./`、`../`、`../../` 等按深度递增），任何 `href="/..."` / `src="/..."` 都视为失败，保证 `file://` 打开 ZIP 与 `/preview/*` 均可访问。
4. CJK 字体闭环：PDF 能成功构建且日志中不存在 FOP/Noto/Fontconfig 相关错误，即为“字体已嵌入并可用”的可观测证据。

**LLM 契约**（`tests/web/08`、`09`，真实 HTTP 往返）：

1. `GET /api/ai/config` 返回 `configured: true`、`apiKeySource: 'env'`、`maskedApiKey`，并且任何响应体 / 页面文本都**不得**出现原始密钥。
2. AI 提案必须经过 `normalizeCandidateXml` → `spliceAndVerifyAiXml`：应用后 XML 声明、DOCTYPE、注释、PI 与未选中片段逐字不变，且对比基线只变动目标片段。
3. `GET /api/ai/usage` 的 `totals.calls` 递增、token 计数非零，证明请求真实到达模型而非回放。
4. 断言避免逐字比对模型措辞：只校验结构、包含关系与确定性副作用（单一事务应用、单步撤销可回退）。

---

## 5. CI 自动门禁（`.github/workflows/ci-e2e.yml`）

触发：`push` 到 `main`、任意 `pull_request`、`workflow_dispatch`。`concurrency` 按 ref 取消过期运行。

| Job | Runner | 关键步骤 |
| :--- | :--- | :--- |
| `unit-and-build` | ubuntu-latest | `pnpm install --frozen-lockfile` → `pnpm -r build` → `pnpm -r typecheck` → `pnpm -r test` → `pnpm release:check` |
| `e2e-web-and-publish` | ubuntu-latest | Temurin **Java 21**；`fonts-noto-cjk` + `fontconfig` + `fc-cache -f`；缓存并解压 **DITA-OT 4.2.1** 至 `.tools/dita-ot`（`DITA_OT_HOME`）；校验 `dita --version` 与 `fc-list` 中的 Noto CJK；缓存 Playwright Chromium；运行 `pnpm test:e2e:web` 与 `pnpm test:e2e:publish-real`；失败上传 `e2e/playwright-report/` + `e2e/test-results/` |
| `e2e-site` | ubuntu-latest | 构建 `@dita/core` → 缓存浏览器 → `pnpm test:e2e:site`（内部构建 Astro + Pagefind + 离线工作台） |
| `e2e-desktop` | ubuntu-latest | 完整 `pnpm install`（**不**跳过 Electron 二进制）→ 构建 core/api/web/desktop → `xvfb-run -a pnpm test:e2e:desktop` |

Secrets（`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`AI_REVIEWER_*`）以 `env` 注入 Job 2。**Fork PR 无 Secrets 时**：`08` / `09` 用例通过 `llmSkipReason()` 自动 `skip` 并打印缺项，其余 Web 与真实 DITA-OT 用例照常 100% 执行；不要把它们改成 `grep-invert` 或 `test.fail`，否则会掩盖真实失败。

---

## 6. 调试

```bash
# 交互式 UI 模式（逐步骤回放、时间轴、选择器探针）
pnpm --filter @dita/e2e exec playwright test --project site-e2e --ui

# Debug 模式（Playwright Inspector + 断点）
pnpm --filter @dita/e2e exec playwright test --project desktop-e2e --debug

# 仅跑某个文件 / 某个用例
pnpm --filter @dita/e2e exec playwright test tests/publish-real/01-real-dita-ot-matrix.spec.ts -g "HTML5"

# 复用已构建产物，跳过一次 Site 全量构建
E2E_SKIP_SITE_BUILD=1 pnpm test:e2e:site

# 指向已运行的开发/容器服务，跳过 worker 内嵌 API
E2E_WEB_URL=http://127.0.0.1:5173 pnpm test:e2e:web

# 保留桌面端临时目录与测试产物
E2E_KEEP_TMP=1 pnpm test:e2e:desktop
```

失败时的取证顺序：

1. `e2e/test-results/<spec>/`：trace（`--trace on-first-retry`）、截图、视频、`browser-diagnostics` JSON（站点层收集的 console/pageerror/失败响应）。
2. publish-real：测试会把发布日志末尾附加到报告的 `annotations`；同时 `readPublishLog` 可直接在断言失败信息里看到 `# exit code` 行。
3. 桌面端：`desktop-smoke.png` 落在 `testInfo.outputPath()`；`E2E_KEEP_TMP=1` 时临时 `DITA_DESKTOP_DATA_DIR` 与其中 SQLite 库会保留。

### 6.1 排障表

| 现象 | 原因与处置 |
| :--- | :--- |
| `Electron failed to install correctly` | electron 缓存解压半成品；运行 `node apps/desktop/scripts/ensure-electron.mjs`（测试与 `pnpm --filter @dita/desktop dev` 已自动执行） |
| `publish.noCli` / 校验 `available: false` | 未装 DITA-OT 4.x 或未设置 `DITA_OT_HOME`；本机指到安装目录，CI 用缓存解压 |
| `publish.fontconfigError`（`Fontconfig head is null`） | 缺 `fontconfig` 包（不是字体问题）；Debian/Ubuntu 需 `apt-get install fontconfig` 并 `fc-cache -f`，容器镜像同样要求 |
| `publish.fontError` / `PDFX013F` | 缺 Noto CJK 或注册了 `ttc` 集合；安装 `fonts-noto-cjk` 或设置 `DITAEDITOR_NOTO_CJK_DIR`，FOP 只接受抽取后的独立 `.otf` |
| Site 用例全挂、页面 404 | 未构建站点或未生成 `/workbench/`；直接运行 `pnpm test:e2e:site`（会先构建），或在 CI 检查 `build-site-for-e2e.mjs` 的前置产物校验输出 |
| Pagefind 搜索无结果 | `apps/site/dist/pagefind/pagefind.js` 缺失；Astro 构建失败或 `pagefind` 索引未生成，重跑站点构建 |
| `/workbench/` 空白但无 console 报错 | `VITE_STATIC_DEMO=true` 未生效或 base 不是 `/workbench/`；确认脚本注入的环境变量与 `--outDir ../site/dist/workbench` |
| 桌面端 `aria-label` 断言失败（收到中文 `已检出`） | 系统语言为中文；用例已通过 `localStorage['dita.uiLocale']='en'` + reload 固定语言，若新增用例依赖英文文案请沿用同一模式 |
| 真实 LLM 用例意外跑起来但失败 | 确认 `DEEPSEEK_API_KEY` 是否被 shell/CI 注入；只应在具备密钥时有条件执行 |
| 端口占用 / 服务残留 | `server-fixture` 监听 127.0.0.1:0 随机端口，理论上不冲突；若手工起过服务，先结束残留 `node` 进程再重跑 |

---

## 7. 已知产品缺陷与上游行为（缺陷策略：不修、不藏、必报）

### 7.1 【中】离线工作台向 `/api/identity` 发起必然失败的请求

- 现象：`/workbench/`（`VITE_STATIC_DEMO=true`）加载时请求 `<base>/api/identity`；GitHub Pages 返回 404，本地静态服务返回 SPA 外壳（JSON 解析失败），因此浏览器控制台出现一次失败请求。
- 位置：`apps/web/src/workbench/WorkbenchHubPage.tsx:83-86` —— `useEffect(() => { void initializeIdentity(); }, [initializeIdentity])` 未加 `VITE_STATIC_DEMO` 守卫（对比 `apps/web/src/App.tsx:369-374` 中编辑器路由已有守卫）。
- 复现：`pnpm test:e2e:site` 中 `02-...` 的第三个用例（`test.fail`，带 `bug` annotation，断言 `apiRequests` 为空）。
- 期望 / 实际：纯前端离线模式不应发出任何后端请求 / 实际发出 `GET /api/identity` 且失败。
- 影响：仅噪音与不必要的网络往返，离线编辑功能本身可用；修复应在产品代码中为 `initializeIdentity` 增加静态演示模式守卫。
- 处置：按缺陷策略**未修改生产代码**，用例以 `test.fail()` 显式标注，待产品修复后该用例会转为失败提醒删除 `test.fail`。

### 7.2 【信息】子目录 Map 的 DITA-OT 原生相对链接基准

- 现象：`maps/admin-book.ditamap` 经 DITA-OT 4.2.1 输出后，`index.html` 中的 ToC 使用 `../concepts/*.html`，而主题文件实际写在输出根的 `concepts/` 下，导致直接点击相对链接 404。
- 验证：同一输入用裸 CLI（`dita --input=maps/admin-book.ditamap --format=html5 --output=out`）与 `vanilla` 主题复现同样 href，**与主题增强器、应用代码无关**，属上游 DITA-OT 的输入目录基准行为。
- 测试处置：矩阵只对根 Map（`product-manual.ditamap`）逐条断言 ToC 链接可解析；对子目录 Map 断言“无根绝对路径 + 条件内容正确 + 主题资源可达”，并在 spec 内注释说明，避免把上游行为误判为回归。
- 建议：产品侧如需支持子目录 Map 的站内导航，应在发布阶段重写 ToC href 或要求 Map 位于项目根；当前文档化即可。

### 7.3 【已修复】Phase 24 Stage 4 由审阅 E2E 暴露的 4 项集成缺陷

Phase 24 的 E2E 由该阶段计划（`docs/plans/phase24-comments-track-changes-review.md`）明确授权“发现真实集成缺陷即修复”，因此这 4 项未按 `test.fail()` 登记，而是修复后用同一批用例转绿：

1. 选中文本按 Backspace/Delete 不生成 `<?oxy_delete?>`：`baseKeymap` 的 `deleteSelection` 先于修订插件消费按键（折叠光标上的删除正常，故此前未暴露）→ `apps/web/src/editor/visual/use-visual-editor-view.ts` 将 `createReviewPlugin` 前移至 `buildDitaKeymapPlugins()` 之前。
2. `原稿`（`original`）视图只去样式未隐藏新增文本 → `apps/web/src/styles/review.css` 补 `.dita-oxy-insert-hidden { display: none; }`。
3. 三态预览期间 `VisualEditor` 的只读副作用覆写 `editable`，导致 `最终稿/原稿` 仍可编辑并绕过修订拦截 → 改为 `!readOnlyRef.current && displayMode === 'all'`。
4. 应用 SME 建议后不出现“标记为已解决”提示条：`App.tsx` 的 `handleApplyReviewSuggestion` 未设置 `recentlyAppliedThreadId` → 视觉/源码两条路径成功后统一设置。

---

## 8. 维护约定

- 新增站点交互锚点优先使用语义选择器；确需 `data-testid` 时沿用 `apps/web` 既有命名（`manual-card-*`、`header-mode-*` 等），不要仅为一个测试改产品文案。
- 新增 DITA-OT 主题：同步 `publish-real` 矩阵的主题表，并保持“至少一套 HTML5 + 一套 PDF 覆盖 CJK”的闭环。
- 新增真实 LLM 用例：必须经 `requireLlmConfig` / `llmSkipReason()` 门控，断言结构契约与确定性副作用，禁止逐字匹配模型输出。
- 修改 E2E 相关代码后运行 `graphify update .`，并在本文件登记新的失败用例或已知缺陷。
