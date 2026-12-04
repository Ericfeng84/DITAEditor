import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AssistantRuntimeProvider, ThreadPrimitive } from '@assistant-ui/react';
import { AlertTriangle, ArrowDown, Sparkles, Wand2 } from 'lucide-react';
import type { AiTargetMode, AiTargetSpec } from '@dita/core';
import type { ProblemDiagnostic } from '../services/problem-diagnostics.js';
import type { AiApplyMode } from '../store/editor-store';
import {
  getCurrentLocale,
  translate,
  useI18n,
  type MessageKey,
  type MessageParams,
} from '../i18n/index.js';
import { useAiStore, type AiChatMessage, type AiPanelIntent } from '../ai/ai-store';
import { AI_TARGET_SCOPE_LABELS, resolveScopeTarget, type AiTargetScope } from '../ai/ai-target';
import { isAiProposalStale } from '../ai/ai-proposal';
import { AI_TASK_OPTIONS } from '../ai/ai-task-options';
import type {
  AiDiagnosticContext,
  AiHistoryTurn,
  AiProposal,
  AiStreamRequest,
  AiSubAction,
  AiTaskType,
} from '../ai/ai-types';
import { AiComposer } from './AiComposer';
import { AiMessage } from './AiMessage';
import { AiProposalCard } from './AiProposalCard';
import { AiScopeBar } from './AiScopeBar';
import { useDitaAssistantRuntime } from './use-dita-assistant-runtime';

export interface AiAssistantPanelProps {
  filePath: string;
  xml: string;
  target: AiTargetSpec | null;
  /** Recomputed at send time so a caret/selection moved after opening the tab is honored. */
  resolveTarget?: () => AiTargetSpec;
  projectPath?: string;
  rootMapPath?: string;
  ditavalPath?: string;
  branch?: string;
  diagnostics?: ProblemDiagnostic[];
  canApply: boolean;
  readOnly: boolean;
  /** How the proposal lands: apply outright, auto check-out first, or preview only. */
  applyMode?: AiApplyMode;
  workspaceMode?: 'api' | 'memory';
  onApplyProposal: (patchedXml: string) => void;
  onRequestApply?: (targetMode: AiTargetMode) => void;
  onPreviewDiff?: () => void;
  onOpenSettings?: () => void;
  /** Quick action once a draft is saved: commit it. */
  onOpenCheckin?: (paths: string[]) => void;
  /** Quick action for strict-validation fixes: re-run DITA-OT. */
  onRevalidateStrict?: () => void;
  /** Retry persisting an `applied-unsaved` patch. */
  onRetrySave?: () => void;
}

const TARGET_MODE_LABEL_KEYS: Record<AiTargetMode, MessageKey> = {
  element: 'ai.targetMode.element',
  'line-window': 'ai.targetMode.lineWindow',
  'full-document': 'ai.targetMode.fullDocument',
};

/**
 * Empty-state nudges: each one only *prepares* the composer (task, task text, scope) — it never
 * sends, so the author always reviews the instruction before spending a model call.
 */
const QUICK_PROMPTS: Array<{
  id: string;
  labelKey: MessageKey;
  promptKey: MessageKey;
  taskType: AiTaskType;
  scope: AiTargetScope;
}> = [
  {
    id: 'structure',
    labelKey: 'ai.quick.structure',
    promptKey: 'ai.quick.structurePrompt',
    taskType: 'ask',
    scope: 'document',
  },
  {
    id: 'shortdesc',
    labelKey: 'ai.quick.shortdesc',
    promptKey: 'ai.quick.shortdescPrompt',
    taskType: 'authoring',
    scope: 'fragment',
  },
  {
    id: 'summary',
    labelKey: 'ai.quick.summary',
    promptKey: 'ai.quick.summaryPrompt',
    taskType: 'ask',
    scope: 'document',
  },
];

function defaultInstruction(taskType: AiTaskType, subAction?: AiSubAction): string {
  const tr = (key: MessageKey, params?: MessageParams) => translate(getCurrentLocale(), key, params);
  if (subAction === 'fix_xml') return tr('ai.instruction.fixXml');
  if (subAction === 'fix_diagnostic') return tr('ai.instruction.fixDiagnostic');
  if (subAction === 'fix_strict') return tr('ai.instruction.fixStrict');
  if (taskType === 'optimize_tags') return tr('ai.instruction.optimize');
  if (taskType === 'authoring') return tr('ai.instruction.authoring');
  if (taskType === 'fix_error') return tr('ai.instruction.fixError');
  return tr('ai.instruction.ask');
}

function targetLabel(target: AiTargetSpec | null): string {
  const tr = (key: MessageKey, params?: MessageParams) => translate(getCurrentLocale(), key, params);
  if (!target) return tr('ai.target.none');
  if (target.mode === 'element') {
    return tr('ai.target.element', {
      path:
        target.elementPath && target.elementPath.length > 0
          ? target.elementPath.join('/')
          : tr('ai.target.rootElement'),
    });
  }
  if (target.mode === 'line-window') {
    const start = target.line ?? 1;
    const end = target.lineEnd ?? start;
    return end > start ? tr('ai.target.lineRange', { start, end }) : tr('ai.target.line', { start });
  }
  return tr('ai.target.fullDocument');
}

function toDiagnosticContext(
  diagnostics: ProblemDiagnostic[] | undefined,
  filePath: string,
): AiDiagnosticContext[] {
  if (!diagnostics) return [];
  return diagnostics
    .filter((item) => !item.filePath || item.filePath === filePath)
    .slice(0, 12)
    .map((item) => ({
      source: item.source,
      message: item.message,
      ...(item.line ? { line: item.line } : {}),
      ...(item.column ? { column: item.column } : {}),
    }));
}

function historyFromMessages(
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
): AiHistoryTurn[] {
  return messages
    .filter((message) => message.content.trim().length > 0)
    .slice(-6)
    .map((message) => ({ role: message.role, content: message.content }));
}

/**
 * Right-inspector AI chat, rebuilt on assistant-ui primitives (Phase 25).
 *
 * The store still owns every request: this component only resolves the scope target, hands the
 * composer's text to `runSend`, and renders each turn through `ThreadPrimitive` — so the streaming,
 * verification and apply invariants from Phase 6 are untouched while the chat surface gains a real
 * message runtime, markdown rendering and per-file threads.
 */
export function AiAssistantPanel({
  filePath,
  xml,
  target,
  resolveTarget,
  projectPath,
  rootMapPath,
  ditavalPath,
  branch,
  diagnostics,
  canApply,
  readOnly,
  applyMode = 'apply',
  workspaceMode = 'api',
  onApplyProposal,
  onRequestApply,
  onPreviewDiff,
  onOpenSettings,
  onOpenCheckin,
  onRevalidateStrict,
  onRetrySave,
}: AiAssistantPanelProps) {
  const { t } = useI18n();
  const panelPhase = useAiStore((state) => state.phase);
  const messages = useAiStore((state) => state.messages);
  const deltaText = useAiStore((state) => state.deltaText);
  const proposal = useAiStore((state) => state.proposal);
  const applied = useAiStore((state) => state.applied);
  const applyOutcome = useAiStore((state) => state.applyOutcome);
  const error = useAiStore((state) => state.error);
  const meta = useAiStore((state) => state.meta);
  const config = useAiStore((state) => state.config);
  const configError = useAiStore((state) => state.configError);
  const intent = useAiStore((state) => state.pendingIntent);
  const setDraft = useAiStore((state) => state.setDraft);
  const send = useAiStore((state) => state.send);
  const cancel = useAiStore((state) => state.cancel);
  const dismissProposal = useAiStore((state) => state.dismissProposal);
  const switchFileThread = useAiStore((state) => state.switchFileThread);
  const clearThread = useAiStore((state) => state.clearThread);
  const truncateBeforeMessage = useAiStore((state) => state.truncateBeforeMessage);
  const setPreviewProposal = useAiStore((state) => state.setPreviewProposal);
  const loadConfig = useAiStore((state) => state.loadConfig);

  const [taskType, setTaskType] = useState<AiTaskType>(intent?.taskType ?? 'ask');
  const [showHistory, setShowHistory] = useState(false);
  const autoSentIntentRef = useRef<AiPanelIntent | null>(null);
  const [lastTarget, setLastTarget] = useState<AiTargetSpec | null>(null);
  const effectiveTarget = intent?.target ?? lastTarget ?? target;
  // Authoring defaults to the whole topic so a single instruction can draft a complete DITA topic.
  const [scope, setScope] = useState<AiTargetScope>('document');
  // Entry points (bubble toolbar, diagnostics, strict validation) carry an explicit fragment.
  useEffect(() => {
    if (intent?.target) setScope('fragment');
  }, [intent]);
  const streaming = panelPhase === 'streaming';

  // Park the previous file's conversation and restore this one, so switching tabs never mixes
  // two topics' messages (and a stream still running for the old file keeps writing there).
  useEffect(() => {
    switchFileThread(filePath);
  }, [filePath, switchFileThread]);

  useEffect(() => {
    if (config === null && !configError) void loadConfig();
  }, [config, configError, loadConfig]);

  useEffect(() => {
    if (intent?.taskType) setTaskType(intent.taskType);
  }, [intent]);

  const runSend = useCallback(
    async (
      nextTaskType: AiTaskType,
      instruction: string,
      requestTarget: AiTargetSpec | null,
      subAction?: AiSubAction,
      intentDiagnostics?: AiDiagnosticContext[],
    ) => {
      const state = useAiStore.getState();
      const contextDiagnostics = intentDiagnostics ?? toDiagnosticContext(diagnostics, filePath);
      const history = historyFromMessages(state.messages);
      const effectiveProjectPath = intent?.projectPath ?? projectPath ?? filePath;
      // Phase 24: a rewrite launched from a review card carries the SME thread, so the server can
      // use the reviewer's comment and suggested wording as first-class context.
      const reviewThread = intent?.reviewThread;
      const requestContext = {
        ...(contextDiagnostics.length > 0 ? { diagnostics: contextDiagnostics } : {}),
        ...(reviewThread ? { reviewThread } : {}),
      };
      const request: AiStreamRequest = {
        projectPath: effectiveProjectPath,
        ...(xml ? { xml } : {}),
        ...(rootMapPath ? { rootMapPath } : {}),
        ...(ditavalPath ? { ditavalPath } : {}),
        ...(branch ? { branch } : {}),
        taskType: nextTaskType,
        ...(subAction ? { subAction } : {}),
        instruction: instruction.trim() || defaultInstruction(nextTaskType, subAction),
        target: requestTarget ?? { mode: 'full-document' },
        ...(Object.keys(requestContext).length > 0 ? { context: requestContext } : {}),
        ...(history.length > 0 ? { history } : {}),
      };
      await send(request);
    },
    [
      branch,
      diagnostics,
      ditavalPath,
      filePath,
      intent?.projectPath,
      intent?.reviewThread,
      projectPath,
      rootMapPath,
      send,
      xml,
    ],
  );

  useEffect(() => {
    if (!intent?.autoSend) return;
    if (streaming) return;
    if (autoSentIntentRef.current === intent) return;
    autoSentIntentRef.current = intent;
    void runSend(
      intent.taskType,
      intent.instruction ?? defaultInstruction(intent.taskType, intent.subAction),
      intent.target,
      intent.subAction,
      intent.diagnostics,
    );
  }, [intent, runSend, streaming]);

  const configured = config?.configured ?? false;
  const showConfigWarning = Boolean(configError) || (config !== null && !configured);

  const safeResolveTarget = useCallback((): AiTargetSpec | null => {
    try {
      return resolveTarget?.() ?? null;
    } catch {
      // Malformed source XML can block fragment resolution; fall back to the whole document.
      return null;
    }
  }, [resolveTarget]);

  const handleSubmit = useCallback(() => {
    const state = useAiStore.getState();
    if (state.phase === 'streaming') return;
    if (!state.draft.trim() && taskType !== 'optimize_tags') return;
    if (readOnly && taskType !== 'ask') return;
    const sendTarget =
      scope === 'document'
        ? resolveScopeTarget('document', [])
        : resolveScopeTarget('fragment', [
            intent?.target,
            safeResolveTarget(),
            lastTarget,
            target,
          ]);
    // A whole-topic send must not poison the remembered fragment target.
    if (scope === 'fragment') setLastTarget(sendTarget);
    void runSend(taskType, state.draft, sendTarget);
  }, [intent?.target, lastTarget, readOnly, runSend, safeResolveTarget, scope, target, taskType]);

  /** Replay a turn: drop it and the prompt that started it, then send the same request again. */
  const handleReload = useCallback(
    async (messageId: string) => {
      const state = useAiStore.getState();
      const index = state.messages.findIndex((message) => message.id === messageId);
      if (index < 0) return;
      const turn = state.messages[index];
      const prompt = state.messages[index - 1];
      const snapshot = turn?.requestSnapshot?.request;
      truncateBeforeMessage(prompt?.role === 'user' ? prompt.id : messageId);
      if (snapshot) {
        await send(snapshot);
        return;
      }
      if (prompt?.role === 'user') {
        await runSend(taskType, prompt.content, effectiveTarget);
      }
    },
    [effectiveTarget, runSend, send, taskType, truncateBeforeMessage],
  );

  /** Replace a user turn's wording and replay the assistant answer with the same parameters. */
  const handleEdit = useCallback(
    async (messageId: string, text: string) => {
      const state = useAiStore.getState();
      const index = state.messages.findIndex((message) => message.id === messageId);
      if (index < 0) return;
      const snapshot = state.messages[index + 1]?.requestSnapshot?.request;
      truncateBeforeMessage(messageId);
      setDraft(text);
      await runSend(
        snapshot?.taskType ?? taskType,
        text,
        snapshot?.target ?? effectiveTarget,
        snapshot?.subAction,
      );
    },
    [effectiveTarget, runSend, setDraft, taskType, truncateBeforeMessage],
  );

  const runtime = useDitaAssistantRuntime({
    messages,
    isRunning: streaming,
    onSend: (text) => {
      if (text && text !== useAiStore.getState().draft) setDraft(text);
      handleSubmit();
    },
    onCancel: async () => {
      cancel();
    },
    onReload: handleReload,
    onEdit: handleEdit,
  });

  const modelLabel = meta?.model ?? config?.model ?? null;
  // Fragment scope without a resolved element falls back to the whole document — say so instead
  // of pretending the request is scoped to the caret.
  const scopeFallback =
    scope === 'fragment' && (!effectiveTarget || effectiveTarget.mode === 'full-document');
  const scopeDetail = effectiveTarget
    ? `${t(TARGET_MODE_LABEL_KEYS[effectiveTarget.mode])} · ${targetLabel(effectiveTarget)}`
    : t('ai.scopeBanner.fallback');

  const renderProposalCard = useCallback(
    (turn: AiChatMessage, turnProposal: AiProposal) => {
      // Once a turn is applied the editor buffer becomes `patchedXml`, which would make every
      // freshly-applied card look stale — the badge only describes edits made *outside* the AI.
      const stale = !(turn.applied ?? false) && isAiProposalStale(turnProposal, xml);
      return (
        <AiProposalCard
          proposal={turnProposal}
          applied={turn.applied ?? false}
          applyOutcome={turn.applyOutcome ?? null}
          canApply={canApply}
          readOnly={readOnly}
          applyMode={applyMode}
          workspaceMode={workspaceMode}
          filePath={filePath}
          stale={stale}
          onApplyProposal={onApplyProposal}
          onRequestApply={onRequestApply}
          onPreviewDiff={() => {
            // A historical turn opens *its own* patch in the dialog; the live proposal keeps the
            // plain preview callback so the diff never silently shows an older edit.
            if (turnProposal !== useAiStore.getState().proposal) {
              setPreviewProposal(turnProposal);
            }
            onPreviewDiff?.();
          }}
          onDismiss={() => dismissProposal(turnProposal)}
          onRetrySave={onRetrySave}
          onOpenCheckin={onOpenCheckin}
          onRevalidateStrict={onRevalidateStrict}
        />
      );
    },
    [
      applyMode,
      canApply,
      dismissProposal,
      filePath,
      onApplyProposal,
      onOpenCheckin,
      onPreviewDiff,
      onRequestApply,
      onRevalidateStrict,
      onRetrySave,
      readOnly,
      setPreviewProposal,
      workspaceMode,
      xml,
    ],
  );

  const renderProposalFor = useCallback(
    (messageId: string) => {
      const turn = useAiStore.getState().messages.find((message) => message.id === messageId);
      if (!turn?.proposal) return null;
      return renderProposalCard(turn, turn.proposal);
    },
    [renderProposalCard],
  );

  const orphanProposal = proposal !== null && messages.length === 0;
  const canClearThread = messages.length > 0 || proposal !== null || deltaText.length > 0;

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-white text-xs"
      data-testid="ai-assistant-panel"
    >
      {showConfigWarning ? (
        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-2.5 py-2 text-[10.5px] text-amber-900">
          <p className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="flex-1">{configError ?? t('ai.notConfigured')}</span>
          </p>
          {onOpenSettings ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="ml-4 mt-1 rounded border border-amber-300 bg-white px-1.5 py-0.5 font-medium text-amber-900 hover:bg-amber-100"
            >
              {t('ai.openSettings')}
            </button>
          ) : null}
        </div>
      ) : null}

      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
          <AiScopeBar
            scope={scope}
            onScopeChange={setScope}
            modelLabel={modelLabel}
            onOpenSettings={onOpenSettings}
            scopeDetail={scopeDetail}
            scopeFallback={scopeFallback}
            targetTag={meta?.targetTag ?? null}
            subAction={intent?.subAction ?? null}
            contextBadges={meta?.contextBadges}
            selectedText={intent?.target?.selectedText ?? null}
            historyOpen={showHistory}
            historyCount={historyFromMessages(messages).length}
            onToggleHistory={() => setShowHistory((open) => !open)}
            onClearThread={clearThread}
            canClearThread={canClearThread}
          />

          {showHistory ? (
            <div className="shrink-0 border-b border-slate-200 bg-white px-2 py-1.5 text-[9.5px] text-slate-500">
              <p className="font-medium text-slate-600">{t('ai.history.title')}</p>
              <ul className="mt-1 space-y-0.5">
                {historyFromMessages(messages).map((item, index) => (
                  <li key={`${item.role}-${String(index)}`} className="truncate">
                    {item.role === 'user' ? t('ai.role.me') : t('ai.role.ai')}：
                    {item.content}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="relative min-h-0 flex-1">
            <ThreadPrimitive.Viewport className="h-full overflow-y-auto bg-[#f8fafc] px-2 py-2">
              {!proposal ? (
                <ThreadPrimitive.Empty>
                  <div className="px-1 py-4 text-center">
                    <Sparkles className="mx-auto h-5 w-5 text-slate-300" aria-hidden="true" />
                    <p className="mt-1.5 text-[11px] font-medium text-slate-700">
                      {t('ai.empty.title')}
                    </p>
                    <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
                      {t('ai.empty.body')}
                    </p>
                    <p className="mt-1.5 flex items-center justify-center gap-1 text-[9.5px] text-slate-400">
                      <Wand2 className="h-2.5 w-2.5" aria-hidden="true" />
                      {t('ai.empty.tip')}
                    </p>
                    <div
                      data-testid="ai-quick-prompts"
                      className="mt-2 flex flex-wrap justify-center gap-1"
                    >
                      {QUICK_PROMPTS.map((quick) => (
                        <button
                          key={quick.id}
                          type="button"
                          onClick={() => {
                            setTaskType(quick.taskType);
                            setScope(quick.scope);
                            setDraft(t(quick.promptKey));
                            // Only prepare the composer: the author reviews before spending a call.
                            // Focus now (the author expects the caret) and again on the next frame,
                            // because the controlled input re-renders with the new draft value.
                            const composer = document.querySelector<HTMLTextAreaElement>(
                              '[data-testid="ai-composer"]',
                            );
                            composer?.focus();
                            requestAnimationFrame(() => composer?.focus());
                          }}
                          className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[9.5px] text-slate-600 transition hover:border-[#bfdbfe] hover:bg-[#eff6ff] hover:text-[#1e40af]"
                        >
                          {t(quick.labelKey)}
                        </button>
                      ))}
                    </div>
                  </div>
                </ThreadPrimitive.Empty>
              ) : null}

              {orphanProposal ? (
                <div className="space-y-1.5">
                  {renderProposalCard(
                    {
                      id: 'ai-orphan-proposal',
                      role: 'assistant',
                      content: '',
                      proposal,
                      applied,
                      applyOutcome,
                    },
                    proposal,
                  )}
                </div>
              ) : null}

              <div className="space-y-1.5">
                <ThreadPrimitive.Messages>
                  {({ message }) => {
                    const turn = messages.find((item) => item.id === message.id);
                    if (!turn) return null;
                    return (
                      <AiMessage
                        message={turn}
                        streaming={streaming && message.id === messages[messages.length - 1]?.id}
                        onEdit={(messageId, text) => void handleEdit(messageId, text)}
                        onReload={(messageId) => void handleReload(messageId)}
                        renderProposal={renderProposalFor}
                      />
                    );
                  }}
                </ThreadPrimitive.Messages>
              </div>

              {error && messages.length === 0 ? (
                <p
                  role="alert"
                  className="mt-1.5 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] text-rose-800"
                >
                  {error}
                </p>
              ) : null}
            </ThreadPrimitive.Viewport>
            <ThreadPrimitive.ScrollToBottom
              data-testid="ai-scroll-to-bottom"
              title={t('ai.scrollToBottom')}
              aria-label={t('ai.scrollToBottom')}
              // `disabled:hidden` hides the button whenever the viewport already sits at the bottom
              // (or the thread is empty), so it can never cover the empty state or a card badge.
              className="absolute bottom-2 right-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-500 shadow-sm hover:bg-slate-50 disabled:hidden"
            >
              <ArrowDown className="h-3 w-3" aria-hidden="true" />
            </ThreadPrimitive.ScrollToBottom>
          </div>

          <AiComposer
            taskType={taskType}
            onTaskTypeChange={setTaskType}
            scope={scope}
            fileName={filePath.split(/[\\/]/).pop() ?? filePath}
            readOnly={readOnly}
            streaming={streaming}
            charCount={deltaText.length}
            onSend={handleSubmit}
            onStop={cancel}
          />
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </div>
  );
}

/** Kept next to the panel so the task list lives with its only consumer. */
export { AI_TASK_OPTIONS };
