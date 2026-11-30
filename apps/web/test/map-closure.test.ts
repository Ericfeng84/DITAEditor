import { describe, expect, it, vi } from 'vitest';
import type { MapBufferState } from '../src/map-tree/map-tree-utils';
import {
  collectMissingClosurePaths,
  isMapClosureLoaded,
  mergeMapClosureEntries,
  toMapClosureEntryInput,
  walkMapClosureByFile,
  type MapClosureEntryInput,
} from '../src/map-tree/map-closure';

const ROOT = 'root.ditamap';
const SUB_A = 'maps/sub-a.ditamap';
const SUB_B = 'maps/sub-b.ditamap';
const SUB_C = 'maps/sub-c.ditamap';

const ROOT_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<map id="root">',
  '  <title>Root</title>',
  `  <mapref href="maps/sub-a.ditamap" format="ditamap"/>`,
  `  <mapref href="maps/sub-b.ditamap" format="ditamap"/>`,
  '</map>',
  '',
].join('\n');

const SUB_A_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  `<map id="sub_a"><title>Sub A</title><mapref href="sub-c.ditamap" format="ditamap"/></map>`,
  '',
].join('\n');

const SUB_B_XML = '<?xml version="1.0" encoding="UTF-8"?><map id="sub_b"><title>Sub B</title></map>';
const SUB_C_XML = '<?xml version="1.0" encoding="UTF-8"?><map id="sub_c"><title>Sub C</title></map>';

function entry(path: string, content: string, contentHash = 'h'): MapClosureEntryInput {
  return { path, content, contentHash, wellFormed: true, xmlError: null };
}

function buffer(partial: Partial<MapBufferState> & { path: string }): MapBufferState {
  return {
    baselineXml: partial.xml ?? '',
    xml: partial.xml ?? '',
    undoStack: [],
    redoStack: [],
    xmlError: null,
    contentHash: 'h',
    ...partial,
  } as MapBufferState;
}

function bundleEntries(): MapClosureEntryInput[] {
  return [entry(ROOT, ROOT_XML, 'h-root'), entry(SUB_A, SUB_A_XML, 'h-a'), entry(SUB_B, SUB_B_XML, 'h-b'), entry(SUB_C, SUB_C_XML, 'h-c')];
}

describe('mergeMapClosureEntries — dirty buffer protection', () => {
  it('never overwrites a dirty buffer and keeps its optimistic-lock hash', () => {
    const dirty = buffer({
      path: SUB_B,
      xml: `${SUB_B_XML}<mapref href="local.ditamap"/>`,
      baselineXml: SUB_B_XML,
      contentHash: 'old-hash',
      undoStack: [SUB_B_XML],
    });
    const result = mergeMapClosureEntries({ [SUB_B]: dirty }, [entry(SUB_B, '<?xml version="1.0"?><map id="server_b"></map>', 'server-hash')]);

    expect(result.preservedDirtyPaths).toEqual([SUB_B]);
    expect(result.appliedPaths).toEqual([]);
    expect(result.buffers[SUB_B]!.xml).toBe(dirty.xml);
    expect(result.buffers[SUB_B]!.baselineXml).toBe(SUB_B_XML);
    expect(result.buffers[SUB_B]!.contentHash).toBe('old-hash');
    expect(result.buffers[SUB_B]!.undoStack).toEqual([SUB_B_XML]);
  });

  it('refreshes clean buffers from server content and preserves undo/redo', () => {
    const clean = buffer({
      path: SUB_B,
      xml: SUB_B_XML,
      baselineXml: SUB_B_XML,
      contentHash: 'stale-hash',
      undoStack: ['prev'],
      redoStack: ['next'],
    });
    const updated = '<?xml version="1.0" encoding="UTF-8"?><map id="sub_b_v2"></map>';
    const result = mergeMapClosureEntries({ [SUB_B]: clean }, [entry(SUB_B, updated, 'fresh-hash')]);

    expect(result.preservedDirtyPaths).toEqual([]);
    expect(result.appliedPaths).toEqual([SUB_B]);
    expect(result.buffers[SUB_B]!.xml).toBe(updated);
    expect(result.buffers[SUB_B]!.baselineXml).toBe(updated);
    expect(result.buffers[SUB_B]!.contentHash).toBe('fresh-hash');
    expect(result.buffers[SUB_B]!.undoStack).toEqual(['prev']);
    expect(result.buffers[SUB_B]!.redoStack).toEqual(['next']);
  });

  it('applies malformed bundle entries with their xmlError and no throw', () => {
    const broken: MapClosureEntryInput = {
      path: SUB_B,
      content: '<map><title>Broken',
      contentHash: 'h-x',
      wellFormed: false,
      xmlError: { message: 'unexpected end', line: 1, column: 16, offset: 15 },
    };
    const result = mergeMapClosureEntries({}, [broken]);
    expect(result.appliedPaths).toEqual([SUB_B]);
    expect(result.buffers[SUB_B]!.xmlError).toEqual(broken.xmlError);
  });
});

describe('progressive root-first rendering', () => {
  it('commits the root alone first, then the whole closure into complete buffers', () => {
    // Step 1 — bundle arrives, root entry committed on its own.
    const afterRoot = mergeMapClosureEntries({}, [entry(ROOT, ROOT_XML, 'h-root')]);
    expect(afterRoot.appliedPaths).toEqual([ROOT]);
    expect(Object.keys(afterRoot.buffers)).toEqual([ROOT]);
    // SUB_C is only discoverable once SUB_A's buffer exists.
    expect(collectMissingClosurePaths(ROOT, afterRoot.buffers)).toEqual([SUB_A, SUB_B]);

    // Step 2 — all entries merged on top; closure is complete.
    const afterAll = mergeMapClosureEntries(afterRoot.buffers, bundleEntries());
    expect(Object.keys(afterAll.buffers).sort()).toEqual([ROOT, SUB_A, SUB_B, SUB_C].sort());
    expect(collectMissingClosurePaths(ROOT, afterAll.buffers)).toEqual([]);
    expect(isMapClosureLoaded(ROOT, afterAll.buffers)).toBe(true);
    expect(afterAll.buffers[ROOT]!.contentHash).toBe('h-root');
  });
});

describe('closure-completeness reuse (zero network on re-select)', () => {
  it('reports missing paths for a partial closure and none for a complete one', () => {
    const partial = mergeMapClosureEntries({}, [entry(ROOT, ROOT_XML, 'h-root'), entry(SUB_A, SUB_A_XML, 'h-a')]);
    expect(collectMissingClosurePaths(ROOT, partial.buffers)).toEqual([SUB_B, SUB_C]);
    expect(isMapClosureLoaded(ROOT, partial.buffers)).toBe(false);

    const complete = mergeMapClosureEntries(partial.buffers, bundleEntries());
    expect(collectMissingClosurePaths(ROOT, complete.buffers)).toEqual([]);
  });

  it('treats a mapref cycle as loaded once every participant has a buffer', () => {
    const aXml = '<map id="a"><mapref href="cyc-b.ditamap" format="ditamap"/></map>';
    const bXml = '<map id="b"><mapref href="cyc-a.ditamap" format="ditamap"/></map>';
    const buffers = mergeMapClosureEntries(
      {},
      [
        entry('cyc-a.ditamap', aXml, 'ha'),
        entry('cyc-b.ditamap', bXml, 'hb'),
      ],
    ).buffers;
    expect(isMapClosureLoaded('cyc-a.ditamap', buffers)).toBe(true);
    expect(collectMissingClosurePaths('cyc-a.ditamap', { [ 'cyc-a.ditamap' ]: buffer({ path: 'cyc-a.ditamap', xml: aXml }) })).toEqual(['cyc-b.ditamap']);
  });

  it('runs the well-formedness check for per-file fetches', () => {
    const parsed = toMapClosureEntryInput(SUB_B, '<map><title>x', 'h');
    expect(parsed.wellFormed).toBe(false);
    expect(parsed.xmlError).not.toBeNull();
  });
});

describe('walkMapClosureByFile — per-file fallback with a bounded worker pool', () => {
  it('fetches the closure with at most N concurrent requests and reports missing maps', async () => {
    const files: Record<string, string> = {
      [ROOT]: ROOT_XML,
      [SUB_A]: SUB_A_XML,
      [SUB_B]: SUB_B_XML,
      [SUB_C]: SUB_C_XML,
    };
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchOrder: string[] = [];

    const fetchFile = vi.fn(async (mapPath: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      fetchOrder.push(mapPath);
      await Promise.resolve();
      inFlight -= 1;
      return files[mapPath] ? { content: files[mapPath]!, contentHash: 'h' } : null;
    });

    const onRootEntry = vi.fn();
    const walked = await walkMapClosureByFile(ROOT, fetchFile, { concurrency: 6, onRootEntry });

    expect(fetchOrder[0]).toBe(ROOT);
    expect(onRootEntry).toHaveBeenCalledTimes(1);
    expect(onRootEntry.mock.calls[0]![0].path).toBe(ROOT);
    expect(Object.keys(walked.entries).length).toBe(4);
    expect(walked.entries.map((e) => e.path).sort()).toEqual([ROOT, SUB_A, SUB_B, SUB_C].sort());
    expect(walked.missing).toEqual([]);
    expect(maxInFlight).toBeLessThanOrEqual(6);
    expect(maxInFlight).toBeGreaterThan(1);

    // The walked entries merge into complete buffers.
    const merged = mergeMapClosureEntries({}, walked.entries);
    expect(isMapClosureLoaded(ROOT, merged.buffers)).toBe(true);
  });

  it('completes when fetches resolve from macrotasks (no microtask busy-wait deadlock)', async () => {
    const files: Record<string, string> = {
      [ROOT]: ROOT_XML,
      [SUB_A]: SUB_A_XML,
      [SUB_B]: SUB_B_XML,
      [SUB_C]: SUB_C_XML,
    };
    const walked = await walkMapClosureByFile(
      ROOT,
      async (mapPath) => {
        // A real `fetch` resolves from a task, not a microtask; the worker loop must yield
        // to the event loop while another worker is mid-request.
        await new Promise((resolve) => setTimeout(resolve, 5));
        return files[mapPath] ? { content: files[mapPath]!, contentHash: 'h' } : null;
      },
      { concurrency: 3 },
    );

    expect(walked.entries.map((e) => e.path).sort()).toEqual([ROOT, SUB_A, SUB_B, SUB_C].sort());
    expect(walked.missing).toEqual([]);
  }, 2000);

  it('records missing sub-maps without throwing and keeps other branches', async () => {
    const fetchFile = vi.fn(async (mapPath: string) => {
      if (mapPath === ROOT) return { content: ROOT_XML, contentHash: 'h' };
      if (mapPath === SUB_A) return { content: SUB_A_XML, contentHash: 'h' };
      if (mapPath === SUB_C) return { content: SUB_C_XML, contentHash: 'h' };
      return null; // sub-b does not exist for this caller (deleted draft / dangling ref)
    });
    const walked = await walkMapClosureByFile(ROOT, fetchFile, { concurrency: 2 });
    expect(walked.entries.map((e) => e.path).sort()).toEqual([ROOT, SUB_A, SUB_C].sort());
    expect(walked.missing).toEqual([SUB_B]);
  });

  it('records a missing root and fetches nothing else', async () => {
    const fetchFile = vi.fn(async () => null);
    const walked = await walkMapClosureByFile(ROOT, fetchFile);
    expect(walked.missing).toEqual([ROOT]);
    expect(walked.entries).toEqual([]);
    expect(fetchFile).toHaveBeenCalledTimes(1);
  });

  it('does not traverse beyond malformed maps', async () => {
    const files: Record<string, string> = {
      [ROOT]: '<map><title>Broken',
    };
    const fetchFile = vi.fn(async (mapPath: string) =>
      files[mapPath] ? { content: files[mapPath]!, contentHash: 'h' } : null,
    );
    const walked = await walkMapClosureByFile(ROOT, fetchFile);
    expect(walked.entries).toHaveLength(1);
    expect(walked.entries[0]!.wellFormed).toBe(false);
    expect(walked.missing).toEqual([]);
    expect(fetchFile).toHaveBeenCalledTimes(1);
  });
});
