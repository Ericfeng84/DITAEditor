// @vitest-environment jsdom
/**
 * Phase 17 — Module A: explicit Map check-out / check-in UX.
 *
 * Everything asserted here runs against the real lock helpers (`resolveFileEditability`,
 * `describeLock`) so a drift in the check-out state machine fails these tests, not just the UI.
 * The offline/demo paths are asserted to stay byte-identical: without the lock props the map tree
 * must render exactly as it did before Phase 17 (no empty lock bar, no dead menu section).
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileLock } from '../src/services/git-api';
import type { IdentityUser } from '../src/services/identity-api';
import type { WorkspaceFileNode, WorkspaceMapSummary } from '../src/services/workspace-api';
import type { CompositeMapTreeNode, MapBufferState } from '../src/map-tree/map-tree-utils';
import { describeLock, resolveFileEditability } from '../src/services/lock-helpers';
import { MapTreePanel } from '../src/map-tree/MapTreePanel';
import { RootMapSwitcher } from '../src/map-tree/RootMapSwitcher';
import { MapNodeContextMenu } from '../src/map-tree/MapNodeContextMenu';
import { MapOverviewPane } from '../src/map-tree/MapOverviewPane';
import { FileExplorerPanel } from '../src/components/FileExplorerPanel';
import { LockStatusBar } from '../src/components/LockStatusBar';
import { SaveControls } from '../src/components/SaveControls';
import { DocumentBar, resolveDocumentBarVisibility } from '../src/workbench/DocumentBar';
import { t as translate, useLocaleStore } from '../src/i18n/index.js';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const t = (key: Parameters<typeof translate>[0], params?: Parameters<typeof translate>[1]): string =>
  translate(key, params);

const MAP_PATH = 'maps/product-manual.ditamap';
const TOPIC_PATH = 'topics/intro.dita';
const SUBMAP_PATH = 'maps/chapter-one.ditamap';

const MAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map title="Product Manual">
  <topicref href="${TOPIC_PATH}" type="topic" />
</map>`;

const WRITER: IdentityUser = {
  id: 'user-writer',
  displayName: 'Ada Writer',
  initials: 'AW',
  email: 'ada@dita.local',
  color: '#2563eb',
  role: 'writer',
};

const OTHER_WRITER: IdentityUser = {
  id: 'user-other',
  displayName: 'Grace Editor',
  initials: 'GE',
  email: 'grace@dita.local',
  color: '#db2777',
  role: 'writer',
};

const ADMIN: IdentityUser = {
  ...WRITER,
  id: 'user-admin',
  displayName: 'Root Admin',
  initials: 'RA',
  role: 'admin',
};

const VIEWER: IdentityUser = {
  ...WRITER,
  id: 'user-viewer',
  displayName: 'Vic Viewer',
  initials: 'VV',
  role: 'viewer',
};

function makeLock(filePath: string, holder: IdentityUser): FileLock {
  return {
    id: `lock-${filePath}-${holder.id}`,
    projectId: 'manual-1',
    branch: 'main',
    filePath,
    userId: holder.id,
    userName: holder.displayName,
    userColor: holder.color,
    userRole: holder.role,
    lockedAt: '2026-11-26T00:00:00.000Z',
    updatedAt: '2026-11-26T00:00:00.000Z',
    expired: false,
  };
}

function makeBuffer(xml = MAP_XML, baselineXml = MAP_XML): MapBufferState {
  return { path: MAP_PATH, xml, baselineXml, undoStack: [], redoStack: [], xmlError: null };
}

function mapTreeProps(
  overrides: Partial<ComponentProps<typeof MapTreePanel>> = {},
): ComponentProps<typeof MapTreePanel> {
  return {
    rootMapPath: MAP_PATH,
    mapBuffers: { [MAP_PATH]: makeBuffer() },
    fileSet: new Set<string>([TOPIC_PATH, SUBMAP_PATH]),
    topicTitles: { [TOPIC_PATH]: 'Introduction' },
    ditavals: [],
    activeDitavalPath: null,
    activeDitaval: null,
    onSelectDitaval: () => {},
    onChangeDitavalDisplayMode: () => {},
    selectedMapNode: null,
    onSelectMapNode: () => {},
    onMoveNodes: () => {},
    onOpenTopicOrMap: () => {},
    onJumpToSource: () => {},
    onOpenCreateAndMount: () => {},
    onOpenMountExisting: () => {},
    onInsertStructure: () => {},
    onDeleteNode: () => {},
    onCreateMissingTarget: () => {},
    onUndoMap: () => {},
    onRedoMap: () => {},
    viewMode: 'tree',
    onChangeViewMode: () => {},
    keyCount: 1,
    keyspaceSlot: <p id="keyspace-slot">keyspace slot</p>,
    ...overrides,
  };
}

/** The full Phase 17 handler bundle, so a test only states the state under test. */
function lockHandlers() {
  return {
    locks: [] as readonly FileLock[],
    currentUser: WRITER,
    dirtyPaths: new Set<string>(),
    lockBusy: false,
    onCheckoutMap: vi.fn(),
    onCheckinMap: vi.fn(),
    onCancelMapCheckout: vi.fn(),
    onReleaseMapLock: vi.fn(),
    onForceUnlockMap: vi.fn(),
  };
}

function submapNode(overrides: Partial<CompositeMapTreeNode> = {}): CompositeMapTreeNode {
  return {
    id: `node-${SUBMAP_PATH}`,
    ownerMapPath: MAP_PATH,
    elementPath: [1],
    tagName: 'mapref',
    label: 'Chapter One',
    href: SUBMAP_PATH,
    rawAttrs: [{ name: 'href', value: SUBMAP_PATH }],
    isSubmapRef: true,
    resolvedTargetPath: SUBMAP_PATH,
    targetExists: true,
    targetStatus: 'ok',
    isSubmapChild: false,
    ...overrides,
  };
}

beforeEach(() => {
  useLocaleStore.setState({ locale: 'en' });
});

afterEach(() => {
  cleanup();
});

/* -------------------------------------------------------------------------- */
/* MapTreePanel — the compact root-map lock bar                                */
/* -------------------------------------------------------------------------- */

describe('MapTreePanel: map lock bar (Phase 17)', () => {
  it('renders no lock bar in offline / demo mode (no lock props)', () => {
    const { container } = render(<MapTreePanel {...mapTreeProps()} />);
    expect(screen.queryByTestId('map-lock-bar')).toBeNull();
    expect(container.textContent).not.toContain(t('mapTree.lock.statusUnlocked'));
  });

  it('offers Check Out for an unlocked map and reports the clicked path', () => {
    const handlers = lockHandlers();
    render(<MapTreePanel {...mapTreeProps(handlers)} />);

    const bar = screen.getByTestId('map-lock-bar');
    expect(bar.getAttribute('data-lock-state')).toBe('unlocked');
    expect(bar.getAttribute('data-map-path')).toBe(MAP_PATH);
    expect(within(bar).getByText(t('mapTree.lock.statusUnlocked'))).toBeTruthy();

    fireEvent.click(within(bar).getByRole('button', { name: t('lock.checkout') }));
    expect(handlers.onCheckoutMap).toHaveBeenCalledWith(MAP_PATH);
    expect(handlers.onCheckinMap).not.toHaveBeenCalled();
  });

  it('shows the dirty badge and an enabled Check In when the map has pending changes', () => {
    const handlers = lockHandlers();
    render(
      <MapTreePanel
        {...mapTreeProps({
          ...handlers,
          locks: [makeLock(MAP_PATH, WRITER)],
          dirtyPaths: new Set([MAP_PATH]),
        })}
      />,
    );

    const bar = screen.getByTestId('map-lock-bar');
    expect(bar.getAttribute('data-lock-state')).toBe('owned');
    expect(within(bar).getByText(t('mapTree.lock.statusOwned'))).toBeTruthy();
    expect(within(bar).getByTestId('map-lock-dirty')).toBeTruthy();

    const checkin = within(bar).getByRole('button', { name: t('lock.checkinShort') });
    expect((checkin as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(checkin);
    expect(handlers.onCheckinMap).toHaveBeenCalledWith(MAP_PATH);
  });

  it('enables Check In for a memory-only dirty map that never reached Git', () => {
    // `App` fills `dirtyPaths` with the union of Git diffs and in-memory `mapBuffers`; a map whose
    // buffer differs from its baseline is therefore dirty even though `git status` is clean.
    const handlers = lockHandlers();
    render(
      <MapTreePanel
        {...mapTreeProps({
          ...handlers,
          mapBuffers: { [MAP_PATH]: makeBuffer(`${MAP_XML}\n<!-- edited -->`, MAP_XML) },
          locks: [makeLock(MAP_PATH, WRITER)],
          dirtyPaths: new Set([MAP_PATH]),
        })}
      />,
    );

    const bar = screen.getByTestId('map-lock-bar');
    const checkin = within(bar).getByRole('button', { name: t('lock.checkinShort') });
    expect((checkin as HTMLButtonElement).disabled).toBe(false);
    expect(within(bar).getByTestId('map-lock-dirty')).toBeTruthy();
  });

  it('disables Check In for a clean map and explains why', () => {
    const handlers = lockHandlers();
    render(
      <MapTreePanel
        {...mapTreeProps({ ...handlers, locks: [makeLock(MAP_PATH, WRITER)] })}
      />,
    );

    const bar = screen.getByTestId('map-lock-bar');
    expect(within(bar).queryByTestId('map-lock-dirty')).toBeNull();
    const checkin = within(bar).getByRole('button', { name: t('lock.checkinShort') });
    expect((checkin as HTMLButtonElement).disabled).toBe(true);
    expect(checkin.getAttribute('title')).toBe(t('mapTree.lock.checkinDisabled'));
  });

  it('exposes Cancel Check-out and Release Lock in the compact menu', () => {
    const handlers = lockHandlers();
    render(
      <MapTreePanel
        {...mapTreeProps({ ...handlers, locks: [makeLock(MAP_PATH, WRITER)] })}
      />,
    );

    const bar = screen.getByTestId('map-lock-bar');
    fireEvent.click(within(bar).getByTitle(t('mapTree.lock.moreAria')));
    fireEvent.click(
      screen.getByRole('menuitem', { name: t('lock.cancelCheckout'), hidden: true }),
    );
    expect(handlers.onCancelMapCheckout).toHaveBeenCalledWith(MAP_PATH);
    expect(handlers.onReleaseMapLock).not.toHaveBeenCalled();

    fireEvent.click(within(bar).getByTitle(t('mapTree.lock.moreAria')));
    fireEvent.click(screen.getByRole('menuitem', { name: t('lock.release'), hidden: true }));
    expect(handlers.onReleaseMapLock).toHaveBeenCalledWith(MAP_PATH);
  });

  it('names the holder of a foreign lock and only lets an admin force unlock', () => {
    const writerHandlers = lockHandlers();
    const { unmount } = render(
      <MapTreePanel
        {...mapTreeProps({ ...writerHandlers, locks: [makeLock(MAP_PATH, OTHER_WRITER)] })}
      />,
    );

    const bar = screen.getByTestId('map-lock-bar');
    expect(bar.getAttribute('data-lock-state')).toBe('locked-by-other');
    expect(within(bar).getByTestId('map-lock-holder').textContent).toBe(
      t('mapTree.lock.statusLocked', { user: OTHER_WRITER.displayName }),
    );
    expect(within(bar).queryByRole('button', { name: t('lock.force') })).toBeNull();
    unmount();

    const adminHandlers = lockHandlers();
    render(
      <MapTreePanel
        {...mapTreeProps({
          ...adminHandlers,
          currentUser: ADMIN,
          locks: [makeLock(MAP_PATH, OTHER_WRITER)],
        })}
      />,
    );

    const adminBar = screen.getByTestId('map-lock-bar');
    fireEvent.click(within(adminBar).getByRole('button', { name: t('lock.force') }));
    expect(adminHandlers.onForceUnlockMap).toHaveBeenCalledWith(MAP_PATH);
  });

  it('shows a read-only indicator for viewers instead of check-out verbs', () => {
    const handlers = lockHandlers();
    render(<MapTreePanel {...mapTreeProps({ ...handlers, currentUser: VIEWER })} />);

    const bar = screen.getByTestId('map-lock-bar');
    expect(bar.getAttribute('data-lock-state')).toBe('viewer');
    expect(within(bar).getByText(t('mapTree.lock.statusReadOnly'))).toBeTruthy();
    expect(within(bar).queryByRole('button')).toBeNull();
  });

  it('disables the check-out verbs while a lock request is in flight', () => {
    const handlers = lockHandlers();
    render(<MapTreePanel {...mapTreeProps({ ...handlers, lockBusy: true })} />);

    const bar = screen.getByTestId('map-lock-bar');
    expect(bar.getAttribute('aria-busy')).toBe('true');
    expect(
      (within(bar).getByRole('button', { name: t('lock.checkout') }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* RootMapSwitcher — per-map lock / dirty badges                               */
/* -------------------------------------------------------------------------- */

const SWITCHER_MAPS: WorkspaceMapSummary[] = [
  { path: MAP_PATH, name: 'product-manual', kind: 'ditamap', title: 'Product Manual', topicrefCount: 4 },
  {
    path: SUBMAP_PATH,
    name: 'chapter-one',
    kind: 'ditamap',
    title: 'Chapter One',
    topicrefCount: 2,
  },
  {
    path: 'maps/appendix.ditamap',
    name: 'appendix',
    kind: 'ditamap',
    title: 'Appendix',
    topicrefCount: 0,
  },
];

function switcherProps(
  overrides: Partial<ComponentProps<typeof RootMapSwitcher>> = {},
): ComponentProps<typeof RootMapSwitcher> {
  return {
    rootMapPath: MAP_PATH,
    rootTitle: 'Product Manual',
    isDirty: false,
    isRootSelected: false,
    maps: SWITCHER_MAPS,
    open: true,
    onOpenChange: () => {},
    onSelectRootMap: () => {},
    onInspectRoot: () => {},
    ...overrides,
  };
}

describe('RootMapSwitcher: map lock indicators (Phase 17)', () => {
  it('marks the map I hold, the map somebody else holds, and my dirty map', () => {
    render(
      <RootMapSwitcher
        {...switcherProps({
          locks: [makeLock(MAP_PATH, WRITER), makeLock(SUBMAP_PATH, OTHER_WRITER)],
          currentUserId: WRITER.id,
          dirtyPaths: new Set([MAP_PATH]),
        })}
      />,
    );

    const badges = screen.getAllByTestId('map-lock-badge');
    expect(badges).toHaveLength(2);
    expect(badges[0]?.getAttribute('data-lock-state')).toBe('owned');
    expect(badges[0]?.getAttribute('aria-label')).toBe(t('mapTree.lock.statusOwned'));
    expect(badges[1]?.getAttribute('data-lock-state')).toBe('locked-by-other');
    expect(badges[1]?.getAttribute('aria-label')).toBe(
      t('mapTree.lock.statusLocked', { user: OTHER_WRITER.displayName }),
    );

    const dots = screen.getAllByTestId('map-dirty-dot');
    expect(dots).toHaveLength(1);
  });

  it('renders exactly as before when the host passes no lock plumbing', () => {
    render(<RootMapSwitcher {...switcherProps()} />);
    expect(screen.queryByTestId('map-lock-badge')).toBeNull();
    expect(screen.queryByTestId('map-dirty-dot')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* MapNodeContextMenu — sub-map (`mapref`) lock verbs                          */
/* -------------------------------------------------------------------------- */

const MENU_TARGET = {
  node: submapNode(),
  x: 10,
  y: 20,
  openedByKeyboard: false,
  restoreEl: null,
};

function menuProps(
  overrides: Partial<ComponentProps<typeof MapNodeContextMenu>> = {},
): ComponentProps<typeof MapNodeContextMenu> {
  return {
    target: MENU_TARGET,
    onClose: () => {},
    onOpenTarget: () => {},
    onViewSource: () => {},
    onCreateChildTopic: () => {},
    onMountExisting: () => {},
    onInsertStructure: () => {},
    onInspectNode: () => {},
    onRemoveNode: () => {},
    ...overrides,
  };
}

function submapHandlers() {
  return {
    locks: [] as readonly FileLock[],
    currentUserId: WRITER.id,
    currentUserRole: WRITER.role,
    dirtyPaths: new Set<string>(),
    onCheckoutSubmap: vi.fn(),
    onCheckinSubmap: vi.fn(),
    onCancelSubmapCheckout: vi.fn(),
    onReleaseSubmapLock: vi.fn(),
    onForceUnlockSubmap: vi.fn(),
  };
}

describe('MapNodeContextMenu: sub-map lock actions (Phase 17)', () => {
  it('checks an unlocked sub-map out by its resolved target path', () => {
    const handlers = submapHandlers();
    render(<MapNodeContextMenu {...menuProps(handlers)} />);

    fireEvent.click(
      screen.getByRole('menuitem', { name: t('mapTree.submapCheckout'), hidden: true }),
    );
    expect(handlers.onCheckoutSubmap).toHaveBeenCalledWith(SUBMAP_PATH);
  });

  it('checks a dirty sub-map I hold in, and cancels / releases it on demand', () => {
    const handlers = submapHandlers();
    render(
      <MapNodeContextMenu
        {...menuProps({
          ...handlers,
          locks: [makeLock(SUBMAP_PATH, WRITER)],
          dirtyPaths: new Set([SUBMAP_PATH]),
        })}
      />,
    );

    const checkin = screen.getByRole('menuitem', { name: t('mapTree.submapCheckin'), hidden: true });
    expect((checkin as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(checkin);
    expect(handlers.onCheckinSubmap).toHaveBeenCalledWith(SUBMAP_PATH);

    fireEvent.click(
      screen.getByRole('menuitem', { name: t('mapTree.submapCancelCheckout'), hidden: true }),
    );
    expect(handlers.onCancelSubmapCheckout).toHaveBeenCalledWith(SUBMAP_PATH);

    fireEvent.click(
      screen.getByRole('menuitem', { name: t('mapTree.submapRelease'), hidden: true }),
    );
    expect(handlers.onReleaseSubmapLock).toHaveBeenCalledWith(SUBMAP_PATH);
  });

  it('disables Check In Sub-map for a clean sub-map', () => {
    const handlers = submapHandlers();
    render(
      <MapNodeContextMenu
        {...menuProps({ ...handlers, locks: [makeLock(SUBMAP_PATH, WRITER)] })}
      />,
    );

    const checkin = screen.getByRole('menuitem', { name: t('mapTree.submapCheckin'), hidden: true }) as HTMLButtonElement;
    expect(checkin.disabled).toBe(true);
    expect(checkin.getAttribute('title')).toBe(t('mapTree.submapCheckinDisabled'));
  });

  it('names a foreign sub-map holder and shows Force Unlock to admins only', () => {
    const writerHandlers = submapHandlers();
    const { unmount } = render(
      <MapNodeContextMenu
        {...menuProps({ ...writerHandlers, locks: [makeLock(SUBMAP_PATH, OTHER_WRITER)] })}
      />,
    );
    expect(screen.getByTestId('map-menu-lock-holder').textContent).toBe(
      t('mapTree.submapLockedBy', { user: OTHER_WRITER.displayName }),
    );
    expect(
      screen.queryByRole('menuitem', { name: t('mapTree.submapForceUnlock'), hidden: true }),
    ).toBeNull();
    unmount();

    const adminHandlers = submapHandlers();
    render(
      <MapNodeContextMenu
        {...menuProps({
          ...adminHandlers,
          currentUserId: ADMIN.id,
          currentUserRole: ADMIN.role,
          locks: [makeLock(SUBMAP_PATH, OTHER_WRITER)],
        })}
      />,
    );
    fireEvent.click(
      screen.getByRole('menuitem', { name: t('mapTree.submapForceUnlock'), hidden: true }),
    );
    expect(adminHandlers.onForceUnlockSubmap).toHaveBeenCalledWith(SUBMAP_PATH);
  });

  it('leaves the menu untouched offline (no lock props) and for non-submap nodes', () => {
    const { unmount } = render(<MapNodeContextMenu {...menuProps()} />);
    expect(
      screen.queryByRole('menuitem', { name: t('mapTree.submapCheckout'), hidden: true }),
    ).toBeNull();
    unmount();

    const handlers = submapHandlers();
    render(
      <MapNodeContextMenu
        {...menuProps({
          ...handlers,
          target: {
            ...MENU_TARGET,
            node: submapNode({ isSubmapRef: false, tagName: 'topicref', resolvedTargetPath: undefined }),
          },
        })}
      />,
    );
    expect(
      screen.queryByRole('menuitem', { name: t('mapTree.submapCheckout'), hidden: true }),
    ).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* MapOverviewPane — read-only root title                                      */
/* -------------------------------------------------------------------------- */

function overviewProps(
  overrides: Partial<ComponentProps<typeof MapOverviewPane>> = {},
): ComponentProps<typeof MapOverviewPane> {
  return {
    mapPath: MAP_PATH,
    xml: MAP_XML,
    fileSet: new Set<string>([TOPIC_PATH]),
    onUpdateRootTitle: () => {},
    onActivateRootMap: () => {},
    onOpenSourceMode: () => {},
    onOpenTopic: () => {},
    onCreateAndMount: () => {},
    ...overrides,
  };
}

describe('MapOverviewPane: read-only map title (Phase 17)', () => {
  it('keeps the title visible but read-only and nudges on an edit attempt', () => {
    const onUpdateRootTitle = vi.fn();
    const onReadOnlyEditAttempt = vi.fn();
    render(
      <MapOverviewPane
        {...overviewProps({ onUpdateRootTitle, onReadOnlyEditAttempt, readOnly: true })}
      />,
    );

    const input = screen.getByDisplayValue('Product Manual') as HTMLInputElement;
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute('aria-readonly')).toBe('true');
    expect(input.getAttribute('title')).toBe(t('mapOverview.readOnlyTitle'));

    fireEvent(input, new Event('beforeinput', { bubbles: true, cancelable: true }));
    fireEvent.change(input, { target: { value: 'Product Manual X' } });
    expect(onUpdateRootTitle).not.toHaveBeenCalled();
    expect(onReadOnlyEditAttempt).toHaveBeenCalled();
  });

  it('edits the title normally once the map is checked out', () => {
    const onUpdateRootTitle = vi.fn();
    render(<MapOverviewPane {...overviewProps({ onUpdateRootTitle })} />);

    const input = screen.getByDisplayValue('Product Manual') as HTMLInputElement;
    expect(input.readOnly).toBe(false);
    fireEvent.change(input, { target: { value: 'Release Manual' } });
    expect(onUpdateRootTitle).toHaveBeenCalledWith(MAP_PATH, 'Release Manual');
  });
});

/* -------------------------------------------------------------------------- */
/* MapOverviewPane — header + metric layout (Phase 25 QA)                      */
/* -------------------------------------------------------------------------- */

describe('MapOverviewPane: header and metric layout (Phase 25 QA)', () => {
  const LONG_TITLE = 'Platform reliability handbook';
  const LONG_TITLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map>
  <title>${LONG_TITLE}</title>
  <topicref href="${TOPIC_PATH}" type="topic" />
</map>`;

  it('gives the map title its own full-width row below the badge and actions', () => {
    render(<MapOverviewPane {...overviewProps({ xml: LONG_TITLE_XML })} />);

    const input = screen.getByDisplayValue(LONG_TITLE) as HTMLInputElement;
    const titleBlock = input.parentElement as HTMLElement;
    expect(input.className).toContain('w-full');
    expect(titleBlock.className).toContain('min-w-0');
    // The action buttons stay in the row above, never squeezed into the title column.
    expect(
      titleBlock.contains(screen.getByRole('button', { name: t('mapOverview.openInTree') })),
    ).toBe(false);
    expect(
      titleBlock.contains(screen.getByRole('button', { name: t('mapOverview.editSource') })),
    ).toBe(false);
    // The badge/map-path row is a sibling of the title row, so the title gets the full width.
    const header = titleBlock.parentElement as HTMLElement;
    expect(header.className).toContain('border-b');
    expect(header.firstElementChild?.contains(input)).toBe(false);
  });

  it('bottom-aligns the four metric tiles', () => {
    render(<MapOverviewPane {...overviewProps({ xml: LONG_TITLE_XML })} />);

    for (const label of [
      'mapOverview.topNavNodes',
      'mapOverview.totalRefs',
      'mapOverview.submaps',
      'mapOverview.brokenLinks',
    ] as const) {
      const tile = screen.getByText(t(label)).parentElement as HTMLElement;
      expect(tile.className).toContain('justify-between');
    }
  });
});

/* -------------------------------------------------------------------------- */
/* App document bar — map overview hosts LockStatusBar + SaveControls          */
/* -------------------------------------------------------------------------- */

describe('App: document bar in map overview mode (Phase 17)', () => {
  const editability = resolveFileEditability({
    role: WRITER.role,
    userId: WRITER.id,
    filePath: MAP_PATH,
    locks: [],
  });

  function documentBar(showTopicVisual: boolean) {
    return (
      <DocumentBar
        showTopicVisual={showTopicVisual}
        showGuideChip={false}
        showLockStatus
        dirtyCount={0}
        showTopicAssignment={false}
        showDelegateButton={false}
        context={
          <LockStatusBar
            filePath={MAP_PATH}
            editability={editability}
            lock={null}
            busy={false}
            canCheckin={false}
            onCheckout={() => {}}
            onRelease={() => {}}
            onCancelCheckout={() => {}}
            onOpenCheckin={() => {}}
            onForceUnlock={() => {}}
          />
        }
        saveControls={
          <SaveControls
            dirtyCount={0}
            isCurrentDirty={false}
            saving={false}
            onSave={() => {}}
            onResetBaseline={() => {}}
          />
        }
      />
    );
  }

  it('gates on the topic visual pane, not on the whole visual pane', () => {
    expect(
      resolveDocumentBarVisibility({
        showTopicVisual: false,
        showGuideChip: false,
        showLockStatus: true,
        dirtyCount: 0,
        showTopicAssignment: false,
        showDelegateButton: false,
      }),
    ).toBe(true);
    // A topic in visual mode has its own sub-header, so the strip would be a duplicate.
    expect(
      resolveDocumentBarVisibility({
        showTopicVisual: true,
        showGuideChip: false,
        showLockStatus: true,
        dirtyCount: 0,
        showTopicAssignment: false,
        showDelegateButton: false,
      }),
    ).toBe(false);
  });

  it('renders LockStatusBar and SaveControls above the map overview stage', () => {
    render(documentBar(false));
    const bar = screen.getByTestId('document-bar');
    expect(within(bar).getByText(t('lock.state.unlocked'))).toBeTruthy();
    expect(within(bar).getByRole('button', { name: t('lock.checkout') })).toBeTruthy();
    expect(within(bar).getByRole('button', { name: t('common.save') })).toBeTruthy();
  });

  it('renders nothing when the topic visual pane owns the sub-header', () => {
    render(documentBar(true));
    expect(screen.queryByTestId('document-bar')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* FileExplorerPanel — lock badges                                             */
/* -------------------------------------------------------------------------- */

const FILES: WorkspaceFileNode[] = [
  { name: 'maps', path: 'maps', kind: 'directory', children: [
    { name: 'product-manual.ditamap', path: MAP_PATH, kind: 'ditamap' },
  ] },
  { name: 'topics', path: 'topics', kind: 'directory', children: [
    { name: 'intro.dita', path: TOPIC_PATH, kind: 'topic' },
    { name: 'setup.dita', path: 'topics/setup.dita', kind: 'topic' },
  ] },
];

function explorerProps(
  overrides: Partial<ComponentProps<typeof FileExplorerPanel>> = {},
): ComponentProps<typeof FileExplorerPanel> {
  return {
    files: FILES,
    activeTabPath: null,
    activeRootMapPath: MAP_PATH,
    maps: SWITCHER_MAPS,
    topicTitles: {},
    onOpenFile: () => {},
    onActivateMap: () => {},
    onSelectRootMap: () => {},
    onNewTopic: () => {},
    onNewMap: () => {},
    onCreateFolder: () => {},
    onRenameFile: () => {},
    onDeleteFile: () => {},
    ...overrides,
  };
}

describe('FileExplorerPanel: lock badges (Phase 17)', () => {
  it('flags locked maps and topics, distinguishing mine from somebody else’s', () => {
    render(
      <FileExplorerPanel
        {...explorerProps({
          locks: [makeLock(MAP_PATH, OTHER_WRITER), makeLock(TOPIC_PATH, WRITER)],
          currentUserId: WRITER.id,
        })}
      />,
    );

    const badges = screen.getAllByTestId('file-lock-badge');
    expect(badges).toHaveLength(2);
    expect(badges[0]?.getAttribute('data-lock-owner')).toBe('other');
    expect(badges[0]?.getAttribute('title')).toContain(OTHER_WRITER.displayName);
    expect(badges[1]?.getAttribute('data-lock-owner')).toBe('me');
    // `describeLock` phrases my own lock in the second person, so compare its exact wording.
    expect(badges[1]?.getAttribute('title')).toBe(
      describeLock(makeLock(TOPIC_PATH, WRITER), WRITER.id),
    );
  });

  it('renders no badge without lock plumbing or for unlocked files', () => {
    const { unmount } = render(<FileExplorerPanel {...explorerProps()} />);
    expect(screen.queryByTestId('file-lock-badge')).toBeNull();
    unmount();

    render(
      <FileExplorerPanel
        {...explorerProps({ locks: [makeLock(MAP_PATH, OTHER_WRITER)], currentUserId: WRITER.id })}
      />,
    );
    expect(screen.getAllByTestId('file-lock-badge')).toHaveLength(1);
  });
});
