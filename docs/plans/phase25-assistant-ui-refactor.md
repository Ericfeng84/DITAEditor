# Phase 25：基于 `assistant-ui` 重构 AI 助手 UI（Tier 1 + Tier 2）

> **状态**：✅ 已实现（Tier 1 + Tier 2）  
> **适用范围**：`@dita/web` 右侧检查器 AI 助手面板（零后端协议改动，100% 保持 Phase 6 / 13 / 14 / 24 既有行为契约）

---

## 一、背景与改造目标

原 [AiAssistantPanel.tsx](../../apps/web/src/ai/AiAssistantPanel.tsx) 为 837 行单文件手写实现，存在以下痛点：
1. **纯文本渲染**：AI 解释文本中的 Markdown 标题、列表、行内 DITA 元素标签（`<shortdesc>`、`<step>`）和 XML 代码段无排版且不支持复制。
2. **滚动体验生硬**：流式输出期间每次 delta 强制 `scrollTop = scrollHeight`，用户向上回看历史时会被拉回底部，缺少「回到底部」悬浮按钮。
3. **全局单槽位 Proposal 割裂**：后续提问会冲掉前序轮次的提案卡片与上下文；错误与重试提示悬浮在消息列表之外。
4. **缺少标准对话交互**：无消息级复制、重新生成（Reload）、编辑用户提示词重发（Edit）、清空会话，也未在切换 Topic 标签页时按文件隔离会话。
5. **视觉风格未与编辑器右侧检查器完全统一**：原面板使用高饱和蓝底用户气泡（`bg-blue-600 text-white`）与虚线蓝框空态，与编辑画布及 `TopicInspector` / `ReviewSidebar` 的「`#f8fafc` 浅灰底 + `#ffffff` 细边框卡片 + `#2563eb`/`#1d4ed8` 轻强调 + 白底阴影分段控件」视觉语言存在割裂。

### 已确认产品决策
1. **实施范围**：**Tier 1 + Tier 2 完整落地**。
2. **发送快捷键**：改为 **`Enter` 发送 / `Shift + Enter` 换行**（同时兼容 `Ctrl/Cmd + Enter`，严格处理中文输入法 `isComposing` 防止候选词上屏误发）。
3. **跨文件会话策略**：切换 Topic 标签页时**按 `filePath` 独立保持内存会话**（切回同一文件自动恢复该文件的消息与提案上下文），并提供一键清空当前文件会话按钮。
4. **编辑器配色统一**：采用与主编辑器画布、顶栏、`TopicInspector` 及 `ReviewSidebar`（`apps/web/src/styles/review.css` / `primitives.css`）一致的 Slate + 轻蓝色系视觉规范。

---

## 二、编辑器配色对齐规范

| 界面元素 | 目标配色 / 样式（对齐编辑器 & ReviewSidebar） | 说明 |
|---|---|---|
| 面板整体底色（Viewport） | `bg-[#f8fafc]`（`bg-slate-50`） | 与主工作区背景 `#f8fafc`、审阅侧栏保持一致 |
| 顶部 Scope / 模型条 | `bg-white border-b border-slate-200` | 与 `TopicInspector` 头部衔接自然 |
| 分段控件（范围切换 `片段 / 整篇 Topic`） | 轨道 `bg-slate-100 border border-slate-300/90 rounded-md p-0.5`；激活项 `bg-white text-blue-700 shadow-xs font-medium` | 对齐 `.dita-review-segmented` |
| 任务类型切换（提问 / 改写 / 优化标签 / 修复） | 未选中 `text-slate-600 hover:bg-slate-100 hover:text-slate-900`；激活项 `bg-[#eff6ff] border border-[#bfdbfe] text-[#1e40af] font-medium` | 对齐 `.dita-tb-btn-primary` |
| 用户消息气泡 | `bg-[#eff6ff] border border-[#bfdbfe] text-[#1e3a8a]`（浅蓝纸感卡片，圆角 `rounded-lg`） | 替代刺眼的纯蓝白字色块，与编辑器选中态/强调态一致 |
| AI 回复气泡 | `bg-white border border-slate-200 text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.04)]` | 与编辑器白纸卡片（`.dita-review-card`）一致 |
| 行内 DITA 标签 / 行内代码 | `font-mono text-[10.5px] bg-slate-100 text-[#1e40af] border border-slate-200/80 rounded px-1 py-0.5` | 清晰区分 `<shortdesc>` 等 DITA 元素与普通文本 |
| 代码块（XML / DITA 等） | 浅色面板 `bg-slate-50 border border-slate-200 rounded-md` + 顶部浅灰语言栏与复制按钮 + `text-slate-900 font-mono` | 对齐编辑器浅色 CodeMirror 风格，避免突兀的纯黑终端块 |
| Proposal 提案卡片 | `bg-white border border-emerald-200/90 shadow-xs`，头部 `bg-emerald-50/70`；过期提案用 `border-amber-200 bg-amber-50/40` | 高辨识度又不喧宾夺主 |
| 错误框 | `border border-rose-200 bg-rose-50 text-rose-800` | 保留 `.text-rose-800` 类名兼容 E2E 契约 |
| 输入区（Composer） | 底部 `bg-white border-t border-slate-200`；输入框 `bg-[#f8fafc] focus-within:bg-white border-slate-300 focus-within:border-[#2563eb] focus-within:ring-2 focus-within:ring-blue-500/15`；主发送按钮 `bg-[#2563eb] hover:bg-[#1d4ed8] text-white` | 对齐编辑器全局焦点环 `#2563eb` |

---

## 三、架构设计与核心模块

### 3.1 技术选型
- **`@assistant-ui/react@^0.15.38`**（无头 Primitives：`AssistantRuntimeProvider`、`ThreadPrimitive`、`MessagePrimitive`、`ComposerPrimitive`、`ActionBarPrimitive`）
- **`@assistant-ui/react-markdown@^0.14.26`** + **`remark-gfm@^4.0.1`**
- **状态桥接模式**：`useExternalStoreRuntime` 包装现有 `useAiStore`（Zustand 5），**不替换 `useAiStore`**，确保 `App.tsx`、`use-ai-panel-actions.ts`、`AiDiffDialog.tsx`、气泡工具栏、诊断修复、严格校验修复、Phase 24 审校批注改写等所有入口零侵入。

### 3.2 模块拆分（`apps/web/src/ai/`）
1. **`ai-store.ts`**（扩展，100% 向后兼容）：
   - `AiChatMessage` 新增可选字段：`proposal?: AiProposal | null`、`retry?: AiRetryEvent | null`、`error?: string | null`、`done?: AiDoneEvent | null`、`meta?: AiMetaEvent | null`、`applied?: boolean`、`applyOutcome?: AiApplyOutcome`、`requestSnapshot?: AiTurnRequestSnapshot`。
   - 新增按 `filePath` 的内存会话表：`activeFilePath: string | null`、`threadsByFile: Record<string, AiFileThreadState>`。
   - 新增 action：`switchFileThread(filePath: string)`、`clearThread()`、`truncateBeforeMessage(messageId: string)`、`selectProposalForPreview(proposal: AiProposal)`。
   - 切换文件时：将当前文件会话（`messages`、`draft`、`proposal`、`verification`、`applied`、`applyOutcome`、`error`、`meta`、`retry`、`done`、`phase`）快照保存到 `threadsByFile[prevPath]`，并从 `threadsByFile[nextPath]` 恢复（若无则初始化空会话）；若当前正在流式输出则不丢失流式写回目标（或按发起时的 `filePath` 写回对应线程）。
   - 保持顶层 `proposal`、`applied`、`applyOutcome`、`messages`、`draft`、`phase`、`error`、`retry`、`meta`、`done` 字段语义完全不变，保证所有现有调用方与单元测试无缝兼容。
2. **`use-dita-assistant-runtime.ts`** [NEW]：
   - 基于 `useExternalStoreRuntime` 桥接 `useAiStore`：
     - `isRunning: phase === 'streaming'`
     - `convertMessage`: 将每条 `AiChatMessage` 转换为 `ThreadMessageLike`，把 `proposal` / `retry` / `error` / `done` 映射为结构化 `data` part（`dita-proposal`、`dita-retry`、`dita-error`）。
     - 兼容"孤立 Proposal"（例如单测仅设置 `useAiStore.setState({ proposal })` 而 `messages` 为空）：面板保留孤立提案兜底渲染，确保 `checkin-validation-ui.test.tsx` 等零回归。
     - `onNew` / `onCancel` / `onReload` / `onEdit` 回调完整接线。
3. **`AiMarkdownText.tsx`** [NEW]：
   - 导出纯函数 `escapeDitaTagsOutsideCode(markdown: string)`：在跳过 fenced code block（```` ``` ````）和 inline code（`` `...` ``）的前提下，把正文中裸露的 DITA/XML 标签（如 `<shortdesc>`、`</step>`、`<xref href="..."/>`）转为行内代码（`` `<shortdesc>` ``），既彻底避免 `react-markdown@10` 丢弃原始 HTML 节点，又让 DITA 标签以统一的行内代码芯片样式呈现。
   - 封装 `MarkdownTextPrimitive` + `remark-gfm`，自定义紧凑排版元素（`p`、`ul`/`ol`、`h1`–`h4`、`table`、`blockquote`、`code`、`pre` 带语言标识与一键复制按钮）。
4. **`AiProposalCard.tsx`** [NEW]：
   - 抽离自原 `AiAssistantPanel.tsx`，负责渲染校验徽章、变更摘要、警告、差异审阅（`ai-preview-diff`）、应用按钮（`ai-apply-button`）、应用结果（`ai-apply-outcome` / `ai-apply-saved` / `ai-apply-unsaved`）、重试保存草稿（`ai-retry-save-draft`）、签入（`ai-open-checkin`）、重新严格校验（`ai-rerun-strict`）。
   - 支持历史轮次提案：若 `isAiProposalStale(proposal, currentXml)` 为真或非最新有效提案，标注「已过期」并禁用直接应用，仍允许点击「查看差异」回溯对照。
5. **`AiScopeBar.tsx`** [NEW]：
   - 顶部工具条：范围切换分段控件（`fragment` / `document`，保留 `role="group"`、`aria-label`、`aria-pressed`）、模型设置按钮（`ai-model-pill`）、靶向标签/选区预览、上下文徽章、一键清空当前文件会话按钮（`ai-clear-thread`）。
6. **`AiMessage.tsx`** [NEW]：
   - `UserMessage`：浅蓝卡片气泡 + 悬停操作栏（复制、编辑并重发 `onEdit`）+ 内联编辑模式（`ComposerPrimitive` 编辑框，Enter 保存重发 / Esc 取消）。
   - `AssistantMessage`：白纸卡片气泡 + `MessagePrimitive.Parts`（`AiMarkdownText` + `dita-retry` / `dita-error` / `dita-proposal`）+ 流式指示器 + 底部操作栏（复制 `ActionBarPrimitive.Copy`、重新生成 `ActionBarPrimitive.Reload`、Token & 耗时微角标）。
7. **`AiComposer.tsx`** [NEW]：
   - 任务类型选择（`ai-task-ask` / `authoring` / `optimize_tags` / `fix_error`）+ 当前文件名。
   - `ComposerPrimitive.Root` + 自适应高度输入区（`data-testid="ai-composer"`，`Enter` 发送、`Shift+Enter` 换行、`Ctrl/Cmd+Enter` 兼容发送、中文 IME `isComposing` 保护）+ 发送/停止按钮（`data-testid="ai-send"`，严格保留 `readOnly && taskType !== 'ask'` 禁用与 `optimize_tags` 允许空输入发送）。
8. **`AiAssistantPanel.tsx`** [MODIFY]：
   - 精简为清晰编排入口：挂载 `AssistantRuntimeProvider`、文件线程同步（`switchFileThread(filePath)`）、配置警告条、`AiScopeBar`、`ThreadPrimitive.Root`（`Viewport`、`Empty` 空态引导与 `ai-quick-prompts`、`Messages`、孤立提案兜底、`ScrollToBottom` 悬浮按钮）与 `AiComposer`。
   - 兼容 `renderToStaticMarkup`（SSR/Node 单测环境下安全渲染，不触发 `ResizeObserver` / DOM-only 崩溃）。

---

## 四、关键契约与不变量清单

实施过程中必须严格保持以下契约：
- **所有既有 `data-testid` 不变**：`ai-assistant-panel`、`ai-model-pill`、`ai-quick-prompts`、`ai-task-{ask|authoring|optimize_tags|fix_error}`、`ai-composer`、`ai-send`、`ai-preview-diff`、`ai-apply-button`、`ai-apply-outcome`、`ai-apply-saved`、`ai-apply-unsaved`、`ai-retry-save-draft`、`ai-open-checkin`、`ai-rerun-strict`。
- **错误文本容器保留 `.text-rose-800`**（[e2e/fixtures/llm.ts](../../e2e/fixtures/llm.ts) 依赖）。
- **单测兼容**：[checkin-validation-ui.test.tsx](../../apps/web/test/checkin-validation-ui.test.tsx)、[workbench-ux-interactions.test.tsx](../../apps/web/test/workbench-ux-interactions.test.tsx)、[ai-workbench.test.ts](../../apps/web/test/ai-workbench.test.ts) 全部通过。
- **架构边界**：`pnpm audit:deps` 零 error；`vite.config.ts` 新增 `vendor-ai-ui` 分包；不触碰 `@dita/core`、`@dita/api`、`@dita/site`。
- **i18n 双语同步**：[zh-CN/ai.ts](../../apps/web/src/i18n/messages/zh-CN/ai.ts) 与 [en/ai.ts](../../apps/web/src/i18n/messages/en/ai.ts) 键集完全对齐，输入框占位符同步更新为 `Enter` 发送提示。

---

## 五、验证验收标准

1. `pnpm -r build && pnpm -r typecheck && pnpm -r test` 全通过。
2. `pnpm audit:deps` 无新增架构违规。
3. 新增单元测试覆盖：
   - `escapeDitaTagsOutsideCode` 与 Markdown 渲染（DITA `<tag>` 不丢失、代码块保留原样）。
   - 按 `filePath` 独立会话切换与恢复、清空会话、`onReload`、`onEdit`、历史提案过期标注。
   - `Enter` 发送、`Shift+Enter` 换行、IME `isComposing` 拦截、`optimize_tags` 空草稿发送、只读模式拦截、孤立提案兼容。
4. 真浏览器 QA 验收（覆盖配色一致性、Markdown 排版、流式滚动 + 回底按钮、Enter/Shift+Enter、多 Topic 切换会话隔离、提案应用与单步撤销、无控制台报错）。
