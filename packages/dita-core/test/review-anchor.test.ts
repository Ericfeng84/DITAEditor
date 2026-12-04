import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import {
  PM_ATOM_SENTINEL,
  extractReviewAnchorFromPmSelection,
  flattenPmTextBlock,
  resolveReviewAnchorInPmDoc,
  resolveReviewAnchorInXml,
  xmlToPmDoc,
} from '../src/index.js';
import type { ReviewAnchor } from '../src/index.js';

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="c1"><title>Anchors</title><conbody>
<p id="p1">Alpha <b>beta <codeph>gamma</codeph></b> delta <xref href="https://example.com">link</xref> tail</p>
<p id="p2">Second paragraph with <i>italic</i> text.</p>
</conbody></concept>
`;

function pmFixture() {
  const { pmDoc } = xmlToPmDoc(XML);
  return pmDoc;
}

interface FlatBlock {
  node: PMNode;
  startPos: number;
}

function collectBlocks(pmDoc: PMNode, typeName: string): FlatBlock[] {
  const blocks: FlatBlock[] = [];
  pmDoc.descendants((node, pos) => {
    if (node.type.name === typeName) blocks.push({ node, startPos: pos });
    return true;
  });
  return blocks;
}

function flattenAll(pmDoc: PMNode) {
  const [block] = collectBlocks(pmDoc, 'dita_p');
  if (!block) throw new Error('no paragraph found');
  return flattenPmTextBlock(block.node, block.startPos + 1);
}

function anchorFor(pmDoc: PMNode, from: number, to: number): ReviewAnchor {
  return extractReviewAnchorFromPmSelection(pmDoc, from, to);
}

function findTextRange(
  chars: ReturnType<typeof flattenAll>,
  quote: string,
): { from: number; to: number } {
  const text = chars.map((char) => char.ch).join('');
  const index = text.indexOf(quote);
  if (index < 0) throw new Error(`quote not found: ${quote}`);
  return {
    from: chars[index]!.pmPos,
    to: chars[index + quote.length - 1]!.pmPos + 1,
  };
}

describe('flattenPmTextBlock', () => {
  it('flattens inline wrappers into contiguous characters with real PM positions', () => {
    const pmDoc = pmFixture();
    const chars = flattenAll(pmDoc);

    expect(chars.map((char) => char.ch).join('')).toBe(
      'Alpha beta gamma delta link tail',
    );
    // Inline wrappers consume positions, so the flat index and pmPos diverge.
    const gamma = chars.find((char) => char.ch === 'g' && char.pmPos > 20)!;
    expect(gamma.pmPos).toBeGreaterThan(20);
    expect(chars.map((char) => char.ch).join('').indexOf('gamma')).toBeGreaterThan(0);
  });

  it('uses the U+FFFC sentinel for opaque leaf atoms', () => {
    const { pmDoc } = xmlToPmDoc(
      '<topic id="t"><title>T</title><body><p>a<image href="x.png"/>b</p></body></topic>',
    );
    const [block] = collectBlocks(pmDoc, 'dita_p');
    if (!block) throw new Error('no paragraph found');
    const chars = flattenPmTextBlock(block.node, block.startPos + 1);
    expect(chars.map((char) => char.ch).join('')).toBe(`a${PM_ATOM_SENTINEL}b`);
    const atom = chars.find((char) => char.ch === PM_ATOM_SENTINEL)!;
    expect(atom.nodeType).toBe('dita_image_inline');
  });
});

describe('extractReviewAnchorFromPmSelection', () => {
  it('captures quote, context, id and both structural paths inside <codeph>', () => {
    const pmDoc = pmFixture();
    const chars = flattenAll(pmDoc);
    const gammaStart = chars.findIndex((char) => char.ch === 'g' && char.pmPos > 20);
    const from = chars[gammaStart]!.pmPos;
    const to = chars[gammaStart + 'gamma'.length - 1]!.pmPos + 1;

    const anchor = anchorFor(pmDoc, from, to);
    expect(anchor.textQuote).toBe('gamma');
    expect(anchor.elementId).toBe('p1');
    expect(anchor.structuralPath).toBe(
      '/concept[0]/conbody[0]/p[0]/b[0]/codeph[0]',
    );
    expect(anchor.elementPath).toEqual([1, 0, 0, 0]);
    expect(anchor.textPrefix).toContain('Alpha beta');
    expect(anchor.textSuffix).toContain('delta');
    expect(anchor.quoteOffset).toBe(gammaStart);
  });

  it('captures a selection spanning <b> and <codeph>', () => {
    const pmDoc = pmFixture();
    const chars = flattenAll(pmDoc);
    const betaStart = chars.find((char) => char.ch === 'b' && char.pmPos > 18)!;
    const gammaEnd = chars.find(
      (char) => char.ch === 'a' && char.pmPos > betaStart.pmPos + 8,
    )!;
    const anchor = anchorFor(pmDoc, betaStart.pmPos, gammaEnd.pmPos + 1);
    expect(anchor.textQuote).toBe('beta gamma');
    const resolved = resolveReviewAnchorInPmDoc(pmDoc, anchor);
    expect(resolved.matched).toBe(true);
    expect(pmDoc.textBetween(resolved.pmFrom!, resolved.pmTo!)).toBe('beta gamma');
  });
});

describe('resolveReviewAnchorInPmDoc: four-level fallback', () => {
  it('resolves with exact-id and maps back to the exact text range', () => {
    const pmDoc = pmFixture();
    const chars = flattenAll(pmDoc);
    const { from, to } = findTextRange(chars, 'gamma');
    const anchor = anchorFor(pmDoc, from, to);

    const resolved = resolveReviewAnchorInPmDoc(pmDoc, anchor);
    expect(resolved.matched).toBe(true);
    expect(resolved.confidence).toBe('exact-id');
    expect(resolved.pmFrom).toBe(from);
    expect(resolved.pmTo).toBe(to);
    expect(pmDoc.textBetween(resolved.pmFrom!, resolved.pmTo!)).toBe('gamma');
    expect(resolved.elementPath).toEqual([1, 0, 0, 0]);
  });

  it('resolves with structural-path when the id is gone but the path survives', () => {
    const pmDoc = pmFixture();
    const chars = flattenAll(pmDoc);
    const { from, to } = findTextRange(chars, 'link');
    const anchor = anchorFor(pmDoc, from, to);
    const { elementId: _elementId, ...withoutId } = anchor;

    const resolved = resolveReviewAnchorInPmDoc(pmDoc, withoutId);
    expect(resolved.confidence).toBe('structural-path');
    expect(resolved.matched).toBe(true);
    expect(pmDoc.textBetween(resolved.pmFrom!, resolved.pmTo!)).toBe('link');
  });

  it('falls back to quote matching when the structural path moved', () => {
    const pmDoc = pmFixture();
    const chars = flattenAll(pmDoc);
    const { from, to } = findTextRange(chars, 'gamma');
    const anchor = anchorFor(pmDoc, from, to);
    const resolved = resolveReviewAnchorInPmDoc(pmDoc, {
      ...anchor,
      elementId: undefined,
      structuralPath: '/concept[0]/conbody[0]/p[7]',
      elementPath: undefined,
    });
    expect(resolved.confidence).toBe('quote-fallback');
    expect(pmDoc.textBetween(resolved.pmFrom!, resolved.pmTo!)).toBe('gamma');
  });

  it('returns orphaned when neither path nor quote survive', () => {
    const pmDoc = pmFixture();
    const resolved = resolveReviewAnchorInPmDoc(pmDoc, {
      structuralPath: '/concept[0]/conbody[0]/p[9]',
      elementPath: [1, 7],
      textQuote: 'text that no longer exists',
    });
    expect(resolved).toEqual({
      matched: false,
      confidence: 'orphaned',
      elementPath: [1, 7],
    });
  });
});

describe('resolveReviewAnchorInXml', () => {
  const anchor: ReviewAnchor = {
    elementId: 'p1',
    structuralPath: '/concept[0]/conbody[0]/p[0]/b[0]/codeph[0]',
    elementPath: [1, 0, 0, 0],
    textQuote: 'gamma',
    textPrefix: 'Alpha beta ',
    textSuffix: ' delta link tail',
  };

  it('resolves by exact id to the element and source line', () => {
    const resolved = resolveReviewAnchorInXml(XML, anchor);
    expect(resolved.matched).toBe(true);
    expect(resolved.confidence).toBe('exact-id');
    expect(resolved.elementPath).toEqual([1, 0]);
    expect(resolved.line).toBe(4);
  });

  it('resolves by structural path (per-tag indices) without an id', () => {
    const resolved = resolveReviewAnchorInXml(XML, {
      ...anchor,
      elementId: undefined,
    });
    expect(resolved.matched).toBe(true);
    expect(resolved.confidence).toBe('structural-path');
    expect(resolved.elementPath).toEqual([1, 0, 0, 0]);
    expect(resolved.line).toBe(4);
  });

  it('falls back to the positional element path', () => {
    const resolved = resolveReviewAnchorInXml(XML, {
      structuralPath: '/concept[0]/conbody[0]/nope[0]',
      elementPath: [1, 0, 0, 0],
      textQuote: 'gamma',
    });
    expect(resolved.matched).toBe(true);
    expect(resolved.confidence).toBe('structural-path');
    expect(resolved.elementPath).toEqual([1, 0, 0, 0]);
  });

  it('falls back to quote search and finally orphans', () => {
    const quoted = resolveReviewAnchorInXml(XML, {
      structuralPath: '/concept[0]/conbody[0]/p[9]',
      elementPath: [1, 9],
      textQuote: 'Second paragraph',
    });
    expect(quoted.matched).toBe(true);
    expect(quoted.confidence).toBe('quote-fallback');
    expect(quoted.elementPath).toEqual([1, 1]);
    expect(quoted.line).toBe(5);

    const orphan = resolveReviewAnchorInXml(XML, {
      structuralPath: '/concept[0]/conbody[0]/p[9]',
      elementPath: [1, 9],
      textQuote: 'no such text anywhere',
    });
    expect(orphan.matched).toBe(false);
    expect(orphan.confidence).toBe('orphaned');
  });

  it('resolves anchors captured on <xref> and <b> selections', () => {
    const pmDoc = pmFixture();
    const chars = flattenAll(pmDoc);

    const linkRange = findTextRange(chars, 'link');
    const linkAnchor = {
      ...anchorFor(pmDoc, linkRange.from, linkRange.to),
      elementId: undefined,
    };
    const linkResolved = resolveReviewAnchorInXml(XML, linkAnchor);
    expect(linkResolved.matched).toBe(true);
    expect(linkResolved.confidence).toBe('structural-path');
    expect(linkResolved.elementPath).toEqual([1, 0, 1]);

    const betaRange = findTextRange(chars, 'beta');
    const betaAnchor = {
      ...anchorFor(pmDoc, betaRange.from, betaRange.to),
      elementId: undefined,
    };
    const betaResolved = resolveReviewAnchorInXml(XML, betaAnchor);
    expect(betaResolved.matched).toBe(true);
    expect(betaResolved.elementPath).toEqual([1, 0, 0]);
  });
});

describe('review anchors never highlight the whole article (Phase 24 bugfix)', () => {
  // Two sibling paragraphs with NO `@id`. Before the fix `findNearestDitaId()` walked all the
  // way up to `<concept id="root">`, and a quote mismatch inside that root container fell back to
  // `nodeRange(conceptRoot)` — i.e. `1..doc.content.size`, painting the entire article.
  const NO_ID_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="root"><title>Whole article</title><conbody>
<p>First paragraph without any id.</p>
<p>Second paragraph without any id.</p>
</conbody></concept>
`;

  function noIdPm() {
    return xmlToPmDoc(NO_ID_XML).pmDoc;
  }

  function textRangeIn(pmDoc: PMNode, blockType: 'dita_p', occurrence: number, quote: string) {
    const blocks = collectBlocks(pmDoc, blockType);
    const block = blocks[occurrence];
    if (!block) throw new Error(`no ${blockType} #${occurrence}`);
    const chars = flattenPmTextBlock(block.node, block.startPos + 1);
    const text = chars.map((char) => char.ch).join('');
    const index = text.indexOf(quote);
    if (index < 0) throw new Error(`quote not found: ${quote}`);
    return {
      from: chars[index]!.pmPos,
      to: chars[index + quote.length - 1]!.pmPos + 1,
    };
  }

  it('does not capture the root topic id when the paragraph has no id', () => {
    const pmDoc = noIdPm();
    const { from, to } = textRangeIn(pmDoc, 'dita_p', 1, 'Second paragraph');
    const anchor = anchorFor(pmDoc, from, to);

    expect(anchor.textQuote).toBe('Second paragraph');
    expect(anchor.elementId).toBeUndefined();
    expect(resolveReviewAnchorInPmDoc(pmDoc, anchor).pmFrom).toBe(from);
  });

  it('resolves a stale root-id anchor down to the quoted paragraph, never the whole concept', () => {
    const pmDoc = noIdPm();
    const { from, to } = textRangeIn(pmDoc, 'dita_p', 1, 'Second paragraph');
    const anchor = anchorFor(pmDoc, from, to);

    // Simulate a legacy anchor persisted by the buggy code (root id + quote mismatch risk).
    const legacy: ReviewAnchor = { ...anchor, elementId: 'root' };
    const resolved = resolveReviewAnchorInPmDoc(pmDoc, legacy);

    expect(resolved.matched).toBe(true);
    expect(resolved.pmFrom).toBe(from);
    expect(resolved.pmTo).toBe(to);
    expect(pmDoc.textBetween(resolved.pmFrom!, resolved.pmTo!)).toBe('Second paragraph');
    // The whole-article regression: the old code returned 1..doc.content.size.
    expect(resolved.pmFrom).not.toBe(1);
    expect(resolved.pmTo! - resolved.pmFrom!).toBeLessThan(pmDoc.content.size / 2);
  });

  it('never returns a whole-container range when the quote is gone but the root id survives', () => {
    const pmDoc = noIdPm();
    const resolved = resolveReviewAnchorInPmDoc(pmDoc, {
      elementId: 'root',
      structuralPath: '/concept[0]/conbody[0]/p[9]',
      textQuote: 'text that was deleted later',
    });

    // No text block can host the quote, so the anchor must be reported orphaned instead of
    // silently highlighting `<concept id="root">` (the entire article).
    expect(resolved.matched).toBe(false);
    expect(resolved.confidence).toBe('orphaned');
    expect(resolved.pmFrom).toBeUndefined();
    expect(resolved.pmTo).toBeUndefined();
  });
});

/**
 * Review anchors after in-place paragraph edits (bugfix: `is-orphaned` false positives).
 *
 * Every scenario asserts BOTH resolvers, because the Visual highlight comes from
 * `resolveReviewAnchorInPmDoc()` while the sidebar's `锚点已失效` badge comes from
 * `resolveReviewAnchorInXml()`; they must never disagree.
 */
describe('review anchors survive in-place paragraph edits', () => {
  const concept = (body: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="root"><title>In-place edits</title><conbody>
${body}
</conbody></concept>
`;

  const PARAGRAPH = '<p>Alpha beta gamma delta epsilon.</p>';

  /** Anchor captured by a real PM selection on `quote` (id-less paragraph). */
  function anchorOn(xml: string, quote: string): ReviewAnchor {
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    let anchor: ReviewAnchor | null = null;
    pmDoc.descendants((node, pos) => {
      if (anchor || !node.isTextblock) return true;
      const chars = flattenPmTextBlock(node, pos + 1);
      const text = chars.map((char) => char.ch).join('');
      const index = text.indexOf(quote);
      if (index < 0) return true;
      anchor = extractReviewAnchorFromPmSelection(
        pmDoc,
        chars[index]!.pmPos,
        chars[index + quote.length - 1]!.pmPos + 1,
      );
      return false;
    });
    if (!anchor) throw new Error(`quote not found: ${quote}`);
    return anchor;
  }

  function resolveBoth(xml: string, anchor: ReviewAnchor) {
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    return {
      pmDoc,
      pm: resolveReviewAnchorInPmDoc(pmDoc, anchor),
      xml: resolveReviewAnchorInXml(xml, anchor),
    };
  }

  it('keeps a thread on an id-less paragraph whose quoted phrase was edited in place', () => {
    const anchor = anchorOn(concept(PARAGRAPH), 'gamma');
    expect(anchor.elementId).toBeUndefined();
    expect(anchor.textPrefix).toContain('beta');
    expect(anchor.textSuffix).toContain('delta');

    const { pmDoc, pm, xml } = resolveBoth(
      concept('<p>Alpha beta GAMMAX delta epsilon.</p>'),
      anchor,
    );

    // Neither resolver may orphan the thread just because the phrase changed.
    expect(xml.matched).toBe(true);
    expect(xml.elementPath).toEqual([1, 0]);
    expect(pm.matched).toBe(true);
    expect(pm.confidence).toBe('structural-path');

    // The highlight covers ONLY the edited phrase, not the whole paragraph.
    expect(pmDoc.textBetween(pm.pmFrom!, pm.pmTo!)).toBe('GAMMAX');
  });

  it('keeps a thread when the whole paragraph was rewritten in place', () => {
    const anchor = anchorOn(concept(PARAGRAPH), 'gamma');
    const rewritten = concept('<p>详细说明</p>');

    const { pmDoc, pm, xml } = resolveBoth(rewritten, anchor);

    expect(xml.matched).toBe(true);
    expect(xml.confidence).toBe('structural-path');
    expect(xml.elementPath).toEqual([1, 0]);

    expect(pm.matched).toBe(true);
    expect(pm.confidence).toBe('structural-path');
    expect(pm.elementPath).toEqual([1, 0]);
    expect(pmDoc.textBetween(pm.pmFrom!, pm.pmTo!)).toBe('详细说明');
    // Never the enclosing `<conbody>` / `<concept>`.
    expect(pmTo2Length(pmDoc, pm)).toBeLessThan(pmDoc.content.size / 2);
  });

  it('walks an inline structural path up to the enclosing paragraph only', () => {
    const original = concept('<p>Zulu <b><codeph>gamma</codeph></b> delta.</p>');
    const anchor = anchorOn(original, 'gamma');
    expect(anchor.elementId).toBeUndefined();
    expect(anchor.structuralPath).toBe('/concept[0]/conbody[0]/p[0]/b[0]/codeph[0]');

    const rewritten = concept('<p>Completely rewritten paragraph.</p>');
    const { pmDoc, pm, xml } = resolveBoth(rewritten, anchor);

    expect(xml.matched).toBe(true);
    expect(xml.confidence).toBe('structural-path');
    expect(xml.elementPath).toEqual([1, 0]);

    expect(pm.matched).toBe(true);
    expect(pm.confidence).toBe('structural-path');
    expect(pm.elementPath).toEqual([1, 0]);
    expect(pmDoc.textBetween(pm.pmFrom!, pm.pmTo!)).toBe('Completely rewritten paragraph.');
  });

  it('ignores Track Changes PIs when matching the quote', () => {
    const anchor = anchorOn(concept(PARAGRAPH), 'gamma');
    const tracked = concept(
      '<p>Alpha beta <?oxy_insert_start author="lin" timestamp="20250101T000000Z"?>gamma' +
        '<?oxy_delete author="lin" timestamp="20250101T000000Z" content="x"?>' +
        '<?oxy_insert_end?> delta epsilon.</p>',
    );

    const { pmDoc, pm, xml } = resolveBoth(tracked, anchor);

    // The review PIs must be transparent to flattened text: no U+FFFC sentinel leaks in.
    let flattened = '';
    pmDoc.descendants((node, pos) => {
      if (node.isTextblock && !flattened) {
        const blockText = flattenPmTextBlock(node, pos + 1)
          .map((char) => char.ch)
          .join('');
        if (blockText.includes('Alpha beta')) flattened = blockText;
      }
      return true;
    });
    expect(flattened).not.toContain(PM_ATOM_SENTINEL);
    expect(flattened).toContain('Alpha beta gamma delta epsilon.');

    expect(xml.matched).toBe(true);
    expect(xml.confidence).toBe('structural-path');
    expect(xml.elementPath).toEqual([1, 0]);

    expect(pm.matched).toBe(true);
    expect(pm.confidence).toBe('structural-path');
    expect(pmDoc.textBetween(pm.pmFrom!, pm.pmTo!)).toBe('gamma');
  });

  it('follows the quote to p[1] when a new paragraph is inserted above it', () => {
    const anchor = anchorOn(concept(PARAGRAPH), 'gamma');
    expect(anchor.structuralPath).toBe('/concept[0]/conbody[0]/p[0]');

    const shifted = concept(`<p>Brand new paragraph.</p>\n${PARAGRAPH}`);
    const { pmDoc, pm, xml } = resolveBoth(shifted, anchor);

    // The stale `p[0]` path now points at the NEW paragraph: the quote must win.
    expect(xml.matched).toBe(true);
    expect(xml.confidence).toBe('quote-fallback');
    expect(xml.elementPath).toEqual([1, 1]);

    expect(pm.matched).toBe(true);
    expect(pm.confidence).toBe('quote-fallback');
    expect(pm.elementPath).toEqual([1, 1]);
    expect(pmDoc.textBetween(pm.pmFrom!, pm.pmTo!)).toBe('gamma');
  });

  it('follows an edited phrase to p[1] via its surviving prefix/suffix bracket', () => {
    const anchor = anchorOn(concept(PARAGRAPH), 'gamma');
    const shifted = concept(
      `<p>Brand new paragraph.</p>\n<p>Alpha beta GAMMAX delta epsilon.</p>`,
    );

    const { pmDoc, pm, xml } = resolveBoth(shifted, anchor);

    expect(xml.matched).toBe(true);
    expect(xml.confidence).toBe('quote-fallback');
    expect(xml.elementPath).toEqual([1, 1]);

    expect(pm.matched).toBe(true);
    expect(pm.confidence).toBe('quote-fallback');
    expect(pm.elementPath).toEqual([1, 1]);
    expect(pmDoc.textBetween(pm.pmFrom!, pm.pmTo!)).toBe('GAMMAX');
  });

  it('orphans a thread whose commented paragraph was deleted, even if root/section ids survive', () => {
    const deleted = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="root"><title>Deleted</title><conbody>
<section id="s1"><title>S</title>
</section>
</conbody></concept>
`;
    const anchor: ReviewAnchor = {
      elementId: 's1',
      structuralPath: '/concept[0]/conbody[0]/section[0]/p[0]',
      elementPath: [1, 0, 0],
      textQuote: 'gamma',
      textPrefix: 'Alpha beta ',
      textSuffix: ' delta epsilon.',
      quoteOffset: 11,
    };

    const { pm, xml } = resolveBoth(deleted, anchor);

    expect(xml.matched).toBe(false);
    expect(xml.confidence).toBe('orphaned');
    expect(pm.matched).toBe(false);
    expect(pm.confidence).toBe('orphaned');
    expect(pm.pmFrom).toBeUndefined();
    expect(pm.pmTo).toBeUndefined();
  });
});

/** Size of the resolved PM range, used to prove no resolver returns a whole article. */
function pmTo2Length(pmDoc: PMNode, resolved: { pmFrom?: number; pmTo?: number }): number {
  const from = resolved.pmFrom ?? 0;
  const to = resolved.pmTo ?? pmDoc.content.size;
  return to - from;
}

/**
 * Phase 24 bugfix · `<shortdesc>` and mixed-content leaves (`<note>`, `<li>`, `<dd>`, `<entry>`,
 * `<stentry>`, `<info>`, …) orphaned after an in-place rewrite.
 *
 * `XML_NON_ANCHORABLE_TAGS` used to blacklist `<shortdesc>` and every mixed-content leaf, so
 * `resolveReviewAnchorInXml()` flipped a thread to `orphaned` the instant its `<shortdesc>` was
 * rewritten by AI 按批注修改 → 查看差异 → 应用 → 签入, even though `resolveReviewAnchorInPmDoc()`
 * still matched. The mirror bug: `isPmAnchorableLeafOrTextblock()` only accepted textblocks and
 * inline nodes, so a bare-text `<note>`/`<li>`/`<dd>`/`<entry>` orphaned in BOTH resolvers.
 *
 * Every case asserts BOTH resolvers, because the Visual highlight comes from the PM resolver while
 * the sidebar's `锚点已失效` badge comes from the XML resolver.
 */
describe('review anchors survive in-place rewrites of <shortdesc> and mixed-content leaves', () => {
  const HEAD = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">`;

  /** Concept fixture; `header` is inserted between `<title>` and `<conbody>`. */
  function concept(body: string, header = ''): string {
    return `${HEAD}
<concept id="root"><title>Anchors</title>${header}<conbody>
${body}
</conbody></concept>
`;
  }

  function task(body: string): string {
    return `${HEAD.replace('Concept//EN', 'Task//EN')}
<task id="root"><title>Anchors</title><taskbody>
${body}
</taskbody></task>
`;
  }

  /** Anchor captured from a real PM selection on the first `quote` occurrence in the document. */
  function captureAnchor(xml: string, quote: string): ReviewAnchor {
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    let from = -1;
    pmDoc.descendants((node, pos) => {
      if (from >= 0) return false;
      if (!node.isText) return true;
      const index = (node.text ?? '').indexOf(quote);
      if (index < 0) return true;
      from = pos + index;
      return false;
    });
    if (from < 0) throw new Error(`quote not found: ${quote}`);
    return extractReviewAnchorFromPmSelection(pmDoc, from, from + quote.length);
  }

  function resolveBoth(xml: string, anchor: ReviewAnchor) {
    const pmDoc = xmlToPmDoc(xml).pmDoc;
    return {
      pmDoc,
      pm: resolveReviewAnchorInPmDoc(pmDoc, anchor),
      xml: resolveReviewAnchorInXml(xml, anchor),
    };
  }

  // -------------------------------------------------------------------------
  // 1. Exact real-world regression: an SME comment on `<shortdesc>` survives the
  //    writer's full rewrite of that `<shortdesc>` (mirrors `shared/common-reuse.dita`).
  // -------------------------------------------------------------------------
  it('keeps a thread on <shortdesc> when the whole shortdesc is rewritten in place', () => {
    const before = concept('<p id="p1">Body paragraph.</p>',
      '<shortdesc>Common text lives in <keyword keyref="prod_name"/> and is reused ' +
        'with <codeph>conref</codeph>.</shortdesc>');
    const after = concept('<p id="p1">Body paragraph.</p>',
      '<shortdesc>共享内容位于 <keyword keyref="prod_name"/>，并通过 ' +
        '<codeph>conref</codeph> 引用。</shortdesc>');

    const anchor = captureAnchor(before, 'reused with');
    expect(anchor.elementId).toBeUndefined();
    expect(anchor.structuralPath).toBe('/concept[0]/shortdesc[0]');
    expect(anchor.elementPath).toEqual([1]);

    const { pmDoc, pm, xml } = resolveBoth(after, anchor);

    // The XML resolver used to blacklist `<shortdesc>` in `XML_NON_ANCHORABLE_TAGS` and orphaned it.
    expect(xml.matched).toBe(true);
    expect(xml.confidence).toBe('structural-path');
    expect(xml.elementPath).toEqual([1]);

    expect(pm.matched).toBe(true);
    expect(pm.confidence).toBe('structural-path');
    expect(pm.elementPath).toEqual([1]);
    expect(pmDoc.textBetween(pm.pmFrom!, pm.pmTo!)).toContain('共享内容位于');
    // Bounded to the `<shortdesc>`, never the enclosing `<concept>`.
    expect(pmTo2Length(pmDoc, pm)).toBeLessThan(pmDoc.content.size / 2);
  });

  // -------------------------------------------------------------------------
  // 2. PM ↔ XML parity matrix for every anchorable leaf kind.
  // -------------------------------------------------------------------------
  const REWRITTEN = '详细说明';
  interface ParityCase {
    name: string;
    before: string;
    after: string;
    path: number[];
  }

  const parityCases: ParityCase[] = [
    {
      name: '<title>',
      before: concept('<p>Surviving sibling.</p>').replace('Anchors', 'Alpha gamma delta'),
      after: concept('<p>Surviving sibling.</p>').replace('Anchors', REWRITTEN),
      path: [0],
    },
    {
      name: '<shortdesc>',
      before: concept('<p>Surviving sibling.</p>', '<shortdesc>Alpha gamma delta.</shortdesc>'),
      after: concept('<p>Surviving sibling.</p>', `<shortdesc>${REWRITTEN}</shortdesc>`),
      path: [1],
    },
    {
      name: '<p>',
      before: concept('<p>Alpha gamma delta.</p>\n<p>Surviving sibling.</p>'),
      after: concept(`<p>${REWRITTEN}</p>\n<p>Surviving sibling.</p>`),
      path: [1, 0],
    },
    {
      name: '<note> (bare text)',
      before: concept('<note>Alpha gamma delta.</note>'),
      after: concept(`<note>${REWRITTEN}</note>`),
      path: [1, 0],
    },
    {
      name: '<li> (bare text)',
      before: concept('<ul><li>Alpha gamma delta.</li></ul>'),
      after: concept(`<ul><li>${REWRITTEN}</li></ul>`),
      path: [1, 0, 0],
    },
    {
      name: '<dd> (bare text)',
      before: concept('<dl><dlentry><dt>Term</dt><dd>Alpha gamma delta.</dd></dlentry></dl>'),
      after: concept(`<dl><dlentry><dt>Term</dt><dd>${REWRITTEN}</dd></dlentry></dl>`),
      path: [1, 0, 0, 1],
    },
    {
      name: '<stentry> (bare text)',
      before: concept(
        '<simpletable><strow><stentry>Alpha gamma delta.</stentry></strow></simpletable>',
      ),
      after: concept(`<simpletable><strow><stentry>${REWRITTEN}</stentry></strow></simpletable>`),
      path: [1, 0, 0, 0],
    },
    {
      name: '<entry> (CALS bare text)',
      before: concept(
        '<table><tgroup cols="1"><tbody><row><entry>Alpha gamma delta.</entry></row>' +
          '</tbody></tgroup></table>',
      ),
      after: concept(
        '<table><tgroup cols="1"><tbody><row><entry>详细说明</entry></row>' +
          '</tbody></tgroup></table>',
      ),
      path: [1, 0, 0, 0, 0, 0],
    },
    {
      name: '<cmd>',
      before: task('<steps><step><cmd>Alpha gamma delta.</cmd></step></steps>'),
      after: task(`<steps><step><cmd>${REWRITTEN}</cmd></step></steps>`),
      path: [1, 0, 0, 0],
    },
    {
      name: '<info> (bare text)',
      before: task('<steps><step><cmd>Do it.</cmd><info>Alpha gamma delta.</info></step></steps>'),
      after: task(`<steps><step><cmd>Do it.</cmd><info>${REWRITTEN}</info></step></steps>`),
      path: [1, 0, 0, 1],
    },
    {
      name: '<codeblock>',
      before: concept('<codeblock>Alpha gamma delta.</codeblock>'),
      after: concept(`<codeblock>${REWRITTEN}</codeblock>`),
      path: [1, 0],
    },
  ];

  for (const parityCase of parityCases) {
    it(`${parityCase.name} keeps both resolvers matched and the highlight bounded`, () => {
      const anchor = captureAnchor(parityCase.before, 'gamma');
      const { pmDoc, pm, xml } = resolveBoth(parityCase.after, anchor);

      expect(xml.matched).toBe(true);
      expect(xml.confidence).toBe('structural-path');
      expect(xml.elementPath).toEqual(parityCase.path);

      expect(pm.matched).toBe(true);
      expect(pm.confidence).toBe('structural-path');
      expect(pm.elementPath).toEqual(parityCase.path);

      // The highlight covers the rewritten text of THIS element only — never a sibling or the
      // enclosing `<conbody>`/`<concept>`.
      const highlighted = pmDoc.textBetween(pm.pmFrom!, pm.pmTo!);
      expect(highlighted).toContain(REWRITTEN);
      expect(highlighted).not.toContain('Surviving sibling');
      expect(pmTo2Length(pmDoc, pm)).toBeLessThan(pmDoc.content.size / 2);
    });
  }

  // -------------------------------------------------------------------------
  // 3. Container guard parity: removing the child `<p>` must still orphan the thread.
  //    (Over-correcting the bug above must never make `<note>`/`<li>`/`<section>` absorb a
  //    deleted child's comment.)
  // -------------------------------------------------------------------------
  const guardCases: Array<{ name: string; before: string; after: string }> = [
    {
      name: '<note><p/> → <note/>',
      before: concept('<note id="n1"><p>Alpha gamma delta.</p></note>'),
      after: concept('<note id="n1"></note>'),
    },
    {
      name: '<li><p/> → <li/>',
      before: concept('<ul><li id="l1"><p>Alpha gamma delta.</p></li></ul>'),
      after: concept('<ul><li id="l1"></li></ul>'),
    },
    {
      name: '<section><p/> → <section><title/></section>',
      before: concept('<section id="s1"><title>S</title><p>Alpha gamma delta.</p></section>'),
      after: concept('<section id="s1"><title>S</title></section>'),
    },
    {
      name: '<conbody><p/> → <conbody/>',
      before: concept('<p id="p1">Alpha gamma delta.</p>'),
      after: concept(''),
    },
  ];

  for (const guardCase of guardCases) {
    it(`${guardCase.name} orphans in both resolvers`, () => {
      const anchor = captureAnchor(guardCase.before, 'gamma');
      const { pm, xml } = resolveBoth(guardCase.after, anchor);

      expect(xml.matched).toBe(false);
      expect(xml.confidence).toBe('orphaned');

      expect(pm.matched).toBe(false);
      expect(pm.confidence).toBe('orphaned');
      expect(pm.pmFrom).toBeUndefined();
      expect(pm.pmTo).toBeUndefined();
    });
  }
});
