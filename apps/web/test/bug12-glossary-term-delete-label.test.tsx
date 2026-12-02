// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlossaryWorkspacePanel } from '../src/translation/GlossaryWorkspacePanel.js';
import { useLocaleStore } from '../src/i18n/index.js';
import { useTranslationStore } from '../src/store/translation-store.js';
import type { GlossaryTermView, GlossaryView } from '../src/services/translation-api.js';

/**
 * BUG-12: the per-term delete button reused the glossary-level `Delete glossary` aria-label
 * (`translation.glossary.delete`), so screen-reader users could not tell the two destructive
 * actions apart. It now uses `translation.glossary.deleteTerm`.
 */

const GLOSSARY: GlossaryView = {
  id: 'g1',
  scope: 'manual',
  manualId: 'manual-src',
  name: 'Manual glossary',
  description: '',
  sourceLang: 'en-US',
  enabled: true,
  createdBy: 'u1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  termCount: 1,
};

const TERM: GlossaryTermView = {
  id: 't1',
  glossaryId: 'g1',
  sourceTerm: 'Gateway',
  synonyms: [],
  caseSensitive: false,
  doNotTranslate: false,
  partOfSpeech: null,
  contextNote: null,
  status: 'approved',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  translations: [],
};

function seedStore() {
  useTranslationStore.setState({
    glossaries: [GLOSSARY],
    glossariesLoading: false,
    glossariesError: null,
    activeGlossaryId: GLOSSARY.id,
    terms: [TERM],
    termsLoading: false,
    termsError: null,
    actionError: null,
    actionMessage: null,
    loadGlossaries: vi.fn(async () => {}),
    loadTerms: vi.fn(async () => {}),
    removeTerm: vi.fn(async () => {}),
  });
}

describe('BUG-12 glossary term delete button label', () => {
  beforeEach(seedStore);
  afterEach(() => {
    cleanup();
    useTranslationStore.setState({ glossaries: [], activeGlossaryId: null, terms: [] });
  });

  it('labels the term delete button "Delete term" in English', () => {
    useLocaleStore.setState({ locale: 'en' });
    render(<GlossaryWorkspacePanel scope="manual" manualId="manual-src" />);

    const button = screen.getByTestId('glossary-term-delete');
    expect(button.getAttribute('aria-label')).toBe('Delete term');
    expect(button.getAttribute('aria-label')).not.toBe('Delete glossary');
  });

  it('labels the term delete button 删除术语 in Chinese', () => {
    useLocaleStore.setState({ locale: 'zh-CN' });
    render(<GlossaryWorkspacePanel scope="manual" manualId="manual-src" />);

    const button = screen.getByTestId('glossary-term-delete');
    expect(button.getAttribute('aria-label')).toBe('删除术语');
    expect(button.getAttribute('aria-label')).not.toBe('删除术语库');
  });
});
