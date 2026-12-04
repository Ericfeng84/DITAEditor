# Phase 24 详细设计方案与实施计划：批注（Comments）、修订追踪（Track Changes）与 SME 审阅闭环

> 状态：✅ 已实现（Stage 1–4 全部完成；Web 全栈 E2E 与真实 DITA-OT 4.2.1 发布矩阵均已通过）  
> 基线对照：[docs/roadmap.md](../roadmap.md) · [docs/design/versioning-model.md](../design/versioning-model.md) · [docs/design/workbench-ux-architecture.md](../design/workbench-ux-architecture.md) · [docs/design/ai-contract.md](../design/ai-contract.md) · [AGENTS.md](../../AGENTS.md)

---

## 一、目标说明（Goal Description）

**Phase 24** 将 DITAEditor 从“个人/小团队高效写作器”推进至“支持研发/产品（SME）协同审阅与修订定稿的团队生产工作台”，打通完整闭环：

**作者起草 → 研发/产品（SME）免锁批注与建议替换 → 作者开启修订追踪/逐条接受拒绝/一键应用建议或 AI 改写 → 签入定稿 → 洁净发布 / 审阅高亮版发布**。

全链路严格遵守仓库工程不变量：
- **100% 无损 XML 往返与最小 Git Diff**：Track Changes 与 XML 级批注采用商业 **Oxygen XML 兼容 Processing Instructions**（`<?oxy_insert_start?>` / `<?oxy_insert_end?>` / `<?oxy_delete ...?>` / `<?oxy_comment_start ...?>` / `<?oxy_comment_end?>`），天然合法通过 OASIS DITA 1.3 DTD/RNG 严格校验；未知 PI 与既有元素属性顺序零破坏。
- **同构零 Node 依赖**：`@dita/core` 新增 `src/review/` 零 `node:*` 导入，严守 `node.nodeType` 常量判断（绝不使用 `instanceof slimdom.*`），在 API 模式与浏览器离线演示模式（`memory`）均完整工作。
- **严守 Phase 13 干净基线与个人草稿叠加层**：SME（`viewer`）免锁评审批注全部落 SQLite（零磁盘与 Git 污染），`viewer` 仍不可持有写锁或修改 `working_drafts`；作者侧修订追踪、XML 批注、应用 SME 建议与签入前一键接受全部遵循 Check-out 锁与 `working_drafts` 隔离边界，共享 `workDir` 始终 clean。
- **双语国际化零退化**：全栈新增文案同步维护 `zh-CN` / `en`，零硬编码中文，满足 `i18n-parity` 与 `no-hardcoded-cjk` 门禁。

```mermaid
flowchart TB
    subgraph Core["@dita/core (纯同构内核 · 零 Node 依赖)"]
        OxyPi["review/oxy-pi.ts\nOxygen PI 解析/序列化 · Accept/Reject · XML 批注回复/解决"]
        Anchor["review/anchor.ts\nelementId + structuralPath + textQuote 三信号锚定与漂移降级"]
        PubPre["review/publish-preprocess.ts\nclean-reject / clean-accept / review-highlight (DTD 安全映射)"]
        PmConv["prosemirror/converter.ts\n混合内容内联 oxy_* PI 配对归一化"]
    end

    subgraph API["@dita/api (SQLite 免锁批注 + 签入/发布/AI 联动)"]
        ReviewDB["db/schema.ts\nreview_threads & review_replies\n(manualId, branch, filePath)"]
        ReviewAPI["modules/review/\n全角色批注 CRUD · @提及 · 摘要徽标 · 重命名/清除钩子"]
        CheckinAPI["modules/locks/\nPOST /api/locks/checkin (+acceptTrackedChanges)"]
        PublishAPI["modules/publish/\nsnapshotDir 预处理 (clean-reject / clean-accept / review-highlight)\nHTML5 CSS + PDF XSLT 双格式高亮"]
        AiAPI["modules/ai/\nPOST /api/ai/stream (+context.reviewThread)"]
    end

    subgraph Web["@dita/web (单行收敛工作台集成)"]
        TcPlugin["editor/visual/track-changes-plugin.ts\n文本/行内修订拦截 · 装饰高亮 · 三态视图 (all/final/original)"]
        PiView["editor/visual/node-views.ts\nXmlPiNodeView (oxy_delete 红线渲染 / 成对标记折叠)"]
        SubHdr["VisualEditorSubHeader & InlineBubbleToolbar\n紧凑修订开关+三态切换 · 只读选区批注气泡 (Cmd/Ctrl+Alt+M)"]
        ReviewTab["components/ReviewSidebarTab.tsx\nTopicInspector 第 4 Tab「审阅」· 统一流 · 一键应用建议 · AI 改写"]
        Dialogs["CheckinDialog & PublishDialog\n签入前未决修订告警+一键接受 · 发布 reviewMode 选项"]
    end

    OxyPi --> TcPlugin
    OxyPi --> CheckinAPI
    OxyPi --> PubPre --> PublishAPI
    Anchor --> ReviewTab
    ReviewDB --> ReviewAPI --> ReviewTab
    ReviewTab --> AiAPI
    TcPlugin --> PiView
    TcPlugin --> SubHdr
    ReviewTab --> Dialogs
```

---

## 二、已确认的核心产品与架构契约（Confirmed Decisions）

下表汇总了设计评审已定稿的 **10 项核心产品与架构契约**：

| # | 决策维度 | 已确认契约 |
| :---: | :--- | :--- |
| **D1** | 存储载体 | **混合模型**：Track Changes 与 XML 批注走 Oxygen 兼容 `<?oxy_*?>` PI（进 Git、受锁保护）；SME 免锁批注落 SQLite `review_threads` / `review_replies`（零 Git 污染）。 |
| **D2** | 角色与 SME 建议 | **复用现有 3 角色**（`admin` / `writer` / `viewer`），赋能 `viewer` 创建/回复/解决本人 SME 线程；线程支持可选 **「建议替换文本（`suggestedText`）」**，作者可一键应用或交由 AI 改写。 |
| **D3** | Track Changes 范围 | **文本与行内级完整追踪**（输入/粘贴/删除/替换生成 `oxy_insert_*` 与 `oxy_delete`）；完整兼容展示并 Accept/Reject 外部 Oxygen 块级 PI；复杂结构变更（分合段、表格行列、属性）直接执行并轻提示，绝不破坏无损往返。 |
| **D4** | Check-in 门禁 | **告警 + 一键选项（非强阻断）**：`CheckinDialog` 预检未决修订与未解决批注数，提供 **「接受全部修订后签入」** 与 **「保留修订标记签入」**。 |
| **D5** | 范围与离线/AI 边界 | 聚焦 **DITA Topic**（视觉 + 源码联动）；`.ditamap` 保持 PI 无损透传；AI 复用 `openAiPanel(AiPanelIntent)` + `AiDiffDialog`；`memory` 模式完整支持 `@dita/core` 修订追踪与内存态 SME 批注。 |
| **D6** | 新建批注默认载体 | 全角色新建批注**默认落 SQLite 免锁线程**；已有 Oxygen XML PI 批注完整展示并支持按 `parentID`/`flag="done"` 互动；已检出作者可选勾选「写入 XML（Oxygen 兼容）」。 |
| **D7** | 三态视图与 `<codeblock>` | 仅 `all`（全部修订）可编辑；`final`（最终稿）与 `original`（原稿）为只读预览防光标误伤隐藏 PI；`<codeblock>` / `<pre>` 等空白保留块内正常追踪文本修订且原样内联序列化。 |
| **D8** | SME 生命周期与 `@提及` | 按 `(manualId, branch, filePath)` 隔离；挂接 `onRenameCommitted` 与 `ManualPurgeService`；清晰角色权限矩阵；锚点失配时降级保留「锚点已失效」卡片；支持 `@` 选择用户 + 审阅计数徽标 + 轻量筛选（无独立站内信中心）。 |
| **D9** | Publish 预处理与审阅版 | `reviewMode: 'clean-reject' \| 'clean-accept' \| 'review-highlight'`，**默认 `clean-reject`**（拒绝未决修订防未定稿泄露）；`review-highlight` 同时支持 **HTML5 & PDF** 双格式，且可选注入当前分支未解决的 SQLite SME 批注；`vanilla` 主题在 `clean-*` 下保持字节不变。 |
| **D10** | 工作台 UI 与 AI 交互 | `TopicInspector` 新增第 4 Tab `review`；`VisualEditorSubHeader` 紧邻「查找」放单行紧凑控件；只读态开放精简选区批注气泡；AI 改写走 `context.reviewThread` + `AiDiffDialog`，应用后引导一键「标记已解决」（不静默关闭）。 |

---

## 三、分阶段实施与变更清单（Proposed Changes）

> 实施按 **Stage 1 (`@dita/core`) → Stage 2 (`@dita/api` + `dita-ot-plugins/`) → Stage 3 (`@dita/web`) → Stage 4 (E2E & 文档)** 串行推进；同一 Stage 内模块边界与文件所有权严格互斥，每阶段完成即执行构建、类型检查与自动化测试。

---

### Stage 1：`@dita/core` 同构内核（Oxygen PI · 锚定引擎 · 发布预处理 · PM 转换器）

#### [NEW] `packages/dita-core/src/review/types.ts`

定义全栈共享的审阅与修订追踪类型契约（零 Node 依赖）：

```ts
export type TrackChangesDisplayMode = 'all' | 'final' | 'original';

export type PublishReviewMode = 'clean-reject' | 'clean-accept' | 'review-highlight';

export type OxyChangeKind = 'insert' | 'delete';

export interface OxyPiAttributes {
  author: string;
  timestamp: string; // Oxygen format: YYYYMMDDTHHMMSS+ZZZZ
  comment?: string;
  content?: string;
  id?: string;
  parentID?: string;
  flag?: string; // 'done' when resolved
  mid?: string;  // disambiguates overlapping ranges
  type?: string; // e.g. 'split'
  [extra: string]: string | undefined;
}

export interface OxyTrackedChange {
  /** Stable deterministic id derived from PI occurrence index + author + timestamp (or explicit id). */
  id: string;
  kind: OxyChangeKind;
  author: string;
  timestamp: string;
  /** Plain text preview for sidebar cards & tooltips. */
  textPreview: string;
  /** Raw deleted XML fragment (for `delete`) or inner XML (for `insert`). */
  rawContent: string;
  /** True when the PI pair spans block elements (e.g. around `<hazardstatement>`). */
  isBlockLevel: boolean;
  /** Source offsets (UTF-16 indices into XML string) for jump-to-source & exact edits. */
  startOffset: number;
  endOffset: number;
  line: number;
  column: number;
  /** Enclosing element path (0-based element child indices). */
  elementPath: number[];
}

export interface OxyCommentReply {
  id: string;
  parentId: string;
  author: string;
  timestamp: string;
  comment: string;
  resolved: boolean;
  startOffset: number;
  endOffset: number;
}

export interface OxyCommentItem {
  id: string;
  author: string;
  timestamp: string;
  comment: string;
  resolved: boolean;
  mid?: string;
  textPreview: string;
  isBlockLevel: boolean;
  startOffset: number;
  endOffset: number;
  line: number;
  column: number;
  elementPath: number[];
  replies: OxyCommentReply[];
}

export interface OxyReviewParseResult {
  changes: OxyTrackedChange[];
  comments: OxyCommentItem[];
  /** Unpaired / malformed oxy_* PIs preserved untouched and surfaced as diagnostics. */
  orphanedPis: Array<{ target: string; offset: number; line: number }>;
}

/** Three-signal anchor persisted in SQLite `review_threads` and resolved against DOM / PM Doc. */
export interface ReviewAnchor {
  elementId?: string | null;
  structuralPath: string; // e.g. "/task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]"
  elementPath?: number[]; // optional fast path matching DitaMapNode.elementPath
  textQuote: string;
  textPrefix?: string;
  textSuffix?: string;
  /** Character offset inside the target element's flattened text at creation time. */
  quoteOffset?: number;
}

export interface ResolvedReviewAnchor {
  matched: boolean;
  confidence: 'exact-id' | 'structural-path' | 'quote-fallback' | 'orphaned';
  elementPath: number[] | null;
  /** ProseMirror document positions when resolved against a PM Doc. */
  pmFrom?: number;
  pmTo?: number;
  /** Source 1-based line for CodeMirror navigation. */
  line?: number;
}

export interface PublishSmeCommentInput {
  id: string;
  authorName: string;
  createdAt: string;
  body: string;
  suggestedText?: string | null;
  anchor: ReviewAnchor;
  replies: Array<{ authorName: string; createdAt: string; body: string }>;
}
```

#### [NEW] `packages/dita-core/src/review/oxy-pi.ts`

职责：Oxygen 兼容 PI 的伪属性编解码、配对扫描、单条/批量 Accept & Reject、XML 级批注增删改与统计。

- **伪属性编解码规则（与 Oxygen XML 100% 互通）**：
  - `formatOxyTimestamp(date = new Date())`：输出 `YYYYMMDDTHHMMSS+ZZZZ`（例如 `20261203T160000+0800`，与既有夹具 `packages/dita-core/test/fixtures/04-comments-pis-cdata.dita` 一致）。
  - `parseOxyPiData(data: string): OxyPiAttributes` 与 `serializeOxyPiData(attrs: OxyPiAttributes): string`：
    - 正确转义/反转义 `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#10;`, `&#13;` 以及防止 `?>` 破坏 PI 闭合（Oxygen 约定将 `?>` 中的 `>` 编码为 `&gt;`）。
    - 保留未知伪属性键及原顺序，确保外部 Oxygen 写入的额外字段（如 `color`, `hr_id`）往返不丢失。
- **配对与索引**：
  - `parseOxyReviewItems(xml: string): OxyReviewParseResult`：基于 `parseXml()`（`slimdom` + `getNodeSourceRange()`，严守 `node.nodeType === 7`），用栈分别匹配：
    - `oxy_insert_start` ↔ `oxy_insert_end`（支持嵌套与同元素/跨块两种场景；识别 `isBlockLevel`）
    - `oxy_delete`（单节点自闭合 PI，`content` 解码后作为被删原文/XML 片段）
    - `oxy_comment_start` ↔ `oxy_comment_end`（优先按 `mid` 匹配重叠区间，无 `mid` 时按 LIFO 栈匹配；将带 `parentID` 的 `oxy_comment_start` 归并到父线程 `replies`）
- **确定性 XML 变换（全量输出均经 `checkXmlWellFormed()` 验证）**：
  - `acceptTrackedChange(xml: string, changeId: string): string`：
    - `insert`：删除配对的 `<?oxy_insert_start ...?>` 与 `<?oxy_insert_end?>`，保留中间所有子节点原样不动（最小 Diff）。
    - `delete`：删除该 `<?oxy_delete ...?>` PI。
  - `rejectTrackedChange(xml: string, changeId: string): string`：
    - `insert`：删除 `<?oxy_insert_start ...?>` 至 `<?oxy_insert_end?>` 之间的整段区间（含中间内容；若内部嵌套其他未决 `oxy_delete`，先还原或按外层优先安全移除）。
    - `delete`：删除 `<?oxy_delete ...?>` 并原位回填反转义后的 `content`（先验证回填后 XML 良构；若回填文本本身为非良构 XML 片段则转义为纯文本回填并附 warning，绝不产出损坏 XML）。
  - `acceptAllTrackedChanges(xml: string): { xml: string; acceptedCount: number }` 与 `rejectAllTrackedChanges(xml: string): { xml: string; rejectedCount: number }`：按偏移从后向前（或基于 `slimdom` + `serializeXml()`）一次性清理全部 Track Changes PI，不触碰无关 `<?oxy_comment_*?>` 或其他 PI。
  - `countPendingTrackedChanges(xml: string): { insertions: number; deletions: number; total: number; xmlCommentsOpen: number }`：供 Check-in 门禁与徽标统计复用。
  - XML 批注操作：`insertOxyComment(...)`、`replyOxyComment(xml, parentId, { author, timestamp, comment })`（按 Oxygen 约定紧贴父 `oxy_comment_start` 写入带 `parentID` 的 PI 对）、`setOxyCommentResolved(xml, id, resolved)`（增删 `flag="done"`）、`deleteOxyComment(xml, id)`（级联清理子回复 PI）。

#### [NEW] `packages/dita-core/src/review/anchor.ts`

职责：为 SQLite SME 批注提供三信号锚点创建与抗漂移解析（同时支持 `slimdom` XML 解析与 ProseMirror `Doc` 定位）。

- **核心方法**：
  - `flattenPmTextBlock(node: PmNode, startPos: number): FlatChar[]`：提取公共行内展平工具（与 Phase 23 `find-plugin.ts` 的 `\uFFFC` 策略一致，跨越 `<b>`/`<codeph>`/`<xref>` 等行内 DITA 节点），从选区 `(from, to)` 提取 `{ elementId, structuralPath, elementPath, textQuote, textPrefix, textSuffix, quoteOffset }`（前后缀各取最多 32 字符用于消除同段重复词歧义）。
  - `resolveReviewAnchorInPmDoc(pmDoc: PmNode, anchor: ReviewAnchor): ResolvedReviewAnchor`：
    1. **Level 1 (`exact-id`)**：若 `anchor.elementId` 非空，通过 `findPmPosByDitaId()` 定位元素，并在其展平文本中用 `prefix + textQuote + suffix` 优先匹配，其次 `quoteOffset` 最近匹配。
    2. **Level 2 (`structural-path`)**：通过 `indexPmStructuralPaths()` 定位 `anchor.structuralPath`（或 `elementPath`）并在块内匹配 `textQuote`；若整段文字已改写但节点仍在，降级高亮该块级元素首行并标记 `structural-path`。
    3. **Level 3 (`quote-fallback`)**：若 `textQuote.trim().length >= 4`，在全文块中用 `prefix + textQuote + suffix` 精确搜索唯一匹配。
    4. **Level 4 (`orphaned`)**：以上均未命中时返回 `{ matched: false, confidence: 'orphaned', elementPath: null }`，前端据此渲染「锚点已失效（展示原摘录）」卡片。
  - `resolveReviewAnchorInXml(xml: string, anchor: ReviewAnchor): ResolvedReviewAnchor`：基于 `parseXml()` + `getNodeSourceRange()`，供源码模式跳转行号和发布期 SQLite SME 批注注入使用。

#### [NEW] `packages/dita-core/src/review/publish-preprocess.ts`

职责：发布期对 `snapshotDir` 内每个 `.dita` Topic 文件进行确定性 PI 预处理，确保 100% 通过 DITA-OT `--validate=yes --processing-mode=strict`。

- `preprocessTopicXmlForPublish(xml: string, mode: PublishReviewMode, options?: { smeComments?: PublishSmeCommentInput[] }): { xml: string; warnings: string[] }`：
  - **`clean-reject`（默认）**：调用 `rejectAllTrackedChanges(xml)` 并剥离所有 `<?oxy_comment_start?>` / `<?oxy_comment_end?>`（保留正文）。
  - **`clean-accept`**：调用 `acceptAllTrackedChanges(xml)` 并剥离所有 `<?oxy_comment_start?>` / `<?oxy_comment_end?>`。
  - **`review-highlight`**：
    1. 在 `slimdom` 树上将配对 `oxy_insert_start..end`、单点 `oxy_delete` 与 `oxy_comment_start..end` 映射为合法 DITA 元素：
       - 行内容器中（`isChildAllowed(parentTag, 'ph') === true`）：
         - `oxy_insert` → `<ph outputclass="ditaeditor-oxy-insert">...</ph>`
         - `oxy_delete` → `<ph outputclass="ditaeditor-oxy-delete">{decodedPlainText}</ph>`
         - `oxy_comment` → `<ph outputclass="ditaeditor-oxy-comment">...<ph outputclass="ditaeditor-oxy-comment-note">[{author}: {comment}]</ph></ph>`
       - 块级容器中（`isChildAllowed(parentTag, 'div') === true`）：使用 `<div outputclass="ditaeditor-oxy-insert-block|delete-block|comment-block">` 包裹，确保跨块 PI 不破坏内容模型。
       - 禁止 `<ph>`/`<div>` 的严格容器（如 `<alt>`、`<keyword>`、`<indexterm>`）：自动安全降级（插入保留文本、删除略过、记录 `warnings`），**绝不引发 DITA-OT DTD 严格校验失败**。
    2. 当 `options.smeComments?.length` 非空时，按 `resolveReviewAnchorInXml()` 将每条未解决 SME 批注锚定到目标元素，并在合法位置（元素尾部插入 `<ph outputclass="ditaeditor-sme-note">[SME · {author}: {body}]</ph>`，或无法放 `<ph>` 时在文档末尾生成 `<section outputclass="ditaeditor-sme-summary">` 汇总）安全注入。
    3. 全量输出经 `serializeXml()` + `checkXmlWellFormed()` 双重校验，任一文件异常时自动回退 `clean-reject` 并写入构建警告日志。

#### [MODIFY] `packages/dita-core/src/prosemirror/converter.ts`

修复混合内容容器内首行 `oxy_*` PI 分裂问题（`convertBlockContainerChildren`）：
- 当遇到 `oxy_insert_start` / `oxy_delete` / `oxy_comment_start` 时，向前预读同级后续非空白兄弟节点：
  - 若紧随其后的是文本节点或行内元素（例如 `<li><?oxy_comment_start ...?>hello<?oxy_comment_end?></li>`），则将其压入 `inlineBuffer` 生成 `xml_pi_inline`（与文本处于同一个 `xml_text_block` 内），使配对装饰插件无需跨块拼接，且序列化回 XML 时保持完全无损。
  - 若紧随其后的是块级元素（例如 `<body><?oxy_comment_start ...?><hazardstatement/>...<?oxy_comment_end?></body>`），维持现有 `xml_pi_block` 行为不变。

#### [MODIFY] `packages/dita-core/src/ai/types.ts` & `packages/dita-core/src/index.ts`

- 在 `src/ai/types.ts` 增量导出 `AiReviewThreadContext`（`threadId`, `author`, `body`, `suggestedText?`, `textQuote`, `replies: Array<{ author: string; body: string }>`），完全向后兼容 [docs/design/ai-contract.md](../design/ai-contract.md)。
- 在 `packages/dita-core/src/index.ts` 新增 `export * from './review/index.js';`。

---

### Stage 2：`@dita/api` 后端服务与 `dita-ot-plugins/` 发布高亮样式

#### [MODIFY] `apps/api/src/db/schema.ts` & `apps/api/src/db/client.ts`

在 SQLite 新增两张表（遵循无 FK 声明 + `randomUUID()` + epoch ms 时间戳 + `CREATE TABLE IF NOT EXISTS` 约定）：

```ts
export const reviewThreads = sqliteTable('review_threads', {
  id: text('id').primaryKey(),
  manualId: text('manual_id').notNull(),
  branch: text('branch').notNull(),
  filePath: text('file_path').notNull(),
  status: text('status').$type<'open' | 'resolved'>().notNull().default('open'),
  anchorJson: text('anchor_json').notNull(), // JSON serialized ReviewAnchor
  body: text('body').notNull(),
  suggestedText: text('suggested_text'),
  mentionedUserIdsJson: text('mentioned_user_ids_json').notNull().default('[]'),
  authorId: text('author_id').notNull(),
  resolvedBy: text('resolved_by'),
  resolvedAt: integer('resolved_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const reviewReplies = sqliteTable('review_replies', {
  id: text('id').primaryKey(),
  threadId: text('thread_id').notNull(),
  body: text('body').notNull(),
  suggestedText: text('suggested_text'),
  mentionedUserIdsJson: text('mentioned_user_ids_json').notNull().default('[]'),
  authorId: text('author_id').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
```

在 `client.ts` DDL 中补充索引：
- `CREATE INDEX IF NOT EXISTS idx_review_threads_scope ON review_threads (manual_id, branch, file_path, status);`
- `CREATE INDEX IF NOT EXISTS idx_review_replies_thread ON review_replies (thread_id, created_at);`

#### [NEW] `apps/api/src/modules/review/{types,review-service,routes}.ts`

职责：面向全角色（含 `viewer`）开放 SME 批注线程的读写、状态流转、权限校验、`@提及` 解析与重命名联动。

- **REST 端点契约**（通过现有 `resolvePhase4Scope` 解析 `x-dita-manual-id` / `x-dita-branch` / `x-dita-user-id`，严格只读 `GET` 绝不隐式建分支/worktree）：
  - `GET /api/review/threads?filePath=...&status=all|open|resolved&mentionedMe=true|false`：返回带作者头像/色标（复用 `AssignmentPerson` DTO）和嵌套 `replies` 的线程列表。
  - `GET /api/review/summary`：返回当前 `(manualId, branch)` 下 `{ totalOpen, mentionedMeOpen, byFile: Record<string, { open: number; mentionedMe: number }> }`，供左栏文件树/Map 树与 `TopicInspector` 徽标消费。
  - `POST /api/review/threads`（**允许 `viewer` / `writer` / `admin`**）：Zod 校验 `{ filePath, anchor, body, suggestedText?, mentionedUserIds? }`；同时自动扫描 `body` 中的 `@<displayName>` / `@<userId>` 补齐 `mentionedUserIds`。
  - `POST /api/review/threads/:id/replies`（**允许 `viewer` / `writer` / `admin`**）：追加回复与可选 `suggestedText`，刷新父线程 `updatedAt`。
  - `PATCH /api/review/threads/:id`：
    - 变更 `status`（`open` ↔ `resolved`）：允许**线程作者本人**、`writer` 或 `admin`；记录 `resolvedBy` / `resolvedAt`。
    - 编辑 `body` / `suggestedText`：仅允许**线程作者本人**。
  - `DELETE /api/review/threads/:id` 与 `DELETE /api/review/replies/:id`：仅允许**创建者本人**或 **`admin`**；删线程时同事务级联删除其 `review_replies`。
- **生命周期钩子集成**：
  - `[MODIFY] apps/api/src/index.ts`：在 `onRenameCommitted` 回调中调用 `reviewService.syncRename(manualId, branch, oldPath, newPath)`，将旧路径下的批注无缝迁移到新路径。
  - `[MODIFY] apps/api/src/modules/manuals/manual-purge-service.ts`：在物理删除手册事务中清理 `review_replies`（按该手册下 `thread_id`）与 `review_threads`（按 `manual_id`）。

#### [MODIFY] `apps/api/src/modules/locks/{lock-service,routes}.ts`

- `POST /api/locks/checkin` 请求体新增可选字段 `acceptTrackedChanges?: boolean`（默认 `false`）。
- 当 `acceptTrackedChanges === true` 时，在 `LockService.checkin()` 的 `withWorkDirLock(workDir)` 内、`assertCheckinValidation()` 之前，对所有选中的文本 XML 草稿（`.dita` / `.ditamap` / `.xml`）执行 `acceptAllTrackedChanges(draft.content)`：
  - 将洁净结果用于前置结构校验与 `materializeDraft()` 落盘提交（不破坏异常回滚路径；若校验失败或提交失败，原 `working_drafts` 仍完整保留含修订草稿）。
  - 返回值新增 `acceptedChangesCount: number`，并记录在 `version_audit_logs.detail_json` 中便于追溯。

#### [MODIFY] `apps/api/src/modules/publish/{routes,publish-service,theme-enhancer,pdf-customization}.ts` & `dita-ot-plugins/`

- `createJobSchema` 新增：
  ```ts
  reviewMode: z.enum(['clean-reject', 'clean-accept', 'review-highlight']).default('clean-reject'),
  includeSmeComments: z.boolean().default(false),
  ```
  持久化在 `publish_jobs.options_json` 快照中（零 XML / Git 修改）。
- 在 `PublishService.materializeSnapshot()` 完成基线（或 `my_drafts`）物化到隔离 `snapshotDir` 之后、调用 DITA-OT 之前，增加 `preprocessSnapshotReviewMarkup(snapshotDir, { reviewMode, includeSmeComments, manualId, branch })`：
  - 遍历 `snapshotDir` 内全部 `.dita` / `.xml` Topic 文件，若包含 `<?oxy_` 或需注入 SME 批注，则调用 `@dita/core` 的 `preprocessTopicXmlForPublish()` 覆写 `snapshotDir` 内副本（永不触碰共享 `workDir`）。
- **HTML5 高亮样式**：
  - `[MODIFY] dita-ot-plugins/html5-themes/shared/theme-base.css` 与 `[NEW] dita-ot-plugins/html5-themes/shared/review-highlight.css`：定义 `.ditaeditor-oxy-insert`（浅绿底 + 绿色下划线）、`.ditaeditor-oxy-delete`（浅红底 + 红色删除线）、`.ditaeditor-oxy-comment`（琥珀黄底 + 角标）、`.ditaeditor-oxy-comment-note` / `.ditaeditor-sme-note`（行内/侧注胶囊）及块级样式。
  - `theme-enhancer.ts`：**`vanilla` + `clean-*` 保持 100% 跳过**；`vanilla` + `review-highlight` 仅复制 `_ditaeditor/review-highlight.css` 并以相对 `relRoot` 注入 `<link>`，不改任何其他 HTML 结构。
- **PDF 高亮样式**：
  - `[NEW] dita-ot-plugins/pdf-themes/shared/review-highlight.xsl`：定义 `topic/ph` 与 `topic/div` 匹配 `@outputclass` 包含 `ditaeditor-oxy-*` / `ditaeditor-sme-note` 的 FO 渲染模板（绿色下划线 `#15803d`、红色删除线 `#b91c1c`、琥珀批注高亮 `#fef3c7` + 斜体注记）。
  - `[MODIFY] dita-ot-plugins/pdf-themes/shared/xsl-base.xsl` 与 `pdf-customization.ts`：非 `vanilla` 主题通过 `xsl:include` 引入 `review-highlight.xsl`；`vanilla` + `clean-*` 仍直接返回 `pluginDir`（字节不变）；`vanilla` + `review-highlight` 仅物化含 `font-mappings.xml` + `review-highlight.xsl` 的最小 `customizationDir`（所有生成 XML 经 `checkXmlWellFormed()` 校验）。

#### [MODIFY] `apps/api/src/modules/ai/{types,ai-prompt,ai-service}.ts`

- `aiStreamRequestSchema.context` 新增可选 `reviewThread`（匹配 `AiReviewThreadContext`）。
- `buildAiMessages()` 检测到 `context.reviewThread` 时，在用户提示中注入结构化的「审阅批注上下文」（原批注、回复链、SME 建议替换文本与被批注摘录），并在系统约束中追加一条规则：**若目标片段内包含与本次修改无关的其他 `<?oxy_comment_*?>` 或 `<?oxy_*?>` PI，请原样保留**。

---

### Stage 3：`@dita/web` 编辑器插件与审阅工作台集成

#### [NEW] `apps/web/src/services/review-api.ts` & `apps/web/src/store/review-store.ts`

- `review-api.ts` 封装 `/api/review/*` HTTP 请求，复用 `active-scope.ts` 请求头（`x-dita-manual-id`、`x-dita-branch`、`x-dita-user-id`）。
- `review-store.ts`（Zustand）：
  - 状态：`threadsByFile`, `summary`, `trackChangesEnabled`（持久化 `localStorage` key `ditaeditor.trackChangesEnabled`，默认 `false`）, `displayMode: TrackChangesDisplayMode`（默认 `'all'`）, `activeItemId`, `filter: 'all' | 'changes' | 'comments' | 'resolved' | 'mentions'`, `pendingComposerDraft`（用于从选区气泡/快捷键触发侧栏定位新建）。
  - `workspaceMode === 'memory'` 时全部 SME 批注 CRUD 在内存中闭环运行（含预置示例或即时增删改回复），不发 API 请求。

#### [NEW] `apps/web/src/editor/visual/track-changes-plugin.ts` & [MODIFY] `apps/web/src/editor/visual/node-views.ts`

- **ProseMirror 插件（`DITA_REVIEW_KEY`）核心机制**：
  - **存储保持 100% Schema 兼容**：不新增 ProseMirror Mark，不破坏 `xml_pi_inline` / `xml_pi_block` 节点模型；插件遍历当前 `doc` 配对 `xml_pi_inline` / `xml_pi_block` 中的 `oxy_insert_start..end`、`oxy_delete` 与 `oxy_comment_start..end`，结合传入的 SQLite `threads`（经 `resolveReviewAnchorInPmDoc()` 解析）一次性产出 `DecorationSet`：
    - `oxy_insert` 区间：`Decoration.inline` / `Decoration.node` 添加 `dita-oxy-insert`（在 `final` 下转为普通正文样式，在 `original` 下隐藏）。
    - `oxy_comment` 区间：`Decoration.inline` / `Decoration.node` 添加 `dita-oxy-comment`（选中/悬停联动右栏高亮）。
    - SQLite SME 线程锚定区间：`Decoration.inline` 添加 `dita-sme-anchor`（选中态加重描边）。
  - **修订拦截（仅 `trackChangesEnabled && displayMode === 'all' && !readOnly` 生效）**：
    - `handleTextInput` / `handlePaste`（纯文本）：若光标已在**本人**的 `oxy_insert` 区间内，直接插入文字并复用外层 PI（不重复嵌套）；否则自动插入 `xml_pi_inline(oxy_insert_start)` + 文本 + `xml_pi_inline(oxy_insert_end)`；若选区非空，则先将选区内容转换为 `xml_pi_inline(oxy_delete)` 再插入新文本（单次 Transaction 支持一步 `Cmd+Z` 撤销）。
    - `Backspace` / `Delete` / 选区删除：
      - 若删除内容全部位于**本人**未决 `oxy_insert` 内部：直接删字（若区间清空则同步移除空的 `oxy_insert_start/end` 对，避免留下垃圾空 PI）。
      - 若删除内容为普通正文或**他人**插入文本：将待删切片序列化为 XML 片段（经 `pmSliceToXmlFragment`）并替换为 `xml_pi_inline(oxy_delete author=... timestamp=... content=...)`（单步可撤销）。
      - 若操作跨越多个块级节点或涉及表格行列/元素结构删除：不强行拼装损坏 PI，直接放行原有 ProseMirror 命令并触发防抖轻提示 `review.trackChanges.structuralBypassNotice`。
    - **只读预览保护**：当 `displayMode === 'final' || displayMode === 'original'` 时，插件在 `use-visual-editor-view.ts` 的 `editable` 与 `dispatchTransaction` 守卫中将画布锁定为只读，防止破坏隐藏修订节点。
  - **自定义 `XmlPiNodeView`（`node-views.ts`）**：
    - `oxy_delete`：在 `all` 模式下渲染为可点击的行内红线删除片段（`<span class="dita-oxy-delete" data-oxy-id="...">`）；在 `final` 模式下 `display: none`；在 `original` 模式下以普通正文还原显示。
    - `oxy_insert_start` / `oxy_insert_end` / `oxy_comment_start` / `oxy_comment_end`：默认零宽不可见（保持纸面阅读整洁，不干扰标签隐藏模式），点击关联区间弹出紧凑悬浮条（作者、时间、预览、一键「接受 / 拒绝」或「跳转批注」）。
    - 其他未知 PI（如 `<?editor-fold?>`）：保持现有透传与渲染不变。

#### [MODIFY] `apps/web/src/editor/visual/{VisualEditorSubHeader,InlineBubbleToolbar,VisualEditor}.tsx` & `use-visual-editor-view.ts`

- **`VisualEditorSubHeader`（严格单行收敛）**：
  - 紧邻 `visual-find-toggle` 放置紧凑的 `reviewControlsSlot`：
    - 可编辑态显示 **「修订」开关按钮**（`data-testid="track-changes-toggle"`，`aria-pressed`）。
    - 当开启修订模式或文档存在未决修订时，紧跟显示三态分段按钮 **`全部修订 / 最终稿 / 原稿`**（`data-testid="review-display-mode"`）；处于 `final` / `original` 时紧贴显示小胶囊提示「只读预览」。
- **只读与编辑态选区批注入口**：
  - `VisualEditor.tsx` 解除只读态下对 `syncInlineBubble` 的完全屏蔽：
    - 编辑态：`InlineBubbleToolbar` 追加「批注」按钮（图标 `MessageSquarePlus`，快捷键 `Cmd/Ctrl+Alt+M`）。
    - 只读态（含 `viewer` 与未检出 `writer`）：选中非空文本时弹出精简版 `ReadOnlyCommentBubble`，仅提供 **「添加批注」** 按钮（`data-testid="readonly-add-comment"`），点击后自动提取 `ReviewAnchor`、展开右栏「审阅」Tab 并聚焦批注输入框。
  - 在 `use-visual-editor-view.ts` 的 capture-phase `keydown` 监听中注册 `Cmd/Ctrl+Alt+M`（同时兼容编辑态与只读态），并保持 `isReadOnlyEditKeystroke` 脉冲引导不受干扰。
- **单条修订悬浮操作条**：点击任意 `oxy_insert` 区间或 `oxy_delete` 节点时，通过 `view.coordsAtPos` 定位紧凑悬浮卡（显示作者、相对时间、「接受」「拒绝」「在审阅栏查看」）。
- **扩展 `VisualEditorHandle`（`editor-handle.ts`）**：新增 `locateReviewRange(from, to)`、`acceptTrackedChangeById(id)`、`rejectTrackedChangeById(id)`、`applyReviewSuggestion(anchor, suggestedText)`（当 `trackChangesEnabled` 为 `true` 时将替换记为 `oxy_delete + oxy_insert`，为 `false` 时直接替换，均单步可撤销）、`insertXmlOxyComment(from, to, comment)`。

#### [NEW] `apps/web/src/components/{ReviewSidebarTab,ReviewCommentComposer}.tsx`

- **挂载到 `TopicInspector.tsx`**：
  - `InspectorTab = 'attributes' | 'reuse' | 'ai' | 'review'`，Tab 栏第 4 项 `review` 显示图标 `MessageSquareText` + 未决数徽标（未决 Track Changes + 未解决批注），无二级标题栏（严守 [workbench-ux-architecture.md](../design/workbench-ux-architecture.md)）。
- **核心交互**：
  - 顶部紧凑工具条：分段筛选（`全部` / `修订` / `批注` / `@我` / `已解决`）+ 「批注当前段落」按钮 +（存在未决修订且可编辑时）「接受全部 / 拒绝全部」按钮。
  - 统一卡片流（按文档位置排序，锚点失效的排在末尾并带「锚点已失效」警示标签）：
    - **Track Change 卡片**：`新增`（绿标）/ `删除`（红标）、作者与时间、片段预览、点击定位画布/源码行号、单条「接受 / 拒绝」。
    - **XML PI 批注卡片**：带 `XML` 徽标、引用摘录、回复列表、标记完成（`flag="done"`）/ 删除（需可编辑）。
    - **SQLite SME 批注卡片**：作者头像、引用摘录、`@提及` 高亮标签、可选 **「建议替换为」** Diff 预览框、回复输入框（支持输入 `@` 唤起成员补全）。
    - 卡片动作栏：
      - **「应用建议」**（仅 `writer`/`admin` 且存在 `suggestedText`）：遵循 `resolveAiApplyMode`——本人持锁直接应用；未锁一键「检出并应用」；他人持锁禁用并 tooltip 提示持锁人。
      - **「AI 按批注修改」**：调用 `openAiPanel({ taskType: 'authoring', target, instruction, context: { reviewThread }, autoSend: true })`，走既有 `AiDiffDialog` 预览与单步撤销应用。
      - 应用建议或应用 AI 改写成功后，在卡片顶部弹出轻量确认条 **「修改已应用，是否将该批注标记为已解决？」**（一键「标记已解决」/「暂不」）。
  - `ReviewCommentComposer`：支持正文（含 `@` 提及下拉）、折叠展开「附带建议替换文本」输入框；当 `canEdit && hasSelection` 时提供次级复选框「写入 XML（Oxygen 兼容）」（默认不勾选）。

#### [MODIFY] `CheckinDialog.tsx`, `PublishDialog.tsx`, `App.tsx` & i18n

- **`CheckinDialog.tsx`**：
  - 对选中草稿调用 `countPendingTrackedChanges(xml)` 并汇总 `reviewStore.summary.byFile`，在提交说明上方渲染非阻断警告横幅：
    - 存在未决 Track Changes 时展示单选开关：`保留修订标记签入`（默认） / `接受全部修订后签入`（`acceptTrackedChanges: true`）；
    - 存在未解决 SME 批注时展示计数提示（不阻断签入）。
  - 签入且 `acceptTrackedChanges: true` 成功后，前端自动将受影响的已打开 Tab 缓冲同步为最新已提交基线 XML，消除脏态。
- **`PublishDialog.tsx`**：
  - 在发布参数区新增 **「修订与批注处理」** 下拉（默认 `clean-reject` 洁净发布-忽略未决修订 / `clean-accept` 洁净发布-接受全部修订 / `review-highlight` 审阅高亮版），选择 `review-highlight` 时显示次级复选框 **「附带当前分支未解决的 SME 批注」**（`includeSmeComments`）。
- **左栏轻量徽标**：在文件树 / Map 树节点上对含未解决 SME 批注（或 `@我`）的 Topic 显示紧凑计数圆点，支持一键筛选有待审阅批注的文件。
- **源码模式联动**：`App.tsx` 中点击审阅栏条目，在 `source` / `split` 模式下同步调用 CodeMirror `locateLine(line)` 高亮并滚动至对应 PI 或锚定元素行。
- **双语词条**：新增 `apps/web/src/i18n/messages/zh-CN/review.ts` 与 `apps/web/src/i18n/messages/en/review.ts`，注册至 `zh-CN.ts` 与 `en.ts`。

---

### Stage 4：E2E 端到端测试与文档同步（✅ 已完成）

- **`[NEW] e2e/tests/web/14-review-and-track-changes.spec.ts`**（数量沿用 `e2e/tests/web/` 现有 `01`–`13` 序号，5 条用例）：
  1. 切换 `viewer`（`u-viewer-zhou`），在只读画布选中正文（`contenteditable="false"`，因此用 `locator.selectText()` 选区）→ 弹出 `readonly-add-comment` 只读气泡 → 发表含 `@` 提及与「建议替换文本」的 SME 批注 → 校验 `inspector-review-badge` / `file-review-badge` / `GET /api/review/summary` → 校验共享 `workDir` 零污染（`dirtyFiles` / `externalDirtyFiles` / `locks` / `userDrafts` 全空）。
  2. 切换 `writer`（`u-writer-lin`），检出文件 → 右栏「审阅」Tab → 开启 `track-changes-toggle` 输入与删除文本，源码模式验证生成标准 `<?oxy_insert_start?>` / `<?oxy_insert_end?>` / `<?oxy_delete content="…"?>` → 切换 `final` / `original` 验证 `review-readonly-preview` 只读预览（`original` 下新增文本被隐藏）→ 切回 `all` 点击 `review-apply-suggestion` 应用 SME 建议 → 出现「标记为已解决」提示条并一键解决。
  3. `CheckinDialog` 未决修订警告横幅（`checkin-review-banner`）→ 选择「接受全部修订后签入」（`checkin-track-accept`）→ 校验提交后基线 XML 无残留 `oxy_insert`/`oxy_delete` PI 且保留被接受文本。
  4. 重命名含 SME 批注的 Topic（需先检出，重命名属 Phase 13 草稿编辑）并签入 → 校验 SME 批注自动跟随新路径、旧路径不再返回该批注。
  5. 源码模式写入既有 `<?oxy_comment_start?>` PI → 校验审阅 Tab 以 XML 徽标呈现（`review-xml-comment-card`）且源XML往返无损。
- **`[NEW] e2e/tests/publish-real/02-review-highlight-publish.spec.ts`**（与 `01-real-dita-ot-matrix.spec.ts` 同序，真实 DITA-OT 4.2.1）：
  - 导入含 `<?oxy_insert_*?>` / `<?oxy_delete?>` / `<?oxy_comment_*?>` 及一条 SQLite SME 批注线程的手册，分别以 `clean-reject`（默认）、`clean-accept`、`review-highlight`（+ `includeSmeComments: true`）执行真实 HTML5 与 PDF 发布，验证：
    - 全部严格通过 `--validate=yes --processing-mode=strict`（发布日志 `# exit code: 0`、无 `# review warning:`）；
    - `clean-reject` HTML5 产物不含未决新增文本且保留被删原文，且无 `ditaeditor-oxy-*` 高亮类名；
    - `clean-accept` HTML5 产物含新增文本且不含被删原文；
    - `review-highlight` HTML5 产物含 `.ditaeditor-oxy-insert` / `.ditaeditor-oxy-delete` / `.ditaeditor-sme-note` 与相对路径链接的 `_ditaeditor/review-highlight.css`，PDF 正常产出非空 `%PDF-` 文件。
- **AI 按批注修改链路**：受真实 LLM 时延与配额影响，未纳入必跑 E2E 矩阵，由 `apps/api/test/review.test.ts`（`reviewThread` 上下文组装）与 `apps/web/test/review-step-handoff.test.tsx`（单步撤销交接）覆盖。
- **Stage 4 期间发现并修复的真实集成缺陷**：
  1. 选中文本后按 Backspace/Delete 不产生 `<?oxy_delete?>`：`baseKeymap` 的 `deleteSelection` 先于修订插件消费按键，文本被无痕删除 → 在 `use-visual-editor-view.ts` 中把 `createReviewPlugin` 前移到 `buildDitaKeymapPlugins()` 之前（折叠光标上的单字符删除此前正常，故仅选区路径失效）。
  2. `original`（原稿）视图只去掉新增文本的样式而未隐藏：`review.css` 补 `.dita-oxy-insert-hidden { display: none; }`，与「原稿=修订前状态」语义一致。
  3. 三态预览期间 `VisualEditor` 的只读副作用覆写了 `editable`（`view.setProps({ editable: () => !readOnlyRef.current })`），导致 `final`/`original` 仍可编辑并绕过修订拦截 → 改为 `!readOnlyRef.current && displayMode === 'all'`。
  4. 应用 SME 建议后不出现「标记为已解决」提示条：`App.tsx` 的 `handleApplyReviewSuggestion` 只清理 busy 状态，未设置 `recentlyAppliedThreadId`（仅 AI 补丁链路在 `use-ai-panel-actions.ts` 中设置过）→ 视觉/源码两条路径成功后统一 `useReviewStore.getState().setRecentlyAppliedThreadId(thread.id)`。
- **活文档同步**：`docs/README.md`、`docs/roadmap.md`、`docs/design/ai-contract.md` 与 `docs/design/workbench-ux-architecture.md` 已同步 Phase 24 契约。

---

## 四、验证计划（Verification Plan）

### 自动化测试

```bash
# 1. Stage 1：@dita/core 内核单测（Oxygen PI 往返、Accept/Reject、锚定漂移、发布预处理、混合内容 PI 转换）
pnpm --filter @dita/core test

# 2. Stage 2：@dita/api 集成测试（SME 线程 CRUD & 角色权限、重命名/删除联动、Check-in acceptTrackedChanges、Publish reviewMode、AI reviewThread）
pnpm --filter @dita/api test

# 3. Stage 3：@dita/web 单测与双语零退化门禁（含 i18n-parity & no-hardcoded-cjk）
pnpm --filter @dita/web test

# 4. 全仓总门禁
pnpm -r build && pnpm -r typecheck && pnpm -r test

# 5. Stage 4：端到端测试（Web 闭环 + 真实 DITA-OT 4.2.1 发布）
pnpm test:e2e:web -- e2e/tests/web/14-review-and-track-changes.spec.ts
pnpm test:e2e:publish-real -- e2e/tests/publish-real/02-review-highlight-publish.spec.ts
```

### 手动验收清单
1. **Oxygen XML 双向互通**：在外部打开含 `<?oxy_insert_start?>` / `<?oxy_delete?>` / `<?oxy_comment_start?>` 的 `.dita` 样本，导入 DITAEditor 审阅、回复、Accept/Reject 后导出，检查最小 Git Diff 与 PI 伪属性完好度。
2. **只读体验与三态切换**：验证 `viewer` 无法编辑但可顺畅划词批注；切换「最终稿 / 原稿」时确认画布锁定只读且视觉干净无残留红绿标记；切回「全部修订」立即恢复编辑。
3. **HTML5 与 PDF 审阅版视觉核对**：在浏览器打开 HTML5 `review-highlight` 预览与离线 ZIP（`file://`），并打开 PDF 审阅版核对中文 CJK 字体 + 绿底新增 / 红线删除 / SME 批注排版质量。
