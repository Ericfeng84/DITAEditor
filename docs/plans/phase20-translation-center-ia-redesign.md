# Phase 20：翻译中心信息架构重构、变更点洞察与全 Tab 快速阅览工作台

> **状态**：✅ 已实现
> **关联阶段**：
> - [Phase 16：多语言翻译、增量同步、翻译队列、术语库与 AI 协同工作台](./phase16-translation.md)
> - [Phase 16 补充：翻译中心场景化工作流重构](./phase16-translation-center-ux.md)
> - [Phase 16 补充：翻译中心「校样台 / Proof Desk」改版落地](./phase16-translation-proof-desk.md)
> - [Phase 17：Map 文件显式签出/签入闭环与翻译中心 Map 结构同步修复](./phase17-map-checkout-and-translation-sync.md)

---

## 1. 背景与问题诊断

在 Phase 16 校样台（Proof Desk）改版后，翻译中心（`/manuals/:id/translation`）的文件台账被收敛为极简 4 列（勾选框、路径、审阅人、操作按钮），且移除了表头、细粒度状态标签与阶段数字条。在真实技术文档本地化场景与主流桌面宽屏（1440px–1920px）下，暴露出四个核心体验短板：

1. **宽屏信息空洞**：文件行高 `34px`、仅 4 列，在 1800px+ 视口下路径列占据约 1580px，页面主体呈现大片横向留白；顶部进度轨压缩为无文字 6px 细条，用户进页面无法一眼看清各阶段任务分布。
2. **变更点不可见**：
   - 对于 `outdated`（源文已更新）文件，列表将其与 `untranslated` 统一折入「待处理」，既不区分具体变更原因，也无法在触发 AI 翻译前看到源文自上次同步水印（`S0`）到当前 `HEAD`（`S1`）到底修改/新增/删除了哪些句段，以及是哪些源文 Git 提交引起的更新。
   - 对于 `in_review` / `draft_ready` / `synced` 文件，SQLite `translation_items` 中已落库的复用/新翻句段数、确定性 QA 报错/警告、独立 AI 审校结论（`pass`/`revise`）与 DITA-OT 严格校验状态在 `GET /api/translation/links/:linkId/files` 中被裁掉，列表层完全看不到质量卡点。
3. **缺少列表内快速阅览通道**：译者或项目经理仅想快速扫一眼文档标题、变更句段或双语译文时，必须逐个跳进全屏 `BilingualReviewPage` 再返回，巡检成本高。
4. **四 Tab 信息结构不统一**：除「文件」Tab 外，「任务队列」的错误堆栈挤在窄单元格内、「手册术语库」与「翻译设置」在宽屏下均缺少合理的主从/双栏空间组织。

---

## 2. 已确认设计决策（Design Tree 共识）

| 决策维度 | 已确认方案 | 核心约束与理由 |
| :--- | :--- | :--- |
| **核心空间布局** | **左（血缘栏）+ 中（高密度文件台账）+ 右（可折叠/可调宽快速阅览与变更洞察面板）** | 消除宽屏留白；点击行或键盘 `↑`/`↓` 连续巡检，深度编辑再跳全屏 `BilingualReviewPage` |
| **右侧面板职责** | **只读快速阅览 + 变更点洞察 + 一键工作流流转**（不做行内译文编辑） | 与全屏 `BilingualReviewPage` 职责清晰分离；`↑`/`↓` 切行零未保存草稿冲突；严守 Phase 13 锁/草稿边界 |
| **顶部态势概览** | **紧凑态势仪表带 + 5 张可点击阶段筛选卡 + 紧凑下一步行动条** | 替换无文字 6px 细条；页眉直出「质量告警文件数」与「源手册新增提交数」两枚可交互胶囊，一键过滤或打开源文变更抽屉 |
| **文件台账列与分组** | **5 列高密度台账 + 显式表头 + 「按阶段 / 按目录」双分组切换 + 质量告警筛选** | 补齐 DITA `<title>` + 路径、细分状态 + 变更规模摘要、QA/AI/DITA-OT 质量信号、审阅人 + 更新时间、合法动作 |
| **后端数据增强策略** | **扩展 `GET /files` + 新增 `GET /files/preview` & `GET /changes` 只读接口 + 进程内 LRU 缓存** | 零 DB Schema 迁移；以不可变 Git `blobHash` / `commit` 为缓存键缓存 `<title>` 与 `S0→S1` 变更计数，源/目标变化自动失效 |
| **宽屏默认态与改版范围** | **≥1280px 默认展开右侧面板并预选首条待处理文件**；同步重构**文件 / 队列 / 术语库 / 设置**全部 4 个 Tab | 首屏即呈现高价值信息，同时保证翻译中心全站视觉密度与主从交互体验一致 |

---

## 3. 总体信息架构

```mermaid
flowchart TB
  subgraph TopShell["翻译中心顶栏 & 语言对页眉（TranslationCenterPage）"]
    Header["顶栏：返回编辑器 | 翻译中心 · 手册名 | 4-Tab 切换（文件 / 队列 / 术语库 / 设置）| 刷新 / 身份切换"]
    Masthead["语言对页眉：zh-CN → en-US · 分支 · 同步进度 | 健康信号胶囊（质量告警 N · 源文新增提交 +M）| 打开编辑器 · 添加语言"]
  end

  subgraph Workspace["主工作区（Master-Detail 统一容器）"]
    LeftRail["左侧：语言血缘栏<br/>（单目标语自动 48px 竖条；多目标语 200-240px 树）"]

    subgraph FilesTab["Tab 1：文件工作台（TranslationFilesTab）"]
      StageCards["紧凑态势带：5 个可点击阶段卡（待处理 / 翻译中 / 待审校 / 待签入 / 已同步）+ 全部重置 + ?说明"]
      ActionBand["下一步行动条（TranslationScenarioBanner，含运行中 SSE 进度）"]
      Toolbar["工具栏：全选 | 文档/图片/配置 Scope | 分组（按阶段 / 按目录）| 质量告警筛选 | 审阅人 | 搜索（路径+标题）"]
      Ledger["中间 5 列高密度台账<br/>1. 勾选 + 图标/标题/路径/标签<br/>2. 细分状态 + 变更摘要（+2 ~3 -1 / 复用·新翻）<br/>3. 质量信号（QA / AI审校 / DITA-OT）<br/>4. 审阅人 + 更新时间<br/>5. 主动作 + ⋯菜单"]
      Inspector["右侧可折叠快速阅览与变更洞察面板<br/>（≥1280px 默认展开，↑/↓ 切行）<br/>• Tab A：变更点（S0→S1 增量句段 + Git 提交时间线）<br/>• Tab B：双语快览（DitaInlineRenderer 文档顺序对照）<br/>• Tab C：质量与详情（QA / AI / DITA-OT 明细 + 锁/水印）<br/>• 图片类：源/目标并排对比 | 结构类：重命名/删除说明<br/>• 底部：当前合法工作流动作 + 打开完整审校"]
    end

    SourceChanges["右侧滑出抽屉：源手册近期变更（TranslationSourceChangesDrawer）<br/>展示自上次同步以来的源文 Commits 及受影响文件，点击直达对应行与快览"]
  end

  TopShell --> Workspace
  Ledger <-->|"行选中 / ↑↓ 切换"| Inspector
  Masthead -->|"点击「源文新增提交」"| SourceChanges
  SourceChanges -->|"点击受影响文件"| Ledger
```

---

## 4. 非破坏性工程红线

1. **严格只读边界（Phase 13）**：所有新增与扩展的 `GET` 接口必须使用 `ensureWorktree(..., { createIfMissing: false })`，绝不隐式创建分支或 worktree，绝不修改共享 `workDir` 或 SQLite 水印；资源预览 URL 必须携带 `manualId`、`branch`、`path`、`userId`，确保个人草稿图片仅对拥有者可见。
2. **向后兼容契约**：`TranslationFileStateView` 新增字段（`sourceTitle?`、`changeSummary?`、`qualitySummary?`）均为可选字段；URL 路由契约 `?branch=&link=&tab=`、`VITE_STATIC_DEMO` 离线降级与既有 `translation-workflow.ts` 合法动作矩阵保持完全兼容。
3. **同构与 DOM 检查规范**：XML `<title>` 解析与句段提取严禁使用 `instanceof slimdom.*`，统一使用 `node.nodeType` 常量检查；`@dita/core` 保持零 `node:*` 导入。
4. **双语零硬编码**：全部新增 UI 文案严格成对写入 `apps/web/src/i18n/messages/zh-CN/translation.ts` 与 `en/translation.ts`，通过双语 key 对称校验。

---

## 5. 分模块详细实施方案

### 5.1 Module 1：后端只读数据增强与预览接口（`apps/api`）

#### 5.1.1 Git 区间查询增强（`apps/api/src/modules/git/git-manager.ts`）
新增两个纯只读方法：
- `logRange(workDir, { from?, to?, path?, limit? }): Promise<GitCommitEntry[]>`：执行 `git log [--max-count=N] [from..to] [-- path]`，当 `from` 不可达或仓库无提交时安全降级返回 `[]`。
- `countCommitsBetween(workDir, from, to = 'HEAD'): Promise<number>`：执行 `git rev-list --count <from>..<to>`，计算源分支相对于同步水印的新增提交数。

#### 5.1.2 服务端契约扩展（`apps/api/src/modules/translation/types.ts`）
向 `TranslationFileStateView` 追加可选字段，并定义预览与源文变更响应类型：

```ts
export interface TranslationFileChangeSummary {
  kind: 'untranslated' | 'source_delta' | 'translated' | 'structural';
  totalSegments?: number;
  unchangedSegments?: number;
  modifiedSegments?: number;
  addedSegments?: number;
  deletedSegments?: number;
  structuralDivergence?: boolean;
  reusedSegments?: number;
  translatedSegments?: number;
  modeUsed?: string | null;
}

export interface TranslationFileQualitySummary {
  qaErrorCount: number;
  qaWarningCount: number;
  qaRepairedCount: number;
  aiReviewVerdict: TranslationAiReviewReport['verdict'] | null;
  aiReviewErrorCount: number;
  aiReviewWarningCount: number;
  ditaOtStatus: TranslationDitaOtStatus | null;
  ditaOtErrorCount: number;
  ditaOtWarningCount: number;
  hasFailure: boolean;
  errorSnippet: string | null;
}

export interface TranslationFileStateView {
  // ...保留全部既有字段
  sourceTitle?: string | null;
  changeSummary?: TranslationFileChangeSummary | null;
  qualitySummary?: TranslationFileQualitySummary | null;
}

export interface TranslationPreviewSegment {
  segmentId: string;
  elementTag: string;
  elementId: string | null;
  structuralPath: string;
  changeKind: string; // 'unchanged' | 'modified' | 'added' | 'protected'
  protected: boolean;
  protectedReason: string | null;
  attributeName?: string | null;
  prevSourceXml: string | null;
  prevSourceText: string | null;
  currSourceXml: string;
  currSourceText: string;
  targetXml: string | null;
  targetText: string | null;
  qaIssues: TranslationQaIssue[];
  aiIssues: TranslationAiReviewIssue[];
}

export interface TranslationFilePreviewPayload {
  file: TranslationFileStateView;
  mode: 'active_item' | 'checked_in_item' | 'source_delta' | 'untranslated' | 'asset' | 'structural';
  sourceTitle: string | null;
  targetTitle: string | null;
  changeStats: {
    total: number;
    unchanged: number;
    modified: number;
    added: number;
    deleted: number;
    protected: number;
    reused: number;
    translated: number;
  };
  segments: TranslationPreviewSegment[];
  deletedSegments: DeletedTranslationSegment[];
  commits: GitCommitEntry[];
  qaReport: TranslationQaReport | null;
  aiReview: TranslationAiReviewReport | null;
  ditaOtReport: TranslationDitaOtItemReport | null;
  lock: TranslationLockInfo | null;
  assetPreview?: {
    sourceUrl: string;
    targetUrl: string | null;
    sourceBytes: number | null;
    targetBytes: number | null;
    localizedOverride: boolean;
    isSvg: boolean;
  } | null;
  metadataDiff?: string | null;
}

export interface TranslationSourceChangeCommit {
  hash: string;
  shortHash: string;
  authorName: string;
  date: string;
  message: string;
  affectedFiles: Array<{
    path: string;
    changeType: 'A' | 'M' | 'D' | 'R';
    fileKind: TranslationFileKind | null;
    translationStatus: TranslationFileStatus | null;
  }>;
}

export interface TranslationSourceChangesPayload {
  linkId: string;
  sourceBranch: string;
  sourceHead: string | null;
  baseCommit: string | null;
  commitsAhead: number;
  commits: TranslationSourceChangeCommit[];
}
```

#### 5.1.3 新增只读预览与变更洞察服务（`apps/api/src/modules/translation/preview-service.ts`）
独立服务类 `TranslationPreviewService`，避免 `sync-service.ts` 职责膨胀：
1. **DITA `<title>` 提取与有界 LRU 缓存**：基于 `@dita/core` `parseXml` 与 `node.nodeType === 1` 提取文档首层 `<title>` 文本，按不可变 `sourceBlobHash` 缓存（上限 2000 条）。
2. **列表富化（`enrichFileStates`）**：
   - 直接从已加载的 `activeItem` / `checkedInItem` 投影 `qualitySummary` 与 `translated` 类 `changeSummary`（零额外 Git 读取）。
   - 对 XML 文件批量补齐 `sourceTitle`（命中 `blobHash` 缓存即 O(1) 返回）。
   - 对 `outdated` XML 文件运行 `@dita/core` `planIncrementalTranslation(S0, S1, T0)` 提取 `stats`，缓存键 `${lastSourceCommit}:${sourceBlobHash}:${targetBlobHash}`；对 `untranslated` 提取 `extractTranslatableSegments(S1).length`，缓存键 `untranslated:${sourceBlobHash}`；设单次未命中并发上限，确保大手册响应稳定。
3. **单文件快速阅览（`getFilePreview(linkId, sourcePath, currentUserId)`）**：
   - `activeItem` / `checkedInItem` 可用时：解析 `segmentsJson`、`qaReportJson`、`aiReviewJson`、`ditaOtReportJson`，并附 `git.logRange(sourceWorkDir, { from: prevSourceCommit, to: sourceCommit ?? 'HEAD', path: sourcePath, limit: 10 })`。
   - `outdated` 且无活跃审校项时：读取 `S0`（`lastSourceCommit`）、`S1`（源 `HEAD`）、`T0`（目标 `HEAD`），运行 `planIncrementalTranslation(S0, S1, T0)` 返回逐段 `prevSourceXml` / `currSourceXml` / `prevTargetXml` / `changeKind` + `deletedSegments` + 区间提交列表。
   - `untranslated` XML：提取源句段列表与近期提交。
   - `asset`：返回源/目标 `/api/assets/raw?manualId=...&branch=...&path=...&userId=...` 预览地址、文件大小、`isSvg` 与 `localizedAssetOverride`。
   - `structure`（`ditaval` / `source_renamed` / `source_deleted` / `outdated_metadata_only`）：返回 `git.diffFile` 截断摘要、`renamedFromPath` 与关联提交。
4. **源手册近期变更（`getSourceChanges(linkId, limit)`）**：
   - 取 `lastScannedSourceCommit`（或存在未同步行时取最早的 `lastSourceCommit`）至源 `HEAD` 的区间提交，通过 `git.logRange` + `git.commitChangedFiles` 聚合每条 commit 受影响的跟踪文件及其当前翻译状态。

#### 5.1.4 路由与装配（`apps/api/src/modules/translation/routes.ts`、`sync-service.ts`、`apps/api/src/server.ts`）
- 扩展 `GET /api/translation/links/:linkId/files` 响应为 `{ files, counts, sourceChangesAhead }`，且 `q` 参数同时匹配 `sourcePath`、`targetPath` 与 `sourceTitle`。
- 新增只读路由（全部角色含 `viewer` 可访问）：
  - `GET /api/translation/links/:linkId/files/preview?path=<sourcePath>`
  - `GET /api/translation/links/:linkId/changes?limit=20`

---

### 5.2 Module 2：前端 API、Store 与纯工作流投影（`apps/web`）

1. **`apps/web/src/services/translation-api.ts`**：
   - 同步新增全部 TypeScript 契约。
   - 新增 `fetchTranslationFilePreview(linkId, sourcePath)` 与 `fetchTranslationSourceChanges(linkId, limit?)`。
2. **`apps/web/src/store/translation-store.ts`**：
   - 新增状态切片：`sourceChangesAhead`、`filePreview` / `filePreviewPath` / `filePreviewLoading` / `filePreviewError`、`sourceChanges` / `sourceChangesLoading` / `sourceChangesError`。
   - `loadFilePreview` 内置单调递增请求序号（request token），在用户快速连按 `↑`/`↓` 切行时自动丢弃过期响应，杜绝竞态错位。
   - 写操作（扫描/入队/应用草稿/签入/同步图资/迁移重命名/指派审阅人）刷新列表后，若右侧预览面板处于开启状态且目标行仍存在，自动静默刷新当前预览。
3. **`apps/web/src/translation/translation-workflow.ts`**（纯函数，全单测覆盖）：
   - `FileGroupingMode = 'stage' | 'folder'` 与 `groupFilesByFolder(files)`（按目录前缀归组，含组内总数与待处理数）。
   - `hasQualityAlert(file)` 与 `countQualityAlertFiles(files)`（统一判定 QA error/warning、AI `revise`/`error`、DITA-OT `failed` 或任务 `failed`）。
   - `computeTodoSubCounts(files, scope)`（细分待处理中的未翻译、源文已更新、结构变动数量）。
   - `pickDefaultInspectedPath(files, scope)`（宽屏默认预选优先级：`in_review` > `draft_ready` > `outdated` > `untranslated` > 首行）。

---

### 5.3 Module 3：翻译中心壳层与文件分屏工作台（`apps/web/src/translation/`）

#### 5.3.1 壳层页眉与态势胶囊（`TranslationCenterPage.tsx`）
- 页眉在既有语言对标题（`zh-CN → en-US`）、手册名、分支、同步进度基础上，新增两枚态势胶囊：
  - **质量告警胶囊**（有告警时显示）：点击切到「文件」Tab 并启用「仅看质量告警」筛选。
  - **源文新增提交胶囊**（`sourceChangesAhead > 0` 时高亮，否则显示「查看源文变更」）：点击打开 `TranslationSourceChangesDrawer`。
- 主容器切换为 `min-h-0 flex-1 overflow-hidden` 视口锁定工作台模式，确保文件列表与右侧预览面板各自独立滚动。

#### 5.3.2 阶段筛选卡带（`TranslationPipelineBar.tsx`）
- 将 6px 无文字比例细条升级为 **5 张紧凑可点击阶段筛选卡**（`待处理`、`翻译中`、`待审校`、`待签入`、`已同步`）：
  - 每卡显示阶段圆点 + 阶段名 + `tabular-nums` 大号计数 + 底部 3px 占比微条 + 副标签（如待处理卡显示 `未翻 N · 更新 M`）。
  - 点击卡片切换该阶段筛选（再次点击或点右侧「全部 N」复位），保留 `?` 阶段图例弹层与既有 `data-testid="translation-pipeline-*"` 契约。
  - `<900px` 收拢为紧凑横向滚动胶囊。

#### 5.3.3 5 列高密度台账与分屏工作台（`TranslationFilesTab.tsx`）
- **工具栏**：全选 | Scope 切换（文档/图片/配置）| 分组切换（`按阶段` / `按目录`）| `质量告警` 快捷开关（带计数）| 审阅人筛选 | 搜索（匹配路径 + DITA 标题）| 右侧面板开关按钮（`localStorage` 记忆偏好）。
- **显式粘性表头 + 5 列高密度行**：
  1. `22px` 复选框（`stopPropagation`，不影响右侧当前预览行）。
  2. **文件 / 标题**（`minmax(220px, 1.4fr)`）：类型图标 + DITA `<title>`（主行）+ mono `sourcePath`（副行；无标题时主行显示路径）+ 语义标签（非 topic 类型、`重命名自 …`、他人草稿属主、需人工复核）。
  3. **状态与变更**（`minmax(140px, 0.9fr)`）：细分状态胶囊（准确区分 `未翻译` / `待更新` / `仅元数据` / `已重命名` / `已删除` / `待审校` / `待签入` / `已同步`）+ 变更摘要（`outdated` 显示 `+A ~M -D 句段`，`untranslated` 显示 `共 N 句段`，审校/签入/已同步显示 `复用 X · 新翻 Y`）。
  4. **质量信号**（`120px`，中屏开抽屉时自适应 `84px` 紧凑徽标）：QA 报错/警告、AI 审校 verdict、DITA-OT 状态，无信号显示 `—`。
  5. **审阅人 / 更新**（`124px`）：内联审阅人下拉 + 相对时间副行（`formatRelativeTime`）。
  6. **操作**（`104px`）：单行合法主动作按钮 + `⋯` 更多菜单。
- **交互与键盘导航**：
  - 单击行切换右侧快览目标（淡蓝聚焦环 `bg-blue-50/70 ring-1 ring-inset ring-blue-200`，与多选勾选分离）；双击行或点击主动作进入全屏 `BilingualReviewPage`。
  - 支持 `ArrowDown` / `ArrowUp` 连续切行、`Enter` 进入全屏审校、`Escape` 关闭抽屉。
- **响应式行为**：
  - `≥1280px`：默认展开右侧固定分屏面板并预选 `pickDefaultInspectedPath(files, scope)`（尊重用户显式收起偏好）。
  - `901px–1279px`：右侧面板默认收起，点击行时以覆盖抽屉（slide-over）滑出，不挤压 5 列表格。
  - `≤900px`：保留双行紧凑卡片，点击卡片弹出全宽抽屉快速阅览。

#### 5.3.4 右侧快速阅览与变更洞察面板（`TranslationFileInspectorDrawer.tsx`）
可折叠、可拖拽调宽（默认 `460px`，范围 `360px–680px`）：
- **顶部锚点**：上一行 / 下一行按钮（含 `↑`/`↓` 提示）、关闭按钮、DITA 标题 + 可复制路径、细分状态胶囊、审阅人快速指派下拉、核心句段统计条。
- **XML 文件三子 Tab**：
  - **变更点（Changes）**（`outdated`/`in_review`/`draft_ready` 默认）：仅列出 `added` / `modified` / `deleted` 句段卡片，展示 `<elementTag>`、原源文 `S0` → 新源文 `S1` 对比与当前译文（复用 `DitaInlineRenderer`），下方附源文 Git 提交时间线（短哈希、提交信息、作者、时间）。
  - **双语快览（Bilingual）**（`untranslated`/`synced` 默认）：按文档顺序只读呈现源/译对照卡片（复用 `DitaInlineRenderer`），支持「全部 / 仅变更 / 仅告警」句段切换。
  - **质量与详情（Quality & Meta）**：确定性 QA 问题清单、独立 AI 审校结论与逐条建议、DITA-OT 严格校验诊断、Phase 13 检出锁/草稿属主及源/目标 commit 水印。
- **图片资源（Asset）**：源图 vs 目标图并排对比卡片（经 `/api/assets/raw` 加载并携带 `userId`）、尺寸/字节信息、`localizedAssetOverride` 与 SVG 本地化提示、近期提交。
- **结构/配置变更（Structure）**：路径重命名映射、删除影响说明或元数据统一 Diff 块。
- **底部粘性动作条**：复用 `getRowMenuActions(file)` 渲染当前合法主/次动作与「打开完整双语审校」。

#### 5.3.5 源手册近期变更抽屉（`TranslationSourceChangesDrawer.tsx`）
- 展示 `baseCommit..sourceHead` 区间提交清单，每条提交展开受影响文件及其当前翻译状态。
- 顶部提供「立即检查源手册更新」（触发 `scanLink`）；点击任意受影响文件自动定位台账行并打开右侧 `TranslationFileInspectorDrawer`。

---

### 5.4 Module 4：队列 / 术语库 / 设置三 Tab 重构与国际化（`apps/web`）

1. **任务队列（`TranslationQueueTab.tsx`）**：
   - **左栏（260px）**：任务历史列表新增状态筛选（全部 / 运行中 / 含错误），任务卡补充模式、耗时与 DITA-OT 状态点。
   - **中栏**：新增任务级 KPI 汇总条（总进度、0-token 复用率、QA/AI 审校通过率、DITA-OT 严格门禁摘要）+ 明细筛选胶囊（全部 / 失败 / 有质量告警 / 待审校）。
   - **右栏（360px 可折叠详情面板）**：选中任务项后完整展示错误/警告日志堆栈（替代原表格内窄滚动框）、三道质量门禁详情、审阅人指派与「打开审校」。
2. **手册术语库（`GlossaryWorkspacePanel.tsx`）**：
   - **左栏（230px）**：分组区分「手册专属」与「全局」术语库，带启用开关与词条计数。
   - **中栏**：增加「目标语言筛选」（在翻译中心内默认突出当前 `targetLang` 译文，其余语种折叠为 `+N`）与「缺目标语译文」快捷筛选。
   - **右栏（320px 宽屏词条详情面板）**：选中词条后展示完整上下文、同义词、大小写/禁译规则、全语种译文与禁译词列表及快捷编辑按钮（同时兼容独立 `/glossaries` 页面）。
3. **翻译设置（`TranslationSettingsTab.tsx`）**：
   - 改为双栏结构（`lg:grid-cols-[minmax(0,1fr)_340px]`）：
     - **左主栏**：(a) 翻译引擎与增量策略卡（`segmentReuse`、`targetLocaleStyle` + 风格预设胶囊、`doNotTranslatePaths` 规则管理）；(b) 质量门禁与自动化流水线卡（三步流水线示意、`qaStrict`、`aiReviewEnabled`、`ditaOtStrictEnabled`、`maxQaRepairRounds` 0–3 选择器），附未保存状态提示与保存/重置条。
     - **右信息栏**：语言对绑定与血缘概览卡（源/目标手册、分支、同步率、下游派生语言与编辑器跳转）+ 独立玫红危险操作区（解除绑定及下游影响警告）。
4. **双语国际化（`zh-CN/translation.ts` & `en/translation.ts`）**：
   - 同步补齐全部新增 UI key，通过现有双语对称测试与硬编码中文检测。

---

## 6. 验收标准与测试计划

### 6.1 自动化测试
- **后端（`apps/api/test/translation-preview-and-changes.test.ts`）**：
  - `GET /files` 返回 `sourceTitle`、`changeSummary`、`qualitySummary`、`sourceChangesAhead`，验证 LRU 缓存命中与源/目标更新后自动失效。
  - `GET /files/preview` 覆盖 5 类模式（`outdated` 增量句段与 `deletedSegments` + commits、`in_review` QA/AI/DITA-OT、`untranslated`、`asset` 携带 `userId` URL、`structure` 变更说明），验证零副作用（不改 `workDir`、不隐式建分支）。
  - `GET /changes` 验证提交聚合、受影响文件状态映射与 `viewer` 只读权限。
- **前端（`translation-workflow.test.ts`、`translation-proof-ledger.test.ts`、`phase16-translation-ui.test.tsx`、新增 `translation-inspector-and-tabs.test.tsx`）**：
  - 覆盖双分组切换、质量告警筛选、阶段筛选卡、右侧面板默认展开与 `↑`/`↓` 防竞态切换、三子 Tab 渲染、源文变更抽屉联动跳转、以及队列/术语库/设置三 Tab 新布局与双语 key 对称性。
- **全仓门禁**：`pnpm -r build && pnpm -r typecheck && pnpm -r test` 全绿。

### 6.2 多视口视觉与交互验收
在 **1920×1080、1440×900、1024×900、900×820** 四个视口使用真实多状态语言对核验：
1. 1440/1920 首屏无大面积横向留白，阶段卡计数清晰，5 列表格展示标题/状态/变更句段数/质量信号，右侧面板默认展示首条待处理文件。
2. 选中 `outdated` 文件无需发起翻译即可看到 `S0→S1` 变更句段与源文提交；按 `↑`/`↓` 流畅巡检多个文件。
3. 源文变更抽屉点击受影响文件可精准定位并联动右侧快览；队列/术语库/设置三 Tab 宽屏布局协调且无横向溢出。
