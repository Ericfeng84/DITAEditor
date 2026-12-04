import { describe, expect, it } from 'vitest';
import {
  ReferenceGraph,
  addDitavalRule,
  addReltableCellEntry,
  addReltableColumn,
  addReltableRow,
  createReltable,
  deleteDitavalRule,
  deleteReltable,
  deleteReltableColumn,
  deleteReltableRow,
  parseEditableDitaval,
  parseMapReltables,
  parseXml,
  removeReltableCellEntry,
  reorderDitavalRule,
  serializeXml,
  setDitavalDefaultAction,
  setDitavalStyleConflict,
  updateDitavalRule,
  updateReltableCellEntry,
  updateReltableColumn,
  updateReltableTitle,
} from '../src/index.js';

/** Everything a lossless edit must never drop. */
const DITAVAL_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-model href="urn:oasis:names:tc:dita:rng:ditaval.rng" schematypens="http://relaxng.org/ns/structure/1.0"?>
<!DOCTYPE val PUBLIC "-//OASIS//DTD DITA DITAVAL//EN" "ditaval.dtd">
<!-- Global policy comment -->
<val data-owner="docs" xml:lang="zh-CN">
  <?oxy_comment_start author="Docs" timestamp="20260101T101010"?>
  <style-conflict foreground-conflict-color="#991b1b" background-conflict-color="#fee2e2"/>
  <prop action="exclude" att="audience" val="internal"/>
  <prop action="flag" att="product" val="cloud" color="#0369a1" backcolor="#e0f2fe" style="bold">
    <startflag imageref="images/start.png">
      <alt-text>Cloud</alt-text>
    </startflag>
    <endflag imageref="images/end.png">
      <alt-text>/Cloud</alt-text>
    </endflag>
  </prop>
  <prop action="include" att="platform" val="linux" custom-attr="keep-me"/>
  <revprop action="flag" val="2.0" color="#166534" changebar="style:solid">
    <startflag>
      <alt-text>v2.0</alt-text>
    </startflag>
  </revprop>
  <!-- trailing comment -->
</val>
`;

function expectDitavalLossless(xml: string): void {
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
  expect(xml).toContain('<?xml-model href="urn:oasis:names:tc:dita:rng:ditaval.rng"');
  expect(xml).toContain('<!DOCTYPE val PUBLIC "-//OASIS//DTD DITA DITAVAL//EN" "ditaval.dtd">');
  expect(xml).toContain('<!-- Global policy comment -->');
  expect(xml).toContain('<!-- trailing comment -->');
  expect(xml).toContain('<?oxy_comment_start author="Docs" timestamp="20260101T101010"?>');
  expect(xml).toContain('data-owner="docs"');
  expect(xml).toContain('xml:lang="zh-CN"');
  expect(xml).toContain('custom-attr="keep-me"');
  // Deterministic formatting: re-serializing a parse of the output is a fixed point.
  expect(serializeXml(parseXml(xml))).toBe(xml);
}

describe('DITAVAL editable rule model', () => {
  it('parses rules, style conflict and preserved metadata', () => {
    const doc = parseEditableDitaval(DITAVAL_FIXTURE);

    expect(doc.defaultAction).toBe('include');
    expect(doc.defaultRuleElementIndex).toBeUndefined();
    expect(doc.styleConflict).toEqual({
      elementIndex: 0,
      foregroundConflictColor: '#991b1b',
      backgroundConflictColor: '#fee2e2',
    });
    expect(doc.propRules.map((r) => r.elementIndex)).toEqual([1, 2, 3]);
    expect(doc.revpropRules.map((r) => r.elementIndex)).toEqual([4]);

    const cloud = doc.propRules[1]!;
    expect(cloud).toMatchObject({
      kind: 'prop',
      elementIndex: 2,
      att: 'product',
      val: 'cloud',
      action: 'flag',
      color: '#0369a1',
      backcolor: '#e0f2fe',
      style: 'bold',
    });
    expect(cloud.startFlag).toEqual({ imageref: 'images/start.png', altText: 'Cloud' });
    expect(cloud.endFlag).toEqual({ imageref: 'images/end.png', altText: '/Cloud' });

    expect(doc.revpropRules[0]).toMatchObject({
      kind: 'revprop',
      val: '2.0',
      action: 'flag',
      changebar: 'style:solid',
      startFlag: { altText: 'v2.0' },
    });

    expect(doc.preservedMeta).toEqual({ hasDoctype: true, commentCount: 2, piCount: 2 });
  });

  it('rejects a document whose root is not <val>', () => {
    expect(() => parseEditableDitaval('<map/>')).toThrow(/Expected <val> root element/);
  });

  it('reads an explicit default rule', () => {
    const doc = parseEditableDitaval(`<val><prop action="exclude"/></val>`);
    expect(doc.defaultAction).toBe('exclude');
    expect(doc.defaultRuleElementIndex).toBe(0);
  });

  it('setDitavalDefaultAction creates then reuses the default <prop>', () => {
    const first = setDitavalDefaultAction(DITAVAL_FIXTURE, 'exclude');
    expectDitavalLossless(first);
    expect(first).toContain('<prop action="exclude"/>');

    const reparsed = parseEditableDitaval(first);
    expect(reparsed.defaultAction).toBe('exclude');
    expect(reparsed.defaultRuleElementIndex).toBe(1);

    const second = setDitavalDefaultAction(first, 'passthrough');
    expect(second).toContain('<prop action="passthrough"/>');
    expect(second.match(/action="(include|exclude|passthrough)"\/>/g)?.length).toBe(1);
    expect(serializeXml(parseXml(second))).toBe(second);
  });

  it('setDitavalStyleConflict updates, creates and removes <style-conflict>', () => {
    const updated = setDitavalStyleConflict(DITAVAL_FIXTURE, {
      foregroundConflictColor: '#0f172a',
    });
    expectDitavalLossless(updated);
    expect(updated).toContain('<style-conflict foreground-conflict-color="#0f172a"/>');

    const created = setDitavalStyleConflict('<val><prop action="exclude" att="a" val="b"/></val>', {
      foregroundConflictColor: '#111111',
      backgroundConflictColor: '#222222',
    });
    expect(created).toContain(
      '<style-conflict foreground-conflict-color="#111111" background-conflict-color="#222222"/>',
    );

    const removed = setDitavalStyleConflict(DITAVAL_FIXTURE, null);
    expect(removed).not.toContain('style-conflict');
    expectDitavalLossless(removed);
  });

  it('addDitavalRule appends <prop> and <revprop> with flags', () => {
    const withProp = addDitavalRule(DITAVAL_FIXTURE, {
      kind: 'prop',
      att: 'audience',
      val: 'admin',
      action: 'flag',
      color: '#7c3aed',
      style: 'italic',
      startFlag: { imageref: 'images/admin.png', altText: 'Admin' },
      endFlag: { altText: '/Admin' },
    });
    expectDitavalLossless(withProp);
    const parsed = parseEditableDitaval(withProp);
    const added = parsed.propRules[parsed.propRules.length - 1]!;
    expect(added).toMatchObject({ att: 'audience', val: 'admin', action: 'flag', style: 'italic' });
    expect(added.startFlag).toEqual({ imageref: 'images/admin.png', altText: 'Admin' });
    expect(added.endFlag).toEqual({ altText: '/Admin' });

    const withRevprop = addDitavalRule(withProp, {
      kind: 'revprop',
      val: '3.0',
      action: 'flag',
      changebar: 'style:double',
    });
    expectDitavalLossless(withRevprop);
    const revParsed = parseEditableDitaval(withRevprop);
    expect(revParsed.revpropRules.map((r) => r.val)).toEqual(['2.0', '3.0']);
    expect(revParsed.revpropRules[1]!.changebar).toBe('style:double');
  });

  it('addDitavalRule never writes @changebar onto <prop>', () => {
    const out = addDitavalRule('<val/>', {
      kind: 'prop',
      att: 'audience',
      val: 'x',
      action: 'exclude',
      changebar: 'style:solid',
    });
    expect(out).toBe('<val>\n  <prop att="audience" val="x" action="exclude"/>\n</val>\n');
  });

  it('updateDitavalRule patches attributes and flags without touching siblings', () => {
    const out = updateDitavalRule(DITAVAL_FIXTURE, 1, {
      action: 'flag',
      color: '#123456',
      backcolor: '#abcdef',
      style: 'underline',
      startFlag: { imageref: 'images/flag.png', altText: 'Internal' },
    });
    expectDitavalLossless(out);
    const rule = parseEditableDitaval(out).propRules[0]!;
    expect(rule).toMatchObject({
      att: 'audience',
      val: 'internal',
      action: 'flag',
      color: '#123456',
      backcolor: '#abcdef',
      style: 'underline',
    });
    expect(rule.startFlag).toEqual({ imageref: 'images/flag.png', altText: 'Internal' });

    // Clearing a flag removes the element entirely.
    const cleared = updateDitavalRule(out, 1, { startFlag: null });
    expect(parseEditableDitaval(cleared).propRules[0]!.startFlag).toBeUndefined();

    // Blank attribute values drop the attribute.
    const blanked = updateDitavalRule(DITAVAL_FIXTURE, 3, { val: '' });
    expect(parseEditableDitaval(blanked).propRules[2]!.val).toBeUndefined();
    expect(blanked).toContain('custom-attr="keep-me"');

    // Out-of-range indices and non-rule elements are ignored.
    expect(updateDitavalRule(DITAVAL_FIXTURE, 99, { action: 'exclude' })).toBe(DITAVAL_FIXTURE);
    expect(updateDitavalRule(DITAVAL_FIXTURE, 0, { action: 'exclude' })).toBe(DITAVAL_FIXTURE);
  });

  it('updateDitavalRule patches <revprop> changebar only', () => {
    const out = updateDitavalRule(DITAVAL_FIXTURE, 4, {
      action: 'passthrough',
      changebar: 'style:dashed',
      endFlag: { altText: 'v2' },
    });
    expectDitavalLossless(out);
    const rev = parseEditableDitaval(out).revpropRules[0]!;
    expect(rev).toMatchObject({ action: 'passthrough', changebar: 'style:dashed' });
    expect(rev.endFlag).toEqual({ altText: 'v2' });

    // @changebar is illegal on <prop> and must be ignored there.
    const propAttempt = updateDitavalRule(DITAVAL_FIXTURE, 1, { changebar: 'style:dashed' });
    expect(propAttempt).toBe(DITAVAL_FIXTURE);
  });

  it('deleteDitavalRule and reorderDitavalRule keep the rest intact', () => {
    const deleted = deleteDitavalRule(DITAVAL_FIXTURE, 1);
    expectDitavalLossless(deleted);
    expect(parseEditableDitaval(deleted).propRules.map((r) => r.val)).toEqual(['cloud', 'linux']);

    const reordered = reorderDitavalRule(DITAVAL_FIXTURE, 3, 1);
    expectDitavalLossless(reordered);
    const rules = parseEditableDitaval(reordered).propRules;
    expect(rules.map((r) => r.val)).toEqual(['linux', 'internal', 'cloud']);
    expect(rules.map((r) => r.elementIndex)).toEqual([1, 2, 3]);

    const movedToEnd = reorderDitavalRule(reordered, 1, 99);
    expect(parseEditableDitaval(movedToEnd).propRules.map((r) => r.val)).toEqual([
      'internal',
      'cloud',
      'linux',
    ]);

    expect(reorderDitavalRule(DITAVAL_FIXTURE, 0, 2)).toBe(DITAVAL_FIXTURE);
    expect(deleteDitavalRule(DITAVAL_FIXTURE, 42)).toBe(DITAVAL_FIXTURE);
  });
});

const MAP_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<!-- map comment -->
<map id="root_map" xml:lang="zh-CN">
  <title>Product Map</title>
  <topicref href="concepts/intro.dita" keys="intro"/>
  <topicref href="tasks/install.dita"/>
  <?pi-in-map target="x"?>
</map>
`;

const BOOKMAP_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="product_book">
  <booktitle>
    <mainbooktitle>Manual</mainbooktitle>
  </booktitle>
  <chapter href="concepts/intro.dita"/>
  <reltable>
    <relheader>
      <relcolspec type="concept"/>
      <relcolspec type="task"/>
    </relheader>
    <relrow>
      <relcell>
        <topicref href="concepts/intro.dita"/>
      </relcell>
      <relcell/>
    </relrow>
  </reltable>
</bookmap>
`;

function expectMapLossless(xml: string, rootTag: 'map' | 'bookmap'): void {
  expect(xml).toContain(`<!DOCTYPE ${rootTag} PUBLIC`);
  if (rootTag === 'map') {
    expect(xml).toContain('<!-- map comment -->');
    expect(xml).toContain('<?pi-in-map target="x"?>');
    expect(xml).toContain('<topicref href="concepts/intro.dita" keys="intro"/>');
    expect(xml).toContain('<topicref href="tasks/install.dita"/>');
    expect(xml).toContain('<title>Product Map</title>');
  } else {
    expect(xml).toContain('<mainbooktitle>Manual</mainbooktitle>');
    expect(xml).toContain('<chapter href="concepts/intro.dita"/>');
  }
  expect(serializeXml(parseXml(xml))).toBe(xml);
}

describe('<reltable> matrix model', () => {
  it('returns no tables for a map without <reltable> and for non-map roots', () => {
    expect(parseMapReltables(MAP_FIXTURE)).toEqual([]);
    expect(parseMapReltables('<val/>')).toEqual([]);
  });

  it('createReltable classic-3col appends a trailing table', () => {
    const out = createReltable(MAP_FIXTURE);
    expectMapLossless(out, 'map');
    const tables = parseMapReltables(out);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.hasRelheader).toBe(true);
    expect(tables[0]!.columns).toEqual([
      { type: 'concept' },
      { type: 'task' },
      { type: 'reference' },
    ]);
    expect(tables[0]!.rows).toHaveLength(1);
    expect(tables[0]!.rows[0]!.cells.map((c) => c.entries)).toEqual([[], [], []]);

    // `<reltable>` must stay the trailing element child of <map>.
    const root = parseXml(out).document.documentElement!;
    const lastElement = Array.from(root.childNodes)
      .filter((n) => n.nodeType === 1)
      .map((n) => (n as { tagName: string }).tagName)
      .pop();
    expect(lastElement).toBe('reltable');
  });

  it('createReltable blank / explicit columns / title', () => {
    const blank = createReltable(MAP_FIXTURE, { preset: 'blank' });
    expectMapLossless(blank, 'map');
    expect(blank).toContain('<reltable/>');
    expect(parseMapReltables(blank)[0]).toMatchObject({
      hasRelheader: false,
      columns: [],
      rows: [],
    });

    const explicit = createReltable(MAP_FIXTURE, {
      title: 'Related links',
      columns: [{ type: 'reference', linking: 'targetonly', navtitle: 'Refs' }, { type: 'task' }],
    });
    const parsed = parseMapReltables(explicit)[0]!;
    expect(parsed.title).toBe('Related links');
    expect(parsed.columns).toEqual([
      { type: 'reference', linking: 'targetonly', navtitle: 'Refs' },
      { type: 'task' },
    ]);
    expect(parsed.rows[0]!.cells).toHaveLength(2);
    expect(explicit).toContain('<title>Related links</title>');
  });

  it('add / update / delete column keep every row aligned', () => {
    let xml = createReltable(MAP_FIXTURE);
    xml = addReltableRow(xml, 0);
    xml = addReltableColumn(xml, 0, { type: 'troubleshooting', linking: 'sourceonly' });

    let table = parseMapReltables(xml)[0]!;
    expect(table.columns).toHaveLength(4);
    expect(table.columns[3]).toEqual({ type: 'troubleshooting', linking: 'sourceonly' });
    expect(table.rows.map((r) => r.cells.length)).toEqual([4, 4]);

    xml = updateReltableColumn(xml, 0, 3, { type: 'glossentry', linking: 'none', navtitle: 'Gloss' });
    table = parseMapReltables(xml)[0]!;
    expect(table.columns[3]).toEqual({ type: 'glossentry', linking: 'none', navtitle: 'Gloss' });

    xml = updateReltableColumn(xml, 0, 3, { navtitle: '' });
    expect(parseMapReltables(xml)[0]!.columns[3]!.navtitle).toBeUndefined();

    xml = deleteReltableColumn(xml, 0, 3);
    table = parseMapReltables(xml)[0]!;
    expect(table.columns).toHaveLength(3);
    expect(table.rows.map((r) => r.cells.length)).toEqual([3, 3]);
    expectMapLossless(xml, 'map');
  });

  it('refuses to delete the last remaining column', () => {
    let xml = createReltable(MAP_FIXTURE, { columns: [{ type: 'concept' }] });
    const before = xml;
    xml = deleteReltableColumn(xml, 0, 0);
    expect(xml).toBe(before);
    expect(parseMapReltables(xml)[0]!.columns).toHaveLength(1);
  });

  it('row and cell-entry CRUD preserves attribute order', () => {
    let xml = createReltable(MAP_FIXTURE);
    xml = addReltableRow(xml, 0);
    expect(parseMapReltables(xml)[0]!.rows).toHaveLength(2);

    xml = addReltableCellEntry(xml, 0, 0, 0, {
      href: 'concepts/intro.dita',
      navtitle: 'Intro',
      type: 'concept',
      linking: 'normal',
    });
    expect(xml).toContain(
      '<topicref href="concepts/intro.dita" navtitle="Intro" type="concept" linking="normal"/>',
    );

    xml = addReltableCellEntry(xml, 0, 0, 0, { keyref: 'intro' });
    xml = updateReltableCellEntry(xml, 0, 0, 0, 1, { href: 'concepts/arch.dita' });
    let cell = parseMapReltables(xml)[0]!.rows[0]!.cells[0]!;
    expect(cell.entries).toEqual([
      { href: 'concepts/intro.dita', navtitle: 'Intro', type: 'concept', linking: 'normal' },
      { href: 'concepts/arch.dita', keyref: 'intro' },
    ]);

    xml = updateReltableCellEntry(xml, 0, 0, 0, 1, { keyref: null, linking: 'targetonly' });
    cell = parseMapReltables(xml)[0]!.rows[0]!.cells[0]!;
    expect(cell.entries[1]).toEqual({ href: 'concepts/arch.dita', linking: 'targetonly' });

    xml = removeReltableCellEntry(xml, 0, 0, 0, 0);
    expect(parseMapReltables(xml)[0]!.rows[0]!.cells[0]!.entries).toEqual([
      { href: 'concepts/arch.dita', linking: 'targetonly' },
    ]);

    xml = deleteReltableRow(xml, 0, 1);
    expect(parseMapReltables(xml)[0]!.rows).toHaveLength(1);
    expectMapLossless(xml, 'map');

    // Out-of-range addresses are no-ops.
    expect(addReltableCellEntry(xml, 9, 0, 0, { href: 'x.dita' })).toBe(xml);
    expect(removeReltableCellEntry(xml, 0, 0, 9, 0)).toBe(xml);
  });

  it('supports multiple tables, title edits and deletion', () => {
    let xml = createReltable(MAP_FIXTURE, { title: 'First' });
    xml = createReltable(xml, { title: 'Second', preset: 'blank' });
    let tables = parseMapReltables(xml);
    expect(tables.map((t) => t.title)).toEqual(['First', 'Second']);

    xml = updateReltableTitle(xml, 1, 'Renamed');
    tables = parseMapReltables(xml);
    expect(tables.map((t) => t.title)).toEqual(['First', 'Renamed']);

    // Title of table 0 keeps its position while table 1 gains one.
    expect(parseMapReltables(updateReltableTitle(xml, 0, ''))[0]!.title).toBeUndefined();

    xml = deleteReltable(xml, 0);
    tables = parseMapReltables(xml);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.title).toBe('Renamed');
    expectMapLossless(xml, 'map');
  });

  it('reads and mutates <bookmap> reltables', () => {
    const tables = parseMapReltables(BOOKMAP_FIXTURE);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.columns).toEqual([{ type: 'concept' }, { type: 'task' }]);
    expect(tables[0]!.rows[0]!.cells[0]!.entries).toEqual([{ href: 'concepts/intro.dita' }]);

    let xml = addReltableColumn(BOOKMAP_FIXTURE, 0, { type: 'reference' });
    xml = addReltableRow(xml, 0);
    xml = addReltableCellEntry(xml, 0, 1, 2, { href: 'references/cli.dita', linking: 'none' });
    const table = parseMapReltables(xml)[0]!;
    expect(table.columns).toHaveLength(3);
    expect(table.rows.map((r) => r.cells.length)).toEqual([3, 3]);
    expect(table.rows[1]!.cells[2]!.entries).toEqual([
      { href: 'references/cli.dita', linking: 'none' },
    ]);
    expectMapLossless(xml, 'bookmap');

    const created = createReltable(BOOKMAP_FIXTURE, { title: 'Appendix relations' });
    const createdTables = parseMapReltables(created);
    expect(createdTables).toHaveLength(2);
    expect(createdTables[1]!.title).toBe('Appendix relations');
    const root = parseXml(created).document.documentElement!;
    const lastElement = Array.from(root.childNodes)
      .filter((n) => n.nodeType === 1)
      .map((n) => (n as { tagName: string }).tagName)
      .pop();
    expect(lastElement).toBe('reltable');
  });

  it('keeps cell <topicref> edges visible to the ReferenceGraph', () => {
    let xml = createReltable(MAP_FIXTURE);
    xml = addReltableCellEntry(xml, 0, 0, 1, { href: 'tasks/install.dita', linking: 'sourceonly' });

    const graph = new ReferenceGraph();
    graph.updateFromParsedDoc('maps/root.ditamap', parseXml(xml));
    const edges = graph.getFileEdges('maps/root.ditamap');
    const reltableEdge = edges.find((edge) => edge.rawValue === 'tasks/install.dita');

    expect(reltableEdge).toBeDefined();
    expect(reltableEdge!.kind).toBe('map-topicref');
    expect(reltableEdge!.sourceTagName).toBe('topicref');
    expect(reltableEdge!.targetFilePath).toBe('maps/tasks/install.dita');
    expect(graph.getIncomingFileEdges('maps/tasks/install.dita').length).toBeGreaterThan(0);
  });
});
