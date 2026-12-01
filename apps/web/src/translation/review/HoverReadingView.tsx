/**
 * Reading-first layout: one language at a time, as the published topic will look.
 *
 * Phase 21 promotes the surface from a rebuilt outline to the *real* document: when the review item
 * resolves to well-formed topic XML (`resolveReviewDocument()`), the whole topic is mounted as a
 * read-only ProseMirror paper — real `<title>`/`<shortdesc>`/images/merged CALS tables/`<dl>`/
 * `<codeblock>`/collapsed `<prolog>`, with resolved `keyref`s from the semantic overlay. Every
 * segment is a decorated node (`review-row-*`), so QA jumps and Alt+↑/↓ still land on the block.
 *
 * Hovering a block reveals the counterpart in a floating card positioned from the block's own rect,
 * so nothing reflows. Clicking pins an anchored popover with `SegmentEditorPanel` and the paper
 * re-renders from the edited drafts while typing.
 *
 * The outline reconstruction (`buildReadingOutline`) stays as the fallback: maps, malformed XML and
 * synthetic fixtures still read as a clean tagless document instead of a stack of paragraphs.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pin, X } from 'lucide-react';
import type { TagDisplayMode } from '../../editor/visual/tag-display-mode.js';
import type {
  TranslationReviewPayload,
  TranslationSegmentReviewView,
} from '../../services/translation-api.js';
import { resolveWorkspaceAssetUrl } from '../../services/workspace-api.js';
import { useEditorStore } from '../../store/editor-store/index.js';
import { isRtlLang } from '../target-languages.js';
import { DitaInlineRenderer } from './DitaInlineRenderer.js';
import { SegmentEditorPanel } from './SegmentEditorPanel.js';
import { buildReadingOutline, type ReadingNode } from './reading-outline.js';
import { resolveBlockTypography, type BlockTypography } from './dita-block-typography.js';
import { issuesForSegment, type SegmentListProps } from './review-shared.js';
import { extractInnerXml } from './segment-xml-utils.js';
import { resolveReviewDocument } from './review-document-assembly.js';
import { useReviewSemanticOverlay } from './use-review-semantic-overlay.js';
import { VisualDocumentReadingCanvas } from './VisualDocumentReadingCanvas.js';

export interface HoverReadingViewProps extends SegmentListProps {
  primary: 'target' | 'source';
  rawRequestFor: string | null;
  /** Source language tag: drives `dir`/`lang` when the source is the primary text. */
  sourceLang: string | null;
  /** Target language tag: drives `dir`/`lang` when the translation is the primary text. */
  targetLang: string | null;
  /** Every segment of the file — filtered-out blocks stay on the paper, dimmed (Q5). */
  allSegments: TranslationSegmentReviewView[];
  /** A change/QA/edited filter is narrowing the editable list. */
  filterActive: boolean;
  sourceXml: string;
  proposedXml: string;
  xmlDraft: string;
  xmlDirty: boolean;
  /** Manual pair of the review item: selects the asset scope of each manual. */
  link: TranslationReviewPayload['link'] | null;
  sourcePath: string;
  targetPath: string;
}

/** Reading mode never shows tag chrome: the paper is the published document (Q2). */
const READING_TAG_MODE: TagDisplayMode = 'none';

/**
 * Images always resolve through the API, whatever the editor store says.
 *
 * The bilingual review itself is served by `@dita/api`, but `workspaceMode` only becomes `'api'`
 * once the workspace has booted: a direct load or a refresh of
 * `/manuals/:id/translation/review/:reviewId` still reports `'memory'` with `memoryAssets = {}`,
 * and the old pass-through resolved every `<image>` to `null` — the paper then showed the
 * `IMG · …` chip with no `<img>` at all. Only the static marketing demo (`VITE_STATIC_DEMO=true`)
 * really has in-memory assets.
 */
const REVIEW_ASSET_MODE: 'api' | 'memory' =
  import.meta.env.VITE_STATIC_DEMO === 'true' ? 'memory' : 'api';

/** Containers whose children are list items (`<li>`), so a leaf must render as one too. */
const ITEM_PARENTS = new Set(['ul', 'ol', 'sl', 'steps', 'substeps']);

/**
 * Tags the browser renders as real table structure. `tgroup` is transparent (its children are the
 * `thead` / `tbody` / `row` groups), so it never emits a wrapper of its own.
 */
const TABLE_CHILD_TAGS = new Set(['tgroup', 'thead', 'tbody', 'row']);

const LIST_TAGS = new Set(['ul', 'sl']);

export function HoverReadingView(props: HoverReadingViewProps) {
  const {
    t,
    segments,
    drafts,
    dirtySegments,
    issues,
    editingSegmentId,
    primary,
    rawRequestFor,
    sourceLang,
    targetLang,
    allSegments,
    filterActive,
    sourceXml,
    proposedXml,
    xmlDraft,
    xmlDirty,
    link,
    sourcePath,
    targetPath,
    onStartEditing,
    onStopEditing,
  } = props;
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const activePath = targetPath || sourcePath;
  // One resolution per (XML, primary) pair: the paper is a pure function of the review payload.
  const documentResolution = useMemo(
    () =>
      resolveReviewDocument({
        activePath,
        primary,
        sourceXml,
        proposedXml,
        xmlDraft,
        xmlDirty,
        segments: allSegments,
        drafts,
        dirtySegments,
      }),
    [
      activePath,
      primary,
      sourceXml,
      proposedXml,
      xmlDraft,
      xmlDirty,
      allSegments,
      drafts,
      dirtySegments,
    ],
  );
  const visual = documentResolution.kind === 'visual' ? documentResolution : null;
  const fallbackReason = documentResolution.kind === 'fallback' ? documentResolution.reason : '';

  const semanticOverlay = useReviewSemanticOverlay({
    enabled: visual !== null,
    primary,
    xml: visual?.xml ?? '',
    sourcePath,
    targetPath,
    link,
  });

  // Only the static demo reads `memoryAssets`; see `REVIEW_ASSET_MODE` for why the mode is fixed.
  const memoryAssets = useEditorStore((state) => state.memoryAssets);

  const primaryScope = useMemo(
    () =>
      primary === 'target'
        ? { manualId: link?.targetManualId ?? null, branch: link?.targetBranch ?? null }
        : { manualId: link?.sourceManualId ?? null, branch: link?.sourceBranch ?? null },
    [primary, link?.targetManualId, link?.targetBranch, link?.sourceManualId, link?.sourceBranch],
  );
  const sourceScope = useMemo(
    () => ({ manualId: link?.sourceManualId ?? null, branch: link?.sourceBranch ?? null }),
    [link?.sourceManualId, link?.sourceBranch],
  );

  // Assets resolve against the *reviewed* file in the primary manual, never the caller's active tab:
  // the reviewer edits a target manual whose branch may differ from the one they are browsing.
  const resolveImageSrc = useCallback(
    (href: string) =>
      resolveWorkspaceAssetUrl(
        primary === 'target' ? targetPath || activePath : sourcePath || activePath,
        href,
        REVIEW_ASSET_MODE,
        memoryAssets,
        primaryScope,
      ),
    [primary, targetPath, sourcePath, activePath, memoryAssets, primaryScope],
  );
  const resolveFallbackImageSrc = useCallback(
    (href: string) =>
      primary === 'target' && sourcePath
        ? resolveWorkspaceAssetUrl(sourcePath, href, REVIEW_ASSET_MODE, memoryAssets, sourceScope)
        : null,
    [primary, sourcePath, memoryAssets, sourceScope],
  );

  // The reading surface prints one language at a time, so the whole block (heading, list marker,
  // indent) follows the *primary* language's direction. The two-language drawers below re-assert
  // their own direction per language.
  const primaryLang = primary === 'target' ? targetLang : sourceLang;
  const primaryDir = isRtlLang(primaryLang) ? 'rtl' : 'ltr';
  const sourceDir = isRtlLang(sourceLang) ? 'rtl' : 'ltr';
  const targetDir = isRtlLang(targetLang) ? 'rtl' : 'ltr';

  useEffect(() => {
    if (!pinnedId) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (rootRef.current && target && rootRef.current.contains(target)) return;
      setPinnedId(null);
      onStopEditing();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setPinnedId(null);
      onStopEditing();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pinnedId, onStopEditing]);

  const pin = (segmentId: string) => {
    setPinnedId(segmentId);
    setHoveredId(null);
    onStartEditing(segmentId);
  };

  const closePinned = () => {
    setPinnedId(null);
    onStopEditing();
  };

  const outline = useMemo(() => buildReadingOutline(segments), [segments]);
  const orderIndex = useMemo(() => {
    const index = new Map<string, number>();
    segments.forEach((segment, position) => index.set(segment.segmentId, position));
    return index;
  }, [segments]);

  /** Status dots in the gutter when tag chrome is hidden: clean page, still reviewable. */
  const renderMarkers = (segmentId: string, changeKind: string, protectedBlock: boolean): ReactNode => {
    const dirty = dirtySegments.has(segmentId);
    const segmentIssues = issuesForSegment(issues, segmentId);
    const hasError = segmentIssues.some((issue) => issue.severity === 'error');
    return (
      <span className="review-reading__markers">
        {changeKind !== 'unchanged' ? (
          <span
            className={`review-reading__dot review-reading__dot--${changeKind}`}
            title={t(`translation.changeKind.${changeKind}` as never)}
          />
        ) : null}
        {segmentIssues.length > 0 ? (
          <span
            className={`review-reading__dot review-reading__dot--${hasError ? 'error' : 'warning'}`}
            title={segmentIssues.map((issue) => issue.message).join('\n')}
          />
        ) : null}
        {dirty ? (
          <span className="review-reading__dot review-reading__dot--dirty" title={t('translation.review.dirty')} />
        ) : null}
        {protectedBlock ? (
          <span className="review-reading__dot review-reading__dot--protected" title={t('translation.review.protectedReadOnly')} />
        ) : null}
      </span>
    );
  };

  const renderLeaf = (node: Extract<ReadingNode, { kind: 'leaf' }>, parentTag: string | null): ReactNode => {
    const segment = node.segment;
    const segmentId = segment.segmentId;
    const typography: BlockTypography = resolveBlockTypography(segment);
    const draft = drafts[segmentId] ?? '';
    const pinned = pinnedId === segmentId;
    const hovered = hoveredId === segmentId;
    const position = orderIndex.get(segmentId) ?? 0;
    const placement = position < Math.ceil(segments.length / 2) ? 'below' : 'above';

    const Element = leafElementFor(node.role, segment.elementTag, parentTag);
    const listItem = ITEM_PARENTS.has(parentTag ?? '');
    const className = [
      'review-reading__block',
      listItem ? 'review-reading__item' : '',
      typography.rowClassName,
    ]
      .filter(Boolean)
      .join(' ');

    const draftInner = draft;
    const sourceInner = extractInnerXml(segment.currSourceXml);
    const primaryNode =
      primary === 'target' ? (
        <DitaInlineRenderer innerXml={draftInner} tagMode={READING_TAG_MODE} />
      ) : (
        <DitaInlineRenderer
          innerXml={sourceInner}
          glossaryHits={segment.glossaryHits}
          tagMode={READING_TAG_MODE}
        />
      );

    return (
      <Element
        data-testid={`review-row-${segmentId}`}
        data-editing={editingSegmentId === segmentId ? 'true' : 'false'}
        data-change-kind={segment.changeKind}
        className={`${className} ${typography.proseClassName}`}
        data-placement={placement}
        dir={primaryDir}
        lang={primaryLang || undefined}
        onMouseEnter={() => setHoveredId(segmentId)}
        onMouseLeave={() => setHoveredId((current) => (current === segmentId ? null : current))}
      >
        <div className="review-reading__gutter" aria-hidden="true">
          {READING_TAG_MODE === 'none' && !segment.attributeName ? (
            renderMarkers(segmentId, segment.changeKind, segment.protected)
          ) : (
            <span
              className="review-tag"
              data-testid={`review-tag-${segmentId}`}
              title={gutterTagLabel(segment, READING_TAG_MODE)}
            >
              {gutterTagLabel(segment, READING_TAG_MODE)}
            </span>
          )}
        </div>

        <div
          className="review-reading__body"
          data-testid={primary === 'target' ? `review-target-${segmentId}` : `review-source-${segmentId}`}
          onClick={() => pin(segmentId)}
        >
          {pinned ? (
            <div className="review-pinned" data-testid={`review-hover-editor-${segmentId}`}>
              <div className="review-pinned__head">
                <span>{t('translation.review.sourceLabel')}</span>
                <button
                  type="button"
                  className="review-icon-button"
                  aria-label={t('translation.review.closeComparison')}
                  onClick={(event) => {
                    event.stopPropagation();
                    closePinned();
                  }}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
              <div
                className={`${typography.proseClassName} ${typography.mutedClassName}`}
                dir={sourceDir}
                lang={sourceLang || undefined}
              >
                <DitaInlineRenderer
                  innerXml={sourceInner}
                  glossaryHits={segment.glossaryHits}
                  tagMode={READING_TAG_MODE}
                />
              </div>
              <div className="review-pinned__head">
                <span>{t('translation.review.targetLabel')}</span>
                <Pin className="h-3 w-3" aria-hidden="true" />
              </div>
              <SegmentEditorPanel {...props} segment={segment} initialRaw={rawRequestFor === segmentId} />
            </div>
          ) : (
            primaryNode
          )}
        </div>

        {hovered && !pinned ? (
          <div
            className="review-hover-card"
            data-testid={`review-hover-card-${segmentId}`}
            data-placement={placement}
            aria-hidden="true"
          >
            <span className="review-hover-card__eyebrow">
              {primary === 'target'
                ? t('translation.review.sourceLabel')
                : t('translation.review.targetLabel')}
            </span>
            <DitaInlineRenderer
              innerXml={primary === 'target' ? sourceInner : draftInner}
              tagMode={READING_TAG_MODE}
              className="review-hover-card__text"
              dir={primary === 'target' ? sourceDir : targetDir}
              lang={(primary === 'target' ? sourceLang : targetLang) || undefined}
            />
          </div>
        ) : null}
      </Element>
    );
  };

  const renderGroup = (node: Extract<ReadingNode, { kind: 'group' }>, parentTag: string | null): ReactNode => {
    const children = node.children.map((child) => renderNode(child, node.tag));

    // `tgroup` only groups `colspec` + the table body; those children belong straight in `<table>`.
    if (node.tag === 'tgroup') return <>{children}</>;

    if (node.tag === 'table') {
      // Flatten `tgroup` so the table children are exactly `thead` / `tbody` / `row`.
      const flattened: ReadingNode[] = [];
      for (const child of node.children) {
        if (child.kind === 'group' && child.tag === 'tgroup') flattened.push(...child.children);
        else flattened.push(child);
      }
      const tableChildren = flattened.filter(
        (child) => child.kind === 'group' && TABLE_CHILD_TAGS.has(child.tag),
      );
      const rest = flattened.filter((child) => !tableChildren.includes(child));
      const renderedTableChildren = tableChildren.map((child) => renderNode(child, 'table'));
      // `thead` / `tbody` are legal children of `<table>`; bare `row`s need a `tbody` wrapper.
      const needsBody =
        tableChildren.length > 0 &&
        tableChildren.every((child) => child.kind === 'group' && child.tag === 'row');
      return (
        <table className="review-reading__table">
          {rest.length > 0 ? (
            <caption className="review-reading__table-caption">
              {rest.map((child) => renderNode(child, 'table'))}
            </caption>
          ) : null}
          {needsBody ? <tbody>{renderedTableChildren}</tbody> : renderedTableChildren}
        </table>
      );
    }

    if (node.tag === 'row') return <tr className="review-reading__tr">{children}</tr>;
    if (node.tag === 'thead') return <thead>{children}</thead>;
    if (node.tag === 'tbody') return <tbody>{children}</tbody>;

    if (ITEM_PARENTS.has(node.tag)) {
      const ordered = !LIST_TAGS.has(node.tag);
      const Kind = ordered ? 'ol' : 'ul';
      return (
        <Kind
          className={`review-reading__list${ordered ? ' review-reading__list--ordered' : ''}${
            node.tag === 'steps' || node.tag === 'substeps' ? ' review-reading__list--steps' : ''
          }`}
        >
          {children}
        </Kind>
      );
    }

    if (node.tag === 'dl') return <dl className="review-reading__dl">{children}</dl>;
    if (node.tag === 'li' || node.tag === 'step') {
      return <li className="review-reading__item">{children}</li>;
    }

    if (node.tag === 'section' || node.tag === 'example') {
      return (
        <section className="review-reading__group review-reading__group--section" dir={primaryDir}>
          {children}
        </section>
      );
    }

    // Container groups (note, lq, …) draw an accent border and padding: they hold primary-language
    // prose, so they follow the same direction as their leaves.
    return (
      <div
        className={`review-reading__group review-reading__group--${node.tag}`}
        data-dita-group={node.tag}
        dir={primaryDir}
      >
        {children}
      </div>
    );
  };

  const renderNode = (node: ReadingNode, parentTag: string | null): ReactNode => (
    <Fragment key={node.key}>
      {node.kind === 'leaf' ? renderLeaf(node, parentTag) : renderGroup(node, parentTag)}
    </Fragment>
  );

  // Visual parity: the topic itself is the reading surface. Filters dim non-matching blocks instead
  // of removing them, so the reviewer keeps the document's shape while chasing QA issues (Q5).
  if (visual) {
    return (
      <div className="dita-scroller review-scroll review-scroll--reading" data-testid="review-hover-view">
        {filterActive && segments.length === 0 ? (
          <p className="review-empty review-empty--banner" data-testid="review-filter-empty">
            {t('translation.review.filterEmpty')}
          </p>
        ) : null}
        <VisualDocumentReadingCanvas
          {...props}
          tagMode={READING_TAG_MODE}
          allSegments={allSegments}
          filterActive={filterActive}
          pmDoc={visual.pmDoc}
          pathIndex={visual.pathIndex}
          semanticOverlay={semanticOverlay}
          resolveImageSrc={resolveImageSrc}
          resolveFallbackImageSrc={resolveFallbackImageSrc}
        />
      </div>
    );
  }

  return (
    <div className="dita-scroller review-scroll review-scroll--reading" data-testid="review-hover-view">
      <div
        className="review-reading"
        ref={rootRef}
        data-primary={primary}
        data-tag-mode={READING_TAG_MODE}
        data-document-fallback={fallbackReason}
      >
        {segments.length === 0 ? (
          <p className="review-empty">{t('translation.review.emptySegments')}</p>
        ) : null}
        {outline.map((node) => renderNode(node, null))}
      </div>
    </div>
  );
}

/** `full` adds the id — the editor's chevrons do the same, without pretending to list every attr. */
function gutterTagLabel(
  segment: { elementTag: string; attributeName?: string | null; elementId: string | null },
  tagMode: TagDisplayMode,
): string {
  if (segment.attributeName) return `<${segment.elementTag} @${segment.attributeName}>`;
  if (tagMode === 'full' && segment.elementId) return `<${segment.elementTag} id="${segment.elementId}">`;
  return `<${segment.elementTag}>`;
}

/** Prefer real heading/list/table semantics, but never emit invalid nesting. */
function leafElementFor(
  role: string,
  elementTag: string,
  parentTag: string | null,
): 'h2' | 'h3' | 'dt' | 'dd' | 'td' | 'li' | 'div' {
  if (ITEM_PARENTS.has(parentTag ?? '')) return 'li';
  if (parentTag === 'dl') return elementTag === 'dt' ? 'dt' : 'dd';
  if (parentTag === 'row') return 'td';
  if (role === 'map-title' || role === 'topic-title') return 'h2';
  if (role === 'section-title') return 'h3';
  return 'div';
}
