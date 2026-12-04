import { create } from 'zustand';
import {
  fetchAiConfig,
  fetchAiUsage,
  saveAiConfig,
  streamAiRequest,
  testAiConfig,
} from './ai-api';
import type {
  AiConfigPatch,
  AiConfigTestInput,
  AiConfigTestResult,
  AiDiagnosticContext,
  AiDoneEvent,
  AiMetaEvent,
  AiProposal,
  AiProposalVerification,
  AiPublicConfig,
  AiRetryEvent,
  AiSettingsTab,
  AiStreamRequest,
  AiSubAction,
  AiTargetSpec,
  AiTaskType,
  AiUsageSummary,
  AiReviewThreadContext,
} from './ai-types';

export type AiPhase = 'idle' | 'streaming' | 'proposal' | 'error';
export type AiPanelTab = 'chat' | 'settings' | 'usage';

/**
 * The request that produced one turn, kept on the assistant message so "regenerate" (reload) can
 * replay it verbatim — a later proposal must never be re-derived from a stale buffer.
 */
export interface AiTurnRequestSnapshot {
  /** File whose thread owns the turn; `null` when the panel never registered a file. */
  filePath: string | null;
  request: AiStreamRequest;
}

/**
 * One turn of the conversation. `content` stays the single text source (every legacy caller reads
 * it), while the optional fields carry the per-turn metadata Phase 25 renders inline: a turn keeps
 * its own proposal card, retry notice, error box and token/duration footer instead of one global
 * slot the next question would overwrite.
 */
export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  proposal?: AiProposal | null;
  retry?: AiRetryEvent | null;
  error?: string | null;
  done?: AiDoneEvent | null;
  meta?: AiMetaEvent | null;
  applied?: boolean;
  applyOutcome?: AiApplyOutcome;
  requestSnapshot?: AiTurnRequestSnapshot;
}

/** Everything that belongs to one `filePath`'s in-memory conversation. */
export interface AiFileThreadState {
  phase: AiPhase;
  messages: AiChatMessage[];
  draft: string;
  deltaText: string;
  proposal: AiProposal | null;
  verification: AiProposalVerification | null;
  applied: boolean;
  applyOutcome: AiApplyOutcome;
  error: string | null;
  meta: AiMetaEvent | null;
  retry: AiRetryEvent | null;
  done: AiDoneEvent | null;
}

/** A pending launch request prepared by an editor entry point (toolbar, diagnostic, XML error). */
export interface AiPanelIntent {
  taskType: AiTaskType;
  target: AiTargetSpec;
  instruction?: string;
  subAction?: AiSubAction;
  diagnostics?: AiDiagnosticContext[];
  /** Send immediately instead of only prefilling the composer. */
  autoSend?: boolean;
  projectPath?: string;
  /** Phase 24: launched from a review-thread card ("AI Rewrite with Comment"). */
  reviewThread?: AiReviewThreadContext;
}

/**
 * Result of applying a proposal to the editor buffer.
 *
 * `saved-draft` means the buffer write and the Draft Overlay save both landed; `applied-unsaved`
 * keeps the in-memory edit (never silently reverts the AI fix) while reporting why the draft
 * could not be persisted, so the panel can offer a retry.
 */
export type AiApplyOutcome =
  | null
  | {
      status: 'applying' | 'saved-draft' | 'applied-unsaved';
      checkedOutAutomatically: boolean;
      filePath: string;
      saveError?: string;
    };

export interface AiPanelState extends AiFileThreadState {
  panelOpen: boolean;
  tab: AiPanelTab;
  /** Draft/preview proposal opened from a *historical* turn in the diff dialog. */
  previewProposal: AiProposal | null;
  /** File whose conversation the panel currently shows; `null` until the panel mounts. */
  activeFilePath: string | null;
  /** Frozen conversations of every other visited file, so switching tabs never loses a thread. */
  threadsByFile: Record<string, AiFileThreadState>;
  config: AiPublicConfig | null;
  configLoading: boolean;
  configError: string | null;
  usage: AiUsageSummary | null;
  usageLoading: boolean;
  usageError: string | null;
  /** Global AI settings dialog (mounted once by `AiSettingsHost`). */
  settingsOpen: boolean;
  settingsTab: AiSettingsTab;
  /** Intent handed over by an editor entry point and not yet consumed by the panel. */
  pendingIntent: AiPanelIntent | null;

  openPanel: (intent?: AiPanelIntent) => void;
  closePanel: () => void;
  setTab: (tab: AiPanelTab) => void;
  setDraft: (draft: string) => void;
  setIntent: (intent: AiPanelIntent | null) => void;
  send: (request: AiStreamRequest) => Promise<void>;
  cancel: () => void;
  dismissProposal: (targetProposal?: AiProposal) => void;
  markApplied: () => void;
  setApplyOutcome: (outcome: AiApplyOutcome) => void;
  applyProposal: () => void;
  loadConfig: () => Promise<void>;
  saveConfig: (patch: AiConfigPatch) => Promise<boolean>;
  testConfig: (input: AiConfigTestInput) => Promise<AiConfigTestResult>;
  loadUsage: (days?: number, limit?: number) => Promise<void>;
  /** Every header may open the same settings dialog; the dialog itself loads the config. */
  openSettings: (tab?: AiSettingsTab) => void;
  closeSettings: () => void;
  reset: () => void;
  /** Point the panel at `filePath`, parking the previous file's conversation first. */
  switchFileThread: (filePath: string) => void;
  /** Drop the current file's conversation (messages, proposal, draft, errors). */
  clearThread: () => void;
  /** Drop `messageId` and everything after it, so an edit/reload replays from a clean tail. */
  truncateBeforeMessage: (messageId: string) => void;
  /** Open a historical turn's proposal in the diff dialog without making it the live proposal. */
  setPreviewProposal: (proposal: AiProposal | null) => void;
}

let streamController: AbortController | null = null;

function createId(): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (typeof randomUuid === 'function') return randomUuid.call(globalThis.crypto);
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** Every field that belongs to one file's conversation, with nothing in flight. */
const EMPTY_THREAD: AiFileThreadState = {
  phase: 'idle',
  messages: [],
  draft: '',
  deltaText: '',
  proposal: null,
  verification: null,
  applied: false,
  applyOutcome: null,
  error: null,
  meta: null,
  retry: null,
  done: null,
};

function createThread(): AiFileThreadState {
  return { ...EMPTY_THREAD, messages: [] };
}

/**
 * A pending intent may prefill the composer for one specific file (e.g. an editor entry point that
 * already wrote the draft). Only that intent's own target file may inherit the current draft when a
 * thread is created for it; anything else starts empty.
 */
function inheritsDraft(intent: AiPanelIntent | null, filePath: string): boolean {
  if (intent?.instruction === undefined) return false;
  return !intent.projectPath || intent.projectPath === filePath;
}

const INITIAL_STATE = {
  ...EMPTY_THREAD,
  panelOpen: false,
  tab: 'chat' as AiPanelTab,
  activeFilePath: null as string | null,
  threadsByFile: {} as Record<string, AiFileThreadState>,
  previewProposal: null as AiProposal | null,
  pendingIntent: null,
  config: null,
  configLoading: false,
  configError: null,
  usage: null,
  usageLoading: false,
  usageError: null,
  settingsOpen: false,
  settingsTab: 'llm' as AiSettingsTab,
};

/** File whose stream is in flight, so `cancel()` reaches it even after a thread switch. */
let streamingFilePath: string | null = null;

export const useAiStore = create<AiPanelState>((set, get) => {
  const pickThread = (state: AiPanelState): AiFileThreadState => ({
    phase: state.phase,
    messages: state.messages,
    draft: state.draft,
    deltaText: state.deltaText,
    proposal: state.proposal,
    verification: state.verification,
    applied: state.applied,
    applyOutcome: state.applyOutcome,
    error: state.error,
    meta: state.meta,
    retry: state.retry,
    done: state.done,
  });

  /**
   * Apply a thread-level change to the thread that owns it.
   *
   * While the user still views the file the change lands on the visible state; after a mid-stream
   * file switch it lands on the originating file's parked thread, so a slow answer never overwrites
   * the conversation currently on screen. With no registered file (`activeFilePath === null`) it
   * stays fully global, which keeps every pre-Phase-25 caller and test working untouched.
   */
  const applyTurn = (
    filePath: string | null,
    mutate: (thread: AiFileThreadState) => AiFileThreadState,
  ) => {
    set((state) => {
      if (!filePath || state.activeFilePath === null || state.activeFilePath === filePath) {
        return mutate(pickThread(state));
      }
      const parked = state.threadsByFile[filePath] ?? createThread();
      return { threadsByFile: { ...state.threadsByFile, [filePath]: mutate(parked) } };
    });
  };

  const patchedMessages = (
    thread: AiFileThreadState,
    messageId: string,
    patch: Partial<AiChatMessage>,
  ): AiChatMessage[] =>
    thread.messages.map((message) =>
      message.id === messageId ? { ...message, ...patch } : message,
    );

  const markApplied = () => {
    applyTurn(get().activeFilePath, (thread) =>
      thread.proposal
        ? {
            ...thread,
            applied: true,
            phase: 'proposal' as AiPhase,
            messages: thread.messages.map((message) =>
              message.proposal === thread.proposal ? { ...message, applied: true } : message,
            ),
          }
        : { ...thread, applied: false },
    );
  };

  return {
    ...INITIAL_STATE,

    openPanel(intent) {
      set((state) => ({
        panelOpen: true,
        ...(intent
          ? {
              pendingIntent: intent,
              draft: intent.instruction ?? state.draft,
              error: null,
            }
          : {}),
      }));
    },

    closePanel() {
      set({ panelOpen: false });
    },

    setTab(tab) {
      set({ tab });
    },

    setDraft(draft) {
      set({ draft });
    },

    setIntent(intent) {
      set((state) => ({
        pendingIntent: intent,
        ...(intent?.instruction !== undefined ? { draft: intent.instruction } : {}),
      }));
    },

    async send(request) {
      if (get().phase === 'streaming') return;
      streamController?.abort();
      const controller = new AbortController();
      streamController = controller;

      const turnFilePath = get().activeFilePath;
      streamingFilePath = turnFilePath;
      const assistantId = createId();
      const userMessage: AiChatMessage = {
        id: createId(),
        role: 'user',
        content: request.instruction,
      };
      const assistantMessage: AiChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        requestSnapshot: { filePath: turnFilePath, request },
      };

      applyTurn(turnFilePath, (thread) => ({
        ...thread,
        phase: 'streaming',
        messages: [...thread.messages, userMessage, assistantMessage],
        draft: '',
        deltaText: '',
        proposal: null,
        verification: null,
        applied: false,
        applyOutcome: null,
        error: null,
        meta: null,
        retry: null,
        done: null,
      }));
      set({ panelOpen: true });

      const appendDelta = (text: string) => {
        applyTurn(turnFilePath, (thread) => {
          const last = thread.messages[thread.messages.length - 1];
          const messages =
            last?.id === assistantId
              ? [
                  ...thread.messages.slice(0, -1),
                  { ...last, content: last.content + text },
                ]
              : thread.messages;
          return { ...thread, deltaText: thread.deltaText + text, messages };
        });
      };

      try {
        await streamAiRequest(
          request,
          {
            onMeta: (meta) =>
              applyTurn(turnFilePath, (thread) => ({
                ...thread,
                meta,
                messages: patchedMessages(thread, assistantId, { meta }),
              })),
            onDelta: appendDelta,
            onRetry: (retry) =>
              applyTurn(turnFilePath, (thread) => ({
                ...thread,
                retry,
                messages: patchedMessages(thread, assistantId, { retry }),
              })),
            onProposal: (proposal) =>
              applyTurn(turnFilePath, (thread) => {
                const last = thread.messages[thread.messages.length - 1];
                const messages =
                  last?.id === assistantId
                    ? [
                        ...thread.messages.slice(0, -1),
                        {
                          ...last,
                          proposal,
                          verification: proposal.verification,
                          ...(last.content.trim() ? {} : { content: proposal.explanation }),
                        },
                      ]
                    : thread.messages;
                return {
                  ...thread,
                  proposal,
                  verification: proposal.verification,
                  phase: 'proposal' as AiPhase,
                  applied: false,
                  error: null,
                  messages,
                };
              }),
            onError: (event) =>
              applyTurn(turnFilePath, (thread) => ({
                ...thread,
                error: event.message,
                phase: 'error' as AiPhase,
                done: null,
                messages: patchedMessages(thread, assistantId, {
                  error: event.message,
                  done: null,
                }),
              })),
            onDone: (done) =>
              applyTurn(turnFilePath, (thread) => ({
                ...thread,
                done,
                messages: patchedMessages(thread, assistantId, { done }),
                phase:
                  thread.phase === 'streaming'
                    ? done.status === 'failed'
                      ? ('error' as AiPhase)
                      : ('idle' as AiPhase)
                    : thread.phase,
              })),
          },
          controller.signal,
        );
      } catch (error) {
        if (isAbortError(error) || controller.signal.aborted) {
          applyTurn(turnFilePath, (thread) => ({ ...thread, phase: 'idle' as AiPhase }));
        } else {
          const message = errorMessage(error);
          applyTurn(turnFilePath, (thread) => ({
            ...thread,
            error: message,
            phase: 'error' as AiPhase,
            messages: patchedMessages(thread, assistantId, { error: message }),
          }));
        }
      } finally {
        if (streamController === controller) streamController = null;
        if (streamingFilePath === turnFilePath) streamingFilePath = null;
      }
    },

    cancel() {
      const owner = streamingFilePath ?? get().activeFilePath;
      streamController?.abort();
      streamController = null;
      streamingFilePath = null;
      applyTurn(owner, (thread) => ({ ...thread, phase: 'idle' as AiPhase, error: null }));
    },

    dismissProposal(targetProposal) {
      applyTurn(get().activeFilePath, (thread) => {
        // Dismissing a historical turn must not clear the live proposal (or vice versa), so the
        // optional argument narrows the cleanup to exactly one card.
        const dismissed = targetProposal ?? thread.proposal;
        if (!dismissed) return thread;
        const clearsLiveProposal = dismissed === thread.proposal;
        return {
          ...thread,
          proposal: clearsLiveProposal ? null : thread.proposal,
          verification: clearsLiveProposal ? null : thread.verification,
          applied: clearsLiveProposal ? false : thread.applied,
          applyOutcome: clearsLiveProposal ? null : thread.applyOutcome,
          phase:
            clearsLiveProposal && thread.phase === 'proposal' ? ('idle' as AiPhase) : thread.phase,
          messages: thread.messages.map((message) =>
            message.proposal === dismissed
              ? { ...message, proposal: null, applied: false, applyOutcome: null }
              : message,
          ),
        };
      });
    },

    markApplied,

    setApplyOutcome(outcome) {
      applyTurn(get().activeFilePath, (thread) => ({
        ...thread,
        applyOutcome: outcome,
        messages:
          outcome && thread.proposal
            ? thread.messages.map((message) =>
                message.proposal === thread.proposal ? { ...message, applyOutcome: outcome } : message,
              )
            : thread.messages,
      }));
    },

    applyProposal: markApplied,

    switchFileThread(filePath) {
      set((state) => {
        if (state.activeFilePath === filePath) return {};
        const previous = state.activeFilePath;
        const threadsByFile = { ...state.threadsByFile };
        if (previous) threadsByFile[previous] = pickThread(state);
        const parked = threadsByFile[filePath];
        if (!parked) {
          // No file owned the store yet: adopt whatever is there (an editor entry point or a
          // caller may have prefilled the draft, a proposal or an apply outcome before the panel
          // mounted) so nothing that was already on screen disappears when the first file opens.
          if (!previous) {
            threadsByFile[filePath] = pickThread(state);
            return { activeFilePath: filePath, threadsByFile };
          }
          // Switching between two real files: start an empty conversation. Only a draft that the
          // pending intent deliberately prefilled for *this* file may come along — an unsent
          // draft typed in file A must never leak into file B.
          const inheritedDraft = inheritsDraft(state.pendingIntent, filePath) ? state.draft : '';
          const fresh = { ...createThread(), draft: inheritedDraft };
          threadsByFile[filePath] = fresh;
          return { activeFilePath: filePath, threadsByFile, ...fresh, previewProposal: null };
        }
        // A parked thread comes back with its own conversation; a diff preview opened for the
        // file we just left must not survive the switch.
        return { activeFilePath: filePath, threadsByFile, ...parked, previewProposal: null };
      });
    },

    clearThread() {
      const owner = get().activeFilePath;
      streamController?.abort();
      streamController = null;
      streamingFilePath = null;
      const empty = createThread();
      set((state) => {
        const threadsByFile = { ...state.threadsByFile };
        if (owner) threadsByFile[owner] = empty;
        return {
          threadsByFile,
          ...empty,
          messages: [],
          pendingIntent: null,
          previewProposal: null,
        };
      });
    },

    truncateBeforeMessage(messageId) {
      const owner = get().activeFilePath;
      applyTurn(owner, (thread) => {
        const index = thread.messages.findIndex((message) => message.id === messageId);
        if (index < 0) return thread;
        return {
          ...thread,
          messages: thread.messages.slice(0, index),
          phase: thread.phase === 'streaming' ? thread.phase : ('idle' as AiPhase),
        };
      });
    },

    setPreviewProposal(proposal) {
      set({ previewProposal: proposal });
    },

    async loadConfig() {
      set({ configLoading: true, configError: null });
      try {
        const config = await fetchAiConfig();
        set({ config, configLoading: false });
      } catch (error) {
        set({ configLoading: false, configError: errorMessage(error) });
      }
    },

    async saveConfig(patch) {
      set({ configLoading: true, configError: null });
      try {
        const config = await saveAiConfig(patch);
        set({ config, configLoading: false });
        return true;
      } catch (error) {
        set({ configLoading: false, configError: errorMessage(error) });
        return false;
      }
    },

    async testConfig(input) {
      return testAiConfig(input);
    },

    async loadUsage(days = 30, limit = 50) {
      set({ usageLoading: true, usageError: null });
      try {
        const usage = await fetchAiUsage(days, limit);
        set({ usage, usageLoading: false });
      } catch (error) {
        set({ usageLoading: false, usageError: errorMessage(error) });
      }
    },

    openSettings(tab = 'llm') {
      set({ settingsOpen: true, settingsTab: tab });
    },

    closeSettings() {
      set({ settingsOpen: false, settingsTab: 'llm' });
    },

    reset() {
      streamController?.abort();
      streamController = null;
      streamingFilePath = null;
      set({ ...INITIAL_STATE, messages: [], threadsByFile: {} });
    },
  };
});

/** Test helper: abort any in-flight stream and restore the initial store state. */
export function resetAiStore(): void {
  useAiStore.getState().reset();
}
