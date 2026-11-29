import type { ReactNode } from 'react';

/**
 * Visibility inputs of the compact document bar.
 *
 * Source-only and map-overview layouts have no visual sub-header, so their check-out chip and
 * save controls live in a strip above the editor stage. The gate follows the *topic* visual pane,
 * not the combined one: a map overview has no visual sub-header either, so it needs the same strip
 * to reach `LockStatusBar` and `SaveControls`.
 */
export interface DocumentBarVisibilityInput {
  /** True only for a topic rendered in the visual/split editor (which has its own sub-header). */
  showTopicVisual: boolean;
  showGuideChip: boolean;
  showLockStatus: boolean;
  dirtyCount: number;
  showTopicAssignment: boolean;
  showDelegateButton: boolean;
}

export function resolveDocumentBarVisibility({
  showTopicVisual,
  showGuideChip,
  showLockStatus,
  dirtyCount,
  showTopicAssignment,
  showDelegateButton,
}: DocumentBarVisibilityInput): boolean {
  if (showTopicVisual) return false;
  return showGuideChip || showLockStatus || dirtyCount > 0 || showTopicAssignment || showDelegateButton;
}

export interface DocumentBarProps extends DocumentBarVisibilityInput {
  /** Lock chip, assignment chip and the delegation entry (host-composed). */
  context: ReactNode;
  /** The shared `SaveControls` cluster (host-composed). */
  saveControls: ReactNode;
}

/**
 * The strip only renders when it has something to say — an empty row under the tab bar is noise.
 */
export function DocumentBar({ context, saveControls, ...visibility }: DocumentBarProps) {
  if (!resolveDocumentBarVisibility(visibility)) return null;
  return (
    <div
      data-testid="document-bar"
      className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-slate-200 bg-white px-3 py-1"
    >
      {context}
      {saveControls}
    </div>
  );
}
