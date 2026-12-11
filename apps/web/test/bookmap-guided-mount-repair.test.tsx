// @vitest-environment jsdom
/**
 * Guided Bookmap authoring (bookmap-error-prevention §3/§4.3/§5).
 *
 * The chapterless `<bookmap>` is the single largest source of invalid DITA XML a visual editor can
 * produce: `<topicref>` / `<mapref>` are illegal direct children, `<frontmatter>` / `<backmatter>`
 * are cardinality-limited, `(appendices | appendix*)` is exclusive and the twelve OASIS `EMPTY`
 * elements (`<toc>`, `<indexlist>`, …) accept nothing at all. These tests pin the UI half of the
 * prevention work: the mount dialogs must propose a legal placement, the tree must explain and
 * repair structural problems, and drag-and-drop planning must refuse invalid targets.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import {
  buildCompositeMapTree,
  planMapNodeMove,
  type CompositeMapTreeNode,
  type MapBufferState,
} from '../src/map-tree/map-tree-utils';
import { createMapTreeNodeRenderer } from '../src/map-tree/MapTreeNodeRenderer';
import { MapNodeContextMenu, type MapNodeMenuTarget } from '../src/map-tree/MapNodeContextMenu';
import { MapTreePanel } from '../src/map-tree/MapTreePanel';
import { MountExistingDialog } from '../src/map-tree/MountExistingDialog';
import { NewKeyDialog } from '../src/components/NewKeyDialog';
import { NewTopicDialog } from '../src/components/NewTopicDialog';
import { useEditorStore } from '../src/store/editor-store';
import { t } from '../src/i18n/index.js';
import {
  DITA_BOOKMAP_EMPTY_TAGS,
  canMapNodeAcceptChild,
  checkMapChildInsertion,
  formatStructureIssue,
  isMapEmptyElement,
  repairBookmapStructure,
  tryParseDitaMap,
} from '@dita/core';
import type { NodeRendererProps } from 'react-arborist';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const ROOT_MAP = 'maps/root.ditamap';
const BOOKMAP = 'maps/book.ditamap';
const BOOK2 = 'maps/book2.ditamap';
const TOPIC = 'topics/intro.dita';

const BOOKMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="book">
  <booktitle>
    <mainbooktitle>产品手册</mainbooktitle>
  </booktitle>
  <chapter href="${TOPIC}" navtitle="第一章"/>
</bookmap>
`;

const BROKEN_BOOKMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="book">
  <booktitle>
    <mainbooktitle>产品手册</mainbooktitle>
  </booktitle>
  <topicref href="${TOPIC}"/>
</bookmap>
`;

const TOPIC_TITLES: Record<string, string> = {
  'topics/intro.dita': 'Introduction',
  'topics/setup.dita': 'Setup',
  'topics/usage.dita': 'Usage',
  'maps/appendix.ditamap': 'Appendix Map',
};

const BOOKMAP_TREE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="book">
  <booktitle><mainbooktitle>Book</mainbooktitle></booktitle>
  <frontmatter><bookabstract/></frontmatter>
  <chapter href="c1.dita" navtitle="C1"/>
  <chapter href="c2.dita" navtitle="C2"/>
  <booklists><toc/></booklists>
  <appendices><appendix href="ap.dita"/></appendices>
</bookmap>
`;

const BOOK2_TREE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="book2">
  <booktitle><mainbooktitle>Book 2</mainbooktitle></booktitle>
  <frontmatter><bookabstract/></frontmatter>
  <chapter href="x.dita" navtitle="X"/>
  <appendix href="extra.dita" navtitle="Extra"/>
</bookmap>
`;

const COMPOSITE_ROOT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="root">
  <title>Root</title>
  <topicref href="a.dita"/>
  <mapref href="book.ditamap"/>
  <mapref href="book2.ditamap"/>
</map>
`;

function makeBuffer(path: string, xml: string): MapBufferState {
  const res = tryParseDitaMap(xml);
  return {
    path,
    baselineXml: xml,
    xml,
    undoStack: [],
    redoStack: [],
    xmlError: null,
    ...(res.ok ? { parsed: res.parsed } : {}),
  };
}

/** Recursively find the first node with `tagName` (optionally inside `parent`). */
function findNode(
  nodes: readonly CompositeMapTreeNode[],
  tagName: string,
): CompositeMapTreeNode | undefined {
  for (const node of nodes) {
    if (node.tagName === tagName) return node;
    const hit = node.children ? findNode(node.children, tagName) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

/** Emulate the native `<dialog>` imperative API jsdom does not implement. */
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

afterEach(() => {
  cleanup();
});

/* -------------------------------------------------------------------------- */
/* Kernel guarantees relied on by the UI                                       */
/* -------------------------------------------------------------------------- */

describe('@dita/core bookmap guardrails used by the UI', () => {
  it('treats every OASIS EMPTY tag as childless and refuses <topicref> inside <booklists>', () => {
    for (const tag of DITA_BOOKMAP_EMPTY_TAGS) {
      expect(isMapEmptyElement(tag), tag).toBe(true);
      expect(canMapNodeAcceptChild(tag, 'topicref', 'bookmap'), tag).toBe(false);
    }
    expect(canMapNodeAcceptChild('booklists', 'topicref', 'bookmap')).toBe(false);
    expect(canMapNodeAcceptChild('chapter', 'topicref', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('bookmap', 'topicref', 'bookmap')).toBe(false);
  });

  it('rejects a direct <topicref> under <bookmap> with an explainable issue', () => {
    const check = checkMapChildInsertion(BROKEN_BOOKMAP_XML, null, 'topicref');
    expect(check.ok).toBe(false);
    expect(formatStructureIssue(check.issue!, 'zh-CN')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* MountExistingDialog — bookmap root placement                                */
/* -------------------------------------------------------------------------- */

describe('MountExistingDialog bookmap mount targets', () => {
  const AVAILABLE = [BOOKMAP, 'topics/setup.dita', 'topics/usage.dita', 'maps/appendix.ditamap'];
  const CONTAINERS = [{ label: '第一章', tagName: 'chapter', parentPath: [1] }];

  function renderDialog(overrides: Partial<ComponentProps<typeof MountExistingDialog>> = {}) {
    const onConfirmBatch = vi.fn();
    const onConfirm = vi.fn();
    render(
      <MountExistingDialog
        open
        mapPath={BOOKMAP}
        parentLabel="Root"
        availableFiles={AVAILABLE}
        topicTitles={TOPIC_TITLES}
        mountedFiles={new Set()}
        onClose={() => {}}
        onConfirm={onConfirm}
        onConfirmBatch={onConfirmBatch}
        mapKind="bookmap"
        parentTag="bookmap"
        targetContainers={CONTAINERS}
        {...overrides}
      />,
    );
    return { onConfirmBatch, onConfirm };
  }

  it('defaults to the existing <chapter> when only topics are selected', () => {
    const { onConfirmBatch } = renderDialog();

    expect(screen.getByTestId('mount-bookmap-target')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mount-existing-topics/setup.dita'));

    const chapterRadio = screen.getByTestId('mount-target-container-chapter') as HTMLInputElement;
    expect(chapterRadio.checked).toBe(true);
    // Without sub-maps a top-level <chapter> mount is legal.
    expect((screen.getByTestId('mount-target-root-chapter') as HTMLInputElement).disabled).toBe(
      false,
    );

    fireEvent.click(screen.getByTestId('mount-dialog-submit'));
    expect(onConfirmBatch).toHaveBeenCalledTimes(1);
    expect(onConfirmBatch.mock.calls[0]?.[1]).toEqual({ targetParentPath: [1] });
  });

  it('forces a new <chapter> wrapper for a mixed selection and keeps the edited title', () => {
    const { onConfirmBatch } = renderDialog();

    fireEvent.click(screen.getByTestId('mount-existing-topics/setup.dita'));
    fireEvent.click(screen.getByTestId('mount-existing-maps/appendix.ditamap'));

    // `<mapref>` can never be a direct child of `<bookmap>`, so both root mounts are disabled.
    expect((screen.getByTestId('mount-target-root-chapter') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('mount-target-root-appendix') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId('mount-bookmap-submap-hint')).toBeTruthy();
    expect((screen.getByTestId('mount-target-new-chapter') as HTMLInputElement).checked).toBe(true);

    const titleInput = screen.getByTestId('mount-new-chapter-title') as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: '新的一章' } });

    fireEvent.click(screen.getByTestId('mount-dialog-submit'));
    expect(onConfirmBatch.mock.calls[0]?.[1]).toEqual({ wrapInNewChapterTitle: '新的一章' });
  });

  it('disables the top-level <appendix> when <appendices> already exists', () => {
    renderDialog({ allowRootAppendix: false });

    fireEvent.click(screen.getByTestId('mount-existing-topics/setup.dita'));
    expect((screen.getByTestId('mount-target-root-appendix') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId('mount-bookmap-appendix-hint').textContent).toContain(
      t('mountDialog.appendixUnavailable'),
    );
  });

  it('keeps the plain-map callback contract untouched', () => {
    const { onConfirmBatch } = renderDialog({ mapKind: 'map', parentTag: 'map' });

    expect(screen.queryByTestId('mount-bookmap-target')).toBeNull();
    fireEvent.click(screen.getByTestId('mount-existing-topics/setup.dita'));
    fireEvent.click(screen.getByTestId('mount-dialog-submit'));

    expect(onConfirmBatch).toHaveBeenCalledTimes(1);
    expect(onConfirmBatch.mock.calls[0]).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* NewTopicDialog — bookmap root placement                                     */
/* -------------------------------------------------------------------------- */

describe('NewTopicDialog bookmap mount targets', () => {
  function renderDialog(overrides: Record<string, unknown> = {}) {
    const onCreate = vi.fn();
    render(
      <NewTopicDialog
        open
        mountContext={{
          mapPath: BOOKMAP,
          parentLabel: 'Root',
          defaultDir: 'maps/topics',
          defaultTagName: 'chapter',
          parentPath: null,
          mapKind: 'bookmap',
          parentTag: 'bookmap',
          allowedMountTags: ['chapter', 'appendix'],
          targetContainers: [{ label: '第一章', tagName: 'chapter', parentPath: [1] }],
          ...overrides,
        }}
        onClose={() => {}}
        onCreate={onCreate}
      />,
    );
    return onCreate;
  }

  it('defaults to a top-level <chapter> on a bookmap root', () => {
    const onCreate = renderDialog();

    expect((screen.getByTestId('new-topic-root-chapter') as HTMLInputElement).checked).toBe(true);
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);

    const args = onCreate.mock.calls[0] as unknown[];
    expect(args[5]).toBe('chapter');
    expect(args[6]).toBeNull();
  });

  it('switches to an existing container and mounts a plain <topicref>', () => {
    const onCreate = renderDialog();

    fireEvent.click(screen.getByTestId('new-topic-container-chapter'));
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);

    const args = onCreate.mock.calls[0] as unknown[];
    expect(args[5]).toBe('topicref');
    expect(args[6]).toEqual([1]);
  });

  it('honours <appendices> exclusivity by only offering <chapter>', () => {
    const onCreate = renderDialog({ allowedMountTags: ['chapter'] });

    expect(screen.queryByTestId('new-topic-root-appendix')).toBeNull();
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect((onCreate.mock.calls[0] as unknown[])[5]).toBe('chapter');
  });

  it('keeps the legacy mount-tag select for a plain map', () => {
    renderDialog({ mapKind: 'map', parentTag: 'map', allowedMountTags: undefined, targetContainers: undefined });

    expect(screen.queryByTestId('new-topic-bookmap-target')).toBeNull();
    expect(document.querySelector('#new-topic-mount-tag')).not.toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* NewKeyDialog + store routing into <frontmatter>                             */
/* -------------------------------------------------------------------------- */

describe('NewKeyDialog bookmap frontmatter hint', () => {
  it('explains the OASIS <frontmatter> placement for a bookmap root', () => {
    render(
      <NewKeyDialog
        open
        context={{ mapPath: BOOKMAP, parentPath: null, parentLabel: 'Product Manual' }}
        availableMaps={[BOOKMAP]}
        availableFiles={[TOPIC]}
        topicTitles={TOPIC_TITLES}
        keyspace={null}
        targetMapKind="bookmap"
        onClose={() => {}}
        onCreate={async () => ({ ok: true })}
      />,
    );

    expect(screen.getByTestId('new-key-bookmap-frontmatter-hint').textContent).toContain(
      t('newKey.bookmapFrontmatterHint'),
    );
  });

  it('hides the hint for a plain map root', () => {
    render(
      <NewKeyDialog
        open
        context={{ mapPath: ROOT_MAP, parentPath: null, parentLabel: 'Root' }}
        availableMaps={[ROOT_MAP]}
        availableFiles={[TOPIC]}
        topicTitles={TOPIC_TITLES}
        keyspace={null}
        targetMapKind="map"
        onClose={() => {}}
        onCreate={async () => ({ ok: true })}
      />,
    );

    expect(screen.queryByTestId('new-key-bookmap-frontmatter-hint')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Store guardrails                                                            */
/* -------------------------------------------------------------------------- */

describe('store bookmap guardrails', () => {
  function seed(xml = BOOKMAP_XML) {
    useEditorStore.setState({
      workspaceMode: 'memory',
      mapBuffers: { [BOOKMAP]: makeBuffer(BOOKMAP, xml) },
      memoryFiles: { [BOOKMAP]: xml, [TOPIC]: '<topic/>' },
      topicTitles: TOPIC_TITLES,
      fileSet: new Set([BOOKMAP, TOPIC, 'topics/setup.dita']),
      activeRootMapPath: BOOKMAP,
      selectedMapNode: null,
      openTabs: [],
      activeTabPath: null,
      statusMessage: '',
      alert: null,
    });
  }

  beforeEach(() => {
    seed();
  });

  /**
   * P1 Browser QA: editing a `.ditamap` / `<bookmap>` in Source mode used to refresh only the
   * keyspace, so the Problems panel kept showing the diagnostics from before the edit. The 400ms
   * semantics debounce must now also refresh diagnostics — including for a malformed mid-keystroke
   * buffer, whose XML syntax error has to surface reactively.
   */
  it('refreshes Problems-panel diagnostics after a bookmap source edit (memory mode)', async () => {
    vi.useFakeTimers();
    const originalDiagnostics = useEditorStore.getState().refreshDiagnostics;
    const originalSemantics = useEditorStore.getState().refreshSemantics;
    const diagnosticsSpy = vi.fn(async () => {});
    const semanticsSpy = vi.fn(async () => {});
    try {
      useEditorStore.setState({
        refreshDiagnostics: diagnosticsSpy,
        refreshSemantics: semanticsSpy,
        activeTabPath: BOOKMAP,
        openTabs: [
          {
            path: BOOKMAP,
            fileName: 'book.ditamap',
            title: 'Book',
            kind: 'ditamap',
            docType: 'bookmap',
            baselineXml: BOOKMAP_XML,
            xml: BOOKMAP_XML,
            mode: 'source',
            xmlError: null,
            switchBlockedReason: null,
            visualReloadToken: 0,
          },
        ],
      });

      // Valid edit: both keyspace and diagnostics refresh once, after the debounce.
      useEditorStore
        .getState()
        .updateXmlFromSource(BOOKMAP_XML.replace('第一章', '第二章'));
      expect(diagnosticsSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(400);
      expect(semanticsSpy).toHaveBeenCalledTimes(1);
      expect(diagnosticsSpy).toHaveBeenCalledTimes(1);

      // Malformed edit (duplicated XML declaration): the syntax error must still reach Problems.
      diagnosticsSpy.mockClear();
      semanticsSpy.mockClear();
      useEditorStore
        .getState()
        .updateXmlFromSource(BOOKMAP_XML.replace(/^<\?xml[^>]*\?>\n/, (decl) => `${decl}\n${decl}\n`));
      expect(useEditorStore.getState().mapBuffers[BOOKMAP]?.xmlError).not.toBeNull();
      await vi.advanceTimersByTimeAsync(400);
      expect(semanticsSpy).toHaveBeenCalledTimes(1);
      expect(diagnosticsSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      useEditorStore.setState({
        refreshDiagnostics: originalDiagnostics,
        refreshSemantics: originalSemantics,
      });
    }
  });

  it('routes a root <keydef> into <frontmatter> in one undoable edit', async () => {
    const res = await useEditorStore.getState().createMapKey({
      mapPath: BOOKMAP,
      parentPath: null,
      keyName: 'prod_name',
      bindingKind: 'text',
      textValue: 'Widget',
    });

    expect(res.ok).toBe(true);
    const buf = useEditorStore.getState().mapBuffers[BOOKMAP]!;
    expect(buf.undoStack).toHaveLength(1);
    expect(buf.xml).toContain('<frontmatter>');
    expect(buf.xml).toContain('<keydef keys="prod_name"');
    // OASIS order: <frontmatter> sits before the first <chapter>.
    expect(buf.xml.indexOf('<frontmatter>')).toBeLessThan(buf.xml.indexOf('<chapter'));
  });

  it('mounts a batch inside a fresh <chapter> as a single undo step', async () => {
    await useEditorStore.getState().mountExistingFilesInMap({
      mapPath: BOOKMAP,
      parentPath: null,
      items: [
        { targetFilePath: 'topics/setup.dita', tagName: 'topicref' },
        { targetFilePath: 'topics/usage.dita', tagName: 'topicref' },
      ],
      wrapInNewChapterTitle: '新章节',
    });

    const buf = useEditorStore.getState().mapBuffers[BOOKMAP]!;
    expect(buf.undoStack).toHaveLength(1);
    expect(buf.xml).toContain('<chapter navtitle="新章节">');
    expect(buf.xml).toContain('href="../topics/setup.dita"');
    expect(buf.xml).toContain('href="../topics/usage.dita"');
    // The new chapter must be a sibling of the existing one, never nested inside it.
    expect(buf.xml).not.toContain('<chapter href="../topics/intro.dita" navtitle="第一章">\n    <chapter');
  });

  it('mounts .dita topics directly as <appendix> via rootMountTag', async () => {
    await useEditorStore.getState().mountExistingFilesInMap({
      mapPath: BOOKMAP,
      parentPath: null,
      items: [{ targetFilePath: 'topics/setup.dita', tagName: 'topicref' }],
      rootMountTag: 'appendix',
    });

    const buf = useEditorStore.getState().mapBuffers[BOOKMAP]!;
    expect(buf.xml).toContain('<appendix');
    expect(buf.xml).not.toContain('<topicref');
  });

  it('upgrades a stray <topicref> root mount to <chapter> (never writes invalid XML)', async () => {
    await useEditorStore.getState().createTopicAndMountInMap({
      mapPath: BOOKMAP,
      parentPath: null,
      tagName: 'topicref',
      topicType: 'concept',
      id: 'new_chapter',
      title: 'New Topic',
      lang: 'zh-CN',
      targetDir: 'maps/topics',
    });

    const buf = useEditorStore.getState().mapBuffers[BOOKMAP]!;
    expect(checkMapChildInsertion(buf.xml, null, 'topicref').ok).toBe(false);
    expect(buf.xml).toContain('<chapter');
  });

  it('refuses to insert a duplicate <frontmatter> and explains why', async () => {
    seed(BOOKMAP_TREE_XML);
    await useEditorStore.getState().insertMapStructureNode({
      mapPath: BOOKMAP,
      parentPath: null,
      tagName: 'frontmatter',
    });

    const state = useEditorStore.getState();
    // Nothing was written: no undo step, byte-identical XML.
    expect(state.mapBuffers[BOOKMAP]!.xml).toBe(BOOKMAP_TREE_XML);
    expect(state.mapBuffers[BOOKMAP]!.undoStack).toHaveLength(0);
    expect(state.statusMessage).toBe(
      t('mapTree.insertBlocked', {
        tag: 'frontmatter',
        reason: formatStructureIssue(
          { code: 'child-cardinality', parentTag: 'bookmap', childTag: 'frontmatter' },
          'zh-CN',
        ),
      }),
    );
  });

  it('repairs a broken bookmap in one undoable edit with a localized summary', async () => {
    seed(BROKEN_BOOKMAP_XML);
    const expected = repairBookmapStructure(BROKEN_BOOKMAP_XML, {
      wrappedChapterTitle: t('bookmap.repair.defaultChapterTitle'),
    });
    expect(expected.changed).toBe(true);

    await useEditorStore.getState().repairMapStructure(BOOKMAP);

    const state = useEditorStore.getState();
    expect(state.mapBuffers[BOOKMAP]!.undoStack).toHaveLength(1);
    expect(state.mapBuffers[BOOKMAP]!.xml).toBe(expected.xml);
    expect(state.statusMessage).toBe(
      t('bookmap.repair.summary', {
        count: expected.actions.length,
        remaining: expected.remainingIssues.length,
      }),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Map Tree: structure banner, one-click repair, guided group menu             */
/* -------------------------------------------------------------------------- */

describe('MapTreePanel bookmap structure banner', () => {
  function mapTreeProps(
    overrides: Partial<ComponentProps<typeof MapTreePanel>> = {},
  ): ComponentProps<typeof MapTreePanel> {
    return {
      rootMapPath: BOOKMAP,
      mapBuffers: { [BOOKMAP]: makeBuffer(BOOKMAP, BROKEN_BOOKMAP_XML) },
      fileSet: new Set<string>([TOPIC]),
      topicTitles: TOPIC_TITLES,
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
      keyCount: 0,
      keyspaceSlot: null,
      ...overrides,
    };
  }

  it('shows the structure warning with a one-click fix and a source jump', () => {
    const onRepairStructure = vi.fn();
    const onJumpToSource = vi.fn();
    render(
      <MapTreePanel
        {...mapTreeProps({
          onRepairStructure,
          onJumpToSource,
        })}
      />,
    );

    const banner = screen.getByTestId('map-structure-error-banner');
    expect(banner.textContent).toContain(t('mapTree.structureBannerSummary', { count: 1 }));

    fireEvent.click(screen.getByTestId('map-structure-auto-fix'));
    expect(onRepairStructure).toHaveBeenCalledWith(BOOKMAP);

    fireEvent.click(screen.getByTestId('map-structure-open-source'));
    expect(onJumpToSource).toHaveBeenCalledWith(BOOKMAP, expect.any(Number));
  });

  it('hides the banner for a structurally valid bookmap', () => {
    render(
      <MapTreePanel
        {...mapTreeProps({
          mapBuffers: { [BOOKMAP]: makeBuffer(BOOKMAP, BOOKMAP_XML) },
        })}
      />,
    );

    expect(screen.queryByTestId('map-structure-error-banner')).toBeNull();
  });

  /**
   * P1 Browser QA regression: a duplicated `<?xml ...?>` declaration (bad paste, AI splice, or a
   * half-typed Source buffer) used to throw inside the `bookmapRepairNeeded` `useMemo` and take the
   * whole panel down. It must instead render the parse-error banner and no repair offer.
   */
  it('renders a malformed bookmap buffer as a parse-error banner without throwing', () => {
    const MALFORMED = `<?xml version="1.0" encoding="UTF-8"?>\n<?xml version="1.0" encoding="UTF-8"?>\n<bookmap id="book">\n  <booktitle><mainbooktitle>B</mainbooktitle></booktitle>\n  <topicref href="${TOPIC}"/>\n</bookmap>\n`;
    const failed = tryParseDitaMap(MALFORMED);
    expect(failed.ok).toBe(false);

    expect(() =>
      render(
        <MapTreePanel
          {...mapTreeProps({
            mapBuffers: {
              [BOOKMAP]: {
                path: BOOKMAP,
                baselineXml: MALFORMED,
                xml: MALFORMED,
                undoStack: [],
                redoStack: [],
                xmlError: failed.ok ? null : failed.error,
              },
            },
          })}
        />,
      ),
    ).not.toThrow();

    expect(screen.getByText(t('mapTree.parseFailed'))).toBeTruthy();
    expect(screen.queryByTestId('map-structure-error-banner')).toBeNull();
    expect(screen.queryByTestId('map-structure-auto-fix')).toBeNull();
  });

  it('keeps the repair action behind the map lock state', () => {
    render(
      <MapTreePanel
        {...mapTreeProps({
          onRepairStructure: vi.fn(),
          locks: [],
          currentUser: {
            id: 'user-viewer',
            displayName: 'Vic Viewer',
            initials: 'VV',
            role: 'viewer',
            color: '#2563eb',
          },
          dirtyPaths: new Set<string>(),
          lockBusy: false,
          onCheckoutMap: () => {},
          onCheckinMap: () => {},
          onCancelMapCheckout: () => {},
          onReleaseMapLock: () => {},
          onForceUnlockMap: () => {},
        })}
      />,
    );

    expect((screen.getByTestId('map-structure-auto-fix') as HTMLButtonElement).disabled).toBe(true);
  });

  it('disables already-present and exclusive bookmap root tags with a hint', () => {
    render(
      <MapTreePanel
        {...mapTreeProps({
          mapBuffers: { [BOOKMAP]: makeBuffer(BOOKMAP, BOOKMAP_TREE_XML) },
        })}
      />,
    );

    const frontmatter = screen.getByTestId('map-root-add-frontmatter') as HTMLButtonElement;
    const backmatter = screen.getByTestId('map-root-add-backmatter') as HTMLButtonElement;
    const chapter = screen.getByTestId('map-root-add-chapter') as HTMLButtonElement;
    // `<appendices>` already exists, so a second one (and a direct `<appendix>`) is illegal.
    const appendices = screen.getByTestId('map-root-add-appendices') as HTMLButtonElement;
    const appendix = screen.getByTestId('map-root-add-appendix') as HTMLButtonElement;

    expect(frontmatter.disabled).toBe(true);
    expect(backmatter.disabled).toBe(false);
    expect(frontmatter.getAttribute('title')).toBeTruthy();
    expect(chapter.disabled).toBe(false);
    expect(appendices.disabled).toBe(true);
    expect(appendix.disabled).toBe(true);
    // Every tag stays visible so the book structure remains discoverable.
    expect(screen.getByTestId('map-root-add-part')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Map Tree rows + context menu: EMPTY / <booklists> are not mountable        */
/* -------------------------------------------------------------------------- */

describe('Map Tree guided row actions', () => {
  const tree = buildCompositeMapTree(
    BOOKMAP,
    { [BOOKMAP]: { xml: BOOKMAP_TREE_XML } },
    new Set([BOOKMAP, 'c1.dita', 'c2.dita', 'ap.dita']),
    {},
  );
  const chapterNode = findNode(tree.nodes, 'chapter')!;
  const booklistsNode = findNode(tree.nodes, 'booklists')!;
  const tocNode = findNode(tree.nodes, 'toc')!;

  function rowProps(data: CompositeMapTreeNode): NodeRendererProps<CompositeMapTreeNode> {
    return {
      node: {
        data,
        isSelected: false,
        isOpen: true,
        isLeaf: !data.children?.length,
        willReceiveDrop: false,
        toggle: () => undefined,
        select: () => undefined,
        open: () => undefined,
        close: () => undefined,
        focus: () => undefined,
      },
      style: {},
      dragHandle: null,
      tree: {},
      index: 0,
      path: [0],
    } as unknown as NodeRendererProps<CompositeMapTreeNode>;
  }

  function renderRow(data: CompositeMapTreeNode, structureIssueByNode?: Record<string, string>) {
    const Renderer = createMapTreeNodeRenderer({
      onOpenTarget: () => undefined,
      onOpenContextMenu: () => undefined,
      onOpenTargetFix: () => undefined,
      onQuickAddChildTopic: () => undefined,
      mapKind: 'bookmap',
      mapKindByPath: { [BOOKMAP]: 'bookmap' },
      ...(structureIssueByNode ? { structureIssueByNode } : {}),
    });
    render(<Renderer {...rowProps(data)} />);
  }

  it('never offers the hover quick-add on <toc> or <booklists>', () => {
    renderRow(tocNode);
    expect(screen.queryByTestId('map-row-quick-add')).toBeNull();
    cleanup();

    renderRow(booklistsNode);
    expect(screen.queryByTestId('map-row-quick-add')).toBeNull();
    cleanup();

    renderRow(chapterNode);
    expect(screen.getByTestId('map-row-quick-add')).toBeTruthy();
  });

  it('badges a row that carries a structure issue', () => {
    renderRow(tocNode, { [`${BOOKMAP}#${tocNode.elementPath.join('.')}`]: '结构问题示例' });

    const badge = screen.getByTestId('map-structure-badge');
    expect(badge.getAttribute('title')).toContain('结构问题示例');
  });

  function menuProps(
    node: CompositeMapTreeNode,
    overrides: Partial<ComponentProps<typeof MapNodeContextMenu>> = {},
  ): ComponentProps<typeof MapNodeContextMenu> {
    const target: MapNodeMenuTarget = {
      node,
      x: 10,
      y: 20,
      openedByKeyboard: false,
      restoreEl: null,
    };
    return {
      target,
      onClose: () => {},
      onOpenTarget: () => {},
      onViewSource: () => {},
      onCreateChildTopic: () => {},
      onMountExisting: () => {},
      onImportTopics: () => {},
      onInsertStructure: () => {},
      onInspectNode: () => {},
      onRemoveNode: () => {},
      mapKind: 'bookmap',
      ownerMapKind: 'bookmap',
      ownerMapXml: BOOKMAP_TREE_XML,
      ...overrides,
    };
  }

  it('disables the three mount verbs on <toc> and <booklists>', () => {
    for (const node of [tocNode, booklistsNode]) {
      render(<MapNodeContextMenu {...menuProps(node)} />);
      expect((screen.getByTestId('map-menu-create-child') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('map-menu-mount-existing') as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect((screen.getByTestId('map-menu-import-topics') as HTMLButtonElement).disabled).toBe(
        true,
      );
      // No `<topicref>` insertion item: neither an EMPTY element nor `<booklists>` can host one.
      expect(screen.queryByTestId('map-menu-add-topicref')).toBeNull();
      cleanup();
    }
  });

  it('enables the mount verbs on a <chapter> and only offers legal children', () => {
    render(<MapNodeContextMenu {...menuProps(chapterNode)} />);

    expect((screen.getByTestId('map-menu-create-child') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('map-menu-mount-existing') as HTMLButtonElement).disabled).toBe(
      false,
    );
    // A `<chapter>` cannot host a second `<frontmatter>`; the guided list omits it entirely.
    expect(screen.queryByTestId('map-menu-add-frontmatter')).toBeNull();
    expect(screen.getByTestId('map-menu-add-topicref')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* planMapNodeMove — destination-map content model                             */
/* -------------------------------------------------------------------------- */

describe('planMapNodeMove bookmap validation', () => {
  const buffers = {
    [ROOT_MAP]: { xml: COMPOSITE_ROOT_XML },
    [BOOKMAP]: { xml: BOOKMAP_TREE_XML },
    [BOOK2]: { xml: BOOK2_TREE_XML },
  };
  const fileSet = new Set([
    ROOT_MAP,
    BOOKMAP,
    BOOK2,
    'a.dita',
    'c1.dita',
    'c2.dita',
    'x.dita',
    'extra.dita',
    'ap.dita',
  ]);
  const tree = buildCompositeMapTree(ROOT_MAP, buffers, fileSet, {});
  const rootTopicref = findNode(tree.nodes, 'topicref')!;
  const bookRef = tree.nodes.find((n) => n.resolvedTargetPath === BOOKMAP)!;
  const book2Ref = tree.nodes.find((n) => n.resolvedTargetPath === BOOK2)!;
  const bookChapter = findNode(bookRef.children ?? [], 'chapter')!;
  const bookToc = findNode(bookRef.children ?? [], 'toc')!;
  const book2Frontmatter = findNode(book2Ref.children ?? [], 'frontmatter')!;
  const book2Appendix = findNode(book2Ref.children ?? [], 'appendix')!;

  it('blocks a <topicref> mounted directly into a <bookmap> root', () => {
    const plan = planMapNodeMove({
      rootMapPath: ROOT_MAP,
      dragNodes: [rootTopicref],
      targetParentNode: bookRef,
      targetIndex: 0,
      mapBuffers: buffers,
    });

    expect(plan.ok).toBe(false);
    expect(plan.updates).toEqual([]);
    // The kernel reports the real allowed child list, so cite exactly that issue.
    const rootIssue = checkMapChildInsertion(buffers[BOOKMAP]!.xml, null, 'topicref').issue!;
    expect(rootIssue.expectedTags?.length).toBeGreaterThan(0);
    expect(plan.reason).toBe(formatStructureIssue(rootIssue, 'zh-CN'));
  });

  it('blocks a drop onto an OASIS EMPTY element', () => {
    const plan = planMapNodeMove({
      rootMapPath: ROOT_MAP,
      dragNodes: [rootTopicref],
      targetParentNode: bookToc,
      targetIndex: 0,
      mapBuffers: buffers,
    });

    expect(plan.ok).toBe(false);
    expect(plan.updates).toEqual([]);
    expect(plan.reason).toBeTruthy();
  });

  it('blocks a second <frontmatter> (cardinality) across maps', () => {
    const plan = planMapNodeMove({
      rootMapPath: ROOT_MAP,
      dragNodes: [book2Frontmatter],
      targetParentNode: bookRef,
      targetIndex: 0,
      mapBuffers: buffers,
    });

    expect(plan.ok).toBe(false);
    expect(plan.reason).toBe(
      formatStructureIssue(
        { code: 'child-cardinality', parentTag: 'bookmap', childTag: 'frontmatter' },
        'zh-CN',
      ),
    );
  });

  it('blocks an <appendix> when the book already owns <appendices> (exclusive slot)', () => {
    const plan = planMapNodeMove({
      rootMapPath: ROOT_MAP,
      dragNodes: [book2Appendix],
      targetParentNode: bookRef,
      targetIndex: 0,
      mapBuffers: buffers,
    });

    const kernelCheck = checkMapChildInsertion(BOOKMAP_TREE_XML, null, 'appendix');
    expect(kernelCheck.ok).toBe(false);
    expect(kernelCheck.issue?.code).toBe('slot-exclusive');
    expect(plan.ok).toBe(false);
    expect(plan.reason).toBe(formatStructureIssue(kernelCheck.issue!, 'zh-CN'));
  });

  it('allows a same-slot <chapter> reorder inside the same parent', () => {
    const chapters = (bookRef.children ?? []).filter((n) => n.tagName === 'chapter');
    expect(chapters).toHaveLength(2);

    const plan = planMapNodeMove({
      rootMapPath: ROOT_MAP,
      dragNodes: [chapters[0]!],
      // Dropping on the submap root re-parents into the bookmap root itself (`parentPath: null`).
      targetParentNode: bookRef,
      targetIndex: 4,
      mapBuffers: buffers,
    });

    // Reordering inside the same parent is never blocked by cardinality / exclusivity.
    expect(plan.ok).toBe(true);
    expect(plan.reason).toBeUndefined();
    const update = plan.updates.find((upd) => upd.mapPath === BOOKMAP);
    expect(update).toBeTruthy();
    expect(update!.xml.indexOf('navtitle="C2"')).toBeLessThan(
      update!.xml.indexOf('navtitle="C1"'),
    );
  });

  it('moves a chapter across maps only into a legal parent', () => {
    const plan = planMapNodeMove({
      rootMapPath: ROOT_MAP,
      dragNodes: [bookChapter],
      targetParentNode: null,
      targetIndex: 0,
      mapBuffers: buffers,
    });

    // The composite root is a plain `<map>`, where a `<chapter>` is illegal.
    expect(plan.ok).toBe(false);
    expect(plan.reason).toBeTruthy();
  });
});
