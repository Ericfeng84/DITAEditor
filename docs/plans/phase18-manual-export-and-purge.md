# Phase 18 规划蓝图：管理员物理删除手册与多语言手册导出

> **状态**：✅ 已实现（`apps/api/src/modules/manuals/{manual-purge-service,manual-export-service}.ts`、`apps/api/src/modules/manuals/routes.ts`、`apps/web/src/workbench/{ManualCard,PurgeManualDialog}.tsx`、`apps/api/test/manual-lifecycle.test.ts`、`apps/web/test/phase18-manual-lifecycle.test.tsx`）  
> **上游架构基线**：[architecture-and-plan.md](../architecture-and-plan.md)（Phase 0–17 已完成）  
> **关联基线与 ADR**：[ADR 0001](../adr/0001-manual-as-independent-workspace.md)、[ADR 0004](../adr/0004-baseline-and-draft-overlay.md)、[ADR 0005](../adr/0005-paired-manuals-translation-model.md)、[versioning-model.md](../design/versioning-model.md)  
> **目标形态**：在工作台首页补齐「移出工作台」之外的**管理员物理删除**能力，并允许任意成员把**整本手册及其完整语言家族**导出为 DITA 源文件 ZIP

---

## 1. 背景与目标

Phase 10 引入手册工作台时，`DELETE /api/manuals/:id` 被明确定义为**安全移除**：只删除 `manuals` 登记并写入隐藏记录，绝不删除磁盘目录与 Git 仓库。Phase 13 又把未签入改动隔离到个人草稿叠加层，Phase 16 让每种语言成为独立手册并组成语言家族。

随着团队实际使用，出现两类新的运维诉求：

1. **真正清理废弃手册**：管理员需要删除测试手册、废弃项目或搬迁后的旧目录，连同其分支 worktree、锁、草稿、发布产物、翻译关联与术语库配置一起清理，而不是只从工作台隐藏。
2. **跨成员导出**：成员需要把其他同事创建的手册带走做备份、离线审阅、迁移或交付。导出必须覆盖整本手册的**全部语言版本**，而不是只导出当前打开的那一种语言。

Phase 18 在不破坏以下不变量的前提下补齐这两项能力：

- **标准 DITA XML 是唯一真相源**：导出只打包标准 DITA 源文件，不做任何 XML 改写。
- **Phase 13 干净基线**：导出读取 Git `HEAD` 基线，任何人的未签入草稿都不会进入导出包，也不会被导出行为推进或清除。
- **零 XML / Git 元数据污染**：导出与物理删除都只读写文件系统与 SQLite 运维数据，不向 DITA 文档写入任何标记。
- **语言家族模型**：导出按 `translation_links` 解析整个连通语言家族；物理删除清理引用该手册的翻译链接，不静默留下悬挂关系。

---

## 2. 已确认的设计决策

| 维度 | 已确认决策 | 明确不做（Non-Goals） |
| :--- | :--- | :--- |
| **物理删除权限** | 仅 `admin`。`writer` / `viewer` 一律 `403`；内置示例手册（`isBuiltin = 1`）不可物理删除 | 不把物理删除下放给手册创建者；不删除内置示例手册 |
| **物理删除语义** | 删除登记、磁盘目录、`.git`、全部分支 worktree、锁、草稿、发布任务与产物、导入暂存、翻译关联、手册级术语库等关联数据 | 不提供回收站 / 延迟删除 / 恢复入口；不做软删除标记 |
| **外部接入目录** | 默认拒绝删除工作区外目录；管理员必须在二次确认中额外勾选「允许删除工作区外目录」并输入手册名 | 不允许通过普通「移出工作台」删除任何目录 |
| **删除时的并发数据** | 二次确认后级联清理其他成员的检出锁与未签入草稿；运行中的发布 / 导入任务先取消并等待退出 | 不在有运行中任务且无法停止时强行删除 |
| **导出内容** | 仅 DITA 源文件（`.dita` / `.ditamap` / `.bookmap` / `.ditaval` / 图片等），不运行 DITA-OT | 不直接导出 HTML5 / PDF 成品；不做在线预览 |
| **导出基线** | 各语言版本均读取对应分支的 Git `HEAD`；非 Git 手册退化为复制当前工作目录（Phase 13 下磁盘仍是干净基线） | 不导出任何人的未签入草稿；Git 手册不导出未跟踪文件 |
| **导出语言范围** | 整个语言家族：基础语言 + 所有译文版本，按语言分目录 | 不把同一手册的多个普通分支误当成多语言版本 |
| **导出权限** | 所有角色（含 `viewer`）均可导出任意成员创建的手册 | 不按 `createdBy` 限制导出；不要求先打开或检出 |
| **压缩包格式** | 服务端生成 ZIP，按「手册名根目录 / 语言目录」组织，并包含 `manifest.json` | 不引入第三方压缩依赖；不把整包读入内存 |

---

## 3. 术语

| 中文 | 英文 | 定义 |
| :--- | :--- | :--- |
| 移出工作台 | Remove from Workbench | 仅删除 `manuals` 登记并写隐藏记录；磁盘目录、Git 仓库与关联数据保留。现有 `DELETE /api/manuals/:id` 语义不变 |
| 物理删除 | Purge Manual | 管理员显式操作，删除手册目录、仓库、worktree 及全部关联运维数据，不可恢复 |
| 手册导出 | Manual Export | 把整本手册（含语言家族）的 DITA 源文件基线打包为 ZIP |
| 语言家族 | Language Family | 通过 `translation_links` 连通的一组手册，每种语言对应一个独立手册与分支 |

---

## 4. REST API 契约

### 4.1 物理删除预览

```text
GET /api/manuals/:id/purge-preview
权限：admin
```

返回删除影响面，供前端二次确认弹窗展示；**只读，不做任何删除或取消操作**。

建议响应：

```json
{
  "manual": {
    "id": "…",
    "name": "产品使用手册",
    "rootDir": "/data/.dita-workspaces/product-manual",
    "isBuiltin": false,
    "exists": true
  },
  "canPurge": true,
  "blockedReason": null,
  "externalPath": false,
  "paths": {
    "rootDir": "/data/.dita-workspaces/product-manual",
    "worktreesRootDir": "/data/.dita-workspaces/git-worktrees/product-manual-…",
    "publishJobDirs": ["/data/.dita-workspaces/publish/jobs/…"]
  },
  "counts": {
    "activeAssignments": 2,
    "assignments": 7,
    "fileLocks": 1,
    "drafts": 4,
    "draftOwners": [{ "userId": "u-writer-lin", "displayName": "林可欣", "count": 3 }],
    "publishJobs": 5,
    "runningPublishJobs": 0,
    "ingestJobs": 1,
    "translationLinks": 2,
    "glossaries": 1,
    "aiUsageLogs": 12
  }
}
```

`blockedReason` 取值：

| 值 | 含义 |
| :--- | :--- |
| `builtin` | 内置示例手册禁止物理删除 |
| `unsafePath` | 目录为文件系统根、用户 home、数据根祖先等绝对禁止路径 |
| `externalPath` | 工作区外目录，需要管理员显式勾选 `allowExternalPath` |
| `runningJobs` | 运行中的发布 / 导入任务无法取消，暂不能删除 |

### 4.2 物理删除

```text
POST /api/manuals/:id/purge
权限：admin
```

请求体：

```json
{
  "confirmName": "产品使用手册",
  "allowExternalPath": false
}
```

- `confirmName` 必须与手册名（`trim()` 后）完全一致，否则 `400 manuals.purgeConfirmMismatch`。
- `allowExternalPath` 仅在工作区外目录时为必填 `true`；否则 `409 manuals.purgeExternalPath`。
- 内置手册返回 `403 manuals.builtinNotRemovable`。
- 成功返回最新手册列表与清理摘要：

```json
{
  "removed": "manual-id",
  "purged": true,
  "warnings": [],
  "manuals": []
}
```

### 4.3 手册导出

```text
GET /api/manuals/:id/export
权限：所有角色（admin / writer / viewer）
```

- 不校验 `createdBy`，允许导出其他成员的手册。
- 响应：

```text
Content-Type: application/zip
Content-Disposition: attachment; filename="…-20261130-1530.zip"
```

- 前端不能用普通 `<a href>` 直接下载（无法携带 `x-dita-user-id`），必须通过 `fetch` 携带身份头取得 blob，再用 `<a download>` 触发保存。
- 服务端先生成临时 ZIP 文件，再以流式响应返回；响应结束或失败后清理临时目录。
- 手册目录缺失、语言家族没有任何可导出版本或基线为空时返回 `409 manuals.exportEmpty`，不生成空 ZIP。

---

## 5. 物理删除设计

### 5.1 关联数据清理矩阵

| 数据 | 键 | 处理 |
| :--- | :--- | :--- |
| 手册目录与 `.git` | `manuals.root_dir` | 删除（外部目录需显式授权） |
| 分支 worktree | `worktreesRootDir/<basename>-<repoId>/` | 先 `git worktree remove --force`，再清理目录与 `git worktree prune` |
| `manuals` | `id` | 删除登记 |
| `repositories` | `root_dir` | 删除仓库登记 |
| `topic_assignments` | `manual_id` | 删除全部历史与活跃委派 |
| `file_locks` | `project_id` | 删除全部检出锁 |
| `working_drafts` | `project_id` | 删除草稿行，并删除 `draftAssetsRootDir` 中对应 `asset_blob_path` |
| `lock_backups` | `project_id` | 删除管理员强制解锁备份 |
| `version_audit_logs` | `project_id` | 删除版本审计记录 |
| `publish_jobs` | `project_id` | 删除发布记录与 `<publishRoot>/jobs/<jobId>` 产物 |
| `manual_publish_profiles` | `manual_id` | 删除 HTML5 / PDF 主题默认配置 |
| `ai_usage_logs` | `project_id` | 删除 AI 调用审计 |
| `ingest_jobs` | `project_id` 或 `created_manual_id` | 删除导入记录与 ingest staging 目录 |
| `translation_links` | `source_manual_id` / `target_manual_id` | 删除关联链接 |
| `translation_file_states` | `link_id` | 按被删链接级联删除 |
| `translation_jobs` / `translation_items` | `link_id` | 按被删链接级联删除 |
| `glossaries` | `manual_id` | 删除手册级术语库；级联删除 `glossary_terms` / `glossary_translations` |
| `workspaces.json` | 绝对路径 | 彻底移除登记（不是写隐藏 tombstone），确保同一路径可重新接入 |

> 不新增数据库表或列；不需要迁移。物理删除只执行删除与查询。

### 5.2 路径安全

执行前必须完成以下校验，全部通过才允许删除目录：

1. 使用 `realpath` 解析符号链接，拒绝路径穿越。
2. 拒绝文件系统根目录（`path.parse(p).root === p`）。
3. 拒绝当前用户 home 目录。
4. 拒绝是 `importsRootDir`、`defaultRootDir`、`worktreesRootDir`、`publishRootDir` 的祖先目录。
5. 工作区外目录必须同时满足：
   - 管理员显式传入 `allowExternalPath: true`；
   - 目录内 `.git/ditaeditor-id` 与目标手册 id 匹配。
6. 目录已缺失时允许只清理数据库残留；`.git` 缺失但目录在工作区内时按普通目录处理。

### 5.3 执行顺序

```text
校验管理员 / 内置 / confirmName / 路径
  ↓
取消并等待该手册的发布与导入任务
  ↓
移除全部 Git worktree 并 prune
  ↓
把手册根目录原子改名到 <importsRoot>/.trash/<manualId>-<timestamp>
（外部目录 / 跨卷时退回同卷父目录的 .ditaeditor-trash-<manualId>-<timestamp>）
  ↓
SQLite 事务删除关联表
  ↓
删除草稿 blob、发布产物、ingest staging
  ↓
删除 quarantine 目录
  ↓
移除 workspaces.json 登记
  ↓
resolver.invalidateManual(id)
  ↓
返回最新手册列表
```

- 运行中的发布 / 导入任务无法停止时返回 `409`，不做任何删除。
- 非关键清理失败（例如某个历史发布目录已被外部删除）写入 `warnings`，不阻断手册删除。
- 如果 SQLite 事务失败，必须把 quarantine 目录恢复回原路径后再返回错误，避免出现「目录已消失但登记还在」的半删除状态。
- quarantine 优先放在 `<importsRoot>/.trash/`；外部目录与数据根不在同一文件系统时，退回其同卷父目录下的 `.ditaeditor-trash-<manualId>-<timestamp>`，保证重命名是原子操作。
- `resolver.invalidateManual()` 必须清除该手册所有缓存会话与默认分支记忆；其他浏览器标签页后续请求会得到 `404 manuals.notFound`。

### 5.4 删除后的跨手册影响

- 删除语言家族中的任意一本手册，都会移除引用它的 `translation_links`；其余语言版本保留，但会变成孤立的家族根或普通手册。
- 预览接口必须明确展示「将断开 N 条翻译关联」，避免管理员误删源语言后才发现译文失去上游。
- 物理删除不会修改其他手册的 DITA 文件或 Git 历史。

---

## 6. 手册导出设计

### 6.1 语言家族解析

- 通过 `TranslationLinkService.listLinks({ manualId })` 取得该手册所在的整个连通语言家族。
- 从入口手册沿 source 链接向上追溯，找到家族根；再按 `targetLang` 深度优先展开全部译文版本。
- 入口本身即使是译文，导出包仍以家族根作为基础语言，不把译文误当基础版本。
- 没有翻译关联时退化为单手册导出。
- 每个版本记录：`lang`、`manualId`、`manualName`、`branch`、`role`、`progressPercent`。
- 同一语言在家族内只应出现一次；若历史数据出现重复，按 `linkId` 稳定去重，并在 `manifest.warnings` 记录。

### 6.2 压缩包结构

```text
产品使用手册-20261130-1530.zip
└── 产品使用手册/
    ├── manifest.json
    ├── zh-CN/
    │   ├── product.ditamap
    │   ├── concepts/...
    │   └── images/...
    ├── en-US/
    │   └── ...
    └── ar-SA/
        └── ...
```

`manifest.json` 建议结构：

```json
{
  "schemaVersion": 1,
  "generator": "DITAEditor",
  "exportedAt": "2026-11-30T15:30:00.000Z",
  "source": {
    "manualId": "…",
    "name": "产品使用手册",
    "lang": "zh-CN"
  },
  "editions": [
    {
      "lang": "zh-CN",
      "manualId": "…",
      "manualName": "产品使用手册",
      "branch": "main",
      "commit": "…",
      "role": "source",
      "fileCount": 42,
      "path": "zh-CN/",
      "progressPercent": null
    },
    {
      "lang": "en-US",
      "manualId": "…",
      "manualName": "Product User Guide",
      "branch": "main",
      "commit": "…",
      "role": "translation",
      "fileCount": 38,
      "path": "en-US/",
      "progressPercent": 92
    }
  ],
  "warnings": []
}
```

### 6.3 基线语义与文件过滤

- Git 手册：对每个版本执行 `git archive --format=tar <branch>` 解包到临时语言目录；返回并记录解析后的 commit SHA。Git 未跟踪文件不会进入导出包。
- 非 Git 手册：复制当前工作目录，排除 `.git`、`node_modules`、`dist`、`out`、`.turbo`、`publish`、`git-worktrees`、`.DS_Store` 与草稿资产目录。Phase 13 下磁盘目录本身即干净基线，因此这是该手册唯一可用的基线来源。
- 只导出基线文件：
  - 不包含任何人的 `working_drafts`；
  - Git 手册不包含未跟踪文件；
  - 不包含 `.git` 目录；
  - 不触发 DITA-OT。
- 基础语言导出失败则整体失败；某个译文版本分支缺失或为空时，跳过该版本并写入 `manifest.warnings`，不阻断其余语言。

### 6.4 临时目录与流式响应

- 临时目录建议放在 `<publishRoot>/exports/<uuid>/`，与发布产物同一数据根，便于统一清理。
- 先在临时目录物化 `<manual-name>/<lang>/...` 与 `manifest.json`，再生成 ZIP。
- ZIP 使用现有 store-only 写入逻辑（`createZipFromDirectory` 或等价实现），不新增压缩依赖。
- 响应使用 `createReadStream`，设置 `content-length` 与 `content-disposition`；响应关闭、出错或客户端断开时删除临时目录。

---

## 7. 前端交互设计

### 7.1 手册卡片菜单

`ManualCard` 的 `...` 菜单按角色与手册类型分层：

| 菜单项 | 可见条件 | 说明 |
| :--- | :--- | :--- |
| 导出（多语言 ZIP） | 所有角色、所有手册 | viewer 也能看到；导出他人手册不要求编辑权限 |
| 编辑信息 | `admin` / `writer` | 现有行为 |
| 归档 / 取消归档 | `admin` / `writer`，非内置 | 现有行为 |
| 从工作台移除 | `admin` 或创建者，非内置 | 现有行为，仅移除登记 |
| 彻底删除 | `admin`，非内置 | 红色危险项，与「移出工作台」用分隔线隔开 |

- 当前 `canManage` 只控制整个菜单是否渲染；需要拆分为「菜单可见」与「各菜单项可见」，保证 viewer 也能导出。
- 导出中显示 loading 并禁用重复点击；失败复用工作台错误横幅。

### 7.2 物理删除确认弹窗

新增 `PurgeManualDialog`，打开时请求 `purge-preview`：

1. 展示手册名称、目录路径与影响面统计。
2. 列出活动锁、草稿持有人、发布任务、翻译关联、委派任务数量。
3. 输入框要求完整输入手册名。
4. 工作区外目录额外显示勾选框：「我确认删除工作区外目录」。
5. 确认按钮在名称不匹配、存在阻断原因或未勾选外部目录时禁用。
6. 明确提示「此操作不可恢复；其他成员未签入的草稿与检出锁将一并清除」。

`blockedReason` 存在时只展示原因，不提供确认按钮。

### 7.3 导出下载

- `manuals-api.ts` 新增 `exportManual(id)`：携带 `x-dita-user-id`、`x-dita-locale` 与作用域头，读取 ZIP blob 与 `content-disposition` 文件名。
- `WorkbenchHubPage` 调用后创建 object URL 并触发 `<a download>`，随后释放 URL。
- 导出不需要 store 持久状态，但建议由 store 统一捕获错误，复用现有 `error` 横幅。

---

## 8. 国际化

前端在 `apps/web/src/i18n/messages/{zh-CN,en}/workbench.ts` 新增：

```text
workbench.export
workbench.exportHint
workbench.exporting
workbench.purge
workbench.purgeHint
workbench.purgeTitle
workbench.purgeWarning
workbench.purgeConfirmLabel
workbench.purgeConfirmPlaceholder
workbench.purgeConfirmButton
workbench.purgeExternalPath
workbench.purgeBlockedBuiltin
workbench.purgeBlockedUnsafePath
workbench.purgeBlockedRunningJobs
workbench.purgeImpactTitle
workbench.purgeImpactLocks
workbench.purgeImpactDrafts
workbench.purgeImpactPublishJobs
workbench.purgeImpactTranslationLinks
workbench.purgeImpactAssignments
```

后端在 `apps/api/src/i18n/messages.ts` 新增：

```text
manuals.adminOnlyPurge
manuals.builtinNotRemovable
manuals.purgeConfirmMismatch
manuals.purgeExternalPath
manuals.purgeUnsafePath
manuals.purgeRunningJobs
manuals.purgeFailed
manuals.exportFailed
manuals.exportEmpty
```

所有新增 key 必须同时提供 `zh-CN` 与 `en`，并通过 `i18n-parity` 门禁。

---

## 9. 测试矩阵

### 9.1 API

新增 `apps/api/test/manual-lifecycle.test.ts`：

1. **导出权限**：writer 创建的手册，viewer 也能导出；响应为 `application/zip` 且以 `PK` 开头。
2. **多语言导出**：创建源手册与译文手册并建立翻译链接，导出后 ZIP 包含基础语言与译文语言目录，`manifest.json` 的 editions 正确。
3. **基线隔离**：其他成员存在未签入草稿时，导出内容仍为 `HEAD`，草稿内容不出现。
4. **物理删除权限**：writer / viewer 返回 `403`；内置手册返回 `403`。
5. **确认校验**：`confirmName` 不一致返回 `400`；外部目录未授权返回 `409`。
6. **级联清理**：删除后目录、worktree、锁、草稿、发布任务与产物、翻译链接、术语库均清除；其他手册不受影响。
7. **登记清理**：删除后 `workspaces.json` 不再保留隐藏 tombstone，同一路径可重新登记。
8. **路径安全**：根目录、home、数据根祖先被拒绝；符号链接逃逸被拒绝。
9. **运行任务保护**：无法取消的运行中发布任务返回 `409`，手册不被删除。

### 9.2 Web

- `ManualCard`：viewer 能看到导出项但看不到编辑 / 归档 / 移除；admin 能看到彻底的删除项；内置手册不显示删除。
- `PurgeManualDialog`：名称不匹配时确认按钮禁用；影响面正确渲染；外部目录勾选框出现。
- 导出按钮触发 fetch + blob 下载，失败时展示错误横幅。
- `i18n-parity` 与 `no-hardcoded-cjk` 门禁通过。

### 9.3 验收命令

```bash
pnpm -r build && pnpm -r typecheck && pnpm -r test
```

---

## 10. 与现有不变量的关系

| 不变量 | 本阶段如何遵守 |
| :--- | :--- |
| 无损 XML 往返 | 导出只复制文件，不解析重写 XML；物理删除不修改任何保留手册的内容 |
| 最小 Git Diff | 不向 DITA 文件写入导出/删除标记；不提交任何自动生成文件 |
| Phase 13 干净基线 | 导出读取 `HEAD`；草稿只存在于 SQLite 与草稿资产目录，不会被导出 |
| 零 XML / Git 元数据污染 | 导出与删除均只操作文件系统与 SQLite 运维表 |
| 请求级手册隔离 | 删除只作用于目标手册；`ManualContextResolver` 失效该手册缓存，不影响其他手册 |
| 语言家族一致性 | 删除时清理翻译链接并提示影响；导出按家族展开，不把普通分支误当语言 |

---

## 11. 实施清单（已完成）

- [x] 新增 `manual-purge-service.ts`：预览、校验、级联清理、路径安全、quarantine 删除。
- [x] 新增 `manual-export-service.ts`：语言家族解析、按分支归档、ZIP 物化与临时目录清理。
- [x] `workspace-fs.ts` 新增 `removeRegistryEntry()` 彻底移除 `workspaces.json` 登记。
- [x] `DraftService` / `PublishService` / `IngestService` 新增按项目清理与取消等待能力。
- [x] `manuals/routes.ts` 接入 `purge-preview`、`purge`、`export`。
- [x] 前端新增导出 API、`PurgeManualDialog`、卡片菜单分层与 i18n。
- [x] 补齐 API `manual-lifecycle.test.ts` 与 Web `phase18-manual-lifecycle.test.tsx`。
- [x] 运行 `pnpm -r build && pnpm -r typecheck && pnpm -r test`（全绿；并行执行时 `phase16-translation-ui` 的 5s 超时为资源竞争导致的既有抖动，单独与顺序执行均通过）。

### 实施补充说明

- `purge-preview` 的 `blockedReason: 'externalPath'` 与 `canPurge: true` 同时返回：它是「需要额外勾选授权」的门禁，而不是硬拒绝；只有 `builtin` / `unsafePath` 使 `canPurge = false`。
- 新接口错误体统一为 `{ error }`，与工作台 `requestJson` 的解析约定一致；`GET /api/manuals` 的历史 `{ message }` 形态保持不变。
- 路径安全同时比较数据根的 `path.resolve` 与 `realpath` 拼写，避免 macOS `/var` → `/private/var` 将普通手册误判为工作区外目录。

---

## 12. 主要风险与应对

| 风险 | 场景 | 应对 |
| :--- | :--- | :--- |
| 误删工作区外目录 | 管理员物理删除通过「接入已有目录」绑定的外部路径 | 工作区外目录默认拒绝；必须显式勾选并校验 `.git/ditaeditor-id`；根目录 / home / 数据根祖先硬拒绝 |
| 删除时他人正在编辑 | 成员持有检出锁或有未签入草稿 | 预览列出持有人与数量；二次确认后级联清理；`resolver` 立即失效缓存会话 |
| 运行中发布任务争用目录 | 删除时 DITA-OT 仍在写发布目录 | 先取消并等待任务退出；无法停止时返回 `409`，不删除 |
| 翻译家族被拆散 | 删除源语言或中间语言手册 | 预览展示将断开的链接数量；其余语言版本保留为孤立版本 |
| 导出包含他人草稿 | 误把 `working_drafts` 内容写入压缩包 | 只使用 `git archive` / 磁盘基线；绝不读取草稿表或草稿资产目录 |
| 大手册导出阻塞进程 | 压缩与流式响应占用内存或临时磁盘 | 先落临时 ZIP 再流式返回；限制单次导出并发；响应结束立即清理 |
| 同名语言目录冲突 | 历史脏数据导致同一家族重复语言 | 按稳定规则去重并写入 `manifest.warnings`；不静默覆盖 |
