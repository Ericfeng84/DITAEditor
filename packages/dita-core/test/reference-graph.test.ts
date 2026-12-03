import { describe, expect, it } from 'vitest';
import {
  buildKeyspace,
  collectMapClosure,
  DitaSemanticIndex,
  parseDitaFragment,
  ReferenceGraph,
  splitHrefFragment,
  splitKeyRefValue,
  extractFileReferences,
  checkXmlWellFormed,
} from '../src/index.js';

function buildWorkspace(): Record<string, string> {
  return {
    'root.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="root_map">
  <title>Root</title>
  <topicref href="topics/intro.dita"/>
  <mapref href="maps/sub.ditamap"/>
  <keydef keys="prod" href="topics/prod.dita"/>
  <topicref href="topics/prod.dita">
    <ditavalref href="filters/print.ditaval"/>
  </topicref>
</map>`,
    'maps/sub.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="sub_map">
  <title>Sub</title>
</map>`,
    'filters/print.ditaval': `<?xml version="1.0" encoding="UTF-8"?>
<val><prop att="audience" val="expert" action="include"/></val>`,
    'topics/intro.dita': `<?xml version="1.0" encoding="UTF-8"?>
<concept id="intro"><title>Intro</title><conbody>
  <p id="p1" conref="prod.dita#prod/snippet">local</p>
  <p conkeyref="prod/snippet"><ph/></p>
  <p conrefend="prod.dita#prod/end"/>
  <p><xref href="prod.dita#prod/snippet"/></p>
  <p><link href="prod.dita"/></p>
  <p><image href="../images/logo.png"/></p>
  <p><keyword keyref="prod"/></p>
  <p><xref href="mailto:team@example.com" scope="external"/></p>
  <p conref="#./p1"/>
  <p><xref href="extra.dita"/></p>
</conbody></concept>`,
    'topics/prod.dita': `<?xml version="1.0" encoding="UTF-8"?>
<concept id="prod"><title>Prod</title><conbody>
  <p id="snippet">Snippet</p>
  <p id="end">End</p>
</conbody></concept>`,
    'topics/extra.dita': `<?xml version="1.0" encoding="UTF-8"?>
<concept id="extra"><title>Extra</title><conbody><p>Extra</p></conbody></concept>`,
    'topics/orphan.dita': `<?xml version="1.0" encoding="UTF-8"?>
<concept id="orphan"><title>Orphan</title><conbody><p>Orphan</p></conbody></concept>`,
  };
}

describe('DITA fragment helpers', () => {
  it('parses topicId / topicId/elemId / same-topic shorthand', () => {
    expect(parseDitaFragment('topic')).toEqual({ topicId: 'topic' });
    expect(parseDitaFragment('topic/elem')).toEqual({ topicId: 'topic', elementId: 'elem' });
    expect(parseDitaFragment('./elem')).toEqual({ sameTopicShorthand: true, elementId: 'elem' });
    expect(parseDitaFragment('')).toEqual({});
  });

  it('splits href fragments and key reference values', () => {
    expect(splitHrefFragment('a/b.dita#t/e')).toEqual({ pathPart: 'a/b.dita', fragment: 't/e' });
    expect(splitHrefFragment('#t')).toEqual({ pathPart: '', fragment: 't' });
    expect(splitHrefFragment('a.dita')).toEqual({ pathPart: 'a.dita' });
    expect(splitKeyRefValue('scope.key/elem')).toEqual({ keyToken: 'scope.key', elementId: 'elem' });
    expect(splitKeyRefValue('key')).toEqual({ keyToken: 'key' });
  });
});

describe('ReferenceGraph edge extraction', () => {
  const files = buildWorkspace();
  const parse = (path: string) => {
    const check = checkXmlWellFormed(files[path]!, { position: true });
    if (!check.ok) throw new Error(check.error.message);
    return check.parsed;
  };

  it('extracts every DITA 1.3 reference kind and skips external targets', () => {
    const edges = [
      ...extractFileReferences('root.ditamap', parse('root.ditamap')),
      ...extractFileReferences('topics/intro.dita', parse('topics/intro.dita')),
    ];
    const kinds = new Set(edges.map((edge) => edge.kind));

    expect(kinds.has('map-topicref')).toBe(true);
    expect(kinds.has('map-mapref')).toBe(true);
    expect(kinds.has('map-keydef')).toBe(true);
    expect(kinds.has('ditavalref')).toBe(true);
    expect(kinds.has('xref')).toBe(true);
    expect(kinds.has('link')).toBe(true);
    expect(kinds.has('conref')).toBe(true);
    expect(kinds.has('conkeyref')).toBe(true);
    expect(kinds.has('keyref')).toBe(true);
    expect(kinds.has('image')).toBe(true);

    // conrefend edges are tracked separately from conref edges.
    const conrefend = edges.find((edge) => edge.attrName === 'conrefend');
    expect(conrefend?.kind).toBe('conref');
    expect(conrefend?.targetFilePath).toBe('topics/prod.dita');
    expect(conrefend?.targetElementId).toBe('end');

    // External mailto links never become edges.
    expect(edges.some((edge) => edge.rawValue.includes('mailto:'))).toBe(false);
  });

  it('resolves same-topic shorthand and #topicId fragments', () => {
    const edges = extractFileReferences('topics/intro.dita', parse('topics/intro.dita'));

    const shorthand = edges.filter((edge) => edge.rawValue === '#./p1');
    expect(shorthand).toHaveLength(1);
    expect(shorthand[0]?.targetFilePath).toBe('topics/intro.dita');
    expect(shorthand[0]?.targetTopicId).toBe('intro');
    expect(shorthand[0]?.targetElementId).toBe('p1');

    const conkeyref = edges.find((edge) => edge.attrName === 'conkeyref');
    expect(conkeyref?.targetKeyName).toBe('prod');
    // `key/elemId` carries the element half so key-indirect Where-Used can address elements.
    expect(conkeyref?.targetElementId).toBe('snippet');

    const keyref = edges.find((edge) => edge.kind === 'keyref');
    expect(keyref?.targetKeyName).toBe('prod');
    expect(keyref?.targetElementId).toBeUndefined();

    const crossFile = edges.find((edge) => edge.rawValue === 'prod.dita#prod/snippet');
    expect(crossFile?.targetFilePath).toBe('topics/prod.dita');
    expect(crossFile?.targetTopicId).toBe('prod');
    expect(crossFile?.targetElementId).toBe('snippet');
  });
});

describe('ReferenceGraph index maintenance', () => {
  it('indexes, removes, renames and clones incrementally', () => {
    const index = new DitaSemanticIndex();
    const files = buildWorkspace();
    index.loadFiles(files);
    const graph = index.getReferenceGraph();

    expect(graph.hasFile('topics/prod.dita')).toBe(true);
    expect(graph.getFileMeta('topics/prod.dita')?.rootTag).toBe('concept');
    expect(graph.getFileMeta('topics/prod.dita')?.title).toBe('Prod');

    // Incoming references to prod.dita: conref, conrefend, xref, link.
    const fileTargets = graph.getIncomingFileEdges('topics/prod.dita');
    expect(fileTargets.length).toBeGreaterThanOrEqual(4);

    index.removeFile('topics/prod.dita');
    expect(graph.hasFile('topics/prod.dita')).toBe(false);
    expect(graph.getIncomingFileEdges('topics/prod.dita').length).toBe(fileTargets.length);

    index.updateFile(
      'topics/prod.dita',
      `<?xml version="1.0" encoding="UTF-8"?><concept id="prod"><title>Prod</title><conbody><p id="snippet">S</p></conbody></concept>`,
    );
    expect(graph.hasFile('topics/prod.dita')).toBe(true);

    index.renameFile('topics/prod.dita', 'warehouse/prod.dita');
    expect(graph.hasFile('topics/prod.dita')).toBe(false);
    expect(graph.hasFile('warehouse/prod.dita')).toBe(true);
    expect(
      index.getFileContent('warehouse/prod.dita')?.includes('id="snippet"'),
    ).toBe(true);

    // Clone isolation: editing the clone must not touch the source graph.
    const clone = index.cloneWithOverlay([
      { op: 'delete', filePath: 'topics/extra.dita' },
      { op: 'edit', filePath: 'topics/intro.dita', content: files['topics/intro.dita']! },
    ]);
    expect(clone.getReferenceGraph()).not.toBe(graph);
    expect(clone.hasFile('topics/extra.dita')).toBe(false);
    expect(graph.hasFile('topics/extra.dita')).toBe(true);
    expect(graph.getFilePaths()).toContain('topics/orphan.dita');
  });

  it('marks malformed files as absent from the graph', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'root.ditamap': `<map id="m"><topicref href="bad.dita"/></map>`,
      'bad.dita': `<concept id="bad"><title>Bad</title>`,
    });
    const graph = index.getReferenceGraph();
    expect(graph.hasFile('bad.dita')).toBe(false);
    // The map edge still exists (targets the broken file).
    expect(graph.getIncomingFileEdges('bad.dita')).toHaveLength(1);
  });
});

describe('Where Used queries', () => {
  it('returns direct + indirect (viaKey) references for files and elements', () => {
    const index = new DitaSemanticIndex();
    const files = buildWorkspace();
    index.loadFiles(files);
    const graph = index.getReferenceGraph();
    const keyspace = buildKeyspace('root.ditamap', (p) => files[p] ?? null);

    const fileResult = index.queryWhereUsed({ kind: 'file', filePath: 'topics/prod.dita' }, 'root.ditamap');
    expect(fileResult.rootMapPath).toBe('root.ditamap');
    expect(fileResult.totalCount).toBe(fileResult.directCount + fileResult.indirectCount);
    expect(fileResult.directCount).toBeGreaterThanOrEqual(4);
    expect(fileResult.indirectCount).toBeGreaterThanOrEqual(1);
    expect(fileResult.references.some((edge) => edge.viaKey !== undefined)).toBe(true);

    const elementResult = graph.queryWhereUsed(
      { kind: 'element', filePath: 'topics/prod.dita', topicId: 'prod', elementId: 'snippet' },
      keyspace,
    );
    expect(elementResult.totalCount).toBeGreaterThanOrEqual(1);
    expect(
      elementResult.references.every((edge) => edge.targetElementId === 'snippet' || edge.viaKey),
    ).toBe(true);

    const directOnly = graph.queryWhereUsed(
      { kind: 'file', filePath: 'topics/prod.dita' },
      keyspace,
      { includeIndirect: false },
    );
    expect(directOnly.indirectCount).toBe(0);
  });

  it('returns definitions + usages for keys and incoming edges for assets', () => {
    const index = new DitaSemanticIndex();
    const files = buildWorkspace();
    index.loadFiles(files);

    const keyResult = index.queryWhereUsed({ kind: 'key', key: 'prod' }, 'root.ditamap');
    expect(keyResult.definitions?.length).toBe(1);
    expect(keyResult.definitions?.[0]?.sourceMapPath).toBe('root.ditamap');
    expect(keyResult.references.some((edge) => edge.kind === 'keyref')).toBe(true);
    expect(keyResult.references.some((edge) => edge.kind === 'conkeyref')).toBe(true);

    const assetResult = index.queryWhereUsed(
      { kind: 'asset', filePath: 'images/logo.png' },
      'root.ditamap',
    );
    expect(assetResult.totalCount).toBe(1);
    expect(assetResult.references[0]?.kind).toBe('image');
    expect(assetResult.references[0]?.sourceFilePath).toBe('topics/intro.dita');
  });
});

describe('Workspace health', () => {
  it('separates orphan topics, unmounted topics and unused images', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles(buildWorkspace());

    const health = index.computeWorkspaceHealth(
      'root.ditamap',
      new Set(['images/logo.png', 'images/unused.png']),
    );

    expect(health.rootMapPath).toBe('root.ditamap');
    expect(health.stats.totalTopics).toBe(4);
    expect(health.stats.totalMaps).toBe(2);
    expect(health.stats.totalDitavals).toBe(1);
    expect(health.stats.totalAssets).toBe(2);

    expect(health.orphanTopics.map((topic) => topic.filePath)).toEqual(['topics/orphan.dita']);
    expect(health.unmountedTopics.map((topic) => topic.filePath)).toEqual(['topics/extra.dita']);
    expect(health.unmountedTopics[0]?.incomingRefCount).toBe(1);

    expect(health.unusedImages).toEqual([{ filePath: 'images/unused.png' }]);

    expect(health.stats.orphanTopicCount).toBe(1);
    expect(health.stats.unmountedTopicCount).toBe(1);
    expect(health.stats.unusedImageCount).toBe(1);

    expect(health.mostReusedTargets.length).toBeGreaterThan(0);
    expect(health.mostReusedTargets.length).toBeLessThanOrEqual(10);
    const counts = health.mostReusedTargets.map((target) => target.referenceCount);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
  });

  it('collects the Root Map closure across sub-maps', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles(buildWorkspace());
    const closure = collectMapClosure(index.getReferenceGraph(), 'root.ditamap');

    expect(closure.has('root.ditamap')).toBe(true);
    expect(closure.has('maps/sub.ditamap')).toBe(true);
    expect(closure.has('topics/intro.dita')).toBe(true);
    expect(closure.has('topics/extra.dita')).toBe(false);
    expect(closure.has('topics/orphan.dita')).toBe(false);
  });

  it('stays isolated across Draft Overlay clones and tracks index renames', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles(buildWorkspace());

    const overlay = index.cloneWithOverlay([
      {
        op: 'edit',
        filePath: 'topics/extra.dita',
        content: `<concept id="extra"><title>Extra</title><conbody><p><xref href="prod.dita"/></p></conbody></concept>`,
      },
    ]);

    expect(overlay.getFileContent('topics/extra.dita')).toContain('xref href="prod.dita"');
    expect(index.getFileContent('topics/extra.dita')).not.toContain('xref href="prod.dita"');
    expect(
      overlay.getReferenceGraph().getIncomingFileEdges('topics/prod.dita').length,
    ).toBeGreaterThan(index.getReferenceGraph().getIncomingFileEdges('topics/prod.dita').length);
    expect(index.getReferenceGraph().getAllEdges()).not.toContainEqual(
      expect.objectContaining({ sourceFilePath: 'topics/extra.dita', kind: 'xref' }),
    );

    index.renameFile('topics/prod.dita', 'topics/product.dita');
    expect(index.hasFile('topics/product.dita')).toBe(true);
    expect(index.hasFile('topics/prod.dita')).toBe(false);
    expect(index.getReferenceGraph().hasFile('topics/product.dita')).toBe(true);
    expect(index.getReferenceGraph().hasFile('topics/prod.dita')).toBe(false);
    expect(
      index
        .getReferenceGraph()
        .getFileEdges('topics/product.dita')
        .some((edge) => edge.kind === 'conref' && edge.targetFilePath === 'topics/product.dita'),
    ).toBe(false);
    expect(
      index
        .getReferenceGraph()
        .getAllEdges()
        .every((edge) => edge.sourceFilePath !== 'topics/prod.dita'),
    ).toBe(true);
  });
});
