# Changelog

DITAEditor 的重要变更记录。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.17.0] — 2026-12-16

**高频写作体验与完整 DITA 1.3 信息架构（Phase 25）**。补齐 `troubleshooting` 与 `glossentry` 全链路建模、Smart Paste 智能粘贴、Bookmap 一等公民支持，以及 `.ditaval` / `<reltable>` 可视化编辑器；同时用 `@assistant-ui/react` 重构 AI 助手、按写作场景重组 Git 面板，并在顶栏把 DITAVAL 过滤胶囊移到模式切换旁。

### Added

- **DITA 1.3 核心元素补全（`@dita/core`）**：`troubleshooting`（`trouble` / `condition` / `remedy` / `responsible`）与 `glossentry`（`glossterm` / `glossdef` / `glossBody` / `glossAlt` / `glossAbbreviation` / `glossAcronym` / `glossShortForm` / `glossSynonym`）的 schema、属性文档、期望孩子与规则、模板与结构引导；新增 `semantics/glossary.ts` 术语语义索引（缩写、简称与同义词），驱动悬停释义卡片与引导插入。
- **Smart Paste 智能粘贴引擎（`packages/dita-core/src/paste/`）**：HTML 规范化、Markdown 启发式识别、CALS 表格构造、ProseMirror fragment 生成与 DITA 有序容器包裹；Web 端粘贴插件支持纯文本 / HTML / Markdown / 图片，支持标签外（GapCursor）插入、间隙粘贴按钮、标签节点选中，并以 Toast 回显结果；粘贴内容按 `DITA_SEQUENCE_MODEL` 自动落入合法容器。
- **Bookmap 一等公民（`@dita/core` + `@dita/web`）**：bookmap 内容模型与规则、map 模板、新键位放置引导、Bookmap 元数据卡片与一键无损修复 `repairBookmapStructure()`（只重写违规子元素顺序与缺失 wrapper，保留 XML 声明、DOCTYPE、注释与 PI）；Web 端新增新建 Bookmap 入口、头部过滤、行内 `keyref` 包裹与批量挂载。
- **`.ditaval` 与 `<reltable>` 可视化编辑器**：`ditaval-editor.ts` 无损编辑模型（默认动作、`val` 规则增删改、排序、`style-conflict` 与 `flag`）、`NewDitavalDialog`、`DitavalVisualEditor`（可视化 + 源码）；`map/reltable.ts` 关系表解析与行列 / 单元格增删改，`ReltableEditorPane` 以矩阵方式编辑 `<reltable>`。
- **AI 助手 UI 重构（`@assistant-ui/react`）**：`useExternalStoreRuntime` 桥接既有 Zustand store；流式 Markdown 排版与行内 DITA 标签保护、代码块复制、消息复制 / 重新生成 / 编辑重发、消息内提案与错误卡片；`Enter` 发送 / `Shift+Enter` 换行（IME 保护）；按文件独立会话；滚动跟随与回到底部按钮；配色对齐编辑器与审阅侧栏。
- **Git 面板按写作场景重组**：我的改动、已检出未改动、他人占用、历史与恢复、发版标签分区，新增放弃草稿 / 取消检出确认、转交与更多操作。
- **顶栏**：DITAVAL 过滤胶囊移到「可视化 / 分栏 / 源码」模式切换旁。

### Changed

- **版本号**：全仓同步至 `1.17.0`（7 个版本目标 + `sonar-project.properties`）。
- **文档**：README / README.en 与官网功能导览同步 Phase 25 能力、使用说明与测试计数。

### Fixed

- **无 AI Key 时导入快速失败**：ingest 在缺少 AI 配置时立即返回明确错误，不再等待超时；前端导入失败任务可恢复到可重试状态。

### Verification

- `pnpm -r build` / `pnpm -r typecheck` / `pnpm -r --workspace-concurrency=1 test` 全绿：2630 项通过（1 项跳过；`@dita/core` 715 / `@dita/web` 1340 / `@dita/api` 473 / `@dita/site` 33 / `@dita/desktop` 69）。
- Phase 25 覆盖：troubleshooting / glossentry 建模与语义索引、Smart Paste 各输入格式与标签外插入、Bookmap 结构校验与无损修复、DITAVAL / reltable 编辑往返、AI 助手会话隔离与快捷键、Git 面板场景分组。

## [1.16.0] — 2026-12-04

**批注、修订追踪与 SME 审阅闭环（Phase 24）**。研发 / 产品无需检出文件即可在只读 Topic 上批注、`@` 同事并附带建议替换文本；作者在同一份 XML 上开启修订追踪、逐条接受或拒绝、一键应用建议，签入与发布时统一收口。修订以 Oxygen 兼容的 `<?oxy_*?>` 处理指令写回标准 DITA，SME 线程只落 SQLite，共享工作区始终保持干净。官网、README 与功能导览同步新增审阅场景截图与说明。

### Added

- **同构审阅内核（`packages/dita-core/src/review/`）**：Oxygen XML PI 编解码与 accept / reject / comment 操作；统一 `elementId + structuralPath + textQuote` 三信号锚定引擎（前后文括号、裸文本混合容器与漂移降级）；DTD 安全的发布预处理器，支持 `clean-reject` / `clean-accept` / `review-highlight`。
- **免锁 SME 批注 API（`apps/api/src/modules/review/`）**：SQLite `review_threads` / `review_replies` 表与 `/api/review/*` 路由，支持全角色 CRUD、`@提及`、建议替换文本、摘要徽标、文件重命名迁移与手册清除钩子；`viewer` 仍不可持有写锁或修改他人草稿。
- **修订追踪与审阅工作台（`apps/web`）**：Track Changes ProseMirror 插件与 `XmlPiNodeView`（全部 / 最终稿 / 原稿三态、连续删除合并、只读选区批注气泡）；`TopicInspector` 第 4 个「审阅」Tab 统一修订、XML 批注与 SME 线程，支持 `@我` 过滤、一键应用建议、检出后应用与 AI 定向改写。
- **签入与发布联动**：`POST /api/locks/checkin` 新增 `acceptTrackedChanges`；`CheckinDialog` 汇总未决修订与未解决批注；`PublishDialog` 新增 `reviewMode`，HTML5 与 PDF 均输出审阅高亮样式，并可注入当前分支未解决的 SME 批注。
- **自动化与文档**：新增 Web 全栈 E2E 13 例与真实 DITA-OT 4.2.1 发布高亮 E2E 6 例；归档 Phase 24 方案并更新活文档。
- **官网与 README 审阅截图**：新增中英文 `review-track-changes` 真实界面截图、第十二张能力卡与「审阅与修订」首页实景 Tab，并在 `features.md` 中补充完整审阅章节。

### Changed

- **本地草稿与锁边界**：SME 批注不产生 `file_locks`、`working_drafts` 或 Git 改动；作者侧修订、建议应用与签入仍严格遵循 Phase 13 干净基线与个人草稿叠加层。
- **发布预处理**：正式发布默认拒绝未决修订（`clean-reject`），也可选择 `clean-accept` 或 `review-highlight`；`vanilla` 主题在 `clean-*` 模式下保持字节不变。
- **版本号**：全仓同步至 `1.16.0`（7 个包 / 核心常量 / `sonar-project.properties`）。

### Verification

- `pnpm -r build` / `pnpm -r typecheck` / `pnpm -r --workspace-concurrency=1 test` 全绿：2232 项通过（1 项跳过；`@dita/core` 527 / `@dita/web` 1139 / `@dita/api` 464 / `@dita/site` 33 / `@dita/desktop` 69）。
- Phase 24 覆盖：Oxygen PI 无损往返、across-container 锚定漂移、SME 线程权限与重命名迁移、签入接受修订、发布三种 `reviewMode`、HTML5 / PDF 审阅高亮与 `vanilla` 字节不变。

## [1.15.0] — 2026-12-03

**工作区搜索面板信息架构重构（Phase 23）**。搜索从一排 9.5px 开关改为「模式 / 范围 / 匹配 / 筛选」四层：显式文本 / 正则 / XPath 三模式、范围常驻、可读的匹配标签、独立筛选面板与可移除 chips；XPath 示例改为单行选择器。搜索表单与最近一次执行条件上提到 `App`，切换 Map / 目录后不再丢条件；结果头回显实际查询并标记 stale，替换预览锁定实际结果，避免旧结果配新条件误替换。Web 端移除不可达的 `element-attr` 模式入口（核心 / API 能力保留，XPath 覆盖元素属性检索）。

### Added

- **搜索面板四层信息结构（`apps/web/src/components/WorkspaceSearchPanel.tsx`）**：模式改用 `radiogroup` 承载文本 / 正则 / XPath；范围常驻整个工作区 / 当前 Map / 当前文件，无活动文件或根 Map 时禁用并回退；匹配项改为「区分大小写 / 全词 / 仅正文」带图标标签；筛选独立为文件类型 / Topic 类型 / 路径，生效后以可移除 chips 回显。主控件 24px 高、10.5px 字，激活态统一蓝色；300px / 400px 宽度下控件按整层换行，不再出现单个按钮折行。
- **结果条件回显与 stale 守卫**：结果头显示实际执行的 query / 模式 / 范围；表单与上次执行不一致时提示「查询条件已更改」，禁用替换预览。替换始终使用 `lastExecutedQuery`，批量替换继续经 `SafeRefactorDialog` 展示逐文件 Diff、锁冲突与 XML 良构检查。
- **表单持久化**：`SearchFormState` 与 `lastExecutedQuery` 上提到 `App.tsx`，切到目录 / Keys 再返回搜索时 query、范围与筛选保持；切换手册 / 分支时清空搜索会话。
- **XPath 示例单行选择器**：示例从多行 chips 改为下拉选择，避免窄栏多行占用结果空间；XPath 仍为只读查询，元素 / 属性检索由 `//note[@type='warning']` 一类表达式覆盖。

### Changed

- **`apps/web/src/App.tsx`**：新增搜索表单与最近执行 query 状态，按 scope 只传递需要的 `currentFilePath` / `rootMapPath`，避免切换活动文件造成假的 stale。
- **`apps/web/src/i18n/messages/{zh-CN,en}/search-refactor.ts`**：补齐组标签、chips、stale 与 scope 禁用说明；英文匹配标签压缩为 Case / Word / Text，避免窄栏截断；移除不可达的 `elementFilter.*`、`mode.elementAttr` 与旧模式开关文案。
- **`docs/design/workbench-ux-architecture.md`**：新增 §4.7 搜索面板四层规范、状态归属与视觉尺寸约定。
- **`README.md` / `README.en.md` 与官网文档**：功能清单新增全库搜索 / Where-Used / 安全重构；同步版本徽章、下载链接与测试计数（2090 通过 / 1 跳过）。

### Removed

- **Web 端 `element-attr` 模式入口**：删除 `SearchFormState.elementFilter`、`lastTextModeRef` 与相关 i18n 键；`@dita/core` / API 的 `element-attr` 能力保留以兼容既有接口，Web 端统一由 XPath 覆盖。

### Verification

- `pnpm -r build` / `pnpm -r typecheck` / `pnpm -r --workspace-concurrency=1 test` 全绿：2090 项通过（1 项跳过；`@dita/core` 454 / `@dita/web` 1092 / `@dita/api` 442 / `@dita/site` 33 / `@dita/desktop` 69）。
- `apps/web/test/phase23-search-refactor-ui.test.tsx` 更新为 35 项：显式三模式、XPath 只读、范围上下文、筛选 chips、stale 预览拦截、占位文案与受控表单。
- 手动检查 300px / 400px：模式、范围、匹配与筛选均单行；XPath 示例单行；筛选 chips 单行可横向滚动；切换目录 / Keys 后查询保持；stale 提示与结果条件回显正常。

## [1.14.0] — 2026-12-02

**翻译中心与双语审校全面重构（Phase 20–22）+ Map 加载性能**。翻译中心从「极简台账」升级为**校样台**：左侧语言血缘 + 中间 5 列高密度文件台账 + 右侧可折叠**快速阅览 / 变更点洞察**面板，四个 Tab（文件 / 队列 / 术语库 / 设置）统一为主从布局；文件级**变更点提前可见**（`S0 → S1` 句段增量、引发变更的源文提交、QA / AI 审校 / DITA-OT 三段质量信号）而不必先进全屏审校页。双语审校按《工作台交互规范》重写为**视口锁定三栏 + 单行顶栏 + 3-Tab 检查器**，「沉浸对照」改为直接复用主编辑器无标签渲染（真实图片、CALS 合并单元格、`<note>` 分色卡片、conref/keyref 展开后的成稿预览）。同时落地 P0–P4 Map 加载性能优化，并修复新建目标语言手册未继承源 Root Map 的问题。

### Added

- **翻译中心快速阅览与变更洞察后端（Phase 20，`apps/api/src/modules/translation/preview-service.ts`）**：新增只读 `GET /api/translation/links/:linkId/files/preview`（文档标题 + 分段预览）与 `GET /api/translation/links/:linkId/files/changes`（`S0 → S1` 新增 / 修改 / 删除句段与源文 Git 提交列表），并扩展 `GET /files` 返回复用 / 新翻句段数、确定性 QA 错误与警告、AI 审校结论与 DITA-OT 严格校验状态。零 DB Schema 迁移：以不可变 Git `blobHash` / `commit` 为键的进程内 LRU 缓存缓存 `<title>` 与变更计数，源或目标变化自动失效；`git-manager.ts` 新增 blob / commit 读取能力，`types.ts` 补齐审校与预览视图类型。
- **`TranslationFileInspectorDrawer`（`apps/web/src/translation/TranslationFileInspectorDrawer.tsx`）**：不离开列表即可在「变更点 / 双语快览 / 质量与详情」三个 Tab 间切换，支持「全部 / 仅变更 / 仅告警」筛选与键盘 `↑`/`↓` 连续巡检；只读快览与全屏 `BilingualReviewPage` 职责分离，切换文件不会产生未保存草稿冲突。
- **源文变更抽屉（`TranslationSourceChangesDrawer.tsx`）**：页眉「源手册新增提交」胶囊直达，按提交列出变更文件与句段规模，可手动触发增量扫描。
- **ProseMirror 结构路径索引（`packages/dita-core/src/prosemirror/helpers.ts`）**：新增 `structuralPath` 精确索引，让审校分段与可视化文档节点一一对应，是「沉浸对照」复用主编辑器渲染的基础。
- **审校可视化画布（`apps/web/src/translation/review/VisualDocumentReadingCanvas.tsx`）**：以只读 ProseMirror + `createDitaNodeViews()` 渲染译后成稿，覆盖 `<image>` / `<fig>` / `<related-links>` 等非分段元素、CALS `colspec` 与 `colspan` / `rowspan`、`<note type>` 分色卡片、`<step>` 编号卡片与带语言标头的 `<codeblock>`；配套 `use-review-semantic-overlay.ts` 在只读画布上展开 `conref` / `keyref`。
- **审校工作台三件套（`apps/web/src/translation/review/`）**：`ReviewQueueSidebar.tsx`（评审队列，支持「全部 / 待审 / 我的」与过滤）、`ReviewStatusBar.tsx`（分段计数、标签模式与无损往返提示）、`ReviewDialogs.tsx` + `ReviewReadOnlyBanner.tsx`（签入 / 应用 / 只读守卫）；`review-document-assembly.ts` 与 `review-segment-decorations.ts` 负责分段装配与高亮装饰。
- **请求级 scope 透传（`apps/web/src/services/active-scope.ts` + `apps/api/src/modules/indexer/`）**：语义叠加层按请求解析 Root Map（未显式指定时自动从手册默认 Map 推断），避免审校画布因缺 Root Map 丢失 `keyref` 解析。

### Changed

- **翻译中心信息架构（Phase 20，`TranslationCenterPage.tsx` / `TranslationFilesTab.tsx` / `TranslationPipelineBar.tsx` / `translation-workflow.ts`）**：顶部改为紧凑态势仪表带 + 5 张可点击阶段筛选卡 + 下一步行动条，页眉常驻「质量告警文件数」与「源文新增提交数」两枚胶囊；文件台账恢复显式表头与 5 列（标题 + 路径 / 状态与变更规模 / 质量信号 / 审阅人与更新时间 / 合法动作），支持「按阶段 / 按目录」双分组、质量告警过滤与批量操作；`translation-workflow.ts` 统一推导场景提示与下一步动作文案。
- **翻译中心其余三个 Tab**：`TranslationQueueTab.tsx` 重排错误堆栈与批次操作，`GlossaryWorkspacePanel.tsx` 改为术语库列表 + 词条详情主从布局，`TranslationSettingsTab.tsx` 明确「确定性 QA → AI 独立审校 → DITA-OT 严格校验」三道门禁与 QA 自动修复轮次。
- **语言血缘栏（`TranslationLineageSidebar.tsx`）**：新增上游未同步标记、逐版本进度条与兄弟级快捷动作（在编辑器中打开 / 派生下一级语言）；单一目标语言时自动折叠为 48px 竖排条，视口 <900px 退化为语言选择条（`use-media-query.ts`）。
- **双语审校外壳（Phase 22，`BilingualReviewPage.tsx` / `review/ReviewHeader.tsx` / `translation-review.css`）**：整页改为 `h-screen overflow-hidden` 的视口锁定三栏，顶栏收敛为单行 `h-12`（居中 4 视图切换、右侧 `1 保存修订 → 2 应用到目标草稿 → 3 签入基线`），左栏评审队列与右栏检查器独立滚动；`translation-review.css` 由 2,318 行独立 BEM 样式瘦身并与全站色标 / 间距令牌统一。
- **审校检查器（`review/ReviewInspectorPanel.tsx`）**：由纵向堆叠改为「质量 / 术语 / 信息」3-Tab + 可调宽；顶部 QA / AI / DITA-OT 胶囊点击直达对应区块，AI 审校问题卡片可一键把修改建议带入单段 AI 润色。
- **沉浸对照（Phase 21，`review/HoverReadingView.tsx`）**：弃用基于扁平 `segments` 反推 HTML 骨架的 `buildReadingOutline()`，改用与主编辑器一致的无标签纸张渲染（880px 画布、Topic 类型徽章、`<shortdesc>` / `<prolog>` / `<titlealts>`、悬停阅读主语言切换与无抖动浮层）。
- **`@dita/core` 导出 `pm-structural-paths` 测试（`packages/dita-core/test/pm-structural-paths.test.ts`）**：覆盖嵌套 `section` / `li` / `entry` 路径生成与往返稳定性。

### Performance

- **Map 加载与工作台启动 P0–P4（`docs/plans/map-load-performance-optimization.md`）**：启动编排改为单飞 `initWorkspace` + `workspaceReady` 门控 Git / 任务 / 翻译 / AI 请求，语义与诊断延后到首帧之后（`apps/web/src/lib/after-first-paint.ts`），Git 面板数据按需加载并去重手册 / 身份请求；会话层缓存 `(manual, branch)` 快路径与 `workDir`（`manual-context-resolver.ts`）；新增 `GET /api/files/map-closure` 一次性返回 Map 闭包并支持根节点优先渐进渲染 + 脏缓冲保护（`map-closure.ts`）；Map 摘要单次解析、缓冲区解析复用与仅 `mapref` 变化时的防抖闭合重载；冷索引单飞、仅 keyspace 的语义上下文、gzip JSON 响应（`compressed-json.ts`）与诊断缓存。

### Fixed

- **新建目标语言手册继承源 Root Map（`apps/api/src/modules/translation/root-map.ts` / `link-service.ts` / `review-apply-service.ts`）**：配对时解析源手册 Root Map（显式默认 → 顶层 Map → 第一个 Map）并写入目标手册 `defaultRootMap`，绑定已有目标手册且缺省时同样继承；译文 Root Map 首次签入后再次钉住，使历史目标手册自动恢复，显式设置的目标默认值永不被覆盖。

### Verification

- `pnpm -r build` / `pnpm -r typecheck` / `pnpm -r test` 全绿：1881 项通过（1 项跳过；`@dita/core` 366 / `@dita/web` 993 / `@dita/api` 420 / `@dita/site` 33 / `@dita/desktop` 69）。
- 新增 `apps/api/test/translation-preview-and-changes.test.ts`（预览与变更接口、缓存失效、源提交关联）、`apps/api/test/map-closure.test.ts`、`apps/api/test/manual-session-fast-path.test.ts`、`apps/api/test/semantic-index-cold-start.test.ts`（P0 / P2 / P4 请求预算）、`apps/web/test/translation-inspector-drawer.test.tsx`（快览面板三 Tab、筛选与键盘巡检）、`apps/web/test/translation-tabs-redesign.test.tsx`、`apps/web/test/bilingual-review-redesign.test.tsx`（单行顶栏、3-Tab 检查器、沉浸视图无标签渲染）与 `packages/dita-core/test/pm-structural-paths.test.ts`。
- README / README.en.md 界面预览截图全部重拍：翻译中心、新增的快览面板（变更点 / 双语快览矩阵 / 质量与详情）与双语审校三栏工作台，中英各一套 `docs/pic/` / `docs/pic/en/`。

## [1.13.0] — 2026-11-30

**手册生命周期闭环 + Word/PDF 图片全链路修复**。工作台新增**管理员物理删除手册**（影响面预览、手册名二次确认、锁 / 草稿 / 发布 / 导入 / 翻译关联级联清理）与**整本手册多语言源文件 ZIP 导出**（按语言家族逐语言读取 Git `HEAD` 基线，所有角色可用）；文档导入补齐 **MarkItDown 链路的 Word / PDF 内嵌图片提取**（含组合图、形状填图、BMP/TIFF 转 PNG 与资产去重）；编辑器把 `<fig><image>` 渲染为真正的图片块并建模 `<alt>`，修复插入图片后无法选中的问题。

### Added

- **管理员物理删除手册（Phase 18，`apps/api/src/modules/manuals/manual-purge-service.ts`）**：新增 `GET /api/manuals/:id/purge-preview` 与 `POST /api/manuals/:id/purge`，仅 `admin` 可用且内置示例手册禁止删除。预览返回将清理的锁、未签入草稿持有人、发布 / 导入任务、翻译关联、分配与术语库数量；执行时先取消并等待运行中任务退出，再移除全部分支 worktree、原子隔离目录（数据库事务失败可回滚），最后级联删除 `file_locks` / `working_drafts` / `publish_jobs` / `ingest_jobs` / `translation_links` / 术语库等运维数据并从 `workspaces.json` 撤销登记。路径安全硬拒绝根目录、home 与数据根祖先，工作区外目录需显式 `allowExternalPath` 并校验 `.git/ditaeditor-id`。
- **多语言手册导出（Phase 18，`apps/api/src/modules/manuals/manual-export-service.ts`）**：新增 `GET /api/manuals/:id/export`，`viewer` 也可导出任意成员创建的手册。按 `translation_links` 解析整个语言家族，Git 手册逐分支 `git archive` 读取 `HEAD`，非 Git 手册复制磁盘基线，输出 `<手册名>/<lang>/...` + `manifest.json` 的流式 ZIP；任何人的未签入草稿、未跟踪文件、`.git` 与 DITA-OT 产物都不会进入压缩包。
- **`PurgeManualDialog` 与卡片菜单分层（`apps/web/src/workbench/`）**：导出对所有角色可见，物理删除项仅管理员可见；确认弹窗展示影响面计数、要求输入手册名、外部目录额外勾选授权，并对运行中的发布 / 导入任务给出提示；下载使用 RFC 5987 文件名（中文手册名不乱码）。
- **MarkItDown Word / PDF 图片提取（Phase 19，`apps/api/src/modules/ingest/parsers/markitdown-media-helper.ts`）**：以 TypeScript 字符串内嵌 Python 辅助脚本，复用 `markitdown[all]` 自带的 `pdfplumber` / `mammoth` / `Pillow`，零新增依赖。DOCX 覆盖 `<wpg:wgp>` 组合图、`<wps:wsp><a:blipFill>` 形状填图、缺少 `<mc:Fallback>` 的 `<mc:AlternateContent>` 与 `<v:imagedata o:relid>`；PDF 用 `pdfplumber` 逐页提取并合并切片条带、过滤装饰与重复页眉页脚；BMP / TIFF / X-PNG / PJPEG 自动转 PNG（浏览器与 FOP 2.9 均可渲染）。无法定位对应 Python 解释器时自动回退到原生 `markitdown` CLI。
- **`<fig><image>` 块级渲染与 `<alt>` 建模（`packages/dita-core` + `apps/web/src/editor/visual/`）**：`<fig>` / `<figgroup>` 直接子级的 `<image>` 现在按块模型渲染（不再因缺少 `@placement="break"` 退化为 18px 行内缩略图），并新增 `alt` 元素模型（`dita_alt`，替代已弃用的 `@alt` 属性）。图片块可用 `NodeSelection` 选中，预览区、图片 NodeView 的「编辑」按钮与属性检查器的「编辑图片…」都能打开编辑弹窗修改 `href` / `keyref` / `<alt>`（编辑模式不改 `@placement`，保证最小 Git Diff）；`Enter` / `Backspace` / 文本输入围绕图片节点做了守卫，插入新图片后不再无法选中或误删 `<alt>`。
- **全局 AI 设置入口（`apps/web/src/ai/AiSettingsHost.tsx`）**：`main.tsx` 只挂载一个 AI 设置弹窗实例，`SessionSettingsMenu` 新增常驻「AI 设置」项（未配置时显示黄点），手册中心、术语库、编辑器与导入页共享同一入口；静态演示模式隐藏该入口。

### Changed

- **手册登记排除内部数据目录（`apps/api/src/modules/files/workspace-fs.ts`）**：`ingest` / `draft-assets` / `git-worktrees` / `publish` 按名称与 `createServer()` 解析出的根目录双重保留，自动发现跳过、手动接入以 `manuals.pathReserved` 拒绝；启动时把历史上误登记的行删除或归档（不触碰磁盘数据）；新建手册与导入落盘遇到保留名时使用首个空闲的 `name-2` 同级目录。
- **块转换降级为未建模元素（`packages/dita-core/src/prosemirror/block-convert.ts`）**：转换规则上移到 `@dita/core`，菜单与命令共用同一个 `canConvertBlock()` 可行性判断；目标元素没有专用 ProseMirror 节点时（例如段落转 `<hazardstatement>`，回归前是静默无效）改为包装成带显式 `tagName` 的 `unknown_block` / `unknown_pre_block`，保留原始标签、属性与内容，并在真正拒绝转换时提示 `block.convertFailed`。
- `@dita/core` 的 `extractDataUriImages()` 扩展 `bmp` / `tiff` / `x-png` / `pjpeg` / `avif` 等 MIME 映射，改用括号与转义引号感知的扫描器解析 `![alt](data:image/...)`，`alt` 含 `]`、`title` 含 `\"` 时不再漏提；未识别 `data:image/*` 被清理时会记录明确 warning。
- 导入资产只以 `<stagingDir>/assets/<fileName>` 为单一来源（`ingest_jobs.assets_json` 不再冗余保存 base64）；`materializeMarkdownAssets()` 不再递归扫描自己刚写入的 `assets/` 目录，消除图片 2× 重复落盘。
- Writer Agent 在 Prompt 中标注「本节源文必含图片」，生成后核对 `asset://` 引用是否遗漏并写入告警；MarkItDown 解析器默认开启 `keepDataUris`，前端默认状态与后端对齐，并更新中英文案说明 Word / PDF 图片现已支持提取（扫描版 PDF 的 OCR 仍推荐 Docling）。

### Verification

- `pnpm -r build` / `pnpm -r typecheck` / `pnpm -r test` 全绿：1671 项通过（1 项跳过；`@dita/core` 338 / `@dita/web` 850 / `@dita/api` 381 / `@dita/site` 33 / `@dita/desktop` 69）。
- 新增 `apps/api/test/manual-lifecycle.test.ts`（导出权限、多语言 ZIP、基线隔离、物理删除级联、路径安全、运行任务保护）与 `apps/web/test/phase18-manual-lifecycle.test.tsx`（卡片菜单分层、`PurgeManualDialog` 确认门禁）。
- 新增 `apps/api/test/ingest-markitdown-media.test.ts`（783 行：4 类 DOCX 复杂结构、BMP/TIFF 转换、Figure/PDF 图文提取、资产去重、CLI 降级）与 `packages/dita-core/test/fig-image.test.ts`、`apps/web/test/fig-image-editing.test.ts`（块级渲染、`<alt>` 往返、选中与属性编辑）。
- 图片与导出相关的真实文档回归：含图 `.docx` / `.pdf` 导入后图片数量与源文件一致，`<fig><image><alt>` 经「XML → ProseMirror → XML」往返保持字节级一致。

## [1.12.0] — 2026-11-29

**Windows 安装向导的组件安装器补齐 Git 最新版与 MarkItDown**。Git for Windows 不再钉死旧版本，安装时解析 GitHub `releases/latest` 的最新 64 位安装包；新增 **MarkItDown** 组件，用 `uv` 引导安装 `markitdown[all]` 与自带 Python 3.12，用户无需预装 Python / pipx 即可解锁 Word / PPT / PDF / Excel 文档导入。

### Added

- **MarkItDown 组件（`apps/desktop/src/bootstrap/`）**：新增 `uv-tool` 安装类型——下载 `astral-sh/uv` 的 Windows 二进制 → 解压到 `<toolsDir>/uv` → 执行 `uv tool install --python 3.12 --force 'markitdown[all]'`，并把 `UV_TOOL_DIR` / `UV_TOOL_BIN_DIR` / `UV_PYTHON_INSTALL_DIR` / `UV_CACHE_DIR` 全部重定向到 `<toolsDir>` 下（卸载只需删一个目录，也不污染用户 profile）；生成 `markitdown.exe` 于 `<toolsDir>/bin`，安装后校验 shim 是否存在，缺失即报错。
- **安装向导第 5 个复选框**：`MarkItDown（uv + Python 3.12，约 15 MB 引导 + 约 250 MB 依赖）— Word / PPT / PDF 导入`，已安装时默认不勾选；`installer-options.ini` 的 `components` 增加 `markitdown`。
- **插件页一键安装**：`安装缺失组件` 现在同时覆盖 MarkItDown（仍仅 Windows），装完自动重新探测，`MarkItDown CLI` 卡片立即变为可用。
- **Git 最新版解析（`apps/desktop/src/bootstrap/latest.ts`）**：安装时请求 `api.github.com/repos/git-for-windows/git/releases/latest`，按 `^Git-<version>-64-bit\.exe$` 选取最新 64 位安装包，并在进度里显示解析到的 tag；GitHub 限流（403/429）、离线或资产改名时静默回退到内置固定版本，绝不因此让安装失败。

### Changed

- `CommandRunner` 支持传入单次命令的环境变量（`UV_*` 需要），`createCommandRunner` 合并到子进程 env。
- `BootstrapComponentLocations` 增加 `homeDir`，新增 `toolShimPath()`；`isBootstrapComponentInstalled()` 支持平台参数与新组件。
- `applyRuntimeOptions()` 统一用 `ensureOnProcessPath()` 前置 PATH，新增 `<toolsDir>/bin`（uv 生成的 `markitdown.exe` 所在目录），因此 `markitdown --version` 探测与导入解析器无需重启即可生效。
- `apps/web/src/services/desktop-bridge.ts` 的 `BootstrapComponentId` 与 `DesktopBootstrapBanner` 标签表、中英文案同步新增 `markitdown`；插件指引补充「安装向导会自动完成 MarkItDown」。

### Verification

- `pnpm -r build` / `pnpm -r typecheck` / `pnpm -r test` 全绿：1571 项通过（1 项跳过；`@dita/core` 321 / `@dita/web` 793 / `@dita/api` 355 / `@dita/site` 33 / `@dita/desktop` 69）。
- `apps/desktop/test/bootstrap.test.ts` 新增 4 项：最新 release 资产选取、限流/离线/改名回退、下载 URL 确实来自 release、`uv tool install` 参数与 `UV_*` 目录、shim 校验、`markitdown` 已安装探测。
- `installer.nsh` 增加第 5 个复选框后，用 `makensis -WX`（警告即错误，English + 简体中文）重新验证安装器与卸载器两趟编译均无新增警告。
- 下载地址已实测：`git-for-windows/git` 最新 `v2.56.1.windows.1` → `Git-2.56.1-64-bit.exe`（66.9 MB）、`astral-sh/uv` 最新 `0.13.10` → `uv-x86_64-pc-windows-msvc.zip`（15.6 MB）。

## [1.11.0] — 2026-11-29

**Windows 安装向导可以选择数据目录并预装运行时组件**。NSIS 安装程序在「选择安装位置」之后新增一页：挑选数据文件夹，并勾选 **JRE 21 / DITA-OT 4.2.1 / Noto Sans CJK SC 字体 / Git for Windows**；首次启动时由应用自动下载、解压、安装，顶部显示进度与字节数，失败可重试，已安装的组件自动跳过。PDF CJK 插件与全部 HTML5 / PDF 主题仍然随程序内置。

### Added

- **安装向导选项页（`apps/desktop/build/installer.nsh`）**：通过 `customInit` / `customPageAfterChangeDir` / `customInstall` 钩子插入一页，数据目录默认 `%APPDATA%\DITAEditor` 并可用系统目录选择器修改；选择只写入 `%APPDATA%\<product>\installer-options.ini`，安装器内不下载任何东西。保持默认目录时**不写** `dataDir`，因此升级不会重置用户已有的自定义数据目录；已存在的组件默认不勾选，避免重复下载约 270 MB。
- **首次启动组件安装引擎（`apps/desktop/src/bootstrap/`）**：`components.ts` 固定 URL/体积/解压策略与安装位置，`installer-options.ts` 负责 INI 解析与一次性消费，`download.ts` 做带节流的流式下载（失败清理半成品），`system.ts` 用 `Expand-Archive` 解压、提升归档单层根目录、把 CJK 字体复制到当前用户字体目录并写 `HKCU\...\Fonts` 注册表、静默安装 Git，`bootstrap-service.ts` 按组件顺序编排且**单个组件失败不阻断其余组件**。
- **进度与入口**：新增 `DesktopBootstrapBanner`，在 Hub、编辑器与翻译路由显示下载进度、当前组件、字节数与失败原因，提供「重试」「查看插件状态」「隐藏」；「插件与运行时」新增 **一键安装缺失组件**（仅 Windows，自动跳过已安装项），组件装完后自动重新探测环境，顶部「工具缺失」横幅随之消失。
- **下载走 Electron `net.fetch`**：尊重系统代理与证书库，企业网络下比 Node 全局 `fetch` 更可靠。

### Changed

- `resolveDesktopPaths()` 新增 `toolsDir`（Windows 为 `%LOCALAPPDATA%\DITAEditor\tools`，其他平台为 `<dataDir>/tools`）与 `installerOptionsPath`；`applyRuntimeOptions()` 在未配置 `ditaHome` 时回退到下载的 DITA-OT，并把下载的 JRE 前置到 `PATH` 且设置 `JAVA_HOME`（用户显式配置优先），装完立即 `resetDitaRuntimeCache()`，无需重启即可发布。
- `preload.ts` / `apps/web/src/services/desktop-bridge.ts` / `desktop-store.ts` 扩展 `DesktopBootstrapState` 桥接契约（`getBootstrapState` / `runBootstrap` / `onBootstrapStateChanged`），旧版主进程缺方法时界面自动降级。
- 安装器指定的数据目录在首次启动时会做可写性预检，位于已移除盘符或只读共享时回退默认目录并记录警告，不会让启动变成硬失败。
- `apps/desktop/scripts/stage.mjs` 打包前校验 `build/installer.nsh` 存在：electron-builder 的 `getResource()` 对缺失的 include 会静默跳过整页，必须显式失败。

### Verification

- `pnpm -r build` / `pnpm -r typecheck` / `pnpm -r test` 全绿：1567 项通过（1 项跳过；`@dita/core` 321 / `@dita/web` 793 / `@dita/api` 355 / `@dita/site` 33 / `@dita/desktop` 65）。
- 新增 `apps/desktop/test/bootstrap.test.ts`（13 项：INI 契约、已安装探测、归档根目录提升、字体复制、失败隔离、跳过已装、端到端编排）与 `apps/web/test/desktop-settings-ui.test.tsx` 的进度条 / 重试 / Windows-only 一键安装用例。
- `apps/desktop/build/installer.nsh` 已用 `makensis 3.13` + MUI2 / LogicLib / nsDialogs（English + 简体中文语言表）实际编译验证；4 个下载地址实测返回 `200`（Temurin 49 MB、DITA-OT 55 MB、Noto SC 95 MB、Git 69 MB）。
- 真实安装向导交互仍需在 Windows 上执行 `pnpm --filter @dita/desktop dist:win` 验收（本仓库只在 Windows runner 上构建 NSIS）。

## [1.10.0] — 2026-11-29

**Release 版本号统一展示 + 桌面端更新提醒**。Web 工作台、官网、`GET /health` 与 Electron 桌面端现在都显示同一个由 Release Tag 注入的版本号，`pnpm release:bump` / `pnpm release:check` 让 6 个 `package.json` 与 `DITA_CORE_VERSION` 永不漂移；桌面端新增基于 GitHub Releases 的非侵入式更新检查（无需签名的 `electron-updater`，兼容未签名安装包），可一键匹配当前平台的 `.dmg` / `.exe` 安装包下载，并支持「跳过此版本」与自动检查开关。详见 [release-version-and-desktop-update.md](docs/plans/release-version-and-desktop-update.md)。

### Added

- **单一版本号真相源**：新增零依赖 `scripts/bump-version.mjs`，`pnpm release:bump <version>` 原子同步 `package.json` / `packages/dita-core/package.json` / `apps/api/package.json` / `apps/web/package.json` / `apps/site/package.json` / `apps/desktop/package.json` 与 `packages/dita-core/src/index.ts` 中的 `DITA_CORE_VERSION`，`pnpm release:check` 逐项校验 7 个目标一致；`DITA_CORE_VERSION` 同步为 `1.10.0`。
- **API 暴露版本**：`@dita/api` 的 `GET /health` 新增 `version` 字段，供容器探针与前端展示消费。
- **构建期版本注入**：`Dockerfile`、`release-desktop.yml`、`deploy-site.yml`、`deploy-cloudrun.yml` 把 Release 版本注入构建（`RELEASE_VERSION` / `VITE_APP_VERSION` / `DESKTOP_VERSION` / `APP_VERSION`），覆盖本地默认值。`release-desktop.yml` 仍由 `release: published` 触发；`deploy-cloudrun.yml` 与 `deploy-site.yml` 只监听 `push: main` 与 `workflow_dispatch`：前者的 Workload Identity Federation 条件固定为 `assertion.ref == 'refs/heads/main'`（tag 事件无法换取凭据），后者的 `github-pages` environment 只允许 `main` 分支部署。两者都在未拿到 Release Tag 时回退到 `package.json` 版本，而 `release:bump` 已在同一次推送里更新它。
- **官网动态版本**：`@dita/site` 移除硬编码版本，改由构建期注入，并在 `Header`、`Footer`、`DesktopDownload` 与 JSON-LD 中展示 Release 徽标。
- **桌面端更新检查（`apps/desktop/src/updater.ts`）**：查询 GitHub Releases 最新稳定版并做 semver 比较，按当前 OS / Arch 匹配 `.dmg` / `.zip` / `.exe` 资产，GitHub API 403/429 时降级到 `releases/latest` 重定向解析，离线静默失败；新增持久化的「跳过此版本」与「启动自动检查」设置、原生菜单「Check for Updates…」以及对应 IPC 通道。
- **Web 端版本与更新界面**：`HubHeader`、`LeftSidebar`、`WorkbenchHeader`、`SessionSettingsMenu`、`HelpCenterDialog` 展示版本药丸；新增 `DesktopUpdateBanner` 与 `DesktopSettingsDialog` 的「版本与更新」标签页（检查更新 / 下载更新 / 查看更新日志 / 跳过此版本 / 自动检查开关），中英文案齐备。

### Changed

- 桌面端 `settings.ts` 增加更新相关字段与旧设置迁移，`preload.ts` 扩展桥接契约（`DesktopUpdateState` / `DesktopSettingsTab`），与 `apps/web/src/services/desktop-bridge.ts`、`apps/web/src/store/desktop-store.ts` 严格对齐。

### Verification

- `pnpm -r build` / `pnpm -r typecheck` 通过。
- 新增 `apps/api/test/health-version.test.ts`、`apps/site/test/version.test.ts`、`apps/web/test/version-and-updates.test.tsx`、`apps/desktop/test/updater.test.ts` 等用例，覆盖 semver 比较、资产匹配、API 降级、版本药丸与设置迁移。

## [1.9.0] — 2026-11-29

Phase 17 把 **Map 文件纳入显式签出 / 签入闭环**，并修复翻译中心对 **Map 结构变更的漏检、水印污染与僵尸提案回弹**。左侧 Map 树、Root Map 切换器、子 Map 右键菜单、文件树与 Map 概览文档栏现在都能直接检出与签入；`@dita/core` 新增 `computeMapStructuralSignature()`，让新增 `<topicref>`、重排、改 `href` / `keydef` / 条件属性等纯结构编辑不再被误判为「仅元数据变更」，并可用 0 个 AI token 生成含新结构的译文骨架。翻译流水线同时改为并发执行，并在单个 JVM 中完成整批 DITA-OT 严格校验。全仓测试 1455 项通过（1 项跳过；`@dita/core` 321 / `@dita/web` 739 / `@dita/api` 345 / `@dita/site` 30 / `@dita/desktop` 20）。

### Added

- **Phase 17：Map 文件显式签出 / 签入闭环**（详见 [phase17-map-checkout-and-translation-sync.md](docs/plans/phase17-map-checkout-and-translation-sync.md)）：
  - `MapTreePanel` 顶栏新增当前根 Map 的紧凑锁状态条（检出 / 签入 / 取消检出 / 释放锁 / Admin 强制解锁），并透传 `locks` / `currentUser` / `dirtyPaths` 给 `RootMapSwitcher`（每个 Map 显示己方绿锁 / 他人红锁与脏状态圆点）与 `MapNodeContextMenu`（`mapref` 子 Map 的锁操作分区）。
  - `FileExplorerPanel` 在 `.ditamap` / `.dita` 条目旁显示轻量锁徽标与 `describeLock()` tooltip；`MapOverviewPane` 在概览模式复用顶部文档栏的 `LockStatusBar` + `SaveControls`，未检出时标题输入框只读并引导检出。
  - `App.tsx` 的 `activeLockDirty` 同时纳入磁盘 `dirtyPathSet` 与内存脏缓冲 `dirtyPaths`，`showDocumentBar` 改由 `!showTopicVisual` 判定，并抽出 `handleCheckoutPath` / `handleReleasePath` / `handleCancelCheckoutPath` / `handleForceUnlockPath` / `handleOpenCheckinForPath` 供三处入口复用。
- **Map 结构指纹与 0-token 骨架同步（`@dita/core`）**：`computeMapStructuralSignature()` 递归记录结构元素拓扑与 `href` / `keys` / `keyref` / `format` / `scope` / `toc` / `chunk` 与条件属性等白名单属性，跳过 `topicmeta` / `bookmeta`、注释、PI、排版空白与 `rev` / `id` / `xml:lang` 等编辑元数据；`computeTranslatableDocumentFingerprint()` 将其并入 Map 文档指纹，纯结构变更据此标记为 `outdated` 并可经 `planIncrementalTranslation()` 复用全部未变文本段（0 AI token）后由新 `S1` 骨架生成 `T1`。
- **翻译流水线并发原语**：`@dita/api/src/modules/translation/concurrency.ts` 新增零依赖、可中断的 `AsyncSemaphore` 与 `mapWithConcurrency`；翻译队列 worker 默认并发 4（上限 12），文件内按 8k 字符分批，独立 AI 审校按 12k 字符分批，共享同一个 LLM 并发信号量。
- **单 JVM 批量 DITA-OT 校验**：`TranslationDitaOtValidator` 改为硬链接优先的分级暂存（`DraftService.cloneTree` 先 unlink 再 link），用合成 wrapper map 在一次 DITA-OT 调用中校验整批文件（默认 `--format=dita`），支持并行修复、定向确认、`.bookmap`，并跳过 `.ditaval`。
- **重命名迁移与扫描水位分列**：新增 `POST /api/translation/links/:linkId/resolve-renamed`，经个人草稿层把已翻译的 XML / 二进制文件从 `renamedFromPath` 迁到新路径（纯重命名、仅元数据重命名与内容已改三种情形分别处理，纯重命名原子签入）；`translation_links.last_scanned_source_commit`（幂等 SQLite 迁移）取代按文件 `last_source_commit` 的众数推断，避免已解决的重命名回弹。
- **`POST /api/git/commit` 下游重扫**：Git 面板直接提交后同样触发 `onCheckin` 回调，与 `POST /api/locks/checkin` 行为一致。

### Changed

- **新建目标语言不再复制未翻译的源根 Map**：根 Map 从「未翻译」状态进入翻译、审校与签入链路，避免目标语言一开始就带一份源语言结构。
- **配置与结构 scope**：重命名为「配置与结构 / Config & structure」并带待处理徽标，批量「同步并签入」把 `.ditaval` 行路由到 `syncPassthrough`；`draftOwner.op` 暴露后暂存的删除 / 重命名不再从该 scope 消失。
- **翻译队列错误展示**：`TranslationQueueTab` 区分致命失败与非致命警告，详情区可折叠可滚动，并补齐中英文案。
- **签入水印严格对齐**：`onTargetCheckinCommitted()` 按 `item.sourceCommit` 对应的源 blob 写入 `lastSourceBlobHash`（不再用 `HEAD` blob），同一路径多条 `approved_draft` 按 `updatedAt` 取最新，`lastSourceCommit` / `lastSourceTranslatableHash` 始终停留在被签入的源提交。

### Fixed

- **Map 结构编辑不再被吞掉**：新增不带 `navtitle` 的 `<topicref>`、增删 / 重排 / 嵌套结构节点、修改 `href` / `keydef` / `reltable` / 条件属性都会改变指纹并落入待翻译列表，而不是被标成 `outdated_metadata_only` 后「标记已同步」。
- **水印不再被 `HEAD` 污染**：上游在译文生成后提交新变更时，签入旧提案会把状态立即置为 `outdated`（或仅元数据变更时的 `outdated_metadata_only`），不会永久假 `synced`。
- **僵尸提案不再回弹**：`enqueueJob()` 在同一事务内作废同文件旧的 `ready_for_review` / `in_review` 项，签入后清理残留项；`scanLink()` 仅自动作废**未经人工编辑**且源已变更的 `ready_for_review`，保留 `in_review` 与 `approved_draft`。
- **存量数据库平滑升级**：源 blob 未变且判定为 `synced` 时顺带刷新 `lastSourceTranslatableHash`，旧格式指纹不会误报 `outdated`。
- **`parseSnippet()` 保留唯一行内子元素**：`<dt>` / `<stentry>` 中仅含 `<codeph>` 等行内子元素时逐字保留，不再剥离或产生多余警告。
- **`.ditaval` 透传过滤器随目标手册初始化**，`markSynced()` 在目标 `HEAD` 缺文件时返回 `400 translation.markSyncedTargetMissing`，未翻译的 `.ditaval` 行不再携带 `mark_synced`。
- **内置示例项目彻底只读**：`samples/demo-dita-project` 首次启动拷贝到 `<DITA_IMPORTS_DIR>/demo-dita-project` 后作为可编辑内置手册，旧版本指向模板的手册行改指副本（保留手册 ID / 锁 / 草稿 / 指派），编辑不再污染仓库 `git status`。
- **数据目录被删 / 恢复后不再静默发散**：`openDatabase()` 记录文件身份，15 秒看门狗发现 inode/dev 变化即输出醒目错误提示重启 API，避免继续使用已 unlink 的旧数据库显示幽灵锁与草稿。

## [1.8.0] — 2026-11-28

Phase 16 交付**成对翻译与双语审校**：目标语言不再是一张译文表，而是一本拥有独立仓库、分支、锁、草稿层与发布主题的真实手册。新增语言血缘、按 Git 差异的增量扫描、`S0 × S1 × T0` 段落级复用、AI 翻译队列、四视图双语审校、实时术语 / QA、全局与手册术语库，以及审校稿到目标草稿层的签入闭环。官网同步升级为「十个能力」，新增成对翻译文档与真实界面截图。全仓测试 1351 项通过（1 项跳过；`@dita/core` 309 / `@dita/web` 696 / `@dita/api` 296 / `@dita/site` 30 / `@dita/desktop` 20）。

### Added

- **Phase 16：成对翻译与双语审校**（详见 [phase16-translation.md](docs/plans/phase16-translation.md)、[phase16-translation-center-ux.md](docs/plans/phase16-translation-center-ux.md)、[phase16-bilingual-review-ux.md](docs/plans/phase16-bilingual-review-ux.md)、[ADR 0005](docs/adr/0005-paired-manuals-translation-model.md)）：
  - **语言家族与配对**：`translation_links` 记录源 / 目标手册、分支与语言，`translation_file_states` 记录文件水位；支持任意深度血缘（如 `zh-CN → ar-SA → uk-UA → en-US`）与按需派生目标手册骨架，也可绑定已有手册。配对只建立映射，不复制 DITA 内容；解除配对不删除任何译文。
  - **增量扫描与复用**：以 `git diff -M` 识别新增、修改、重命名与删除，跳过仅元数据变更；对每个文件按 `S0 × S1 × T0` 做段落级三方对齐，未变段落直接复用，`codeblock` / `pre` / `conref` / `translate="no"` 等受保护内容逐字保留。结构匹配率低于 50% 时自动退化为整文件翻译并以旧译文作参考（`full_with_reference`）。
  - **翻译队列**：`translation_jobs` / `translation_items` 两级队列 + 进程内 worker + SSE 进度；支持按文件、按批次与整本翻译，复用统计（复用 / 新译 / 受保护段落）与失败重试；可在设置中控制并发、复用策略与目标地区风格。
  - **双语审校**：左右对照、双语交错、沉浸对照与 XML 差异四种视图；段落可直接富文本编辑或切到 XML，缺失行内标签一键补齐，`id` / `href` / `keyref` / `conref` 等属性保持与源文一致；实时显示术语一致性、禁用译法、DNT、占位符与良构性问题，并支持逐段 AI 优化与独立 AI 审校。
  - **术语库**：全局与手册两级术语表，支持同义词、大小写敏感、DNT / 禁用译法、多目标语言，以及 CSV / JSON / TBX-Basic 导入导出（先 dry-run 再落库）；翻译与审校阶段共享同一匹配器。
  - **审核、签入与发布**：审校通过的译文先写入目标手册的个人草稿叠加层（仅本人可见），可在目标编辑器中预览；勾选后批量签入，才推进目标分支 `HEAD`。翻译读取源 / 目标基线，不消费他人草稿，应用时仍校验目标文件锁；每种语言可按自己的节奏独立发布 HTML5 / PDF。
- **翻译中心 UI 与工作流**：`apps/web/src/translation/` 新增翻译中心（文件 / 队列 / 手册术语库 / 设置）、语言血缘侧栏、场景提示条、流水线状态条与双语审校页；状态覆盖待处理、翻译中、待审校、草稿就绪、已签入与已同步，并提供源文件更新检查、资产同步与结构化配置（Map / keydef）的人工复核提示。
- **文档与官网**：新增 `docs/design/` 翻译设计与 Phase 16 规划文档、ADR 0005；官网新增 `/docs/translation`、`/en/docs/translation`，能力展台扩充为十项并加入成对翻译与双语审校真实截图；README / CHANGELOG / 版本号同步至 1.8.0。

### Changed

- **手册工作台接入语言维度**：手册卡片与根地图切换器显示源语言，可从翻译中心直接进入目标手册编辑；工作台保留原有「一本手册 = 一个仓库」与「干净基线 + 个人草稿」模型，不引入 CRDT 或共享工作目录。
- **AI 与严格校验复用既有契约**：翻译沿用 `@dita/api` 的 LangChain 工厂、SSE 与掩码配置；DITA-OT 校验在临时目录中以 `strict` 模式执行，不污染共享工作区。

### Fixed

- **重命名与删除不产生孤儿译文**：源文件重命名会按 `git diff -M` 跟随并保留目标文件对应关系，源文件删除会把目标项标记为 `source_deleted` 而不是静默清除。
- **仅元数据变更不再触发全文重译**：`navtitle`、Map `title` 等属性变化单独归类，避免无意义的整篇 AI 调用。
- **内置示例项目不再就地编辑 `samples/`**：`samples/demo-dita-project` 恢复为只读模板，首次启动（未设置 `DITA_WORKSPACE_DIR`）时拷贝到 `<DITA_IMPORTS_DIR>/demo-dita-project` 作为可编辑的内置手册，同时把旧版本遗留、指向 `samples/` 的 builtin 手册行改指到该副本（保留手册 ID、锁、草稿与任务指派），仓库工作区不再因编辑示例而被污染。
- **数据目录被删/恢复后不再静默发散**：进程运行中删除（或覆盖恢复）`.dita-workspaces` 时，SQLite 会继续使用已被 unlink 的旧 inode，导致界面仍显示早已不存在的检出锁与草稿。新增 15 秒一次的数据库文件身份校验（inode/dev 比对），一旦发现文件被删除或替换就输出醒目错误提示要求重启 API，避免把“幽灵锁”误当成真实冲突。

## [1.7.0] — 2026-11-28

工作台信息架构二次收敛：新增**应用内帮助中心**与**文档站双语写作指南 / DITA 1.3 速查**，把 Root Map 标题行升级为**根地图切换器 + 手册默认根地图**，将标签档位、大纲入口与任务内容模型收进**底栏与单行 chrome**，并把内置演示工作区整体替换为**《DITAEditor 产品手册》**。全仓测试 1061 项全绿（`@dita/core` 259 / `@dita/web` 519 / `@dita/api` 233 / `@dita/site` 30 / `@dita/desktop` 20）。

### Added

- **应用内帮助中心**（详见 [help-center.md](docs/design/help-center.md)）：
  - 七个面向作者的章节：六步快速开始（其中四步配中英截图，可点击放大、`Esc` 先关放大再关弹窗）、改写为作者语言的「编辑与可视化模式」（不出现 ProseMirror / `rawAttrs` / `DITA_SEQUENCE_MODEL` 这类实现词汇）、由 `@dita/core` 实时推导的 DITA 1.3 速查（顺序槽位、必需子元素、标签释义、属性规格，并为每种主题类型补一句「何时使用」）、校验、协作、快捷键与外部资源。
  - 入口为顶栏帮助按钮、`?` 快捷键与 Hub 入口；状态放在独立 zustand store，顶栏无需 Provider 即可打开。
  - 外部链接集中在 `apps/web/src/lib/help-links.ts`，默认指向 GitHub Pages 文档与仓库；`VITE_STATIC_DEMO` 离线构建下隐藏并给出说明，避免离线演示与 Electron 断网时出现死链。
- **文档站双语写作指南与 DITA 1.3 速查**：新增 `/docs/authoring-guide` 与 `/docs/dita-spec`（中英各一份）——检出主题、三种编辑模式、结构引导、表格与 conref、条件过滤、交叉引用与 Key、三层校验、检入与合并、HTML5/PDF 发布、协作规则、快捷键与 FAQ；四类主题的有序内容模型、常用块级/行内元素、属性表、命名规则、Map/topicref/keydef 优先级、DITAVAL、conref 与特化、八个高频错误。两个 slug 已注册进 `DOC_SLUGS`、文档索引、侧边栏分组、页脚 Learn 列与 `docsUi.titles`。
- **Root Map 切换器与手册默认根地图**：
  - Map 面板标题行升级为下拉菜单 `RootMapSwitcher`（`apps/web/src/map-tree/RootMapSwitcher.tsx`）：①列出工作区全部 `.ditamap` 并切换目标根 Map（复用 `selectRootMap` 重载缓冲/语义/诊断）；②保留原有「查看根元素属性」动作；③新增「设为手册默认 Root Map」。
  - `updateManual` 持久化 `defaultRootMap`（仅非 viewer 且真实 API 会话可用），默认 Map 以琥珀色图钉标记；`initWorkspace({ rootMapPath })` 优先使用手册默认 Map，其次才是「顶层第一个 Map」的路径启发式，因此写在 `maps/` 下的手册会按团队选择重开。
- **底栏控制簇与标签档位下拉**：主题类型规范胶囊 + 任务正文内容模型下拉（`自动 / 严格 / 通用`，仅 `<task>` 主题，由 `BreadcrumbBar` 的 `topicModelSlot` 渲染）+ 写作指南胶囊集中到底栏，可视化子头部、源码工具条与拆分视图不再重复渲染；标签档位改为图标与原生 `<select>` 合并在同一枚边框内的下拉胶囊（`TagModeSwitch` + `primitives.css` 的 `.dita-tag-mode`），三档一次可见、一击可达。
- **大纲由底栏面包屑唤起**：移除常驻大纲开关与画布左缘书签把手；点击底栏任一层级（`topic › title › p`）即选中该元素并把大纲打开定位到它，新增 `collectOutlineAncestorIds()`（`outline-model.ts`）先展开被折叠的祖先，否则 `scrollIntoView` 触达不到不在 DOM 中的行；`Ctrl/Cmd+Shift+O` 快捷键保留。

### Changed

- **工作台信息架构与单行 chrome**（详见 [workbench-ux-architecture.md](docs/design/workbench-ux-architecture.md)）：
  - 顶栏：`发布` 提升为顶栏 CTA，新增设置齿轮菜单（承载 `LocaleSwitcher`），`诊断` 作为唯一入口，帮助固定在最右；左栏折叠按钮仅在折叠时显示，与检查器对称。
  - 可视化编辑器：`EditorToolbar` 移入 `VisualEditor` 内的非换行单行轨道（`singleLine` + 外层 `overflow-x-auto`），标签显示条与主题操作共用同一行边框与内边距——只读主题不再留一条空工具条，窄窗格改为横向滚动而不是折成两三行；标签属性间距改为 `gap: 4px`，非焦点容器标签降低视觉权重，`titlealts` / `navtitle` 轻量化；`tagDisplayMode` 按权限自适应（只读默认 `none` / 编辑默认 `tags`）并按模式分别持久化到 `localStorage`。
  - 左栏：`LeftSidebar` 页签移到底部栏并加顶部激活指示；`MapTreePanel` 顺序改为 Root Map 标题 → 二级 Tab → 树操作 → 合并的搜索/DITAVAL 渐进展开，删除底部常驻提示行；`新建挂载` 与 `挂载已有` 合并为单个 `挂载` 下拉（`MountMenu`，含外部点击与 `Esc` 关闭），目录树新增拖拽重排、跨子 Map 移动、双击打开主题与手势提示。
  - 文档栏与状态：内联 `LockStatusBar` 收敛为单枚状态图标 + 动作下拉，`TopicGuideChip` 合并为可点击胶囊，只读且干净时隐藏禁用的 `保存`，移除重复的身份角色标签与 `BreadcrumbBar` 的诊断/静态文字，去掉 AI 面板冗余关闭按钮并新增空态快捷提示词，只读画布键入时给出检入引导。
- **内置演示手册改为真实产品手册**：`samples/demo-dita-project` 原带虚构内容（`v2.4`、Java 常驻校验 Worker、PostgreSQL/Redis、`SLA` 条款）与乱码残留，现整体替换为《DITAEditor 产品手册》——16 篇主题按「概念 / 功能 / 参考」三层重写（DITA 1.3 主题化模型、单一信息源与复用、手册与草稿叠加层、工作台三模式、写作闭环、AI 与导入；Map 编排、服务端启动、中文 PDF 字体；元素速查、CALS 表格、REST API、镜像与环境变量、发布主题、特化元素透传）。
  - 保留原有演示骨架：`product-manual.ditamap` / `maps/admin-book.ditamap` / `maps/*.ditamap`、`keyscope`、`mapref`、`reltable`、`conkeyref` 复用仓库与两个 DITAVAL，键值改为真实值（`prod_name`=`DITAEditor`、`api_version`=`1.6.0`、`deployment_mode`=`Web 工作台 · 桌面端 · 自托管 Docker`），因此 Keyspace、条件化与跨文档复用仍可直接演示。第二本书 `admin-book.ditamap` 移入 `maps/`，让根级只剩 `product-manual.ditamap` 一本根地图，工作台按路径顺序挑选时默认打开产品手册而不是私有化运维手册（`.dita` / `.ditamap` 内部的 `href` 已改为 `../` 相对路径）。
  - 删除两个未被地图引用的占位主题（`concepts/concept-lvqi.dita`、`concepts/reference-s7bb.dita`）与 Bookmap 残留文件，重绘 `images/architecture.svg`、`images/workflow.svg`，并新增 `samples/demo-dita-project/README.md` 说明目录结构与演示能力。
  - 同步更新 `apps/api/test/semantics-api.test.ts`、`apps/api/test/phase6-ai-api.test.ts`、`apps/api/test/phase13-overlay-versioning.test.ts` 中依赖样例键值、标题、根地图路径与 AI 目标路径的断言。

### Fixed

- **只读主题不再暴露写作入口**：装饰插件状态携带 `readOnly`，只读时完全不注入块间 `+` 按钮与 gap 高亮，避免暗示后端会拒绝的编辑；可视化画布在只读态敲击可打印字符或退格/删除键时高亮 `ReadOnlyBanner` 的 `检出` 按钮。
- **AI 检查器默认打开且浮动入口与布局一致**：检查器默认落在 AI 页签，浮动启动器改为由渲染布局推导（`showRightInspector && target !== 'map-node' && tab === 'ai'`），不再依赖可能与实际挂载不一致的 AI store `panelOpen`。
- **底栏面包屑跳转到折叠分支不再静默失效**：见上文 `collectOutlineAncestorIds()`。

## [1.6.0] — 2026-11-27

Phase 14 交付与多项工作台增强：新增**文档智能导入与多角色 AI Agent 撰写校验闭环**（Docling + MarkItDown 双解析器、工具化 DITA-OT Repair Agent 与 5 步向导），补齐**内容复用全链路入口**（Warehouse 复用仓库、新建/提取复用段落与全场景插入），上线**双语 DITA 属性知识库与分组属性检查器**，增强**桌面端自定义存储目录与运行环境插件引导**，彻底修复**服务端 Noto CJK PDF 字体嵌入与 Docker `fontconfig`**，精简移除 Bookmap 仅保留标准 DITA Map，并完成 `docs/` 目录分层重组。全仓测试 925 项全绿（`@dita/core` 259 / `@dita/web` 399 / `@dita/api` 217 / `@dita/site` 30 / `@dita/desktop` 20）。

### Added

- **Phase 14：文档智能导入与 AI Agent 撰写校验闭环**（详见 [phase14-docling-agent.md](docs/plans/phase14-docling-agent.md)）：
  - 支持将 PDF、Word（`.docx`）、PowerPoint（`.pptx`）、Excel（`.xlsx`/`.xls`）、HTML、EPUB、CSV、Outlook（`.msg`）及 Markdown/纯文本解析为结构化 Markdown 与提取图片资产，内置 Docling（`docling-serve` sidecar / CLI）与 Microsoft MarkItDown 双解析路由与 `.md`/`.txt` 直通。
  - 基于 LangChain.js 实现 Planner → Writer → 有界工具化 DITA-OT Repair Agent + 确定性 `strict` 终检门禁闭环，支持「新建干净基线手册」与「向现有手册写入 Phase 13 个人草稿叠加层」双目标及 5 步 SSE 实时进度向导，配套根级 `docker-compose.yml`（`ditaeditor` + `docling-serve`）。
- **内容复用全链路入口（Warehouse 仓库 / 新建与提取复用段落 / 全场景插入）**（详见 [content-reuse-workflow.md](docs/design/content-reuse-workflow.md)）：
  - `@dita/core` 新增 `createWarehouseTopicTemplate()`、`packages/dita-core/src/semantics/warehouse.ts`（`generateSemanticElementId`、`collectTopicElementIds`、`appendReusableFragmentToTopicXml`，支持 Strict Task `<context>`/`<example>` 槽位与行内元素 `<p>` 自动包裹、Prolog/属性顺序无损保留）以及 `serializePmBlockToXml()`。
  - `@dita/web` Store 新增 `createWarehouseTopic` 与 `addReusableFragmentToTopic`，支持一键新建 `processing-role="resource-only"` Warehouse Topic 与 Root Map `<keydef>`，并严格遵守 Phase 13 Check-out 锁与 Draft Overlay 乐观锁保存。
  - 新增 `CreateReusableSnippetDialog`（`create` 模式默认 `<p>` 并支持内联新建仓库 + 立即插入；`extract` 模式支持提取已有块并单事务替换为保留条件属性的 `conkeyref`/`conref` 骨架或保留副本）。
  - 补齐消费与生产入口：`ConrefReusePanel` 顶部与空状态新增 `+ 新建复用片段` 引导；`/` 斜杠菜单与块间 `+` 插入菜单（`InsertElementMenu`）支持检索并直达「复用」面板；`BlockHandle` 与 `AttributesPanel` 新增「设为可复用（生成 ID）」与「提取为复用段落…」；`EditorToolbar`「复用」文字自 `lg` 断点起显式展示。
- **双语 DITA 属性知识库与分组属性检查器**：
  - `@dita/core` 新增同构中英双语属性知识库 `packages/dita-core/src/model/dita-attr-docs.ts`，提供分组用途说明、适用场景、XML 示例与枚举值人类可读标签，由 Topic 属性检查器、Map 节点检查器与 CodeMirror 6 XML 属性补全共享。
  - `@dita/web` 重构 `AttributesPanel` 与 `MapNodeInspector`（新增 `apps/web/src/components/attributes/` 分组渲染、即时筛选条与原始属性折叠区），并补充 `attributes-panel.test.tsx` 单测。
- **桌面端自定义存储位置与插件/运行环境引导**：
  - `@dita/desktop` 新增「桌面设置 → 存储位置」与「插件与运行环境」：支持切换自定义存储文件夹（迁移现有数据 / 复用已有数据 / 新建空白工作区 / 恢复默认）与原生目录选择器，自动探测 Git、Java、DITA-OT 4.x、Noto CJK 字体与 MarkItDown/Docling 并提供 macOS / Windows 一键复制安装命令与路径选择器；新增 `ensure-electron.mjs` 自愈脚本防止 `electron` postinstall 半解压失败。
- **工程文档分层治理**：
  - 新增文档总索引 [docs/README.md](docs/README.md)，按 `docs/design/`（活文档与跨包契约）、`docs/deploy/`（部署指南）与 `docs/plans/`（历史阶段规划归档）重组文档；将 [docs/design/versioning-model.md](docs/design/versioning-model.md) 重写为 Phase 13 现行版本管理模型并修复全仓历史死链与状态头。

### Fixed

- **修复服务器端 PDF 发布失败（Noto CJK `ttc` 无法嵌入）**：Adobe FOP 2.9 只对以 `OTTO` 开头的文件才选用 CFF 解析器，`ttcf` 集合一律走 TrueType 解析器并因缺少 `glyf` / `loca` 报 `'loca' table not found`；而 Debian `fonts-noto-cjk` 只提供 CFF 轮廓的 `NotoSansCJK-*.ttc` / `NotoSerifCJK-*.ttc`，因此**任何**直接登记 `ttc` 的 `fop.xconf` 都无法生成 PDF。此前 Docker 镜像因此报 `Name does not exist in the TrueType collection: Noto Sans CJK SC` → `[PDFX013F]`。
  - `@dita/api` 现在在每次 PDF 发布前读取已安装字体的 `name` 表，挑选 Sans / Serif / Mono × SC / JP / KR × Regular / Bold 的 18 个字体面，重打包为独立单面 `.otf` 到 `<job>/fonts`（结果按源路径 + 大小 + mtime 缓存在系统临时目录并硬链接复用），再生成 `<job>/fop.xconf` 指向该目录。
  - 不再硬编码 `sub-font`：FOP 以「完整字体名（name 表 ID 4）」精确匹配，且该名字带字重（`NotoSansCJK-Bold.ttc` 里是 `Noto Sans CJK SC Bold`）。
  - 字体加载失败时发布任务错误会追加中文/英文提示（安装 `fonts-noto-cjk`、设置 `DITAEDITOR_NOTO_CJK_DIR` 或改用 HTML5），而不是只给一段 Java 堆栈。
  - `dita-ot-plugins/com.ditaeditor.pdf-cjk/fop.xconf` 改写为面向单面 OTF（Google 语言包 / macOS、Windows 手动安装）的回退配置，FOP 限制的完整说明移入该目录的 `README.md`。
  - 生成的 `fop.xconf` 在落盘前必须通过 `checkXmlWellFormed()`；改写逻辑会跳过 XML 注释，避免注释里提到 `<fonts>` 时把注释放出来的 `-->` 一起替换掉，导致 FOP 报 `ConfigurationException: xml parse error`。
  - Docker 镜像补装 `fontconfig` 并执行 `fc-cache -f`：`node:*-slim` 不提供 `/etc/fonts`，而 `fonts-noto-cjk` 并不依赖 `fontconfig`，headless Java / Batik（PDF2 渲染 SVG 用）会以 `Fontconfig head is null, check your fonts or fonts configuration` 失败；失败日志匹配该特征时发布任务追加 `publish.fontconfigError` 提示。

### Removed

- **移除 Bookmap（书籍地图）支持**：`<bookmap>`、`<booktitle>` / `<mainbooktitle>`、`<bookmeta>`、`<frontmatter>` / `<backmatter>`、`<booklists>`、`<part>`、`<chapter>`、`<appendix>`、`<preface>`、`<notices>` 等 BookMap 专属元素从 DITA 元素注册表、内容模型、属性规格、模板、Map 树引擎、文件类型识别、发布与样例数据中全部移除。
  - 新建 Map 对话框只保留**标准 DITA Map**（`.ditamap`），不再提供 Bookmap 选项；导入向导的 `mapKind` 也固定为标准 Map。
  - 内置示例项目 `samples/demo-dita-project/admin-book.bookmap` 改为标准 `admin-book.ditamap`（`<title>` + `<topichead>` 取代 `part` / `chapter` / `appendix`），演示工作区与测试同步更新。
  - 既有 `.bookmap` 文件不再被识别为地图：文件树按普通文件处理、不再进入 Map 树或发布流程，XML 源码仍可无损查看编辑，建议先转换为标准 `<map>` 后纳入工作台。

## [1.5.0] — 2026-11-26

新增**编辑器文档大纲视图（Document Outline View）**（支持「结构骨架 / 全部块级」粒度切换、双向定位平滑滚动与 DITA 1.3 约束校验下的同级/跨容器无损拖拽重排），整合 **Keyspace 管理与新建 Key 工作流**，完善**检入校验门禁与 AI 修复闭环**，并修复可视化 `+` 插入拆段及多项版本管理体验问题。全仓测试 719 项全绿（`@dita/core` 208 / `@dita/web` 353 / `@dita/api` 124 / `@dita/site` 30 / `@dita/desktop` 4）。

### Added

- **编辑器文档大纲视图（Document Outline View）**：
  - 编辑器左侧可折叠、可调宽独立大纲栏（`DocumentOutlinePanel` + `useOutlineDrag` + `outline-model` + `outline-dnd`），支持 `Cmd/Ctrl+Shift+O` 快捷键与 Visual/Source 双主题工具栏一键切换，展开/收起不重挂载编辑器，完整保留 Undo 历史、选区与滚动位置。
  - 支持「**结构骨架**（默认）」与「**全部块级**」一键切换、`+N` 隐藏子块徽标、按文本 / `<tag>` / `#id` 即时过滤、结构告警圆点提示，以及覆盖 Visual / Split / Source 三模式的双向定位与平滑高亮脉冲。
  - 基于 `@dita/core` DITA 1.3 内容模型、顺序与基数规则实现**同容器排序 + 合法跨容器拖入**（如将段落/提示拖入另一 `<section>`、将 `<li>` 拖入另一列表），非法落点实时给出原因提示；单事务执行支持一步撤销与 100% 无损 XML 往返，并支持 `Alt+↑/↓` 键盘排序与只读态保护。
- **Keyspace 管理与新建 Key 工作流**：整合 Map 树与属性检查器的 Key 管理能力（`NewKeyDialog` / `KeyrefAttrField` / `InsertKeyrefDialog` / `KeyspacePanel`），支持新建、重命名、原位改值与绑定 `keyref`，Map 树过滤 `<keydef>` 噪音行并精简节点快捷操作。
- **检入校验门禁与 AI 修复闭环**：检入前对草稿执行 XML 良构与 DITA 结构预检，支持从检入面板直接跳转问题行或呼起 AI 修复并完成自动检出保存。

### Fixed

- **可视化间隙 `+` 插入保护**：防止在段落或行内文本处触发 `+` 块插入时拆分既有 `<p>` / `<cmd>` 元素，自动回锚至最近的合法块容器。
- **版本管理与 Map 树体验加固**：修复 Phase 13 多 Tab 身份隔离、还原/回滚 UI 刷新、锁/草稿保护及 Map 缺失目标一键修复弹窗（`MapTargetFixPopover`）。

## [1.4.0] — 2026-11-25

Phase 13 交付：**Git 干净基线 + 个人草稿叠加层**（版本管理重构与合并闭环）。未检入的编辑/新建/删除/重命名全部离开共享 `workDir`，隔离进 SQLite `working_drafts`；同分支多人共编同一 Map 不再互相污染校验、AI 上下文与发布快照，并补齐 Tag、安全回滚、无污染合并、乐观锁与版本审计。全仓测试 521 项全绿（`@dita/core` 175 / `@dita/web` 210 / `@dita/api` 102 / `@dita/site` 30 / `@dita/desktop` 4）。设计见 [ADR 0004](docs/adr/0004-baseline-and-draft-overlay.md) 与 [Phase 13 方案](docs/plans/phase13-versioning-overlay.md)。

### Added

- **个人草稿叠加层（Baseline / Draft Overlay / User Overlay）**：共享分支 `workDir` 永远保持 clean（严格等于 Git `HEAD`）；`apps/api/src/modules/locks/draft-service.ts` 以 SQLite `working_drafts` + 仓库外草稿资产目录保存 `edit` / `create` / `delete` / `rename` 与草稿图片，`apps/api/src/modules/files/overlay-workspace.ts` 提供等价的叠加读取视图。
- **显式目标视图**：跨文件诊断、严格 DITA-OT 校验（默认 `my_drafts` 临时物化）与 AI 上下文读取 `User Overlay`（`Baseline` + 本人草稿，`DitaSemanticIndex.cloneWithOverlay()` 浅拷贝叠加）；正式发布默认走干净 `Baseline`（`HEAD` / `Tag` / `Commit`，经 `git archive` 快照），可选 `my_drafts` 预览只含请求者自己的草稿，落库 `commit_hash` / `is_dirty` 供溯源。
- **无污染分支合并**：`apps/api/src/modules/git/merge-service.ts` 用 `git merge-tree` 预检冲突，隔离合成 merge commit；`apps/web/src/components/MergeDialog.tsx` 提供 XML 冲突并排求解，`GET /api/git/merge-preview`、`GET /api/git/merge-conflict`、`POST /api/git/merge` 全套接口。
- **Tag、安全回滚与生命周期清理**：`GET/POST/DELETE /api/git/tags`、`POST /api/git/restore-file`（`draft` / `commit` 两种模式）、`POST /api/git/revert-commit`、分支删除自动回收 worktree，保护分支拒绝删除。
- **版本审计台账**：`apps/api/src/modules/git/audit-service.ts` 新增 append-only `version_audit_logs` 与 `GET /api/git/audit`，记录检入/检出/转派/撤销/强解/分支/标签/合并/回滚/发布，绝不写入 DITA XML 或 Git 元数据。
- **前端协作闭环**：`apps/web/src/components/MergeDialog.tsx`、`apps/web/src/workbench/ContentConflictBanner.tsx` 与 `CheckinDialog` / `GitPanel` / `LockStatusBar` 改造，支持草稿态提示、外部改盘探测与合并入口。

### Fixed

- **并发与状态机漏洞**：删除/重命名已跟踪文件不再触发检入死锁；`release` 不再制造无主脏文件；`admin` 免锁写与 `checkin` 规则收口；锁续期改用 `updatedAt` 判定过期（原误用 `lockedAt`）；只读 `GET` 请求不再隐式 `git worktree add -b` 建垃圾分支（`ensureWorktree(..., { createIfMissing: false })`）；首屏并发 worktree 创建加单飞锁；`slugifyBranch` 目录名碰撞修复；`discard` 后同步刷新语义索引。
- **乐观锁与路径解耦**：保存携带 `expectedHash`，拒绝过期写入与重放编辑；手册身份不再绑定磁盘目录，目录移动后仍是同一手册。
- **主题资产与草稿隔离**：`GET /api/assets` 携带 `userId`，草稿图片仅对作者本人渲染。

### Changed

- `topic_assignments.topic_path` 改为在**签入**推进基线时同步（草稿期重命名不再影响他人视图），合并冲突路径拦截不盲覆，共享 `workDir` 永不残留 `MERGING` 态。
- 演示示例手册（`samples/demo-dita-project/`）与 Map 结构同步精简到 Phase 13 的干净基线形态。

## [1.3.0] — 2026-11-24

Phase 9–11 交付：DITA 1.3 顺序/基数内容模型校验、手册编辑工作台（Workbench Hub）与 Topic 编辑任务委派，以及 macOS Apple Silicon (`arm64`) & Windows (`x64`) 轻量桌面端与 GitHub Release 自动构建流水线。全仓测试 411 项全绿（`@dita/core` 158 / `@dita/web` 174 / `@dita/api` 45 / `@dita/site` 30 / `@dita/desktop` 4）。

### Added

- **轻量桌面端 `@dita/desktop`（Phase 11）**：
  - 基于 Electron 35 + `electron-builder` + `esbuild`，主进程直接内嵌 `@dita/api`（仅监听 `127.0.0.1` 随机回环端口），内置打包后的 `@dita/web`、`com.ditaeditor.pdf-cjk` 中文 PDF 字体插件与 `demo-dita-project`。
  - 所有可写状态（`dita-editor.sqlite`、`workspaces/`、`git-worktrees/`、`publishes/`、可写示例副本）均隔离至系统 `userData` 目录（支持 `DITA_DESKTOP_DATA_DIR` 覆盖）。
  - 新增 `.github/workflows/release-desktop.yml`，在发布 GitHub Release 时自动于原生 `macos-latest`（`arm64` `.dmg`/`.zip`）与 `windows-latest`（`x64` NSIS `.exe`/`.zip`）并行打包并挂载到 Release Assets。
- **手册编辑工作台与 Topic 委派（Phase 10）**：独立工作台首页（`/`）+ 多手册/多分支请求级隔离（`ManualContextResolver`）+ SQLite 轻量 `Assignment` 委派与 Check-out/Check-in/Rename 软联动；支持复用候选拖拽插入、Keys 原位编辑与可折叠 `prolog`。
- **DITA 1.3 顺序/基数内容模型校验（Phase 9）**：`@dita/core` 新增 `DITA_SEQUENCE_MODEL` 与 `getInsertionSlot()` 引导式插入，可视化装饰、源码 Lint 与问题面板三处同源诊断。

### Fixed

- **Windows 兼容修复**：`apps/api/src/modules/dita-ot/dita-runtime.ts` 新增 `resolveDitaSpawn()` 以 `cmd.exe /d /s /c` 封装 Windows `.bat` 调用（修复 Node 22 直接 spawn `.bat` 报 `EINVAL`），补充 Windows DITA-OT 与字体目录探测；`apps/api/src/index.ts` 使用 `pathToFileURL()` 修复 Windows 入口路径判断。
- **Docker / HF Space / 官网隔离**：在 `Dockerfile`、`scripts/sync-hf-space.sh` 与 `.github/workflows/deploy-site.yml` 中跳过 Electron 二进制下载并按包过滤安装，容器镜像与静态站零膨胀。

## [1.2.0] — 2026-11-22

Phase 8 交付：全栈中英双语界面（`zh-CN` / `en`）。顶栏一键切换语言，页面不刷新、不重建编辑器实例，未保存缓冲区、
多 Tab、选区和 `Cmd/Ctrl+Z` 撤销历史全部保留。全仓测试 246 项全绿（`@dita/core` 81 / `@dita/web` 99 / `@dita/api` 36 / `@dita/site` 30）。

### Added

- **`@dita/core` i18n 内核**：新增 `src/i18n/{locale,messages,index}.ts`（`UiLocale`、`normalizeLocale`、`formatMessage`、
  `coreT(locale, key, params)` 与中英双语核心文案表），并从包入口导出。
- **双语 DITA 词典**：`model/dita-rules.ts` 为 110+ 元素与属性补齐英文标签/说明/占位符，新增
  `DITA_CATEGORY_LABELS`、`getElementLabel` / `getElementDescription` / `getAttributeLabel` /
  `getAttributeDescription` / `getAttributePlaceholder`（全部接受 `UiLocale`）。
- **英文模板**：`createTopicTemplate` / `createMapTemplate` 支持 `lang: 'en'`，输出 `xml:lang="en"` 的英文
  OASIS DITA 1.3 concept / task / reference / topic 与 map / bookmap 骨架（中文输出保持不变）。
- **语义与 AI 诊断双语化**：`conref.ts`、`keyspace.ts`、`semantic-engine.ts`（新增 `setUiLocale` / `getUiLocale`）、
  `ai/fragment-locator.ts`、`ai/fragment-splice.ts`（新增第 4 个 `locale` 参数）、`ai/schema-prompt.ts`
  （`buildDitaConstraintSummary(rootTag, parentTag, locale)`）全部改用 `coreT` 渲染提示与错误。
- **`@dita/web` 强类型 i18n**：`src/i18n/messages/zh-CN.ts` 为唯一文案源（`MessageKey` 由其派生），`en.ts` 使用
  `Record<MessageKey, string>`，共 1028 条键值；`useLocaleStore`（持久化键 `dita.uiLocale`）、`useI18n()`、`t()`、
  `getCurrentLocale()`、`onLocaleChange()`、`translate()`、`formatDateTime` / `formatRelativeTime` / `formatDuration`、
  `applyDocumentLocale()`（同步 `html[lang]` 与 `data-locale`）。
- **全工作台双语化**：顶栏 `LocaleSwitcher`；工作台外壳、三栏布局、编辑器工具栏与行内气泡栏、块手柄、插入元素菜单、
  属性/复用/AI 检视区、Map 结构树与上下文菜单、Keys 面板、Git/锁/签入/Diff、发布与严格校验弹窗、AI 助手 / Diff / 设置、
  问题面板与诊断、CodeMirror 补全与 Lint、ProseMirror 装饰与 NodeView 文案全部走文案表。
- **无损热刷新**：ProseMirror 装饰插件状态携带 `locale`，切换时仅派发 `DITA_DECORATIONS_KEY` 元数据事务（不重建
  `EditorView`）；`index.css` 新增 `:root[lang="en"]` 规则替换 5 个 DITA 区块伪标签；切换语言后轻量重取身份与语义诊断。
- **`@dita/api` 请求语言**：新增 `src/i18n/{messages,locale}.ts`（`apiT`、`resolveRequestLocale`：`x-dita-locale` →
  `Accept-Language` → `zh-CN`），`HttpError` 携带 `{ key, params }`，`httpError()` / `localizeErrorMessage()` 统一本地化；
  identity、locks、git、files、indexer、validate（含 DITA-OT 运行时探测）、publish（任务与日志按创建时语言渲染）、
  AI（提示词 `ZH_PROMPTS` / `EN_PROMPTS`、上下文徽标、SSE 状态、AI 设置与用量）全部双语，前端所有 API 客户端
  自动携带 `x-dita-locale`。

### Changed

- 前端 `AI_TARGET_SCOPE_LABELS`、Git 变更徽标、身份角色文案等由「中文字面量」改为「MessageKey + 运行期翻译」，
  `GitPanel` 自行按当前语言渲染变更类型，不再依赖接口返回的中文（接口文案作为其他客户端的兜底）。
- 演示工作区（离线模式的示例 DITA 项目）迁出到 `apps/web/src/services/demo-workspace.ts`，与 UI 文案彻底分离。
- `apps/web/vite.config.ts` 增加 `test.setupFiles`，把测试环境的 UI 语言固定为 `zh-CN`（Node 的 `navigator.language`
  为 `en-US`，否则浏览器语言探测会把既有断言翻成英文）。

### Tests

- `apps/web/test/i18n-parity.test.ts`：键集合、`{param}` 占位符集合、空值与英文目录残留中文的对称性校验。
- `apps/web/test/no-hardcoded-cjk.test.ts`：剥离注释后扫描 `apps/web/src`，除文案表与示例 DITA 内容外零硬编码中文。
- `apps/api/test/phase8-i18n.test.ts`：`normalizeLocale` 与 `localizeErrorMessage` 单测，`x-dita-locale: en` 下
  角色文案、锁冲突、严格校验提示与 AI 未配置守卫的端到端断言，以及 AI 系统提示词随界面语言切换（英文提示要求
  `<explanation>` 用英文、正文仍保持文档 `xml:lang`）。
- `apps/web/test/setup-locale.ts`：测试环境固定 `zh-CN` 界面语言（Node 的 `navigator.language` 为 `en-US`）。

## [1.1.0] — 2026-11-22

Phase 7 交付：独立静态官网 `@dita/site`、零后端浏览器交互式 DITA 1.3 沙箱与中英双语文档站；工作台侧代码零改动，
单容器镜像不包含官网产物。全仓测试 231 项全绿（`@dita/core` 81 / `@dita/api` 28 / `@dita/web` 92 / `@dita/site` 30）。

### Added

- **`apps/site`（`@dita/site`）静态站**：Astro 5（`output: 'static'`）+ React 19 Islands + Tailwind CSS 4（`@theme`
  设计令牌 + 手写组件样式）+ Shiki + Pagefind；`astro.config.ts` 复用 `browserStreamStubPlugin()`，并保留
  `vendor-codemirror` / `vendor-prosemirror` / `vendor-xml-core` / `vendor-react` 手动分块。
- **双语首页（`/` · `/en/`）**：Hero、真实工作台多 Tab 展台（`client:visible`）、CCMS/Markdown 可验证事实对照表、
  首页「改一个字只变一行 XML」微沙箱、六大能力深度展台、深色架构全景（HTML/CSS，零图片依赖）、Docker / pnpm / AI
  三条快速启动路径与 CTA。
- **浏览器内交互式沙箱（`/playground` · `/en/playground`）**：真实 `@dita/core` 解析/序列化/ProseMirror 映射/CALS/
  Keyspace/DITAVAL；4 个场景预设；可视化 / 双栏 / XML 源码三态；良构错误拦截并阻止切回可视化；DITAVAL 三态投影与
  Flag 着色；`keyref` 空元素以键值 chip 内联显示解析结果；诊断卡（元素数、未知标签、往返幂等、行列）；
  行级 Diff 抽屉与 XML 一键复制。
- **中英双语文档站（`/docs/*` · `/en/docs/*`）**：Astro Content Collections 6×2 篇对称文档（简介、Docker 快速开始、
  本地开发与 DITA-OT 字体、功能导览、AI 接入与安全边界、架构参考），页内 TOC 滚动高亮、代码复制按钮、上一篇/下一篇、
  「在 GitHub 上编辑」、Pagefind 双语检索（`Cmd/Ctrl+K`，`lang` 过滤器隔离中英文结果）。
- **SEO 与部署**：`@astrojs/sitemap`（含 `hreflang` 语言对）、per-locale OG 封面（1200×630）、favicon / apple-touch-icon、
  `robots.txt`、`SoftwareApplication` 结构化数据、中英双语 404（静态托管下 `/en/*` 未知路径自动落到英文 404）；`.github/workflows/deploy-site.yml` 在 `main` 推送时发布到
  GitHub Pages（`SITE_URL` / `SITE_BASE` 支持子路径）。

### Changed

- 根 `package.json` 与各 workspace 包版本升至 `1.1.0`；README / README.en 增加「官网与浏览器沙箱」章节、目录树与版本徽章。
- `AGENTS.md` 增补 `apps/site` 目录、站点命令与「静态站不变量」（双语对称、路径辅助函数、首屏不加载编辑器 chunk、
  Tailwind CSS-first、沙箱不得 mock）；路线图补齐 Phase 7。
- `docs/architecture-and-plan.md` Phase 7 状态更新为已完成；`docs/plans/phase07-site.md` 增补交付结果与两处实现差异说明
  （自研零依赖行级 Diff 取代 MergeView、HTML/CSS 架构图取代 SVG）。
- `Dockerfile` 保持不变：构建阶段仍只 `--filter @dita/core --filter @dita/web --filter @dita/api`，官网单独托管。

## [1.0.0] — 2026-11-22

DITAEditor 的首个正式发布（1.0）：Phase 0–6 全部落地，测试 201 项全绿（`@dita/core` 81 / `@dita/web` 92 /
`@dita/api` 28），采用 **MIT** 许可证，README 补充 Phase 6 与工作台截图。

### Phase 6 概要

覆盖架构基线中的 **Phase 6**：在严格的 DITA 无损往返、最小 Git Diff 与 Check-out 独占锁边界内，引入
LangChain.js 驱动的 AI 辅助写作、语义标签优化与三类错误修复，零外部中间件、零前端模型依赖。

### Added

- **`@dita/core` 片段级 AI 引擎（`packages/dita-core/src/ai/`）**
  - `extractTargetFragment`：支持 `element`（ProseMirror/源码元素路径）、`line-window`（行列区间）与
    `full-document` 三种定位模式，返回替换区间、目标 XML、周边上下文与源码行列。
  - `spliceAndVerifyAiXml`：把候选片段按偏移拼回原文件，再校验 XML 良构、ProseMirror 可转换、
    `DOCTYPE`/XML 声明保留与结构变化；失败时返回 `candidate-malformed` / `patched-malformed` /
    `pm-incompatible` / `doctype-missing` / `xml-declaration-missing` / `structure-invalid` 等原因，
    供服务端自动重试。仅 `element` 模式要求候选本身单根，行窗口与整篇以拼装结果为准。
  - `normalizeCandidateXml`：容错剥离 Markdown 代码围栏、`<dita_patch>`/`<dita_document>` 包装与重复 XML 声明，
    保留原始缩进；`buildDitaConstraintSummary` 输出模型可读的 DITA 结构约束。
- **后端 AI 模块（`apps/api/src/modules/ai/` + LangChain.js）**
  - `ChatOpenAI` 工厂支持自定义 `baseURL`/模型/温度/超时，默认 DeepSeek `deepseek-flash`，
    `streamUsage` 提取 `usage_metadata`，`AbortSignal` 全链路取消。
  - `POST /api/ai/stream` SSE：`meta` / `delta` / `retry` / `proposal` / `error` / `done` 六类事件，
    15s 心跳，客户端断开（`req.raw` `aborted` 或响应提前 close）即中止模型流。
  - 任务类型 `ask` / `authoring` / `optimize_tags` / `fix_error`；XML 校验失败自动附带错误原因重试（默认 2 次）。
  - 上下文构建器按预算裁剪 Keyspace、路径索引、DITAVAL 条件值与诊断清单，返回 `contextBadges` 透明展示。
  - SQLite `ai_settings`（单例、Key 掩码、DB 优先于环境变量）与 `ai_usage_logs`（调用人/任务/文件/模型/状态/
    重试/token/耗时），`GET /api/ai/usage` 汇总按天/任务/用户/模型；仅 `Admin` 可写配置与查看全员用量。
- **前端 AI 工作台（`apps/web/src/ai/`）**
  - `AiAssistantPanel`（右侧检视区「AI」页签）：任务切换、目标徽标、上下文徽标、项目上下文开关、
    流式输出、重试提示、提案卡片与 Diff 确认；`AiSettingsDialog` 管理端点/模型/Key/参数/连通性测试与用量。
  - 入口整合：行内气泡栏「AI 改写 / 询问」、源码 XML 错误横幅「AI 修复」、问题面板与严格校验弹窗逐条修复，
    请求始终携带当前未保存缓冲区与精确 `AiTargetSpec`。
  - `resolveAiApplyMode` 落实锁规则（直接应用 / 检出并应用 / 仅预览）；可视化应用保持单个 ProseMirror
    transaction 以保留撤销历史，源码应用为单次替换。
- **验证与工具**
  - `apps/api/scripts/e2e-ai-live.mts`：真实端点端到端脚本（健康检查 → 连接测试 → ask → authoring 无损落盘 →
    源码修复 → 用量与权限），已对私有 OpenAI 兼容代理跑通（14.5s，全绿）。
  - 真实 socket 级 SSE 回归测试（`apps/api/test/phase6-ai-sse-socket.test.ts`），覆盖
    `req.raw` `close` 误判导致的空流回归。

### Changed

- `@dita/core` `findRootElementStartOffset` 导出，供片段定位器在 `slimdom-sax-parser` 根元素位置偏差时校正。
- `@dita/core` 版本常量与各包版本升至 `1.0.0`。
- 前端用量面板字段与 `GET /api/ai/usage` 实际载荷对齐（`calls` / `byDay[].day` / `byTask[].taskType` /
  `byUser[]` / `byModel[].model`），并在 `@dita/api` 增加载荷键名断言，防止再次出现前后端字段漂移导致的
  设置弹窗崩溃；AI 面板在手动打开页签或移动光标后发送时重新计算靶向，模型名在首次请求前即显示，
  Temperature 显示按两位小数归一，密钥清除提示更正为 `DEEPSEEK_API_KEY`。
- AI 面板新增「靶向范围」切换（`片段` / `整篇 Topic`）并默认整篇：一句话即可起草或重写完整 Topic
  （`full-document` 模式，系统保留 XML 声明与 DOCTYPE、拒绝改动根元素），气泡工具栏/诊断等显式选区入口
  自动切到片段；`apps/api/scripts/e2e-ai-live.mts` 增加整篇改写真实端点验收步骤。
- README / AGENTS.md / 架构基线补齐 Phase 6 能力、环境变量（`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、
  `DEEPSEEK_API_KEY`、`AI_TIMEOUT_MS`、`AI_MAX_CONTEXT_CHARS`）与 `/api/ai/*` 接口说明。

- 交互打磨（设计反馈）：发布入口从顶栏移入左侧 Map 树面板（发布对象恒为当前 Root Map）；
  右侧检查器「AI」页签移到第一位，文档区右下角新增 AI 浮动按钮（未配置时带琥珀点）；
  顶栏移除「AI」与「属性」按钮（设置与用量保留在 AI 面板齿轮），折叠按钮改由面板自身提供，
  折叠后顶栏出现「展开」按钮，Map 节点检查器同样可折叠；源码模式下检查器不再自动隐藏，AI 页签可用；
  顶栏右侧顺序调整为「问题 → 身份切换 → 保存」。

### Fixed

- AI 「修改差异」对话框的「应用到编辑器」按钮点击无效：`DiffViewer` 的 `flex-1` 根节点位于普通块级容器中，
  CodeMirror `MergeView` 按内容高度撑开并覆盖对话框底部按钮区。现固定 `h-full min-h-0 flex-1 flex-col overflow-hidden`
  并给对话框主体加 `overflow-hidden`，附静态渲染断言回归测试。
- 折叠已打开的 AI 面板后浮动 AI 按钮随之隐藏、无法再次展开：浮动按钮改为判断「AI 面板是否真的可见」
  （`aiPanelOpen && showRightInspector && inspectorTab === 'ai'`）。
- `POST /api/ai/stream` 曾返回 200 空流：Fastify 的 `req.raw` 在请求体读取完毕即触发 `close`，
  被误判为客户端断开；改为监听 `aborted` 与响应 `close`（且 `writableEnded` 时忽略）。

## [0.7.0] — 2026-11-22

覆盖架构基线中的 **Phase 5**：由 `@dita/api` 直接调度 DITA-OT 4.x CLI，打通官方 DITA 1.3 严格校验、
HTML5 / 中文 PDF 异步发布、SSE 构建日志与单容器部署，零 Java 业务代码、零 Redis / PostgreSQL 依赖。

### Added

- **DITA-OT 4.x 运行时与严格校验（Phase 5）**
  - `apps/api/src/modules/dita-ot/`：`dita` CLI 探测（`--version`、版本缓存、`DITA_CMD` / `DITA_OT_HOME`）、
    子进程调度（进程组超时强杀、`AbortSignal` 取消、stdout/stderr 双流保留）与 DOTJ/DOTX、Xerces
    `file:line:col`、`file:` URL 日志解析，统一归一化为工作区相对 POSIX 路径。
  - `POST /api/validate/strict` + `GET /api/validate/runtime`：使用 `--validate=yes --processing-mode=strict`
    对选中 Topic/Map 或整个 Root Map 执行官方 DITA 1.3 DTD/RNG 校验；Root Map 上下文保证
    `keyref` / `conkeyref` / `conref` 正常解析，独立主题校验将缺少键上下文的 `DOTJ046E` 降级为警告。
  - 顶栏与问题面板新增「DITA-OT 严格校验」，签入对话框支持在提交前对选中文件预检；结果按错误/警告
    分类并支持点击跳转到源码行列。
- **零外部中间件异步发布流水线**
  - SQLite `publish_jobs` 表（含增量列迁移）持久化任务；进程内 `PublishQueue` 并发限流、排队/运行中取消、
    超时强杀、服务重启把中断任务标记失败并按保留天数清理历史产物。
  - 发布前复制当前分支工作区快照（排除 `.git` / `node_modules` / 构建目录）隔离构建，未签入的已保存修改
    同样进入构建；`build.log` 落盘，支持按偏移读取与 `/api/publish/jobs/:id/events` SSE 实时日志。
  - HTML5 构建成功后打包为 store-only ZIP（UTF-8 文件名），提供 `/preview/*` 在线预览与 ZIP 下载；
    PDF 自动查找产物并按标题命名下载，`artifact?inline=1` 支持内嵌预览。
  - REST：`/api/publish/runtime`、任务列表/创建/详情/取消、日志、SSE、预览与产物下载；只读角色可查看
    历史但创建/取消返回 403，取消仅限作者或管理员。
- **纯 XML Noto CJK 中文 PDF 插件**
  - `dita-ot-plugins/com.ditaeditor.pdf-cjk/`：`plugin.xml` + XML Catalog（`org.dita.pdf2.catalog.relative`）+
    DITA-OT 4 新版 `cfg/fo/font-mappings.xml` + `fop.xconf`，映射 Noto Sans / Serif / Mono CJK 的
    SC/JP/KR 字型与粗细；发布时通过 `--customization.dir` 优先加载仓库插件，避免 DITA-OT 4 Catalog
    顺序被默认 `font-mappings.xml` 覆盖。
  - 每次 PDF 构建按 `DITAEDITOR_NOTO_CJK_DIR` 生成 job 级 `fop.xconf` 并传入 `--args.fo.userconfig`；
    实测 PDF 嵌入 NotoSansCJKsc / NotoSerifCJKsc / NotoSansMonoCJKsc。
- **前端发布工作台**
  - 顶栏「发布」对话框：Root Map / HTML5-PDF 切换 / DITAVAL / 标题、运行时状态、发布历史、任务详情、
    构建日志流、HTML5 预览、PDF/ZIP 下载与取消；发布/签名后自动刷新历史。
  - `publish-api.ts` / `publish-store.ts` / `PublishDialog.tsx` / `JobLogViewer.tsx` /
    `StrictValidationDialog.tsx`，并接入 `WorkbenchHeader`、`ProblemsPanel`、`CheckinDialog` 与 `App`。
- **单容器部署与文档**
  - 单 `Dockerfile`：Node 22 构建 + 运行镜像内置 Temurin JRE 21、DITA-OT 4.2.1、Noto CJK 字体与插件；
    生产模式由 `@dita/api` 直接托管 `apps/web/dist`，`/data` 卷持久化工作区、SQLite、worktree 与发布产物。
  - `docker-entrypoint.sh` 首次启动播种示例项目；`.dockerignore` 精简构建上下文；README / README.en
    新增 Docker 单容器、本地源码 + 本机 DITA-OT、仅编辑三种安装方式，以及发布对话框、严格校验结果、
    中文 PDF 输出三张 Phase 5 界面截图与发布 API / 环境变量说明。
  - 新增 `apps/api/test/phase5-publish.test.ts`：假 `dita` 可执行文件端到端覆盖运行时探测、DOTJ/DOTX 与
    `file:` URL 归一化、严格校验成功/失败/只读放行、Root Map 上下文与 `DOTJ046E` 降级、HTML5 ZIP
    与预览、PDF 下载、慢任务取消、历史排序与 DITAVAL 工作区边界。全仓 **132/132** Vitest 测试通过。

### Changed

- 发布与严格校验统一使用 `--validate=yes`（裸 `--validate` 不会开启 DITA-OT 校验）。
- 示例项目 `product-manual.ditamap` / `admin-book.bookmap` 不再引用故意非法的
  `references/specialized-passthrough.dita`，避免演示发布被严格校验拦截；该文件仍保留用于编辑器无损测试。
- 版本号统一升级至 `0.7.0`，品牌副标题更新为 `DITA 1.3 · Phase 5`。

### Known limitations

- DITA-OT 严格校验依赖本机或容器内已安装的 DITA-OT 4.x；未安装时接口返回 503 并在 UI 提示，
  Docker 镜像已内置。
- PDF 排版仍可能出现 DITA-OT / FOP 对 SVG `auto-start-reverse`、`table-layout="auto"` 等非阻断警告。
- 发布历史按 `(project, branch)` 隔离；跨分支查看需先切换分支。HTML5 预览随保留期清理而失效。

[0.7.0]: https://github.com/Ericfeng84/DITAEditor/releases/tag/v0.7.0

## [0.6.0] — 2026-11-21

覆盖架构基线中的 **Phase 4**：零外部依赖的本地 Git 版本管理、SQLite + Drizzle 轻量身份与三档角色，
以及 Check-out 独占锁与可视化版本对比闭环。

### Added

- **本地 Git 与版本对比（Phase 4）**
  - `simple-git` 本地仓库自动初始化（`.gitignore` + 首个提交）与绑定，分支按 `git worktree` 隔离，
    切换分支自动重定向工作区且不复制项目；支持分支新建、项目与单文件提交历史、指定版本文件读取。
  - 基于 CodeMirror 6 `MergeView` 的工作区改动 / 任意两版本可视化 Diff，签入前预览差异。
  - 左侧「版本」面板：分支切换与新建、检出锁、工作区改动、提交历史与快速差异入口。
- **轻量身份与权限**
  - SQLite + Drizzle ORM（`better-sqlite3`）持久化作者身份、仓库、检出锁与解锁备份，零外部数据库依赖。
  - 工具栏免密码身份切换（管理员 / 编辑者 / 只读），前端对只读身份与未检出文件自动禁用可视化/源码编辑；
    服务端对保存、创建、重命名、删除、上传与 Git 操作强制校验角色与锁归属。
- **Check-out 独占锁**
  - 以 `(project, branch, file_path)` 唯一约束实现同文件互斥，不同文件与不同分支互不阻塞。
  - 检出加锁、编辑草稿保存、仅提交本人检出且有改动的文件并在签入后自动释放锁。
  - 取消检出回滚到 `HEAD`；释放锁保留草稿；管理员强制解锁会把当前内容与补丁写入 `lock_backups`。
- **测试与文档**
  - 新增 `apps/api/test/phase4-git-locks.test.ts` 端到端覆盖身份角色、Git 初始化、同文件互斥/异文件并行、
    签入提交、历史 Diff、跨分支隔离、撤销检出与管理员强制解锁备份；新增 `apps/web/test/lock-helpers.test.ts`
    覆盖管理员/编辑者/只读与跨作者锁的编辑权限投影。全仓 **126/126** Vitest 测试通过。

### Changed

- 保存接口 `PUT /api/files/content` 及文件创建/目录/重命名/删除/上传接口增加身份与检出锁授权；
  既有 API 测试默认以管理员身份运行。
- 顶栏新增身份切换器，品牌副标题更新为 `DITA 1.3 · Phase 4`；左侧边栏新增「版本」页签。

### Known limitations

- Phase 4 仅实现本地 Git，不包含 GitHub / GitLab / Gitee OAuth、PAT 与 PR/MR 工作流。
- Phase 5（Java 21 Worker + Xerces2/Jing + DITA 1.3 Catalog + DITA-OT 4.x 发布、BullMQ + SSE、Docker Compose）尚未实现。

[0.6.0]: https://github.com/Ericfeng84/DITAEditor/releases/tag/v0.6.0

## [0.5.0] — 2026-11-21

首个里程碑版本，覆盖架构基线中的 **Phase 0–3**：无损 XML 内核、双模式 Topic 编辑器、
可视化 Map/Bookmap 工作台，以及 Keys / Conref / DITAVAL 单一信息源语义引擎。

### Added

- **`@dita/core` 无损 XML 内核（Phase 0）**
  - `slimdom` + `slimdom-sax-parser` + `fontoxpath` 构建同构 DITA XML 内核，解析时记录源码起止行列号。
  - 往返零丢失：XML 声明、`<!DOCTYPE>`（含 PUBLIC/SYSTEM 与内部子集）、注释、处理指令、CDATA、
    `xml:*` / `xmlns:*` / `ditaarch:*` 命名空间，以及元素原始属性顺序（`rawAttrs`）。
  - 幂等确定性序列化（`roundTrip(roundTrip(xml)) === roundTrip(xml)`），仅改动文本时不扰动其他节点格式。
  - 10 份复杂 DITA 1.3 黄金往返测试样本（`packages/dita-core/test/fixtures/`）。
  - 原生 ProseMirror Schema 与无损 `slimdom ⇄ PM Doc` 转换：行内元素建模为 inline node 而非 mark，
    `xml_text_block` 承载混合内容，未知/特化标签透传为 `unknown_block` / `unknown_pre_block` /
    `unknown_inline` / `unknown_inline_block`。
  - OASIS CALS 表格适配（`cals_colspec` 显式子节点、`namest`/`nameend`/`morerows` 与
    `colspan`/`rowspan` 互转、多 `tgroup` 保护），并支持 `<simpletable>`。
- **双模式 Topic 编辑器（Phase 1）**
  - ProseMirror 可视化结构化编辑：上下文感知 `/` 插入菜单、选区悬浮气泡工具栏、块级操作手柄与块间 `+` 插块、
    三种标签渲染模式（无标签 / 标签 / 含属性）。
  - CodeMirror 6 XML 源码编辑：DITA 1.3 标签/属性智能补全、实时良构性 Lint、源码格式化。
  - Source → Visual 切换保护：`checkXmlWellFormed()` 校验失败时拦截切换并定位 `{ line, column }`。
  - 右侧属性检查器（保持原始 XML 属性顺序）、条件属性编辑器、可点击元素面包屑。
- **可视化 Map / Bookmap 工作台（Phase 2）**
  - `react-arborist` Map 树：拖拽调整 `topicref` / `mapref` / `topichead` / `chapter` / `keydef` 层级与顺序，
    右键按模板新建并挂载 Topic、挂载已有文件、编辑属性、查看 Map 源码，原位保留 `<reltable>`、`<topicmeta>`、注释与 PI。
  - 多 Tab 编辑、未保存追踪、单文件/全部保存、还原基线，底部项目级诊断面板
    （XML 良构错误、断链 `href`、循环 `<mapref>`、缺失图片、未定义 `keyref`、非法/循环 `conref`、`.ditaval` 语法错误）。
  - Fastify 本地工作区文件 CRUD 与 multipart 资源接口、POSIX 相对路径工具、
    `samples/demo-dita-project/` 示例工程。
- **单一信息源语义引擎（Phase 3）**
  - Root Map BFS 键空间（`keydef` / `keyref` / `keyscope`，First Definition Wins 冲突裁决与作用域隔离）。
  - `conref` / `conkeyref` / `conrefend` 解析与 DFS 循环引用检测、特化标签兼容性校验。
  - `.ditaval` 解析与三态投影（全部 / 淡化 / 隐藏）联动 Map 树与可视化编辑器，Flag 标记高亮，全程不改写 XML。
  - 增量语义索引 API（`/api/semantics/*`）、Keys 面板、插入 Keyref 对话框、条件属性编辑器、
    CodeMirror 6 语义自动补全。
- **复用的可视化入口**：右侧检视区新增「复用」tab（`ConrefReusePanel`），按 Key 或相对路径挑选带 `id` 的
  可复用元素，实时展示循环校验与内容预览，并支持「新建复用元素」与「绑定到当前元素」两种写入方式。

### Changed

- 工作台顶栏精简为品牌、视图切换（可视化 / 双栏对比 / XML 源码）、保存、诊断与属性入口；
  工作区切换与 Root Map 选择器移入左侧文件面板，DITAVAL 条件过滤配置与三态投影开关移入 Map 树面板。
- 替换原「插入复用」模态框为检视区 tab，`@dita/core` 复用逻辑抽为
  `apps/web/src/components/conref-reuse-model.ts` 并通过单元测试覆盖。
- 可视化标签药丸（tag pill）开合对齐改用 `vertical-align: middle`，修复行内元素开/闭标签基线错位。

### Removed

- 移除 `apps/web/src/components/InsertConrefDialog.tsx` 模态框及其状态管理，改由右侧检视区「复用」tab 承担。

### Known limitations

- Phase 5（Java 21 Worker + Xerces2/Jing + DITA 1.3 Catalog + DITA-OT 4.x 发布、BullMQ + SSE、Docker Compose）尚未实现。
- 当前为单机本地工作区模式，无多用户协作与文件锁。

[0.5.0]: https://github.com/Ericfeng84/DITAEditor/releases/tag/v0.5.0
