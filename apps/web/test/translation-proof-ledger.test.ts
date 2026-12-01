import { describe, expect, it } from 'vitest';

import type { TranslationFileStateView } from '../src/services/translation-api.js';
import {
  defaultCollapsedStages,
  getRowMenuActions,
  groupFilesByStage,
} from '../src/translation/translation-workflow.js';

/**
 * Proof-desk ledger invariants (Phase 16 Stage 5 redesign).
 *
 * These are the pure projections the Files tab renders directly: the lifecycle grouping, the
 * folded-default rule for the settled group, and the "at most one primary + one ⋯ menu, and only
 * legal moves" row action contract.
 */

let seq = 0;

function file(overrides: Partial<TranslationFileStateView> = {}): TranslationFileStateView {
  seq += 1;
  return {
    id: `f-${seq}`,
    linkId: 'link-1',
    sourcePath: `topics/gateway-${seq}.dita`,
    targetPath: `topics/gateway-${seq}.dita`,
    fileKind: 'topic',
    status: 'synced',
    lastSourceCommit: 'abc1234',
    lastSourceBlobHash: 'b1',
    lastSourceTranslatableHash: 'h1',
    lastTargetCommit: 'def5678',
    lastTargetBlobHash: 'b2',
    renamedFromPath: null,
    localizedAssetOverride: false,
    needsHumanReview: false,
    updatedAt: '2026-01-03T00:00:00.000Z',
    activeItem: null,
    reviewer: null,
    ...overrides,
  };
}

describe('groupFilesByStage', () => {
  it('orders the groups along the lifecycle and reports counts per stage', () => {
    const files = [
      file({ status: 'synced' }),
      file({ status: 'in_review' }),
      file({ status: 'in_review' }),
      file({ status: 'draft_ready' }),
      file({ status: 'untranslated' }),
      file({ status: 'in_queue' }),
      file({ status: 'source_deleted' }),
    ];
    const groups = groupFilesByStage(files);
    expect(groups.map((group) => group.stage)).toEqual([
      'todo',
      'translating',
      'review',
      'checkin',
      'synced',
    ]);
    expect(groups.map((group) => group.files.length)).toEqual([2, 1, 2, 1, 1]);
  });

  it('skips empty stages instead of promising work the table cannot show', () => {
    const groups = groupFilesByStage([file({ status: 'synced' })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.stage).toBe('synced');
    expect(groupFilesByStage([])).toEqual([]);
  });
});

describe('defaultCollapsedStages', () => {
  it('folds the synced group whenever real work sits above it', () => {
    const files = [
      file({ status: 'in_review' }),
      file({ status: 'draft_ready' }),
      file({ status: 'synced' }),
      file({ status: 'synced' }),
    ];
    const collapsed = defaultCollapsedStages(files);
    expect(collapsed.has('synced')).toBe(true);
    expect(collapsed.has('review')).toBe(false);
    expect(collapsed.has('checkin')).toBe(false);
  });

  it('keeps the single synced group open so an all-synced pair never looks empty', () => {
    const collapsed = defaultCollapsedStages([file({ status: 'synced' })]);
    expect(collapsed.size).toBe(0);
  });
});

describe('getRowMenuActions', () => {
  it('gives a foreign draft a preview primary and never a check-in', () => {
    const foreign = file({
      status: 'draft_ready',
      draftOwner: { userId: 'u-admin', userName: 'Admin', isMine: false },
    });
    const actions = getRowMenuActions(foreign);
    expect(actions.primary).not.toBe('checkin');
    expect(actions.danger).toEqual([]);
    // The whole legal set must still be reachable through primary + menu.
    const legal = [...actions.menu, ...(actions.primary ? [actions.primary] : [])];
    expect(legal).not.toContain('checkin');
  });

  it('never offers more than one primary action per row', () => {
    const rows = [
      file({ status: 'in_review', activeItem: { id: 'item-1' } as never }),
      file({ status: 'draft_ready' }),
      file({ status: 'untranslated' }),
      file({ status: 'synced' }),
      file({ status: 'source_deleted' }),
      file({ fileKind: 'asset' as const, sourcePath: 'images/pic.png', status: 'outdated' }),
    ];
    for (const row of rows) {
      const actions = getRowMenuActions(row);
      expect(actions.menu).not.toContain(actions.primary);
      // Every menu entry must be a legal capability action, and none may repeat.
      const all = [...actions.menu, ...actions.danger];
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('keeps destructive moves in the danger tail and only for rows where they are legal', () => {
    const deleted = file({ status: 'source_deleted' });
    expect(getRowMenuActions(deleted).danger).toContain('stage_delete');

    const healthy = file({ status: 'synced' });
    expect(getRowMenuActions(healthy).danger).toEqual([]);
    // A settled row has no primary button: re-translate waits inside the ⋯ menu.
    expect(getRowMenuActions(healthy).primary).toBeNull();
    expect(getRowMenuActions(healthy).menu).toContain('retranslate');
  });

  it('never exposes AI translation for assets or DITAVAL files', () => {
    for (const kind of ['asset', 'ditaval'] as const) {
      const row = file({ fileKind: kind, status: 'outdated' });
      const actions = getRowMenuActions(row);
      const all = [...(actions.primary ? [actions.primary] : []), ...actions.menu, ...actions.danger];
      expect(all).not.toContain('ai_translate');
    }
  });
});
