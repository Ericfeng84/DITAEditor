import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import {
  EditorState,
  Selection as PmSelection,
  TextSelection,
  type Transaction,
} from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { dropCursor } from 'prosemirror-dropcursor';
import { GapCursor, gapCursor } from 'prosemirror-gapcursor';
import { isValidGapCursor } from './gap-cursor-utils.js';
import { history } from 'prosemirror-history';
import {
  getPmDocTitle,
  getPmNodeRawAttrs,
  getPmNodeTagName,
  isChildAllowed,
  getRawAttr,
  pmDocToXml,
  xmlToPmDoc,
  type DitavalDisplayMode,
  type DocumentSemanticOverlay,
  type ParsedDitaval,
  type RawAttrs,
} from '@dita/core';
import type { TagDisplayMode } from '../../store/editor-store';
import { resolveTaskModelForDocument } from '../structure-options';
import { buildDitaKeymapPlugins } from './keymap';
import { createDitaDecorationsPlugin, type BlockGapOpenMenuPayload } from './decorations';
import { createDitaStructurePlugin } from './structure-decorations';
import { createPrologCollapsePlugin } from './prolog-collapse.js';
import { createVisualFindPlugin, openVisualFind } from './find-plugin.js';
import {
  createReviewPlugin,
  refreshReviewDecorations,
  type ReviewRangeClickInfo,
} from './track-changes-plugin.js';
import {
  createSmartPastePlugin,
  type SmartPasteAppliedInfo,
} from './smart-paste-plugin.js';

/**
 * Phase 25 Stage 2 — clicking the `.dita-paper` padding below the last block places a `GapCursor`
 * after the document root's last child (or the nearest position when a gap is not valid there), so
 * typing / pasting at that empty area targets a real position *outside* the last tag.
 */
function placeGapCursorAtPaperTail(view: EditorView, event: MouseEvent): boolean {
  if (event.button !== 0) return false;
  const target = event.target;
  if (!(target instanceof Element)) return false;
  const paper = target.closest('.dita-paper');
  if (!paper) return false;
  // Clicks that land inside the editable document already resolve to a real position.
  if (target.closest('.ProseMirror')) return false;
  if (target !== paper && !target.classList.contains('dita-paper-tail')) return false;
  const end = view.state.doc.content.size;
  const $end = view.state.doc.resolve(end);
  const nextSelection = isValidGapCursor($end) ? new GapCursor($end) : PmSelection.near($end, -1);
  view.dispatch(view.state.tr.setSelection(nextSelection).scrollIntoView());
  view.focus();
  return true;
}

type DomPoint = { node: Node; offset: number };

/** Resolve a document position to a DOM point, tolerating stale positions during teardown. */
function domPointOf(view: EditorView, pos: number): DomPoint | null {
  try {
    const resolved = view.domAtPos(pos);
    return { node: resolved.node, offset: resolved.offset };
  } catch {
    return null;
  }
}

/** `true` when two DOM points resolve to the same boundary (element vs. text-node offsets). */
function sameDomBoundary(a: DomPoint, b: DomPoint): boolean {
  if (a.node === b.node && a.offset === b.offset) return true;
  try {
    const rangeA = document.createRange();
    rangeA.setStart(a.node, a.offset);
    rangeA.collapse(true);
    const rangeB = document.createRange();
    rangeB.setStart(b.node, b.offset);
    rangeB.collapse(true);
    return rangeA.compareBoundaryPoints(Range.START_TO_START, rangeB) === 0;
  } catch {
    return false;
  }
}

function nativeSelectionMatches(native: Selection, anchor: DomPoint, head: DomPoint): boolean {
  if (native.rangeCount === 0) return false;
  // Compare the native *anchor/focus* pair, not the normalized start/end range: a
  // right-to-left drag has focus before anchor, and comparing start/end would never match and
  // re-write the selection on every transaction.
  return (
    sameDomBoundary({ node: native.anchorNode ?? document.body, offset: native.anchorOffset }, anchor) &&
    sameDomBoundary({ node: native.focusNode ?? document.body, offset: native.focusOffset }, head)
  );
}

/**
 * Mirror a read-only ProseMirror selection into the browser's native `Selection`.
 *
 * `prosemirror-view` prevents the default `mousedown` behavior and sets the selection
 * programmatically. In a non-editable view it then refuses to call `selectionToDOM()` (no native
 * selection existed before the prevented event), so `window.getSelection()` stays empty: the
 * floating comment bubble appears but the user sees no highlight and cannot copy. Writing the
 * selection back through `domAtPos` restores the native highlight, the copy shortcut and the
 * browser's own selection painting.
 */
function syncReadonlyNativeSelection(view: EditorView, tr: Transaction): void {
  if (view.editable || !tr.selectionSet) return;
  const { selection } = view.state;
  // Only text selections are mirrored; node selections (images) have their own affordance.
  if (!(selection instanceof TextSelection)) return;

  // Never steal the selection from the review composer / any input outside the canvas.
  const active = document.activeElement;
  const canvasOwnsFocus =
    !active ||
    active === document.body ||
    active === document.documentElement ||
    view.dom.contains(active);
  const pointerDriven = Boolean(tr.getMeta('pointer'));
  if (!canvasOwnsFocus && !pointerDriven) return;
  if (selection.empty && !pointerDriven) return;

  const anchor = domPointOf(view, selection.anchor);
  const head = domPointOf(view, selection.head);
  if (!anchor || !head) return;
  // `domAtPos` may resolve a boundary position onto the editable root itself (it does at the
  // very start/end of the document). Selecting from/to the root container would paint the whole
  // article, so such a resolution is skipped entirely.
  if (anchor.node === view.dom || head.node === view.dom) return;
  if (!view.dom.contains(anchor.node) || !view.dom.contains(head.node)) return;

  const native = window.getSelection();
  if (!native) return;
  if (nativeSelectionMatches(native, anchor, head)) return;

  if (selection.empty) {
    try {
      native.collapse(anchor.node, anchor.offset);
    } catch {
      // Detached node view: leave the browser selection alone.
    }
    return;
  }

  try {
    native.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
  } catch {
    // Older engines without `setBaseAndExtent`: a plain Range still paints the highlight.
    try {
      const range = document.createRange();
      range.setStart(anchor.node, anchor.offset);
      range.setEnd(head.node, head.offset);
      native.removeAllRanges();
      native.addRange(range);
    } catch {
      // Selection not addressable (detached node view): leave the browser selection alone.
    }
  }
}
import { createDitaNodeViews, type GlossaryHoverRequest, type SemanticViewRegistry } from './node-views';
import { hydrateEmptyContainerAtPos, insertReuseElementAtPos } from './commands';
import { cdataSafeTextInputTransaction } from './cdata-input-guard.js';
import { hasConrefDragPayload, readConrefDragPayload } from './conref-drag.js';
import { getCurrentLocale, translate } from '../../i18n/index.js';
import { useReviewStore } from '../../store/review-store.js';
import { useGitStore } from '../../store/git-store.js';
import type { InlineBubbleInfo } from './inline-selection';
import type { BlockHandleTarget } from './block-transforms';
import type { InsertContextGroup } from './selection-info';

/**
 * Interactive controls living inside the canvas that own their own native mouse behaviour.
 * A read-only drag that starts on one of them must not have its anchor rewritten.
 */
const READONLY_DRAG_EXCLUSIONS = 'button, input, select, textarea, [contenteditable="true"]';

/**
 * Re-start a read-only drag at the mousedown point (QA defect D2).
 *
 * `prosemirror-view`'s `MouseDown` asks `isInSelection()` whether the press could be a drag of the
 * *existing* selection. When the answer is yes it neither anchors a fresh selection
 * (`select(this.startPos, true)`) nor calls `event.preventDefault()`. In an editable view the
 * browser's own caret handling papers over that; in a read-only view nothing does, so the stale
 * anchor survives: dragging another phrase over-extends to the whole textblock, and re-dragging the
 * same phrase collapses to a caret (`window.getSelection()` ends up empty).
 *
 * Collapsing the ProseMirror selection onto the press point *before* the built-in handler runs makes
 * `isInSelection()` return `false` (it bails out on `selection.empty`), so ProseMirror anchors and
 * extends the drag exactly like a first drag. `syncReadonlyNativeSelection` then collapses the stale
 * native highlight on the same transaction, and `event.shiftKey` presses (extend-selection) keep
 * their existing anchor untouched because they never re-anchor in the first place.
 */
function resetReadonlyDragAnchor(view: EditorView, event: MouseEvent): void {
  if (view.editable || event.button !== 0 || event.shiftKey) return;
  if (view.state.selection.empty) return;
  const target = event.target;
  if (target instanceof Element && target.closest(READONLY_DRAG_EXCLUSIONS)) return;
  const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (!coords) return;
  const { doc } = view.state;
  let selection: PmSelection;
  try {
    const $pos = doc.resolve(coords.pos);
    selection = $pos.parent.inlineContent
      ? TextSelection.create(doc, coords.pos)
      : PmSelection.near($pos);
  } catch {
    // A click on the canvas padding / a detached position: leave the pressed event to ProseMirror.
    return;
  }
  view.dispatch(view.state.tr.setSelection(selection).setMeta('pointer', true));
}

export interface VisualEditorViewDeps {
  xml: string;
  reloadToken: number;
  mountRef: RefObject<HTMLDivElement | null>;
  viewRef: RefObject<EditorView | null>;
  pinnedPosRef: RefObject<number | null>;
  slashPosRef: RefObject<number | null>;
  tagModeRef: RefObject<TagDisplayMode>;
  localeRef: RefObject<'zh-CN' | 'en'>;
  readOnlyRef: RefObject<boolean>;
  semanticOverlayRef: RefObject<DocumentSemanticOverlay | null>;
  activeDitavalRef: RefObject<ParsedDitaval | null>;
  ditavalModeRef: RefObject<DitavalDisplayMode>;
  onJumpToSourceRef: RefObject<
    ((filePath: string, line?: number, elementId?: string) => void) | undefined
  >;
  /**
   * Phase 25 Stage 1: forwards glossary hover requests (`<term keyref>` / `<abbreviated-form keyref>`)
   * from the inline node views to the React `GlossaryHoverCard`.
   */
  onGlossaryHoverRef: RefObject<((request: GlossaryHoverRequest | null) => void) | undefined>;
  onXrefRef: RefObject<() => void>;
  /** Opens the image-edit dialog for the `<image>` node at the given position. */
  onEditImageRef: RefObject<((nodePos: number) => void) | undefined>;
  onXmlChangeRef: RefObject<(nextXml: string, nextTitle: string | null) => void>;
  onAnnounceRef: RefObject<((message: string) => void) | undefined>;
  resolveImageSrcRef: RefObject<((href: string) => string | null) | undefined>;
  semanticRegistryRef: RefObject<SemanticViewRegistry>;
  blockDragRef: RefObject<{
    target: BlockHandleTarget;
    startX: number;
    startY: number;
    active: boolean;
  } | null>;
  blockDragGapRef: RefObject<number | null>;
  /** Phase 24: path of the topic currently rendered, keyed into `reviewStore.threadsByFile`. */
  filePathRef: RefObject<string | null>;
  /** Phase 24: opens the inline accept/reject popover for a clicked tracked change. */
  onReviewRangeClickRef: RefObject<((info: ReviewRangeClickInfo) => void) | undefined>;
  setInsertMenuOpen: Dispatch<SetStateAction<boolean>>;
  setGapInsertContext: Dispatch<
    SetStateAction<{ insertPos: number; groups: InsertContextGroup[] } | null>
  >;
  setInsertMenuInlineOnly: Dispatch<SetStateAction<boolean>>;
  setDismissedBubbleKey: Dispatch<SetStateAction<string | null>>;
  setInlineBubble: Dispatch<
    SetStateAction<{ info: InlineBubbleInfo; top: number; left: number } | null>
  >;
  setBlockHandle: Dispatch<
    SetStateAction<{ target: BlockHandleTarget; top: number; left: number } | null>
  >;
  setBlockMenuOpen: Dispatch<SetStateAction<boolean>>;
  setBlockDragging: Dispatch<SetStateAction<boolean>>;
  setBlockDropGap: Dispatch<
    SetStateAction<{ gap: number; top: number; left: number; width: number } | null>
  >;
  openInsertMenuAtCaret: (slashMode: boolean) => void;
  selectTagNodeFromDecoration: (nodePos: number, direction?: 'open' | 'close') => void;
  /** Phase 25 Stage 2: place a `GapCursor` between two blocks (block inserter divider click). */
  handleFocusGapPos: (insertPos: number) => void;
  /** Phase 25 Stage 2: the explicit "Paste" button reads the system clipboard and smart-pastes. */
  handlePasteAtGapPos: (insertPos: number) => void;
  handleGapQuickInsert: (tagName: string, insertPos: number) => void;
  handleOpenGapInsertMenu: (payload: BlockGapOpenMenuPayload) => void;
  emitSnapshot: (state: EditorState) => void;
  /** Reports the document only when it actually changed (outline rebuild trigger). */
  onDocChangeRef: RefObject<((doc: PMNode) => void) | undefined>;
  syncInlineBubble: (view: EditorView) => void;
  syncBlockHandle: (view: EditorView) => void;
  /** Mirrors the in-document find plugin state into React so `VisualFindBar` can render it. */
  syncFind: (view: EditorView) => void;
  /** Phase 25 Stage 2: Phase 13 draft-image upload for smart-pasted images (absent offline). */
  onUploadImageRef: RefObject<
    ((file: File) => Promise<{ relativeHref: string } | null>) | undefined
  >;
  /** Phase 25 Stage 2: forwards the conversion summary to React so `SmartPasteToast` renders. */
  onSmartPasteAppliedRef: RefObject<((info: SmartPasteAppliedInfo) => void) | undefined>;
  /** Phase 25 Stage 2: reports a denied/unsupported/empty clipboard read on the gap paste button. */
  onGapPasteFallbackRef: RefObject<
    ((status: 'empty' | 'denied' | 'unsupported') => void) | undefined
  >;
}

/**
 * Build (or rebuild) the ProseMirror `EditorView` for the visual DITA editor.
 *
 * The view is created once per `reloadToken`, so document switches and Source -> Visual
 * transitions restart cleanly, while every other prop is read through refs to keep the
 * view (and its undo history) alive across re-renders.
 */
export function useVisualEditorView(deps: VisualEditorViewDeps): void {
  const {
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
    onEditImageRef,
    onXmlChangeRef,
    onAnnounceRef,
    resolveImageSrcRef,
    semanticRegistryRef,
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
    onDocChangeRef,
    syncInlineBubble,
    syncBlockHandle,
    syncFind,
    onUploadImageRef,
    onSmartPasteAppliedRef,
    onGapPasteFallbackRef,
  } = deps;

  useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      // A browser drop can arrive already cancelled (`defaultPrevented`), in which case
      // ProseMirror's `eventBelongsToView` guard skips its handlers and `handleDrop` never runs.
      // Applying reuse drops from the mount container keeps them working; the WeakSet keeps the
      // ProseMirror path from inserting twice when both listeners see the same event.
      const appliedDrops = new WeakSet<Event>();
      const applyConrefDrop = (editorView: EditorView, event: DragEvent) => {
        if (appliedDrops.has(event)) return;
        const payload = readConrefDragPayload(event.dataTransfer);
        if (!payload) return;
        appliedDrops.add(event);
        if (readOnlyRef.current) return;
        const announceDrop = (dropped: boolean) =>
          onAnnounceRef.current?.(
            translate(
              getCurrentLocale(),
              dropped ? 'visual.announce.conrefDropped' : 'visual.announce.conrefDropBlocked',
              { tag: payload.tagName },
            ),
          );
        const coords = editorView.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!coords) {
          // Dropped in the canvas padding: never fall back to the caret, that would mutate a
          // spot the user did not aim at.
          announceDrop(false);
          return;
        }
        const attrs: RawAttrs = [
          { name: payload.attrName, value: payload.value, namespaceURI: null },
        ];
        const inserted = insertReuseElementAtPos(payload.tagName, coords.pos, attrs)(
          editorView.state,
          editorView.dispatch,
        );
        announceDrop(inserted);
        if (inserted) editorView.focus();
      };

      let initialDoc;
      try {
        initialDoc = xmlToPmDoc(xml, { position: false }).pmDoc;
      } catch {
        return;
      }

      pinnedPosRef.current = null;
      slashPosRef.current = null;
      setInsertMenuOpen(false);
      setGapInsertContext(null);
      setInsertMenuInlineOnly(false);
      setDismissedBubbleKey(null);
      setInlineBubble(null);
      setBlockHandle(null);
      setBlockMenuOpen(false);
      setBlockDragging(false);
      setBlockDropGap(null);
      blockDragRef.current = null;
      blockDragGapRef.current = null;

      const state = EditorState.create({
        doc: initialDoc,
        plugins: [
          history(),
          // In-document find & replace. Mounted before the keymap so `Mod-f` / `Mod-h` can
          // dispatch into its state, and kept mounted in read-only mode (finding stays usable).
          createVisualFindPlugin(),
          // Phase 24: Oxygen PI highlighting + SME anchors + tracked-edit interception. Mounted
          // BEFORE the keymaps: `baseKeymap`'s `deleteSelection` would otherwise delete a text
          // selection untracked (Track Changes must see Backspace/Delete first). Always mounted:
          // decorations stay useful in read-only mode, edits are gated internally.
          createReviewPlugin({
            getAuthor: () => useGitStore.getState().currentUser?.displayName ?? '',
            getTrackChangesEnabled: () => useReviewStore.getState().trackChangesEnabled,
            getDisplayMode: () => useReviewStore.getState().displayMode,
            isReadOnly: () => readOnlyRef.current,
            getThreads: () => {
              const filePath = filePathRef.current;
              if (!filePath) return [];
              return useReviewStore.getState().threadsByFile[filePath] ?? [];
            },
            getActiveItemId: () => useReviewStore.getState().activeItemId,
            getComposerAnchor: () => {
              const pending = useReviewStore.getState().pendingComposer;
              const filePath = filePathRef.current;
              if (!pending || !filePath || pending.filePath !== filePath) return null;
              return { pmFrom: pending.pmFrom, pmTo: pending.pmTo };
            },
            onStructuralBypass: () =>
              useReviewStore
                .getState()
                .showStructuralNotice(
                  translate(getCurrentLocale(), 'review.trackChanges.structuralBypassNotice'),
                ),
            onReviewRangeClick: (info) => onReviewRangeClickRef.current?.(info),
          }),
          // Phase 25 Stage 2: Smart Paste. Mounted immediately AFTER the review plugin so Track
          // Changes keeps priority on pure plain-text paste; structural pastes bypass it.
          createSmartPastePlugin({
            isReadOnly: () => readOnlyRef.current,
            isTrackChangesActive: () => useReviewStore.getState().trackChangesEnabled,
            onStructuralBypass: () =>
              useReviewStore
                .getState()
                .showStructuralNotice(
                  translate(getCurrentLocale(), 'review.trackChanges.structuralBypassNotice'),
                ),
            getUploadImage: () => onUploadImageRef.current,
            onSmartPasteApplied: (info) => onSmartPasteAppliedRef.current?.(info),
            // The explicit gap "Paste" button reports a blocked/empty system clipboard here; the
            // user only needs to press Cmd/Ctrl+V because the caret is already on the gap.
            onAnnounce: (message) => onAnnounceRef.current?.(message),
            onFallbackHint: (status) => onGapPasteFallbackRef.current?.(status),
          }),
          ...buildDitaKeymapPlugins({
            onOpenInsertMenu: () => {
              slashPosRef.current = null;
              openInsertMenuAtCaret(false);
            },
            onOpenXrefDialog: () => onXrefRef.current(),
            onOpenFind: (replace) => {
              const current = viewRef.current;
              if (current) openVisualFind(current, { replace });
            },
          }),
          createDitaDecorationsPlugin(
            tagModeRef.current,
            {
              onSelectTagNode: selectTagNodeFromDecoration,
              onFocusGap: handleFocusGapPos,
              onPasteAtGap: handlePasteAtGapPos,
              onQuickInsertBlock: handleGapQuickInsert,
              onOpenGapInsertMenu: handleOpenGapInsertMenu,
              onJumpToSource: (filePath, line, elementId) =>
                onJumpToSourceRef.current?.(filePath, line, elementId),
            },
            {
              overlay: semanticOverlayRef.current,
              ditaval: activeDitavalRef.current,
              ditavalDisplayMode: ditavalModeRef.current,
            },
            localeRef.current,
            readOnlyRef.current,
          ),
          // Guide + (non-blocking) diagnose: ordered DITA content models never reject transactions,
          // they only mark out-of-order / over-cardinality children inline.
          createDitaStructurePlugin(
            localeRef.current,
            resolveTaskModelForDocument(initialDoc),
          ),
          dropCursor({ color: '#2563eb', width: 2 }),
          gapCursor(),
          // Keeps the `<prolog>` metadata drawer's collapsed state out of the NodeView DOM so
          // decoration-driven redraws cannot re-collapse an expanded drawer.
          createPrologCollapsePlugin(),
        ],
      });

      const view = new EditorView(container, {
        state,
        nodeViews: createDitaNodeViews({
          resolveImageSrc: (href) => resolveImageSrcRef.current?.(href) ?? null,
          getSemanticOverlay: () => semanticOverlayRef.current,
          semanticRegistry: semanticRegistryRef.current,
          isReadOnly: () => readOnlyRef.current,
          onJumpToSource: (filePath, line, elementId) =>
            onJumpToSourceRef.current?.(filePath, line, elementId),
          onGlossaryHover: (request) => onGlossaryHoverRef.current?.(request),
          onEditImage: (nodePos) => onEditImageRef.current?.(nodePos),
        }),
        attributes: {
          class: 'dita-prosemirror-doc',
          spellcheck: 'false',
        },
        editable: () =>
          !readOnlyRef.current && useReviewStore.getState().displayMode === 'all',
        handleTextInput(editorView, from, to, text) {
          // Read-only documents never open the `/` insert menu (the view is not editable, but the
          // handler is kept honest for IME / programmatic input paths).
          if (readOnlyRef.current) return false;
          // BUG-04: typing while an `xml_cdata_inline` atom is selected must insert next to the
          // atom instead of replacing (and thereby deleting) the `<![CDATA[...]]>` section.
          const cdataTr = cdataSafeTextInputTransaction(editorView.state, from, to, text);
          if (cdataTr) {
            editorView.dispatch(cdataTr);
            return true;
          }
          // Phase 25 Stage 2 — typing while a `GapCursor` sits outside the block tags must build a
          // real `<p>` in the container. Letting `prosemirror-gapcursor` handle the input would
          // insert a bare `xml_text_block` directly inside `<body>` / `<section>`, which serializes
          // as illegal DITA text and is exactly the "text outside tags" bug this slice removes.
          if (editorView.state.selection instanceof GapCursor) {
            const trackChangesActive =
              useReviewStore.getState().trackChangesEnabled &&
              useReviewStore.getState().displayMode === 'all';
            if (!trackChangesActive) {
              const gapState = editorView.state;
              const gapParent = gapState.selection.$from.parent;
              const gapParentTag = getPmNodeTagName(gapParent);
              const paragraphType = gapState.schema.nodes.dita_p;
              if (
                paragraphType !== undefined &&
                gapParentTag !== null &&
                isChildAllowed(gapParentTag, 'p', resolveTaskModelForDocument(gapState.doc))
              ) {
                const tr = gapState.tr;
                const paragraph = paragraphType.create(
                  null,
                  text.length > 0 ? gapState.schema.text(text) : undefined,
                );
                tr.insert(from, paragraph);
                tr.setSelection(TextSelection.create(tr.doc, from + 1 + text.length));
                editorView.dispatch(tr);
                return true;
              }
            }
          }
          // Track Changes owns plain-text input while it is active (the review plugin wraps every
          // keystroke in an `oxy_insert` pair); the `/` menu would otherwise bypass that wrapping.
          if (
            useReviewStore.getState().trackChangesEnabled &&
            useReviewStore.getState().displayMode === 'all'
          ) {
            return false;
          }
          const $pos = editorView.state.doc.resolve(from);
          // Bare text directly inside an `<image>` is illegal DITA: consume the input. (Inside
          // `<alt>` the parent is the alt node itself, so typing the caption stays editable.)
          if (
            $pos.parent.type.name === 'dita_image_block' ||
            $pos.parent.type.name === 'dita_image_inline'
          ) {
            return true;
          }
          // Trigger floating Context-Aware Insert Menu when typing `/` at start of textblock or after space
          if (text === '/') {
            let inAlt = false;
            for (let d = $pos.depth; d >= 1; d--) {
              if ($pos.node(d).type.name === 'dita_alt') {
                inAlt = true;
                break;
              }
            }
            // The `/` insert menu is meaningless inside an <alt> caption: let normal typing proceed.
            if (!inAlt) {
              const inCode =
                $pos.parent.type.name === 'dita_codeblock' ||
                $pos.parent.type.name === 'dita_pre' ||
                $pos.parent.type.name === 'unknown_pre_block';
              if (!inCode) {
                const charBefore =
                  $pos.parentOffset > 0
                    ? editorView.state.doc.textBetween(Math.max(0, from - 1), from)
                    : '';
                if ($pos.parentOffset === 0 || /\s/.test(charBefore)) {
                  const tr = editorView.state.tr.insertText('/', from, to);
                  editorView.dispatch(tr);
                  slashPosRef.current = from;
                  openInsertMenuAtCaret(true);
                  return true;
                }
              }
            }
          }
          return false;
        },
        handleClickOn(editorView, pos, node, nodePos) {
          // Read-only documents must never be mutated by a stray click.
          if (readOnlyRef.current) return false;
          // Never hydrate empty containers carrying conref/conkeyref so source XML stays untouched
          const rawAttrs = getPmNodeRawAttrs(node);
          if (getRawAttr(rawAttrs, 'conref') || getRawAttr(rawAttrs, 'conkeyref')) {
            return false;
          }
          if (node.childCount === 0 && !node.isTextblock && !node.isAtom) {
            if (hydrateEmptyContainerAtPos(nodePos)(editorView.state, editorView.dispatch)) {
              return true;
            }
          }
          void pos;
          return false;
        },
        // Reuse-panel drag: mark the editor as an accepting drop target so the browser shows a
        // copy cursor. `handleDrop` then inserts the element instead of the payload's XML text.
        handleDOMEvents: {
          mousedown(editorView, event) {
            // Read-only canvases hold a ProseMirror selection that the browser will not repair on
            // its own; give every fresh press a fresh anchor (see `resetReadonlyDragAnchor`).
            resetReadonlyDragAnchor(editorView, event);
            if (readOnlyRef.current) return false;
            // Phase 25 Stage 2: clicking the `.dita-paper` padding below the last block puts a
            // `GapCursor` after it, so a paste there lands *outside* the last tag instead of
            // being dropped for lack of a position.
            return placeGapCursorAtPaperTail(editorView, event);
          },
          dragover(_editorView, event) {
            if (readOnlyRef.current) return false;
            if (!hasConrefDragPayload(event.dataTransfer)) return false;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
            return true;
          },
        },
        handleDrop(editorView, event) {
          if (!hasConrefDragPayload(event.dataTransfer)) return false;
          // Consume the drop even when it cannot be applied, so raw XML never lands as text.
          event.preventDefault();
          applyConrefDrop(editorView, event);
          return true;
        },
        dispatchTransaction(tr) {
          // Readers, non-owners and the read-only `final` / `original` previews must never mutate
          // XML, even via keyboard shortcuts (hidden PIs would be corrupted otherwise).
          if (
            (readOnlyRef.current || useReviewStore.getState().displayMode !== 'all') &&
            tr.docChanged
          ) {
            return;
          }
          const nextState = view.state.apply(tr);
          view.updateState(nextState);

          // Bug 1 (Phase 24): a read-only canvas must still paint the native highlight / allow
          // `Cmd/Ctrl+C`; ProseMirror only writes the DOM selection for editable views.
          syncReadonlyNativeSelection(view, tr);

          if (tr.selectionSet && !tr.getMeta('keepPinnedCrumb')) {
            pinnedPosRef.current = null;
          }

          if (tr.docChanged) {
            const serialized = pmDocToXml(nextState.doc);
            onXmlChangeRef.current(serialized, getPmDocTitle(nextState.doc));
            onDocChangeRef.current?.(nextState.doc);
          }

          emitSnapshot(nextState);
          syncInlineBubble(view);
          syncBlockHandle(view);
          syncFind(view);
        },
      });

      viewRef.current = view;
      emitSnapshot(state);
      onDocChangeRef.current?.(state.doc);
      syncInlineBubble(view);
      syncBlockHandle(view);
      syncFind(view);

      // Review state (display mode, resolved threads, active item) lives outside ProseMirror, so
      // push a decoration-only refresh when it changes instead of rebuilding the whole view.
      const unsubscribeReview = useReviewStore.subscribe(() => {
        const current = viewRef.current;
        if (!current) return;
        current.dispatch(refreshReviewDecorations(current.state));
      });

      // Keep the bubble and gutter handle glued to the content while scrolling / resizing
      const handleViewportChange = () => {
        if (!viewRef.current) return;
        syncInlineBubble(viewRef.current);
        syncBlockHandle(viewRef.current);
      };
      window.addEventListener('scroll', handleViewportChange, true);
      window.addEventListener('resize', handleViewportChange);

      const onContainerDragOver = (event: DragEvent) => {
        if (readOnlyRef.current) return;
        if (!hasConrefDragPayload(event.dataTransfer)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      };
      const onContainerDrop = (event: DragEvent) => {
        if (!hasConrefDragPayload(event.dataTransfer)) return;
        event.preventDefault();
        applyConrefDrop(view, event);
      };
      container.addEventListener('dragover', onContainerDragOver);
      container.addEventListener('drop', onContainerDrop);

      // ProseMirror only routes keydown into its keymap when `editable` is true
      // (`runCustomHandler(view, event) && (view.editable || !(event.type in editHandlers))` in
      // prosemirror-view), so a read-only topic would swallow `Cmd/Ctrl+F`. A capture-phase
      // listener on the document keeps the shortcut working in *both* modes, and bails out when
      // CodeMirror (which owns its own `searchKeymap` panel) or another control has the focus.
      const canvasRoot = container.closest('.dita-paper') ?? container;
      const onFindShortcut = (event: KeyboardEvent) => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
        const key = event.key.toLowerCase();
        if (key !== 'f' && key !== 'h') return;
        const target = event.target as Node | null;
        if (target instanceof Element && target.closest('.cm-editor')) return;
        const active = document.activeElement;
        const nothingFocused =
          !active || active === document.body || active === document.documentElement;
        const inCanvas = target !== null && canvasRoot.contains(target);
        if (!inCanvas && !nothingFocused) return;
        event.preventDefault();
        event.stopPropagation();
        openVisualFind(view, { replace: key === 'h' && !readOnlyRef.current });
      };
      document.addEventListener('keydown', onFindShortcut, true);

      return () => {
        container.removeEventListener('dragover', onContainerDragOver);
        container.removeEventListener('drop', onContainerDrop);
        document.removeEventListener('keydown', onFindShortcut, true);
        unsubscribeReview();
        window.removeEventListener('scroll', handleViewportChange, true);
        window.removeEventListener('resize', handleViewportChange);
        view.destroy();
        viewRef.current = null;
        setInlineBubble(null);
        setBlockHandle(null);
        setBlockMenuOpen(false);
        setBlockDropGap(null);
      };
    // Only rebuild ProseMirror view on explicit reloadToken changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadToken]);
}
