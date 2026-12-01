// @vitest-environment jsdom
/**
 * The review header hand-off is strictly serial: save revisions → apply to the target draft →
 * check in to the target branch baseline.
 *
 * Only the *current* step may wear the primary fill, otherwise a reviewer reads "apply" as
 * "delivered" while the work still sits in their personal Phase 13 draft. Progress is read from
 * `draftApplied` (the item became `approved_draft`), not from whether "apply" is enabled — a
 * reviewer may re-apply at any time to refresh the draft with newer revisions.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { t as translate, useLocaleStore } from '../src/i18n/index.js';
import type { IdentityResponse, IdentityUser } from '../src/services/identity-api.js';
import { ReviewHeader, type ReviewHeaderProps } from '../src/translation/review/ReviewHeader.js';

const USER: IdentityUser = {
  id: 'u-translator-lin',
  displayName: '林知远',
  initials: '林',
  email: 'lin@dita.local',
  color: '#0f766e',
  role: 'writer',
};

const IDENTITY: IdentityResponse = { currentUser: USER, users: [USER] };

function baseProps(overrides: Partial<ReviewHeaderProps> = {}): ReviewHeaderProps {
  return {
    t: translate,
    sourcePath: 'topics/gateway-setup.dita',
    targetPath: 'topics/gateway-setup.dita',
    status: 'in_review',
    siblings: [],
    activeItemId: 'item-1',
    pendingOnly: false,
    onTogglePendingOnly: () => {},
    onSelectItem: () => {},
    onPrevItem: () => {},
    onNextItem: () => {},
    hasPrevItem: false,
    hasNextItem: false,
    viewMode: 'sideBySide',
    onViewModeChange: () => {},
    dirtyCount: 0,
    xmlDirty: false,
    saving: false,
    applying: false,
    checkingIn: false,
    checkedInHash: null,
    canSave: true,
    canApply: true,
    canCheckin: true,
    draftApplied: false,
    onSave: () => {},
    onApply: () => {},
    onCheckin: () => {},
    inspectorOpen: false,
    onToggleInspector: () => {},
    errorCount: 0,
    warningCount: 0,
    glossaryCount: 0,
    lock: null,
    segmentProgress: '6 / 6',
    actionMessage: null,
    actionError: null,
    readOnly: false,
    onBack: () => {},
    identity: IDENTITY,
    currentUser: USER,
    onSwitchIdentity: () => {},
    onOpenTargetEditor: null,
    aiReview: null,
    ditaOtReport: null,
    reviewerId: null,
    reviewerOptions: [USER],
    canAssignReviewer: false,
    onAssignReviewer: () => {},
    ...overrides,
  };
}

function renderHeader(overrides: Partial<ReviewHeaderProps> = {}) {
  render(<ReviewHeader {...baseProps(overrides)} />);
  return {
    save: screen.getByTestId('review-save'),
    apply: screen.getByTestId('review-apply-draft'),
    checkin: screen.getByTestId('review-checkin'),
    caption: screen.getByTestId('review-step-caption'),
  };
}

const isPrimary = (element: HTMLElement) =>
  element.classList.contains('review-button--primary');

beforeEach(() => {
  useLocaleStore.setState({ locale: 'en' });
});

afterEach(() => {
  cleanup();
});

describe('ReviewHeader step hand-off', () => {
  it('marks save as the current step while revisions are unsaved', () => {
    const { save, apply, checkin, caption } = renderHeader({
      status: 'in_review',
      dirtyCount: 2,
      canApply: true,
      canCheckin: true,
    });

    expect(save.dataset.step).toBe('1');
    expect(save.dataset.stepState).toBe('current');
    expect(isPrimary(save)).toBe(true);

    expect(apply.dataset.step).toBe('2');
    expect(apply.dataset.stepState).toBe('upcoming');
    expect(isPrimary(apply)).toBe(false);

    expect(checkin.dataset.step).toBe('3');
    expect(checkin.dataset.stepState).toBe('upcoming');
    expect(isPrimary(checkin)).toBe(false);

    expect(caption.textContent).toBe(translate('translation.review.stepCaption.save'));
    expect(caption.classList.contains('hidden')).toBe(true);
    // The caption is supplementary: it only appears once the header has room for it (≥1536px),
    // because at 1280 it squeezed the item status pill into a vertical stack.
    expect(caption.classList.contains('2xl:inline')).toBe(true);
  });

  it('moves the primary fill to apply once the revisions are saved', () => {
    const { save, apply, checkin, caption } = renderHeader({
      status: 'in_review',
      dirtyCount: 0,
      xmlDirty: false,
      canApply: true,
      canCheckin: true,
    });

    expect(save.dataset.stepState).toBe('done');
    expect(isPrimary(save)).toBe(false);

    expect(apply.dataset.stepState).toBe('current');
    expect(isPrimary(apply)).toBe(true);

    expect(checkin.dataset.stepState).toBe('upcoming');
    expect(isPrimary(checkin)).toBe(false);

    expect(caption.textContent).toBe(translate('translation.review.stepCaption.apply'));
  });

  it('moves the primary fill to check-in once the draft is ready', () => {
    // `draft_ready` already owns a target draft: re-applying stays legal, but the hand-off has
    // moved on to check-in.
    const { save, apply, checkin, caption } = renderHeader({
      status: 'draft_ready',
      dirtyCount: 0,
      canApply: true,
      canCheckin: true,
      draftApplied: true,
    });

    expect(save.dataset.stepState).toBe('done');
    expect(apply.dataset.stepState).toBe('done');
    expect(isPrimary(apply)).toBe(false);

    expect(checkin.dataset.stepState).toBe('current');
    expect(isPrimary(checkin)).toBe(true);

    expect(caption.textContent).toBe(translate('translation.review.stepCaption.checkin'));
  });

  it('keeps the four view labels reachable as button names', () => {
    renderHeader();

    for (const [id, key] of [
      ['sideBySide', 'translation.review.viewSideBySide'],
      ['stacked', 'translation.review.viewStacked'],
      ['hoverReading', 'translation.review.viewHover'],
      ['xmlDiff', 'translation.review.xmlDiff'],
    ] as const) {
      const button = screen.getByTestId(`review-view-${id}`);
      // the Phase 22 header shows the label beside the icon, so a role query works as well
      expect(button.textContent).toBeTruthy();
      expect(screen.getByRole('button', { name: translate(key) })).toBe(button);
    }
  });

  it('only offers the queue expander while the queue is collapsed', () => {
    const { unmount } = render(<ReviewHeader {...baseProps({ queueOpen: false, onToggleQueue: () => {} })} />);
    expect(screen.getByTestId('review-expand-queue')).toBeTruthy();
    unmount();

    render(<ReviewHeader {...baseProps({ queueOpen: true, onToggleQueue: () => {} })} />);
    expect(screen.queryByTestId('review-expand-queue')).toBeNull();
  });

  it('reads the hand-off as finished when nothing can be saved, applied or checked in', () => {
    const { save, apply, checkin, caption } = renderHeader({
      status: 'checked_in',
      dirtyCount: 0,
      canSave: false,
      canApply: false,
      canCheckin: false,
      readOnly: true,
    });

    expect(save.dataset.stepState).toBe('done');
    expect(apply.dataset.stepState).toBe('done');
    expect(checkin.dataset.stepState).toBe('done');
    expect(isPrimary(save)).toBe(false);
    expect(isPrimary(apply)).toBe(false);
    expect(isPrimary(checkin)).toBe(false);
    expect(caption.textContent).toBe(translate('translation.review.stepCaption.done'));
  });
});
