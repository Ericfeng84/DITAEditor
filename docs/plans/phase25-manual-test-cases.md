# Phase 25 手工测试用例清单

> **覆盖范围**：Phase 25 全部四大支柱（[phase25-authoring-and-dita-ia.md](./phase25-authoring-and-dita-ia.md)）
> 1. `troubleshooting` 与 `glossentry` 全链路建模 + 编写指引 + 术语悬停释义（TC-01 ～ TC-08）
> 2. Smart Paste 智能粘贴引擎（HTML / Word / 飞书 / Markdown / CALS 合并表 / Phase 13 草稿图片 / 修订模式协同）（TC-09 ～ TC-17）
> 3. Bookmap 一等公民支持（新建 / 书籍元数据 / 引导式树与拖拽 / Phase 15 PDF 发布）（TC-18 ～ TC-24）
> 4. `.ditaval` 双模可视化编辑器 & `<reltable>` 矩阵可视化编辑器（TC-25 ～ TC-33）
> 5. 权限边界、Phase 13 隔离、真实 DITA-OT 发布与双语回归（TC-34 ～ TC-38）
>
> **用例总数**：38 条（P0 核心闭环 22 条 / P1 交互与边界 12 条 / P2 兼容与体验 4 条）

---

## 零、测试环境与准备

### 1. 启动方式
```bash
# 确保已构建最新内核与前端（或直接双端 dev 热更新）
pnpm -r build
pnpm dev
```
- 打开浏览器访问工作台（默认 `http://localhost:5173`），建议打开开发者工具（Console + Network），全程断言 **无未捕获异常与意外 4xx/5xx 请求**。
- 如需执行真实发布用例（TC-24、TC-36），确认 `.env` 已配置 `DITA_OT_HOME`（DITA-OT 4.2.1）且「校验运行时」显示可用。

### 2. 推荐测试账号（切换身份菜单）
- **作者 A（`writer` / `admin`）**：负责新建、检出、编辑、签入与发布。
- **审阅者 B（`viewer`）**：验证只读拦截与 Phase 13 草稿不可见性。
- ## 告警升级流程

  发生 P1 告警时请按以下步骤处理：

  1. 确认生产监控面板中告警持续超过 **3 分钟**。
  2. 联系当班工程师并执行 `kubectl get pods -n prod` 排查异常实例。

  | 阶段     | 责任人   | 处理时限  |
  | -------- | -------- | --------- |
  | 一级响应 | 值班运维 | 5 分钟内  |
  | 二级升级 | 平台研发 | 15 分钟内 |

### 3. 可复用剪贴板测试素材（用于模块 B）

#### 素材 A：Markdown 测试素材（供 TC-11 / TC-12 直接复制）

```markdown
## 告警升级流程

发生 P1 告警时请按以下步骤处理：

1. 确认生产监控面板中告警持续超过 **3 分钟**。
2. 联系当班工程师并执行 `kubectl get pods -n prod` 排查异常实例。

| 阶段 | 责任人 | 处理时限 |
| --- | --- | --- |
| 一级响应 | 值班运维 | 5 分钟内 |
| 二级升级 | 平台研发 | 15 分钟内 |
```

#### 素材 B：普通纯文本负样本（供 TC-11 验证不误转）

```text
这是一段普通的纯文本说明，仅用于确认普通粘贴不会误触发 Markdown 转换。
第二行也是普通说明文字，没有列表或标题语法。
```

---

## 一、模块 A：`troubleshooting` & `glossentry` 全链路建模与悬停释义

| 用例编号 | 优先级 | 场景与前置条件 | 操作步骤 | 预期结果 | 结果 |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **TC-01** | P0 | **新建 `troubleshooting` 故障排查 Topic**<br>已打开任意手册，当前为 `writer`/`admin` | 1. 点击「新建 Topic」打开新建对话框。<br>2. 查看可选主题类型列表。<br>3. 选择 **Troubleshooting 故障排查**，输入标题「服务响应超时排查」，确认目录默认为 `troubleshooting`，点击创建。 | 1. 对话框共显示 6 种主题类型（含 `Troubleshooting 故障排查`、`Glossary 术语条目`）。<br>2. 创建成功并自动以可视化模式打开。<br>3. 切至 XML 源码可见 `<!DOCTYPE troubleshooting PUBLIC "-//OASIS//DTD DITA Troubleshooting//EN" "troubleshooting.dtd">`，内含 `<troublebody>`、`<condition>`、`<troubleSolution>`、`<cause>`、`<remedy>`、`<steps>`。<br>4. 标签页、文件树与大纲面板均显示专属故障排查图标，而非通用主题图标。 | [ ] |
| **TC-02** | P0 | **`troubleshooting` 可视化编辑、骨架插入与底栏编写指引**<br>接 TC-01，文件已检出 | 1. 观察编辑器底部状态栏左侧的 `<TopicGuideChip>`。<br>2. 点击该芯片展开编写规范浮层。<br>3. 在可视化画布中检查 `<condition>`、`<cause>`、`<remedy>` 的语义视觉区分。<br>4. 在 `<troublebody>` 尾部通过「插入元素」新增一个 `<troubleSolution>`。<br>5. 切至源码把 `<remedy>` 移到 `<cause>` 前面，再观察诊断提示。 | 1. 底栏芯片明确显示 **故障排查（`<troubleshooting>`）**（绝不回退显示「通用主题 `<topic>`」）。<br>2. 展开浮层展示 `<troublebody>` / `<condition>` / `<troubleSolution>` / `<remedy>` 必选/可选结构与编写建议。<br>3. `condition`（琥珀色）、`cause`（灰红色）、`remedy`（翠绿色）边界清晰。<br>4. 插入 `<troubleSolution>` 自动补全 `<cause><p/></cause><remedy><steps><step><cmd/></step></steps></remedy>` 骨架。<br>5. `<remedy>` 置于 `<cause>` 之前时，可视化装饰、源码 Linter 与问题面板三处同源报「元素顺序错误」。 | [ ] |
| **TC-03** | P0 | **新建 `glossentry` 术语条目与 `<glossterm>` 标题识别**<br>当前为 `writer`/`admin` | 1. 打开「新建 Topic」，选择 **Glossary 术语条目**，输入术语名「MTTR（平均恢复时间）」，确认默认目录 `glossary`，创建。<br>2. 在可视化画布中填写 `<glossdef>` 定义文本，在 `<glossBody>` 中补充 `<glossSurfaceForm>`（如 `平均恢复时间 (MTTR)`）、`<glossAcronym>`（`MTTR`）、`<glossUsage>`，并在属性面板设置 `<glossPartOfSpeech value="noun"/>` 与 `<glossStatus value="preferred"/>`。<br>3. 保存草稿并观察标签页标题、大纲与底栏芯片。 | 1. 源码 DOCTYPE 为 `<!DOCTYPE glossentry PUBLIC "-//OASIS//DTD DITA Glossary Entry//EN" "glossentry.dtd">`。<br>2. 标签页标题、文件树与后续 Map 树解析标题均正确显示 `<glossterm>` 文本（不显示 `Untitled` 或回退文件名）。<br>3. 底栏芯片显示 **术语条目（`<glossentry>`）**，点击展开对应的术语条目编写规范。<br>4. `<glossPartOfSpeech>` / `<glossStatus>` 以紧凑原子徽章渲染且可无损保存 `@value`。 | [ ] |
| **TC-04** | P0 | **正文 `<term keyref>` 与 `<abbreviated-form keyref>` 悬停释义卡片**<br>已将 TC-03 术语文件挂入当前 Root Map 并绑定 `keys="term_mttr"`（可通过 `<keydef>` 或 `<glossref>`） | 1. 打开并检出一篇 `concept` Topic。<br>2. 在段落中分别插入 `<term keyref="term_mttr"/>` 和 `<abbreviated-form keyref="term_mttr"/>`。<br>3. 观察正文渲染文本（切换「无标签」与「仅标签」两种显示模式）。<br>4. 将鼠标悬停在 `<term keyref="term_mttr"/>` 上约 0.3 秒。<br>5. 将鼠标从锚点平稳移入弹出的释义卡片上。<br>6. 重复步骤 4 悬停于 `<abbreviated-form keyref="term_mttr"/>`。 | 1. 正文正确解析并显示术语完整形式/缩写，徽标与文本间保留适当间距（不粘连）。<br>2. 悬停后在锚点正下方/上方弹出「术语条目」悬停卡片（位于视口内、不裁切、不偏移至左上角）。<br>3. 卡片展示：术语名、词性（名词）、状态（推荐）、完整形式、缩写、定义摘要、用法与 `keyref: term_mttr`。<br>4. 鼠标移入卡片时卡片保持打开不闪烁；移出或按 `Esc` 后关闭。 | [ ] |
| **TC-05** | P0 | **悬停释义卡片一键跳转与视图模式不变性**<br>接 TC-04，当前处于「可视化」模式 | 1. 悬停 `<term keyref="term_mttr"/>` 弹出释义卡片。<br>2. 点击卡片底部的 **打开术语条目** 按钮。 | 1. 自动打开目标 `glossary/mttr.dita` 标签页。<br>2. 编辑器**保持「可视化」模式**（不意外切到 XML 源码模式）。<br>3. 底栏芯片正确切换为术语条目。 | [ ] |
| **TC-06** | P1 | **草稿叠加层实时联动术语释义**<br>接 TC-04，未签入状态 | 1. 切到 `glossary/mttr.dita`（已检出），修改 `<glossdef>` 定义文案并保存草稿（不签入）。<br>2. 切回引用该术语的 `concept` Topic，再次悬停 `<term keyref="term_mttr"/>`。 | 悬停卡片内「定义」立即更新为刚才修改的草稿文案，无需刷新页面或签入。 | [ ] |
| **TC-07** | P1 | **帮助中心速查、全局搜索与源码补全同步**<br>任意工作区 | 1. 按 `F1` 或点击菜单打开「帮助中心」，查看 DITA 主题类型与有序容器速查。<br>2. 打开左侧「搜索」面板，展开主题类型筛选。<br>3. 新建空白 XML 或切至源码模式，在文档根触发代码补全。 | 1. 帮助中心完整列出 `troubleshooting`、`glossentry`、`<troublebody>`/`<remedy>`/`<glossBody>` 及 `<abbreviated-form>`。<br>2. 搜索面板可按 `troubleshooting` 与 `glossentry` 过滤。<br>3. 源码补全与 `Where-Used` 反向引用均识别 `<abbreviated-form keyref>`。 | [ ] |
| **TC-08** | P0 | **无损 XML 往返校验（含注释、PI、空 `<abbreviated-form/>`）**<br>任意 `troubleshooting` 与 `glossentry` 文件 | 1. 在源码模式向 `<glossentry>` 添加一条 XML 注释 `<!-- glossary-keep -->` 和一条自定义 PI `<?custom_pi keep="1"?>`，向 `<concept>` 写入空元素 `<abbreviated-form keyref="term_mttr"/>`。<br>2. 切换「源码 → 可视化 → 修改一处正文文字 → 源码」。 | 1. 注释、PI、DOCTYPE 与属性顺序 100% 原样保留。<br>2. `<abbreviated-form keyref="term_mttr"/>` 保持空行内节点形态，未被吞掉或改写为 Mark。<br>3. 仅修改过的那一行文本产生 Git Diff。 | [ ] |

---

## 二、模块 B：Smart Paste 智能粘贴引擎

| 用例编号 | 优先级 | 场景与前置条件 | 操作步骤 | 预期结果 | 结果 |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **TC-09** | P0 | **Word / Google Docs / 飞书 / 网页富文本智能粘贴**<br>已检出一篇 `concept` 或 `topic`，光标位于 `<conbody>`/`<body>` 内的段落 | 1. 从 Word、Google Docs、飞书文档或网页复制一段包含「小标题 + 粗体/斜体/行内代码/超链接 + 有序或无序列表」的内容。<br>2. 在可视化编辑器中直接按 `Cmd/Ctrl+V`。 | 1. 无弹窗打断，直接转为合规 DITA 1.3 结构（`<section><title>` 或合法段落、`<ol>`/`<ul>`、`<b>`/`<i>`/`<codeph>`、外链 `<xref format="html" scope="external">`）。<br>2. Google Docs 粘贴不会整段变粗体；Word 粘贴无 `<o:p>`、`mso-*` 脏标签残留。<br>3. 右下角弹出轻量提示条，显示转换统计摘要与 **改为纯文本** 按钮。 | [ ] |
| **TC-10** | P0 | **合并单元格 HTML 表格转 OASIS CALS 表格**<br>已检出 Topic，光标位于正文段落 | 1. 从网页/Excel/Word 复制一张包含表头（`<thead>`）、跨列合并（`colspan="2"`）和跨行合并（`rowspan="2"`）的表格。<br>2. 按 `Cmd/Ctrl+V` 粘贴。<br>3. 切至 XML 源码核验生成的表格结构。 | 1. 可视化画布正确渲染合并单元格几何布局，无错位或单元格丢失。<br>2. 源码生成标准 OASIS CALS `<table><tgroup cols="..."><colspec .../><thead>...</thead><tbody>...</tbody></tgroup></table>`，跨列带 `namest`/`nameend`，跨行带 `morerows`。<br>3. 切回可视化编辑单元格内容后仍可无损往返。 | [ ] |
| **TC-11** | P0 | **Markdown 块级启发式粘贴（正样本 vs 负样本）**<br>已检出 Topic，光标位于正文段落 | 1. 复制「零.3」中的 **Markdown 测试素材**，按 `Cmd/Ctrl+V` 粘贴。<br>2. 另起一行，复制「零.3」中的 **普通纯文本负样本**，按 `Cmd/Ctrl+V` 粘贴。 | 1. 正样本自动识别为 Markdown，转为标题、有序列表（含 `<b>` / `<codeph>`）与 CALS 表格，提示条显示「已智能转换 Markdown：…」。<br>2. 负样本按普通纯文本直接插入，**不误触发** Markdown 转换与智能粘贴提示条。 | [ ] |
| **TC-12** | P0 | **上下文感知适配（`<steps>` / `<codeblock>` / `<title>`）**<br>已检出一篇 `task` Topic | 1. 将光标放在 `<steps>` 内的空 `<step><cmd>` 中，粘贴一份包含 3 条项目的无序/有序列表。<br>2. 插入一个 `<codeblock>`，光标置于其内，粘贴带 HTML 样式的多行代码片段。<br>3. 将光标置于 `<title>` 内，粘贴带换行的富文本标题。 | 1. `<steps>` 内自动将列表映射为 3 个 `<step><cmd>...</cmd></step>`，零结构校验报错。<br>2. `<codeblock>` 内自动退化为纯文本并保留原始换行与缩进，不插入任何非法子标签。<br>3. `<title>` 内压平为合法行内元素，不插入块级 `<p>` 或 `<table>`。 | [ ] |
| **TC-13** | P0 | **剪贴板截图 / `data:image/*` 自动入 Phase 13 草稿资产层**<br>API 模式，已检出 Topic | 1. 使用系统截图工具截取一张图片（或复制含内嵌 `data:image/png` 的富文本），在可视化画布中按 `Cmd/Ctrl+V`。<br>2. 观察画布渲染、提示条图片计数、左侧文件树 `images/` 目录与 Git 状态。<br>3. 切至 XML 源码查看 `<image>` 路径。 | 1. 图片自动上传至当前用户 Phase 13 二进制草稿层，画布立即清晰渲染（非裂图）。<br>2. 提示条准确计入图片数（例如 `1 图片`，无论块级或内联图都不误报 `0`）。<br>3. 源码中 `@href` 为正确相对路径（如 `../images/smart-paste-1.png`）。<br>4. 服务端共享 `workDir` 保持 Git clean（未落盘脏文件）。 | [ ] |
| **TC-14** | P1 | **第三方公网 `http(s)://` 外链图片策略**<br>已检出 Topic | 1. 从公网网页复制一段包含 `<img src="https://example.com/demo.png">` 的内容，按 `Cmd/Ctrl+V` 粘贴。<br>2. 查看提示条与源码。 | 1. 不发起后端抓取请求（Network 中无代理拉取），直接保留为 `<image href="https://example.com/demo.png" scope="external"/>`。<br>2. 提示条附加温和提示：「有 1 张外部图片未下载，已标记为外部引用」。 | [ ] |
| **TC-15** | P0 | **「改为纯文本」、单步撤销与 `Cmd/Ctrl+Shift+V`**<br>已检出 Topic，光标置于 `<p>前文</p>` 中 | 1. 粘贴含标题 + 列表 + 表格的富文本，等待右下角提示条出现。<br>2. 点击提示条上的 **改为纯文本** 按钮。<br>3. 观察文档段落与源码。<br>4. 连续按 `Cmd/Ctrl+Z` 测试撤销。<br>5. 再次使用 `Cmd/Ctrl+Shift+V` 粘贴同一份富文本。 | 1. 点击 **改为纯文本** 后，原转换内容被干净替换为多段独立 `<p>`（每行一段），**无杂散前缀字符、无原始 Tab 粘连、不塌缩成单个混乱段落**。<br>2. 第一次 `Cmd/Ctrl+Z` 撤销「改为纯文本」恢复为智能粘贴结果，第二次 `Cmd/Ctrl+Z` 完整撤销整次智能粘贴回到粘贴前状态。<br>3. `Cmd/Ctrl+Shift+V` 直接以纯文本粘贴，不触发 Smart Paste。 | [ ] |
| **TC-16** | P1 | **提示条层级（`z-index`）不与底部编写规范浮层遮挡**<br>已检出 Topic | 1. 先点击底栏 `<TopicGuideChip>` 展开编写规范浮层。<br>2. 在画布中执行一次 Smart Paste 使右下角提示条出现。 | 智能粘贴提示条（`z-50`）清晰浮于编写规范浮层（`z-30`）之上，文字完整可读，**改为纯文本** 与关闭按钮均可正常点击。 | [ ] |
| **TC-17** | P0 | **Smart Paste 与 Phase 24 修订追踪（Track Changes）协同**<br>已检出 Topic，开启顶栏「修订追踪」开关 | 1. 复制一段普通纯文本，按 `Cmd/Ctrl+V` 粘贴。<br>2. 复制一份含表格或列表的富文本 HTML，按 `Cmd/Ctrl+V` 粘贴。<br>3. 切至 XML 源码检查。 | 1. 纯文本粘贴被修订插件拦截，生成 `<?oxy_insert_start ...?>...<?oxy_insert_end?>` 绿色插入修订。<br>2. 富文本结构化粘贴正常落位，同时弹出结构变更绕过提示，**不强行把块级表格/列表塞进非法行内 PI**，XML 100% 合法。 | [ ] |

---

## 三、模块 C：Bookmap 一等公民支持

| 用例编号 | 优先级 | 场景与前置条件 | 操作步骤 | 预期结果 | 结果 |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **TC-18** | P0 | **新建 Bookmap（Map 对话框 & 新建手册）**<br>当前为 `writer`/`admin` | 1. 在工作台打开「新建 Map」对话框，观察 **标准 Map (`<map>`)** 与 **书籍 Bookmap (`<bookmap>`)** 两张选择卡的视觉对齐。<br>2. 选择 **书籍 Bookmap**，输入书名「平台可靠性手册」、副标题「第三版」，确认文件扩展名默认为 `.ditamap`，点击 **创建 Bookmap**。<br>3. 另测手册中心「新建手册」弹窗，确认可选择 Bookmap 作为根地图类型。 | 1. 两张选择卡标题行基线齐平、高度一致、文案清晰不重复。<br>2. 创建生成的 `.ditamap` 源码根元素为 `<bookmap>`，含 `<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">`、`<booktitle><mainbooktitle>`、`<booktitlealt>`、`<frontmatter><booklists><toc/></booklists></frontmatter>`、`<chapter>`、`<backmatter><booklists><glossarylist/><indexlist/></booklists></backmatter>`。 | [ ] |
| **TC-19** | P0 | **「书籍元数据」可视化表单与无损写回**<br>打开 TC-18 创建的 Bookmap，切至「概览与元数据」并检出 | 1. 核对顶部地图标题输入框能否完整显示长书名（不截断）且与下方「主书名」字段联动。<br>2. 依次填写：副标题、丛书名、作者、出版商、版次（如 `第 3 版`）、书号、ISBN、版权持有人、首版版权年（`2024`）、最新版权年（`2026`）。<br>3. 保存草稿并切至 XML 源码核验标签结构。<br>4. 在源码中手动向 `<bookmeta>` 插入注释 `<!-- keep-meta -->`，切回概览再修改「版次」并保存。 | 1. 顶部标题输入框占满整行宽度，长标题零截断；4 个统计指标卡片数字底线对齐。<br>2. 源码严格遵循 OASIS `bookmap.dtd` 顺序：`<author>` 在 `<bookid>` 前，出版商写为 `<publisherinformation><organization>`，版权写为 `<bookrights><copyrfirst><year>2024</year></copyrfirst><copyrlast><year>2026</year></copyrlast><bookowner><organization>...</organization></bookowner></bookrights>`。<br>3. 手动添加的注释与未建模子元素 100% 保留，最小 Git Diff。 | [ ] |
| **TC-20** | P1 | **未检出 Bookmap 的只读保护**<br>打开一个未检出的 Bookmap | 1. 查看「书籍元数据」卡片底部提示。<br>2. 尝试点击修改任意输入框或顶部标题。 | 显示「当前 Map 未检出，书籍元数据为只读」，输入被拦截并触发检出引导提示，不产生未授权脏修改。 | [ ] |
| **TC-21** | P0 | **Bookmap 树图标展示与上下文引导式「添加子节点」**<br>已检出 Bookmap，展开左侧 Map 树 | 1. 检查树中 `frontmatter`（前言）、`booklists`（列表组）、`toc`（目录）、`chapter`（章）、`backmatter`（后附）、`glossarylist`（术语表）、`indexlist`（索引）的专属图标与中文标签。<br>2. 右键 `<bookmap>` 根节点 →「添加子节点」，查看推荐菜单项。<br>3. 点击插入 `<chapter>` 与 `<appendix>`。<br>4. 右键 `<glossarylist>` →「添加子节点」，挂载一篇 `glossentry`（`<glossref>`）。 | 1. 节点图标与中文标签清晰可辨。<br>2. 根节点菜单仅推荐合法 Bookmap 子标签（`frontmatter`/`part`/`chapter`/`appendix`/`backmatter` 等）；`<part>` 下推荐 `chapter`；`<glossarylist>` 下推荐 `glossref`/`topicref`。<br>3. 新插入的 `<chapter>` 自动落在 `<frontmatter>` 之后、`<appendix>` 和 `<backmatter>` 之前（严格符合 OASIS 槽位顺序）。 | [ ] |
| **TC-22** | P0 | **Bookmap 引导式拖拽约束（合法放行 vs 非法禁放）**<br>接 TC-21，已检出 Bookmap | 1. 将一条 `<topicref>` 拖入 `<chapter>` 下。<br>2. 尝试将一个 `<chapter>` 拖入 `<frontmatter>` 或 `<topicref>` 下。 | 1. `<topicref>` 拖入 `<chapter>` 成功落位并无损更新 XML。<br>2. `<chapter>` 拖向非法容器时，目标行高亮禁放并提示「`<chapter>` 不能放入 `<frontmatter>`（DITA 1.3 内容模型）」，松手后拒绝落位且原树不变。 | [ ] |
| **TC-23** | P1 | **兼容外部导入的 `.bookmap` 扩展名文件**<br>在工作区放入一个扩展名为 `.bookmap` 的文件（内容为标准 `<bookmap>`） | 1. 在文件树与 Root Map 切换器中查找该 `.bookmap` 文件。<br>2. 打开并在 Map 树、概览、Keyspace、发布弹窗的根地图下拉框中验证。 | `.bookmap` 文件与 `.ditamap` 同等被识别为地图，可正常展示 Bookmap 树、编辑元数据、解析 Keyspace 并作为发布入口。 | [ ] |
| **TC-24** | P0 | **Bookmap + Phase 15 PDF 主题真实 DITA-OT 4.2.1 发布**<br>接 TC-19/21，已签入 Bookmap（挂有 `concept`/`troubleshooting`/`glossentry`）且本机已配 DITA-OT 4.2.1 | 1. 打开「发布」弹窗，选择该 Bookmap 为根地图。<br>2. 格式选 **PDF**，主题任选一套 Phase 15 印刷主题（如 `tech-manual`），发起发布。<br>3. 等待构建完成并下载打开 PDF。 | 1. DITA-OT 4.2.1 严格校验零报错完成构建。<br>2. 下载的 PDF 正常打开，封面/页眉呈现 Bookmap 的主书名、副标题、版本与章节结构，中文字符（Noto CJK）无方框乱码。 | [ ] |

---

## 四、模块 D：`.ditaval` 双模可视化编辑器 & `<reltable>` 矩阵可视化编辑器

| 用例编号 | 优先级 | 场景与前置条件 | 操作步骤 | 预期结果 | 结果 |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **TC-25** | P0 | **新建 `.ditaval` 双入口与文件树检出锁闭环**<br>当前为 `writer`/`admin` | 1. 分别验证两处入口：文件树顶部「新建 → 新建 `.ditaval`」以及左侧 Map 面板条件过滤条中的 **+ 新建 `.ditaval`**。<br>2. 输入文件名 `customer-release`（不手写后缀），勾选「附带示例规则」，填入说明注释，点击 **创建 .ditaval**。<br>3. 查看左侧文件树中该 `.ditaval` 文件的锁图标与右键菜单（检出 / 签入 / 放弃草稿）。 | 1. 自动补齐 `.ditaval` 后缀并生成带标准 `<!DOCTYPE val PUBLIC "-//OASIS//DTD DITA DITAVAL//EN" "ditaval.dtd">` 与头注释的合法文件。<br>2. 自动在可视化规则表模式打开。<br>3. 文件树正确显示 `.ditaval` 锁状态，支持完整的 Phase 13 检出/签入/放弃草稿流程。 | [ ] |
| **TC-26** | P0 | **`.ditaval` 规则增删改排、空色块占位与 `profilingCatalog` 联动**<br>接 TC-25，文件已检出，工作区 Topic 中已存在 `audience="internal"`、`product="pro"`、`rev="2.4"` | 1. 观察「全局策略」中未设置的冲突前景色/背景色色块外观。<br>2. 在「属性规则 `<prop>`」点击 **添加属性规则**，聚焦 `@att` 输入框与 `@val` 输入框观察候选列表。<br>3. 配置一条 `audience="internal"` → `exclude`，再配置一条 `product="pro"` → `flag`。<br>4. 点击 `product="pro"` 行的 **标记样式** 展开抽屉，配置前景色 `#1d4ed8`、字体样式 `bold`、`<startflag>` 的 `<alt-text>` 为 `PRO`。<br>5. 保持该抽屉展开状态，去上方「全局策略」把 **冲突前景色** 设为 `#cc0000`。<br>6. 在「修订规则 `<revprop>`」添加 `rev="2.4"` → `flag`，设置 `@changebar`。 | 1. 未设置的颜色色块显示**虚线斜线空占位**（绝不显示误导性的纯黑色块）；填入合法 `#RRGGBB` 后立即变为对应实色。<br>2. `@att` 自动提示 DITA profiling 属性，`@val` 自动按所选属性联动提示工作区 `profilingCatalog` 已有取值。<br>3. 展开的标记样式抽屉具备清晰边框与浅灰背景分层，操作图标（上移/下移/删除）对比度清晰。<br>4. **关键回归点**：修改全局冲突前景色（插入 `<style-conflict>` 节点）后，展开的抽屉**牢牢保持在 `product="pro"` 原行**，不跳行到其他规则。 | [ ] |
| **TC-27** | P0 | **「设为当前预览」不刷新页面即刻生效**<br>接 TC-26，编辑完规则后**先不手动点保存**，保持有一篇含 `<p audience="internal">` 和 `<p product="pro">` 的 Topic 已打开 | 1. 直接点击 `.ditaval` 可视化顶栏的 **设为当前预览** 按钮。<br>2. 按钮变为「当前预览过滤」状态后，直接点击标签页切回该 Topic（**不要刷新浏览器**）。 | 1. 系统自动先保存最新未落盘的 `.ditaval` 草稿并激活为当前预览过滤条件。<br>2. 切回 Topic 后立即生效：子顶栏显示 `customer-release.ditaval · 排除 1 · 标记 1`；`<p audience="internal">` 呈半透明灰显 + 删除线，`<p product="pro">` 呈左侧高亮边条 + `PRO` 标记徽章。 | [ ] |
| **TC-28** | P0 | **`.ditaval` 源码 ↔ 可视化安全门禁与无损保真**<br>接 TC-26，已检出 | 1. 点击 **XML 源码** 切至源码模式，确认顶部保留 `<?xml ...?>`、`<!DOCTYPE val ...>` 与新建时填写的注释。<br>2. 故意删掉一个 `>` 制造 XML 语法错误，尝试切回可视化模式。<br>3. 补回 `>` 修复语法，再次切回可视化模式并修改一条规则，检查 Diff。 | 1. 语法错误时阻断进入可视化规则表，显示「.ditaval XML 存在语法错误」与具体行列号及「切换至 XML 源码修复」按钮。<br>2. 修复后正常回切，顶部无损保真徽章显示 `DOCTYPE（有）、注释（1）`，编辑单条规则仅改动对应一行 XML。 | [ ] |
| **TC-29** | P0 | **`<reltable>` 创建三列表与多表管理**<br>打开并检出一份 `<map>` 或 `<bookmap>`，进入「Map 概览」 | 1. 点击顶部分段切换 **关联表 `<reltable>（0）`**。<br>2. 在空态页点击 **创建三列表（Concept / Task / Reference）**。<br>3. 输入可选表标题「核心概念与操作关联」。<br>4. 点击 **添加表** 再创建第二张表，并在「表 1 / 表 2」间切换，随后删除「表 2」。 | 1. 自动生成 3 列（`@type` 分别为 `concept` / `task` / `reference`）+ 1 个空行。<br>2. 切至源码可见标准 `<reltable><title>...</title><relheader><relcolspec type="concept"/>...</relheader><relrow><relcell/><relcell/><relcell/></relrow></reltable>`，且位于 Map/Bookmap 合法尾部。<br>3. 多表切换与删除正常，非 `<reltable>` 节点与注释 100% 保留。 | [ ] |
| **TC-30** | P0 | **`<reltable>` 单元格双入口填入（真实拖拽 + 搜索选择器）**<br>接 TC-29，Map 已检出 | 1. 从左侧 **Map 树** 拖拽一个 `concept` Topic 节点直接放到第 1 行第 1 列（`concept`）单元格中。<br>2. 从左侧 **文件树** 拖拽一个 `task` Topic 到第 1 行第 2 列（`task`）单元格中。<br>3. 在第 1 行第 3 列（`reference`）单元格点击 **添加 Topic**，在弹出搜索框内输入关键词筛选并选择一个 `reference` Topic。 | 1. 拖过目标单元格时出现清晰蓝色高亮落点，松手后立即呈现 Topic 芯片（显示真实 Topic 标题 + 类型图标）。<br>2. 源码中自动按相对路径写入 `<topicref href="..."/>`。<br>3. 搜索选择器优先推荐同 `@type` 的工作区 Topic，选中即写入并渲染芯片。 | [ ] |
| **TC-31** | P1 | **`<reltable>` 列增删对齐、行增删、`linking` 配置与跳转**<br>接 TC-30，Map 已检出 | 1. 点击 **添加列**（设为 `@type="troubleshooting"`），再点击 **添加行**。<br>2. 将某单元格中 Topic 芯片的 `linking` 改为 `sourceonly`。<br>3. 点击芯片上的 **打开 Topic** 图标。<br>4. 删除新增的列，再移除一条芯片并切至源码核对。 | 1. 新增列时所有已有 `<relrow>` 自动同步补齐对应 `<relcell/>`；删除列时各行对应 `<relcell>` 同步移除，始终列数对齐。<br>2. `linking="sourceonly"` 准确落入对应 `<topicref>` 属性。<br>3. 点击 **打开 Topic** 在可视化模式打开目标文件。 | [ ] |
| **TC-32** | P1 | **`<reltable>` 与 `Where-Used` 反向引用联动**<br>接 TC-30，Map 草稿已保存 | 1. 在文件树或 Map 树右键刚才被放进 `<reltable>` 单元格的某个 Topic，点击「查看引用（Where-Used）」。 | 反向引用抽屉中包含来自该 Map `<reltable>` 的引用条目（点击可定位到源码对应行）。 | [ ] |
| **TC-33** | P1 | **未检出 Map 时 `<reltable>` 只读保护**<br>打开一个未检出且含 `<reltable>` 的 Map，切至关联表 Tab | 1. 观察顶部提示条。<br>2. 尝试点击「添加行」、「添加 Topic」或拖入 Topic。 | 显示「只读：请先检出该 Map 后再编辑关联表」，所有变更操作被拦截并触发检出引导，但仍允许点击芯片跳转查看 Topic。 | [ ] |

---

## 五、模块 E：权限边界、Phase 13 隔离、全量发布与双语回归

| 用例编号 | 优先级 | 场景与前置条件 | 操作步骤 | 预期结果 | 结果 |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **TC-34** | P0 | **`viewer`（只读审阅者）全场景写拦截**<br>切换当前身份为 `viewer` | 1. 打开含 `<term keyref>` 的 Topic，悬停查看术语释义卡片并点击「打开术语条目」。<br>2. 尝试向画布执行 `Cmd/Ctrl+V` 智能粘贴。<br>3. 打开 Bookmap 概览、「关联表」Tab 与 `.ditaval` 可视化视图。 | 1. `viewer` **可以**查看术语悬停释义并跳转阅读，也可切换条件过滤预览。<br>2. Smart Paste、Bookmap 元数据编辑、`.ditaval` 规则修改、`<reltable>` 编辑全部保持只读不可写，无报错且不产生草稿。 | [ ] |
| **TC-35** | P0 | **Phase 13 多用户草稿隔离（含草稿图片与 `.ditaval`）**<br>作者 A 已新建 `troubleshooting`、粘贴 1 张草稿图片、修改 `.ditaval`（均未签入） | 1. 在浏览器切换身份为审阅者 B（或另一位作者）。<br>2. 查看文件树、`images/` 目录、`.ditaval` 内容以及服务端子仓库 `git status`。<br>3. 切回作者 A 执行一键签入后，再切回审阅者 B 查看。 | 1. 签入前：审阅者 B 看不到作者 A 的未签入草稿图片、新建文件与 `.ditaval` 草稿；服务端共享 `workDir` 的 `git status` 始终 clean。<br>2. 签入后：所有文件与图片原子进入 Git 基线，审阅者 B 立即正常查看与渲染。 | [ ] |
| **TC-36** | P0 | **Phase 25 综合包真实 DITA-OT 4.2.1 发布（HTML5 + PDF）**<br>一份已签入的 Bookmap 同时包含：`troubleshooting`、`glossentry`（带 `keys` 且正文含 `<term keyref>` + `<abbreviated-form keyref>`）、`<reltable>` 以及 `.ditaval` 过滤条件 | 1. 在发布弹窗选择该 Bookmap + 该 `.ditaval`，发布 **HTML5**（任选现代主题）并打开预览。<br>2. 同一配置发布 **PDF**（任选 Phase 15 印刷主题）并下载检查。 | 1. 两次构建均通过 DITA-OT 4.2.1 `--validate=yes --processing-mode=strict` 严格校验，零致命错误。<br>2. HTML5 预览中：被 `.ditaval` `exclude` 的内容彻底消失、被 `flag` 的内容带标记、故障排查页正常、术语引用正确展开、`<reltable>` 在页面底部生成相关链接。<br>3. PDF 封面/目录/章节/术语表/中文排版完整无乱码。 | [ ] |
| **TC-37** | P2 | **中英双语切换完整度检查**<br>依次停留在新建 Topic/Map/DITAVAL 弹窗、`GlossaryHoverCard`、`SmartPasteToast`、`BookmapMetadataCard`、`DitavalVisualEditor`、`ReltableEditorPane` | 1. 在顶栏语言切换器将界面切换为 **English**，逐一核查上述 6 处界面。<br>2. 再切回 **简体中文** 核查。 | 英文界面下零残留中文字符，中文界面下零未翻译的原始 i18n Key（如 `ditaval.xxx`），布局无文字溢出换行崩坏。 | [ ] |
| **TC-38** | P2 | **离线演示模式 / `@dita/site` 沙箱最小兼容**<br>启动 `@dita/site`（`pnpm --filter @dita/site dev`）打开 `/playground` | 1. 在沙箱粘贴一段含 `troubleshooting` 或 `glossentry` 的 XML，切换可视化/源码。<br>2. 在沙箱可视化编辑器中执行一次富文本 Smart Paste（含简单表格/列表）。 | 沙箱无控制台报错，完整支持新 Topic 类型无损往返与基础 Smart Paste。 | [ ] |

---

## 六、测试执行签收表（Sign-off）

| 模块 | 用例数 | 通过 | 失败 | 阻塞 | 备注 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| A. `troubleshooting` & `glossentry`（TC-01 ～ TC-08） | 8 | | | | |
| B. Smart Paste 智能粘贴（TC-09 ～ TC-17） | 9 | | | | |
| C. Bookmap 一等公民（TC-18 ～ TC-24） | 7 | | | | |
| D. `.ditaval` & `<reltable>` 可视化（TC-25 ～ TC-33） | 9 | | | | |
| E. 权限 / Phase 13 / 发布 / 双语（TC-34 ～ TC-38） | 5 | | | | |
| **合计** | **38** | | | | |

- **测试人员**：＿＿＿＿＿＿　　**测试日期**：＿＿＿＿＿＿　　**测试版本/Commit**：＿＿＿＿＿＿
