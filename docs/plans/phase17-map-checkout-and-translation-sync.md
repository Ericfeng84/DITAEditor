# Phase 17：Map 文件显式签出/签入闭环与翻译中心 Map 结构同步修复

> **状态**：✅ 已实现  
> **上游基线**：[architecture-and-plan.md](../architecture-and-plan.md)、[design/versioning-model.md](../design/versioning-model.md)、[plans/phase13-versioning-overlay.md](./phase13-versioning-overlay.md)、[plans/phase16-translation.md](./phase16-translation.md)、[plans/phase16-translation-center-ux.md](./phase16-translation-center-ux.md)、[plans/phase16-translation-lineage.md](./phase16-translation-lineage.md)  
> **覆盖范围**：`@dita/core` Map 结构指纹与 0-token 增量骨架同步；`@dita/api` 翻译水印一致性修复、活跃任务项作废机制与 `/api/git/commit` 联动；`@dita/web` Map 树 / Map 概览 / 子 Map 显式签出与签入 UI 闭环、中英双语 i18n 与全栈回归测试

---

## 1. 背景与根因诊断

在多语言手册日常协作中，「在源手册中新增一个 Topic 并挂载到 Map → 签入变更 → 在翻译中心同步并翻译目标语言」是最核心的增量维护链路。实际使用与本地工作区实测（`.dita-workspaces/dita-editor.sqlite`）暴露出**作者端**与**翻译端**两类断点：

### 1.1 作者端断点：Map 文件缺少显式签出 / 签入入口与可见状态
1. **左侧 Map 面板无锁状态与签出/签入操作**：[`MapTreePanel.tsx`](../../apps/web/src/map-tree/MapTreePanel.tsx) 顶栏仅提供「切换根 Map」与「源码」按钮。作者在 Map 树中新增/挂载/拖拽 Topic 时，[`ensureMapEditable()`](../../apps/web/src/store/editor-store/slices/map-tree.ts) 会静默自动签出 `.ditamap` 并写入内存缓冲区，但界面焦点随即切到新建 Topic，作者看不到 Map 已被签出、有未提交改动，也无法在 Map 面板直接执行**签出 / 签入 / 取消检出 / 释放锁 / 强制解锁**，导致经常只签入 Topic 而遗漏 Map，或不得不切到 XML 源码 / Git 面板单独处理。
2. **Map 概览视图缺失文档锁条与保存控件**：[`App.tsx`](../../apps/web/src/App.tsx) 中 `showDocumentBar` 错误地以 `!showVisualPane` 作为显示门禁。当打开 `.ditamap` 处于 `MapOverviewPane`（概览模式）时 `showVisualPane` 为 `true`，但 `MapOverviewPane` 又不像 `VisualEditor` 那样渲染 `LockStatusBar` 和 `SaveControls`，导致**已签出的 Map 在概览模式下完全没有签入、取消检出、释放锁和保存按钮**；且概览页的 Map 标题输入框未遵守 `readOnly` 锁门禁。
3. **内存态 Map 改动未激活「签入」按钮**：[`App.tsx`](../../apps/web/src/App.tsx) 的 `activeLockDirty` 仅检查磁盘已落盘的 `dirtyPathSet`（`gitStatus.dirtyFiles`），未纳入内存脏缓冲区 `dirtyPaths`（含 `mapBuffers`），即使 `gitStore.checkin()` 在提交前本就会自动落盘保存，按钮仍被误禁用。

### 1.2 翻译端断点：Map 结构变更漏检、水印污染与过时提案遮蔽
1. **根因 1 — Map 结构指纹缺失（误判为 `outdated_metadata_only`）**：
   - [`computeTranslatableDocumentFingerprint()`](../../packages/dita-core/src/translation/segment-extractor.ts) 仅对 `extractTranslatableSegments()` 提取的可译文本/属性段做哈希（对 `.ditamap` / `.bookmap` 仅含 `<title>` / `<navtitle>` / `<keywords>/<keyword>` / `@navtitle` / 根 `@title`）。
   - 当源 Map 发生**无 `navtitle` 变化的结构性编辑**（例如新增不带 `navtitle` 的 `<topicref href="topics/new.dita"/>`、增删/重排/嵌套 `<topicref>`/`<mapref>`/`<chapter>`/`<keydef>`/`<relrow>`、修改 `href`/`keys`/`keyref`/`keyscope`/`format`/`scope`/`processing-role`/`toc`/`chunk` 或条件过滤属性 `audience`/`product`/`platform`/`props`）时，指纹保持不变。
   - [`scanLink()`](../../apps/api/src/modules/translation/sync-service.ts) 将其误判为 `outdated_metadata_only`（仅元数据变更）并推进 `lastSourceCommit = sourceHead`；前端 [`translation-workflow.ts`](../../apps/web/src/translation/translation-workflow.ts) 随之将其移出「文档内容」标签页、禁止 AI 翻译，仅提供「标记已同步」——点击后目标 Map 从未写入新 `<topicref>` 即被标为 `synced`。
2. **根因 2 — 签入历史译文时水印被源 `HEAD` 污染（已在本地库 `zh-CN → en-US` 实证）**：
   - [`onTargetCheckinCommitted()`](../../apps/api/src/modules/translation/review-apply-service.ts) 在 AI 译文签入分支（`!isNonAiCheckin`）中，将 `lastSourceCommit` 与 `lastSourceTranslatableHash` 记为 `item.sourceCommit`（旧提交），却把 **`lastSourceBlobHash` 写成源仓库当前 `HEAD` 的 blob 哈希**，并将 `status` 无条件设为 `'synced'`。
   - 若上游在译文生成后已提交新 Map 变更（如本地库中 `7f21b2ca` 新增 `concept-i6bd.dita`），签入旧提案（`1d8ce70c`）会把新 `HEAD` blob 写入水印，后续每次 `scanLink()` 看到 `lastSourceBlobHash === sourceBlobHash` 即永久判定为 `synced`，彻底吞掉上游变更。
3. **根因 3 — 旧/重复的活跃 `translation_items` 未作废并遮蔽上游更新（已在本地库实证）**：
   - [`enqueueJob()`](../../apps/api/src/modules/translation/queue-service.ts) 对同一 `(linkId, sourcePath)` 再次入队时，未关闭同文件之前未签入的 `ready_for_review` / `in_review` 项；`onTargetCheckinCommitted()` 也只关闭 `approved_draft` 项，导致历史僵尸 `ready_for_review` 项残留。
   - [`scanLink()`](../../apps/api/src/modules/translation/sync-service.ts) 中 `if (activeStatus) status = activeStatus` 无条件优先生效，既会被历史僵尸项锁死在旧版 `in_review`，也会在**未经人工编辑的 `ready_for_review`** 提案过期（上游提交了新变更）时继续遮蔽 `outdated`。
   - 另：[`POST /api/git/commit`](../../apps/api/src/modules/git/routes.ts) 直接调用 `locks.checkin()` 但未触发 `onCheckin` 回调，缺少与 `POST /api/locks/checkin` 一致的下游翻译链路重扫。

---

## 2. 核心设计决策

| # | 维度 | 设计决策 | 理由 |
| :--- | :--- | :--- | :--- |
| **D1** | **Map 签出/签入交互位置** | **三处统一入口**：① 左侧 `MapTreePanel` 顶栏内置当前根 Map 紧凑锁状态与操作条 + `RootMapSwitcher` 锁图标；② 右键 `MapNodeContextMenu` 对 `mapref` 子 Map 提供签出/签入/取消检出/释放/强制解锁；③ 中心区 `MapOverviewPane` 与源码模式共享顶部文档栏（`LockStatusBar` + `SaveControls`） | 覆盖「边写 Topic 边改 Map 树」「打开 Map 概览/源码编辑」「管理子 Map」全部场景，且不挤占窄侧边栏 |
| **D2** | **内存脏态与签入联动** | `canCheckin` 统一采用 `dirtyPathSet.has(path) \|\| dirtyPaths.includes(path)`；从 Map 面板点「签入」打开统一 `CheckinDialog` 并预选当前 Map（同时保留个人其他草稿供一键原子提交） | `gitStore.checkin()` 已内置提交前自动保存脏缓冲，消除“明明改了 Map 却点不了签入”的割裂 |
| **D3** | **Map 结构指纹边界** | 对 DITA Map（`DITA_MAP_ROOT_TAGS` + `bookmap`），在 `computeTranslatableDocumentFingerprint()` 中合入**规范化结构签名**（结构元素拓扑 + 关键导航/引用/Key/条件属性），同时**继续忽略注释、排版空白与 `rev`/`id`/`xml:lang` 等纯编辑元数据** | 既能 100% 识别新增无 `navtitle` `<topicref>`、重排、删改 `href`/`keydef`/`reltable`/条件属性，又保留注释/排版/`rev` 变更判为 `outdated_metadata_only` 的设计契约 |
| **D4** | **纯结构 Map 变更的翻译与 0-token 同步** | 无 `navtitle` 变化的 Map 结构变更标记为 `outdated` 并留在「文档内容」待办；发起增量翻译时 `planIncrementalTranslation()` 复用全部未变文本段（**0 AI token**），`assembleTranslatedXml()` 直接以新 `S1` 为无损骨架生成含新 `<topicref>` 的 `T1`，统一走双语审校（XML 差异）→ 草稿 → 签入与 DITA-OT 严格校验 | 无需发明第二套 Map 同步协议，复用现有增量引擎、审校、草稿锁与 DITA-OT 校验闭环 |
| **D5** | **存量数据库平滑升级** | `scanLink()` 在 `previous.lastSourceBlobHash === sourceBlobHash`（源 blob 未变、`synced`）时自动将 `lastSourceTranslatableHash` 刷新为新版指纹 | 存量已同步的 Map 升级后不会误报 `outdated`，且后续再编辑注释时能准确命中 `outdated_metadata_only` |
| **D6** | **水印严格对齐与任务项作废** | `onTargetCheckinCommitted()` 按 `lastSourceCommit` 查源 blob，与 `HEAD` 不一致时立刻标为 `outdated`（或 `outdated_metadata_only`）；入队与签入时作废同文件旧 `ready_for_review`/`in_review` 项；`scanLink()` 仅自动作废**未经人工编辑的过时 `ready_for_review`**，保留 `in_review` 与 `approved_draft` | 彻底杜绝水印中毒与僵尸项回弹，同时严守“绝不静默丢弃人工审校成果”原则 |

---

## 3. 分模块实施方案

### 3.1 模块 A：Map 文件显式签出与签入（`@dita/web`）

1. **右侧/中心区 Map 概览文档栏与只读门禁**：
   - [`apps/web/src/App.tsx`](../../apps/web/src/App.tsx)：
     - `activeLockDirty` 改为 `Boolean(activeTabPath && (dirtyPathSet.has(activeTabPath) || dirtyPaths.includes(activeTabPath)))`；
     - `showDocumentBar` 条件由 `!showVisualPane && (...)` 改为 `!showTopicVisual && (...)`，让 `MapOverviewPane`（概览视图）与 `SourceEditor`（源码视图）统一展示 `LockStatusBar` + `SaveControls`；
     - 向 `MapOverviewPane` 传递 `readOnly={!canEdit}` 与 `onReadOnlyEditAttempt={handleReadOnlyEditAttempt}`；
     - 封装通用的 `handleCheckoutPath` / `handleReleasePath` / `handleCancelCheckoutPath` / `handleForceUnlockPath` / `handleOpenCheckinForPath` 回调，供中心区文档栏、左侧 `MapTreePanel` 与子 Map 右键菜单复用。
   - [`apps/web/src/map-tree/MapOverviewPane.tsx`](../../apps/web/src/map-tree/MapOverviewPane.tsx)：
     - 支持 `readOnly?: boolean` 与 `onReadOnlyEditAttempt?: () => void`，只读时 Map 标题输入框设为 `readOnly` 并在尝试编辑时触发只读提示（引导点击上方 `ReadOnlyBanner` 或锁条中的「检出」）。

2. **左侧 `MapTreePanel` 与 `RootMapSwitcher` 锁状态与操作条**：
   - [`apps/web/src/map-tree/MapTreePanel.tsx`](../../apps/web/src/map-tree/MapTreePanel.tsx)：
     - 新增可选 props（仅 API 模式传入，离线演示与无锁测试保持向后兼容）：
       - `locks?: readonly FileLock[]`、`currentUser?: IdentityUser | null`、`dirtyPaths?: ReadonlySet<string>`、`lockBusy?: boolean`；
       - `onCheckoutMap?: (mapPath: string) => void`、`onCheckinMap?: (mapPath: string) => void`、`onCancelMapCheckout?: (mapPath: string) => void`、`onReleaseMapLock?: (mapPath: string) => void`、`onForceUnlockMap?: (mapPath: string) => void`。
     - 在 `RootMapSwitcher` 下方增加一条紧凑的 **Map 签出/签入状态条**（单行紧凑排版，适配 22% 窄侧边栏）：
       - 通过 `resolveFileEditability({ role, userId, filePath: rootMapPath, locks })` 计算状态；
       - 未检出 → 显示状态标识 + **「检出」**主操作按钮；
       - 由当前用户检出 → 显示「已检出」状态（含未签入变更徽标）+ **「签入」**按钮（`rootMapPath` 在 `dirtyPaths` 中或内存脏时启用）+ 更多锁菜单（**「取消检出」** / **「释放锁」**）；
       - 他人锁定 → 显示「由 {user} 锁定」，Admin 展示 **「强制解锁」**；
       - Viewer → 显示只读提示。
     - 将 `locks`、`currentUserId`、`dirtyPaths` 透传给 `RootMapSwitcher` 与 `MapNodeContextMenu`。
   - [`apps/web/src/map-tree/RootMapSwitcher.tsx`](../../apps/web/src/map-tree/RootMapSwitcher.tsx)：
     - 下拉菜单中每个 Map 条目展示轻量锁状态图标（己方锁定绿锁 / 他人锁定红锁）及脏状态圆点，方便多 Map 手册一眼识别各 Map 的签出归属。
   - [`apps/web/src/map-tree/MapNodeContextMenu.tsx`](../../apps/web/src/map-tree/MapNodeContextMenu.tsx)：
     - 当右键目标为子 Map 引用（`node.isSubmapRef && node.resolvedTargetPath`）且处于 API 模式时，展示独立的子 Map 锁操作分区：
       - 未检出 → 「检出子 Map」；
       - 己方检出 → 「签入子 Map」（含脏态禁用提示）、「取消检出」、「释放锁」；
       - 他人锁定 → 显示锁定人（Admin 可「强制解锁」）。

3. **项目文件树轻量锁徽标**：
   - [`apps/web/src/components/FileExplorerPanel.tsx`](../../apps/web/src/components/FileExplorerPanel.tsx)：
     - 接收可选 `locks` 与 `currentUserId`，在文件条目（特别是 `.ditamap` / `.dita`）旁展示紧凑锁图标及 tooltip（复用 `describeLock()`），与 Map 面板状态一致。

4. **双语国际化（i18n）**：
   - 同步更新 `apps/web/src/i18n/messages/zh-CN/` 与 `apps/web/src/i18n/messages/en/` 中新增的 `mapTree.*` / `mapMenu.*` / `lock.*` 文案，确保 `i18n-parity.test.ts` 通过。

---

### 3.2 模块 B：翻译中心 Map 结构同步、水印一致性与活跃项生命周期（`@dita/core` + `@dita/api`）

1. **Map 结构指纹（`@dita/core`）**：
   - [`packages/dita-core/src/translation/segment-extractor.ts`](../../packages/dita-core/src/translation/segment-extractor.ts)：
     - 新增纯函数 `computeMapStructuralSignature(root: slimdom.Element): string`：
       - 仅当根元素属于 DITA Map（`DITA_MAP_ROOT_TAGS.has(root.tagName) || root.tagName === 'bookmap'`）时生效；
       - 递归遍历元素子树，跳过纯元数据容器 `topicmeta` 与 `bookmeta`（其内部可译元素 `<title>` / `<navtitle>` / `<shortdesc>` / `<linktext>` / `<keywords>/<keyword>` 已由 `extractTranslatableSegments` 覆盖）；
       - 为每个结构节点记录：确定性路径/层级 + 标签名 + 按属性名排序的非空结构属性白名单：
         `href`、`keys`、`keyref`、`keyscope`、`conref`、`conkeyref`、`conrefend`、`conaction`、`copy-to`、`format`、`scope`、`type`、`processing-role`、`toc`、`chunk`、`collection-type`、`linking`、`print`、`search`、`locktitle`、`deliveryTarget`、`audience`、`platform`、`product`、`props`、`otherprops`；
       - 刻意忽略注释节点、PI、文本/空白以及编辑元数据属性（`rev`、`status`、`id`、`xml:lang`、`dir`、`translate`、`class`、`domains`、`ditaarch:*`、`xtrf`、`xtrc`）。
     - 在 `computeTranslatableDocumentFingerprint(xml)` 中：若文档为 Map，则在可译段列表后拼接 `\u0002map-structure-v1\n${signature}` 再执行 `hashText(...)`。
     - [`packages/dita-core/src/translation/incremental-diff.ts`](../../packages/dita-core/src/translation/incremental-diff.ts) 的 `metadataOnlyChange` 直接复用 `computeTranslatableDocumentFingerprint()`，自动同步获得 Map 结构变更感知能力。

2. **签入水印严格对齐与旧项作废（`@dita/api`）**：
   - [`apps/api/src/modules/translation/review-apply-service.ts`](../../apps/api/src/modules/translation/review-apply-service.ts)（`onTargetCheckinCommitted`）：
     - 引入按 commit 缓存的 `sourceTreeHashesFor(commit)`，复用 `this.git.listTreeFiles(sourceWorkDir, commit)`；
     - 多条 `approved_draft` 同路径签入时按 `updatedAt` 升序处理，取最新一条的 `item.sourceCommit`；
     - 对 `!isNonAiCheckin` 分支：
       - 用 `lastSourceCommit` 对应的 `checkedInSourceBlob`（而非 `HEAD` 的 `sourceBlob`）写入 `lastSourceBlobHash`；
       - 将 `checkedInSourceBlob` 与 `headSourceBlob` 对比：
         - 一致 → `status: 'synced'`，并加入 `result.syncedFiles`；
         - 不一致 → 读取 `HEAD` 内容计算 `headFingerprint`，若 `isXmlKind && headFingerprint && fingerprint && headFingerprint === fingerprint` 则置为 `'outdated_metadata_only'`，否则置为 **`'outdated'`**；三项源水印严格保持在 `lastSourceCommit`（绝不被 `HEAD` 覆盖），且不加入 `result.syncedFiles`。
     - 签入结束后，将该 `(linkId, targetPath)` 下残留的旧 `ready_for_review` / `in_review` 项统一更新为 `'cancelled'`，防止僵尸项回弹。

3. **入队作废旧提案与扫描自动失效过时 `ready_for_review`（`@dita/api`）**：
   - [`apps/api/src/modules/translation/queue-service.ts`](../../apps/api/src/modules/translation/queue-service.ts)（`enqueueJob`）：
     - 在插入新 `queued` 项的同一事务内，将同一 `(linkId, sourcePath)` 既有的 `ready_for_review` / `in_review` 项更新为 `'cancelled'`，避免多轮入队产生重复僵尸项。
   - [`apps/api/src/modules/translation/sync-service.ts`](../../apps/api/src/modules/translation/sync-service.ts)（`scanLink`）：
     - 对 `activeItem.status === 'ready_for_review'` 且存在 `activeItem.sourceCommit` 的行：若 `activeItem.sourceCommit !== sourceHead`，查询该提交时的源 blob（按 commit 缓存）；当 `itemSourceBlob !== sourceBlobHash` 且（非 XML 或其指纹与当前 `HEAD` 指纹不同，即发生了实质内容或 Map 结构变更）时，自动将该过时的 `ready_for_review` 项标为 `'cancelled'`，让当前扫描不再被旧提案遮蔽，直接落入 `outdated` 状态；
     - 对 `in_review`（已有人工修订保存）与 `approved_draft`（已写入草稿叠加层）保持不作废，避免丢弃人工劳动；待其签入后由 `onTargetCheckinCommitted()` 自动显露剩余增量；
     - 当 `previous.lastSourceBlobHash === sourceBlobHash`（源 blob 未变，判定为 `synced`）时，顺带将 `lastSourceTranslatableHash` 刷新为当前 `fingerprint`，实现存量数据库无痛升级。

4. **补齐 `POST /api/git/commit` 下游重扫通知（`@dita/api`）**：
   - [`apps/api/src/modules/git/routes.ts`](../../apps/api/src/modules/git/routes.ts) 与 [`apps/api/src/index.ts`](../../apps/api/src/index.ts)：在 `POST /api/git/commit` 成功提交后同样调用 `onCheckin`（或 `onTargetCheckinCommitted`），与 `POST /api/locks/checkin` 保持行为一致。

---

## 4. 验收标准与测试矩阵

### 4.1 单元测试与集成测试
1. **`@dita/core`（`packages/dita-core/test/translation-incremental.test.ts`）**：
   - 新增不带 `navtitle` 的 `<topicref href="topics/new.dita"/>`、删除/重排 `<topicref>`、修改 `href` / `<keydef>` / `<reltable>` / 条件属性时，`computeTranslatableDocumentFingerprint()` 必然变化且 `planIncrementalTranslation().metadataOnlyChange === false`；
   - 修改注释、格式化空白或 `rev="1.0" → rev="2.0"` 时，指纹仍保持不变（`metadataOnlyChange === true`）；
   - 验证纯结构 Map 变更走 `planIncrementalTranslation` + `assembleTranslatedXml`：0 段需 AI 翻译，产物 `T1` 完整保留所有既有译文标题并包含新增 `<topicref>`。
2. **`@dita/api`（`apps/api/test/translation-links-sync.test.ts`、`apps/api/test/translation-review-overlay.test.ts`）**：
   - 源手册新增 Topic 并更新 Map（分别覆盖**不带 `navtitle`** 与**带 `navtitle`** 两种情况），签入后 `scanLink()` 将 Map 标为 `outdated` 且 `lastSourceCommit` 保持指向 `S0`；
   - 场景 A：Map 存在旧提交 `C1` 的 `ready_for_review` 提案，源提交 `C2` 新增 `<topicref>` 后，`scanLink()` 自动作废旧提案并将 Map 识别为 `outdated`；
   - 场景 B：Map 存在基于 `C1` 的 `approved_draft`（已人工确认），源提交 `C2` 新增 `<topicref>` 后签入 `C1` 译文，验证水印保持 `C1` 且状态立即转为 `outdated`（不被 `HEAD` blob 污染成 `synced`）；
   - 场景 C：对同一 Map 多次入队再签入，验证旧 `ready_for_review` 项被作废不再回弹；
   - 场景 D：通过 `POST /api/git/commit` 提交源 Map 变更，验证下游翻译链路自动重扫并标记 `outdated`；
   - 存量升级验证：`lastSourceBlobHash === HEAD` 但 `lastSourceTranslatableHash` 为旧格式哈希的已同步 Map，扫描后仍为 `synced` 并自动刷新指纹。
3. **`@dita/web`（Map 签出/签入组件与工作台测试 + `i18n-parity.test.ts`）**：
   - `MapTreePanel` 在 API 模式下展示当前根 Map 锁状态并可执行检出、签入（含仅内存脏态时即启用）、取消检出、释放锁、Admin 强制解锁；离线模式下隐藏锁条；
   - `RootMapSwitcher` 展示各 Map 锁徽标；`MapNodeContextMenu` 对 `mapref` 子 Map 展示签出/签入菜单；
   - `MapOverviewPane` 打开 `.ditamap` 时顶栏显示 `LockStatusBar` + `SaveControls`，未检出时标题输入为只读；
   - `i18n-parity.test.ts` 确认中英键 100% 一致。

### 4.2 全工作区验收与文档收尾
- 执行 `pnpm -r build && pnpm -r typecheck && pnpm -r test` 全部通过；
- 将本文档状态更新为 `✅ 已实现`，同步更新 [`docs/README.md`](../README.md) 与 [`docs/architecture-and-plan.md`](../architecture-and-plan.md) 的 Phase 17 条目；
- 执行 `graphify update .` 刷新代码知识图谱。
