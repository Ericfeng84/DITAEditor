---
name: DITAEditor Workbench
description: 技术文档团队的结构化写作工作台——纸白画布、石墨标尺、一道制图蓝。
colors:
  ink-900: "#0f172a"
  ink-800: "#1e293b"
  ink-700: "#334155"
  ink-600: "#475569"
  ink-500: "#64748b"
  ink-400: "#94a3b8"
  rule-300: "#cbd5e1"
  rule-200: "#e2e8f0"
  wash-100: "#f1f5f9"
  canvas: "#f8fafc"
  paper: "#ffffff"
  drafting-blue: "#2563eb"
  drafting-blue-deep: "#1d4ed8"
  drafting-blue-wash: "#dbeafe"
  checked-green: "#059669"
  checked-green-deep: "#047857"
  caution-ochre: "#d97706"
  caution-ochre-deep: "#92400e"
  conflict-rose: "#e11d48"
  conflict-rose-deep: "#be123c"
typography:
  title:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, Segoe UI, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.01em"
  heading:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, Segoe UI, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, Segoe UI, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.55
  dense:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, Segoe UI, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.45
  micro:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, PingFang SC, Noto Sans SC, Segoe UI, sans-serif"
    fontSize: "10px"
    fontWeight: 500
    lineHeight: 1.4
  mono:
    fontFamily: "JetBrains Mono, SF Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "10.5px"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  sheet: "2px"
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
spacing:
  "1": "4px"
  "1.5": "6px"
  "2": "8px"
  "2.5": "10px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
components:
  button-ink:
    backgroundColor: "{colors.ink-900}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    padding: "4px 10px"
    size: "11px"
  button-ink-hover:
    backgroundColor: "{colors.ink-800}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    padding: "4px 10px"
    size: "11px"
  button-blue:
    backgroundColor: "{colors.drafting-blue}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    padding: "6px 10px"
    size: "11.5px"
  button-blue-hover:
    backgroundColor: "{colors.drafting-blue-deep}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    padding: "6px 10px"
    size: "11.5px"
  button-toolbar:
    backgroundColor: "transparent"
    textColor: "{colors.ink-700}"
    rounded: "{rounded.md}"
    size: "28px"
  button-toolbar-pressed:
    backgroundColor: "{colors.drafting-blue-wash}"
    textColor: "{colors.drafting-blue-deep}"
    rounded: "{rounded.md}"
    size: "28px"
  input-search:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-800}"
    rounded: "{rounded.md}"
    padding: "0 8px 0 28px"
    height: "32px"
  card-manual:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-900}"
    rounded: "{rounded.xl}"
    padding: "16px"
  pill-language:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-600}"
    rounded: "{rounded.sm}"
    padding: "1px 6px"
    size: "10px"
  pill-language-selected:
    backgroundColor: "{colors.drafting-blue}"
    textColor: "{colors.paper}"
    rounded: "{rounded.sm}"
    padding: "1px 6px"
    size: "10px"
  tab-active:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-900}"
    rounded: "{rounded.md}"
    padding: "4px 8px"
    size: "11px"
---

# Design System: DITAEditor Workbench

## Overview

**Creative North Star: "排字工的工作台" (The Compositor's Bench)**

这套界面的隐喻不是仪表盘，而是一张排字工的案子：纸白的台面、刻着刻度的钢尺、一支只用一种颜色的批注铅笔。作者在台上处理的是结构——章节、元素、属性、键引用——而界面要做的是让结构可见，同时不抢走正文的位置。所以这里的每一个圆角、每一条 1px 细线、每一处 10px 的微排版都不是风格选择，而是"让工具退到手的后面"的工程决定。

密度是这套系统最鲜明的性格。界面正文常年停在 11–12px，标签与元数据落到 10px，17px 是整个应用的字号上限。这不是为了塞进更多信息而妥协的可读性，而是专业写作工具的常态：作者一天八小时盯着结构树与属性面板，他们需要的是同屏可见的上下文，而不是被放大的标题。颜色同样克制——整块界面是石墨灰阶，只有一道制图蓝作为状态信号，剩下的语义色（绿、赭、玫）严格属于流程状态，不属于装饰。

唯一允许"有表情"的元素是 XML 标签胶囊。它来自 Oxygen XML Author 的尖角标签视觉，在本系统里被保留成结构标识：当作者切换到标签模式，元素边界以可点击的尖角胶囊显形。除此之外，界面不发光、不渐变、不堆叠阴影。

**Key Characteristics:**
- 纸白画布 + 石墨灰阶，全局只有一道制图蓝
- 高密度：11–12px 正文，10px 元数据，17px 上限
- 平面优先：1px 边框分层，阴影只属于悬浮层
- 小圆角（4/6/8/12px），无大圆角、无胶囊按钮
- Inter 承担全部 UI 文字，JetBrains Mono 只承担路径、ID、属性与日志
- 尖角 XML 标签胶囊是唯一的标志性形态

## Colors

石墨灰阶铺满整个界面，一道制图蓝负责"你正在这里"，三枚语义色负责流程状态。没有任何第四种颜色参与表达。

### Primary

- **制图蓝 Drafting Blue** (#2563eb)：唯一的强调色。它出现在焦点环、选中态、链接、当前 tab、拖拽高亮、进行中状态。它从不用于装饰，也从不用作大面积底色。
- **制图蓝-深 Drafting Blue Deep** (#1d4ed8)：制图蓝文字压在浅蓝底上时的对比度修正值，以及 `hover` 态的填充。
- **制图蓝-洗 Drafting Blue Wash** (#dbeafe)：按下态、选中态的浅底，永远与深蓝文字或蓝边框配对出现。

### Secondary

- **检入绿 Checked Green** (#059669)：已检入、通过校验、任务完成、翻译水位达标。深值 (#047857) 用于文字与图标。
- **警示赭 Caution Ochre** (#d97706)：待开始、待处理、非致命警告、缺失文件。文字用深值 (#92400e) 保证在琥珀底上的对比度。
- **冲突玫 Conflict Rose** (#e11d48)：逾期、锁冲突、合并冲突、校验失败。深值 (#be123c) 承担文字。

### Neutral

- **墨黑 Ink Slate** (#0f172a)：主文字色，也是深色 XML 编辑器与品牌方块的底色。同一支墨承担正文与"一级操作按钮"，这是刻意统一。
- **石墨 Graphite** (#334155)：控件内文字、工具栏图标、次级按钮文字。
- **铅笔灰 Pencil Gray** (#64748b)：说明文字、时间戳、空态提示、占位符。
- **淡墨 Faint Ink** (#94a3b8)：禁用态、图标弱化、滚动条滑块。
- **规线 Rule Line** (#e2e8f0)：默认边框、分割线、表格线。整套系统的分层几乎全靠它。
- **重规线 Heavy Rule** (#cbd5e1)：输入框边框、需要更明确边界时的次级线。
- **水洗 Wash** (#f1f5f9)：hover 底、次级面板底、代码块底、滚动条轨道。
- **纸雾 Paper Mist** (#f8fafc)：应用画布底色。所有卡片从它上面"浮"起来一档白。
- **纸白 Paper** (#ffffff)：卡片、面板、工具栏、对话框的实体表面。

### Named Rules

**The Blue Is a Signal Rule.** 制图蓝只表达状态——焦点、选中、链接、进行中、拖拽目标。任何装饰性用法都不合法。如果一处蓝色去掉后信息没有损失，那它就不该是蓝色。

**The Two Hands Rule.** 卡片内的一级操作是墨黑按钮（进入编辑、确认），页面级与创建型操作是制图蓝按钮（新建手册、挂载已有）。两者不在同一视觉层级上混用；一个屏幕上同时出现时，墨黑是"对某个对象动手"，蓝色是"创造新东西"。

**The Semantic Colors Are Not Decorations Rule.** 绿/赭/玫只编码流程状态，且必须与文字或图标一起出现。不允许只靠底色传达状态，也不允许用它们做分类色或图标配色。

## Typography

**Display Font:** 无——这套系统没有展示级字号
**Body Font:** Inter（回退 PingFang SC / Noto Sans SC / Segoe UI）
**Label/Mono Font:** JetBrains Mono（回退 SF Mono / ui-monospace）

**Character:** Inter 在 10–13px 的极窄区间里依然保持清晰的字形区分，是这套界面的全部。JetBrains Mono 不是"代码感"的装饰，而是地址字体：路径、ID、属性名、键名、退出码、差异行号必须能被逐字符核对。中文回退到 PingFang SC / Noto Sans SC，字重只用到 400 / 500 / 600 三档。

字号阶梯刻意压缩：10 → 10.5 → 11 → 11.5 → 12 → 13 → 17（px）。这不是失控的层级，而是高密度工具的真实需要——多数界面元素之间的差别是半个像素级别的。**9px / 9.5px 是历史遗留，禁止新增**：Micro 段的下限就是 10px，需要更小的字时应该删掉那行信息，而不是继续缩字号。

### Hierarchy

- **Title** (600, 17px, 1.35)：页面级唯一标题（"手册工作台"、"我的编辑任务"）。全站只出现一次，从不用于卡片标题。
- **Heading** (600, 13px, 1.4)：卡片标题、对话框标题、面板标题。这是真正的"结构性标题"字号。
- **Body** (400, 12px, 1.55)：正文、表单值、列表项、诊断消息。行宽不设上限，由面板宽度约束。
- **Dense** (500, 11px, 1.45)：按钮文字、tab 标签、表格单元格、属性值。界面的默认工作字号。
- **Micro** (500, 10px, 1.4)：徽章、计数、时间戳、下拉说明、快捷键提示。低于 10px 不合法。
- **Mono** (400, 10.5–13px)：文件路径、元素名、属性名、键名、构建日志、差异视图。编辑器源码用 13px。

### Named Rules

**The Sub-Thirteen Rule.** 界面正文不超过 13px，17px 是上限且只给页面标题。需要更强层级时先加字重、再加对比度，最后才考虑加字号。

**The Mono Is for Addresses Rule.** JetBrains Mono 只用于可逐字符核对的字符串——路径、ID、元素/属性名、键名、日志、行号。正文、标题、标签、按钮文字一律不用等宽。

**The Direction Follows the Text Rule.** `dir` 与 `lang` 属于**文本**，不属于布局。多语言界面里容器、两栏网格、工具栏、对话框外壳永远是 LTR；只有承载目标语言正文的元素挂 `dir={isRtlLang(tag) ? 'rtl' : 'ltr'}` 与 `lang={tag}`。缩进、列表标记、连接线与圆角用逻辑属性（`padding-inline-start`、`border-inline-start`、`text-align: start`）随文字镜像，两栏之间的分割线保持物理属性。判方向只看主语言子标签（`ar` / `ar-SA` / `AR-sa` 同义），缺失或未知标签一律降级为 LTR。

## Layout

应用是固定视口的三栏工作台：顶部 56px 粘性头部（品牌方块 + 路由 + 语言切换 + 身份）、左侧可拖拽宽度的侧边栏（项目文件 / Map 树 / Keys / 版本 / 任务，带自身 tablist）、中间文档区（多 tab 文档栏 + 可切换的双模编辑器）、右侧 320px 左右的检查器栏（AI / 属性 / 复用，同样带 tablist）、底部状态条承载面包屑与诊断计数。

Hub 页面用另一种布局：`max-w-6xl`（1152px）居中，主列是手册卡片网格（`grid-cols-1`，`lg` 起 `minmax(0,1fr) 310px` 两栏），右列是固定的"我的编辑任务"面板。所有页面在 `lg` 以下退化为单列堆叠。

空间节奏走 4px 栅格（4 / 6 / 8 / 10 / 12 / 16 / 20 / 24）。卡片的内部 padding 固定 16px，卡片间距 16px，面板内部区块间距 8–12px。密集列表项用 `py-0.5`–`py-1`（2–4px），永远不要靠留白来表达分组——分组用 1px 分隔线或标题行。

拖拽式分割条宽 5px，静默时是 `#e2e8f0`，hover / 拖拽中变成制图蓝。这是布局层面唯一允许的强反馈。

## Elevation & Depth

这套系统平面优先：层级默认由 1px 边框与底色差（纸白 → 纸雾 → 水洗）建立，而不是阴影。卡片在静止状态下完全没有阴影，只在 hover 时出现一层 `0 4px 6px -1px rgba(15,23,42,.1)` 的 `shadow-md`，作为"可点"的确认，而不是深度。

阴影只服务于真正漂浮在界面之上的东西：下拉菜单（`shadow-lg`）、气泡工具栏（自定义 `0 10px 24px -8px rgba(15,23,42,.28)` + `0 1px 2px rgba(15,23,42,.08)`）、即时 tooltip（`0 8px 20px -8px rgba(15,23,42,.55)`）、模态对话框（`shadow-2xl` + `rgba(15,23,42,.45)` 遮罩 + 2px 背景模糊）。深色源码编辑器自成一层，用 `#0f172a` 的实体底色而非阴影与画布分离。

### Shadow Vocabulary

- **纸缝 (attachment)** (`0 1px 2px 0 rgba(15,23,42,.05)`): 品牌方块与极少数需要"贴纸"感的元素，几乎不可见。
- **抬升 (lift)** (`0 4px 6px -1px rgba(15,23,42,.1), 0 2px 4px -2px rgba(15,23,42,.1)`): 卡片 hover，唯一的"响应式深度"。
- **浮层 (float)** (`0 10px 15px -3px rgba(15,23,42,.1), 0 4px 6px -4px rgba(15,23,42,.1)`): 下拉菜单、弹出面板。
- **气泡 (bubble)** (`0 10px 24px -8px rgba(15,23,42,.28), 0 1px 2px rgba(15,23,42,.08)`): 选区气泡工具栏，带 10px 圆角。
- **模态 (modal)** (`0 25px 50px -12px rgba(0,0,0,.25)`): 原生 `<dialog>`，永远配合遮罩使用。

### Named Rules

**The Floating-Only Rule.** 阴影只描述"这个元素脱离了文档流"。平面上的卡片、面板、工具栏、表格一律无阴影；分层的默认答案是 1px `#e2e8f0` 边框。

## Shapes

形态语言是"小半径 + 明确边界"。圆角只有四档：4px（徽章、语言胶囊）、6px（按钮、输入框、工具栏控件）、8px（次级面板、菜单项）、12px（卡片与对话框）。2px 只属于尖角 XML 标签胶囊的斜切边。

边框承担了绝大部分视觉分隔：默认 `1px solid #e2e8f0`，需要更强边界时 `#cbd5e1`，选中时换成蓝边框而非加粗。没有渐变，没有玻璃拟态，没有大面积色块。

唯一带几何个性的形态是 XML 标签胶囊：由左右两片 SVG 尖角（`7px` 宽）夹住一段 `#eef2f6` 底、`#64748b` 描边的文字主体，高 19px（行内 17px），字族临时切到衬线（`ui-serif, Georgia, Songti SC`）来强调"这是标记，不是正文"。它在 hover / 选中时整体转为制图蓝家族，未知元素转为琥珀家族。

图标统一 12/14/16px（`h-3` / `h-3.5` / `h-4`），描边风格（Lucide），与文字基线对齐，从不填充。

## Components

组件整体性格：**精密而克制**——小尺寸、明确边界、有刻度的反馈，不做大圆角、不做飘浮感、不做装饰性动效。

### Buttons

- **Shape:** 6px 圆角（`rounded-md`），高度由内边距决定，不设固定高度。
- **Ink Primary（对象级操作）:** 墨黑底 `#0f172a` + 纸白文字，`4px 10px` 内边距，11px / 500。hover 变 `#1e293b`。用于"进入编辑"这类对单个对象动手的动作。
- **Blue Primary（创建级操作）:** 制图蓝底 `#2563eb` + 纸白文字，`6px 10px` 内边距，11.5px / 500。hover 变 `#1d4ed8`。用于"新建手册""挂载已有"。
- **Hover / Focus:** 颜色过渡 120ms ease。焦点一律 `outline: 2px solid #2563eb; outline-offset: 2px`，不用 `box-shadow` 环。
- **工具栏按钮（Ghost）:** 透明底、28×28px（触屏 36×36px）、6px 圆角、`#334155` 图标。hover 得 `#f1f5f9` 底；`aria-pressed="true"` 时得 `#dbeafe` 底 + `#3b82f6` 边框 + `#1e40af` 文字。禁用态 `opacity: .38`。
- **Mini 按钮:** 11px、`2px 7px`、5px 圆角、`#cbd5e1` 边框、白底，用于表格行内与属性行内的次级动作。

### Chips

- **Style:** 4px 圆角、1px 边框、单像素级垂直内边距（`py-[1px]`），字号 10px / 500。中性态为 `#f8fafc` 底 + `#e2e8f0` 边框 + `#64748b` 文字。
- **语言胶囊:** 未选中为白底 + `#e2e8f0` 边框 + `#475569` 文字；选中直接填充制图蓝 + 白字，不用描边变体。
- **状态胶囊:** 四色家族，底色用 `*-50`，边框 `*-200`，文字 `*-700`/`*-800`。绿色=完成，赭色=待办/警告，玫色=冲突/逾期，蓝色=进行中。文字永远是主体，底色只是底。
- **状态只有四档，外加一个"已安顿"态:** 中性（未开始 / 仅元数据）、进行中（蓝）、需要人处理（赭）、坏了（玫）。**默认态不打胶囊**——"已同步"只留 `#64748b` 文字，让一整屏的默认状态安静下来，颜色只留给例外。新增第五种色相不是配色选择，是 bug。

### Cards / Containers

- **Corner Style:** 12px（`rounded-xl`），是全站最大的圆角，只给"一本手册"这种独立对象。
- **Background:** 纸白 `#ffffff`；缺失/异常对象转 `#fffbeb` 40% 透明底 + 琥珀边框。
- **Shadow Strategy:** 静止无阴影，hover 得 `shadow-md`。参见 Elevation & Depth。
- **Border:** `1px solid #e2e8f0`。
- **Internal Padding:** 16px 统一；标题与描述之间 4–6px，描述与底部操作条之间 8–12px。

### Inputs / Fields

- **Style:** 6px 圆角、`1px solid #cbd5e1`（搜索框用更轻的 `#e2e8f0`）、白底、11–12px 文字、`#0f172a` 值色。
- **Focus:** 边框转 `#60a5fa` + `2px` 的 `#dbeafe` 外环（搜索框），或统一的 2px 蓝色 outline（工具栏控件）。两种都合法，但同一个控件内不混用。
- **Placeholder:** `#94a3b8`，永不使用斜体。
- **Disabled:** `opacity: .5`，光标 `not-allowed`，不改变边框。

### Navigation

- **顶部头部:** 56px 粘性、纸白 95% 不透明 + 4px 背景模糊、底部 1px `#e2e8f0`。品牌为 32px 的墨黑方块 + 白色等宽 "D"，旁边是 13px / 700 的 DITAEditor 与 9px 等宽的版本胶囊。
- **Sidebar / Inspector tablist:** 11px / 500，未选中 `#64748b`，选中 `#0f172a` 并在底边出现 2px 制图蓝指示条。tab 用 `focusgroup` + roving tabindex，滚动边缘用 `2rem` 渐变遮罩提示还有更多。
- **翻译中心流水线:** 生命周期用一条**比例轨**承载（6px 高、按文件数分段的连续条），段本身就是筛选器（点击 = 隔离该阶段），阶段图例只活在轨右端 `?` 打开的弹层里；永远不画第二排下划线 tab，也不画常驻的圆点图例行。"全部"只是轨右端的清除筛选小按钮，不是第六个 tab。生命周期分组同时是台账的分组头（30px，chevron + 状态点 + 名称 + 计数 + 一句说明），已同步组默认折叠。工作区范围（文档 / 图片 / 配置）是工具栏里的筛选 chip，与搜索、审校人筛选同一行——筛选控件属于工具栏，不属于导航。
- **文档 tab:** 最小 112px、最大 215px，选中项用底边指示条而非填充；关闭按钮只在 hover / 聚焦时出现。类型用色区分：concept 蓝、task 绿、reference 赭、map 天蓝、ditaval 青。
- **移动端:** `lg` 以下侧栏与检查器整列堆叠；工具栏说明文字在小屏隐藏（`max-width: 640px`），只留控件本身。

### Signature: XML 标签胶囊

- **形态:** 19px 高（行内 17px）、左右两片 7px SVG 尖角、主体 `#eef2f6` 底 + `#64748b` 描边 + 2px 斜切圆角，衬线字族 11px / 500。
- **状态:** hover 与选中整体转蓝（`#dbeafe` / `#2563eb` / `#1e3a8a`）；未知/特化元素转琥珀（`#fef3c7` / `#d97706` / `#92400e`）；未选中的结构容器条降到 `opacity: .72` 以免抢走正文，hover 恢复。
- **属性:** 属性段用等宽 10px、`#475569`，与元素名之间保留 4px 间隙——空格由 gap 提供，不靠缩进。

## Do's and Don'ts

### Do:

- **Do** 用 1px `#e2e8f0` 边框建立层级，把阴影留给真正漂浮的元素。
- **Do** 把界面文字锁在 10–13px 区间，页面标题才允许 17px。
- **Do** 用制图蓝表达焦点、选中、链接与进行中，并且保证去掉它之后信息确实会丢失。
- **Do** 让令牌落在 4px 栅格上（4/6/8/10/12/16/20/24）。
- **Do** 在同一个控件里只选一种焦点表达：要么 2px 蓝色 outline，要么边框 + 浅蓝外环。
- **Do** 用等宽字体呈现任何需要逐字符核对的字符串。
- **Do** 让状态同时有颜色和文字/图标，永远不要只靠颜色。

### Don't:

- **Don't** 给静止的卡片、面板或工具栏加阴影。
- **Don't** 使用大于 12px 的圆角，也不要把按钮做成胶囊形。
- **Don't** 引入第二支强调色，或用绿/赭/玫做分类色、图标配色与装饰。
- **Don't** 使用渐变、玻璃拟态、发光描边或大面积彩色背景。
- **Don't** 在界面正文里使用大于 13px 的字号，也不要靠加大字号建立层级。
- **Don't** 用等宽字体写正文、标题、按钮或标签。
- **Don't** 让制图蓝出现在纯装饰位置，也不要把它当作品牌主色大面积铺开。
- **Don't** 用留白替代分组——分组用分隔线或区块标题。
- **Don't** 把工具栏控件做大：28px 是桌面基线，36px 只给 `pointer: coarse`。
