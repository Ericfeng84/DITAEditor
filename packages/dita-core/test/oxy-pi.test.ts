import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  acceptAllTrackedChanges,
  acceptTrackedChange,
  checkXmlWellFormed,
  countPendingTrackedChanges,
  deleteOxyComment,
  formatOxyTimestamp,
  insertOxyComment,
  parseOxyPiData,
  parseOxyReviewItems,
  pmDocToXml,
  rejectAllTrackedChanges,
  rejectTrackedChange,
  replyOxyComment,
  serializeOxyPiData,
  setOxyCommentResolved,
  xmlToPmDoc,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(__dirname, 'fixtures');

const DOC_HEADER = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">
<!-- review fixture -->`;

function reviewTask(body: string): string {
  return `${DOC_HEADER}
<task id="t1"><title>Demo</title><taskbody>
${body}
</taskbody></task>
`;
}

const TRACKED_BODY = `<steps><step><cmd>Install <?oxy_insert_start author="alice" timestamp="20240101T101010+0800" mid="c1"?>the tool <?oxy_comment_start author="bob" timestamp="20240102T101010+0800" comment="check &amp; verify" mid="c2"?>now<?oxy_comment_end?> please<?oxy_insert_end?></cmd></step>
<step><cmd>Remove <?oxy_delete author="alice" timestamp="20240103T101010+0800" content="&lt;b&gt;bad&lt;/b&gt;"?> this</cmd></step>
</steps>
<note>Old <?oxy_delete author="alice" timestamp="20240103T101010+0800" content="para"?> text</note>`;

describe('Oxygen PI pseudo-attribute codec', () => {
  it('formats timestamps as YYYYMMDDTHHMMSS+ZZZZ', () => {
    expect(formatOxyTimestamp(new Date(2024, 0, 2, 3, 4, 5))).toMatch(
      /^\d{8}T\d{6}[+-]\d{4}$/,
    );
    expect(formatOxyTimestamp(new Date(2024, 0, 2, 3, 4, 5)).slice(0, 15)).toBe(
      '20240102T030405',
    );
  });

  it('escapes entities, newlines, quotes and literal ?> on serialization', () => {
    const serialized = serializeOxyPiData({
      author: 'a&b',
      timestamp: '20240101T101010+0800',
      comment: 'x ]]> "q" \n next',
      mid: 'c1',
      custom: 'a?>b',
    });
    expect(serialized).toContain('author="a&amp;b"');
    expect(serialized).toContain('comment="x ]]&gt; &quot;q&quot; &#10; next"');
    // A literal `?>` would terminate the processing instruction early.
    expect(serialized).not.toContain('?>');
    expect(serialized).toContain('custom="a?&gt;b"');
    // Attribute order is the insertion order.
    expect(serialized.indexOf('author=')).toBeLessThan(serialized.indexOf('custom='));
  });

  it('round-trips unknown pseudo-attributes and preserves their order', () => {
    const data =
      'author="alice" timestamp="20240101T101010+0800" mid="c1" unknownFlag="yes" rev="3"';
    const parsed = parseOxyPiData(data);
    expect(parsed.author).toBe('alice');
    expect(parsed.unknownFlag).toBe('yes');
    expect(parsed.rev).toBe('3');
    expect(Object.keys(parsed)).toEqual([
      'author',
      'timestamp',
      'mid',
      'unknownFlag',
      'rev',
    ]);
    expect(serializeOxyPiData(parsed)).toBe(data);
  });

  it('decodes entities exactly once', () => {
    expect(parseOxyPiData('comment="a&amp;gt;b &amp; &lt;x&gt;"').comment).toBe(
      'a&gt;b & <x>',
    );
  });
});

describe('parseOxyReviewItems', () => {
  it('pairs inserts, deletes and comments (mid first, replies by parentID)', () => {
    const xml = reviewTask(TRACKED_BODY);
    const parsed = parseOxyReviewItems(xml);

    expect(parsed.orphanedPis).toEqual([]);
    expect(parsed.changes).toHaveLength(3);

    const insert = parsed.changes[0]!;
    expect(insert.kind).toBe('insert');
    expect(insert.author).toBe('alice');
    expect(insert.textPreview).toBe('the tool now please');
    expect(insert.rawContent).toContain('oxy_comment_start');
    expect(insert.isBlockLevel).toBe(false);

    const deletions = parsed.changes.filter((change) => change.kind === 'delete');
    expect(deletions).toHaveLength(2);
    expect(deletions[0]!.textPreview).toBe('bad');
    expect(deletions[0]!.rawContent).toBe('bad');
    expect(deletions[1]!.textPreview).toBe('para');

    expect(parsed.comments).toHaveLength(1);
    const comment = parsed.comments[0]!;
    expect(comment.id).toBe('c2');
    expect(comment.comment).toBe('check & verify');
    expect(comment.resolved).toBe(false);
    expect(comment.textPreview).toBe('now');
    expect(comment.replies).toEqual([]);
  });

  it('groups comment replies and detects flag="done"', () => {
    const xml = reviewTask(
      `<p>Body <?oxy_comment_start author="alice" timestamp="20240101T101010+0800" comment="Q" mid="c1"?>text<?oxy_comment_end?></p>
<p><?oxy_comment_start author="bob" timestamp="20240102T101010+0800" comment="A" parentID="c1" mid="c2"?><?oxy_comment_end?>
<?oxy_comment_start author="carol" timestamp="20240103T101010+0800" comment="done" flag="done" mid="c3"?>resolved text<?oxy_comment_end?></p>`,
    );
    const parsed = parseOxyReviewItems(xml);
    expect(parsed.comments).toHaveLength(2);
    const parent = parsed.comments[0]!;
    expect(parent.replies).toHaveLength(1);
    expect(parent.replies[0]!.author).toBe('bob');
    expect(parent.replies[0]!.parentId).toBe('c1');
    expect(parsed.comments[1]!.resolved).toBe(true);
  });

  it('marks block-level spans (hazardstatement) and reports unpaired PIs', () => {
    const xml = reviewTask(
      `<p><?oxy_insert_start author="alice" timestamp="20240101T101010+0800"?>orphan</p>`,
    );
    const parsed = parseOxyReviewItems(xml);
    // `<?oxy_insert_start` without an end marker is never paired.
    expect(parsed.orphanedPis.map((pi) => pi.target)).toContain('oxy_insert_start');
    expect(parsed.changes).toHaveLength(0);

    const blockXml = `<?xml version="1.0" encoding="UTF-8"?>
<task id="t"><title>T</title><taskbody>
<?oxy_insert_start author="alice" timestamp="20240101T101010+0800"?>
<hazardstatement><type>danger</type><message>Hot</message></hazardstatement>
<?oxy_insert_end?>
</taskbody></task>
`;
    const blockParsed = parseOxyReviewItems(blockXml);
    expect(blockParsed.changes).toHaveLength(1);
    expect(blockParsed.changes[0]!.isBlockLevel).toBe(true);
  });

  it('reads the Oxygen fixture without losing unrelated metadata', () => {
    const xml = readFileSync(join(FIXTURE_DIR, '04-comments-pis-cdata.dita'), 'utf8');
    const parsed = parseOxyReviewItems(xml);
    expect(parsed.changes).toEqual([]);
    expect(parsed.orphanedPis).toEqual([]);
    expect(parsed.comments).toHaveLength(1);
    expect(parsed.comments[0]!.author).toBe('alice');
    expect(parsed.comments[0]!.comment).toBe('Verify escaping');
    expect(parsed.comments[0]!.textPreview).toBe('inline review annotations');
    expect(countPendingTrackedChanges(xml)).toEqual({
      insertions: 0,
      deletions: 0,
      total: 0,
      xmlCommentsOpen: 1,
    });
  });
});

describe('tracked change operations', () => {
  const xml = reviewTask(TRACKED_BODY);

  it('accepts one insertion by removing only its markers', () => {
    const parsed = parseOxyReviewItems(xml);
    const insert = parsed.changes.find((change) => change.kind === 'insert')!;
    const accepted = acceptTrackedChange(xml, insert.id);

    expect(accepted).not.toBe(xml);
    expect(accepted).not.toContain('oxy_insert_start');
    expect(accepted).not.toContain('oxy_insert_end');
    expect(accepted).toContain('the tool <?oxy_comment_start');
    expect(accepted).toContain('please</cmd>');
    expect(checkXmlWellFormed(accepted).ok).toBe(true);
    // Declaration, DOCTYPE and comments survive untouched.
    expect(accepted.startsWith(DOC_HEADER)).toBe(true);
  });

  it('rejects one insertion by removing the whole range', () => {
    const parsed = parseOxyReviewItems(xml);
    const insert = parsed.changes.find((change) => change.kind === 'insert')!;
    const rejected = rejectTrackedChange(xml, insert.id);
    expect(rejected).toContain('<cmd>Install </cmd>');
    expect(rejected).not.toContain('the tool');
    expect(checkXmlWellFormed(rejected).ok).toBe(true);
  });

  it('rejects a deletion by restoring plain text', () => {
    const parsed = parseOxyReviewItems(xml);
    const deletion = parsed.changes.filter((change) => change.kind === 'delete')[1]!;
    const rejected = rejectTrackedChange(xml, deletion.id);
    expect(rejected).toContain('<note>Old para text</note>');
    expect(rejected).not.toContain('content="para"');
  });

  it('rejects a deletion by restoring a well-formed inline XML fragment', () => {
    const parsed = parseOxyReviewItems(xml);
    const deletion = parsed.changes.filter((change) => change.kind === 'delete')[0]!;
    const rejected = rejectTrackedChange(xml, deletion.id);
    expect(rejected).toContain('Remove <b>bad</b> this');
    expect(checkXmlWellFormed(rejected).ok).toBe(true);
  });

  it('escapes a malformed restored fragment so the result stays well-formed', () => {
    const malformed = reviewTask(
      '<p>Keep <?oxy_delete author="a" timestamp="20240101T101010+0800" content="&lt;b&gt;broken"?> tail</p>',
    );
    const parsed = parseOxyReviewItems(malformed);
    const rejected = rejectTrackedChange(malformed, parsed.changes[0]!.id);
    expect(rejected).toContain('Keep &lt;b&gt;broken tail');
    expect(checkXmlWellFormed(rejected).ok).toBe(true);
  });

  it('leaves unknown change ids untouched', () => {
    expect(acceptTrackedChange(xml, 'does-not-exist')).toBe(xml);
    expect(rejectTrackedChange(xml, 'does-not-exist')).toBe(xml);
  });

  it('accepts and rejects everything, idempotently', () => {
    const accepted = acceptAllTrackedChanges(xml);
    expect(accepted.acceptedCount).toBe(3);
    expect(accepted.xml).not.toContain('oxy_insert');
    expect(accepted.xml).not.toContain('oxy_delete');
    expect(accepted.xml).toContain('Install the tool');
    expect(acceptAllTrackedChanges(accepted.xml).acceptedCount).toBe(0);

    const rejected = rejectAllTrackedChanges(xml);
    expect(rejected.rejectedCount).toBe(3);
    expect(rejected.xml).toContain('<cmd>Install </cmd>');
    expect(rejected.xml).toContain('Remove <b>bad</b> this');
    expect(rejected.xml).toContain('<note>Old para text</note>');
    expect(rejectAllTrackedChanges(rejected.xml).rejectedCount).toBe(0);
    expect(checkXmlWellFormed(rejected.xml).ok).toBe(true);
  });

  it('counts pending revisions and open comment threads', () => {
    expect(countPendingTrackedChanges(xml)).toEqual({
      insertions: 1,
      deletions: 2,
      total: 3,
      xmlCommentsOpen: 1,
    });
  });

  it('preserves declaration, DOCTYPE, comments, PIs and CDATA while accepting all', () => {
    const withMetadata = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-model href="urn:oasis:names:tc:dita:rng:topic.rng"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<!-- keep this comment -->
<topic id="t" xmlns:ditaarch="http://dita.oasis-open.org/architecture/2005/">
  <title>T</title>
  <body>
    <p><?oxy_insert_start author="a" timestamp="20240101T101010+0800"?>new<?oxy_insert_end?></p>
    <codeblock><![CDATA[if (a < b) { }]]></codeblock>
    <?editor-fold collapsed="false"?>
  </body>
</topic>
`;
    const { xml: accepted, acceptedCount } = acceptAllTrackedChanges(withMetadata);
    expect(acceptedCount).toBe(1);
    expect(accepted).toContain('<?xml-model href="urn:oasis:names:tc:dita:rng:topic.rng"?>');
    expect(accepted).toContain(
      '<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">',
    );
    expect(accepted).toContain('<!-- keep this comment -->');
    expect(accepted).toContain('<?editor-fold collapsed="false"?>');
    expect(accepted).toContain('<![CDATA[if (a < b) { }]]>');
    expect(accepted).toContain('xmlns:ditaarch="http://dita.oasis-open.org/architecture/2005/"');
    expect(accepted).toContain('<p>new</p>');
  });
});

describe('comment authoring operations', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="t"><title>T</title><body><p>Review this text</p></body></topic>
`;
  const pTextStart = xml.indexOf('Review this text');

  it('inserts an inline comment pair and parses it back', () => {
    const commented = insertOxyComment(xml, {
      author: 'dave',
      comment: 'review ?> this',
      timestamp: '20240105T101010+0800',
      startOffset: pTextStart,
      endOffset: pTextStart + 'Review'.length,
    });
    expect(checkXmlWellFormed(commented).ok).toBe(true);
    expect(commented).toContain('comment="review ?&gt; this"');

    const parsed = parseOxyReviewItems(commented);
    expect(parsed.comments).toHaveLength(1);
    expect(parsed.comments[0]!.comment).toBe('review ?> this');
    expect(parsed.comments[0]!.textPreview).toBe('Review');
    expect(parsed.comments[0]!.resolved).toBe(false);
  });

  it('inserts a block-level comment pair around a whole element', () => {
    const pStart = xml.indexOf('<p>');
    const pEnd = xml.indexOf('</p>') + '</p>'.length;
    const commented = insertOxyComment(xml, {
      author: 'dave',
      comment: 'block note',
      startOffset: pStart,
      endOffset: pEnd,
    });
    const parsed = parseOxyReviewItems(commented);
    expect(parsed.comments).toHaveLength(1);
    expect(parsed.comments[0]!.isBlockLevel).toBe(true);
    expect(parsed.comments[0]!.textPreview).toBe('Review this text');
  });

  it('replies to a comment thread and cascades on delete', () => {
    const commented = insertOxyComment(xml, {
      author: 'dave',
      comment: 'parent',
      mid: 'c1',
      startOffset: pTextStart,
      endOffset: pTextStart + 6,
    });
    const replied = replyOxyComment(commented, 'c1', {
      author: 'erin',
      comment: 'agreed',
      timestamp: '20240106T101010+0800',
      mid: 'c2',
    });
    expect(checkXmlWellFormed(replied).ok).toBe(true);

    const parsed = parseOxyReviewItems(replied);
    expect(parsed.comments).toHaveLength(1);
    expect(parsed.comments[0]!.mid).toBe('c1');
    expect(parsed.comments[0]!.replies).toHaveLength(1);
    expect(parsed.comments[0]!.replies[0]!.comment).toBe('agreed');

    const deleted = deleteOxyComment(replied, 'c1');
    expect(deleted).not.toContain('oxy_comment');
    expect(deleted).not.toContain('agreed');
    expect(deleted).toContain('Review this text');
    expect(checkXmlWellFormed(deleted).ok).toBe(true);
  });

  it('resolves and reopens a comment without disturbing the thread', () => {
    const commented = insertOxyComment(xml, {
      author: 'dave',
      comment: 'thread note',
      mid: 'c7',
      startOffset: pTextStart,
      endOffset: pTextStart + 6,
    });

    const resolved = setOxyCommentResolved(commented, 'c7', true);
    expect(resolved).toMatch(/flag="done"/);
    expect(parseOxyReviewItems(resolved).comments[0]!.resolved).toBe(true);

    const reopened = setOxyCommentResolved(resolved, 'c7', false);
    expect(reopened).not.toContain('flag="done"');
    expect(parseOxyReviewItems(reopened).comments[0]!.resolved).toBe(false);
    // Body text and attribute order of the start PI survive both edits.
    expect(reopened).toContain('author="dave"');
    expect(reopened).toContain('Review');
  });

  it('keeps strip/accept operations well-formed on the golden fixture', () => {
    const fixture = readFileSync(join(FIXTURE_DIR, '04-comments-pis-cdata.dita'), 'utf8');
    const accepted = acceptAllTrackedChanges(fixture);
    expect(accepted.acceptedCount).toBe(0);
    expect(accepted.xml).toBe(fixture);
    const rejected = rejectAllTrackedChanges(fixture);
    expect(rejected.rejectedCount).toBe(0);
    expect(rejected.xml).toBe(fixture);
  });
});

describe('ProseMirror mixed-content PI placement', () => {
  function roundTrip(xml: string): string {
    return pmDocToXml(xmlToPmDoc(xml).pmDoc);
  }

  function nodeTypes(xml: string): string[] {
    const { pmDoc } = xmlToPmDoc(xml);
    const names: string[] = [];
    pmDoc.descendants((node) => {
      names.push(node.type.name);
      return true;
    });
    return names;
  }

  it('keeps a leading inline comment PI inside the same xml_text_block as the text', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="t"><title>T</title><body><ul><li><?oxy_comment_start author="alice" timestamp="20240101T101010+0800" comment="hi"?>hello <?oxy_comment_end?></li></ul></body></topic>
`;
    const output = roundTrip(xml);
    expect(output).toContain(
      '<li><?oxy_comment_start author="alice" timestamp="20240101T101010+0800" comment="hi"?>hello <?oxy_comment_end?></li>',
    );
    expect(output).not.toContain('<?oxy_comment_start author="alice" timestamp="20240101T101010+0800" comment="hi"?>\n');
    expect(roundTrip(output)).toBe(output);
    expect(checkXmlWellFormed(output).ok).toBe(true);

    const names = nodeTypes(xml);
    expect(names.filter((name) => name === 'xml_text_block')).toHaveLength(1);
    expect(names.filter((name) => name === 'xml_pi_inline')).toHaveLength(2);
    expect(names.filter((name) => name === 'xml_pi_block')).toHaveLength(0);
  });

  it('keeps block-wrapping comment PIs as xml_pi_block around a hazardstatement', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="t"><title>T</title><body><?oxy_comment_start author="alice" timestamp="20240101T101010+0800" comment="block"?><hazardstatement><type>danger</type><message>Hot</message></hazardstatement><?oxy_comment_end?></body></topic>
`;
    const output = roundTrip(xml);
    expect(output).toContain(
      '<?oxy_comment_start author="alice" timestamp="20240101T101010+0800" comment="block"?>',
    );
    expect(output).toMatch(/\?>\n\s*<hazardstatement>/);
    expect(output).toMatch(/<\/hazardstatement>\n\s*<\?oxy_comment_end\?>/);
    expect(roundTrip(output)).toBe(output);

    const names = nodeTypes(xml);
    expect(names.filter((name) => name === 'xml_pi_block')).toHaveLength(2);
    expect(names.filter((name) => name === 'xml_pi_inline')).toHaveLength(0);
  });

  it('round-trips the Oxygen golden fixture with zero diff', () => {
    const xml = readFileSync(join(FIXTURE_DIR, '04-comments-pis-cdata.dita'), 'utf8');
    expect(roundTrip(xml)).toBe(xml);
  });
});
