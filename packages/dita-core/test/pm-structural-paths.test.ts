import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  extractTranslatableSegments,
  indexPmStructuralPaths,
  parseAttributeStructuralPath,
  xmlToPmDoc,
  type TranslatableSegment,
} from '@dita/core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

const FIXTURE_FILES = readdirSync(FIXTURES_DIR)
  .filter((name) => name.endsWith('.dita'))
  .sort();

function fixtureXml(name: string): string {
  return readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

/**
 * Non-attribute segments are the ones the Phase 21 immersive canvas anchors on: their
 * `structuralPath` addresses an element that must exist in the ProseMirror document.
 */
function elementSegments(segments: TranslatableSegment[]): TranslatableSegment[] {
  return segments.filter((segment) => segment.attributeName === undefined);
}

function attributeSegments(segments: TranslatableSegment[]): TranslatableSegment[] {
  return segments.filter((segment) => segment.attributeName !== undefined);
}

/** Every element segment of `xml` must hit the ProseMirror index with a matching tag name. */
function expectAllElementSegmentsIndexed(xml: string, label: string): void {
  const segments = extractTranslatableSegments(xml);
  expect(segments.length).toBeGreaterThan(0);

  const pmDoc = xmlToPmDoc(xml).pmDoc;
  const index = indexPmStructuralPaths(pmDoc);

  const misses: string[] = [];
  for (const segment of elementSegments(segments)) {
    const entry = index.get(segment.structuralPath);
    if (!entry) {
      misses.push(`${label}: missing ${segment.structuralPath} (${segment.elementTag})`);
      continue;
    }
    if (entry.tagName !== segment.elementTag) {
      misses.push(
        `${label}: tag mismatch ${segment.structuralPath}: ${entry.tagName} !== ${segment.elementTag}`,
      );
      continue;
    }
    if (entry.nodeSize <= 0 || entry.pos < 0) {
      misses.push(`${label}: bad geometry ${segment.structuralPath}`);
    }
  }
  expect(misses).toEqual([]);

  // Attribute segments (`/map[0]/topichead[0]/@navtitle`) address their owning element: that
  // element must be indexed too, so an immersive view can anchor attribute-only rows.
  for (const segment of attributeSegments(segments)) {
    const parsed = parseAttributeStructuralPath(segment.structuralPath);
    if (!parsed) continue;
    const entry = index.get(parsed.elementPath);
    if (!entry) {
      misses.push(`${label}: missing attribute owner ${parsed.elementPath}`);
      continue;
    }
    if (entry.tagName !== segment.elementTag) {
      misses.push(
        `${label}: attribute owner mismatch ${parsed.elementPath}: ${entry.tagName} !== ${segment.elementTag}`,
      );
    }
  }
  expect(misses).toEqual([]);
}

describe('indexPmStructuralPaths — fixture-wide parity with extractTranslatableSegments', () => {
  it('finds at least the ten golden topic fixtures', () => {
    expect(FIXTURE_FILES.length).toBeGreaterThanOrEqual(10);
  });

  for (const name of FIXTURE_FILES) {
    it(`indexes every segment of ${name}`, () => {
      expectAllElementSegmentsIndexed(fixtureXml(name), name);
    });
  }
});

describe('indexPmStructuralPaths — geometry', () => {
  it('reports positions that resolve to the indexed node itself', () => {
    const xml = `<task id="t"><title>Deploy</title><taskbody><steps>
      <step><cmd>Click <b>Save</b></cmd></step>
      <step><cmd>Wait</cmd></step>
    </steps></taskbody></task>`;
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    const index = indexPmStructuralPaths(pmDoc);

    const cmd = index.get('/task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]');
    expect(cmd).toBeDefined();
    expect(cmd!.tagName).toBe('cmd');
    const node = pmDoc.nodeAt(cmd!.pos);
    expect(node).not.toBeNull();
    expect(node!.type.name).toBe('dita_cmd');
    expect(node!.nodeSize).toBe(cmd!.nodeSize);

    // 0-based per-tag sibling counters, one entry per element and nothing per text node.
    expect(index.has('/task[0]/title[0]')).toBe(true);
    expect(index.has('/task[0]/title[1]')).toBe(false);
    expect(index.has('/task[0]/taskbody[0]/steps[0]/step[2]')).toBe(false);
    expect(index.has('/task[0]/taskbody[0]/steps[0]/step[0]/cmd[0]/b[0]')).toBe(true);
    expect(index.get('/task[0]/taskbody[0]/steps[0]/step[0]/cmd[0]/b[0]')!.tagName).toBe('b');
    expect(index.has('/task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]/b[0]')).toBe(false);
  });

  it('does not count text, comments, PIs or CDATA as siblings', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<concept id="c"><title>T</title>
<conbody>
  <!-- leading comment -->
  <p>first</p>
  <?some-pi value?>
  <p>second</p>
  <p><![CDATA[third]]></p>
</conbody></concept>`;
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    const index = indexPmStructuralPaths(pmDoc);

    expect(index.get('/concept[0]/conbody[0]/p[0]')!.tagName).toBe('p');
    expect(index.get('/concept[0]/conbody[0]/p[1]')!.tagName).toBe('p');
    expect(index.get('/concept[0]/conbody[0]/p[2]')!.tagName).toBe('p');
    expect(index.has('/concept[0]/conbody[0]/p[3]')).toBe(false);
  });

  it('flattens xml_text_block wrappers into the enclosing element counters', () => {
    // Bare text inside `<li>` becomes a virtual `xml_text_block`; the `<p>` siblings that follow
    // must keep their own `p[n]` numbering, exactly like the slimdom element tree.
    const xml = `<topic id="t"><title>T</title><body>
      <ul>
        <li>bare text <p>nested one</p><p>nested two</p></li>
        <li><p>only block</p></li>
      </ul>
    </body></topic>`;
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    const index = indexPmStructuralPaths(pmDoc);

    expect(index.get('/topic[0]/body[0]/ul[0]/li[0]')!.tagName).toBe('li');
    expect(index.get('/topic[0]/body[0]/ul[0]/li[0]/p[0]')!.tagName).toBe('p');
    expect(index.get('/topic[0]/body[0]/ul[0]/li[0]/p[1]')!.tagName).toBe('p');
    expect(index.get('/topic[0]/body[0]/ul[0]/li[1]/p[0]')!.tagName).toBe('p');
    expect(index.has('/topic[0]/body[0]/ul[0]/li[0]/p[2]')).toBe(false);

    // Every element segment agrees.
    expectAllElementSegmentsIndexed(xml, 'xml_text_block');
  });

  it('treats dita_p_block as `p` and counts it with plain `p` siblings', () => {
    // A `<p>` that contains block children maps to `dita_p_block`; both variants must share the
    // `p[n]` counter so the path still matches slimdom.
    const xml = `<topic id="t"><title>T</title><body>
      <p>plain</p>
      <p>with list<ul><li>a</li><li>b</li></ul></p>
      <p>plain again</p>
    </body></topic>`;
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    const index = indexPmStructuralPaths(pmDoc);

    const p0 = index.get('/topic[0]/body[0]/p[0]');
    const p1 = index.get('/topic[0]/body[0]/p[1]');
    const p2 = index.get('/topic[0]/body[0]/p[2]');
    expect(p0?.tagName).toBe('p');
    expect(p1?.tagName).toBe('p');
    expect(p2?.tagName).toBe('p');
    expect(pmDoc.nodeAt(p1!.pos)!.type.name).toBe('dita_p_block');
    expect(index.get('/topic[0]/body[0]/p[1]/ul[0]/li[1]')?.tagName).toBe('li');
    expect(index.has('/topic[0]/body[0]/p[3]')).toBe(false);

    expectAllElementSegmentsIndexed(xml, 'dita_p_block');
  });

  it('indexes cals_colspec, cals_row/cals_entry and unknown pass-through elements', () => {
    const xml = `<reference id="r"><title>T</title><refbody>
      <table id="tbl"><title>Table</title>
        <tgroup cols="2">
          <colspec colnum="1" colname="c1" colwidth="1*"/>
          <colspec colnum="2" colname="c2" colwidth="2*"/>
          <thead><row><entry>H1</entry><entry>H2</entry></row></thead>
          <tbody>
            <row><entry namest="c1" nameend="c2">merged</entry></row>
            <row morerows="0"><entry>a</entry><entry>b</entry></row>
          </tbody>
        </tgroup>
      </table>
      <my-specialized-block outputclass="x">custom body text</my-specialized-block>
      <section><p>tail</p></section>
    </refbody></reference>`;
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    const index = indexPmStructuralPaths(pmDoc);
    const tgroup = '/reference[0]/refbody[0]/table[0]/tgroup[0]';

    expect(index.get(`${tgroup}/colspec[0]`)!.tagName).toBe('colspec');
    expect(index.get(`${tgroup}/colspec[1]`)!.tagName).toBe('colspec');
    expect(index.get(`${tgroup}/thead[0]/row[0]/entry[1]`)!.tagName).toBe('entry');
    expect(index.get(`${tgroup}/tbody[0]/row[1]/entry[1]`)!.tagName).toBe('entry');
    expect(index.has(`${tgroup}/colspec[2]`)).toBe(false);

    const unknown = index.get('/reference[0]/refbody[0]/my-specialized-block[0]');
    expect(unknown).toBeDefined();
    expect(unknown!.tagName).toBe('my-specialized-block');
    expect(index.get('/reference[0]/refbody[0]/section[0]')!.tagName).toBe('section');

    expectAllElementSegmentsIndexed(xml, 'cals + unknown');
  });

  it('keeps multiple tgroups and their colspecs distinct', () => {
    const xml = `<reference id="r"><title>T</title><refbody>
      <table><tgroup cols="1"><colspec colname="a"/><tbody><row><entry>one</entry></row></tbody></tgroup>
      <tgroup cols="1"><colspec colname="b"/><tbody><row><entry>two</entry></row></tbody></tgroup></table>
    </refbody></reference>`;
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    const index = indexPmStructuralPaths(pmDoc);
    const table = '/reference[0]/refbody[0]/table[0]';

    expect(index.get(`${table}/tgroup[0]/colspec[0]`)!.tagName).toBe('colspec');
    expect(index.get(`${table}/tgroup[1]/colspec[0]`)!.tagName).toBe('colspec');
    expect(index.get(`${table}/tgroup[1]/tbody[0]/row[0]/entry[0]`)!.tagName).toBe('entry');

    expectAllElementSegmentsIndexed(xml, 'multi-tgroup');
  });

  it('handles a wrapped `xml:space="preserve"` codeblock and fig/image blocks', () => {
    const xml = `<concept id="c"><title>T</title><conbody>
      <fig><title>Shot</title><image href="a.png"><alt>Alt</alt></image><desc>Cap</desc></fig>
      <codeblock outputclass="lang-js"><![CDATA[const a = 1;
if (a) { b(); }]]></codeblock>
      <section><p>tail</p></section>
    </conbody></concept>`;
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    const index = indexPmStructuralPaths(pmDoc);

    expect(index.get('/concept[0]/conbody[0]/fig[0]/image[0]')!.tagName).toBe('image');
    expect(index.get('/concept[0]/conbody[0]/fig[0]/desc[0]')!.tagName).toBe('desc');
    expect(index.get('/concept[0]/conbody[0]/codeblock[0]')!.tagName).toBe('codeblock');
    expect(index.get('/concept[0]/conbody[0]/section[0]')!.tagName).toBe('section');

    expectAllElementSegmentsIndexed(xml, 'fig/codeblock');
  });

  it('indexes a map root including mapref and navtitle attribute owners', () => {
    const xml = `<map id="m">
      <title>Root</title>
      <topichead navtitle="Group"><topicref href="a.dita"/></topichead>
      <mapref href="sub/sub.ditamap" format="ditamap"/>
    </map>`;
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    const index = indexPmStructuralPaths(pmDoc);

    expect(index.get('/map[0]/title[0]')!.tagName).toBe('title');
    expect(index.get('/map[0]/topichead[0]')!.tagName).toBe('topichead');
    expect(index.get('/map[0]/topichead[0]/topicref[0]')!.tagName).toBe('topicref');
    expect(index.get('/map[0]/mapref[0]')!.tagName).toBe('mapref');

    expectAllElementSegmentsIndexed(xml, 'map');
  });

  it('returns an empty index for a document without DITA elements', () => {
    expect(indexPmStructuralPaths(xmlToPmDoc('<topic id="t"/>').pmDoc).size).toBe(1);
  });
});
