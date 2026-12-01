/**
 * Bottom status bar of the bilingual review page (Phase 22).
 *
 * It exists so the header can stay a single 48px row. Everything that is *where am I* rather than
 * *what do I do* moved down here: the structural breadcrumb of the focused block, the block counter,
 * the shortcut hints and the lossless-XML guarantee. The bar deliberately copies `BreadcrumbBar`
 * (`h-7`, `border-t border-slate-200 bg-slate-50`) so the editor and the review page end the same way.
 */
import { ChevronRight, ShieldCheck } from 'lucide-react';
import { formatStructuralBreadcrumb, type Translator } from './review-shared.js';

export interface ReviewStatusBarProps {
  t: Translator;
  /** `structuralPath` of the focused segment; `null` when nothing is focused yet. */
  structuralPath: string | null;
  /** Human label for the focused block, e.g. the element tag or attribute name. */
  segmentLabel: string | null;
  /** Pre-formatted `visible / total blocks` (the page owns the filter counts). */
  segmentProgress: string;
  dirtyCount: number;
  xmlDirty: boolean;
}

export function ReviewStatusBar({
  t,
  structuralPath,
  segmentLabel,
  segmentProgress,
  dirtyCount,
  xmlDirty,
}: ReviewStatusBarProps) {
  const crumbs = structuralPath ? formatStructuralBreadcrumb(structuralPath) : [];
  const dirty = dirtyCount > 0 || xmlDirty;

  return (
    <footer
      data-testid="review-status-bar"
      aria-label={t('translation.review.statusBarAria')}
      className="relative flex h-7 shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-3 text-[11px] text-slate-600"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <nav
          data-testid="review-structural-breadcrumb"
          aria-label={t('breadcrumb.aria')}
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        >
          {crumbs.length === 0 ? (
            <span className="text-slate-400">{t('breadcrumb.empty')}</span>
          ) : (
            crumbs.map((crumb, index) => (
              <span key={`${crumb}-${index}`} className="flex shrink-0 items-center">
                {index > 0 ? (
                  <ChevronRight className="mx-0.5 h-3 w-3 text-slate-400" aria-hidden="true" />
                ) : null}
                <span
                  className={`inline-flex items-center rounded px-1 py-0.5 font-mono text-[11px] ${
                    index === crumbs.length - 1
                      ? 'bg-blue-600 font-semibold text-white'
                      : crumb.startsWith('@')
                        ? 'text-amber-700'
                        : 'text-slate-700'
                  }`}
                >
                  {crumb}
                </span>
              </span>
            ))
          )}
        </nav>
        {segmentLabel ? (
          <span
            data-testid="review-segment-label"
            className="shrink-0 rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600"
          >
            {segmentLabel}
          </span>
        ) : null}
        <span
          data-testid="review-segment-progress"
          className="shrink-0 font-mono text-[10.5px] text-slate-500"
        >
          {segmentProgress}
        </span>
        {dirty ? (
          <span
            data-testid="review-status-dirty"
            className="shrink-0 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800"
          >
            {t('translation.review.dirty', { count: dirtyCount })}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <span className="hidden text-[10.5px] text-slate-400 xl:inline">
          {t('translation.review.shortcutsHint')}
        </span>
        <span
          data-testid="review-lossless"
          title={t('translation.review.lossless')}
          className="inline-flex items-center gap-1 text-[10.5px] text-slate-500"
        >
          <ShieldCheck className="h-3 w-3 text-emerald-600" aria-hidden="true" />
          {t('translation.review.lossless')}
        </span>
      </div>
    </footer>
  );
}
