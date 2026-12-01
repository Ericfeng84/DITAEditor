// @vitest-environment jsdom
/**
 * Phase 16 review redesign — modular review workbench.
 *
 * The suite is intentionally layered:
 *  - pure XML helpers and the inline renderer are tested in isolation (no fetch, no store),
 *  - the single-segment rich editor is driven through a small harness,
 *  - the page is exercised through every layout, navigation path and guard.
 *
 * Nothing here mocks `@dita/core`: the lossless round-trip, live QA and CALS/`navtitle` rules are the
 * real kernel, so a regression in the kernel surfaces here too.
 */
import { useState } from 'react';
import { EditorView } from '@codemirror/view';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t as translate } from '../src/i18n/index.js';
import { useLocaleStore } from '../src/i18n/index.js';
import { useGitStore } from '../src/store/git-store';
import { useEditorStore } from '../src/store/editor-store';
import { useTranslationStore } from '../src/store/translation-store.js';
import type {
  TranslationAiReviewReport,
  TranslationDitaOtItemReport,
  TranslationItemView,
  TranslationReviewPayload,
  TranslationReviewSiblingView,
  TranslationSegmentReviewView,
} from '../src/services/translation-api.js';
import type { IdentityResponse, IdentityUser } from '../src/services/identity-api.js';
import { BilingualReviewPage } from '../src/translation/BilingualReviewPage';
import { isRtlLang } from '../src/translation/target-languages.js';
import { defaultSplitPercent } from '../src/translation/review/SideBySideView.js';
import { DitaInlineRenderer } from '../src/translation/review/DitaInlineRenderer.js';
import { RichInlineSegmentEditor } from '../src/translation/review/RichInlineSegmentEditor.js';
import {
  buildTargetXmlForSave,
  escapeXmlText,
  extractInnerXml,
  findMissingSourceInlineTags,
  fragmentToPlainText,
  isSelfClosingElement,
  parseInnerFragment,
  splitOuterElement,
} from '../src/translation/review/segment-xml-utils.js';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const USER: IdentityUser = {
  id: 'u-translator-lin',
  displayName: '林知远',
  initials: '林',
  email: 'lin@dita.local',
  color: '#0f766e',
  role: 'writer',
};

const IDENTITY: IdentityResponse = { currentUser: USER, users: [USER] };

const SOURCE_PATH = 'topics/gateway-setup.dita';
const TARGET_PATH = 'topics/gateway-setup.dita';

const EMPTY_COUNTS = {
  total: 0,
  synced: 0,
  outdated: 0,
  untranslated: 0,
  inQueue: 0,
  inReview: 0,
  draftReady: 0,
  metadataOnly: 0,
  sourceDeleted: 0,
  sourceRenamed: 0,
  progressPercent: 0,
};

const XREF =
  '<xref href="../references/publish-themes.dita" scope="local" format="dita">';
const INLINE_SOURCE =
  `<p id="p-1">Use the <b>widget</b> from <codeph>ditaeditor</codeph>; see ${XREF}themes</xref> ` +
  '<keyword keyref="prod_name"/>.</p>';
const INLINE_TARGET_INNER =
  `使用 <b>小组件</b>，来自 <codeph>ditaeditor</codeph>；参见 ${XREF}主题</xref> ` +
  '<keyword keyref="prod_name"/>。';

/** Same concept, Arabic target: real RTL prose instead of a `dir`-only assertion. */
const INLINE_TARGET_AR =
  `استخدم <b>الودجت</b> من <codeph>ditaeditor</codeph>؛ انظر ${XREF}السمات</xref> ` +
  '<keyword keyref="prod_name"/>.';

function makeItem(overrides: Partial<TranslationItemView> = {}): TranslationItemView {
  return {
    id: 'item-1',
    jobId: 'job-1',
    linkId: 'link-1',
    sourcePath: SOURCE_PATH,
    targetPath: TARGET_PATH,
    status: 'ready_for_review',
    modeUsed: 'incremental',
    sourceCommit: 'abc1234',
    prevSourceCommit: 'abc0000',
    reviewerId: null,
    reusedSegments: 12,
    translatedSegments: 4,
    retryCount: 0,
    error: null,
    qaErrorCount: 0,
    qaWarningCount: 0,
    updatedAt: '2026-01-04T00:00:00.000Z',
    ...overrides,
  };
}

function inlineSegment(): TranslationSegmentReviewView {
  return {
    segmentId: 'seg-inline',
    elementTag: 'p',
    elementId: 'p-1',
    structuralPath: 'concept/conbody/p[1]',
    changeKind: 'modified',
    protected: false,
    protectedReason: null,
    currSourceXml: INLINE_SOURCE,
    sourceText: 'Use the widget from ditaeditor; see themes prod_name.',
    prevSourceText: null,
    prevTargetText: null,
    proposedTargetXml: `<p id="p-1">${INLINE_TARGET_INNER}</p>`,
    proposedTargetText: '使用 小组件，来自 ditaeditor；参见 主题 prod_name。',
    glossaryHits: [
      {
        termId: 'term-gateway',
        sourceTerm: 'gateway',
        targetTerm: '网关',
        matchedText: 'gateway',
        doNotTranslate: false,
        caseSensitive: false,
        forbiddenTargets: ['闸道'],
        contextNote: 'Product name for the API gateway.',
      },
    ],
    qaIssues: [],
  };
}

const SIBLINGS: TranslationReviewSiblingView[] = [
  {
    itemId: 'item-1',
    sourcePath: SOURCE_PATH,
    targetPath: TARGET_PATH,
    status: 'ready_for_review',
    qaErrorCount: 0,
    qaWarningCount: 1,
  },
  {
    itemId: 'item-2',
    sourcePath: 'topics/reference.dita',
    targetPath: 'topics/reference.dita',
    status: 'queued',
    qaErrorCount: 0,
    qaWarningCount: 0,
  },
  {
    itemId: 'item-3',
    sourcePath: 'topics/appendix.dita',
    targetPath: 'topics/appendix.dita',
    status: 'checked_in',
    qaErrorCount: 0,
    qaWarningCount: 0,
  },
];

function makeReview(overrides: Partial<TranslationReviewPayload> = {}): TranslationReviewPayload {
  return {
    item: makeItem(),
    link: {
      id: 'link-1',
      sourceManualId: 'manual-src',
      targetManualId: 'manual-zh',
      sourceBranch: 'main',
      targetBranch: 'main',
      sourceLang: 'en-US',
      targetLang: 'zh-CN',
    },
    sourcePath: SOURCE_PATH,
    targetPath: TARGET_PATH,
    sourceXml: INLINE_SOURCE,
    prevSourceXml: null,
    targetBaselineXml: `<p id="p-1">${INLINE_TARGET_INNER}</p>`,
    proposedXml: `<p id="p-1">${INLINE_TARGET_INNER}</p><codeblock>keep me</codeblock>`,
    segments: [
      inlineSegment(),
      {
        segmentId: 'seg-code',
        elementTag: 'codeblock',
        elementId: null,
        structuralPath: 'concept/conbody/codeblock[1]',
        changeKind: 'protected',
        protected: true,
        protectedReason: 'xml:space="preserve"',
        currSourceXml: '<codeblock>keep me</codeblock>',
        sourceText: 'keep me',
        prevSourceText: null,
        prevTargetText: null,
        proposedTargetXml: '<codeblock>keep me</codeblock>',
        proposedTargetText: 'keep me',
        glossaryHits: [],
        qaIssues: [],
      },
      {
        segmentId: 'seg-plain',
        elementTag: 'p',
        elementId: null,
        structuralPath: 'concept/conbody/p[2]',
        changeKind: 'unchanged',
        protected: false,
        protectedReason: null,
        currSourceXml: '<p>Restart the service.</p>',
        sourceText: 'Restart the service.',
        prevSourceText: null,
        prevTargetText: '重启服务。',
        proposedTargetXml: '<p>重启服务。</p>',
        proposedTargetText: '重启服务。',
        glossaryHits: [],
        qaIssues: [],
      },
    ],
    glossary: [
      {
        termId: 'term-gateway',
        glossaryId: 'glossary-1',
        scope: 'global',
        sourceTerm: 'gateway',
        targetTerm: '网关',
        caseSensitive: false,
        doNotTranslate: false,
        forbiddenTargets: ['闸道'],
        contextNote: 'Product name for the API gateway.',
      },
    ],
    qaReport: { issues: [], errorCount: 0, warningCount: 0, checkedSegments: 3 },
    lock: {
      userId: USER.id,
      userName: USER.displayName,
      lockedAt: '2026-01-03T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
      isMine: true,
    },
    canReview: true,
    siblings: SIBLINGS,
    ...overrides,
  };
}

/**
 * The default fixture translated to Arabic: the review surfaces must render this target with
 * `dir="rtl"`/`lang="ar-SA"` while the source column and the two-column shell stay LTR.
 */
function arabicReview(): TranslationReviewPayload {
  const base = makeReview();
  const arabicXml = `<p id="p-1">${INLINE_TARGET_AR}</p>`;
  return {
    ...base,
    link: { ...base.link, targetLang: 'ar-SA' },
    targetBaselineXml: arabicXml,
    proposedXml: arabicXml,
    segments: base.segments.map((segment) =>
      segment.segmentId === 'seg-inline'
        ? {
            ...segment,
            proposedTargetXml: arabicXml,
            proposedTargetText: fragmentToPlainText(INLINE_TARGET_AR),
          }
        : segment,
    ),
  };
}

/**
 * A concept + task slice with real containers: the flat segment list only carries `structuralPath`,
 * so this fixture is the one that proves the immersive view rebuilds `<ul>`, `<ol>` steps and `<h1>`.
 */
function readingOutlineReview(): TranslationReviewPayload {
  const segment = (
    segmentId: string,
    elementTag: string,
    structuralPath: string,
    source: string,
    target: string,
  ): TranslationSegmentReviewView => ({
    ...inlineSegment(),
    segmentId,
    elementTag,
    elementId: null,
    structuralPath,
    changeKind: 'unchanged',
    protected: false,
    protectedReason: null,
    currSourceXml: source,
    sourceText: fragmentToPlainText(source),
    prevSourceText: null,
    prevTargetText: null,
    proposedTargetXml: target,
    proposedTargetText: fragmentToPlainText(target),
    glossaryHits: [],
    qaIssues: [],
  });

  return {
    ...makeReview(),
    sourceXml: '',
    targetBaselineXml: null,
    proposedXml: '<concept><title>网关设置</title></concept>',
    segments: [
      segment('seg-title', 'title', '/concept[0]/title[0]', '<title>Gateway setup</title>', '<title>网关设置</title>'),
      segment('seg-li-1', 'p', '/concept[0]/conbody[0]/ul[0]/li[0]/p[0]', '<p>Stop the gateway.</p>', '<p>停止网关。</p>'),
      segment('seg-li-2', 'p', '/concept[0]/conbody[0]/ul[0]/li[1]/p[0]', '<p>Start the gateway.</p>', '<p>启动网关。</p>'),
      segment('seg-cmd', 'cmd', '/task[0]/taskbody[0]/steps[0]/step[0]/cmd[0]', '<cmd>Run the check.</cmd>', '<cmd>运行检查。</cmd>'),
    ],
    glossary: [],
    qaReport: { issues: [], errorCount: 0, warningCount: 0, checkedSegments: 4 },
  };
}

/* -------------------------------------------------------------------------- */
/* fetch harness                                                               */
/* -------------------------------------------------------------------------- */

interface FetchCall {
  method: string;
  path: string;
  search: string;
  body: unknown;
  /** Lower-cased request headers: scope assertions (Phase 21) need the `x-dita-*` values. */
  headers: Record<string, string>;
}

type FetchHandler = (call: FetchCall) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function chrome(call: FetchCall): Response | null {
  if (call.path === '/api/identity') return json(IDENTITY);
  if (call.path === '/api/git/status') {
    return json({
      initialized: true,
      hasCommits: true,
      rootDir: '/tmp/gateway',
      branch: 'main',
      primaryBranch: 'main',
      ahead: 0,
      behind: 0,
      isClean: true,
      dirtyFiles: [],
      lastCommit: null,
    });
  }
  if (call.path === '/api/git/locks') return json({ locks: [] });
  return null;
}

function installFetch(handler: FetchHandler): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const queryIndex = raw.indexOf('?');
    const path = queryIndex === -1 ? raw : raw.slice(0, queryIndex);
    const search = queryIndex === -1 ? '' : raw.slice(queryIndex);
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? undefined).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const call: FetchCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path,
      search,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      headers,
    };
    calls.push(call);
    return handler(call);
  });
  return calls;
}

function reviewHandler(
  options: {
    review?: () => TranslationReviewPayload;
    reviewFor?: (itemId: string) => TranslationReviewPayload;
    applyDraft?: () => Response;
  } = {},
): FetchHandler {
  return (call) => {
    const fromChrome = chrome(call);
    if (fromChrome) return fromChrome;
    const reviewMatch = /^\/api\/translation\/items\/([^/]+)\/review$/.exec(call.path);
    if (reviewMatch) {
      const itemId = reviewMatch[1] ?? 'item-1';
      const payload =
        options.reviewFor?.(itemId) ?? options.review?.() ?? makeReview();
      if (call.method === 'PUT') return json(payload);
      return json(payload);
    }
    if (call.path === '/api/translation/items/item-1/apply-draft') {
      if (options.applyDraft) return options.applyDraft();
      return json({
        item: makeItem({ status: 'approved_draft' }),
        draft: {
          filePath: TARGET_PATH,
          op: 'update',
          baseCommit: 'abc1234',
          updatedAt: '2026-01-05T00:00:00.000Z',
        },
        lock: {
          userId: USER.id,
          userName: USER.displayName,
          lockedAt: '2026-01-05T00:00:00.000Z',
          updatedAt: '2026-01-05T00:00:00.000Z',
          isMine: true,
        },
      });
    }
    if (call.path.endsWith('/ai-refine')) return json({});
    return json({});
  };
}

beforeEach(() => {
  useLocaleStore.setState({ locale: 'en' });
  useTranslationStore.getState().reset();
  useGitStore.setState({ identity: IDENTITY, currentUser: USER });
  // The review page shares the editor's persisted read-only tag mode: reset the in-memory slot so
  // one test toggling it never leaks into the next one.
  useEditorStore.setState({
    tagDisplayMode: 'tags',
    editTagDisplayMode: 'tags',
    readOnlyTagDisplayMode: 'none',
  });
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  useTranslationStore.getState().reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

/**
 * Phase 22 renders the XML diff with CodeMirror's `MergeView`, so a pane is no longer a textarea.
 * `EditorView.findFromDOM` keeps the tests honest: they read and dispatch against the real editor
 * state instead of poking at rendered markup.
 */
function cmPane(testId: string): EditorView {
  const view = EditorView.findFromDOM(screen.getByTestId(testId) as HTMLElement);
  if (!view) throw new Error(`no CodeMirror view mounted in ${testId}`);
  return view;
}

function renderReview(itemId = 'item-1') {
  return render(<BilingualReviewPage manualId="manual-src" itemId={itemId} branch="main" />);
}

/** Focus a block and switch it to the raw inner-XML textarea via `</>`. */
async function rawSegmentXml(segmentId: string): Promise<HTMLTextAreaElement> {
  fireEvent.click(screen.getByTestId(`review-target-${segmentId}`));
  const toggle = screen.queryByTestId(`review-xml-toggle-${segmentId}`);
  if (toggle && toggle.getAttribute('aria-pressed') !== 'true') fireEvent.click(toggle);
  return (await screen.findByTestId(`review-segment-xml-${segmentId}`)) as HTMLTextAreaElement;
}

/* -------------------------------------------------------------------------- */
/* 1. segment-xml-utils                                                        */
/* -------------------------------------------------------------------------- */

describe('segment-xml-utils', () => {
  it('extracts inner XML losslessly and keeps comments / PIs / CDATA', () => {
    const xml = '<p id="p-1">a <!-- keep --><?pi x?><b>bold</b><![CDATA[<raw>]]></p>';
    expect(extractInnerXml(xml)).toBe('a <!-- keep --><?pi x?><b>bold</b><![CDATA[<raw>]]>');
    expect(extractInnerXml(`<p>${INLINE_TARGET_INNER}</p>`)).toBe(INLINE_TARGET_INNER);
  });

  it('splits outer elements and detects self-closing siblings', () => {
    expect(isSelfClosingElement('<keyword keyref="prod_name"/>')).toBe(true);
    expect(isSelfClosingElement('<keyword keyref="prod_name" />')).toBe(true);
    expect(isSelfClosingElement('<b>x</b>')).toBe(false);
    const parts = splitOuterElement('<p id="p-1">x</p>');
    expect(parts?.openTag).toBe('<p id="p-1">');
    expect(parts?.innerXml).toBe('x');
    expect(parts?.closeTag).toBe('</p>');
    expect(splitOuterElement('bare text')).toBeNull();
    expect(extractInnerXml('bare text')).toBe('bare text');
  });

  it('projects a fragment to plain text without leaking markup', () => {
    expect(fragmentToPlainText(INLINE_TARGET_INNER)).toBe(
      '使用 小组件，来自 ditaeditor；参见 主题 。',
    );
    expect(escapeXmlText('R&D <x>')).toBe('R&amp;D &lt;x&gt;');
  });

  it('parses inner fragments with numeric node types (never instanceof slimdom)', () => {
    const nodes = parseInnerFragment(`${INLINE_TARGET_INNER}<!-- tail -->`);
    expect(nodes).not.toBeNull();
    const types = (nodes ?? []).map((node) => node.nodeType as number);
    expect(types).toContain(1); // element
    expect(types).toContain(3); // text
    expect(types).toContain(8); // comment
    expect(parseInnerFragment('<b>unclosed')).toBeNull();
  });

  it('rebuilds target XML per segment shape: attribute, fragment, plain text', () => {
    // Attribute segments carry bare text as their `currSourceXml`, so nothing gets re-wrapped.
    const attr = {
      ...inlineSegment(),
      attributeName: 'navtitle',
      elementTag: 'topichead',
      currSourceXml: 'Getting started',
    };
    expect(buildTargetXmlForSave(attr, '入门 & 安装')).toBe('入门 &amp; 安装');

    const block = inlineSegment();
    expect(buildTargetXmlForSave(block, INLINE_TARGET_INNER)).toBe(
      `<p id="p-1">${INLINE_TARGET_INNER}</p>`,
    );
    // Plain text (no markup) inside an element is escaped exactly once.
    expect(
      buildTargetXmlForSave(
        { ...block, currSourceXml: '<p>重启服务。</p>', proposedTargetXml: '<p>重启服务。</p>' },
        'A & B',
      ),
    ).toBe('<p>A &amp; B</p>');
    // Already well-formed inner XML passes through untouched.
    expect(buildTargetXmlForSave(block, '<b>x</b>')).toBe('<p id="p-1"><b>x</b></p>');
  });

  it('finds source inline tags that the translation dropped, with snippets and labels', () => {
    const missing = findMissingSourceInlineTags(
      INLINE_SOURCE,
      '使用 小组件，来自 ditaeditor；参见 主题 。',
    );
    expect(missing.map((tag) => tag.tagName)).toEqual(['b', 'codeph', 'xref', 'keyword']);
    expect(missing.map((tag) => tag.label)).toEqual([
      '<b>',
      '<codeph>',
      '<xref>',
      'key:prod_name',
    ]);
    expect(missing[0]?.snippet).toBe('<b>widget</b>');
    expect(missing[3]?.snippet).toBe('<keyword keyref="prod_name"/>');
    expect(missing[2]?.href).toBe('../references/publish-themes.dita');

    // Multiset comparison: one `<b>` in the target still leaves the second source `<b>` missing.
    const twoBold = '<p><b>a</b> and <b>b</b></p>';
    expect(findMissingSourceInlineTags(twoBold, '<b>a</b>').map((tag) => tag.label)).toEqual([
      '<b>',
    ]);
    expect(findMissingSourceInlineTags('<p><b>a</b></p>', '<b>a</b>')).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. DitaInlineRenderer                                                       */
/* -------------------------------------------------------------------------- */

describe('DitaInlineRenderer', () => {
  it('renders DITA semantics once — no duplicated plain text, no raw XML', () => {
    const { container } = render(<DitaInlineRenderer innerXml={INLINE_TARGET_INNER} />);
    expect(container.textContent?.match(/小组件/g)).toHaveLength(1);
    expect(container.textContent).not.toContain('<b>');
    expect(container.textContent).not.toContain('keyref');
    expect(container.querySelectorAll('b')).toHaveLength(1);
    expect(container.querySelector('codeph, .review-inline-code')?.textContent).toBe('ditaeditor');
    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      '../references/publish-themes.dita',
    );
  });

  it('renders `<keyword keyref="prod_name"/>` as a compact key chip with the XML as tooltip', () => {
    const { container } = render(<DitaInlineRenderer innerXml='<keyword keyref="prod_name"/>' />);
    const chip = container.querySelector('.dita-nv-keyword');
    expect(chip).not.toBeNull();
    expect(chip?.querySelector('.dita-nv-ref-badge')?.textContent).toBe('prod_name');
    expect(chip?.getAttribute('title')).toBe('<keyword keyref="prod_name"/>');
    expect(container.textContent).toBe('prod_name');
  });

  it('shows compact inline tag badges only when tagMode is on', () => {
    const { container, rerender } = render(<DitaInlineRenderer innerXml={INLINE_TARGET_INNER} />);
    expect(container.querySelectorAll('.review-inline-tag')).toHaveLength(0);

    rerender(<DitaInlineRenderer innerXml={INLINE_TARGET_INNER} tagMode="tags" />);
    const badges = [...container.querySelectorAll('.review-inline-tag')].map(
      (node) => node.textContent,
    );
    expect(badges).toContain('<b>');
    expect(badges).toContain('</b>');
    expect(badges).toContain('<xref>');
    expect(container.querySelectorAll('b')).toHaveLength(1);

    // `full` folds the attributes into the opening badge, exactly like the visual editor.
    rerender(<DitaInlineRenderer innerXml={INLINE_TARGET_INNER} tagMode="full" />);
    const fullBadges = [...container.querySelectorAll('.review-inline-tag')].map(
      (node) => node.textContent,
    );
    expect(fullBadges).toContain('<keyword keyref="prod_name">');
    expect(
      fullBadges.some((badge) => /^<xref href="[^"]*" scope="local" format="dita">$/.test(badge ?? '')),
    ).toBe(true);
  });

  it('highlights glossary source matches and degrades malformed XML to readable text', () => {
    const hit = inlineSegment().glossaryHits;
    const { container } = render(
      <DitaInlineRenderer innerXml="gateway and Gateway" glossaryHits={hit} />,
    );
    expect(container.querySelectorAll('mark.review-glossary-mark')).toHaveLength(2);

    const malformed = render(<DitaInlineRenderer innerXml="<b>broken" testId="inline" />);
    expect(malformed.getByTestId('inline').getAttribute('data-malformed')).toBe('true');
    expect(malformed.getByTestId('inline').textContent).toBe('broken');
  });
});

/* -------------------------------------------------------------------------- */
/* 3. RichInlineSegmentEditor                                                  */
/* -------------------------------------------------------------------------- */

function EditorHarness({
  segment,
  initialValue,
  tagMode = 'none',
}: {
  segment: TranslationSegmentReviewView;
  initialValue: string;
  tagMode?: 'none' | 'tags' | 'full';
}) {
  const [value, setValue] = useState(initialValue);
  const [request, setRequest] = useState<{ segmentId: string; text: string; nonce: number } | null>(
    null,
  );
  const missingTags = findMissingSourceInlineTags(
    extractInnerXml(segment.currSourceXml),
    value,
  );
  return (
    <div>
      <button
        type="button"
        data-testid="request-insert"
        onClick={() => setRequest({ segmentId: segment.segmentId, text: '网关', nonce: 1 })}
      >
        insert
      </button>
      <RichInlineSegmentEditor
        segment={segment}
        value={value}
        onChange={setValue}
        tagMode={tagMode}
        missingTags={missingTags}
        t={translate}
        insertRequest={request}
      />
      <output data-testid="editor-value">{value}</output>
    </div>
  );
}

describe('RichInlineSegmentEditor', () => {
  it('mounts a one-block ProseMirror editor and keeps inline attributes lossless', async () => {
    const segment = inlineSegment();
    render(<EditorHarness segment={segment} initialValue={INLINE_TARGET_INNER} />);

    const editor = await screen.findByTestId('review-segment-editor-seg-inline');
    expect(editor.getAttribute('data-mode')).toBe('visual');
    expect(editor.querySelector('.ProseMirror')).not.toBeNull();
    // `<keyword keyref>` is a protected chip, not editable text.
    expect(editor.querySelector('.dita-nv-keyword')).not.toBeNull();
    expect(screen.getByTestId('editor-value').textContent).toBe(INLINE_TARGET_INNER);
  });

  it('inserts a glossary term at the caret without splitting or flattening the block', async () => {
    const segment = inlineSegment();
    render(<EditorHarness segment={segment} initialValue={INLINE_TARGET_INNER} />);
    await screen.findByTestId('review-segment-editor-seg-inline');

    fireEvent.click(screen.getByTestId('request-insert'));

    await waitFor(() => expect(screen.getByTestId('editor-value').textContent).toContain('网关'));
    const value = screen.getByTestId('editor-value').textContent ?? '';
    expect(value).toContain('<b>小组件</b>');
    expect(value).toContain(XREF);
    expect(value).toContain('<keyword keyref="prod_name"/>');
    expect(value).not.toContain('<p');
  });

  it('offers one-click chips for source inline tags the translation dropped', async () => {
    const segment = inlineSegment();
    render(<EditorHarness segment={segment} initialValue="使用 小组件。" />);

    const chips = await screen.findAllByTestId(/^review-insert-tag-seg-inline-/);
    expect(chips.length).toBeGreaterThan(0);
    expect(chips.some((chip) => chip.textContent?.includes('<b>'))).toBe(true);

    fireEvent.click(chips[0] as HTMLElement);
    await waitFor(() =>
      expect(screen.getByTestId('editor-value').textContent).toContain('<b>widget</b>'),
    );
  });

  it('switches a single segment to raw XML editing and keeps malformed drafts in XML mode', async () => {
    const segment = inlineSegment();
    render(<EditorHarness segment={segment} initialValue={INLINE_TARGET_INNER} />);
    await screen.findByTestId('review-segment-editor-seg-inline');

    fireEvent.click(screen.getByTestId('review-xml-toggle-seg-inline'));
    const raw = (await screen.findByTestId('review-segment-xml-seg-inline')) as HTMLTextAreaElement;
    expect(raw.value).toBe(INLINE_TARGET_INNER);

    fireEvent.change(raw, { target: { value: '<b>broken' } });
    expect(screen.getByTestId('editor-value').textContent).toBe('<b>broken');
    // Still the textarea: malformed XML never silently becomes a visual document.
    expect(screen.getByTestId('review-xml-toggle-seg-inline').getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByTestId('review-segment-editor-seg-inline').getAttribute('data-mode')).toBe(
      'xml',
    );
  });

  it('renders `<keyword keyref="prod_name"/>` visibly inside ProseMirror (attributes live in rawAttrs)', async () => {
    const segment = inlineSegment();
    render(
      <EditorHarness segment={segment} initialValue='<keyword keyref="prod_name"/>' />,
    );

    const editor = await screen.findByTestId('review-segment-editor-seg-inline');
    const chip = editor.querySelector('.dita-nv-keyword');
    expect(chip).not.toBeNull();
    // The bug: reading `node.attrs.keyref` left an empty span, so the keyword vanished.
    expect(chip?.textContent).toBe('key:prod_name');
    expect(chip?.getAttribute('title')).toBe('<keyword keyref="prod_name"/>');
    expect(chip?.querySelector('.dita-nv-ref-badge')?.getAttribute('contenteditable')).toBe(
      'false',
    );
    expect(editor.textContent).toContain('prod_name');
    expect(screen.getByTestId('editor-value').textContent).toBe(
      '<keyword keyref="prod_name"/>',
    );
  });

  it('forces raw mode for attribute segments and read-only mode for protected blocks', async () => {
    const attr = { ...inlineSegment(), attributeName: 'navtitle', elementTag: 'topichead' };
    const { unmount } = render(<EditorHarness segment={attr} initialValue="入门 & 安装" />);
    const attrRaw = (await screen.findByTestId('review-segment-xml-seg-inline')) as HTMLTextAreaElement;
    expect(attrRaw.value).toBe('入门 & 安装');
    expect(screen.queryByTestId('review-xml-toggle-seg-inline')).toBeNull();
    unmount();

    const protectedSegment: TranslationSegmentReviewView = {
      ...inlineSegment(),
      protected: true,
      protectedReason: 'xml:space="preserve"',
      segmentId: 'seg-protected',
      elementTag: 'codeblock',
    };
    render(<EditorHarness segment={protectedSegment} initialValue="keep me" />);
    const protectedRaw = (await screen.findByTestId(
      'review-segment-xml-seg-protected',
    )) as HTMLTextAreaElement;
    expect(protectedRaw.readOnly).toBe(true);
    expect(protectedRaw.value).toBe('keep me');
  });

  it('paints Oxygen chevrons inside the segment editor only when tagMode is on', async () => {
    const segment = inlineSegment();
    const { rerender } = render(<EditorHarness segment={segment} initialValue={INLINE_TARGET_INNER} />);
    await screen.findByTestId('review-segment-editor-seg-inline');
    expect(document.querySelectorAll('.review-segment-editor__host .dita-ox-tag')).toHaveLength(0);

    // Same component instance: the mode switch must repaint decorations, not remount the view.
    rerender(<EditorHarness segment={segment} initialValue={INLINE_TARGET_INNER} tagMode="tags" />);
    await waitFor(() =>
      expect(
        document.querySelectorAll('.review-segment-editor__host .dita-ox-tag').length,
      ).toBeGreaterThan(0),
    );
    expect(document.querySelector('.review-segment-editor__host .dita-ox-name')?.textContent).toBe(
      'b',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Page: views                                                              */
/* -------------------------------------------------------------------------- */

describe('isRtlLang', () => {
  it('detects the script from the primary subtag, case-insensitively', () => {
    expect(isRtlLang('ar')).toBe(true);
    expect(isRtlLang('ar-SA')).toBe(true);
    expect(isRtlLang('AR-sa')).toBe(true);
    expect(isRtlLang('he-IL')).toBe(true);
    expect(isRtlLang('fa-IR')).toBe(true);
  });

  it('never guesses RTL for LTR, empty or missing tags', () => {
    expect(isRtlLang('zh-CN')).toBe(false);
    expect(isRtlLang('en-US')).toBe(false);
    // A region must not rescue an unknown primary subtag, and blank input stays LTR.
    expect(isRtlLang('')).toBe(false);
    expect(isRtlLang('   ')).toBe(false);
    expect(isRtlLang(null)).toBe(false);
    expect(isRtlLang(undefined)).toBe(false);
  });
});

describe('BilingualReviewPage views', () => {
  it('renders side by side blocks inside ONE shared row so both columns stay aligned', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    expect(screen.getByTestId('review-side-by-side')).toBeTruthy();
    for (const segmentId of ['seg-inline', 'seg-code', 'seg-plain']) {
      const row = screen.getByTestId(`review-row-${segmentId}`);
      expect(row.className).toContain('grid');
      expect(within(row).getByTestId(`review-source-${segmentId}`)).toBeTruthy();
      expect(within(row).getByTestId(`review-target-${segmentId}`)).toBeTruthy();
    }
    // Clean typography by default: no editor until the reviewer focuses a block.
    expect(screen.queryByTestId('review-segment-editor-seg-inline')).toBeNull();
    expect(screen.getByTestId('review-target-seg-inline').textContent).toContain('小组件');
  });

  it('swaps source/target order in the stacked editorial view and remembers the choice', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-view-stacked'));
    const row = screen.getByTestId('review-row-seg-inline');
    const order = (): string[] =>
      [...row.querySelectorAll('[data-testid^="review-target-"], [data-testid^="review-source-"]')]
        .map((node) => node.getAttribute('data-testid') ?? '')
        .filter((id) => id === 'review-target-seg-inline' || id === 'review-source-seg-inline');
    expect(order()).toEqual(['review-target-seg-inline', 'review-source-seg-inline']);

    fireEvent.click(screen.getByTestId('review-order-source-top'));
    expect(order()).toEqual(['review-source-seg-inline', 'review-target-seg-inline']);
    expect(window.localStorage.getItem('ditaeditor.review.view')).toBe('stacked');
  });

  it('hover-reading shows a floating counterpart card and pins it into an editor drawer', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-view-hoverReading'));
    expect(screen.getByTestId('review-hover-view')).toBeTruthy();
    const row = screen.getByTestId('review-row-seg-inline');
    expect(within(row).getByTestId('review-target-seg-inline')).toBeTruthy();

    fireEvent.mouseOver(row);
    const card = await screen.findByTestId('review-hover-card-seg-inline');
    expect(card.textContent).toContain('widget');
    expect(card.getAttribute('data-placement')).toBeTruthy();

    fireEvent.click(within(row).getByTestId('review-target-seg-inline'));
    expect(await screen.findByTestId('review-hover-editor-seg-inline')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('review-hover-editor-seg-inline')).toBeNull());

    // Primary language toggle: the document becomes the source text.
    fireEvent.click(screen.getByTestId('review-primary-source'));
    expect(within(screen.getByTestId('review-row-seg-inline')).getByTestId('review-source-seg-inline')).toBeTruthy();
  });

  it('reads the immersive view as a real document outline without tag chrome', async () => {
    installFetch(reviewHandler({ review: () => readingOutlineReview() }));
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-view-hoverReading'));
    const view = screen.getByTestId('review-hover-view');

    // `<title>` becomes a heading, `<ul>/<li>` a real list, `<steps>/<step>/cmd` a real <ol>.
    expect(view.querySelector('h2')?.textContent).toBe('网关设置');
    const list = view.querySelector('ul.review-reading__list');
    expect(list).not.toBeNull();
    expect(list?.querySelectorAll(':scope > li')).toHaveLength(2);
    expect(list?.querySelectorAll(':scope > li')[0]?.textContent).toContain('停止网关');
    expect(view.querySelector('ol.review-reading__list--steps li')).not.toBeNull();
    expect(view.querySelectorAll('ol.review-reading__list--steps li')).toHaveLength(1);

    // Default `none`: no gutter tag chips anywhere in the reading surface.
    expect(view.querySelectorAll('.review-tag')).toHaveLength(0);

    // Phase 21 Q2 — the reading surface has no tag disclosure at all (it prints the published
    // document); the switch comes back in the grid views, where tag chrome is an editing aid.
    expect(
      screen.queryByRole('combobox', { name: translate('visual.tagModeGroupAria') }),
    ).toBeNull();

    fireEvent.click(screen.getByTestId('review-view-sideBySide'));
    const select = screen.getByRole('combobox', {
      name: translate('visual.tagModeGroupAria'),
    }) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'tags' } });
    expect(select.value).toBe('tags');
    expect(useEditorStore.getState().readOnlyTagDisplayMode).toBe('tags');
  });

  it('keeps the XML diff read-only baseline beside an editable proposal', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-view-xmlDiff'));
    expect(screen.getByTestId('review-xml-diff')).toBeTruthy();

    // Left pane: the T0 baseline the reviewer must not touch.
    const baseline = cmPane('review-xml-baseline');
    expect(baseline.state.doc.toString()).toContain('小组件');
    expect(baseline.state.facet(EditorView.editable)).toBe(false);

    // Right pane: the T1 proposal, editable and wired back into the page draft.
    const editor = cmPane('review-xml-editor');
    expect(editor.state.facet(EditorView.editable)).toBe(true);
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: '<p>手动修订</p>' },
    });
    await waitFor(() =>
      expect(cmPane('review-xml-editor').state.doc.toString()).toBe('<p>手动修订</p>'),
    );
    expect(screen.getByTestId('review-xml-wellformed').getAttribute('data-state')).toBe('ok');
    expect(window.localStorage.getItem('ditaeditor.review.view')).toBe('xmlDiff');
  });

  it('tags an Arabic target as RTL without mirroring the two-column shell', async () => {
    installFetch(reviewHandler({ review: () => arabicReview() }));
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    // The target paragraph carries the direction *and* the language of the translation.
    const targetText = screen.getByTestId('review-target-text-seg-inline');
    expect(targetText.getAttribute('dir')).toBe('rtl');
    expect(targetText.getAttribute('lang')).toBe('ar-SA');
    expect(targetText.textContent).toContain('الودجت');

    // Source prose stays LTR with its own language tag, and the row/cells are untouched: a `dir`
    // on the grid would have mirrored the whole workbench.
    const sourceCell = screen.getByTestId('review-source-seg-inline');
    expect(sourceCell.querySelector('[dir="ltr"][lang="en-US"]')).not.toBeNull();
    const row = screen.getByTestId('review-row-seg-inline');
    expect(row.className).toContain('grid');
    expect(row.getAttribute('dir')).toBeNull();
    expect(screen.getByTestId('review-target-seg-inline').getAttribute('dir')).toBeNull();

    // The WYSIWYG surface types RTL even though the segment toolbar stays in the UI direction.
    fireEvent.click(screen.getByTestId('review-target-seg-inline'));
    const editor = await screen.findByTestId('review-segment-editor-seg-inline');
    const host = editor.querySelector('.review-segment-editor__host');
    expect(host?.getAttribute('dir')).toBe('rtl');
    expect(host?.getAttribute('lang')).toBe('ar-SA');

    // Reading layout: the block itself follows the primary language, so headings and list markers
    // mirror too (the hover gutter stays a physical column).
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));
    expect(screen.getByTestId('review-row-seg-inline').getAttribute('dir')).toBe('rtl');
    expect(screen.getByTestId('review-row-seg-inline').getAttribute('lang')).toBe('ar-SA');
  });

  it('keeps a zh-CN target left-to-right with the unchanged layout', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const targetText = screen.getByTestId('review-target-text-seg-inline');
    expect(targetText.getAttribute('dir')).toBe('ltr');
    expect(targetText.getAttribute('lang')).toBe('zh-CN');
    const row = screen.getByTestId('review-row-seg-inline');
    expect(row.className).toContain('grid');
    expect(row.getAttribute('dir')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 4b. Page: CAT side-by-side grid                                             */
/* -------------------------------------------------------------------------- */

describe('side-by-side CAT grid', () => {
  it('derives the default split from each side’s script instead of a fixed 50/50', () => {
    expect(defaultSplitPercent('zh-CN', 'ru-RU')).toBe(42);
    expect(defaultSplitPercent('en-US', 'zh-CN')).toBe(58);
    expect(defaultSplitPercent('en-US', 'de-DE')).toBe(50);
    // CJK is a script family, not a region: Japanese and Korean sources behave like Chinese.
    expect(defaultSplitPercent('ja-JP', 'en-US')).toBe(42);
    expect(defaultSplitPercent('ko', 'fr-FR')).toBe(42);
    // Same family (or an unknown side) stays balanced so no column gets an arbitrary bias.
    expect(defaultSplitPercent('zh-CN', 'zh-TW')).toBe(50);
    expect(defaultSplitPercent(null, 'zh-CN')).toBe(58);
    expect(defaultSplitPercent(null, null)).toBe(50);
  });

  it('opens the compact sheet with a smart --review-split and one gutter per row', async () => {
    const base = makeReview();
    installFetch(
      reviewHandler({
        review: () => ({
          ...base,
          link: { ...base.link, sourceLang: 'zh-CN', targetLang: 'en-US' },
        }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const sheet = screen.getByTestId('review-sbs-sheet');
    expect(sheet.style.getPropertyValue('--review-split')).toBe('42%');
    expect(sheet.className).toContain('max-w-[1140px]');

    const handle = screen.getByTestId('review-split-handle');
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-valuenow')).toBe('42');

    const row = screen.getByTestId('review-row-seg-inline');
    expect(row.className).toContain('review-sbs-grid');
    // Index, tag chip and change-kind pill live in the gutter instead of above the prose.
    const gutter = within(row).getByTestId('review-gutter-seg-inline');
    expect(within(gutter).getByTestId('review-row-index-seg-inline').textContent).toBe('#1');
    expect(gutter.getAttribute('data-change-kind')).toBe('modified');
    expect(within(gutter).getByText(translate('translation.changeKind.modified'))).toBeTruthy();

    // Neither prose column stacks a metadata row: both start on the shared top baseline.
    const sourceCell = within(row).getByTestId('review-source-seg-inline');
    const targetCell = within(row).getByTestId('review-target-seg-inline');
    expect(sourceCell.querySelector('.review-cell__meta')).toBeNull();
    expect(targetCell.querySelector('.review-cell__meta')).toBeNull();
    expect(sourceCell.querySelector('[dir]')?.textContent).toContain('widget');
    expect(targetCell.querySelector('[dir]')?.getAttribute('dir')).toBe('ltr');
  });

  it('keeps the gutter to two compact lines when tag mode is on', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const select = screen.getByRole('combobox', {
      name: translate('visual.tagModeGroupAria'),
    }) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'tags' } });

    const gutter = screen.getByTestId('review-gutter-seg-inline');
    // `#n`, the dirty flag and the change-kind pill share ONE inline row; the tag chip is the only
    // second line, so a one-line segment stays ~2 lines tall instead of 3 stacked rows.
    expect(gutter.children).toHaveLength(2);
    const head = gutter.firstElementChild as HTMLElement;
    expect(head.className).toContain('items-center');
    const index = within(head).getByTestId('review-row-index-seg-inline');
    expect(index.textContent).toBe('#1');
    expect(index.className).toContain('shrink-0');
    expect(within(head).getByText(translate('translation.changeKind.modified'))).toBeTruthy();

    const tag = within(gutter).getByTestId('review-tag-seg-inline');
    expect(head.contains(tag)).toBe(false);
    expect(tag.className).toContain('truncate');
    expect(tag.className).toContain('max-w-full');
  });

  it('drops the row actions into flow while the segment editor is open', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    // Idle rows float the cluster in the top-right corner, over the prose.
    const idleActions = screen.getByTestId('review-refine-seg-inline')
      .parentElement as HTMLElement;
    expect(idleActions.className).toContain('absolute');
    expect(idleActions.className).toContain('border-slate-200/80');

    fireEvent.click(screen.getByTestId('review-target-seg-inline'));
    const row = screen.getByTestId('review-row-seg-inline');
    expect(row.getAttribute('data-editing')).toBe('true');

    // Editing hands the top-right corner to `SegmentEditorPanel`'s own rich-text / XML toggle, so
    // the cluster must stop floating and sit in flow above the editor instead of covering it.
    const editingActions = within(row).getByTestId('review-refine-seg-inline')
      .parentElement as HTMLElement;
    expect(editingActions.className).toContain('mb-1');
    expect(editingActions.className).toContain('justify-end');
    expect(editingActions.className).not.toContain('absolute');
    expect(within(row).getByTestId('review-refine-seg-inline')).toBeTruthy();
  });

  it('applies a stored split only until the divider is double-clicked', async () => {
    window.localStorage.setItem('ditaeditor.review.split', '66');
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const sheet = screen.getByTestId('review-sbs-sheet');
    expect(sheet.style.getPropertyValue('--review-split')).toBe('66%');

    // Double-click forgets the override and re-derives from the pair (en-US → zh-CN = 58%).
    fireEvent.doubleClick(screen.getByTestId('review-split-handle'));
    expect(sheet.style.getPropertyValue('--review-split')).toBe('58%');
    expect(window.localStorage.getItem('ditaeditor.review.split')).toBeNull();
  });

  it('persists a dragged split and clamps it to the 30–70% band', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('1024'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const sheet = screen.getByTestId('review-sbs-sheet') as HTMLElement;
    sheet.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 1140,
        height: 800,
        right: 1140,
        bottom: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const handle = screen.getByTestId('review-split-handle');

    // 92px gutter + 60% of the sheet → a 60% source track.
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 92 + 684 });
    expect(sheet.style.getPropertyValue('--review-split')).toBe('60%');
    expect(window.localStorage.getItem('ditaeditor.review.split')).toBe('60');

    // Dragging past the edge must never let one language collapse to nothing.
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 92 + 1130 });
    expect(sheet.style.getPropertyValue('--review-split')).toBe('70%');
    fireEvent.pointerUp(handle, { pointerId: 1 });
  });
});

/* -------------------------------------------------------------------------- */
/* 5. Page: navigation, filters and guards                                     */
/* -------------------------------------------------------------------------- */

describe('BilingualReviewPage navigation', () => {
  it('walks the review queue with previous/next and the `1 / 3` file switcher', async () => {
    const calls = installFetch(
      reviewHandler({
        reviewFor: (itemId) =>
          itemId === 'item-2'
            ? makeReview({
                item: makeItem({ id: 'item-2', sourcePath: 'topics/reference.dita', status: 'queued' }),
                sourcePath: 'topics/reference.dita',
              })
            : makeReview(),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    // Single-row header, so file navigation lives in the left queue; jsdom's 1024px viewport
    // starts it collapsed.
    fireEvent.click(screen.getByTestId('review-expand-queue'));
    expect(screen.getByTestId('review-queue-progress').textContent).toContain('1 / 3');
    expect((screen.getByTestId('review-prev-item') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('review-next-item'));
    await waitFor(() =>
      expect(calls.some((call) => call.path === '/api/translation/items/item-2/review')).toBe(true),
    );
    await waitFor(() =>
      expect(window.location.pathname).toContain('/translation/review/item-2'),
    );
    expect(screen.getByTestId('review-queue-progress').textContent).toContain('2 / 3');

    fireEvent.click(screen.getByTestId('review-prev-item'));
    await waitFor(() =>
      expect(window.location.pathname).toContain('/translation/review/item-1'),
    );
  });

  it('filters the switcher to pending files and jumps straight to a chosen file', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-expand-queue'));
    expect(screen.getByTestId('review-queue-item-item-1')).toBeTruthy();
    expect(screen.getByTestId('review-queue-item-item-3')).toBeTruthy();

    // `pending` drops the already checked-in appendix, and `prev`/`next` follow the same list.
    fireEvent.click(screen.getByTestId('review-queue-filter-pending'));
    expect(screen.getByTestId('review-queue-item-item-1')).toBeTruthy();
    expect(screen.queryByTestId('review-queue-item-item-3')).toBeNull();

    fireEvent.click(screen.getByTestId('review-queue-item-item-2'));
    await waitFor(() =>
      expect(window.location.pathname).toContain('/translation/review/item-2'),
    );
  });

  it('guards unsaved drafts with save/discard/cancel before switching files', async () => {
    const calls = installFetch(
      reviewHandler({
        reviewFor: (itemId) =>
          itemId === 'item-2'
            ? makeReview({ item: makeItem({ id: 'item-2', sourcePath: 'topics/reference.dita' }) })
            : makeReview(),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-expand-queue'));

    const raw = await rawSegmentXml('seg-inline');
    fireEvent.change(raw, { target: { value: `${INLINE_TARGET_INNER}已更新` } });

    fireEvent.click(screen.getByTestId('review-next-item'));
    expect(screen.getByTestId('review-unsaved-dialog')).toBeTruthy();
    expect(calls.some((call) => call.path === '/api/translation/items/item-2/review')).toBe(false);

    // Cancel keeps the current file and the draft.
    fireEvent.click(screen.getByTestId('review-unsaved-cancel'));
    expect(screen.queryByTestId('review-unsaved-dialog')).toBeNull();
    expect(screen.getByTestId('review-segment-xml-seg-inline')).toHaveProperty('value');
    expect((screen.getByTestId('review-segment-xml-seg-inline') as HTMLTextAreaElement).value).toContain(
      '已更新',
    );

    // Discard switches without a PUT.
    fireEvent.click(screen.getByTestId('review-next-item'));
    fireEvent.click(screen.getByTestId('review-unsaved-discard'));
    await waitFor(() =>
      expect(calls.some((call) => call.path === '/api/translation/items/item-2/review')).toBe(true),
    );
    expect(
      calls.some(
        (call) =>
          call.path === '/api/translation/items/item-1/review' && call.method === 'PUT',
      ),
    ).toBe(false);

    // Save & switch persists first, then navigates.
    fireEvent.click(screen.getByTestId('review-prev-item'));
    await screen.findByTestId('review-row-seg-inline');
    const again = await rawSegmentXml('seg-inline');
    fireEvent.change(again, { target: { value: '<p>保存后切换</p>' } });
    fireEvent.click(screen.getByTestId('review-next-item'));
    fireEvent.click(screen.getByTestId('review-unsaved-save'));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.path === '/api/translation/items/item-1/review' && call.method === 'PUT',
        ),
      ).toBe(true),
    );
  });

  it('offers "next file" right after applying the draft to the target workspace', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-apply-draft'));
    const next = await screen.findByTestId('review-next-after-apply');
    expect(screen.getByTestId('review-message').textContent).toBeTruthy();
    expect((screen.getByTestId('review-apply-draft') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(next);
    await waitFor(() =>
      expect(window.location.pathname).toContain('/translation/review/item-2'),
    );
  });
});

describe('BilingualReviewPage apply, check-in & filters', () => {
  const CHECKIN_HASH = 'abc1234def5678';

  it('points the header at check-in once the item is an approved draft', async () => {
    // Phase 16 hand-off: applying is the *middle* step. Once the draft exists, the header must stop
    // filling "apply" (which is no longer legal) and hand the primary action to check-in.
    installFetch(
      reviewHandler({
        review: () => makeReview({ item: makeItem({ status: 'approved_draft' }) }),
      }),
    );
    renderReview();

    const checkin = await screen.findByTestId('review-checkin');
    await waitFor(() => expect(checkin.getAttribute('data-step-state')).toBe('current'));
    const apply = screen.getByTestId('review-apply-draft');
    // Re-applying stays legal (it refreshes the draft), so the button is enabled — but the header
    // must no longer present it as the next step.
    expect(apply.getAttribute('data-step-state')).toBe('done');
    expect(
      screen.getByTestId('review-step-caption').textContent,
    ).toContain(translate('translation.review.stepCaption.checkin'));
  });

  /** Adds the target-draft/check-in endpoints on top of the review fixture handler. */
  function chainedHandler() {
    const base = reviewHandler();
    return (call: FetchCall): Response | Promise<Response> => {
      if (call.path === '/api/translation/links/link-1/batch-checkin') {
        return json({
          commit: {
            hash: CHECKIN_HASH,
            shortHash: CHECKIN_HASH.slice(0, 7),
            message: 'chore: check in gateway',
            author: USER.displayName,
            date: '2026-01-06T00:00:00.000Z',
          },
          checkedInPaths: [TARGET_PATH],
          syncedFiles: [TARGET_PATH],
        });
      }
      if (call.path === '/api/translation/links/link-1/files') {
        return json({ files: [], counts: EMPTY_COUNTS });
      }
      if (call.path === '/api/translation/links/link-1') {
        return json({ link: { id: 'link-1', targetLang: 'zh-CN' } });
      }
      return base(call);
    };
  }

  it('saves a dirty block before applying it to the target draft and keeps the result visible', async () => {
    const calls = installFetch(chainedHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const raw = await rawSegmentXml('seg-inline');
    fireEvent.change(raw, { target: { value: `${INLINE_TARGET_INNER}已补充说明` } });

    fireEvent.click(screen.getByTestId('review-apply-draft'));

    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === 'POST' && call.path === '/api/translation/items/item-1/apply-draft',
        ),
      ).toBe(true),
    );
    const putIndex = calls.findIndex(
      (call) => call.method === 'PUT' && call.path === '/api/translation/items/item-1/review',
    );
    const applyIndex = calls.findIndex((call) => call.path.endsWith('/apply-draft'));
    expect(putIndex).toBeGreaterThan(-1);
    expect(applyIndex).toBeGreaterThan(putIndex);
    // The unsaved edit really travelled to the server, not just to the draft overlay.
    expect(JSON.stringify(calls[putIndex]?.body)).toContain('已补充说明');

    // The edit survives the payload refresh, and the applied hint stays on screen.
    expect((screen.getByTestId('review-segment-xml-seg-inline') as HTMLTextAreaElement).value).toContain(
      '已补充说明',
    );
    expect(screen.getByTestId('review-message').textContent).toBeTruthy();
    expect(await screen.findByTestId('review-open-target-editor')).toBeTruthy();
  });

  it('opens the applied draft in the target editor', async () => {
    installFetch(chainedHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-apply-draft'));
    fireEvent.click(await screen.findByTestId('review-open-target-editor'));

    await waitFor(() => expect(window.location.pathname).toContain('/manuals/manual-zh'));
    expect(window.location.search).toContain('branch=main');
    expect(window.location.search).toContain('topic=topics%2Fgateway-setup.dita');
  });

  it('auto-saves and auto-applies before check-in and keeps the checked-in hash after the reload', async () => {
    const calls = installFetch(chainedHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const raw = await rawSegmentXml('seg-inline');
    fireEvent.change(raw, { target: { value: `${INLINE_TARGET_INNER}待签入` } });

    fireEvent.click(screen.getByTestId('review-checkin'));
    const messageInput = screen.getByLabelText(
      translate('translation.review.checkinMessage'),
    ) as HTMLInputElement;
    fireEvent.change(messageInput, { target: { value: 'chore: check in gateway' } });
    fireEvent.click(screen.getByTestId('review-checkin-confirm'));

    await waitFor(() =>
      expect(calls.filter((call) => call.path.endsWith('/batch-checkin'))).toHaveLength(1),
    );
    const putIndex = calls.findIndex(
      (call) => call.method === 'PUT' && call.path === '/api/translation/items/item-1/review',
    );
    const applyIndex = calls.findIndex(
      (call) => call.method === 'POST' && call.path === '/api/translation/items/item-1/apply-draft',
    );
    const checkinIndex = calls.findIndex((call) => call.path.endsWith('/batch-checkin'));
    expect(putIndex).toBeGreaterThan(-1);
    expect(applyIndex).toBeGreaterThan(putIndex);
    expect(checkinIndex).toBeGreaterThan(applyIndex);
    expect(calls[checkinIndex]?.body).toEqual({
      itemIds: ['item-1'],
      message: 'chore: check in gateway',
    });

    // `loadReview` runs after the commit, and only a *file* switch may clear the hash.
    await waitFor(() =>
      expect(
        calls.filter(
          (call) => call.method === 'GET' && call.path === '/api/translation/items/item-1/review',
        ).length,
      ).toBeGreaterThan(1),
    );
    await waitFor(() =>
      expect(screen.getByTestId('review-checkin').textContent).toContain('abc1234'),
    );
    // The hash also lands in the header pill — once, next to the status badge.
    expect(screen.getByTestId('review-checked-in-pill').textContent).toContain('abc1234');
    expect(screen.queryByTestId('review-checkin-confirm')).toBeNull();
  });

  it('filters segments by status and by live QA / edited state', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-filter-changed'));
    expect(screen.queryByTestId('review-row-seg-plain')).toBeNull();
    expect(screen.getByTestId('review-row-seg-inline')).toBeTruthy();

    fireEvent.click(screen.getByTestId('review-filter-all'));
    const raw = await rawSegmentXml('seg-plain');
    fireEvent.change(raw, { target: { value: '只改这一块' } });
    fireEvent.click(screen.getByTestId('review-filter-edited'));
    expect(screen.getByTestId('review-row-seg-plain')).toBeTruthy();
    expect(screen.queryByTestId('review-row-seg-inline')).toBeNull();

    // No live QA issue in this fixture, so the QA filter honestly reports an empty result.
    fireEvent.click(screen.getByTestId('review-filter-qa'));
    expect(screen.getByTestId('review-filter-empty')).toBeTruthy();
  });

  it('discloses compact inline tags from the shared read-only tag-mode switch', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    expect(document.querySelectorAll('.review-inline-tag')).toHaveLength(0);
    const select = screen.getByRole('combobox', {
      name: translate('visual.tagModeGroupAria'),
    }) as HTMLSelectElement;
    expect(select.value).toBe('none');

    fireEvent.change(select, { target: { value: 'tags' } });
    expect(select.value).toBe('tags');
    expect(document.querySelectorAll('.review-inline-tag').length).toBeGreaterThan(0);
    // The review surface writes the editor's *read-only* slot, so both views share one preference.
    expect(useEditorStore.getState().readOnlyTagDisplayMode).toBe('tags');
    expect(window.localStorage.getItem('ditaeditor.tagDisplayMode.readOnly')).toBe('tags');
  });
});

/* -------------------------------------------------------------------------- */
/* 6. Page: inspector                                                          */
/* -------------------------------------------------------------------------- */

describe('BilingualReviewPage inspector', () => {
  it('auto-opens when there are QA issues and collapses to a toggle when clean', async () => {
    // Clean payload: target omits the glossary term would be an error, so translate it.
    installFetch(
      reviewHandler({
        review: () =>
          makeReview({
            segments: [
              { ...inlineSegment(), glossaryHits: [] },
              ...makeReview().segments.slice(1),
            ],
            glossary: [],
            qaReport: { issues: [], errorCount: 0, warningCount: 0, checkedSegments: 3 },
          }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    expect(screen.queryByTestId('review-inspector')).toBeNull();
    fireEvent.click(screen.getByTestId('review-toggle-inspector'));
    expect(screen.getByTestId('review-inspector')).toBeTruthy();
    expect(window.localStorage.getItem('ditaeditor.review.inspector')).toBe('open');
  });

  it('auto-opens on live glossary errors and jumps to the offending segment', async () => {
    installFetch(
      reviewHandler({
        review: () =>
          makeReview({
            segments: [
              {
                ...inlineSegment(),
                changeKind: 'modified',
                currSourceXml: '<p>Configure the gateway.</p>',
                sourceText: 'Configure the gateway.',
                proposedTargetXml: '<p>部署 闸道。</p>',
                proposedTargetText: '部署 闸道。',
              },
              ...makeReview().segments.slice(1),
            ],
          }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    await waitFor(() =>
      expect(screen.getByTestId('review-qa-errors').textContent).toMatch(/[1-9]/),
    );
    expect(screen.getByTestId('review-inspector')).toBeTruthy();
    expect(screen.getByTestId('review-qa-list').textContent).toContain('闸道');

    fireEvent.click(screen.getByTestId('review-qa-issue-0'));
    expect(screen.getByTestId('review-row-seg-inline')).toBeTruthy();
  });

  it('inserts a matched term into the focused block from the inspector', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    // Matched terms open the inspector automatically, so only toggle when it is collapsed.
    if (!screen.queryByTestId('review-inspector')) {
      fireEvent.click(screen.getByTestId('review-toggle-inspector'));
    }
    expect(screen.getByTestId('review-glossary-hits').textContent).toContain('闸道');

    fireEvent.click(screen.getByTestId('review-insert-term-gateway'));
    await waitFor(() =>
      expect(screen.getByTestId('review-target-seg-inline').textContent).toContain('网关'),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 7. Page: shortcuts                                                          */
/* -------------------------------------------------------------------------- */

describe('BilingualReviewPage shortcuts', () => {
  it('saves with Cmd/Ctrl+S and steps segments with Alt+ArrowDown', async () => {
    const calls = installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const raw = await rawSegmentXml('seg-inline');
    fireEvent.change(raw, { target: { value: '<p>快捷键保存</p>' } });

    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.path === '/api/translation/items/item-1/review' && call.method === 'PUT',
        ),
      ).toBe(true),
    );

    fireEvent.keyDown(window, { key: 'ArrowDown', altKey: true });
    expect(await screen.findByTestId('review-segment-editor-seg-code')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByTestId('review-segment-editor-seg-code')).toBeNull(),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 8. Page: inline QA diagnostics and 1-click repair                           */
/* -------------------------------------------------------------------------- */

const QA_SOURCE = '<p id="p-qa">Configure the <b>gateway</b> before publishing.</p>';

/** Target drops the inline `<b>` *and* uses the forbidden glossary gloss. */
function qaSegment(): TranslationSegmentReviewView {
  return {
    ...inlineSegment(),
    segmentId: 'seg-qa',
    elementId: 'p-qa',
    structuralPath: 'concept/conbody/p[1]',
    currSourceXml: QA_SOURCE,
    sourceText: 'Configure the gateway before publishing.',
    prevSourceText: null,
    prevTargetText: null,
    proposedTargetXml: '<p id="p-qa">配置 闸道 后发布。</p>',
    proposedTargetText: '配置 闸道 后发布。',
  };
}

/** Only the protected `scope` attribute drifted, so no missing-tag chip can repair it. */
function scopeSegment(): TranslationSegmentReviewView {
  return {
    ...inlineSegment(),
    segmentId: 'seg-scope',
    elementId: 'p-scope',
    structuralPath: 'concept/conbody/p[3]',
    currSourceXml:
      `<p id="p-scope">See ${XREF}themes</xref>.</p>`,
    sourceText: 'See themes.',
    prevSourceText: null,
    prevTargetText: null,
    proposedTargetXml:
      '<p id="p-scope">参见 <xref href="../references/publish-themes.dita" scope="external">主题</xref>。</p>',
    proposedTargetText: '参见 主题。',
    glossaryHits: [],
  };
}

function qaReview(segments: TranslationSegmentReviewView[]): TranslationReviewPayload {
  return makeReview({ segments });
}

describe('BilingualReviewPage inline QA repair', () => {
  it('frames every paired row as a scannable card: row number, no repeated target label, QA button', async () => {
    installFetch(reviewHandler({ review: () => qaReview([qaSegment()]) }));
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    expect(screen.getByTestId('review-row-index-seg-qa').textContent).toBe('#1');

    const row = screen.getByTestId('review-row-seg-qa');
    // The sticky column header already owns the target-language label; rows must not repeat it.
    expect(within(row).queryByText(translate('translation.review.targetColumn'))).toBeNull();

    const chip = within(row).getByTestId('review-segment-qa-seg-qa');
    expect(chip.tagName).toBe('BUTTON');
    expect(chip.className).toContain('review-qa-chip--error');
  });

  it('explains each QA issue on the block and repairs a dropped inline tag in one click', async () => {
    installFetch(reviewHandler({ review: () => qaReview([qaSegment()]) }));
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-segment-qa-seg-qa'));
    const box = await screen.findByTestId('review-qa-box-seg-qa');
    expect(box.getAttribute('data-severity')).toBe('error');
    expect(box.textContent).toContain(translate('translation.review.qaFixTitle'));
    // Severity is written out, never implied by colour alone.
    expect(box.textContent).toContain(translate('translation.review.qaError'));
    expect(box.querySelector('[data-code="inline_tag_mismatch"]')).not.toBeNull();
    expect(box.querySelector('[data-code="missing_glossary_term"]')).not.toBeNull();

    const chips = await within(box).findAllByTestId(/^review-insert-tag-seg-qa-/);
    expect(chips.some((chip) => chip.textContent?.includes('<b>'))).toBe(true);
    fireEvent.click(chips[0] as HTMLElement);

    await waitFor(() =>
      expect(
        screen
          .getByTestId('review-qa-box-seg-qa')
          .querySelector('[data-code="inline_tag_mismatch"]'),
      ).toBeNull(),
    );
    // The repair actually landed in the draft, not only in the UI.
    expect(screen.getByTestId('review-segment-editor-seg-qa').textContent).toContain('gateway');
  });

  it('inserts the glossary target straight from its QA issue and clears that error', async () => {
    installFetch(reviewHandler({ review: () => qaReview([qaSegment()]) }));
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-segment-qa-seg-qa'));
    await screen.findByTestId('review-qa-box-seg-qa');

    const button = await screen.findByTestId(/^review-qa-insert-glossary-seg-qa-\d+$/);
    expect(button.textContent).toContain('网关');
    fireEvent.click(button);

    await waitFor(() =>
      expect(
        screen
          .getByTestId('review-qa-box-seg-qa')
          .querySelector('[data-code="missing_glossary_term"]'),
      ).toBeNull(),
    );
    // The forbidden gloss is still reported: fixing one issue must not hide the rest.
    expect(
      screen
        .getByTestId('review-qa-box-seg-qa')
        .querySelector('[data-code="forbidden_translation"]'),
    ).not.toBeNull();
  });

  it('switches to raw XML for a protected attribute drift that no chip can repair', async () => {
    installFetch(reviewHandler({ review: () => qaReview([scopeSegment()]) }));
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-segment-qa-seg-scope'));
    const box = await screen.findByTestId('review-qa-box-seg-scope');
    expect(box.querySelector('[data-code="protected_attr_modified"]')).not.toBeNull();
    expect(within(box).queryAllByTestId(/^review-insert-tag-seg-scope-/)).toHaveLength(0);

    fireEvent.click(await screen.findByTestId('review-qa-xml-fix-seg-scope-0'));
    await waitFor(() =>
      expect(
        screen.getByTestId('review-segment-editor-seg-scope').getAttribute('data-mode'),
      ).toBe('xml'),
    );
    expect(
      (screen.getByTestId('review-segment-xml-seg-scope') as HTMLTextAreaElement).value,
    ).toContain('scope="external"');
  });

  it('prefills the AI refine box with the QA issues of the block', async () => {
    installFetch(reviewHandler({ review: () => qaReview([qaSegment()]) }));
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-segment-qa-seg-qa'));
    await screen.findByTestId('review-qa-box-seg-qa');

    fireEvent.click(screen.getByTestId('review-qa-ai-fix-seg-qa'));
    const input = (await screen.findByLabelText(
      translate('translation.review.aiRefineTitle'),
    )) as HTMLTextAreaElement;
    expect(input.value).toContain('Inline element <b> count changed');
    expect(input.value).toContain('Glossary term "gateway"');
  });
});

/* -------------------------------------------------------------------------- */
/* 6b. Inspector: Phase 16 gates                                               */
/* -------------------------------------------------------------------------- */

describe('BilingualReviewPage inspector — Phase 16 gates', () => {
  const AI_REVIEW: TranslationAiReviewReport = {
    verdict: 'revise',
    model: 'reviewer-fallback-model',
    isDedicatedModel: false,
    summary: 'The code block lost its id attribute.',
    reviewRounds: 1,
    qaRepairRounds: 2,
    repairedSegments: 2,
    initialQaErrors: 3,
    remainingQaErrors: 0,
    issues: [
      {
        segmentId: 'seg-inline',
        severity: 'warning',
        category: 'markup',
        message: 'Inline tag order changed.',
        suggestion: 'Keep <b><i> in the source order.',
      },
    ],
    stale: true,
    updatedAt: '2026-01-05T00:00:00.000Z',
  };

  const SKIPPED_STRICT: TranslationDitaOtItemReport = {
    status: 'skipped',
    repaired: false,
    repairAttempts: 0,
    errorCount: 0,
    warningCount: 0,
    diagnostics: [],
    reason: 'DITA-OT is unavailable in this environment.',
    stale: true,
    updatedAt: '2026-01-05T00:00:00.000Z',
  };

  /** Phase 22 splits the panel into tabs; the gate cards all live behind `quality`. */
  function openInspector(tab: 'quality' | 'glossary' | 'info' = 'quality'): void {
    if (!screen.queryByTestId('review-inspector')) {
      fireEvent.click(screen.getByTestId('review-toggle-inspector'));
    }
    fireEvent.click(screen.getByTestId(`review-inspector-tab-${tab}`));
  }

  it('labels an inherited reviewer model and marks both reports stale', async () => {
    installFetch(
      reviewHandler({ review: () => makeReview({ aiReview: AI_REVIEW, ditaOtReport: SKIPPED_STRICT }) }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    openInspector();

    const aiCard = screen.getByTestId('review-ai-review');
    // the verdict pill rides in the section head, the stats and issues live in the card
    expect(screen.getByTestId('review-ai-verdict').textContent).toContain(
      translate('translation.aiReview.verdict.revise'),
    );
    // an inheriting reviewer must say so, otherwise the operator assumes a second model ran
    expect(aiCard.textContent).toContain(translate('translation.review.aiReviewInherited'));
    expect(aiCard.textContent).toContain('reviewer-fallback-model');
    expect(screen.getByTestId('review-ai-stale').textContent).toContain(
      translate('translation.aiReview.stale'),
    );
    // 3 → 0 QA errors across 2 repair rounds
    const stats = within(aiCard).getByTestId('review-ai-qa-stats').textContent ?? '';
    expect(stats).toContain('3');
    expect(stats).toContain('0');

    const ditaOtCard = screen.getByTestId('review-ditaot');
    expect(screen.getByTestId('review-ditaot-status').textContent).toContain(
      translate('translation.ditaOt.status.skipped'),
    );
    expect(within(ditaOtCard).getByTestId('review-ditaot-stale')).toBeTruthy();
    expect(within(ditaOtCard).queryByTestId('review-ditaot-repaired')).toBeNull();
    expect(within(ditaOtCard).getByTestId('review-ditaot-reason').textContent).toContain(
      'DITA-OT is unavailable',
    );
    expect(
      within(ditaOtCard).getByText(translate('translation.review.ditaOtNoDiagnostics')),
    ).toBeTruthy();
  });

  it('keeps the gate cards empty (and the header pill-free) before either report exists', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    openInspector();

    expect(screen.getByTestId('review-ai-review').textContent).toContain(
      translate('translation.review.aiReviewEmpty'),
    );
    expect(screen.getByTestId('review-ditaot').textContent).toContain(
      translate('translation.review.ditaOtEmpty'),
    );
    expect(screen.queryByTestId('review-header-ai-review')).toBeNull();
    expect(screen.queryByTestId('review-header-ditaot')).toBeNull();
    // without a report there is nothing to re-run from the card
    expect(screen.queryByTestId('review-rerun-strict')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 9. File-level reviewer + unsaved guard                                      */
/* -------------------------------------------------------------------------- */

describe('BilingualReviewPage reviewer assignment and unsaved guard', () => {
  const REVIEWER: IdentityUser = {
    id: 'u-reviewer-chen',
    displayName: '陈可',
    initials: '陈',
    email: 'chen@dita.local',
    color: '#7c3aed',
    role: 'writer',
  };

  function identityWithReviewer(): IdentityResponse {
    return { currentUser: USER, users: [USER, REVIEWER] };
  }

  /** Reviewer assignment lives in the inspector's `info` tab; a matched glossary opens it first. */
  function openInspectorInfo(): void {
    if (!screen.queryByTestId('review-inspector')) {
      fireEvent.click(screen.getByTestId('review-toggle-inspector'));
    }
    fireEvent.click(screen.getByTestId('review-inspector-tab-info'));
  }

  /** Adds `/api/identity` with a second user and the queue-style assign endpoint. */
  function assignHandler(): FetchHandler {
    const base = reviewHandler();
    return (call) => {
      if (call.path === '/api/identity') return json(identityWithReviewer());
      if (call.path === '/api/translation/items/item-1/assign' && call.method === 'PATCH') {
        const body = call.body as { reviewerId: string | null };
        return json({ item: makeItem({ reviewerId: body.reviewerId }) });
      }
      return base(call);
    };
  }

  it('assigns the reviewer from the inspector and patches the open review item', async () => {
    const identity = identityWithReviewer();
    useGitStore.setState({ identity, currentUser: USER });
    const calls = installFetch(assignHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    openInspectorInfo();

    const select = (await screen.findByTestId('review-assign-reviewer')) as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(select.getAttribute('aria-label')).toBe(
      translate('translation.review.assignReviewerAria'),
    );
    await waitFor(() =>
      expect([...select.querySelectorAll('option')].map((option) => option.textContent)).toContain(
        REVIEWER.displayName,
      ),
    );

    fireEvent.change(select, { target: { value: REVIEWER.id } });

    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === 'PATCH' && call.path === '/api/translation/items/item-1/assign',
        ),
      ).toBe(true),
    );
    expect(
      calls.find(
        (call) => call.method === 'PATCH' && call.path === '/api/translation/items/item-1/assign',
      )?.body,
    ).toEqual({ reviewerId: REVIEWER.id });

    // The store patches `state.review`, not just the queue snapshot, so the header keeps the value.
    await waitFor(() =>
      expect(useTranslationStore.getState().review?.item.reviewerId).toBe(REVIEWER.id),
    );
    await waitFor(() =>
      expect((screen.getByTestId('review-assign-reviewer') as HTMLSelectElement).value).toBe(
        REVIEWER.id,
      ),
    );
  });

  it('replaces the select with plain text for a viewer', async () => {
    const viewer: IdentityUser = { ...REVIEWER, id: 'u-viewer-wu', displayName: 'Wu Bin', role: 'viewer' };
    const identity: IdentityResponse = { currentUser: viewer, users: [viewer, REVIEWER] };
    useGitStore.setState({ identity, currentUser: viewer });

    const base = reviewHandler({
      review: () => makeReview({ item: makeItem({ reviewerId: REVIEWER.id }) }),
    });
    installFetch((call) =>
      call.path === '/api/identity' ? json(identity) : base(call),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    openInspectorInfo();

    const badge = screen.getByTestId('review-assign-reviewer');
    expect(badge.tagName).toBe('SPAN');
    expect(badge.textContent).toBe(REVIEWER.displayName);
    expect(badge.getAttribute('title')).toBe(
      translate('translation.review.assignReviewerAria'),
    );
  });

  it('registers a beforeunload guard only while review edits are unsaved', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    installFetch(reviewHandler());

    const view = renderReview();
    await screen.findByTestId('bilingual-review-page');

    const registered = () =>
      addSpy.mock.calls.filter(([type]) => type === 'beforeunload') as unknown as Array<
        [string, EventListener]
      >;
    expect(registered()).toHaveLength(0);

    const raw = await rawSegmentXml('seg-inline');
    fireEvent.change(raw, { target: { value: `${INLINE_TARGET_INNER}未保存` } });

    await waitFor(() => expect(registered().length).toBeGreaterThan(0));
    // The dirty pill explains why the browser is about to ask for confirmation.
    expect(screen.getByTestId('review-dirty-pill').getAttribute('title')).toBe(
      translate('translation.review.unsavedGuard'),
    );

    const handler = registered()[0]?.[1];
    expect(handler).toBeTruthy();
    const event = new Event('beforeunload', { cancelable: true });
    handler?.(event);
    expect(event.defaultPrevented).toBe(true);

    // Unmounting (or a save) removes the listener again, so a clean page never blocks navigation.
    view.unmount();
    expect(
      removeSpy.mock.calls.filter(([type]) => type === 'beforeunload').length,
    ).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 9. Phase 21 — immersive visual reading parity                               */
/* -------------------------------------------------------------------------- */

/**
 * A complete DITA concept: real `<title>`/`<shortdesc>`/`<prolog>`, inline content with a `keyref`,
 * a block `<image>`, a `<note>`, `<steps>`, a CALS table with two rows, a `<dl>`, a `<codeblock>`.
 * Every structural path below must exist in `indexPmStructuralPaths()`, otherwise the paper degrades
 * to the tagless outline (that gate is what the fallback tests below assert).
 */
const VISUAL_TABLE_EN = `<table>
      <tgroup cols="2">
        <colspec colname="c1"/>
        <colspec colname="c2"/>
        <tbody>
          <row><entry>Port</entry><entry>8080</entry></row>
          <row><entry>Protocol</entry><entry>HTTPS</entry></row>
        </tbody>
      </tgroup>
    </table>`;
const VISUAL_TABLE_ZH = `<table>
      <tgroup cols="2">
        <colspec colname="c1"/>
        <colspec colname="c2"/>
        <tbody>
          <row><entry>端口</entry><entry>8080</entry></row>
          <row><entry>协议</entry><entry>HTTPS</entry></row>
        </tbody>
      </tgroup>
    </table>`;
const VISUAL_IMAGE_EN = '<image href="images/gateway.png" placement="break"><alt>Gateway panel</alt></image>';
const VISUAL_IMAGE_ZH = '<image href="images/gateway.png" placement="break"><alt>网关面板</alt></image>';

const VISUAL_SOURCE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="gateway-setup" xml:lang="en-US">
  <title>Gateway setup</title>
  <shortdesc>Three steps to configure the gateway.</shortdesc>
  <conbody>
    ${INLINE_SOURCE}
    ${VISUAL_IMAGE_EN}
    <note type="tip"><p>Stop the service first.</p></note>
    <steps>
      <step><cmd>Stop the gateway.</cmd></step>
      <step><cmd>Start the gateway.</cmd></step>
    </steps>
    ${VISUAL_TABLE_EN}
    <dl><dlentry><dt>Gateway</dt><dd>The API entry point.</dd></dlentry></dl>
    <codeblock>ditaeditor gateway --start</codeblock>
    <p id="p-2">Restart the service.</p>
  </conbody>
</concept>`;

const VISUAL_TARGET_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="gateway-setup" xml:lang="zh-CN">
  <title>网关设置</title>
  <shortdesc>配置网关的三个步骤。</shortdesc>
  <prolog>
    <author>林知远</author>
  </prolog>
  <conbody>
    <p id="p-1">使用 <b>小组件</b>，参见 <xref href="../references/publish-themes.dita" scope="local" format="dita">主题</xref>，<keyword keyref="prod_name"/>。</p>
    ${VISUAL_IMAGE_ZH}
    <note type="tip"><p>先停服务。</p></note>
    <steps>
      <step><cmd>停止网关。</cmd></step>
      <step><cmd>启动网关。</cmd></step>
    </steps>
    ${VISUAL_TABLE_ZH}
    <dl><dlentry><dt>网关</dt><dd>API 入口。</dd></dlentry></dl>
    <codeblock>ditaeditor gateway --start</codeblock>
    <p id="p-2">重启服务。</p>
  </conbody>
</concept>`;

function visualSegment(
  segmentId: string,
  elementTag: string,
  structuralPath: string,
  sourceXml: string,
  targetXml: string,
  changeKind = 'unchanged',
): TranslationSegmentReviewView {
  return {
    ...inlineSegment(),
    segmentId,
    elementTag,
    elementId: null,
    structuralPath,
    changeKind,
    protected: false,
    protectedReason: null,
    currSourceXml: sourceXml,
    sourceText: fragmentToPlainText(sourceXml),
    prevSourceText: null,
    prevTargetText: null,
    proposedTargetXml: targetXml,
    proposedTargetText: fragmentToPlainText(targetXml),
    glossaryHits: [],
    qaIssues: [],
  };
}

function visualSegments(): TranslationSegmentReviewView[] {
  return [
    visualSegment('seg-title', 'title', '/concept[0]/title[0]', '<title>Gateway setup</title>', '<title>网关设置</title>'),
    visualSegment(
      'seg-shortdesc',
      'shortdesc',
      '/concept[0]/shortdesc[0]',
      '<shortdesc>Three steps to configure the gateway.</shortdesc>',
      '<shortdesc>配置网关的三个步骤。</shortdesc>',
    ),
    visualSegment('seg-body', 'p', '/concept[0]/conbody[0]/p[0]', INLINE_SOURCE, `<p id="p-1">${INLINE_TARGET_INNER}</p>`, 'modified'),
    visualSegment('seg-image', 'image', '/concept[0]/conbody[0]/image[0]', VISUAL_IMAGE_EN, VISUAL_IMAGE_ZH),
    visualSegment(
      'seg-note',
      'note',
      '/concept[0]/conbody[0]/note[0]',
      '<note type="tip"><p>Stop the service first.</p></note>',
      '<note type="tip"><p>先停服务。</p></note>',
    ),
    visualSegment(
      'seg-step-1',
      'cmd',
      '/concept[0]/conbody[0]/steps[0]/step[0]/cmd[0]',
      '<cmd>Stop the gateway.</cmd>',
      '<cmd>停止网关。</cmd>',
      'modified',
    ),
    visualSegment(
      'seg-step-2',
      'cmd',
      '/concept[0]/conbody[0]/steps[0]/step[1]/cmd[0]',
      '<cmd>Start the gateway.</cmd>',
      '<cmd>启动网关。</cmd>',
    ),
    visualSegment('seg-table', 'table', '/concept[0]/conbody[0]/table[0]', VISUAL_TABLE_EN, VISUAL_TABLE_ZH),
    visualSegment(
      'seg-dl',
      'dl',
      '/concept[0]/conbody[0]/dl[0]',
      '<dl><dlentry><dt>Gateway</dt><dd>The API entry point.</dd></dlentry></dl>',
      '<dl><dlentry><dt>网关</dt><dd>API 入口。</dd></dlentry></dl>',
    ),
    visualSegment(
      'seg-code',
      'codeblock',
      '/concept[0]/conbody[0]/codeblock[0]',
      '<codeblock>ditaeditor gateway --start</codeblock>',
      '<codeblock>ditaeditor gateway --start</codeblock>',
    ),
    visualSegment(
      'seg-tail',
      'p',
      '/concept[0]/conbody[0]/p[1]',
      '<p id="p-2">Restart the service.</p>',
      '<p id="p-2">重启服务。</p>',
    ),
  ];
}

function visualReview(
  overrides: Partial<TranslationReviewPayload> = {},
): TranslationReviewPayload {
  const base = makeReview();
  return {
    ...base,
    sourceXml: VISUAL_SOURCE_XML,
    targetBaselineXml: VISUAL_TARGET_XML,
    proposedXml: VISUAL_TARGET_XML,
    segments: visualSegments(),
    ...overrides,
  };
}

const RESOLVED_PROD_NAME = {
  keyref: 'prod_name',
  keyName: 'prod_name',
  status: 'resolved' as const,
  resolvedText: 'DITAEditor',
  definition: {
    key: 'prod_name',
    qualifiedKey: 'prod_name',
    sourceMapPath: 'maps/root.ditamap',
    elementPath: [1],
    tagName: 'keyword',
    line: 12,
    column: 4,
    isExternal: false,
  },
};

/** Serves the review payload plus the Phase 21 semantic overlay (`autoRootMap` request). */
function visualHandler(options: {
  review?: () => TranslationReviewPayload;
  keyrefs?: Record<string, unknown>;
} = {}): FetchHandler {
  const base = reviewHandler({ review: options.review ?? (() => visualReview()) });
  return (call) => {
    if (call.path === '/api/semantics/resolve-document') {
      const body = (call.body ?? {}) as { filePath?: string };
      return json({
        filePath: body.filePath ?? TARGET_PATH,
        rootMapPath: null,
        keyrefs: options.keyrefs ?? {},
        conrefs: {},
        diagnostics: [],
      });
    }
    return base(call);
  };
}

function readingPaper(): HTMLElement {
  return screen.getByTestId('review-reading-paper');
}

describe('Phase 21 — immersive visual reading', () => {
  beforeEach(() => {
    /*
     * Every test here simulates the *live reload* of a review route: the workspace has not booted,
     * so the editor store still reports `memory` with no in-memory assets. The reading paper must
     * resolve assets through `/api/assets/resolve` regardless (that was the image bug).
     */
    useEditorStore.setState({ workspaceMode: 'memory', memoryAssets: {} });
  });

  it('renders the whole topic as a tagless paper with real DITA structures', async () => {
    installFetch(visualHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));

    const paper = await screen.findByTestId('review-reading-paper');
    expect(paper.classList.contains('dita-paper')).toBe(true);
    expect(paper.classList.contains('dita-tag-mode-none')).toBe(true);
    expect(paper.classList.contains('review-reading-paper')).toBe(true);
    expect(paper.querySelector('.dita-prosemirror-doc')).not.toBeNull();
    expect(paper.getAttribute('dir')).toBe('ltr');
    expect(paper.getAttribute('lang')).toBe('zh-CN');

    // Title, shortdesc, inline content resolution targets, image, note, steps, table, dl, code.
    expect(paper.querySelector('h1')?.textContent).toBe('网关设置');
    expect(paper.textContent).toContain('配置网关的三个步骤。');
    expect(paper.querySelector('img')?.getAttribute('src')).toContain('gateway.png');
    expect(paper.querySelector('.dita-nv-note')?.textContent).toContain('先停服务');
    expect(paper.querySelectorAll('ol > li')).toHaveLength(2);
    expect(paper.querySelector('ol > li p')?.textContent).toBe('停止网关。');
    expect(paper.querySelectorAll('table td')).toHaveLength(4);
    expect(paper.querySelector('table td')?.textContent).toBe('端口');
    expect(paper.querySelector('dl dt')?.textContent).toBe('网关');
    expect(paper.querySelector('pre')?.textContent).toContain('ditaeditor gateway --start');
    // `<prolog>` keeps its collapsed header instead of leaking metadata into the prose.
    expect(paper.querySelector('.dita-nv-prolog-header')).not.toBeNull();
    // The `<keyword keyref>` renders as an inline node view; with no overlay it never claims to be
    // resolved (that badge only appears once `/api/semantics/resolve-document` answers).
    expect(paper.querySelector('.dita-nv-keyword')).not.toBeNull();
    expect(paper.querySelector('[data-keyref-status]')).toBeNull();

    // Every segment is a decorated document node, so QA jumps and Alt+↑/↓ still land on it.
    const decorated = paper.querySelectorAll('.review-doc-seg');
    expect(decorated).toHaveLength(11);
    const titleNode = paper.querySelector('[data-testid="review-row-seg-title"]');
    expect(titleNode?.getAttribute('data-review-segment-id')).toBe('seg-title');
    expect(titleNode?.getAttribute('data-change-kind')).toBe('unchanged');
    expect(paper.querySelector('[data-testid="review-row-seg-body"]')?.getAttribute('data-change-kind')).toBe('modified');
  });

  it('resolves images through the API after a direct reload, then falls back to the source manual', async () => {
    // Direct load / refresh of `/manuals/:id/translation/review/:reviewId`: no workspace boot, so
    // `workspaceMode` is still `memory` and `memoryAssets` is empty. That used to yield `null` for
    // every asset and left the naked `IMG · …` chip with no `<img>`.
    expect(useEditorStore.getState().workspaceMode).toBe('memory');
    installFetch(visualHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));

    const paper = await screen.findByTestId('review-reading-paper');
    const img = paper.querySelector('img') as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute('src')).toContain('/api/assets/resolve?');
    // The target manual owns the paper, so its draft-overlay asset scope is asked first.
    expect(img.getAttribute('src')).toContain('manualId=manual-zh');
    expect(img.getAttribute('src')).toContain('branch=main');

    fireEvent.error(img);
    // One fallback: the source manual still has the committed image.
    expect(img.getAttribute('src')).toContain('manualId=manual-src');

    fireEvent.load(img);
    expect(img.closest('.dita-nv-image-block')?.classList.contains('dita-nv-image-loaded')).toBe(true);

    // A second failure must not loop: the paper shows the missing-image chip instead.
    fireEvent.error(img);
    expect(paper.querySelectorAll('img')).toHaveLength(0);

    // Flipping the primary side re-points the reused `<image>` node view at the source manual's
    // committed assets, still through the API (no stale target URL survives the switch).
    fireEvent.click(screen.getByTestId('review-primary-source'));
    await waitFor(() => {
      const sourceImg = readingPaper().querySelector('img');
      expect(sourceImg).not.toBeNull();
      expect(sourceImg?.getAttribute('src')).toContain('manualId=manual-src');
    });
  });

  it('resolves the semantic overlay with the reviewed manual scope and renders keyref text', async () => {
    const calls = installFetch(
      visualHandler({ keyrefs: { prod_name: RESOLVED_PROD_NAME } }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));

    const paper = await screen.findByTestId('review-reading-paper');
    await waitFor(() => {
      const badge = paper.querySelector('[data-keyref-status="resolved"]');
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toContain('DITAEditor');
    });

    const semanticCall = calls.find((call) => call.path === '/api/semantics/resolve-document');
    expect(semanticCall).toBeTruthy();
    expect(semanticCall?.body).toMatchObject({
      filePath: TARGET_PATH,
      rootMapPath: null,
      autoRootMap: true,
    });
    // The target manual is asked with its own scope, never the caller's active branch.
    expect(semanticCall?.headers['x-dita-manual-id']).toBe('manual-zh');
    expect(semanticCall?.headers['x-dita-branch']).toBe('main');

    // Flipping the primary side re-resolves against the source manual.
    fireEvent.click(screen.getByTestId('review-primary-source'));
    await waitFor(() => {
      const scoped = calls.filter(
        (call) =>
          call.path === '/api/semantics/resolve-document' &&
          call.headers['x-dita-manual-id'] === 'manual-src',
      );
      expect(scoped.length).toBeGreaterThan(0);
    });
  });

  it('keeps the document intact under a filter and only dims non-matching blocks', async () => {
    installFetch(visualHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));

    const paper = await screen.findByTestId('review-reading-paper');
    expect(paper.querySelectorAll('[data-review-dimmed="true"]')).toHaveLength(0);

    fireEvent.click(screen.getByTestId('review-filter-changed'));
    const titleNode = paper.querySelector('[data-testid="review-row-seg-title"]');
    const bodyNode = paper.querySelector('[data-testid="review-row-seg-body"]');
    expect(titleNode?.getAttribute('data-review-dimmed')).toBe('true');
    expect(bodyNode?.getAttribute('data-review-dimmed')).toBe('false');
    // Non-destructive: the heading is still on the paper (Q5), just faded.
    expect(paper.querySelector('h1')?.textContent).toBe('网关设置');
    expect(screen.queryByTestId('review-filter-empty')).toBeNull();

    // The QA filter keeps the paper too, whatever it matches: the reviewer never loses context.
    fireEvent.click(screen.getByTestId('review-filter-qa'));
    await waitFor(() => expect(screen.queryByTestId('review-reading-paper')).not.toBeNull());
    expect(readingPaper().querySelector('h1')?.textContent).toBe('网关设置');

    // Nothing is edited yet, so the "edited" filter honestly reports an empty set — with the whole
    // dimmed paper still on screen and a compact banner instead of an empty-state page.
    fireEvent.click(screen.getByTestId('review-filter-edited'));
    expect(await screen.findByTestId('review-filter-empty')).toBeTruthy();
    expect(readingPaper().querySelector('h1')?.textContent).toBe('网关设置');
    expect(readingPaper().querySelectorAll('[data-review-dimmed="true"]').length).toBe(11);
  });

  it('anchors the hover card, opens a pinned editor popover and re-renders the paper live', async () => {
    installFetch(visualHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));

    const paper = await screen.findByTestId('review-reading-paper');
    const row = paper.querySelector('[data-testid="review-row-seg-body"]') as HTMLElement;
    expect(row).not.toBeNull();

    fireEvent.mouseMove(row);
    const card = await screen.findByTestId('review-hover-card-seg-body');
    expect(card.className).toContain('review-hover-card--anchored');
    expect(card.textContent).toContain('widget');
    expect(row.getAttribute('data-review-hovered')).toBe('true');

    fireEvent.mouseLeave(paper);
    await waitFor(() => expect(screen.queryByTestId('review-hover-card-seg-body')).toBeNull());

    fireEvent.click(row);
    const popover = await screen.findByTestId('review-edit-popover-seg-body');
    expect(popover.getAttribute('dir')).toBe('ltr');
    expect(within(popover).getByTestId('review-source-seg-body').textContent).toContain('widget');
    expect(row.getAttribute('data-review-pinned')).toBe('true');

    // Raw XML editing inside the popover feeds the same drafts the paper is assembled from.
    fireEvent.click(within(popover).getByTestId('review-xml-toggle-seg-body'));
    const raw = await screen.findByTestId('review-segment-xml-seg-body');
    fireEvent.change(raw, { target: { value: '改过的正文。' } });

    await waitFor(() => expect(readingPaper().textContent).toContain('改过的正文。'));
    // The dirty block gains its edge marker (Q7) and the popover survives the re-render.
    expect(
      readingPaper().querySelector('[data-testid="review-row-seg-body"]')?.getAttribute('data-review-dirty'),
    ).toBe('true');
    expect(screen.getByTestId('review-edit-popover-seg-body')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('review-edit-popover-seg-body')).toBeNull());
    expect(
      readingPaper().querySelector('[data-testid="review-row-seg-body"]')?.getAttribute('data-review-pinned'),
    ).toBe('false');

    // Outside clicks close it too.
    fireEvent.click(readingPaper().querySelector('[data-testid="review-row-seg-body"]') as HTMLElement);
    expect(await screen.findByTestId('review-edit-popover-seg-body')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByTestId('review-edit-popover-seg-body')).toBeNull());
  });

  it('mirrors the paper for an RTL target while the edit popover stays LTR', async () => {
    installFetch(
      visualHandler({
        review: () => visualReview({ link: { ...makeReview().link, targetLang: 'ar-SA' } }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));

    const paper = await screen.findByTestId('review-reading-paper');
    expect(paper.getAttribute('dir')).toBe('rtl');
    expect(paper.getAttribute('lang')).toBe('ar-SA');

    const row = paper.querySelector('[data-testid="review-row-seg-body"]') as HTMLElement;
    fireEvent.click(row);
    const popover = await screen.findByTestId('review-edit-popover-seg-body');
    expect(popover.getAttribute('dir')).toBe('ltr');
    // The counterpart text keeps its own direction inside the LTR chrome.
    expect(
      within(popover).getByTestId('review-source-seg-body').getAttribute('dir'),
    ).toBe('ltr');
  });

  it('falls back to the tagless outline for maps and for XML that cannot render', async () => {
    installFetch(
      visualHandler({
        review: () =>
          visualReview({
            sourcePath: 'maps/gateway.ditamap',
            targetPath: 'maps/gateway.ditamap',
          }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));

    await waitFor(() =>
      expect(screen.queryByTestId('review-reading-canvas')).toBeNull(),
    );
    const reading = document.querySelector('.review-reading') as HTMLElement;
    expect(reading.getAttribute('data-tag-mode')).toBe('none');
    expect(reading.getAttribute('data-document-fallback')).toBe('map-file');
    expect(screen.getByTestId('review-hover-view')).toBeTruthy();
  });

  it('falls back for malformed target XML but keeps the segment outline reviewable', async () => {
    installFetch(
      visualHandler({
        review: () =>
          visualReview({
            proposedXml: '<p id="p-1">使用小组件</p><p>未闭合',
          }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    fireEvent.click(screen.getByTestId('review-view-hoverReading'));

    await waitFor(() => expect(screen.queryByTestId('review-reading-canvas')).toBeNull());
    const reading = document.querySelector('.review-reading') as HTMLElement;
    expect(reading.getAttribute('data-document-fallback')).toBe('malformed-xml');
    // Q2 also holds for the outline fallback: no tag switch, no gutter chip.
    expect(screen.queryByRole('combobox', { name: translate('visual.tagModeGroupAria') })).toBeNull();
    expect(reading.querySelectorAll('.review-tag')).toHaveLength(0);
  });
});

/**
 * Phase 22 aligned the review shell with the rest of the workbench: a single-row header, a
 * collapsible queue, a three-tab inspector, the shared filter bar and a `BreadcrumbBar`-style
 * status strip. These tests pin the new affordances that no Phase 16/21 suite touched.
 */
describe('BilingualReviewPage — Phase 22 shell', () => {
  it('mirrors the selected segment in the structural status bar', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    expect(screen.getByTestId('review-segment-progress').textContent).toBe(
      translate('translation.review.segmentProgress', { visible: 3, total: 3 }),
    );
    expect(screen.getByTestId('review-lossless').textContent).toContain(
      translate('translation.review.lossless'),
    );

    fireEvent.click(screen.getByTestId('review-source-seg-inline'));
    const crumbs = screen.getByTestId('review-structural-breadcrumb');
    expect(crumbs.textContent).toContain('concept');
    expect(crumbs.textContent).toContain('conbody');
    // the leaf crumb keeps the element name the QA report uses (index suffix dropped)
    expect(crumbs.textContent).toContain('p');
    expect(screen.getByTestId('review-segment-label').textContent).toBe('<p>');
  });

  it('collapses the queue by default and filters it by pending status', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    // jsdom's 1024px viewport is below the 1280px auto-open threshold
    expect(screen.queryByTestId('review-queue-sidebar')).toBeNull();
    fireEvent.click(screen.getByTestId('review-expand-queue'));
    const queue = await screen.findByTestId('review-queue-sidebar');
    expect(within(queue).getByTestId('review-queue-count').textContent).toContain('3');

    fireEvent.click(within(queue).getByTestId('review-queue-filter-pending'));
    // item-3 is checked in, so the pending filter drops it from the list
    expect(within(queue).queryByTestId('review-queue-item-item-3')).toBeNull();
    expect(within(queue).getByTestId('review-queue-item-item-2')).toBeTruthy();

    fireEvent.click(within(queue).getByTestId('review-queue-filter-mine'));
    // no sibling carries a reviewerId in this fixture
    expect(within(queue).getByTestId('review-queue-empty')).toBeTruthy();
  });

  it('opens the inspector on the tab the quality gate points at', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const pill = await screen.findByTestId('review-quality-pill');
    expect(pill.getAttribute('data-state')).toBe('pass');
    // the fixture carries one glossary hit, so the inspector opens itself on that tab
    expect((await screen.findByTestId('review-inspector')).getAttribute('data-tab')).toBe(
      'glossary',
    );
    fireEvent.click(screen.getByTestId('review-inspector-close'));
    expect(screen.queryByTestId('review-inspector')).toBeNull();

    fireEvent.click(pill);
    expect((await screen.findByTestId('review-inspector')).getAttribute('data-tab')).toBe(
      'quality',
    );
    // the compact gate summaries replace the old long stack of cards
    expect(screen.getByTestId('review-quality-summary-qa').getAttribute('data-tone')).toBe('ok');
    expect(screen.getByTestId('review-quality-summary-ai').getAttribute('data-tone')).toBe(
      'muted',
    );

    fireEvent.click(screen.getByTestId('review-inspector-tab-glossary'));
    expect(screen.getByTestId('review-inspector').getAttribute('data-tab')).toBe('glossary');
    expect(screen.getByTestId('review-glossary-hits').textContent).toContain('网关');
  });

  it('prefills the check-in dialog and offers to advance to the next pending item', async () => {
    installFetch(reviewHandler());
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-checkin'));
    const dialog = await screen.findByTestId('review-checkin-dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect((within(dialog).getByLabelText(
      translate('translation.review.checkinMessage'),
    ) as HTMLInputElement).value).toBe('chore(i18n): review gateway-setup.dita');
    // item-2 is still pending, so the "go to the next item" box starts ticked
    expect(
      (within(dialog).getByTestId('review-checkin-auto-next') as HTMLInputElement).checked,
    ).toBe(true);

    fireEvent.click(within(dialog).getByTestId('review-checkin-confirm'));
    await waitFor(() => expect(screen.queryByTestId('review-checkin-dialog')).toBeNull());
  });

  /** Minimal reviewer report — the gate aggregation is what these tests pin, not the report body. */
  function aiReport(overrides: Partial<TranslationAiReviewReport> = {}): TranslationAiReviewReport {
    return {
      verdict: 'revise',
      model: 'claude-sonnet-reviewer',
      isDedicatedModel: true,
      summary: 'The approved term is missing.',
      reviewRounds: 1,
      qaRepairRounds: 0,
      repairedSegments: 0,
      initialQaErrors: 0,
      remainingQaErrors: 0,
      issues: [],
      ...overrides,
    };
  }

  function strictReport(
    overrides: Partial<TranslationDitaOtItemReport> = {},
  ): TranslationDitaOtItemReport {
    return {
      status: 'failed',
      repaired: false,
      repairAttempts: 1,
      errorCount: 1,
      warningCount: 0,
      diagnostics: [
        {
          severity: 'error',
          code: 'DITAOT001',
          message: 'Element "ph" not allowed here.',
          filePath: TARGET_PATH,
          line: 12,
          column: 5,
        },
      ],
      updatedAt: '2026-01-05T00:00:00.000Z',
      ...overrides,
    };
  }

  it('turns the quality gate red when live QA is clean but DITA-OT failed', async () => {
    installFetch(reviewHandler({ review: () => makeReview({ ditaOtReport: strictReport() }) }));
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    // the fixture's live QA really is clean: the gate may not read green anyway
    await waitFor(() => expect(screen.getByTestId('review-qa-errors').textContent).toContain('0'));
    const pill = screen.getByTestId('review-quality-pill');
    expect(pill.getAttribute('data-state')).toBe('error');
    expect(pill.textContent).toContain(
      translate('translation.review.qualityGateDitaOtFailed'),
    );
    expect(pill.textContent).not.toContain(translate('translation.review.qualityGateClean'));
    // the inspector tab badge and the collapsed-toggle dot agree with the pill
    expect(screen.getByTestId('review-inspector-quality-badge').getAttribute('data-tone')).toBe(
      'error',
    );
  });

  it('turns the quality gate amber (or red) from the AI verdict alone', async () => {
    installFetch(
      reviewHandler({ review: () => makeReview({ aiReview: aiReport({ verdict: 'revise' }) }) }),
    );
    const first = renderReview();
    await screen.findByTestId('bilingual-review-page');
    const amber = screen.getByTestId('review-quality-pill');
    expect(amber.getAttribute('data-state')).toBe('warn');
    expect(amber.textContent).toContain(translate('translation.review.qualityGateAiRevise'));
    first.unmount();
    cleanup();

    installFetch(
      reviewHandler({ review: () => makeReview({ aiReview: aiReport({ verdict: 'error' }) }) }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');
    const rose = screen.getByTestId('review-quality-pill');
    expect(rose.getAttribute('data-state')).toBe('error');
    expect(rose.textContent).toContain(translate('translation.review.qualityGateAiError'));
  });

  it('keeps the target editor and next-file CTAs on an applied draft', async () => {
    installFetch(
      reviewHandler({
        review: () => makeReview({ item: makeItem({ status: 'approved_draft' }) }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    expect(await screen.findByTestId('review-open-target-editor')).toBeTruthy();
    const next = screen.getByTestId('review-next-after-apply');
    expect(next.textContent).toBeTruthy();
    expect(next.className).not.toContain('review-button--primary');

    fireEvent.click(next);
    await waitFor(() => expect(window.location.pathname).toContain('/review/item-2'));
  });

  it('keeps both CTAs on a checked-in record and promotes next-file to primary', async () => {
    installFetch(
      reviewHandler({
        review: () =>
          makeReview({ item: makeItem({ status: 'checked_in' }), canReview: false }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    expect(await screen.findByTestId('review-open-target-editor')).toBeTruthy();
    const next = screen.getByTestId('review-next-after-apply');
    expect(next.className).toContain('review-button--primary');
  });

  it('never doubles the checked-in pill and keeps the hand-off caption as the only done marker', async () => {
    installFetch(
      reviewHandler({
        review: () => makeReview({ item: makeItem({ status: 'checked_in' }), canReview: false }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    // `review-item-status` already spells the status out, so without a commit hash there is nothing
    // for the mono pill to add — rendering it printed 已签入 twice and crowded the right edge.
    expect(screen.getByTestId('review-item-status').textContent).toBe(
      translate('translation.itemStatus.checked_in'),
    );
    expect(screen.queryByTestId('review-checked-in-pill')).toBeNull();

    // Zone 3 states the finished hand-off exactly once, via the truncated caption: the old green
    // pill cost ~130px there and is exactly what pushed the buttons past the viewport edge.
    const done = screen.getAllByText(translate('translation.review.stepCaption.done'));
    expect(done).toHaveLength(1);
    expect(screen.getByTestId('review-step-caption').contains(done[0] ?? null)).toBe(true);

    // Header geometry: three grid tracks keep the view switcher dead-centre and give zone 3 its own
    // bounded track, while the un-runnable step buttons collapse to icon chips.
    expect(screen.getByTestId('review-header').className).toContain(
      'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]',
    );
    expect(
      screen.getByRole('group', { name: translate('translation.review.viewSwitchAria') }).className,
    ).toContain('justify-self-center');
    for (const testId of ['review-save', 'review-apply-draft', 'review-checkin']) {
      const button = screen.getByTestId(testId);
      // The accessible name survives (`sr-only`), the visible width does not.
      expect(button.querySelector('span.sr-only')).not.toBeNull();
      expect(button.querySelector('span.hidden')).toBeNull();
    }
  });

  it('warns without blocking in the check-in dialog and commits on Cmd/Ctrl+Enter', async () => {
    installFetch(
      reviewHandler({ review: () => makeReview({ aiReview: aiReport({ verdict: 'revise' }) }) }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    fireEvent.click(screen.getByTestId('review-checkin'));
    const dialog = await screen.findByTestId('review-checkin-dialog');
    const warning = within(dialog).getByTestId('review-checkin-quality-warning');
    expect(warning.textContent).toContain(translate('translation.review.checkinWarningTitle'));
    expect(warning.textContent).toContain(translate('translation.review.qualityGateAiRevise'));
    // non-blocking: the confirm button stays enabled despite the amber gate
    expect(
      (within(dialog).getByTestId('review-checkin-confirm') as HTMLButtonElement).disabled,
    ).toBe(false);

    const message = within(dialog).getByLabelText(
      translate('translation.review.checkinMessage'),
    ) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(message);
    fireEvent.keyDown(message, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(screen.queryByTestId('review-checkin-dialog')).toBeNull());
  });

  it('explains a foreign lock in the read-only banner', async () => {
    installFetch(
      reviewHandler({
        review: () =>
          makeReview({
            canReview: false,
            lock: {
              userId: 'u-other',
              userName: 'Ada Lovelace',
              lockedAt: '2026-01-05T00:00:00.000Z',
              updatedAt: '2026-01-05T00:00:00.000Z',
              isMine: false,
            },
          }),
      }),
    );
    renderReview();
    await screen.findByTestId('bilingual-review-page');

    const banner = await screen.findByTestId('review-readonly-banner');
    expect(banner.getAttribute('data-reason')).toBe('locked');
    expect(banner.textContent).toContain('Ada Lovelace');
    // a read-only reviewer cannot check the file in
    expect((screen.getByTestId('review-checkin') as HTMLButtonElement).disabled).toBe(true);
  });
});
