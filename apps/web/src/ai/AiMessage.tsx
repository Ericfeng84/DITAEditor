import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ActionBarPrimitive,
  MessagePrimitive,
  type DataMessagePartProps,
  type TextMessagePartProps,
} from '@assistant-ui/react';
import { Check, Copy, Loader2, Pencil, RefreshCw, X } from 'lucide-react';
import { useI18n } from '../i18n/index.js';
import type { AiChatMessage } from './ai-store';
import { AiMarkdownText } from './AiMarkdownText';

const AssistantTextPart = memo(function AssistantTextPart({ text }: TextMessagePartProps) {
  return <AiMarkdownText />;
});

/**
 * A per-turn proposal card. The proposal itself lives on the store message (so an old turn keeps
 * its own card while newer turns accumulate), and the part only carries the message id.
 */
function createProposalPart(renderProposal: (messageId: string) => ReactNode) {
  return function ProposalPart({ data }: DataMessagePartProps) {
    const messageId = typeof data?.messageId === 'string' ? data.messageId : null;
    if (!messageId) return null;
    return <div className="mt-1.5">{renderProposal(messageId)}</div>;
  };
}

export interface AiMessageProps {
  message: AiChatMessage;
  /** True while this (last) assistant turn is still streaming. */
  streaming: boolean;
  onEdit: (messageId: string, text: string) => void;
  onReload: (messageId: string) => void;
  renderProposal: (messageId: string) => ReactNode;
}

/** One turn: user paper bubble with copy/edit, or the assistant white card. */
export function AiMessage({ message, streaming, onEdit, onReload, renderProposal }: AiMessageProps) {
  if (message.role === 'user') {
    return <UserMessage message={message} onEdit={onEdit} />;
  }
  return (
    <AssistantMessage
      message={message}
      streaming={streaming}
      onReload={onReload}
      renderProposal={renderProposal}
    />
  );
}

function UserMessage({
  message,
  onEdit,
}: {
  message: AiChatMessage;
  onEdit: (messageId: string, text: string) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(message.content);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const cancel = useCallback(() => {
    setEditing(false);
    setValue(message.content);
  }, [message.content]);

  const save = useCallback(() => {
    const next = value.trim();
    if (!next) return;
    onEdit(message.id, next);
    setEditing(false);
  }, [message.id, onEdit, value]);

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // A candidate window swallows Enter: never submit mid-composition.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    save();
  };

  return (
    <MessagePrimitive.Root className="flex justify-end" data-testid="ai-message-user">
      <div className="max-w-[92%] rounded-lg border border-[#bfdbfe] bg-[#eff6ff] px-2 py-1.5 text-[11.5px] leading-relaxed text-[#1e3a8a]">
        {editing ? (
          <div className="flex flex-col gap-1">
            <textarea
              ref={inputRef}
              data-testid="ai-edit-composer"
              value={value}
              rows={2}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={handleEditorKeyDown}
              className="w-full resize-y rounded border border-[#bfdbfe] bg-white p-1 text-[11.5px] text-slate-800 outline-none focus:border-[#2563eb] focus:ring-2 focus:ring-blue-500/15"
            />
            <div className="flex items-center justify-end gap-1">
              <button
                type="button"
                data-testid="ai-edit-cancel"
                onClick={cancel}
                className="inline-flex items-center gap-1 rounded border border-[#bfdbfe] bg-white px-1.5 py-0.5 text-[9.5px] text-slate-600"
              >
                <X className="h-2.5 w-2.5" aria-hidden="true" />
                {t('ai.editCancel')}
              </button>
              <button
                type="button"
                data-testid="ai-edit-save"
                disabled={!value.trim()}
                onClick={save}
                className="inline-flex items-center gap-1 rounded bg-[#2563eb] px-1.5 py-0.5 text-[9.5px] font-medium text-white hover:bg-[#1d4ed8] disabled:bg-slate-300"
              >
                <Check className="h-2.5 w-2.5" aria-hidden="true" />
                {t('ai.editSave')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="whitespace-pre-wrap">{message.content}</p>
            <div className="mt-1 flex items-center justify-end gap-1 text-[9.5px] text-[#1e40af]/70">
              <CopyTextButton text={message.content} />
              <button
                type="button"
                data-testid="ai-edit-button"
                title={t('ai.edit')}
                onClick={() => {
                  setValue(message.content);
                  setEditing(true);
                }}
                className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-white hover:text-[#1e3a8a]"
              >
                <Pencil className="h-2.5 w-2.5" aria-hidden="true" />
                {t('ai.edit')}
              </button>
            </div>
          </>
        )}
      </div>
    </MessagePrimitive.Root>
  );
}

/** Copy button that works without a clipboard (jsdom / insecure origins). */
function CopyTextButton({ text }: { text: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      data-testid="ai-copy-message"
      title={copied ? t('ai.copied') : t('ai.copy')}
      onClick={() => {
        void navigator.clipboard?.writeText(text).catch(() => undefined);
        setCopied(true);
      }}
      className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-white hover:text-[#1e3a8a]"
    >
      {copied ? (
        <Check className="h-2.5 w-2.5" aria-hidden="true" />
      ) : (
        <Copy className="h-2.5 w-2.5" aria-hidden="true" />
      )}
      {copied ? t('ai.copied') : t('ai.copy')}
    </button>
  );
}

function AssistantMessage({
  message,
  streaming,
  onReload,
  renderProposal,
}: {
  message: AiChatMessage;
  streaming: boolean;
  onReload: (messageId: string) => void;
  renderProposal: (messageId: string) => ReactNode;
}) {
  const { t } = useI18n();
  const components = useMemo(
    () => ({
      Text: AssistantTextPart,
      data: { by_name: { 'dita-proposal': createProposalPart(renderProposal) } },
    }),
    [renderProposal],
  );
  const usage = message.done;
  return (
    <MessagePrimitive.Root
      className="rounded-lg border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
      data-testid="ai-message-assistant"
    >
      <div className="px-2 py-1.5">
        <MessagePrimitive.Parts components={components} />
        {streaming ? (
          <p className="mt-1 inline-flex items-center gap-1 text-[9.5px] text-slate-500">
            <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
            {t('ai.generating')}
          </p>
        ) : null}
        {message.retry ? (
          <p className="mt-1 text-[9.5px] text-amber-700" data-testid="ai-turn-retry">
            {t('ai.retry', {
              attempt: String(message.retry.attempt),
              max: String(message.retry.maxRetries),
              reason: message.retry.reason,
            })}
          </p>
        ) : null}
        {message.error ? (
          <p
            role="alert"
            data-testid="ai-turn-error"
            className="mt-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] text-rose-800"
          >
            {message.error}
          </p>
        ) : null}
        <div className="mt-1 flex items-center gap-1 text-[9.5px] text-slate-500">
          <ActionBarPrimitive.Copy
            data-testid="ai-copy-message"
            title={t('ai.copy')}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-50 hover:text-slate-700"
          >
            <Copy className="h-2.5 w-2.5" aria-hidden="true" />
            {t('ai.copy')}
          </ActionBarPrimitive.Copy>
          <button
            type="button"
            data-testid="ai-reload-turn"
            title={t('ai.regenerate')}
            disabled={streaming}
            onClick={() => onReload(message.id)}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-50 hover:text-slate-700 disabled:opacity-40"
          >
            <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
            {t('ai.regenerate')}
          </button>
          {usage ? (
            <span
              data-testid="ai-turn-usage"
              className="ml-auto rounded bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-500"
            >
              {t('ai.turnUsage', {
                tokens: String(usage.usage?.totalTokens ?? 0),
                duration: `${Math.max(1, Math.round((usage.durationMs ?? 0) / 1000))}s`,
              })}
            </span>
          ) : null}
        </div>
      </div>
    </MessagePrimitive.Root>
  );
}
