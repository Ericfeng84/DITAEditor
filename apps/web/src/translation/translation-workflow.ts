/**
 * Phase 16 — pure workflow projection for the translation center.
 *
 * The translation center used to be a state table: eleven status filters and every action on every
 * row, so a user had to *know* the pipeline to find the next step. This module turns the same file
 * matrix into a small workflow model that the Files tab renders directly:
 *
 * - `classifyWorkspaceScope` splits tracked files into the three things a translator actually
 *   thinks about: document content, binary assets, and configuration/structure changes.
 * - `stageOfFile` folds the nine sync statuses into the five pipeline stages, so the pipeline bar
 *   and the batch toolbar speak one language.
 * - `deriveRecommendedScenario` answers "what should I do next?" deterministically.
 * - `getRowCapabilities` / `getBatchCapabilities` are the only place that decides which action is
 *   *legal* for a file, which is what keeps AI translation away from assets, DITAVAL files and
 *   deleted sources.
 *
 * Everything here is a pure function of the file states: no store, no fetch, no React. That keeps
 * the legality matrix unit-testable (see `apps/web/test/translation-workflow.test.ts`) instead of
 * leaving it buried in JSX branches.
 */
import type {
  TranslationFileKind,
  TranslationFileStateView,
  TranslationFileStatus,
  TranslationJobView,
} from '../services/translation-api.js';

/** The three workspace tabs of the Files panel. */
export type WorkspaceScope = 'docs' | 'assets' | 'structure';

/** The five pipeline stages plus the "show everything" pseudo stage. */
export type PipelineStage = 'all' | 'todo' | 'translating' | 'review' | 'checkin' | 'synced';

/** A concrete stage (the pipeline bar's `all` tab is not a stage of a file). */
export type FileStage = Exclude<PipelineStage, 'all'>;

/** Scope filter used by the workspace tabs (`all` only exists for counting). */
export type WorkspaceScopeFilter = WorkspaceScope | 'all';

/**
 * `true` when a `draft_ready` row holds a draft that belongs to *another* user.
 *
 * Phase 13 boundary: only the draft owner can check a draft in, so the UI must not offer a
 * check-in button that is guaranteed to fail. A row without `draftOwner` (older API responses,
 * fixtures in tests) is treated as own — that keeps every pre-existing selection checkin-able.
 */
export function isForeignDraft(file: TranslationFileStateView): boolean {
  return file.status === 'draft_ready' && Boolean(file.draftOwner && !file.draftOwner.isMine);
}

/** Unique, non-empty owner display names of a set of foreign drafts, in first-seen order. */
function foreignOwnerNames(files: readonly TranslationFileStateView[]): string[] {
  const owners: string[] = [];
  for (const file of files) {
    const name = file.draftOwner?.userName;
    if (name && !owners.includes(name)) owners.push(name);
  }
  return owners;
}

export interface ScopeCounts {
  docs: number;
  assets: number;
  structure: number;
  total: number;
}

export interface StageCounts {
  all: number;
  todo: number;
  translating: number;
  review: number;
  checkin: number;
  synced: number;
}

/** `true` for `.svg` paths — SVG is the one asset kind whose *text* needs localization. */
export function isSvgAssetPath(filePath: string): boolean {
  return /\.svg$/i.test(filePath.trim());
}

/**
 * Which workspace tab owns this file.
 *
 * Structure wins over the file kind because a renamed/deleted/metadata-only row is a *sync*
 * problem, not a translation problem: the row must explain the structural change even when the
 * file itself is a topic.
 */
export function classifyWorkspaceScope(file: TranslationFileStateView): WorkspaceScope {
  const stagedStructureOp =
    file.status === 'draft_ready' &&
    (file.draftOwner?.op === 'delete' || file.draftOwner?.op === 'rename');
  if (
    file.fileKind === 'ditaval' ||
    file.status === 'outdated_metadata_only' ||
    file.status === 'source_deleted' ||
    file.status === 'source_renamed' ||
    stagedStructureOp
  ) {
    return 'structure';
  }
  if (file.fileKind === 'asset') return 'assets';
  return 'docs';
}

const STAGE_OF_STATUS: Record<TranslationFileStatus, FileStage> = {
  untranslated: 'todo',
  outdated: 'todo',
  outdated_metadata_only: 'todo',
  source_renamed: 'todo',
  source_deleted: 'todo',
  in_queue: 'translating',
  in_review: 'review',
  draft_ready: 'checkin',
  synced: 'synced',
};

export function stageOfFile(file: TranslationFileStateView): FileStage {
  return STAGE_OF_STATUS[file.status] ?? 'todo';
}

export function computeScopeCounts(files: readonly TranslationFileStateView[]): ScopeCounts {
  const counts: ScopeCounts = { docs: 0, assets: 0, structure: 0, total: files.length };
  for (const file of files) counts[classifyWorkspaceScope(file)] += 1;
  return counts;
}

/**
 * Pending-only scope counts (`status !== 'synced'`).
 *
 * The scope tabs used to show the raw file count, so a tab whose DITAVAL files were all synced
 * still read `Config & structure changes 2` and looked like fresh work. The tab badge pairs this
 * number with `computeScopeCounts` so `2/2` means "2 pending of 2 total" while a calm `2` means
 * "2 files, nothing to do".
 */
export function computeScopePendingCounts(files: readonly TranslationFileStateView[]): ScopeCounts {
  const counts: ScopeCounts = { docs: 0, assets: 0, structure: 0, total: 0 };
  for (const file of files) {
    if (file.status === 'synced') continue;
    counts[classifyWorkspaceScope(file)] += 1;
    counts.total += 1;
  }
  return counts;
}

/**
 * Stage counters for one scope (`all` counts every file). The `all` bucket is always the sum of the
 * five real stages, so the pipeline bar can never show a total that disagrees with its segments.
 */
export function computeStageCounts(
  files: readonly TranslationFileStateView[],
  scope: WorkspaceScopeFilter = 'all',
): StageCounts {
  const counts: StageCounts = {
    all: 0,
    todo: 0,
    translating: 0,
    review: 0,
    checkin: 0,
    synced: 0,
  };
  for (const file of files) {
    if (scope !== 'all' && classifyWorkspaceScope(file) !== scope) continue;
    counts.all += 1;
    counts[stageOfFile(file)] += 1;
  }
  return counts;
}

/* -------------------------------------------------------------------------- */
/* Scenario resolver                                                           */
/* -------------------------------------------------------------------------- */

export type ScenarioId =
  | 'empty'
  | 'running_job'
  | 'draft_ready'
  | 'in_review'
  | 'first_translation'
  | 'source_updated'
  | 'assets_or_structure'
  | 'all_synced';

export interface RecommendedScenario {
  id: ScenarioId;
  /** Scope tab the CTA belongs to; `null` when the action is not scope specific. */
  scope: WorkspaceScope | null;
  /** How many files the primary CTA will act on. */
  count: number;
  /** Live job driving the progress card (`running_job` only). */
  job: TranslationJobView | null;
  /** Item to open first when the CTA starts a bilingual review. */
  itemId: string | null;
  /**
   * Display names of users who own the `draft_ready` drafts of this link (`draft_ready` only).
   * When every draft belongs to someone else the banner must explain that instead of offering a
   * check-in that Phase 13 would reject. On other scenarios the pair is reported as a footnote:
   * another user's draft blocks this one further down the line, so it may never win the CTA.
   */
  foreignDraftOwners?: string[];
  /** How many of this link's drafts belong to other users. Pairs with `foreignDraftOwners`. */
  foreignDraftCount?: number;
  /** `true` when the link only has `draft_ready` drafts owned by other users. */
  foreignOnly?: boolean;
  /**
   * `true` when every own `draft_ready` row is a passthrough/asset draft or a staged
   * delete/rename. Such drafts were never produced by the AI pipeline, so the banner must not
   * claim "AI draft generated".
   */
  nonDocDraftsOnly?: boolean;
}

function isLiveJob(job: TranslationJobView | null): job is TranslationJobView {
  return Boolean(job && (job.status === 'queued' || job.status === 'running'));
}

/**
 * `true` for drafts that never came out of the AI pipeline: verbatim configuration, reused
 * bitmaps, and staged deletes/renames. The banner uses a different sentence for those.
 */
function isNonDocDraft(file: TranslationFileStateView): boolean {
  if (file.fileKind === 'ditaval' || file.fileKind === 'asset') return true;
  return file.draftOwner?.op === 'delete' || file.draftOwner?.op === 'rename';
}

function firstReviewItemId(files: readonly TranslationFileStateView[]): string | null {
  for (const file of files) {
    if (file.status === 'in_review' && file.activeItem) return file.activeItem.id;
  }
  for (const file of files) {
    if (file.activeItem?.status === 'ready_for_review') return file.activeItem.id;
  }
  return null;
}

/**
 * The single "next step" the banner offers. The order is fixed so two users looking at the same
 * matrix always see the same recommendation:
 *
 * 1. an in-flight job (never start a second one underneath it),
 * 2. drafts waiting to be checked in by *this* user,
 * 3. files waiting for review — actionable work,
 * 4. drafts held by other users — a blocker this user can only preview, never the main CTA,
 * 5. the very first translation of a pair,
 * 6. incremental updates once a baseline exists,
 * 7. leftover assets / structure changes,
 * 8. everything synced.
 *
 * Rule of thumb: an action this user can complete always outranks a notice about someone else's
 * unfinished work. A foreign draft used to reach the banner before `review`, which spent the page's
 * only primary button on a passive preview while reviewable files stayed buried in the rail.
 */
export function deriveRecommendedScenario(
  files: readonly TranslationFileStateView[],
  activeJob: TranslationJobView | null = null,
): RecommendedScenario {
  const stages = computeStageCounts(files);
  const ownDraftReady = files.filter(
    (file) => file.status === 'draft_ready' && !isForeignDraft(file),
  );
  const foreignDraftReady = files.filter(isForeignDraft);
  const foreignDraftInfo =
    foreignDraftReady.length > 0
      ? {
          foreignDraftOwners: foreignOwnerNames(foreignDraftReady),
          foreignDraftCount: foreignDraftReady.length,
        }
      : {};
  if (files.length === 0) {
    return { id: 'empty', scope: null, count: 0, job: null, itemId: null };
  }
  if (isLiveJob(activeJob)) {
    return {
      id: 'running_job',
      scope: null,
      count: Math.max(activeJob.totalItems - activeJob.completedItems, stages.translating),
      job: activeJob,
      itemId: null,
    };
  }
  if (stages.translating > 0) {
    return { id: 'running_job', scope: null, count: stages.translating, job: null, itemId: null };
  }
  if (ownDraftReady.length > 0) {
    return {
      id: 'draft_ready',
      scope: 'docs',
      // Only own drafts: a foreign draft cannot be committed by this user.
      count: ownDraftReady.length,
      job: null,
      itemId: null,
      nonDocDraftsOnly: ownDraftReady.every(isNonDocDraft),
      ...(foreignDraftReady.length > 0 ? { ...foreignDraftInfo, foreignOnly: false } : {}),
    };
  }
  if (stages.review > 0) {
    return {
      id: 'in_review',
      scope: 'docs',
      count: stages.review,
      job: null,
      itemId: firstReviewItemId(files),
      ...foreignDraftInfo,
    };
  }
  if (foreignDraftReady.length > 0) {
    return {
      id: 'draft_ready',
      scope: 'docs',
      count: foreignDraftReady.length,
      job: null,
      itemId: null,
      ...foreignDraftInfo,
      foreignOnly: true,
    };
  }
  const docs = computeStageCounts(files, 'docs');
  if (docs.todo > 0) {
    return {
      id: stages.synced === 0 ? 'first_translation' : 'source_updated',
      scope: 'docs',
      count: docs.todo,
      job: null,
      itemId: null,
    };
  }
  const assets = computeStageCounts(files, 'assets');
  const structure = computeStageCounts(files, 'structure');
  if (assets.todo > 0 || structure.todo > 0) {
    return {
      id: 'assets_or_structure',
      scope: assets.todo > 0 ? 'assets' : 'structure',
      count: assets.todo + structure.todo,
      job: null,
      itemId: null,
    };
  }
  return { id: 'all_synced', scope: null, count: files.length, job: null, itemId: null };
}

/* -------------------------------------------------------------------------- */
/* Row capabilities                                                            */
/* -------------------------------------------------------------------------- */

export type RowActionId =
  | 'ai_translate'
  | 'retranslate'
  | 'open_queue'
  | 'open_review'
  | 'apply_draft'
  | 'checkin'
  | 'mark_synced'
  | 'sync_asset'
  | 'keep_local_version'
  | 'override_with_source'
  | 'sync_passthrough'
  | 'stage_delete'
  | 'keep_target'
  | 'open_target_editor'
  | 'migrate_renamed';

export type RowHintId =
  | 'keydef_map'
  | 'map'
  | 'svg'
  | 'asset_override'
  | 'metadata_only'
  | 'renamed'
  | 'deleted';

export interface RowCapabilities {
  /** Filled or blue-outlined buttons rendered first. */
  primary: RowActionId[];
  /** Quiet text buttons after the primary one. */
  secondary: RowActionId[];
  /** Destructive buttons, rendered last with the rose tone. */
  danger: RowActionId[];
  /** One-line sub-hint under the status badge. */
  hint: RowHintId | null;
}

function docHint(file: TranslationFileStateView): RowHintId | null {
  if (file.fileKind === 'keydef_map') return 'keydef_map';
  if (file.fileKind === 'map') return 'map';
  return null;
}

function emptyCapabilities(hint: RowHintId | null = null): RowCapabilities {
  return { primary: [], secondary: [], danger: [], hint };
}

function docsCapabilities(file: TranslationFileStateView): RowCapabilities {
  const hint = docHint(file);
  switch (file.status) {
    case 'untranslated':
    case 'outdated':
      return { primary: ['ai_translate'], secondary: ['open_target_editor'], danger: [], hint };
    case 'in_queue':
      return { primary: ['open_queue'], secondary: [], danger: [], hint };
    case 'in_review':
      return { primary: ['open_review'], secondary: ['apply_draft'], danger: [], hint };
    case 'draft_ready':
      // A draft without a review item (passthrough/asset/staged delete) has no review pane to
      // open: a staged delete has no target left to preview either, hence the quiet fallbacks.
      return {
        primary: ['checkin'],
        secondary: file.activeItem
          ? ['open_review']
          : file.draftOwner?.op === 'delete'
            ? []
            : ['open_target_editor'],
        danger: [],
        hint,
      };
    case 'synced':
      // A synced topic can still be re-translated in full mode; the button stays quiet.
      return { primary: [], secondary: ['retranslate'], danger: [], hint };
    case 'outdated_metadata_only':
    case 'source_renamed':
    case 'source_deleted':
      // Unreachable through `getRowCapabilities` (those statuses live in the structure scope);
      // kept as a non-AI fallback so a future scope change still cannot expose AI translation.
      return { primary: ['mark_synced'], secondary: [], danger: [], hint };
  }
}

function assetCapabilities(file: TranslationFileStateView): RowCapabilities {
  const hint: RowHintId | null = isSvgAssetPath(file.sourcePath) ? 'svg' : null;
  switch (file.status) {
    case 'draft_ready':
      return {
        primary: ['checkin'],
        secondary: ['open_target_editor'],
        danger: [],
        hint,
      };
    case 'synced':
      return { primary: [], secondary: ['open_target_editor'], danger: [], hint };
    case 'in_queue':
      // Assets never enter an AI job; if a stale row says otherwise, only expose the queue.
      return { primary: ['open_queue'], secondary: [], danger: [], hint };
    case 'in_review':
      return { primary: ['open_review'], secondary: [], danger: [], hint };
    case 'outdated_metadata_only':
      return { primary: ['mark_synced'], secondary: [], danger: [], hint: 'metadata_only' };
    case 'source_renamed':
      return { primary: ['sync_asset'], secondary: ['mark_synced'], danger: [], hint: 'renamed' };
    case 'source_deleted':
      return {
        primary: ['keep_target'],
        secondary: [],
        danger: ['stage_delete'],
        hint: 'deleted',
      };
    case 'untranslated':
    case 'outdated':
      if (file.localizedAssetOverride) {
        return {
          primary: ['keep_local_version'],
          secondary: ['override_with_source', 'open_target_editor'],
          danger: [],
          hint: 'asset_override',
        };
      }
      // Reuse the source bitmap/SVG verbatim — never a machine translation.
      return { primary: ['sync_asset'], secondary: ['open_target_editor'], danger: [], hint };
  }
}

function structureCapabilities(file: TranslationFileStateView): RowCapabilities {
  switch (file.status) {
    case 'source_deleted':
      return {
        primary: ['keep_target'],
        secondary: [],
        danger: ['stage_delete'],
        hint: 'deleted',
      };
    case 'source_renamed': {
      // The old translated file still exists upstream of the rename: offer the one-click migration
      // as the primary action and keep the fresh sync as a quiet alternative.
      const resync: RowActionId =
        file.fileKind === 'asset'
          ? 'sync_asset'
          : file.fileKind === 'ditaval'
            ? 'sync_passthrough'
            : 'ai_translate';
      if (file.renamedFromPath) {
        return { primary: ['migrate_renamed'], secondary: [resync], danger: [], hint: 'renamed' };
      }
      // No known old path (or target never existed): a plain fresh sync is the only legal move.
      return { primary: [resync], secondary: [], danger: [], hint: 'renamed' };
    }
    case 'outdated_metadata_only':
      return { primary: ['mark_synced'], secondary: [], danger: [], hint: 'metadata_only' };
    case 'draft_ready':
      // Only a draft with a review item can open the bilingual review; a staged delete has no
      // target file left to preview, so it exposes nothing but check-in.
      return {
        primary: ['checkin'],
        secondary: file.activeItem
          ? ['open_review']
          : file.draftOwner?.op === 'delete'
            ? []
            : ['open_target_editor'],
        danger: [],
        hint: null,
      };
    case 'in_queue':
      return { primary: ['open_queue'], secondary: [], danger: [], hint: null };
    case 'in_review':
      return { primary: ['open_review'], secondary: ['apply_draft'], danger: [], hint: null };
    case 'synced':
      return { primary: [], secondary: ['open_target_editor'], danger: [], hint: null };
    case 'untranslated':
    case 'outdated':
      if (file.fileKind === 'ditaval') {
        // `untranslated` means the target branch has no `.ditaval` yet: marking it synced would be
        // a lie that the next scan reverts, so the copy is the only legal action.
        return file.status === 'untranslated'
          ? { primary: ['sync_passthrough'], secondary: [], danger: [], hint: null }
          : {
              primary: ['sync_passthrough'],
              secondary: ['mark_synced'],
              danger: [],
              hint: null,
            };
      }
      if (file.fileKind === 'asset') {
        return { primary: ['sync_asset'], secondary: ['open_target_editor'], danger: [], hint: null };
      }
      return { primary: ['ai_translate'], secondary: [], danger: [], hint: null };
  }
}

/**
 * The only legal actions for one row. AI translation is impossible on assets, DITAVAL files and
 * deleted sources — that invariant is enforced here instead of being repeated in every JSX branch.
 */
export function getRowCapabilities(file: TranslationFileStateView): RowCapabilities {
  const scope = classifyWorkspaceScope(file);
  const base =
    scope === 'assets'
      ? assetCapabilities(file)
      : scope === 'structure'
        ? structureCapabilities(file)
        : docsCapabilities(file);
  // A draft owned by someone else cannot be checked in by this user, so the button is not offered
  // (the row keeps its editor/review links and renders an owner badge instead).
  const capabilities: RowCapabilities = isForeignDraft(file)
    ? { ...base, primary: base.primary.filter((action) => action !== 'checkin') }
    : base;
  if (file.fileKind !== 'topic' && file.fileKind !== 'map' && file.fileKind !== 'keydef_map') {
    return {
      ...capabilities,
      primary: capabilities.primary.filter((action) => action !== 'ai_translate'),
      secondary: capabilities.secondary.filter((action) => action !== 'ai_translate'),
      danger: capabilities.danger.filter((action) => action !== 'ai_translate'),
    };
  }
  if (file.status === 'source_deleted' || file.status === 'outdated_metadata_only') {
    return {
      ...capabilities,
      primary: capabilities.primary.filter((action) => action !== 'ai_translate'),
      secondary: capabilities.secondary.filter((action) => action !== 'ai_translate'),
    };
  }
  return capabilities;
}

/**
 * The review pane a file row can open, or `null` when the pair has never been translated.
 *
 * A live workflow item always wins (it holds the proposal under review). Otherwise the newest
 * `checked_in` record is used, which keeps a `synced` row's path a door into its last bilingual
 * review instead of dead text — that view is read-only, because the commit already happened.
 */
export function reviewItemIdOf(file: TranslationFileStateView): string | null {
  return file.activeItem?.id ?? file.checkedInItem?.id ?? null;
}

/** What a click on a row's file path opens. */
export type PathClickTarget =
  | { kind: 'review'; itemId: string; readOnly: boolean }
  | { kind: 'target_editor' }
  | null;

/**
 * Click target of the path cell.
 *
 * The path is the row's identity, so it is always a link when *something* can be opened: a review
 * record first, then (for rows that were never translated) the target edition itself. Rows whose
 * only legal move is another action — a queued job, a staged delete — stay plain text so the cell
 * never promises a page that does not exist.
 */
export function pathClickTarget(file: TranslationFileStateView): PathClickTarget {
  const itemId = reviewItemIdOf(file);
  if (itemId) return { kind: 'review', itemId, readOnly: !file.activeItem };
  const capabilities = getRowCapabilities(file);
  const opensEditor = [...capabilities.primary, ...capabilities.secondary].includes(
    'open_target_editor',
  );
  return opensEditor ? { kind: 'target_editor' } : null;
}

/* -------------------------------------------------------------------------- */
/* Batch capabilities                                                         */
/* -------------------------------------------------------------------------- */

export interface BatchCapabilities {
  /** Document files an AI job may translate incrementally (`untranslated` / `outdated`). */
  translatablePaths: string[];
  /**
   * Document files eligible for a *full* AI re-translation.
   *
   * Wider than `translatablePaths` by exactly one status: `synced` documents have a finished
   * translation, so they are never part of an incremental run, but selecting only those must still
   * offer an explicit "translate from scratch" action instead of an empty batch bar.
   */
  retranslatablePaths: string[];
  /** Files with an active translation item that can be reviewed (`in_review` + `draft_ready`). */
  reviewablePaths: string[];
  /**
   * Files whose active review item can be *applied* to the target draft overlay.
   *
   * Deliberately narrower than `reviewablePaths`: a `draft_ready` file already has its draft, so
   * "apply to target draft" / "apply & check in" would only re-apply a finished item.
   */
  applicablePaths: string[];
  /** Files whose own draft is finished and waiting for check-in (any kind). */
  draftReadyPaths: string[];
  /** `draft_ready` files whose draft belongs to another user (never checkin-able here). */
  foreignDraftReadyPaths: string[];
  /** Unique display names of the owners of `foreignDraftReadyPaths`. */
  foreignDraftOwners: string[];
  /** Assets that can be copied from the source (no localized override yet). */
  syncableAssetPaths: string[];
  /** Assets whose source changed but a localized override is kept. */
  overrideAssetPaths: string[];
  /** Assets whose localized override should be accepted as-is. */
  keepLocalPaths: string[];
  /** `*.ditaval` files copied verbatim into the draft overlay. */
  syncableDitavalPaths: string[];
  /** Metadata-only changes that need no re-translation. */
  metadataOnlyPaths: string[];
  /** Rows whose source file no longer exists. */
  deletedPaths: string[];
  /** Rows whose source file was renamed upstream. */
  renamedPaths: string[];
  /**
   * Renamed rows whose old target file can be moved to the new path in one step (the target branch
   * still has `renamedFromPath`, so retranslating from zero would waste the existing translation).
   */
  migratableRenamedPaths: string[];
}

function isDocKind(kind: TranslationFileKind): boolean {
  return kind === 'topic' || kind === 'map' || kind === 'keydef_map';
}

/**
 * Exact eligible path subsets for the current selection. The batch toolbar renders a button only
 * when its list is non-empty, and always shows that list's length — so a mixed selection can never
 * silently apply AI translation to an image.
 */
export function getBatchCapabilities(
  selectedFiles: readonly TranslationFileStateView[],
): BatchCapabilities {
  const capabilities: BatchCapabilities = {
    translatablePaths: [],
    retranslatablePaths: [],
    reviewablePaths: [],
    applicablePaths: [],
    draftReadyPaths: [],
    foreignDraftReadyPaths: [],
    foreignDraftOwners: [],
    syncableAssetPaths: [],
    overrideAssetPaths: [],
    keepLocalPaths: [],
    syncableDitavalPaths: [],
    metadataOnlyPaths: [],
    deletedPaths: [],
    renamedPaths: [],
    migratableRenamedPaths: [],
  };
  for (const file of selectedFiles) {
    const path = file.sourcePath;
    const scope = classifyWorkspaceScope(file);
    if (
      scope === 'docs' &&
      isDocKind(file.fileKind) &&
      (file.status === 'untranslated' || file.status === 'outdated')
    ) {
      capabilities.translatablePaths.push(path);
    }
    if (
      scope === 'docs' &&
      isDocKind(file.fileKind) &&
      (file.status === 'untranslated' ||
        file.status === 'outdated' ||
        file.status === 'synced')
    ) {
      capabilities.retranslatablePaths.push(path);
    }
    if (file.activeItem && (file.status === 'in_review' || file.status === 'draft_ready')) {
      capabilities.reviewablePaths.push(path);
    }
    if (file.status === 'in_review' && file.activeItem) capabilities.applicablePaths.push(path);
    if (file.status === 'draft_ready') {
      if (isForeignDraft(file)) {
        capabilities.foreignDraftReadyPaths.push(path);
        const owner = file.draftOwner?.userName;
        if (owner && !capabilities.foreignDraftOwners.includes(owner)) {
          capabilities.foreignDraftOwners.push(owner);
        }
      } else {
        capabilities.draftReadyPaths.push(path);
      }
    }
    if (file.fileKind === 'asset') {
      if (file.status === 'untranslated' || file.status === 'outdated') {
        if (file.localizedAssetOverride) {
          capabilities.overrideAssetPaths.push(path);
          capabilities.keepLocalPaths.push(path);
        } else {
          capabilities.syncableAssetPaths.push(path);
        }
      }
    }
    if (
      file.fileKind === 'ditaval' &&
      (file.status === 'untranslated' || file.status === 'outdated')
    ) {
      capabilities.syncableDitavalPaths.push(path);
    }
    if (file.status === 'outdated_metadata_only') capabilities.metadataOnlyPaths.push(path);
    if (file.status === 'source_deleted') capabilities.deletedPaths.push(path);
    if (file.status === 'source_renamed') {
      capabilities.renamedPaths.push(path);
      if (file.renamedFromPath) capabilities.migratableRenamedPaths.push(path);
    }
  }
  return capabilities;
}

/* -------------------------------------------------------------------------- */
/* Reviewer filter                                                            */
/* -------------------------------------------------------------------------- */

/**
 * File-list reviewer filter.
 *
 * `'mine'` is resolved against the signed-in user id at render time so the state stays a plain
 * value that survives a re-render (an object would need a stable identity for `useMemo`).
 */
export type ReviewerFilter = 'all' | 'unassigned' | 'mine' | { userId: string };

/**
 * Narrows a file list to one reviewer bucket.
 *
 * A `'mine'` filter without a signed-in user matches nothing instead of everything: showing every
 * unassigned row as "assigned to me" would be a lie. A row without reviewer metadata counts as
 * unassigned, which keeps older API payloads and fixtures honest.
 */
export function filterByReviewer(
  files: readonly TranslationFileStateView[],
  filter: ReviewerFilter,
  currentUserId: string | null,
): TranslationFileStateView[] {
  if (filter === 'all') return [...files];
  if (filter === 'unassigned') return files.filter((file) => !file.reviewer);
  const wanted = filter === 'mine' ? currentUserId : filter.userId;
  if (!wanted) return [];
  return files.filter((file) => file.reviewer?.userId === wanted);
}

/** First active item inside the given paths — the review CTA's deep link. */
export function firstActiveItemId(
  files: readonly TranslationFileStateView[],
  paths: readonly string[],
): string | null {
  const wanted = new Set(paths);
  for (const file of files) {
    if (wanted.has(file.sourcePath) && file.activeItem) return file.activeItem.id;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Proof-desk ledger                                                           */
/* -------------------------------------------------------------------------- */

/** The proof-desk ledger groups files in lifecycle order (待处理 → … → 已同步). */
export const LEDGER_STAGES: readonly FileStage[] = [
  'todo',
  'translating',
  'review',
  'checkin',
  'synced',
];

export interface LedgerGroup {
  stage: FileStage;
  files: TranslationFileStateView[];
}

/**
 * Splits a (already filtered) file list into lifecycle groups, in ledger order, skipping empty
 * stages — an empty group header would promise work that the table cannot show.
 */
export function groupFilesByStage(
  files: readonly TranslationFileStateView[],
): LedgerGroup[] {
  const buckets = new Map<FileStage, TranslationFileStateView[]>();
  for (const stage of LEDGER_STAGES) buckets.set(stage, []);
  for (const file of files) buckets.get(stageOfFile(file))?.push(file);
  return LEDGER_STAGES.map((stage) => ({ stage, files: buckets.get(stage) ?? [] })).filter(
    (group) => group.files.length > 0,
  );
}

/**
 * Stages whose groups start collapsed.
 *
 * Rule: `synced` is the settled default and starts folded whenever real work sits above it, so the
 * open groups are exactly the ones the band is talking about. When *everything* is synced the
 * folded ledger would hide the whole pair, so the single synced group starts open instead.
 */
export function defaultCollapsedStages(
  files: readonly TranslationFileStateView[],
): ReadonlySet<FileStage> {
  const groups = groupFilesByStage(files);
  const onlySynced = groups.length === 1 && groups[0]?.stage === 'synced';
  return onlySynced ? new Set() : new Set<FileStage>(['synced']);
}

/* -------------------------------------------------------------------------- */
/* Row menu (proof-desk action column)                                         */
/* -------------------------------------------------------------------------- */

/**
 * Preferred order of the row `⋯` menu, after the single primary action:
 * re-translate → apply to draft → preview in target editor → mark synced → review record,
 * then the asset/structure-specific moves, with destructive entries always last.
 */
const ROW_MENU_ORDER: readonly RowActionId[] = [
  'retranslate',
  'apply_draft',
  'open_target_editor',
  'mark_synced',
  'open_review',
  'sync_asset',
  'override_with_source',
  'keep_local_version',
  'sync_passthrough',
  'migrate_renamed',
  'ai_translate',
  'open_queue',
  'checkin',
  'keep_target',
];

export interface RowMenuActions {
  /** The one primary row action (`null` for settled rows with nothing to do). */
  primary: RowActionId | null;
  /** Remaining legal actions inside the `⋯` menu, in display order. */
  menu: RowActionId[];
  /** Destructive tail of the menu, rendered after a divider. */
  danger: RowActionId[];
}

/**
 * Proof-desk row actions: at most one primary button plus one `⋯` menu, and every entry comes
 * straight from `getRowCapabilities`, so an illegal action can never be rendered.
 */
export function getRowMenuActions(file: TranslationFileStateView): RowMenuActions {
  const capabilities = getRowCapabilities(file);
  const legal = [...capabilities.primary, ...capabilities.secondary];
  // Settled rows own no primary button at all — colour and weight stay reserved for real work.
  // Someone else's draft is the one exception: the row leads with a *preview* of the target
  // edition, matching the amber band above it.
  const previewFirst =
    capabilities.primary.length === 0 &&
    isForeignDraft(file) &&
    legal.includes('open_target_editor');
  const primary = previewFirst ? 'open_target_editor' : (capabilities.primary[0] ?? null);
  const rest = legal.filter((action) => action !== primary);
  const menu = ROW_MENU_ORDER.filter((action) => rest.includes(action));
  // Anything legal but not in the curated order still must stay reachable.
  for (const action of rest) if (!menu.includes(action)) menu.push(action);
  return { primary, menu, danger: [...capabilities.danger] };
}

/* -------------------------------------------------------------------------- */
/* Phase 20 — ledger grouping, quality signals & inspection defaults          */
/* -------------------------------------------------------------------------- */

/**
 * How the 5-column ledger groups its rows: by lifecycle stage (the default) or by source folder.
 * `stage` keeps the workflow narrative, `folder` answers "where in the manual is this?".
 */
export type FileGroupingMode = 'stage' | 'folder';

/**
 * Scope filter accepted by the Phase 20 projections.
 *
 * Same union as `WorkspaceScopeFilter`; the alias exists so the pipeline bar, the inspector drawer
 * and the ledger all name the filter the same way instead of re-deriving `'all' | WorkspaceScope`.
 */
export type FileScopeFilter = WorkspaceScopeFilter;

/** Rows of one source directory, as rendered by the folder-grouped ledger. */
export interface FolderFileGroup {
  /** Directory prefix of `sourcePath` (`'concepts'`, `'topics/sub'`); `''` is the manual root. */
  folder: string;
  /** Rows in original file order — grouping never re-sorts inside a folder. */
  files: TranslationFileStateView[];
  totalCount: number;
  /** Rows whose stage is `todo`, i.e. what the folder's header badge should announce. */
  todoCount: number;
}

const ROOT_FOLDER = '';

function folderOf(sourcePath: string): string {
  const index = sourcePath.lastIndexOf('/');
  // `index === 0` means a leading slash: no directory worth grouping on, treat it as root.
  return index <= 0 ? ROOT_FOLDER : sourcePath.slice(0, index);
}

/** Root first, then plain code-unit order so the grouping is stable across locales. */
function compareFolders(a: string, b: string): number {
  if (a === b) return 0;
  if (a === ROOT_FOLDER) return -1;
  if (b === ROOT_FOLDER) return 1;
  return a < b ? -1 : 1;
}

/**
 * Groups rows by source directory, root folder first, then alphabetically.
 *
 * Order inside a group is the incoming order, so a folder view and a stage view of the same filtered
 * list never disagree about which file comes first.
 */
export function groupFilesByFolder(
  files: readonly TranslationFileStateView[],
): FolderFileGroup[] {
  const buckets = new Map<string, TranslationFileStateView[]>();
  for (const file of files) {
    const folder = folderOf(file.sourcePath);
    const bucket = buckets.get(folder);
    if (bucket) bucket.push(file);
    else buckets.set(folder, [file]);
  }
  return [...buckets.keys()].sort(compareFolders).map((folder) => {
    const groupFiles = buckets.get(folder) ?? [];
    return {
      folder,
      files: groupFiles,
      totalCount: groupFiles.length,
      todoCount: groupFiles.filter((file) => stageOfFile(file) === 'todo').length,
    };
  });
}

/** Newest translation item of a pair, if any (an active draft outranks the checked-in record). */
function latestItemStatus(file: TranslationFileStateView): string | null {
  return file.activeItem?.status ?? file.checkedInItem?.status ?? null;
}

/**
 * `true` when any quality gate fired for this file: QA errors/warnings, an AI verdict of `revise`
 * (or a failed review), a failed DITA-OT validation, or a translation job that ended in `failed`.
 *
 * One predicate, so the masthead pill, the ledger filter and the row badge can never disagree.
 */
export function hasQualityAlert(file: TranslationFileStateView): boolean {
  const quality = file.qualitySummary ?? null;
  if (quality) {
    if (quality.qaErrorCount > 0 || quality.qaWarningCount > 0) return true;
    if (quality.aiReviewVerdict === 'revise' || quality.aiReviewErrorCount > 0) return true;
    if (quality.ditaOtStatus === 'failed') return true;
    if (quality.hasFailure) return true;
  }
  return latestItemStatus(file) === 'failed';
}

export function countQualityAlertFiles(files: readonly TranslationFileStateView[]): number {
  return files.filter(hasQualityAlert).length;
}

/** Breakdown of the `todo` stage — the eight statuses a user must not see collapsed into one number. */
export interface TodoSubCounts {
  /** Never translated (or the target file is missing). */
  untranslated: number;
  /** Source content moved on since the last sync. */
  outdated: number;
  /** Renames, deletions and metadata-only drift — needs a decision, not a translation. */
  structural: number;
}

export function computeTodoSubCounts(
  files: readonly TranslationFileStateView[],
  scope: FileScopeFilter = 'all',
): TodoSubCounts {
  const counts: TodoSubCounts = { untranslated: 0, outdated: 0, structural: 0 };
  for (const file of files) {
    if (scope !== 'all' && classifyWorkspaceScope(file) !== scope) continue;
    if (stageOfFile(file) !== 'todo') continue;
    if (file.status === 'untranslated') counts.untranslated += 1;
    else if (file.status === 'outdated') counts.outdated += 1;
    // `outdated_metadata_only`, `source_renamed`, `source_deleted` and any future todo status.
    else counts.structural += 1;
  }
  return counts;
}

/**
 * Statuses worth opening first, in order: a review waiting on a human, then a draft waiting to be
 * checked in, then source drift, then virgin files. Anything else falls back to the first row.
 */
const INSPECT_PRIORITY: readonly TranslationFileStatus[] = [
  'in_review',
  'draft_ready',
  'outdated',
  'untranslated',
];

/**
 * Row the right-hand inspector preselects when the ledger first renders (wide viewports only).
 *
 * `null` when the scope is empty, so the drawer stays closed instead of showing a blank panel.
 */
export function pickDefaultInspectedPath(
  files: readonly TranslationFileStateView[],
  scope: FileScopeFilter = 'all',
): string | null {
  const inScope =
    scope === 'all'
      ? files
      : files.filter((file) => classifyWorkspaceScope(file) === scope);
  for (const status of INSPECT_PRIORITY) {
    const match = inScope.find((file) => file.status === status);
    if (match) return match.sourcePath;
  }
  return inScope[0]?.sourcePath ?? null;
}
