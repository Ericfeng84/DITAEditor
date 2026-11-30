# Map 加载性能分析与优化方案

> **状态**：✅ 已实施（P0–P4，2026-12-01 完成）  
> **代码基线**：v1.13.0（P1–P4 于 2026-11-30 实施，P0 于 2026-12-01 补齐）  
> **覆盖范围**：`@dita/web` 工作台 Map 树加载、`@dita/api` 文件/会话/语义索引、`@dita/core` Map 解析  
> **触发场景**：打开工作手册时，左侧 Map 树长期空白或子 Map 逐个缓慢出现  
> **相关文档**：[architecture-and-plan.md](../architecture-and-plan.md)、[design/versioning-model.md](../design/versioning-model.md)、[adr/0002-per-request-manual-isolation.md](../adr/0002-per-request-manual-isolation.md)

---

## 1. 结论

Map 加载慢不是单一 XML 解析问题，而是启动期多条链路叠加：

```text
fetchManual
  → /api/workspace（全量扫描 + Topic 标题/类型解析）
  → 串行拉取 N 个子 Map（每个一次 HTTP）
  → 全部完成后才 set 一次 mapBuffers
  → 打开首个 Topic
  → 冷启动语义索引
  → 全量诊断
```

其中三条放大链路最明显：

1. **启动请求风暴 + React StrictMode 双启动**：一次打开产生大量重复的 `/api` 请求，Git 命令又在同一目录串行排队，Map 内容请求被排在后面。
2. **子 Map 串行 N+1 且原子提交**：`loadMapTreeBuffers` 逐个 `await` 子 Map，整个闭包完成前不更新 store；Map 面板在此期间显示为空。
3. **每个请求重复解析 session/worktree**：content 请求会做两次 `resolve()`，每次都会探测 Git 分支/worktree；Git 仓库手册单请求约 48ms，并发时更差。

此外，同一份 Map XML 在服务端和前端会被解析 **3~5 次**；冷索引会先 `scanWorkspace` 再全量读取 DITA 文件一次；诊断默认扫描全部 Topic。这些都会放大“打开很慢”的体感。

---

## 2. 实测数据

> 环境：macOS，本地 `pnpm dev`（Vite dev server + tsx API）。测量时机器负载较高，绝对值会有波动，**请求次数、调用链和重复工作量**比单次耗时更有参考价值。生产构建不会双跑 StrictMode，但仍保留 effect 依赖导致的重复请求。

### 2.1 打开一本 2 个 Map 的维修手册（dev）

| 指标 | 实测 |
| :--- | :--- |
| 单次页面启动的 `/api` 请求总数 | **63** |
| `/api/workspace` 响应 | ~560ms（含排队） |
| 根 Map content 响应 | ~460ms（含排队），打开后约 1.4s 才返回 |
| `keys.ditamap` 子 Map | 根 Map 返回后才开始，约 1.8s 才返回 |
| `git/branches` | ~845ms（与 Map 请求争抢 git 进程） |
| 后台语义/诊断结束 | 约 3.5s |
| 重复请求 | `workspace`×2、根 Map×2、keys Map×2、`resolve-document`×4、`semantics/context`×2、`diagnostics`×2、`git/status`×3、`git/branches`×3、`assignments`×25 |

这组数据说明：**即使只有 2 个 Map，启动期请求排队也能让 Map 首屏超过 1 秒**。

### 2.2 单个文件 content 请求

| 场景 | 实测 |
| :--- | :--- |
| Git 仓库手册，单请求 | ~48ms |
| 非 Git 手册，单请求 | 3~15ms |
| 10 个并发 content（首次） | 每个 ~500ms |
| 10 个并发 content（warm） | 总耗时 ~276ms |

原因：每个 content 请求会触发 2 次 session resolve；每次 resolve 至少 2 个 git 子进程（主分支），非主分支更多；`simple-git` 的 `maxConcurrentProcesses: 1` 又把同一目录的 git 命令串行化。

### 2.3 子 Map 数量放大

| 场景 | 实测/估算 |
| :--- | :--- |
| 51 个 Map 串行拉取（非 Git） | ~1.64s |
| 51 个 Map 串行拉取（Git，按 48ms/请求估算） | ~2.4s |
| 100 个 Map（Git） | ~4.8s |

### 2.4 大手册 CPU 成本

合成手册：1000 个 Topic、51 个 Map。

| 操作 | 实测 |
| :--- | :--- |
| `scanWorkspace()`（含标题/类型解析） | 0.2~0.4s |
| 首次 `getSemanticContext()`（冷索引） | 0.4~0.5s |
| 首次诊断 | 0.1~0.3s |
| `semantics/context` JSON | **658KB**（1000 个 Topic，每个仅一个 ID） |

### 2.5 单 Map 解析成本

5000 个 `topicref` 的 Map：

| 操作 | 实测 |
| :--- | :--- |
| `parseDitaMap()`（position: true） | ~53ms |
| `buildCompositeMapTree()` | ~98ms |
| `buildCompositeMapTree()` + `stripKeydefNodes()` | ~125ms |

当前一次 Map 加载会对同一份 XML 做多次完整解析，大 Map 下会直接占用主线程。

---

## 3. 瓶颈分析

### 3.1 启动请求风暴与 StrictMode 双启动

**位置**：

- [`apps/web/src/main.tsx`](../../apps/web/src/main.tsx)：`<StrictMode>` 包裹应用。
- [`apps/web/src/App.tsx`](../../apps/web/src/App.tsx)：`initWorkspace` mount effect、assignment effect、Git 初始化 effect。
- [`apps/web/src/store/git-store.ts`](../../apps/web/src/store/git-store.ts)：`initialize` / `refreshAll` / `refreshLocks`。

**问题**：

1. Dev 下 StrictMode 会执行两次 mount effect；`initWorkspace` 没有单飞保护，导致 `/api/workspace`、根 Map、子 Map、语义上下文、诊断全部重复。
2. `initWorkspace` 依次 `await`：workspace 快照 → Map 闭包 → 首个 Topic → 语义索引 → 诊断。Map 不是最高优先级，却被前面的扫描和后面的后台任务夹在中间。
3. assignment effect 依赖 `locks` 数组，锁刷新、切换 Tab、assignmentId 变化都会重复触发；实测启动期 `/api/assignments` 25 次。
4. `initializeGit` 与 `workspaceRootDir` 变化后的 `refreshAllGit` 重复拉取 `git/status`、`git/branches`；这些请求会占用 git 进程队列。
5. `ai/config`、`translation/links`、AI 设置等在首屏并不必要，却在同一时间发起。

**影响**：Map 内容请求不是“慢在自身”，而是排在几十个请求和 Git 子进程之后。

### 3.2 子 Map 串行 N+1 与原子提交

**位置**：[`apps/web/src/store/editor-store/runtime.ts`](../../apps/web/src/store/editor-store/runtime.ts) 的 `loadMapTreeBuffers`。

**问题**：

- 递归中 `await fetchFileContent(mapPath)` 串行执行，每个子 Map 一次 HTTP RTT。
- 结果累积在局部 `nextBuffers`，直到整个递归结束才 `set({ mapBuffers: nextBuffers })`。
- 根 Map 内容其实最先拿到，却没有立即提交；Map 面板在整个闭包完成前一直显示“空 Map”。
- 没有 in-flight 保护；StrictMode 或并发编辑可能同时跑两遍。

**影响**：N 个子 Map = N 次串行等待；用户看到的是“空白 → 全部同时出现”，而不是“根节点先出现，子节点逐步补齐”。

### 3.3 每个请求重复解析 session / worktree

**位置**：

- [`apps/api/src/modules/manuals/manual-context-resolver.ts`](../../apps/api/src/modules/manuals/manual-context-resolver.ts)：`resolve()`、`resolveWorkDir()`。
- [`apps/api/src/modules/files/routes.ts`](../../apps/api/src/modules/files/routes.ts)：`workspaceFor()`、`overlayScopeFor()`、`currentScope()`。
- [`apps/api/src/modules/git/git-manager.ts`](../../apps/api/src/modules/git/git-manager.ts)：`currentBranch()`、`ensureWorktree()`、`client()`。

**问题**：

1. `resolve()` 在请求已经通过 `x-dita-branch` 指定分支时，仍然 **eager 调用 `git.currentBranch()`** 计算 fallback。
2. `resolve()` 先 `resolveWorkDir()`（探测 worktree），再检查 session 缓存；命中缓存也逃不掉 Git 探测。
3. `ensureWorktree()` 每次都会重新 `currentBranch`；非主分支还要 `branchExists` + `listWorktrees`。
4. `/api/workspace` 和 `/api/files/content` 都通过 `workspaceFor` + `overlayScopeFor` 触发 **两次** `sessionFor` → `resolve()`。
5. `simple-git` 的 `maxConcurrentProcesses: 1` 会把同目录所有 Git 命令串行化，并发 Map 请求反而互相阻塞。

**影响**：Git 仓库手册的 content 请求约 48ms，其中大部分是重复的 Git 子进程；50 个子 Map 就是 2 秒以上的纯开销。

### 3.4 同一份 Map XML 被解析 3~5 次

**位置**：

- 服务端：[`apps/api/src/modules/files/workspace-fs.ts`](../../apps/api/src/modules/files/workspace-fs.ts) 的 `readFile()`。
- 客户端：[`apps/web/src/store/editor-store/runtime.ts`](../../apps/web/src/store/editor-store/runtime.ts) 的 `loadMapTreeBuffers`。
- 客户端：[`apps/web/src/map-tree/map-tree-utils.ts`](../../apps/web/src/map-tree/map-tree-utils.ts) 的 `buildCompositeMapTree`。
- Core：[`packages/dita-core/src/map/dita-map.ts`](../../packages/dita-core/src/map/dita-map.ts) 的 `parseDitaMap` / `extractDitaDocumentTitle` / `extractDitaTopicType`。

**问题**：

1. 服务端 `readFile` 为判断 well-formed 解析一次。
2. 客户端 `loadMapTreeBuffers` 再 `checkXmlWellFormed` 一次，并 `parseDitaMap` 一次来收集 `mapref`。
3. `MapTreePanel` 的 `buildCompositeMapTree` 又 `checkXmlWellFormed` + `parseDitaMap`；每个 `mapref` 还会重新解析子 Map。
4. `parseDitaMap` 使用 `position: true` 跟踪源码位置，比 `position: false` 更贵；但大多数重复解析并不需要位置信息。
5. `scanWorkspace()` 对每个 Topic 先 `extractDitaDocumentTitle` 再 `extractDitaTopicType`，等于两次完整解析。

**影响**：大 Map 下主线程被重复解析占满；源码模式每次输入都会触发 `editor-sync` 的整树重走，编辑也会卡。

### 3.5 冷索引重复构建与全量诊断

**位置**：

- [`apps/api/src/modules/indexer/semantic-indexer.ts`](../../apps/api/src/modules/indexer/semantic-indexer.ts)：`getOrInitBranch`、`getSemanticContext`、`collectDiagnostics`。
- [`packages/dita-core/src/semantics/semantic-engine.ts`](../../packages/dita-core/src/semantics/semantic-engine.ts)：`collectSemanticDiagnostics`。
- [`apps/web/src/store/editor-store/slices/tabs.ts`](../../apps/web/src/store/editor-store/slices/tabs.ts)：`openFileTab` 的 `void refreshDocumentOverlay`。
- [`apps/web/src/store/editor-store/slices/workspace.ts`](../../apps/web/src/store/editor-store/slices/workspace.ts)：`refreshSemantics` / `refreshDiagnostics`。

**问题**：

1. `getOrInitBranch` 先用 `scanWorkspace()` 枚举并读取所有 Topic 的标题/类型，随后又读一遍所有 DITA 文件交给 `loadFiles`，等于两次全量读取 + 两次解析。
2. `getOrInitBranch` 没有 in-flight 去重；`openFileTab` 的 `resolve-document` 与 `refreshSemantics` 几乎同时请求冷索引，可能各自构建一遍。
3. `collectSemanticDiagnostics` 遍历所有 Topic（结构检查、图片引用、文档 overlay），与当前根 Map 无关；根 Map 参数只影响 Map/Key 部分。
4. 打开后立即执行全量语义上下文 + 全量诊断，持续占用 Node 事件循环和主线程。

**影响**：大手册冷启动 CPU 翻倍；打开后几秒内界面仍持续繁忙。

### 3.6 语义上下文负载、重复打开与部署放大

1. `semantics/context` 返回所有 Topic 的 `topicIndices`（含每个 ID 的 preview 文本）。1000 个 Topic 实测 658KB；真实手册可能达到数 MB。首屏并不需要它。
2. `initWorkspace` / `adoptApiWorkspaceSnapshot` 每次都会 `mapBuffers: {}`；从 Hub 重新进入同一手册时，所有 Map 重新下载、重新解析。
3. 若部署在 Cloud Run 且 `min-instances=0`，首次打开还会叠加容器冷启动；JSON 未压缩时语义上下文传输成本更高。

---

## 4. 优化方案

### P0：启动编排（优先实施）

**目标**：把 Map 从“几十个请求之后”提到启动关键路径的最前面。

**改动点**：

1. `initWorkspace` 单飞：在 store 中保存 `bootPromise` + `workspaceGeneration`；StrictMode 或重复调用复用同一个 Promise。
2. `loadMapTreeBuffers` 增加 in-flight 保护：同一 `(rootMapPath, forceReload)` 的并发调用共享一次加载。
3. 拆分 assignment effect：
   - `refreshAssignmentForTopic` 只依赖 `activeTabPath`；
   - `refreshLists` 只依赖 manual/branch/用户，不再依赖 `locks` 数组；
   - 锁刷新使用 debounce 或 lock revision，避免锁列表每次换引用都触发全量列表请求。
4. 合并 Git 初始化：`initializeGit` 与 `workspaceRootDir` 的 `refreshAllGit` 只保留一次；`git/branches`、`git/tags` 延迟到 Git 面板打开时再拉。
5. 非关键启动请求延后到首屏之后（`requestIdleCallback` / `setTimeout(0)`）：
   - assignments；
   - translation links；
   - AI config；
   - full `semantics/context`；
   - `diagnostics`。
6. Map 面板增加加载态：`rootMapPath` 存在但 buffer 未到时显示“加载 Map 中…”，不要显示“Map 为空”。

**验收指标**：

- Dev 下启动 `/api` 请求从 63 降到 15~20；生产构建下从约 33 降到 10~12。
- `/api/assignments` 从 25 次降到 2~4 次。
- `git/status` / `git/branches` 各 1~2 次。
- 根 Map 请求不再排在 Git/assignment 请求之后。

### P1：服务端请求快路径

**目标**：把每个 content 请求的 session/worktree 开销降到接近零。

**改动点**：

1. `ManualContextResolver.resolve()`：
   - 请求已提供 `branch` 时不再 eager 调 `currentBranch()`，fallback 改为惰性计算。
   - 先按 `(manualId, branch)` 查 session 缓存，命中后直接返回，不再 `resolveWorkDir()`。
   - 增加 `workDirByBranch` 缓存；在 `setDefaultBranch`、分支创建/切换/删除、`invalidateManual`、`evictBranch` 时失效；返回前用 `existsSync` 做廉价校验。
2. 请求级 memo：`resolveRequest(req)` 用 `WeakMap<FastifyRequest, Promise<ManualSession>>` 缓存；`workspaceFor` 与 `overlayScopeFor` 共享一次解析。
3. `currentScope` 直接使用 `session.branch`，不再调用 `locks.currentBranch`。
4. `WorkspaceManager` 缓存 `activeRootDir` 的 realpath，避免每次 `readFile` 重复 `fs.realpath`。

**验收指标**：

- Git 仓库手册单 content 请求：48ms → 3~8ms。
- 10 并发 content：每个 ~500ms → 30ms 以内。
- 50 个子 Map 串行：~2.4s → 0.3~0.5s（尚未做批量拉取时）。

### P2：Map 闭包一次请求 + 渐进渲染

**目标**：把 N 次串行 HTTP 收敛为一次 RTT，并让根节点先出现。

**改动点**：

1. 新增 `GET /api/files/maps?root=<path>`（名称可调整）：
   - 服务端一次 resolve session，BFS 遍历 `mapref` 闭包。
   - 循环检测、缺失目标、上限（建议 300 个 Map / 16MB）。
   - 通过 `readFileWithOverlay` 读取，返回 `{ path, content, contentHash, isDraft, xmlError }`，尊重 Phase 13 的 `Baseline ⊎ 本人草稿`。
   - 只读：不写 `workDir`、不创建 worktree、不触发锁。
2. 客户端 `loadMapTreeBuffers`：
   - 优先调用 bundle；根 Map 立即 `set` 并渲染，其余 buffer 一次 `set`。
   - 若 `truncated` 或 404，回退到按文件拉取，最多 6 个并发。
   - 保留 dirty buffer：`existing.xml !== existing.baselineXml` 时不覆盖本地 XML。
3. `selectRootMap` 复用已加载 buffer；新根 Map 的闭包在 idle 时预取。
4. 可选：让 `/api/workspace` 的 boot 变体直接返回当前根 Map 闭包，把“快照 + Map”合并为一次请求。

**验收指标**：

- 50 个子 Map：~2.4s → 本机 100~200ms（一次 RTT + 服务端并发读取）。
- 根 Map 首屏：< 150ms（本地缓存/本地磁盘）。
- Map 面板在加载期间有明确的进度/骨架，不再显示空树。

### P3：解析去重与编辑卡顿

**目标**：同一份 Map 每次加载只解析一次，编辑时不再整树重解析。

**改动点**：

1. `@dita/core` 新增：
   - `tryParseDitaMap(xml)`：一次解析返回 `{ ok, parsed }` 或结构化 `XmlParseError`。
   - `extractDitaDocumentSummary(xml)`：一次解析同时返回 title + topicType。
2. `MapBufferState` 增加可选 `parsed?: ParsedDitaMap`：
   - `loadMapTreeBuffers`、`mutateMapXml`、`undoMap`/`redoMap` 在写入 XML 时同步更新。
   - `buildCompositeMapTree` 接受 `parsedByPath` 缓存；同一子 Map 被多个 `mapref` 引用时只解析一次。
3. 去掉 `checkXmlWellFormed` + `parseDitaMap` 的双解析；服务端 `readFile` 返回的 `xmlError` 直接复用。
4. `updateXmlFromSource` 的 Map 树重建加 250ms debounce，并只在 `mapref` 集合变化时重新遍历子 Map；普通 `topicref` 编辑只更新当前 buffer。
5. `scanWorkspace` 与 `overlay-workspace` 改用 `extractDitaDocumentSummary`，Topic 从两次解析降到一次。

**验收指标**：

- 每份 Map 解析次数：3~5 → 1。
- 5000 节点 Map 编辑重建：~125ms → ~40ms。
- 源码模式输入不再每个 keystroke 触发整棵 Map 树重建。

### P4：冷索引、语义上下文与重复打开

**改动点**：

1. `getOrInitBranch` 不再调用 `scanWorkspace()`，改用 `WorkspaceManager.listRelativeFiles()`（只 readdir，不读文件/不解析）；索引构建只读一遍、解析一遍。
2. `getOrInitBranch` 增加 `inflightInit` Promise 去重，冷索引并发请求只构建一次。
3. 拆分 `/api/semantics/context`：
   - 首屏只取 keyspace + ditavals；
   - `topicIndices` 延迟到 Conref/ID 面板打开时再取，或按需分页；
   - JSON 响应启用 gzip/brotli。
4. `diagnostics`：
   - 按根 Map 闭包或变更文件范围计算；
   - 缓存 per-file 结果，按内容 hash/索引 revision 失效；
   - 首屏后延后执行。
5. 同一 `(manual, branch)` 重复打开时不 `mapBuffers: {}`：
   - 先用缓存渲染；
   - 后台按 `contentHash` / `mtime` 校验；
   - 可选 IndexedDB 持久化 Map 内容。
6. 若部署在 Cloud Run：工作台服务设置 `min-instances=1` 或 keep-warm；确认响应压缩。

**验收指标**：

- 1000 Topic 冷索引：0.4~0.5s → 0.25~0.35s；并发冷请求不再构建两遍。
- `semantics/context` 首屏负载从 658KB 降到 keyspace 级别（通常几十 KB）。
- 同一手册第二次打开：Map 树接近即时渲染。

---

## 5. 预期收益汇总

| 优化 | 指标 | 预期 |
| :--- | :--- | :--- |
| P0 启动编排 | dev 启动请求数 | 63 → 15~20 |
| P0 启动编排 | `/api/assignments` | 25 → 2~4 |
| P1 会话快路径 | 单 content 请求（Git） | 48ms → 3~8ms |
| P1 会话快路径 | 50 子 Map 串行 | ~2.4s → 0.3~0.5s |
| P2 Map bundle | 50 子 Map | ~2.4s → 100~200ms（一次 RTT） |
| P2 渐进渲染 | 根 Map 首屏 | 1.4s → < 150ms（本地） |
| P3 解析缓存 | 每 Map 解析次数 | 3~5 → 1 |
| P3 解析缓存 | 5000 节点 Map 编辑重建 | ~125ms → ~40ms |
| P4 索引优化 | 1000 Topic 冷索引 | 降低约 30~50% |
| P4 负载拆分 | 首屏语义上下文 | 658KB → 几十 KB |

> 上述数字为本地开发环境的目标值，最终以 `Server-Timing` 与浏览器 Performance 面板实测为准。

---

## 6. 验证与测试计划

### 6.1 可观测性

- 为 `/api/workspace`、`/api/files/content`、`/api/files/maps`、`/api/semantics/context`、`/api/diagnostics` 增加 `Server-Timing` header。
- 前端增加 `performance.mark`：
  - `map:load-start`
  - `map:root-painted`
  - `map:all-painted`
  - `map:semantics-ready`
  - `map:diagnostics-ready`
- 在开发模式输出一次启动请求摘要（请求数、总耗时、重复 URL），便于回归。

### 6.2 自动化测试

- **Session 快路径**：mock `GitManager`，断言 warm `resolve()` 不再调用 `currentBranch` / `ensureWorktree`；分支切换后缓存失效。
- **请求级 memo**：同一 `FastifyRequest` 调用两次 `resolveRequest` 只解析一次。
- **Map bundle**：覆盖嵌套 `mapref`、循环、缺失目标、草稿覆盖、上限截断；断言不写 `workDir`、不创建 worktree。
- **客户端加载**：mock fetch，断言 bundle 只调用一次；根 Map 先提交；dirty buffer 不被覆盖；404 回退到按文件拉取。
- **解析缓存**：spy `parseDitaMap`，断言每份 Map 只解析一次；`mapref` 多次引用复用缓存。
- **启动请求预算**：在 StrictMode 下断言 `initWorkspace` 只发起一轮请求。
- **回归命令**：`pnpm -r build && pnpm -r typecheck && pnpm -r test`。

### 6.3 手工验收

1. 打开 50+ 子 Map 的手册，记录根 Map 出现时间、整树出现时间。
2. 在 Git 仓库手册上对比优化前后的单 content 请求耗时（Network 面板）。
3. 打开 1000+ Topic 的手册，确认首屏不被 `semantics/context` 阻塞。
4. 源码模式连续输入，确认 Map 树不再每个 keystroke 重建。
5. 从 Hub 二次进入同一手册，确认 Map 树使用缓存并快速显示。

---

## 7. 不变量与风险

### 7.1 必须保持的不变量

1. **只读边界**：bundle / 会话快路径均为只读；不得创建 worktree、分支或写 `workDir`。
2. **Phase 13 草稿叠加层**：所有 Map 内容必须通过 `readFileWithOverlay` 读取，返回 `Baseline ⊎ 本人草稿`。
3. **无损 XML**：只优化传输与解析缓存，不改变 XML 字节、属性顺序、注释/PI/DOCTYPE。
4. **脏 buffer 保护**：bundle 返回内容不得覆盖 `xml !== baselineXml` 的未保存编辑。
5. **缓存失效**：`workDirByBranch` 必须在分支切换、签入/合并/还原、手册删除/归档时失效。
6. **离线演示**：memory 模式保持现有行为，并复用渐进渲染逻辑。
7. **i18n**：新增加载文案需同时补齐 zh/en catalogue，避免 `i18n-parity` 测试失败。

### 7.2 主要风险

| 风险 | 缓解 |
| :--- | :--- |
| workDir 缓存指向已删除的 worktree | 返回前 `existsSync` 校验；分支操作显式失效 |
| bundle 内容过大 | 上限 + `truncated` 标记 + 客户端回退按文件拉取 |
| 循环 `mapref` | 服务端 visited 集合 + 客户端现有 visitedStack 双保险 |
| 本地缓存导致看到旧 Map | 先用缓存渲染，后台按 `contentHash`/`mtime` 校验并刷新 |
| 延迟语义/诊断导致功能暂时不可用 | 只延迟非首屏数据；Keyspace 仍按需优先加载 |

---

## 8. 实施顺序

1. **P0 启动编排 + P1 会话快路径**：改动集中、风险低，先消掉启动请求风暴与每请求 Git 探测。
2. **P2 Map bundle + 渐进渲染**：把子 Map 拉取收敛为一次请求，并让根节点先出现。
3. **P3 解析缓存 + 编辑 debounce**：解决大 Map 加载/编辑卡顿。
4. **P4 冷索引、语义负载、重复打开与部署**：作为后续性能加固。

预计工作量：P0 + P1 约 1~1.5 天；P2 约 1~2 天；P3 约 1~2 天；P4 按需拆分。

---

## 9. 附录：测量方法

### 9.1 单请求耗时

```bash
curl -s -o /dev/null -w '%{time_total}s\n' \
  -H 'x-dita-manual-id: <manual-id>' \
  -H 'x-dita-branch: main' \
  'http://127.0.0.1:3001/api/files/content?path=root.ditamap'
```

### 9.2 并发请求

```bash
cat urls.txt | xargs -n1 -P10 -I{} curl -s -o /dev/null \
  -H 'x-dita-manual-id: <manual-id>' \
  -H 'x-dita-branch: main' \
  'http://127.0.0.1:3001/api/files/content?path={}'
```

### 9.3 浏览器启动请求

在 DevTools Network 面板筛选 `Fetch`，按 `Request URL` 聚合；或在 Console 执行：

```js
performance.getEntriesByType('resource')
  .filter((r) => r.name.includes('/api/'))
  .reduce((acc, r) => {
    const key = r.name.replace(location.origin, '').split('?')[0];
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
```

### 9.4 代码级基准

- `packages/dita-core/test/` 可新增 `parseDitaMap` / `buildCompositeMapTree` 的 synthetic benchmark。
- 使用 1000 Topic / 51 Map / 5000 节点 Map 三档 fixture，记录 p50/p95。
- 不以 CI 绝对毫秒数作为门禁，优先断言“解析次数 / 请求次数 / git 调用次数”。

---

## 10. 相关代码索引

| 模块 | 文件 |
| :--- | :--- |
| Web Map 加载 | [`apps/web/src/store/editor-store/runtime.ts`](../../apps/web/src/store/editor-store/runtime.ts) |
| Web 工作区启动 | [`apps/web/src/store/editor-store/slices/workspace.ts`](../../apps/web/src/store/editor-store/slices/workspace.ts) |
| Web 启动编排 | [`apps/web/src/App.tsx`](../../apps/web/src/App.tsx)、[`apps/web/src/store/git-store.ts`](../../apps/web/src/store/git-store.ts) |
| Web Map 树构建 | [`apps/web/src/map-tree/map-tree-utils.ts`](../../apps/web/src/map-tree/map-tree-utils.ts)、[`apps/web/src/map-tree/MapTreePanel.tsx`](../../apps/web/src/map-tree/MapTreePanel.tsx) |
| API 会话解析 | [`apps/api/src/modules/manuals/manual-context-resolver.ts`](../../apps/api/src/modules/manuals/manual-context-resolver.ts) |
| API 文件读取 | [`apps/api/src/modules/files/workspace-fs.ts`](../../apps/api/src/modules/files/workspace-fs.ts)、[`apps/api/src/modules/files/routes.ts`](../../apps/api/src/modules/files/routes.ts) |
| API 语义索引 | [`apps/api/src/modules/indexer/semantic-indexer.ts`](../../apps/api/src/modules/indexer/semantic-indexer.ts) |
| Core Map 解析 | [`packages/dita-core/src/map/dita-map.ts`](../../packages/dita-core/src/map/dita-map.ts) |
| Core 语义诊断 | [`packages/dita-core/src/semantics/semantic-engine.ts`](../../packages/dita-core/src/semantics/semantic-engine.ts) |

---

## 11. 实施记录（2026-11-30，P0 于 2026-12-01 补齐）

> 本节记录实际落地结果；上方 P0–P4 为原始方案，保留作对照。**P0–P4 均已实施。**

### 11.1 P0：启动编排
- `initWorkspace` 单飞：`storeRuntimeState.workspaceBoot` 以 `(manualId, branch, topicPath, rootMapPath)` 为键共享同一个 Promise，React StrictMode 双挂载只发一次 `/api/workspace` 与一次 Map 闭包请求；不同 boot 通过 `workspaceGeneration` 取消前一次，迟到结果直接丢弃。
- 新增 `workspaceReady`：工作区快照、根 Map 闭包与首个 Topic 落位后才置 `true`；App 的 Git / assignment / translation 启动 effect 以此为准，App 重挂载时不会拿上一个手册的 `workspaceRootDir` 抢先请求。
- Keyspace context、诊断与 `/api/semantics/ids` 移到首屏后的 `scheduleBootRefresh()`（`setTimeout(0)`，generation 守卫），Map 闭包与首个 Topic 占用首批 RTT。
- 拆分 assignment effect：列表只依赖 manual/branch，并延后到首屏后；active badge 只依赖 `activeTabPath` / identity；不再依赖 `locks` 数组。check-out 的 `pending → in_progress` 改由 `git-store.checkout` 显式刷新 badge 与列表。
- Git 初始化只保留一次身份读取（`initialize` 单飞，不再顺带 status/branches/locks）；`refreshAll` 只在 `workspaceReady && currentUser && workspaceRootDir` 后执行一次；`refreshGit` 只取 `/api/git/status`，`/api/git/branches` 由 Git 面板打开时 `loadBranches()` 拉取；`initGit` 与分支增删直接使用响应中的 branch 列表。
- 新增 [`apps/web/src/lib/after-first-paint.ts`](../../apps/web/src/lib/after-first-paint.ts)（`requestIdleCallback` + 500ms timeout，返回 cancel 供 StrictMode cleanup 使用）与 [`apps/web/test/perf-p0-boot.test.ts`](../../apps/web/test/perf-p0-boot.test.ts)。

### 11.2 P1：服务端请求快路径
- `ManualContextResolver` 增加 `(manualId, branch)` 热 session 快路径、`workDirByBranch` 缓存与请求级 `WeakMap` memo；显式 `branch` 不再 eager 调用 `currentBranch`。
- `WorkspaceManager` 缓存 active root realpath；分支切换补上旧 session / workDir 失效。
- 新增 [`apps/api/test/manual-session-fast-path.test.ts`](../../apps/api/test/manual-session-fast-path.test.ts)：warm resolve 零 Git 探测、同一请求只 resolve 一次、失效与 404 语义。

### 11.3 P2：Map 闭包一次请求 + 渐进渲染
- 新增 `GET /api/files/maps?root=`，BFS 返回整个 `<mapref>` 闭包；循环/缺失/300 Map/16 MiB/深度 32 上限；overlay-aware 且严格只读。
- 客户端 bundle 优先、根 Map 先提交、脏 buffer（`xml !== baselineXml`）不覆盖、失败/截断时 6 并发按文件回退、同 `(root, forceReload)` in-flight 去重；闭包完整时零网络。
- Map 面板新增加载骨架与 zh/en 文案。
- 实现期修复：回退 worker 的微任务自旋死锁（改为等待者队列 + 唤醒）与 16 MiB 上限的写入前检查。
- 新增 [`apps/api/test/map-closure.test.ts`](../../apps/api/test/map-closure.test.ts)、[`apps/web/test/map-closure.test.ts`](../../apps/web/test/map-closure.test.ts)。

### 11.4 P3：解析去重与编辑卡顿
- `@dita/core` 新增 `tryParseDitaMap()` 与 `extractDitaDocumentSummary()`；`parseDitaMap` 抽出 `parseDitaMapFromDocument()`，同一份 XML 只调用一次 `parseXml`。
- `MapBufferState.parsed` 在所有写入点同步；`buildCompositeMapTree` 通过 `parsedByPath` / buffer 缓存复用，同一子 Map 只解析一次；Map 面板使用 `useDeferredValue` 降低大树重绘阻塞。
- 服务端 `scanWorkspace` / overlay 的 Topic 标题+类型、Map summary、diagnostics `inspectMap` 均改为单次解析。
- 源码 / Map 树编辑仅在 `mapref` 目标集合变化时触发 250ms 防抖闭包重载；普通 `topicref` / navtitle 编辑不再整树重走。
- 新增 [`packages/dita-core/test/dita-map-try-parse.test.ts`](../../packages/dita-core/test/dita-map-try-parse.test.ts)、[`apps/web/test/map-parse-cache.test.ts`](../../apps/web/test/map-parse-cache.test.ts)。

### 11.5 P4：冷索引、语义上下文、诊断与重复打开
- 新增 `WorkspaceManager.listRelativeFiles()`；`getOrInitBranch` 不再调用 `scanWorkspace()`，每个 DITA 文件只读取一次、`loadFiles` 只调用一次，并增加同 `(rootDir, branch)` 冷启动单飞。
- `/api/semantics/context` 支持 `includeTopics=0`；启动首屏只取 keyspace + profiling + ditavals，`topicIndices` 由 `/api/semantics/ids` 在首屏后补齐。
- `/api/semantics/context` 与 `/api/diagnostics` 在客户端声明 gzip 时使用零依赖 `zlib.gzipSync` 压缩（≥4KB）。
- 诊断结果按 effective state + `baselineRev` 缓存并做并发去重；诊断范围仍为全工作区（不按根 Map 闭包裁剪，避免隐藏其它 Map 可达 Topic 的问题）。
- 同一 manual/branch 从 Hub 再次进入时复用内存 `mapBuffers`；首屏后 2s `forceReload` 后台校验，脏 buffer 仍受保护。
- 新增 [`apps/api/test/semantic-index-cold-start.test.ts`](../../apps/api/test/semantic-index-cold-start.test.ts)、[`apps/web/test/perf-p4-semantics.test.ts`](../../apps/web/test/perf-p4-semantics.test.ts)。

### 11.6 与原始方案的差异
| 项目 | 结果 |
| :--- | :--- |
| P0 启动编排 | **已实施**：`initWorkspace` 单飞、`workspaceReady` 编排、assignments/Git 收敛、首屏后语义与诊断 |
| P4 诊断范围 | 保持全量，仅做缓存与去重；未按根 Map 闭包裁剪 |
| P4 首屏诊断延后 | **已实施**：作为 P0 `scheduleBootRefresh()` 的一部分，在首屏后触发 |
| Cloud Run `min-instances` | 未修改（成本策略需单独决策） |
| IndexedDB 持久化 | 未实施 |
| Brotli | 未引入，仅 gzip |

### 11.7 验证
- 全仓 `pnpm -r build && pnpm -r typecheck && pnpm -r test` 通过（2026-12-01）：`@dita/core` 346、`@dita/web` 883、`@dita/api` 406（+1 skipped）、`@dita/site` 33、`@dita/desktop` 69。
- P0 请求预算由 [`apps/web/test/perf-p0-boot.test.ts`](../../apps/web/test/perf-p0-boot.test.ts) 断言：并发 `initWorkspace` 共享一次 `/api/workspace` 与一次 Map bundle；首屏前不发 context/diagnostics/ids；context 带 `includeTopics=0`；首个 Topic 只 resolve 一次 overlay；identity 单飞；`refreshGit` 不拉 branches。
- 性能回归以“请求次数 / 解析次数 / git 调用次数”为断言，不依赖单次毫秒数；`Server-Timing` 与前端 `performance.mark` 埋点仍未加入（见 §6.1）。

### 11.8 本机 API 冒烟（2-Map 维修手册，`pnpm --filter @dita/api dev`）

| 项目 | 结果 |
| :--- | :--- |
| `GET /api/files/maps?root=…` | 首次 **34ms**，一次返回根 Map + `keys.ditamap`（2 个，2202B） |
| 单个 `/api/files/content`（warm） | **2.5ms**（优化前约 48ms） |
| 10 个并发 content 请求 | 总耗时 **48ms**（优化前首次约 500ms/请求） |
| `semantics/context?includeTopics=0` | 3.1KB，`topicIndices` 为空 |
| `semantics/context`（full） | 7.6KB；gzip 后 **1.6KB** |
| `/api/diagnostics` | 空诊断 18B（该手册 0 问题） |

> 该冒烟只覆盖 API 层；页面级数字见 §11.9。

### 11.9 浏览器启动请求实测（P0，2026-12-01）

环境：`pnpm --filter @dita/api dev` + `pnpm --filter @dita/web dev`（React **StrictMode** 开启），agent-browser 冷启动直接打开 2-Map 维修手册 `/manuals/653633ae-…`，统计 `/api/` 请求。

| 指标 | 优化前基线 | 实测 |
| :--- | :--- | :--- |
| `/api` 启动请求总数 | 63 | **18** |
| `/api/assignments` | 25 | **3**（mine + delegated + 当前 Topic） |
| `/api/git/status` | 多次 | **1** |
| `/api/git/branches` | 启动即拉 | **0**（打开「版本」面板后才 1 次） |
| `/api/ai/config` | 3 | **1**（首屏后） |
| Map 请求顺序 | 排在 Git/assignment 之后 | 第 3 个（`manuals → workspace → files/maps`） |
| `semantics/context` | 启动同步拉全量 | 首屏后 1 次，`includeTopics=0` |
| `diagnostics` | 启动同步拉 | 首屏后 1 次 |

请求明细：`manuals` 1、`workspace` 1、`files/maps` 1、`files/content` 1、`semantics/resolve-document` 1、`locks` 1、`assets/resolve` 2、`semantics/context` 1、`diagnostics` 1、`semantics/ids` 1、`assignments` 3、`identity` 1、`git/status` 1、`translation/links` 1、`ai/config` 1。

> 残留的 2 次 `assets/resolve` 是「首帧图片在 identity 到达前先解析、到达后带 `userId` 再解析」；不影响 Map 关键路径。打开「版本」面板会按需加载 `git/log`、`git/tags`、`git/branches` 各 1 次。

