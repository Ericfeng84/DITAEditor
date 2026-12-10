// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MountExistingDialog } from '../src/map-tree/MountExistingDialog';
import { useEditorStore } from '../src/store/editor-store';
import { t } from '../src/i18n/index.js';
import type { MapBufferState } from '../src/map-tree/map-tree-utils';

/**
 * Phase 26 — mounting existing workspace files.
 *
 * Two contracts are covered here: `MountExistingDialog` is a searchable multi-select checklist
 * (mounted badges, unmounted-only filter, select-all/clear, single-vs-batch navtitle), and
 * `mountExistingFilesInMap` applies every selected `<topicref>` / `<mapref>` as ONE map edit so the
 * whole batch is a single undo step.
 */

// jsdom lacks the native dialog imperative API; emulate what the component relies on.
beforeAll(() => {
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  if (typeof proto.showModal !== 'function') {
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    proto.close = function (this: HTMLDialogElement, value?: string) {
      if (!this.hasAttribute('open')) return;
      this.returnValue = value ?? '';
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
    Object.defineProperty(proto, 'open', {
      configurable: true,
      get(this: HTMLDialogElement) {
        return this.hasAttribute('open');
      },
    });
  }
});

afterAll(() => {
  // Leave the prototype patched: other suites (and jsdom) are equally unable to use showModal.
});

const MAP_PATH = 'maps/product-manual.ditamap';
const MAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="manual">
  <title>Product Manual</title>
  <topicref href="../topics/intro.dita" type="topic" id="intro"/>
</map>
`;

const TOPIC_TITLES: Record<string, string> = {
  'topics/intro.dita': 'Introduction',
  'topics/setup.dita': 'Setup',
  'topics/usage.dita': 'Usage',
  'maps/appendix.ditamap': 'Appendix Map',
};

function makeBuffer(xml = MAP_XML): MapBufferState {
  return { path: MAP_PATH, baselineXml: xml, xml: xml, undoStack: [], redoStack: [], xmlError: null };
}

function seedStore() {
  useEditorStore.setState({
    workspaceMode: 'memory',
    mapBuffers: { [MAP_PATH]: makeBuffer() },
    memoryFiles: { [MAP_PATH]: MAP_XML },
    topicTitles: TOPIC_TITLES,
    fileSet: new Set([MAP_PATH, ...Object.keys(TOPIC_TITLES)]),
    activeRootMapPath: null,
    selectedMapNode: null,
    openTabs: [],
    activeTabPath: null,
    statusMessage: '',
    alert: null,
  });
}

describe('mountExistingFilesInMap', () => {
  beforeEach(() => {
    seedStore();
  });

  it('mounts a whole batch as exactly one undoable map edit', async () => {
    await useEditorStore.getState().mountExistingFilesInMap({
      mapPath: MAP_PATH,
      parentPath: [],
      items: [
        { targetFilePath: 'topics/setup.dita', tagName: 'topicref' },
        { targetFilePath: 'topics/usage.dita', tagName: 'topicref' },
        { targetFilePath: 'maps/appendix.ditamap', tagName: 'topicref' },
      ],
    });

    const buf = useEditorStore.getState().mapBuffers[MAP_PATH]!;
    expect(buf.undoStack).toHaveLength(1);
    expect(buf.undoStack[0]).toBe(MAP_XML);

    // Every reference lands in the map, in selection order, with a computed relative href.
    expect(buf.xml.indexOf('../topics/setup.dita')).toBeLessThan(
      buf.xml.indexOf('../topics/usage.dita'),
    );
    expect(buf.xml).toContain('href="appendix.ditamap"');
    // A `.ditamap` target is always a `<mapref>` with `format="ditamap"`, never a topicref.
    expect(buf.xml).toContain('format="ditamap"');
    // Batch mode never invents one navtitle for every file.
    expect(buf.xml).not.toContain('navtitle="Setup"');

    const state = useEditorStore.getState();
    expect(state.statusMessage).toBe(t('status.mountedBatch', { count: 3 }));
    // The inspector follows the last inserted reference.
    expect(state.selectedMapNode?.mapPath).toBe(MAP_PATH);
    expect(state.selectedMapNode?.elementPath?.length).toBeGreaterThan(0);

    // One undo reverts the whole batch.
    state.undoMap(MAP_PATH);
    expect(useEditorStore.getState().mapBuffers[MAP_PATH]!.xml).toBe(MAP_XML);
  });

  it('keeps the single-file wrapper working (topic title becomes the navtitle)', async () => {
    await useEditorStore.getState().mountExistingFileInMap({
      mapPath: MAP_PATH,
      parentPath: [],
      targetFilePath: 'topics/setup.dita',
      tagName: 'topicref',
    });

    const buf = useEditorStore.getState().mapBuffers[MAP_PATH]!;
    expect(buf.undoStack).toHaveLength(1);
    expect(buf.xml).toContain('href="../topics/setup.dita"');
    expect(buf.xml).toContain('navtitle="Setup"');
    expect(useEditorStore.getState().statusMessage).toBe(
      t('status.mounted', { path: 'topics/setup.dita' }),
    );
  });

  it('does nothing for an empty selection', async () => {
    await useEditorStore.getState().mountExistingFilesInMap({
      mapPath: MAP_PATH,
      parentPath: [],
      items: [],
    });
    expect(useEditorStore.getState().mapBuffers[MAP_PATH]!.undoStack).toHaveLength(0);
  });
});

describe('MountExistingDialog', () => {
  const AVAILABLE = [
    MAP_PATH,
    'topics/intro.dita',
    'topics/setup.dita',
    'topics/usage.dita',
    'maps/appendix.ditamap',
  ];

  afterEach(() => {
    cleanup();
  });

  function renderDialog(overrides: Partial<React.ComponentProps<typeof MountExistingDialog>> = {}) {
    const onConfirmBatch = vi.fn();
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <MountExistingDialog
        open
        mapPath={MAP_PATH}
        parentLabel="Root"
        availableFiles={AVAILABLE}
        topicTitles={TOPIC_TITLES}
        mountedFiles={new Set(['topics/intro.dita'])}
        onClose={onClose}
        onConfirm={onConfirm}
        onConfirmBatch={onConfirmBatch}
        {...overrides}
      />,
    );
    return { onConfirmBatch, onConfirm, onClose };
  }

  it('lists mountable files, badges mounted ones and disables submit until something is picked', () => {
    renderDialog();

    // The map itself is never offered as its own child.
    expect(screen.queryByTestId(`mount-existing-${MAP_PATH}`)).toBeNull();
    expect(screen.getByTestId('mount-existing-topics/setup.dita')).not.toBeNull();
    expect(screen.getByTestId('mount-existing-mounted-topics/intro.dita').textContent).toContain(
      t('mountDialog.alreadyMounted'),
    );
    expect((screen.getByTestId('mount-dialog-submit') as HTMLButtonElement).disabled).toBe(true);
  });

  it('filters by title and hides mounted files on demand', () => {
    renderDialog();

    fireEvent.change(screen.getByTestId('mount-dialog-search'), { target: { value: 'usage' } });
    expect(screen.getByTestId('mount-existing-topics/usage.dita')).not.toBeNull();
    expect(screen.queryByTestId('mount-existing-topics/setup.dita')).toBeNull();

    fireEvent.click(screen.getByTestId('mount-dialog-unmounted-only'));
    expect(screen.getByTestId('mount-existing-topics/usage.dita')).not.toBeNull();
    expect(screen.queryByTestId('mount-existing-mounted-topics/intro.dita')).toBeNull();

    fireEvent.change(screen.getByTestId('mount-dialog-search'), { target: { value: 'intro' } });
    expect(screen.queryByTestId('mount-existing-topics/intro.dita')).toBeNull();
    expect(screen.getByText(t('mountDialog.noMatch'))).not.toBeNull();
  });

  it('select-all-visible and clear drive the selected count', () => {
    renderDialog();

    fireEvent.click(screen.getByTestId('mount-dialog-select-all'));
    expect(screen.getByText(t('mountDialog.selectedCount', { count: 4 }))).not.toBeNull();

    fireEvent.click(screen.getByTestId('mount-dialog-clear'));
    expect(screen.getByText(t('mountDialog.selectedCount', { count: 0 }))).not.toBeNull();
  });

  it('emits one batch item per selected file, resolving sub-maps to <mapref>', () => {
    const { onConfirmBatch } = renderDialog();

    fireEvent.click(screen.getByTestId('mount-existing-checkbox-topics/setup.dita'));
    fireEvent.click(screen.getByTestId('mount-existing-checkbox-maps/appendix.ditamap'));

    expect(screen.getByTestId('mount-dialog-submit').textContent).toContain(
      t('mountDialog.submitCount', { count: 2 }),
    );
    fireEvent.click(screen.getByTestId('mount-dialog-submit'));

    expect(onConfirmBatch).toHaveBeenCalledTimes(1);
    expect(onConfirmBatch).toHaveBeenCalledWith([
      { targetFilePath: 'topics/setup.dita', tagName: 'topicref', navtitle: undefined },
      { targetFilePath: 'maps/appendix.ditamap', tagName: 'mapref', navtitle: undefined },
    ]);
  });

  it('prefills and submits a navtitle for a single selection only', () => {
    const { onConfirmBatch } = renderDialog();

    fireEvent.click(screen.getByTestId('mount-existing-checkbox-topics/setup.dita'));
    const navtitle = screen.getByLabelText(t('mountDialog.navtitle')) as HTMLInputElement;
    expect(navtitle.value).toBe('Setup');

    fireEvent.change(navtitle, { target: { value: '  Getting started  ' } });
    fireEvent.click(screen.getByTestId('mount-dialog-submit'));

    expect(onConfirmBatch).toHaveBeenCalledWith([
      { targetFilePath: 'topics/setup.dita', tagName: 'topicref', navtitle: 'Getting started' },
    ]);
  });

  it('locks the tag selector to <mapref> for a selected sub-map', () => {
    renderDialog();

    fireEvent.click(screen.getByTestId('mount-existing-checkbox-maps/appendix.ditamap'));
    const tag = screen.getByLabelText(t('mountDialog.refTag')) as HTMLSelectElement;
    expect(tag.value).toBe('mapref');
    expect(tag.disabled).toBe(true);
    expect(screen.getByText(t('mountDialog.autoTagHint'))).not.toBeNull();
  });

  it('falls back to the legacy single-file callback when no batch handler is wired', () => {
    const { onConfirm } = renderDialog({ onConfirmBatch: undefined });

    fireEvent.click(screen.getByTestId('mount-existing-checkbox-topics/usage.dita'));
    fireEvent.click(screen.getByTestId('mount-dialog-submit'));

    expect(onConfirm).toHaveBeenCalledWith({
      targetFilePath: 'topics/usage.dita',
      tagName: 'topicref',
      // A single selection prefills the navtitle from the topic title.
      navtitle: 'Usage',
    });
  });
});
