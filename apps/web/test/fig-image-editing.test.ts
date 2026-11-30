import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, NodeSelection, TextSelection, type Command } from 'prosemirror-state';
import { pmDocToXml, xmlToPmDoc } from '@dita/core';
import {
  createDitaElementSkeleton,
  duplicateDitaBlockAtPos,
  handleDitaBackspace,
  handleDitaEnter,
  insertInlineImage,
  makeNode,
  moveDitaBlockToGap,
  moveDitaNodeByOutline,
  moveDitaNodeSibling,
  selectNodeAtPos,
  selectFirstEditablePos,
  textNode,
  updateImageNode,
  EMPTY_ATTRS,
} from '../src/editor/visual/commands';
import { getInlineBubbleInfo } from '../src/editor/visual/inline-selection';
import { getSelectionSnapshot } from '../src/editor/visual/selection-info';
import { extractImageAltText } from '../src/editor/visual/node-views';

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_fig_images">
  <title>Figures and images</title>
  <conbody>
    <p>Intro paragraph.</p>
    <fig id="fig_one">
      <image href="../images/assembly.png">
        <alt>Assembly diagram</alt>
      </image>
    </fig>
    <image href="../images/standalone.png" placement="break"/>
    <p>Inline <image href="icon.png" placement="inline"><alt>Icon</alt></image> follows.</p>
  </conbody>
</concept>
`;

const LEGACY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_legacy_image">
  <title>Legacy image</title>
  <conbody>
    <p>Before.</p>
    <fig id="fig_legacy">
      <image href="../images/old.png" alt="Legacy text">
        <!-- keep me -->
        <longdescref href="desc.html"/>
        <alt>Current alt</alt>
      </image>
    </fig>
    <p>After.</p>
  </conbody>
</concept>
`;

function loadState(xml = XML): EditorState {
  const { pmDoc } = xmlToPmDoc(xml);
  return EditorState.create({ doc: pmDoc });
}

function posOf(doc: PMNode, typeName: string, occurrence = 0): number {
  let seen = 0;
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === typeName) {
      if (seen === occurrence) {
        found = pos;
        return false;
      }
      seen++;
    }
    return true;
  });
  if (found < 0) throw new Error(`Node type not found: ${typeName}`);
  return found;
}

function runCmd(state: EditorState, cmd: Command): EditorState {
  let nextState = state;
  const ok = cmd(state, (tr) => {
    nextState = state.apply(tr);
  });
  expect(ok).toBe(true);
  return nextState;
}

function expectNodeSelectionOn(state: EditorState, pos: number): void {
  expect(state.selection instanceof NodeSelection).toBe(true);
  expect((state.selection as NodeSelection).from).toBe(pos);
  expect(state.doc.nodeAt(pos)?.type.name).toBe('dita_image_block');
}

describe('selectNodeAtPos on a fig image', () => {
  it('produces a NodeSelection and reports <image> as the active item', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block');
    const next = runCmd(state, selectNodeAtPos(imagePos));
    expectNodeSelectionOn(next, imagePos);

    const snapshot = getSelectionSnapshot(next);
    expect(snapshot.activeItem?.tagName).toBe('image');
    expect(snapshot.activeItem?.nodeTypeName).toBe('dita_image_block');
  });
});

describe('image skeletons', () => {
  it('keeps a keyref-only image skeleton href-free and migrates a legacy @alt into a <alt> child', () => {
    const skeleton = createDitaElementSkeleton('image', [
      { name: 'keyref', value: 'prod_img', namespaceURI: null },
      { name: 'alt', value: 'Legacy alt', namespaceURI: null },
    ]);
    expect(skeleton).not.toBeNull();
    const raw = skeleton!.attrs.rawAttrs as Array<{ name: string; value: string }>;
    expect(raw.some((a) => a.name === 'href')).toBe(false);
    expect(raw.some((a) => a.name === 'keyref')).toBe(true);
    expect(raw.some((a) => a.name === 'alt')).toBe(false);
    const altChild = skeleton!.firstChild;
    expect(altChild?.type.name).toBe('dita_alt');
    expect(altChild?.textContent).toBe('Legacy alt');
  });

  it('gives a plain image skeleton the default href, placement=break and an empty <alt> child', () => {
    const skeleton = createDitaElementSkeleton('image')!;
    const raw = skeleton.attrs.rawAttrs as Array<{ name: string; value: string }>;
    expect(raw.find((a) => a.name === 'href')?.value).toBe('../images/diagram.svg');
    expect(raw.find((a) => a.name === 'placement')?.value).toBe('break');
    expect(raw.some((a) => a.name === 'alt')).toBe(false);
    expect(skeleton.firstChild?.type.name).toBe('dita_alt');
  });

  it('builds the fig skeleton with a block image that carries a <alt> child and no @alt', () => {
    const fig = createDitaElementSkeleton('fig')!;
    expect(fig.type.name).toBe('dita_fig');
    const image = fig.lastChild;
    expect(image?.type.name).toBe('dita_image_block');
    const raw = image!.attrs.rawAttrs as Array<{ name: string; value: string }>;
    expect(raw.some((a) => a.name === 'alt')).toBe(false);
    expect(image!.firstChild?.type.name).toBe('dita_alt');
  });

  it('selectFirstEditablePos node-selects an inserted block image instead of entering it', () => {
    const state = loadState();
    const skeleton = createDitaElementSkeleton('image')!;
    const insertPos = posOf(state.doc, 'dita_p');
    const tr = state.tr.insert(insertPos, skeleton);
    selectFirstEditablePos(tr, insertPos, skeleton);
    const next = state.apply(tr);
    expectNodeSelectionOn(next, insertPos);
  });
});

describe('insertInlineImage', () => {
  it('inserts an inline image with an <alt> child, no @alt, and the caret after the image', () => {
    const state = loadState();
    const pTextPos = posOf(state.doc, 'dita_p') + 1;
    const withCursor = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pTextPos)));
    const next = runCmd(withCursor, insertInlineImage());
    const xml = pmDocToXml(next.doc);
    expect(xml).toContain('<alt>Inline image</alt>');
    expect(xml).not.toContain('alt="');
    expect(xml).toContain('<image href="../images/icon.svg" placement="inline">');
    const imagePos = posOf(next.doc, 'dita_image_inline');
    expect(next.selection.from).toBe(imagePos + next.doc.nodeAt(imagePos)!.nodeSize);
  });
});

describe('updateImageNode', () => {
  it('updates href + alt, removes legacy @alt, keeps placement/comments/longdescref, and node-selects the image', () => {
    const state = loadState(LEGACY_XML);
    const imagePos = posOf(state.doc, 'dita_image_block');
    const next = runCmd(state, updateImageNode(imagePos, {
      href: '../images/new.png',
      alt: 'New alt text',
    }));

    const image = next.doc.nodeAt(imagePos)!;
    expect(image.type.name).toBe('dita_image_block');
    const expectedImage = `      <image href="../images/new.png">
        <!-- keep me -->
        <longdescref href="desc.html"/>
        <alt>New alt text</alt>
      </image>`;
    const xml = pmDocToXml(next.doc);
    expect(xml).toContain(expectedImage);
    expect(xml).not.toContain('alt="Legacy text"');
    expect(xml).not.toContain('../images/old.png');
    // placement was never present, so it must not appear after the edit either
    expect(image.attrs.rawAttrs as Array<{ name: string }>).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'href' })]),
    );
    expect((image.attrs.rawAttrs as Array<{ name: string }>).some((a) => a.name === 'alt')).toBe(false);
    expect(pmDocToXml(xmlToPmDoc(xml).pmDoc)).toBe(xml);
    expectNodeSelectionOn(next, imagePos);
  });

  it('a keyref-only update never injects an href', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_keyref_img">
  <title>Keyref image</title>
  <conbody>
    <p>Before.</p>
    <fig id="fig_keyref">
      <image keyref="prod_img"><alt>Keyed</alt></image>
    </fig>
    <p>After.</p>
  </conbody>
</concept>
`;
    const state = loadState(xml);
    const imagePos = posOf(state.doc, 'dita_image_block');
    const next = runCmd(state, updateImageNode(imagePos, { keyref: 'new_key' }));
    const outXml = pmDocToXml(next.doc);
    expect(outXml).toContain('<image keyref="new_key">');
    expect(outXml).not.toContain('href=');
    expectNodeSelectionOn(next, imagePos);
  });

  it('rejects non-image targets', () => {
    const state = loadState();
    const pPos = posOf(state.doc, 'dita_p');
    expect(updateImageNode(pPos, { href: 'x.png' })(state, () => {})).toBe(false);
  });

  it('migrates a legacy @alt into <alt> even when only href changes', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_legacy_only">
  <title>Legacy only</title>
  <conbody>
    <fig id="fig_legacy_only">
      <image href="../images/old.png" alt="Legacy only"/>
    </fig>
  </conbody>
</concept>
`;
    const state = loadState(xml);
    const imagePos = posOf(state.doc, 'dita_image_block');
    const next = runCmd(state, updateImageNode(imagePos, { href: '../images/new.png' }));
    const image = next.doc.nodeAt(imagePos)!;
    expect(image.firstChild?.type.name).toBe('dita_alt');
    expect(image.firstChild?.textContent).toBe('Legacy only');
    expect((image.attrs.rawAttrs as Array<{ name: string }>).some((a) => a.name === 'alt')).toBe(false);
    const outXml = pmDocToXml(next.doc);
    expect(outXml).toContain('<image href="../images/new.png">');
    expect(outXml).toContain('<alt>Legacy only</alt>');
    expect(outXml).not.toContain('alt="Legacy only"');
    expectNodeSelectionOn(next, imagePos);
  });
});

describe('image block move / duplicate keeps NodeSelection', () => {
  it('duplicateDitaBlockAtPos node-selects the duplicate', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block');
    const next = runCmd(state, duplicateDitaBlockAtPos(imagePos));
    const nodeSize = state.doc.nodeAt(imagePos)!.nodeSize;
    expectNodeSelectionOn(next, imagePos + nodeSize);
    let count = 0;
    next.doc.descendants((n) => {
      if (n.type.name === 'dita_image_block') count++;
      return true;
    });
    expect(count).toBe(3); // fig image + standalone image + the duplicate
  });

  it('moveDitaNodeSibling keeps a NodeSelection on the moved block image', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block', 1); // standalone placement=break image
    const next = runCmd(state, moveDitaNodeSibling(imagePos, 'up'));
    // Image moved above the first paragraph; still a NodeSelection on the image itself.
    const snap = getSelectionSnapshot(next);
    expect(next.selection instanceof NodeSelection).toBe(true);
    expect(snap.activeItem?.tagName).toBe('image');
    const xml = pmDocToXml(next.doc);
    // The standalone image swaps above the <fig> (its previous sibling), staying NodeSelected.
    expect(xml.indexOf('<image href="../images/standalone.png"')).toBeLessThan(xml.indexOf('<fig id="fig_one"'));
  });

  it('moveDitaBlockToGap keeps a NodeSelection on the moved block image', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block', 1);
    const lastP = posOf(state.doc, 'dita_p', 1);
    const gapPos = lastP + state.doc.nodeAt(lastP)!.nodeSize;
    const next = runCmd(state, moveDitaBlockToGap(imagePos, gapPos));
    expect(next.selection instanceof NodeSelection).toBe(true);
    expect(getSelectionSnapshot(next).activeItem?.tagName).toBe('image');
  });

  it('moveDitaNodeByOutline keeps a NodeSelection on the moved block image', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block', 1);
    const firstP = posOf(state.doc, 'dita_p');
    const next = runCmd(state, moveDitaNodeByOutline(imagePos, firstP, 'before'));
    expect(next.selection instanceof NodeSelection).toBe(true);
    expect(getSelectionSnapshot(next).activeItem?.tagName).toBe('image');
  });
});

describe('handleDitaEnter around images', () => {
  it('inserts a <p> after a block image selected via NodeSelection', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block');
    const selected = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, imagePos)));
    const next = runCmd(selected, handleDitaEnter);
    expect(next.selection instanceof TextSelection).toBe(true);
    let count = 0;
    next.doc.descendants((n) => {
      if (n.type.name === 'dita_p') count++;
      return true;
    });
    expect(count).toBe(3); // original 2 + the new <p> inside <fig>
  });

  it('selects the block image when the caret sits inside its <alt>', () => {
    const state = loadState();
    const altPos = posOf(state.doc, 'dita_alt');
    const withCursor = state.apply(state.tr.setSelection(TextSelection.create(state.doc, altPos + 2)));
    const next = runCmd(withCursor, handleDitaEnter);
    expectNodeSelectionOn(next, altPos - 1);
    expect(pmDocToXml(next.doc)).toBe(XML);
  });

  it('selects the block image when the caret sits directly inside it', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block');
    const withCursor = state.apply(state.tr.setSelection(TextSelection.create(state.doc, imagePos + 1)));
    const next = runCmd(withCursor, handleDitaEnter);
    expectNodeSelectionOn(next, imagePos);
    expect(pmDocToXml(next.doc)).toBe(XML);
  });

  it('moves the caret after an inline image when the caret sits inside its <alt>', () => {
    const state = loadState();
    const inlineImagePos = posOf(state.doc, 'dita_image_inline');
    const inlineImage = state.doc.nodeAt(inlineImagePos)!;
    const withCursor = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, inlineImagePos + 2)),
    );
    const next = runCmd(withCursor, handleDitaEnter);
    expect(next.selection instanceof TextSelection).toBe(true);
    expect(next.selection.from).toBe(inlineImagePos + inlineImage.nodeSize);
    expect(pmDocToXml(next.doc)).toBe(XML);
  });
});

describe('handleDitaBackspace around images', () => {
  it('deleting an empty <alt> selects the image instead of staying inside bare <image>', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_empty_alt">
  <title>Empty alt</title>
  <conbody>
    <p>Before.</p>
    <fig id="fig_empty_alt">
      <image href="../images/a.png">
        <alt/>
      </image>
    </fig>
    <p>After.</p>
  </conbody>
</concept>
`;
    const state = loadState(xml);
    const altPos = posOf(state.doc, 'dita_alt');
    const imagePos = altPos - 1;
    const withCursor = state.apply(state.tr.setSelection(TextSelection.create(state.doc, altPos + 1)));
    const next = runCmd(withCursor, handleDitaBackspace);
    expectNodeSelectionOn(next, imagePos);
    const outXml = pmDocToXml(next.doc);
    expect(outXml).toContain('<image href="../images/a.png"/>');
    expect(outXml).not.toContain('<alt');
  });

  it('Backspace at offset 0 inside a block image selects it without merging it into the previous paragraph', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block', 1); // standalone image with no children
    const withCursor = state.apply(state.tr.setSelection(TextSelection.create(state.doc, imagePos + 1)));
    const next = runCmd(withCursor, handleDitaBackspace);
    expectNodeSelectionOn(next, imagePos);
    expect(pmDocToXml(next.doc)).toBe(XML);
    expect(getSelectionSnapshot(next).activeItem?.tagName).toBe('image');
  });

  it('Backspace after the <alt> inside a block image is not hijacked into a NodeSelection', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block');
    const image = state.doc.nodeAt(imagePos)!;
    const caret = imagePos + 1 + image.content.size;
    const withCursor = state.apply(state.tr.setSelection(TextSelection.create(state.doc, caret)));
    let dispatched = false;
    const handled = handleDitaBackspace(withCursor, () => {
      dispatched = true;
    });
    expect(handled).toBe(false);
    expect(dispatched).toBe(false);
  });
});

describe('extractImageAltText', () => {
  it('a modeled <alt> child wins over the deprecated @alt attribute', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="c">
  <title>T</title>
  <conbody>
    <fig><image href="a.png" alt="attribute alt"><alt>child alt</alt></image></fig>
  </conbody>
</concept>
`;
    const { pmDoc } = xmlToPmDoc(xml);
    const imagePos = posOf(pmDoc, 'dita_image_block');
    expect(extractImageAltText(pmDoc.nodeAt(imagePos)!)).toEqual({
      altText: 'child alt',
      hasAltChild: true,
    });
  });

  it('a legacy unknown_inline[alt] passthrough child is recognized', () => {
    const legacyAlt = makeNode('unknown_inline', EMPTY_ATTRS, [textNode('Legacy alt')], {
      tagName: 'alt',
    });
    const image = makeNode('dita_image_block', [
      { name: 'href', value: 'a.png', namespaceURI: null },
      { name: 'alt', value: 'attribute alt', namespaceURI: null },
    ], [legacyAlt]);
    expect(extractImageAltText(image)).toEqual({ altText: 'Legacy alt', hasAltChild: true });
  });

  it('falls back to the @alt attribute when no <alt> child exists', () => {
    const image = makeNode('dita_image_block', [
      { name: 'href', value: 'a.png', namespaceURI: null },
      { name: 'alt', value: 'attribute alt', namespaceURI: null },
    ]);
    expect(extractImageAltText(image)).toEqual({ altText: 'attribute alt', hasAltChild: false });
    expect(extractImageAltText(makeNode('dita_image_block'))).toEqual({
      altText: '',
      hasAltChild: false,
    });
  });
});

describe('inline bubble and insert groups exclude <alt>', () => {
  it('buildBubbleItems never offers alt', () => {
    const state = loadState();
    const pTextPos = posOf(state.doc, 'dita_p') + 1;
    const withRange = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, pTextPos, pTextPos + 6)),
    );
    const info = getInlineBubbleInfo(withRange);
    expect(info.visible).toBe(true);
    expect(info.items.some((spec) => spec.tag === 'alt')).toBe(false);
  });

  it('buildInsertContextGroups never offers alt, even inside an <image> context', () => {
    const state = loadState();
    const imagePos = posOf(state.doc, 'dita_image_block');
    const selected = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, imagePos)));
    const snapshot = getSelectionSnapshot(selected);
    for (const group of snapshot.insertGroups) {
      if (group.insertKind === 'inline') {
        expect(group.items.some((item) => item.tag === 'alt')).toBe(false);
      }
    }
    // The <image> container allows <alt> per DITA_CONTENT_MODEL, so exclusion is meaningful here.
    expect(snapshot.breadcrumbs.at(-1)?.tagName).toBe('image');
  });
});
