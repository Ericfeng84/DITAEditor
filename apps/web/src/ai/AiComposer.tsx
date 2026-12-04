import { useCallback, useRef, type KeyboardEvent } from 'react';
import { ComposerPrimitive } from '@assistant-ui/react';
import { Send, Square } from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { useAiStore } from './ai-store';
import { AI_TASK_OPTIONS } from './ai-task-options';
import type { AiTaskType } from './ai-types';
import type { AiTargetScope } from './ai-target';

export interface AiComposerProps {
  taskType: AiTaskType;
  onTaskTypeChange: (taskType: AiTaskType) => void;
  scope: AiTargetScope;
  fileName: string;
  readOnly: boolean;
  streaming: boolean;
  /** Characters streamed so far, shown next to the footer while running. */
  charCount: number;
  /** Single send path — the panel resolves the scope target and starts the stream. */
  onSend: () => void;
  onStop: () => void;
}

/**
 * Task selector + auto-growing input + send/stop. The textarea is a controlled
 * `ComposerPrimitive.Input` bound to `useAiStore.draft` (so quick prompts and legacy callers
 * that assert on `draft` keep working), while Enter handling stays ours: `submitMode="none"`
 * disables the primitive's own submit so exactly one path can start a request, and an IME
 * composition never sends — Enter there must commit the candidate instead.
 */
export function AiComposer({
  taskType,
  onTaskTypeChange,
  scope,
  fileName,
  readOnly,
  streaming,
  charCount,
  onSend,
  onStop,
}: AiComposerProps) {
  const { t } = useI18n();
  const draft = useAiStore((state) => state.draft);
  const setDraft = useAiStore((state) => state.setDraft);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  /** Set from `compositionstart` so Safari's missing `isComposing` on keydown is still covered. */
  const composingRef = useRef(false);

  // An unconfigured provider still allows a send attempt (the server answers with a clear error and
  // the warning banner explains it); only an empty draft outside `optimize_tags` is blocked.
  const sendAllowed = !streaming && (draft.trim().length > 0 || taskType === 'optimize_tags');

  const handleSend = useCallback(() => {
    if (readOnly && taskType !== 'ask') return;
    if (!sendAllowed) {
      // An empty draft outside `optimize_tags` cannot be sent, but the click should still feel
      // responsive instead of dying silently: put the caret back in the composer.
      composerRef.current?.focus();
      return;
    }
    onSend();
  }, [onSend, readOnly, sendAllowed, taskType]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // A candidate window swallows Enter: never send mid-composition.
    if (event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229) return;
    if (event.key !== 'Enter') return;
    if (event.shiftKey) return; // newline
    event.preventDefault();
    handleSend();
  };

  return (
    <div className="border-t border-slate-200 bg-white px-2 py-1.5">
      <div className="mb-1 flex flex-wrap items-center gap-1">
        {AI_TASK_OPTIONS.map((option) => {
          const active = taskType === option.id;
          return (
            <button
              key={option.id}
              type="button"
              data-testid={`ai-task-${option.id}`}
              title={t(option.hintKey as MessageKey)}
              aria-pressed={active}
              onClick={() => onTaskTypeChange(option.id)}
              className={`rounded border px-1.5 py-0.5 text-[10px] transition ${
                active
                  ? 'border-[#bfdbfe] bg-[#eff6ff] font-medium text-[#1e40af]'
                  : 'border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {t(option.labelKey as MessageKey)}
            </button>
          );
        })}
        <span className="ml-auto max-w-[9rem] truncate text-[9px] text-slate-400" title={fileName}>
          {fileName}
        </span>
      </div>
      <ComposerPrimitive.Root className="rounded-md border border-slate-300 bg-[#f8fafc] transition focus-within:border-[#2563eb] focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/15">
        <ComposerPrimitive.Input
          ref={composerRef}
          data-testid="ai-composer"
          value={draft}
          submitMode="none"
          minRows={2}
          maxRows={10}
          placeholder={t(placeholderKey(taskType, scope))}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          className="w-full resize-none bg-transparent px-2 py-1.5 text-[11.5px] leading-relaxed text-slate-800 outline-none placeholder:text-slate-400"
        />
      </ComposerPrimitive.Root>
      <div className="mt-1 flex items-center gap-1.5">
        <span className="text-[9px] text-slate-400">
          {readOnly ? t('ai.footer.readOnly') : t('ai.footer.confirm')}
        </span>
        {streaming ? (
          <span className="text-[9px] text-slate-500">
            +{t('ai.chars', { count: charCount })}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {streaming ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[10px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              {t('ai.stop')}
            </button>
          ) : (
            <button
              type="button"
              data-testid="ai-send"
              // Original contract: read-only mode only blocks the authoring tasks. `ask` stays
              // clickable with an empty draft because `handleSend()` is what refuses an empty
              // instruction outside `optimize_tags`.
              disabled={readOnly && taskType !== 'ask'}
              onClick={handleSend}
              className="inline-flex items-center gap-1 rounded bg-[#2563eb] px-2 py-1 text-[10px] font-medium text-white transition hover:bg-[#1d4ed8] disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              <Send className="h-2.5 w-2.5" aria-hidden="true" />
              {t('ai.send')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function placeholderKey(taskType: AiTaskType, scope: AiTargetScope): MessageKey {
  const document = scope === 'document';
  if (taskType === 'ask') {
    return document ? 'ai.placeholder.documentAsk' : 'ai.placeholder.fragmentAsk';
  }
  return document ? 'ai.placeholder.documentAuthor' : 'ai.placeholder.fragmentAuthor';
}
