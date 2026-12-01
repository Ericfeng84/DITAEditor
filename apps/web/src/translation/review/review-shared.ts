/**
 * Shared vocabulary for the bilingual review views.
 *
 * Every view (side by side, stacked, focus reading, XML diff) receives the same row state so a
 * reviewer can switch layouts without losing drafts, filters, refinement previews or the active
 * segment.
 */
import type { TranslationQaIssue } from '@dita/core';
import type { TagDisplayMode } from '../../editor/visual/tag-display-mode.js';
import type { MessageKey, MessageParams } from '../../i18n/index.js';
import type {
  RefineTranslationSegmentResult,
  TranslationAiReviewCategory,
  TranslationAiReviewReport,
  TranslationDitaOtStatus,
  TranslationItemStatus,
  TranslationReviewSiblingView,
  TranslationSegmentReviewView,
} from '../../services/translation-api.js';
import type { SegmentInsertRequest } from './RichInlineSegmentEditor.js';
import type { MissingInlineTag } from './segment-xml-utils.js';

export type ReviewViewMode = 'sideBySide' | 'stacked' | 'hoverReading' | 'xmlDiff';

export type SegmentFilter = 'all' | 'changed' | 'qa' | 'edited';

/**
 * Phase 22 inspector tabs.
 *
 * The right rail used to stack glossary, QA, AI review and DITA-OT cards in one very long column,
 * so every gate competed for the same attention. Three tabs give each question its own surface and
 * let the page pick the one the reviewer needs first (`quality` when a gate is red).
 */
export type ReviewInspectorTab = 'quality' | 'glossary' | 'info';

/** Phase 22 left queue scope: every reviewable file, only pending files, or only mine to review. */
export type QueueFilterMode = 'all' | 'pending' | 'mine';

export type Translator = (key: MessageKey, params?: MessageParams) => string;

export interface RefineState {
  segmentId: string | null;
  instruction: string;
  preview: RefineTranslationSegmentResult | null;
  busy: boolean;
}

/**
 * Change-kind tones.
 *
 * One palette for every surface that names a change kind (row pill, queue dot, status bar), so
 * `added` can never be blue in one view and green in another. Colours are semantic, not decorative:
 * `modified` is the only amber row tone because amber is also the dirty/attention colour.
 */
export const CHANGE_TONE: Record<string, string> = {
  unchanged: 'border-slate-200 bg-slate-50 text-slate-500',
  modified: 'border-amber-200 bg-amber-50 text-amber-800',
  added: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  protected: 'border-violet-200 bg-violet-50 text-violet-700',
  deleted: 'border-rose-200 bg-rose-50 text-rose-700',
};

export const ITEM_TONE: Record<string, string> = {
  queued: 'border-slate-200 bg-slate-50 text-slate-600',
  ai_translating: 'border-blue-200 bg-blue-50 text-blue-700',
  ai_reviewing: 'border-blue-200 bg-blue-50 text-blue-700',
  validating: 'border-blue-200 bg-blue-50 text-blue-700',
  ready_for_review: 'border-amber-200 bg-amber-50 text-amber-700',
  in_review: 'border-amber-300 bg-amber-100 text-amber-800',
  approved_draft: 'border-indigo-200 bg-indigo-50 text-indigo-800',
  checked_in: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-700',
  cancelled: 'border-slate-200 bg-white text-slate-500',
};

/** A file still needs work until its translation is checked in. */
export function isPendingStatus(status: TranslationItemStatus): boolean {
  return status !== 'checked_in';
}

/**
 * Phase 22: does this queue row carry a quality alert worth a dot in the sidebar?
 *
 * The dot is deliberately the *only* queue decoration: a reviewer walking 60 files can see at a
 * glance which ones a gate flagged without opening each of them, and it stays silent when the file
 * is merely pending (pending is the normal state of a review queue).
 */
export function hasSiblingQualityAlert(entry: TranslationReviewSiblingView): boolean {
  if (entry.qaErrorCount > 0 || entry.qaWarningCount > 0) return true;
  if (entry.aiVerdict === 'revise' || entry.aiVerdict === 'error') return true;
  return entry.ditaOtStatus === 'failed';
}

/**
 * Phase 22: structural path -> breadcrumb segments.
 *
 * `SegmentReviewView.structuralPath` is an XPath-like string (`task[0]/taskbody[0]/steps[0]/…`).
 * The status bar shows the element chain without indices so it reads like a DITA content model
 * rather than a debug string, and keeps `@attribute` segments recognisable.
 */
export function formatStructuralBreadcrumb(path: string): string[] {
  return path
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      if (part.startsWith('@')) return part;
      const bracket = part.indexOf('[');
      return bracket > 0 ? part.slice(0, bracket) : part;
    });
}

/**
 * Phase 16 gate vocabulary, shared so the header pills and the inspector cards can never drift.
 */
export const AI_VERDICT_KEYS: Record<TranslationAiReviewReport['verdict'], MessageKey> = {
  pass: 'translation.aiReview.verdict.pass',
  revise: 'translation.aiReview.verdict.revise',
  skipped: 'translation.aiReview.verdict.skipped',
  error: 'translation.aiReview.verdict.error',
};

export const AI_REVIEW_CATEGORY_KEYS: Record<TranslationAiReviewCategory, MessageKey> = {
  accuracy: 'translation.review.aiReviewCategory.accuracy',
  omission: 'translation.review.aiReviewCategory.omission',
  terminology: 'translation.review.aiReviewCategory.terminology',
  markup: 'translation.review.aiReviewCategory.markup',
  style: 'translation.review.aiReviewCategory.style',
  qa_violation: 'translation.review.aiReviewCategory.qa_violation',
};

export const DITAOT_STATUS_KEYS: Record<TranslationDitaOtStatus, MessageKey> = {
  passed: 'translation.ditaOt.status.passed',
  failed: 'translation.ditaOt.status.failed',
  skipped: 'translation.ditaOt.status.skipped',
};

export function issuesForSegment(
  issues: TranslationQaIssue[],
  segmentId: string,
): TranslationQaIssue[] {
  return issues.filter((issue) => issue.segmentId === segmentId);
}

export function segmentIssueCounts(issues: TranslationQaIssue[]): {
  errors: number;
  warnings: number;
} {
  let errors = 0;
  let warnings = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}

export interface SegmentListProps {
  t: Translator;
  segments: TranslationSegmentReviewView[];
  drafts: Record<string, string>;
  dirtySegments: Set<string>;
  issues: TranslationQaIssue[];
  editable: boolean;
  /**
   * How much DITA markup the read-only review surface discloses.
   *
   * The same three-state vocabulary the visual editor uses (`none` / `tags` / `full`) and the same
   * persisted read-only preference: a reviewer gets a clean page by default and can opt into
   * chevron tags (and their attributes) when checking markup against the source.
   */
  tagMode: TagDisplayMode;
  activeSegmentId: string | null;
  editingSegmentId: string | null;
  missingTagsFor: (segment: TranslationSegmentReviewView) => MissingInlineTag[];
  insertRequest: SegmentInsertRequest | null;
  refine: RefineState;
  onStartEditing: (segmentId: string) => void;
  onStopEditing: () => void;
  /** Open a segment straight in raw XML mode (row action, QA repair, mode switch). */
  onEditXml: (segmentId: string) => void;
  /** Append a glossary target term to a segment draft (row toolbar and QA repair). */
  onInsertGlossaryTerm: (segmentId: string, text: string) => void;
  onDraftChange: (segmentId: string, innerXml: string) => void;
  onOpenRefine: (segmentId: string) => void;
  onCloseRefine: () => void;
  onInstructionChange: (value: string) => void;
  onRunRefine: () => void;
  onApplyRefine: () => void;
}
