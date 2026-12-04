import { useRef } from 'react';
import {
  useExternalStoreRuntime,
  type AppendMessage,
  type AssistantRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type { AiChatMessage } from './ai-store';

/** Pull the prompt text out of an append message (assistant-ui may batch it into parts). */
export function appendMessageText(message: AppendMessage): string {
  const content = message.content as unknown;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  for (const part of content) {
    if (part && typeof part === 'object' && (part as { type?: string }).type === 'text') {
      const text = (part as { text?: unknown }).text;
      if (typeof text === 'string') return text;
    }
  }
  return '';
}

export interface DitaAssistantRuntimeOptions {
  messages: AiChatMessage[];
  /** True while a stream is in flight, so assistant-ui disables the composer and shows Cancel. */
  isRunning: boolean;
  isDisabled?: boolean;
  /** Start a request with the composer text (single send path lives in the panel). */
  onSend: (text: string) => void | Promise<void>;
  onCancel: () => void;
  /** Replay a turn: drop it and send its instruction again. */
  onReload: (messageId: string) => void | Promise<void>;
  /** Replace a user turn's text and replay it. */
  onEdit: (messageId: string, text: string) => void | Promise<void>;
}

/**
 * Bridges `useAiStore.messages` into assistant-ui's external store runtime.
 *
 * The store stays the single source of truth (it also owns the SSE handlers), so this only
 * converts each turn — including its per-turn proposal as a `data-dita-proposal` part — and maps
 * the runtime's callbacks back onto the panel. Nothing here mutates XML: `onNew` is just the same
 * `runSend` path the old hand-written composer used.
 */
export function useDitaAssistantRuntime({
  messages,
  isRunning,
  isDisabled = false,
  onSend,
  onCancel,
  onReload,
  onEdit,
}: DitaAssistantRuntimeOptions): AssistantRuntime {
  // Callbacks change identity every render; keep the adapter object stable so assistant-ui does
  // not rebuild the thread on each keystroke.
  const handlers = useRef({ onSend, onCancel, onReload, onEdit });
  handlers.current = { onSend, onCancel, onReload, onEdit };
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  return useExternalStoreRuntime<AiChatMessage>({
    messages,
    isRunning,
    isDisabled,
    convertMessage: (message) => convertedMessage(message),
    onNew: async (message) => {
      await handlers.current.onSend(appendMessageText(message));
    },
    onCancel: async () => {
      handlers.current.onCancel();
    },
    onReload: async (parentId) => {
      const list = messagesRef.current;
      const parentIndex = parentId ? list.findIndex((message) => message.id === parentId) : -1;
      const after = parentIndex >= 0 ? list.slice(parentIndex + 1) : list;
      const target =
        after.find((message) => message.role === 'assistant') ??
        [...list].reverse().find((message) => message.role === 'assistant');
      if (!target) return;
      await handlers.current.onReload(target.id);
    },
    onEdit: async (message) => {
      // `sourceId` points at the user message being edited; fall back to its parent.
      const list = messagesRef.current;
      const sourceId = message.sourceId ?? message.parentId ?? null;
      const source = sourceId ? list.find((item) => item.id === sourceId) : undefined;
      const targetId = source?.role === 'user' ? source.id : (message.parentId ?? sourceId);
      if (!targetId) return;
      await handlers.current.onEdit(targetId, appendMessageText(message));
    },
  });
}

/** Convert one store turn into an assistant-ui message (text part + optional proposal part). */
export function convertedMessage(message: AiChatMessage): ThreadMessageLike {
  const parts: Array<
    { type: 'text'; text: string } | { type: `data-${string}`; data: unknown }
  > = [{ type: 'text', text: message.content }];
  if (message.proposal) {
    parts.push({ type: 'data-dita-proposal', data: { messageId: message.id } });
  }
  return { id: message.id, role: message.role, content: parts as ThreadMessageLike['content'] };
}

/** Exported for the panel's optimistic empty-state check (kept pure so tests can call it). */
export function convertedMessages(messages: AiChatMessage[]): readonly ThreadMessageLike[] {
  return messages.map((message) => convertedMessage(message));
}
