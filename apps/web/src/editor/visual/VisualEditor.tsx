import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { history, redo, undo } from 'prosemirror-history';
import { EditorState, NodeSelection, Selection, TextSelection } from 'prosemirror-state';
import { gapFocusSelectionAt } from './gap-cursor-utils.js';
import { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { Check, Lock, MessageSquarePlus, PenLine, X } from 'lucide-react';
import {
  checkChildRemoval,
  countPendingTrackedChanges,
  extractReviewAnchorFromPmSelection,
  getPmChildTags,
  getPmNodeRawAttrs,
  getRawAttr,
  serializePmBlockToXml,
  type DitavalDisplayMode,
  type DocumentSemanticOverlay,
  type ParsedDitaval,
  type TaskContentModel,
  type TaskContentModelSetting,
  type XmlDeclaration,
  type XmlPrologItem,
} from '@dita/core';
import type { TagDisplayMode } from '../../store/editor-store';
import { getCurrentLocale, translate, useI18n } from '../../i18n/index.js';
import {
  REUSE_EXCLUDED_BLOCK_TAGS,
  convertDitaBlockAtPos,
  deleteDitaNodeAtPos,
  duplicateDitaBlockAtPos,
  insertBlockDitaElement,
  insertBlockDitaElementAtPos,
  moveDitaBlockToGap,
  selectTagPillNode,
  toggleInlineDitaElement,
} from './commands';
import { DITA_DECORATIONS_KEY, type BlockGapOpenMenuPayload } from './decorations';
import { DITA_STRUCTURE_KEY } from './structure-decorations';
import { resolveTaskModelForDocument } from '../structure-options';
import { SemanticViewRegistry } from './node-views';
import type { GlossaryHoverRequest } from './node-views';
import { GlossaryHoverCard } from './GlossaryHoverCard';
import { InsertElementMenu, type InsertElementChoice, type InsertMenuSpecialAction } from './InsertElementMenu';
import { InlineBubbleToolbar } from './InlineBubbleToolbar';
import { BlockHandle } from './BlockHandle';
import { buildBlockInsertGroups, readGapContainerChildTags } from './insert-context';
import { createVisualEditorHandle, type VisualEditorHandle } from './editor-handle';
import { VisualFindBar } from './VisualFindBar';
import {
  closeVisualFind,
  getVisualFindState,
  navigateVisualFind,
  openVisualFind,
  replaceActiveVisualMatch,
  replaceAllVisualMatches,
  setVisualFindState,
  type VisualFindPatch,
  type VisualFindState,
} from './find-plugin';
import { useVisualEditorView } from './use-visual-editor-view';
import { SmartPasteToast } from './SmartPasteToast';
import { pasteFromClipboardAtPos, type SmartPasteAppliedInfo } from './smart-paste-plugin';
import { summarizeDitavalTopics } from './ditaval-summary';
import { VisualEditorSubHeader, type VisualEditorSubHeaderProps } from './VisualEditorSubHeader';
import { TagModeSwitch } from './TagModeSwitch';
import {
  blockIndexInContainer,
  canDuplicateBlock,
  findBlockHandleTarget,
  findBlockHandleTargetForNode,
  getBlockConvertOptions,
  isBlockMoveOrderSafe,
  planBlockMove,
  type BlockHandleTarget,
} from './block-transforms';
import { getInlineBubbleInfo, type InlineBubbleInfo } from './inline-selection';
import { isReadOnlyEditKeystroke } from './readonly-nudge.js';
import type { ReviewRangeClickInfo } from './track-changes-plugin.js';
import { useReviewStore, formatReviewTimestamp } from '../../store/review-store.js';
import {
  getSelectionSnapshot,
  type EditorSelectionSnapshot,
  type InsertContextGroup,
} from './selection-info';

export type { VisualEditorHandle };

/**
 * Blocks that carry a topic's identity or its structural skeleton: turning one of them into a
 * `conref` / `conkeyref` reference would break the topic, so they are never offered as snippets.
 */
const NON_REUSABLE_BLOCK_TAGS: ReadonlySet<string> = REUSE_EXCLUDED_BLOCK_TAGS;

/** Review display modes in reading order: track everything, final, or pre-edit original. */
const REVIEW_DISPLAY_MODES = [
  { mode: 'all', labelKey: 'review.displayMode.all' },
  { mode: 'final', labelKey: 'review.displayMode.final' },
  { mode: 'original', labelKey: 'review.displayMode.original' },
] as const;

/** Flatten a block's text into a short single-line preview for the snippet dialog. */
function previewTextOf(node: PMNode): string {
  return node.textContent.replace(/\s+/g, ' ').trim().slice(0, 120);
}

export interface VisualEditorProps {
  xml: string;
  reloadToken: number;
  tagDisplayMode: TagDisplayMode;
  onChangeTagDisplayMode: (mode: TagDisplayMode) => void;
  semanticOverlay?: DocumentSemanticOverlay | null;
  activeDitaval?: ParsedDitaval | null;
  activeDitavalPath?: string | null;
  ditavalDisplayMode?: DitavalDisplayMode;
  onJumpToSource?: (filePath: string, line?: number, elementId?: string) => void;
  /**
   * Phase 25 Stage 1: opens a glossary topic from the hover card. The host must open the file
   * **without** changing the current editor view mode.
   */
  onOpenGlossaryEntry?: (filePath: string) => void;
  pendingJumpPos: number | null;
  onJumpHandled: () => void;
  onXmlChange: (nextXml: string, nextTitle: string | null) => void;
  /** Called once when the view initializes and on every transaction that changes the doc. */
  onDocChange?: (doc: PMNode) => void;
  /**
   * Phase 25 Stage 2: uploads a smart-pasted image into the caller's Phase 13 draft overlay and
   * returns the workspace-relative href. Omitted in offline `memory` mode.
   */
  onUploadImage?: (file: File) => Promise<{ relativeHref: string } | null>;
  onSnapshotChange: (
    snapshot: EditorSelectionSnapshot,
    historyFlags: { canUndo: boolean; canRedo: boolean },
    docMeta: {
      xmlDeclaration: XmlDeclaration | null;
      prolog: XmlPrologItem[];
      epilog: XmlPrologItem[];
    },
  ) => void;
  onOpenXrefDialog: () => void;
  /**
   * Open the reuse inspector tab. `insertContext.insertPos` pins the insertion offset when the
   * request came from the `/` or `+` insert menu, so the confirmed snippet lands there instead of
   * at the live caret.
   */
  onOpenConrefDialog?: (insertContext?: { insertPos?: number }) => void;
  /** "Make Reusable (Assign ID)": the host assigns a semantic id and opens the snippet dialog. */
  onMakeBlockReusable?: (payload: { pos: number; tagName: string; previewText: string }) => void;
  /** "Extract to Reuse Warehouse…": the host opens the snippet dialog pre-filled with the XML. */
  onExtractBlockToReuse?: (payload: {
    pos: number;
    tagName: string;
    previewText: string;
    fragmentXml: string;
  }) => void;
  onAiRequest?: (kind: 'rewrite' | 'ask') => void;
  onAnnounce?: (msg: string) => void;
  resolveImageSrc?: (href: string) => string | null;
  /** Opens the image-edit dialog for the `<image>` node at the given position. */
  onEditImage?: (nodePos: number) => void;
  /** Read-only mode for viewers or files checked out by another identity. */
  readOnly?: boolean;
  /** User preference for the task content model (`auto` reads the document DOCTYPE). */
  taskModelSetting?: TaskContentModelSetting;
  /** Save affordance, pinned with the topic actions on the far right of the sub-header. */
  saveSlot?: ReactNode;
  /** Lock state + assignment chip for the open topic, on the sub-header toolbar. */
  contextSlot?: ReactNode;
  /**
   * Formatting toolbar (undo / insert / table…), rendered directly under the sub-header so the
   * document tooling stays inside the visual pane instead of spanning both sidebar and canvas.
   */
  formattingBarSlot?: ReactNode;
  /** Read-only canvas: the user typed, so the host nudges them toward checking the file out. */
  onReadOnlyEditAttempt?: () => void;
  /** Phase 24: workspace-relative path of the open topic (review thread + composer key). */
  filePath?: string | null;
  /** Phase 24: asks the host to reveal the right-sidebar Review tab (comment composer target). */
  onOpenReviewTab?: () => void;
}

export const VisualEditor = forwardRef<VisualEditorHandle, VisualEditorProps>(
  function VisualEditor(
    {
      xml,
      reloadToken,
      tagDisplayMode,
      onChangeTagDisplayMode,
      semanticOverlay = null,
      activeDitaval = null,
      activeDitavalPath = null,
      ditavalDisplayMode = 'dim-excluded',
      onJumpToSource,
      onOpenGlossaryEntry,
      pendingJumpPos,
      onJumpHandled,
      onXmlChange,
      onDocChange,
      onSnapshotChange,
      onOpenXrefDialog,
      onOpenConrefDialog,
      onMakeBlockReusable,
      onExtractBlockToReuse,
      onAiRequest,
      onAnnounce,
      resolveImageSrc,
      onEditImage,
      readOnly = false,
      taskModelSetting = 'auto',
      saveSlot,
      contextSlot,
      formattingBarSlot,
      onReadOnlyEditAttempt,
      filePath = null,
      onOpenReviewTab,
      onUploadImage,
    },
    ref,
  ) {
    const { t, locale } = useI18n();
    const mountRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const onUploadImageRef = useRef<typeof onUploadImage>(onUploadImage);
    onUploadImageRef.current = onUploadImage;
    const [smartPasteInfo, setSmartPasteInfo] = useState<SmartPasteAppliedInfo | null>(null);
    const onSmartPasteAppliedRef = useRef<((info: SmartPasteAppliedInfo) => void) | undefined>(
      (info) => setSmartPasteInfo(info),
    );
    /**
     * Phase 25 Stage 2 — the gap "Paste" button could not read the clipboard (permission prompt
     * denied, insecure context, or empty clipboard). The caret is already sitting on the gap, so a
     * short-lived status simply tells the user to press Cmd/Ctrl+V.
     */
    const [gapPasteHint, setGapPasteHint] = useState<'empty' | 'denied' | 'unsupported' | null>(null);
    const onGapPasteFallbackRef = useRef<
      ((status: 'empty' | 'denied' | 'unsupported') => void) | undefined
    >((status) => setGapPasteHint(status));
    useEffect(() => {
      if (!gapPasteHint) return undefined;
      const timer = window.setTimeout(() => setGapPasteHint(null), 6000);
      return () => window.clearTimeout(timer);
    }, [gapPasteHint]);
    const localeRef = useRef(locale);
    localeRef.current = locale;
    const pinnedPosRef = useRef<number | null>(null);
    const slashPosRef = useRef<number | null>(null);
    const tagModeRef = useRef<TagDisplayMode>(tagDisplayMode);
    tagModeRef.current = tagDisplayMode;
    const readOnlyRef = useRef(readOnly);
    readOnlyRef.current = readOnly;
    const taskModelSettingRef = useRef<TaskContentModelSetting>(taskModelSetting);
    taskModelSettingRef.current = taskModelSetting;

    const semanticOverlayRef = useRef<DocumentSemanticOverlay | null>(semanticOverlay);
    const activeDitavalRef = useRef<ParsedDitaval | null>(activeDitaval);
    const ditavalModeRef = useRef<DitavalDisplayMode>(ditavalDisplayMode);
    const onJumpToSourceRef = useRef(onJumpToSource);
    const semanticRegistryRef = useRef<SemanticViewRegistry>(new SemanticViewRegistry());
    // Phase 25 Stage 1: glossary hover card state. The node views only see a ref, so the React
    // state setter is published through it (same pattern as `onJumpToSourceRef`).
    const [glossaryHover, setGlossaryHover] = useState<GlossaryHoverRequest | null>(null);
    const onGlossaryHoverRef = useRef<((request: GlossaryHoverRequest | null) => void) | undefined>(
      undefined,
    );
    onGlossaryHoverRef.current = setGlossaryHover;
    semanticOverlayRef.current = semanticOverlay;
    activeDitavalRef.current = activeDitaval;
    ditavalModeRef.current = ditavalDisplayMode;
    onJumpToSourceRef.current = onJumpToSource;

    const onXmlChangeRef = useRef(onXmlChange);
    const onDocChangeRef = useRef(onDocChange);
    const onSnapshotRef = useRef(onSnapshotChange);
    const onXrefRef = useRef(onOpenXrefDialog);
    const onMakeReusableRef = useRef(onMakeBlockReusable);
    const onExtractReuseRef = useRef(onExtractBlockToReuse);
    const onAnnounceRef = useRef(onAnnounce);
    const resolveImageSrcRef = useRef(resolveImageSrc);
    const onEditImageRef = useRef(onEditImage);
    onXmlChangeRef.current = onXmlChange;
    onDocChangeRef.current = onDocChange;
    onSnapshotRef.current = onSnapshotChange;
    onXrefRef.current = onOpenXrefDialog;
    onMakeReusableRef.current = onMakeBlockReusable;
    onExtractReuseRef.current = onExtractBlockToReuse;
    onAnnounceRef.current = onAnnounce;
    resolveImageSrcRef.current = resolveImageSrc;
    onEditImageRef.current = onEditImage;

    // ---- Phase 24 review state -----------------------------------------------------------
    const filePathRef = useRef<string | null>(filePath);
    filePathRef.current = filePath;
    const onOpenReviewTabRef = useRef(onOpenReviewTab);
    onOpenReviewTabRef.current = onOpenReviewTab;
    const trackChangesEnabled = useReviewStore((state) => state.trackChangesEnabled);
    const reviewDisplayMode = useReviewStore((state) => state.displayMode);
    /** `final` / `original` are pure reads: hidden PIs must never be corrupted by an edit. */
    const reviewPreviewLocked = reviewDisplayMode !== 'all';
    const pendingTrackedChanges = useMemo(() => {
      try {
        return countPendingTrackedChanges(xml);
      } catch {
        return { insertions: 0, deletions: 0, total: 0, xmlCommentsOpen: 0 };
      }
    }, [xml]);
    const pendingChangesCount = pendingTrackedChanges.insertions + pendingTrackedChanges.deletions;
    const [oxyPopover, setOxyPopover] = useState<ReviewRangeClickInfo | null>(null);
    const [readonlyCommentBubble, setReadonlyCommentBubble] = useState<{
      top: number;
      left: number;
    } | null>(null);
    const internalHandleRef = useRef<VisualEditorHandle | null>(null);

    const handleReviewRangeClick = useCallback((info: ReviewRangeClickInfo) => {
      setOxyPopover(info);
      useReviewStore.getState().setActiveItemId(info.id);
    }, []);
    const onReviewRangeClickRef = useRef(handleReviewRangeClick);
    onReviewRangeClickRef.current = handleReviewRangeClick;

    /**
     * A deletion chip is a `xml_pi_inline` node view, so ProseMirror never routes its clicks
     * through `handleClickOn`. The node view publishes author/timestamp/preview as data
     * attributes and this listener turns a chip click into the same Accept/Reject popover.
     */
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const onClick = (event: MouseEvent) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const chip = target.closest<HTMLElement>('[data-oxy-id]');
        if (!chip) return;
        const id = chip.dataset['oxyId'] ?? '';
        if (!id) return;
        event.preventDefault();
        const rect = chip.getBoundingClientRect();
        onReviewRangeClickRef.current({
          id,
          kind: 'delete',
          author: chip.dataset['oxyAuthor'] ?? '',
          timestamp: chip.dataset['oxyTimestamp'] ?? '',
          preview: chip.dataset['oxyPreview'] ?? '',
          top: rect.bottom + 6,
          left: Math.max(8, rect.left),
        });
      };
      view.dom.addEventListener('click', onClick);
      return () => view.dom.removeEventListener('click', onClick);
    }, [reloadToken]);

    /** Open the sidebar review composer for the live selection (bubble / shortcut / bubble). */
    const openSelectionCommentComposer = useCallback((view: EditorView | null) => {
      const target = view ?? viewRef.current;
      if (!target) return;
      const { from, to } = target.state.selection;
      if (to <= from) return;
      const selectedText = target.state.doc.textBetween(from, to, ' ').trim();
      if (!selectedText) return;
      useReviewStore.getState().openComposer({
        filePath: filePathRef.current ?? '',
        anchor: extractReviewAnchorFromPmSelection(target.state.doc, from, to),
        selectedText,
        pmFrom: from,
        pmTo: to,
      });
      onOpenReviewTabRef.current?.();
      setReadonlyCommentBubble(null);
    }, []);

    const [insertMenuOpen, setInsertMenuOpen] = useState(false);
    const [insertMenuAnchor, setInsertMenuAnchor] = useState<{ top: number; left: number } | null>(
      null,
    );
    const [insertIsSlash, setInsertIsSlash] = useState(false);
    const [gapInsertContext, setGapInsertContext] = useState<{
      insertPos: number;
      groups: InsertContextGroup[];
    } | null>(null);
    const [latestSnapshot, setLatestSnapshot] = useState<EditorSelectionSnapshot | null>(null);
    const [inlineBubble, setInlineBubble] = useState<{
      info: InlineBubbleInfo;
      top: number;
      left: number;
    } | null>(null);
    const [dismissedBubbleKey, setDismissedBubbleKey] = useState<string | null>(null);
    const [insertMenuInlineOnly, setInsertMenuInlineOnly] = useState(false);
    /** Mirrors `DITA_FIND_KEY` so the find bar re-renders on match / navigation changes. */
    const [findState, setFindState] = useState<VisualFindState | null>(null);
    /**
     * How many replace operations the find bar has stacked on the history stack. `Undo Replace`
     * reads it to stay disabled when there is nothing replace-specific to take back.
     */
    const [replaceUndoDepth, setReplaceUndoDepth] = useState(0);
    /** Mirror of `undo(state)` so the replace-undo affordance reacts to history draining. */
    const [historyCanUndo, setHistoryCanUndo] = useState(false);

    /** Recompute the floating inline-element bubble against the current viewport geometry. */
    const syncInlineBubble = useCallback((view: EditorView) => {
      // Read-only documents, and the `final` / `original` previews, expose no inline formatting
      // affordance at all (an edit there would corrupt the hidden review PIs).
      if (readOnlyRef.current || useReviewStore.getState().displayMode !== 'all') {
        setInlineBubble(null);
        return;
      }
      const info = getInlineBubbleInfo(view.state);
      if (!info.visible) {
        setInlineBubble(null);
        return;
      }
      let startCoords: { top: number; bottom: number; left: number };
      let endCoords: { top: number; bottom: number; left: number };
      try {
        startCoords = view.coordsAtPos(info.from);
        endCoords = view.coordsAtPos(info.to, -1);
      } catch {
        setInlineBubble(null);
        return;
      }
      const left = (startCoords.left + endCoords.left) / 2;
      const aboveTop = Math.min(startCoords.top, endCoords.top) - 46;
      const top = aboveTop < 8 ? Math.max(startCoords.bottom, endCoords.bottom) + 10 : aboveTop;
      setInlineBubble({ info, top, left });
    }, []);

    const emitSnapshot = useCallback((state: EditorState) => {
      const snap = getSelectionSnapshot(state, pinnedPosRef.current);
      setLatestSnapshot(snap);
      const canUndoNow = undo(state);
      const canRedoNow = redo(state);
      setHistoryCanUndo(canUndoNow);
      onSnapshotRef.current(
        snap,
        { canUndo: canUndoNow, canRedo: canRedoNow },
        {
          xmlDeclaration: (state.doc.attrs.xmlDeclaration as XmlDeclaration | null) ?? null,
          prolog: (state.doc.attrs.prolog as XmlPrologItem[]) ?? [],
          epilog: (state.doc.attrs.epilog as XmlPrologItem[]) ?? [],
        },
      );
    }, []);

    const openInsertMenuAtCaret = useCallback((slashMode: boolean) => {
      if (readOnlyRef.current) return;
      const view = viewRef.current;
      if (!view) return;
      setGapInsertContext(null);
      setInsertMenuInlineOnly(false);
      try {
        const coords = view.coordsAtPos(view.state.selection.from);
        setInsertMenuAnchor({ top: coords.bottom + 6, left: coords.left });
      } catch {
        setInsertMenuAnchor(null);
      }
      setInsertIsSlash(slashMode);
      setInsertMenuOpen(true);
    }, []);

    /**
     * Phase 25 Stage 2 — the two Oxygen tag pills mean different things:
     * - opening pill (`[tag▸]`) selects the element (`NodeSelection`), a second click enters it;
     * - closing pill (`[◂tag]`) puts the caret right **after** the element, which is where a paste
     *   or a typed character must land when it is meant to sit outside the tag.
     */
    const selectTagNodeFromDecoration = useCallback(
      (nodePos: number, direction: 'open' | 'close' = 'open') => {
        const view = viewRef.current;
        if (!view) return;
        if (direction === 'open') pinnedPosRef.current = nodePos;
        selectTagPillNode(nodePos, direction)(view.state, (tr) => {
          if (direction === 'open') {
            tr.setMeta('keepPinnedCrumb', true);
            tr.setMeta(DITA_DECORATIONS_KEY, { activeNodePos: nodePos });
          }
          view.dispatch(tr);
        });
        view.focus();
        emitSnapshot(view.state);
      },
      [emitSnapshot],
    );

    /**
     * Phase 25 Stage 2 — clicking a between-block `+` divider line focuses that gap as a real
     * `GapCursor`, so Smart Paste / typing insert *outside* the neighbouring container tags.
     */
    const handleFocusGapPos = useCallback((insertPos: number) => {
      const view = viewRef.current;
      if (!view) return;
      // Every between-block divider resolves through the shared helper: a legal boundary (now
      // including `<p>` ↔ `<p>`, `<p>` ↔ `<section>` and a trailing `<p>`) becomes a real
      // `GapCursor` *outside* both tags, never a text position inside the next one.
      view.dispatch(
        view.state.tr
          .setSelection(gapFocusSelectionAt(view.state.doc, insertPos))
          .scrollIntoView(),
      );
      view.focus();
      emitSnapshot(view.state);
    }, [emitSnapshot]);

    /**
     * Phase 25 Stage 2 — the explicit "Paste" button in the between-block `+` bar.
     *
     * Runs the exact same Smart Paste pipeline as `Cmd/Ctrl+V`, but reads the system clipboard
     * itself. When the browser blocks that read (or the clipboard is empty), the caret is already on
     * the gap and a short status asks the user to press Cmd/Ctrl+V.
     */
    const handlePasteAtGapPos = useCallback((insertPos: number) => {
      const view = viewRef.current;
      if (!view || readOnlyRef.current) return;
      void pasteFromClipboardAtPos(view, insertPos, {
        isReadOnly: () => readOnlyRef.current,
        isTrackChangesActive: () => useReviewStore.getState().trackChangesEnabled,
        onStructuralBypass: () =>
          useReviewStore
            .getState()
            .showStructuralNotice(
              translate(getCurrentLocale(), 'review.trackChanges.structuralBypassNotice'),
            ),
        getUploadImage: () => onUploadImageRef.current,
        onSmartPasteApplied: (info) => {
          onSmartPasteAppliedRef.current?.(info);
          setGapPasteHint(null);
        },
        onAnnounce: (message) => onAnnounceRef.current?.(message),
        onFallbackHint: (status) => setGapPasteHint(status),
      }).then(() => {
        const current = viewRef.current;
        if (current) emitSnapshot(current.state);
      });
    }, [emitSnapshot]);

    const handleGapQuickInsert = useCallback((tagName: string, insertPos: number) => {      if (readOnlyRef.current) return;
      const view = viewRef.current;
      if (!view) return;
      if (insertBlockDitaElementAtPos(tagName, insertPos)(view.state, view.dispatch)) {
        view.focus();
        onAnnounceRef.current?.(translate(getCurrentLocale(), 'visual.announce.insertBlock', { tag: tagName }));
      }
    }, []);

    const handleOpenGapInsertMenu = useCallback((payload: BlockGapOpenMenuPayload) => {
      if (readOnlyRef.current) return;
      slashPosRef.current = null;
      const rect = payload.anchorEl.getBoundingClientRect();
      setGapInsertContext({
        insertPos: payload.insertPos,
        groups: buildBlockInsertGroups(
          payload.containerTag,
          payload.containerDepth,
          readGapContainerChildTags(viewRef.current, payload.insertPos, payload.containerTag),
          viewRef.current ? resolveTaskModelForDocument(viewRef.current.state.doc) : 'strict',
        ),
      });
      setInsertMenuAnchor({ top: rect.bottom + 6, left: rect.left });
      setInsertIsSlash(false);
      setInsertMenuInlineOnly(false);
      setInsertMenuOpen(true);
    }, []);

    /** Apply a DITA inline element to the highlighted range from the floating bubble toolbar. */
    const applyInlineBubbleTag = useCallback((tagName: string) => {
      const view = viewRef.current;
      if (!view) return;
      if (toggleInlineDitaElement(tagName)(view.state, view.dispatch)) {
        view.focus();
        onAnnounceRef.current?.(translate(getCurrentLocale(), 'visual.announce.wrapInline', { tag: tagName }));
      }
    }, []);

    /** "更多元素" opens the insert menu narrowed to the inline elements legal at the caret. */
    const openInlineMoreMenu = useCallback((anchorEl: HTMLElement) => {
      slashPosRef.current = null;
      setGapInsertContext(null);
      const rect = anchorEl.getBoundingClientRect();
      setInsertMenuAnchor({ top: rect.bottom + 6, left: rect.left });
      setInsertIsSlash(false);
      setInsertMenuInlineOnly(true);
      setInsertMenuOpen(true);
    }, []);

    // ---- Notion-style left gutter block handle -------------------------------------------
    const [blockHandle, setBlockHandle] = useState<{
      target: BlockHandleTarget;
      top: number;
      left: number;
    } | null>(null);
    const [blockMenuOpen, setBlockMenuOpen] = useState(false);
    const [blockDragging, setBlockDragging] = useState(false);
    const [blockDropGap, setBlockDropGap] = useState<{
      gap: number;
      top: number;
      left: number;
      width: number;
    } | null>(null);
    const blockDragRef = useRef<{
      target: BlockHandleTarget;
      startX: number;
      startY: number;
      active: boolean;
    } | null>(null);
    const blockDragGapRef = useRef<number | null>(null);

    /** Viewport anchor of the handle row: aligned with the block's first text line. */
    const resolveHandleAnchor = useCallback((view: EditorView, target: BlockHandleTarget) => {
      const dom = view.nodeDOM(target.blockPos);
      const rect = dom instanceof HTMLElement ? dom.getBoundingClientRect() : null;
      let top: number | null;
      if (target.blockNode.isTextblock && target.blockNode.type.name !== 'dita_image_block') {
        // Align with the first text line so the handle sits on the baseline of the paragraph.
        try {
          top = view.coordsAtPos(target.blockPos + 1).top;
        } catch {
          top = rect?.top ?? null;
        }
      } else {
        // Structural containers (`<steps>`, `<taskbody>`, `<shortdesc>`) and block images have no
        // text line of their own: anchor to the element box so the handle lines up with its top.
        top = rect?.top ?? null;
      }
      if (top === null) return null;
      const leftEdge = rect?.left ?? 0;
      return { top: Math.max(8, top), left: Math.max(6, leftEdge - 46) };
    }, []);

    /**
     * The gutter handle is not a hover affordance: it follows the block that holds the caret /
     * selection, and an explicitly pinned element (tag pill, breadcrumb, attribute inspector)
     * takes precedence so `<step>` / `<taskbody>` / `<shortdesc>` are manageable, not just the
     * textblock nested inside them.
     */
    const syncBlockHandle = useCallback(
      (view: EditorView) => {
        // Read-only documents never show the gutter handle / drag affordance.
        if (readOnlyRef.current) {
          setBlockHandle(null);
          return;
        }
        if (blockDragRef.current) return;
        const pinned = pinnedPosRef.current;
        const selection = view.state.selection;
        const target =
          (pinned !== null ? findBlockHandleTargetForNode(view.state, pinned) : null) ??
          // Clicking a block image (NodeSelection without an inspector pin) puts the handle on
          // the image itself instead of its parent container.
          (selection instanceof NodeSelection && selection.node.type.name === 'dita_image_block'
            ? findBlockHandleTargetForNode(view.state, selection.from)
            : null) ??
          findBlockHandleTarget(view.state, view.state.selection.from);
        if (!target) {
          setBlockHandle(null);
          return;
        }
        const anchor = resolveHandleAnchor(view, target);
        if (!anchor) {
          setBlockHandle(null);
          return;
        }
        setBlockHandle((prev) => {
          if (
            prev &&
            prev.target.blockPos === target.blockPos &&
            // The node itself can be replaced (e.g. typing inside it, or an edit elsewhere
            // remapping the position) while keeping the same `blockPos`: never keep a target
            // whose `blockNode` / `containerNode` identity is stale, or the gutter menu would
            // compute `blockPos + blockNode.nodeSize` from an outdated size.
            prev.target.blockNode === target.blockNode &&
            prev.target.containerNode === target.containerNode &&
            Math.abs(prev.top - anchor.top) < 1.5 &&
            Math.abs(prev.left - anchor.left) < 1.5
          ) {
            return prev;
          }
          return { target, top: anchor.top, left: anchor.left };
        });
      },
      [resolveHandleAnchor],
    );

    /** Mirror the in-document find plugin state (matches, active index) into React. */
    const syncFind = useCallback((view: EditorView) => {
      setFindState(getVisualFindState(view.state));
    }, []);

    const patchFind = useCallback((patch: VisualFindPatch) => {
      const view = viewRef.current;
      if (!view) return;
      setVisualFindState(view, patch);
    }, []);

    const closeFindBar = useCallback(() => {
      const view = viewRef.current;
      if (!view) return;
      closeVisualFind(view);
      // Escape / Close hands the keyboard back to the document, not to the tool chrome.
      view.focus();
    }, []);

    const toggleFindBar = useCallback(() => {
      const view = viewRef.current;
      if (!view) return;
      const current = getVisualFindState(view.state);
      if (current?.open) {
        closeVisualFind(view);
        view.focus();
        return;
      }
      openVisualFind(view, { replace: false });
    }, []);

    const navigateFindMatch = useCallback((direction: 1 | -1) => {
      const view = viewRef.current;
      if (view) navigateVisualFind(view, direction);
    }, []);

    const replaceFindMatch = useCallback(() => {
      const view = viewRef.current;
      if (!view) return;
      if (replaceActiveVisualMatch(view)) setReplaceUndoDepth((depth) => depth + 1);
    }, []);

    const replaceAllFindMatches = useCallback(() => {
      const view = viewRef.current;
      if (!view) return;
      const replaced = replaceAllVisualMatches(view);
      if (replaced > 0) {
        setReplaceUndoDepth((depth) => depth + 1);
        onAnnounceRef.current?.(
          translate(getCurrentLocale(), 'visualFind.replacedAll', { count: replaced }),
        );
      }
      view.focus();
    }, []);

    /**
     * `Undo Replace` is a plain history step — the find plugin already closes each replace with
     * `closeHistory`, so one undo takes back exactly one replacement instead of the whole burst.
     */
    const handleFindUndoReplace = useCallback(() => {
      const view = viewRef.current;
      if (!view || readOnlyRef.current) return;
      if (!undo(view.state, view.dispatch)) return;
      setReplaceUndoDepth((depth) => (depth > 0 ? depth - 1 : 0));
      view.focus();
      onAnnounceRef.current?.(
        translate(getCurrentLocale(), 'visualFind.undoReplaceAnnounce'),
      );
    }, []);

    /** A freshly loaded document or a closed bar retires the replace-undo affordance. */
    useEffect(() => {
      setReplaceUndoDepth(0);
    }, [reloadToken]);

    useEffect(() => {
      if (!findState?.open) setReplaceUndoDepth(0);
    }, [findState?.open]);

    /** Nearest legal gap inside the block's container, with the indicator geometry. */
    const computeDropGap = useCallback((target: BlockHandleTarget, clientY: number) => {
      const view = viewRef.current;
      if (!view) return null;
      // Measure the real DOM boxes of the container's children: `coordsAtPos` at node boundaries
      // is unreliable inside DITA NodeViews (note/task/table wrappers), so anchor the drop line
      // to the sibling elements themselves.
      const candidates: { gap: number; top: number; index: number }[] = [];
      let pos = target.containerPos + 1;
      let lastBottom: number | null = null;
      for (let index = 0; index < target.containerNode.childCount; index += 1) {
        const child = target.containerNode.child(index);
        const dom = view.nodeDOM(pos);
        const rect = dom instanceof HTMLElement ? dom.getBoundingClientRect() : null;
        if (rect) {
          candidates.push({ gap: pos, top: rect.top, index });
          lastBottom = rect.bottom;
        } else {
          try {
            candidates.push({ gap: pos, top: view.coordsAtPos(pos, 1).top, index });
          } catch {
            /* unmeasurable edge position */
          }
        }
        pos += child.nodeSize;
      }
      if (lastBottom !== null) {
        candidates.push({ gap: pos, top: lastBottom, index: target.containerNode.childCount });
      }

      // Only offer gaps that keep the ordered content model valid (`<prereq>` never lands after
      // `<steps>` inside `<taskbody>`, `<title>` never moves below prose, …).
      const containerChildTags = getPmChildTags(target.containerNode);
      const fromIndex = blockIndexInContainer(target);
      let best: { gap: number; top: number } | null = null;
      for (const candidate of candidates) {
        if (!planBlockMove(target.blockPos, target.blockNode.nodeSize, candidate.gap)) continue;
        if (
          target.containerTag &&
          !isBlockMoveOrderSafe(target.containerTag, containerChildTags, fromIndex, candidate.index)
        ) {
          continue;
        }
        if (!best || Math.abs(candidate.top - clientY) < Math.abs(best.top - clientY)) {
          best = { gap: candidate.gap, top: candidate.top };
        }
      }
      if (!best) return null;
      const paper = mountRef.current?.closest('.dita-paper');
      const paperRect = paper instanceof HTMLElement ? paper.getBoundingClientRect() : null;
      return {
        gap: best.gap,
        top: best.top,
        left: paperRect?.left ?? 0,
        width: paperRect?.width ?? 0,
      };
    }, []);

    const startBlockDrag = useCallback(
      (event: React.PointerEvent<HTMLButtonElement>) => {
        if (readOnlyRef.current) return;
        const view = viewRef.current;
        if (!view || !blockHandle) return;
        event.preventDefault();
        blockDragRef.current = {
          target: blockHandle.target,
          startX: event.clientX,
          startY: event.clientY,
          active: false,
        };
        blockDragGapRef.current = null;

        const onMove = (moveEvent: PointerEvent) => {
          const drag = blockDragRef.current;
          if (!drag) return;
          if (!drag.active) {
            if (
              Math.abs(moveEvent.clientY - drag.startY) < 4 &&
              Math.abs(moveEvent.clientX - drag.startX) < 4
            ) {
              return;
            }
            drag.active = true;
            setBlockDragging(true);
          }
          const gap = computeDropGap(drag.target, moveEvent.clientY);
          blockDragGapRef.current = gap?.gap ?? null;
          setBlockDropGap(gap);
        };

        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          const drag = blockDragRef.current;
          blockDragRef.current = null;
          setBlockDragging(false);
          setBlockDropGap(null);
          if (!drag) return;
          if (!drag.active) {
            setBlockMenuOpen(true);
            return;
          }
          const gap = blockDragGapRef.current;
          blockDragGapRef.current = null;
          const currentView = viewRef.current;
          if (
            gap !== null &&
            currentView &&
            moveDitaBlockToGap(drag.target.blockPos, gap)(currentView.state, currentView.dispatch)
          ) {
            onAnnounceRef.current?.(translate(getCurrentLocale(), 'visual.announce.movedBlock', { tag: drag.target.blockTag }));
          }
          setBlockHandle(null);
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      },
      [blockHandle, computeDropGap],
    );

    const openInsertMenuAfterBlock = useCallback(() => {
      if (readOnlyRef.current) return;
      const target = blockHandle?.target;
      if (!target) return;
      // Read the live node: the header text may have grown since the handle was resolved, so the
      // cached `blockNode.nodeSize` can be stale and would make the `+` menu insert inside the block.
      const liveBlock = viewRef.current?.state.doc.nodeAt(target.blockPos) ?? target.blockNode;
      const insertPos = target.blockPos + liveBlock.nodeSize;
      slashPosRef.current = null;
      setGapInsertContext({
        insertPos,
        groups: buildBlockInsertGroups(
          target.containerTag,
          target.containerDepth,
          readGapContainerChildTags(viewRef.current, insertPos, target.containerTag),
          viewRef.current ? resolveTaskModelForDocument(viewRef.current.state.doc) : 'strict',
        ),
      });
      setInsertMenuAnchor({ top: (blockHandle?.top ?? 0) + 28, left: (blockHandle?.left ?? 0) + 34 });
      setInsertIsSlash(false);
      setInsertMenuInlineOnly(false);
      setInsertMenuOpen(true);
    }, [blockHandle]);

    const convertBlockTo = useCallback(
      (tag: string) => {
        const view = viewRef.current;
        const target = blockHandle?.target;
        if (!view || !target) return;
        setBlockMenuOpen(false);
        if (convertDitaBlockAtPos(tag, target.blockPos)(view.state, view.dispatch)) {
          onAnnounceRef.current?.(translate(getCurrentLocale(), 'visual.announce.convertedBlock', { from: target.blockTag, to: tag }));
        } else {
          // The menu is derived from the same feasibility check, so a refusal here means the
          // document moved under the open menu: tell the author instead of doing nothing.
          onAnnounceRef.current?.(translate(getCurrentLocale(), 'block.convertFailed', { from: target.blockTag, to: tag }));
        }
        setBlockHandle(null);
      },
      [blockHandle],
    );

    const duplicateBlock = useCallback(() => {
      const view = viewRef.current;
      const target = blockHandle?.target;
      if (!view || !target) return;
      setBlockMenuOpen(false);
      if (duplicateDitaBlockAtPos(target.blockPos)(view.state, view.dispatch)) {
        onAnnounceRef.current?.(translate(getCurrentLocale(), 'visual.announce.duplicatedBlock', { tag: target.blockTag }));
      }
      setBlockHandle(null);
    }, [blockHandle]);

    const makeBlockReusable = useCallback(() => {
      const view = viewRef.current;
      const target = blockHandle?.target;
      if (!view || !target) return;
      const node = view.state.doc.nodeAt(target.blockPos) ?? target.blockNode;
      setBlockMenuOpen(false);
      setBlockHandle(null);
      onMakeReusableRef.current?.({
        pos: target.blockPos,
        tagName: target.blockTag,
        previewText: previewTextOf(node),
      });
    }, [blockHandle]);

    const extractBlockToReuse = useCallback(() => {
      const view = viewRef.current;
      const target = blockHandle?.target;
      if (!view || !target) return;
      const node = view.state.doc.nodeAt(target.blockPos) ?? target.blockNode;
      setBlockMenuOpen(false);
      setBlockHandle(null);
      onExtractReuseRef.current?.({
        pos: target.blockPos,
        tagName: target.blockTag,
        previewText: previewTextOf(node),
        fragmentXml: serializePmBlockToXml(node),
      });
    }, [blockHandle]);

    const deleteBlock = useCallback(() => {
      const view = viewRef.current;
      const target = blockHandle?.target;
      if (!view || !target) return;
      setBlockMenuOpen(false);
      if (deleteDitaNodeAtPos(target.blockPos)(view.state, view.dispatch)) {
        onAnnounceRef.current?.(translate(getCurrentLocale(), 'visual.announce.deletedBlock', { tag: target.blockTag }));
      }
      setBlockHandle(null);
    }, [blockHandle]);

    // Dismiss the "turn into" menu on outside pointerdown / Escape
    useEffect(() => {
      if (!blockMenuOpen) return;
      const onPointerDown = (event: PointerEvent) => {
        const el = event.target as Element | null;
        if (el?.closest('.dita-block-menu') || el?.closest('.dita-block-handle')) return;
        setBlockMenuOpen(false);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') setBlockMenuOpen(false);
      };
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('keydown', onKeyDown, true);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
      };
    }, [blockMenuOpen]);

    useVisualEditorView({
      xml,
      reloadToken,
      mountRef,
      viewRef,
      pinnedPosRef,
      slashPosRef,
      tagModeRef,
      localeRef,
      readOnlyRef,
      semanticOverlayRef,
      activeDitavalRef,
      ditavalModeRef,
      onJumpToSourceRef,
      onGlossaryHoverRef,
      onXrefRef,
      onXmlChangeRef,
      onDocChangeRef,
      onAnnounceRef,
      resolveImageSrcRef,
      semanticRegistryRef,
      onEditImageRef,
      blockDragRef,
      blockDragGapRef,
      filePathRef,
      onReviewRangeClickRef,
      setInsertMenuOpen,
      setGapInsertContext,
      setInsertMenuInlineOnly,
      setDismissedBubbleKey,
      setInlineBubble,
      setBlockHandle,
      setBlockMenuOpen,
      setBlockDragging,
      setBlockDropGap,
      openInsertMenuAtCaret,
      selectTagNodeFromDecoration,
      handleFocusGapPos,
      handlePasteAtGapPos,
      handleGapQuickInsert,
      handleOpenGapInsertMenu,
      emitSnapshot,
      syncInlineBubble,
      syncBlockHandle,
      syncFind,
      onUploadImageRef,
      onSmartPasteAppliedRef,
      onGapPasteFallbackRef,
    });

    // Toggle editability in place when the check-out state, identity or review display mode
    // changes: `final` / `original` are read-only *previews*, so the canvas must not accept edits
    // there (a preview edit would also bypass the track-changes interceptor).
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.setProps({
        editable: () => !readOnlyRef.current && useReviewStore.getState().displayMode === 'all',
      });
      // Rebuild decorations in place so the between-block `+` inserters disappear (and reappear)
      // without recreating the ProseMirror view / losing undo history.
      view.dispatch(view.state.tr.setMeta(DITA_DECORATIONS_KEY, { readOnly }));
      // NodeViews (e.g. the note-type `<select>`) cannot read the ref themselves on every state
      // change, so ping the registry to re-sync their disabled state.
      semanticRegistryRef.current.notifyAll();
      setInlineBubble(null);
      setBlockHandle(null);
      setBlockMenuOpen(false);
      setBlockDropGap(null);
      setInsertMenuOpen(false);
      setGapInsertContext(null);
      if (readOnly) {
        setBlockDragging(false);
        return;
      }
      // Checked out again: restore the editable affordances for the current selection immediately.
      syncBlockHandle(view);
      syncInlineBubble(view);
    }, [readOnly, syncBlockHandle, syncInlineBubble]);

    // Read-only review preview: `final` / `original` hide or restore tracked-change PIs, so every
    // edit path (typing, slash menu, drops) must be closed while one of them is selected.
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      // An empty transaction is the reliable way to re-evaluate `editable` (and therefore the
      // canvas `contenteditable` attribute): `setProps({})` keeps the same function identity.
      view.dispatch(view.state.tr);
      setInlineBubble(null);
      setBlockHandle(null);
      setInsertMenuOpen(false);
      setOxyPopover(null);
    }, [reviewDisplayMode]);

    // `Cmd/Ctrl+Alt+M` opens the review comment composer for the current selection, in editable
    // and read-only topics alike (a viewer may always comment).
    useEffect(() => {
      const onCommentShortcut = (event: KeyboardEvent) => {
        if (!(event.metaKey || event.ctrlKey) || !event.altKey) return;
        if (event.key.toLowerCase() !== 'm') return;
        const view = viewRef.current;
        if (!view) return;
        const target = event.target as Node | null;
        const insideCanvas =
          (target instanceof Node && view.dom.contains(target)) || view.hasFocus();
        if (!insideCanvas) return;
        event.preventDefault();
        event.stopPropagation();
        openSelectionCommentComposer(view);
      };
      document.addEventListener('keydown', onCommentShortcut, true);
      return () => document.removeEventListener('keydown', onCommentShortcut, true);
    }, [openSelectionCommentComposer]);

    // Read-only (`viewer` / foreign lock) and preview topics swap the formatting bubble for a
    // compact "Add comment" bubble: reviewing must stay possible where editing is not.
    useEffect(() => {
      const locked = readOnly || reviewPreviewLocked;
      if (!locked) {
        setReadonlyCommentBubble(null);
        return;
      }
      const update = () => {
        const view = viewRef.current;
        if (!view) {
          setReadonlyCommentBubble(null);
          return;
        }
        const { from, to } = view.state.selection;
        if (to <= from || !view.state.doc.textBetween(from, to, ' ').trim()) {
          setReadonlyCommentBubble(null);
          return;
        }
        try {
          // Anchor on the selection start: mid-line drags, double-clicks and triple-clicks all
          // resolve to a stable top-left corner, whereas a midpoint between the first and last
          // line drifts far right on multi-line selections.
          // The bubble is `position: fixed`, so `coordsAtPos` viewport coordinates are used
          // directly and must be clamped to the viewport instead of the scroller's scroll box.
          const startCoords = view.coordsAtPos(from);
          const aboveTop = startCoords.top - 40;
          const bubbleHeight = 34;
          const maxTop = Math.max(8, window.innerHeight - bubbleHeight - 8);
          const rawTop = aboveTop < 8 ? startCoords.bottom + 8 : aboveTop;
          setReadonlyCommentBubble({
            top: Math.min(maxTop, Math.max(8, rawTop)),
            left: Math.min(Math.max(8, window.innerWidth - 220), Math.max(8, startCoords.left)),
          });
        } catch {
          setReadonlyCommentBubble(null);
        }
      };
      // ProseMirror flushes DOM selection changes asynchronously (~20 ms), so a single call made
      // from `mouseup` / `selectionchange` may still see the previous range. Re-read two frames
      // later so the bubble lands on the final selection.
      let frame = 0;
      const sync = () => {
        update();
        if (frame) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            frame = 0;
            update();
          });
        });
      };
      const view = viewRef.current;
      document.addEventListener('selectionchange', sync);
      window.addEventListener('scroll', sync, true);
      window.addEventListener('resize', sync);
      view?.dom.addEventListener('mouseup', sync);
      view?.dom.addEventListener('keyup', sync);
      return () => {
        if (frame) cancelAnimationFrame(frame);
        document.removeEventListener('selectionchange', sync);
        window.removeEventListener('scroll', sync, true);
        window.removeEventListener('resize', sync);
        view?.dom.removeEventListener('mouseup', sync);
        view?.dom.removeEventListener('keyup', sync);
      };
    }, [readOnly, reviewPreviewLocked, reloadToken]);

    // Live-update Oxygen tag display mode WITHOUT recreating ProseMirror view or losing undo history!
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const tr = view.state.tr.setMeta(DITA_DECORATIONS_KEY, {
        tagMode: tagDisplayMode,
      });
      view.dispatch(tr);
      // Tag chrome changes every block's height; the dispatch above re-anchors the handle
      setBlockMenuOpen(false);
      setBlockDropGap(null);
    }, [tagDisplayMode]);

    // Live-swap the UI language for tag chrome / conref badges WITHOUT recreating the view
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const tr = view.state.tr.setMeta(DITA_DECORATIONS_KEY, { locale });
      tr.setMeta(DITA_STRUCTURE_KEY, { locale });
      view.dispatch(tr);
    }, [locale]);

    // Live-swap the task content model (strict <-> general) WITHOUT recreating the view: the
    // diagnostic plugin re-runs `validatePmStructure` with the new variant.
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const tr = view.state.tr.setMeta(DITA_STRUCTURE_KEY, {
        taskModel: resolveTaskModelForDocument(view.state.doc),
      });
      view.dispatch(tr);
    }, [taskModelSetting]);

    // Live-update Keyref / Conref / DITAVAL semantic overlays WITHOUT losing editor history
    useEffect(() => {
      const view = viewRef.current;
      if (view) {
        const tr = view.state.tr.setMeta(DITA_DECORATIONS_KEY, {
          semantic: {
            overlay: semanticOverlay ?? null,
            ditaval: activeDitaval ?? null,
            ditavalDisplayMode,
          },
        });
        view.dispatch(tr);
      }
      semanticRegistryRef.current.notifyAll();
    }, [semanticOverlay, activeDitaval, ditavalDisplayMode]);

    // Sync active highlighted tag pill in decorations when inspected element changes
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const activePos = latestSnapshot?.activeItem?.pos ?? null;
      const currentPluginState = DITA_DECORATIONS_KEY.getState(view.state);
      if (currentPluginState && currentPluginState.activeNodePos !== activePos) {
        const tr = view.state.tr
          .setMeta('keepPinnedCrumb', true)
          .setMeta(DITA_DECORATIONS_KEY, { activeNodePos: activePos });
        view.dispatch(tr);
      }
    }, [latestSnapshot?.activeItem?.pos]);

    // Handle Source -> Visual cursor jump requests
    useEffect(() => {
      if (pendingJumpPos === null) return;
      const view = viewRef.current;
      if (!view) return;
      const clamped = Math.max(1, Math.min(pendingJumpPos, view.state.doc.content.size));
      const tr = view.state.tr.setSelection(
        Selection.near(view.state.doc.resolve(clamped), 1),
      );
      view.dispatch(tr.scrollIntoView());
      view.focus();
      onJumpHandled();
    }, [pendingJumpPos, onJumpHandled]);

    useImperativeHandle(
      ref,
      () => {
        const handle = createVisualEditorHandle({
          viewRef,
          pinnedPosRef,
          slashPosRef,
          onAnnounceRef,
          emitSnapshot,
          setGapInsertContext,
          setInsertMenuAnchor,
          setInsertIsSlash,
          setInsertMenuOpen,
        });
        internalHandleRef.current = handle;
        return handle;
      },
      [emitSnapshot],
    );

    // Remove the leading `/` trigger character once a menu entry is consumed (slash command).
    const consumeSlashTrigger = useCallback(() => {
      const view = viewRef.current;
      if (!view) return;
      if (slashPosRef.current === null) return;
      const sPos = slashPosRef.current;
      slashPosRef.current = null;
      if (
        sPos >= 0 &&
        sPos + 1 <= view.state.doc.content.size &&
        view.state.doc.textBetween(sPos, sPos + 1) === '/'
      ) {
        const tr = view.state.tr.delete(sPos, sPos + 1);
        tr.setSelection(TextSelection.create(tr.doc, sPos));
        view.dispatch(tr);
      }
    }, []);

    const handleInsertChoice = (choice: InsertElementChoice) => {
      const view = viewRef.current;
      setInsertMenuOpen(false);
      setGapInsertContext(null);
      if (view) consumeSlashTrigger();
      if (!view) return;

      if (choice.insertPos !== undefined) {
        insertBlockDitaElementAtPos(choice.spec.tag, choice.insertPos)(
          view.state,
          view.dispatch,
        );
      } else if (choice.insertKind === 'inline') {
        if (choice.spec.tag === 'xref') {
          onXrefRef.current();
          return;
        }
        toggleInlineDitaElement(choice.spec.tag)(view.state, view.dispatch);
      } else {
        insertBlockDitaElement(choice.spec.tag, choice.containerDepth)(
          view.state,
          view.dispatch,
        );
      }
      view.focus();
      onAnnounceRef.current?.(translate(getCurrentLocale(), 'visual.announce.insertedTag', { tag: choice.spec.tag }));
    };

    const handleInsertSpecialAction = (action: InsertMenuSpecialAction) => {
      const explicitPos = gapInsertContext?.insertPos ?? null;
      setInsertMenuOpen(false);
      setGapInsertContext(null);
      setInsertMenuInlineOnly(false);
      consumeSlashTrigger();
      if (action.id === 'reuse') {
        onOpenConrefDialog?.(explicitPos !== null ? { insertPos: explicitPos } : undefined);
        return;
      }
      viewRef.current?.focus();
    };

    // Reuse entry points are always offered next to the element list: authors who think in
    // "insert the note I already wrote" should not have to guess the conref/copy-workflow.
    const insertMenuSpecialActions = useMemo<InsertMenuSpecialAction[]>(() => {
      if (readOnly || !onOpenConrefDialog) return [];
      return [
        {
          id: 'reuse',
          label: t('insertMenu.reuseSnippet'),
          hint: t('insertMenu.reuseSnippetHint'),
          keywords: t('insertMenu.reuseKeywords')
            .split(',')
            .map((token) => token.trim())
            .filter(Boolean),
        },
      ];
    }, [readOnly, onOpenConrefDialog, t]);

    const activeMenuGroups = insertMenuInlineOnly
      ? (gapInsertContext?.groups ?? latestSnapshot?.insertGroups ?? [])
          .map((group) => ({
            ...group,
            items: group.items.filter((spec) => spec.kind === 'inline'),
          }))
          .filter((group) => group.items.length > 0)
      : (gapInsertContext?.groups ?? latestSnapshot?.insertGroups ?? []);

    const bubbleKey = inlineBubble ? `${inlineBubble.info.from}-${inlineBubble.info.to}` : null;

    // Recomputed each render so the gutter actions always reflect the live content model
    const blockLiveContainer = blockHandle
      ? (viewRef.current?.state.doc.nodeAt(blockHandle.target.containerPos) ??
        blockHandle.target.containerNode)
      : null;
    const activeTaskModel = viewRef.current
      ? resolveTaskModelForDocument(viewRef.current.state.doc)
      : 'strict';
    const blockInsertGroups =
      blockHandle && blockLiveContainer
        ? buildBlockInsertGroups(
            blockHandle.target.containerTag,
            blockHandle.target.containerDepth,
            getPmChildTags(blockLiveContainer),
            activeTaskModel,
          )
        : [];
    const blockCanInsert = blockInsertGroups.some((group) => group.items.length > 0);
    const blockCanDuplicate =
      blockHandle && blockLiveContainer
        ? canDuplicateBlock(
            blockHandle.target.containerTag,
            blockLiveContainer,
            blockHandle.target.blockTag,
            activeTaskModel,
          )
        : false;
    // Deleting structure must respect the ordered content model: required slots, the last item of a
    // `oneOrMore` slot and the root element are refused (`checkChildRemoval`).
    const blockDeleteObstacle =
      blockHandle && blockLiveContainer
        ? checkChildRemoval(
            blockHandle.target.containerTag,
            blockHandle.target.blockTag,
            getPmChildTags(blockLiveContainer),
            activeTaskModel,
          )
        : null;
    const blockDeleteBlockedReason = blockDeleteObstacle
      ? blockDeleteObstacle.code === 'root-element'
        ? t('block.deleteBlockedRoot')
        : blockDeleteObstacle.code === 'required-policy'
          ? t('block.deleteBlockedPolicy', { tag: blockDeleteObstacle.childTag, parent: blockDeleteObstacle.parentTag })
          : blockDeleteObstacle.code === 'last-of-one-or-more'
            ? t('block.deleteBlockedLast', { tag: blockDeleteObstacle.childTag, parent: blockDeleteObstacle.parentTag })
            : t('block.deleteBlockedRequired', { tag: blockDeleteObstacle.childTag, parent: blockDeleteObstacle.parentTag })
      : null;
    const blockLiveNode =
      blockHandle && viewRef.current
        ? (viewRef.current.state.doc.nodeAt(blockHandle.target.blockPos) ??
          blockHandle.target.blockNode)
        : null;
    const blockLiveAttrs = blockLiveNode ? getPmNodeRawAttrs(blockLiveNode) : [];
    const blockHasId = Boolean(getRawAttr(blockLiveAttrs, 'id'));
    const blockCanMakeReusable = Boolean(
      blockHandle &&
        blockLiveNode &&
        !readOnly &&
        blockHandle.target.blockPos > 0 &&
        !getRawAttr(blockLiveAttrs, 'conref') &&
        !getRawAttr(blockLiveAttrs, 'conkeyref') &&
        !NON_REUSABLE_BLOCK_TAGS.has(blockHandle.target.blockTag),
    );
    const blockMenuOptions =
      blockMenuOpen && blockHandle
        ? getBlockConvertOptions(
            viewRef.current?.state.doc.nodeAt(blockHandle.target.blockPos) ??
              blockHandle.target.blockNode,
            blockHandle.target.containerTag,
            activeTaskModel,
          )
        : null;

    const ditavalTopicSummary = summarizeDitavalTopics(activeDitaval, viewRef.current);

    const reviewControls =
      !readOnly || trackChangesEnabled || pendingChangesCount > 0 ? (
        <>
          {!readOnly ? (
            <button
              type="button"
              data-testid="track-changes-toggle"
              aria-pressed={trackChangesEnabled}
              title={t('review.trackChanges.enableTitle')}
              onClick={() => useReviewStore.getState().toggleTrackChanges()}
              className={`inline-flex h-6 shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] font-medium transition-colors ${
                trackChangesEnabled
                  ? 'border-emerald-400 bg-emerald-100 text-emerald-900'
                  : 'border-slate-300 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800'
              }`}
            >
              <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('review.trackChanges.label')}</span>
              {pendingChangesCount > 0 ? (
                <span className="rounded-full bg-white/70 px-1 font-mono text-[10px] text-slate-700">
                  {pendingChangesCount}
                </span>
              ) : null}
            </button>
          ) : null}
          {trackChangesEnabled || pendingChangesCount > 0 ? (
            <div
              data-testid="review-display-mode"
              role="group"
              aria-label={t('review.displayMode.label')}
              className="inline-flex shrink-0 overflow-hidden rounded border border-slate-300 bg-white"
            >
              {REVIEW_DISPLAY_MODES.map(({ mode, labelKey }) => (
                <button
                  key={mode}
                  type="button"
                  data-testid={`review-display-mode-${mode}`}
                  aria-pressed={reviewDisplayMode === mode}
                  title={t(labelKey)}
                  onClick={() => useReviewStore.getState().setDisplayMode(mode)}
                  className={`h-6 px-1.5 text-[11px] font-medium transition-colors ${
                    reviewDisplayMode === mode
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>
          ) : null}
          {reviewPreviewLocked ? (
            <span
              data-testid="review-readonly-preview"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 text-[10.5px] font-medium text-amber-800"
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
              {t('review.trackChanges.readOnlyPreview')}
            </span>
          ) : null}
        </>
      ) : null;

    const acceptOxyChange = () => {
      if (!oxyPopover) return;
      internalHandleRef.current?.acceptTrackedChangeById(oxyPopover.id);
      setOxyPopover(null);
    };
    const rejectOxyChange = () => {
      if (!oxyPopover) return;
      internalHandleRef.current?.rejectTrackedChangeById(oxyPopover.id);
      setOxyPopover(null);
    };
    const showOxyInReview = () => {
      if (!oxyPopover) return;
      const review = useReviewStore.getState();
      review.setFilter('changes');
      review.setActiveItemId(oxyPopover.id);
      onOpenReviewTabRef.current?.();
      setOxyPopover(null);
    };

    const subHeaderProps = {
      activeDitaval,
      activeDitavalPath: activeDitavalPath ?? null,
      ditavalTopicSummary,
      tagModeSlot: (
        <TagModeSwitch
          tagDisplayMode={tagDisplayMode}
          onChangeTagDisplayMode={onChangeTagDisplayMode}
        />
      ),
      saveSlot,
      contextSlot,
      findOpen: findState?.open ?? false,
      onToggleFind: toggleFindBar,
      reviewControlsSlot: reviewControls,
    } satisfies VisualEditorSubHeaderProps;

    return (
      <div className="flex h-full flex-col bg-slate-100/80">
        {/* One chrome row: the display strip (tag disclosure) and the topic actions
            (delegation / lock / save) share the formatting bar's border and padding instead of
            stacking a second bar above it. Only the toolbar track shrinks — it scrolls sideways —
            so the row stays one line tall. Read-only topics have no formatting bar to merge with,
            so the strip keeps its own row there. */}
        {formattingBarSlot ? (
          <div
            data-testid="visual-formatting-bar"
            className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3 py-1"
          >
            <VisualEditorSubHeader {...subHeaderProps} merged toolbarSlot={formattingBarSlot} />
          </div>
        ) : (
          <VisualEditorSubHeader {...subHeaderProps} />
        )}

        {/* The document canvas. The tag-disclosure switch sits in the chrome row above (wired through
            `subHeaderProps`), and the outline toggle lives on the stage's left edge, so nothing overlays
            the paper. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* In-document find & replace. Docked inside the document pane (below the chrome row,
              above the paper) so it never spans across `EditorTabBar` / `TopicInspector`. */}
          {findState?.open ? (
            <VisualFindBar
              state={findState}
              readOnly={readOnly}
              onPatch={patchFind}
              onNext={() => navigateFindMatch(1)}
              onPrev={() => navigateFindMatch(-1)}
              onReplace={replaceFindMatch}
              onReplaceAll={replaceAllFindMatches}
              canUndoReplace={replaceUndoDepth > 0 && historyCanUndo}
              onUndoReplace={handleFindUndoReplace}
              onClose={closeFindBar}
            />
          ) : null}
          <div
            className="dita-scroller relative min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8"
            onKeyDown={
              (readOnly || reviewPreviewLocked) && onReadOnlyEditAttempt
                ? (event) => {
                    // `final` / `original` are read-only previews: typing must nudge instead of
                    // silently editing text that is hidden behind the collapsed PIs.
                    if (isReadOnlyEditKeystroke(event)) onReadOnlyEditAttempt();
                  }
                : undefined
            }
          >
            <div
              className={`dita-paper dita-tag-mode-${tagDisplayMode} mx-auto min-h-[calc(100%-0.5rem)] max-w-[880px] rounded-xl border border-slate-200/90 bg-white px-7 py-7 shadow-sm sm:px-10 sm:py-9`}
            >
              <div ref={mountRef} />
            </div>

            {/* Phase 25 Stage 2: non-blocking Smart Paste summary + "switch to plain text". */}
            <SmartPasteToast info={smartPasteInfo} onDismiss={() => setSmartPasteInfo(null)} />

            {/*
              Phase 25 Stage 2: the gap "Paste" button could not read the system clipboard.
              The caret is already on the gap, so this compact status only asks for Cmd/Ctrl+V.
            */}
            {gapPasteHint ? (
              <div
                className="dita-gap-paste-hint absolute bottom-4 left-4 z-50 flex max-w-sm items-start gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs leading-snug text-slate-700 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                role="status"
                aria-live="polite"
                data-testid="gap-paste-hint"
                data-status={gapPasteHint}
              >
                <span className="flex-1">
                  {translate(
                    locale,
                    gapPasteHint === 'empty' ? 'decor.pasteEmptyHint' : 'decor.pasteDeniedHint',
                  )}
                </span>
                <button
                  type="button"
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
                  onClick={() => setGapPasteHint(null)}
                  aria-label={t('common.close')}
                  data-testid="gap-paste-hint-dismiss"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ) : null}

            <InsertElementMenu
              open={!readOnly && insertMenuOpen}
              groups={activeMenuGroups}
              anchorRect={insertMenuAnchor}
              isSlashTrigger={insertIsSlash}
              explicitInsertPos={gapInsertContext?.insertPos ?? null}
              specialActions={insertMenuSpecialActions}
              onSelectSpecialAction={handleInsertSpecialAction}
              onSelect={handleInsertChoice}
              onClose={() => {
                slashPosRef.current = null;
                setGapInsertContext(null);
                setInsertMenuInlineOnly(false);
                setInsertMenuOpen(false);
                viewRef.current?.focus();
              }}
            />

            {!readOnly && inlineBubble && !insertMenuOpen && dismissedBubbleKey !== bubbleKey ? (
              <InlineBubbleToolbar
                anchor={{ top: inlineBubble.top, left: inlineBubble.left }}
                contextTag={inlineBubble.info.contextTag}
                items={inlineBubble.info.items}
                activeTags={inlineBubble.info.activeTags}
                onApply={applyInlineBubbleTag}
                onOpenMore={openInlineMoreMenu}
                onClose={() => setDismissedBubbleKey(bubbleKey)}
                onAiRequest={
                  readOnly
                    ? undefined
                    : (kind) => {
                        setDismissedBubbleKey(bubbleKey);
                        onAiRequest?.(kind);
                      }
                }
                onComment={() => openSelectionCommentComposer(viewRef.current)}
              />
            ) : null}

            {/* Read-only / preview topics: selection still deserves a lightweight comment entry
                (`viewer` identities review without editing). */}
            {readonlyCommentBubble && (readOnly || reviewPreviewLocked) ? (
              <div
                className="dita-readonly-comment-bubble"
                style={{ top: readonlyCommentBubble.top, left: readonlyCommentBubble.left }}
              >
                <button
                  type="button"
                  data-testid="readonly-add-comment"
                  title={t('review.comment.addTitle')}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => openSelectionCommentComposer(viewRef.current)}
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('review.comment.add')}</span>
                  <kbd className="dita-readonly-comment-kbd">
                    {locale === 'zh-CN' ? 'Ctrl+Alt+M' : '⌘⌥M'}
                  </kbd>
                </button>
              </div>
            ) : null}

            {/* Click-to-review popover for a tracked change (`oxy_insert` range / `oxy_delete` chip). */}
            {oxyPopover ? (
              <div
                className="dita-oxy-popover"
                role="dialog"
                aria-label={t('review.trackChanges.popoverTitle')}
                data-testid="oxy-change-popover"
                style={{
                  top: Math.min(Math.max(8, oxyPopover.top), Math.max(8, window.innerHeight - 200)),
                  left: Math.min(Math.max(8, oxyPopover.left), Math.max(8, window.innerWidth - 288)),
                }}
              >
                <div className="dita-oxy-popover-head">
                  <span className="dita-oxy-popover-kind">
                    {oxyPopover.kind === 'insert'
                      ? t('review.trackChanges.insertBadge')
                      : t('review.trackChanges.deleteBadge')}
                  </span>
                  <span className="dita-oxy-popover-author">
                    {oxyPopover.author || t('review.comment.unknownAuthor')}
                  </span>
                  <span className="dita-oxy-popover-time">
                    {formatReviewTimestamp(oxyPopover.timestamp)}
                  </span>
                  <button
                    type="button"
                    className="dita-oxy-popover-close"
                    aria-label={t('review.comment.cancel')}
                    onClick={() => setOxyPopover(null)}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
                {oxyPopover.preview ? (
                  <p className="dita-oxy-popover-preview">{oxyPopover.preview}</p>
                ) : null}
                <div className="dita-oxy-popover-actions">
                  <button
                    type="button"
                    data-testid="oxy-popover-accept"
                    disabled={readOnly || reviewPreviewLocked}
                    onClick={acceptOxyChange}
                    className="dita-oxy-popover-accept"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('review.trackChanges.accept')}
                  </button>
                  <button
                    type="button"
                    data-testid="oxy-popover-reject"
                    disabled={readOnly || reviewPreviewLocked}
                    onClick={rejectOxyChange}
                    className="dita-oxy-popover-reject"
                  >
                    {t('review.trackChanges.reject')}
                  </button>
                  <button
                    type="button"
                    data-testid="oxy-popover-show-in-review"
                    onClick={showOxyInReview}
                    className="dita-oxy-popover-link"
                  >
                    {t('review.trackChanges.showInReview')}
                  </button>
                </div>
              </div>
            ) : null}

            {!readOnly && blockHandle && !insertMenuOpen ? (
              <BlockHandle
                top={blockHandle.top}
                left={blockHandle.left}
                blockTag={blockHandle.target.blockTag}
                containerTag={blockHandle.target.containerTag}
                dragging={blockDragging}
                menuOptions={blockMenuOptions}
                canInsert={blockCanInsert}
                canMove={blockHandle.target.movable}
                canDuplicate={blockCanDuplicate}
                canDelete={blockDeleteObstacle === null}
                deleteBlockedReason={blockDeleteBlockedReason}
                canMakeReusable={blockCanMakeReusable}
                hasId={blockHasId}
                onMakeReusable={makeBlockReusable}
                onExtractToReuse={extractBlockToReuse}
                onInsert={openInsertMenuAfterBlock}
                onToggleMenu={() => setBlockMenuOpen((open) => !open)}
                onStartDrag={startBlockDrag}
                onConvert={convertBlockTo}
                onDuplicate={duplicateBlock}
                onDelete={deleteBlock}
                onCloseMenu={() => setBlockMenuOpen(false)}
              />
            ) : null}

            {!readOnly && blockDropGap ? (
              <div
                className="dita-block-drop-indicator"
                style={{ top: blockDropGap.top, left: blockDropGap.left, width: blockDropGap.width }}
                aria-hidden
              />
            ) : null}
          </div>
        </div>

        {/* Phase 25 Stage 1: fixed-position glossary hover card (never clipped by the canvas). */}
        <GlossaryHoverCard
          request={glossaryHover}
          onClose={() => setGlossaryHover(null)}
          {...(onOpenGlossaryEntry ? { onOpenEntry: onOpenGlossaryEntry } : {})}
        />
      </div>
    );
  },
);
