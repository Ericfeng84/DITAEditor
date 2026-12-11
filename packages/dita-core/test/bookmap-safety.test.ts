import { describe, expect, it } from 'vitest';
import {
  canMapNodeAcceptChild,
  checkMapChildInsertion,
  DitaSemanticIndex,
  getAllowedMapChildTags,
  getInsertableMapChildTags,
  formatStructureIssue,
  insertMapKeydef,
  insertMapNode,
  isMapEmptyElement,
  moveMapNodes,
  mountTopicsIntoExistingMap,
  parseXml,
  serializeXml,
  transferMapNode,
  validateDitaFileForCheckin,
  type PlannedTopicNode,
} from '../src/index.js';

const BOOKMAP = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="b" xml:lang="en">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <chapter navtitle="One"/>
  <chapter navtitle="Two"/>
  <part navtitle="P"/>
  <backmatter>
    <booklists>
      <toc/>
    </booklists>
  </backmatter>
  <reltable>
    <relrow>
      <relcell/>
    </relrow>
  </reltable>
</bookmap>
`;

/** Direct element children of the root, plus their serialized tag order. */
function rootTags(xml: string): string[] {
  const root = parseXml(xml, { position: false }).document.documentElement;
  if (!root) return [];
  const tags: string[] = [];
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 1) tags.push((child as { tagName: string }).tagName);
  }
  return tags;
}

function chapterOrder(xml: string): string[] {
  return Array.from(xml.matchAll(/<chapter navtitle="([^"]*)"\/>/g)).map((m) => m[1]!);
}

describe('isMapEmptyElement / canMapNodeAcceptChild (modelled EMPTY vs unknown)', () => {
  it('knows all 12 OASIS bookmap EMPTY elements', () => {
    for (const tag of [
      'bookabstract',
      'dedication',
      'amendments',
      'colophon',
      'toc',
      'figurelist',
      'tablelist',
      'abbrevlist',
      'trademarklist',
      'bibliolist',
      'indexlist',
      'booklist',
    ]) {
      expect(isMapEmptyElement(tag)).toBe(true);
      expect(canMapNodeAcceptChild(tag, 'p', 'bookmap')).toBe(false);
      expect(getAllowedMapChildTags(tag, 'bookmap')).toEqual([]);
    }
    expect(isMapEmptyElement('chapter')).toBe(false);
    expect(isMapEmptyElement('abbreviatedlist')).toBe(false);
  });

  it('keeps truly unknown / specialized parents permissive', () => {
    expect(canMapNodeAcceptChild('my-specialized-part', 'anything', 'bookmap')).toBe(true);
    expect(canMapNodeAcceptChild('mapref', 'topicmeta', 'map')).toBe(true);
    // Modelled containers still reject known-forbidden children.
    expect(canMapNodeAcceptChild('frontmatter', 'chapter', 'bookmap')).toBe(false);
    expect(canMapNodeAcceptChild('backmatter', 'glossarylist', 'bookmap')).toBe(false);
    expect(canMapNodeAcceptChild('chapter', 'topicref', 'bookmap')).toBe(true);
  });
});

describe('checkMapChildInsertion / getInsertableMapChildTags', () => {
  it('rejects a <keydef> on the <bookmap> root but allows chapters', () => {
    const keydef = checkMapChildInsertion(BOOKMAP, null, 'keydef');
    expect(keydef.ok).toBe(false);
    expect(keydef.issue?.code).toBe('child-not-allowed');
    expect(keydef.issue?.parentTag).toBe('bookmap');

    const chapter = checkMapChildInsertion(BOOKMAP, null, 'chapter');
    expect(chapter.ok).toBe(true);
    expect(chapter.index).toBeTypeOf('number');

    const nav = checkMapChildInsertion(BOOKMAP, null, 'topicref');
    expect(nav.ok).toBe(false);
  });

  it('enforces cardinality and the exclusive (appendices | appendix*) slot', () => {
    const withFrontmatter = `<?xml version="1.0"?>
<bookmap id="b">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <frontmatter>
    <keydef keys="k" href="a.dita"/>
  </frontmatter>
  <chapter navtitle="One"/>
</bookmap>
`;
    const duplicateFrontmatter = checkMapChildInsertion(withFrontmatter, null, 'frontmatter');
    expect(duplicateFrontmatter.ok).toBe(false);
    expect(duplicateFrontmatter.issue?.code).toBe('child-cardinality');

    const withAppendix = `<?xml version="1.0"?>
<bookmap id="b">
  <appendices>
    <appendix navtitle="A"/>
  </appendices>
</bookmap>
`;
    const mixing = checkMapChildInsertion(withAppendix, null, 'appendix');
    expect(mixing.ok).toBe(false);
    expect(mixing.issue?.code).toBe('slot-exclusive');
    expect(checkMapChildInsertion(withAppendix, null, 'reltable').ok).toBe(true);

    // `appendices` is `?`, `appendix*` is unlimited: two appendices must be rejected.
    const twoAppendices = `<?xml version="1.0"?>
<bookmap id="b">
  <appendices>
    <appendix navtitle="A"/>
  </appendices>
  <appendix navtitle="B"/>
</bookmap>
`;
    const second = checkMapChildInsertion(twoAppendices, null, 'appendices');
    expect(second.ok).toBe(false);
    // `appendices?` is already satisfied by the first one, so the violation is cardinality;
    // mixing `appendices` with a sibling `appendix` is what trips `slot-exclusive`.
    expect(second.issue?.code).toBe('child-cardinality');
  });

  it('refuses children of an EMPTY element', () => {
    const xml = `<?xml version="1.0"?>
<bookmap id="b">
  <backmatter>
    <booklists>
      <toc/>
    </booklists>
  </backmatter>
</bookmap>
`;
    // Paths are element-child indices: root -> backmatter [0] -> booklists [0] -> toc [0].
    const tocChildren = checkMapChildInsertion(xml, [0, 0, 0], 'topicref');
    expect(tocChildren.ok).toBe(false);
    expect(tocChildren.issue?.code).toBe('child-not-allowed');
    const tocChildrenUnknownTag = checkMapChildInsertion(xml, [0, 0, 0], 'specialized-thing');
    expect(tocChildrenUnknownTag.ok).toBe(false);
    const booklistsChildren = checkMapChildInsertion(xml, [0, 0], 'glossarylist');
    expect(booklistsChildren.ok).toBe(true);
  });

  it('lists insertable tags by membership, cardinality and exclusivity', () => {
    // `booktitle` already fills the exclusive `(title | booktitle)` slot and `backmatter` is
    // already present, so only the still-legal tags are offered.
    expect(getInsertableMapChildTags(BOOKMAP, null)).toEqual([
      'bookmeta',
      'frontmatter',
      'chapter',
      'part',
      'appendices',
      'appendix',
      'reltable',
    ]);

    const withFrontmatter = BOOKMAP.replace(
      '<chapter navtitle="One"/>',
      '<frontmatter><keydef keys="k" href="a.dita"/></frontmatter><chapter navtitle="One"/>',
    );
    expect(getInsertableMapChildTags(withFrontmatter, null)).not.toContain('frontmatter');

    const withAppendices = `<bookmap id="b"><appendices/><appendix navtitle="A"/></bookmap>`;
    const tags = getInsertableMapChildTags(withAppendices, null);
    expect(tags).not.toContain('appendices');
    // `appendix*` is unlimited, so more appendices remain legal alongside `<appendices>`.
    expect(tags).toContain('appendix');

    expect(getInsertableMapChildTags(BOOKMAP, [4, 0, 0])).toEqual([]);
    expect(checkMapChildInsertion(BOOKMAP, [4, 0, 0], 'toc').ok).toBe(false);
    expect(getInsertableMapChildTags(BOOKMAP, null, ['keydef', 'chapter'])).toEqual(['chapter']);
  });
});

describe('Bookmap keydef auto-routing', () => {
  it('creates <frontmatter> in its OASIS slot for insertMapKeydef', () => {
    const xml = `<?xml version="1.0"?>
<bookmap id="b">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <chapter navtitle="One"/>
  <part navtitle="P"/>
</bookmap>
`;
    const { xml: next, insertedPath } = insertMapKeydef(xml, {
      attrs: [{ name: 'keys', value: 'prod' }],
      keydefLinktext: 'Product',
    });
    expect(next).toContain('<keydef keys="prod">');
    expect(next).toContain('<linktext>Product</linktext>');
    expect(next.indexOf('<frontmatter>')).toBeLessThan(next.indexOf('<chapter'));
    expect(next.indexOf('<bookmeta>')).toBeLessThan(next.indexOf('<frontmatter>'));
    expect(insertedPath).toEqual([1, 0]);
    expect(serializeXml(parseXml(next, { position: false }))).toBe(next);
  });

  it('reuses an existing <frontmatter> and leaves <map> documents alone', () => {
    const bookmap = `<?xml version="1.0"?>
<bookmap id="b">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <frontmatter>
    <booklists>
      <toc/>
    </booklists>
  </frontmatter>
  <chapter navtitle="One"/>
</bookmap>
`;
    const { xml: next } = insertMapKeydef(bookmap, { attrs: [{ name: 'keys', value: 'k' }] });
    expect(next.match(/<frontmatter>/g)).toHaveLength(1);
    expect(next).toMatch(/<frontmatter>[\s\S]*<keydef keys="k"\/>/);
    expect(next.indexOf('<keydef keys="k"/>')).toBeLessThan(next.indexOf('<chapter'));

    const map = `<map id="m"><title>M</title><topicref href="a.dita"/></map>`;
    const { xml: routed } = insertMapKeydef(map, { attrs: [{ name: 'keys', value: 'k' }] });
    expect(routed).toContain('<keydef keys="k"/>');
    expect(routed).not.toContain('<frontmatter>');

    // `insertMapNode` only routes when explicitly asked to.
    const plain = insertMapNode(map, {
      tagName: 'keydef',
      parentPath: null,
      attrs: [{ name: 'keys', value: 'k2' }],
    });
    expect(plain.xml).toContain('<keydef keys="k2"/>');
  });
});

describe('moveMapNodes — slot-aware reorder and clamping', () => {
  it('reorders chapters inside the same slot (chapter 2 before chapter 1)', () => {
    // `dragPaths` are element-child indices (metadata included) while `targetTreeIndex` counts
    // map-tree nodes only (booktitle/reltable are not tree nodes) — chapter One is tree index 0.
    const { xml, moved, clampedToSlot } = moveMapNodes(BOOKMAP, [[2]], null, 0);
    expect(moved).toBe(true);
    expect(clampedToSlot).toBe(false);
    expect(chapterOrder(xml)).toEqual(['Two', 'One']);
    expect(rootTags(xml)).toEqual(['booktitle', 'chapter', 'chapter', 'part', 'backmatter', 'reltable']);
  });

  it('clamps a cross-slot move to the destination slot instead of appending at its end', () => {
    const { xml, moved, clampedToSlot } = moveMapNodes(BOOKMAP, [[3]], null, 0);
    expect(moved).toBe(true);
    expect(clampedToSlot).toBe(true);
    expect(rootTags(xml)).toEqual(['booktitle', 'chapter', 'chapter', 'part', 'backmatter', 'reltable']);
    expect(chapterOrder(xml)).toEqual(['One', 'Two']);
  });

  it('moves a chapter after <part> only as far as the chapter slot allows', () => {
    const { xml, moved, clampedToSlot } = moveMapNodes(BOOKMAP, [[2]], null, 99);
    expect(moved).toBe(true);
    expect(clampedToSlot).toBe(true);
    expect(chapterOrder(xml)).toEqual(['One', 'Two']);
  });

  it('rejects moves that would break membership, EMPTY targets, or exclusivity', () => {
    const xml = `<?xml version="1.0"?>
<bookmap id="b">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <appendices>
    <appendix navtitle="A"/>
  </appendices>
  <chapter navtitle="One">
    <topicref href="a.dita"/>
  </chapter>
</bookmap>
`;
    // chapter -> bookmap root is fine, but topicref on the bookmap root is not.
    // (Paths are element-child indices: booktitle[0], appendices[1], chapter[2].)
    const nested = moveMapNodes(xml, [[2, 0]], null, 3);
    expect(nested.moved).toBe(false);
    expect(nested.blockedReason).toBe('child-not-allowed');
    expect(nested.xml).toBe(xml);

    // appendix -> bookmap root while `appendices` is present mixes the exclusive slot.
    const exclusive = moveMapNodes(xml, [[1, 0]], null, 3);
    expect(exclusive.moved).toBe(false);
    expect(exclusive.blockedReason).toBe('slot-exclusive');

    // Moving a chapter INTO <appendices> is not legal (appendices only holds appendix).
    const intoAppendices = moveMapNodes(xml, [[2]], [1], 1);
    expect(intoAppendices.moved).toBe(false);
    expect(intoAppendices.blockedReason).toBe('child-not-allowed');

    // Moving a chapter into <toc> (EMPTY) is blocked too.
    const withToc = xml.replace(
      '<chapter navtitle="One">',
      '<backmatter><booklists><toc/></booklists></backmatter><chapter navtitle="One">',
    );
    // withToc: booktitle[0], appendices[1], backmatter[2] -> booklists[0] -> toc[0], chapter[3].
    const intoToc = moveMapNodes(withToc, [[3]], [2, 0, 0], 0);
    expect(intoToc.moved).toBe(false);
    expect(intoToc.blockedReason).toBe('child-not-allowed');
  });
});

describe('transferMapNode', () => {
  it('blocks cross-document moves into an illegal slot but allows same-parent reordering', () => {
    const source = `<?xml version="1.0"?>
<bookmap id="src">
  <chapter navtitle="One">
    <topicref href="a.dita"/>
  </chapter>
</bookmap>
`;
    const target = `<?xml version="1.0"?>
<bookmap id="dst">
  <booktitle>
    <mainbooktitle>D</mainbooktitle>
  </booktitle>
  <chapter navtitle="Other"/>
</bookmap>
`;
    const blocked = transferMapNode(source, [0, 0], target, null, 2);
    expect(blocked.moved).toBe(false);
    expect(blocked.blockedReason).toBe('child-not-allowed');
    expect(blocked.sourceXml).toBe(source);
    expect(blocked.targetXml).toBe(target);

    // Target paths are element-child indices too: booktitle[0], chapter[1].
    const ok = transferMapNode(source, [0, 0], target, [1], 1);
    expect(ok.moved).toBe(true);
    expect(ok.targetXml).toContain('<topicref href="a.dita"/>');
    expect(serializeXml(parseXml(ok.sourceXml, { position: false }))).toBe(ok.sourceXml);

    // Same-parent move (from a nested chapter into its own slot) must not trip cardinality.
    const reorder = transferMapNode(source, [0, 0], source, [0], 0);
    expect(reorder.moved).toBe(true);
    expect(reorder.sourceXml).toContain('<chapter navtitle="One">');
  });
});

describe('mountTopicsIntoExistingMap on a <bookmap>', () => {
  const topics: PlannedTopicNode[] = [
    {
      topicId: 'intro',
      title: 'Intro',
      type: 'concept',
      filePath: 'concepts/intro.dita',
      navTitle: 'Intro',
    },
    {
      topicId: 'setup',
      title: 'Setup',
      type: 'task',
      filePath: 'tasks/setup.dita',
      navTitle: 'Setup',
    },
  ];

  it('mounts chapters in the chapter slot before part / appendices / backmatter / reltable', () => {
    const bookmap = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="b">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <chapter navtitle="Existing">
    <topicref href="existing.dita"/>
  </chapter>
  <appendices>
    <appendix navtitle="A"/>
  </appendices>
  <backmatter>
    <booklists>
      <toc/>
    </booklists>
  </backmatter>
  <reltable>
    <relrow>
      <relcell/>
    </relrow>
  </reltable>
</bookmap>
`;
    const mounted = mountTopicsIntoExistingMap(bookmap, {
      mapPath: 'book.ditamap',
      parentElementPath: null,
      topics,
    });
    // Chapters carry `href` first (keyword order) then `navtitle` from the planned topic.
    expect(mounted).toMatch(/<chapter href="concepts\/intro\.dita" navtitle="Intro"\/>/);
    expect(mounted).toMatch(/<chapter href="tasks\/setup\.dita" navtitle="Setup"\/>/);
    expect(mounted).not.toContain('<topicref href="concepts/intro.dita"/>');
    expect(mounted).toContain('<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">');
    const introIdx = mounted.indexOf('navtitle="Intro"');
    expect(introIdx).toBeLessThan(mounted.indexOf('<appendices>'));
    expect(introIdx).toBeLessThan(mounted.indexOf('<backmatter>'));
    expect(introIdx).toBeLessThan(mounted.indexOf('<reltable>'));
    expect(serializeXml(parseXml(mounted, { position: false }))).toBe(mounted);

    // Explicit mountTagName still wins.
    const overridden = mountTopicsIntoExistingMap(bookmap, {
      mapPath: 'book.ditamap',
      parentElementPath: null,
      mountTagName: 'chapter',
      topics: [topics[0]!],
    });
    expect(overridden).toMatch(/<chapter href="concepts\/intro\.dita" navtitle="Intro"\/>/);
  });
});

describe('Bookmap structure diagnostics', () => {
  const brokenBookmap = `<?xml version="1.0"?>
<bookmap id="b">
  <booktitle>
    <mainbooktitle>B</mainbooktitle>
  </booktitle>
  <appendices>
    <appendix navtitle="A"/>
  </appendices>
  <appendix navtitle="B"/>
  <frontmatter>
    <keydef keys="k" href="a.dita"/>
  </frontmatter>
</bookmap>
`;

  it('checkin validation reports bookmap content-model errors', () => {
    const issues = validateDitaFileForCheckin({ filePath: 'maps/book.ditamap', content: brokenBookmap });
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain('slot-exclusive');
    expect(codes).toContain('child-out-of-order');
    expect(issues.every((issue) => issue.source === 'structure')).toBe(true);

    const clean = validateDitaFileForCheckin({
      filePath: 'maps/clean.ditamap',
      content: `<?xml version="1.0"?>\n<bookmap id="b">\n  <booktitle>\n    <mainbooktitle>B</mainbooktitle>\n  </booktitle>\n  <chapter navtitle="One"/>\n</bookmap>\n`,
    });
    expect(clean).toEqual([]);
  });

  it('the semantic index collects bookmap structure diagnostics', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'maps/book.ditamap': brokenBookmap,
    });
    const diagnostics = index.collectSemanticDiagnostics('maps/book.ditamap');
    expect(diagnostics.some((diag) => diag.source === 'structure')).toBe(true);

    const clean = new DitaSemanticIndex();
    clean.loadFiles({
      'maps/clean.ditamap': `<?xml version="1.0"?>\n<bookmap id="b">\n  <booktitle>\n    <mainbooktitle>B</mainbooktitle>\n  </booktitle>\n  <chapter navtitle="One"/>\n</bookmap>\n`,
    });
    expect(clean.collectSemanticDiagnostics('maps/clean.ditamap')).toEqual([]);
  });
});

/**
 * P1 Browser QA: the `child-not-allowed` copy used to cite `task.dtd` for EVERY container, which is
 * nonsense for a bookmap (and for any other non-task document). The message must now depend on the
 * container: strict-task only for `<taskbody>`, an EMPTY-element sentence when there is no content
 * model at all, and the general OASIS DITA 1.3 wording everywhere else.
 */
describe('formatStructureIssue child-not-allowed copy', () => {
  it('never cites task.dtd for a general/bookmap container', () => {
    const check = checkMapChildInsertion(BOOKMAP, null, 'keydef');
    expect(check.ok).toBe(false);
    expect(check.issue).toMatchObject({ code: 'child-not-allowed', parentTag: 'bookmap' });

    for (const locale of ['zh-CN', 'en'] as const) {
      const message = formatStructureIssue(check.issue!, locale);
      expect(message).not.toContain('task.dtd');
      expect(message).toContain('DITA 1.3');
      expect(message).toContain('<bookmap>');
      expect(message).toContain('<keydef>');
    }
    expect(formatStructureIssue(check.issue!, 'zh-CN')).toContain('DITA 1.3 内容模型不允许');
    expect(formatStructureIssue(check.issue!, 'en')).toContain(
      'DITA 1.3 does not allow <keydef> directly inside <bookmap>',
    );
  });

  it('uses the EMPTY-element copy for <toc> and other OASIS EMPTY elements', () => {
    const issue = {
      code: 'child-not-allowed' as const,
      parentTag: 'toc',
      childTag: 'topicref',
      expectedTags: [],
    };
    const zh = formatStructureIssue(issue, 'zh-CN');
    const en = formatStructureIssue(issue, 'en');
    expect(zh).toBe('DITA 1.3 规范中 <toc> 为空元素，不允许包含子节点 <topicref>');
    expect(en).toBe('In DITA 1.3, <toc> is an empty element and cannot contain <topicref>');
    expect(zh).not.toContain('task.dtd');
    expect(en).not.toContain('task.dtd');
  });

  it('still uses the strict task-model copy for <taskbody> + <section>', () => {
    const issue = {
      code: 'child-not-allowed' as const,
      parentTag: 'taskbody',
      childTag: 'section',
      expectedTags: ['prereq', 'context', 'steps'],
    };
    expect(formatStructureIssue(issue, 'zh-CN')).toContain('严格任务模型（task.dtd）');
    expect(formatStructureIssue(issue, 'en')).toContain('The strict task model (task.dtd)');
  });
});
