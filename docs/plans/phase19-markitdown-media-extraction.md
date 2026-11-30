# Phase 19：文档导入（MarkItDown）Word / PDF 图片提取与全链路资产修复

> 状态：✅ 已实现（全仓 build / typecheck / test 与真实 Word/PDF 回归验证均通过）
> 关联阶段：[Phase 14：文档智能导入与工具化 DITA-OT Repair Agent](./phase14-docling-agent.md)

---

## 1. 背景与问题定义

在 Phase 14 引入 Docling + Microsoft MarkItDown 双解析器后，轻量级零 GPU 场景（本地开发、Docker `INSTALL_MARKITDOWN=true`、Windows 桌面端 `uv tool install markitdown[all]`）默认使用 **MarkItDown** 转换 Word（`.docx`）及作为未部署 Docling 时的 PDF 解析引擎。

实际使用与本地真实任务取证（`.dita-workspaces/ingest/*`）表明，Word 与 PDF 在 MarkItDown 链路下存在**图片完全丢失、部分丢失以及 2 倍重复落盘**三大问题：

1. **PDF 图片 100% 丢失**：MarkItDown 0.1.5 的 `PdfConverter` 仅调用 `pdfplumber` / `pdfminer` 提取文本和文本表格，完全不提取位图或矢量图；即使传入 `--keep-data-uris` 也是 0 张图。
2. **Word（`.docx`）多种图片结构与格式静默丢失**：
   - `mammoth` 忽略 `<wpg:wgp>` 组合图、`<wps:wsp><wps:spPr><a:blipFill>` 形状填图、无 `<mc:Fallback>` 的 `<mc:AlternateContent><mc:Choice>` 以及 `<v:imagedata o:relid="...">`（构造 4 类场景实测 `0/4` 提取）；
   - 旧版 `markdownify`（`< 1.0`）中 `convert_as_inline=True` 会丢弃表格、标题、链接内的 `<img>`；
   - `@dita/core` 的 `extractDataUriImages()` 仅匹配 `png|jpe?g|gif|webp|svg+xml`，且正则在 `alt` 含 `]` 或 `title` 含 `\"` 时匹配失败；随后 `assets.ts` 的 `stripDataUris()` 会把未匹配的 `data:image/*` 静默清空。
3. **资产目录自复制（2× 重复）与 Layer 2 Staging 漏洞**：
   - `ingest-service.ts` 传入 `outputDir = stagingDir` 且 `assetsDir = stagingDir/assets`，`materializeMarkdownAssets()` 先写入 `img_001..007.png` 到 `assets/`，随后 `copyReferencedImages()` 递归扫描 `outputDir` 时钻入 `assets/` 将刚写入的图片重复复制成 `img_008..014.png`；
   - `validator-repair-agent.ts` 的 `writeStagingAsset()` 仅读 `asset.base64` 或 `asset.sourcePath`，未兜底从 `assetsDir/<fileName>` 读取；
   - MarkItDown 输出的 PDF 通常缺少 `#` 标题，超长 PDF 会被 `sliceMarkdownForTopic(..., 18_000)` 截断从而丢弃后半段图片；Writer Prompt 未区分“本 Topic 源文引用的必含图片”，易在长资源列表中漏写 `<image>`。

---

## 2. 架构设计原则（硬约束）

1. **零新增依赖**：不向 `Dockerfile`、`package.json` 或 `@dita/desktop` 引导清单新增任何包。完全复用 `markitdown[all]` 已安装的 `pdfplumber`（含 `pdfminer.six`、`pypdfium2`、`Pillow`）、`mammoth`、`markdownify`、`lxml`、`beautifulsoup4`。
2. **单文件打包兼容**：Python 辅助脚本以 TypeScript 字符串常量内嵌在 `@dita/api`（`markitdown-media-helper.ts`）中，运行时写入任务临时目录执行，确保 `@dita/desktop` 的 `esbuild` 单文件产物（`dist/main.mjs`）在 macOS 与 Windows 零外部资源依赖。
3. **透明降级**：若运行环境无法解析 MarkItDown 对应的 Python 解释器（含使用 `FakeRunner` 的单元测试或自定义非 Python 封装命令），自动回退到原生 `markitdown` CLI，并由升级后的 `extractDataUriImages()` 与 `materializeMarkdownAssets()` 兜底。
4. **同构与渲染兼容**：`@dita/core` 保持零 `node:*` 导入；Word/PDF 提取出的非 Web/FOP 格式（BMP、TIFF 等）通过 Pillow 自动转为浏览器与 Apache FOP 2.9 均原生支持的 PNG。

---

## 3. 分层实施方案

### 3.1 `@dita/core`：健壮的 Data-URI 提取器

- 文件：`packages/dita-core/src/ingest/markdown-outline.ts`
- 扩展 `SUPPORTED_IMAGE_SUBTYPES` 与 `MIME_EXTENSION`：补充 `bmp`、`x-ms-bmp`、`tiff`、`tif`、`x-png`、`pjpeg`、`avif` 及规范化扩展名映射。
- 使用括号平衡与转义引号感知的扫描器解析 Markdown 图片语法 `![alt](data:image/...)`，正确处理：
  - `alt` 含嵌套 `[...]` 与 `\]`；
  - `<data:image/...>` 尖括号目标；
  - 可选 `title` 含 `\"` / `\'` 转义引号。

### 3.2 `@dita/api` 解析与资产层：MarkItDown 媒体辅助提取与去重

- 新增 `apps/api/src/modules/ingest/parsers/markitdown-media-helper.ts`：
  - **`resolveMarkItDownPython(cliCommand)`**：跨平台定位与 `markitdownCliCommand` 同环境的 Python 解释器：
    - `python`/`python3`/`py` 直接复用；
    - POSIX 扫描 PATH 获取 `markitdown` 路径并读取首行 `#!...` shebang（支持 `#!/usr/bin/env python3`、venv、Docker `/opt/markitdown-venv`、`uv tool`）；
    - Windows 探测同级/父级 `python.exe`、`uv tool` 目录（含 `@dita/desktop` 的 `<toolsDir>/uv/tools/markitdown/Scripts/python.exe`）以及 `.exe` trampoline 内嵌 shebang。
  - **内嵌 Python 增强脚本（`MARKITDOWN_MEDIA_HELPER_SCRIPT`）**：
    - **DOCX 模式**（`markitdownKeepDataUris = true`）：
      1. 内存 Zip 预处理 `word/document.xml` / `footnotes.xml` / `endnotes.xml`：先保留 MarkItDown 的 OMML 公式处理，再提升缺图片 Fallback 的 `<mc:AlternateContent><mc:Choice>`，展平 `<wpg:wgp>` 组合图与 `<wps:wsp><wps:spPr><a:blipFill>` 形状填图为标准 `<w:drawing><wp:inline>`，补齐 `<v:imagedata o:relid>` 的 `r:id`，兼容 `<asvg:svgBlip>`；
      2. 通过 `mammoth.convert_to_html(..., convert_image=...)` 直接将图片写入 `<mediaDir>/docx_img_NNN.<ext>`，使用 `Pillow` 将 BMP/TIFF/X-PNG/PJPEG 及可解码 WMF/EMF 转为 PNG，无法解码的专有矢量格式发出明确告警；
      3. 使用 `_CustomMarkdownify(keep_data_uris=True, keep_inline_images_in=['td','th','h1','h2','h3','h4','h5','h6','a','p','li'])` 转换 HTML → Markdown，清洗 `alt` 中的换行与 `[]`；
      4. 正文媒体核对（Reconciliation）：核对 `document.xml` 引用的 `word/media/*` 与已提取集合，遗漏时自动补提并附告警。
    - **PDF 模式**（`markitdownKeepDataUris = true`）：
      1. 使用 `pdfplumber` 逐页提取 `page.images`（过滤 `< 24pt` 装饰/细线，合并同页重叠/紧邻切片条带，抑制 ≥3 页页眉/页脚区域同哈希重复小图标）；
      2. 排除表格区域后，对 `page.curves` 按 `25pt` 聚类检测独立矢量图区域（`count >= 3` 且宽高 `>= 80×50pt`，如 SVG 经 FOP 渲染的流程图）；
      3. 若整篇 PDF 既无位图也无矢量图，直接复用 MarkItDown 原生 `PdfConverter` 输出以保证零回归；
      4. 若检出 ≥1 张位图或矢量图，使用 `pypdfium2` 单次高分辨率渲染（150 DPI，长边上限 3200px）+ `Pillow` 按 bbox 裁剪保存为 PNG（异常时回退解码原始 `PDFStream`），并按页面 Y 坐标将表格、正文行（跳过已裁剪图框内散落文字，并基于字号中位数推断 `##`/`###` 标题）与 `![](_md_media/pdf_p001_img001.png)` 按阅读顺序交错输出。
- 修改 `apps/api/src/modules/ingest/parsers/markitdown-parser.ts`：
  - 使用独立子目录 `join(input.outputDir, 'markitdown-out')` 隔离引擎输出与 `assetsDir`；
  - 在 `.docx`/`.pdf` 且 `markitdownKeepDataUris = true` 时优先调用辅助脚本，不可用或失败时透明降级到原 CLI 并保留警告。
- 修改 `apps/api/src/modules/ingest/parsers/assets.ts` 与 `docling-parser.ts`：
  - `listFilesRecursive()` 排除 `path.resolve(options.assetsDir)`，根治 2× 自复制 Bug；
  - `copyReferencedImages()` 仅复制 Markdown 实际引用到的图片文件（支持 URL 解码与 `[]`/转义标题）；
  - `stripDataUris()` 若清理了未提取的 `data:image/*`，通过 `materializeMarkdownAssets().warnings` 显式上报；
  - `saveDataUriImages()` 同时填充 `sourcePath = join(assetsDir, fileName)`。

### 3.3 `@dita/api` 服务与 Agent 层

- `apps/api/src/modules/ingest/ingest-service.ts`：
  - 向 `validateAndRepairBatch()` 透传 `assetsDir`；
  - 写入 SQLite `ingest_jobs.assets_json` 时剥离冗余的 `base64` 大字段，图片统一以磁盘 `<stagingDir>/assets/<fileName>` 为单一来源。
- `apps/api/src/modules/ingest/agent/types.ts` & `validator-repair-agent.ts`：
  - `ValidateBatchInput` 新增可选 `assetsDir?: string`；
  - `writeStagingAsset()` 按 `assetsDir/<fileName>` → `asset.base64` → `asset.sourcePath` 顺序拷贝资产。
- `apps/api/src/modules/ingest/agent/writer-agent.ts`：
  - `describeAssetMapping()` 按当前 Topic 的 `slice.markdown` 拆分出“本节源文必含图片”并在 Prompt 中强提醒；
  - 生成后校验若发现本节源文中的 `asset://` 未出现在生成 XML 中，记录 `warnings` 日志以便追踪。

### 3.4 `@dita/web` 前端默认状态与双语提示

- `apps/web/src/ingest/ParserSettingsTab.tsx`：`preferMarkitdownForOffice` 与 `markitdownKeepDataUris` 初始状态改为 `true` 与后端对齐。
- `apps/web/src/i18n/messages/{zh-CN,en}/ingest.ts`：更新 `ingest.parser.markitdownKeepDataUrisHint` 与 `ingest.engine.markitdownPdfWarning` 文案，准确传达 MarkItDown 支持 Word/PDF 内嵌图片提取，扫描版 PDF 的文字 OCR 仍推荐 Docling。

---

## 4. 验证与验收标准

1. `@dita/core` 单测：覆盖括号 `alt`、转义引号 `title`、`<data:...>`、BMP/TIFF/X-PNG/PJPEG 提取。
2. `@dita/api` 单测：
   - 回归验证 `assetsDir` 位于 `outputDir` 内时不发生 2× 重复复制；
   - 验证未识别 `data:image/*` 被清理时产生明确 warning；
   - 真实 MarkItDown Python 集成测试（环境具备时运行）：验证 `.docx` 4 类复杂结构 + BMP/TIFF 提取、含图 `.pdf` 图文交错提取、以及本地真实 PDF 矢量图提取；
   - 验证 `FakeRunner` 降级兼容与 `writeStagingAsset()` 无 `base64` 场景。
3. 全仓门禁：`pnpm -r build && pnpm -r typecheck && pnpm -r test` 以及 `pnpm --filter @dita/desktop build` 全部通过。
