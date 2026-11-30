import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tryParseDitaMap } from '@dita/core';
import { useEditorStore } from '../src/store/editor-store';
import {
  buildCompositeMapTree,
  type MapBufferState,
} from '../src/map-tree/map-tree-utils';
import { mapRefTargetsChanged } from '../src/map-tree/map-closure';

vi.mock('@dita/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dita/core')>();
  return {
    ...actual,
    // Spy wrapper that still calls through, so parse counts are observable.
    tryParseDitaMap: vi.fn(actual.tryParseDitaMap),
  };
});

const ROOT = 'root.ditamap';
const SUB = 'maps/sub.ditamap';
const SUB2 = 'maps/sub2.ditamap';

const ROOT_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<map id="root">',
  '  <title>Root Map</title>',
  '  <topicref href="topics/a.dita"/>',
  '</map>',
].join('\n');

const ROOT_XML_WITH_SUB = ROOT_XML.replace(
  '</map>',
  '  <mapref href="maps/sub.ditamap" format="ditamap"/>\n</map>',
);

const ROOT_XML_WITH_TWO_SUBS = ROOT_XML.replace(
  '</map>',
  '  <mapref href="maps/sub.ditamap" format="ditamap"/>\n  <mapref href="maps/sub2.ditamap" format="ditamap"/>\n</map>',
);

const SUB_XML =
  '<?xml version="1.0" encoding="UTF-8"?><map id="sub"><title>Sub Map</title><topicref href="s.dita"/></map>';

const TOPIC_A_XML =
  '<?xml version="1.0" encoding="UTF-8"?><topic id="a"><title>Topic A</title><body><p>x</p></body></topic>';

async function loadMemoryWorkspace() {
  await useEditorStore.getState().importFolderWorkspace('Parse Cache Test', [
    { path: ROOT, content: ROOT_XML },
    { path: 'topics/a.dita', content: TOPIC_A_XML },
  ]);
}

const spyTryParse = vi.mocked(tryParseDitaMap);

function parseCount() {
  return spyTryParse.mock.calls.length;
}

describe('buildCompositeMapTree — parsed cache reuse (P3)', () => {
  beforeEach(() => {
    spyTryParse.mockClear();
  });

  it('uses a buffer-provided parsed tree without re-parsing the XML', () => {
    // Deliberately inconsistent: the cache says one thing, the XML bytes another.
    const staleParsed = tryParseDitaMap(
      '<?xml version="1.0"?><map><title>Cached Title</title><topicref href="cached.dita"/></map>',
    );
    expect(staleParsed.ok).toBe(true);
    const buffers: Record<string, MapBufferState> = {
      [ROOT]: {
        path: ROOT,
        baselineXml: ROOT_XML,
        xml: ROOT_XML,
        undoStack: [],
        redoStack: [],
        xmlError: null,
        parsed: staleParsed.ok ? staleParsed.parsed : undefined,
        contentHash: null,
      },
    };
    const before = parseCount();
    const res = buildCompositeMapTree(ROOT, buffers, new Set([ROOT]), {});
    expect(parseCount()).toBe(before);
    expect(res.parseError).toBeNull();
    expect(res.parsedRoot?.title).toBe('Cached Title');
    expect(res.nodes[0]!.label).toBe('cached.dita');
  });

  it('parses a sub-map referenced by two maprefs exactly once', () => {
    const buffers: Record<string, MapBufferState> = {
      [ROOT]: {
        path: ROOT,
        baselineXml: ROOT_XML_WITH_TWO_SUBS,
        xml: ROOT_XML_WITH_TWO_SUBS,
        undoStack: [],
        redoStack: [],
        xmlError: null,
        contentHash: null,
      },
      [SUB]: {
        path: SUB,
        baselineXml: SUB_XML,
        xml: SUB_XML,
        undoStack: [],
        redoStack: [],
        xmlError: null,
        contentHash: null,
      },
    };
    const fileSet = new Set([ROOT, SUB]);
    const before = parseCount();
    const res = buildCompositeMapTree(ROOT, buffers, fileSet, {});
    // One parse for the root, exactly one for the shared sub-map.
    expect(parseCount()).toBe(before + 2);
    expect(res.parseError).toBeNull();
    const subNode = res.nodes.find((n) => n.isSubmapRef && n.resolvedTargetPath === SUB);
    expect(subNode?.children).toHaveLength(1);
  });

  it('falls back to one parse when no cache exists and reports the parse error', () => {
    const broken = '<map><title>Broken';
    const buffers: Record<string, MapBufferState> = {
      [ROOT]: { path: ROOT, baselineXml: broken, xml: broken, undoStack: [], redoStack: [], xmlError: null },
    };
    const res = buildCompositeMapTree(ROOT, buffers, new Set([ROOT]), {});
    expect(res.parsedRoot).toBeNull();
    expect(res.parseError?.message).toBe('unclosed tag: title');
    expect(res.parseError?.line).toBeGreaterThan(0);
  });
});

describe('mapRefTargetsChanged — sub-map set diffing', () => {
  const base = tryParseDitaMap(ROOT_XML);
  const withSub = tryParseDitaMap(ROOT_XML_WITH_SUB);
  const withTwoSubs = tryParseDitaMap(ROOT_XML_WITH_TWO_SUBS);
  const navtitleOnly = tryParseDitaMap(
    ROOT_XML.replace('<topicref href="topics/a.dita"/>', '<topicref href="topics/a.dita" navtitle="Renamed"/>'),
  );

  it('is false for navtitle / topicref-only edits', () => {
    expect(base.ok && navtitleOnly.ok && withSub.ok).toBe(true);
    if (!base.ok || !navtitleOnly.ok || !withSub.ok) return;
    expect(mapRefTargetsChanged(ROOT, base.parsed, navtitleOnly.parsed)).toBe(false);
    expect(mapRefTargetsChanged(ROOT, withSub.parsed, withSub.parsed)).toBe(false);
  });

  it('is true when a mapref is added, removed or re-pointed', () => {
    if (!base.ok || !withSub.ok || !withTwoSubs.ok) return;
    expect(mapRefTargetsChanged(ROOT, base.parsed, withSub.parsed)).toBe(true);
    expect(mapRefTargetsChanged(ROOT, withSub.parsed, withTwoSubs.parsed)).toBe(true);
    expect(mapRefTargetsChanged(ROOT, withSub.parsed, base.parsed)).toBe(true);
  });

  it('treats a missing side conservatively as changed', () => {
    if (!base.ok) return;
    expect(mapRefTargetsChanged(ROOT, undefined, base.parsed)).toBe(true);
    expect(mapRefTargetsChanged(ROOT, base.parsed, undefined)).toBe(true);
    expect(mapRefTargetsChanged(ROOT, undefined, undefined)).toBe(true);
  });
});

describe('MapBufferState.parsed stays in sync with xml (store actions)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await loadMemoryWorkspace();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('loadMapTreeBuffers (import) populates parsed alongside xml', () => {
    const buf = useEditorStore.getState().mapBuffers[ROOT];
    expect(buf?.xml).toBe(ROOT_XML);
    expect(buf?.parsed?.title).toBe('Root Map');
    expect(buf?.parsed?.nodes).toHaveLength(1);
    expect(buf?.xmlError).toBeNull();
  });

  it('mutateMapXml re-parses once and keeps parsed === xml', async () => {
    const nextXml = ROOT_XML.replace('<title>Root Map</title>', '<title>Edited Root</title>');
    useEditorStore.getState().mutateMapXml(ROOT, nextXml);
    const buf = useEditorStore.getState().mapBuffers[ROOT];
    expect(buf?.xml).toBe(nextXml);
    expect(buf?.parsed?.title).toBe('Edited Root');
    expect(buf?.xmlError).toBeNull();
  });

  it('undoMap / redoMap restore the parsed cache of the restored xml', async () => {
    const edited = ROOT_XML.replace('<title>Root Map</title>', '<title>Edited Root</title>');
    useEditorStore.getState().mutateMapXml(ROOT, edited);
    useEditorStore.getState().undoMap(ROOT);
    let buf = useEditorStore.getState().mapBuffers[ROOT];
    expect(buf?.xml).toBe(ROOT_XML);
    expect(buf?.parsed?.title).toBe('Root Map');

    useEditorStore.getState().redoMap(ROOT);
    buf = useEditorStore.getState().mapBuffers[ROOT];
    expect(buf?.xml).toBe(edited);
    expect(buf?.parsed?.title).toBe('Edited Root');
  });

  it('updateXmlFromSource clears parsed for invalid XML and repopulates it after a fix', async () => {
    await useEditorStore.getState().openFileTab(ROOT, { mode: 'source' });
    const before = parseCount();

    useEditorStore.getState().updateXmlFromSource('<map><title>Broken');
    let buf = useEditorStore.getState().mapBuffers[ROOT];
    expect(buf?.xml).toBe('<map><title>Broken');
    expect(buf?.parsed).toBeUndefined();
    expect(buf?.xmlError).not.toBeNull();

    useEditorStore.getState().updateXmlFromSource(ROOT_XML_WITH_SUB);
    buf = useEditorStore.getState().mapBuffers[ROOT];
    expect(buf?.parsed?.title).toBe('Root Map');
    expect(buf?.xmlError).toBeNull();
    // Each source edit parsed the map exactly once (no extra check + parse pair).
    expect(parseCount()).toBe(before + 2);
  });
});

describe('source-mode map edits reload the closure only on mapref changes, debounced 250ms', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await loadMemoryWorkspace();
    // Sub-map files exist on "disk" but have no buffers yet.
    useEditorStore.setState({
      memoryFiles: {
        ...useEditorStore.getState().memoryFiles,
        [SUB]: SUB_XML,
        [SUB2]: '<?xml version="1.0"?><map id="sub2"><title>Sub Two</title></map>',
      },
    });
    await useEditorStore.getState().openFileTab(ROOT, { mode: 'source' });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('debounces a burst of mapref edits into exactly one closure reload', async () => {
    let subBufferAppearances = 0;
    const unsubscribe = useEditorStore.subscribe((s, prev) => {
      if (s.mapBuffers[SUB] && !prev.mapBuffers[SUB]) subBufferAppearances++;
    });

    try {
      // Edit 1 changes the mapref set (schedules the timer).
      useEditorStore.getState().updateXmlFromSource(ROOT_XML_WITH_SUB);
      await vi.advanceTimersByTimeAsync(150);
      // Edit 2 also changes the set (resets the timer — no reload at t=250).
      useEditorStore.getState().updateXmlFromSource(ROOT_XML_WITH_TWO_SUBS);
      await vi.advanceTimersByTimeAsync(150);
      expect(subBufferAppearances).toBe(0);

      // Exactly one reload fires 250ms after the LAST edit and materializes both sub-maps.
      await vi.advanceTimersByTimeAsync(200);
      expect(subBufferAppearances).toBe(1);
      expect(useEditorStore.getState().mapBuffers[SUB]?.parsed?.title).toBe('Sub Map');
      expect(useEditorStore.getState().mapBuffers[SUB2]?.parsed?.title).toBe('Sub Two');
    } finally {
      unsubscribe();
    }
  }, 5000);

  it('does not reload the closure at all for navtitle-only edits', async () => {
    let anyBufferIdentityChange = false;
    const baseline = useEditorStore.getState().mapBuffers;
    const unsubscribe = useEditorStore.subscribe((s) => {
      if (s.mapBuffers !== baseline) anyBufferIdentityChange = true;
    });

    try {
      const navtitleEdit = ROOT_XML.replace(
        '<topicref href="topics/a.dita"/>',
        '<topicref href="topics/a.dita" navtitle="Renamed"/>',
      );
      useEditorStore.getState().updateXmlFromSource(navtitleEdit);
      await vi.advanceTimersByTimeAsync(500);

      // No debounced reload ran (the buffer identity is only changed by the edit itself —
      // which happened, but no further reload replaced it afterwards).
      expect(anyBufferIdentityChange).toBe(true);
      expect(useEditorStore.getState().mapBuffers[SUB]).toBeUndefined();
      const finalIdentity = useEditorStore.getState().mapBuffers;
      await vi.advanceTimersByTimeAsync(500);
      expect(useEditorStore.getState().mapBuffers).toBe(finalIdentity);
    } finally {
      unsubscribe();
    }
  }, 5000);
});
