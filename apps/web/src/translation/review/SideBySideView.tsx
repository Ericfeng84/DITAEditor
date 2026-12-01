/**
 * Default review layout: source and target locked into one shared row.
 *
 * Both languages live inside the *same* `review-row-*` container, so a long paragraph can never
 * drift out of alignment. Rows are stacked in one scroll container; only the active block gets an
 * editor, everything else stays clean typography.
 *
 * Phase 23 — CAT-grade compact grid. A professional CAT tool never spends half of a 1440px window
 * on whitespace, so the sheet is a centered `1140px` workstation and every row is three columns:
 *
 *     [ segment gutter ] [ source ] | [ target ]
 *
 * The gutter carries *all* the per-row chrome (index, dirty dot, tag chip, change-kind pill) so the
 * prose columns start on the exact same baseline and nothing is stacked above either language. The
 * split is a real grid track driven by `--review-split` on the sheet: the reviewer can drag the
 * divider in the sticky header (persisted in `localStorage`), and the default leans toward the side
 * that needs the room — compact Chinese source text gets 42%, a Chinese target gets 58%.
 */
import { useEffect, useRef, useState } from 'react';
import { Bot, Code2, TriangleAlert } from 'lucide-react';
import type { TranslationSegmentReviewView } from '../../services/translation-api.js';
import { isRtlLang } from '../target-languages.js';
import { DitaInlineRenderer } from './DitaInlineRenderer.js';
import { SegmentEditorPanel } from './SegmentEditorPanel.js';
import { resolveBlockTypography } from './dita-block-typography.js';
import { CHANGE_TONE, issuesForSegment, type SegmentListProps } from './review-shared.js';
import { extractInnerXml, fragmentToPlainText } from './segment-xml-utils.js';

export interface SideBySideViewProps extends SegmentListProps {
  /** Start a segment in raw XML mode. */
  rawRequestFor: string | null;
  /** Source language tag: drives `dir`/`lang` on the source prose. */
  sourceLang: string | null;
  /** Target language tag: drives `dir`/`lang` on the translated prose. */
  targetLang: string | null;
}

/** Only a *dragged* split is stored; the smart default stays derived from the language pair. */
const SPLIT_STORAGE_KEY = 'ditaeditor.review.split';
export const SPLIT_MIN_PERCENT = 30;
export const SPLIT_MAX_PERCENT = 70;
/** The gutter is a fixed track, so the drag maths has to subtract it from the pointer offset. */
const GUTTER_PX = 92;

const CJK_LANG = /^(zh|ja|ko)(?:[-_]|$)/i;

/**
 * CJK text is ~1.7 characters wide per Latin word, so a 50/50 split leaves a visibly empty channel
 * after a Chinese source. Lean the extra room toward the side that actually needs it.
 */
export function defaultSplitPercent(
  sourceLang: string | null,
  targetLang: string | null,
): number {
  const sourceCjk = Boolean(sourceLang && CJK_LANG.test(sourceLang.trim()));
  const targetCjk = Boolean(targetLang && CJK_LANG.test(targetLang.trim()));
  if (sourceCjk && !targetCjk) return 42;
  if (!sourceCjk && targetCjk) return 58;
  return 50;
}

function clampSplit(value: number): number {
  return Math.max(SPLIT_MIN_PERCENT, Math.min(SPLIT_MAX_PERCENT, Math.round(value)));
}

function readStoredSplit(): number | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(SPLIT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? clampSplit(parsed) : null;
  } catch {
    // Private mode / disabled storage: the smart default is still a usable layout.
    return null;
  }
}

function writeStoredSplit(percent: number | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (percent === null) localStorage.removeItem(SPLIT_STORAGE_KEY);
    else localStorage.setItem(SPLIT_STORAGE_KEY, String(percent));
  } catch {
    /* ignore — a blocked storage must never break the review surface */
  }
}

export function SideBySideView(props: SideBySideViewProps) {
  const {
    t,
    segments,
    drafts,
    dirtySegments,
    issues,
    editable,
    tagMode,
    editingSegmentId,
    rawRequestFor,
    sourceLang,
    targetLang,
    onStartEditing,
    onStopEditing,
    onOpenRefine,
    onEditXml,
  } = props;
  const [diffFor, setDiffFor] = useState<Set<string>>(() => new Set());
  const smartSplit = defaultSplitPercent(sourceLang, targetLang);
  const [split, setSplit] = useState<number>(() => readStoredSplit() ?? smartSplit);
  const [splitIsCustom, setSplitIsCustom] = useState<boolean>(() => readStoredSplit() !== null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const dragPointerId = useRef<number | null>(null);
  // Direction is a *language* property, never a layout one: the two-column shell stays LTR, only
  // the cell bodies that hold prose flip.
  const sourceDir = isRtlLang(sourceLang) ? 'rtl' : 'ltr';
  const targetDir = isRtlLang(targetLang) ? 'rtl' : 'ltr';

  // A stored override belongs to the reviewer, not to the file: only an untouched split follows the
  // language pair when the queue moves to a different pair.
  useEffect(() => {
    if (!splitIsCustom) setSplit(smartSplit);
  }, [smartSplit, splitIsCustom]);

  const commitSplit = (next: number, persist: boolean) => {
    const clamped = clampSplit(next);
    setSplit(clamped);
    if (!persist) return;
    setSplitIsCustom(true);
    writeStoredSplit(clamped);
  };

  const resetSplit = () => {
    setSplitIsCustom(false);
    writeStoredSplit(null);
    setSplit(defaultSplitPercent(sourceLang, targetLang));
  };

  const splitFromPointer = (clientX: number): number | null => {
    const rect = sheetRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return null;
    const gutter = window.matchMedia?.('(min-width: 1024px)').matches ? GUTTER_PX : 0;
    return ((clientX - rect.left - gutter) / rect.width) * 100;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragPointerId.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const next = splitFromPointer(event.clientX);
    if (next !== null) commitSplit(next, true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointerId.current !== event.pointerId) return;
    event.preventDefault();
    const next = splitFromPointer(event.clientX);
    if (next !== null) commitSplit(next, true);
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointerId.current !== event.pointerId) return;
    dragPointerId.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const toggleDiff = (segmentId: string) => {
    setDiffFor((previous) => {
      const next = new Set(previous);
      if (next.has(segmentId)) next.delete(segmentId);
      else next.add(segmentId);
      return next;
    });
  };

  return (
    <div
      className="dita-scroller min-h-0 flex-1 overflow-auto bg-slate-100/90 px-4"
      data-testid="review-side-by-side"
    >
      <div
        ref={sheetRef}
        data-testid="review-sbs-sheet"
        style={{ '--review-split': `${split}%` } as React.CSSProperties}
        className="review-sheet mx-auto my-2.5 w-full max-w-[1140px] overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-sm"
      >
        <div
          className="review-sbs-grid review-sbs-head sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 backdrop-blur"
          data-testid="review-sbs-head"
        >
          <span
            className="flex items-center justify-center px-2 py-1.5 font-mono text-[10px] font-semibold text-slate-400"
            aria-hidden="true"
          >
            #
          </span>
          <span className="relative flex min-w-0 items-center gap-1.5 px-3.5 py-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
            <span className="truncate">{t('translation.review.sourceColumn')}</span>
            <span className="shrink-0 font-mono text-[10px] font-normal normal-case text-slate-400">
              {sourceLang ?? ''}
            </span>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('translation.review.splitResizeAria')}
              aria-valuemin={SPLIT_MIN_PERCENT}
              aria-valuemax={SPLIT_MAX_PERCENT}
              aria-valuenow={split}
              tabIndex={0}
              title={t('translation.review.splitResetHint')}
              data-testid="review-split-handle"
              className="review-split-handle"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onDoubleClick={(event) => {
                event.stopPropagation();
                resetSplit();
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault();
                  commitSplit(split + (event.key === 'ArrowLeft' ? -2 : 2), true);
                  return;
                }
                if (event.key === 'Home') {
                  event.preventDefault();
                  resetSplit();
                }
              }}
            />
          </span>
          <span className="flex min-w-0 items-center gap-1.5 px-3.5 py-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
            <span className="truncate">{t('translation.review.targetColumn')}</span>
            <span className="shrink-0 font-mono text-[10px] font-normal normal-case text-slate-400">
              {targetLang ?? ''}
            </span>
          </span>
        </div>
        {segments.map((segment, index) => {
          const segmentId = segment.segmentId;
          const typography = resolveBlockTypography(segment);
          const draft = drafts[segmentId] ?? '';
          const segmentIssues = issuesForSegment(issues, segmentId);
          const editing = editingSegmentId === segmentId;
          const dirty = dirtySegments.has(segmentId);
          const showPrevious = diffFor.has(segmentId) && Boolean(segment.prevSourceText);
          const changeKindLabel = t(`translation.changeKind.${segment.changeKind}` as never);
          return (
            <div
              key={segmentId}
              data-testid={`review-row-${segmentId}`}
              data-editing={editing ? 'true' : 'false'}
              data-change-kind={segment.changeKind}
              className={`review-row review-sbs-grid group grid border-b border-slate-300/60 last:border-b-0 ${typography.rowClassName}`}
            >
              {/*
                Column 1 — the gutter. Everything that is *about* the segment lives here so both
                prose columns can start flush at the top edge. `unchanged` is the noise case (90% of
                a finished page), so its pill stays in the DOM but only reaches full contrast on
                hover / while editing.
              */}
              <div
                className="review-gutter"
                data-change-kind={segment.protected ? 'protected' : segment.changeKind}
                data-testid={`review-gutter-${segmentId}`}
              >
                {/* One inline row for `#n`, the dirty flag and the change kind: stacking them would
                    make a one-line segment (`#4 任务 ↔ Задача`) taller than the prose it describes. */}
                <div className="flex w-full min-w-0 items-center gap-1">
                  <span className="review-row-index shrink-0" data-testid={`review-row-index-${segmentId}`}>
                    #{index + 1}
                  </span>
                  {dirty ? (
                    <span
                      className="review-dirty-dot shrink-0"
                      title={t('translation.review.dirty')}
                      aria-hidden="true"
                    />
                  ) : null}
                  <span
                    className={`review-pill review-pill--muted review-kind-chip ${
                      CHANGE_TONE[segment.changeKind] ?? CHANGE_TONE.modified
                    } ${
                      segment.changeKind === 'unchanged'
                        ? 'opacity-35 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 group-data-[editing=true]:opacity-100'
                        : ''
                    }`}
                  >
                    {changeKindLabel}
                  </span>
                </div>
                {/* Tag chrome follows the shared read-only mode; an attribute label is semantics,
                    not chrome, so it survives `none` (a reviewer must know what is being edited).
                    It is the only second line, so `tags` mode costs one compact row, not three. */}
                {tagMode !== 'none' || segment.attributeName ? (
                  <span
                    className="review-tag max-w-full truncate"
                    data-testid={`review-tag-${segmentId}`}
                  >
                    {typography.tagLabel}
                  </span>
                ) : null}
              </div>

              {/*
                Column 2 — source. No stacked metadata row: the prose is the first in-flow child, so
                it shares one top baseline with the target prose. The change-kind wording is mirrored
                invisibly here because `review-source-*` owns it in the review contract (see the
                Phase 16 layout assertions); the visible chip lives in the gutter.
              */}
              <div
                className="review-cell review-cell--source relative min-w-0 py-2 pl-3.5 pr-3"
                data-testid={`review-source-${segmentId}`}
                onClick={() => onStartEditing(segmentId)}
              >
                <span hidden aria-hidden="true">
                  {changeKindLabel}
                </span>
                {segment.prevSourceText ? (
                  <button
                    type="button"
                    className="review-s0-toggle"
                    data-testid={`review-s0-toggle-${segmentId}`}
                    data-open={showPrevious ? 'true' : 'false'}
                    aria-pressed={showPrevious}
                    title={
                      showPrevious ? t('translation.review.hideDiff') : t('translation.review.showDiff')
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleDiff(segmentId);
                    }}
                  >
                    {showPrevious
                      ? t('translation.review.hideDiff')
                      : t('translation.review.showDiff')}
                  </button>
                ) : null}
                <div className={`review-indent-${typography.indent}`} dir={sourceDir}>
                  <p
                    className={`${typography.proseClassName} ${typography.mutedClassName}`}
                    dir={sourceDir}
                    lang={sourceLang || undefined}
                  >
                    <DitaInlineRenderer
                      innerXml={extractInnerXml(segment.currSourceXml)}
                      glossaryHits={segment.glossaryHits}
                      tagMode={tagMode}
                    />
                  </p>
                  {showPrevious ? (
                    <p
                      className="review-prose review-prose--previous"
                      dir={sourceDir}
                      lang={sourceLang || undefined}
                    >
                      <span className="review-prose__eyebrow">
                        {t('translation.review.prevSource')}
                      </span>
                      {segment.prevSourceText}
                    </p>
                  ) : null}
                </div>
              </div>

              {/*
                Column 3 — target, flush against the centre divider: the shared indent rail is
                suppressed inside the side-by-side grid (see `translation-review.css`), otherwise a
                `dd`/`li` translation starts ~14px to the right of every source line and the eye has
                to jump across a blank channel on every row. Badges only render when they carry
                information (QA issues / protected), never as an empty spacer.
              */}
              <div
                className="review-cell review-cell--target relative min-w-0 py-2 pl-3 pr-3.5"
                data-testid={`review-target-${segmentId}`}
                onClick={() => onStartEditing(segmentId)}
              >
                {segmentIssues.length > 0 || segment.protected ? (
                  <div className="review-cell__meta review-target-meta pr-14">
                    {segmentIssues.length > 0 ? (
                      <button
                        type="button"
                        className={`review-qa-chip ${
                          segmentIssues.some((issue) => issue.severity === 'error')
                            ? 'review-qa-chip--error'
                            : 'review-qa-chip--warning'
                        }`}
                        data-testid={`review-segment-qa-${segmentId}`}
                        title={segmentIssues.map((issue) => issue.message).join('\n')}
                        onClick={(event) => {
                          event.stopPropagation();
                          onStartEditing(segmentId);
                        }}
                      >
                        <TriangleAlert className="h-2.5 w-2.5" aria-hidden="true" />
                        {t('translation.review.segmentQa', { count: segmentIssues.length })}
                      </button>
                    ) : null}
                    {segment.protected ? (
                      <span className="review-pill border-slate-300 bg-slate-100 text-slate-600">
                        {t('translation.review.protectedReadOnly')}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {/* Hover-only affordances float above the prose at the top-right corner, so an idle
                    row is nothing but its two sentences. While the row is open in the editor they
                    drop back into flow (`mb-1 ... justify-end`) because the floating corner belongs
                    to `SegmentEditorPanel`'s own rich-text / XML toggle there. */}
                <span
                  className={
                    editing
                      ? 'review-row-actions mb-1 flex w-full justify-end'
                      : 'review-row-actions absolute right-2 top-1.5 rounded-md border border-slate-200/80 bg-white/95 px-0.5 shadow-xs'
                  }
                >
                  {editable ? (
                    <button
                      type="button"
                      className="review-icon-button"
                      data-testid={`review-refine-${segmentId}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onStartEditing(segmentId);
                        onOpenRefine(segmentId);
                      }}
                    >
                      <Bot className="h-3 w-3" aria-hidden="true" />
                      <span>{t('translation.review.aiRefine')}</span>
                    </button>
                  ) : null}
                  {editable && !segment.protected && !editing ? (
                    <button
                      type="button"
                      className="review-icon-button"
                      data-testid={`review-row-xml-${segmentId}`}
                      title={t('translation.review.editXml')}
                      onClick={(event) => {
                        event.stopPropagation();
                        onEditXml(segmentId);
                      }}
                    >
                      <Code2 className="h-3 w-3" aria-hidden="true" />
                      <span aria-hidden="true">{'</>'}</span>
                    </button>
                  ) : null}
                </span>

                {/* `dir` on the wrapper mirrors this cell's indent rule and its connector line; the
                    paragraph carries its own `dir`/`lang` so punctuation and screen-reader voice
                    follow the translation, not the workbench UI. */}
                <div className={`review-indent-${typography.indent}`} dir={targetDir}>
                  {editing ? (
                    <SegmentEditorPanel
                      {...props}
                      segment={segment}
                      initialRaw={rawRequestFor === segmentId}
                    />
                  ) : (
                    <p
                      className={`${typography.proseClassName} review-target-text`}
                      data-testid={`review-target-text-${segmentId}`}
                      dir={targetDir}
                      lang={targetLang || undefined}
                      title={editable ? t('translation.review.clickToEdit') : undefined}
                      onClick={() => onStartEditing(segmentId)}
                    >
                      <DitaInlineRenderer
                        innerXml={draft}
                        tagMode={tagMode}
                        emptyFallback={
                          fragmentToPlainText(segment.proposedTargetText ?? '') || undefined
                        }
                      />
                    </p>
                  )}
                  {editing && !segment.protected ? (
                    <button
                      type="button"
                      className="review-link-button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onStopEditing();
                      }}
                    >
                      {t('translation.review.exitEdit')}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One row's shared wrapper — exported so tests can assert alignment without DOM guessing. */
export function reviewRowIdOf(segment: TranslationSegmentReviewView): string {
  return `review-row-${segment.segmentId}`;
}
