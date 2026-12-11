import { describe, expect, it } from 'vitest';
import {
  checkXmlStructure,
  parseXml,
  repairBookmapStructure,
  serializeXml,
} from '../src/index.js';

/**
 * Fixture mirroring the broken shape of the reported `map_xow2.ditamap`:
 * a `<keydef>` on the `<bookmap>` root, navigation entries after `<backmatter>`,
 * `<part>` before `<chapter>`, and a `<glossarylist>` directly inside `<backmatter>`.
 */
const BROKEN_BOOKMAP = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<?xml-model href="bookmap.rng" schematypens="http://relaxng.org/ns/structure/1.0"?>
<!-- hand-written bookmap -->
<bookmap id="xow2" xml:lang="en" xmlns:ditaarch="http://dita.oasis-open.org/architecture/2005/">
  <booktitle>
    <mainbooktitle>XOW2 Handbook</mainbooktitle>
  </booktitle>
  <keydef keys="prod_name" href="topics/overview.dita">
    <topicmeta>
      <keywords>
        <keyword>XOW2</keyword>
      </keywords>
    </topicmeta>
  </keydef>
  <part navtitle="Part One">
    <chapter navtitle="Inside Part"/>
  </part>
  <chapter navtitle="First"/>
  <backmatter>
    <glossarylist>
      <glossref href="glossary.dita" keys="glossary"/>
    </glossarylist>
    <indexlist/>
  </backmatter>
  <topicref href="topics/orphan.dita" navtitle="Orphan"/>
  <mapref href="sub/extra.ditamap"/>
</bookmap>
`;

describe('repairBookmapStructure', () => {
  it('repairs a map_xow2-shaped bookmap into a valid OASIS bookmap', () => {
    const result = repairBookmapStructure(BROKEN_BOOKMAP);
    const xml = result.xml;

    expect(result.changed).toBe(true);
    expect(result.actions.map((action) => action.kind)).toEqual(
      expect.arrayContaining([
        'create-frontmatter',
        'move-keydef-to-frontmatter',
        'wrap-nav-in-chapter',
        'create-booklists',
        'move-backmatter-list-to-booklists',
        'reorder-bookmap-children',
      ]),
    );
    expect(result.remainingIssues).toEqual([]);
    expect(checkXmlStructure(xml).ok).toBe(true);

    // Prolog and root metadata are byte-preserved.
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">');
    expect(xml).toContain('<?xml-model href="bookmap.rng"');
    expect(xml).toContain('<!-- hand-written bookmap -->');
    expect(xml).toContain(
      '<bookmap id="xow2" xml:lang="en" xmlns:ditaarch="http://dita.oasis-open.org/architecture/2005/">',
    );
    expect(xml).toContain('<keydef keys="prod_name" href="topics/overview.dita">');

    // (1) The direct `<keydef>` now lives in `<frontmatter>`, which sits before the first chapter.
    const frontmatterIdx = xml.indexOf('<frontmatter>');
    expect(frontmatterIdx).toBeGreaterThan(-1);
    expect(frontmatterIdx).toBeLessThan(xml.indexOf('<chapter'));
    expect(xml.slice(frontmatterIdx)).toMatch(/<frontmatter>[\s\S]*<keydef keys="prod_name"/);

    // (2) Direct nav entries became chapters inserted in the chapter slot (before `<part>`).
    expect(xml).toContain('<chapter navtitle="Orphan">');
    expect(xml).toContain('<chapter navtitle="extra">');
    expect(xml.indexOf('<chapter navtitle="Orphan">')).toBeLessThan(xml.indexOf('<part '));
    expect(xml.indexOf('<chapter navtitle="extra">')).toBeLessThan(xml.indexOf('<part '));

    // (3) `<glossarylist>` / `<indexlist>` moved under `<backmatter>/<booklists>`.
    expect(xml).toMatch(/<backmatter>\s*<booklists>/);
    expect(xml).not.toMatch(/<backmatter>\s*<glossarylist>/);
    expect(xml).not.toMatch(/<backmatter>\s*<indexlist>/);

    // (4) OASIS slot order: booktitle -> frontmatter -> chapter* -> part* -> backmatter.
    expect(xml.indexOf('<booktitle>')).toBeLessThan(frontmatterIdx);
    expect(xml.indexOf('<part navtitle="Part One">')).toBeLessThan(xml.indexOf('<backmatter>'));
    expect(xml.indexOf('<chapter navtitle="First"/>')).toBeLessThan(
      xml.indexOf('<part navtitle="Part One">'),
    );

    // The repaired map is a serialization fixed point.
    expect(serializeXml(parseXml(xml, { position: false }))).toBe(xml);
  });

  it('is idempotent', () => {
    const once = repairBookmapStructure(BROKEN_BOOKMAP);
    const twice = repairBookmapStructure(once.xml);
    expect(twice.changed).toBe(false);
    expect(twice.actions).toEqual([]);
    expect(twice.xml).toBe(once.xml);
    expect(twice.remainingIssues).toEqual([]);
  });

  it('reuses an existing <frontmatter> and <booklists> instead of duplicating them', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bookmap id="b">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <frontmatter>
    <booklists>
      <toc/>
    </booklists>
  </frontmatter>
  <keydef keys="k" href="a.dita"/>
  <chapter navtitle="C"/>
  <backmatter>
    <booklists>
      <toc/>
    </booklists>
    <indexlist/>
  </backmatter>
</bookmap>
`;
    const result = repairBookmapStructure(xml);
    expect(result.xml.match(/<frontmatter>/g)).toHaveLength(1);
    expect(result.xml.match(/<booklists>/g)).toHaveLength(2);
    expect(result.xml).toMatch(/<frontmatter>[\s\S]*<toc\/>[\s\S]*<keydef keys="k"/);
    expect(result.xml).toMatch(/<backmatter>[\s\S]*<booklists>[\s\S]*<indexlist\/>/);
    expect(result.changed).toBe(true);
    expect(repairBookmapStructure(result.xml).changed).toBe(false);
  });

  it('reorders out-of-order direct children without moving anything else', () => {
    const xml = `<?xml version="1.0"?>
<bookmap id="b">
  <reltable>
    <relrow>
      <relcell/>
    </relrow>
  </reltable>
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <chapter navtitle="One"/>
  <bookmeta>
    <author>Team</author>
  </bookmeta>
</bookmap>
`;
    const result = repairBookmapStructure(xml);
    expect(result.changed).toBe(true);
    expect(result.actions.map((action) => action.kind)).toEqual(['reorder-bookmap-children']);
    expect(result.xml).toContain('<?xml version="1.0"?>');
    expect(result.remainingIssues).toEqual([]);
    const idx = (tag: string) => result.xml.indexOf(`<${tag}`);
    expect(idx('booktitle')).toBeLessThan(idx('bookmeta'));
    expect(idx('bookmeta')).toBeLessThan(idx('chapter'));
    expect(idx('chapter')).toBeLessThan(idx('reltable'));
    expect(repairBookmapStructure(result.xml).changed).toBe(false);
  });

  it('leaves a valid bookmap untouched', () => {
    const valid = `<?xml version="1.0" encoding="UTF-8"?>
<bookmap id="ok">
  <booktitle>
    <mainbooktitle>Book</mainbooktitle>
  </booktitle>
  <frontmatter>
    <keydef keys="k" href="a.dita"/>
  </frontmatter>
  <chapter navtitle="One">
    <topicref href="one.dita"/>
  </chapter>
  <appendices>
    <appendix navtitle="A"/>
  </appendices>
  <backmatter>
    <booklists>
      <glossarylist>
        <glossref href="g.dita"/>
      </glossarylist>
    </booklists>
  </backmatter>
  <reltable>
    <relrow>
      <relcell/>
    </relrow>
  </reltable>
</bookmap>
`;
    const result = repairBookmapStructure(valid);
    expect(result.changed).toBe(false);
    expect(result.xml).toBe(valid);
    expect(result.remainingIssues).toEqual([]);
  });

  it('returns non-bookmap documents untouched', () => {
    const map = `<?xml version="1.0"?>
<map id="m">
  <title>M</title>
  <topicref href="a.dita"/>
</map>
`;
    const result = repairBookmapStructure(map);
    expect(result.changed).toBe(false);
    expect(result.xml).toBe(map);
    expect(result.actions).toEqual([]);
  });

  it('uses the configured fallback navtitle for wrapped nav entries', () => {
    const xml = `<?xml version="1.0"?>
<bookmap id="b">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <topicref href="topics/intro.dita"/>
</bookmap>
`;
    const result = repairBookmapStructure(xml, { wrappedChapterTitle: 'Chapter X' });
    expect(result.xml).toContain('<chapter navtitle="intro">');
    expect(result.xml).toContain('<topicref href="topics/intro.dita"/>');

    const fallback = repairBookmapStructure(
      `<?xml version="1.0"?>\n<bookmap id="b">\n  <topicgroup/>\n</bookmap>\n`,
      { wrappedChapterTitle: 'Chapter X' },
    );
    expect(fallback.xml).toContain('<chapter navtitle="Chapter X">');
  });

  /**
   * P1 Browser QA: `MapTreePanel` recomputes the repair offer inside a `useMemo` on every keystroke,
   * so a half-typed / duplicated / unclosed document must return a clean no-op instead of throwing.
   */
  it('returns a clean no-op for malformed XML instead of throwing', () => {
    const malformed = [
      // Duplicated XML declaration — the shape reported after a bad paste / AI splice.
      `<?xml version="1.0" encoding="UTF-8"?>\n<?xml version="1.0" encoding="UTF-8"?>\n<bookmap id="b"><booktitle><mainbooktitle>B</mainbooktitle></booktitle></bookmap>`,
      // Unclosed / crossed tags while the author is still typing.
      '<bookmap id="b"><chapter><booktitle></bookmap>',
      '<bookmap id="b"><chapter navtitle="One"/>',
    ];

    for (const xml of malformed) {
      const result = repairBookmapStructure(xml);
      expect(result.changed).toBe(false);
      expect(result.actions).toEqual([]);
      expect(result.remainingIssues).toEqual([]);
      expect(result.xml).toBe(xml);
    }
  });
});
