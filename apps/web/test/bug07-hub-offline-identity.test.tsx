// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchHubPage } from '../src/workbench/WorkbenchHubPage.js';
import { useGitStore } from '../src/store/git-store.js';
import { useWorkbenchStore } from '../src/store/workbench-store.js';

/**
 * BUG-07: an offline / static-demo hub has no backend. `WorkbenchHubPage` used to call
 * `initializeIdentity()` unconditionally on mount, producing `GET /api/identity → 404` in the
 * browser console (and a stale error banner). The editor route already guarded this in
 * `App.tsx` with `VITE_STATIC_DEMO === 'true'`; the hub now guards it too.
 */

describe('BUG-07 offline hub never asks for identity', () => {
  let initializeIdentity: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    initializeIdentity = vi.fn(async () => {});
    // Replacing the store action is the cleanest spy: `useGitStore` reads it through a selector.
    useGitStore.setState({ initialize: initializeIdentity, identity: null, currentUser: null });
    useWorkbenchStore.setState({ offline: true, manuals: [], loading: false, error: null });
    fetchMock = vi.fn(() => Promise.reject(new Error('offline')));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useWorkbenchStore.setState({ offline: false, manuals: [], loading: false, error: null });
  });

  it('does not call initializeIdentity() nor fetch /api/identity while offline', async () => {
    render(<WorkbenchHubPage />);

    await waitFor(() => expect(useWorkbenchStore.getState().loading).toBe(false));
    // Let the mount effects (refresh / refreshAssignments / translation links) settle.
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes('/api/identity')),
      ).toBe(false),
    );

    expect(initializeIdentity).not.toHaveBeenCalled();
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url.includes('/api/identity'))).toEqual([]);
  });
});
