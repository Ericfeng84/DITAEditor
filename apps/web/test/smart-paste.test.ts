// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EditorState, NodeSelection, Selection, TextSelection, type Command } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';
import { EditorView } from 'prosemirror-view';
import { history, undo } from 'prosemirror-history';
import { Slice, type Node as PMNode } from 'prosemirror-model';
import { getPmNodeTagName, pmDocToXml, xmlToPmDoc } from '@dita/core';
import {
  createSmartPastePlugin,
  dataUriToFile,
  extractSmartPasteContext,
  pasteFromClipboardAtPos,
  readSystemClipboardPayload,
  type SmartPasteAppliedInfo,
  type SmartPastePluginOptions,
} from '../src/editor/visual/smart-paste-plugin.js';
import { SmartPasteToast } from '../src/editor/visual/SmartPasteToast.js';
import { selectNodeAtPos, selectTagPillNode } from '../src/editor/visual/commands/node-edit-commands.js';
import {
  escapeInlineNode,
  escapeInlineNodeBackward,
  escapeInlineNodeForward,
} from '../src/editor/visual/commands/inline-boundary-commands.js';
import {
  gapFocusSelectionAt,
  isValidGapCursor,
} from '../src/editor/visual/gap-cursor-utils.js';

/**
 * Phase 25 Stage 2 — Smart Paste web wiring.
 *
 * These tests cover the ProseMirror side of the engine: XML→PM insertion, the single-step undo
 * contract, the "switch to plain text" escape hatch, Track Changes coordination, and the toast.
 */

const TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="t1"><title>T</title><body><p>Hello</p><p>World</p></body></topic>`;

const TASK_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">
<task id="t1"><title>T</title><taskbody><steps><step><cmd>Existing</cmd></step></steps></taskbody></task>`;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

interface FakeClipboard {
  html?: string;
  plainText?: string;
  files?: File[];
}

function makeClipboardEvent(init: FakeClipboard): { event: ClipboardEvent; prevented: () => boolean } {
  let prevented = false;
  const files = init.files ?? [];
  const clipboardData = {
    getData(type: string): string {
      if (type === 'text/html') return init.html ?? '';
      if (type === 'text/plain') return init.plainText ?? '';
      return '';
    },
    files: { length: files.length, item: (index: number) => files[index] ?? null },
    items: [],
  } as unknown as DataTransfer;
  const event = {
    clipboardData,
    preventDefault(): void {
      prevented = true;
    },
  } as unknown as ClipboardEvent;
  return { event, prevented: () => prevented };
}

/** Position of the last child of the node whose DITA tag is `tag`. */
function lastChildPos(doc: PMNode, tag: string): number {
  let containerPos: number | null = null;
  let lastChildOffset = 0;
  doc.descendants((node, pos) => {
    if (containerPos !== null) return false;
    if (getPmNodeTagName(node) === tag) {
      containerPos = pos;
      let offset = 0;
      node.forEach((child) => {
        lastChildOffset = offset;
        offset += child.nodeSize;
      });
      return false;
    }
    return true;
  });
  if (containerPos === null) throw new Error(`node not found: <${tag}>`);
  return containerPos + 1 + lastChildOffset;
}

/** Position just after `needle` inside the first text node that contains it. */
function textPosAfter(doc: PMNode, needle: string): number {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null || !node.isText || !node.text) return true;
    const index = node.text.indexOf(needle);
    if (index === -1) return true;
    found = pos + index + needle.length;
    return false;
  });
  if (found === null) throw new Error(`text not found: ${needle}`);
  return found;
}

interface Harness {
  view: EditorView;
  plugin: ReturnType<typeof createSmartPastePlugin>;
  applied: SmartPasteAppliedInfo[];
  bypasses: number;
  uploads: File[];
  destroy: () => void;
}

function createHarness(
  xml: string,
  selection: (doc: PMNode) => Selection,
  overrides: Partial<SmartPastePluginOptions> = {},
): Harness {
  const doc = xmlToPmDoc(xml).pmDoc;
  const applied: SmartPasteAppliedInfo[] = [];
  let bypasses = 0;
  const uploads: File[] = [];

  const plugin = createSmartPastePlugin({
    isReadOnly: () => false,
    isTrackChangesActive: () => false,
    onStructuralBypass: () => {
      bypasses += 1;
    },
    onSmartPasteApplied: (info) => applied.push(info),
    ...overrides,
  });

  const state = EditorState.create({
    doc,
    plugins: [history(), plugin],
    selection: selection(doc),
  });
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const view = new EditorView(mount, { state });

  return {
    view,
    plugin,
    applied,
    uploads,
    get bypasses() {
      return bypasses;
    },
    destroy: () => {
      view.destroy();
      mount.remove();
    },
  };
}

function paste(harness: Harness, init: FakeClipboard): boolean {
  const { event } = makeClipboardEvent(init);
  const handler = harness.plugin.props.handlePaste;
  if (!handler) throw new Error('handlePaste prop missing');
  return handler.call(harness.plugin, harness.view, event, Slice.empty) === true;
}

/** The plugin dispatches inside an async IIFE; let the microtask queue drain. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function currentXml(harness: Harness): string {
  return pmDocToXml(harness.view.state.doc);
}

/* -------------------------------------------------------------------------- */

describe('smart-paste-plugin — context extraction', () => {
  let harness: Harness | null = null;
  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  it('reports the enclosing DITA tag, ancestors and topic root', () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      TextSelection.create(doc, textPosAfter(doc, 'Hello')),
    );
    const context = extractSmartPasteContext(harness.view.state);
    expect(context.parentTag).toBe('p');
    expect(context.ancestorTags).toContain('body');
    expect(context.topicRootTag).toBe('topic');
    expect(context.preserveWhitespace).toBe(false);
  });

  it('resolves the task content model inside a <task> topic', () => {
    harness = createHarness(TASK_XML, (doc) =>
      TextSelection.create(doc, textPosAfter(doc, 'Existing')),
    );
    const context = extractSmartPasteContext(harness.view.state);
    expect(context.topicRootTag).toBe('task');
    expect(context.parentTag).toBe('cmd');
    expect(context.taskModel).toBeDefined();
  });
});

describe('smart-paste-plugin — insertion', () => {
  let harness: Harness | null = null;
  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  it('converts clipboard HTML into schema-valid DITA nodes in one transaction', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      NodeSelection.create(doc, lastChildPos(doc, 'body')),
    );
    const handled = paste(harness, {
      html: '<h2>Install</h2><p>Run the installer.</p><ul><li>Step one</li></ul>',
      plainText: 'Install\nRun the installer.\nStep one',
    });
    expect(handled).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml).toContain('<section>');
    expect(xml).toContain('<title>Install</title>');
    expect(xml).toContain('<p>Run the installer.</p>');
    expect(xml).toContain('<ul>');
    expect(xml).toContain('<li>Step one</li>');
    // The original content and the lossless preamble survive.
    expect(xml).toContain('<p>Hello</p>');
    expect(xml).toContain('<!DOCTYPE topic PUBLIC');
    expect(harness.applied).toHaveLength(1);
    expect(harness.applied[0]?.stats.lists).toBe(1);
  });

  it('flattens to inline nodes when the caret sits inside a text-only container', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      TextSelection.create(doc, textPosAfter(doc, 'Hello')),
    );
    const handled = paste(harness, {
      html: '<p>See <strong>docs</strong> at <a href="https://example.com">example</a></p>',
      plainText: 'See docs at example',
    });
    expect(handled).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml).toContain('<b>docs</b>');
    expect(xml).toContain('<xref href="https://example.com" format="html" scope="external">');
    // No block element may appear inside `<p>`'s inline run.
    expect(xml).not.toMatch(/<p>[^<]*<p>/);
  });

  it('converts Markdown clipboard text', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      NodeSelection.create(doc, lastChildPos(doc, 'body')),
    );
    const handled = paste(harness, { plainText: '## Notes\n\n- alpha\n- beta\n' });
    expect(handled).toBe(true);
    await flush();
    expect(currentXml(harness)).toContain('<title>Notes</title>');
    expect(currentXml(harness)).toContain('<li>alpha</li>');
    expect(harness.applied[0]?.sourceKind).toBe('markdown');
  });

  it('ignores ordinary prose so the default ProseMirror paste keeps running', () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      TextSelection.create(doc, textPosAfter(doc, 'Hello')),
    );
    expect(paste(harness, { plainText: 'just a plain sentence with no structure' })).toBe(false);
    expect(harness.applied).toHaveLength(0);
  });

  it('is a no-op in a read-only editor', () => {
    harness = createHarness(
      TOPIC_XML,
      (doc) => NodeSelection.create(doc, lastChildPos(doc, 'body')),
      { isReadOnly: () => true },
    );
    expect(paste(harness, { html: '<p>x</p>', plainText: 'x' })).toBe(false);
    expect(currentXml(harness)).toContain('<p>Hello</p>');
  });

  it('uploads a clipboard image and rewrites the placeholder href', async () => {
    const png = new File([new Uint8Array([1, 2, 3, 4])], 'shot.png', { type: 'image/png' });
    const uploads: File[] = [];
    harness = createHarness(
      TOPIC_XML,
      (doc) => NodeSelection.create(doc, lastChildPos(doc, 'body')),
      {
        getUploadImage: () => async (file: File) => {
          uploads.push(file);
          return { relativeHref: '../images/shot.png' };
        },
      },
    );
    const handled = paste(harness, { files: [png] });
    expect(handled).toBe(true);
    await flush();

    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.name).toBe('shot.png');
    const xml = currentXml(harness);
    expect(xml).toContain('href="../images/shot.png"');
    expect(xml).not.toContain('__SMART_PASTE_IMG_');
  });

  it('keeps a data: URI inline when no uploader is wired (offline memory mode)', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      NodeSelection.create(doc, lastChildPos(doc, 'body')),
    );
    const handled = paste(harness, {
      html: '<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="dot"></p>',
      plainText: '',
    });
    expect(handled).toBe(true);
    await flush();
    expect(currentXml(harness)).toContain('data:image/png;base64,iVBORw0KGgo=');
  });

  it('never downloads an external image and reports the warning instead', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      NodeSelection.create(doc, lastChildPos(doc, 'body')),
    );
    const handled = paste(harness, {
      html: '<p><img src="https://cdn.example.com/a.png" alt="remote"></p>',
      plainText: '',
    });
    expect(handled).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml).toContain('scope="external"');
    expect(xml).toContain('https://cdn.example.com/a.png');
    expect(harness.applied[0]?.externalImageCount).toBe(1);
    expect(harness.applied[0]?.warnings.map((w) => w.code)).toContain('external-image');
  });

  it('inserts raw text for Cmd/Ctrl+Shift+V', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      NodeSelection.create(doc, lastChildPos(doc, 'body')),
    );
    const keyHandler = harness.plugin.props.handleKeyDown;
    if (!keyHandler) throw new Error('handleKeyDown prop missing');
    keyHandler.call(harness.plugin, harness.view, {
      metaKey: true,
      shiftKey: true,
      key: 'v',
      preventDefault: () => {},
    } as unknown as KeyboardEvent);

    expect(paste(harness, { html: '<h2>Nope</h2>', plainText: '## raw text' })).toBe(true);
    await flush();
    expect(currentXml(harness)).toContain('## raw text');
    expect(currentXml(harness)).not.toContain('<title>Nope</title>');
  });
});

describe('smart-paste-plugin — undo contract', () => {
  let harness: Harness | null = null;
  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  it('reverts the whole conversion with a single undo step', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      NodeSelection.create(doc, lastChildPos(doc, 'body')),
    );
    const before = currentXml(harness);
    paste(harness, {
      html: '<h2>Install</h2><p>Run it.</p><ul><li>one</li><li>two</li></ul>',
      plainText: 'Install\nRun it.\none\ntwo',
    });
    await flush();
    expect(currentXml(harness)).toContain('<ul>');

    expect(undo(harness.view.state, harness.view.dispatch)).toBe(true);
    expect(currentXml(harness)).toBe(before);
  });

  it('switches to plain text in one undoable step', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      NodeSelection.create(doc, lastChildPos(doc, 'body')),
    );
    paste(harness, {
      html: '<h2>Install</h2><p>Run it.</p>',
      plainText: 'Install Run it.',
    });
    await flush();

    const info = harness.applied[0];
    expect(info).toBeDefined();
    const smartXml = currentXml(harness);
    expect(smartXml).toContain('<section>');

    act(() => info?.undoToPlainText());
    const plainXml = currentXml(harness);
    expect(plainXml).toContain('Install Run it.');
    expect(plainXml).not.toContain('<section>');

    // …and that switch is itself a single undo step back to the converted content.
    expect(undo(harness.view.state, harness.view.dispatch)).toBe(true);
    expect(currentXml(harness)).toBe(smartXml);
  });

  it('reverts a heading + list + table + inline image paste without stray characters', async () => {
    harness = createHarness(
      TOPIC_XML,
      (doc) => NodeSelection.create(doc, lastChildPos(doc, 'body')),
      { getUploadImage: () => async () => ({ relativeHref: 'images/smart-paste-1.png' }) },
    );
    const html = [
      '<h2>Escalation checklist</h2>',
      '<p>Confirm the alert fired in production. <img src="data:image/png;base64,iVBORw0KGgo=" alt="topology"> Page the on-call engineer.</p>',
      '<ul><li>Stage</li><li>Owner</li></ul>',
      '<table><thead><tr><th colspan="2">Rotation</th></tr></thead>',
      '<tbody><tr><td>On-call rotation</td><td>Escalate after 15 minutes</td></tr>',
      '<tr><td>Service team</td><td>Platform team</td></tr></tbody></table>',
    ].join('');
    const plainText = [
      'Escalation checklist',
      'Confirm the alert fired in production. Page the on-call engineer.',
      'Stage',
      'Owner',
      'On-call rotation Escalate after 15 minutes',
      'Service team Platform team',
    ].join('\n');

    paste(harness, { html, plainText });
    await flush();

    const info = harness.applied[0];
    expect(info).toBeDefined();
    // The inline `<img>` inside `<p>` is counted, so the toast cannot claim "0 image(s)".
    expect(info?.stats.images).toBe(1);
    const smartXml = currentXml(harness);
    expect(smartXml).toContain('images/smart-paste-1.png');
    expect(smartXml).toContain('<table>');
    expect(smartXml).toContain('<ul>');

    act(() => info?.undoToPlainText());
    const plainXml = currentXml(harness);
    // Phase 25 QA defect: a stale `insertedTo` left a two-character prefix (`EsEscalation`).
    expect(plainXml).not.toContain('EsEscalation');
    expect(plainXml).not.toMatch(/<p>Es[A-Z]/);
    // The converted structure is fully gone — no heading section, list, table or image.
    expect(plainXml).not.toContain('<section>');
    expect(plainXml).not.toContain('<table>');
    expect(plainXml).not.toContain('<ul>');
    expect(plainXml).not.toContain('<image');
    expect(plainXml).not.toContain('images/smart-paste-1.png');
    // Every pasted line becomes its own paragraph instead of one mashed paragraph.
    expect(plainXml).toContain('<p>Escalation checklist</p>');
    expect(plainXml).toContain(
      '<p>Confirm the alert fired in production. Page the on-call engineer.</p>',
    );
    expect(plainXml).toContain('<p>Stage</p>');
    expect(plainXml).toContain('<p>Owner</p>');
    expect(plainXml).toContain('<p>On-call rotation Escalate after 15 minutes</p>');
    expect(plainXml).toContain('<p>Service team Platform team</p>');
    // …while the untouched part of the document survives verbatim (the selection's paragraph,
    // `<p>World</p>`, is the one the paste replaced, so the plain text stands in for it).
    expect(plainXml).toContain('<p>Hello</p>');
    expect(plainXml).not.toContain('World');

    // The switch is one undo step back to the smart-pasted document.
    expect(undo(harness.view.state, harness.view.dispatch)).toBe(true);
    expect(currentXml(harness)).toBe(smartXml);
  });

  it('splits a multi-line revert into paragraphs when the caret sits inside a <p>', async () => {
    harness = createHarness(
      TOPIC_XML,
      (doc) => TextSelection.create(doc, textPosAfter(doc, 'Hello')),
      { getUploadImage: () => async () => ({ relativeHref: 'images/smart-paste-1.png' }) },
    );
    const html = [
      '<h2>Escalation checklist</h2>',
      '<p>Confirm the alert fired in production. <img src="data:image/png;base64,iVBORw0KGgo=" alt="topology"> Page the on-call engineer.</p>',
      '<ul><li>Stage</li><li>Owner</li></ul>',
      '<table><thead><tr><th colspan="2">Rotation</th></tr></thead>',
      '<tbody><tr><td>On-call rotation</td><td>Escalate after 15 minutes</td></tr></tbody></table>',
    ].join('');
    // Tabs come straight out of a Word / spreadsheet clipboard.
    const plainText = [
      'Escalation\tchecklist',
      'Confirm the alert fired in production.',
      '\tStage',
      'Owner',
    ].join('\n');

    paste(harness, { html, plainText });
    await flush();

    const info = harness.applied[0];
    expect(info).toBeDefined();
    const smartXml = currentXml(harness);
    // A block-structured payload promotes out of `<p>` into the enclosing container, so the
    // paragraph itself stays put and the real blocks land around it.
    expect(smartXml).toContain('<p>Hello</p>');
    expect(smartXml).toContain('images/smart-paste-1.png');

    act(() => info?.undoToPlainText());
    const plainXml = currentXml(harness);
    // A `<p>` has `inlineContent`, so the split must be decided by the *enclosing* body — not by
    // the paragraph — otherwise every line collapses into one mangled paragraph.
    expect(plainXml).not.toContain('\t');
    expect(plainXml).not.toContain('EsEscalation');
    expect(plainXml).toContain('<p>Hello</p>');
    expect(plainXml).toContain('<p>Escalation checklist</p>');
    expect(plainXml).toContain('<p>Confirm the alert fired in production.</p>');
    expect(plainXml).toContain('<p>Stage</p>');
    expect(plainXml).toContain('<p>Owner</p>');
    // One paragraph per line plus `<p>Hello</p>` and the untouched `<p>World</p>` — no empty
    // leading/trailing paragraph is created by the split.
    expect((plainXml.match(/<p>/g) ?? []).length).toBe(6);
    expect(plainXml).not.toContain('<p></p>');
    expect(plainXml).not.toContain('<section>');
    expect(plainXml).not.toContain('<table>');
    expect(plainXml).not.toContain('<ul>');

    expect(undo(harness.view.state, harness.view.dispatch)).toBe(true);
    expect(currentXml(harness)).toBe(smartXml);
  });

  it('leaves later edits untouched when switching to plain text after a divergent edit', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      NodeSelection.create(doc, lastChildPos(doc, 'body')),
    );
    paste(harness, { html: '<h2>Install</h2><p>Run it.</p>', plainText: 'Install Run it.' });
    await flush();
    const info = harness.applied[0];
    expect(info).toBeDefined();

    act(() => {
      const view = harness!.view;
      view.dispatch(
        view.state.tr.insertText(' edited', textPosAfter(view.state.doc, 'Run it.')),
      );
    });
    const editedXml = currentXml(harness);
    expect(editedXml).toContain('Run it. edited');

    act(() => info?.undoToPlainText());
    // The recorded coordinates no longer describe this document, so the revert must be a no-op.
    expect(currentXml(harness)).toBe(editedXml);
  });

  it('keeps clipboard line breaks verbatim inside a whitespace-preserving codeblock', async () => {
    const codeXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="t1"><title>T</title><body><codeblock>let a = 1;</codeblock></body></topic>`;
    harness = createHarness(codeXml, (doc) =>
      TextSelection.create(doc, textPosAfter(doc, 'let a = 1;')),
    );
    // Markdown-ish text makes the plugin intercept the paste; the codeblock forces `plain` mode.
    const rawPlainText = '- alpha\n  - beta';
    paste(harness, { plainText: rawPlainText });
    await flush();
    const info = harness.applied[0];
    expect(info).toBeDefined();

    act(() => info?.undoToPlainText());
    expect(currentXml(harness)).toContain('- alpha\n  - beta');
  });
});

describe('smart-paste-plugin — block promotion out of <p>', () => {
  let harness: Harness | null = null;
  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  /** The user's exact report payload: heading + paragraph + ordered list + 3×3 GFM table. */
  const ESCALATION_HTML = [
    '<h2>告警升级流程</h2>',
    '<p>发生 P1 告警时请按以下步骤处理：</p>',
    '<ol><li>确认生产监控面板中告警持续超过 <strong>3 分钟</strong>。</li>',
    '<li>联系当班工程师并执行 <code>kubectl get pods -n prod</code> 排查异常实例。</li></ol>',
    '<table><thead><tr><th>阶段</th><th>责任人</th><th>处理时限</th></tr></thead>',
    '<tbody><tr><td>发现</td><td>值班工程师</td><td>5 分钟</td></tr>',
    '<tr><td>响应</td><td>当班工程师</td><td>15 分钟</td></tr>',
    '<tr><td>复盘</td><td>技术负责人</td><td>3 个工作日</td></tr></tbody></table>',
  ].join('');
  const ESCALATION_MD = [
    '## 告警升级流程',
    '',
    '发生 P1 告警时请按以下步骤处理：',
    '',
    '1. 确认生产监控面板中告警持续超过 **3 分钟**。',
    '2. 联系当班工程师并执行 `kubectl get pods -n prod` 排查异常实例。',
    '',
    '| 阶段 | 责任人 | 处理时限 |',
    '| --- | --- | --- |',
    '| 发现 | 值班工程师 | 5 分钟 |',
    '| 响应 | 当班工程师 | 15 分钟 |',
    '| 复盘 | 技术负责人 | 3 个工作日 |',
  ].join('\n');

  const CONCEPT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="c1"><title>C</title><conbody><p></p></conbody></concept>`;

  const EMPTY_STEP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">
<task id="t1"><title>T</title><taskbody><steps><step><cmd></cmd></step></steps></taskbody></task>`;

  /** Position of the first content character of the first empty `<p>`. */
  function emptyParagraphPos(doc: PMNode): number {
    let found: number | null = null;
    doc.descendants((node, pos) => {
      if (found !== null) return false;
      if (getPmNodeTagName(node) === 'p' && node.content.size === 0) {
        found = pos + 1;
        return false;
      }
      return true;
    });
    if (found === null) throw new Error('no empty <p> found');
    return found;
  }

  function expectRealBlocks(xml: string): void {
    expect(xml).toContain('<ol>');
    expect(xml).toContain('<b>3 分钟</b>');
    expect(xml).toContain('<codeph>kubectl get pods -n prod</codeph>');
    expect(xml).toContain('<table>');
    expect(xml).toContain('<tgroup cols="3">');
    expect(xml).toContain('<colspec colnum="1" colname="c1"/>');
    expect(xml).toContain('<thead>');
    expect(xml).toContain('<tbody>');
    // The pre-fix bug flattened everything into one inline run joined by `·` separators.
    expect(xml).not.toContain('·');
  }

  it('turns the reported Markdown payload into real blocks when the caret is in an empty <p>', async () => {
    harness = createHarness(CONCEPT_XML, (doc) => TextSelection.create(doc, emptyParagraphPos(doc)));
    expect(paste(harness, { html: ESCALATION_HTML, plainText: ESCALATION_MD })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expectRealBlocks(xml);
    // The paragraph was the last block of `<conbody>`, so a real `<section>` is emitted.
    expect(xml).toMatch(/<section>\s*<title>告警升级流程<\/title>/);
    expect(xml).toContain('<p>发生 P1 告警时请按以下步骤处理：</p>');
    // The empty paragraph is replaced, not left behind.
    expect(xml).not.toContain('<p></p>');
    expect(harness.applied).toHaveLength(1);
    expect(harness.applied[0]?.stats.tables).toBe(1);
    expect(harness.applied[0]?.stats.lists).toBe(1);
  });

  it('splits a non-empty <p> at the caret when the payload is block-structured', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="c1"><title>C</title><conbody><p>甲前文中段</p></conbody></concept>`;
    harness = createHarness(xml, (doc) => TextSelection.create(doc, textPosAfter(doc, '前文')));
    paste(harness, { html: ESCALATION_HTML, plainText: ESCALATION_MD });
    await flush();

    const after = currentXml(harness);
    expectRealBlocks(after);
    // Text before/after the caret survives in its own paragraph (one atomic transaction).
    expect(after).toContain('<p>甲前文</p>');
    expect(after).toContain('<p>中段</p>');
    expect(after).toContain('<p>发生 P1 告警时请按以下步骤处理：</p>');
  });

  it('inserts the blocks before a caret at the very start of a non-empty <p>', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      TextSelection.create(doc, textPosAfter(doc, 'Hello') - 'Hello'.length),
    );
    paste(harness, { html: ESCALATION_HTML, plainText: ESCALATION_MD });
    await flush();

    const xml = currentXml(harness);
    expectRealBlocks(xml);
    expect(xml).toContain('<p>Hello</p>');
    // Blocks land above the paragraph, not inside it.
    expect(xml.indexOf('<table>')).toBeLessThan(xml.indexOf('<p>Hello</p>'));
  });

  it('inserts the blocks after a caret at the very end of a non-empty <p>', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      TextSelection.create(doc, textPosAfter(doc, 'Hello')),
    );
    paste(harness, { html: ESCALATION_HTML, plainText: ESCALATION_MD });
    await flush();

    const xml = currentXml(harness);
    expectRealBlocks(xml);
    expect(xml).toContain('<p>Hello</p>');
    expect(xml.indexOf('<p>Hello</p>')).toBeLessThan(xml.indexOf('<table>'));
    // `<p>World</p>` follows in `<body>`, so the heading degrades instead of creating a late section.
    // `<body>` is unordered, so the heading becomes a real `<section>` title; containers with an
    // ordered model (e.g. `<conbody>` with trailing blocks) downgrade it to `<p><b>…</b></p>`.
    expect(xml).toMatch(/<title>告警升级流程<\/title>|<b>告警升级流程<\/b>/);
  });

  it('still splices a single inline sentence inside <p> without splitting it', async () => {
    harness = createHarness(TOPIC_XML, (doc) =>
      TextSelection.create(doc, textPosAfter(doc, 'Hello')),
    );
    paste(harness, { html: '<p><strong>hello</strong> again</p>', plainText: 'hello again' });
    await flush();

    const xml = currentXml(harness);
    expect(xml).toContain('<p>Hello<b>hello</b> again</p>');
    expect(xml).not.toContain('<ol>');
  });

  it('turns a list pasted in an empty <step><cmd> into <step> siblings', async () => {
    harness = createHarness(EMPTY_STEP_XML, (doc) => TextSelection.create(doc, lastChildPos(doc, 'cmd')));
    paste(harness, {
      html: '<ol><li>确认告警</li><li>联系工程师</li></ol>',
      plainText: '1. 确认告警\n2. 联系工程师',
    });
    await flush();

    const xml = currentXml(harness);
    expect(xml).toMatch(/<step>\s*<cmd>确认告警<\/cmd>\s*<\/step>/);
    expect(xml).toMatch(/<step>\s*<cmd>联系工程师<\/cmd>\s*<\/step>/);
    // The original empty step is replaced, so `<steps>` holds exactly the two pasted steps.
    expect((xml.match(/<step>/g) ?? []).length).toBe(2);
    expect(xml).not.toContain('<cmd></cmd>');
  });

  it('reverts a block-promoted paste with "switch to plain text" and a single undo', async () => {
    harness = createHarness(CONCEPT_XML, (doc) => TextSelection.create(doc, emptyParagraphPos(doc)));
    const before = currentXml(harness);
    paste(harness, { html: ESCALATION_HTML, plainText: ESCALATION_MD });
    await flush();

    const info = harness.applied[0];
    expect(info).toBeDefined();
    const smartXml = currentXml(harness);
    expect(smartXml).toContain('<table>');

    act(() => info?.undoToPlainText());
    const plainXml = currentXml(harness);
    expect(plainXml).not.toContain('<ol>');
    expect(plainXml).not.toContain('<table>');
    expect(plainXml).not.toContain('<section>');
    // Every clipboard line becomes its own paragraph inside `<conbody>`.
    expect(plainXml).toContain('<p>## 告警升级流程</p>');
    expect(plainXml).toContain('<p>发生 P1 告警时请按以下步骤处理：</p>');
    expect(plainXml).toContain('<p>| 发现 | 值班工程师 | 5 分钟 |</p>');
    expect((plainXml.match(/<p>/g) ?? []).length).toBeGreaterThanOrEqual(6);

    // The switch is one undo step back to the converted document…
    expect(undo(harness.view.state, harness.view.dispatch)).toBe(true);
    expect(currentXml(harness)).toBe(smartXml);

    // …and the paste itself is a single undo step back to the pre-paste document.
    expect(undo(harness.view.state, harness.view.dispatch)).toBe(true);
    expect(currentXml(harness)).toBe(before);
  });

  it('reverts a promoted <step> paste with one undo', async () => {
    harness = createHarness(EMPTY_STEP_XML, (doc) => TextSelection.create(doc, lastChildPos(doc, 'cmd')));
    const before = currentXml(harness);
    paste(harness, { html: '<ol><li>a</li><li>b</li></ol>', plainText: 'a\nb' });
    await flush();
    expect(currentXml(harness)).toMatch(/<step>\s*<cmd>a<\/cmd>\s*<\/step>/);

    expect(undo(harness.view.state, harness.view.dispatch)).toBe(true);
    expect(currentXml(harness)).toBe(before);
  });
});

describe('smart-paste-plugin — Track Changes coordination', () => {
  let harness: Harness | null = null;
  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  it('intercepts plain text pasted outside the tags and announces the bypass', async () => {
    harness = createHarness(
      TOPIC_XML,
      (doc) => NodeSelection.create(doc, lastChildPos(doc, 'body')),
      { isTrackChangesActive: () => true },
    );
    // A whole `<body>` is selected, so `$from.parent` has no inline content: the prose has to
    // become a real `<p>` (Phase 25) and Track Changes cannot wrap a block insert, hence the
    // announced bypass instead of being left to the review plugin.
    expect(paste(harness, { plainText: 'a plain sentence' })).toBe(true);
    expect(harness.bypasses).toBe(1);
    await flush();
    expect(currentXml(harness)).toContain('<p>a plain sentence</p>');
  });

  it('runs structural paste and announces the bypass', async () => {
    harness = createHarness(
      TOPIC_XML,
      (doc) => NodeSelection.create(doc, lastChildPos(doc, 'body')),
      { isTrackChangesActive: () => true },
    );
    expect(paste(harness, { html: '<ul><li>x</li></ul>', plainText: 'x' })).toBe(true);
    expect(harness.bypasses).toBe(1);
    await flush();
    expect(currentXml(harness)).toContain('<li>x</li>');
  });

  it('announces the bypass for Markdown clipboard text too', () => {
    harness = createHarness(
      TOPIC_XML,
      (doc) => NodeSelection.create(doc, lastChildPos(doc, 'body')),
      { isTrackChangesActive: () => true },
    );
    expect(paste(harness, { plainText: '# Heading\n\n- a\n- b\n' })).toBe(true);
    expect(harness.bypasses).toBe(1);
  });
});

describe('dataUriToFile', () => {
  it('decodes a base64 data URI into a File', async () => {
    const file = dataUriToFile('data:image/png;base64,iVBORw0KGgo=', 'shot.png');
    expect(file).not.toBeNull();
    expect(file?.type).toBe('image/png');
    expect(file?.name).toBe('shot.png');
    expect(file?.size).toBeGreaterThan(0);
  });

  it('returns null for a non data URI', () => {
    expect(dataUriToFile('https://example.com/a.png', 'a.png')).toBeNull();
  });
});

describe('SmartPasteToast', () => {
  const info: SmartPasteAppliedInfo = {
    sourceKind: 'html',
    stats: { paragraphs: 2, lists: 1, tables: 0, codeblocks: 0, images: 0 },
    warnings: [],
    externalImageCount: 0,
    rawPlainText: 'raw clipboard text',
    undoToPlainText: () => {},
  };

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders the conversion summary with an accessible status role', () => {
    render(React.createElement(SmartPasteToast, { info, onDismiss: () => {} }));
    const toast = screen.getByTestId('smart-paste-toast');
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.textContent).toContain('2');
  });

  it('renders nothing without info', () => {
    const { container } = render(
      React.createElement(SmartPasteToast, { info: null, onDismiss: () => {} }),
    );
    expect(container.firstChild).toBeNull();
  });

  it('warns about external images that were not downloaded', () => {
    render(
      React.createElement(SmartPasteToast, {
        info: { ...info, externalImageCount: 2 },
        onDismiss: () => {},
      }),
    );
    expect(screen.getByTestId('smart-paste-external-warning').textContent).toContain('2');
  });

  it('lists non-external warnings', () => {
    render(
      React.createElement(SmartPasteToast, {
        info: {
          ...info,
          warnings: [
            { code: 'table-flattened' },
            { code: 'section-downgraded' },
            { code: 'external-image' },
          ],
        },
        onDismiss: () => {},
      }),
    );
    const toast = screen.getByTestId('smart-paste-toast');
    // Two distinct structural warnings; the external-image one is rendered by its own block.
    expect(toast.querySelectorAll('p').length).toBe(2);
  });

  it('switches to plain text and dismisses in one click', () => {
    const undoToPlainText = vi.fn();
    const onDismiss = vi.fn();
    render(
      React.createElement(SmartPasteToast, {
        info: { ...info, undoToPlainText },
        onDismiss,
      }),
    );
    fireEvent.click(screen.getByTestId('smart-paste-plain-btn'));
    expect(undoToPlainText).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('hides the plain-text button when the clipboard had no text', () => {
    render(
      React.createElement(SmartPasteToast, {
        info: { ...info, rawPlainText: '' },
        onDismiss: () => {},
      }),
    );
    expect(screen.queryByTestId('smart-paste-plain-btn')).toBeNull();
  });

  it('dismisses on the close button', () => {
    const onDismiss = vi.fn();
    render(React.createElement(SmartPasteToast, { info, onDismiss }));
    fireEvent.click(screen.getByTestId('smart-paste-dismiss-btn'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('auto-dismisses after the timeout, and pauses while hovered', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      React.createElement(SmartPasteToast, { info, onDismiss, autoDismissMs: 1000 }),
    );
    const toast = screen.getByTestId('smart-paste-toast');

    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Phase 25 helpers — container gaps and tag pills                            */
/* -------------------------------------------------------------------------- */

const OUTSIDE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="t1"><title>T</title><body><section id="s1"><title>S</title><p>One</p></section><codeblock>code</codeblock><p>Tail</p></body></topic>`;

const LIST_GAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="t1"><title>T</title><body><ul><li>one</li><li>two</li></ul></body></topic>`;

const TASK_GAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">
<task id="t1"><title>T</title><taskbody><p>ctx</p><steps><step><cmd>c</cmd></step></steps></taskbody></task>`;

const INLINE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="t1"><title>T</title><body><p>a<b>bold</b>z</p></body></topic>`;

/** Absolute positions of a container's children plus the position just after the last one. */
function containerGaps(doc: PMNode, tag: string): { container: number; children: number[]; end: number } {
  let found: { container: number; children: number[]; end: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (getPmNodeTagName(node) === tag) {
      const children: number[] = [];
      let offset = pos + 1;
      node.forEach((child) => {
        children.push(offset);
        offset += child.nodeSize;
      });
      found = { container: pos, children, end: offset };
      return false;
    }
    return true;
  });
  if (!found) throw new Error(`node not found: <${tag}>`);
  return found;
}

/** Position of the descendant whose DITA tag is `tag` (first match, depth first). */
function posOfTag(doc: PMNode, tag: string): number {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (getPmNodeTagName(node) === tag) {
      found = pos;
      return false;
    }
    return true;
  });
  if (found === null) throw new Error(`node not found: <${tag}>`);
  return found;
}

/** Run a ProseMirror command and return the resulting state (or `null` when it declined). */
function runCommand(command: Command, state: EditorState): EditorState | null {
  const applied: { state?: EditorState } = {};
  const ok = command(state, (tr) => {
    applied.state = state.apply(tr);
  });
  return ok ? (applied.state ?? state) : null;
}

describe('smart-paste-plugin — Phase 25 outside-the-tags paste', () => {
  let harness: Harness | null = null;
  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  function gapHarness(xml: string, tag: string, index: number): Harness {
    const gaps = containerGaps(xmlToPmDoc(xml).pmDoc, tag);
    const pos = index >= gaps.children.length ? gaps.end : gaps.children[index]!;
    return createHarness(xml, (doc) => new GapCursor(doc.resolve(pos)));
  }

  it('reports a container gap with the sibling tags on both sides', () => {
    const doc = xmlToPmDoc(OUTSIDE_XML).pmDoc;
    const gap = containerGaps(doc, 'body').children[1]!;
    const context = extractSmartPasteContext(EditorState.create({ doc, selection: new GapCursor(doc.resolve(gap)) }));
    expect(context.inContainerGap).toBe(true);
    expect(context.siblingTagsBefore).toEqual(['section']);
    expect(context.siblingTagsAfter).toEqual(['codeblock', 'p']);
  });

  it('reports a node selection with the clicked tag excluded from both siblings', () => {
    const doc = xmlToPmDoc(OUTSIDE_XML).pmDoc;
    const sectionPos = containerGaps(doc, 'body').children[0]!;
    const context = extractSmartPasteContext(
      EditorState.create({ doc, selection: NodeSelection.create(doc, sectionPos) }),
    );
    expect(context.inContainerGap).toBe(false);
    expect(context.siblingTagsBefore).toEqual([]);
    expect(context.siblingTagsAfter).toEqual(['codeblock', 'p']);
  });

  it('inserts a paragraph between <section> and <codeblock> instead of inside a tag', async () => {
    harness = gapHarness(OUTSIDE_XML, 'body', 1);
    expect(paste(harness, { plainText: 'New para' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    const sectionEnd = xml.indexOf('</section>');
    const inserted = xml.indexOf('<p>New para</p>');
    const codeblock = xml.indexOf('<codeblock>');
    expect(sectionEnd).toBeGreaterThan(-1);
    expect(inserted).toBeGreaterThan(sectionEnd);
    expect(codeblock).toBeGreaterThan(inserted);
    // No bare `xml_text_block`: the prose became a real paragraph.
    expect(xml).not.toMatch(/<body>\s*New para/);
  });

  it('turns prose pasted into a <ul> gap into a sibling list item', async () => {
    harness = gapHarness(LIST_GAP_XML, 'ul', 1);
    expect(paste(harness, { plainText: 'middle' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml).toContain('<li>middle</li>');
    expect(xml.indexOf('<li>middle</li>')).toBeLessThan(xml.indexOf('<li>two</li>'));
  });

  it('appends a paragraph inside <section> when the caret sits after its last child', async () => {
    const gaps = containerGaps(xmlToPmDoc(OUTSIDE_XML).pmDoc, 'section');
    harness = createHarness(OUTSIDE_XML, (doc) => new GapCursor(doc.resolve(gaps.end)));
    expect(paste(harness, { plainText: 'appended' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml.indexOf('<p>One</p>')).toBeLessThan(xml.indexOf('<p>appended</p>'));
    expect(xml.indexOf('<p>appended</p>')).toBeGreaterThan(xml.indexOf('<p>One</p>'));
    expect(xml).not.toMatch(/<codeblock>[^<]*appended/);
  });

  it('pastes HTML at a codeblock boundary as a block outside the code block', async () => {
    harness = gapHarness(OUTSIDE_XML, 'body', 2);
    expect(paste(harness, { html: '<p>from html</p>', plainText: 'from html' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml).toContain('<p>from html</p>');
    expect(xml.indexOf('</codeblock>')).toBeLessThan(xml.indexOf('<p>from html</p>'));
    expect(xml.indexOf('<p>from html</p>')).toBeLessThan(xml.indexOf('<p>Tail</p>'));
  });

  it('wraps a <taskbody> gap into a legal <context> instead of bare text', async () => {
    harness = gapHarness(TASK_GAP_XML, 'taskbody', 1);
    expect(paste(harness, { plainText: 'task gap text' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml).toContain('<context>');
    expect(xml).toContain('<p>task gap text</p>');
    expect(xml).not.toMatch(/<taskbody>\s*task gap text/);
  });

  it('drops a topic-root gap into the existing <body>', async () => {
    const gaps = containerGaps(xmlToPmDoc(OUTSIDE_XML).pmDoc, 'topic');
    harness = createHarness(OUTSIDE_XML, (doc) => new GapCursor(doc.resolve(gaps.children[1]!)));
    expect(paste(harness, { plainText: 'root gap text' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml.indexOf('root gap text')).toBeGreaterThan(xml.indexOf('<body>'));
    expect(xml).not.toMatch(/<title>T<\/title>\s*root gap text/);
  });

  it('pastes an image at a container gap as a selectable image block and focuses the view', async () => {
    harness = createHarness(
      OUTSIDE_XML,
      (doc) => new GapCursor(doc.resolve(containerGaps(doc, 'body').children[2]!)),
      {
        getUploadImage: () => async () => ({ relativeHref: '../images/gap.png' }),
      },
    );
    harness.uploads.push(dataUriToFile('data:image/png;base64,iVBORw0KGgo=', 'gap.png')!);
    expect(paste(harness, { files: harness.uploads.slice(), html: '' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml.indexOf('</codeblock>')).toBeLessThan(xml.indexOf('gap.png'));
    expect(xml.indexOf('gap.png')).toBeLessThan(xml.indexOf('<p>Tail</p>'));
    // Images have no editable text: the paste selects the image (or its `<fig>` wrapper) instead of
    // leaving the caret inside the `<alt>` caption.
    const selection = harness.view.state.selection;
    expect(selection).toBeInstanceOf(NodeSelection);
    const selected = (selection as NodeSelection).node;
    const typeNames: string[] = [selected.type.name];
    selected.descendants((child) => {
      typeNames.push(child.type.name);
      return true;
    });
    expect(['dita_fig', 'dita_image_block']).toContain(selected.type.name);
    expect(typeNames).toContain('dita_image_block');
    expect(harness.view.dom.contains(document.activeElement)).toBe(true);
  });

  it('leaves the caret at the end of the pasted paragraph and focuses the editor', async () => {
    harness = gapHarness(OUTSIDE_XML, 'body', 1);
    expect(paste(harness, { plainText: 'Focused para' })).toBe(true);
    await flush();

    const { selection } = harness.view.state;
    expect(selection).toBeInstanceOf(TextSelection);
    expect(selection.empty).toBe(true);
    expect(selection.$from.parent.type.name).toBe('dita_p');
    expect(selection.$from.parent.textContent).toBe('Focused para');
    expect(selection.$from.parentOffset).toBe('Focused para'.length);
    expect(harness.view.dom.contains(document.activeElement)).toBe(true);
  });

  it('keeps the caret outside a pasted <image> instead of trapping it in <alt>', async () => {
    harness = createHarness(
      OUTSIDE_XML,
      (doc) => new GapCursor(doc.resolve(containerGaps(doc, 'body').children[2]!)),
      {
        getUploadImage: () => async () => ({ relativeHref: '../images/after-code.png' }),
      },
    );
    harness.uploads.push(dataUriToFile('data:image/png;base64,iVBORw0KGgo=', 'after-code.png')!);
    expect(paste(harness, { files: harness.uploads.slice() })).toBe(true);
    await flush();

    const { selection } = harness.view.state;
    const insideAlt = selection.$from.parent.type.name === 'dita_alt' || selection.$from.parent.type.name === 'dita_image_block';
    expect(insideAlt).toBe(false);
  });

  it('replaces a NodeSelection-selected <section> and re-seats the caret', async () => {
    const sectionPos = containerGaps(xmlToPmDoc(OUTSIDE_XML).pmDoc, 'body').children[0]!;
    harness = createHarness(OUTSIDE_XML, (doc) => NodeSelection.create(doc, sectionPos));
    expect(paste(harness, { plainText: 'replacement' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml).not.toContain('<section');
    expect(xml).toContain('<p>replacement</p>');
    const { selection } = harness.view.state;
    expect(selection).toBeInstanceOf(TextSelection);
    expect(selection.$from.parent.textContent).toBe('replacement');
  });
});

/**
 * Between-block divider click → real `GapCursor`.
 *
 * `<p>` and `<title>` are non-isolating (Enter splits / Backspace joins them), so without
 * `createGapCursor` every gap that touches a paragraph was *invalid*: `handleFocusGapPos` fell back
 * to `Selection.near()` and the caret jumped inside the next tag. These tests pin the schema fix and
 * the paste behaviour it unblocks.
 */
const DIVIDER_GAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="c"><title>T</title><conbody><p>One</p><p>Two</p><section id="s"><title>S</title><p>In</p></section><p>After</p></conbody></concept>`;

describe('divider click — a real GapCursor outside <p> tags', () => {
  let harness: Harness | null = null;
  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  it('accepts a gap cursor at <p> ↔ <p>, <p> ↔ <section>, <section> ↔ <p> and after a trailing <p>', () => {
    const doc = xmlToPmDoc(DIVIDER_GAP_XML).pmDoc;
    const gaps = containerGaps(doc, 'conbody');
    // conbody children: <p>One</p>, <p>Two</p>, <section>, <p>After</p>; `end` is after the last one.
    expect(gaps.children).toHaveLength(4);
    const pToP = gaps.children[1]!; // between <p>One</p> and <p>Two</p>
    const pToSection = gaps.children[2]!; // between <p>Two</p> and <section>
    const sectionToP = gaps.children[3]!; // between <section> and <p>After</p>
    const trailingP = gaps.end; // after the trailing <p>

    for (const pos of [pToP, pToSection, sectionToP, trailingP]) {
      expect(isValidGapCursor(doc.resolve(pos))).toBe(true);
      const selection = gapFocusSelectionAt(doc, pos);
      expect(selection, `gap at ${pos}`).toBeInstanceOf(GapCursor);
      expect(selection.from).toBe(pos);
      // The caret sits *between* blocks, never inside the neighbouring <p> / <section>.
      expect(selection.$from.parent.type.name).toBe('dita_conbody');
    }
  });

  it('reports the divider between two <p> siblings as a container gap with <p> on both sides', () => {
    const doc = xmlToPmDoc(DIVIDER_GAP_XML).pmDoc;
    const pToP = containerGaps(doc, 'conbody').children[1]!;
    const context = extractSmartPasteContext(
      EditorState.create({ doc, selection: gapFocusSelectionAt(doc, pToP) }),
    );
    expect(context.inContainerGap).toBe(true);
    expect(context.siblingTagsBefore).toEqual(['p']);
    // The caret is between `<p>One</p>` and `<p>Two</p>`: the next sibling is a paragraph again.
    expect(context.siblingTagsAfter?.[0]).toBe('p');
    expect(context.siblingTagsAfter).toEqual(['p', 'section', 'p']);
  });

  async function gapHarnessAt(tag: string, index: number): Promise<Harness> {
    const gaps = containerGaps(xmlToPmDoc(DIVIDER_GAP_XML).pmDoc, tag);
    const pos = index >= gaps.children.length ? gaps.end : gaps.children[index]!;
    return createHarness(DIVIDER_GAP_XML, (doc) => gapFocusSelectionAt(doc, pos));
  }

  it('pastes a paragraph between two <p> siblings instead of inside either one', async () => {
    harness = await gapHarnessAt('conbody', 1);
    expect(paste(harness, { plainText: 'Between paragraphs' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml).toContain('<p>Between paragraphs</p>');
    expect(xml.indexOf('<p>One</p>')).toBeLessThan(xml.indexOf('<p>Between paragraphs</p>'));
    expect(xml.indexOf('<p>Between paragraphs</p>')).toBeLessThan(xml.indexOf('<p>Two</p>'));
    expect(xml).not.toContain('<p>OneBetween paragraphs');
    expect(xml).not.toContain('Between paragraphs</p><p>Two');
    expect(xml).not.toMatch(/<conbody>\s*Between paragraphs/);
  });

  it('pastes a paragraph between <section> and the trailing <p>', async () => {
    harness = await gapHarnessAt('conbody', 3);
    expect(paste(harness, { plainText: 'After the section' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml.indexOf('</section>')).toBeLessThan(xml.indexOf('<p>After the section</p>'));
    expect(xml.indexOf('<p>After the section</p>')).toBeLessThan(xml.indexOf('<p>After</p>'));
  });

  it('pastes a paragraph after the trailing <p> of a container', async () => {
    harness = await gapHarnessAt('conbody', 4);
    expect(paste(harness, { plainText: 'Tail paragraph' })).toBe(true);
    await flush();

    const xml = currentXml(harness);
    expect(xml.indexOf('<p>After</p>')).toBeLessThan(xml.indexOf('<p>Tail paragraph</p>'));
  });
});

describe('smart-paste-plugin — Phase 25 tag pills and inline boundary keys', () => {
  let harness: Harness | null = null;
  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  function stateWith(xml: string, selection: (doc: PMNode) => Selection): EditorState {
    const doc = xmlToPmDoc(xml).pmDoc;
    return EditorState.create({ doc, selection: selection(doc) });
  }

  it('opening pill NodeSelects the block, and a second click enters its interior', () => {
    const doc = xmlToPmDoc(OUTSIDE_XML).pmDoc;
    const sectionPos = containerGaps(doc, 'body').children[0]!;
    const base = EditorState.create({ doc, selection: TextSelection.create(doc, textPosAfter(doc, 'Tail')) });

    const selected = runCommand(selectTagPillNode(sectionPos, 'open'), base);
    expect(selected).not.toBeNull();
    expect(selected!.selection).toBeInstanceOf(NodeSelection);
    expect(selected!.selection.from).toBe(sectionPos);

    const entered = runCommand(selectTagPillNode(sectionPos, 'open'), selected!);
    expect(entered).not.toBeNull();
    expect(entered!.selection).not.toBeInstanceOf(NodeSelection);
    expect(entered!.selection.empty || entered!.selection.from >= sectionPos + 1).toBe(true);
  });

  it('opening pill on a textblock enters its text instead of replacing the paragraph body', () => {
    const doc = xmlToPmDoc(OUTSIDE_XML).pmDoc;
    const pPos = posOfTag(doc, 'p');
    const p = doc.nodeAt(pPos)!;
    const base = EditorState.create({
      doc,
      selection: TextSelection.create(doc, textPosAfter(doc, 'Tail')),
    });

    const next = runCommand(selectTagPillNode(pPos, 'open'), base);
    expect(next).not.toBeNull();
    // A `NodeSelection` here would let the next keystroke wipe `<p>`'s whole inline run (the
    // lossless round-trip spec edits a paragraph exactly that way), so the pill lands inside.
    expect(next!.selection).not.toBeInstanceOf(NodeSelection);
    expect(next!.selection.from).toBe(pPos + 1);
    expect(next!.selection.empty).toBe(true);
    expect(p.type.name).toBe('dita_p');
  });

  it('closing pill on an inline node puts the caret immediately after it', () => {
    const doc = xmlToPmDoc(INLINE_XML).pmDoc;
    const bPos = posOfTag(doc, 'b');
    const b = doc.nodeAt(bPos)!;
    const base = EditorState.create({ doc, selection: TextSelection.create(doc, textPosAfter(doc, 'a')) });

    const next = runCommand(selectTagPillNode(bPos, 'close'), base);
    expect(next).not.toBeNull();
    expect(next!.selection).toBeInstanceOf(TextSelection);
    expect(next!.selection.from).toBe(bPos + b.nodeSize);
  });

  it('closing pill on a block node puts the caret outside after it and pastes outside', async () => {
    const doc = xmlToPmDoc(OUTSIDE_XML).pmDoc;
    const section = containerGaps(doc, 'body').children[0]!;
    const sectionNode = doc.nodeAt(section)!;
    const afterPos = section + sectionNode.nodeSize;
    const base = EditorState.create({ doc, selection: NodeSelection.create(doc, section) });

    const next = runCommand(selectTagPillNode(section, 'close'), base);
    expect(next).not.toBeNull();
    expect(next!.selection.empty).toBe(true);
    expect(next!.selection.from).toBe(afterPos);

    harness = createHarness(OUTSIDE_XML, (doc2) => new GapCursor(doc2.resolve(afterPos)));
    expect(paste(harness, { plainText: 'outside section' })).toBe(true);
    await flush();
    const xml = currentXml(harness);
    expect(xml.indexOf('</section>')).toBeLessThan(xml.indexOf('<p>outside section</p>'));
    expect(xml.indexOf('<p>outside section</p>')).toBeLessThan(xml.indexOf('<codeblock>'));
  });

  it('keeps the breadcrumb helper selecting inside the node (not a tag pill)', () => {
    const doc = xmlToPmDoc(OUTSIDE_XML).pmDoc;
    const sectionPos = containerGaps(doc, 'body').children[0]!;
    const base = EditorState.create({ doc, selection: TextSelection.create(doc, textPosAfter(doc, 'Tail')) });

    const next = runCommand(selectNodeAtPos(sectionPos), base);
    expect(next).not.toBeNull();
    expect(next!.selection).not.toBeInstanceOf(NodeSelection);
  });

  it('ArrowRight at the end of an inline node exits outside it', () => {
    const doc = xmlToPmDoc(INLINE_XML).pmDoc;
    const bPos = posOfTag(doc, 'b');
    const b = doc.nodeAt(bPos)!;
    const inside = EditorState.create({ doc, selection: TextSelection.create(doc, bPos + 1 + b.content.size) });

    const next = runCommand(escapeInlineNodeForward, inside);
    expect(next).not.toBeNull();
    expect(next!.selection.empty).toBe(true);
    expect(next!.selection.from).toBe(bPos + b.nodeSize);

    const insideText = EditorState.create({ doc, selection: TextSelection.create(doc, textPosAfter(doc, 'a')) });
    expect(runCommand(escapeInlineNodeForward, insideText)).toBeNull();
  });

  it('ArrowLeft at the start of an inline node exits before it', () => {
    const doc = xmlToPmDoc(INLINE_XML).pmDoc;
    const bPos = posOfTag(doc, 'b');
    const inside = EditorState.create({ doc, selection: TextSelection.create(doc, bPos + 1) });

    const next = runCommand(escapeInlineNodeBackward, inside);
    expect(next).not.toBeNull();
    expect(next!.selection.from).toBe(bPos);
  });

  it('Escape inside an inline node hops outside, and is inert in plain text', () => {
    const doc = xmlToPmDoc(INLINE_XML).pmDoc;
    const bPos = posOfTag(doc, 'b');
    const b = doc.nodeAt(bPos)!;
    const inside = EditorState.create({ doc, selection: TextSelection.create(doc, bPos + 2) });

    const next = runCommand(escapeInlineNode, inside);
    expect(next).not.toBeNull();
    expect(next!.selection.from).toBe(bPos + b.nodeSize);

    const plain = EditorState.create({ doc, selection: TextSelection.create(doc, textPosAfter(doc, 'a')) });
    expect(runCommand(escapeInlineNode, plain)).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Explicit gap "Paste" button — system clipboard reader + unified pipeline    */
/* -------------------------------------------------------------------------- */

interface ClipboardItemMock {
  types: string[];
  getType(type: string): Promise<Blob>;
}

function clipboardItem(parts: { html?: string; plainText?: string; images?: File[] }): ClipboardItemMock {
  const types: string[] = [];
  const blobs: Record<string, Blob> = {};
  if (parts.html) {
    types.push('text/html');
    blobs['text/html'] = new Blob([parts.html], { type: 'text/html' });
  }
  if (parts.plainText) {
    types.push('text/plain');
    blobs['text/plain'] = new Blob([parts.plainText], { type: 'text/plain' });
  }
  for (const image of parts.images ?? []) {
    types.push(image.type);
    blobs[image.type] = image;
  }
  return {
    types,
    getType: async (type: string) => {
      const blob = blobs[type];
      if (!blob) throw new Error(`no clipboard blob for ${type}`);
      return blob;
    },
  };
}

function installClipboard(
  api:
    | {
        read?: () => Promise<ClipboardItemMock[]>;
        readText?: () => Promise<string>;
      }
    | undefined,
): void {
  Object.defineProperty(navigator, 'clipboard', { value: api, configurable: true, writable: true });
}

function deniedError(): Error {
  const error = new Error('The request is not allowed by the user agent or the platform.');
  error.name = 'NotAllowedError';
  return error;
}

describe('readSystemClipboardPayload', () => {
  afterEach(() => {
    installClipboard(undefined);
  });

  it('reports "unsupported" without navigator.clipboard (http:// non-secure context)', async () => {
    installClipboard(undefined);
    await expect(readSystemClipboardPayload()).resolves.toEqual({ status: 'unsupported' });
  });

  it('reads text/html, text/plain and clipboard images from ClipboardItems', async () => {
    const png = new File([new Uint8Array([1, 2, 3])], 'paste.png', { type: 'image/png' });
    installClipboard({
      read: async () => [clipboardItem({ html: '<p>hi</p>', plainText: 'hi', images: [png] })],
    });
    const payload = await readSystemClipboardPayload();
    expect(payload.status).toBe('ok');
    if (payload.status !== 'ok') return;
    expect(payload.html).toBe('<p>hi</p>');
    expect(payload.plainText).toBe('hi');
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0]?.type).toBe('image/png');
  });

  it('falls back to readText() when read() is unavailable', async () => {
    installClipboard({ readText: async () => 'plain fallback' });
    await expect(readSystemClipboardPayload()).resolves.toEqual({
      status: 'ok',
      html: '',
      plainText: 'plain fallback',
      files: [],
    });
  });

  it('falls back to readText() when read() throws an unsupported TypeError', async () => {
    installClipboard({
      read: async () => {
        const error = new TypeError('read is not implemented');
        throw error;
      },
      readText: async () => 'still readable',
    });
    const payload = await readSystemClipboardPayload();
    expect(payload.status).toBe('ok');
    if (payload.status !== 'ok') return;
    expect(payload.plainText).toBe('still readable');
  });

  it('reports "denied" when the browser blocks read() with NotAllowedError', async () => {
    installClipboard({
      read: async () => {
        throw deniedError();
      },
      readText: async () => 'never used',
    });
    await expect(readSystemClipboardPayload()).resolves.toEqual({ status: 'denied' });
  });

  it('reports "empty" when every clipboard item is empty', async () => {
    installClipboard({ read: async () => [clipboardItem({})] });
    await expect(readSystemClipboardPayload()).resolves.toEqual({ status: 'empty' });
  });

  it('reports "empty" when readText() yields an empty string', async () => {
    installClipboard({ readText: async () => '' });
    await expect(readSystemClipboardPayload()).resolves.toEqual({ status: 'empty' });
  });
});

describe('pasteFromClipboardAtPos — explicit gap paste', () => {
  let harness: Harness | null = null;
  const hints: Array<'empty' | 'denied' | 'unsupported'> = [];
  const announcements: string[] = [];
  const applied: SmartPasteAppliedInfo[] = [];
  const uploads: File[] = [];

  afterEach(() => {
    harness?.destroy();
    harness = null;
    installClipboard(undefined);
    hints.length = 0;
    announcements.length = 0;
    applied.length = 0;
    uploads.length = 0;
  });

  function options(overrides: Partial<SmartPastePluginOptions> = {}): SmartPastePluginOptions {
    return {
      isReadOnly: () => false,
      isTrackChangesActive: () => false,
      onStructuralBypass: () => {},
      onFallbackHint: (status) => hints.push(status),
      onAnnounce: (message) => announcements.push(message),
      onSmartPasteApplied: (info) => applied.push(info),
      ...overrides,
    };
  }

  function bodyGapPos(xml: string, index: number): number {
    const gaps = containerGaps(xmlToPmDoc(xml).pmDoc, 'body');
    return index >= gaps.children.length ? gaps.end : gaps.children[index]!;
  }

  it('smart-pastes HTML from the system clipboard between <section> and <codeblock>', async () => {
    installClipboard({
      read: async () => [clipboardItem({ html: '<p>Clipboard HTML</p>', plainText: 'Clipboard HTML' })],
    });
    harness = createHarness(OUTSIDE_XML, (doc) => TextSelection.create(doc, textPosAfter(doc, 'Tail')));
    const gap = bodyGapPos(OUTSIDE_XML, 1);

    const result = await pasteFromClipboardAtPos(harness.view, gap, options());
    expect(result).toBe('applied');

    const xml = currentXml(harness);
    expect(xml.indexOf('</section>')).toBeLessThan(xml.indexOf('<p>Clipboard HTML</p>'));
    expect(xml.indexOf('<p>Clipboard HTML</p>')).toBeLessThan(xml.indexOf('<codeblock>'));
    expect(xml).not.toMatch(/<body>\s*Clipboard HTML/);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.sourceKind).toBe('html');
    expect(hints).toEqual([]);
  });

  it('wraps plain text read through readText() into a real <p> outside the tags', async () => {
    installClipboard({ readText: async () => 'Plain gap text' });
    harness = createHarness(OUTSIDE_XML, (doc) => TextSelection.create(doc, textPosAfter(doc, 'Tail')));
    const gap = bodyGapPos(OUTSIDE_XML, 1);

    await expect(pasteFromClipboardAtPos(harness.view, gap, options())).resolves.toBe('applied');

    const xml = currentXml(harness);
    expect(xml).toContain('<p>Plain gap text</p>');
    expect(xml.indexOf('</section>')).toBeLessThan(xml.indexOf('<p>Plain gap text</p>'));
    expect(xml).not.toMatch(/<body>\s*Plain gap text/);
  });

  it('converts Markdown readText() into blocks at a container gap', async () => {
    installClipboard({ readText: async () => '## Sub heading\n\nMarkdown body' });
    harness = createHarness(OUTSIDE_XML, (doc) => TextSelection.create(doc, textPosAfter(doc, 'Tail')));
    const gap = bodyGapPos(OUTSIDE_XML, 3);

    await expect(pasteFromClipboardAtPos(harness.view, gap, options())).resolves.toBe('applied');

    const xml = currentXml(harness);
    expect(xml).toContain('Sub heading');
    expect(xml).toContain('Markdown body');
    // The heading became a real section/paragraph structure, never bare text in <body>.
    expect(xml).not.toMatch(/<body>\s*## Sub heading/);
    expect(applied[0]?.sourceKind).toBe('markdown');
  });

  it('uploads a clipboard image supplied as an image/* ClipboardItem', async () => {
    const png = new File([new Uint8Array([9, 8, 7])], 'from-system.png', { type: 'image/png' });
    installClipboard({ read: async () => [clipboardItem({ images: [png] })] });
    harness = createHarness(OUTSIDE_XML, (doc) => TextSelection.create(doc, textPosAfter(doc, 'Tail')));
    const gap = bodyGapPos(OUTSIDE_XML, 2);

    const result = await pasteFromClipboardAtPos(
      harness.view,
      gap,
      options({
        getUploadImage: () => async (file) => {
          uploads.push(file);
          return { relativeHref: '../images/from-system.png' };
        },
      }),
    );
    expect(result).toBe('applied');
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.name).toBe('from-system.png');

    const xml = currentXml(harness);
    expect(xml).toContain('href="../images/from-system.png"');
    expect(xml.indexOf('</codeblock>')).toBeLessThan(xml.indexOf('from-system.png'));
  });

  it('falls back to a silent GapCursor + ⌘V hint when the clipboard read is denied', async () => {
    installClipboard({
      read: async () => {
        throw deniedError();
      },
    });
    harness = createHarness(OUTSIDE_XML, (doc) => TextSelection.create(doc, textPosAfter(doc, 'Tail')));
    const before = currentXml(harness);
    const gap = bodyGapPos(OUTSIDE_XML, 1);

    await expect(pasteFromClipboardAtPos(harness.view, gap, options())).resolves.toBe('denied');

    // The caret is already on the gap, so Cmd/Ctrl+V pastes outside the neighbouring tags.
    expect(harness.view.state.selection).toBeInstanceOf(GapCursor);
    expect(harness.view.state.selection.from).toBe(gap);
    expect(hints).toEqual(['denied']);
    expect(announcements).toHaveLength(1);
    expect(announcements[0]).toMatch(/Ctrl\+V/);
    expect(currentXml(harness)).toBe(before);
    expect(applied).toEqual([]);
  });

  it('reports an empty clipboard and still places the gap caret', async () => {
    installClipboard({ read: async () => [] });
    harness = createHarness(OUTSIDE_XML, (doc) => TextSelection.create(doc, textPosAfter(doc, 'Tail')));
    const gap = bodyGapPos(OUTSIDE_XML, 1);

    await expect(pasteFromClipboardAtPos(harness.view, gap, options())).resolves.toBe('empty');
    expect(harness.view.state.selection).toBeInstanceOf(GapCursor);
    expect(harness.view.state.selection.from).toBe(gap);
    expect(hints).toEqual(['empty']);
    expect(announcements).toHaveLength(1);
  });

  it('reports "unsupported" in a non-secure context without navigator.clipboard', async () => {
    installClipboard(undefined);
    harness = createHarness(OUTSIDE_XML, (doc) => TextSelection.create(doc, textPosAfter(doc, 'Tail')));
    const gap = bodyGapPos(OUTSIDE_XML, 1);

    await expect(pasteFromClipboardAtPos(harness.view, gap, options())).resolves.toBe('unsupported');
    expect(hints).toEqual(['unsupported']);
    expect(harness.view.state.selection).toBeInstanceOf(GapCursor);
  });

  it('is a no-op on a read-only editor and never touches the clipboard', async () => {
    let reads = 0;
    installClipboard({
      read: async () => {
        reads += 1;
        return [clipboardItem({ plainText: 'blocked' })];
      },
    });
    harness = createHarness(OUTSIDE_XML, (doc) => TextSelection.create(doc, textPosAfter(doc, 'Tail')));
    const before = currentXml(harness);

    await expect(
      pasteFromClipboardAtPos(harness.view, bodyGapPos(OUTSIDE_XML, 1), options({ isReadOnly: () => true })),
    ).resolves.toBe('ignored');
    expect(reads).toBe(0);
    expect(currentXml(harness)).toBe(before);
  });
});
