import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findElementPathAtOffset,
  getPmNodeTagName,
  xmlToPmDoc,
} from '@dita/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseAiSseFrame, streamAiRequest } from '../src/ai/ai-api';
import { DiffViewer } from '../src/components/DiffViewer';
import {
  AI_SELECTED_TEXT_LIMIT,
  AI_TARGET_SCOPE_LABELS,
  buildDiagnosticFixTarget,
  buildLineWindowAiTarget,
  buildSourceAiTarget,
  buildVisualAiTarget,
  resolveScopeTarget,
} from '../src/ai/ai-target';
import { resetAiStore, useAiStore } from '../src/ai/ai-store';
import { applyAiProposal } from '../src/ai/use-ai-panel-actions';
import { hasAiProposalChanges, isAiProposalStale } from '../src/ai/ai-proposal';
import { useGitStore } from '../src/store/git-store';
import type { FileLock } from '../src/services/git-api';
import type { IdentityUser } from '../src/services/identity-api';
import { translate } from '../src/i18n/messages/index.js';
import type { AiProposal, AiStreamRequest } from '../src/ai/ai-types';
import {
  resolveAiApplyMode,
  useEditorStore,
  type OpenEditorTab,
} from '../src/store/editor-store';

vi.mock('../src/ai/ai-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ai/ai-api')>();
  return { ...actual, streamAiRequest: vi.fn(actual.streamAiRequest) };
});

const TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="intro"><title>Intro</title><body><p>Hello <b>bold</b> world</p></body></topic>`;

const REQUEST: AiStreamRequest = {
  projectPath: 'topics/intro.dita',
  xml: TOPIC_XML,
  taskType: 'ask',
  instruction: '解释选中内容',
  target: { mode: 'element', elementPath: [1, 0, 0] },
};

const PROPOSAL: AiProposal = {
  explanation: '已精简选中段落。',
  changesSummary: ['改写 <b> 内容'],
  originalXml: TOPIC_XML,
  patchedXml: TOPIC_XML.replace('bold', 'brave'),
  targetMode: 'element',
  targetTag: 'b',
  verification: {
    wellFormed: true,
    prosemirrorCompatible: true,
    preservedDoctype: true,
    retryCount: 0,
    warnings: [],
  },
  canRevalidateStrict: true,
};

function findBoldPos(): { pmDoc: ReturnType<typeof xmlToPmDoc>['pmDoc']; pos: number } {
  const { pmDoc } = xmlToPmDoc(TOPIC_XML);
  let pos = -1;
  pmDoc.descendants((node, nodePos) => {
    if (getPmNodeTagName(node) === 'b') {
      pos = nodePos;
      return false;
    }
    return true;
  });
  if (pos < 0) throw new Error('fixture lacks <b>');
  return { pmDoc, pos };
}

describe('Phase 6 AI target extraction (web)', () => {
  it('targets the deepest nested element for a visual selection', () => {
    const { pmDoc, pos } = findBoldPos();
    const parsed = xmlToPmDoc(TOPIC_XML).parsed;
    const target = buildVisualAiTarget(pmDoc, pos + 1, pos + 5, 'bold');
    const xmlPath = findElementPathAtOffset(parsed.document, TOPIC_XML.indexOf('bold'));
    expect(xmlPath.length).toBeGreaterThan(1);
    expect(target.mode).toBe('element');
    expect(target.elementPath).toEqual(xmlPath);
    expect(target.selectedText).toBe('bold');
  });

  it('trims selected text and caps it at 4000 characters', () => {
    const { pmDoc, pos } = findBoldPos();
    const target = buildVisualAiTarget(pmDoc, pos + 1, pos + 2, `  ${'x'.repeat(4200)}  `);
    expect(target.selectedText).toHaveLength(AI_SELECTED_TEXT_LIMIT);
    expect(target.selectedText?.startsWith(' ')).toBe(false);
  });

  it('maps a source caret in well-formed XML to line, column and element path', () => {
    const offset = TOPIC_XML.indexOf('bold');
    const parsed = xmlToPmDoc(TOPIC_XML).parsed;
    const target = buildSourceAiTarget(TOPIC_XML, offset);
    const expectedLine = TOPIC_XML.slice(0, offset).split('\n').length;
    expect(target).toMatchObject({
      mode: 'element',
      line: expectedLine,
      column: offset - TOPIC_XML.lastIndexOf('\n', offset),
      elementPath: findElementPathAtOffset(parsed.document, offset),
    });
  });

  it('falls back to a one-line window when the source XML is malformed', () => {
    const broken = '<topic><title>T</title><body><p>oops</body></topic>';
    const offset = broken.indexOf('oops');
    const target = buildSourceAiTarget(broken, offset);
    const line = broken.slice(0, offset).split('\n').length;
    expect(target).toMatchObject({
      mode: 'line-window',
      line,
      column: offset - broken.lastIndexOf('\n', offset),
      lineEnd: line,
    });
  });

  it('clamps diagnostic line windows to valid source lines', () => {
    expect(buildLineWindowAiTarget(0, -2, 0)).toEqual({
      mode: 'line-window',
      line: 1,
      column: 1,
      lineEnd: 1,
    });
    expect(buildLineWindowAiTarget(4, 2, 2)).toEqual({
      mode: 'line-window',
      line: 4,
      column: 2,
      lineEnd: 4,
    });
  });

  // DITA-OT reports the duplicated `<cmd>` on the enclosing `</step>`; a one-line window there
  // cannot reach the cause, so the assistant could only echo the line back and the "applied"
  // patch left the buffer untouched.
  it('widens a diagnostic fix window to the enclosing element that holds the cause', () => {
    const steps =
      '<task id="t"><title>T</title><taskbody><steps>\n' +
      '  <step>\n' +
      '    <cmd>重复的指令</cmd>\n' +
      '    <cmd>重复的指令</cmd>\n' +
      '  </step>\n' +
      '</steps></taskbody></task>';
    expect(buildDiagnosticFixTarget(steps, 5, 1, 5)).toEqual({
      mode: 'line-window',
      line: 2,
      column: 1,
      lineEnd: 5,
    });
  });

  it('pads malformed XML diagnostics because the parse error line is far from the gap', () => {
    const broken = '<topic><title>T</title>\n<body>\n  <p>oops</body></topic>';
    expect(buildDiagnosticFixTarget(broken, 2, 3, 2)).toEqual({
      mode: 'line-window',
      line: 1,
      column: 3,
      lineEnd: 3,
    });
  });

  it('keeps a single line when the diagnostic sits outside any element', () => {
    expect(buildDiagnosticFixTarget('', 4, 1, 4)).toEqual({
      mode: 'line-window',
      line: 1,
      column: 1,
      lineEnd: 1,
    });
  });
});

describe('Phase 6 AI proposal guards', () => {
  const proposal = {
    originalXml: TOPIC_XML,
    patchedXml: TOPIC_XML.replace('Hello', 'Hi'),
  };

  it('detects a patch that would not change the buffer', () => {
    expect(hasAiProposalChanges(proposal)).toBe(true);
    expect(hasAiProposalChanges({ originalXml: TOPIC_XML, patchedXml: TOPIC_XML })).toBe(false);
    expect(
      hasAiProposalChanges({
        originalXml: TOPIC_XML,
        patchedXml: `${TOPIC_XML}\n`,
      }),
    ).toBe(false);
  });

  it('detects a proposal generated from a buffer that has since changed', () => {
    expect(isAiProposalStale(proposal, TOPIC_XML)).toBe(false);
    expect(isAiProposalStale(proposal, TOPIC_XML.replace('Intro', 'Welcome'))).toBe(true);
  });
});

describe('Phase 6 AI SSE client', () => {
  it('parses named events with multi-line JSON data payloads', () => {
    const frame = 'event: meta\ndata: {"requestId":"r1",\ndata: "model":"m","targetMode":"element","targetTag":"b","contextBadges":[]}';
    expect(parseAiSseFrame(frame)).toEqual({
      event: 'meta',
      data: {
        requestId: 'r1',
        model: 'm',
        targetMode: 'element',
        targetTag: 'b',
        contextBadges: [],
      },
    });
    expect(parseAiSseFrame('data: plain text')).toEqual({
      event: 'message',
      data: 'plain text',
    });
    expect(parseAiSseFrame('event: delta')).toBeNull();
  });

  it('streams frames through the handlers in order', async () => {
    const actual = await vi.importActual<typeof import('../src/ai/ai-api')>(
      '../src/ai/ai-api',
    );
    const encoder = new TextEncoder();
    const frames = [
      'event: meta\ndata: {"requestId":"r1","model":"m","targetMode":"element","targetTag":"b","contextBadges":[]}\n\n',
      'event: delta\ndata: {"text":"正在"}\n\n',
      'event: delta\ndata: {"text":"处理"}\n\n',
      `event: proposal\ndata: ${JSON.stringify(PROPOSAL)}\n\n`,
      'event: done\ndata: {"status":"succeeded","usage":{"promptTokens":1,"completionTokens":2,"totalTokens":3},"durationMs":9}\n\n',
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const frame of frames) controller.enqueue(encoder.encode(frame));
            controller.close();
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }),
    );

    const seen: string[] = [];
    let deltas = '';
    let proposalTag: string | null = null;
    let doneStatus = '';
    await actual.streamAiRequest(
      REQUEST,
      {
        onMeta: (meta) => seen.push(`meta:${meta.requestId}`),
        onDelta: (text) => {
          deltas += text;
        },
        onProposal: (proposal) => {
          proposalTag = proposal.targetTag;
        },
        onDone: (done) => {
          doneStatus = done.status;
        },
      },
      new AbortController().signal,
    );

    expect(seen).toEqual(['meta:r1']);
    expect(deltas).toBe('正在处理');
    expect(proposalTag).toBe('b');
    expect(doneStatus).toBe('succeeded');
    vi.unstubAllGlobals();
  });

  it('rejects with AbortError when the stream is aborted', async () => {
    const actual = await vi.importActual<typeof import('../src/ai/ai-api')>(
      '../src/ai/ai-api',
    );
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const body = new ReadableStream<Uint8Array>({
          start(streamController) {
            streamController.enqueue(
              new TextEncoder().encode('event: delta\ndata: {"text":"a"}\n\n'),
            );
          },
        });
        return new Response(body, { status: 200 });
      }),
    );
    controller.abort();
    await expect(actual.streamAiRequest(REQUEST, {}, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
      message: 'AI 请求已取消',
    });
    vi.unstubAllGlobals();
  });
});

describe('Phase 6 AI apply guard', () => {
  const base = {
    filePath: 'topics/intro.dita',
    locks: [] as const,
    workspaceMode: 'api' as const,
  };

  it('lets admins apply directly once they hold the check-out', () => {
    expect(
      resolveAiApplyMode({
        ...base,
        role: 'admin',
        userId: 'u-admin',
        locks: [{ filePath: 'topics/intro.dita', userId: 'u-admin', userName: '管理员' }],
      }),
    ).toBe('apply');
  });

  it('requires an unlocked admin to check out first', () => {
    expect(resolveAiApplyMode({ ...base, role: 'admin', userId: 'u-admin' })).toBe(
      'checkout-and-apply',
    );
  });

  it('lets the lock owner apply directly', () => {
    expect(
      resolveAiApplyMode({
        ...base,
        role: 'writer',
        userId: 'u-writer-lin',
        locks: [
          {
            filePath: 'topics/intro.dita',
            userId: 'u-writer-lin',
            userName: '林知远',
          },
        ],
      }),
    ).toBe('apply');
  });

  it('requires an unlocked writer to check out first', () => {
    expect(
      resolveAiApplyMode({ ...base, role: 'writer', userId: 'u-writer-chen' }),
    ).toBe('checkout-and-apply');
  });

  it('falls back to preview for files locked by another user', () => {
    expect(
      resolveAiApplyMode({
        ...base,
        role: 'writer',
        userId: 'u-writer-chen',
        locks: [
          {
            filePath: 'topics/intro.dita',
            userId: 'u-writer-lin',
            userName: '林知远',
          },
        ],
      }),
    ).toBe('preview-only');
  });

  it('keeps viewers in preview-only mode', () => {
    expect(
      resolveAiApplyMode({ ...base, role: 'viewer', userId: 'u-viewer-zhou' }),
    ).toBe('preview-only');
  });

  it('always applies in the in-memory demo workspace', () => {
    expect(
      resolveAiApplyMode({
        ...base,
        role: 'viewer',
        userId: 'u-viewer-zhou',
        workspaceMode: 'memory',
      }),
    ).toBe('apply');
  });
});

describe('Phase 6 AI store', () => {
  beforeEach(() => {
    resetAiStore();
    vi.mocked(streamAiRequest).mockReset();
  });

  it('streams deltas and stores a proposal from a send', async () => {
    vi.mocked(streamAiRequest).mockImplementation(async (_request, handlers) => {
      handlers.onMeta?.({
        requestId: 'r1',
        model: 'm',
        targetMode: 'element',
        targetTag: 'b',
        contextBadges: ['lock'],
      });
      handlers.onDelta?.('正在');
      handlers.onDelta?.('分析');
      handlers.onProposal?.(PROPOSAL);
      handlers.onDone?.({
        status: 'succeeded',
        usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
        durationMs: 12,
      });
    });

    await useAiStore.getState().send(REQUEST);
    const state = useAiStore.getState();
    expect(state.phase).toBe('proposal');
    expect(state.deltaText).toBe('正在分析');
    expect(state.proposal?.patchedXml).toContain('brave');
    expect(state.verification?.wellFormed).toBe(true);
    expect(state.meta?.requestId).toBe('r1');
    expect(state.messages.at(-1)?.content).toBe('正在分析');
    expect(state.done?.status).toBe('succeeded');
  });

  it('surfaces stream errors', async () => {
    vi.mocked(streamAiRequest).mockRejectedValue(new Error('上游模型超时'));
    await useAiStore.getState().send(REQUEST);
    expect(useAiStore.getState().phase).toBe('error');
    expect(useAiStore.getState().error).toBe('上游模型超时');
  });

  it('cancels an in-flight request and returns to idle', async () => {
    let receivedSignal: AbortSignal | undefined;
    vi.mocked(streamAiRequest).mockImplementation(
      (_request, _handlers, signal) =>
        new Promise((_resolve, reject) => {
          receivedSignal = signal;
          signal?.addEventListener('abort', () => {
            const error = new Error('AI 请求已取消');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    );

    const pending = useAiStore.getState().send(REQUEST);
    await Promise.resolve();
    expect(useAiStore.getState().phase).toBe('streaming');
    useAiStore.getState().cancel();
    await pending;
    expect(receivedSignal?.aborted).toBe(true);
    expect(useAiStore.getState().phase).toBe('idle');
  });

  it('dismissing a proposal clears its original XML payload', () => {
    useAiStore.setState({
      proposal: PROPOSAL,
      verification: PROPOSAL.verification,
      applied: true,
      phase: 'proposal',
    });
    useAiStore.getState().dismissProposal();
    const state = useAiStore.getState();
    expect(state.proposal).toBeNull();
    expect(state.verification).toBeNull();
    expect(state.applied).toBe(false);
    expect(state.phase).toBe('idle');
  });

  it('exposes the inspector tab selector from the contract', () => {
    expect(useAiStore.getState().tab).toBe('chat');
    useAiStore.getState().setTab('settings');
    expect(useAiStore.getState().tab).toBe('settings');
  });
});

describe('Phase 6 AI buffer application', () => {
  const tab = (path: string, xml: string, title: string): OpenEditorTab => ({
    path,
    fileName: path.split('/').at(-1) ?? path,
    title,
    kind: 'topic' as const,
    docType: 'concept' as const,
    baselineXml: xml,
    xml,
    mode: 'source' as const,
    xmlError: null,
    switchBlockedReason: null,
    visualReloadToken: 0,
  });

  it('applies patched XML to the target tab only and clears its XML error', () => {
    const first = tab('topics/intro.dita', TOPIC_XML, 'Intro');
    const second = tab('topics/other.dita', TOPIC_XML.replace('Intro', 'Other'), 'Other');
    first.xmlError = {
      line: 3,
      column: 1,
      offset: 40,
      message: 'unexpected token',
    };
    first.switchBlockedReason = 'XML 格式错误';
    const refresh = vi.fn(async () => undefined);
    useEditorStore.setState({
      workspaceMode: 'memory',
      openTabs: [first, second],
      activeTabPath: first.path,
      refreshDocumentOverlay: refresh,
    });

    const patched = TOPIC_XML.replace('Intro', 'Welcome');
    const applied = useEditorStore
      .getState()
      .applyAiPatchedXml(first.path, patched);
    const tabs = useEditorStore.getState().openTabs;

    expect(applied).toBe(true);
    expect(tabs[0]?.xml).toBe(patched);
    expect(tabs[0]?.title).toBe('Welcome');
    expect(tabs[0]?.xmlError).toBeNull();
    expect(tabs[0]?.switchBlockedReason).toBeNull();
    expect(tabs[1]?.xml).toBe(second.xml);
    expect(tabs[1]?.xmlError).toBeNull();
    expect(tabs[0]?.baselineXml).toBe(TOPIC_XML);
    expect(refresh).toHaveBeenCalledWith(first.path, patched);
  });

  it('keeps the live ProseMirror history when the visual editor already applied the patch', () => {
    const first = tab('topics/intro.dita', TOPIC_XML, 'Intro');
    first.mode = 'visual';
    first.visualReloadToken = 7;
    useEditorStore.setState({
      workspaceMode: 'memory',
      openTabs: [first],
      activeTabPath: first.path,
      refreshDocumentOverlay: vi.fn(async () => undefined),
    });

    const patched = TOPIC_XML.replace('Intro', 'Welcome');
    useEditorStore
      .getState()
      .applyAiPatchedXml(first.path, patched, { skipVisualReload: true });
    const afterSkip = useEditorStore.getState().openTabs[0];
    expect(afterSkip?.xml).toBe(patched);
    expect(afterSkip?.visualReloadToken).toBe(7);

    useEditorStore.getState().applyAiPatchedXml(first.path, patched);
    expect(useEditorStore.getState().openTabs[0]?.visualReloadToken).toBe(8);
  });

  it('records a malformed patch as an XML error without touching another tab', () => {
    const first = tab('topics/intro.dita', TOPIC_XML, 'Intro');
    const second = tab('topics/other.dita', TOPIC_XML.replace('Intro', 'Other'), 'Other');
    useEditorStore.setState({
      workspaceMode: 'memory',
      openTabs: [first, second],
      activeTabPath: first.path,
      refreshDocumentOverlay: vi.fn(async () => undefined),
    });

    const applied = useEditorStore
      .getState()
      .applyAiPatchedXml(first.path, '<topic><title>broken</topic>');
    const tabs = useEditorStore.getState().openTabs;
    expect(applied).toBe(true);
    expect(tabs[0]?.xml).toBe('<topic><title>broken</topic>');
    expect(tabs[0]?.xmlError).not.toBeNull();
    expect(tabs[1]?.xml).toBe(second.xml);
  });
});

describe('AI target scope (full topic authoring)', () => {
  it('maps the document scope to full-document regardless of the live selection', () => {
    expect(resolveScopeTarget('document', [{ mode: 'element', elementPath: [3, 1] }])).toEqual({
      mode: 'full-document',
    });
    expect(resolveScopeTarget('document', [null, undefined])).toEqual({ mode: 'full-document' });
  });

  it('keeps the fragment scope on the first available target', () => {
    const element = { mode: 'element' as const, elementPath: [3, 1] };
    const line = { mode: 'line-window' as const, line: 12 };
    expect(resolveScopeTarget('fragment', [null, element, line])).toEqual(element);
    expect(resolveScopeTarget('fragment', [element, line])).toEqual(element);
  });

  it('degrades to full-document when no fragment target can be resolved', () => {
    expect(resolveScopeTarget('fragment', [null, undefined])).toEqual({ mode: 'full-document' });
  });

  it('labels both scopes for the panel toggle in every locale', () => {
    // Phase 8: scope labels are message keys resolved at render time, not baked-in Chinese.
    expect(translate('zh-CN', AI_TARGET_SCOPE_LABELS.document)).toBe('整篇 Topic');
    expect(translate('zh-CN', AI_TARGET_SCOPE_LABELS.fragment)).toBe('片段');
    expect(translate('en', AI_TARGET_SCOPE_LABELS.document)).toBe('Full Topic');
    expect(translate('en', AI_TARGET_SCOPE_LABELS.fragment)).toBe('Fragment');
  });
});

describe('Phase 14 diagnostic fix window (WEB-5)', () => {
  // A `<step>` whose `<info>` block spans several lines: the validator points at the child, but the
  // structural cause (duplicate/illegal sibling) lives on the container.
  const TASK_XML = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">',
    '<task id="t"><title>T</title>',
    '<taskbody>',
    '<steps>',
    '<step>',
    '<cmd>Run</cmd>',
    '<info>',
    '<p>one</p>',
    '<p>two</p>',
    '</info>',
    '</step>',
    '</steps>',
    '</taskbody>',
    '</task>',
  ].join('\n');

  it('expands a structure diagnostic to the enclosing <step>', () => {
    expect(buildDiagnosticFixTarget(TASK_XML, 8, 1, 8, { source: 'structure' })).toEqual({
      mode: 'line-window',
      line: 6,
      column: 1,
      lineEnd: 12,
    });
  });

  it('treats DITA-OT content-model diagnostics the same as the TS structural indexer', () => {
    expect(buildDiagnosticFixTarget(TASK_XML, 8, 1, 8, { source: 'dita-ot' })).toEqual({
      mode: 'line-window',
      line: 6,
      column: 1,
      lineEnd: 12,
    });
  });

  it('keeps the plain one-level window for non-structure sources', () => {
    expect(buildDiagnosticFixTarget(TASK_XML, 8, 1, 8)).toEqual({
      mode: 'line-window',
      line: 8,
      column: 1,
      lineEnd: 11,
    });
    expect(buildDiagnosticFixTarget(TASK_XML, 8, 1, 8, { source: 'xml' })).toEqual({
      mode: 'line-window',
      line: 8,
      column: 1,
      lineEnd: 11,
    });
  });
});

describe('Phase 14 AI apply closure (WEB-6..WEB-11)', () => {
  const WRITER: IdentityUser = {
    id: 'u-writer-1',
    displayName: '林知远',
    initials: '林',
    email: 'lin@dita.local',
    color: '#0f766e',
    role: 'writer',
  };
  const VIEWER: IdentityUser = { ...WRITER, id: 'u-viewer-1', role: 'viewer' };
  const TARGET = 'topics/intro.dita';
  const OTHER = 'topics/task-body.dita';
  const PATCHED = PROPOSAL.patchedXml;

  const lock = (filePath: string, user: IdentityUser): FileLock => ({
    id: `lock-${filePath}`,
    projectId: 'manual-1',
    branch: 'main',
    filePath,
    userId: user.id,
    userName: user.displayName,
    userColor: user.color,
    userRole: user.role,
    lockedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    expired: false,
  });

  const tabOf = (path: string, xml: string): OpenEditorTab => ({
    path,
    fileName: path.split('/').at(-1) ?? path,
    title: path,
    kind: 'topic' as const,
    docType: 'concept' as const,
    baselineXml: xml,
    xml,
    mode: 'source' as const,
    xmlError: null,
    switchBlockedReason: null,
    visualReloadToken: 0,
  });

  const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
    translate('zh-CN', key, params);

  interface Harness {
    order: string[];
    checkoutFile: ReturnType<typeof vi.fn>;
    saveFile: ReturnType<typeof vi.fn>;
    writeBuffer: ReturnType<typeof vi.fn>;
    setSourceReplacementXml: ReturnType<typeof vi.fn>;
    announce: ReturnType<typeof vi.fn>;
    closeDiff: ReturnType<typeof vi.fn>;
    refreshAll: ReturnType<typeof vi.fn>;
    run: (options?: {
      workspaceMode?: 'api' | 'memory';
      filePath?: string | null;
      visualApplied?: boolean;
    }) => Promise<ReturnType<typeof applyAiProposal> extends Promise<infer T> ? T : never>;
  }

  const harness = (options: {
    user: IdentityUser;
    locks: FileLock[];
    openTabs: OpenEditorTab[];
    activeTabPath: string | null;
    checkout?: unknown;
    save?: boolean;
    lastSaveFailures?: { path: string; message: string }[];
  }): Harness => {
    const order: string[] = [];
    const checkoutFile = vi.fn(async (path: string) => {
      order.push('checkout');
      return options.checkout === undefined ? { filePath: path } : options.checkout;
    });
    const saveFile = vi.fn(async () => {
      order.push('save');
      return options.save ?? true;
    });
    const refreshAll = vi.fn(async () => {
      order.push('refresh');
    });
    const writeBuffer = vi.fn(() => {
      order.push('write');
      return { visualApplied: false, syncSource: true };
    });
    const setSourceReplacementXml = vi.fn();
    const announce = vi.fn();
    const closeDiff = vi.fn();

    useGitStore.setState({
      currentUser: options.user,
      locks: options.locks,
      refreshAll,
    });
    useEditorStore.setState({
      workspaceMode: 'api',
      openTabs: options.openTabs,
      activeTabPath: options.activeTabPath,
      mapBuffers: {},
      saveFile,
      lastSaveFailures: options.lastSaveFailures,
      refreshDocumentOverlay: vi.fn(async () => undefined),
    });
    useAiStore.setState({ proposal: PROPOSAL, applied: false, applyOutcome: null });

    return {
      order,
      checkoutFile,
      saveFile,
      writeBuffer,
      setSourceReplacementXml,
      announce,
      closeDiff,
      refreshAll,
      run: (runOptions = {}) =>
        applyAiProposal({
          patchedXml: PATCHED,
          workspaceMode: runOptions.workspaceMode ?? 'api',
          filePath: runOptions.filePath ?? null,
          writeBuffer: writeBuffer as unknown as (
            filePath: string,
            patchedXml: string,
          ) => { visualApplied: boolean; syncSource: boolean },
          setSourceReplacementXml,
          checkoutFile: checkoutFile as unknown as (path: string) => Promise<unknown>,
          announce,
          t,
          closeDiff,
        }),
    };
  };

  beforeEach(() => {
    resetAiStore();
    useAiStore.setState({ proposal: PROPOSAL, applied: false, applyOutcome: null });
  });

  it('WEB-6: checks out, writes one undoable buffer transaction, then saves the draft', async () => {
    const h = harness({
      user: WRITER,
      locks: [],
      openTabs: [tabOf(TARGET, TOPIC_XML)],
      activeTabPath: TARGET,
    });

    const outcome = await h.run();

    expect(h.order).toEqual(['checkout', 'write', 'save', 'refresh']);
    expect(h.checkoutFile).toHaveBeenCalledWith(TARGET);
    expect(h.saveFile).toHaveBeenCalledTimes(1);
    expect(h.refreshAll).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      status: 'saved-draft',
      checkedOutAutomatically: true,
      filePath: TARGET,
    });
    expect(useEditorStore.getState().openTabs[0]?.xml).toBe(PATCHED);
    expect(useAiStore.getState().applied).toBe(true);
    expect(useAiStore.getState().applyOutcome).toEqual(outcome);
    expect(h.closeDiff).toHaveBeenCalledTimes(1);
    expect(h.setSourceReplacementXml).toHaveBeenCalledWith(PATCHED);
    expect(h.announce).toHaveBeenCalledWith(t('app.aiAppliedCheckedOutDraft'));
  });

  it('WEB-7: skips the check-out when I already hold the lock', async () => {
    const h = harness({
      user: WRITER,
      locks: [lock(TARGET, WRITER)],
      openTabs: [tabOf(TARGET, TOPIC_XML)],
      activeTabPath: TARGET,
    });

    const outcome = await h.run();

    expect(h.order).toEqual(['write', 'save', 'refresh']);
    expect(h.checkoutFile).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ status: 'saved-draft', checkedOutAutomatically: false });
    expect(h.announce).toHaveBeenCalledWith(t('app.aiAppliedSavedDraft'));
  });

  it('WEB-8: aborts untouched when the check-out is refused', async () => {
    const h = harness({
      user: WRITER,
      locks: [],
      openTabs: [tabOf(TARGET, TOPIC_XML)],
      activeTabPath: TARGET,
      checkout: null,
    });

    const outcome = await h.run();

    expect(outcome).toBeNull();
    expect(h.writeBuffer).not.toHaveBeenCalled();
    expect(h.saveFile).not.toHaveBeenCalled();
    expect(useEditorStore.getState().openTabs[0]?.xml).toBe(TOPIC_XML);
    expect(useAiStore.getState().applied).toBe(false);
    expect(useAiStore.getState().applyOutcome).toBeNull();
    expect(h.announce).toHaveBeenCalledWith(t('app.aiCheckoutFailed'));
  });

  it('WEB-9: keeps the fix in the buffer and reports a failed draft save', async () => {
    const h = harness({
      user: WRITER,
      locks: [],
      openTabs: [tabOf(TARGET, TOPIC_XML)],
      activeTabPath: TARGET,
      save: false,
      lastSaveFailures: [{ path: TARGET, message: '磁盘只读' }],
    });

    const outcome = await h.run();

    expect(outcome).toEqual({
      status: 'applied-unsaved',
      checkedOutAutomatically: true,
      filePath: TARGET,
      saveError: '磁盘只读',
    });
    expect(useEditorStore.getState().openTabs[0]?.xml).toBe(PATCHED);
    expect(useAiStore.getState().applied).toBe(true);
    expect(h.announce).toHaveBeenCalledWith(t('app.aiAppliedSaveFailed', { message: '磁盘只读' }));
  });

  it('WEB-10: a viewer never checks out, writes or saves', async () => {
    const h = harness({
      user: VIEWER,
      locks: [lock(TARGET, WRITER)],
      openTabs: [tabOf(TARGET, TOPIC_XML)],
      activeTabPath: TARGET,
    });

    const outcome = await h.run();

    expect(outcome).toBeNull();
    expect(h.checkoutFile).not.toHaveBeenCalled();
    expect(h.writeBuffer).not.toHaveBeenCalled();
    expect(h.saveFile).not.toHaveBeenCalled();
    expect(useEditorStore.getState().openTabs[0]?.xml).toBe(TOPIC_XML);
    expect(h.announce).toHaveBeenCalledWith(t('app.aiPreviewOnly'));
  });

  it('WEB-11: resolves the lock state of the file the patch targets, not the previous tab', async () => {
    // The Problems panel jumped from my locked topic to another topic; the apply mode baked into the
    // hook was computed for the previous tab, so it must be recomputed for the new target.
    const h = harness({
      user: WRITER,
      locks: [lock(OTHER, WRITER)],
      openTabs: [tabOf(OTHER, TOPIC_XML), tabOf(TARGET, TOPIC_XML)],
      activeTabPath: TARGET,
    });

    const outcome = await h.run({ filePath: TARGET });

    expect(h.checkoutFile).toHaveBeenCalledWith(TARGET);
    expect(h.checkoutFile).not.toHaveBeenCalledWith(OTHER);
    expect(h.saveFile).toHaveBeenCalledWith(TARGET);
    expect(outcome).toMatchObject({
      status: 'saved-draft',
      checkedOutAutomatically: true,
      filePath: TARGET,
    });
  });

  it('applies in memory mode without any check-out or draft save', async () => {
    const h = harness({
      user: WRITER,
      locks: [],
      openTabs: [tabOf(TARGET, TOPIC_XML)],
      activeTabPath: TARGET,
    });

    const outcome = await h.run({ workspaceMode: 'memory' });

    expect(h.order).toEqual(['write']);
    expect(outcome).toEqual({
      status: 'saved-draft',
      checkedOutAutomatically: false,
      filePath: TARGET,
    });
    expect(h.announce).toHaveBeenCalledWith(t('app.aiApplied'));
  });
});

describe('AI diff dialog layout', () => {
  it('clamps the merge view to the dialog body instead of overflowing the footer', () => {
    // Without `h-full` the CodeMirror MergeView falls back to its content height inside the
    // dialog's block wrapper and painted over "应用到编辑器", making the button unclickable.
    const markup = renderToStaticMarkup(
      createElement(DiffViewer, {
        oldText: '<concept><title>a</title></concept>',
        newText: '<concept><title>b</title></concept>',
        fromLabel: '缓冲区',
        toLabel: 'AI 补丁',
      }),
    );
    expect(markup).toContain('h-full');
    expect(markup).toContain('flex-1 flex-col overflow-hidden');
  });
});
