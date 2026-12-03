# Phase 23 详细实施计划：全库搜索替换、Where-Used 影响分析与安全引用重构

> 基线对照：[docs/roadmap.md](../roadmap.md) · [docs/design/versioning-model.md](../design/versioning-model.md) · [docs/design/workbench-ux-architecture.md](../design/workbench-ux-architecture.md) · [AGENTS.md](../../AGENTS.md)

---

## 一、目标说明（Goal Description）

当 DITA 手册演进到数十至数百个 Topic、嵌套子 Map 与 Warehouse 复用仓库时，作者面临三项最直接的维护障碍：
1. **可视化编辑器内无法查找/替换**：仅源码视图具备 CodeMirror 单文件查找，作者在 WYSIWYG 模式下查找术语或批量替换文本必须切回源码。
2. **缺乏跨文件搜索与结构化查询**：无法跨全手册执行文本、正则、XPath 3.1 或按 DITA 标签/属性检索与受控批量替换。
3. **缺乏反向引用（Where-Used）与安全重构**：重命名/移动文件（含图片）、重命名 Key 或修改 Topic/Element `@id` 不会自动更新引用，删除高复用目标也无影响预警，极易产生断链与损坏 `conref`/`conkeyref`。

**Phase 23** 补齐商业级 DITA 维护铁三角，全链路严格遵循以下工程不变量：
- **100% 无损 XML 往返与最小 Git Diff**：重构重写基于 `slimdom` 原位更新属性并经 `serializeXml()` 确定性序列化，保留 XML 声明、`<!DOCTYPE>`、注释、PI、CDATA、命名空间与原始属性顺序；批量替换与重构输出均强制通过 `checkXmlWellFormed()` 门禁。
- **同构零 Node 依赖**：`@dita/core` 新增全部内核代码零 `node:*` 导入，严格以 `node.nodeType` 常量判断节点类型（绝不使用 `instanceof slimdom.*`），同时支持 API 模式与浏览器离线演示模式（`memory`）。
- **严守 Phase 13 干净基线与个人草稿叠加层**：所有只读查询（搜索、Where-Used、Health、预览）均读取调用者的 `User Overlay` 且绝不隐式创建分支/worktree；所有写操作（批量替换、安全重构）在单 SQLite 事务内原子落入调用者的 `working_drafts` 与 `file_locks`，**共享 `workDir` 永远保持 `git status --porcelain === ''`**，遇他人独占锁绝不越权覆盖。
- **双语国际化零退化**：全栈新增文案同步维护 `zh-CN` / `en`，零硬编码中文，满足 `i18n-parity` 与 `no-hardcoded-cjk` 门禁。

```mermaid
flowchart TB
    subgraph Core["@dita/core (纯同构内核 · 零 Node 依赖)"]
        RefGraph["semantics/reference-graph.ts\n增量出边提取 + O(1) 反向查询 + 孤儿/未用资产健康报告"]
        Search["semantics/workspace-search.ts\nPlain / Regex / XPath 3.1 / Element-Attr 搜索与替换规划"]
        Refactor["semantics/refactor-engine.ts\nslimdom 无损引用重写 (File / Key / Topic·Element ID)"]
        SemIdx["semantics/semantic-engine.ts\nDitaSemanticIndex 集成 ReferenceGraph & cloneWithOverlay()"]
    end

    subgraph API["@dita/api (Phase 13 Draft Overlay + 锁守门)"]
        WhereAPI["GET /api/semantics/where-used\nGET /api/semantics/health\n(严格只读 User Overlay)"]
        SearchAPI["POST /api/search/query\nPOST /api/search/replace-preview\nPOST /api/search/replace-apply"]
        RefactorAPI["POST /api/refactor/preview\nPOST /api/refactor/apply\nPOST /api/files/rename (+updateReferences)"]
    end

    subgraph Web["@dita/web (工作台集成 · 遵循 workbench-ux-architecture)"]
        VisualFind["editor/visual/{find-plugin.ts, VisualFindBar.tsx}\n可视化画布 Cmd/Ctrl+F & Cmd/Ctrl+H (跨行内节点匹配 + 单步撤销)"]
        GlobalSearch["components/WorkspaceSearchPanel.tsx\n左栏第 3 Tab「搜索」(Cmd/Ctrl+Shift+F) + 健康度入口"]
        WhereDrawer["components/WhereUsedDrawer.tsx\n文件树 / Map 树 / Keyspace / 复用面板 / 属性面板统一入口 + 删除影响守卫"]
        RefactorDlg["components/SafeRefactorDialog.tsx\n多文件 MergeView Diff 预览 + 锁冲突告警 + 未保存页签守卫 + 一键落草稿"]
    end

    RefGraph --> SemIdx
    SemIdx --> WhereAPI --> WhereDrawer
    Search --> SearchAPI --> GlobalSearch
    Refactor --> RefactorAPI --> RefactorDlg
    RefGraph --> Refactor
    GlobalSearch --> RefactorDlg
    WhereDrawer --> RefactorDlg
```

---

## 二、待用户评审与确认的关键设计决策（User Review Required）

> [!IMPORTANT]
> 请在批准计划前确认以下 4 项关键行为契约（括号内为推荐默认方案）：

1. **批量替换与安全重构的并发锁策略（推荐方案）**
   - **未锁定文件**：当 `writer` 或 `admin` 执行 `POST /api/search/replace-apply` 或 `POST /api/refactor/apply` 时，服务端在同一 SQLite 事务内为受影响的**未锁定文件自动签出加锁**（记录 `autoLockedPaths` 与审计日志）并写入 `working_drafts`，避免作者在重命名前手动逐个签出十几个引用文件。
   - **他人已锁定文件**：**严格不越权覆盖**（对 `writer` 与 `admin` 一视同仁，遵循 `versioning-model.md` §3.2）。
     - **安全重构（File / Key / ID 重命名）**：默认采用**全有或全无（Atomic All-or-Nothing）**——只要任意受影响文件被他人锁定，预览与执行均明确列出锁冲突文件及持锁人并阻止应用，防止留下半截断链。
     - **批量搜索替换**：默认阻断，但允许在预览弹窗中显式勾选 **「跳过他人已锁定文件」**（`skipLockedByOthers: true`），对未锁定与本人持锁的文件落草稿，并在结果中明确列出跳过清单。

2. **已打开标签页的未保存内存修改守卫（推荐方案）**
   - 在前端点击「应用批量替换」或「应用安全重构」前，若任意受影响文件路径在当前浏览器 `openTabs` 中存在尚未保存到草稿的脏缓冲（`tab.xml !== tab.baselineXml`），弹窗将提示冲突页签列表并提供一键 **「先保存这些页签并继续」**，避免服务端基于旧草稿改写导致前端未保存修改静默丢失。

3. **搜索与健康度检查合并入 Map 面板单行分段切换（修订定稿）**
   - `LeftSidebar.tsx` 保持紧凑 4-Tab 底部导航轨（`文件 / Map 树 / 版本 / 任务`）。
   - `MapTreePanel.tsx` 将 `目录 / Keys (N) / 搜索 / 健康度`（英文 `Tree / Keys (N) / Search / Health`）统一合并为 Root Map 标题栏下方的**单行分段切换（`role="tablist"`）**，点击任意一项直接切换对应视图（空 Map 时保留 `目录 / 搜索 / 健康度` 三项），无多余按钮行与单独的「返回 Map」顶栏；全局快捷键 `Cmd/Ctrl+Shift+F`（聚焦搜索）与 `Cmd/Ctrl+Shift+H`（展开批量替换）自动展开左栏并切入 Map 面板的搜索视图。
   - 可视化编辑器的「查找」按钮位于 `VisualEditorSubHeader` 左侧显眼位置（紧邻标签显示模式），`VisualFindBar` 替换行内置显式 **「撤销替换」** 按钮一键回退单次/全部替换。

4. **归档规划文档同步**
   - 批准并实施完成后，将本计划同步归档至 `docs/plans/phase23-search-where-used-refactor.md` 并更新 `docs/README.md` 索引（已确认归档并进入实施阶段）。

---

## 三、分阶段实施与变更清单（Proposed Changes）

> 实施时按 **Stage 1 (`@dita/core`) → Stage 2 (`@dita/api`) → Stage 3 (`@dita/web`) → Stage 4 (E2E & 文档)** 推进；同一 Stage 内各模块文件所有权严格互斥，便于后续通过 `pi` worker 串行/分片落地并逐层验证。

---

### Stage 1：`@dita/core` 同构内核（Reference Graph · Workspace Search · Refactor Engine）

#### [NEW] [reference-graph.ts](../../packages/dita-core/src/semantics/reference-graph.ts)

职责：从单个已解析文档增量提取所有 DITA 1.3 出边引用，提供按文件 / 元素 ID / Key / 图片资产的快速反向查询（Where-Used）及工作区健康度分析。

- **核心数据结构**：
  ```ts
  export type ReferenceKind =
    | 'map-topicref'
    | 'map-mapref'
    | 'map-keydef'
    | 'ditavalref'
    | 'xref'
    | 'link'
    | 'conref'
    | 'conkeyref'
    | 'keyref'
    | 'image';

  export interface ReferenceEdge {
    id: string;
    kind: ReferenceKind;
    sourceFilePath: string;
    sourceTagName: string;
    attrName: 'href' | 'conref' | 'conkeyref' | 'keyref' | 'conrefend';
    rawValue: string;
    line: number;
    column: number;
    elementPath: number[];
    contextSnippet: string;
    targetFilePath?: string;
    targetTopicId?: string;
    targetElementId?: string;
    targetKeyName?: string;
    /** Present on indirect key-based lookups resolved against an active Root Map keyspace. */
    viaKey?: string;
  }

  export type WhereUsedTarget =
    | { kind: 'file'; filePath: string }
    | { kind: 'element'; filePath: string; topicId: string; elementId?: string }
    | { kind: 'key'; key: string; keyscope?: string }
    | { kind: 'asset'; filePath: string };

  export interface WhereUsedResult {
    target: WhereUsedTarget;
    rootMapPath: string | null;
    totalCount: number;
    directCount: number;
    indirectCount: number;
    references: ReferenceEdge[];
    /** Populated for `kind: 'key'`: all matching definitions in the active keyspace (winning + shadowed). */
    definitions?: KeyDefinition[];
  }

  export interface WorkspaceHealthTargetSummary {
    kind: 'file' | 'element' | 'key' | 'asset';
    label: string;
    filePath?: string;
    topicId?: string;
    elementId?: string;
    key?: string;
    referenceCount: number;
  }

  export interface WorkspaceHealthReport {
    rootMapPath: string | null;
    stats: {
      totalTopics: number;
      totalMaps: number;
      totalDitavals: number;
      totalAssets: number;
      totalReferences: number;
      orphanTopicCount: number;
      unmountedTopicCount: number;
      unusedImageCount: number;
    };
    /** Topics neither reachable from Root Map (or any map) nor referenced by any xref/link/conref/keydef. */
    orphanTopics: Array<{ filePath: string; title?: string; rootTag: string }>;
    /** Topics not reachable from the active Root Map closure (may still be warehouse/conref targets). */
    unmountedTopics: Array<{ filePath: string; title?: string; rootTag: string; incomingRefCount: number }>;
    /** Image assets with zero incoming references from any topic or map. */
    unusedImages: Array<{ filePath: string }>;
    /** Top-N most referenced targets (files, elements, keys) for quick impact visibility. */
    mostReusedTargets: WorkspaceHealthTargetSummary[];
  }
  ```

- **关键提取与 DITA 1.3 细节**：
  1. **单文件增量提取 `extractFileReferences(filePath, parsedDoc)`**：
     - 严格使用 `node.nodeType === 1` 遍历 DOM，跳过 `scope="external"` / `scope="peer"` 以及外链协议（`resolveDitaHref().isExternal === true`）。
     - `.ditamap` 中区分 `ditavalref`、`map-mapref`（`<mapref>` 或 `format="ditamap"` 或 `.ditamap` 后缀）、`map-keydef`（带 `@keys` 且带 `@href`）与其他 `map-topicref`。
     - Topic（及 Map 内部）中提取 `<xref href>`、`<link href>`、`<image href>`，以及任意带 `@conref`、`@conkeyref`、`@conrefend`、`@keyref` 的元素。
     - **DITA 1.3 同主题简写解析**：当 `@conref` / `@conrefend` 为 `#./elemId` 时，解析 `targetFilePath = sourceFilePath`、`targetTopicId = enclosingTopicId`、`targetElementId = elemId`；当 `@href` 为 `#topicId` 或 `#topicId/elemId` 时，正确填充 `targetFilePath = sourceFilePath`。
     - `conrefend` 若指向同文件/目标文件的结束元素，也产出独立 `attrName: 'conrefend'` 出边，保证重命名元素 ID 或文件时**同步覆盖区间尾端**。
  2. **反向查询 `ReferenceGraph` 类**：
     - 内部保存 `edgesBySource: Map<string, ReferenceEdge[]>`，并提供 `clone()` 浅拷贝方法供 `DitaSemanticIndex.cloneWithOverlay()` 复用（**零未改动文件重扫**）。
     - 反向索引 `byTargetFile` / `byTargetKey` 惰性构建并在 `setFileEdges` / `removeFile` 时标记脏位。
     - `queryWhereUsed(target, keyspace, options)`:
       - `kind: 'file'`：返回所有 `targetFilePath === normPath` 的直接引用；若 `includeIndirect !== false` 且 `keyspace` 存在，额外查出所有 `resolvedHref === normPath` 的 Key，将引用这些 Key 的 `keyref`/`conkeyref` 标记 `viaKey: def.qualifiedKey` 合并返回。
       - `kind: 'element'`：同时命中直连 `#topicId` / `#topicId/elemId`、同文件 `#./elemId`、以及指向该文件 Key 的 `conkeyref="k/elemId"` / `keyref="k/elemId"`。
       - `kind: 'key'`：匹配 `targetKeyName === qualifiedKey` 或（无作用域时）`targetKeyName === key`，附带 `keyspace.allDefinitions` 中的定义列表。
       - `kind: 'asset'`：命中所有引用该图片/资产路径的 `image`、`xref`、`keydef`、`topicref`。
  3. **健康度分析 `computeWorkspaceHealth(...)`**：
     - 沿 `rootMapPath`（未指定时聚合全部 `.ditamap`）BFS 收集所有可达 Topic 与子 Map（防环）。
     - 精准区分 `unmountedTopics`（未挂载但可能是 Warehouse 复用源）与 `orphanTopics`（未挂载且零任何入边），避免把 Warehouse Topic 误报为无用孤儿。

---

#### [NEW] [workspace-search.ts](../../packages/dita-core/src/semantics/workspace-search.ts)

职责：纯同构跨文件搜索引擎（4 模式）与带 XML 良构门禁的批量替换规划器。

- **核心接口**：
  ```ts
  export type WorkspaceSearchMode = 'plain' | 'regex' | 'xpath' | 'element-attr';
  export type WorkspaceSearchScope = 'workspace' | 'active-map-closure' | 'current-file';

  export interface ElementAttrFilter {
    tagName?: string;       // e.g. 'note', 'xref', '*' or empty
    attrName?: string;      // e.g. 'type', 'audience'
    attrValue?: string;     // substring / exact / regex match on attribute value
    attrValueMatch?: 'contains' | 'exact' | 'regex';
    textContains?: string;  // optional text content filter
  }

  export interface WorkspaceSearchQuery {
    mode: WorkspaceSearchMode;
    query: string;
    caseSensitive?: boolean;
    wholeWord?: boolean;
    /** Plain/Regex only: when true, match only inside XML text nodes (skipping tags, attrs, comments, DOCTYPE). */
    textOnly?: boolean;
    elementFilter?: ElementAttrFilter;
    scope?: WorkspaceSearchScope;
    currentFilePath?: string | null;
    rootMapPath?: string | null;
    fileKinds?: ReadonlyArray<'topic' | 'ditamap' | 'ditaval'>;
    topicTypes?: ReadonlyArray<'concept' | 'task' | 'reference' | 'topic'>;
    pathGlob?: string;
    maxMatches?: number;    // default 2000
  }

  export interface WorkspaceSearchMatch {
    id: string;             // deterministic: `${filePath}:${startOffset}:${endOffset}` or xpath path
    filePath: string;
    line: number;
    column: number;
    startOffset: number;
    endOffset: number;
    matchedText: string;
    lineText: string;
    matchStartInLine: number;
    matchEndInLine: number;
    /** Present for xpath / element-attr / textOnly matches */
    tagName?: string;
    attrName?: string;
    elementPath?: number[];
    /** Whether this match supports automated replacement. */
    replaceable: boolean;
  }

  export interface WorkspaceSearchFileGroup {
    filePath: string;
    fileKind: DitaFileKind;
    title?: string;
    rootTag?: string;
    matches: WorkspaceSearchMatch[];
  }

  export interface WorkspaceSearchResult {
    mode: WorkspaceSearchMode;
    totalMatches: number;
    totalFiles: number;
    truncated: boolean;
    durationMs: number;
    files: WorkspaceSearchFileGroup[];
    /** Non-fatal per-file warnings (e.g. malformed XML skipped by XPath mode). */
    warnings: string[];
  }
  ```

- **实现要点**：
  1. **POSIX Glob 过滤器**（纯 TS 零依赖）：将 `*`、`**`、`?` 编译为正则，支持 `concepts/**`、`*.ditamap`、`topics/install-*.dita`。
  2. **Scope 裁剪**：`active-map-closure` 复用 `DitaSemanticIndex` 的 Map 图展开（含子 Map 本身 + 挂载的 Topic + 引用到的 Warehouse），确保与左侧目录树一致。
  3. **Text-Only 搜索与替换**：
     - 通过 `parseXml(xml, { position: true })` 定位文本节点区间，或利用无损 XML 词法扫描（跳过 `<?...?>`、`<!DOCTYPE ...>`、`<!--...-->`、`<![CDATA[...]]>` 与 `<tag ...>` 开闭标签，仅扫描正文文本区段），计算精确字符偏移 `startOffset`/`endOffset` 与行列号。
     - 在 `textOnly` 模式下替换文本时，自动对替换串执行 XML 文本转义（`&` / `<` / `>`），从根本上避免破坏 XML 标签结构！
  4. **XPath 3.1 搜索**：
     - 复用 `evaluateXPathToNodes`（`fontoxpath`），同时支持先试跑 `evaluateXPath` 捕获语法错误并抛出带结构的 `WorkspaceSearchError('invalid-xpath', message)`。
     - 对命中的 Element / Text / Attribute / Comment / PI 节点通过 `getNodeSourceRange()` 提取准确 `line`/`column`/`offset`；属性节点回溯 `ownerElement` 位置。
  5. **`planWorkspaceReplace(index, query, replacement, selectedMatchIds?)`**：
     - 支持 `plain`、`regex`（支持 `$1`/`$&` 捕获组替换）、以及 `element-attr`（当指定 `attrName` 时基于 `slimdom` 原位修改该属性值并 `serializeXml()`，保证最小 Diff！）。
     - 每个候选文件均执行 `checkXmlWellFormed(afterXml)`；若 `wellFormed === false`，返回 `xmlError` 并在应用阶段禁止提交。

---

#### [NEW] [refactor-engine.ts](../../packages/dita-core/src/semantics/refactor-engine.ts)

职责：基于 `slimdom` + `serializeXml()` 的确定性无损引用重构规划器（三大核心重构）。

- **核心接口**：
  ```ts
  export type RefactorRequest =
    | {
        kind: 'rename-file';
        fromPath: string;
        toPath: string;
        rootMapPath?: string | null;
      }
    | {
        kind: 'rename-key';
        oldKey: string;
        newKey: string;
        keyscope?: string;
        rootMapPath?: string | null;
      }
    | {
        kind: 'rename-id';
        filePath: string;
        oldId: string;
        newId: string;
        targetKind: 'topic' | 'element';
        topicId?: string;
        rootMapPath?: string | null;
      };

  export interface RefactorEditItem {
    line: number;
    column: number;
    tagName: string;
    attrName: string;
    oldValue: string;
    newValue: string;
    reason: string;
  }

  export interface RefactorFileChange {
    filePath: string;
    /** For `rename-file`, the primary file's destination path. */
    newFilePath?: string;
    role: 'primary' | 'reference' | 'keydef';
    isBinary?: boolean;
    beforeXml: string;
    afterXml: string;
    edits: RefactorEditItem[];
    wellFormed: boolean;
    xmlError?: XmlParseError;
  }

  export interface RefactorPlan {
    kind: RefactorRequest['kind'];
    canApply: boolean;
    blockingErrors: string[];
    warnings: string[];
    notes: string[];
    /** Summary of indirect key-based refs kept intact automatically (e.g. during file rename). */
    preservedIndirectCount: number;
    changes: RefactorFileChange[];
  }
  ```

- **三大规划器关键算法与边界保护**：
  1. **原位保序属性修改辅助函数 `setAttrInPlace(el, attrName, newValue)`**：
     - 遍历 `el.attributes` 找到同名属性后直接修改 `attr.value = newValue`，避免 `removeAttribute` + `setAttribute` 改变属性顺序；仅在不存在时调用 `el.setAttribute`。
  2. **`planFileRenameRefactor(index, req, { assetPaths })`**：
     - 校验 `fromPath !== toPath`，目标路径不与已有文件/资产冲突，拒绝路径越界。
     - **A. 外部引用者更新**：查出 `ReferenceGraph` 中所有指向 `fromPath` 的文件（`.ditamap` / `.dita` / `.xml`），对每个命中元素的 `@href` / `@conref` / `@conrefend`，用 `computeRelativeDitaHref(sourceFilePath, toPath)` 重算相对路径并**完整保留 `#fragment`**。
     - **B. 被移动文件自身相对路径重算**（当目录变化且为 XML 文件时）：遍历被移动文件内的全部本地相对 `@href`、`@conref`、`@conrefend`（含 `<image href>`、`<xref href>`、`<topicref href>`、`<mapref href>`、`<ditavalref href>` 等）：
       - 先基于 `fromPath` 解析出 `targetPath`（`resolveDitaHref(fromPath, raw)`）；
       - 若指向自身（`targetPath === fromPath`）：若原值为纯 `#fragment` 或 `#./...` 则保持不变；若显式带文件名（如 `old.dita#t/p1`）则重写为 `basenamePosix(toPath) + '#' + fragment`；
       - 若指向其它本地文件/图片：用 `computeRelativeDitaHref(toPath, targetPath)` 重算新相对路径并拼回 `#fragment`！
     - **C. 二进制图片重命名**：若 `fromPath` 为图片资产，`changes` 中包含 `{ filePath: fromPath, newFilePath: toPath, role: 'primary', isBinary: true, beforeXml: '', afterXml: '', edits: [] }`，所有引用该图片的 `<image href>` / `<keydef href>` / `<xref href>` 自动重写。
     - **D. 间接 Key 引用提示**：统计通过 `<keydef>` 间接引用 `fromPath` 的 `keyref`/`conkeyref` 数量，写入 `preservedIndirectCount` 与 `notes`。
  3. **`planKeyRenameRefactor(index, req)`**：
     - 校验 `DITA_KEY_NAME_PATTERN.test(newKey)`，检查同 `keyscope` 下无重名 Key 冲突。
     - **Map 定义更新**：定位所有包含 `oldKey` token 的 `keys` 属性（匹配目标 `keyscope`），仅替换精确空白分隔的 token（如 `keys="prod_a prod_b"` 改 `prod_a` → `prod_x` 得 `keys="prod_x prod_b"`，绝不误伤前缀相似的 `prod_abc`）。
     - **全库引用更新**：更新所有匹配作用域的 `@keyref`（`oldKey` → `newKey`、`oldKey/elem` → `newKey/elem`、`scope.oldKey` → `scope.newKey`）、`@conkeyref`（`oldKey/elem` → `newKey/elem`）以及配套 `@conrefend`（当同元素带 `@conkeyref` 且 `@conrefend` 匹配 `oldKey/...` 或 `scope.oldKey/...`）。
     - 若存在跨作用域同名 Key 的潜在歧义引用，写入 `warnings` 明确提示。
  4. **`planElementIdRenameRefactor(index, req)`**：
     - 校验 `newId` 符合 XML NCName（`/^[A-Za-z_][A-Za-z0-9._-]*$/`），校验同 Topic 作用域内无 ID 碰撞（`targetKind === 'topic'` 查同文件 Topic ID；`targetKind === 'element'` 查所属 Topic 内元素 ID）。
     - **目标自身更新**：修改目标元素 `@id` 为 `newId`。
     - **全库引用更新**：
       - 同文件与跨文件 `@href` / `@conref` / `@conrefend`：
         - `targetKind === 'topic'`：`#oldId` → `#newId`、`#oldId/anyChild` → `#newId/anyChild`；
         - `targetKind === 'element'`：`#topicId/oldId` → `#topicId/newId`、同文件 `#./oldId` → `#./newId`。
       - **Key 间接引用同步更新**：若 `targetKind === 'element'`，查出当前 Keyspace 中所有 `resolvedHref === filePath`（且未指向其他特定子主题）的 Key，自动将全库 `conkeyref="k/oldId"`、`keyref="k/oldId"` 以及配套 `conrefend="k/oldId"` 重写为 `k/newId`！
       - 若 `targetKind === 'topic'` 且 `<keydef href="file.dita#oldId">` 携带片段，同步更新该 `<keydef>` 的 `#fragment`。

---

#### [MODIFY] [semantic-engine.ts](../../packages/dita-core/src/semantics/semantic-engine.ts) & [index.ts](../../packages/dita-core/src/index.ts)

- 在 `DitaSemanticIndex` 中新增 `private referenceGraph = new ReferenceGraph()`：
  - `loadFiles` / `indexSingleFile`：文档良构解析完成后调用 `this.referenceGraph.updateFromParsedDoc(filePath, check.parsed)`；语法错误或删除时 `removeFile(filePath)`。
  - `removeFile` / `renameFile`：同步更新 `referenceGraph`。
  - `cloneWithOverlay(ops)`：浅拷贝 `this.referenceGraph.clone()`，仅对 `ops` 涉及的文件增量更新（保持 Phase 13「零未改动 XML 重解析」不变量）。
  - 暴露只读访问器与查询方法：
    - `getFileContent(filePath: string): string | undefined`
    - `getReferenceGraph(): ReferenceGraph`
    - `queryWhereUsed(target, rootMapPath, options): WhereUsedResult`
    - `computeWorkspaceHealth(rootMapPath, assetPaths): WorkspaceHealthReport`
- 在 `packages/dita-core/src/index.ts` 中导出 `reference-graph.ts`、`workspace-search.ts`、`refactor-engine.ts` 的全部公开类型与函数。
- 在 `packages/dita-core/src/i18n/messages.ts` 补充核心重构校验/诊断文案（`zh-CN` & `en` 对齐）。

---

### Stage 2：`@dita/api` 服务端路由、叠加层事务与锁守门

#### [MODIFY] [semantic-indexer.ts](../../apps/api/src/modules/indexer/semantic-indexer.ts) & [routes.ts](../../apps/api/src/modules/indexer/routes.ts)

- `WorkspaceSemanticIndexer` 新增只读方法（均通过 `getEffectiveState(branch, userId)` 读取调用者的 `User Overlay`）：
  - `getEffectiveIndexSnapshot(branch?, userId?)`: 返回 `{ index: DitaSemanticIndex, assetPaths: ReadonlySet<string>, indexedAt: number }`（供 `SearchService` 和 `RefactorService` 复用，避免重复建索引）。
  - `queryWhereUsed(params: { target: WhereUsedTarget; rootMapPath: string | null; includeIndirect?: boolean; branch?: string; userId?: string }): Promise<WhereUsedResult>`
  - `getWorkspaceHealth(params: { rootMapPath: string | null; branch?: string; userId?: string }): Promise<WorkspaceHealthReport>`
- `apps/api/src/modules/indexer/routes.ts` 新增两条只读端点：
  - **`GET /api/semantics/where-used`**：Query 参数 `kind` (`file|element|key|asset`)、`filePath`、`topicId`、`elementId`、`key`、`keyscope`、`rootMap`、`branch`、`includeIndirect`；Zod 校验；返回 `WhereUsedResult`。
  - **`GET /api/semantics/health`**：Query 参数 `rootMap`、`branch`；返回 `WorkspaceHealthReport`。

---

#### [MODIFY] [draft-service.ts](../../apps/api/src/modules/locks/draft-service.ts) & [audit-service.ts](../../apps/api/src/modules/git/audit-service.ts)

- **`DraftService.markRenamed`**: 扩展 `MarkRenamedInput` 支持可选 `binaryBuffer?: Buffer` 与 `binaryExt?: string`。当重命名基线中的二进制图片资产（尚未有 `fromDraft`）时，将图片字节写入仓库外 `draft-assets/<projectId>/<draftId><ext>` 并设置 `assetBlobPath`、`content: null`，确保：
  - 重命名后 `readBinaryAssetWithOverlay()` 立即在新路径渲染图片；
  - 签入时 `LockService.checkin()` 将其识别为 `binary: true` 跳过 XML 校验并原子移动落盘。
- **`VersionAuditAction`**（`audit-service.ts`）：新增 `'batch_replace'` 与 `'refactor'` 两个审计动作，记录受影响文件数、自动加锁路径与重构类型（JSON 详情），保持 `version_audit_logs` 完整可追溯。

---

#### [NEW] [search-service.ts](../../apps/api/src/modules/search/search-service.ts) & [routes.ts](../../apps/api/src/modules/search/routes.ts)

职责：基于 `User Overlay` 执行全库搜索、带锁态与哈希的替换预览、以及单事务批量写入个人草稿。

- **端点契约**：
  1. **`POST /api/search/query`**（全角色只读，含 `viewer`）：
     - Zod 校验 `WorkspaceSearchQuery`（拒绝空 query，除非 `mode === 'element-attr'` 且至少有一项过滤条件；限制 `maxMatches <= 5000`）。
     - 调用 `@dita/core` `searchWorkspace(state.index, query)`。
     - 返回 `WorkspaceSearchResult`（大载荷支持 `sendMaybeGzipJson`）。
  2. **`POST /api/search/replace-preview`**（`writer` / `admin`；`viewer` 返回 `403`）：
     - 调用 `planWorkspaceReplace(state.index, query, replacement, selectedMatchIds)`。
     - 对每个命中文件查询 `LockService.find(projectId, branch, filePath)`（结合 `tryReclaimStaleLock` 过期判定），返回：
       - `lockStatus`: `'owned' | 'unlocked' | 'locked-by-other'` + `lockedBy?: { userId, userName }`
       - `baseHash`: `computeContentHash(beforeXml)`
       - `wellFormed` / `xmlError`
       - `beforeXml` / `afterXml` / `matchCount`
  3. **`POST /api/search/replace-apply`**（`writer` / `admin`；`viewer` 返回 `403`）：
     - 入参：`{ files: Array<{ filePath, afterXml, expectedHash? }>, skipLockedByOthers?: boolean }`。
     - **前置校验（全部在写库之前完成）**：
       1. 路径安全校验（`resolveSafeWorkspacePath`）。
       2. 每份 `afterXml` 必须通过 `checkXmlWellFormed()`（否则 `422`）。
       3. 检查每个文件的锁归属：若被他人持有且未过期，记录入 `lockConflicts`；当 `!skipLockedByOthers && lockConflicts.length > 0` 时返回 `409`（附 `lockConflicts` 清单，零写入）。
       4. 校验 `expectedHash` 与当前 Overlay 内容哈希一致（不一致则 `409 files.staleContent`）。
     - **单 SQLite 事务原子写入**（`db.transaction(...)`）：
       - 为所有待写入的未锁定文件插入 `file_locks`（或刷新本人已有锁的 `updatedAt`）。
       - 为每个文件调用 `drafts.upsertTextDraft({ op: existsInBaseline ? 'edit' : 'create', ... })`。
       - 写入 `audit.record({ action: 'batch_replace', ... })`。
       - 事务提交后 `drafts.bumpDraftRev(projectId, branch, user.id)`。
     - **绝不触碰共享 `workDir`**！

---

#### [NEW] [refactor-service.ts](../../apps/api/src/modules/refactor/refactor-service.ts) & [routes.ts](../../apps/api/src/modules/refactor/routes.ts)

职责：安全重构的预览与原子草稿落盘。

- **端点契约**：
  1. **`POST /api/refactor/preview`**（`writer` / `admin`；`viewer` 返回 `403`）：
     - 入参：判别联合体 `rename-file` | `rename-key` | `rename-id`（Zod 校验 + 路径安全检查）。
     - 在调用者 `User Overlay` 上运行 `@dita/core` 重构规划器，生成 `RefactorPlan`。
     - 检查全部受影响路径（`rename-file` 需同时检查 `fromPath`、`toPath` 及所有引用文件）的锁状态：
       - 若任一路径被他人锁定，填充 `lockConflicts[]` 并将 `canApply = false`。
     - 为每个文本变更文件附带 `baseHash = computeContentHash(beforeXml)` 与 `lockStatus`。
     - 返回 `RefactorPreviewResponse`。
  2. **`POST /api/refactor/apply`**（`writer` / `admin`；`viewer` 返回 `403`）：
     - 入参：同一重构请求 + 可选 `expectedHashes?: Record<string, string>`。
     - 在服务端实时重新计算 `RefactorPlan`（防止客户端伪造任意改写），核验：
       - `blockingErrors.length === 0`；
       - 全部文本变更 `wellFormed === true`；
       - **零他人锁冲突**（含 `fromPath`、`toPath` 与全部引用文件，遇冲突返回 `409`）；
       - 若传入 `expectedHashes`，逐一比对当前 Overlay 哈希防并发覆盖（`409 files.staleContent`）。
     - **单 SQLite 事务原子落草稿**：
       - 为全部受影响路径获取/刷新 `file_locks`（`rename-file` 遵循 Phase 13 语义同时锁住 `fromPath` 与 `toPath`，若原文件为 `create`-only 草稿则按 `lockForRename` 转移锁）。
       - 对 `rename-file`：若是二进制图片，读取 `readBinaryAssetWithOverlay()` 并调用 `drafts.markRenamed({ ..., binaryBuffer, binaryExt })`；若是 XML 文件，以重算自身相对路径后的 `afterXml` 调用 `drafts.markRenamed(...)`。
       - 对所有其他引用文件：调用 `drafts.upsertTextDraft(...)`。
       - 写入 `audit.record({ action: 'refactor', targetPath, details: { kind, appliedPaths, autoLockedPaths } })`。
       - 事务完成后 `drafts.bumpDraftRev(...)`。
     - 返回 `{ appliedPaths, autoLockedPaths, renamed?: { fromPath, toPath }, updatedHashes, preservedIndirectCount, warnings }`。

---

#### [MODIFY] [files/routes.ts](../../apps/api/src/modules/files/routes.ts), [index.ts](../../apps/api/src/index.ts), [api/i18n/messages.ts](../../apps/api/src/i18n/messages.ts)

- `apps/api/src/modules/files/routes.ts`：
  - `renameSchema` 扩展可选字段 `updateReferences?: boolean` 与 `rootMapPath?: string | null`。
  - 省略或为 `false` 时完全保持既有行为（100% 向后兼容）；为 `true` 时在 Overlay 模式下委托 `RefactorService.apply({ kind: 'rename-file', ... })`，返回 `{ fromPath, toPath, isDraft: true, appliedPaths, autoLockedPaths }`。
- `apps/api/src/index.ts`：
  - 实例化 `SearchService` 与 `RefactorService`，注册 `registerSearchRoutes(app, ...)` 与 `registerRefactorRoutes(app, ...)`，并将 `refactorService` 注入 `registerWorkspaceFileRoutes` 的 `security` 依赖。
- `apps/api/src/i18n/messages.ts`：新增 `search.*` 与 `refactor.*` 双语错误/提示键（如 `refactor.lockedByOther`、`search.invalidRegex`、`search.invalidXpath`、`search.replaceMalformedXml`）。

---

### Stage 3：`@dita/web` 工作台集成（4 大前端交互支柱）

#### 3.1 API 客户端与离线（Memory）适配层

#### [NEW] [search-refactor-api.ts](../../apps/web/src/services/search-refactor-api.ts)

- 封装全部 Phase 23 HTTP 请求（复用 `applyScopeHeaders`、`apiUrl` 与请求 locale）：
  - `queryWorkspaceSearch(query)` → `POST /api/search/query`
  - `previewWorkspaceReplace(payload)` → `POST /api/search/replace-preview`
  - `applyWorkspaceReplace(payload)` → `POST /api/search/replace-apply`
  - `fetchWhereUsed(params)` → `GET /api/semantics/where-used`
  - `fetchWorkspaceHealth(rootMapPath?)` → `GET /api/semantics/health`
  - `previewRefactor(req)` → `POST /api/refactor/preview`
  - `applyRefactor(req)` → `POST /api/refactor/apply`
- 同时提供纯前端 `memory` 模式回退辅助函数（直接调用 `@dita/core` 在 `DitaSemanticIndex` 上执行搜索、Where-Used、Health 与内存重构），让 GitHub Pages 离线演示也能完整体验 Phase 23！

---

#### 3.2 可视化编辑器内查找与替换（`Cmd/Ctrl+F` & `Cmd/Ctrl+H`）

#### [NEW] [find-plugin.ts](../../apps/web/src/editor/visual/find-plugin.ts)

- 独立 ProseMirror 插件 `DITA_FIND_KEY`：
  - **跨行内元素扁平字符映射**：按 textblock 遍历文本与行内节点（如 `<p>执行 <b>dita</b> 命令</p>`），将字符映射到准确 PM `pos`（非文本行内原子节点映射为占位分隔符 `\uFFFC`，防止跨图片误匹配），完美支持跨 `<b>`/`<i>`/`<codeph>`/`<ph>` 边界的查找与整词/正则匹配。
  - **装饰高亮**：通过 `DecorationSet.create(doc, ...)` 渲染 `.dita-find-match`（浅琥珀底）与 `.dita-find-match-active`（深琥珀底 + 聚焦描边）。
  - **单步可撤销替换命令**：
    - `replaceActiveVisualMatch(view)`: 替换当前命中项（跨行内边界时按分段倒序在单事务内替换文本片段），自动跳至下一处。
    - `replaceAllVisualMatches(view)`: 倒序应用全部替换于**单个 ProseMirror Transaction**，按一次 `Cmd/Ctrl+Z` 即可完整撤销全部替换！
  - 文档发生变更（`tr.docChanged`）时自动重算匹配列表，避免装饰偏移。

#### [NEW] [VisualFindBar.tsx](../../apps/web/src/editor/visual/VisualFindBar.tsx)

- 渲染于 `VisualEditor` 内部（位于 `VisualEditorSubHeader` / `EditorToolbar` 下方右对齐浮动条，严格遵守 `workbench-ux-architecture.md` 壳层包含原则）。
- 交互细节：
  - 支持 `Aa`（区分大小写）、`Ab|`（全词匹配）、`.*`（正则，含非法正则红色微提示）、命中计数 `i / N`（无结果红色提示）、上一处/下一处、展开/收起替换行、单条替换、全部替换、关闭按钮。
  - 快捷键：`Enter` 下一处、`Shift+Enter` 上一处、`Escape` 关闭并恢复画布焦点。
  - 只读态（`readOnly === true`）：查找完全可用，替换行隐藏/禁用并提示「需检出后才可替换」。

#### [MODIFY] [VisualEditor.tsx](../../apps/web/src/editor/visual/VisualEditor.tsx), [use-visual-editor-view.ts](../../apps/web/src/editor/visual/use-visual-editor-view.ts), [keymap.ts](../../apps/web/src/editor/visual/keymap.ts), [editor-handle.ts](../../apps/web/src/editor/visual/editor-handle.ts), [visual-blocks.css](../../apps/web/src/styles/visual-blocks.css)

- 在 `use-visual-editor-view.ts` 挂载 `createVisualFindPlugin()`。
- 在 `keymap.ts` 绑定 `Mod-f`（打开查找，若当前选区有非空单行文本则自动填入查询框）与 `Mod-h`（打开查找并展开替换）。
- 在 `VisualEditorHandle` 新增 `openFind(options?: { replace?: boolean; query?: string })`、`closeFind()` 与 `locateByElementPath(elementPath: number[])`（便于从全局搜索/Where-Used 跳转后在可视化视图精确高亮定位元素！）。
- 在 `VisualEditorSubHeader.tsx` 右侧紧凑工具区增加一枚小图标按钮（`Search`，带 `Cmd/Ctrl+F` Tooltip），提升功能可发现性而不增加行高。
- 在 `visual-blocks.css` 增加 `.dita-find-match` / `.dita-find-match-active` 样式。

---

#### 3.3 左栏全库搜索与健康度面板（`Cmd/Ctrl+Shift+F`）

#### [NEW] [WorkspaceSearchPanel.tsx](../../apps/web/src/components/WorkspaceSearchPanel.tsx)

- **顶部视图切换**：`全库搜索` | `健康度`（轻量二级分段，点击「健康度」才按需调用 `GET /api/semantics/health`，零首屏开销）。
- **全库搜索视图**：
  - 4 模式分段胶囊：`文本` / `正则` / `XPath` / `元素·属性`。
  - XPath 模式提供 3–4 个一键示例芯片（如 `//note[@type='warning']`、`//*[@conref or @conkeyref]`、`//image[not(alt)]`）。
  - 折叠过滤条：范围（全手册 / 当前 Map 闭包 / 当前文件）、文件类型（Topic / Map / DITAVAL）、Topic 类型、路径通配符（`concepts/**`）。
  - 折叠替换区（仅非 `viewer` 显示；`plain`/`regex`/`element-attr` 支持）：替换输入框 + `预览批量替换…` 按钮（触发 `SafeRefactorDialog` 的批量替换 Diff 预览模式）。
  - 按文件分组的可折叠结果列表：显示文件名、Topic 标题、匹配计数与带高亮片段的命中行；点击单条结果跳转到目标文件对应行（或按当前编辑模式在 Source/Visual 定位）。
- **健康度视图**：
  - 顶部统计卡片（Topic 数 / Map 数 / 引用边总数 / 孤儿 Topic / 未用图片）。
  - 可折叠分组：**孤儿 Topic**（点击打开或安全删除）、**未挂载 Topic**（标注被复用次数，区分 Warehouse）、**未引用图片**（点击预览或删除）、**高频复用热点 Top 10**（点击直接打开 `WhereUsedDrawer`）。

#### [MODIFY] [LeftSidebar.tsx](../../apps/web/src/components/LeftSidebar.tsx) & [editor-store/types.ts](../../apps/web/src/store/editor-store/types.ts)

- `LeftSidebarTab` 扩展为 `'files' | 'map' | 'search' | 'git' | 'assignments'`。
- `LeftSidebarProps` 新增 `searchSlot: ReactNode`，底部 tablist 升级为 5 列响应式布局（带图标+精简标签及无障碍 `aria-selected` / `focusgroup` / `beforematch` 兼容）。

---

#### 3.4 Where-Used 抽屉、安全重构弹窗与全工作台入口挂接

#### [NEW] [WhereUsedDrawer.tsx](../../apps/web/src/components/WhereUsedDrawer.tsx)

- 右侧滑出抽屉（无障碍 `role="dialog"` + `Escape` 关闭）：
  - 展示目标摘要（文件 / 元素 `#topicId/elemId` / Key / 图片资产）、直接引用数 + 经由 Key 间接引用数。
  - 若当前用户可写，顶部提供一键 **`安全重命名…`** CTA 直接进入 `SafeRefactorDialog`。
  - 按引用类型筛选胶囊（全部 / Map / 交叉引用 / 复用 / Key / 图片）。
  - 引用条目展示来源文件、Topic 标题、引用类型徽标、`via key` 标记、行号与上下文片段，点击立即跳转定位。

#### [NEW] [SafeRefactorDialog.tsx](../../apps/web/src/components/SafeRefactorDialog.tsx)

- 统一的**多文件安全变更预览与应用弹窗**，复用现有 CodeMirror 6 [`DiffViewer`](../../apps/web/src/components/DiffViewer.tsx)，承载两种业务模式：
  1. **安全重构模式**（`rename-file` / `rename-key` / `rename-id`）：
     - 顶部目标编辑区（如新文件路径/新 Key 名/新 ID + 实时合法性校验 + `刷新预览`）。
     - 左侧受影响文件列表（主目标 + 所有引用文件，标注角色徽标、改动处数、锁状态图标：`本人持锁` / `将自动检出` / `他人锁定`）。
     - 右侧 `DiffViewer` 并排展示选中文件的最小 XML Diff。
     - 顶部警示条：他人锁冲突详情、未保存打开页签守卫（含一键「保存脏页签并刷新预览」）、以及 Key 间接引用自动保持有效的正向说明。
  2. **批量搜索替换预览模式**（`batch-replace`）：
     - 左侧支持按文件勾选/取消勾选；若存在他人锁冲突，提供显式「跳过他人已锁定文件」复选框；若某文件替换后 XML 不良构则标红并禁止勾选应用。
     - 右侧 `DiffViewer` 展示逐文件替换前后对比。

#### [NEW] [DeleteImpactDialog.tsx](../../apps/web/src/components/DeleteImpactDialog.tsx)（或集成进 `WhereUsedDrawer` / `SafeRefactorDialog`）

- 当用户在 `FileExplorerPanel` 删除文件（Topic / Map / 图片）或在 `KeyspacePanel` 删除 Key 前，先查 `WhereUsedResult`：
  - 若 `totalCount === 0`：直接按原流程确认删除（零额外打扰）。
  - 若 `totalCount > 0`：弹出高复用影响预警对话框，列出受影响的 N 处引用（前 10 条预览 +「查看全部引用」按钮），明确警告删除将导致断链/失效复用，由用户二次确认后才执行删除。

#### [MODIFY] 现有工作台面板入口挂接

1. **[FileExplorerPanel.tsx](../../apps/web/src/components/FileExplorerPanel.tsx)**：
   - 新增可选回调 `onShowWhereUsed?: (filePath: string, kind: WorkspaceFileNode['kind']) => void` 与 `onSafeRenameFile?: (filePath: string) => void`。
   - 文件行操作区增加 `查看引用` 图标按钮；重命名按钮在挂载 `onSafeRenameFile` 时打开 `SafeRefactorDialog`（保留行内快速重命名回退给无回调场景）。
2. **[MapNodeContextMenu.tsx](../../apps/web/src/map-tree/MapNodeContextMenu.tsx)** & **[MapTreePanel.tsx](../../apps/web/src/map-tree/MapTreePanel.tsx)**：
   - 右键菜单对任何指向本地文件（Topic / 子 Map）的节点新增 **`查看引用（Where-Used）`** 与 **`安全重命名文件…`**（非 viewer 可见）。
3. **[KeyspacePanel.tsx](../../apps/web/src/components/KeyspacePanel.tsx)**：
   - 每张 Key 卡片操作区新增 **`查看引用`** 按钮（`onShowKeyWhereUsed`）。
   - 重命名 Key 动作优先唤起 `SafeRefactorDialog`（`onSafeRenameKey`），同步重写所有 `keyref`/`conkeyref`；删除 Key 前检测引用数并触发影响预警。
4. **[ConrefReusePanel.tsx](../../apps/web/src/components/ConrefReusePanel.tsx)**：
   - 每条可复用元素候选行新增 **`查看引用`** 图标按钮（`onShowElementWhereUsed(target)`），一键查看该 Warehouse 片段在全手册被复用的全部位置。
5. **[AttributesPanel.tsx](../../apps/web/src/editor/visual/AttributesPanel.tsx)**：
   - 当选中元素具有 `@id` 时，在 `id` 属性行旁展示紧凑的 **`查看引用`** 与 **`安全重命名 ID`** 图标按钮（非 readOnly 可重命名）。
6. **[App.tsx](../../apps/web/src/App.tsx)** & **[store/editor-store/slices/files.ts](../../apps/web/src/store/editor-store/slices/files.ts)**：
   - 挂载全局快捷键 `Cmd/Ctrl+Shift+F`（展开左栏并切到 `search` Tab 聚焦搜索框）与 `Cmd/Ctrl+Shift+H`（展开搜索并打开替换区）。
   - 统一托管 `whereUsedTarget`、`refactorModalState`、`deleteImpactState` 三个状态与对应弹窗组件。
   - **应用成功后全链路状态同步 `syncAfterBatchMutation({ appliedPaths, renamed })`**：
     1. 刷新 `refreshWorkspaceTree()`（当存在重命名）；
     2. 同步刷新所有受影响的已打开 `openTabs`（更新路径、文件名、重新读取 Overlay 内容与 `contentHash`、`baselineXml = xml`、递增 `visualReloadToken`）；
     3. 重载受影响的 `mapBuffers`（`reloadMapClosure`）；
     4. 刷新 `useGitStore.refreshAll()`（锁状态与个人草稿列表即时更新）；
     5. 刷新 `refreshSemantics()` 与 `refreshDiagnostics()`。
7. **双语国际化文件**：
   - `[NEW]` `apps/web/src/i18n/messages/zh-CN/search-refactor.ts` & `apps/web/src/i18n/messages/en/search-refactor.ts`
   - `[MODIFY]` `apps/web/src/i18n/messages/zh-CN.ts` & `apps/web/src/i18n/messages/en.ts`（并补充 `sidebar.tab.search`）。

---

## 四、验证与测试计划（Verification Plan）

### 4.1 自动化测试清单

1. **`@dita/core` 单元测试**（`pnpm --filter @dita/core test`）：
   - `[NEW] packages/dita-core/test/reference-graph.test.ts`：
     - 覆盖 10 类引用出边提取（`map-topicref` / `map-mapref` / `map-keydef` / `ditavalref` / `xref` / `link` / `conref` / `conkeyref` / `keyref` / `image`）及 `conrefend`、`#./elemId` 简写、外链排除。
     - 验证直接引用 + 经由 Key 的间接 Where-Used 查询。
     - 验证 `cloneWithOverlay()` 增量更新（增/改/删/重命名草稿）零污染基线实例。
     - 验证健康报告准确区分 `orphanTopics`、`unmountedTopics`（含 Warehouse 复用源不误报为孤儿）与 `unusedImages`。
   - `[NEW] packages/dita-core/test/workspace-search.test.ts`：
     - 覆盖 `plain`（大小写/全词/`textOnly`）、`regex`（含零宽匹配防死循环与非法正则报错）、`xpath`（元素/属性/文本节点行列号与非法表达式报错）、`element-attr` 四种模式及 glob/scope/topicType 过滤。
     - 验证 `planWorkspaceReplace` 在 `textOnly` 模式下自动 XML 转义，以及破坏 XML 良构的替换被标记 `wellFormed: false` 拦截。
   - `[NEW] packages/dita-core/test/refactor-engine.test.ts`：
     - **文件跨目录重命名**：同时验证外部 `.ditamap` / `.dita` 引用路径重算、被移动文件自身相对路径（`<image>` / `<xref>` / `<conref>`）重算、同文件 `#fragment` 保持不变、以及二进制图片重命名。
     - **Key 重命名**：多 token `keys="k1 k2"` 精确替换、`keyref`/`conkeyref`/`conrefend` 同步重写、重名冲突拦截。
     - **Topic ID / Element ID 重命名**：跨文件 `#topicId/elemId`、同文件 `#./elemId`、`conkeyref="k/elemId"` 全链路重写、ID 重复拦截。
     - **无损黄金断言**：验证重构前后 `<?xml?>`、`<!DOCTYPE>`、注释、PI、CDATA、原始属性顺序 100% 保留且最小 Diff。

2. **`@dita/api` 集成测试**（`pnpm --filter @dita/api test`）：
   - `[NEW] apps/api/test/phase23-search-refactor.test.ts`：
     - `GET /api/semantics/where-used` & `GET /api/semantics/health`：验证读取调用者 `User Overlay`（屏蔽他人草稿），且严格只读不建分支/不改 `workDir`。
     - `POST /api/search/{query,replace-preview,replace-apply}`：验证 4 模式检索、未锁文件自动加锁并写 `working_drafts`、`workDir` 的 `git status --porcelain === ''`、他人持锁默认 409 阻断 + `skipLockedByOthers: true` 跳过、不良构 XML 返回 422、`viewer` 写接口返回 403。
     - `POST /api/refactor/{preview,apply}` & `POST /api/files/rename`（`updateReferences: true`）：验证原子重命名文件/图片/Key/ID 后，紧接调用 `POST /api/locks/checkin` 可一次性干净提交且全库 `collectDiagnostics` 零断链；验证任意引用文件被他人锁定时 409 全量回滚（零残留锁或半截草稿）。

3. **`@dita/web` 单元测试与门禁**（`pnpm --filter @dita/web test`）：
   - `[NEW] apps/web/test/visual-find-plugin.test.ts`：测试跨行内节点（`<b>`/`<codeph>`）查找高亮、全词/正则匹配、单条替换与 Replace All **单次 `undo()` 完整撤销**。
   - `[NEW] apps/web/test/phase23-search-refactor-ui.test.tsx`：测试 `VisualFindBar`（含只读态禁用替换）、`WorkspaceSearchPanel` 4 模式切换与结果点击、`WhereUsedDrawer` 展示与跳转、`SafeRefactorDialog` 锁冲突告警与未保存页签守卫、以及 `DeleteImpactDialog` 高复用预警。
   - 既有门禁：`i18n-parity.test.ts`、`no-hardcoded-cjk.test.ts`、`workbench-ux-optimization.test.tsx` 全部通过。

4. **全仓构建、类型检查与 E2E 回归**：
   ```bash
   pnpm -r build && pnpm -r typecheck && pnpm -r test
   pnpm test:e2e:web
   ```
   - 新增 E2E 用例 `e2e/web/phase23-search-refactor.spec.ts`：端到端验证可视化 `Cmd+F/H` 查找替换 + 撤销、`Cmd+Shift+F` 全库 XPath 搜索、文件重命名安全重构更新 Map 与交叉引用、签入后无断链诊断。
   - 代码改动完成后刷新本地知识图谱：`graphify update .`。

### 4.2 手工验收检查项（Manual Verification）

1. 在可视化编辑器中打开包含粗体/代码片段的 Topic，按 `Cmd/Ctrl+F` 搜索跨标签文本并按 `Cmd/Ctrl+H` 全部替换，按一次 `Cmd/Ctrl+Z` 验证完整撤销；切换只读态验证查找可用而替换被禁用。
2. 按 `Cmd/Ctrl+Shift+F` 打开左栏「搜索」Tab，依次验证「文本 / 正则 / XPath（如 `//note[@type='warning']`）/ 元素属性」查询，点击结果精准跳至对应行；执行一次批量替换预览并确认仅落入个人草稿（`git status` 干净）。
3. 在文件树、Map 树右键菜单、Keyspace 卡片、复用面板片段行及属性面板 `@id` 旁分别点击「查看引用」，验证直接引用与经由 Key 的间接引用展示完整；尝试删除被引用文件确认触发影响预警。
4. 跨目录重命名一个既被 Map 挂载又包含相对路径图片的 Topic，核对 `SafeRefactorDialog` 左侧文件清单与右侧 MergeView Diff，应用后立即在工作台确认图片仍正常显示、Map 树无断链，并测试另一身份锁定引用文件时重构被安全阻断。
