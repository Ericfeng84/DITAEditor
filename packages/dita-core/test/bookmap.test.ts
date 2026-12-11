import { describe, expect, it } from 'vitest';
import {
  ReferenceGraph,
  buildKeyspace,
  canMapNodeAcceptChild,
  classifyDitaFileKind,
  createMapTemplate,
  extractBookmapMetadata,
  extractDitaDocumentTitle,
  getAllowedMapChildTags,
  insertMapNode,
  isDitaMapPath,
  isDitaMapXml,
  parseDitaMap,
  parseXml,
  serializeXml,
  tryParseDitaMap,
  updateBookmapMetadata,
  updateMapTitle,
} from '../src/index.js';

const BOOKMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-model href="urn:oasis:names:tc:dita:rng:bookmap.rng" schematypens="http://relaxng.org/ns/structure/1.0"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<!-- Editorial comment on the book root -->
<bookmap id="product_book" xml:lang="zh-CN">
  <booktitle>
    <booklibrary>DITAEditor Series</booklibrary>
    <mainbooktitle>DITAEditor 产品手册</mainbooktitle>
    <booktitlealt>Product Manual</booktitlealt>
  </booktitle>
  <bookmeta>
    <?oxy_comment_start author="Docs" timestamp="20260101T101010"?>
    <bookid>
      <bookpartno>PN-001</bookpartno>
      <edition>2nd</edition>
      <isbn>978-7-111-00000-0</isbn>
      <booknumber>BN-42</booknumber>
    </bookid>
    <bookrights>
      <copyrfirst year="2019"/>
      <copyrlast year="2026"/>
      <bookowner>
        <organization>DITAEditor Team</organization>
      </bookowner>
    </bookrights>
    <publisherinformation>
      <publisher>Example Press</publisher>
      <printlocation>Beijing</printlocation>
    </publisherinformation>
    <author>Docs Team</author>
  </bookmeta>
  <frontmatter>
    <booklists>
      <toc/>
    </booklists>
    <preface navtitle="前言">
      <topicref href="topics/preface.dita"/>
    </preface>
  </frontmatter>
  <part navtitle="第一篇">
    <chapter navtitle="第 1 章">
      <topicref href="topics/intro.dita"/>
    </chapter>
  </part>
  <chapter navtitle="第 2 章">
    <topicref href="topics/install.dita"/>
  </chapter>
  <appendix navtitle="附录 A">
    <topicref href="topics/appendix-a.dita"/>
  </appendix>
  <backmatter>
    <booklists>
      <glossarylist>
        <glossref href="glossary/term.dita"/>
      </glossarylist>
      <indexlist/>
    </booklists>
  </backmatter>
  <reltable>
    <relrow>
      <relcell><topicref href="topics/intro.dita"/></relcell>
      <relcell><topicref href="topics/install.dita"/></relcell>
    </relrow>
  </reltable>
</bookmap>`;

describe('Bookmap classification & discovery', () => {
  it('classifies .ditamap and .bookmap as ditamap (case-insensitive)', () => {
    expect(classifyDitaFileKind('root.ditamap')).toBe('ditamap');
    expect(classifyDitaFileKind('manual.bookmap')).toBe('ditamap');
    expect(classifyDitaFileKind('MANUAL.BOOKMAP')).toBe('ditamap');
    expect(classifyDitaFileKind('topics/intro.dita')).toBe('topic');
  });

  it('exposes isDitaMapPath()', () => {
    expect(isDitaMapPath('a/b/root.ditamap')).toBe(true);
    expect(isDitaMapPath('a/b/manual.bookmap')).toBe(true);
    expect(isDitaMapPath('a/b/MANUAL.BookMap')).toBe(true);
    expect(isDitaMapPath('a/b/topic.dita')).toBe(false);
    expect(isDitaMapPath('a/b/filters.ditaval')).toBe(false);
  });

  it('recognizes a <bookmap> document as a DITA map', () => {
    expect(isDitaMapXml(BOOKMAP_XML)).toBe(true);
    expect(isDitaMapXml('<topic id="t"><title>T</title></topic>')).toBe(false);
  });
});

describe('parseDitaMap — bookmap support', () => {
  it('parses a <bookmap> root with kind, title and bookMeta', () => {
    const parsed = parseDitaMap(BOOKMAP_XML);
    expect(parsed.kind).toBe('bookmap');
    expect(parsed.rootTag).toBe('bookmap');
    expect(parsed.id).toBe('product_book');
    // The title comes from <booktitle>/<mainbooktitle>, never from an invalid <title>.
    expect(parsed.title).toBe('DITAEditor 产品手册');
    expect(parsed.bookMeta).toEqual({
      booklibrary: 'DITAEditor Series',
      mainbooktitle: 'DITAEditor 产品手册',
      booktitlealt: 'Product Manual',
      author: 'Docs Team',
      publisher: 'Example Press',
      edition: '2nd',
      booknumber: 'BN-42',
      isbn: '978-7-111-00000-0',
      copyrightHolder: 'DITAEditor Team',
      copyrightFirstYear: '2019',
      copyrightLastYear: '2026',
    });
  });

  it('keeps bookmap structural nodes in the tree', () => {
    const parsed = parseDitaMap(BOOKMAP_XML);
    // `<reltable>` is not a tree node (it stays lossless passthrough), the hierarchy nodes are.
    const rootTags = parsed.nodes.map((n) => n.tagName);
    expect(rootTags).toEqual(['frontmatter', 'part', 'chapter', 'appendix', 'backmatter']);

    const part = parsed.nodes[1]!;
    expect(part.tagName).toBe('part');
    expect(part.label).toBe('第一篇');
    expect(part.children.map((c) => c.tagName)).toEqual(['chapter']);

    const backmatter = parsed.nodes[4]!;
    const booklists = backmatter.children[0]!;
    expect(booklists.tagName).toBe('booklists');
    const glossarylist = booklists.children[0]!;
    expect(glossarylist.tagName).toBe('glossarylist');
    expect(glossarylist.children.map((c) => c.tagName)).toEqual(['glossref']);
  });

  it('collects topic references across frontmatter / part / chapter / appendix / backmatter', () => {
    const parsed = parseDitaMap(BOOKMAP_XML);
    const hrefs = [...new Set(parsed.references.map((r) => r.href))].sort();
    expect(hrefs).toEqual([
      'glossary/term.dita',
      'topics/appendix-a.dita',
      'topics/install.dita',
      'topics/intro.dita',
      'topics/preface.dita',
    ]);
  });

  it('tryParseDitaMap accepts a bookmap and rejects a topic root', () => {
    const ok = tryParseDitaMap(BOOKMAP_XML);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.parsed.kind).toBe('bookmap');

    const bad = tryParseDitaMap('<topic id="t"><title>T</title></topic>');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.message).toBe('Expected <map> or <bookmap> root element, got <topic>.');
    }
  });

  it('extractDitaDocumentTitle prefers <booktitle>/<mainbooktitle>', () => {
    expect(extractDitaDocumentTitle(BOOKMAP_XML)).toBe('DITAEditor 产品手册');
    // A stray <title> must not win over <mainbooktitle> in a bookmap.
    const withStrayTitle = BOOKMAP_XML.replace(
      '<booktitle>',
      '<title>Wrong</title>\n  <booktitle>',
    );
    expect(extractDitaDocumentTitle(withStrayTitle)).toBe('DITAEditor 产品手册');
  });

  it('extractBookmapMetadata returns {} for a plain map', () => {
    expect(extractBookmapMetadata('<map id="m"><title>T</title></map>')).toEqual({});
  });
});

describe('updateMapTitle — bookmap writes <booktitle>/<mainbooktitle>', () => {
  it('updates the existing mainbooktitle with a minimal diff', () => {
    const next = updateMapTitle(BOOKMAP_XML, 'New Book Title').xml;
    expect(next).toContain('<mainbooktitle>New Book Title</mainbooktitle>');
    expect(next).toContain(
      '<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">',
    );
    expect(next).toContain('<!-- Editorial comment on the book root -->');
    expect(next).toContain('<?xml-model href="urn:oasis:names:tc:dita:rng:bookmap.rng"');
    expect(next).not.toContain('<title>');
    expect(next).toContain('<booklibrary>DITAEditor Series</booklibrary>');
    expect(next).toContain('<booktitlealt>Product Manual</booktitlealt>');
  });

  it('creates <booktitle>/<mainbooktitle> when the bookmap has none', () => {
    const bare = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="b">
  <chapter navtitle="第 1 章"/>
</bookmap>`;
    const next = updateMapTitle(bare, 'Fresh Book').xml;
    expect(next).toContain('<booktitle>');
    expect(next).toContain('<mainbooktitle>Fresh Book</mainbooktitle>');
    // booktitle must precede the first chapter.
    expect(next.indexOf('<booktitle>')).toBeLessThan(next.indexOf('<chapter'));
    expect(parseDitaMap(next).title).toBe('Fresh Book');
  });

  it('still updates <title> for a plain map', () => {
    const next = updateMapTitle('<map id="m"><title>Old</title></map>', 'New').xml;
    expect(next).toContain('<title>New</title>');
    expect(next).not.toContain('booktitle');
  });
});

describe('updateBookmapMetadata — lossless minimal-diff patching', () => {
  it('returns the input unchanged for non-bookmap roots and empty patches', () => {
    const map = '<map id="m"><title>T</title></map>';
    expect(updateBookmapMetadata(map, { author: 'X' })).toBe(map);
    expect(updateBookmapMetadata(BOOKMAP_XML, {})).toBe(BOOKMAP_XML);
  });

  it('updates only the touched leaf and preserves DOCTYPE, comments, PIs and unknown children', () => {
    const next = updateBookmapMetadata(BOOKMAP_XML, { author: 'New Author' });
    expect(next).toContain('<author>New Author</author>');
    // Untouched leaves survive verbatim.
    expect(next).toContain('<edition>2nd</edition>');
    expect(next).toContain('<publisher>Example Press</publisher>');
    expect(next).toContain('<bookpartno>PN-001</bookpartno>');
    // Metadata plumbing survives.
    expect(next).toContain(
      '<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">',
    );
    expect(next).toContain('<!-- Editorial comment on the book root -->');
    expect(next).toContain('<?oxy_comment_start author="Docs" timestamp="20260101T101010"?>');
    expect(next).toContain('<?xml-model href="urn:oasis:names:tc:dita:rng:bookmap.rng"');
    // Exactly one line changed relative to the serialized baseline.
    const baseline = serializeXml(parseXml(BOOKMAP_XML, { position: false }));
    const before = baseline.split('\n');
    const after = next.split('\n');
    expect(after.length).toBe(before.length);
    const changed = after.filter((line, i) => line !== before[i]);
    expect(changed).toEqual(['    <author>New Author</author>']);
  });

  it('creates missing wrappers in OASIS slot order', () => {
    const bare = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="b">
  <booktitle>
    <mainbooktitle>Book</mainbooktitle>
  </booktitle>
  <frontmatter>
    <booklists>
      <toc/>
    </booklists>
  </frontmatter>
</bookmap>`;
    const next = updateBookmapMetadata(bare, {
      booklibrary: 'Series',
      author: 'A',
      publisher: 'P',
      edition: '3rd',
      booknumber: 'BN-7',
      isbn: '978-0',
      copyrightHolder: 'Org',
      copyrightFirstYear: '2020',
      copyrightLastYear: '2026',
    });
    // booktitle slot order: booklibrary before mainbooktitle.
    expect(next.indexOf('<booklibrary>Series</booklibrary>')).toBeLessThan(
      next.indexOf('<mainbooktitle>'),
    );
    // bookmeta must sit after booktitle and before frontmatter.
    expect(next.indexOf('<booktitle>')).toBeLessThan(next.indexOf('<bookmeta>'));
    expect(next.indexOf('<bookmeta>')).toBeLessThan(next.indexOf('<frontmatter>'));
    // bookmeta slot order mirrors `bookmeta.content`: author -> publisherinformation -> bookid ->
    // bookrights. DITA-OT rejects `--validate=yes` builds when `<author>` lands after `<bookid>`.
    expect(next.indexOf('<author>')).toBeLessThan(next.indexOf('<publisherinformation>'));
    expect(next.indexOf('<publisherinformation>')).toBeLessThan(next.indexOf('<bookid>'));
    expect(next.indexOf('<bookid>')).toBeLessThan(next.indexOf('<bookrights>'));
    // bookid slot order: edition -> isbn -> booknumber.
    expect(next.indexOf('<edition>')).toBeLessThan(next.indexOf('<isbn>'));
    expect(next.indexOf('<isbn>')).toBeLessThan(next.indexOf('<booknumber>'));
    // bookrights slot order: copyrfirst -> copyrlast -> bookowner.
    expect(next.indexOf('<copyrfirst')).toBeLessThan(next.indexOf('<copyrlast'));
    expect(next.indexOf('<copyrlast')).toBeLessThan(next.indexOf('<bookowner>'));

    expect(extractBookmapMetadata(next)).toEqual({
      booklibrary: 'Series',
      mainbooktitle: 'Book',
      author: 'A',
      publisher: 'P',
      edition: '3rd',
      booknumber: 'BN-7',
      isbn: '978-0',
      copyrightHolder: 'Org',
      copyrightFirstYear: '2020',
      copyrightLastYear: '2026',
    });
  });

  it('clears a field and prunes wrappers that became empty', () => {
    const next = updateBookmapMetadata(BOOKMAP_XML, { isbn: '', booknumber: '' });
    expect(next).not.toContain('<isbn>');
    expect(next).not.toContain('<booknumber>');
    // The wrapper survives because it still holds <bookpartno> / <edition>.
    expect(next).toContain('<bookid>');
    expect(next).toContain('<edition>2nd</edition>');

    const noRights = updateBookmapMetadata(BOOKMAP_XML, {
      copyrightFirstYear: '',
      copyrightLastYear: '',
      copyrightHolder: '',
    });
    expect(noRights).not.toContain('<bookrights>');
  });

  it('is idempotent for an unchanged patch', () => {
    const baseline = serializeXml(parseXml(BOOKMAP_XML, { position: false }));
    expect(updateBookmapMetadata(baseline, { author: 'Docs Team' })).toBe(baseline);
    const once = updateBookmapMetadata(baseline, { author: 'New Author' });
    const twice = updateBookmapMetadata(once, { author: 'New Author' });
    expect(twice).toBe(once);
  });

  it('round-trips through serializeXml without touching unrelated nodes', () => {
    const next = updateBookmapMetadata(BOOKMAP_XML, { publisher: 'New Press' });
    const reparsed = parseDitaMap(next);
    expect(reparsed.kind).toBe('bookmap');
    expect(reparsed.bookMeta?.publisher).toBe('New Press');
    expect(reparsed.nodes.map((n) => n.tagName)).toEqual([
      'frontmatter',
      'part',
      'chapter',
      'appendix',
      'backmatter',
    ]);
    // Deterministic formatting: a second serialization is a no-op.
    const serialized = serializeXml(parseXml(next, { position: false }));
    expect(serialized).toBe(next);
  });
});

describe('Guided constraints — getAllowedMapChildTags / canMapNodeAcceptChild', () => {
  it('offers the OASIS bookmap hierarchy on a <bookmap> root', () => {
    // Exact OASIS `bookmap.mod` order: title|booktitle, bookmeta, frontmatter, chapter*, part*,
    // (appendices | appendix*), backmatter, reltable*.
    expect(getAllowedMapChildTags('bookmap', 'bookmap')).toEqual([
      'title',
      'booktitle',
      'bookmeta',
      'frontmatter',
      'chapter',
      'part',
      'appendices',
      'appendix',
      'backmatter',
      'reltable',
    ]);
    expect(canMapNodeAcceptChild('bookmap', 'chapter', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('bookmap', 'appendices', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('bookmap', 'topicref', 'bookmap')).toBe(false);
    expect(canMapNodeAcceptChild('bookmap', 'title', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('bookmap', 'keydef', 'bookmap')).toBe(false);
  });

  it('offers chapters inside a part and topicrefs inside a chapter / appendix', () => {
    expect(getAllowedMapChildTags('part', 'bookmap')).toContain('chapter');
    expect(canMapNodeAcceptChild('part', 'chapter', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('chapter', 'topicref', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('chapter', 'topichead', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('chapter', 'topicgroup', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('chapter', 'part', 'bookmap')).toBe(false);
    expect(canMapNodeAcceptChild('appendix', 'topicref', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('appendix', 'chapter', 'bookmap')).toBe(false);
  });

  it('offers glossref / topicref inside a glossarylist and the generated lists in booklists', () => {
    expect(getAllowedMapChildTags('glossarylist', 'bookmap')).toEqual(
      expect.arrayContaining(['glossref', 'topicref']),
    );
    expect(canMapNodeAcceptChild('glossarylist', 'glossref', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('glossarylist', 'chapter', 'bookmap')).toBe(false);
    expect(getAllowedMapChildTags('booklists', 'bookmap')).toEqual([
      'abbrevlist',
      'bibliolist',
      'booklist',
      'figurelist',
      'glossarylist',
      'indexlist',
      'tablelist',
      'trademarklist',
      'toc',
    ]);
  });

  it('falls back to the plain map model and never blocks unknown parents', () => {
    expect(getAllowedMapChildTags('map', 'map')).toContain('topicref');
    expect(canMapNodeAcceptChild('map', 'topicref', 'map')).toBe(true);
    expect(canMapNodeAcceptChild('topicref', 'topicref', 'map')).toBe(true);
    // Unknown / specialized parents return no guidance at all — never a hard block.
    expect(getAllowedMapChildTags('my-specialized-part', 'bookmap')).toEqual([]);
    expect(canMapNodeAcceptChild('my-specialized-part', 'anything', 'bookmap')).toBe(true);
  });
});

describe('Slot-ordered insertion under <bookmap>', () => {
  const minimal = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="b">
  <booktitle>
    <mainbooktitle>Book</mainbooktitle>
  </booktitle>
  <chapter navtitle="第 1 章"/>
  <reltable>
    <relrow>
      <relcell><topicref href="a.dita"/></relcell>
      <relcell><topicref href="b.dita"/></relcell>
    </relrow>
  </reltable>
</bookmap>`;

  it('inserts frontmatter before the first chapter', () => {
    const { xml } = insertMapNode(minimal, { parentPath: null, tagName: 'frontmatter' });
    expect(xml.indexOf('<frontmatter')).toBeLessThan(xml.indexOf('<chapter'));
    expect(xml.indexOf('<booktitle>')).toBeLessThan(xml.indexOf('<frontmatter'));
  });

  it('inserts appendix after chapters but before backmatter / reltable', () => {
    const withBackmatter = minimal.replace(
      '  <reltable>',
      '  <backmatter>\n    <booklists>\n      <indexlist/>\n    </booklists>\n  </backmatter>\n  <reltable>',
    );
    const { xml } = insertMapNode(withBackmatter, { parentPath: null, tagName: 'appendix' });
    expect(xml.indexOf('<chapter')).toBeLessThan(xml.indexOf('<appendix'));
    expect(xml.indexOf('<appendix')).toBeLessThan(xml.indexOf('<backmatter'));
    expect(xml.indexOf('<backmatter')).toBeLessThan(xml.indexOf('<reltable'));
  });

  it('inserts backmatter before reltable', () => {
    const { xml } = insertMapNode(minimal, { parentPath: null, tagName: 'backmatter' });
    expect(xml.indexOf('<chapter')).toBeLessThan(xml.indexOf('<backmatter'));
    expect(xml.indexOf('<backmatter')).toBeLessThan(xml.indexOf('<reltable'));
  });

  it('inserts a chapter after the existing chapter and before reltable', () => {
    const { xml, insertedPath } = insertMapNode(minimal, {
      parentPath: null,
      tagName: 'chapter',
      navtitle: '第 2 章',
    });
    // Element-child path: [booktitle, chapter, new chapter]
    expect(insertedPath).toEqual([2]);
    expect(xml.indexOf('<chapter navtitle="第 1 章"/>')).toBeLessThan(
      xml.indexOf('<chapter navtitle="第 2 章"/>'),
    );
    expect(xml.indexOf('<chapter navtitle="第 2 章"/>')).toBeLessThan(xml.indexOf('<reltable'));
  });

  it('inserts a topicref inside a chapter at the exact tree index', () => {
    const parsed = parseDitaMap(minimal);
    const chapterPath = parsed.nodes.find((n) => n.tagName === 'chapter')!.elementPath;
    const { xml, insertedPath } = insertMapNode(minimal, {
      parentPath: chapterPath,
      tagName: 'topicref',
      attrs: [{ name: 'href', value: 'topics/intro.dita' }],
    });
    expect(insertedPath).toEqual([...chapterPath, 0]);
    expect(xml).toContain('<topicref href="topics/intro.dita"/>');
    expect(parseDitaMap(xml).kind).toBe('bookmap');
  });
});

describe('Bookmap template', () => {
  it('creates a bilingual OASIS bookmap', () => {
    const zh = createMapTemplate('bookmap', { id: 'my-book', title: '产品手册' });
    expect(zh).toContain(
      '<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">',
    );
    expect(zh).toContain('<bookmap id="my-book" xml:lang="zh-CN">');
    expect(zh).toContain('<mainbooktitle>产品手册</mainbooktitle>');
    expect(zh).toContain('<bookmeta>');
    expect(zh).toContain('<frontmatter>');
    expect(zh).toContain('<toc/>');
    expect(zh).toContain('<chapter navtitle="第 1 章"/>');
    expect(zh).toContain('<backmatter>');
    expect(zh).toContain('<glossarylist/>');
    expect(zh).toContain('<indexlist/>');
    expect(zh).not.toContain('<title>');

    const en = createMapTemplate('bookmap', {
      id: 'my-book',
      title: 'Product Manual',
      lang: 'en-US',
      subtitle: 'Second Edition',
      edition: '2nd',
    });
    expect(en).toContain('xml:lang="en-US"');
    expect(en).toContain('<mainbooktitle>Product Manual</mainbooktitle>');
    expect(en).toContain('<booktitlealt>Second Edition</booktitlealt>');
    expect(en).toContain('<edition>2nd</edition>');
    expect(en).toContain('<chapter navtitle="Chapter 1"/>');
  });

  it('produces a document that parses as a bookmap with metadata', () => {
    const parsed = parseDitaMap(createMapTemplate('bookmap', { id: 'b', title: 'Book' }));
    expect(parsed.kind).toBe('bookmap');
    expect(parsed.title).toBe('Book');
    expect(parsed.bookMeta?.mainbooktitle).toBe('Book');
    expect(parsed.nodes.map((n) => n.tagName)).toEqual(['frontmatter', 'chapter', 'backmatter']);
  });

  it('still creates a plain map for kind "map"', () => {
    const map = createMapTemplate('map', { id: 'm', title: 'Map' });
    expect(map).toContain('<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">');
    expect(map).toContain('<title>Map</title>');
  });
});

describe('Keyspace & ReferenceGraph traversal across a bookmap', () => {
  const workspace: Record<string, string> = {
    'manual.bookmap': `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="book">
  <booktitle>
    <mainbooktitle>Book</mainbooktitle>
  </booktitle>
  <frontmatter>
    <preface navtitle="Preface">
      <topicref href="topics/preface.dita"/>
    </preface>
  </frontmatter>
  <part navtitle="Part I">
    <chapter navtitle="Chapter 1">
      <topicref href="topics/intro.dita"/>
      <keydef keys="prod_name" href="topics/prod.dita"/>
    </chapter>
  </part>
  <appendix navtitle="Appendix A">
    <topicref href="topics/appendix.dita"/>
  </appendix>
  <backmatter>
    <booklists>
      <glossarylist>
        <glossref href="glossary/term.dita"/>
      </glossarylist>
    </booklists>
  </backmatter>
  <mapref href="maps/keys.bookmap"/>
</bookmap>`,
    'maps/keys.bookmap': `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="keys">
  <booktitle>
    <mainbooktitle>Keys</mainbooktitle>
  </booktitle>
  <chapter navtitle="Keys">
    <keydef keys="version" href="../topics/version.dita"/>
  </chapter>
</bookmap>`,
    'topics/preface.dita': '<topic id="preface"><title>Preface</title><body/></topic>',
    'topics/intro.dita': '<topic id="intro"><title>Intro</title><body/></topic>',
    'topics/prod.dita': '<topic id="prod"><title>Prod</title><body/></topic>',
    'topics/appendix.dita': '<topic id="appendix"><title>Appendix</title><body/></topic>',
    'topics/version.dita': '<topic id="version"><title>Version</title><body/></topic>',
    'glossary/term.dita':
      '<glossentry id="term"><glossterm>Term</glossterm><glossdef>Def</glossdef></glossentry>',
  };

  const readFile = (path: string) => workspace[path] ?? null;

  it('builds a keyspace that traverses part / chapter / backmatter and expands .bookmap submaps', () => {
    const keyspace = buildKeyspace('manual.bookmap', readFile);
    expect(keyspace.keys['prod_name']).toBeTruthy();
    expect(keyspace.keys['prod_name']?.resolvedHref).toBe('topics/prod.dita');
    // The `.bookmap` submap is expanded like a `.ditamap`.
    expect(keyspace.keys['version']).toBeTruthy();
    expect(keyspace.keys['version']?.resolvedHref).toBe('topics/version.dita');
    expect(keyspace.referencedTopics.sort()).toEqual([
      'glossary/term.dita',
      'topics/appendix.dita',
      'topics/intro.dita',
      'topics/preface.dita',
      'topics/prod.dita',
      'topics/version.dita',
    ]);
  });

  it('extracts reference edges for topicref, keydef, glossref and .bookmap mapref', () => {
    const graph = new ReferenceGraph();
    graph.updateFromParsedDoc('manual.bookmap', parseXml(workspace['manual.bookmap']!, { position: false }));
    const edges = graph.getFileEdges('manual.bookmap');

    const kinds = edges.map((e) => e.kind).sort();
    expect(kinds).toContain('map-topicref');
    expect(kinds).toContain('map-keydef');
    expect(kinds).toContain('map-mapref');

    const targets = edges.map((e) => e.targetFilePath).filter(Boolean).sort();
    expect(targets).toEqual([
      'glossary/term.dita',
      'maps/keys.bookmap',
      'topics/appendix.dita',
      'topics/intro.dita',
      'topics/preface.dita',
      'topics/prod.dita',
    ]);

    // The bookmap file itself is classified as a map and titled from <mainbooktitle>.
    const meta = graph.getFileMeta('manual.bookmap');
    expect(meta?.kind).toBe('ditamap');
    expect(meta?.rootTag).toBe('bookmap');
    expect(meta?.title).toBe('Book');
  });
});
