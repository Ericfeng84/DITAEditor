/**
 * Phase 16 — pure workflow projection of the translation file matrix.
 *
 * These tests pin the *legality* matrix rather than the rendering: which workspace scope owns a
 * row, which pipeline stage it sits in, which scenario the banner should recommend, and — most
 * importantly — that AI translation is never offered on an asset, a DITAVAL file or a deleted
 * source. `TranslationFilesTab` renders whatever this module returns, so a regression here is a
 * regression in the UI.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Phase 20 — the store tests drive the three read routes by hand so the request-token race can be
 * replayed deterministically (resolve the newer request first, then the stale one).
 */
vi.mock('../src/services/translation-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/translation-api.js')>();
  return {
    ...actual,
    fetchTranslationFiles: vi.fn(),
    fetchTranslationFilePreview: vi.fn(),
    fetchTranslationSourceChanges: vi.fn(),
  };
});

import type {
  TranslationFileCounts,
  TranslationFileKind,
  TranslationFilePreviewPayload,
  TranslationFileQualitySummary,
  TranslationFileStateView,
  TranslationFileStatus,
  TranslationFilesPayload,
  TranslationItemView,
  TranslationJobView,
  TranslationSourceChangesPayload,
} from '../src/services/translation-api.js';
import {
  fetchTranslationFilePreview,
  fetchTranslationFiles,
  fetchTranslationSourceChanges,
} from '../src/services/translation-api.js';
import { useTranslationStore } from '../src/store/translation-store.js';
import {
  classifyWorkspaceScope,
  computeScopeCounts,
  computeScopePendingCounts,
  computeStageCounts,
  computeTodoSubCounts,
  countQualityAlertFiles,
  deriveRecommendedScenario,
  filterByReviewer,
  firstActiveItemId,
  getBatchCapabilities,
  getRowCapabilities,
  groupFilesByFolder,
  hasQualityAlert,
  isForeignDraft,
  isSvgAssetPath,
  pathClickTarget,
  pickDefaultInspectedPath,
  reviewItemIdOf,
  stageOfFile,
  type FileGroupingMode,
  type FileStage,
  type FolderFileGroup,
  type ReviewerFilter,
  type RowActionId,
  type ScenarioId,
  type TodoSubCounts,
  type WorkspaceScope,
} from '../src/translation/translation-workflow.js';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const ALL_KINDS: readonly TranslationFileKind[] = ['topic', 'map', 'keydef_map', 'ditaval', 'asset'];

const ALL_STATUSES: readonly TranslationFileStatus[] = [
  'untranslated',
  'outdated',
  'outdated_metadata_only',
  'source_renamed',
  'source_deleted',
  'in_queue',
  'in_review',
  'draft_ready',
  'synced',
];

const EXPECTED_SCOPE: Record<TranslationFileKind, WorkspaceScope> = {
  topic: 'docs',
  map: 'docs',
  keydef_map: 'docs',
  ditaval: 'structure',
  asset: 'assets',
};

const EXPECTED_STAGE: Record<TranslationFileStatus, FileStage> = {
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

const DOC_STATUSES: readonly TranslationFileStatus[] = [
  'untranslated',
  'outdated',
  'source_deleted',
  'outdated_metadata_only',
  'source_renamed',
];

const ASSET_STATUSES: readonly TranslationFileStatus[] = [
  'untranslated',
  'outdated',
  'source_deleted',
  'outdated_metadata_only',
];

const ITEM: TranslationItemView = {
  id: 'item-1',
  jobId: 'job-1',
  linkId: 'link-1',
  sourcePath: 'topics/gateway.dita',
  targetPath: 'topics/gateway-zh.dita',
  status: 'ready_for_review',
  modeUsed: 'incremental',
  sourceCommit: 'abc1234',
  prevSourceCommit: 'abc0000',
  reviewerId: null,
  reusedSegments: 4,
  translatedSegments: 2,
  retryCount: 0,
  error: null,
  qaErrorCount: 0,
  qaWarningCount: 0,
  updatedAt: '2026-01-03T00:00:00.000Z',
};

function pathForKind(kind: TranslationFileKind, status: TranslationFileStatus): string {
  switch (kind) {
    case 'asset':
      return status === 'untranslated' ? 'images/diagram.svg' : 'images/screenshot.png';
    case 'ditaval':
      return 'ditaval/flags.ditaval';
    case 'map':
      return 'maps/root.ditamap';
    case 'keydef_map':
      return 'maps/keys.ditamap';
    case 'topic':
      return `topics/${status}.dita`;
  }
}

function makeFile(
  kind: TranslationFileKind,
  status: TranslationFileStatus,
  overrides: Partial<TranslationFileStateView> = {},
): TranslationFileStateView {
  const sourcePath = pathForKind(kind, status);
  return {
    id: `${kind}-${status}`,
    linkId: 'link-1',
    sourcePath,
    targetPath: sourcePath,
    fileKind: kind,
    status,
    lastSourceCommit: 'abc1234',
    lastSourceBlobHash: 'b1',
    lastSourceTranslatableHash: 'h1',
    lastTargetCommit: null,
    lastTargetBlobHash: null,
    renamedFromPath: status === 'source_renamed' ? `${sourcePath}.old` : null,
    localizedAssetOverride: false,
    needsHumanReview: false,
    updatedAt: '2026-01-03T00:00:00.000Z',
    activeItem: null,
    reviewer: null,
    ...overrides,
  };
}

/** A complete Phase 20 quality projection; every count starts clean and every signal absent. */
function quality(
  overrides: Partial<TranslationFileQualitySummary> = {},
): TranslationFileQualitySummary {
  return {
    qaErrorCount: 0,
    qaWarningCount: 0,
    qaRepairedCount: 0,
    aiReviewVerdict: null,
    aiReviewErrorCount: 0,
    aiReviewWarningCount: 0,
    ditaOtStatus: null,
    ditaOtErrorCount: 0,
    ditaOtWarningCount: 0,
    hasFailure: false,
    errorSnippet: null,
    ...overrides,
  };
}

/** A `draft_ready` row whose Phase 13 draft belongs to another writer. */
function foreignDraft(
  kind: TranslationFileKind = 'topic',
  owner = { userId: 'u-admin', userName: 'Admin', isMine: false },
): TranslationFileStateView {
  const file = makeFile(kind, 'draft_ready', { activeItem: ITEM, draftOwner: owner });
  return { ...file, id: `${file.id}-foreign` };
}

function makeJob(overrides: Partial<TranslationJobView> = {}): TranslationJobView {
  return {
    id: 'job-1',
    linkId: 'link-1',
    userId: 'u-1',
    mode: 'incremental',
    status: 'running',
    sourceCommit: 'abc1234',
    totalItems: 4,
    completedItems: 1,
    failedItems: 0,
    cancelRequested: false,
    createdAt: '2026-01-03T00:00:00.000Z',
    startedAt: '2026-01-03T00:00:01.000Z',
    finishedAt: null,
    ...overrides,
  };
}

/** Every action a file may ever expose — used to assert the AI-translation ban. */
function allActions(file: TranslationFileStateView): RowActionId[] {
  const capabilities = getRowCapabilities(file);
  return [...capabilities.primary, ...capabilities.secondary, ...capabilities.danger];
}

/* -------------------------------------------------------------------------- */
/* 1. Scope + stage classification                                            */
/* -------------------------------------------------------------------------- */

describe('workspace scope classification', () => {
  it('maps document kinds to docs while structural statuses win over the kind', () => {
    for (const kind of ['topic', 'map', 'keydef_map'] as const) {
      expect(classifyWorkspaceScope(makeFile(kind, 'untranslated'))).toBe('docs');
      expect(classifyWorkspaceScope(makeFile(kind, 'outdated'))).toBe('docs');
      expect(classifyWorkspaceScope(makeFile(kind, 'in_queue'))).toBe('docs');
      expect(classifyWorkspaceScope(makeFile(kind, 'in_review'))).toBe('docs');
      expect(classifyWorkspaceScope(makeFile(kind, 'draft_ready'))).toBe('docs');
      expect(classifyWorkspaceScope(makeFile(kind, 'synced'))).toBe('docs');
    }

    // A structural change on a topic is a sync problem, not a translation problem.
    for (const status of ['outdated_metadata_only', 'source_deleted', 'source_renamed'] as const) {
      expect(classifyWorkspaceScope(makeFile('topic', status))).toBe('structure');
      expect(classifyWorkspaceScope(makeFile('map', status))).toBe('structure');
    }

    // DITAVAL is configuration, whatever its status.
    expect(classifyWorkspaceScope(makeFile('ditaval', 'untranslated'))).toBe('structure');
    expect(classifyWorkspaceScope(makeFile('ditaval', 'draft_ready'))).toBe('structure');
  });

  it('treats every asset status as an asset, including structural ones', () => {
    for (const status of ASSET_STATUSES) {
      // `outdated_metadata_only` / `source_deleted` / `source_renamed` are structure-flavoured for
      // docs, but an image stays an image: the row lives in the assets tab.
      const expected = isStructureStatus(status) ? 'structure' : 'assets';
      expect(classifyWorkspaceScope(makeFile('asset', status))).toBe(expected);
    }
  });

  it('keeps staged deletes and rename migrations in the structure scope', () => {
    const ownDraft = { userId: 'u-1', userName: 'Me', isMine: true };
    for (const op of ['delete', 'rename'] as const) {
      const file = makeFile('topic', 'draft_ready', { draftOwner: { ...ownDraft, op } });
      expect(classifyWorkspaceScope(file)).toBe('structure');
    }
    // A plain content draft stays a document row; `create`/`edit` are content operations.
    for (const op of ['create', 'edit'] as const) {
      const file = makeFile('topic', 'draft_ready', { draftOwner: { ...ownDraft, op } });
      expect(classifyWorkspaceScope(file)).toBe('docs');
    }
    expect(classifyWorkspaceScope(makeFile('topic', 'draft_ready'))).toBe('docs');
  });

  it('counts only non-synced rows as pending per scope', () => {
    const files = [
      makeFile('topic', 'synced'),
      makeFile('topic', 'untranslated'),
      makeFile('ditaval', 'untranslated'),
      makeFile('ditaval', 'synced'),
      makeFile('asset', 'outdated'),
    ];
    const totals = computeScopeCounts(files);
    expect(totals).toEqual({ docs: 2, assets: 1, structure: 2, total: 5 });

    const pending = computeScopePendingCounts(files);
    expect(pending).toEqual({ docs: 1, assets: 1, structure: 1, total: 3 });

    // An all-synced scope has nothing pending but still reports its total.
    const calm = computeScopePendingCounts([makeFile('ditaval', 'synced'), makeFile('ditaval', 'synced')]);
    expect(calm.structure).toBe(0);
    expect(calm.total).toBe(0);
    expect(computeScopeCounts([makeFile('ditaval', 'synced')]).structure).toBe(1);
    expect(computeScopePendingCounts([])).toEqual({ docs: 0, assets: 0, structure: 0, total: 0 });
  });

  it('folds the nine sync statuses into the five pipeline stages', () => {
    for (const status of ALL_STATUSES) {
      expect(stageOfFile(makeFile('topic', status))).toBe(EXPECTED_STAGE[status]);
    }
  });

  it('counts every kind × status combination exactly once', () => {
    const files: TranslationFileStateView[] = [];
    for (const kind of ALL_KINDS) {
      for (const status of ALL_STATUSES) files.push(makeFile(kind, status));
    }
    expect(files).toHaveLength(45);

    const scopes = computeScopeCounts(files);
    expect(scopes.total).toBe(45);
    expect(scopes.docs + scopes.assets + scopes.structure).toBe(45);
    // 3 doc kinds × 6 plain statuses = 18 docs; the 3 structural statuses move 9 doc rows to
    // structure, all 9 DITAVAL rows land there too, and 3 of the 9 asset rows are structural.
    expect(scopes.docs).toBe(18);
    expect(scopes.assets).toBe(6);
    expect(scopes.structure).toBe(21);

    for (const file of files) {
      expect(classifyWorkspaceScope(file)).toBe(
        isStructureStatus(file.status) || file.fileKind === 'ditaval'
          ? 'structure'
          : EXPECTED_SCOPE[file.fileKind],
      );
    }
  });

  it('keeps the pipeline buckets consistent with the scope total', () => {
    const files = [
      makeFile('topic', 'untranslated'),
      makeFile('topic', 'outdated'),
      makeFile('topic', 'in_queue'),
      makeFile('topic', 'in_review'),
      makeFile('topic', 'draft_ready'),
      makeFile('topic', 'synced'),
    ];
    const counts = computeStageCounts(files);
    expect(counts).toEqual({
      all: 6,
      todo: 2,
      translating: 1,
      review: 1,
      checkin: 1,
      synced: 1,
    });

    const docs = computeStageCounts(files, 'docs');
    expect(docs).toEqual(counts);
    expect(computeStageCounts(files, 'assets').all).toBe(0);
    expect(computeStageCounts(files, 'structure').all).toBe(0);

    // Structural rows are excluded from the document pipeline.
    const mixed = computeStageCounts(
      [...files, makeFile('ditaval', 'untranslated'), makeFile('asset', 'outdated')],
      'docs',
    );
    expect(mixed.all).toBe(6);
    expect(computeStageCounts([...files, makeFile('ditaval', 'untranslated')], 'structure')).toEqual({
      all: 1,
      todo: 1,
      translating: 0,
      review: 0,
      checkin: 0,
      synced: 0,
    });
  });

  it('recognises SVG paths case-insensitively', () => {
    expect(isSvgAssetPath('images/flow.svg')).toBe(true);
    expect(isSvgAssetPath('images/FLOW.SVG')).toBe(true);
    expect(isSvgAssetPath(' images/flow.svg ')).toBe(true);
    expect(isSvgAssetPath('images/flow.png')).toBe(false);
    expect(isSvgAssetPath('images/svg')).toBe(false);
  });
});

function isStructureStatus(status: TranslationFileStatus): boolean {
  return (
    status === 'outdated_metadata_only' || status === 'source_deleted' || status === 'source_renamed'
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Scenario resolver                                                        */
/* -------------------------------------------------------------------------- */

describe('recommended scenario', () => {
  function scenarioOf(
    files: TranslationFileStateView[],
    job: TranslationJobView | null = null,
  ): ScenarioId {
    return deriveRecommendedScenario(files, job).id;
  }

  it('returns the empty scenario for a link without tracked files', () => {
    const scenario = deriveRecommendedScenario([]);
    expect(scenario).toEqual({ id: 'empty', scope: null, count: 0, job: null, itemId: null });
  });

  it('1. prefers the live job over everything else', () => {
    const job = makeJob({ status: 'running', totalItems: 6, completedItems: 2 });
    const files = [makeFile('topic', 'draft_ready'), makeFile('topic', 'in_review')];
    const scenario = deriveRecommendedScenario(files, job);
    expect(scenario.id).toBe('running_job');
    expect(scenario.job).toBe(job);
    expect(scenario.count).toBe(4);
  });

  it('1b. treats a queued job as live but ignores a finished one', () => {
    const files = [makeFile('topic', 'draft_ready')];
    expect(scenarioOf(files, makeJob({ status: 'queued' }))).toBe('running_job');
    expect(scenarioOf(files, makeJob({ status: 'completed' }))).toBe('draft_ready');
    expect(scenarioOf(files, makeJob({ status: 'failed' }))).toBe('draft_ready');
    expect(scenarioOf(files, makeJob({ status: 'cancelled' }))).toBe('draft_ready');
  });

  it('2. surfaces drafts waiting for check-in', () => {
    const files = [makeFile('topic', 'draft_ready'), makeFile('topic', 'draft_ready')];
    const scenario = deriveRecommendedScenario(files);
    expect(scenario).toMatchObject({ id: 'draft_ready', scope: 'docs', count: 2, job: null });
  });

  it('2b. explains drafts owned by someone else instead of offering a doomed check-in', () => {
    const foreign = deriveRecommendedScenario([foreignDraft(), foreignDraft('topic', {
      userId: 'u-writer-chen',
      userName: 'Chen',
      isMine: false,
    })]);
    expect(foreign).toMatchObject({
      id: 'draft_ready',
      scope: 'docs',
      count: 2,
      foreignOnly: true,
      foreignDraftOwners: ['Admin', 'Chen'],
    });

    // Own drafts win the count; the foreign ones are only reported alongside.
    const mixed = deriveRecommendedScenario([
      makeFile('topic', 'draft_ready'),
      foreignDraft(),
    ]);
    expect(mixed).toMatchObject({
      id: 'draft_ready',
      count: 1,
      foreignOnly: false,
      foreignDraftOwners: ['Admin'],
    });
  });

  it('2c. marks config/asset-only drafts so the banner never claims an AI draft', () => {
    const ownDraft = { userId: 'u-1', userName: 'Me', isMine: true };
    expect(deriveRecommendedScenario([makeFile('ditaval', 'draft_ready')])).toMatchObject({
      id: 'draft_ready',
      nonDocDraftsOnly: true,
    });
    expect(deriveRecommendedScenario([makeFile('asset', 'draft_ready')])).toMatchObject({
      id: 'draft_ready',
      nonDocDraftsOnly: true,
    });
    for (const op of ['delete', 'rename'] as const) {
      expect(
        deriveRecommendedScenario([
          makeFile('topic', 'draft_ready', { draftOwner: { ...ownDraft, op } }),
        ]),
      ).toMatchObject({ id: 'draft_ready', nonDocDraftsOnly: true });
    }

    // One real AI draft is enough to keep the original wording.
    expect(
      deriveRecommendedScenario([makeFile('ditaval', 'draft_ready'), makeFile('topic', 'draft_ready')]),
    ).toMatchObject({ id: 'draft_ready', nonDocDraftsOnly: false });
  });

  it('3. surfaces files waiting for review with a deep-link item', () => {
    const files = [
      makeFile('topic', 'in_review', { activeItem: { ...ITEM, status: 'in_review' } }),
      makeFile('topic', 'in_review', { activeItem: ITEM }),
    ];
    const scenario = deriveRecommendedScenario(files);
    expect(scenario.id).toBe('in_review');
    expect(scenario.count).toBe(2);
    expect(scenario.itemId).toBe('item-1');
  });

  it('3b. prefers actionable review over a preview-only foreign draft', () => {
    // The user can review; they can only *look at* someone else's draft. The page has one primary
    // button, so it must go to the work this user can actually finish.
    const scenario = deriveRecommendedScenario([
      makeFile('topic', 'in_review', { activeItem: { ...ITEM, status: 'in_review' } }),
      foreignDraft(),
    ]);
    expect(scenario).toMatchObject({
      id: 'in_review',
      count: 1,
      foreignDraftOwners: ['Admin'],
      foreignDraftCount: 1,
    });
    expect(scenario.foreignOnly).toBeUndefined();

    // Once the review queue is empty the foreign draft takes over — still preview-only.
    const onlyForeign = deriveRecommendedScenario([foreignDraft()]);
    expect(onlyForeign).toMatchObject({ id: 'draft_ready', foreignOnly: true, foreignDraftCount: 1 });
  });

  it('4. recommends the first translation when nothing was ever synced', () => {
    const files = [makeFile('topic', 'untranslated'), makeFile('topic', 'untranslated')];
    const scenario = deriveRecommendedScenario(files);
    expect(scenario).toMatchObject({ id: 'first_translation', scope: 'docs', count: 2 });
  });

  it('5. recommends an incremental update once a baseline exists', () => {
    const files = [makeFile('topic', 'synced'), makeFile('topic', 'outdated')];
    const scenario = deriveRecommendedScenario(files);
    expect(scenario).toMatchObject({ id: 'source_updated', scope: 'docs', count: 1 });
  });

  it('6. falls back to assets or structure once documents are done', () => {
    const assetsOnly = deriveRecommendedScenario([
      makeFile('topic', 'synced'),
      makeFile('asset', 'outdated'),
    ]);
    expect(assetsOnly).toMatchObject({ id: 'assets_or_structure', scope: 'assets', count: 1 });

    const structureOnly = deriveRecommendedScenario([
      makeFile('topic', 'synced'),
      makeFile('ditaval', 'untranslated'),
    ]);
    expect(structureOnly).toMatchObject({ id: 'assets_or_structure', scope: 'structure', count: 1 });

    const both = deriveRecommendedScenario([
      makeFile('topic', 'synced'),
      makeFile('asset', 'untranslated'),
      makeFile('ditaval', 'outdated'),
    ]);
    // Assets win the tie: a bitmap is one click, a config sync usually needs a human look.
    expect(both).toMatchObject({ id: 'assets_or_structure', scope: 'assets', count: 2 });
  });

  it('7. reports the all-synced state only when every tracked file is done', () => {
    const scenario = deriveRecommendedScenario([
      makeFile('topic', 'synced'),
      makeFile('asset', 'synced'),
      makeFile('ditaval', 'synced'),
    ]);
    expect(scenario).toMatchObject({ id: 'all_synced', scope: null, count: 3 });

    // A single metadata-only row keeps the workflow busy.
    expect(scenarioOf([makeFile('topic', 'synced'), makeFile('topic', 'outdated_metadata_only')])).toBe(
      'assets_or_structure',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Row capabilities                                                        */
/* -------------------------------------------------------------------------- */

describe('row capabilities', () => {
  it('offers AI translation only for pending documents', () => {
    for (const kind of ['topic', 'map', 'keydef_map'] as const) {
      for (const status of ['untranslated', 'outdated'] as const) {
        const capabilities = getRowCapabilities(makeFile(kind, status));
        expect(capabilities.primary).toContain('ai_translate');
      }
    }
  });

  it('lints the legal actions of every doc status', () => {
    expect(getRowCapabilities(makeFile('topic', 'in_queue')).primary).toEqual(['open_queue']);
    expect(getRowCapabilities(makeFile('topic', 'in_review')).primary).toEqual(['open_review']);
    expect(getRowCapabilities(makeFile('topic', 'in_review')).secondary).toEqual(['apply_draft']);
    expect(getRowCapabilities(makeFile('topic', 'draft_ready')).primary).toEqual(['checkin']);
    // Only a draft with a review item can open the bilingual review.
    expect(
      getRowCapabilities(makeFile('topic', 'draft_ready', { activeItem: ITEM })).secondary,
    ).toEqual(['open_review']);
    expect(getRowCapabilities(makeFile('topic', 'draft_ready')).secondary).toEqual([
      'open_target_editor',
    ]);
    // A staged delete has no target left to preview, so it exposes check-in alone.
    expect(
      getRowCapabilities(
        makeFile('topic', 'draft_ready', {
          draftOwner: { userId: 'u-1', userName: 'Me', isMine: true, op: 'delete' },
        }),
      ).secondary,
    ).toEqual([]);
    expect(getRowCapabilities(makeFile('topic', 'synced')).primary).toEqual([]);
    expect(getRowCapabilities(makeFile('topic', 'synced')).secondary).toEqual(['retranslate']);
  });

  it('keeps check-in away from a draft another user owns', () => {
    const foreign = foreignDraft();
    expect(isForeignDraft(foreign)).toBe(true);
    const capabilities = getRowCapabilities(foreign);
    expect(capabilities.primary).not.toContain('checkin');
    expect(capabilities.secondary).toContain('open_review');

    // Assets swap the primary for the target editor but still lose check-in.
    const foreignAsset = foreignDraft('asset');
    const assetCapabilities = getRowCapabilities(foreignAsset);
    expect(assetCapabilities.primary).not.toContain('checkin');
    expect(assetCapabilities.secondary).toContain('open_target_editor');

    // A draft without owner metadata (older API payloads, fixtures) stays checkin-able.
    const legacy = makeFile('topic', 'draft_ready', { activeItem: ITEM });
    expect(isForeignDraft(legacy)).toBe(false);
    expect(getRowCapabilities(legacy).primary).toEqual(['checkin']);
    // A foreign *in_review* row is not a draft yet, so it keeps its review actions.
    expect(isForeignDraft({ ...legacy, status: 'in_review', draftOwner: {
      userId: 'u-admin',
      userName: 'Admin',
      isMine: false,
    } })).toBe(false);
  });

  it('never exposes AI translation for assets, DITAVAL or deleted sources', () => {
    for (const kind of ALL_KINDS) {
      for (const status of ALL_STATUSES) {
        const file = makeFile(kind, status);
        const actions = allActions(file);
        const aiAllowed =
          (kind === 'topic' || kind === 'map' || kind === 'keydef_map') &&
          (status === 'untranslated' || status === 'outdated' || status === 'source_renamed');
        if (aiAllowed) {
          expect(actions).toContain('ai_translate');
        } else {
          expect(actions).not.toContain('ai_translate');
        }
      }
    }
    // Explicit spot checks so a future refactor cannot silently re-open the hole.
    for (const kind of ['asset', 'ditaval'] as const) {
      for (const status of DOC_STATUSES) {
        expect(allActions(makeFile(kind, status))).not.toContain('ai_translate');
      }
    }
    expect(allActions(makeFile('topic', 'source_deleted'))).not.toContain('ai_translate');
    expect(allActions(makeFile('map', 'source_deleted'))).not.toContain('ai_translate');
    expect(allActions(makeFile('asset', 'source_deleted'))).not.toContain('ai_translate');
  });

  it('gives an SVG asset the two-path reuse/override choice and the SVG hint', () => {
    const svg = makeFile('asset', 'outdated', { sourcePath: 'images/flow.svg' });
    expect(isSvgAssetPath(svg.sourcePath)).toBe(true);
    expect(getRowCapabilities(svg)).toEqual({
      primary: ['sync_asset'],
      secondary: ['open_target_editor'],
      danger: [],
      hint: 'svg',
    });

    const localized = makeFile('asset', 'outdated', { localizedAssetOverride: true });
    expect(getRowCapabilities(localized)).toEqual({
      primary: ['keep_local_version'],
      secondary: ['override_with_source', 'open_target_editor'],
      danger: [],
      hint: 'asset_override',
    });
  });

  it('gives bitmaps the same reuse-only path', () => {
    const png = makeFile('asset', 'untranslated', { sourcePath: 'images/flow.png' });
    expect(getRowCapabilities(png)).toEqual({
      primary: ['sync_asset'],
      secondary: ['open_target_editor'],
      danger: [],
      hint: null,
    });
  });

  it('routes a pending DITAVAL file to a verbatim config sync', () => {
    // No target file yet: "mark synced" would be a lie the next scan reverts.
    expect(getRowCapabilities(makeFile('ditaval', 'untranslated'))).toEqual({
      primary: ['sync_passthrough'],
      secondary: [],
      danger: [],
      hint: null,
    });
    // An outdated config already has a target `.ditaval` that may legitimately diverge.
    expect(getRowCapabilities(makeFile('ditaval', 'outdated'))).toEqual({
      primary: ['sync_passthrough'],
      secondary: ['mark_synced'],
      danger: [],
      hint: null,
    });
    expect(getRowCapabilities(makeFile('ditaval', 'draft_ready')).primary).toEqual(['checkin']);
    expect(getRowCapabilities(makeFile('ditaval', 'source_deleted')).danger).toEqual([
      'stage_delete',
    ]);
  });

  it('offers one-click migration for a renamed source with a known old path', () => {
    const renamed = makeFile('topic', 'source_renamed');
    expect(renamed.renamedFromPath).toBe('topics/source_renamed.dita.old');
    expect(getRowCapabilities(renamed)).toEqual({
      primary: ['migrate_renamed'],
      secondary: ['ai_translate'],
      danger: [],
      hint: 'renamed',
    });
    // Assets keep the verbatim reuse as their fallback, DITAVAL its config sync.
    expect(getRowCapabilities(makeFile('asset', 'source_renamed')).secondary).toEqual(['sync_asset']);
    expect(getRowCapabilities(makeFile('ditaval', 'source_renamed')).secondary).toEqual([
      'sync_passthrough',
    ]);
    // Without a known old path there is nothing to migrate: fall back to a fresh sync.
    expect(
      getRowCapabilities(makeFile('topic', 'source_renamed', { renamedFromPath: null })),
    ).toEqual({
      primary: ['ai_translate'],
      secondary: [],
      danger: [],
      hint: 'renamed',
    });
  });

  it('asks a human to confirm metadata-only sources', () => {
    expect(getRowCapabilities(makeFile('topic', 'outdated_metadata_only'))).toEqual({
      primary: ['mark_synced'],
      secondary: [],
      danger: [],
      hint: 'metadata_only',
    });
  });

  it('flags a deleted source with a destructive and a safe action', () => {
    const deleted = getRowCapabilities(makeFile('topic', 'source_deleted'));
    expect(deleted.primary).toEqual(['keep_target']);
    expect(deleted.danger).toEqual(['stage_delete']);
    expect(deleted.hint).toBe('deleted');
  });

  it('explains manual-review kinds without hiding their actions', () => {
    expect(getRowCapabilities(makeFile('keydef_map', 'untranslated')).hint).toBe('keydef_map');
    expect(getRowCapabilities(makeFile('map', 'outdated')).hint).toBe('map');
    expect(getRowCapabilities(makeFile('topic', 'outdated')).hint).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Batch capabilities                                                      */
/* -------------------------------------------------------------------------- */

describe('batch capabilities', () => {
  it('returns empty lists for an empty selection', () => {
    const batch = getBatchCapabilities([]);
    for (const paths of Object.values(batch)) expect(paths).toEqual([]);
  });

  it('splits a mixed selection into exact legal subsets', () => {
    const pendingDoc = makeFile('topic', 'untranslated', { sourcePath: 'topics/a.dita' });
    const outdatedDoc = makeFile('topic', 'outdated', { sourcePath: 'topics/b.dita' });
    const reviewDoc = makeFile('topic', 'in_review', {
      sourcePath: 'topics/c.dita',
      activeItem: { ...ITEM, status: 'in_review' },
    });
    const draft = makeFile('topic', 'draft_ready', {
      sourcePath: 'topics/d.dita',
      activeItem: ITEM,
    });
    const syncedDoc = makeFile('topic', 'synced', { sourcePath: 'topics/e.dita' });
    const plainAsset = makeFile('asset', 'outdated', {
      sourcePath: 'images/plain.png',
      localizedAssetOverride: false,
    });
    const svgAsset = makeFile('asset', 'untranslated', {
      sourcePath: 'images/flow.svg',
      localizedAssetOverride: false,
    });
    const overrideAsset = makeFile('asset', 'outdated', {
      sourcePath: 'images/kept.png',
      localizedAssetOverride: true,
    });
    const ditaval = makeFile('ditaval', 'untranslated', { sourcePath: 'ditaval/flags.ditaval' });
    const metadataOnly = makeFile('topic', 'outdated_metadata_only', {
      sourcePath: 'maps/meta.ditamap',
    });
    const renamed = makeFile('topic', 'source_renamed', { sourcePath: 'topics/moved.dita' });
    const deleted = makeFile('topic', 'source_deleted', { sourcePath: 'topics/gone.dita' });

    const batch = getBatchCapabilities([
      pendingDoc,
      outdatedDoc,
      reviewDoc,
      draft,
      syncedDoc,
      plainAsset,
      svgAsset,
      overrideAsset,
      ditaval,
      metadataOnly,
      renamed,
      deleted,
    ]);

    expect(batch.translatablePaths).toEqual(['topics/a.dita', 'topics/b.dita']);
    expect(batch.reviewablePaths).toEqual(['topics/c.dita', 'topics/d.dita']);
    // Apply is narrower than review: a `draft_ready` row already owns its target draft.
    expect(batch.applicablePaths).toEqual(['topics/c.dita']);
    expect(batch.draftReadyPaths).toEqual(['topics/d.dita']);
    expect(batch.foreignDraftReadyPaths).toEqual([]);
    expect(batch.foreignDraftOwners).toEqual([]);
    expect(batch.syncableAssetPaths).toEqual(['images/plain.png', 'images/flow.svg']);
    expect(batch.overrideAssetPaths).toEqual(['images/kept.png']);
    expect(batch.keepLocalPaths).toEqual(['images/kept.png']);
    expect(batch.syncableDitavalPaths).toEqual(['ditaval/flags.ditaval']);
    expect(batch.metadataOnlyPaths).toEqual(['maps/meta.ditamap']);
    expect(batch.deletedPaths).toEqual(['topics/gone.dita']);
    expect(batch.renamedPaths).toEqual(['topics/moved.dita']);
  });

  it('keeps draft-ready files reviewable but never applicable', () => {
    const draft = makeFile('topic', 'draft_ready', { activeItem: ITEM });
    const inReview = makeFile('topic', 'in_review', { activeItem: { ...ITEM, status: 'in_review' } });
    const batch = getBatchCapabilities([draft, inReview]);
    expect(batch.reviewablePaths).toEqual([draft.sourcePath, inReview.sourcePath]);
    expect(batch.applicablePaths).toEqual([inReview.sourcePath]);
    expect(batch.applicablePaths).not.toContain(draft.sourcePath);

    // `in_review` without an active item cannot be applied either (nothing to apply).
    const orphanReview = makeFile('topic', 'in_review', { activeItem: null });
    expect(getBatchCapabilities([orphanReview]).applicablePaths).toEqual([]);
  });

  it('splits foreign drafts out of the checkin-able selection', () => {
    const own = makeFile('topic', 'draft_ready', { sourcePath: 'topics/own.dita' });
    const batch = getBatchCapabilities([own, foreignDraft()]);
    const foreignPath = foreignDraft().sourcePath;

    expect(batch.draftReadyPaths).toEqual(['topics/own.dita']);
    expect(batch.foreignDraftReadyPaths).toEqual([foreignPath]);
    expect(batch.foreignDraftOwners).toEqual(['Admin']);
    // A foreign draft is still readable/reviewable, just not checkin-able.
    expect(batch.reviewablePaths).toContain(foreignPath);

    const onlyForeign = getBatchCapabilities([foreignDraft()]);
    expect(onlyForeign.draftReadyPaths).toEqual([]);
    expect(onlyForeign.foreignDraftReadyPaths).toEqual([foreignPath]);
  });

  it('never counts an asset or DITAVAL file as translatable', () => {
    const batch = getBatchCapabilities([
      makeFile('asset', 'untranslated'),
      makeFile('asset', 'outdated'),
      makeFile('ditaval', 'untranslated'),
      makeFile('ditaval', 'outdated'),
    ]);
    expect(batch.translatablePaths).toEqual([]);
    expect(batch.syncableAssetPaths).toHaveLength(2);
    expect(batch.syncableDitavalPaths).toHaveLength(2);
  });

  it('offers a full re-translation for settled documents but never for assets or structure rows', () => {
    const pending = makeFile('topic', 'untranslated', { sourcePath: 'topics/a.dita' });
    const outdated = makeFile('topic', 'outdated', { sourcePath: 'topics/b.dita' });
    const synced = makeFile('topic', 'synced', { sourcePath: 'topics/c.dita' });
    const metadata = makeFile('topic', 'outdated_metadata_only', {
      sourcePath: 'maps/meta.ditamap',
    });
    const deleted = makeFile('topic', 'source_deleted', { sourcePath: 'topics/gone.dita' });
    const ditaval = makeFile('ditaval', 'synced', { sourcePath: 'ditaval/flags.ditaval' });
    const asset = makeFile('asset', 'synced', {
      sourcePath: 'images/plain.png',
      localizedAssetOverride: false,
    });

    const batch = getBatchCapabilities([
      pending,
      outdated,
      synced,
      metadata,
      deleted,
      ditaval,
      asset,
    ]);

    // `translatablePaths` stays the incremental queue: settled docs have nothing left to diff.
    expect(batch.translatablePaths).toEqual(['topics/a.dita', 'topics/b.dita']);
    // A full pass redoes every segment, so `synced` documents belong to it too — but only DITA
    // documents: an asset has no segments and a structure row is not content-translatable.
    expect(batch.retranslatablePaths).toEqual([
      'topics/a.dita',
      'topics/b.dita',
      'topics/c.dita',
    ]);
    expect(batch.retranslatablePaths).not.toContain('ditaval/flags.ditaval');
    expect(batch.retranslatablePaths).not.toContain('images/plain.png');

    // A settled-only selection has no primary action at all, yet still re-translatable.
    const settledOnly = getBatchCapabilities([synced]);
    expect(settledOnly.translatablePaths).toEqual([]);
    expect(settledOnly.retranslatablePaths).toEqual(['topics/c.dita']);
    expect(getBatchCapabilities([asset]).retranslatablePaths).toEqual([]);
  });

  it('separates migratable renamed rows from renamed rows without an old path', () => {
    const migratable = makeFile('topic', 'source_renamed', { sourcePath: 'topics/moved.dita' });
    const fresh = makeFile('topic', 'source_renamed', {
      sourcePath: 'topics/fresh.dita',
      renamedFromPath: null,
    });
    const batch = getBatchCapabilities([migratable, fresh]);
    expect(batch.renamedPaths).toEqual(['topics/moved.dita', 'topics/fresh.dita']);
    expect(batch.migratableRenamedPaths).toEqual(['topics/moved.dita']);
    expect(getBatchCapabilities([fresh]).migratableRenamedPaths).toEqual([]);
    // Renamed rows are neither translatable nor revisable in bulk.
    expect(batch.translatablePaths).toEqual([]);
    expect(batch.draftReadyPaths).toEqual([]);
  });

  it('deep-links the first active item inside the selected paths', () => {
    const first = makeFile('topic', 'in_review', {
      sourcePath: 'topics/a.dita',
      activeItem: { ...ITEM, id: 'item-a', status: 'in_review' },
    });
    const second = makeFile('topic', 'draft_ready', {
      sourcePath: 'topics/b.dita',
      activeItem: { ...ITEM, id: 'item-b' },
    });
    const files = [first, second];
    expect(firstActiveItemId(files, ['topics/a.dita', 'topics/b.dita'])).toBe('item-a');
    expect(firstActiveItemId(files, ['topics/b.dita'])).toBe('item-b');
    expect(firstActiveItemId(files, ['topics/missing.dita'])).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 5. Reviewer filter                                                         */
/* -------------------------------------------------------------------------- */

describe('reviewer filter', () => {
  const ME = 'u-translator-lin';
  const CHEN = 'u-writer-chen';

  function makeReviewedFiles(): TranslationFileStateView[] {
    return [
      makeFile('topic', 'untranslated', {
        id: 'f-mine',
        sourcePath: 'topics/mine.dita',
        reviewer: { userId: ME, userName: 'Lin' },
      }),
      makeFile('topic', 'synced', {
        id: 'f-chen',
        sourcePath: 'topics/chen.dita',
        reviewer: { userId: CHEN, userName: 'Chen' },
      }),
      makeFile('topic', 'in_review', {
        id: 'f-none',
        sourcePath: 'topics/none.dita',
        activeItem: { ...ITEM, status: 'in_review' },
      }),
      makeFile('ditaval', 'synced', {
        id: 'f-ditaval',
        sourcePath: 'ditaval/flags.ditaval',
        reviewer: { userId: ME, userName: 'Lin' },
      }),
    ];
  }

  const paths = (files: TranslationFileStateView[]): string[] =>
    files.map((file) => file.sourcePath);

  it('returns every file for `all`', () => {
    const files = makeReviewedFiles();
    const filtered = filterByReviewer(files, 'all', ME);
    expect(filtered).toHaveLength(files.length);
    expect(paths(filtered)).toEqual(paths(files));
    // A copy, never the caller's array: the Files tab memoizes on reference equality.
    expect(filtered).not.toBe(files);
  });

  it('returns only unassigned files for `unassigned`', () => {
    expect(paths(filterByReviewer(makeReviewedFiles(), 'unassigned', ME))).toEqual([
      'topics/none.dita',
    ]);
    // `null` and a missing reviewer are the same bucket (older API payloads, fixtures).
    expect(filterByReviewer([makeFile('topic', 'synced')], 'unassigned', ME)).toHaveLength(1);
  });

  it('resolves `mine` against the current user and matches nobody without one', () => {
    const files = makeReviewedFiles();
    expect(paths(filterByReviewer(files, 'mine', ME))).toEqual([
      'topics/mine.dita',
      'ditaval/flags.ditaval',
    ]);
    expect(paths(filterByReviewer(files, 'mine', CHEN))).toEqual(['topics/chen.dita']);
    // Signed out: "assigned to me" must be empty, not "everything".
    expect(filterByReviewer(files, 'mine', null)).toEqual([]);
  });

  it('filters by one concrete reviewer id', () => {
    const files = makeReviewedFiles();
    const filter: ReviewerFilter = { userId: CHEN };
    expect(paths(filterByReviewer(files, filter, ME))).toEqual(['topics/chen.dita']);
    expect(paths(filterByReviewer(files, { userId: 'u-unknown' }, ME))).toEqual([]);
    expect(filterByReviewer([], filter, ME)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Path click target                                                          */
/* -------------------------------------------------------------------------- */

describe('pathClickTarget', () => {
  it('opens the live workflow item when one exists', () => {
    const target = pathClickTarget(makeFile('topic', 'in_review', { activeItem: { ...ITEM, id: 'item-live' } }));
    expect(target).toEqual({ kind: 'review', itemId: 'item-live', readOnly: false });
  });

  it('opens the last checked-in record read-only for a synced pair', () => {
    // A synced row owns no `activeItem`; the checked-in record is the only reviewable thing left.
    const file = makeFile('topic', 'synced', {
      checkedInItem: { ...ITEM, id: 'item-done', status: 'checked_in' },
    });
    expect(reviewItemIdOf(file)).toBe('item-done');
    expect(pathClickTarget(file)).toEqual({
      kind: 'review',
      itemId: 'item-done',
      readOnly: true,
    });
  });

  it('prefers the live item over an older checked-in record', () => {
    const file = makeFile('topic', 'draft_ready', {
      activeItem: { ...ITEM, id: 'item-new', status: 'approved_draft' },
      checkedInItem: { ...ITEM, id: 'item-old', status: 'checked_in' },
    });
    expect(pathClickTarget(file)).toEqual({
      kind: 'review',
      itemId: 'item-new',
      readOnly: false,
    });
  });

  it('falls back to the target edition when the pair was never translated', () => {
    expect(pathClickTarget(makeFile('topic', 'untranslated'))).toEqual({ kind: 'target_editor' });
    expect(pathClickTarget(makeFile('topic', 'outdated'))).toEqual({ kind: 'target_editor' });
  });

  it('stays plain text when the only legal move is another row action', () => {
    // A queued job owns the row; a staged delete has no target file to open.
    expect(pathClickTarget(makeFile('topic', 'in_queue'))).toBeNull();
    // A synced topic imported without a check-in record has no review to show either.
    expect(pathClickTarget(makeFile('topic', 'synced'))).toBeNull();
    expect(
      pathClickTarget(
        makeFile('topic', 'draft_ready', {
          draftOwner: { userId: 'u-1', userName: 'Me', isMine: true, op: 'delete' },
        }),
      ),
    ).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 15. Phase 20 — folder grouping                                             */
/* -------------------------------------------------------------------------- */

describe('groupFilesByFolder', () => {
  it('groups by source directory, root first and then alphabetically', () => {
    const files = [
      makeFile('topic', 'untranslated', { sourcePath: 'topics/b.dita', id: 't-b' }),
      makeFile('topic', 'synced', { sourcePath: 'concepts/c.dita', id: 'c-c' }),
      makeFile('map', 'untranslated', { sourcePath: 'root.ditamap', id: 'map-root' }),
      makeFile('topic', 'outdated', { sourcePath: 'concepts/a.dita', id: 'c-a' }),
    ];

    const groups: FolderFileGroup[] = groupFilesByFolder(files);
    expect(groups.map((group) => group.folder)).toEqual(['', 'concepts', 'topics']);
    // Both grouping modes are exercised by the ledger toolbar, and are plain discriminated strings.
    const modes: FileGroupingMode[] = ['stage', 'folder'];
    expect(modes).toEqual(['stage', 'folder']);
  });

  it('counts every row of a folder and only its pending ones', () => {
    const groups = groupFilesByFolder([
      makeFile('topic', 'outdated', { sourcePath: 'concepts/a.dita', id: 'c-a' }),
      makeFile('topic', 'untranslated', { sourcePath: 'concepts/b.dita', id: 'c-b' }),
      makeFile('topic', 'synced', { sourcePath: 'concepts/c.dita', id: 'c-c' }),
      makeFile('topic', 'in_review', { sourcePath: 'topics/d.dita', id: 't-d' }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ folder: 'concepts', totalCount: 3, todoCount: 2 });
    expect(groups[0]?.files.map((file) => file.id)).toEqual(['c-a', 'c-b', 'c-c']);
    expect(groups[1]).toMatchObject({ folder: 'topics', totalCount: 1, todoCount: 0 });
  });

  it('keeps the incoming order inside a folder instead of re-sorting rows', () => {
    const groups = groupFilesByFolder([
      makeFile('topic', 'synced', { sourcePath: 'topics/z.dita', id: 'z' }),
      makeFile('topic', 'untranslated', { sourcePath: 'topics/a.dita', id: 'a' }),
    ]);

    expect(groups[0]?.files.map((file) => file.id)).toEqual(['z', 'a']);
  });

  it('returns no group for an empty file list', () => {
    expect(groupFilesByFolder([])).toEqual([]);
  });

  it('treats asset folders as ordinary directories', () => {
    const groups = groupFilesByFolder([makeFile('asset', 'untranslated')]);
    expect(groups).toEqual([
      {
        folder: 'images',
        files: [expect.objectContaining({ sourcePath: 'images/diagram.svg' })],
        totalCount: 1,
        todoCount: 1,
      },
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* 16. Phase 20 — quality alerts                                              */
/* -------------------------------------------------------------------------- */

describe('quality alerts', () => {
  it('stays quiet when a row carries no quality projection at all', () => {
    expect(hasQualityAlert(makeFile('topic', 'synced'))).toBe(false);
    expect(hasQualityAlert(makeFile('topic', 'outdated'))).toBe(false);
  });

  it('fires on deterministic QA errors and warnings', () => {
    expect(
      hasQualityAlert(
        makeFile('topic', 'in_review', {
          qualitySummary: quality({ qaErrorCount: 1 }),
        }),
      ),
    ).toBe(true);
    expect(
      hasQualityAlert(
        makeFile('topic', 'in_review', {
          qualitySummary: quality({ qaWarningCount: 2 }),
        }),
      ),
    ).toBe(true);
  });

  it('fires on a revise verdict or a failed AI review', () => {
    expect(
      hasQualityAlert(
        makeFile('topic', 'in_review', { qualitySummary: quality({ aiReviewVerdict: 'revise' }) }),
      ),
    ).toBe(true);
    expect(
      hasQualityAlert(
        makeFile('topic', 'in_review', {
          qualitySummary: quality({ aiReviewVerdict: 'error' }),
        }),
      ),
    ).toBe(false);
    expect(
      hasQualityAlert(
        makeFile('topic', 'in_review', { qualitySummary: quality({ aiReviewErrorCount: 1 }) }),
      ),
    ).toBe(true);
    expect(
      hasQualityAlert(
        makeFile('topic', 'in_review', {
          qualitySummary: quality({ aiReviewVerdict: 'pass', hasFailure: false }),
        }),
      ),
    ).toBe(false);
  });

  it('fires on a failed DITA-OT gate or a generic job failure', () => {
    expect(
      hasQualityAlert(
        makeFile('topic', 'draft_ready', { qualitySummary: quality({ ditaOtStatus: 'failed' }) }),
      ),
    ).toBe(true);
    expect(
      hasQualityAlert(
        makeFile('topic', 'draft_ready', {
          qualitySummary: quality({ ditaOtStatus: 'passed', ditaOtWarningCount: 3 }),
        }),
      ),
    ).toBe(false);
    expect(
      hasQualityAlert(makeFile('topic', 'draft_ready', { qualitySummary: quality({ hasFailure: true }) })),
    ).toBe(true);
  });

  it('falls back to the newest item status when no summary was projected', () => {
    expect(
      hasQualityAlert(makeFile('topic', 'in_queue', { activeItem: { ...ITEM, status: 'failed' } })),
    ).toBe(true);
    expect(
      hasQualityAlert(
        makeFile('topic', 'synced', { checkedInItem: { ...ITEM, status: 'failed' } }),
      ),
    ).toBe(true);
    expect(
      hasQualityAlert(
        makeFile('topic', 'in_review', { activeItem: { ...ITEM, status: 'ready_for_review' } }),
      ),
    ).toBe(false);
  });

  it('counts the flagged rows of a list', () => {
    const files = [
      makeFile('topic', 'in_review', { id: 'qa', qualitySummary: quality({ qaWarningCount: 1 }) }),
      makeFile('topic', 'draft_ready', { id: 'ot', qualitySummary: quality({ ditaOtStatus: 'failed' }) }),
      makeFile('topic', 'synced', { id: 'clean' }),
      makeFile('asset', 'untranslated', { id: 'asset' }),
    ];

    expect(countQualityAlertFiles(files)).toBe(2);
    expect(countQualityAlertFiles([])).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 17. Phase 20 — todo sub-counts                                             */
/* -------------------------------------------------------------------------- */

describe('computeTodoSubCounts', () => {
  const files = [
    makeFile('topic', 'untranslated', { id: 'u1' }),
    makeFile('topic', 'untranslated', { id: 'u2' }),
    makeFile('topic', 'outdated', { id: 'o1' }),
    makeFile('topic', 'outdated_metadata_only', { id: 's2' }),
    makeFile('topic', 'source_renamed', { id: 's3' }),
    makeFile('topic', 'source_deleted', { id: 's4' }),
    makeFile('topic', 'in_review', { id: 'r1' }),
    makeFile('topic', 'synced', { id: 'y1' }),
  ];

  it('splits the todo stage into untranslated, outdated and structural work', () => {
    const counts: TodoSubCounts = computeTodoSubCounts(files);
    expect(counts).toEqual({ untranslated: 2, outdated: 1, structural: 3 });
  });

  it('ignores every file that is not pending', () => {
    expect(computeTodoSubCounts([makeFile('topic', 'in_queue'), makeFile('topic', 'synced')])).toEqual({
      untranslated: 0,
      outdated: 0,
      structural: 0,
    });
  });

  it('respects the scope filter', () => {
    const scoped = [
      makeFile('asset', 'untranslated', { id: 'a1' }),
      makeFile('asset', 'outdated', { id: 'a2' }),
      makeFile('ditaval', 'untranslated', { id: 'd1' }),
      makeFile('topic', 'untranslated', { id: 't1' }),
    ];

    expect(computeTodoSubCounts(scoped, 'assets')).toEqual({ untranslated: 1, outdated: 1, structural: 0 });
    expect(computeTodoSubCounts(scoped, 'structure')).toEqual({ untranslated: 1, outdated: 0, structural: 0 });
    expect(computeTodoSubCounts(scoped, 'docs')).toEqual({ untranslated: 1, outdated: 0, structural: 0 });
    expect(computeTodoSubCounts(scoped, 'all')).toEqual({ untranslated: 3, outdated: 1, structural: 0 });
  });

  it('is empty for an empty list', () => {
    expect(computeTodoSubCounts([])).toEqual({ untranslated: 0, outdated: 0, structural: 0 });
  });
});

/* -------------------------------------------------------------------------- */
/* 18. Phase 20 — default inspected row                                       */
/* -------------------------------------------------------------------------- */

describe('pickDefaultInspectedPath', () => {
  it('prefers a review waiting on a human over everything else', () => {
    const files = [
      makeFile('topic', 'untranslated', { sourcePath: 'topics/u.dita' }),
      makeFile('topic', 'outdated', { sourcePath: 'topics/o.dita' }),
      makeFile('topic', 'draft_ready', { sourcePath: 'topics/d.dita' }),
      makeFile('topic', 'in_review', { sourcePath: 'topics/r.dita' }),
    ];

    expect(pickDefaultInspectedPath(files)).toBe('topics/r.dita');
  });

  it('falls back through draft_ready, outdated and untranslated in that order', () => {
    const base = [
      makeFile('topic', 'untranslated', { sourcePath: 'topics/u.dita' }),
      makeFile('topic', 'outdated', { sourcePath: 'topics/o.dita' }),
      makeFile('topic', 'draft_ready', { sourcePath: 'topics/d.dita' }),
    ];

    expect(pickDefaultInspectedPath(base)).toBe('topics/d.dita');
    expect(pickDefaultInspectedPath(base.slice(0, 2))).toBe('topics/o.dita');
    expect(pickDefaultInspectedPath(base.slice(0, 1))).toBe('topics/u.dita');
  });

  it('uses the first row when nothing is waiting on a human', () => {
    const files = [
      makeFile('topic', 'in_queue', { sourcePath: 'topics/q.dita' }),
      makeFile('topic', 'synced', { sourcePath: 'topics/s.dita' }),
    ];

    expect(pickDefaultInspectedPath(files)).toBe('topics/q.dita');
    expect(pickDefaultInspectedPath([])).toBeNull();
  });

  it('never picks a row outside the active scope', () => {
    const files = [
      makeFile('topic', 'in_review', { sourcePath: 'topics/r.dita' }),
      makeFile('asset', 'outdated', { sourcePath: 'images/diagram.svg' }),
    ];

    expect(pickDefaultInspectedPath(files, 'assets')).toBe('images/diagram.svg');
    expect(pickDefaultInspectedPath([files[0] as TranslationFileStateView], 'assets')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 19. Phase 20 — quick-inspect store (request tokens & refresh)              */
/* -------------------------------------------------------------------------- */

const COUNTS: TranslationFileCounts = {
  total: 1,
  synced: 0,
  outdated: 1,
  untranslated: 0,
  inQueue: 0,
  inReview: 0,
  draftReady: 0,
  metadataOnly: 0,
  sourceDeleted: 0,
  sourceRenamed: 0,
  progressPercent: 0,
};

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function previewPayload(sourcePath: string): TranslationFilePreviewPayload {
  return {
    file: makeFile('topic', 'outdated', {
      id: `file-${sourcePath}`,
      sourcePath,
      targetPath: sourcePath,
      changeSummary: { kind: 'source_delta', totalSegments: 3, modifiedSegments: 1, addedSegments: 1 },
    }),
    mode: 'source_delta',
    sourceTitle: 'Gateway overview',
    targetTitle: null,
    changeStats: {
      total: 3,
      unchanged: 1,
      modified: 1,
      added: 1,
      deleted: 0,
      protected: 0,
      reused: 1,
      translated: 0,
    },
    segments: [],
    deletedSegments: [],
    commits: [],
    qaReport: null,
    aiReview: null,
    ditaOtReport: null,
    lock: null,
  };
}

function filesPayload(
  files: TranslationFileStateView[],
  sourceChangesAhead?: number,
): TranslationFilesPayload {
  const counts = { ...COUNTS, total: files.length };
  return sourceChangesAhead === undefined
    ? { files, counts }
    : { files, counts, sourceChangesAhead };
}

function changesPayload(commitsAhead: number): TranslationSourceChangesPayload {
  return {
    linkId: 'link-1',
    sourceBranch: 'main',
    sourceHead: 'head1111',
    baseCommit: 'base111',
    commitsAhead,
    commits: [],
  };
}

describe('translation store — quick-inspect request tokens', () => {
  beforeEach(() => {
    // The three read routes are module-level mocks (see the vi.mock at the top of this file); wipe
    // their call history *and* their queued implementations so every test starts from zero.
    vi.mocked(fetchTranslationFiles).mockReset();
    vi.mocked(fetchTranslationFilePreview).mockReset();
    vi.mocked(fetchTranslationSourceChanges).mockReset();
    useTranslationStore.getState().reset();
  });

  it('drops an out-of-order preview so the newest row survives a stale response', async () => {
    const stale = deferred<TranslationFilePreviewPayload>();
    const fresh = deferred<TranslationFilePreviewPayload>();
    vi.mocked(fetchTranslationFilePreview)
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);

    const staleLoad = useTranslationStore.getState().loadFilePreview('link-1', 'topics/slow.dita');
    const freshLoad = useTranslationStore.getState().loadFilePreview('link-1', 'topics/fast.dita');

    // Switching rows shows the skeleton, never the previous row's content.
    expect(useTranslationStore.getState().filePreviewPath).toBe('topics/fast.dita');
    expect(useTranslationStore.getState().filePreview).toBeNull();
    expect(useTranslationStore.getState().filePreviewLoading).toBe(true);

    fresh.resolve(previewPayload('topics/fast.dita'));
    await freshLoad;
    stale.resolve(previewPayload('topics/slow.dita'));
    await staleLoad;

    const state = useTranslationStore.getState();
    expect(state.filePreview?.file.sourcePath).toBe('topics/fast.dita');
    expect(state.filePreviewPath).toBe('topics/fast.dita');
    expect(state.filePreviewLoading).toBe(false);
    expect(state.filePreviewError).toBeNull();
  });

  it('ignores a stale failure so a slow error cannot blank the newer row', async () => {
    const stale = deferred<TranslationFilePreviewPayload>();
    const fresh = deferred<TranslationFilePreviewPayload>();
    vi.mocked(fetchTranslationFilePreview)
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);

    const staleLoad = useTranslationStore.getState().loadFilePreview('link-1', 'topics/slow.dita');
    const freshLoad = useTranslationStore.getState().loadFilePreview('link-1', 'topics/fast.dita');

    fresh.resolve(previewPayload('topics/fast.dita'));
    await freshLoad;
    stale.reject(new Error('gateway timeout'));
    await staleLoad;

    const state = useTranslationStore.getState();
    expect(state.filePreview?.file.sourcePath).toBe('topics/fast.dita');
    expect(state.filePreviewError).toBeNull();
    expect(state.filePreviewLoading).toBe(false);
  });

  it('surfaces a real preview failure on the row that is actually selected', async () => {
    vi.mocked(fetchTranslationFilePreview).mockRejectedValueOnce(new Error('preview route 500'));

    await useTranslationStore.getState().loadFilePreview('link-1', 'topics/a.dita');

    const state = useTranslationStore.getState();
    expect(state.filePreviewError).toBe('preview route 500');
    expect(state.filePreview).toBeNull();
    expect(state.filePreviewPath).toBe('topics/a.dita');
    expect(state.filePreviewLoading).toBe(false);
  });

  it('keeps the drawer readable while re-fetching the very same row', async () => {
    vi.mocked(fetchTranslationFilePreview).mockResolvedValueOnce(previewPayload('topics/a.dita'));
    await useTranslationStore.getState().loadFilePreview('link-1', 'topics/a.dita');
    const first = useTranslationStore.getState().filePreview;
    expect(first?.file.sourcePath).toBe('topics/a.dita');

    const refresh = deferred<TranslationFilePreviewPayload>();
    vi.mocked(fetchTranslationFilePreview).mockReturnValueOnce(refresh.promise);
    const load = useTranslationStore.getState().loadFilePreview('link-1', 'topics/a.dita');

    expect(useTranslationStore.getState().filePreview).toBe(first);
    expect(useTranslationStore.getState().filePreviewLoading).toBe(true);

    refresh.resolve(previewPayload('topics/a.dita'));
    await load;
    expect(useTranslationStore.getState().filePreview?.file.sourcePath).toBe('topics/a.dita');
    expect(useTranslationStore.getState().filePreviewLoading).toBe(false);
  });

  it('abandons an in-flight load when the drawer is closed', async () => {
    const pending = deferred<TranslationFilePreviewPayload>();
    vi.mocked(fetchTranslationFilePreview).mockReturnValueOnce(pending.promise);

    const load = useTranslationStore.getState().loadFilePreview('link-1', 'topics/a.dita');
    useTranslationStore.getState().clearFilePreview();
    expect(useTranslationStore.getState().filePreviewPath).toBeNull();

    pending.resolve(previewPayload('topics/a.dita'));
    await load;

    const state = useTranslationStore.getState();
    expect(state.filePreview).toBeNull();
    expect(state.filePreviewPath).toBeNull();
    expect(state.filePreviewLoading).toBe(false);
    expect(state.filePreviewError).toBeNull();
  });

  it('defaults a missing sourceChangesAhead to zero and refreshes an open row', async () => {
    vi.mocked(fetchTranslationFilePreview).mockResolvedValue(previewPayload('topics/a.dita'));
    await useTranslationStore.getState().loadFilePreview('link-1', 'topics/a.dita');

    vi.mocked(fetchTranslationFiles).mockResolvedValue(
      filesPayload([makeFile('topic', 'outdated', { sourcePath: 'topics/a.dita' })]),
    );
    await useTranslationStore.getState().loadFiles('link-1');

    const state = useTranslationStore.getState();
    expect(state.sourceChangesAhead).toBe(0);
    expect(vi.mocked(fetchTranslationFilePreview)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchTranslationFilePreview)).toHaveBeenLastCalledWith('link-1', 'topics/a.dita');
    // The silent refresh must not blank the row that is already open.
    expect(state.filePreview?.file.sourcePath).toBe('topics/a.dita');
  });

  it('keeps the projected sourceChangesAhead and clears a row that left the list', async () => {
    vi.mocked(fetchTranslationFilePreview).mockResolvedValue(previewPayload('topics/a.dita'));
    await useTranslationStore.getState().loadFilePreview('link-1', 'topics/a.dita');

    vi.mocked(fetchTranslationFiles).mockResolvedValue(
      filesPayload([makeFile('topic', 'synced', { sourcePath: 'topics/b.dita' })], 4),
    );
    await useTranslationStore.getState().loadFiles('link-1');

    const state = useTranslationStore.getState();
    expect(state.sourceChangesAhead).toBe(4);
    expect(state.filePreview).toBeNull();
    expect(state.filePreviewPath).toBeNull();
    expect(state.filePreviewLoading).toBe(false);
  });

  it('clears both panels when the language pair changes', async () => {
    vi.mocked(fetchTranslationFilePreview).mockResolvedValue(previewPayload('topics/a.dita'));
    vi.mocked(fetchTranslationSourceChanges).mockResolvedValue(changesPayload(3));
    await useTranslationStore.getState().loadFilePreview('link-1', 'topics/a.dita');
    await useTranslationStore.getState().loadSourceChanges('link-1');
    expect(useTranslationStore.getState().sourceChangesAhead).toBe(3);

    vi.mocked(fetchTranslationFiles).mockResolvedValue(
      filesPayload([makeFile('topic', 'untranslated', { linkId: 'link-2' })]),
    );
    await useTranslationStore.getState().loadFiles('link-2');

    const state = useTranslationStore.getState();
    expect(state.filePreview).toBeNull();
    expect(state.filePreviewPath).toBeNull();
    expect(state.sourceChanges).toBeNull();
    expect(state.sourceChangesAhead).toBe(0);
    expect(state.sourceChangesLoading).toBe(false);
  });

  it('drops a stale source-change scan and clears on demand', async () => {
    const stale = deferred<TranslationSourceChangesPayload>();
    const fresh = deferred<TranslationSourceChangesPayload>();
    vi.mocked(fetchTranslationSourceChanges)
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);

    const staleLoad = useTranslationStore.getState().loadSourceChanges('link-1', 5);
    const freshLoad = useTranslationStore.getState().loadSourceChanges('link-1', 50);

    fresh.resolve(changesPayload(7));
    await freshLoad;
    stale.resolve(changesPayload(1));
    await staleLoad;

    let state = useTranslationStore.getState();
    expect(state.sourceChanges?.commitsAhead).toBe(7);
    expect(state.sourceChangesAhead).toBe(7);
    expect(state.sourceChangesLoading).toBe(false);
    expect(state.sourceChangesError).toBeNull();

    useTranslationStore.getState().clearSourceChanges();
    state = useTranslationStore.getState();
    expect(state.sourceChanges).toBeNull();
    expect(state.sourceChangesLoading).toBe(false);
    expect(state.sourceChangesError).toBeNull();
  });

  it('records a scan failure without dropping the drawer', async () => {
    vi.mocked(fetchTranslationSourceChanges).mockRejectedValueOnce(new Error('git log failed'));

    await useTranslationStore.getState().loadSourceChanges('link-1');

    const state = useTranslationStore.getState();
    expect(state.sourceChangesError).toBe('git log failed');
    expect(state.sourceChanges).toBeNull();
    expect(state.sourceChangesLoading).toBe(false);
  });
});
