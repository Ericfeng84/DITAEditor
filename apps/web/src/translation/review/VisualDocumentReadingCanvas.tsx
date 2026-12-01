/**
 * Phase 21 — immersive reading canvas for bilingual review (Focus Reading, visual mode).
 *
 * The reviewer reads the *whole translated topic* the way it will publish: real `<title>`,
 * `<shortdesc>`, images, merged CALS tables, `<dl>`, `<codeblock>`, a collapsed `<prolog>`, resolved
 * `keyref`s. It is the visual editor's paper, mounted read-only, so nothing about the reading
 * surface has to be re-implemented (and nothing can drift from what the editor shows).
 *
 * Two constraints shape the implementation:
 * - **The `EditorView` is created once.** Segments are ProseMirror nodes decorated through a plugin,
 *   so hover/pin/filter updates are meta transactions. A document change replaces the content in
 *   place (`replaceWith`) instead of rebuilding state — scroll position, an expanded `<prolog>` and
 *   already-loaded images all survive live edits.
 * - **Editing stays in React.** Clicking a segment opens an anchored popover with
 *   `SegmentEditorPanel`; the paper re-renders from the edited drafts, so the reviewer watches the
 *   real document update while typing.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { DocumentSemanticOverlay, PmStructuralPathEntry } from '@dita/core';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { X } from 'lucide-react';

import { createDitaNodeViews, SemanticViewRegistry } from '../../editor/visual/node-views.js';
import { createDitaDecorationsPlugin } from '../../editor/visual/decorations/plugin.js';
import { createPrologCollapsePlugin } from '../../editor/visual/prolog-collapse.js';
import {
  DITA_DECORATIONS_KEY,
  type VisualSemanticContext,
} from '../../editor/visual/decorations/types.js';
import { getCurrentLocale } from '../../i18n/index.js';
import type { TranslationSegmentReviewView } from '../../services/translation-api.js';
import { isRtlLang } from '../target-languages.js';
import { DitaInlineRenderer } from './DitaInlineRenderer.js';
import { SegmentEditorPanel } from './SegmentEditorPanel.js';
import {
  createReviewSegmentDecorationsPlugin,
  setReviewSegmentDecorations,
  type ReviewSegmentDecorationMeta,
} from './review-segment-decorations.js';
import type { SegmentListProps } from './review-shared.js';
import { extractInnerXml } from './segment-xml-utils.js';

export interface VisualDocumentReadingCanvasProps extends SegmentListProps {
  primary: 'target' | 'source';
  sourceLang: string | null;
  targetLang: string | null;
  /** Every segment of the file: filtered-out blocks stay on the paper, dimmed (Q5). */
  allSegments: TranslationSegmentReviewView[];
  filterActive: boolean;
  /** XML + ProseMirror document resolved by `resolveReviewDocument()`. */
  pmDoc: PMNode;
  pathIndex: Map<string, PmStructuralPathEntry>;
  semanticOverlay: DocumentSemanticOverlay | null;
  /** Resolve `<image href>` for the primary manual. */
  resolveImageSrc?: (href: string) => string | null;
  /** One-shot fallback (target manual → source manual, Q8). */
  resolveFallbackImageSrc?: (href: string) => string | null;
  /** Segment whose editor should start in raw XML mode (`</>` row action). */
  rawRequestFor?: string | null;
}

type Placement = 'above' | 'below';

interface AnchorBox {
  top: number;
  bottom: number;
  left: number;
  /** Width of the anchoring surface: the card is clamped so it never runs off the right edge. */
  width: number;
  placement: Placement;
}

/** Narrowest card worth anchoring; beyond `measured` nothing moves further right than this. */
const MIN_CARD_ROOM = 240;

function readAnchor(el: Element, container: HTMLElement | null): AnchorBox {
  const rect = el.getBoundingClientRect();
  const base = container?.getBoundingClientRect();
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight || 800;
  const width = base?.width ?? 0;
  return {
    top: rect.top - (base?.top ?? 0),
    bottom: rect.bottom - (base?.top ?? 0),
    left: rect.left - (base?.left ?? 0),
    width,
    // Flip above the block when it sits in the lower half: the card never leaves the viewport.
    placement: rect.bottom > viewportHeight * 0.62 ? 'above' : 'below',
  };
}

function anchoredStyle(anchor: AnchorBox): CSSProperties {
  const maxLeft =
    anchor.width > 0 ? Math.max(4, anchor.width - MIN_CARD_ROOM) : Number.POSITIVE_INFINITY;
  const left = Math.min(Math.max(4, anchor.left), maxLeft);
  return { top: `${anchor.placement === 'above' ? anchor.top - 6 : anchor.bottom + 6}px`, left: `${left}px` };
}

export function VisualDocumentReadingCanvas(props: VisualDocumentReadingCanvasProps) {
  const {
    t,
    segments,
    drafts,
    dirtySegments,
    issues,
    editable,
    tagMode,
    activeSegmentId,
    editingSegmentId,
    missingTagsFor,
    insertRequest,
    refine,
    onStartEditing,
    onStopEditing,
    onEditXml,
    onInsertGlossaryTerm,
    onDraftChange,
    onOpenRefine,
    onCloseRefine,
    onInstructionChange,
    onRunRefine,
    onApplyRefine,
    primary,
    sourceLang,
    targetLang,
    allSegments,
    filterActive,
    pmDoc,
    pathIndex,
    semanticOverlay,
    resolveImageSrc,
    resolveFallbackImageSrc,
    rawRequestFor = null,
  } = props;

  const primaryLang = primary === 'target' ? targetLang : sourceLang;
  const primaryDir: 'rtl' | 'ltr' = isRtlLang(primaryLang) ? 'rtl' : 'ltr';
  const sourceDir: 'rtl' | 'ltr' = isRtlLang(sourceLang) ? 'rtl' : 'ltr';
  const targetDir: 'rtl' | 'ltr' = isRtlLang(targetLang) ? 'rtl' : 'ltr';

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const paperRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);

  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoverAnchor, setHoverAnchor] = useState<AnchorBox | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [pinnedAnchor, setPinnedAnchor] = useState<AnchorBox | null>(null);

  /* -------------------------------------------------- latest values for the view */

  const pmDocRef = useRef(pmDoc);
  pmDocRef.current = pmDoc;
  const overlayRef = useRef(semanticOverlay);
  overlayRef.current = semanticOverlay;
  const resolveImageSrcRef = useRef(resolveImageSrc);
  resolveImageSrcRef.current = resolveImageSrc;
  const resolveFallbackImageSrcRef = useRef(resolveFallbackImageSrc);
  resolveFallbackImageSrcRef.current = resolveFallbackImageSrc;
  const onStartEditingRef = useRef(onStartEditing);
  onStartEditingRef.current = onStartEditing;
  const onStopEditingRef = useRef(onStopEditing);
  onStopEditingRef.current = onStopEditing;

  const registryRef = useRef<SemanticViewRegistry | null>(null);
  if (!registryRef.current) registryRef.current = new SemanticViewRegistry();

  const activeSegmentIds = useMemo(
    () => new Set(segments.map((segment) => segment.segmentId)),
    [segments],
  );

  const decorationMeta = useMemo<ReviewSegmentDecorationMeta>(
    () => ({
      segments: allSegments,
      pathIndex,
      activeSegmentIds,
      filterActive,
      dirtySegments,
      issues,
      hoveredSegmentId: hoveredId,
      pinnedSegmentId: pinnedId,
      editingSegmentId: editingSegmentId ?? null,
    }),
    [
      allSegments,
      pathIndex,
      activeSegmentIds,
      filterActive,
      dirtySegments,
      issues,
      hoveredId,
      pinnedId,
      editingSegmentId,
    ],
  );
  const decorationMetaRef = useRef(decorationMeta);
  decorationMetaRef.current = decorationMeta;

  const semanticContext = useMemo<VisualSemanticContext>(
    () => ({ overlay: semanticOverlay, ditaval: null, ditavalDisplayMode: 'show-all' }),
    [semanticOverlay],
  );
  const semanticContextRef = useRef(semanticContext);
  semanticContextRef.current = semanticContext;

  /* ----------------------------------------------------------- mount the view */

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView(host, {
      state: EditorState.create({
        doc: pmDocRef.current,
        plugins: [
          createDitaDecorationsPlugin(
            'none',
            {
              onSelectTagNode: () => undefined,
              onQuickInsertBlock: () => undefined,
              onOpenGapInsertMenu: () => undefined,
            },
            semanticContextRef.current,
            getCurrentLocale(),
            // Read-only: no `+` gap inserters, no authoring affordances on the paper.
            true,
          ),
          createPrologCollapsePlugin(),
          createReviewSegmentDecorationsPlugin(decorationMetaRef.current),
        ],
      }),
      editable: () => false,
      attributes: { class: 'dita-prosemirror-doc', 'aria-readonly': 'true' },
      nodeViews: createDitaNodeViews({
        // Stable wrappers: node views are created once, but the resolvers follow the props so a
        // manual switch (target ⇄ source) re-resolves on the next preview render.
        resolveImageSrc: (href) => resolveImageSrcRef.current?.(href) ?? null,
        resolveFallbackImageSrc: (href) => resolveFallbackImageSrcRef.current?.(href) ?? null,
        getSemanticOverlay: () => overlayRef.current,
        semanticRegistry: registryRef.current ?? undefined,
        isReadOnly: () => true,
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The view is created exactly once; every later change is a transaction (see effects below).
  }, []);

  // In-place content replacement keeps scroll, collapsed `<prolog>` and loaded images intact.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc;
    if (currentDoc.eq(pmDoc)) return;
    view.dispatch(view.state.tr.replaceWith(0, currentDoc.content.size, pmDoc.content));
  }, [pmDoc]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    setReviewSegmentDecorations(view, decorationMeta);
  }, [decorationMeta]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch(
      view.state.tr.setMeta(DITA_DECORATIONS_KEY, { semantic: semanticContext }).setMeta('addToHistory', false),
    );
    // Node views cache the overlay → image / keyref / conref previews must re-read it.
    registryRef.current?.notifyAll();
  }, [semanticContext]);

  /*
   * The image resolver closes over the *manual pair* (`link`) and the primary side, so switching
   * target ⇄ source re-points every asset URL. `DitaImageNodeView` keeps its DOM node across those
   * changes, therefore it has to be told to re-run `renderPreview()` — otherwise a reused `<image>`
   * keeps the previous manual's (possibly 404) `src`.
   */
  useEffect(() => {
    registryRef.current?.notifyAll();
  }, [resolveImageSrc, resolveFallbackImageSrc]);

  /* ------------------------------------------------------------ hit testing */

  const segmentElementAt = useCallback((target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    const el = target.closest<HTMLElement>('[data-review-segment-id]');
    if (!el) return null;
    // The `<prolog>` drawer header and floating surfaces are chrome, not a reviewable block.
    if (el.closest('.dita-nv-prolog-header') || el.closest('.review-pinned-popover')) return null;
    if (target.closest('.dita-nv-prolog-header')) return null;
    return el;
  }, []);

  const findSegmentElement = useCallback((segmentId: string): HTMLElement | null => {
    const paper = paperRef.current;
    if (!paper) return null;
    const all = paper.querySelectorAll<HTMLElement>('[data-review-segment-id]');
    for (const el of all) {
      if (el.dataset.reviewSegmentId === segmentId) return el;
    }
    return null;
  }, []);

  const handleMouseMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const el = segmentElementAt(event.target);
      const id = el ? (el.dataset.reviewSegmentId ?? null) : null;
      if (!el || !id) {
        // Gaps, the `<prolog>` chrome and any non-segment block drop the counterpart card instead
        // of leaving a stale one floating over unrelated prose.
        setHoveredId(null);
        setHoverAnchor(null);
        return;
      }
      if (id === hoveredId) return;
      setHoveredId(id);
      setHoverAnchor(readAnchor(el, canvasRef.current));
    },
    [hoveredId, segmentElementAt],
  );

  const handleMouseLeave = useCallback(() => {
    setHoveredId(null);
    setHoverAnchor(null);
  }, []);

  const closePinned = useCallback(() => {
    setPinnedId(null);
    setPinnedAnchor(null);
    onStopEditingRef.current();
  }, []);

  const handleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const el = segmentElementAt(event.target);
      if (!el) return;
      const id = el.dataset.reviewSegmentId ?? null;
      if (!id) return;
      setPinnedId(id);
      setPinnedAnchor(readAnchor(el, canvasRef.current));
      setHoveredId(null);
      setHoverAnchor(null);
      onStartEditingRef.current(id);
    },
    [segmentElementAt],
  );

  /* --------------------------------------------- external editing state sync */

  useEffect(() => {
    if (!editingSegmentId) {
      // Closed from another surface (Esc, inspector, file switch) — mirror it here.
      setPinnedId(null);
      setPinnedAnchor(null);
      return;
    }
    const el = findSegmentElement(editingSegmentId);
    if (!el) return;
    if (pinnedId === editingSegmentId) return;
    el.scrollIntoView?.({ block: 'center' });
    setPinnedId(editingSegmentId);
    setPinnedAnchor(readAnchor(el, canvasRef.current));
    // `pinnedId` is intentionally not a dependency: a click already anchored the popover.
  }, [editingSegmentId, findSegmentElement]);

  /* ------------------------------------------------------ close on Esc / out */

  useEffect(() => {
    if (!pinnedId) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      // Another segment: the click handler re-anchors the popover instead of closing it first.
      if (target instanceof Element && target.closest('[data-review-segment-id]')) return;
      closePinned();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      closePinned();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pinnedId, closePinned]);

  /* ------------------------------------------- keep the popover glued to its block */

  useEffect(() => {
    if (!pinnedId) return;
    const reposition = () => {
      const el = findSegmentElement(pinnedId);
      if (el) setPinnedAnchor(readAnchor(el, canvasRef.current));
    };
    window.addEventListener('resize', reposition);
    // Editing changes the block's height; the popover must follow it.
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => reposition());
    const el = findSegmentElement(pinnedId);
    if (observer && el) observer.observe(el);
    reposition();
    return () => {
      window.removeEventListener('resize', reposition);
      observer?.disconnect();
    };
  }, [pinnedId, findSegmentElement, decorationMeta]);

  /* ------------------------------------------------------------- rendering */

  const segmentById = useMemo(() => {
    const map = new Map<string, TranslationSegmentReviewView>();
    for (const segment of allSegments) map.set(segment.segmentId, segment);
    return map;
  }, [allSegments]);

  const counterpartFor = (segment: TranslationSegmentReviewView) => {
    if (primary === 'target') {
      return {
        label: t('translation.review.sourceLabel'),
        innerXml: extractInnerXml(segment.currSourceXml),
        dir: sourceDir,
        lang: sourceLang || undefined,
      };
    }
    const draft = drafts[segment.segmentId];
    const innerXml =
      typeof draft === 'string' && draft.length > 0
        ? draft
        : segment.proposedTargetXml
          ? extractInnerXml(segment.proposedTargetXml)
          : '';
    return {
      label: t('translation.review.targetLabel'),
      innerXml,
      dir: targetDir,
      lang: targetLang || undefined,
    };
  };

  const hoveredSegment = hoveredId ? (segmentById.get(hoveredId) ?? null) : null;
  const pinnedSegment = pinnedId ? (segmentById.get(pinnedId) ?? null) : null;
  const hoveredCounterpart = hoveredSegment ? counterpartFor(hoveredSegment) : null;
  const pinnedCounterpart = pinnedSegment ? counterpartFor(pinnedSegment) : null;

  const editorPanelProps = {
    t,
    segments,
    drafts,
    dirtySegments,
    issues,
    editable,
    tagMode,
    activeSegmentId,
    editingSegmentId,
    missingTagsFor,
    insertRequest,
    refine,
    onStartEditing,
    onStopEditing,
    onEditXml,
    onInsertGlossaryTerm,
    onDraftChange,
    onOpenRefine,
    onCloseRefine,
    onInstructionChange,
    onRunRefine,
    onApplyRefine,
  } satisfies SegmentListProps;

  return (
    <div className="review-reading-canvas" data-testid="review-reading-canvas" ref={canvasRef}>
      <div
        className="dita-paper dita-tag-mode-none review-reading-paper"
        data-testid="review-reading-paper"
        data-primary={primary}
        dir={primaryDir}
        lang={primaryLang || undefined}
        ref={paperRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
      >
        <div ref={hostRef} />
      </div>

      {hoveredSegment && hoveredCounterpart && hoverAnchor && hoveredId !== pinnedId ? (
        <div
          className="review-hover-card review-hover-card--anchored"
          data-testid={`review-hover-card-${hoveredSegment.segmentId}`}
          data-placement={hoverAnchor.placement}
          style={anchoredStyle(hoverAnchor)}
          aria-hidden="true"
        >
          <span className="review-hover-card__eyebrow">{hoveredCounterpart.label}</span>
          <DitaInlineRenderer
            innerXml={hoveredCounterpart.innerXml}
            tagMode="none"
            className="review-hover-card__text"
            dir={hoveredCounterpart.dir}
            lang={hoveredCounterpart.lang}
          />
          <span className="review-hover-card__hint">{t('translation.review.clickToEdit')}</span>
        </div>
      ) : null}

      {pinnedSegment && pinnedCounterpart && pinnedAnchor ? (
        <div
          className="review-pinned-popover"
          data-testid={`review-edit-popover-${pinnedSegment.segmentId}`}
          data-placement={pinnedAnchor.placement}
          style={anchoredStyle(pinnedAnchor)}
          dir="ltr"
          ref={popoverRef}
        >
          <div className="review-pinned__head">
            <span>{pinnedCounterpart.label}</span>
            <button
              type="button"
              className="review-icon-button"
              aria-label={t('translation.review.closeComparison')}
              onClick={closePinned}
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
          <div
            className="review-pinned-popover__reference"
            dir={pinnedCounterpart.dir}
            lang={pinnedCounterpart.lang}
            data-testid={`review-${primary === 'target' ? 'source' : 'target'}-${pinnedSegment.segmentId}`}
          >
            <DitaInlineRenderer
              innerXml={pinnedCounterpart.innerXml}
              tagMode="none"
              className="review-hover-card__text"
            />
          </div>
          <SegmentEditorPanel
            {...editorPanelProps}
            segment={pinnedSegment}
            initialRaw={rawRequestFor === pinnedSegment.segmentId}
            targetLang={targetLang}
          />
        </div>
      ) : null}
    </div>
  );
}
