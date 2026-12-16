// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IngestJobView, IngestParserPublicConfig, IngestStreamHandlers } from '../src/services/ingest-api.js';

/**
 * Regression: a failed ingest job used to leave the wizard stuck on the parsing/progress spinner.
 * The API sends `error` (which terminates the stream) followed by `status: failed`; the dialog
 * must transition to the result step from `onError` alone.
 */

function makeJob(overrides: Partial<IngestJobView> = {}): IngestJobView {
  return {
    id: 'job-fail',
    targetMode: 'new_manual',
    projectId: null,
    branch: null,
    userId: 'u-admin',
    sourceFilename: 'guide.md',
    sourceExt: '.md',
    sourceSize: 120,
    requestedEngine: 'auto',
    engineUsed: null,
    status: 'parsing',
    autoApprove: false,
    options: { engine: 'auto' },
    assets: [],
    plan: null,
    progress: null,
    validation: null,
    result: null,
    createdManualId: null,
    error: null,
    cancelRequested: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

const CONFIG: IngestParserPublicConfig = {
  defaultEngine: 'auto',
  preferMarkitdownForOffice: false,
  doclingMode: 'off',
  doclingServeUrl: null,
  hasDoclingApiKey: false,
  maskedDoclingApiKey: null,
  doclingCliCommand: 'docling',
  doclingDoOcr: false,
  doclingTableMode: 'fast',
  markitdownEnabled: false,
  markitdownCliCommand: 'markitdown',
  markitdownKeepDataUris: false,
  timeoutMs: 60000,
  maxFileMb: 50,
  supportedExtensions: ['.md'],
  canEdit: false,
};

const mocks = vi.hoisted(() => ({
  createIngestJob: vi.fn(),
  fetchIngestJob: vi.fn(),
  subscribeIngestStream: vi.fn(),
}));

vi.mock('../src/services/ingest-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/ingest-api.js')>();
  return {
    ...actual,
    createIngestJob: mocks.createIngestJob,
    fetchIngestJob: mocks.fetchIngestJob,
    subscribeIngestStream: mocks.subscribeIngestStream,
    fetchIngestConfig: vi.fn(async () => CONFIG),
    testIngestConfig: vi.fn(),
  };
});

const AI_CONFIG = { configured: true, canEdit: false };
const loadAiConfig = async () => {};

vi.mock('../src/ai/ai-store.js', () => ({
  useAiStore: (selector: (state: { config: typeof AI_CONFIG; loadConfig: typeof loadAiConfig }) => unknown) =>
    selector({ config: AI_CONFIG, loadConfig: loadAiConfig }),
}));

import { DocumentIngestDialog } from '../src/ingest/DocumentIngestDialog.js';

describe('DocumentIngestDialog failed ingest job', () => {
  beforeEach(() => {
    mocks.createIngestJob.mockResolvedValue(makeJob());
    mocks.subscribeIngestStream.mockImplementation(async (_id: string, handlers: IngestStreamHandlers) => {
      handlers.onError?.('AI model is not configured');
    });
    mocks.fetchIngestJob.mockResolvedValue(
      makeJob({ status: 'failed', error: 'AI model is not configured', finishedAt: '2026-01-01T00:00:02.000Z' }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('moves to the failure result step when the stream emits `error`', async () => {
    render(<DocumentIngestDialog open origin="hub" onClose={() => undefined} />);

    const input = screen.getByTestId('ingest-file-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['# Guide'], 'guide.md', { type: 'text/markdown' })] } });
    fireEvent.click(screen.getByTestId('ingest-upload-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('ingest-result')).toBeTruthy();
    });
    const result = screen.getByTestId('ingest-result');
    expect(result.getAttribute('data-status')).toBe('failed');
    expect(result.textContent).toContain('AI model is not configured');
    // The result step's restart action is reachable instead of an endless spinner.
    expect(screen.getByText('再导入一份')).toBeTruthy();
  });
});
