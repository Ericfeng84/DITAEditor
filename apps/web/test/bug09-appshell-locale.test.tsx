// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../src/AppShell.js';
import { useLocaleStore } from '../src/i18n/index.js';
import { useGitStore } from '../src/store/git-store.js';
import { useWorkbenchStore } from '../src/store/workbench-store.js';

/**
 * BUG-09: `applyDocumentLocale()` was only called from the editor route, so a cold boot at `/`
 * (the Hub) left `<html lang="zh-CN">` and no `data-locale` until the user navigated or toggled
 * the language. `AppShell` now applies it for every route on mount and on every locale change.
 */

describe('BUG-09 AppShell applies the document locale on every route', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    useLocaleStore.setState({ locale: 'en' });
    // The hub is rendered here; keep it fully offline so no real request is attempted.
    useWorkbenchStore.setState({ offline: true, manuals: [], loading: false, error: null });
    useGitStore.setState({ identity: null, currentUser: null, initialize: vi.fn(async () => {}) });
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    document.documentElement.removeAttribute('data-locale');
    document.documentElement.lang = 'zh-CN';
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useWorkbenchStore.setState({ offline: false, manuals: [], loading: false, error: null });
  });

  it('immediately sets lang="en" and data-locale="en" when the persisted locale is en', async () => {
    render(<AppShell />);

    await waitFor(() => {
      expect(document.documentElement.lang).toBe('en');
      expect(document.documentElement.getAttribute('data-locale')).toBe('en');
    });
  });

  it('follows a later locale switch without a remount', async () => {
    render(<AppShell />);
    await waitFor(() => expect(document.documentElement.getAttribute('data-locale')).toBe('en'));

    useLocaleStore.setState({ locale: 'zh-CN' });

    await waitFor(() => {
      expect(document.documentElement.lang).toBe('zh-CN');
      expect(document.documentElement.getAttribute('data-locale')).toBe('zh-CN');
    });
  });
});
