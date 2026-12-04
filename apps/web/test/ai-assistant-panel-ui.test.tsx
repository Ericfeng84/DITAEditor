/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  AiProposal,
  AiProposalVerification,
  AiStreamRequest,
  AiTargetSpec,
} from '../src/ai/ai-types';
import { resetAiStore, useAiStore } from '../src/ai/ai-store';
import { t } from '../src/i18n/index.js';
import { AiAssistantPanel } from '../src/ai/AiAssistantPanel';
import * as aiApi from '../src/ai/ai-api';

const streamMock = vi.hoisted(() => vi.fn());

vi.mock('../src/ai/ai-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ai/ai-api')>();
  return {
    ...actual,
    streamAiRequest: streamMock,
    fetchAiConfig: vi.fn(async () => ({ configured: true, model: 'gpt-5-mini' })),
  };
});

const TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="intro"><title>Intro</title><body><p>Hello <b>bold</b> world</p></body></topic>`;

const VERIFICATION: AiProposalVerification = {
  wellFormed: true,
  prosemirrorCompatible: true,
  preservedDoctype: true,
  retryCount: 0,
  warnings: [],
};

const PROPOSAL: AiProposal = {
  explanation: '已精简段落。',
  changesSummary: ['改写 <b> 内容'],
  originalXml: TOPIC_XML,
  patchedXml: TOPIC_XML.replace('bold', 'brave'),
  targetMode: 'full-document',
  targetTag: 'b',
  verification: VERIFICATION,
  canRevalidateStrict: true,
};

const requests: AiStreamRequest[] = [];
let nextProposal: AiProposal | null = null;

beforeEach(() => {
  requests.length = 0;
  nextProposal = null;
  streamMock.mockReset();
  streamMock.mockImplementation(
    async (request: AiStreamRequest, handlers: { onDelta?: (d: string) => void; onProposal?: (p: AiProposal) => void; onDone?: (d: unknown) => void }) => {
      requests.push(request);
      handlers.onDelta?.('分析中');
      if (nextProposal) handlers.onProposal?.(nextProposal);
      handlers.onDone?.({
        status: 'succeeded',
        usage: { promptTokens: 12, completionTokens: 34, totalTokens: 46 },
        durationMs: 1200,
      });
    },
  );
  resetAiStore();
  useAiStore.setState({
    messages: [],
    proposal: null,
    draft: '',
    phase: 'idle',
    error: null,
    meta: null,
    config: { configured: true, model: 'gpt-5-mini' } as never,
    threadsByFile: {},
    activeFilePath: null,
    previewProposal: null,
  });
});

afterEach(() => {
  cleanup();
});

type PanelProps = Parameters<typeof AiAssistantPanel>[0];

function renderPanel(overrides: Partial<PanelProps> = {}) {
  const props: PanelProps = {
    filePath: 'topics/intro.dita',
    xml: TOPIC_XML,
    target: { mode: 'full-document' },
    canApply: true,
    readOnly: false,
    onApplyProposal: () => {},
    ...overrides,
  };
  const view = render(<AiAssistantPanel {...props} />);
  return { ...view, props };
}

function composer(): HTMLTextAreaElement {
  return screen.getByTestId('ai-composer') as HTMLTextAreaElement;
}

function typeDraft(text: string): void {
  fireEvent.change(composer(), { target: { value: text } });
}

async function pressEnter(init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(composer(), { key: 'Enter', ...init });
  });
}

async function sendText(text: string): Promise<void> {
  typeDraft(text);
  await pressEnter();
}

describe('AiAssistantPanel: composer keyboard handling', () => {
  it('sends on Enter and clears the composer', async () => {
    renderPanel();
    await sendText('把这段写得更短');

    expect(requests).toHaveLength(1);
    expect(requests[0]?.instruction).toBe('把这段写得更短');
    expect(requests[0]?.target).toEqual({ mode: 'full-document' });
    expect(composer().value).toBe('');
    expect(useAiStore.getState().messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
  });

  it('keeps Shift+Enter for a newline and does not send', async () => {
    renderPanel();
    typeDraft('第一行');
    await pressEnter({ shiftKey: true });

    expect(requests).toHaveLength(0);
    expect(useAiStore.getState().draft).toBe('第一行');
    expect(composer().value).toBe('第一行');
  });

  it('ignores Enter while an IME composition is in progress', async () => {
    renderPanel();
    typeDraft('拼音');
    fireEvent.compositionStart(composer());
    await pressEnter({ isComposing: true });
    expect(requests).toHaveLength(0);

    // A composition event alone also suppresses the next Enter until it ends.
    await pressEnter();
    expect(requests).toHaveLength(0);

    fireEvent.compositionEnd(composer());
    await pressEnter({ keyCode: 229 });
    expect(requests).toHaveLength(0);

    await pressEnter();
    expect(requests).toHaveLength(1);
  });

  it('still sends with an empty draft for optimize_tags', async () => {
    renderPanel();
    fireEvent.click(screen.getByTestId('ai-task-optimize_tags'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('ai-send'));
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.taskType).toBe('optimize_tags');
    expect(requests[0]?.instruction).toBe(t('ai.instruction.optimize'));
  });

  it('disables send for read-only editors outside the ask task', async () => {
    renderPanel({ readOnly: true });
    fireEvent.click(screen.getByTestId('ai-task-authoring'));
    typeDraft('帮我写一个 shortdesc');

    const send = screen.getByTestId('ai-send') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await pressEnter();
    expect(requests).toHaveLength(0);

    // `ask` stays available so the author can still interrogate the document.
    fireEvent.click(screen.getByTestId('ai-task-ask'));
    await pressEnter();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.taskType).toBe('ask');
  });
});

describe('AiAssistantPanel: per-file threads', () => {
  it('keeps each file conversation separate and restores it on return', async () => {
    const view = renderPanel();
    await sendText('A 的问题');
    expect(useAiStore.getState().messages).toHaveLength(2);

    view.rerender(
      <AiAssistantPanel
        {...view.props}
        filePath="topics/other.dita"
        xml={TOPIC_XML.replace('Intro', 'Other')}
      />,
    );
    await waitFor(() => expect(useAiStore.getState().activeFilePath).toBe('topics/other.dita'));
    expect(useAiStore.getState().messages).toHaveLength(0);
    expect(composer().value).toBe('');

    await sendText('B 的问题');
    expect(useAiStore.getState().messages[0]?.content).toBe('B 的问题');

    view.rerender(<AiAssistantPanel {...view.props} />);
    await waitFor(() => expect(useAiStore.getState().activeFilePath).toBe('topics/intro.dita'));
    expect(useAiStore.getState().messages).toHaveLength(2);
    expect(useAiStore.getState().messages[0]?.content).toBe('A 的问题');
  });

  it('clears the active thread and its draft', async () => {
    renderPanel();
    await sendText('清空我');
    await act(async () => {
      fireEvent.click(screen.getByTestId('ai-clear-thread'));
    });

    expect(useAiStore.getState().messages).toHaveLength(0);
    expect(useAiStore.getState().proposal).toBeNull();
    expect(useAiStore.getState().draft).toBe('');
    expect(screen.queryByTestId('ai-message-user')).toBeNull();
  });
});

describe('AiAssistantPanel: per-turn actions', () => {
  it('regenerates a turn through onReload', async () => {
    renderPanel();
    await sendText('原始问题');

    await act(async () => {
      fireEvent.click(screen.getByTestId('ai-reload-turn'));
    });

    expect(requests).toHaveLength(2);
    expect(requests[1]?.instruction).toBe('原始问题');
    expect(useAiStore.getState().messages).toHaveLength(2);
  });

  it('edits a prompt and resends it through onEdit', async () => {
    renderPanel();
    await sendText('原始问题');

    fireEvent.click(screen.getByTestId('ai-edit-button'));
    const editor = screen.getByTestId('ai-edit-composer') as HTMLTextAreaElement;
    expect(editor.value).toBe('原始问题');

    fireEvent.change(editor, { target: { value: '换个说法' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('ai-edit-save'));
    });

    expect(requests).toHaveLength(2);
    expect(requests[1]?.instruction).toBe('换个说法');
    expect(useAiStore.getState().messages[0]?.content).toBe('换个说法');
  });

  it('renders a per-turn proposal card and flags it stale against newer XML', async () => {
    nextProposal = PROPOSAL;
    const view = renderPanel();
    await sendText('精简一下');

    expect(screen.getByTestId('ai-apply-button')).toBeTruthy();
    expect(screen.queryByTestId('ai-proposal-stale')).toBeNull();

    view.rerender(<AiAssistantPanel {...view.props} xml={TOPIC_XML.replace('world', 'earth')} />);
    await waitFor(() => expect(screen.getByTestId('ai-proposal-stale')).toBeTruthy());
    // Staleness must still allow inspecting what the model proposed.
    expect(screen.getByTestId('ai-preview-diff')).toBeTruthy();
  });

  it('falls back to the store-level proposal when there are no messages', async () => {
    useAiStore.setState({ proposal: PROPOSAL, verification: PROPOSAL.verification });
    render(<AiAssistantPanel
      filePath="topics/intro.dita"
      xml={TOPIC_XML}
      target={{ mode: 'full-document' }}
      canApply
      readOnly={false}
      onApplyProposal={() => {}}
    />);

    expect(screen.getByTestId('ai-apply-button')).toBeTruthy();
    expect(screen.queryByTestId('ai-quick-prompts')).toBeNull();
    expect((screen.getByTestId('ai-apply-button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('copies a message body to the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    renderPanel();
    await sendText('复制我');

    const copyButtons = screen.getAllByTestId('ai-copy-message');
    await act(async () => {
      fireEvent.click(copyButtons[0] as HTMLElement);
    });

    expect(writeText).toHaveBeenCalledWith('复制我');
    await waitFor(() => expect(copyButtons[0]?.textContent).toContain(t('ai.copied')));
  });
});

describe('AiAssistantPanel: scope + model chrome', () => {
  it('reports the fragment scope through the segmented control', async () => {
    renderPanel();
    // Document scope is the default and stays silent about targeting.
    expect(screen.queryByText(t('ai.scopeBanner.fallback'))).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t('ai.scope.fragment') }));
    });
    // Nothing is selected in the editor, so fragment scope must say it falls back to the topic.
    expect(screen.getByText(t('ai.scopeBanner.fallback'))).toBeTruthy();
    expect(
      screen.getByRole('button', { name: t('ai.scope.fragment') }).getAttribute('aria-pressed'),
    ).toBe('true');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t('ai.scope.document') }));
    });
    await waitFor(() => expect(screen.queryByText(t('ai.scopeBanner.fallback'))).toBeNull());
  });
});

describe('AiAssistantPanel: review regressions', () => {
  it('keeps send enabled for ask with an empty composer in a read-only editor', () => {
    renderPanel({ readOnly: true });
    expect((screen.getByTestId('ai-send') as HTMLButtonElement).disabled).toBe(false);

    for (const task of ['authoring', 'optimize_tags', 'fix_error'] as const) {
      fireEvent.click(screen.getByTestId(`ai-task-${task}`));
      expect((screen.getByTestId('ai-send') as HTMLButtonElement).disabled).toBe(true);
    }

    fireEvent.click(screen.getByTestId('ai-task-ask'));
    expect((screen.getByTestId('ai-send') as HTMLButtonElement).disabled).toBe(false);
  });

  it('interpolates every ai.retry placeholder', () => {
    useAiStore.setState({
      messages: [
        { id: 'u1', role: 'user', content: '问题' },
        {
          id: 'a1',
          role: 'assistant',
          content: '回答',
          retry: { attempt: 2, maxRetries: 3, reason: 'provider 429' },
        },
      ],
      phase: 'idle',
    });

    renderPanel();
    const notice = screen.getByTestId('ai-turn-retry');
    expect(notice.textContent).toBe(
      t('ai.retry', { attempt: '2', max: '3', reason: 'provider 429' }),
    );
    expect(notice.textContent).toContain('2/3');
    expect(notice.textContent).not.toContain('{max}');
    expect(notice.textContent).not.toContain('{reason}');
  });

  it('never flags an applied turn as stale once the buffer holds its patch', async () => {
    nextProposal = PROPOSAL;
    const view = renderPanel();
    await sendText('精简一下');
    expect(screen.queryByTestId('ai-proposal-stale')).toBeNull();

    await act(async () => {
      useAiStore.getState().markApplied();
    });
    view.rerender(<AiAssistantPanel {...view.props} xml={PROPOSAL.patchedXml} />);

    await waitFor(() =>
      expect(useAiStore.getState().messages.some((message) => message.applied === true)).toBe(true),
    );
    expect(screen.queryByTestId('ai-proposal-stale')).toBeNull();
    expect(screen.getByTestId('ai-apply-outcome')).toBeTruthy();
  });

  it('submits an inline prompt edit with Enter and abandons it with Escape', async () => {
    renderPanel();
    await sendText('原始问题');

    fireEvent.click(screen.getByTestId('ai-edit-button'));
    let editor = screen.getByTestId('ai-edit-composer');
    fireEvent.change(editor, { target: { value: '换行不该提交' } });
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true });
    });
    expect(requests).toHaveLength(1);

    fireEvent.change(editor, { target: { value: 'Enter 提交' } });
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter' });
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]?.instruction).toBe('Enter 提交');
    expect(useAiStore.getState().messages[0]?.content).toBe('Enter 提交');

    fireEvent.click(screen.getByTestId('ai-edit-button'));
    editor = screen.getByTestId('ai-edit-composer');
    fireEvent.change(editor, { target: { value: '丢弃我' } });
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Escape' });
    });
    expect(screen.queryByTestId('ai-edit-composer')).toBeNull();
    expect(requests).toHaveLength(2);
  });

  it('does not leak an unsent draft into an unvisited file and restores it on return', async () => {
    const view = renderPanel();
    typeDraft('A 的未发送草稿');
    expect(useAiStore.getState().draft).toBe('A 的未发送草稿');

    view.rerender(<AiAssistantPanel {...view.props} filePath="topics/other.dita" />);
    await waitFor(() => expect(useAiStore.getState().activeFilePath).toBe('topics/other.dita'));
    expect(useAiStore.getState().draft).toBe('');
    expect(composer().value).toBe('');

    view.rerender(<AiAssistantPanel {...view.props} />);
    await waitFor(() => expect(useAiStore.getState().activeFilePath).toBe('topics/intro.dita'));
    expect(composer().value).toBe('A 的未发送草稿');
  });
});

describe('AiAssistantPanel: scope chrome polish', () => {
  it('hides the badge row until there is something to say', async () => {
    renderPanel();
    expect(screen.queryByTestId('ai-scope-badges')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: t('ai.scope.fragment') }));
    });
    expect(screen.getByTestId('ai-scope-badges')).toBeTruthy();
  });

  it('keeps settings reachable before a model is configured', async () => {
    vi.mocked(aiApi.fetchAiConfig).mockRejectedValueOnce(new Error('not configured'));
    // No model known yet: the pill has nothing to show, so the gear is the only way into settings.
    useAiStore.setState({ config: null, configError: null });
    const onOpenSettings = vi.fn();
    renderPanel({ onOpenSettings });

    await waitFor(() => expect(screen.getByTestId('ai-model-settings')).toBeTruthy());
    expect(screen.queryByTestId('ai-model-pill')).toBeNull();
    fireEvent.click(screen.getByTestId('ai-model-settings'));
    expect(onOpenSettings).toHaveBeenCalled();
  });
});

describe('AiAssistantPanel: narrow-column polish', () => {
  it('never shows the scroll button over an empty thread', () => {
    renderPanel();
    const button = screen.queryByTestId('ai-scroll-to-bottom') as HTMLButtonElement | null;
    expect(button === null || button.disabled).toBe(true);
  });

  it('keeps the clear-thread button icon-only but accessible', async () => {
    renderPanel();
    await sendText('清空我');
    const clear = screen.getByTestId('ai-clear-thread');
    expect(clear.textContent).toBe('');
    expect(clear.getAttribute('aria-label')).toBe(t('ai.clearThread'));
    expect(clear.getAttribute('title')).toBe(t('ai.clearThreadHint'));
  });

  it('focuses the composer on an empty send click instead of dying silently', async () => {
    renderPanel();
    const send = screen.getByTestId('ai-send') as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(send);
    });
    expect(requests).toHaveLength(0);
    expect(document.activeElement).toBe(composer());
  });
});
