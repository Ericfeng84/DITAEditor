/**
 * Segment filter pills plus the view-specific controls that belong next to them.
 */
import type { TagDisplayMode } from '../../editor/visual/tag-display-mode.js';
import { TagModeSwitch } from '../../editor/visual/TagModeSwitch.js';
import type { SegmentFilter, Translator, ReviewViewMode } from './review-shared.js';

export interface SegmentFilterCounts {
  all: number;
  changed: number;
  qa: number;
  edited: number;
}

export interface SegmentFilterBarProps {
  t: Translator;
  filter: SegmentFilter;
  counts: SegmentFilterCounts;
  /** Same three-state disclosure as the visual editor, bound to the read-only preference. */
  tagMode: TagDisplayMode;
  viewMode: ReviewViewMode;
  order: 'targetTop' | 'sourceTop';
  primary: 'target' | 'source';
  onFilterChange: (filter: SegmentFilter) => void;
  onTagModeChange: (mode: TagDisplayMode) => void;
  onOrderChange: (order: 'targetTop' | 'sourceTop') => void;
  onPrimaryChange: (primary: 'target' | 'source') => void;
}

const FILTERS: Array<{ id: SegmentFilter; labelKey: never }> = [
  { id: 'all', labelKey: 'translation.review.filterAll' as never },
  { id: 'changed', labelKey: 'translation.review.filterChanged' as never },
  { id: 'qa', labelKey: 'translation.review.filterQa' as never },
  { id: 'edited', labelKey: 'translation.review.filterEdited' as never },
];

export function SegmentFilterBar({
  t,
  filter,
  counts,
  tagMode,
  viewMode,
  order,
  primary,
  onFilterChange,
  onTagModeChange,
  onOrderChange,
  onPrimaryChange,
}: SegmentFilterBarProps) {
  return (
    <div className="review-filter-bar">
      <div className="review-filter-group" role="group" aria-label={t('translation.review.filterLabel')}>
        {FILTERS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className="review-filter-pill"
            data-testid={`review-filter-${entry.id}`}
            aria-pressed={filter === entry.id}
            onClick={() => onFilterChange(entry.id)}
          >
            {t(entry.labelKey)}
            <span className="review-filter-pill__count">{counts[entry.id]}</span>
          </button>
        ))}
      </div>

      <div className="review-filter-group">
        {/* The XML diff owns its own raw view, so tag disclosure would be redundant there. */}
        {viewMode === 'xmlDiff' ? null : (
          <TagModeSwitch tagDisplayMode={tagMode} onChangeTagDisplayMode={onTagModeChange} />
        )}

        {viewMode === 'stacked' ? (
          <div className="review-segmented review-segmented--sm" role="group">
            <button
              type="button"
              className="review-segmented__item"
              data-testid="review-order-target-top"
              aria-pressed={order === 'targetTop'}
              onClick={() => onOrderChange('targetTop')}
            >
              {t('translation.review.targetOnTop')}
            </button>
            <button
              type="button"
              className="review-segmented__item"
              data-testid="review-order-source-top"
              aria-pressed={order === 'sourceTop'}
              onClick={() => onOrderChange('sourceTop')}
            >
              {t('translation.review.sourceOnTop')}
            </button>
          </div>
        ) : null}

        {viewMode === 'hoverReading' ? (
          <div className="review-segmented review-segmented--sm" role="group">
            <button
              type="button"
              className="review-segmented__item"
              data-testid="review-primary-target"
              aria-pressed={primary === 'target'}
              onClick={() => onPrimaryChange('target')}
            >
              {t('translation.review.primaryTarget')}
            </button>
            <button
              type="button"
              className="review-segmented__item"
              data-testid="review-primary-source"
              aria-pressed={primary === 'source'}
              onClick={() => onPrimaryChange('source')}
            >
              {t('translation.review.primarySource')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
