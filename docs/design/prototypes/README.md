# 翻译中心「校样台」高保真稿

> **状态**：已实现（Phase 16 Stage 5，见 [docs/plans/phase16-translation-proof-desk.md](../../plans/phase16-translation-proof-desk.md)）
>
> **产物**：[translation-center-proof-desk.html](./translation-center-proof-desk.html)
>
> **上游**：[phase16-translation-center-ux.md](../../plans/phase16-translation-center-ux.md)、[apps/web/DESIGN.md](../../../apps/web/DESIGN.md)

## 怎么打开

```bash
open docs/design/prototypes/translation-center-proof-desk.html
```

单文件、零依赖、可直接在浏览器里交互（页签、分组、行菜单状态为静态示意）。
右上角没有工具条；画板按 1440 / 1024 / 900 的真实像素尺寸排列。

截图或嵌入时可用 `?shot=A`（`A`–`G`）只渲染单个画板：

```text
translation-center-proof-desk.html?shot=A
```

## 画板

| 画板 | 内容 | 尺寸 |
| :-- | :--- | :--- |
| A | 有活干：8 篇待审校、3 篇待签入，已同步折叠；选择托盘与行菜单展开 | 1440 × 900 |
| B | 全部同步：无绿色横幅，页眉淡绿字，单语言对家族栏收成 48px | 1440 × 900 |
| C | 1024 宽：四列自适应，操作列始终可见 | 1024 × 900 |
| D | 900 及以下：家族栏变目标语言选择条，表格改双行卡片 | 900 × 820 |
| E | 阶段说明：5 个阶段的图例收进 `?` 弹层 | 460 × 430 |
| F | 草稿归属他人：行动带只留琥珀说明，行内只有「预览」 | 1440 × 520 |
| G | 运行中：行动带本身就是进度条 | 1440 × 520 |

## 已确认的方向

1. **校样台**：语言对做页面标题，生命周期做分组，颜色只留给例外。
2. **全同步主行动**改为「检查源手册更新」；「打开编辑器」降为页眉白底描边次要按钮。
3. **单语言对**时家族栏自动收成 48px 竖条，点击展开。

## 关键结构

```text
页头 48px
├─ 语言家族 240px（单语言对时 48px）   └─ 一张纸
   ├─ 语言对页眉（17px 等宽，目标语言下 2px 制图蓝）
   ├─ 6px 五段比例轨 + ?
   ├─ 行动带（下一步 / 进度 / 外来草稿 / 原地确认）
   ├─ 工具栏（文档 / 图片 / 配置 + 审校人 + 搜索）
   ├─ 分组台账（待处理 → 翻译中 → 待审校 → 待签入 → 已同步）
   └─ colophon（上次检查 / 文件构成）
```

## 落地映射

| 画板元素 | 主要落点 |
| :-- | :--- |
| 页头、语言对页眉 | `apps/web/src/translation/TranslationCenterPage.tsx` |
| 家族栏 48px / 200px | `TranslationLineageSidebar.tsx` |
| 行动带（替代场景横幅） | `TranslationScenarioBanner.tsx` → 改为单行 band |
| 6px 比例轨 + `?` | `TranslationPipelineBar.tsx`（删图例行） |
| 分组台账、四列、行菜单、选择托盘 | `TranslationFilesTab.tsx` |
| 副本 | `apps/web/src/i18n/messages/{zh-CN,en}/translation.ts` |

**保留不动**：`?link=&tab=` URL 契约、检出锁与 Phase 13 草稿叠加、双语审校跳转、任务 SSE、术语库归属、批量能力、i18n 对等、静态演示模式。

## 落地状态（已实现）

- **画板 A/B/C/D 已按真实数据核对**（本机真实数据，1440 / 1024 / 900 三档截图）：首行数据 ≤280px、1024 无横向滚动、<900 为双行卡片 + 目标语言选择条。
- **主要落点**：`TranslationCenterPage.tsx`（masthead / sheet）、`TranslationLineageSidebar.tsx`（48px 竖条、200px、选择条）、`TranslationScenarioBanner.tsx`（42px 行动带）、`TranslationPipelineBar.tsx`（比例轨 + `?` 弹层）、`TranslationFilesTab.tsx`（分组台账、行菜单、选择托盘、colophon）。
- **纯函数**：`translation-workflow.ts` 新增 `groupFilesByStage` / `defaultCollapsedStages` / `getRowMenuActions`，单测见 `apps/web/test/translation-proof-ledger.test.ts`。
- **已记录偏差**（行内下拉审校人、masthead 添加语言入口、`全部` 复位按钮、扫描入口在 colophon、工具栏新增「全选」）见落地文档末节。

## 未覆盖

队列、术语库、设置三个页签只继承了同一张纸与页眉的规则，未单独出画板；实现时按同一套分组 / 纸张 / 墨黑保存按钮展开即可。
