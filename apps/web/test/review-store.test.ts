import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Phase 24 Stage 3 — the review store is the single source of truth for the Review tab,
 * the track-changes toggle and the read-only revision views. These tests pin the persisted
 * preference, the composer hand-off and the in-memory (static demo) fallback so offline
 * authoring keeps SME threads without a server.
 */

const { storage } = vi.hoisted(() => {
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, String(value));
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
      clear: () => map.clear(),
      key: (index: number) => [...map.keys()][index] ?? null,
      get length() {
        return map.size;
      },
    },
  });
  return { storage: map };
});

import {
  createReviewThread,
  fetchReviewSummary,
  fetchReviewThreads,
  type ReviewThreadView,
} from '../src/services/review-api.js';
import {
  formatReviewTimestamp,
  resetReviewStore,
  TRACK_CHANGES_STORAGE_KEY,
  useReviewStore,
} from '../src/store/review-store.js';
import { useEditorStore } from '../src/store/editor-store/index.js';

vi.mock('../src/services/review-api.js', () => ({
  EMPTY_REVIEW_SUMMARY: { totalOpen: 0, mentionedMeOpen: 0, byFile: {} },
  fetchReviewThreads: vi.fn(),
  fetchReviewSummary: vi.fn(),
  createReviewThread: vi.fn(),
  createReviewReply: vi.fn(),
  updateReviewThread: vi.fn(),
  deleteReviewThread: vi.fn(),
  deleteReviewReply: vi.fn(),
}));

const ANCHOR = {
  structuralPath: '/topic[1]/body[1]/p[1]',
  textQuote: 'Hello world',
};

function memoryThread(overrides: Partial<ReviewThreadView> = {}): ReviewThreadView {
  return {
    id: 'thread-1',
    manualId: 'memory',
    branch: 'main',
    filePath: 'topics/intro.dita',
    status: 'open',
    anchor: ANCHOR,
    body: 'Please clarify this paragraph.',
    suggestedText: null,
    mentionedUserIds: [],
    mentionedMe: false,
    author: null,
    resolvedByPerson: null,
    resolvedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    replies: [],
    ...overrides,
  };
}

describe('Phase 24 review store', () => {
  beforeEach(() => {
    storage.clear();
    vi.mocked(fetchReviewThreads).mockReset();
    vi.mocked(fetchReviewSummary).mockReset();
    vi.mocked(createReviewThread).mockReset();
    resetReviewStore();
    useReviewStore.setState({
      displayMode: 'all',
      filter: 'all',
      activeItemId: null,
      pendingComposer: null,
      recentlyAppliedThreadId: null,
      structuralNotice: null,
      error: null,
    });
    useEditorStore.setState({ workspaceMode: 'memory' });
  });

  it('starts with track changes off, the full revision view and an empty summary', () => {
    const state = useReviewStore.getState();
    expect(state.trackChangesEnabled).toBe(false);
    expect(state.displayMode).toBe('all');
    expect(state.filter).toBe('all');
    expect(state.activeItemId).toBeNull();
    expect(state.summary).toEqual({ totalOpen: 0, mentionedMeOpen: 0, byFile: {} });
  });

  it('persists the track-changes toggle and drops the revision view when it is switched off', () => {
    useReviewStore.getState().toggleTrackChanges();
    expect(useReviewStore.getState().trackChangesEnabled).toBe(true);
    expect(storage.get(TRACK_CHANGES_STORAGE_KEY)).toBe('true');

    useReviewStore.getState().setDisplayMode('final');
    expect(useReviewStore.getState().displayMode).toBe('final');

    useReviewStore.getState().toggleTrackChanges();
    expect(useReviewStore.getState().trackChangesEnabled).toBe(false);
    expect(storage.get(TRACK_CHANGES_STORAGE_KEY)).toBe('false');
    // Editing without revision marks only makes sense in the `all` view.
    expect(useReviewStore.getState().displayMode).toBe('all');
  });

  it('hands a selection over to the composer and clears it on close', () => {
    useReviewStore.getState().openComposer({
      filePath: 'topics/intro.dita',
      anchor: ANCHOR,
      selectedText: 'Hello world',
      pmFrom: 12,
      pmTo: 23,
    });
    expect(useReviewStore.getState().pendingComposer?.selectedText).toBe('Hello world');

    useReviewStore.getState().closeComposer();
    expect(useReviewStore.getState().pendingComposer).toBeNull();
  });

  it('creates, replies to and resolves threads entirely in memory for the offline demo', async () => {
    const thread = await useReviewStore.getState().createThread({
      filePath: 'topics/intro.dita',
      anchor: ANCHOR,
      body: 'Please clarify this paragraph.',
      mentionedUserIds: ['u-writer-li'],
    });
    expect(thread).not.toBeNull();
    expect(fetchReviewThreads).not.toHaveBeenCalled();
    expect(useReviewStore.getState().threadsByFile['topics/intro.dita']).toHaveLength(1);
    expect(useReviewStore.getState().summary.totalOpen).toBe(1);
    expect(useReviewStore.getState().summary.byFile['topics/intro.dita']).toEqual({
      open: 1,
      mentionedMe: 1,
    });

    const reply = await useReviewStore.getState().addReply(thread!.id, { body: 'Agreed.' });
    expect(reply).not.toBeNull();
    expect(useReviewStore.getState().threadsByFile['topics/intro.dita']?.[0]?.replies).toHaveLength(
      1,
    );

    await useReviewStore.getState().setThreadStatus(thread!.id, 'resolved');
    expect(useReviewStore.getState().summary.totalOpen).toBe(0);
    expect(useReviewStore.getState().summary.byFile).toEqual({});

    await useReviewStore.getState().setThreadStatus(thread!.id, 'open');
    expect(useReviewStore.getState().summary.totalOpen).toBe(1);

    await useReviewStore.getState().removeThread(thread!.id);
    expect(useReviewStore.getState().threadsByFile['topics/intro.dita']).toEqual([]);
    expect(useReviewStore.getState().summary.totalOpen).toBe(0);
  });

  it('loads threads and the summary from the API in api mode', async () => {
    useEditorStore.setState({ workspaceMode: 'api' });
    vi.mocked(fetchReviewThreads).mockResolvedValue([memoryThread({ mentionedMe: true })]);
    vi.mocked(fetchReviewSummary).mockResolvedValue({
      totalOpen: 3,
      mentionedMeOpen: 1,
      byFile: { 'topics/intro.dita': { open: 3, mentionedMe: 1 } },
    });

    const threads = await useReviewStore.getState().loadThreads('topics/intro.dita');
    expect(fetchReviewThreads).toHaveBeenCalledWith({
      filePath: 'topics/intro.dita',
      status: 'all',
    });
    expect(threads).toHaveLength(1);
    expect(useReviewStore.getState().loadingFiles['topics/intro.dita']).toBe(false);

    await useReviewStore.getState().loadSummary();
    expect(useReviewStore.getState().summary.totalOpen).toBe(3);
  });

  it('surfaces API failures without dropping cached threads', async () => {
    useEditorStore.setState({ workspaceMode: 'api' });
    useReviewStore.setState({ threadsByFile: { 'topics/intro.dita': [memoryThread()] } });
    vi.mocked(fetchReviewThreads).mockRejectedValue(new Error('review offline'));

    const threads = await useReviewStore.getState().loadThreads('topics/intro.dita', {
      force: true,
    });
    expect(threads).toHaveLength(1);
    expect(useReviewStore.getState().error).toBe('review offline');
  });

  it('resetScope drops every cached thread so a new identity cannot inherit stale mentions', () => {
    useEditorStore.setState({ workspaceMode: 'api' });
    useReviewStore.setState({
      threadsByFile: { 'topics/intro.dita': [memoryThread({ mentionedMe: false })] },
      loadingFiles: { 'topics/intro.dita': true },
      pendingComposer: {
        filePath: 'topics/intro.dita',
        anchor: { structuralPath: 'topic[1]/body[1]/p[1]', textQuote: 'Hello' },
        selectedText: 'Hello',
      },
      activeItemId: 'thread-1',
      recentlyAppliedThreadId: 'thread-1',
      error: 'review offline',
    });

    useReviewStore.getState().resetScope();

    const state = useReviewStore.getState();
    expect(state.threadsByFile).toEqual({});
    expect(state.summary.totalOpen).toBe(0);
    expect(state.loadingFiles).toEqual({});
    expect(state.pendingComposer).toBeNull();
    expect(state.activeItemId).toBeNull();
    expect(state.recentlyAppliedThreadId).toBeNull();
    expect(state.error).toBeNull();
  });

  it('formats Oxygen revision timestamps for the review cards', () => {
    expect(formatReviewTimestamp('20260415T093000+0800')).toBe('2026-04-15 09:30');
    expect(formatReviewTimestamp('2026-04-15T09:30:00.000Z')).toBe('2026-04-15 09:30');
    expect(formatReviewTimestamp('not-a-date')).toBe('not-a-date');
  });
});
