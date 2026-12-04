import { describe, expect, it } from 'vitest';
import { checkXmlWellFormed, preprocessTopicXmlForPublish } from '../src/index.js';
import type { PublishSmeCommentInput } from '../src/index.js';

const HEADER = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-model href="urn:oasis:names:tc:dita:rng:topic.rng" schematypens="http://relaxng.org/ns/structure/1.0"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<!-- keep this header comment -->`;

const REVIEW_TOPIC = `${HEADER}
<topic id="review_topic"><title>Review</title><body>
<p>Keep <?oxy_insert_start author="alice" timestamp="20240101T101010+0800"?>new<?oxy_insert_end?> and <?oxy_delete author="bob" timestamp="20240102T101010+0800" content="&lt;b&gt;gone&lt;/b&gt;"?> old text<?oxy_comment_start author="carol" timestamp="20240103T101010+0800" comment="Why?" mid="c1"?> flagged<?oxy_comment_end?></p>
<keyword><?oxy_insert_start author="alice" timestamp="20240101T101010+0800"?>kw<?oxy_insert_end?></keyword>
<alt><?oxy_comment_start author="carol" timestamp="20240103T101010+0800" comment="alt note" mid="c2"?>alt text<?oxy_comment_end?></alt>
</body></topic>
`;

const BLOCK_TOPIC = `${HEADER}
<topic id="block_topic"><title>Block</title><body>
<?oxy_insert_start author="alice" timestamp="20240101T101010+0800"?>
<hazardstatement><type>danger</type><message>Hot surface</message></hazardstatement>
<?oxy_insert_end?>
<p>After</p>
</body></topic>
`;

function sme(overrides: Partial<PublishSmeCommentInput> = {}): PublishSmeCommentInput {
  return {
    id: 'sme-1',
    authorName: 'Dana',
    createdAt: '2024-02-01T10:00:00.000Z',
    body: 'Please clarify',
    anchor: {
      structuralPath: '/topic[0]/body[0]/p[0]',
      elementPath: [0, 0],
      textQuote: 'old text',
    },
    replies: [],
    ...overrides,
  };
}

describe('preprocessTopicXmlForPublish: clean modes', () => {
  it('clean-reject rejects revisions and strips comment PIs, keeping body text', () => {
    const { xml, warnings } = preprocessTopicXmlForPublish(REVIEW_TOPIC, 'clean-reject');
    expect(warnings).toEqual([]);
    expect(checkXmlWellFormed(xml).ok).toBe(true);

    expect(xml).not.toContain('oxy_');
    expect(xml).not.toContain('>new<');
    expect(xml).toContain('and <b>gone</b> old text flagged');
    expect(xml).toContain('<keyword></keyword>');
    expect(xml).toContain('<alt>alt text</alt>');
    // Header metadata is untouched.
    expect(xml).toContain('<?xml-model href="urn:oasis:names:tc:dita:rng:topic.rng"');
    expect(xml).toContain('<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">');
    expect(xml).toContain('<!-- keep this header comment -->');
  });

  it('clean-accept accepts revisions and strips comment PIs', () => {
    const { xml, warnings } = preprocessTopicXmlForPublish(REVIEW_TOPIC, 'clean-accept');
    expect(warnings).toEqual([]);
    expect(checkXmlWellFormed(xml).ok).toBe(true);

    expect(xml).not.toContain('oxy_');
    expect(xml).toContain('<p>Keep new and  old text flagged</p>');
    expect(xml).toContain('<keyword>kw</keyword>');
    expect(xml).toContain('<alt>alt text</alt>');
  });

  it('leaves documents without review markup byte-identical', () => {
    const plain = `${HEADER}
<topic id="plain"><title>Plain</title><body><p>No review markup.</p></body></topic>
`;
    for (const mode of ['clean-reject', 'clean-accept', 'review-highlight'] as const) {
      const { xml, warnings } = preprocessTopicXmlForPublish(plain, mode);
      expect(xml).toBe(plain);
      expect(warnings).toEqual([]);
    }
  });
});

describe('preprocessTopicXmlForPublish: review-highlight', () => {
  it('wraps insertions, deletions and comments with DTD-valid <ph> elements', () => {
    const { xml, warnings } = preprocessTopicXmlForPublish(REVIEW_TOPIC, 'review-highlight');
    expect(checkXmlWellFormed(xml).ok).toBe(true);

    expect(xml).toContain('<ph outputclass="ditaeditor-oxy-insert">new</ph>');
    expect(xml).toContain(
      '<ph outputclass="ditaeditor-oxy-delete"><b>gone</b></ph>',
    );
    expect(xml).toContain('<ph outputclass="ditaeditor-oxy-comment">');
    expect(xml).toContain(
      '<ph outputclass="ditaeditor-oxy-comment-note">[carol: Why?]</ph>',
    );
    expect(xml).toContain('flagged</ph>');

    // Restricted content models degrade instead of producing invalid DITA.
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('in <keyword>');
    expect(warnings[1]).toContain('in <alt>');
    expect(xml).toContain('<keyword>kw</keyword>');
    expect(xml).toContain('<alt>alt text</alt>');
    expect(xml).not.toContain('oxy_');
  });

  it('uses <div> wrappers for block-level spans', () => {
    const { xml, warnings } = preprocessTopicXmlForPublish(BLOCK_TOPIC, 'review-highlight');
    expect(warnings).toEqual([]);
    expect(checkXmlWellFormed(xml).ok).toBe(true);
    expect(xml).toContain('<div outputclass="ditaeditor-oxy-insert-block">');
    expect(xml).toContain('<hazardstatement><type>danger</type>');
    expect(xml).toContain('</hazardstatement>');
  });

  it('injects SME notes inline when the target element can host <ph>', () => {
    const { xml, warnings } = preprocessTopicXmlForPublish(REVIEW_TOPIC, 'review-highlight', {
      smeComments: [sme()],
    });
    expect(warnings).toHaveLength(2); // only the keyword/alt degradation
    expect(checkXmlWellFormed(xml).ok).toBe(true);
    expect(xml).toContain(
      '<ph outputclass="ditaeditor-sme-note">[SME · Dana: Please clarify]</ph>',
    );
    expect(xml).toContain('Please clarify]</ph></p>');
    expect(xml).not.toContain('ditaeditor-sme-summary');
  });

  it('falls back to a trailing summary section for restricted targets', () => {
    const note = sme({
      id: 'sme-2',
      body: 'Is this keyword needed?',
      anchor: {
        structuralPath: '/topic[0]/body[0]/keyword[0]',
        elementPath: [0, 1],
        textQuote: 'kw',
      },
      replies: [{ authorName: 'Eve', createdAt: '2024-02-02T10:00:00.000Z', body: 'Yes' }],
    });
    const { xml, warnings } = preprocessTopicXmlForPublish(REVIEW_TOPIC, 'review-highlight', {
      smeComments: [note],
    });
    expect(warnings).toHaveLength(2);
    expect(checkXmlWellFormed(xml).ok).toBe(true);
    expect(xml).toContain('<section outputclass="ditaeditor-sme-summary">');
    expect(xml).toContain('<title>Review comments (1)</title>');
    expect(xml).toContain(
      '<p outputclass="ditaeditor-sme-summary-item">[SME · Dana: Is this keyword needed?] | replies: Eve: Yes</p>',
    );
    // The summary section lives inside <body>, after the topic content.
    expect(xml.indexOf('ditaeditor-sme-summary')).toBeLessThan(xml.indexOf('</body>'));
  });

  it('keeps the output well-formed for unpaired review PIs', () => {
    const orphan = `${HEADER}
<topic id="orphan"><title>Orphan</title><body>
<p>Text <?oxy_insert_start author="a" timestamp="20240101T101010+0800"?>with open insert</p>
</body></topic>
`;
    const { xml, warnings } = preprocessTopicXmlForPublish(orphan, 'review-highlight');
    expect(checkXmlWellFormed(xml).ok).toBe(true);
    expect(xml).not.toContain('oxy_');
    expect(xml).toContain('with open insert');
    expect(warnings).toEqual([]);
  });

  it('includes the unhighlighted body text when the anchor element is a leaf', () => {
    const leaf = `${HEADER}
<topic id="leaf"><title>Leaf</title><body><p>Alpha</p><keyword>kw</keyword></body></topic>
`;
    const { xml } = preprocessTopicXmlForPublish(leaf, 'review-highlight', {
      smeComments: [
        sme({
          anchor: {
            structuralPath: '/topic[0]/body[0]/keyword[0]',
            elementPath: [1, 1],
            textQuote: 'kw',
          },
        }),
      ],
    });
    expect(checkXmlWellFormed(xml).ok).toBe(true);
    expect(xml).toContain('ditaeditor-sme-summary');
  });
});
