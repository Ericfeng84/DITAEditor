# Phase 16 补充方案：文件级审阅人指派（批量指派 / 筛选 / 草稿状态提示）

> 状态：✅ 已实现（落地清单见第 11 章）
> 影响包：`@dita/api`、`@dita/web`
> 不涉及：DITA XML / map / Git 元数据、Phase 13 草稿与锁流程、发布（HTML5/PDF）逻辑

---

## 1. 背景与现状

翻译中心（`/manuals/:id/translation`）目前的“审阅人”只存在于**队列页的条目行**上，文件列表与双语审阅页都没有审阅人信息，用户无法在“文档内容”表格里看清“这篇谁审”，也无法批量指派。

### 1.1 现状盘点（代码事实）

| 能力 | 现状 | 位置 |
| --- | --- | --- |
| 单条指派审阅人 | 已有，写 `translation_items.reviewer_id` | `apps/api/src/modules/translation/queue-service.ts`（`assignReviewer`） |
| 队列页每行下拉选人 | 已有 | `apps/web/src/translation/TranslationQueueTab.tsx` |
| 建任务时预指派 | 支持 job 级 `reviewerId`，写入每个 item | `queue-service.ts` `enqueueJob` |
| 权限校验 | 写入者才可指派；目标为 `viewer` → 403；用户不存在 → 404 | `queue-service.ts` `assignReviewer` |
| 打开审阅自动认领 | `reviewerId` 为空时记当前用户 | `review-apply-service.ts` `getReviewPayload` |
| 保存审阅编辑自动认领 | 同上 | `review-apply-service.ts` `saveReviewEdits` |
| 应用草稿自动认领 | 同上 | `review-apply-service.ts` `applyToDraft` |
| 文件列表显示审阅人 | **无** | `translation_file_states` 表没有审阅人字段（`db/schema.ts`） |
| 批量指派 / 按审阅人筛选 | **无** | — |

### 1.2 草稿与状态保存现状

| 数据 | 落库时机 | 结论 |
| --- | --- | --- |
| 审阅人指派 | 下拉变更即 PATCH | 即时持久化 |
| 审阅页编辑（段落 / 整文件 XML） | 保存按钮、`Cmd/Ctrl+S`、应用草稿前、签入前、切换文件弹窗 | 显式保存，**无自动保存** |
| 未保存可见性 | 页头 `dirty` 药丸（`ReviewHeader.tsx`） | 已有，但**刷新/关标签页无拦截** |
| 翻译草稿（Draft Overlay） | `applyDraft` → `working_drafts` + `file_locks`；`approved_draft` / `draft_ready` | 强一致，刷新不丢 |

**本次决策**：保持显式保存，不引入自动保存/定时器；只补“未保存”的拦截提示。

---

## 2. 核心设计决策（已确认）

1. **审阅人升级为“文件级”**：`translation_file_states` 新增 `reviewer_id`，文件列表与审阅页都以它为准；`translation_items.reviewer_id` 保留为“本条审阅任务的实际执行人”。
2. **允许预指派**：`已同步` / `未翻译` 的文件也可以先指定审阅人，下次 `enqueueJob` 自动继承，避免“只有活跃 item 才能指派”导致列长期为空。
3. **软指派语义**：指派**只写元数据**，不改变 `translation_file_states.status`，不触发任何流程流转（与 `plans/phase16-translation.md` 中“审校人软指派”一致）。
4. **三处一致**：文件页、队列页、审阅页读写同一份数据；单条指派与批量指派都双向回写文件行与活跃 item。
5. **文件表列宽收窄**：状态列 `w-44 → w-40`，新增审阅人列 `w-32`，总宽仍不横向滚动。
6. **不碰文件内容**：审阅人只存 SQLite，绝不写入 XML 属性、DITA 元素或 Git 提交信息。

---

## 3. 数据层

### 3.1 `apps/api/src/db/schema.ts`

```ts
export const translationFileStates = sqliteTable('translation_file_states', {
  // ...existing
  /** 文件级审阅人（软指派）。item 级 reviewer_id 记录实际执行人。 */
  reviewerId: text('reviewer_id'),
});
```

### 3.2 `apps/api/src/db/client.ts`

1. `DDL` 中 `CREATE TABLE IF NOT EXISTS translation_file_states` 增加 `reviewer_id TEXT`。
2. 新增迁移函数（沿用现有 `PRAGMA table_info` + `ALTER TABLE` 幂等风格）：

```ts
function migrateTranslationFileStates(sqlite: Database.Database): void {
  const columns = new Set(
    (sqlite.prepare('PRAGMA table_info(translation_file_states)').all() as Array<{ name: string }>)
      .map((column) => column.name),
  );
  if (!columns.has('reviewer_id')) {
    sqlite.exec('ALTER TABLE translation_file_states ADD COLUMN reviewer_id TEXT');
  }
}
```

3. 在 `openDatabase()` 中于 `migrateTranslationItems(sqlite)` 之后注册调用。

### 3.3 `apps/api/src/modules/translation/types.ts`

```ts
/** 文件级审阅人引用（软指派，已解析显示名）。 */
export interface TranslationFileReviewer {
  userId: string;
  userName: string;
}

export interface TranslationFileStateView {
  // ...existing
  reviewer: TranslationFileReviewer | null;
}
```

`TranslationActiveItem` 保持现状（已含 `reviewerId`）。

---

## 4. API 变更

### 4.1 视图组装（`sync-service.ts`）

- `toFileStateView(row, activeItem, draftOwner, reviewer)` 增加 `reviewer` 输出。
- 复用 `loadDraftOwners()` 的 `users` 表映射方式，新增 `loadReviewerNames(row.reviewerId)`：

```ts
const names = new Map(
  db.select({ id: users.id, displayName: users.displayName }).from(users).all()
    .map((row) => [row.id, row.displayName] as const),
);
const reviewer = row.reviewerId
  ? { userId: row.reviewerId, userName: names.get(row.reviewerId) ?? row.reviewerId }
  : null;
```

- `listFileStates()` 的单行组装处传入 `row.reviewerId` 解析结果；`countLinkFiles()` 不受影响。

### 4.2 批量指派（新增）

```text
PATCH /api/translation/links/:linkId/reviewer
body: { paths: string[]; reviewerId: string | null }
resp: { assigned: string[]; skipped: string[]; reviewerId: string | null }
```

实现要点（建议 `QueueService.assignReviewerBulk`）：

1. `requireWriter(user)`；`reviewerId` 非空时 `identity.get()` 校验存在性，`role === 'viewer'` → 403 `translation.viewerForbidden`。
2. 事务内：
   - `translation_file_states`：`where linkId = ? and sourcePath in paths` → `{ reviewer_id, updated_at }`；
   - `translation_items`：同一 link 下这些 `source_path` 的**活跃** item（`queued / ai_translating / ai_reviewing / validating / ready_for_review / in_review / approved_draft`）→ `{ reviewer_id, updated_at }`。
3. 事务后对发生变化的 item 逐个 `emitItem()`，队列页与 SSE 立刻刷新。
4. 路径不在本 link 的进 `skipped`（不报错，批量选择跨 scope 时更稳）。
5. 路由 schema（zod）：`paths: z.array(z.string().min(1)).min(1).max(500)`，`reviewerId: z.string().min(1).nullable()`。

### 4.3 单条指派改造（`queue-service.assignReviewer`）

在现有 `translation_items.reviewer_id` 更新后，追加文件行回写：

```ts
this.db
  .update(translationFileStates)
  .set({ reviewerId, updatedAt: Date.now() })
  .where(
    and(
      eq(translationFileStates.linkId, item.linkId),
      eq(translationFileStates.sourcePath, item.sourcePath),
    ),
  )
  .run();
```

保持 404/403 语义与 `emitItem` 行为不变。

### 4.4 自动认领回写（`review-apply-service.ts`）

三处 `reviewerId: item.reviewerId ?? user.id`（打开审阅、保存编辑、应用草稿）在同一写入中同步文件行：

- `getReviewPayload()`：`ready_for_review` → `in_review` 时一并写文件行 `reviewer_id`；
- `saveReviewEdits()`：已更新文件行 `status = in_review`，追加 `reviewerId` 字段；
- `applyToDraft()`：已更新文件行 `status = draft_ready`，追加 `reviewerId` 字段。

### 4.5 入队继承（`queue-service.enqueueJob`）

```ts
reviewerId: input.reviewerId ?? existingStates.get(sourcePath)?.reviewerId ?? null,
```

目的：预指派过的文件重翻时保持审阅人；`input.reviewerId`（任务级）仍优先。

---

## 5. Web 层

### 5.1 API 客户端（`apps/web/src/services/translation-api.ts`）

- `TranslationFileStateView` 增加 `reviewer: { userId: string; userName: string } | null`。
- 新增 `assignTranslationLinkReviewer(linkId, { paths, reviewerId })`，`jsonBody('PATCH', ...)`。

### 5.2 Store（`apps/web/src/store/translation-store.ts`）

1. 新 action：`assignFileReviewer(linkId, paths, reviewerId) => Promise<boolean>`
   - 失败写 `actionError` 并返回 `false`（沿用现有错误策略）；
   - 成功后 `await get().loadFiles(linkId)` + `void get().loadLink(linkId)`。
2. 修既有缺口：`assignReviewer(itemId, reviewerId)` 目前只 patch `jobSnapshot`，不 patch `state.review`，导致审阅页头部指派后不刷新。补：

```ts
review:
  state.review && state.review.item.id === item.id
    ? { ...state.review, item: { ...state.review.item, reviewerId: item.reviewerId } }
    : state.review,
```

3. 批量指派影响活跃 item 时，队列页由 SSE 的 `item.updated` 自然刷新，无需额外拉取。

### 5.3 文件列表页（`TranslationFilesTab.tsx`）

**Props**：新增 `identity: IdentityResponse | null`，由 `TranslationCenterPage.tsx` 传入（该页已有 `useGitStore((state) => state.identity)`，队列页就是同样传法）。

**表结构**（`table-fixed` 不横向滚动）：

```tsx
<colgroup>
  <col className="w-7" />   {/* 选择 */}
  <col />                   {/* 源文件 / 目标文件 */}
  <col className="w-24" />  {/* 类型 */}
  <col className="w-40" />  {/* 状态（由 w-44 收窄） */}
  <col className="w-32" />  {/* 审阅人（新增） */}
  <col className="w-60" />  {/* 操作（由 w-64 收窄） */}
</colgroup>
```

`visibleFiles.length === 0` 的 `colSpan` 由 `5` 改为 `6`。

**表头**：新增 `t('translation.files.colReviewer')`。

**单元格**：

- `canEdit && currentUser?.role !== 'viewer'`：

  ```tsx
  <select
    data-testid={`translation-row-reviewer-${file.id}`}
    aria-label={t('translation.files.assignReviewerAria', { path: file.sourcePath })}
    value={file.reviewer?.userId ?? ''}
    onChange={(event) =>
      void assignFileReviewer(link.id, [file.sourcePath], event.target.value || null)
    }
    className="h-6 w-full rounded border border-slate-200 bg-white px-1 text-[10.5px] text-slate-700 ..."
  >
    <option value="">{t('translation.queue.unassigned')}</option>
    {(identity?.users ?? []).map((user) => (
      <option key={user.id} value={user.id}>{user.displayName}</option>
    ))}
  </select>
  ```

- 只读角色：纯文本 + `title`，空值显示未指派灰字。
- 视觉降噪：与状态列同层级，不加重边框；`已同步` 行同样可指派（预指派）。

**工具栏筛选**：在搜索框左侧增加审阅人下拉：

- 选项：`全部` / `未指派` / `我` / `identity.users`；
- 客户端过滤，接进现有 `visibleFiles` 的计算链；
- 抽出纯函数便于单测（`translation-workflow.ts`）：

```ts
export type ReviewerFilter = 'all' | 'unassigned' | 'mine' | { userId: string };

export function filterByReviewer(
  files: readonly TranslationFileStateView[],
  filter: ReviewerFilter,
  currentUserId: string | null,
): TranslationFileStateView[];
```

**批量栏**（`selectedFiles.length > 0` 时）：

- 新增一组：`<select>`（`未指派 + users`）+ `指派` 按钮；
- 调 `assignFileReviewer(link.id, selectedFiles.map((file) => file.sourcePath), reviewerId)`；
- 成功后 `finish(t('translation.batch.assignReviewerDone', { count }))` 并清空选择；
- `data-testid="translation-batch-assign-reviewer"`。

### 5.4 双语审阅页（`ReviewHeader.tsx` + `BilingualReviewPage.tsx`）

**Header props 新增**：

```ts
reviewerId: string | null;
reviewerOptions: IdentityUser[];
canAssignReviewer: boolean;
onAssignReviewer: (reviewerId: string | null) => void;
```

**位置**：状态药丸（`review-item-status`）右侧、`dirty` 药丸之前；形态为紧凑 `<select>`（与队列页同尺寸），只读角色显示文本。`data-testid="review-assign-reviewer"`。

**Page 接线**：

- 传 `review.item.reviewerId`、`identity?.users ?? []`、`currentUser?.role !== 'viewer'`；
- 回调 `void assignReviewer(review.item.id, next)`（store 已修好 `state.review` patch）。

**未保存提示**：

- 保留现有 `dirty` 药丸；
- 新增 `beforeunload` 守卫：

```ts
useEffect(() => {
  if (!isDirty) return;
  const handler = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', handler);
  return () => window.removeEventListener('beforeunload', handler);
}, [isDirty]);
```

- 站内切换文件继续用现有 `switchPrompt`（保存并切换 / 放弃 / 取消），不重复实现。

---

## 6. 国际化

`apps/web/src/i18n/messages/{zh-CN,en}/translation.ts` 双语同步（`apps/web/test/i18n-parity.test.ts` 会校验键对齐）：

| Key | zh-CN | en |
| --- | --- | --- |
| `translation.files.colReviewer` | 审阅人 | Reviewer |
| `translation.files.assignReviewerAria` | 为 {path} 指派审阅人 | Assign reviewer for {path} |
| `translation.files.reviewerAll` | 全部审阅人 | All reviewers |
| `translation.files.reviewerMine` | 指派给我 | Assigned to me |
| `translation.batch.assignReviewer` | 指派给… | Assign to… |
| `translation.batch.assignReviewerApply` | 指派 | Assign |
| `translation.batch.assignReviewerDone` | 已为 {count} 个文件指派审阅人。 | Reviewer assigned to {count} file(s). |
| `translation.review.assignReviewerAria` | 当前文件审阅人 | Reviewer for this file |
| `translation.review.unsavedGuard` | 有未保存的审阅修改，离开将丢失。 | Unsaved review edits will be lost. |

复用既有：`translation.queue.unassigned`（未指派 / Unassigned）。

---

## 7. 测试计划

### API

`apps/api/test/translation-review-overlay.test.ts`（或新增 `translation-reviewer-assign.test.ts`）：

1. 批量指派到 `已同步` 文件 → 文件行 `reviewer_id` 写入，`GET /files` 返回 `reviewer.userName`。
2. 批量指派时存在活跃 item → item `reviewer_id` 同步，SSE 收到 `item.updated`。
3. `viewer` 角色 → 403；未知 `reviewerId` → 404；空 `paths` → 400。
4. `assignReviewer`（单条）→ 文件行同步（三处一致）。
5. `enqueueJob` 继承：文件行预指派 A，任务不传 `reviewerId` → 新 item `reviewerId = A`；任务传 B → B 优先。
6. 打开审阅自动认领 → 文件行与 item 同时更新。

### Web

- `apps/web/test/translation-workflow.test.ts`：`filterByReviewer()` 四种过滤（all / unassigned / mine / 指定用户）。
- `apps/web/test/phase16-translation-ui.test.tsx`：审阅人列渲染、只读角色无下拉、批量指派调用参数、筛选后行数。
- `apps/web/test/bilingual-review-redesign.test.tsx`：审阅页改指派后 `review.item.reviewerId` 更新；`isDirty` 时注册 `beforeunload`（监听 spy）。

### 回归

```bash
pnpm -r build && pnpm -r typecheck && pnpm -r test
```

---

## 8. 实施顺序

1. DB：`schema.ts` + `client.ts`（DDL / 迁移 / 注册）。
2. 类型与视图：`types.ts`、`sync-service.toFileStateView()`、审阅人名字解析。
3. API：批量路由 + `assignReviewer` 回写 + `review-apply-service` 三处回写 + `enqueueJob` 继承。
4. Web 客户端与 store：类型、`assignTranslationLinkReviewer`、`assignFileReviewer`、`assignReviewer` 修 `review` patch。
5. 文件页：`identity` 透传、列宽、审阅人列、筛选、批量指派。
6. 审阅页：`ReviewHeader` 选择器、`beforeunload`。
7. i18n、测试、全量回归；必要时 `graphify update .` 更新知识图谱。

---

## 9. 验收标准

1. `已同步` 文件也能在文件列表直接指派审阅人，刷新页面后仍在。
2. 队列页 / 文件页 / 审阅页三处显示的审阅人始终一致。
3. 批量选中混合状态文件（含已同步、含结构变动）指派时，不存在的路径进 `skipped`，UI 给出准确数量。
4. 预指派后重新发起翻译，新 item 继承审阅人；任务级 `reviewerId` 可覆盖。
5. `viewer` 角色看不到下拉、无法指派（后端 403 兜底）。
6. 审阅页有未保存编辑时刷新会触发浏览器确认；显式保存行为不变。
7. 文件表 6 列在 1152px 宽度下无横向滚动，文件名仍 `truncate`。
8. `pnpm -r build && pnpm -r typecheck && pnpm -r test` 全绿。

---

## 10. 风险与边界

| 风险 | 处理 |
| --- | --- |
| 旧库缺列 | 幂等 `ALTER TABLE` 迁移；`CREATE TABLE` 同步加列，两路径都覆盖 |
| 删除/未知用户 | 显示名回退 `userId`，不阻断列表 |
| 批量跨 scope 误指派 | 只更新本 link 已存在的文件行，其余进 `skipped` 并在 UI 提示数量 |
| 指派与状态混淆 | 指派不改状态；`in_review` 仍只由打开审阅/保存编辑产生 |
| 三处数据漂移 | 单条、批量、自动认领全部同时写 item 与文件行；`enqueueJob` 继承文件行 |
| 响应式挤压 | 状态列 `w-44→w-40`、操作列 `w-64→w-60`，固定列宽 + `truncate`，不产生横向滚动 |
| 未保存丢失 | 仅补 `beforeunload` 提示，不引入自动保存（避免与 QA/状态流转并发冲突） |

**明确不改**：

- 不写 DITA XML / map / Git 元数据；
- 不改 Phase 13 草稿、锁、`workDir` 边界；
- 不改 `viewer` 权限模型（不能编辑 → 不能指派）；
- 不改发布（HTML5 主题 / PDF 主题）与 DITA-OT 链路。

---

## 11. 实现记录

### 11.1 后端（`@dita/api`）

| 文件 | 落地内容 |
| --- | --- |
| `db/schema.ts` | `translationFileStates.reviewerId`（`reviewer_id TEXT`）。 |
| `db/client.ts` | `DDL` 增加 `reviewer_id TEXT`；新增幂等 `migrateTranslationFileStates()`（`PRAGMA table_info` + `ALTER TABLE`），在 `migrateTranslationLinks()` 之后注册。 |
| `modules/translation/types.ts` | `TranslationFileReviewer`、`TranslationFileStateView.reviewer`、`AssignTranslationReviewerResult`。 |
| `modules/translation/sync-service.ts` | `toFileStateView(..., reviewer)`；`loadUserNames()` 批量解析显示名（缺人回退 id）；`scanLink()` 用 `previous?.reviewerId` 让重扫/重命名不丢软指派。 |
| `modules/translation/queue-service.ts` | `assignReviewer()` 与新增 `assignReviewerBulk()` 在事务内同时写 item + 文件行（只动 `reviewer_id`/`updated_at`）；`assertAssignableReviewer()` 统一 404/403；`enqueueJob()` 继承 `input.reviewerId ?? 文件行 reviewerId ?? null`，且任务级显式指派同步回写文件行，`options_json.reviewerId` 仍只存任务级值。 |
| `modules/translation/review-apply-service.ts` | 打开审阅（`ready_for_review → in_review`）、保存审阅编辑（`in_review`）、应用草稿（`draft_ready`）三处自动认领都回写文件行。 |
| `modules/translation/routes.ts` | `PATCH /api/translation/links/:linkId/reviewer`（`paths` 1–500 条、`reviewerId` 可空）。 |
| `test/translation-reviewer-assign.test.ts` | 新建，7 个用例覆盖方案第 7.1 节全部场景。 |

### 11.2 前端（`@dita/web`）

| 文件 | 落地内容 |
| --- | --- |
| `services/translation-api.ts` | `TranslationFileReviewer`、`TranslationFileStateView.reviewer`、`assignTranslationLinkReviewer()`。 |
| `store/translation-store.ts` | 新增 `assignFileReviewer()`（失败写 `actionError`，成功回读 `loadFiles` + `loadLink`）；修 `assignReviewer()` 未同步 `state.review` 的缺口。 |
| `translation/translation-workflow.ts` | 纯函数 `filterByReviewer()` + `ReviewerFilter`（`mine` 未登录时匹配空集）。 |
| `translation/TranslationFilesTab.tsx` | 新增 `identity` prop；`colgroup` 收为 `w-7 / auto / w-24 / w-40 / w-32 / w-60`（`colSpan` 5→6）；审阅人列（writer 下拉、viewer 纯文本，含 `已同步` 行预指派）；工具栏审阅人筛选；批量「指派」按钮 `translation-batch-assign-reviewer`。 |
| `translation/TranslationCenterPage.tsx` | 透传 `identity`。 |
| `translation/review/ReviewHeader.tsx` | 审阅人选择器 `review-assign-reviewer`（状态药丸右侧、dirty 药丸之前）；dirty 药丸 `title` 改用 `unsavedGuard`。 |
| `translation/BilingualReviewPage.tsx` | 接线审阅人指派；新增 `beforeunload` 守卫（仅 dirty 时注册）。 |
| i18n（`zh-CN` / `en`） | 方案第 6 章 9 个键全部补齐且均有引用点，复用 `translation.queue.unassigned`。 |

### 11.3 测试与回归

- `apps/web/test/translation-workflow.test.ts`：`filterByReviewer()` 4 例。
- `apps/web/test/phase16-translation-ui.test.tsx`：审阅人列 / viewer 只读 / 批量指派 / 筛选 4 例。
- `apps/web/test/bilingual-review-redesign.test.tsx`：指派回写与 `beforeunload` 守卫 3 例。
- 全量回归：`pnpm -r build` ✅、`pnpm -r typecheck` ✅、`pnpm -r test` ✅（`@dita/api` 并发用例在满载下偶发抖动，单跑与复跑均通过）。

