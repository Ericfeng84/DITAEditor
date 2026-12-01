/**
 * Bilingual review workbench.
 *
 * The page owns *state* only (buffers, dirty sets, view preferences, navigation guards) and hands
 * rendering to the small components in `./review/`. Every layout shows the same underlying data, so
 * switching views never risks losing an edit.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import {
  extractPlainText,
  runTranslationQa,
  type TranslationQaIssue,
} from '@dita/core';
import { useI18n, type MessageKey } from '../i18n/index.js';
import type { TagDisplayMode } from '../editor/visual/tag-display-mode.js';
import {
  bilingualReviewPath,
  editorPath,
  navigate,
  translationCenterPath,
} from '../router/app-router.js';
import type {
  ApplyTranslationDraftResult,
  RefineTranslationSegmentResult,
  TranslationItemStatus,
  TranslationGlossaryHitView,
  TranslationReviewSiblingView,
  TranslationSegmentReviewView,
} from '../services/translation-api.js';
import { useGitStore } from '../store/git-store';
import { useEditorStore } from '../store/editor-store';
import { useTranslationStore } from '../store/translation-store.js';
import { HoverReadingView } from './review/HoverReadingView.js';
import {
  ReviewCheckinDialog,
  ReviewUnsavedDialog,
  defaultCheckinMessage,
} from './review/ReviewDialogs.js';
import { ReviewHeader } from './review/ReviewHeader.js';
import { ReviewInspectorPanel } from './review/ReviewInspectorPanel.js';
import { ReviewQueueSidebar } from './review/ReviewQueueSidebar.js';
import { ReviewReadOnlyBanner, type ReviewReadOnlyReason } from './review/ReviewReadOnlyBanner.js';
import { ReviewStatusBar } from './review/ReviewStatusBar.js';
import { SegmentFilterBar } from './review/SegmentFilterBar.js';
import { SideBySideView } from './review/SideBySideView.js';
import { StackedBilingualView } from './review/StackedBilingualView.js';
import { XmlDiffView } from './review/XmlDiffView.js';
import {
  isPendingStatus,
  type QueueFilterMode,
  type RefineState,
  type ReviewInspectorTab,
  type ReviewViewMode,
  type SegmentFilter,
} from './review/review-shared.js';
import type { SegmentInsertRequest } from './review/RichInlineSegmentEditor.js';
import type { MissingInlineTag } from './review/segment-xml-utils.js';
import {
  buildTargetXmlForSave,
  extractInnerXml,
  findMissingSourceInlineTags,
  fragmentToPlainText,
} from './review/segment-xml-utils.js';

export interface BilingualReviewPageProps {
  manualId: string;
  itemId: string;
  branch: string | null;
}

const OFFLINE = import.meta.env.VITE_STATIC_DEMO === 'true';

const VIEW_STORAGE_KEY = 'ditaeditor.review.view';
const INSPECTOR_STORAGE_KEY = 'ditaeditor.review.inspector';
const INSPECTOR_WIDTH_STORAGE_KEY = 'ditaeditor.review.inspector.width';
const QUEUE_STORAGE_KEY = 'ditaeditor.review.queue';
const INSPECTOR_MIN_WIDTH = 300;
const INSPECTOR_MAX_WIDTH = 560;
/** Below this width the inspector floats over the columns instead of shrinking them. */
const INSPECTOR_OVERLAY_QUERY = 1024;
/** Below this width a multi-file queue is worth less than the text columns. */
const QUEUE_AUTO_OPEN_QUERY = 1280;
const VIEW_MODES: ReviewViewMode[] = ['sideBySide', 'stacked', 'hoverReading', 'xmlDiff'];

function safeRead(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWrite(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* jsdom / private browsing: preferences are a nicety, never a failure. */
  }
}

function readStoredViewMode(): ReviewViewMode {
  const stored = safeRead(VIEW_STORAGE_KEY);
  return VIEW_MODES.includes(stored as ReviewViewMode) ? (stored as ReviewViewMode) : 'sideBySide';
}

function readStoredInspector(): boolean | null {
  const stored = safeRead(INSPECTOR_STORAGE_KEY);
  if (stored === 'open') return true;
  if (stored === 'closed') return false;
  return null;
}

function readStoredInspectorWidth(): number {
  const stored = Number(safeRead(INSPECTOR_WIDTH_STORAGE_KEY));
  if (!Number.isFinite(stored) || stored <= 0) return 340;
  return Math.min(Math.max(Math.round(stored), INSPECTOR_MIN_WIDTH), INSPECTOR_MAX_WIDTH);
}

function readStoredQueue(): boolean | null {
  const stored = safeRead(QUEUE_STORAGE_KEY);
  if (stored === 'open') return true;
  if (stored === 'collapsed') return false;
  return null;
}

function viewportWidth(): number {
  return typeof window === 'undefined' ? 1280 : window.innerWidth;
}

function issueKey(issue: TranslationQaIssue): string {
  return `${issue.code}::${issue.segmentId ?? ''}::${issue.message}`;
}

function scrollToRow(segmentId: string): void {
  const row = document.querySelector(`[data-testid="review-row-${segmentId}"]`);
  row?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
}

export function BilingualReviewPage({ manualId, itemId, branch }: BilingualReviewPageProps) {
  const { t } = useI18n();
  const review = useTranslationStore((state) => state.review);
  const reviewLoading = useTranslationStore((state) => state.reviewLoading);
  const reviewError = useTranslationStore((state) => state.reviewError);
  const reviewSaving = useTranslationStore((state) => state.reviewSaving);
  const applyingDraft = useTranslationStore((state) => state.applyingDraft);
  const refiningSegmentId = useTranslationStore((state) => state.refiningSegmentId);
  const actionError = useTranslationStore((state) => state.actionError);
  const actionMessage = useTranslationStore((state) => state.actionMessage);
  const loadReview = useTranslationStore((state) => state.loadReview);
  const saveReview = useTranslationStore((state) => state.saveReview);
  const refineSegment = useTranslationStore((state) => state.refineSegment);
  const applyDraft = useTranslationStore((state) => state.applyDraft);
  const batchCheckin = useTranslationStore((state) => state.batchCheckin);
  const validatingStrict = useTranslationStore((state) => state.validatingStrict);
  const validateActiveItemStrict = useTranslationStore((state) => state.validateActiveItemStrict);
  const assignReviewer = useTranslationStore((state) => state.assignReviewer);

  const [activeItemId, setActiveItemId] = useState(itemId);
  const [viewMode, setViewMode] = useState<ReviewViewMode>(() => readStoredViewMode());
  const [filter, setFilter] = useState<SegmentFilter>('all');
  /**
   * Tag disclosure is a *read-only surface* preference, so it lives in the same slot the visual
   * editor uses when nothing is checked out (`none` by default). Switching it here therefore also
   * changes the read-only editor, and vice versa — one vocabulary, one persisted value.
   */
  const tagMode = useEditorStore((state) => state.readOnlyTagDisplayMode);
  const setTagDisplayMode = useEditorStore((state) => state.setTagDisplayMode);
  const [order, setOrder] = useState<'targetTop' | 'sourceTop'>('targetTop');
  const [primary, setPrimary] = useState<'target' | 'source'>('target');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [dirtySegments, setDirtySegments] = useState<Set<string>>(() => new Set());
  const [xmlDraft, setXmlDraft] = useState('');
  const [xmlDirty, setXmlDirty] = useState(false);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [rawRequestFor, setRawRequestFor] = useState<string | null>(null);
  const [insertRequest, setInsertRequest] = useState<SegmentInsertRequest | null>(null);
  const [refineFor, setRefineFor] = useState<string | null>(null);
  const [refineInstruction, setRefineInstruction] = useState('');
  const [refinePreview, setRefinePreview] = useState<RefineTranslationSegmentResult | null>(null);
  const [inspectorPref, setInspectorPref] = useState<boolean | null>(() => readStoredInspector());
  /**
   * `null` means "follow the payload": the panel opens on whatever the reviewer most needs to see
   * (`quality` when a gate is red, otherwise `glossary` when terms matched, otherwise `info`). An
   * explicit click pins the tab until the file changes.
   */
  const [inspectorTab, setInspectorTab] = useState<ReviewInspectorTab | null>(null);
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => readStoredInspectorWidth());
  const [narrow, setNarrow] = useState<boolean>(() => viewportWidth() < INSPECTOR_OVERLAY_QUERY);
  // The left queue remembers an explicit choice; until then a single file or a 13" screen keeps it
  // collapsed, because a one-item list is chrome, not navigation.
  const [queuePref, setQueuePref] = useState<boolean | null>(() => readStoredQueue());
  const [queueFilter, setQueueFilter] = useState<QueueFilterMode>('all');
  const [queueQuery, setQueueQuery] = useState('');
  const [switchPrompt, setSwitchPrompt] = useState<string | null>(null);
  const [applyResultPath, setApplyResultPath] = useState<string | null>(null);
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [checkinMessage, setCheckinMessage] = useState('');
  const [checkinAutoNext, setCheckinAutoNext] = useState(true);
  const [checkingIn, setCheckingIn] = useState(false);
  const [checkedInHash, setCheckedInHash] = useState<string | null>(null);
  // Dismissal is per *message*, not per state: a new error re-opens the strip on its own.
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [dismissedMessage, setDismissedMessage] = useState<string | null>(null);

  useEffect(() => {
    setActiveItemId(itemId);
  }, [itemId]);

  // Two responsive decisions are *state*, not media queries: the inspector needs a real `overlay`
  // flag (it renders as a drawer), and the queue default depends on the viewport at open time.
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < INSPECTOR_OVERLAY_QUERY);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    void loadReview(activeItemId);
  }, [activeItemId, loadReview]);

  // The draft overlay actions (lock, apply, check-in) all speak for an identity, so the page needs
  // one even when it is opened directly from a deep link instead of through the translation center.
  const initializeIdentity = useGitStore((state) => state.initialize);
  const identity = useGitStore((state) => state.identity);
  const currentUser = useGitStore((state) => state.currentUser);
  const switchUser = useGitStore((state) => state.switchUser);
  useEffect(() => {
    if (OFFLINE) return;
    void initializeIdentity();
  }, [initializeIdentity]);

  /* ------------------------------------------------------------- seeding */

  const draftXmlFor = useCallback(
    (segment: TranslationSegmentReviewView): string => {
      const draftInner = drafts[segment.segmentId] ?? '';
      // Untouched segments keep the server payload verbatim (no re-escaping, no re-wrapping).
      if (!dirtySegments.has(segment.segmentId) && segment.proposedTargetXml !== null) {
        return segment.proposedTargetXml;
      }
      return buildTargetXmlForSave(segment, draftInner);
    },
    [drafts, dirtySegments],
  );

  /** Item whose buffers are currently seeded, so a metadata-only payload refresh cannot wipe them. */
  const seededItemIdRef = useRef<string | null>(null);
  /** Server proposal fingerprint; a new proposal re-seeds the buffers, a status change never does. */
  const seededContentKeyRef = useRef<string | null>(null);

  const seedingKey = review
    ? `${review.item.id}::${review.proposedXml ?? ''}::${review.segments
        .map((segment) => segment.proposedTargetXml ?? '')
        .join('\u0000')}`
    : null;

  useEffect(() => {
    if (!review || seedingKey === null) return;
    const itemChanged = seededItemIdRef.current !== review.item.id;
    const contentChanged = seededContentKeyRef.current !== seedingKey;
    if (!itemChanged && !contentChanged) return;
    seededItemIdRef.current = review.item.id;
    seededContentKeyRef.current = seedingKey;

    // Per-item UI state follows the *file*, never the payload: `applyDraft` only refreshes
    // `item.status`/`lock`, and that must not close the check-in bar or hide the checked-in hash.
    if (itemChanged) {
      setSelectedSegmentId(
        review.segments.find((segment) => !segment.protected)?.segmentId ??
          review.segments[0]?.segmentId ??
          null,
      );
      setEditingSegmentId(null);
      setRawRequestFor(null);
      setInsertRequest(null);
      setRefineFor(null);
      setRefinePreview(null);
      setRefineInstruction('');
      setCheckedInHash(null);
      setApplyResultPath(null);
      setCheckinOpen(false);
      setCheckinMessage('');
      setInspectorTab(null);
      setDismissedError(null);
      setDismissedMessage(null);
    }

    const next: Record<string, string> = {};
    for (const segment of review.segments) {
      // Attribute segments (`navtitle="…"`) hold plain text, so seed from the plain payload — not
      // from the XML-escaped `proposedTargetXml` (`CI &amp; CD` must edit as `CI & CD`).
      if (segment.attributeName) {
        next[segment.segmentId] =
          segment.proposedTargetText ?? segment.prevTargetText ?? segment.sourceText;
        continue;
      }
      const innerXml = segment.proposedTargetXml ? extractInnerXml(segment.proposedTargetXml) : '';
      next[segment.segmentId] =
        innerXml.length > 0 ? innerXml : (segment.proposedTargetText ?? segment.prevTargetText ?? '');
    }
    setDrafts(next);
    setDirtySegments(new Set());
    setXmlDraft(review.proposedXml ?? '');
    setXmlDirty(false);
  }, [review, seedingKey]);

  /**
   * A `checked_in` item is history: the Files table still opens it (so a synced pair's path is a
   * real door), but the commit already happened, so nothing here may be saved or re-applied.
   */
  const editable = (review?.canReview ?? false) && review?.item.status !== 'checked_in';
  /**
   * Phase 16 step 2/3 legality. `applyDraft` only makes sense while a live proposal exists, and
   * `checkIn` commits a draft (it silently applies first when the item is still in review), so the
   * header can point at the *next* step instead of filling "apply" forever:
   *
   *   ready_for_review / in_review → apply is next   (check-in may still chain through it)
   *   approved_draft               → check-in is next
   *   checked_in                   → nothing left
   */
  const itemStatus = review?.item.status;
  /**
   * Phase 16 hand-off. Legality: `applyDraft` stays legal after a draft exists (that is how a
   * reviewer refreshes it) and `checkIn` silently applies first, so both buttons simply follow
   * `editable`. Progress: the header's step indicator needs to know whether step 2 already
   * happened, which is `approved_draft` — never "is the apply button enabled".
   */
  const draftApplied = itemStatus === 'approved_draft';
  const segments = useMemo(() => review?.segments ?? [], [review]);

  /* ----------------------------------------------------------- live QA */

  const mergedIssues: TranslationQaIssue[] = useMemo(() => {
    if (!review) return [];
    const live = runTranslationQa({
      segments: review.segments.map((segment) => {
        const draftInner = drafts[segment.segmentId] ?? '';
        const targetXml = segment.protected
          ? (segment.proposedTargetXml ?? segment.currSourceXml)
          : buildTargetXmlForSave(segment, draftInner);
        return {
          segmentId: segment.segmentId,
          sourceXml: segment.currSourceXml,
          sourceText: segment.sourceText,
          targetXml,
          targetText: segment.protected
            ? segment.sourceText
            : fragmentToPlainText(draftInner),
          protected: segment.protected,
        };
      }),
      glossary: review.glossary,
    });
    const merged = new Map<string, TranslationQaIssue>();
    for (const issue of review.qaReport?.issues ?? []) {
      if (issue.segmentId) continue;
      merged.set(issueKey(issue), issue);
    }
    for (const issue of live) merged.set(issueKey(issue), issue);
    return [...merged.values()];
  }, [review, drafts]);

  const errorCount = mergedIssues.filter((issue) => issue.severity === 'error').length;
  const warningCount = mergedIssues.filter((issue) => issue.severity === 'warning').length;
  /**
   * Non-blocking check-in pre-flight: the three gates summarised as one line so the commit dialog can
   * say "this is not green" without ever disabling the confirm button.
   */
  const gateWarningParts: string[] = [];
  if (errorCount > 0 || warningCount > 0) {
    gateWarningParts.push(
      t('translation.review.qualitySummary.issues', { errors: errorCount, warnings: warningCount }),
    );
  }
  if (review?.aiReview?.verdict === 'revise') {
    gateWarningParts.push(t('translation.review.qualityGateAiRevise'));
  } else if (review?.aiReview?.verdict === 'error') {
    gateWarningParts.push(t('translation.review.qualityGateAiError'));
  }
  if (review?.ditaOtReport?.status === 'failed') {
    gateWarningParts.push(t('translation.review.qualityGateDitaOtFailed'));
  }
  const gateWarningSummary = gateWarningParts.length > 0 ? gateWarningParts.join(' · ') : null;
  const gateWarningTone: 'error' | 'warn' | null =
    errorCount > 0 || review?.aiReview?.verdict === 'error' || review?.ditaOtReport?.status === 'failed'
      ? 'error'
      : gateWarningSummary
        ? 'warn'
        : null;
  // The inspector lists *matched* terms, so aggregate the per-segment hits (a term matched by three
  // blocks is still one card).
  const glossaryHits = useMemo(() => {
    const seen = new Map<string, TranslationGlossaryHitView>();
    for (const segment of review?.segments ?? []) {
      for (const hit of segment.glossaryHits) {
        if (!seen.has(hit.termId)) seen.set(hit.termId, hit);
      }
    }
    return [...seen.values()];
  }, [review]);
  /**
   * Smart default: a reviewer opens the panel to fix something, so a red gate wins over a gloss, and
   * a gloss wins over static metadata. An explicit tab click (`inspectorTab`) overrides this until
   * the file changes.
   */
  const aiNeedsAttention =
    review?.aiReview?.verdict === 'revise' || review?.aiReview?.verdict === 'error';
  const ditaOtFailed = review?.ditaOtReport?.status === 'failed';
  const defaultInspectorTab: ReviewInspectorTab =
    errorCount > 0 || warningCount > 0 || aiNeedsAttention || ditaOtFailed
      ? 'quality'
      : glossaryHits.length > 0
        ? 'glossary'
        : 'info';
  const activeInspectorTab: ReviewInspectorTab = inspectorTab ?? defaultInspectorTab;
  const inspectorOpen =
    inspectorPref ??
    (errorCount > 0 || warningCount > 0 || glossaryHits.length > 0 || aiNeedsAttention || ditaOtFailed);

  const activeSegments = useMemo(() => {
    return segments.filter((segment) => {
      if (filter === 'changed') return segment.changeKind !== 'unchanged';
      if (filter === 'qa') return mergedIssues.some((issue) => issue.segmentId === segment.segmentId);
      if (filter === 'edited') return dirtySegments.has(segment.segmentId);
      return true;
    });
  }, [segments, filter, mergedIssues, dirtySegments]);

  const filterCounts = useMemo(
    () => ({
      all: segments.length,
      changed: segments.filter((segment) => segment.changeKind !== 'unchanged').length,
      qa: segments.filter((segment) =>
        mergedIssues.some((issue) => issue.segmentId === segment.segmentId),
      ).length,
      edited: segments.filter((segment) => dirtySegments.has(segment.segmentId)).length,
    }),
    [segments, mergedIssues, dirtySegments],
  );

  const missingTagsFor = useCallback(
    (segment: TranslationSegmentReviewView): MissingInlineTag[] => {
      if (!segment.elementTag || segment.attributeName) return [];
      return findMissingSourceInlineTags(
        extractInnerXml(segment.currSourceXml),
        drafts[segment.segmentId] ?? '',
      );
    },
    [drafts],
  );

  /* ------------------------------------------------------- edit handlers */

  const editSegment = useCallback((segmentId: string, value: string) => {
    setDrafts((previous) => ({ ...previous, [segmentId]: value }));
    setDirtySegments((previous) => new Set(previous).add(segmentId));
  }, []);

  const startEditing = useCallback((segmentId: string) => {
    setSelectedSegmentId(segmentId);
    setEditingSegmentId(segmentId);
    setRawRequestFor(null);
  }, []);

  const editXmlOf = useCallback((segmentId: string) => {
    setSelectedSegmentId(segmentId);
    setEditingSegmentId(segmentId);
    setRawRequestFor(segmentId);
  }, []);

  const stopEditing = useCallback(() => {
    setEditingSegmentId(null);
    setRawRequestFor(null);
  }, []);

  const insertTerm = useCallback(
    (text: string, targetSegmentId?: string) => {
      const segmentId = targetSegmentId ?? editingSegmentId ?? selectedSegmentId;
      if (!segmentId || !editable) return;
      const segment = segments.find((entry) => entry.segmentId === segmentId);
      if (!segment || segment.protected) return;
      if (editingSegmentId !== segmentId) startEditing(segmentId);
      setInsertRequest({ segmentId, text, nonce: Date.now() + Math.random() });
    },
    [editable, editingSegmentId, segments, selectedSegmentId, startEditing],
  );

  const selectSegment = useCallback((segmentId: string) => {
    setSelectedSegmentId(segmentId);
    scrollToRow(segmentId);
  }, []);

  /* ------------------------------------------------------------- refine */

  const openRefine = useCallback(
    (segmentId: string) => {
      setRefineFor(segmentId);
      setRefineInstruction('');
      setRefinePreview(null);
      setSelectedSegmentId(segmentId);
      setEditingSegmentId(segmentId);
    },
    [],
  );

  const closeRefine = useCallback(() => {
    setRefineFor(null);
    setRefineInstruction('');
    setRefinePreview(null);
  }, []);

  const runRefine = async () => {
    if (!refineFor || !review) return;
    const segment = review.segments.find((entry) => entry.segmentId === refineFor);
    if (!segment) return;
    setRefinePreview(null);
    // Real block XML (inline tags and attributes intact), never the flattened draft text.
    const result = await refineSegment(
      activeItemId,
      refineFor,
      refineInstruction.trim(),
      buildTargetXmlForSave(segment, drafts[refineFor] ?? ''),
    );
    if (result) setRefinePreview(result);
  };

  const applyRefinePreview = () => {
    if (!refinePreview) return;
    const segment = segments.find((entry) => entry.segmentId === refinePreview.segmentId);
    const nextDraft = segment?.attributeName
      ? refinePreview.proposedTargetText
      : segment
        ? extractInnerXml(refinePreview.proposedTargetXml)
        : refinePreview.proposedTargetXml;
    editSegment(refinePreview.segmentId, nextDraft);
    setRefinePreview(null);
    setRefineFor(null);
    setRefineInstruction('');
  };

  /* ------------------------------------------------------ persistence */

  /**
   * Persists the reviewer buffers.
   *
   * Resolves `true` when the server holds the latest edits (including "there was nothing to save"),
   * and `false` when the request failed — callers that chain a write (apply / check-in) must abort
   * on `false`, otherwise the stale proposal would be applied to the target draft.
   */
  const saveRevisions = useCallback(async (): Promise<boolean> => {
    if (!review) return false;
    const dirty = dirtySegments.size > 0;
    if (!xmlDirty && !dirty) return true;
    if (xmlDirty) {
      const saved = await saveReview(activeItemId, { proposedXml: xmlDraft });
      if (!saved) return false;
      // A whole-file save supersedes the block buffers: they are re-seeded from the payload.
      setDirtySegments(new Set());
      setXmlDirty(false);
      return true;
    }
    // Every non-protected segment is re-supplied: untouched ones keep their original
    // `proposedTargetXml` byte-for-byte, edited ones are rebuilt from the live inner XML.
    const payload = review.segments
      .filter((segment) => !segment.protected)
      .map((segment) => ({
        segmentId: segment.segmentId,
        proposedTargetXml: draftXmlFor(segment),
      }));
    const saved = await saveReview(activeItemId, { segments: payload });
    if (!saved) return false;
    setDirtySegments(new Set());
    setXmlDirty(false);
    return true;
  }, [activeItemId, dirtySegments, draftXmlFor, review, saveReview, xmlDirty, xmlDraft]);

  const applyToDraft = async () => {
    if (!review) return;
    if (dirtySegments.size > 0 || xmlDirty) {
      const saved = await saveRevisions();
      if (!saved) return;
    }
    const targetPath = review.item.targetPath;
    const result: ApplyTranslationDraftResult | null = await applyDraft(activeItemId);
    if (result) {
      setCheckedInHash(null);
      // A no-op apply leaves no draft behind: the baseline already held these exact bytes, so the
      // banner points at the target file itself instead of a draft path that never existed.
      setApplyResultPath(result.draft?.filePath ?? targetPath);
    }
  };

  const checkIn = async (commitMessage: string, autoNext: boolean) => {
    if (!review) return;
    const message = commitMessage.trim();
    if (!message) return;
    setCheckingIn(true);
    try {
      let didSave = false;
      if (dirtySegments.size > 0 || xmlDirty) {
        didSave = await saveRevisions();
        if (!didSave) return;
      }
      // Check-in only ever commits drafts, so an approved proposal is a prerequisite. The status is
      // read from the store because `saveRevisions` reseeds `review` with a fresh payload.
      const currentStatus = useTranslationStore.getState().review?.item.status;
      if (didSave || currentStatus !== 'approved_draft') {
        const applied = await applyDraft(activeItemId);
        // A foreign lock is reported inline; aborting keeps the user on the file instead of
        // letting `batchCheckin` answer with a misleading `nothingToCheckin`.
        if (!applied) return;
      }
      const result = await batchCheckin(review.link.id, { itemIds: [review.item.id], message });
      if (!result) return;
      setCheckinOpen(false);
      setCheckinMessage('');
      setApplyResultPath(null);
      await loadReview(activeItemId);
      // Set after the reload: the seeding effect only clears the hash on a file switch.
      setCheckedInHash(result.commit?.shortHash ?? '');
      // "Check in and continue": the next *pending* file is only chosen after the commit landed, so
      // a failure above never skips a file the reviewer still had to deliver.
      if (autoNext) {
        const next = siblings.find(
          (entry) => entry.itemId !== review.item.id && isPendingStatus(entry.status),
        );
        if (next) goToItem(next.itemId);
      }
    } finally {
      setCheckingIn(false);
    }
  };

  /* ------------------------------------------------------- navigation */

  const siblings: TranslationReviewSiblingView[] = useMemo(() => {
    if (!review) return [];
    if (review.siblings && review.siblings.length > 0) return review.siblings;
    // Single-item fallback: the API may not ship the queue yet, so synthesize it from the payload.
    return [
      {
        itemId: review.item.id,
        sourcePath: review.sourcePath,
        targetPath: review.targetPath,
        status: review.item.status,
        qaErrorCount: review.item.qaErrorCount ?? 0,
        qaWarningCount: review.item.qaWarningCount ?? 0,
      },
    ];
  }, [review]);

  const queueOpen = queuePref ?? (siblings.length > 1 && viewportWidth() >= QUEUE_AUTO_OPEN_QUERY);
  /** The queue's filter also drives `prev`/`next`, so stepping never lands on a filtered-out file. */
  const visibleSiblings = useMemo(() => {
    const query = queueQuery.trim().toLowerCase();
    return siblings.filter((entry) => {
      if (queueFilter === 'pending' && !isPendingStatus(entry.status)) return false;
      if (queueFilter === 'mine' && (!currentUser || entry.reviewerId !== currentUser.id)) return false;
      if (!query) return true;
      return (
        entry.targetPath.toLowerCase().includes(query) ||
        entry.sourcePath.toLowerCase().includes(query)
      );
    });
  }, [siblings, queueFilter, queueQuery, currentUser]);
  const activeSiblingIndex = Math.max(
    visibleSiblings.findIndex((entry) => entry.itemId === activeItemId),
    0,
  );

  const goToItem = useCallback(
    (targetId: string) => {
      setActiveItemId(targetId);
      navigate(bilingualReviewPath(manualId, targetId, { branch }));
    },
    [branch, manualId],
  );

  const isDirty = dirtySegments.size > 0 || xmlDirty;

  /**
   * Phase 16 — one honest guard for a page close.
   *
   * Saves stay explicit (no auto-save timer), so a refresh or a closed tab with unsaved reviewer
   * edits is the one loss the in-app `switchPrompt` cannot cover. Registered only while dirty, and
   * removed on cleanup so a clean page never blocks navigation.
   */
  useEffect(() => {
    if (!isDirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  const requestSwitch = useCallback(
    (targetId: string) => {
      if (!targetId || targetId === activeItemId) return;
      if (isDirty) {
        setSwitchPrompt(targetId);
        return;
      }
      goToItem(targetId);
    },
    [activeItemId, goToItem, isDirty],
  );

  const discardAndSwitch = () => {
    const target = switchPrompt;
    setSwitchPrompt(null);
    setDirtySegments(new Set());
    setXmlDirty(false);
    setEditingSegmentId(null);
    if (target) goToItem(target);
  };

  const saveAndSwitch = async () => {
    const target = switchPrompt;
    if (!target) return;
    await saveRevisions();
    setSwitchPrompt(null);
    setDirtySegments(new Set());
    setXmlDirty(false);
    setEditingSegmentId(null);
    goToItem(target);
  };

  const stepItem = useCallback(
    (direction: -1 | 1) => {
      const next = visibleSiblings[activeSiblingIndex + direction];
      if (!next) return;
      requestSwitch(next.itemId);
    },
    [activeSiblingIndex, requestSwitch, visibleSiblings],
  );

  const stepSegment = useCallback(
    (direction: -1 | 1) => {
      if (activeSegments.length === 0) return;
      const currentIndex = activeSegments.findIndex((entry) => entry.segmentId === selectedSegmentId);
      const base = currentIndex < 0 ? 0 : currentIndex + direction;
      const nextIndex = Math.min(Math.max(base, 0), activeSegments.length - 1);
      const next = activeSegments[nextIndex];
      if (!next) return;
      setSelectedSegmentId(next.segmentId);
      setEditingSegmentId(next.segmentId);
      scrollToRow(next.segmentId);
    },
    [activeSegments, selectedSegmentId],
  );

  /* --------------------------------------------------------- shortcuts */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && (event.key === 's' || event.key === 'S')) {
        event.preventDefault();
        void saveRevisions();
        return;
      }
      if (event.key === 'Escape') {
        setEditingSegmentId(null);
        setRefineFor(null);
        setRefinePreview(null);
        setSwitchPrompt(null);
        return;
      }
      if (!event.altKey || modifier) return;
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        stepSegment(-1);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        stepSegment(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepItem(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepItem(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveRevisions, stepItem, stepSegment]);

  /* -------------------------------------------------------------- views */

  const changeViewMode = (mode: ReviewViewMode) => {
    setViewMode(mode);
    safeWrite(VIEW_STORAGE_KEY, mode);
    stopEditing();
  };

  // `silent` keeps the editor's bottom status bar out of a decision made inside the review page.
  const changeTagMode = (mode: TagDisplayMode) => setTagDisplayMode(mode, 'readOnly', { silent: true });

  const toggleInspector = () => {
    const next = !inspectorOpen;
    setInspectorPref(next);
    safeWrite(INSPECTOR_STORAGE_KEY, next ? 'open' : 'closed');
    // Closing forgets the pinned tab, so the next open re-derives it from the payload.
    if (!next) setInspectorTab(null);
  };

  const openInspectorTab = (tab: ReviewInspectorTab) => {
    setInspectorTab(tab);
    setInspectorPref(true);
    safeWrite(INSPECTOR_STORAGE_KEY, 'open');
  };

  const toggleQueue = () => {
    const next = !queueOpen;
    setQueuePref(next);
    safeWrite(QUEUE_STORAGE_KEY, next ? 'open' : 'collapsed');
  };

  const changeInspectorWidth = (width: number) => {
    const clamped = Math.min(Math.max(Math.round(width), INSPECTOR_MIN_WIDTH), INSPECTOR_MAX_WIDTH);
    setInspectorWidth(clamped);
    safeWrite(INSPECTOR_WIDTH_STORAGE_KEY, String(clamped));
  };

  /**
   * "Refine this AI issue": jump to the block and *prefill* the instruction. Sending stays a human
   * decision — an AI suggestion is a starting point, and the refine call costs a model round trip.
   */
  const refineWithAiIssue = (segmentId: string, instruction: string) => {
    scrollToRow(segmentId);
    openRefine(segmentId);
    setRefineInstruction(instruction);
  };

  if (reviewLoading && !review) {
    return (
      <div
        className="flex h-screen items-center justify-center gap-2 bg-slate-100/90 text-[12px] text-slate-500"
        data-testid="bilingual-review-page"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {t('translation.review.loadingReview')}
      </div>
    );
  }

  if (!review) {
    return (
      <div className="min-h-screen bg-slate-100/90 text-slate-900" data-testid="bilingual-review-page">
        <div className="mx-auto max-w-3xl px-5 py-10">
          <button type="button" className="review-button" onClick={() => navigate(translationCenterPath(manualId, { branch }))}>
            <ArrowLeft className="h-3 w-3" aria-hidden="true" />
            {t('translation.review.back')}
          </button>
          <p className="mt-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] text-rose-700" data-testid="review-error">
            {reviewError
              ? t('translation.error', { message: reviewError })
              : t('translation.review.emptySegments')}
          </p>
        </div>
      </div>
    );
  }

  const lock = review.lock;
  const lockForeign = Boolean(lock && !lock.isMine);
  /**
   * One strip explains every inert surface, in the order a reviewer can act on it: a finished commit
   * cannot be undone here, a foreign lock can be released by its owner, and a viewer has no rights at
   * all. Action feedback rides the same strip instead of pushing the columns down.
   */
  const readOnlyReason: ReviewReadOnlyReason | null = editable
    ? null
    : review.item.status === 'checked_in' || checkedInHash !== null
      ? 'checked_in'
      : lockForeign
        ? 'locked'
        : 'viewer';

  const lockConflict = Boolean(actionError && /lock|409/i.test(actionError));
  const errorText = actionError
    ? lockConflict
      ? t('translation.review.lockConflict')
      : t('translation.error', { message: actionError })
    : reviewError
      ? t('translation.error', { message: reviewError })
      : null;
  const messageText =
    applyResultPath !== null
      ? t('translation.review.appliedHint', { path: applyResultPath })
      : actionMessage;

  const segmentProgressLabel = t('translation.review.segmentProgress', {
    visible: activeSegments.length,
    total: segments.length,
  });
  const selectedSegment =
    segments.find((segment) => segment.segmentId === selectedSegmentId) ?? null;
  const selectedSegmentLabel = selectedSegment
    ? selectedSegment.attributeName
      ? `@${selectedSegment.attributeName}`
      : `<${selectedSegment.elementTag}>`
    : null;
  const nextPendingSibling =
    siblings.find((entry) => entry.itemId !== activeItemId && isPendingStatus(entry.status)) ?? null;

  const openCheckin = () => {
    if (checkinOpen) {
      setCheckinOpen(false);
      return;
    }
    // Prefill the house style once; a reviewer may still rewrite it.
    if (!checkinMessage.trim()) setCheckinMessage(defaultCheckinMessage(review.targetPath));
    setCheckinAutoNext(Boolean(nextPendingSibling));
    setCheckinOpen(true);
  };

  const listProps = {
    t,
    segments: activeSegments,
    drafts,
    dirtySegments,
    issues: mergedIssues,
    editable,
    tagMode,
    // Phase 16 RTL: the language pair decides each cell's `dir`/`lang`; layouts never guess.
    sourceLang: review.link.sourceLang,
    targetLang: review.link.targetLang,
    activeSegmentId: selectedSegmentId,
    editingSegmentId,
    missingTagsFor,
    insertRequest,
    refine: {
      segmentId: refineFor,
      instruction: refineInstruction,
      preview: refinePreview,
      busy: refiningSegmentId === refineFor,
    } satisfies RefineState,
    onStartEditing: startEditing,
    onStopEditing: stopEditing,
    onEditXml: editXmlOf,
    onInsertGlossaryTerm: (segmentId: string, text: string) => insertTerm(text, segmentId),
    onDraftChange: editSegment,
    onOpenRefine: openRefine,
    onCloseRefine: closeRefine,
    onInstructionChange: setRefineInstruction,
    onRunRefine: () => void runRefine(),
    onApplyRefine: applyRefinePreview,
  };

  return (
    <div
      className="flex h-screen min-h-0 w-full max-w-full flex-col overflow-hidden overflow-x-hidden bg-slate-100/90 text-slate-900"
      data-testid="bilingual-review-page"
    >
      <ReviewHeader
        t={t}
        sourcePath={review.sourcePath}
        targetPath={review.targetPath}
        status={review.item.status as TranslationItemStatus}
        siblings={siblings}
        activeItemId={activeItemId}
        pendingOnly={queueFilter === 'pending'}
        onTogglePendingOnly={() =>
          setQueueFilter((current) => (current === 'pending' ? 'all' : 'pending'))
        }
        onSelectItem={requestSwitch}
        onPrevItem={() => stepItem(-1)}
        onNextItem={() => stepItem(1)}
        hasPrevItem={activeSiblingIndex > 0}
        hasNextItem={activeSiblingIndex < visibleSiblings.length - 1}
        viewMode={viewMode}
        onViewModeChange={changeViewMode}
        dirtyCount={dirtySegments.size}
        xmlDirty={xmlDirty}
        saving={reviewSaving}
        applying={applyingDraft}
        checkingIn={checkingIn}
        checkedInHash={checkedInHash}
        canSave={editable}
        canApply={editable}
        canCheckin={editable}
        draftApplied={draftApplied}
        onSave={() => void saveRevisions()}
        onApply={() => void applyToDraft()}
        onCheckin={openCheckin}
        inspectorOpen={inspectorOpen}
        onToggleInspector={toggleInspector}
        errorCount={errorCount}
        warningCount={warningCount}
        glossaryCount={glossaryHits.length}
        lock={lock}
        segmentProgress={segmentProgressLabel}
        actionMessage={messageText}
        actionError={errorText}
        readOnly={!editable}
        identity={identity}
        aiReview={review.aiReview ?? null}
        ditaOtReport={review.ditaOtReport ?? null}
        reviewerId={review.item.reviewerId}
        reviewerOptions={identity?.users ?? []}
        canAssignReviewer={currentUser?.role !== 'viewer'}
        onAssignReviewer={(nextReviewerId) => void assignReviewer(review.item.id, nextReviewerId)}
        currentUser={currentUser}
        onSwitchIdentity={(userId) => void switchUser(userId)}
        onBack={() =>
          navigate(
            translationCenterPath(manualId, {
              branch: review.link.sourceBranch,
              linkId: review.link.id,
            }),
          )
        }
        onOpenTargetEditor={
          applyResultPath || draftApplied || checkedInHash !== null || review.item.status === 'checked_in'
            ? () =>
                navigate(
                  editorPath(review.link.targetManualId, {
                    branch: review.link.targetBranch,
                    topicPath: review.targetPath,
                  }),
                )
            : null
        }
        queueOpen={queueOpen}
        onToggleQueue={toggleQueue}
        sourceLang={review.link.sourceLang}
        targetLang={review.link.targetLang}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {queueOpen ? (
          <ReviewQueueSidebar
            t={t}
            siblings={siblings}
            activeItemId={activeItemId}
            filter={queueFilter}
            onFilterChange={setQueueFilter}
            query={queueQuery}
            onQueryChange={setQueueQuery}
            onSelectItem={requestSwitch}
            onPrevItem={() => stepItem(-1)}
            onNextItem={() => stepItem(1)}
            hasPrevItem={activeSiblingIndex > 0}
            hasNextItem={activeSiblingIndex < visibleSiblings.length - 1}
            onCollapse={toggleQueue}
            currentUserId={currentUser?.id ?? null}
          />
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* The banner belongs to the document, not to the shell: a foreign lock or a checked-in
              record only disables *this* pane, so it must not stretch over the queue and inspector. */}
          <ReviewReadOnlyBanner
            t={t}
            reason={readOnlyReason}
            lock={lock}
            checkedInHash={checkedInHash}
            error={errorText && errorText !== dismissedError ? errorText : null}
            message={messageText && messageText !== dismissedMessage ? messageText : null}
            onDismissError={() => setDismissedError(errorText)}
            onDismissMessage={() => setDismissedMessage(messageText)}
          />

          <SegmentFilterBar
            t={t}
            filter={filter}
            counts={filterCounts}
            tagMode={tagMode}
            viewMode={viewMode}
            order={order}
            primary={primary}
            onFilterChange={setFilter}
            onTagModeChange={changeTagMode}
            onOrderChange={setOrder}
            onPrimaryChange={setPrimary}
            lock={lock}
            errorCount={errorCount}
            warningCount={warningCount}
            aiVerdict={review.aiReview?.verdict ?? null}
            ditaOtStatus={review.ditaOtReport?.status ?? null}
            onOpenInspectorTab={openInspectorTab}
          />

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {viewMode === 'sideBySide' ? (
              <SideBySideView {...listProps} rawRequestFor={rawRequestFor} />
            ) : null}
            {viewMode === 'stacked' ? (
              <StackedBilingualView {...listProps} order={order} rawRequestFor={rawRequestFor} />
            ) : null}
            {viewMode === 'hoverReading' ? (
              <HoverReadingView
                {...listProps}
                primary={primary}
                rawRequestFor={rawRequestFor}
                allSegments={segments}
                filterActive={filter !== 'all'}
                sourceXml={review.sourceXml}
                proposedXml={review.proposedXml ?? ''}
                xmlDraft={xmlDraft}
                xmlDirty={xmlDirty}
                link={review.link}
                sourcePath={review.sourcePath}
                targetPath={review.targetPath}
              />
            ) : null}
            {viewMode === 'xmlDiff' ? (
              <XmlDiffView
                t={t}
                xmlDraft={xmlDraft}
                baselineXml={review.targetBaselineXml ?? ''}
                editable={editable}
                onXmlDraftChange={(value) => {
                  setXmlDraft(value);
                  setXmlDirty(value !== (review.proposedXml ?? ''));
                }}
              />
            ) : null}
            {/* The immersive reading surface owns its own banner: it keeps the whole document on
                screen, so the page-level "nothing matches" box would contradict the dimmed paper. */}
            {viewMode !== 'xmlDiff' &&
            viewMode !== 'hoverReading' &&
            activeSegments.length === 0 ? (
              <p className="mx-auto my-6 max-w-md rounded-xl border border-slate-200/90 bg-white px-4 py-6 text-center text-[12px] text-slate-500" data-testid="review-filter-empty">
                {t('translation.review.filterEmpty')}
              </p>
            ) : null}
          </div>

          <ReviewStatusBar
            t={t}
            structuralPath={selectedSegment?.structuralPath ?? null}
            segmentLabel={selectedSegmentLabel}
            segmentProgress={segmentProgressLabel}
            dirtyCount={dirtySegments.size}
            xmlDirty={xmlDirty}
          />
        </div>

        {inspectorOpen ? (
          <ReviewInspectorPanel
            t={t}
            glossaryHits={glossaryHits}
            issues={mergedIssues}
            errorCount={errorCount}
            warningCount={warningCount}
            onInsertTerm={(hit) => insertTerm(hit.targetTerm)}
            onSelectSegment={selectSegment}
            onClose={toggleInspector}
            aiReview={review.aiReview ?? null}
            ditaOtReport={review.ditaOtReport ?? null}
            validatingStrict={validatingStrict}
            onRerunStrict={() => void validateActiveItemStrict(review.item.id)}
            tab={activeInspectorTab}
            onTabChange={openInspectorTab}
            width={inspectorWidth}
            onWidthChange={changeInspectorWidth}
            overlay={narrow}
            onRefineIssue={refineWithAiIssue}
            reviewerId={review.item.reviewerId}
            reviewerOptions={identity?.users ?? []}
            canAssignReviewer={currentUser?.role !== 'viewer'}
            onAssignReviewer={(nextReviewerId) => void assignReviewer(review.item.id, nextReviewerId)}
            lock={lock}
            sourceLang={review.link.sourceLang}
            targetLang={review.link.targetLang}
            branch={branch ?? review.link.sourceBranch}
            sourcePath={review.sourcePath}
            targetPath={review.targetPath}
            onOpenTargetEditor={
              applyResultPath || draftApplied || checkedInHash !== null || review.item.status === 'checked_in'
                ? () =>
                    navigate(
                      editorPath(review.link.targetManualId, {
                        branch: review.link.targetBranch,
                        topicPath: review.targetPath,
                      }),
                    )
                : null
            }
          />
        ) : null}
      </div>

      {checkinOpen ? (
        <ReviewCheckinDialog
          t={t}
          fileName={review.targetPath}
          message={checkinMessage}
          autoNext={checkinAutoNext}
          busy={checkingIn}
          hasNextItem={Boolean(nextPendingSibling)}
          qualityWarningSummary={gateWarningSummary}
          qualityWarningTone={gateWarningTone}
          onMessageChange={setCheckinMessage}
          onAutoNextChange={setCheckinAutoNext}
          onConfirm={() => void checkIn(checkinMessage, checkinAutoNext)}
          onCancel={() => setCheckinOpen(false)}
        />
      ) : null}

      {switchPrompt ? (
        <ReviewUnsavedDialog
          t={t}
          saving={reviewSaving}
          onCancel={() => setSwitchPrompt(null)}
          onDiscard={discardAndSwitch}
          onSave={() => void saveAndSwitch()}
        />
      ) : null}
    </div>
  );
}

/** Re-exported for tests that need the plain-text projection of a draft. */
export const __reviewInternals = { extractPlainText };
