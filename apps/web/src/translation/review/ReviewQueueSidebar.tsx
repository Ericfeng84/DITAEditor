/**
 * Left review queue (Phase 22).
 *
 * The bilingual review page used to carry its file navigation inside the header popup, which only
 * showed one file name at a time: a reviewer had no idea how much work was left, which files a gate
 * had flagged, or where the current file sat in the queue. The queue is now a first-class pane that
 * answers those three questions without opening anything.
 *
 * It is deliberately collapsible and narrow (220–300px): the two document columns are the product,
 * the queue is the map. Defaults are chosen so a single-file review never pays for it (the page
 * collapses it when there is nothing to navigate).
 */
import { useMemo } from 'react';
import { PanelLeftClose, Search, ShieldAlert } from 'lucide-react';
import type { TranslationReviewSiblingView } from '../../services/translation-api.js';
import {
  ITEM_TONE,
  hasSiblingQualityAlert,
  isPendingStatus,
  type QueueFilterMode,
  type Translator,
} from './review-shared.js';

export interface ReviewQueueSidebarProps {
  t: Translator;
  siblings: TranslationReviewSiblingView[];
  activeItemId: string;
  filter: QueueFilterMode;
  onFilterChange: (filter: QueueFilterMode) => void;
  query: string;
  onQueryChange: (query: string) => void;
  onSelectItem: (itemId: string) => void;
  onPrevItem: () => void;
  onNextItem: () => void;
  hasPrevItem: boolean;
  hasNextItem: boolean;
  onCollapse: () => void;
  /** Identity used by the `mine` filter; `null` when the workbench has no identity yet. */
  currentUserId: string | null;
}

const FILTERS: QueueFilterMode[] = ['all', 'pending', 'mine'];

const FILTER_KEY = {
  all: 'translation.review.queueFilter.all',
  pending: 'translation.review.queueFilter.pending',
  mine: 'translation.review.queueFilter.mine',
} as const;

function basename(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

function dirname(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts.slice(0, -1).join('/');
}

export function ReviewQueueSidebar({
  t,
  siblings,
  activeItemId,
  filter,
  onFilterChange,
  query,
  onQueryChange,
  onSelectItem,
  onPrevItem,
  onNextItem,
  hasPrevItem,
  hasNextItem,
  onCollapse,
  currentUserId,
}: ReviewQueueSidebarProps) {
  const pendingCount = siblings.filter((entry) => isPendingStatus(entry.status)).length;
  /** Where the open file sits in the *whole* queue — the filtered list can hide its neighbours. */
  const position = siblings.findIndex((entry) => entry.itemId === activeItemId) + 1;

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return siblings.filter((entry) => {
      if (filter === 'pending' && !isPendingStatus(entry.status)) return false;
      if (filter === 'mine' && entry.reviewerId !== currentUserId) return false;
      if (!needle) return true;
      return (
        entry.sourcePath.toLowerCase().includes(needle) ||
        entry.targetPath.toLowerCase().includes(needle)
      );
    });
  }, [siblings, filter, query, currentUserId]);

  const counts: Record<QueueFilterMode, number> = useMemo(
    () => ({
      all: siblings.length,
      pending: pendingCount,
      mine: siblings.filter((entry) => entry.reviewerId === currentUserId).length,
    }),
    [siblings, pendingCount, currentUserId],
  );

  return (
    <aside
      data-testid="review-queue-sidebar"
      aria-label={t('translation.review.queueAria')}
      className="flex w-[248px] shrink-0 flex-col border-r border-slate-200 bg-white"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-slate-200 px-3">
        <h2 className="text-[12px] font-semibold tracking-wide text-slate-700">
          {t('translation.review.queueTitle')}
        </h2>
        <span
          data-testid="review-queue-count"
          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600"
        >
          {t('translation.review.queueCount', {
            shown: visible.length,
            total: siblings.length,
          })}
        </span>
        <span className="ml-auto text-[10.5px] text-slate-400">
          {t('translation.review.queuePendingCount', { count: pendingCount })}
        </span>
        <button
          type="button"
          onClick={onCollapse}
          data-testid="review-collapse-queue"
          title={t('translation.review.queueCollapse')}
          aria-label={t('translation.review.queueCollapse')}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
        >
          <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="shrink-0 space-y-1.5 border-b border-slate-200 px-3 py-2">
        <label className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50/80 px-2 py-1 focus-within:border-blue-300 focus-within:bg-white">
          <Search className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={query}
            data-testid="review-queue-search"
            placeholder={t('translation.review.queueSearch')}
            aria-label={t('translation.review.queueSearch')}
            onChange={(event) => onQueryChange(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[11.5px] text-slate-700 outline-none placeholder:text-slate-400"
          />
        </label>
        <div
          role="group"
          aria-label={t('translation.review.queueAria')}
          className="flex items-center gap-1"
        >
          {FILTERS.map((id) => {
            const active = id === filter;
            return (
              <button
                key={id}
                type="button"
                data-testid={`review-queue-filter-${id}`}
                aria-pressed={active}
                onClick={() => onFilterChange(id)}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {t(FILTER_KEY[id])}
                <span
                  className={`font-mono text-[10px] ${active ? 'text-slate-300' : 'text-slate-400'}`}
                >
                  {counts[id]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="dita-scroller min-h-0 flex-1 overflow-y-auto py-1">
        {visible.length === 0 ? (
          <p
            data-testid="review-queue-empty"
            className="px-3 py-4 text-[11.5px] leading-relaxed text-slate-400"
          >
            {filter === 'mine' && !query.trim()
              ? t('translation.review.queueMineEmpty')
              : t('translation.review.queueEmpty')}
          </p>
        ) : (
          <ul className="space-y-0.5 px-1.5">
            {visible.map((entry) => {
              const active = entry.itemId === activeItemId;
              const alert = hasSiblingQualityAlert(entry);
              return (
                <li key={entry.itemId}>
                  <button
                    type="button"
                    data-testid={`review-queue-item-${entry.itemId}`}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelectItem(entry.itemId)}
                    title={`${entry.sourcePath}\n${entry.targetPath}`}
                    className={`flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors ${
                      active
                        ? 'bg-blue-50 ring-1 ring-inset ring-blue-200/90'
                        : 'hover:bg-slate-100/80'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <span
                        className={`min-w-0 flex-1 truncate text-[11.5px] font-medium ${
                          active ? 'text-blue-900' : 'text-slate-700'
                        }`}
                      >
                        {basename(entry.sourcePath)}
                      </span>
                      {alert ? (
                        <span
                          data-testid={`review-queue-alert-${entry.itemId}`}
                          title={t('translation.review.queueAlert')}
                          aria-label={t('translation.review.queueAlert')}
                          className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center"
                        >
                          <ShieldAlert className="h-3 w-3 text-amber-500" aria-hidden="true" />
                        </span>
                      ) : null}
                      <span
                        className={`shrink-0 rounded border px-1 py-[0.5px] text-[9.5px] font-medium ${
                          ITEM_TONE[entry.status] ?? ITEM_TONE.queued
                        }`}
                      >
                        {t(`translation.itemStatus.${entry.status}` as never)}
                      </span>
                    </span>
                    <span className="truncate font-mono text-[10px] text-slate-400">
                      {dirname(entry.sourcePath) || '/'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex h-9 shrink-0 items-center gap-1 border-t border-slate-200 px-2">
        <button
          type="button"
          data-testid="review-prev-item"
          disabled={!hasPrevItem}
          onClick={onPrevItem}
          className="inline-flex h-6 flex-1 items-center justify-center rounded text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
        >
          {t('translation.review.prevItem')}
        </button>
        <span
          data-testid="review-queue-progress"
          className="shrink-0 px-1 font-mono text-[10.5px] text-slate-500"
        >
          {position} / {siblings.length}
        </span>
        <button
          type="button"
          data-testid="review-next-item"
          disabled={!hasNextItem}
          onClick={onNextItem}
          className="inline-flex h-6 flex-1 items-center justify-center rounded text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
        >
          {t('translation.review.nextItem')}
        </button>
      </div>
    </aside>
  );
}
