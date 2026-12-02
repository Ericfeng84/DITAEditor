// @vitest-environment jsdom
/**
 * Phase 20 Module 3 — the ledger workbench, the stage cards and the read-only inspector.
 *
 * These tests drive the real `TranslationCenterPage` against a stubbed `fetch` that mimics the
 * Phase 20 wire shapes, so a drift in `/files/preview`, `/changes` or the store wiring fails here
 * instead of in the browser. Nothing is mocked above `fetch`: the grouping helpers, the quality
 * filter and `pickDefaultInspectedPath` all run for real.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t as translate, useLocaleStore } from '../src/i18n/index.js';
import type { IdentityResponse, IdentityUser } from '../src/services/identity-api.js';
import type {
  TranslationFilePreviewPayload,
  TranslationFileStateView,
  TranslationLinkView,
  TranslationSourceChangesPayload,
} from '../src/services/translation-api.js';
import { useGitStore } from '../src/store/git-store';
import { useTranslationStore } from '../src/store/translation-store.js';
import { TranslationCenterPage } from '../src/translation/TranslationCenterPage';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const USER: IdentityUser = {
  id: 'u-lin',
  displayName: 'Lin',
  initials: 'L',
  email: 'lin@dita.local',
  color: '#0f766e',
  role: 'writer',
};

const IDENTITY: IdentityResponse = { currentUser: USER, users: [USER] };

const REVIEW_PATH = 'topics/review-me.dita';
const DRAFT_PATH = 'topics/gateway-setup.dita';
const OUTDATED_PATH = 'topics/outdated.dita';
const RENAMED_PATH = 'topics/renamed.dita';
const ASSET_PATH = 'images/flow.svg';

function makeLink(overrides: Partial<TranslationLinkView> = {}): TranslationLinkView {
  return {
    id: 'link-1',
    sourceManualId: 'manual-src',
    sourceBranch: 'main',
    sourceLang: 'en-US',
    targetManualId: 'manual-zh',
    targetBranch: 'main',
    targetLang: 'zh-CN',
    options: {},
    createdBy: USER.id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    sourceManual: {
      id: 'manual-src',
      name: 'Gateway Manual',
      rootDir: '/tmp/gateway',
      exists: true,
      sourceLang: 'en-US',
    },
    targetManual: {
      id: 'manual-zh',
      name: 'Gateway Manual (zh)',
      rootDir: '/tmp/gateway-zh',
      exists: true,
      sourceLang: 'zh-CN',
    },
    counts: {
      total: 5,
      synced: 0,
      outdated: 2,
      untranslated: 1,
      inQueue: 0,
      inReview: 1,
      draftReady: 1,
      metadataOnly: 0,
      sourceDeleted: 0,
      sourceRenamed: 1,
      progressPercent: 0,
    },
    ...overrides,
  };
}

function baseFile(overrides: Partial<TranslationFileStateView>): TranslationFileStateView {
  return {
    id: 'f-x',
    linkId: 'link-1',
    sourcePath: 'topics/x.dita',
    targetPath: 'topics/x.dita',
    fileKind: 'topic',
    status: 'untranslated',
    lastSourceCommit: 'abc1234',
    lastSourceBlobHash: 'b1',
    lastSourceTranslatableHash: 'h1',
    lastTargetCommit: null,
    lastTargetBlobHash: null,
    renamedFromPath: null,
    localizedAssetOverride: false,
    needsHumanReview: false,
    updatedAt: '2026-01-03T00:00:00.000Z',
    activeItem: null,
    reviewer: null,
    ...overrides,
  };
}

const REVIEW_ITEM = {
  id: 'item-review',
  jobId: 'job-1',
  linkId: 'link-1',
  sourcePath: REVIEW_PATH,
  targetPath: REVIEW_PATH,
  status: 'ready_for_review' as const,
  modeUsed: 'incremental' as const,
  sourceCommit: 'abc1234',
  prevSourceCommit: 'abc0000',
  reviewerId: null,
  reusedSegments: 2,
  translatedSegments: 3,
  retryCount: 0,
  error: null,
  qaErrorCount: 0,
  qaWarningCount: 0,
  updatedAt: '2026-01-03T00:00:00.000Z',
};

const DRAFT_ITEM = { ...REVIEW_ITEM, id: 'item-draft', sourcePath: DRAFT_PATH, targetPath: DRAFT_PATH };

/** The five-row matrix: in review, draft ready (alerting), outdated, renamed, asset. */
function makeFiles(): TranslationFileStateView[] {
  return [
    baseFile({
      id: 'f-review',
      sourcePath: REVIEW_PATH,
      targetPath: REVIEW_PATH,
      status: 'in_review',
      sourceTitle: 'Review Me',
      activeItem: REVIEW_ITEM,
      changeSummary: {
        kind: 'source_delta',
        totalSegments: 4,
        unchangedSegments: 1,
        modifiedSegments: 2,
        addedSegments: 1,
        deletedSegments: 0,
      },
    }),
    baseFile({
      id: 'f-draft',
      sourcePath: DRAFT_PATH,
      targetPath: DRAFT_PATH,
      status: 'draft_ready',
      sourceTitle: 'Gateway Setup',
      activeItem: DRAFT_ITEM,
      qualitySummary: {
        qaErrorCount: 1,
        qaWarningCount: 0,
        qaRepairedCount: 0,
        aiReviewVerdict: 'revise',
        aiReviewErrorCount: 1,
        aiReviewWarningCount: 0,
        ditaOtStatus: 'passed',
        ditaOtErrorCount: 0,
        ditaOtWarningCount: 0,
        hasFailure: false,
        errorSnippet: 'Glossary term missing: gateway',
      },
    }),
    baseFile({
      id: 'f-out',
      sourcePath: OUTDATED_PATH,
      targetPath: OUTDATED_PATH,
      status: 'outdated',
      sourceTitle: 'Outdated Topic',
      changeSummary: {
        kind: 'source_delta',
        totalSegments: 3,
        unchangedSegments: 1,
        modifiedSegments: 1,
        addedSegments: 1,
        deletedSegments: 0,
      },
    }),
    baseFile({
      id: 'f-ren',
      sourcePath: RENAMED_PATH,
      targetPath: RENAMED_PATH,
      status: 'source_renamed',
      sourceTitle: 'Renamed Topic',
      renamedFromPath: 'topics/old-name.dita',
    }),
    baseFile({
      id: 'f-asset',
      sourcePath: ASSET_PATH,
      targetPath: ASSET_PATH,
      fileKind: 'asset',
      status: 'outdated',
      sourceTitle: null,
      localizedAssetOverride: false,
    }),
  ];
}

function segment(overrides: Partial<TranslationPreviewPayloadSegment>): TranslationPreviewPayloadSegment {
  return {
    segmentId: 'seg-1',
    elementTag: 'p',
    elementId: null,
    structuralPath: 'concept/conbody/p[1]',
    changeKind: 'unchanged',
    protected: false,
    protectedReason: null,
    prevSourceXml: null,
    prevSourceText: null,
    currSourceXml: '<p>Configure the gateway.</p>',
    currSourceText: 'Configure the gateway.',
    targetXml: '<p>Gateway.</p>',
    targetText: 'Gateway.',
    qaIssues: [],
    aiIssues: [],
    ...overrides,
  };
}
type TranslationPreviewPayloadSegment = TranslationFilePreviewPayload['segments'][number];

const COMMIT = {
  hash: 'abc1234deadbeef',
  shortHash: 'abc1234',
  authorName: 'Ada',
  authorEmail: 'ada@dita.local',
  date: '2026-01-03T00:00:00.000Z',
  message: 'Add deployment steps',
};

function makePreview(overrides: Partial<TranslationFilePreviewPayload> = {}): TranslationFilePreviewPayload {
  return {
    file: makeFiles()[1]!,
    mode: 'source_delta',
    sourceTitle: 'Gateway Setup',
    targetTitle: 'Gateway Setup',
    changeStats: {
      total: 3,
      unchanged: 1,
      modified: 1,
      added: 1,
      deleted: 0,
      protected: 0,
      reused: 2,
      translated: 3,
    },
    segments: [
      segment({ segmentId: 'seg-keep', changeKind: 'unchanged' }),
      segment({
        segmentId: 'seg-mod',
        changeKind: 'modified',
        prevSourceXml: '<p>Configure.</p>',
        prevSourceText: 'Configure.',
        currSourceXml: '<p>Configure the gateway.</p>',
        currSourceText: 'Configure the gateway.',
        targetXml: '<p>Gateway.</p>',
        targetText: 'Gateway.',
      }),
      segment({
        segmentId: 'seg-add',
        changeKind: 'added',
        structuralPath: 'concept/conbody/p[2]',
        currSourceXml: '<p>Restart the service.</p>',
        currSourceText: 'Restart the service.',
        targetXml: null,
        targetText: null,
      }),
      segment({
        segmentId: 'seg-alert',
        structuralPath: 'concept/conbody/p[3]',
        currSourceXml: '<p>Gateway policy.</p>',
        currSourceText: 'Gateway policy.',
        qaIssues: [
          {
            code: 'missing_glossary_term',
            severity: 'warning',
            message: 'Glossary term missing: gateway',
            segmentId: 'seg-alert',
            sourceTerm: 'gateway',
            expected: '网关',
          },
        ],
      }),
    ],
    deletedSegments: [],
    commits: [COMMIT],
    qaReport: {
      issues: [
        {
          code: 'missing_glossary_term',
          severity: 'warning',
          message: 'Glossary term missing: gateway',
          segmentId: 'seg-alert',
        },
      ],
      errorCount: 0,
      warningCount: 1,
      checkedSegments: 4,
    },
    aiReview: {
      verdict: 'revise',
      model: 'gpt-test',
      isDedicatedModel: false,
      summary: 'One term mismatch.',
      issues: [
        {
          segmentId: 'seg-mod',
          severity: 'warning',
          category: 'terminology',
          message: 'Use the approved target term.',
          suggestion: 'Gateway.',
        },
      ],
      errorCount: 0,
      warningCount: 1,
      checkedSegments: 4,
      updatedAt: '2026-01-03T00:00:00.000Z',
    },
    ditaOtReport: {
      status: 'passed',
      repaired: false,
      repairAttempts: 0,
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      updatedAt: '2026-01-03T00:00:00.000Z',
    },
    lock: {
      userId: USER.id,
      userName: USER.displayName,
      lockedAt: '2026-01-03T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
      isMine: true,
    },
    ...overrides,
  };
}

function makeSourceChanges(): TranslationSourceChangesPayload {
  return {
    linkId: 'link-1',
    sourceBranch: 'main',
    sourceHead: 'fff9999',
    baseCommit: 'abc1234',
    commitsAhead: 2,
    commits: [
      {
        hash: 'fff9999aaaa',
        shortHash: 'fff9999',
        authorName: 'Ada',
        date: '2026-01-04T00:00:00.000Z',
        message: 'Rewrite the outdated topic',
        affectedFiles: [
          { path: OUTDATED_PATH, changeType: 'M', fileKind: 'topic', translationStatus: 'outdated' },
          { path: 'maps/keys.ditamap', changeType: 'A', fileKind: 'keydef_map', translationStatus: null },
        ],
      },
    ],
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
}

type FetchHandler = (call: FetchCall) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installFetch(handler: FetchHandler): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const queryIndex = raw.indexOf('?');
    const path = queryIndex === -1 ? raw : raw.slice(0, queryIndex);
    const search = queryIndex === -1 ? '' : raw.slice(queryIndex);
    const call: FetchCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path,
      search,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    };
    calls.push(call);
    return handler(call);
  });
  return calls;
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

/** The default backend: five files, a preview per path and two source commits ahead. */
function baseHandler(call: FetchCall): Response {
  const fromChrome = chrome(call);
  if (fromChrome) return fromChrome;
  if (call.path === '/api/translation/links' && call.method === 'GET') {
    return json({ links: [makeLink()] });
  }
  if (call.path === '/api/translation/links/link-1/files') {
    return json({ files: makeFiles(), counts: makeLink().counts, sourceChangesAhead: 2 });
  }
  if (call.path === '/api/translation/links/link-1/files/preview') {
    const params = new URLSearchParams(call.search);
    const sourcePath = params.get('path') ?? '';
    if (sourcePath === ASSET_PATH) {
      return json(
        makePreview({
          mode: 'asset',
          file: makeFiles()[4]!,
          sourceTitle: null,
          changeStats: {
            total: 0,
            unchanged: 0,
            modified: 0,
            added: 0,
            deleted: 0,
            protected: 0,
            reused: 0,
            translated: 0,
          },
          segments: [],
          qaReport: null,
          aiReview: null,
          assetPreview: {
            sourceUrl: '/api/assets/raw?path=images/flow.svg&userId=u-lin',
            targetUrl: null,
            sourceBytes: 1200,
            targetBytes: null,
            localizedOverride: false,
            isSvg: true,
          },
        }),
      );
    }
    if (sourcePath === RENAMED_PATH) {
      return json(
        makePreview({
          mode: 'structural',
          file: makeFiles()[3]!,
          sourceTitle: 'Renamed Topic',
          segments: [],
          metadataDiff: '--- a/topics/old-name.dita\n+++ b/topics/renamed.dita',
        }),
      );
    }
    const file = makeFiles().find((entry) => entry.sourcePath === sourcePath) ?? makeFiles()[1]!;
    return json(makePreview({ file, sourceTitle: file.sourceTitle ?? null }));
  }
  if (call.path === '/api/translation/links/link-1/changes') {
    return json(makeSourceChanges());
  }
  if (call.path === '/api/translation/jobs' && call.method === 'GET') return json({ jobs: [] });
  return json({});
}

beforeEach(() => {
  useLocaleStore.setState({ locale: 'en' });
  useTranslationStore.getState().reset();
  useGitStore.setState({ identity: IDENTITY, currentUser: USER });
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  useTranslationStore.getState().reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderCenter() {
  return render(
    <TranslationCenterPage
      manualId="manual-src"
      manualName="Gateway Manual"
      manualSourceLang="en-US"
      branch="main"
      linkId={null}
      tab="files"
    />,
  );
}

/** A desktop ≥1280px viewport: the inspector is docked open next to the ledger. */
function stubWideViewport(): () => void {
  const real = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query === '(min-width: 1280px)',
    media: query,
    onchange: null,
    addListener: undefined,
    removeListener: undefined,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = real;
  };
}

const rowIds = () => screen.getAllByTestId(/^translation-file-row-/).map((row) => row.getAttribute('data-testid'));

/* -------------------------------------------------------------------------- */
/* 1. Stage cards                                                              */
/* -------------------------------------------------------------------------- */

describe('TranslationPipelineBar stage cards', () => {
  it('filters the ledger from a stage card and clears it again', async () => {
    installFetch(baseHandler);
    renderCenter();

    const tab = await screen.findByTestId('translation-files-tab');
    const rail = within(tab).getByTestId('translation-pipeline-rail');
    // Every stage keeps a card so the five numbers always add up to "All".
    for (const stage of ['todo', 'translating', 'review', 'checkin', 'synced'] as const) {
      expect(within(rail).getByTestId(`translation-pipeline-${stage}`)).toBeTruthy();
    }
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));

    // `todo` owns the outdated, renamed and asset rows — the draft and review rows must drop out.
    fireEvent.click(within(rail).getByTestId('translation-pipeline-todo'));
    await waitFor(() =>
      expect(within(rail).getByTestId('translation-pipeline-todo').getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
    expect(within(tab).queryByTestId('translation-file-row-f-draft')).toBeNull();
    expect(within(tab).getByTestId('translation-file-row-f-out')).toBeTruthy();

    // Clicking the already-active card is the reset gesture.
    fireEvent.click(within(rail).getByTestId('translation-pipeline-todo'));
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy());

    // …and the right-hand "All N" button does the same from a filter state.
    fireEvent.click(within(rail).getByTestId('translation-pipeline-checkin'));
    await waitFor(() => expect(within(tab).queryByTestId('translation-file-row-f-review')).toBeNull());
    fireEvent.click(screen.getByTestId('translation-pipeline-all'));
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-review')).toBeTruthy());
  });

  it('shows the todo card sub-counts instead of one opaque number', async () => {
    installFetch(baseHandler);
    renderCenter();

    const rail = await screen.findByTestId('translation-pipeline-rail');
    const todo = within(rail).getByTestId('translation-pipeline-todo');
    // Docs scope: one plain `outdated` topic. The renamed file belongs to the `structure`
    // scope and the SVG to `assets`, so the docs sub-counts stay at 1 documented break.
    expect(todo.textContent).toContain(
      translate('translation.stageCards.sub.todo', { untranslated: 0, outdated: 1, structural: 0 }),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Grouping & quality filters                                               */
/* -------------------------------------------------------------------------- */

describe('translation ledger toolbar', () => {
  it('switches between stage sections and folder sections', async () => {
    installFetch(baseHandler);
    renderCenter();

    const tab = await screen.findByTestId('translation-files-tab');
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy());
    expect(within(tab).getByTestId('translation-ledger-group-checkin')).toBeTruthy();

    fireEvent.click(within(tab).getByTestId('translation-ledger-groupby-folder'));
    await waitFor(() => expect(within(tab).getByTestId('translation-ledger-folder-topics')).toBeTruthy());
    expect(within(tab).queryByTestId('translation-ledger-group-checkin')).toBeNull();
    // Only the docs scope is on screen, so the asset folder must not appear yet.
    expect(within(tab).queryByTestId('translation-ledger-folder-images')).toBeNull();
    expect(
      within(within(tab).getByTestId('translation-ledger-folder-topics')).getByTestId(
        'translation-ledger-folder-label',
      ).textContent,
    ).toBe('topics');

    fireEvent.click(within(tab).getByTestId('translation-ledger-groupby-stage'));
    await waitFor(() => expect(within(tab).getByTestId('translation-ledger-group-checkin')).toBeTruthy());
    expect(within(tab).queryByTestId('translation-ledger-folder-topics')).toBeNull();
  });

  it('filters the ledger down to quality-alert rows from both the toolbar and the masthead', async () => {
    installFetch(baseHandler);
    renderCenter();

    const tab = await screen.findByTestId('translation-files-tab');
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy());

    // Only `f-draft` carries QA/AI alerts in this matrix.
    expect(within(tab).getByTestId('translation-files-quality-filter-count').textContent).toContain('1');
    fireEvent.click(within(tab).getByTestId('translation-files-quality-filter'));
    await waitFor(() =>
      expect(within(tab).queryByTestId('translation-file-row-f-review')).toBeNull(),
    );
    expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy();

    fireEvent.click(within(tab).getByTestId('translation-files-quality-filter'));
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-review')).toBeTruthy());

    // The masthead pill is the same state, reached from the health row instead of the toolbar.
    fireEvent.click(screen.getByTestId('translation-health-quality'));
    await waitFor(() =>
      expect(within(tab).queryByTestId('translation-file-row-f-review')).toBeNull(),
    );
    expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy();
  });

  it('matches the source title and the target path from the search box', async () => {
    installFetch(baseHandler);
    renderCenter();

    const tab = await screen.findByTestId('translation-files-tab');
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy());
    const search = within(tab).getByLabelText(translate('translation.ledger.searchAria'));

    // The DITA title is not part of the path: it must still match.
    fireEvent.change(search, { target: { value: 'Gateway Setup' } });
    await waitFor(() => expect(within(tab).queryByTestId('translation-file-row-f-review')).toBeNull());
    expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy();

    fireEvent.change(search, { target: { value: 'outdated.dita' } });
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-out')).toBeTruthy());
    expect(within(tab).queryByTestId('translation-file-row-f-draft')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Inspector drawer                                                         */
/* -------------------------------------------------------------------------- */

describe('TranslationFileInspectorDrawer', () => {
  it('docks open at ≥1280px on the default row and walks rows with ↑/↓', async () => {
    const restore = stubWideViewport();
    try {
      installFetch(baseHandler);
      renderCenter();

      const drawer = await screen.findByTestId('translation-inspector-drawer');
      expect(drawer.getAttribute('data-variant')).toBe('docked');
      // `pickDefaultInspectedPath` prefers the review row over the draft-ready one.
      await waitFor(() =>
        expect(screen.getByTestId('translation-inspector-path').textContent).toBe(REVIEW_PATH),
      );

      const inspectedRow = () =>
        screen
          .getAllByTestId(/^translation-file-row-/)
          .find((row) => row.hasAttribute('data-inspected')) ?? null;
      const inspectedPath = () =>
        inspectedRow()?.querySelector('code')?.textContent?.trim() ?? null;

      expect(inspectedPath()).toBe(REVIEW_PATH);

      fireEvent.keyDown(window, { key: 'ArrowDown' });
      await waitFor(() => expect(inspectedPath()).not.toBe(REVIEW_PATH));
      expect(screen.getByTestId('translation-inspector-path').textContent).toBe(inspectedPath());

      fireEvent.keyDown(window, { key: 'ArrowUp' });
      await waitFor(() => expect(inspectedPath()).toBe(REVIEW_PATH));
      expect(screen.getByTestId('translation-inspector-path').textContent).toBe(REVIEW_PATH);

      // The top-bar buttons mirror the same walk, and `Escape` collapses the dock.
      fireEvent.click(screen.getByTestId('translation-inspector-next'));
      await waitFor(() =>
        expect(screen.getByTestId('translation-inspector-path').textContent).toBe(inspectedPath()),
      );
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByTestId('translation-inspector-drawer')).toBeNull());
    } finally {
      restore();
    }
  });

  it('keeps the inspector closed by default below 1280px and opens it on row click', async () => {
    installFetch(baseHandler);
    renderCenter();

    const tab = await screen.findByTestId('translation-files-tab');
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy());
    expect(screen.queryByTestId('translation-inspector-drawer')).toBeNull();

    fireEvent.click(within(tab).getByTestId('translation-file-row-f-draft'));
    const drawer = await screen.findByTestId('translation-inspector-drawer');
    // 901–1279px: a slide-over, so the five columns are never crushed.
    expect(drawer.getAttribute('data-variant')).toBe('overlay');
    await waitFor(() =>
      expect(screen.getByTestId('translation-inspector-path').textContent).toBe(DRAFT_PATH),
    );
    expect(within(tab).getByTestId('translation-file-row-f-draft').hasAttribute('data-inspected')).toBe(
      true,
    );

    // Checking a row never steals the inspected row from under the drawer.
    fireEvent.click(
      within(tab).getByLabelText(translate('translation.files.selectRow', { path: OUTDATED_PATH })),
    );
    await waitFor(() =>
      expect(screen.getByTestId('translation-inspector-path').textContent).toBe(DRAFT_PATH),
    );

    fireEvent.click(screen.getByTestId('translation-inspector-close'));
    await waitFor(() => expect(screen.queryByTestId('translation-inspector-drawer')).toBeNull());
    // An explicit collapse survives the reload.
    expect(window.localStorage.getItem('ditaeditor.translation.inspector.open')).toBe('0');
  });

  it('renders the three XML sub-tabs and their segment filters', async () => {
    const restore = stubWideViewport();
    try {
      installFetch(baseHandler);
      renderCenter();

      const drawer = await screen.findByTestId('translation-inspector-drawer');
      await waitFor(() => expect(within(drawer).getByRole('tablist')).toBeTruthy());
      // `in_review` + `source_delta` opens on the delta, not the whole document.
      expect(
        within(drawer).getByTestId('translation-inspector-tab-changes').getAttribute('aria-selected'),
      ).toBe('true');
      expect(within(drawer).getByTestId('translation-segment-seg-mod')).toBeTruthy();
      // Unchanged segments are noise in the delta view.
      expect(within(drawer).queryByTestId('translation-segment-seg-keep')).toBeNull();

      fireEvent.click(within(drawer).getByTestId('translation-inspector-tab-bilingual'));
      await waitFor(() =>
        expect(within(drawer).getByTestId('translation-segment-seg-keep')).toBeTruthy(),
      );
      expect(within(drawer).getByTestId('translation-inspector-filter-all').getAttribute('aria-pressed')).toBe(
        'true',
      );

      fireEvent.click(within(drawer).getByTestId('translation-inspector-filter-changed'));
      await waitFor(() =>
        expect(within(drawer).queryByTestId('translation-segment-seg-keep')).toBeNull(),
      );
      fireEvent.click(within(drawer).getByTestId('translation-inspector-filter-alerts'));
      await waitFor(() => {
        expect(within(drawer).getByTestId('translation-segment-seg-alert')).toBeTruthy();
        expect(within(drawer).queryByTestId('translation-segment-seg-mod')).toBeNull();
      });

      fireEvent.click(within(drawer).getByTestId('translation-inspector-tab-quality'));
      await waitFor(() =>
        expect(within(drawer).getByTestId('translation-inspector-quality')).toBeTruthy(),
      );
      expect(within(drawer).getByTestId('translation-inspector-quality').textContent).toContain(
        'Glossary term missing: gateway',
      );
      // The commits watermark closes every tab.
      expect(within(drawer).getByTestId('translation-inspector-commits').textContent).toContain(
        COMMIT.message,
      );
    } finally {
      restore();
    }
  });

  it('renders the asset mode with both image sides and the byte sizes', async () => {
    installFetch(baseHandler);
    renderCenter();

    const tab = await screen.findByTestId('translation-files-tab');
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy());
    fireEvent.click(within(tab).getByTestId('translation-files-scope-assets'));

    const row = await within(tab).findByTestId('translation-file-row-f-asset');
    fireEvent.click(row);

    const drawer = await screen.findByTestId('translation-inspector-drawer');
    const asset = await within(drawer).findByTestId('translation-inspector-asset');
    expect(asset.querySelector('img')?.getAttribute('src')).toContain('/api/assets/raw');
    expect(asset.textContent).toContain(translate('translation.inspector.asset.targetMissing'));
    expect(within(drawer).queryByTestId('translation-inspector-tab-changes')).toBeNull();
    expect(within(drawer).getByTestId('translation-inspector-asset-bytes').textContent).toContain(
      '1200 B',
    );
  });

  it('renders the structural mode with the rename explanation and the metadata diff', async () => {
    installFetch(baseHandler);
    renderCenter();

    const tab = await screen.findByTestId('translation-files-tab');
    await waitFor(() => expect(within(tab).getByTestId('translation-file-row-f-draft')).toBeTruthy());
    fireEvent.click(within(tab).getByTestId('translation-files-scope-structure'));
    await within(tab).findByTestId('translation-file-row-f-ren');
    fireEvent.click(within(tab).getByTestId('translation-file-row-f-ren'));

    const drawer = await screen.findByTestId('translation-inspector-drawer');
    const structural = await within(drawer).findByTestId('translation-inspector-structural');
    expect(structural.textContent).toContain(
      translate('translation.inspector.structure.renamedFrom', { path: 'topics/old-name.dita' }),
    );
    expect(structural.querySelector('pre')?.textContent).toContain('+++ b/topics/renamed.dita');
  });

  it('offers the primary legal action in the footer plus the full-review escape hatch', async () => {
    const restore = stubWideViewport();
    try {
      const calls = installFetch(baseHandler);
      renderCenter();

      const drawer = await screen.findByTestId('translation-inspector-drawer');
      await waitFor(() => expect(screen.getByTestId('translation-inspector-path').textContent).toBe(REVIEW_PATH));

      const openReview = within(drawer).getByTestId('translation-inspector-open-review');
      expect((openReview as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(openReview);
      await waitFor(() =>
        expect(window.location.pathname).toBe('/manuals/manual-src/translation/review/item-review'),
      );
      // Read-only preview: opening the drawer itself never wrote anything. (Phase 21 adds one
      // deliberate write on mount — the Translation Center's auto-translate fallback — so it is
      // excluded here; nothing the drawer does is.)
      expect(
        calls.filter(
          (call) =>
            call.method !== 'GET' &&
            call.path.startsWith('/api/translation/') &&
            !call.path.endsWith('/auto-translate'),
        ),
      ).toHaveLength(0);
    } finally {
      restore();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Source-changes drawer                                                    */
/* -------------------------------------------------------------------------- */

describe('TranslationSourceChangesDrawer', () => {
  it('lists the commits ahead and jumps straight to the affected ledger row', async () => {
    const restore = stubWideViewport();
    try {
      installFetch(baseHandler);
      renderCenter();

      // The masthead health row advertises the two unabsorbed commits.
      const pill = await screen.findByTestId('translation-health-source-ahead');
      expect(pill.textContent).toContain(translate('translation.health.sourceAhead', { count: 2 }));
      fireEvent.click(pill);

      const changes = await screen.findByTestId('translation-source-changes-drawer');
      const commit = await within(changes).findByTestId('translation-source-change-fff9999');
      expect(commit.textContent).toContain('Rewrite the outdated topic');
      expect(
        within(commit).getByTestId(`translation-source-change-file-${OUTDATED_PATH}`),
      ).toBeTruthy();

      fireEvent.click(within(commit).getByTestId(`translation-source-change-file-${OUTDATED_PATH}`));

      // The jump closes the commit list, selects that row and opens its inspector.
      await waitFor(() =>
        expect(screen.queryByTestId('translation-source-changes-drawer')).toBeNull(),
      );
      await waitFor(() =>
        expect(screen.getByTestId('translation-inspector-path').textContent).toBe(OUTDATED_PATH),
      );
      expect(
        screen.getAllByTestId(/^translation-file-row-/).find((row) => row.hasAttribute('data-inspected'))
          ?.getAttribute('data-testid'),
      ).toBe('translation-file-row-f-out');
    } finally {
      restore();
    }
  });

  it('offers the scan action and reports the base commit watermark', async () => {
    installFetch((call) => {
      if (call.path === '/api/translation/links/link-1/scan') {
        return json({
          summary: {
            sourceCommit: 'fff9999',
            targetCommit: 'def5678',
            total: 5,
            created: 0,
            updated: 1,
            removed: 0,
            renames: 0,
            deleted: 0,
            counts: makeLink().counts,
          },
          files: makeFiles(),
        });
      }
      return baseHandler(call);
    });
    renderCenter();

    fireEvent.click(await screen.findByTestId('translation-health-source-ahead'));
    const changes = await screen.findByTestId('translation-source-changes-drawer');
    await waitFor(() =>
      expect(within(changes).getByTestId('translation-source-changes-subtitle').textContent).toContain(
        translate('translation.sourceChanges.subtitle', { count: 2 }),
      ),
    );
    expect(within(changes).getByTestId('translation-source-changes-scan').textContent).toContain(
      translate('translation.sourceChanges.scan'),
    );

    fireEvent.click(within(changes).getByTestId('translation-source-changes-close'));
    await waitFor(() =>
      expect(screen.queryByTestId('translation-source-changes-drawer')).toBeNull(),
    );
  });
});
