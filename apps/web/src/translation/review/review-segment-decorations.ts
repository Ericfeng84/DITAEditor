/**
 * Phase 21 — decorate the read-only review paper with per-segment state.
 *
 * Focus Reading renders the real topic (see `review-document-assembly.ts`), so a segment is no
 * longer a React row: it is a ProseMirror node. Everything the reviewer needs to *see* about that
 * node (hover, pin, dirty, filter dim, QA tint) therefore travels as **node decorations**, applied
 * through a plugin key. Nothing here rebuilds the document or the `EditorView`; state changes are
 * dispatched as a single meta transaction so scroll position, collapsed `<prolog>` and already
 * loaded images survive every interaction.
 */
import type { PmStructuralPathEntry, TranslationQaIssue } from '@dita/core';
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';

import type { TranslationSegmentReviewView } from '../../services/translation-api.js';
import { normalizeStructuralPath } from './review-document-assembly.js';

export interface ReviewSegmentIssue {
  segmentId?: string | null;
  severity: 'error' | 'warning';
}

export interface ReviewSegmentDecorationMeta {
  segments: TranslationSegmentReviewView[];
  pathIndex: Map<string, PmStructuralPathEntry>;
  /** Segment ids kept by the active `有变更` / `QA 问题` filter. */
  activeSegmentIds: ReadonlySet<string>;
  filterActive: boolean;
  dirtySegments: ReadonlySet<string>;
  /** Live QA issues for the whole file (`segmentId` scopes them to one block). */
  issues: ReadonlyArray<ReviewSegmentIssue | TranslationQaIssue>;
  hoveredSegmentId?: string | null;
  pinnedSegmentId?: string | null;
  editingSegmentId?: string | null;
}

export interface ReviewSegmentDecorationsState {
  meta: ReviewSegmentDecorationMeta;
  decorations: DecorationSet;
}

export const REVIEW_SEGMENT_DECORATIONS_KEY = new PluginKey<ReviewSegmentDecorationsState>(
  'reviewSegmentDecorations',
);

export const REVIEW_SEGMENT_CLASS = 'review-doc-seg';

function buildDecorations(doc: PMNode, meta: ReviewSegmentDecorationMeta): DecorationSet {
  const decorations: Decoration[] = [];
  const maxPos = doc.content.size;

  for (const segment of meta.segments) {
    const entry = meta.pathIndex.get(normalizeStructuralPath(segment.structuralPath));
    if (!entry) continue;
    const from = entry.pos;
    const to = Math.min(from + entry.nodeSize, maxPos);
    // A node decoration needs a non-empty range; a stale index (doc already replaced) is skipped.
    if (from < 0 || to <= from) continue;

    const segmentId = segment.segmentId;
    const dirty = meta.dirtySegments.has(segmentId);
    const severities = [
      ...segment.qaIssues.map((issue) => issue.severity),
      ...meta.issues
        .filter((issue) => issue.segmentId === segmentId)
        .map((issue) => issue.severity),
    ];
    const level = severities.includes('error')
      ? 'error'
      : severities.includes('warning')
        ? 'warning'
        : null;
    const dimmed = meta.filterActive && !meta.activeSegmentIds.has(segmentId);
    const pinned = meta.pinnedSegmentId === segmentId;
    const editing = meta.editingSegmentId === segmentId || pinned;

    const attrs: Record<string, string> = {
      class: REVIEW_SEGMENT_CLASS,
      'data-review-segment-id': segmentId,
      'data-testid': `review-row-${segmentId}`,
      'data-change-kind': segment.changeKind,
      'data-editing': editing ? 'true' : 'false',
      'data-review-dimmed': dimmed ? 'true' : 'false',
      'data-review-dirty': dirty ? 'true' : 'false',
      'data-review-hovered': meta.hoveredSegmentId === segmentId ? 'true' : 'false',
      'data-review-pinned': pinned ? 'true' : 'false',
    };
    if (level) attrs['data-review-qa'] = level;

    decorations.push(Decoration.node(from, to, attrs));
  }

  return DecorationSet.create(doc, decorations);
}

/**
 * Node decorations for every mapped segment. Purely presentational: no `filterTransaction`, no
 * schema change, and an unmapped segment simply renders without chrome.
 */
export function createReviewSegmentDecorationsPlugin(
  initialMeta: ReviewSegmentDecorationMeta,
): Plugin<ReviewSegmentDecorationsState> {
  return new Plugin<ReviewSegmentDecorationsState>({
    key: REVIEW_SEGMENT_DECORATIONS_KEY,
    state: {
      init: (_config, state: EditorState) => ({
        meta: initialMeta,
        decorations: buildDecorations(state.doc, initialMeta),
      }),
      apply: (tr, prev, _oldState, newState) => {
        const nextMeta = tr.getMeta(REVIEW_SEGMENT_DECORATIONS_KEY) as
          | ReviewSegmentDecorationMeta
          | undefined;
        if (nextMeta) {
          return { meta: nextMeta, decorations: buildDecorations(newState.doc, nextMeta) };
        }
        if (tr.docChanged) {
          return { meta: prev.meta, decorations: buildDecorations(newState.doc, prev.meta) };
        }
        return prev;
      },
    },
    props: {
      decorations(state) {
        return REVIEW_SEGMENT_DECORATIONS_KEY.getState(state)?.decorations ?? null;
      },
    },
  });
}

/** Replace the decoration state in place (one transaction, no document change). */
export function setReviewSegmentDecorations(
  view: EditorView,
  meta: ReviewSegmentDecorationMeta,
): void {
  view.dispatch(view.state.tr.setMeta(REVIEW_SEGMENT_DECORATIONS_KEY, meta).setMeta('addToHistory', false));
}
