import { describe, expect, it } from 'vitest';
import { Fragment, type Node as PMNode } from 'prosemirror-model';
import {
  checkXmlStructure,
  ditaSchema,
  isBlockImageElement,
  pmDocToXml,
  validateChildSequence,
  validatePmStructure,
  xmlToPmDoc,
} from '../src/index.js';

const FIG_WITH_ALT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_fig_alt">
  <title>Figure Alt</title>
  <conbody>
    <fig id="fig_demo">
      <title>Figure 1</title>
      <image href="../images/assembly.png">
        <alt>电驱系统总成构成示意图</alt>
      </image>
    </fig>
  </conbody>
</concept>
`;

const FIGGROUP_IMAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_figgroup_image">
  <title>Figgroup Image</title>
  <conbody>
    <fig id="fig_group">
      <figgroup>
        <image href="../images/detail.png">
          <alt>Detail view</alt>
        </image>
      </figgroup>
    </fig>
  </conbody>
</concept>
`;

const INLINE_IMAGE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_inline_image">
  <title>Inline Image</title>
  <conbody>
    <fig><image href="c.png" placement="inline"/></fig>
  </conbody>
</concept>
`;

const DUPLICATE_ALT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_duplicate_alt">
  <title>Duplicate Alt</title>
  <conbody>
    <fig>
      <image href="d.png">
        <alt>First</alt>
        <alt>Second</alt>
      </image>
    </fig>
  </conbody>
</concept>
`;

const LONGDESCREF_BEFORE_ALT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_longdescref_alt">
  <title>Longdescref Before Alt</title>
  <conbody>
    <fig>
      <image href="e.png">
        <longdescref href="desc.html"/>
        <alt>Alt text</alt>
      </image>
    </fig>
  </conbody>
</concept>
`;

function findNode(node: PMNode, typeName: string): PMNode | null {
  if (node.type.name === typeName) return node;
  for (let i = 0; i < node.childCount; i++) {
    const found = findNode(node.child(i), typeName);
    if (found) return found;
  }
  return null;
}

function replaceAltText(node: PMNode, next: string): PMNode {
  if (node.type.name === 'dita_alt') {
    return node.type.create(node.attrs, Fragment.from(ditaSchema.text(next)));
  }
  if (node.isLeaf) return node;
  const children: PMNode[] = [];
  node.forEach((child) => children.push(replaceAltText(child, next)));
  return node.copy(Fragment.from(children));
}

describe('block image detection (isBlockImageElement)', () => {
  it('treats placement="break" as block everywhere', () => {
    expect(isBlockImageElement('break')).toBe(true);
    expect(isBlockImageElement('break', 'p')).toBe(true);
    expect(isBlockImageElement('break', 'fig')).toBe(true);
  });

  it('never treats placement="inline" as block', () => {
    expect(isBlockImageElement('inline')).toBe(false);
    expect(isBlockImageElement('inline', 'fig')).toBe(false);
    expect(isBlockImageElement('inline', 'figgroup')).toBe(false);
  });

  it('defaults a missing placement to block only inside fig/figgroup', () => {
    expect(isBlockImageElement(null, 'fig')).toBe(true);
    expect(isBlockImageElement(null, 'figgroup')).toBe(true);
    expect(isBlockImageElement(null, 'p')).toBe(false);
    expect(isBlockImageElement(undefined, 'body')).toBe(false);
    expect(isBlockImageElement('')).toBe(false);
  });
});

describe('fig/figgroup image block conversion', () => {
  it('converts a fig image without @placement into dita_image_block containing dita_alt', () => {
    const { pmDoc } = xmlToPmDoc(FIG_WITH_ALT_XML, { position: false });
    const image = findNode(pmDoc, 'dita_image_block');
    expect(image).not.toBeNull();

    const childNames: string[] = [];
    let hasWhitespaceTextChild = false;
    image!.forEach((child) => {
      childNames.push(child.type.name);
      if (child.isText && /^\s*$/.test(child.text ?? '')) hasWhitespaceTextChild = true;
    });
    expect(childNames).toEqual(['dita_alt']);
    expect(hasWhitespaceTextChild).toBe(false);

    expect(validatePmStructure(pmDoc)).toEqual([]);
    expect(checkXmlStructure(FIG_WITH_ALT_XML).ok).toBe(true);
  });

  it('round-trips the fig image byte-exactly and stays idempotent', () => {
    const back = pmDocToXml(xmlToPmDoc(FIG_WITH_ALT_XML, { position: false }).pmDoc);
    expect(back).toBe(FIG_WITH_ALT_XML);
    expect(pmDocToXml(xmlToPmDoc(back, { position: false }).pmDoc)).toBe(back);
  });

  it('converts a figgroup image without @placement into dita_image_block', () => {
    const { pmDoc } = xmlToPmDoc(FIGGROUP_IMAGE_XML, { position: false });
    expect(findNode(pmDoc, 'dita_image_block')).not.toBeNull();
    expect(findNode(pmDoc, 'dita_alt')).not.toBeNull();
    expect(findNode(pmDoc, 'dita_image_inline')).toBeNull();

    const back = pmDocToXml(pmDoc);
    expect(back).toBe(FIGGROUP_IMAGE_XML);
    expect(pmDocToXml(xmlToPmDoc(back, { position: false }).pmDoc)).toBe(back);
  });

  it('keeps a placement="inline" fig image inline', () => {
    const { pmDoc } = xmlToPmDoc(INLINE_IMAGE_XML, { position: false });
    expect(findNode(pmDoc, 'dita_image_inline')).not.toBeNull();
    expect(findNode(pmDoc, 'dita_image_block')).toBeNull();
    expect(pmDocToXml(pmDoc)).toBe(INLINE_IMAGE_XML);
  });
});

describe('image ordered content model (alt?, longdescref?)', () => {
  it('flags a duplicate <alt> as a cardinality violation', () => {
    expect(validateChildSequence('image', ['alt', 'alt'])[0]).toMatchObject({
      code: 'child-cardinality',
      parentTag: 'image',
      childTag: 'alt',
    });

    const { pmDoc } = xmlToPmDoc(DUPLICATE_ALT_XML, { position: false });
    const pmIssues = validatePmStructure(pmDoc);
    expect(pmIssues).toHaveLength(1);
    expect(pmIssues[0]).toMatchObject({
      code: 'child-cardinality',
      parentTag: 'image',
      childTag: 'alt',
      index: 1,
    });
  });

  it('flags a <longdescref> placed before <alt> as out of order', () => {
    expect(validateChildSequence('image', ['longdescref', 'alt'])[0]).toMatchObject({
      code: 'child-out-of-order',
      parentTag: 'image',
      childTag: 'alt',
    });

    const { pmDoc } = xmlToPmDoc(LONGDESCREF_BEFORE_ALT_XML, { position: false });
    const pmIssues = validatePmStructure(pmDoc);
    expect(pmIssues).toHaveLength(1);
    expect(pmIssues[0]).toMatchObject({
      code: 'child-out-of-order',
      parentTag: 'image',
      childTag: 'alt',
      index: 1,
    });
  });

  it('still round-trips both diagnostic documents byte-exactly', () => {
    const dupBack = pmDocToXml(xmlToPmDoc(DUPLICATE_ALT_XML, { position: false }).pmDoc);
    expect(dupBack).toBe(DUPLICATE_ALT_XML);
    const ldBack = pmDocToXml(xmlToPmDoc(LONGDESCREF_BEFORE_ALT_XML, { position: false }).pmDoc);
    expect(ldBack).toBe(LONGDESCREF_BEFORE_ALT_XML);
  });
});

describe('alt text editing determinism', () => {
  it('changes only the <alt> line and round-trips deterministically', () => {
    const { pmDoc } = xmlToPmDoc(FIG_WITH_ALT_XML, { position: false });
    const edited = replaceAltText(pmDoc, '编辑后的替代文本');
    const editedXml = pmDocToXml(edited);
    const expectedXml = FIG_WITH_ALT_XML.replace(
      '<alt>电驱系统总成构成示意图</alt>',
      '<alt>编辑后的替代文本</alt>',
    );
    expect(editedXml).toBe(expectedXml);

    // Only the alt line differs from the original.
    const before = FIG_WITH_ALT_XML.split('\n');
    const after = editedXml.split('\n');
    expect(after).toHaveLength(before.length);
    const changed = before.filter((line, i) => line !== after[i]);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('<alt>');

    expect(pmDocToXml(xmlToPmDoc(editedXml, { position: false }).pmDoc)).toBe(editedXml);
  });
});
