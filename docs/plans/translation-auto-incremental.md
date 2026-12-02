# 翻译中心待处理文档自动触发 AI 增量翻译 — 设计与实现方案

> **状态**：✅ 已实现（`@dita/core`、`@dita/api`、`@dita/web` 及 E2E 用例适配均已落地并全量测试通过）。
>
> **背景**：Phase 16–20 已建成跨手册语言家族、三方增量翻译引擎、双 AI 独立审校与 DITA-OT 严格校验闭环；但当源手册签入更新或新建目标语言对后，文档停留在 `untranslated` / `outdated`，仍需用户进入翻译中心手工触发入队。本方案补齐「发现待处理文档即自动触发 AI 增量翻译」的全链路能力，同时守住人工审校边界、防死循环与 Token 成本护栏。

---

## 1. 核心产品决策

| 维度 | 已确认方案 | 说明 |
| :--- | :--- | :--- |
| **触发时机** | **全链路自动（后端事件驱动 + 前端打开兜底）** | 源手册签入（Check-in / Git Commit / 批量签入）、源手册基线变更（Merge / Revert / External Commit / Restore）、新建目标语言对、手动扫描、设置页重新开启开关时由后端自动入队；用户打开/切换翻译中心发现仍有未入队的待处理文档或超前源提交时，由前端调用幂等端点兜底触发 |
| **开关与默认策略** | **按语言对可配置，默认开启（opt-out）** | 持久化在 `translation_links.options_json.autoTranslateEnabled`（缺省即 `true`）；在「设置」Tab 可随时开关，在「添加目标语言」弹窗创建时可一键预设 |
| **覆盖范围** | **`untranslated` + `outdated` 文档（`topic` / `map` / `keydef_map`）** | 遵守 `doNotTranslatePaths` 规则；图片资产（`asset`）、`ditaval`、仅元数据变更（`outdated_metadata_only`）、重命名（`source_renamed`）与源文件删除（`source_deleted`）保持人工处理 |
| **流水线终点** | **严格停在「待审校」（`ready_for_review` / `in_review`）** | 沿用 `mode: 'incremental'` 流水线（AI 增量翻译 → 确定性 QA 修复 → 独立 AI 审校 → DITA-OT 严格校验），绝不自动跳过人工审校或写入共享基线 |

---

## 2. 架构与触发流程

```mermaid
flowchart TD
    T1["源手册 Check-in / Batch Check-in"] --> S1["onTargetCheckinCommitted → scanLink"]
    T2["源手册 Merge / Revert / External Commit / Restore"] --> S2["onSourceBaselineChanged → scanLink"]
    T3["新建目标语言对 (POST /links)"] --> S3["createLink → scanLink"]
    T4["手动扫描 (POST /links/:id/scan)"] --> S4["scanLink"]
    T5["设置页开启自动翻译 (PATCH /links/:id)"] --> GATE
    T6["打开/切换翻译中心 (POST /links/:id/auto-translate)"] --> S6{"源分支有未扫描提交?"}
    S6 -- 是 --> S4
    S6 -- 否 --> GATE

    S1 --> GATE
    S2 --> GATE
    S3 --> GATE
    S4 --> GATE

    GATE["TranslationQueueService.maybeAutoTranslateLink(linkId)"]
    GATE --> G1{"autoTranslateEnabled !== false?"}
    G1 -- 否 --> SKIP1["跳过: disabled"]
    G1 -- 是 --> G2{"AI API Key 已配置?"}
    G2 -- 否 --> SKIP2["跳过: ai_unconfigured"]
    G2 -- 是 --> G3{"当前链路无 queued/running 任务\n且无并发触发进行中?"}
    G3 -- 否 --> SKIP3["跳过: already_running"]
    G3 -- 是 --> G4["筛选待处理文档\n(topic/map/keydef_map × untranslated/outdated)\n过滤 doNotTranslatePaths\n过滤同 blob 已 cancelled/failed 文件"]
    G4 --> G5{"待处理列表非空?"}
    G5 -- 否 --> SKIP4["跳过: no_pending_docs / suppressed"]
    G5 -- 是 --> ENQ["enqueueJob(mode='incremental', trigger='auto')"]
    ENQ --> PIPE["AI 增量翻译 → QA 修复 → AI 审校 → DITA-OT 严格校验"]
    PIPE --> REVIEW["停在「待审校」(ready_for_review / in_review)"]
```

---

## 3. 工程护栏与防死循环机制

1. **AI 未配置优雅跳过**：校验 `aiSettings.resolveConfig().apiKey`；未配置时直接返回 `{ triggered: false, reason: 'ai_unconfigured' }`，绝不创建注定失败的队列任务。
2. **取消 / 失败防死循环（Blob 级抑制）**：
   - 针对每个候选文件查询该 `(linkId, sourcePath)` 最新一条 `translation_items` 记录；
   - 若最新记录状态为 `cancelled` 或 `failed`：
     - 与当前 `sourceHead` 相同提交时，0 次 Git 调用直接抑制；
     - 若后续有新提交但该文件 Git `blobHash` 未变（无关提交改了其他文件），继续抑制；
     - 仅当该文件 `blobHash` 真正发生变化或用户手动点击「AI 增量翻译 / 重试失败项」时才会重新入队。
3. **单链路并发互斥**：`TranslationQueueService` 按 `linkId` 维护进程内 `autoTriggerInFlight` 互斥表，并检查 SQLite 中是否存在 `queued` / `running` 任务，杜绝「后台签入 + 多标签页打开翻译中心」并发竞态导致重复建单。
4. **多级血缘链安全边界（`zh-CN → en-US → ar-SA`）**：`zh-CN` 签入仅触发直接下游 `en-US` 自动翻译并停在待审校，绝不级联触发 `ar-SA`；待人工审校并签入 `en-US` 后，才重扫并自动触发 `ar-SA`。
5. **零数据库 Schema 迁移**：复用 `translation_links.options_json`（`autoTranslateEnabled`）与 `translation_jobs.options_json`（`trigger`, `triggerSource`），100% 向后兼容既有 SQLite 库。

---

## 4. 模块与代码改动清单

### 4.1 `@dita/core`
- `packages/dita-core/src/translation/path-rules.ts`：新增同构纯函数 `matchesDoNotTranslateRule` 与 `matchesAnyDoNotTranslateRule`（支持 POSIX 路径规范化、`dir/` 与 `dir/*` 目录匹配、`**` 跨段通配、`*` 单段通配与精确匹配），由 `packages/dita-core/src/translation/index.ts` 重新导出，供前后端共用。
- `packages/dita-core/test/translation-path-rules.test.ts`：27 项路径规则单元测试。

### 4.2 `@dita/api`
- `apps/api/src/modules/translation/types.ts`：新增 `TranslationJobTrigger`、`TranslationAutoTriggerSource`、`TranslationAutoTriggerSkipReason`、`TranslationAutoTriggerResult`、`AutoTranslateTriggerFn`，扩展 `TranslationJobView`（`trigger`、`triggerSource`）与 `TranslationScanResult`（`autoTrigger`）。
- `apps/api/src/modules/translation/auto-trigger.ts`：纯决策内核 `selectAutoTranslatableCandidates()` 与 `filterSuppressedPaths()`。
- `apps/api/src/modules/translation/queue-service.ts`：新增 `maybeAutoTranslateLink()`，集成并发互斥、开关与 API Key 校验、过期自动重扫与 `trigger: 'auto'` 持久化。
- `apps/api/src/modules/translation/link-service.ts`：`createLink()` 与 `updateLink()`（`autoTranslateEnabled: false → true`）延迟绑定调用自动触发。
- `apps/api/src/modules/translation/review-apply-service.ts`：`onTargetCheckinCommitted()` 出向链路重扫后自动触发；新增 `onSourceBaselineChanged()` 响应非签入基线前进。
- `apps/api/src/modules/translation/routes.ts`、`apps/api/src/modules/git/routes.ts`、`apps/api/src/index.ts`：
  - `POST /api/translation/links/:linkId/scan` 附带自动触发并刷新返回状态；
  - 新增幂等端点 `POST /api/translation/links/:linkId/auto-translate`（`viewer` 返回 403，`scanIfStale: true`）；
  - 在 `external-commit`、`restore`、`revert`、`merge` 路由接入 `onSourceBaselineMutated` 回调。
- `apps/api/test/translation-auto-trigger.test.ts`：8 项端到端集成测试，覆盖全链路触发、防循环、多级血缘、权限与并发互斥。

### 4.3 `@dita/web` & E2E
- `apps/web/src/services/translation-api.ts` & `apps/web/src/store/translation-store.ts`：镜像新契约，新增静默降级 `triggerAutoTranslate(linkId)`，`scanLink()` 与 `triggerAutoTranslate()` 在触发成功时自动接管任务快照并订阅 SSE。
- `apps/web/src/translation/TranslationFilesTab.tsx`：新增前端兜底自动触发 `useEffect`（按 `(linkId, sourceChangesAhead, pendingPaths)` 去重，遵守 `doNotTranslatePaths` 与 `viewer` 只读守卫），并展示自动入队提示。
- `apps/web/src/translation/TranslationSettingsTab.tsx` & `apps/web/src/translation/AddTargetLanguageDialog.tsx`：新增默认开启的「待处理文档自动触发 AI 增量翻译」开关。
- `apps/web/src/translation/TranslationQueueTab.tsx`：为自动触发任务展示「自动 / Auto」微标签（`data-testid="translation-job-auto-badge"`）。
- `apps/web/src/i18n/messages/{zh-CN,en}/translation.ts`：新增 7 组对称中英双语文案。
- `e2e/tests/web/11-translation-ai-and-bilingual-review.spec.ts`：在专门测试「手工点击单行 AI 翻译按钮」的用例中显式取消勾选新建弹窗的自动翻译选项，避免与手工路径断言冲突。
