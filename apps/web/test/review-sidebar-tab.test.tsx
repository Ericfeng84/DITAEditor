// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewAnchor } from '@dita/core';
import { ReviewSidebarTab, isThreadMentionedMe } from '../src/components/ReviewSidebarTab';
import type { ReviewThreadView } from '../src/services/review-api.js';
import { resetReviewStore, useReviewStore } from '../src/store/review-store.js';

/**
 * Phase 24 Stage 3 — the Review tab renders Oxygen revision PIs straight from the buffer, so a
 * reviewer can accept/reject them without switching to the XML source.
 *
 * Phase 24 bugfix — the same panel must also survive an identity switch (`@我` filtering), keep
 * the role-based actions visible before checkout, and locate a thread from anywhere on its card.
 */

const REVIEWED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="intro"><title>Intro</title><body><p><?oxy_insert_start author="Ann" timestamp="20260415T093000+0800" id="rev-1"?>New sentence. <?oxy_insert_end?><?oxy_delete author="Bo" timestamp="20260415T093500+0800" id="rev-2" content="Old sentence."?>Hello world</p></body></topic>`;

const THREAD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="intro"><title>Intro</title><body><p>Hello world</p></body></topic>`;

const FILE_PATH = 'topics/intro.dita';

const ANCHOR: ReviewAnchor = {
  structuralPath: 'topic[1]/body[1]/p[1]',
  textQuote: 'Hello world',
};

function person(id: string, displayName: string) {
  return {
    id,
    displayName,
    color: '#334155',
    initials: displayName.slice(0, 2).toUpperCase(),
    role: 'writer',
  };
}

function makeThread(overrides: Partial<ReviewThreadView> = {}): ReviewThreadView {
  return {
    id: 'thread-1',
    manualId: 'manual-1',
    branch: 'main',
    filePath: FILE_PATH,
    status: 'open',
    anchor: ANCHOR,
    body: 'Please tighten this sentence.',
    suggestedText: null,
    mentionedUserIds: [],
    mentionedMe: false,
    author: person('u-sme-wang', 'Wang SME'),
    resolvedByPerson: null,
    resolvedAt: null,
    createdAt: '2026-04-15T09:30:00.000Z',
    updatedAt: '2026-04-15T09:30:00.000Z',
    replies: [],
    ...overrides,
  };
}

interface RenderOptions {
  canManageReview?: boolean;
  canEdit?: boolean;
  readOnly?: boolean;
  isAdmin?: boolean;
  needsCheckoutToApply?: boolean;
  currentUserId?: string | null;
  applyLockedByName?: string | null;
  members?: { id: string; displayName: string }[];
  onLocate?: (target: unknown) => void;
}

function renderTab(options: RenderOptions = {}) {
  const {
    canManageReview = true,
    canEdit = true,
    readOnly = false,
    isAdmin = false,
    needsCheckoutToApply = false,
    currentUserId = 'u-writer-li',
    applyLockedByName = null,
    members = [],
    onLocate = () => {},
  } = options;
  return render(
    <ReviewSidebarTab
      filePath={FILE_PATH}
      xml={REVIEWED_XML}
      canManageReview={canManageReview}
      canEdit={canEdit}
      readOnly={readOnly}
      isAdmin={isAdmin}
      needsCheckoutToApply={needsCheckoutToApply}
      members={members as never}
      currentUserId={currentUserId}
      applyLockedByName={applyLockedByName}
      onLocate={onLocate}
      onApplyXml={() => {}}
      onApplySuggestion={() => {}}
      onAiRewrite={() => {}}
      onCommentCurrentBlock={() => {}}
      onAcceptAll={() => {}}
      onRejectAll={() => {}}
    />,
  );
}

/** The tab only renders SME threads it finds in the store cache, so seed it (no fetch on mount). */
function seedThreads(threads: ReviewThreadView[]) {
  useReviewStore.setState({ threadsByFile: { [FILE_PATH]: threads } });
}

describe('Phase 24 Review tab', () => {
  beforeEach(() => {
    resetReviewStore();
    useReviewStore.setState({
      displayMode: 'all',
      filter: 'all',
      error: null,
      threadsByFile: {},
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('lists one card per pending revision and offers the filter pills', () => {
    const { container } = renderTab();
    const html = container.innerHTML;
    expect(html).toContain('data-testid="review-sidebar-tab"');
    for (const filter of ['all', 'changes', 'comments', 'mentions', 'resolved']) {
      expect(html).toContain(`data-testid="review-filter-${filter}"`);
    }
    expect(container.querySelectorAll('[data-testid="review-change-card"]')).toHaveLength(2);
    expect(html).toContain('review-change-accept');
    expect(html).toContain('review-change-reject');
    expect(html).toContain('dita-review-badge is-insert');
    expect(html).toContain('dita-review-badge is-delete');
  });

  it('hides accept/reject and accept-all from reviewers who cannot edit the file', () => {
    const { container } = renderTab({ canManageReview: false, canEdit: false, readOnly: true });
    const html = container.innerHTML;
    expect(html).toContain('data-testid="review-change-card"');
    expect(html).not.toContain('data-testid="review-change-accept"');
    expect(html).not.toContain('data-testid="review-accept-all"');
    expect(html).not.toContain('data-testid="review-reject-all"');
  });

  it('keeps the comment entry point available on a read-only document', () => {
    const { container } = renderTab({ canManageReview: false, canEdit: false, readOnly: true });
    const button = container.querySelector('[data-testid="review-comment-current-block"]');
    expect(button).not.toBeNull();
    expect(button?.hasAttribute('disabled')).toBe(false);
  });
});

describe('Phase 24 bugfix — @我 filtering follows the signed-in identity', () => {
  beforeEach(() => {
    resetReviewStore();
    useReviewStore.setState({ displayMode: 'all', filter: 'all', error: null, threadsByFile: {} });
  });

  afterEach(() => {
    cleanup();
  });

  it('matches a mentioned user even when the server flag is stale', () => {
    // Server computed `mentionedMe: false` for the *previous* viewer.
    seedThreads([
      makeThread({ mentionedUserIds: ['u-writer-chen'], mentionedMe: false }),
    ]);
    useReviewStore.setState({ filter: 'mentions' });

    const { container, unmount } = renderTab({ currentUserId: 'u-writer-chen' });
    expect(container.querySelectorAll('[data-testid="review-thread-card"]')).toHaveLength(1);
    unmount();

    cleanup();
    const other = renderTab({ currentUserId: 'u-writer-li' });
    expect(other.container.querySelectorAll('[data-testid="review-thread-card"]')).toHaveLength(0);
  });

  it('treats a mention inside a reply as a mention of the thread', () => {
    const thread = makeThread({
      mentionedUserIds: [],
      mentionedMe: false,
      replies: [
        {
          id: 'reply-1',
          author: person('u-sme-wang', 'Wang SME'),
          body: 'ping',
          mentionedUserIds: ['u-writer-chen'],
          createdAt: '2026-04-15T10:00:00.000Z',
        },
      ],
    });
    expect(isThreadMentionedMe(thread, 'u-writer-chen')).toBe(true);
    expect(isThreadMentionedMe(thread, 'u-writer-li')).toBe(false);
    // Unknown viewer: only the server flag can decide.
    expect(isThreadMentionedMe(thread, null)).toBe(false);
  });

  it('renders the mention pill with the member display name, never the raw user id', () => {
    seedThreads([makeThread({ mentionedUserIds: ['u-writer-chen'], mentionedMe: true })]);
    const { container } = renderTab({
      currentUserId: 'u-writer-li',
      members: [{ id: 'u-writer-chen', displayName: 'Chen Writer' }],
    });
    expect(container.innerHTML).toContain('Chen Writer');
    expect(container.innerHTML).not.toContain('u-writer-chen');
  });
});

describe('Phase 24 bugfix — role-based actions do not depend on the checkout lock', () => {
  beforeEach(() => {
    resetReviewStore();
    useReviewStore.setState({ displayMode: 'all', filter: 'all', error: null, threadsByFile: {} });
  });

  afterEach(() => {
    cleanup();
  });

  it('offers「AI 按批注修改」to a writer before checkout, even without suggestedText', () => {
    seedThreads([makeThread({ suggestedText: null })]);
    const { container } = renderTab({
      canManageReview: true,
      canEdit: false,
      readOnly: false,
      currentUserId: 'u-writer-li',
    });
    const aiRewrite = container.querySelector('[data-testid="review-ai-rewrite"]');
    expect(aiRewrite).not.toBeNull();
    expect(aiRewrite?.hasAttribute('disabled')).toBe(false);
    // No suggestion → no apply button at all.
    expect(container.querySelector('[data-testid="review-apply-suggestion"]')).toBeNull();
    expect(container.querySelector('.dita-review-hint')).toBeNull();
  });

  it('offers an enabled「检出并应用」when a suggestion exists and the file is not checked out', () => {
    seedThreads([makeThread({ suggestedText: 'Hello, world.' })]);
    const { container } = renderTab({
      canManageReview: true,
      canEdit: false,
      readOnly: false,
      needsCheckoutToApply: true,
      currentUserId: 'u-writer-li',
    });
    const apply = container.querySelector('[data-testid="review-apply-suggestion"]');
    expect(apply).not.toBeNull();
    expect(apply?.hasAttribute('disabled')).toBe(false);
    expect(apply?.textContent).toContain('检出并应用');
  });

  it('keeps the checkout-and-apply label off while another user holds the lock', () => {
    seedThreads([makeThread({ suggestedText: 'Hello, world.' })]);
    const { container } = renderTab({
      canManageReview: true,
      canEdit: false,
      needsCheckoutToApply: true,
      applyLockedByName: 'Li Writer',
      currentUserId: 'u-writer-li',
    });
    const apply = container.querySelector('[data-testid="review-apply-suggestion"]');
    expect(apply?.hasAttribute('disabled')).toBe(true);
    expect(apply?.textContent).not.toContain('检出并应用');
  });

  it('hides every action from a viewer and shows the viewer hint', () => {
    seedThreads([makeThread({ suggestedText: 'Hello, world.' })]);
    const { container } = renderTab({
      canManageReview: false,
      canEdit: false,
      readOnly: true,
      currentUserId: 'u-viewer-zhou',
    });
    expect(container.querySelector('[data-testid="review-ai-rewrite"]')).toBeNull();
    expect(container.querySelector('[data-testid="review-thread-resolve"]')).toBeNull();
    expect(container.querySelector('[data-testid="review-thread-delete"]')).toBeNull();
    expect(container.querySelector('.dita-review-hint')).not.toBeNull();
  });

  it('lets an admin delete a thread they did not author', () => {
    seedThreads([makeThread()]);
    const { container } = renderTab({ isAdmin: true, currentUserId: 'u-admin' });
    expect(container.querySelector('[data-testid="review-thread-delete"]')).not.toBeNull();
  });
});

describe('Phase 24 bugfix — the whole card locates the anchored text', () => {
  beforeEach(() => {
    resetReviewStore();
    useReviewStore.setState({ displayMode: 'all', filter: 'all', error: null, threadsByFile: {} });
    seedThreads([makeThread()]);
  });

  afterEach(() => {
    cleanup();
  });

  it('publishes the thread anchor when the comment body is clicked', () => {
    const onLocate = vi.fn();
    renderTab({ currentUserId: 'u-writer-li', onLocate });
    fireEvent.click(screen.getByTestId('review-thread-body'));
    expect(onLocate).toHaveBeenCalledTimes(1);
    expect(onLocate.mock.calls[0]?.[0]).toMatchObject({
      anchor: expect.objectContaining({ textQuote: 'Hello world' }),
    });
  });

  it('publishes the anchor when the quote is clicked', () => {
    const onLocate = vi.fn();
    renderTab({ currentUserId: 'u-writer-li', onLocate });
    fireEvent.click(screen.getByTestId('review-thread-quote'));
    expect(onLocate).toHaveBeenCalledTimes(1);
    expect(onLocate.mock.calls[0]?.[0]).toMatchObject({ anchor: ANCHOR });
  });

  it('publishes the anchor from the author avatar, without a second bubbling call', () => {
    const onLocate = vi.fn();
    const { container } = renderTab({ currentUserId: 'u-writer-li', onLocate });
    const avatarButton = container.querySelector(
      '[data-testid="review-thread-card"] .dita-review-locate',
    );
    expect(avatarButton).not.toBeNull();
    fireEvent.click(avatarButton!);
    expect(onLocate).toHaveBeenCalledTimes(1);
    expect(onLocate.mock.calls[0]?.[0]).toMatchObject({ anchor: ANCHOR });
  });

  it('does not locate when an action button inside the card is clicked', () => {
    const onLocate = vi.fn();
    renderTab({ currentUserId: 'u-sme-wang', onLocate });
    fireEvent.click(screen.getByTestId('review-thread-resolve'));
    expect(onLocate).not.toHaveBeenCalled();
  });
});
