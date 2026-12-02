// @vitest-environment jsdom
/**
 * Phase 18 — manual lifecycle UI: multi-language export and admin-only physical purge.
 *
 * These tests drive the real `WorkbenchHubPage` building blocks (`ManualCard`,
 * `PurgeManualDialog`) and the real `useWorkbenchStore` against a stubbed `fetch`, so a drift in
 * either the REST contract or the store wiring fails here. No timers, no network.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t as translate, useLocaleStore } from '../src/i18n/index.js';
import type { Manual, ManualPurgePreview } from '../src/services/manuals-api.js';
import { useWorkbenchStore } from '../src/store/workbench-store.js';
import { ManualCard } from '../src/workbench/ManualCard';
import { ManualListSection } from '../src/workbench/ManualListSection';
import { PurgeManualDialog } from '../src/workbench/PurgeManualDialog';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

function makeManual(overrides: Partial<Manual> = {}): Manual {
  return {
    id: 'manual-product',
    name: 'Product Guide',
    description: 'Everything about the product.',
    rootDir: '/tmp/dita-workspaces/product-guide',
    defaultRootMap: 'product.ditamap',
    isBuiltin: false,
    archived: false,
    exists: true,
    sourceLang: 'en-US',
    currentBranch: 'main',
    stats: { totalTopics: 12, totalMaps: 2 },
    activeAssignmentCount: 0,
    myActiveAssignmentCount: 0,
    createdBy: 'u-writer-lin',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    lastOpenedAt: '2026-01-03T00:00:00.000Z',
    ...overrides,
  };
}

function makePreview(overrides: Partial<ManualPurgePreview> = {}): ManualPurgePreview {
  return {
    manual: {
      id: 'manual-product',
      name: 'Product Guide',
      rootDir: '/tmp/dita-workspaces/product-guide',
      isBuiltin: false,
      exists: true,
    },
    canPurge: true,
    blockedReason: null,
    externalPath: false,
    paths: {
      rootDir: '/tmp/dita-workspaces/product-guide',
      worktreesRootDir: '/tmp/dita-workspaces/git-worktrees/product-guide-repo1',
      publishJobDirs: ['/tmp/dita-workspaces/publish/jobs/job-1'],
      ingestDirs: [],
    },
    counts: {
      activeAssignments: 2,
      assignments: 7,
      fileLocks: 3,
      drafts: 5,
      draftOwners: [
        { userId: 'u-writer-lin', displayName: 'Lin Kexin', count: 3 },
        { userId: 'u-writer-zhou', displayName: 'Zhou Min', count: 2 },
      ],
      publishJobs: 4,
      runningPublishJobs: 1,
      ingestJobs: 2,
      translationLinks: 2,
      glossaries: 1,
      aiUsageLogs: 12,
    },
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* fetch harness                                                               */
/* -------------------------------------------------------------------------- */

interface FetchCall {
  method: string;
  path: string;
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
    const call: FetchCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: queryIndex === -1 ? raw : raw.slice(0, queryIndex),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    };
    calls.push(call);
    return handler(call);
  });
  return calls;
}

const urlStatics = URL as unknown as {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
};
const originalCreateObjectUrl = urlStatics.createObjectURL;
const originalRevokeObjectUrl = urlStatics.revokeObjectURL;

beforeEach(() => {
  useLocaleStore.setState({ locale: 'en' });
  useWorkbenchStore.setState({
    manuals: [makeManual()],
    busyManualId: null,
    error: null,
    loading: false,
    offline: false,
  });
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  urlStatics.createObjectURL = originalCreateObjectUrl;
  urlStatics.revokeObjectURL = originalRevokeObjectUrl;
});

/* -------------------------------------------------------------------------- */
/* 1. ManualCard menu layering                                                 */
/* -------------------------------------------------------------------------- */

function renderCard(
  manual: Manual,
  overrides: {
    canManage?: boolean;
    isAdmin?: boolean;
    offline?: boolean;
    busy?: boolean;
    onExport?: (manual: Manual) => void;
    onPurge?: (manual: Manual) => void;
  } = {},
) {
  return render(
    <ManualCard
      manual={manual}
      busy={overrides.busy ?? false}
      canManage={overrides.canManage ?? false}
      isAdmin={overrides.isAdmin ?? false}
      offline={overrides.offline ?? false}
      onExport={overrides.onExport}
      onPurge={overrides.onPurge}
      onOpen={() => {}}
      onEdit={() => {}}
      onToggleArchive={() => {}}
      onRemove={() => {}}
    />,
  );
}

describe('ManualCard lifecycle menu', () => {
  it('offers export to a viewer and nothing destructive', () => {
    renderCard(makeManual());

    fireEvent.click(screen.getByTestId('manual-menu-manual-product'));
    const menu = screen.getByRole('menu');

    expect(within(menu).getByTestId('manual-export-manual-product')).toBeTruthy();
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
    expect(screen.queryByText(translate('workbench.edit'))).toBeNull();
    expect(screen.queryByText(translate('workbench.remove'))).toBeNull();
    expect(within(menu).queryByTestId('manual-purge-manual-product')).toBeNull();
  });

  it('calls onExport and closes the menu', () => {
    const onExport = vi.fn();
    const manual = makeManual();
    renderCard(manual, { onExport });

    fireEvent.click(screen.getByTestId('manual-menu-manual-product'));
    fireEvent.click(screen.getByTestId('manual-export-manual-product'));

    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onExport).toHaveBeenCalledWith(manual);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('disables export when the manual folder is missing', () => {
    renderCard(makeManual({ exists: false }), { onExport: vi.fn() });

    fireEvent.click(screen.getByTestId('manual-menu-manual-product'));
    const item = screen.getByTestId('manual-export-manual-product') as HTMLButtonElement;
    expect(item.disabled).toBe(true);
  });

  it('shows the admin purge item after its own separator', () => {
    const onPurge = vi.fn();
    const manual = makeManual();
    renderCard(manual, { canManage: true, isAdmin: true, onPurge });

    fireEvent.click(screen.getByTestId('manual-menu-manual-product'));
    const menu = screen.getByRole('menu');
    const purge = within(menu).getByTestId('manual-purge-manual-product');
    const separator = within(menu).getByRole('separator');

    // The destructive item is visually and structurally separated from "remove from workbench".
    expect(menu.children[menu.children.length - 1]).toBe(purge);
    expect(separator.nextElementSibling).toBe(purge);

    fireEvent.click(purge);
    expect(onPurge).toHaveBeenCalledWith(manual);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('never offers purge for a built-in manual, even to an admin', () => {
    renderCard(makeManual({ isBuiltin: true }), {
      canManage: true,
      isAdmin: true,
      onPurge: vi.fn(),
    });

    fireEvent.click(screen.getByTestId('manual-menu-manual-product'));
    const menu = screen.getByRole('menu');

    expect(within(menu).queryByTestId('manual-purge-manual-product')).toBeNull();
    expect(within(menu).queryByRole('separator')).toBeNull();
    // Built-in manuals cannot be archived or removed either — only exported.
    expect(screen.queryByText(translate('workbench.remove'))).toBeNull();
  });

  it('keeps the viewer menu visible through the list section', () => {
    render(
      <ManualListSection
        manuals={[makeManual()]}
        loading={false}
        query=""
        includeArchived={false}
        busyManualId={null}
        canManage={false}
        isAdmin={false}
        offline={false}
        onQueryChange={() => {}}
        onToggleArchived={() => {}}
        onCreate={() => {}}
        onAttach={() => {}}
        onImport={() => {}}
        onOpen={() => {}}
        onEdit={() => {}}
        onToggleArchive={() => {}}
        onRemove={() => {}}
        onExport={vi.fn()}
        onPurge={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('manual-menu-manual-product'));
    expect(screen.getByTestId('manual-export-manual-product')).toBeTruthy();
    expect(screen.queryByTestId('manual-purge-manual-product')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 2. PurgeManualDialog                                                        */
/* -------------------------------------------------------------------------- */

describe('PurgeManualDialog', () => {
  async function renderDialog(
    manual: Manual,
    preview: ManualPurgePreview,
    onClose = vi.fn(),
  ) {
    installFetch((call) => {
      if (call.path === `/api/manuals/${manual.id}/purge-preview`) return json(preview);
      return json({ error: 'unexpected call' }, 500);
    });
    const utils = render(<PurgeManualDialog open manual={manual} onClose={onClose} />);
    // The warning only renders once the preview has arrived (a blocked preview renders the
    // explanation instead of the impact list).
    await screen.findByText(translate('workbench.purgeWarning'));
    return { ...utils, onClose };
  }

  it('renders the impact counts and the draft owners', async () => {
    const manual = makeManual();
    await renderDialog(manual, makePreview());

    const dialog = screen.getByTestId('purge-dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByText(translate('workbench.purgeTitle', { name: manual.name }))).toBeTruthy();
    expect(within(dialog).getByText(manual.rootDir)).toBeTruthy();
    expect(within(dialog).getByText(translate('workbench.purgeWarning'))).toBeTruthy();

    const impact = screen.getByTestId('purge-impact');
    expect(within(impact).getByText(translate('workbench.purgeImpactLocks', { count: 3 }))).toBeTruthy();
    expect(within(impact).getByText(translate('workbench.purgeImpactDrafts', { count: 5 }))).toBeTruthy();
    expect(
      within(impact).getByText(
        translate('workbench.purgeImpactPublishJobs', { count: 4, running: 1 }),
      ),
    ).toBeTruthy();
    expect(within(impact).getByText(translate('workbench.purgeImpactIngestJobs', { count: 2 }))).toBeTruthy();
    expect(
      within(impact).getByText(translate('workbench.purgeImpactTranslationLinks', { count: 2 })),
    ).toBeTruthy();
    expect(
      within(impact).getByText(translate('workbench.purgeImpactAssignments', { count: 7 })),
    ).toBeTruthy();
    expect(within(impact).getByText(translate('workbench.purgeImpactGlossaries', { count: 1 }))).toBeTruthy();

    const owners = screen.getByTestId('purge-draft-owners');
    expect(within(owners).getByText('Lin Kexin')).toBeTruthy();
    expect(within(owners).getByText('Zhou Min')).toBeTruthy();
    expect(
      within(owners).getByText(translate('workbench.purgeImpactDrafts', { count: 3 })),
    ).toBeTruthy();
  });

  it('requires the exact manual name before enabling the confirm button', async () => {
    const manual = makeManual({ name: 'Product Guide' });
    await renderDialog(manual, makePreview());

    const confirm = screen.getByTestId('purge-confirm-button') as HTMLButtonElement;
    const input = screen.getByTestId('purge-confirm-input') as HTMLInputElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(input, { target: { value: 'product guide' } });
    expect(confirm.disabled).toBe(true);
    expect(screen.getByText(translate('workbench.purgeNameMismatch'))).toBeTruthy();

    fireEvent.change(input, { target: { value: 'Product Guide' } });
    expect(confirm.disabled).toBe(false);
  });

  it('requires the extra acknowledgement for a folder outside the workspace', async () => {
    const manual = makeManual();
    await renderDialog(
      manual,
      makePreview({ externalPath: true, blockedReason: 'externalPath' }),
    );

    const confirm = screen.getByTestId('purge-confirm-button') as HTMLButtonElement;
    const checkbox = screen.getByTestId('purge-external-path') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    fireEvent.change(screen.getByTestId('purge-confirm-input'), {
      target: { value: manual.name },
    });
    expect(confirm.disabled).toBe(true);

    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    expect(confirm.disabled).toBe(false);
  });

  it('explains a hard block and offers no confirm button', async () => {
    const manual = makeManual({ isBuiltin: true });
    await renderDialog(manual, makePreview({ canPurge: false, blockedReason: 'builtin' }));

    expect(screen.getByText(translate('workbench.purgeBlockedBuiltin'))).toBeTruthy();
    expect(screen.queryByTestId('purge-confirm-button')).toBeNull();
    expect(screen.queryByTestId('purge-confirm-input')).toBeNull();
  });

  it('explains an unsafe path instead of confirming', async () => {
    const manual = makeManual();
    await renderDialog(manual, makePreview({ canPurge: false, blockedReason: 'unsafePath' }));
    expect(screen.getByText(translate('workbench.purgeBlockedUnsafePath'))).toBeTruthy();
    expect(screen.queryByTestId('purge-confirm-button')).toBeNull();
  });

  it('warns about running jobs but still allows the purge, which cancels them first', async () => {
    const manual = makeManual();
    await renderDialog(manual, makePreview({ canPurge: true, blockedReason: 'runningJobs' }));

    expect(screen.getByText(translate('workbench.purgeBlockedRunningJobs'))).toBeTruthy();
    const confirm = screen.getByTestId('purge-confirm-button') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(screen.getByTestId('purge-confirm-input'), {
      target: { value: manual.name },
    });
    expect(confirm.disabled).toBe(false);
  });

  it('submits the confirm name and closes on success', async () => {
    const manual = makeManual();
    const onClose = vi.fn();
    const calls = installFetch((call) => {
      if (call.path === `/api/manuals/${manual.id}/purge-preview`) return json(makePreview());
      if (call.path === `/api/manuals/${manual.id}/purge`) {
        return json({ removed: manual.id, purged: true, warnings: [], manuals: [] });
      }
      return json({ error: 'unexpected call' }, 500);
    });
    render(<PurgeManualDialog open manual={manual} onClose={onClose} />);
    await screen.findByTestId('purge-impact');

    fireEvent.change(screen.getByTestId('purge-confirm-input'), {
      target: { value: manual.name },
    });
    fireEvent.click(screen.getByTestId('purge-confirm-button'));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    const purgeCall = calls.find((call) => call.path === `/api/manuals/${manual.id}/purge`);
    expect(purgeCall?.method).toBe('POST');
    expect(purgeCall?.body).toEqual({ confirmName: manual.name });
    expect(useWorkbenchStore.getState().manuals).toEqual([]);
  });

  it('keeps the dialog open when the API refuses', async () => {
    const manual = makeManual();
    const onClose = vi.fn();
    installFetch((call) => {
      if (call.path === `/api/manuals/${manual.id}/purge-preview`) return json(makePreview());
      return json({ error: 'Name mismatch', code: 'manuals.purgeConfirmMismatch' }, 400);
    });
    render(<PurgeManualDialog open manual={manual} onClose={onClose} />);
    await screen.findByTestId('purge-impact');

    fireEvent.change(screen.getByTestId('purge-confirm-input'), {
      target: { value: manual.name },
    });
    fireEvent.click(screen.getByTestId('purge-confirm-button'));

    expect(await screen.findByText('Name mismatch')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('purge-dialog')).toBeTruthy();
  });

  it('refetches the preview when the target manual changes', async () => {
    const first = makeManual({ id: 'manual-a', name: 'Manual A' });
    const second = makeManual({ id: 'manual-b', name: 'Manual B' });
    const calls = installFetch((call) => {
      if (call.path === '/api/manuals/manual-a/purge-preview') return json(makePreview());
      if (call.path === '/api/manuals/manual-b/purge-preview') {
        return json(
          makePreview({
            manual: {
              id: 'manual-b',
              name: 'Manual B',
              rootDir: '/tmp/dita-workspaces/manual-b',
              isBuiltin: false,
              exists: true,
            },
          }),
        );
      }
      return json({ error: 'unexpected call' }, 500);
    });
    const { rerender } = render(
      <PurgeManualDialog open manual={first} onClose={() => {}} />,
    );
    await screen.findByTestId('purge-impact');

    rerender(<PurgeManualDialog open manual={second} onClose={() => {}} />);

    await waitFor(() =>
      expect(calls.filter((call) => call.path === '/api/manuals/manual-b/purge-preview')).toHaveLength(1),
    );
    expect(
      await screen.findByText(translate('workbench.purgeTitle', { name: 'Manual B' })),
    ).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Store actions                                                            */
/* -------------------------------------------------------------------------- */

describe('workbench store lifecycle actions', () => {
  it('replaces the manual list after a successful purge', async () => {
    const survivor = makeManual({ id: 'manual-other', name: 'Other Guide' });
    const calls = installFetch((call) => {
      if (call.path === '/api/manuals/manual-product/purge') {
        return json({ removed: 'manual-product', purged: true, warnings: ['orphan job dir'], manuals: [survivor] });
      }
      return json({ error: 'unexpected call' }, 500);
    });

    const ok = await useWorkbenchStore
      .getState()
      .purgeManual('manual-product', { confirmName: 'Product Guide' });

    expect(ok).toBe(true);
    expect(useWorkbenchStore.getState().manuals).toEqual([survivor]);
    expect(useWorkbenchStore.getState().busyManualId).toBeNull();
    expect(useWorkbenchStore.getState().error).toBeNull();
    const purgeCall = calls.find((call) => call.path === '/api/manuals/manual-product/purge');
    expect(purgeCall?.body).toEqual({ confirmName: 'Product Guide' });
  });

  it('surfaces a 409 purge failure on the shared error banner', async () => {
    installFetch(() =>
      json({ error: 'The folder is outside the workspace.', code: 'manuals.purgeExternalPath' }, 409),
    );

    const ok = await useWorkbenchStore
      .getState()
      .purgeManual('manual-product', { confirmName: 'Product Guide' });

    expect(ok).toBe(false);
    expect(useWorkbenchStore.getState().error).toBe('The folder is outside the workspace.');
    expect(useWorkbenchStore.getState().manuals).toHaveLength(1);
    expect(useWorkbenchStore.getState().busyManualId).toBeNull();
  });

  it('returns the purge preview, or null plus an error when the API refuses', async () => {
    const preview = makePreview();
    installFetch((call) => {
      if (call.path === '/api/manuals/manual-product/purge-preview') return json(preview);
      return json({ error: 'Forbidden', code: 'manuals.adminOnlyPurge' }, 403);
    });

    await expect(useWorkbenchStore.getState().fetchPurgePreview('manual-product')).resolves.toEqual(
      preview,
    );

    await expect(useWorkbenchStore.getState().fetchPurgePreview('manual-blocked')).resolves.toBeNull();
    expect(useWorkbenchStore.getState().error).toBe('Forbidden');
  });

  it('downloads the exported ZIP and honours the RFC 5987 file name', async () => {
    // A `Uint8Array` body, not a `Blob`: jsdom's `Blob` is not the realm's fetch `Blob`, and
    // Node 22's undici `Response` requires a `.stream()` method that jsdom's does not provide
    // (`TypeError: object.stream is not a function`). Raw ZIP magic bytes are just as faithful.
    const zip = new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="product-guide.zip"; filename*=UTF-8''${encodeURIComponent(
          '产品手册-20261130-1530.zip',
        )}`,
      },
    });
    const calls = installFetch(() => zip);

    const createObjectURL = vi.fn(() => 'blob:phase18');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectURL,
    });
    let downloadedName: string | null = null;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloadedName = this.download;
      });

    const ok = await useWorkbenchStore.getState().exportManual('manual-product');

    expect(ok).toBe(true);
    expect(calls.map((call) => call.path)).toEqual(['/api/manuals/manual-product/export']);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(downloadedName).toBe('产品手册-20261130-1530.zip');
    // The blob URL is released on the next tick so the download is never cancelled.
    await vi.waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:phase18'));
    expect(useWorkbenchStore.getState().busyManualId).toBeNull();
    expect(useWorkbenchStore.getState().error).toBeNull();
  });

  it('reports a failed export through the shared error banner', async () => {
    installFetch(() => json({ error: 'Nothing to export.', code: 'manuals.exportEmpty' }, 409));

    const ok = await useWorkbenchStore.getState().exportManual('manual-product');

    expect(ok).toBe(false);
    expect(useWorkbenchStore.getState().error).toBe('Nothing to export.');
    expect(useWorkbenchStore.getState().busyManualId).toBeNull();
  });
});
