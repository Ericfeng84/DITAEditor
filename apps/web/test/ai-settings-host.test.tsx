// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiSettingsHost } from '../src/ai/AiSettingsHost';
import { resetAiStore, useAiStore } from '../src/ai/ai-store';
import type { AiPublicConfig } from '../src/ai/ai-types';
import { t } from '../src/i18n/index.js';

// The parsers tab probes the ingest config on mount; keep that request pending so the tab
// assertion stays about tab selection, not about a state update after the test ends.
vi.mock('../src/services/ingest-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/ingest-api')>();
  return { ...actual, fetchIngestConfig: vi.fn(() => new Promise<never>(() => {})) };
});

/**
 * The settings dialog is mounted once (main.tsx) and driven entirely by the AI store, so every
 * surface only needs `openSettings(tab)`. Seeding the config keeps the dialog's fallback
 * `loadConfig()` effect from requesting the API in these assertions.
 */
const CONFIG: AiPublicConfig = {
  configured: false,
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  hasApiKey: false,
  apiKeySource: 'none',
  maskedApiKey: null,
  temperature: 0.2,
  maxRetries: 2,
  timeoutMs: 60000,
  maxContextChars: 20000,
  canEdit: false,
};

beforeEach(() => {
  resetAiStore();
  useAiStore.setState({ config: CONFIG });
});

afterEach(() => {
  cleanup();
  resetAiStore();
});

describe('AiSettingsHost', () => {
  it('renders one dialog while the store says it is open', () => {
    const { rerender } = render(<AiSettingsHost />);
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => useAiStore.getState().openSettings());
    rerender(<AiSettingsHost />);
    expect(screen.getByRole('dialog')).toBeTruthy();

    act(() => useAiStore.getState().closeSettings());
    rerender(<AiSettingsHost />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('honours the requested tab', () => {
    render(<AiSettingsHost />);
    act(() => useAiStore.getState().openSettings('parsers'));

    const parsers = screen.getByRole('tab', { name: t('ingest.parser.tabParsers') });
    expect(parsers.getAttribute('aria-selected')).toBe('true');
    const llm = screen.getByRole('tab', { name: t('ingest.parser.tabLlm') });
    expect(llm.getAttribute('aria-selected')).toBe('false');
  });
});
