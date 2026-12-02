import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ditaSchema,
  pmDocToXml,
  roundTripXmlThroughPm,
  xmlToPmDoc,
} from '../src/index.js';
import type { Node as PMNode } from 'prosemirror-model';
import { Fragment } from 'prosemirror-model';

/**
 * BUG-03: a mixed-content `<p>` that contains block children must keep the author's compact
 * single-line layout when it was written on one line, while a multi-line `<p>` keeps the
 * deterministic re-indented layout. Both shapes must stay idempotent so the check-in gate never
 * produces a spurious diff (`AGENTS.md` §4.1).
 */
const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(__dirname, 'fixtures');

function wrapTopic(bodyLines: string[]): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">',
    '<topic id="t">',
    '  <title>Compact layout</title>',
    '  <body>',
    ...bodyLines,
    '  </body>',
    '</topic>',
    '',
  ].join('\n');
}

function findPBlock(pmDoc: PMNode): PMNode | null {
  let found: PMNode | null = null;
  pmDoc.descendants((node) => {
    if (found) return false;
    if (node.type.name === 'dita_p_block') {
      found = node;
      return false;
    }
    return true;
  });
  return found;
}

describe('compact single-line mixed-content <p> (BUG-03)', () => {
  const compactXml = wrapTopic([
    '    <p id="p_nested_blocks">A paragraph that owns block children.<ul><li>Nested bullet inside the paragraph</li></ul></p>',
  ]);

  it('round-trips the single-line <p> byte-identically and idempotently', () => {
    const pass1 = roundTripXmlThroughPm(compactXml);
    expect(pass1.xml).toBe(compactXml);

    const pass2 = roundTripXmlThroughPm(pass1.xml);
    expect(pass2.xml).toBe(pass1.xml);
  });

  it('records compactLayout: true for the single-line <p> and false for a multi-line one', () => {
    expect(findPBlock(xmlToPmDoc(compactXml).pmDoc)?.attrs.compactLayout).toBe(true);

    const multiLineXml = readFileSync(
      join(FIXTURES_DIR, '07-mixed-content-and-p-blocks.dita'),
      'utf8',
    );
    expect(findPBlock(xmlToPmDoc(multiLineXml).pmDoc)?.attrs.compactLayout).toBe(false);
  });

  it('keeps the multi-line <p> of golden fixture 07 byte-identical (no compaction)', () => {
    const multiLineXml = readFileSync(
      join(FIXTURES_DIR, '07-mixed-content-and-p-blocks.dita'),
      'utf8',
    );
    expect(roundTripXmlThroughPm(multiLineXml).xml).toBe(multiLineXml);
  });

  it('produces a one-line diff when editing the text inside the compact <p>', () => {
    const { pmDoc } = xmlToPmDoc(compactXml);
    const before = pmDocToXml(pmDoc);

    const topicNode = pmDoc.firstChild!;
    const bodyNode = topicNode.child(1);
    const pNode = bodyNode.child(0);
    expect(pNode.type.name).toBe('dita_p_block');
    const textBlock = pNode.child(0);
    const editedTextBlock = textBlock.type.create(
      textBlock.attrs,
      ditaSchema.text('A paragraph that still owns block children.'),
    );
    const editedP = pNode.copy(pNode.content.replaceChild(0, editedTextBlock));
    const editedBody = bodyNode.copy(bodyNode.content.replaceChild(0, editedP));
    const editedTopic = topicNode.copy(topicNode.content.replaceChild(1, editedBody));
    const after = pmDocToXml(pmDoc.copy(Fragment.from(editedTopic)));

    const beforeLines = before.trimEnd().split('\n');
    const afterLines = after.trimEnd().split('\n');
    expect(afterLines).toHaveLength(beforeLines.length);
    const changed = beforeLines.filter((line, index) => line !== afterLines[index]);
    expect(changed).toHaveLength(1);
    expect(afterLines[5]).toContain('A paragraph that still owns block children.');
    expect(afterLines[5]).toContain('<ul><li>Nested bullet inside the paragraph</li></ul>');
  });

  it('does not leak compactLayout into the serialized XML', () => {
    const pass1 = roundTripXmlThroughPm(compactXml);
    expect(pass1.xml).not.toContain('compactLayout');
    expect(pass1.xml).not.toContain('compact-layout');
  });
});

describe('inline CDATA atom (BUG-04)', () => {
  it('is not selectable, so a click cannot create a destructive NodeSelection', () => {
    expect(ditaSchema.nodes.xml_cdata_inline!.spec.selectable).toBe(false);
  });

  it('still round-trips inline CDATA untouched', () => {
    const xml = wrapTopic([
      '    <p id="p_cdata">CDATA example: <![CDATA[<not-a-tag/> & raw text]]> end of CDATA.</p>',
    ]);
    const pass1 = roundTripXmlThroughPm(xml);
    expect(pass1.xml).toBe(xml);
    expect(pass1.xml).toContain('<![CDATA[<not-a-tag/> & raw text]]>');
  });
});
