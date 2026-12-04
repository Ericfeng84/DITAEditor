/**
 * Phase 24 Stage 3 — review workbench store.
 *
 * Owns everything the Review tab, the track-changes toggle and the editing canvas need:
 * SME threads per file (SQLite-backed in `api` mode, purely in-memory in `memory` mode),
 * the review summary used by tree badges, the track-changes preference, the three-state
 * revision view and the pending composer request that opens the sidebar from a selection.
 *
 * Nothing here touches the shared Git worktree: threads are additive review metadata, and the
 * track-changes preference is a local editor setting (`localStorage`), never document state.
 */
import { create } from 'zustand';
import type { ReviewAnchor, TrackChangesDisplayMode } from '@dita/core';
import {
  createReviewReply,
  createReviewThread,
  deleteReviewReply,
  deleteReviewThread,
  EMPTY_REVIEW_SUMMARY,
  fetchReviewSummary,
  fetchReviewThreads,
  updateReviewThread,
  type ReviewReplyView,
  type ReviewSummary,
  type ReviewThreadStatus,
  type ReviewThreadView,
} from '../services/review-api.js';
import { useEditorStore } from './editor-store/index.js';

export const TRACK_CHANGES_STORAGE_KEY = 'ditaeditor.trackChangesEnabled';

export type ReviewFilter = 'all' | 'changes' | 'comments' | 'mentions' | 'resolved';

export interface ReviewComposerRequest {
  filePath: string;
  anchor: ReviewAnchor;
  /** Plain text the SME selected (the composer shows it as the quote). */
  selectedText: string;
  pmFrom?: number;
  pmTo?: number;
  /** `true` when the request came from a read-only canvas selection. */
  readOnly?: boolean;
}

export interface ReviewStoreState {
  threadsByFile: Record<string, ReviewThreadView[]>;
  summary: ReviewSummary;
  trackChangesEnabled: boolean;
  displayMode: TrackChangesDisplayMode;
  activeItemId: string | null;
  filter: ReviewFilter;
  pendingComposer: ReviewComposerRequest | null;
  /**
   * Set right after a suggestion / AI rewrite landed so the card can offer a one-click
   * "mark as resolved" banner. Threads are never closed silently.
   */
  recentlyAppliedThreadId: string | null;
  /** Non-blocking notice used when a structural edit bypasses revision marks. */
  structuralNotice: string | null;
  loadingFiles: Record<string, boolean>;
  error: string | null;

  setFilter: (filter: ReviewFilter) => void;
  setActiveItemId: (id: string | null) => void;
  setTrackChangesEnabled: (enabled: boolean) => void;
  toggleTrackChanges: () => void;
  setDisplayMode: (mode: TrackChangesDisplayMode) => void;
  openComposer: (request: ReviewComposerRequest) => void;
  closeComposer: () => void;
  setRecentlyAppliedThreadId: (id: string | null) => void;
  showStructuralNotice: (message: string | null) => void;
  setError: (error: string | null) => void;

  loadThreads: (filePath: string, options?: { force?: boolean }) => Promise<ReviewThreadView[]>;
  loadSummary: () => Promise<void>;
  createThread: (input: {
    filePath: string;
    anchor: ReviewAnchor;
    body: string;
    suggestedText?: string | null;
    mentionedUserIds?: string[];
  }) => Promise<ReviewThreadView | null>;
  addReply: (
    threadId: string,
    input: { body: string; suggestedText?: string | null; mentionedUserIds?: string[] },
  ) => Promise<ReviewReplyView | null>;
  setThreadStatus: (threadId: string, status: ReviewThreadStatus) => Promise<void>;
  removeThread: (threadId: string) => Promise<void>;
  removeReply: (threadId: string, replyId: string) => Promise<void>;
  /** Recompute the summary from cached threads (and refresh it from the API in `api` mode). */
  loadSummaryFromCache: () => void;
  /**
   * Drop every piece of scope-dependent review state when the identity, manual or branch
   * changes. Cached threads carry server-computed `mentionedMe` for the *previous* viewer, so
   * keeping them would make the `@我` filter and its badge lie until a manual reload.
   */
  resetScope: () => void;
  /** Test/teardown helper: drop every cached thread (keeps preferences). */
  resetThreads: () => void;
}

function readStoredTrackChanges(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(TRACK_CHANGES_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistTrackChanges(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(TRACK_CHANGES_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Private mode / quota: the preference simply stays for this session.
  }
}

/** `memory` mode keeps every SME thread in the browser so the static demo works offline. */
export function isMemoryWorkspace(): boolean {
  if (import.meta.env.VITE_STATIC_DEMO === 'true') return true;
  try {
    return useEditorStore.getState().workspaceMode === 'memory';
  } catch {
    return false;
  }
}

let memorySequence = 0;
function memoryId(prefix: string): string {
  memorySequence += 1;
  return `${prefix}-mem-${Date.now().toString(36)}-${memorySequence}`;
}

function isoNow(): string {
  return new Date().toISOString();
}

function summarize(threadsByFile: Record<string, ReviewThreadView[]>): ReviewSummary {
  const byFile: ReviewSummary['byFile'] = {};
  let totalOpen = 0;
  let mentionedMeOpen = 0;
  for (const [filePath, threads] of Object.entries(threadsByFile)) {
    let open = 0;
    let mentionedMe = 0;
    for (const thread of threads) {
      if (thread.status !== 'open') continue;
      open += 1;
      if (thread.mentionedMe) mentionedMe += 1;
    }
    if (open > 0) byFile[filePath] = { open, mentionedMe };
    totalOpen += open;
    mentionedMeOpen += mentionedMe;
  }
  return { totalOpen, mentionedMeOpen, byFile };
}

function withThread(
  threadsByFile: Record<string, ReviewThreadView[]>,
  thread: ReviewThreadView,
): Record<string, ReviewThreadView[]> {
  const existing = threadsByFile[thread.filePath] ?? [];
  const next = existing.some((item) => item.id === thread.id)
    ? existing.map((item) => (item.id === thread.id ? thread : item))
    : [thread, ...existing];
  return { ...threadsByFile, [thread.filePath]: next };
}

function findThread(
  threadsByFile: Record<string, ReviewThreadView[]>,
  threadId: string,
): ReviewThreadView | null {
  for (const threads of Object.values(threadsByFile)) {
    const hit = threads.find((thread) => thread.id === threadId);
    if (hit) return hit;
  }
  return null;
}

function replaceThread(
  threadsByFile: Record<string, ReviewThreadView[]>,
  thread: ReviewThreadView,
): Record<string, ReviewThreadView[]> {
  return withThread(threadsByFile, thread);
}

export const useReviewStore = create<ReviewStoreState>((set, get) => ({
  threadsByFile: {},
  summary: EMPTY_REVIEW_SUMMARY,
  trackChangesEnabled: readStoredTrackChanges(),
  displayMode: 'all',
  activeItemId: null,
  filter: 'all',
  pendingComposer: null,
  recentlyAppliedThreadId: null,
  structuralNotice: null,
  loadingFiles: {},
  error: null,

  setFilter: (filter) => set({ filter }),
  setActiveItemId: (activeItemId) => set({ activeItemId }),
  setDisplayMode: (displayMode) => set({ displayMode }),
  setTrackChangesEnabled: (enabled) => {
    persistTrackChanges(enabled);
    // Leaving track changes also leaves a read-only preview: editing without revision marks is
    // only meaningful in the `all` view.
    set(enabled ? { trackChangesEnabled: true } : { trackChangesEnabled: false, displayMode: 'all' });
  },
  toggleTrackChanges: () => get().setTrackChangesEnabled(!get().trackChangesEnabled),
  openComposer: (request) => set({ pendingComposer: request }),
  closeComposer: () => set({ pendingComposer: null }),
  setRecentlyAppliedThreadId: (id) => set({ recentlyAppliedThreadId: id }),
  showStructuralNotice: (message) => set({ structuralNotice: message }),
  setError: (error) => set({ error }),

  loadThreads: async (filePath, options = {}) => {
    if (isMemoryWorkspace()) return get().threadsByFile[filePath] ?? [];
    if (!options.force && get().threadsByFile[filePath]) {
      return get().threadsByFile[filePath] ?? [];
    }
    set((state) => ({ loadingFiles: { ...state.loadingFiles, [filePath]: true }, error: null }));
    try {
      const threads = await fetchReviewThreads({ filePath, status: 'all' });
      set((state) => ({
        threadsByFile: { ...state.threadsByFile, [filePath]: threads },
        loadingFiles: { ...state.loadingFiles, [filePath]: false },
      }));
      return threads;
    } catch (error) {
      set((state) => ({
        loadingFiles: { ...state.loadingFiles, [filePath]: false },
        error: error instanceof Error ? error.message : String(error),
      }));
      return get().threadsByFile[filePath] ?? [];
    }
  },

  loadSummary: async () => {
    if (isMemoryWorkspace()) {
      set((state) => ({ summary: summarize(state.threadsByFile) }));
      return;
    }
    try {
      const summary = await fetchReviewSummary();
      set({ summary });
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) });
    }
  },

  createThread: async (input) => {
    try {
      let thread: ReviewThreadView;
      if (isMemoryWorkspace()) {
        const now = isoNow();
        thread = {
          id: memoryId('thread'),
          manualId: 'memory',
          branch: 'main',
          filePath: input.filePath,
          status: 'open',
          anchor: input.anchor,
          body: input.body,
          suggestedText: input.suggestedText ?? null,
          mentionedUserIds: input.mentionedUserIds ?? [],
          mentionedMe: (input.mentionedUserIds ?? []).length > 0,
          author: null,
          resolvedByPerson: null,
          resolvedAt: null,
          createdAt: now,
          updatedAt: now,
          replies: [],
        };
      } else {
        thread = await createReviewThread({
          filePath: input.filePath,
          anchor: input.anchor,
          body: input.body,
          suggestedText: input.suggestedText ?? null,
          mentionedUserIds: input.mentionedUserIds,
        });
      }
      set((state) => ({
        threadsByFile: withThread(state.threadsByFile, thread),
        recentlyAppliedThreadId: null,
      }));
      get().loadSummaryFromCache();
      return thread;
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  },

  addReply: async (threadId, input) => {
    const current = findThread(get().threadsByFile, threadId);
    if (!current) return null;
    try {
      let reply: ReviewReplyView;
      let thread: ReviewThreadView;
      if (isMemoryWorkspace()) {
        const now = isoNow();
        reply = {
          id: memoryId('reply'),
          threadId,
          body: input.body,
          suggestedText: input.suggestedText ?? null,
          mentionedUserIds: input.mentionedUserIds ?? [],
          author: null,
          createdAt: now,
          updatedAt: now,
        };
        thread = {
          ...current,
          replies: [...current.replies, reply],
          updatedAt: now,
          status: 'open',
          resolvedAt: null,
          resolvedByPerson: null,
        };
      } else {
        reply = await createReviewReply(threadId, {
          body: input.body,
          suggestedText: input.suggestedText ?? null,
          mentionedUserIds: input.mentionedUserIds,
        });
        thread = await updateReviewThread(threadId, { status: 'open' });
      }
      set((state) => ({ threadsByFile: replaceThread(state.threadsByFile, thread) }));
      get().loadSummaryFromCache();
      return reply;
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  },

  setThreadStatus: async (threadId, status) => {
    const current = findThread(get().threadsByFile, threadId);
    if (!current) return;
    try {
      let thread: ReviewThreadView;
      if (isMemoryWorkspace()) {
        thread = { ...current, status, updatedAt: isoNow() };
      } else {
        thread = await updateReviewThread(threadId, { status });
      }
      set((state) => ({
        threadsByFile: replaceThread(state.threadsByFile, thread),
        recentlyAppliedThreadId:
          state.recentlyAppliedThreadId === threadId ? null : state.recentlyAppliedThreadId,
      }));
      get().loadSummaryFromCache();
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) });
    }
  },

  removeThread: async (threadId) => {
    const current = findThread(get().threadsByFile, threadId);
    if (!current) return;
    try {
      if (!isMemoryWorkspace()) await deleteReviewThread(threadId);
      set((state) => {
        const remaining = (state.threadsByFile[current.filePath] ?? []).filter(
          (thread) => thread.id !== threadId,
        );
        return {
          threadsByFile: { ...state.threadsByFile, [current.filePath]: remaining },
          activeItemId: state.activeItemId === threadId ? null : state.activeItemId,
          recentlyAppliedThreadId:
            state.recentlyAppliedThreadId === threadId ? null : state.recentlyAppliedThreadId,
        };
      });
      get().loadSummaryFromCache();
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) });
    }
  },

  removeReply: async (threadId, replyId) => {
    const current = findThread(get().threadsByFile, threadId);
    if (!current) return;
    try {
      if (!isMemoryWorkspace()) await deleteReviewReply(replyId);
      const thread: ReviewThreadView = {
        ...current,
        replies: current.replies.filter((reply) => reply.id !== replyId),
      };
      set((state) => ({ threadsByFile: replaceThread(state.threadsByFile, thread) }));
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) });
    }
  },

  resetThreads: () => set({ threadsByFile: {}, summary: EMPTY_REVIEW_SUMMARY, activeItemId: null }),

  resetScope: () =>
    set({
      threadsByFile: {},
      summary: EMPTY_REVIEW_SUMMARY,
      loadingFiles: {},
      pendingComposer: null,
      activeItemId: null,
      recentlyAppliedThreadId: null,
      error: null,
    }),

  /**
   * `api` mode keeps a server-wide summary (all files). Recompute from cache immediately so the
   * tab badge reacts without a round-trip, then refresh the authoritative numbers in the
   * background. `memory` mode has no server, so the cache *is* the truth.
   */
  loadSummaryFromCache: () => {
    set((state) => ({ summary: summarize(state.threadsByFile) }));
    if (!isMemoryWorkspace()) {
      void get().loadSummary();
    }
  },
}));

/**
 * Human label for an Oxygen revision timestamp (`YYYYMMDDTHHmmssZ`). Unparseable values are shown
 * verbatim so a hand-written `<?oxy_insert_start?>` never renders as "Invalid Date".
 */
export function formatReviewTimestamp(raw: string): string {
  const trimmed = raw.trim();
  // Oxygen writes `YYYYMMDDTHHMMSS±ZZZZ`, while thread rows carry ISO-8601. Both render as
  // `YYYY-MM-DD HH:mm` so a card reads the same whatever produced the revision.
  const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(trimmed);
  if (compact) {
    const [, year, month, day, hour, minute] = compact;
    return `${year}-${month}-${day} ${hour}:${minute}`;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(trimmed);
  if (iso) {
    const [, year, month, day, hour, minute] = iso;
    return `${year}-${month}-${day} ${hour}:${minute}`;
  }
  return trimmed;
}

/** Reset helper shared by tests and the "switch manual" flow. */
export function resetReviewStore(): void {
  useReviewStore.setState({
    threadsByFile: {},
    summary: EMPTY_REVIEW_SUMMARY,
    displayMode: 'all',
    activeItemId: null,
    filter: 'all',
    pendingComposer: null,
    recentlyAppliedThreadId: null,
    structuralNotice: null,
    loadingFiles: {},
    error: null,
  });
}
