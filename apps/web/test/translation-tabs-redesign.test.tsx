// @vitest-environment jsdom
/**
 * Phase 20 Module 4 — the Translation Center queue, glossary and settings tabs.
 *
 * Each tab is rendered on its own against a stubbed `fetch` that mimics the Phase 16/20
 * `@dita/api` wire shapes, so a drift in either the REST contract or the three-pane wiring fails
 * here instead of silently degrading the workbench.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t as translate, useLocaleStore } from '../src/i18n/index.js';
import { useTranslationStore } from '../src/store/translation-store.js';
import type {
  GlossaryTermView,
  GlossaryView,
  TranslationItemView,
  TranslationJobView,
  TranslationLinkView,
} from '../src/services/translation-api.js';
import {
  computeQueueKpis,
  describeItemGates,
  itemHasAlerts,
  matchesItemFilter,
  matchesJobFilter,
  TranslationQueueTab,
} from '../src/translation/TranslationQueueTab';
import { GlossaryWorkspacePanel } from '../src/translation/GlossaryWorkspacePanel';
import {
  readSettingsDraft,
  settingsDraftsEqual,
  STYLE_PRESET_KEYS,
  TranslationSettingsTab,
  validateDoNotTranslateRule,
} from '../src/translation/TranslationSettingsTab';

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

function emptyStream(): Response {
  return new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function installFetch(handler: FetchHandler): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const queryIndex = raw.indexOf('?');
    const call: FetchCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: queryIndex === -1 ? raw : raw.slice(0, queryIndex),
      search: queryIndex === -1 ? '' : raw.slice(queryIndex),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    };
    calls.push(call);
    return handler(call);
  });
  return calls;
}

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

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
    createdBy: 'u-translator',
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
      name: 'Gateway Manual ZH',
      rootDir: '/tmp/gateway-zh',
      exists: true,
      sourceLang: 'zh-CN',
    },
    counts: {
      total: 4,
      synced: 3,
      outdated: 1,
      untranslated: 0,
      inQueue: 0,
      inReview: 0,
      draftReady: 0,
      metadataOnly: 0,
      sourceDeleted: 0,
      sourceRenamed: 0,
      progressPercent: 75,
    },
    ...overrides,
  };
}

const FAILED_LOG = [
  'DITA-OT failed: [DITAOT001] topic is missing a required title element',
  '  at topics/gateway-setup.dita:12:3',
  '  repair budget exhausted after 2 rounds',
].join('\n');

function makeItem(overrides: Partial<TranslationItemView> = {}): TranslationItemView {
  return {
    id: 'item-1',
    jobId: 'job-1',
    linkId: 'link-1',
    sourcePath: 'topics/gateway-setup.dita',
    targetPath: 'topics/gateway-setup.dita',
    status: 'ready_for_review',
    modeUsed: 'incremental',
    sourceCommit: 'c0ffee',
    prevSourceCommit: 'deadbe',
    reviewerId: null,
    reusedSegments: 30,
    translatedSegments: 10,
    retryCount: 0,
    error: null,
    qaErrorCount: 0,
    qaWarningCount: 0,
    updatedAt: '2026-01-04T00:00:30.000Z',
    ...overrides,
  };
}

const ITEM_CLEAN = makeItem({ id: 'item-a', aiReviewVerdict: 'pass', ditaOtStatus: 'passed' });

const ITEM_BROKEN = makeItem({
  id: 'item-b',
  sourcePath: 'topics/gateway-alerts.dita',
  status: 'failed',
  reusedSegments: 10,
  translatedSegments: 10,
  qaErrorCount: 2,
  qaWarningCount: 1,
  aiReviewVerdict: 'revise',
  aiReviewErrorCount: 1,
  aiReviewWarningCount: 1,
  ditaOtStatus: 'failed',
  ditaOtErrorCount: 1,
  error: FAILED_LOG,
});

function makeJob(overrides: Partial<TranslationJobView> = {}): TranslationJobView {
  return {
    id: 'job-1',
    linkId: 'link-1',
    userId: 'u-translator',
    mode: 'incremental',
    status: 'running',
    sourceCommit: 'c0ffee',
    totalItems: 4,
    completedItems: 3,
    failedItems: 0,
    cancelRequested: false,
    createdAt: '2026-01-04T00:00:00.000Z',
    startedAt: '2026-01-04T00:00:05.000Z',
    finishedAt: null,
    ...overrides,
  };
}

const JOB_ACTIVE = makeJob();
const JOB_ERRORS = makeJob({
  id: 'job-2',
  mode: 'full',
  status: 'completed_with_errors',
  createdAt: '2026-01-03T00:00:00.000Z',
  startedAt: '2026-01-03T00:00:00.000Z',
  finishedAt: '2026-01-03T00:02:00.000Z',
  totalItems: 2,
  completedItems: 1,
  failedItems: 1,
});
const JOB_CLEAN = makeJob({
  id: 'job-3',
  mode: 'incremental',
  status: 'completed',
  createdAt: '2026-01-02T00:00:00.000Z',
  startedAt: '2026-01-02T00:00:00.000Z',
  finishedAt: '2026-01-02T00:00:40.000Z',
  totalItems: 1,
  completedItems: 1,
  failedItems: 0,
});

function queueHandler(): FetchHandler {
  return (call) => {
    if (call.path === '/api/translation/jobs') {
      return json({ jobs: [JOB_ACTIVE, JOB_ERRORS, JOB_CLEAN] });
    }
    if (call.path === '/api/translation/jobs/job-1') {
      return json({ job: JOB_ACTIVE, items: [ITEM_CLEAN, ITEM_BROKEN] });
    }
    if (call.path.endsWith('/stream')) return emptyStream();
    if (call.path === '/api/identity') return json({ currentUser: null, users: [] });
    return json({});
  };
}

const MANUAL_GLOSSARY: GlossaryView = {
  id: 'glossary-manual',
  scope: 'manual',
  manualId: 'manual-src',
  name: 'Gateway Terminology',
  description: null,
  sourceLang: 'en-US',
  enabled: true,
  createdBy: 'u-translator',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  termCount: 3,
};

const GLOBAL_GLOSSARY: GlossaryView = {
  id: 'glossary-global',
  scope: 'global',
  manualId: null,
  name: 'Product Terminology',
  description: null,
  sourceLang: 'en-US',
  enabled: false,
  createdBy: 'u-translator',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  termCount: 12,
};

function makeTerm(overrides: Partial<GlossaryTermView> & { id: string }): GlossaryTermView {
  return {
    glossaryId: 'glossary-manual',
    sourceTerm: overrides.id,
    synonyms: [],
    caseSensitive: false,
    doNotTranslate: false,
    partOfSpeech: null,
    contextNote: null,
    status: 'approved',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    translations: [],
    ...overrides,
  };
}

const TERM_GATEWAY = makeTerm({
  id: 'term-gateway',
  sourceTerm: 'gateway',
  synonyms: ['edge node'],
  caseSensitive: true,
  contextNote: 'Never translate the DITA element name.',
  translations: [
    {
      id: 'tr-1',
      termId: 'term-gateway',
      targetLang: 'zh-CN',
      targetTerm: 'Gateway-ZH',
      forbiddenTargets: ['Portal'],
      notes: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'tr-2',
      termId: 'term-gateway',
      targetLang: 'ar',
      targetTerm: 'Gateway-AR',
      forbiddenTargets: [],
      notes: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
});

const TERM_SERVICE = makeTerm({
  id: 'term-service',
  sourceTerm: 'service',
  doNotTranslate: true,
  translations: [
    {
      id: 'tr-3',
      termId: 'term-service',
      targetLang: 'zh-CN',
      targetTerm: 'Service-ZH',
      forbiddenTargets: [],
      notes: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
});

/** Arabic-only term: the "missing target translation" filter must surface it for zh-CN. */
const TERM_ALERT = makeTerm({
  id: 'term-alert',
  sourceTerm: 'alert',
  translations: [
    {
      id: 'tr-4',
      termId: 'term-alert',
      targetLang: 'ar',
      targetTerm: 'Alert-AR',
      forbiddenTargets: [],
      notes: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
});

function glossaryHandler(): FetchHandler {
  return (call) => {
    if (call.path === '/api/glossaries') {
      return json({ glossaries: [MANUAL_GLOSSARY, GLOBAL_GLOSSARY] });
    }
    if (call.path === '/api/glossaries/glossary-manual/terms') {
      return json({ terms: [TERM_GATEWAY, TERM_SERVICE, TERM_ALERT] });
    }
    if (call.path === '/api/glossaries/glossary-global/terms') {
      return json({ terms: [] });
    }
    return json({});
  };
}

beforeEach(() => {
  useLocaleStore.setState({ locale: 'en' });
  useTranslationStore.getState().reset();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  useTranslationStore.getState().reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* -------------------------------------------------------------------------- */
/* 1. Queue tab                                                                */
/* -------------------------------------------------------------------------- */

describe('Phase 20 TranslationQueueTab', () => {
  it('composes the KPI strip from item segment and gate data', async () => {
    installFetch(queueHandler());
    render(
      <TranslationQueueTab link={makeLink()} identity={null} onOpenReview={() => undefined} />,
    );

    const kpi = await screen.findByTestId('translation-queue-kpi');
    expect(within(kpi).getByTestId('translation-queue-kpi-progress').textContent).toContain('3/4');
    // 40 reused out of 60 segments → 67%.
    expect(within(kpi).getByTestId('translation-queue-kpi-reuse').textContent).toContain('67%');
    // One of the two items passes QA + AI review → 50%.
    expect(within(kpi).getByTestId('translation-queue-kpi-qa-ai').textContent).toContain('50%');
    expect(within(kpi).getByTestId('translation-queue-kpi-ditaot').textContent).toContain(
      translate('translation.queue.detail.gate.failed'),
    );
  });

  it('filters the job history by status', async () => {
    installFetch(queueHandler());
    render(
      <TranslationQueueTab link={makeLink()} identity={null} onOpenReview={() => undefined} />,
    );

    await screen.findByTestId('translation-job-job-1');
    expect(screen.getByTestId('translation-job-job-3')).toBeTruthy();

    fireEvent.click(screen.getByTestId('translation-queue-job-filter-errors'));
    await waitFor(() => expect(screen.queryByTestId('translation-job-job-3')).toBeNull());
    expect(screen.getByTestId('translation-job-job-2')).toBeTruthy();
    expect(screen.queryByTestId('translation-job-job-1')).toBeNull();

    fireEvent.click(screen.getByTestId('translation-queue-job-filter-running'));
    await waitFor(() => expect(screen.getByTestId('translation-job-job-1')).toBeTruthy());
    expect(screen.queryByTestId('translation-job-job-2')).toBeNull();
  });

  it('paints the selected item logs and the three quality gates in the detail pane', async () => {
    installFetch(queueHandler());
    const onOpenReview = vi.fn();
    render(<TranslationQueueTab link={makeLink()} identity={null} onOpenReview={onOpenReview} />);

    const row = await screen.findByTestId('translation-queue-item-item-b');
    fireEvent.click(row);

    const detail = await screen.findByTestId('translation-queue-detail');
    await waitFor(() =>
      expect(within(detail).getByTestId('translation-item-message-item-b').textContent).toContain(
        'DITAOT001',
      ),
    );
    expect(
      within(detail).getByTestId('translation-item-message-item-b').getAttribute('data-variant'),
    ).toBe('error');
    expect(within(detail).getByTestId('translation-item-gate-qa-item-b').dataset.state).toBe(
      'failed',
    );
    expect(within(detail).getByTestId('translation-item-gate-ai-item-b').dataset.state).toBe(
      'failed',
    );
    expect(within(detail).getByTestId('translation-item-gate-ditaOt-item-b').dataset.state).toBe(
      'failed',
    );

    fireEvent.click(within(detail).getByTestId('translation-queue-open-review'));
    expect(onOpenReview).toHaveBeenCalledWith('item-b');
  });

  it('narrows the item table with the filter pills', async () => {
    installFetch(queueHandler());
    render(
      <TranslationQueueTab link={makeLink()} identity={null} onOpenReview={() => undefined} />,
    );

    await screen.findByTestId('translation-queue-item-item-a');
    expect(screen.getByTestId('translation-queue-item-item-b')).toBeTruthy();

    fireEvent.click(screen.getByTestId('translation-queue-item-filter-failed'));
    await waitFor(() => expect(screen.queryByTestId('translation-queue-item-item-a')).toBeNull());
    expect(screen.getByTestId('translation-queue-item-item-b')).toBeTruthy();

    fireEvent.click(screen.getByTestId('translation-queue-item-filter-all'));
    await waitFor(() => expect(screen.getByTestId('translation-queue-item-item-a')).toBeTruthy());
  });

  it('derives the KPI model without rendering', () => {
    const kpis = computeQueueKpis(JOB_ACTIVE, [ITEM_CLEAN, ITEM_BROKEN]);
    expect(kpis.done).toBe(3);
    expect(kpis.total).toBe(4);
    expect(kpis.reuseRate).toBeCloseTo(40 / 60, 5);
    expect(kpis.qaAiPassRate).toBe(0.5);
    expect(kpis.ditaOt).toBe('failed');

    expect(describeItemGates(ITEM_BROKEN)).toEqual({ qa: 'failed', ai: 'failed', ditaOt: 'failed' });
    expect(describeItemGates(ITEM_CLEAN)).toEqual({ qa: 'passed', ai: 'passed', ditaOt: 'passed' });
    expect(itemHasAlerts(ITEM_CLEAN)).toBe(false);
    expect(matchesItemFilter(ITEM_BROKEN, 'alerts')).toBe(true);
    expect(matchesJobFilter(JOB_ERRORS, 'errors')).toBe(true);
    expect(matchesJobFilter(JOB_CLEAN, 'errors')).toBe(false);
    expect(matchesJobFilter(JOB_ACTIVE, 'running')).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Glossary workbench                                                       */
/* -------------------------------------------------------------------------- */

describe('Phase 20 GlossaryWorkspacePanel', () => {
  it('groups manual and global glossaries and keeps manualId in the request', async () => {
    const calls = installFetch(glossaryHandler());
    render(
      <GlossaryWorkspacePanel
        scope="manual"
        manualId="manual-src"
        defaultSourceLang="en-US"
        defaultTargetLang="zh-CN"
      />,
    );

    await screen.findByTestId('glossary-group-manual');
    expect(screen.getByTestId('glossary-group-manual').textContent).toContain(
      translate('translation.glossary.group.manual'),
    );
    expect(screen.getByTestId('glossary-group-global').textContent).toContain(
      translate('translation.glossary.group.global'),
    );
    expect(screen.getByTestId('glossary-group-count-manual').textContent).toBe('1');
    expect(screen.getByTestId('glossary-group-count-global').textContent).toBe('1');
    expect(screen.getByTestId('glossary-item-glossary-global')).toBeTruthy();
    expect(
      calls.some((call) => call.path === '/api/glossaries' && call.search.includes('manualId=manual-src')),
    ).toBe(true);
  });

  it('folds the inactive target languages into a +N pill', async () => {
    installFetch(glossaryHandler());
    render(
      <GlossaryWorkspacePanel scope="manual" manualId="manual-src" defaultTargetLang="zh-CN" />,
    );

    const gateway = await screen.findByTestId('glossary-term-term-gateway');
    expect(gateway.textContent).toContain('Gateway-ZH');
    expect(gateway.textContent).not.toContain('Gateway-AR');

    const more = within(gateway).getByTestId('glossary-term-more-langs-term-gateway');
    expect(more.textContent).toBe('+1');

    fireEvent.click(more);
    await waitFor(() =>
      expect(screen.getByTestId('glossary-term-term-gateway').textContent).toContain('Gateway-AR'),
    );
  });

  it('shows only terms missing the active target language', async () => {
    installFetch(glossaryHandler());
    render(
      <GlossaryWorkspacePanel scope="manual" manualId="manual-src" defaultTargetLang="zh-CN" />,
    );

    await screen.findByTestId('glossary-term-term-gateway');
    expect(screen.getByTestId('glossary-target-lang')).toHaveProperty('value', 'zh-CN');

    const missing = screen.getByTestId('glossary-missing-target');
    fireEvent.click(missing);
    expect(missing.getAttribute('aria-pressed')).toBe('true');

    await waitFor(() => expect(screen.queryByTestId('glossary-term-term-gateway')).toBeNull());
    expect(screen.getByTestId('glossary-term-term-alert')).toBeTruthy();
    expect(screen.queryByTestId('glossary-term-term-service')).toBeNull();
  });

  it('populates the term detail pane and opens the existing edit flow', async () => {
    installFetch(glossaryHandler());
    render(
      <GlossaryWorkspacePanel scope="manual" manualId="manual-src" defaultTargetLang="zh-CN" />,
    );

    fireEvent.click(await screen.findByTestId('glossary-term-term-gateway'));
    const detail = await screen.findByTestId('glossary-term-detail');
    await waitFor(() => expect(detail.textContent).toContain(TERM_GATEWAY.contextNote));
    expect(within(detail).getByTestId('glossary-term-translation-ar').textContent).toContain(
      'Gateway-AR',
    );
    expect(detail.textContent).toContain('Portal');
    expect(detail.textContent).toContain(translate('translation.glossary.term.caseSensitiveBadge'));
    expect(detail.textContent).toContain(translate('translation.glossary.detail.translations'));
    expect(detail.textContent).toContain(translate('translation.glossary.detail.forbidden'));

    // A do-not-translate term surfaces its rule badge in the same pane.
    fireEvent.click(screen.getByTestId('glossary-term-term-service'));
    await waitFor(() =>
      expect(screen.getByTestId('glossary-term-detail').textContent).toContain(
        translate('translation.glossary.term.dntBadge'),
      ),
    );

    fireEvent.click(screen.getByTestId('glossary-term-term-gateway'));
    fireEvent.click(await screen.findByTestId('glossary-term-edit'));
    await screen.findByTestId('term-form-submit');
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Settings tab                                                             */
/* -------------------------------------------------------------------------- */

const SETTINGS_LINK = makeLink({
  options: {
    segmentReuse: true,
    qaStrict: false,
    aiReviewEnabled: true,
    ditaOtStrictEnabled: true,
    targetLocaleStyle: '',
    doNotTranslatePaths: ['images/*'],
    maxQaRepairRounds: 2,
  },
});

function settingsHandler(): FetchHandler {
  return (call) => {
    if (call.path === '/api/translation/links/link-1' && call.method === 'PATCH') {
      const patch = call.body as { options?: Record<string, unknown> };
      return json({ link: { ...SETTINGS_LINK, options: patch.options ?? {} } });
    }
    return json({});
  };
}

function renderSettings() {
  return render(
    <TranslationSettingsTab
      link={SETTINGS_LINK}
      manualId="manual-src"
      descendantLangs={['ja-JP', 'ar']}
    />,
  );
}

describe('Phase 20 TranslationSettingsTab', () => {
  it('renders the lineage overview, sync rate and the downstream danger warning', async () => {
    installFetch(settingsHandler());
    renderSettings();

    await screen.findByTestId('translation-settings-lineage');
    expect(screen.getByTestId('translation-settings-sync-rate').textContent).toBe(
      translate('translation.settings.lineageCard.syncRateValue', { synced: 3, total: 4 }),
    );
    expect(screen.getByTestId('translation-settings-downstream').textContent).toContain('ja-JP');
    expect(screen.getByTestId('translation-settings-danger-impact').textContent).toBe(
      translate('translation.settings.danger.impact', { count: 2 }),
    );

    fireEvent.click(screen.getByTestId('translation-unlink-start'));
    expect(await screen.findByTestId('translation-unlink-downstream-warning')).toBeTruthy();
    expect(screen.getByTestId('translation-unlink-confirm')).toBeTruthy();
  });

  it('applies a style preset and marks the tab dirty until discarded', async () => {
    installFetch(settingsHandler());
    renderSettings();

    const bar = await screen.findByTestId('translation-settings-save-bar');
    expect(bar.dataset.dirty).toBe('false');

    fireEvent.click(screen.getByTestId('translation-settings-preset-technical'));
    const style = screen.getByLabelText(
      translate('translation.settings.targetLocaleStyle'),
    ) as HTMLTextAreaElement;
    expect(style.value).toBe(translate(STYLE_PRESET_KEYS[0]));
    await waitFor(() =>
      expect(screen.getByTestId('translation-settings-save-bar').dataset.dirty).toBe('true'),
    );
    expect(screen.getByTestId('translation-settings-unsaved')).toBeTruthy();

    fireEvent.click(screen.getByTestId('translation-settings-discard'));
    await waitFor(() =>
      expect(screen.getByTestId('translation-settings-save-bar').dataset.dirty).toBe('false'),
    );
    expect(
      (screen.getByLabelText(translate('translation.settings.targetLocaleStyle')) as HTMLTextAreaElement)
        .value,
    ).toBe('');
  });

  it('adds, validates and removes do-not-translate rules', async () => {
    installFetch(settingsHandler());
    renderSettings();

    const input = await screen.findByLabelText(translate('translation.settings.dnt.title'));

    fireEvent.change(input, { target: { value: ' leading-space' } });
    fireEvent.click(screen.getByTestId('translation-settings-dnt-add'));
    expect(screen.getByTestId('translation-settings-dnt-invalid')).toBeTruthy();
    expect(screen.queryByTestId('translation-settings-dnt-remove-leading-space')).toBeNull();

    fireEvent.change(input, { target: { value: 'legal/*' } });
    fireEvent.click(screen.getByTestId('translation-settings-dnt-add'));
    await waitFor(() =>
      expect(screen.getByTestId('translation-settings-dnt-remove-legal/*')).toBeTruthy(),
    );
    expect(screen.queryByTestId('translation-settings-dnt-invalid')).toBeNull();

    fireEvent.click(screen.getByTestId('translation-settings-dnt-remove-images/*'));
    await waitFor(() =>
      expect(screen.queryByTestId('translation-settings-dnt-remove-images/*')).toBeNull(),
    );
    fireEvent.click(screen.getByTestId('translation-settings-dnt-remove-legal/*'));
    await waitFor(() => expect(screen.getByTestId('translation-settings-dnt-empty')).toBeTruthy());
  });

  it('persists the repair-round selector and the rule list on save', async () => {
    const calls = installFetch(settingsHandler());
    renderSettings();

    await screen.findByTestId('translation-settings-repair-rounds');
    fireEvent.click(screen.getByTestId('translation-settings-repair-rounds-3'));
    expect(screen.getByTestId('translation-settings-repair-rounds-3').getAttribute('aria-pressed')).toBe(
      'true',
    );

    const input = screen.getByLabelText(translate('translation.settings.dnt.title'));
    fireEvent.change(input, { target: { value: 'legal/*' } });
    fireEvent.click(screen.getByTestId('translation-settings-dnt-add'));
    fireEvent.click(screen.getByTestId('translation-settings-preset-formal'));

    fireEvent.click(screen.getByTestId('translation-settings-save'));
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'PATCH' && call.path === '/api/translation/links/link-1')).toBe(
        true,
      ),
    );
    const patch = calls.find((call) => call.method === 'PATCH') as FetchCall;
    expect(patch.body).toMatchObject({
      options: {
        maxQaRepairRounds: 3,
        doNotTranslatePaths: ['images/*', 'legal/*'],
        targetLocaleStyle: translate('translation.settings.stylePreset.formal'),
        aiReviewEnabled: true,
        ditaOtStrictEnabled: true,
      },
    });
    await waitFor(() =>
      expect(screen.getByTestId('translation-settings-save-bar').dataset.dirty).toBe('false'),
    );
  });

  it('keeps the settings helpers pure and backend-compatible', () => {
    const draft = readSettingsDraft({ maxQaRepairRounds: 9, doNotTranslatePaths: ['a/*', 3, ''] });
    expect(draft.maxQaRepairRounds).toBe(3);
    expect(draft.doNotTranslatePaths).toEqual(['a/*']);
    expect(readSettingsDraft({}).maxQaRepairRounds).toBe(2);
    expect(settingsDraftsEqual(draft, { ...draft })).toBe(true);
    expect(validateDoNotTranslateRule('images/*')).toBe(true);
    expect(validateDoNotTranslateRule(' nope')).toBe(false);
    expect(validateDoNotTranslateRule('   ')).toBe(false);
    expect(STYLE_PRESET_KEYS).toHaveLength(4);
  });

  /* -------------------------------------------------- Phase 21 auto gate */

  it('defaults the auto-translate switch on and persists it once unchecked', async () => {
    const calls = installFetch(settingsHandler());
    renderSettings();

    const row = await screen.findByTestId('translation-settings-auto-translate');
    const toggle = within(row).getByRole('checkbox') as HTMLInputElement;
    // Absent from `options` means on: a pair translates as soon as work appears.
    expect(toggle.checked).toBe(true);
    expect(screen.getByTestId('translation-settings-save-bar').dataset.dirty).toBe('false');

    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    await waitFor(() =>
      expect(screen.getByTestId('translation-settings-save-bar').dataset.dirty).toBe('true'),
    );

    fireEvent.click(screen.getByTestId('translation-settings-save'));
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'PATCH')).toBe(true),
    );
    const patch = calls.find((call) => call.method === 'PATCH') as FetchCall;
    expect(patch.path).toBe('/api/translation/links/link-1');
    expect(patch.body).toMatchObject({ options: { autoTranslateEnabled: false } });
  });

  it('reads an explicitly disabled auto gate as off', () => {
    expect(readSettingsDraft({}).autoTranslateEnabled).toBe(true);
    expect(readSettingsDraft({ autoTranslateEnabled: false }).autoTranslateEnabled).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Phase 21 auto-translated jobs                                            */
/* -------------------------------------------------------------------------- */

describe('Phase 21 auto-triggered job badge', () => {
  const JOB_AUTO = makeJob({
    id: 'job-auto',
    status: 'queued',
    trigger: 'auto',
    triggerSource: 'center_open',
    createdAt: '2026-01-05T00:00:00.000Z',
  });
  const JOB_MANUAL = makeJob({
    id: 'job-manual',
    status: 'completed',
    createdAt: '2026-01-02T00:00:00.000Z',
  });

  function autoBadgeHandler(): FetchHandler {
    return (call) => {
      if (call.path === '/api/translation/jobs') {
        return json({ jobs: [JOB_AUTO, JOB_MANUAL] });
      }
      if (call.path === '/api/translation/jobs/job-auto') {
        return json({ job: JOB_AUTO, items: [] });
      }
      if (call.path === '/api/translation/jobs/job-manual') {
        return json({ job: JOB_MANUAL, items: [] });
      }
      if (call.path.endsWith('/stream')) return emptyStream();
      if (call.path === '/api/identity') return json({ currentUser: null, users: [] });
      return json({});
    };
  }

  it('marks auto-triggered jobs and leaves manual jobs unmarked', async () => {
    installFetch(autoBadgeHandler());
    render(<TranslationQueueTab link={makeLink()} identity={null} onOpenReview={() => undefined} />);

    const autoCard = await screen.findByTestId('translation-job-job-auto');
    const badge = within(autoCard).getByTestId('translation-job-auto-badge');
    expect(badge.textContent).toBe(translate('translation.queue.autoBadge'));

    const manualCard = screen.getByTestId('translation-job-job-manual');
    expect(within(manualCard).queryByTestId('translation-job-auto-badge')).toBeNull();
  });

  it('shows the badge in the selected job header too', async () => {
    installFetch(autoBadgeHandler());
    render(<TranslationQueueTab link={makeLink()} identity={null} onOpenReview={() => undefined} />);

    fireEvent.click(await screen.findByTestId('translation-job-job-auto'));

    await waitFor(() => {
      const badges = screen.getAllByTestId('translation-job-auto-badge');
      // One in the list card, one in the opened job workspace.
      expect(badges.length).toBeGreaterThanOrEqual(2);
    });
  });
});
