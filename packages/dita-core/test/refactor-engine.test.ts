import { describe, expect, it } from 'vitest';
import {
  checkXmlWellFormed,
  DitaSemanticIndex,
  planElementIdRenameRefactor,
  planFileRenameRefactor,
  planKeyRenameRefactor,
  serializeXml,
  setAttrInPlace,
  type RefactorFileChange,
} from '../src/index.js';

function buildWorkspace(): Record<string, string> {
  return {
    'root.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="root_map">
  <title>Root</title>
  <topicref href="topics/intro.dita"/>
  <topicref href="topics/prod.dita"/>
  <topicref href="topics/intro.dita" keys="alpha prod beta"/>
  <keydef keys="prod" href="topics/prod.dita"/>
  <keydef keys="prod_topic" href="topics/prod.dita#prod"/>
</map>`,
    'topics/intro.dita': `<?xml version="1.0" encoding="UTF-8"?>
<concept id="intro"><title>Intro</title>
<conbody>
  <p conref="prod.dita#prod/snippet"/>
  <p><xref href="prod.dita#prod/snippet">Snippet</xref></p>
  <p><xref href="prod.dita"/></p>
  <p><keyword keyref="prod"/></p>
  <p><keyword conkeyref="prod/snippet"/></p>
  <p><xref href="https://example.com/a.dita">External</xref></p>
</conbody></concept>`,
    'topics/prod.dita': `<?xml version="1.0" encoding="UTF-8"?>
<concept id="prod"><title>Prod</title>
<conbody>
  <p id="snippet">Snippet</p>
  <p conref="#./snippet"/>
  <p><image href="../images/logo.png"/></p>
</conbody></concept>`,
    'images/logo.png': '',
  };
}

function freshIndex(): DitaSemanticIndex {
  const index = new DitaSemanticIndex();
  index.loadFiles(buildWorkspace());
  return index;
}

function changeFor(plan: { changes: RefactorFileChange[] }, filePath: string) {
  const change = plan.changes.find((entry) => entry.filePath === filePath);
  expect(change, `expected a change for ${filePath}`).toBeDefined();
  return change!;
}

describe('setAttrInPlace', () => {
  it('updates a value without reordering attributes', () => {
    const check = checkXmlWellFormed('<p a="1" b="2" c="3"/>');
    expect(check.ok).toBe(true);
    if (!check.ok) return;

    const root = check.parsed.document.documentElement!;
    setAttrInPlace(root, 'b', '9');
    expect(serializeXml(check.parsed).trim()).toBe('<p a="1" b="9" c="3"/>');

    setAttrInPlace(root, 'd', '4');
    expect(serializeXml(check.parsed).trim()).toBe('<p a="1" b="9" c="3" d="4"/>');
  });
});

describe('planFileRenameRefactor', () => {
  it('rewrites external references, rebases the moved file and preserves fragments', () => {
    const index = freshIndex();
    const plan = planFileRenameRefactor(index, {
      kind: 'rename-file',
      fromPath: 'topics/prod.dita',
      toPath: 'warehouse/deep/prod.dita',
      rootMapPath: 'root.ditamap',
    });

    expect(plan.blockingErrors).toEqual([]);
    expect(plan.canApply).toBe(true);
    expect(plan.kind).toBe('rename-file');

    const intro = changeFor(plan, 'topics/intro.dita');
    expect(intro.afterXml).toContain('conref="../warehouse/deep/prod.dita#prod/snippet"');
    expect(intro.afterXml).toContain('href="../warehouse/deep/prod.dita#prod/snippet"');
    expect(intro.afterXml).toContain('href="../warehouse/deep/prod.dita"');
    expect(intro.afterXml).toContain('href="https://example.com/a.dita"');
    expect(intro.afterXml).toContain('keyref="prod"');
    expect(intro.afterXml).toContain('conkeyref="prod/snippet"');

    const map = changeFor(plan, 'root.ditamap');
    expect(map.afterXml).toContain('<topicref href="warehouse/deep/prod.dita"/>');
    expect(map.afterXml).toContain('<keydef keys="prod" href="warehouse/deep/prod.dita"/>');
    expect(map.afterXml).not.toContain('topics/prod.dita');

    const primary = changeFor(plan, 'topics/prod.dita');
    expect(primary.newFilePath).toBe('warehouse/deep/prod.dita');
    expect(primary.role).toBe('primary');
    expect(primary.afterXml).toContain('<image href="../../images/logo.png"/>');
    expect(primary.afterXml).toContain('conref="#./snippet"');

    expect(plan.preservedIndirectCount).toBe(2);
    expect(plan.changes.every((change) => change.wellFormed)).toBe(true);
    expect(plan.changes.every((change) => change.edits.every((edit) => edit.oldValue !== edit.newValue))).toBe(true);
  });

  it('blocks renames onto an existing file or outside the workspace root', () => {
    const index = freshIndex();

    const collision = planFileRenameRefactor(index, { kind: 'rename-file', fromPath: 'topics/prod.dita', toPath: 'topics/intro.dita' });
    expect(collision.canApply).toBe(false);
    expect(collision.blockingErrors.join(' ')).toMatch(/already exists/i);

    const escape = planFileRenameRefactor(index, { kind: 'rename-file', fromPath: 'topics/prod.dita', toPath: '../outside.dita' });
    expect(escape.canApply).toBe(false);
    expect(escape.blockingErrors.length).toBeGreaterThan(0);
  });

  it('renames binary image assets and rewrites their references', () => {
    const index = freshIndex();
    const plan = planFileRenameRefactor(index, {
      kind: 'rename-file',
      fromPath: 'images/logo.png',
      toPath: 'assets/logo.png',
      rootMapPath: 'root.ditamap',
    });

    expect(plan.canApply).toBe(true);
    const primary = changeFor(plan, 'images/logo.png');
    expect(primary.isBinary).toBe(true);
    expect(primary.newFilePath).toBe('assets/logo.png');
    expect(primary.edits).toEqual([]);

    const prod = changeFor(plan, 'topics/prod.dita');
    expect(prod.afterXml).toContain('<image href="../assets/logo.png"/>');
  });

  it('renames an image asset that lives only in assetPaths', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'root.ditamap': `<map id="m"><topicref href="topics/t.dita"/></map>`,
      'topics/t.dita': `<concept id="t"><conbody><p><image href="../images/icon.png"/></p></conbody></concept>`,
    });

    const plan = planFileRenameRefactor(
      index,
      {
        kind: 'rename-file',
        fromPath: 'images/icon.png',
        toPath: 'media/icon.png',
        rootMapPath: 'root.ditamap',
      },
      { assetPaths: new Set(['images/icon.png']) },
    );

    expect(plan.blockingErrors).toEqual([]);
    expect(plan.canApply).toBe(true);
    const primary = changeFor(plan, 'images/icon.png');
    expect(primary.isBinary).toBe(true);
    expect(primary.newFilePath).toBe('media/icon.png');
    expect(changeFor(plan, 'topics/t.dita').afterXml).toContain('<image href="../media/icon.png"/>');
  });

  it('rewrites explicit self references on a same-directory rename', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'concepts/old.dita': `<concept id="t1"><conbody><p id="p1">x</p><p><xref href="old.dita#t1/p1"/></p><p><xref href="#t1/p1"/></p><p><xref href="other.dita"/></p></conbody></concept>`,
      'concepts/other.dita': `<concept id="other"><title>Other</title></concept>`,
    });

    const plan = planFileRenameRefactor(index, {
      kind: 'rename-file',
      fromPath: 'concepts/old.dita',
      toPath: 'concepts/new.dita',
    });

    expect(plan.canApply).toBe(true);
    const primary = changeFor(plan, 'concepts/old.dita');
    expect(primary.afterXml).toContain('href="new.dita#t1/p1"');
    expect(primary.afterXml).toContain('href="#t1/p1"');
    expect(primary.afterXml).toContain('href="other.dita"');
    expect(primary.afterXml).not.toContain('href="old.dita#t1/p1"');
  });
});

describe('planKeyRenameRefactor', () => {
  it('rewrites the key definition and every exact key token', () => {
    const index = freshIndex();
    const plan = planKeyRenameRefactor(index, { kind: 'rename-key', oldKey: 'prod', newKey: 'product', rootMapPath: 'root.ditamap' });

    expect(plan.blockingErrors).toEqual([]);
    expect(plan.canApply).toBe(true);

    const map = changeFor(plan, 'root.ditamap');
    expect(map.afterXml).toContain('<keydef keys="product" href="topics/prod.dita"/>');
    expect(map.afterXml).toContain('keys="alpha product beta"');
    expect(map.afterXml).toContain('keys="prod_topic"');
    expect(map.afterXml).not.toContain('keys="prod"');

    const intro = changeFor(plan, 'topics/intro.dita');
    expect(intro.afterXml).toContain('<keyword keyref="product"/>');
    expect(intro.afterXml).toContain('<keyword conkeyref="product/snippet"/>');
    expect(plan.changes.every((change) => change.wellFormed)).toBe(true);
  });

  it('rewrites key-scoped conref/conrefend pairs together', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'm.ditamap': `<map id="m"><keydef keys="k" href="t.dita"/></map>`,
      't.dita': `<concept id="t"><conbody><p conkeyref="k/x" conrefend="k/y"/>\n</conbody></concept>`,
    });

    const plan = planKeyRenameRefactor(index, {
      kind: 'rename-key',
      oldKey: 'k',
      newKey: 'kk',
      rootMapPath: 'm.ditamap',
    });

    expect(plan.canApply).toBe(true);
    const topic = plan.changes.find((change) => change.filePath === 't.dita')!;
    expect(topic.afterXml).toContain('conkeyref="kk/x"');
    expect(topic.afterXml).toContain('conrefend="kk/y"');
  });

  it('never treats a path-valued conrefend as a key reference', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'm.ditamap': `<map id="m"><keydef keys="concepts" href="w.dita"/></map>`,
      't.dita': `<concept id="t"><conbody><p conrefend="concepts/w.dita#w/p2"/></conbody></concept>`,
    });

    const plan = planKeyRenameRefactor(index, {
      kind: 'rename-key',
      oldKey: 'concepts',
      newKey: 'topics',
      rootMapPath: 'm.ditamap',
    });

    expect(plan.canApply).toBe(true);
    expect(plan.changes.some((change) => change.filePath === 't.dita')).toBe(false);
    expect(changeFor(plan, 'm.ditamap').afterXml).toContain('keys="topics"');
  });

  it('respects keyscope for definitions and qualified references', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'm.ditamap': `<map id="m" keyscope="A"><keydef keys="k" href="topics/t.dita"/><topicref href="topics/t.dita" keys="k"/></map>`,
      'topics/t.dita': `<concept id="t"><conbody><p><keyword keyref="A.k"/></p><p><keyword keyref="k"/></p></conbody></concept>`,
    });

    const plan = planKeyRenameRefactor(index, {
      kind: 'rename-key',
      oldKey: 'k',
      newKey: 'kk',
      keyscope: 'A',
      rootMapPath: 'm.ditamap',
    });

    expect(plan.canApply).toBe(true);
    const map = changeFor(plan, 'm.ditamap');
    expect(map.afterXml).toContain('<keydef keys="kk"');
    expect(map.afterXml).toContain('keys="kk"');

    const topic = changeFor(plan, 'topics/t.dita');
    expect(topic.afterXml).toContain('keyref="A.kk"');
    expect(topic.afterXml).toContain('keyref="k"');
    expect(plan.warnings.join(' ')).toMatch(/unscoped/);
  });

  it('rejects invalid names, self renames and collisions', () => {
    const index = freshIndex();

    const invalid = planKeyRenameRefactor(index, { kind: 'rename-key', oldKey: 'prod', newKey: 'bad key' });
    expect(invalid.canApply).toBe(false);
    expect(invalid.blockingErrors.join(' ')).toMatch(/Invalid key name/);

    const same = planKeyRenameRefactor(index, { kind: 'rename-key', oldKey: 'prod', newKey: 'prod' });
    expect(same.canApply).toBe(false);

    const collision = planKeyRenameRefactor(index, { kind: 'rename-key', oldKey: 'prod', newKey: 'prod_topic' });
    expect(collision.canApply).toBe(false);
    expect(collision.blockingErrors.join(' ')).toMatch(/already defined/);

    const unknown = planKeyRenameRefactor(index, { kind: 'rename-key', oldKey: 'nope', newKey: 'other' });
    expect(unknown.canApply).toBe(false);
    expect(unknown.blockingErrors.join(' ')).toMatch(/not defined/);
  });
});

describe('planElementIdRenameRefactor', () => {
  it('renames an element id across files, keys and same-topic shorthand', () => {
    const index = freshIndex();
    const plan = planElementIdRenameRefactor(index, {
      kind: 'rename-id',
      filePath: 'topics/prod.dita',
      oldId: 'snippet',
      newId: 'body',
      targetKind: 'element',
      topicId: 'prod',
      rootMapPath: 'root.ditamap',
    });

    expect(plan.blockingErrors).toEqual([]);
    expect(plan.canApply).toBe(true);

    const primary = changeFor(plan, 'topics/prod.dita');
    expect(primary.afterXml).toContain('<p id="body">');
    expect(primary.afterXml).toContain('conref="#./body"');
    expect(primary.afterXml).not.toContain('id="snippet"');

    const intro = changeFor(plan, 'topics/intro.dita');
    expect(intro.afterXml).toContain('conref="prod.dita#prod/body"');
    expect(intro.afterXml).toContain('href="prod.dita#prod/body"');
    expect(intro.afterXml).toContain('conkeyref="prod/body"');
    expect(plan.changes.every((change) => change.wellFormed)).toBe(true);
  });

  it('renames a topic id and keeps cross-file fragments and keydef fragments in sync', () => {
    const index = freshIndex();
    const plan = planElementIdRenameRefactor(index, {
      kind: 'rename-id',
      filePath: 'topics/prod.dita',
      oldId: 'prod',
      newId: 'product',
      targetKind: 'topic',
      rootMapPath: 'root.ditamap',
    });

    expect(plan.blockingErrors).toEqual([]);
    expect(plan.canApply).toBe(true);

    const primary = changeFor(plan, 'topics/prod.dita');
    expect(primary.afterXml).toContain('<concept id="product">');

    const intro = changeFor(plan, 'topics/intro.dita');
    expect(intro.afterXml).toContain('conref="prod.dita#product/snippet"');
    expect(intro.afterXml).toContain('href="prod.dita#product/snippet"');
    // Topic-id renames never touch element-addressed keys or same-topic shorthand.
    expect(intro.afterXml).toContain('conkeyref="prod/snippet"');
    expect(intro.afterXml).toContain('keyref="prod"');
    expect(primary.afterXml).toContain('conref="#./snippet"');

    const map = changeFor(plan, 'root.ditamap');
    expect(map.afterXml).toContain('<keydef keys="prod_topic" href="topics/prod.dita#product"/>');
  });

  it('never rewrites same-file links that address another file', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'root.ditamap': `<map id="m"><keydef keys="k" href="topics/prod.dita"/></map>`,
      'topics/prod.dita': `<concept id="prod"><conbody><p id="snippet">S</p><p><xref href="other.dita#other/snippet"/></p><p><keyword conkeyref="k/snippet"/></p></conbody></concept>`,
      'topics/other.dita': `<concept id="other"><conbody><p id="snippet">O</p></conbody></concept>`,
    });

    const plan = planElementIdRenameRefactor(index, {
      kind: 'rename-id',
      filePath: 'topics/prod.dita',
      oldId: 'snippet',
      newId: 'body',
      targetKind: 'element',
      topicId: 'prod',
      rootMapPath: 'root.ditamap',
    });

    expect(plan.canApply).toBe(true);
    const primary = changeFor(plan, 'topics/prod.dita');
    expect(primary.afterXml).toContain('href="other.dita#other/snippet"');
    expect(primary.afterXml).toContain('<p id="body">');
    expect(primary.afterXml).toContain('conkeyref="k/body"');
  });

  it('rewrites a key-based conrefend pair together for element ids', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'root.ditamap': `<map id="m"><keydef keys="k" href="topics/t.dita"/></map>`,
      'topics/t.dita': `<concept id="t"><conbody><p id="p1">S</p><p conkeyref="k/p1" conrefend="k/p1"/></conbody></concept>`,
    });

    const plan = planElementIdRenameRefactor(index, {
      kind: 'rename-id',
      filePath: 'topics/t.dita',
      oldId: 'p1',
      newId: 'p2',
      targetKind: 'element',
      topicId: 't',
      rootMapPath: 'root.ditamap',
    });

    expect(plan.canApply).toBe(true);
    const primary = changeFor(plan, 'topics/t.dita');
    expect(primary.afterXml).toContain('conkeyref="k/p2"');
    expect(primary.afterXml).toContain('conrefend="k/p2"');
  });

  it('blocks invalid NCNames, duplicates and missing ids', () => {
    const index = freshIndex();

    const invalid = planElementIdRenameRefactor(index, {
      kind: 'rename-id',
      filePath: 'topics/prod.dita',
      oldId: 'snippet',
      newId: '1bad',
      targetKind: 'element',
      topicId: 'prod',
    });
    expect(invalid.canApply).toBe(false);
    expect(invalid.blockingErrors.join(' ')).toMatch(/Invalid XML id/);

    const duplicate = planElementIdRenameRefactor(index, {
      kind: 'rename-id',
      filePath: 'topics/prod.dita',
      oldId: 'snippet',
      newId: 'prod',
      targetKind: 'element',
      topicId: 'prod',
    });
    expect(duplicate.canApply).toBe(false);
    expect(duplicate.blockingErrors.join(' ')).toMatch(/already used/);

    const missing = planElementIdRenameRefactor(index, {
      kind: 'rename-id',
      filePath: 'topics/prod.dita',
      oldId: 'nosuch',
      newId: 'other',
      targetKind: 'element',
      topicId: 'prod',
    });
    expect(missing.canApply).toBe(false);
    expect(missing.blockingErrors.join(' ')).toMatch(/No element with id/);
  });
});

describe('lossless golden round-trip', () => {
  const BEFORE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<?xml-model href="urn:oasis:names:tc:dita:rng:concept.rng"?>
<concept id="golden" xml:lang="en-US" class="- topic/topic concept/concept ">
  <!-- keep this comment -->
  <title>Golden</title>
  <conbody>
    <p id="p1" audience="expert" platform="linux">A <![CDATA[raw <text>]]> tail</p>
  </conbody>
</concept>`;

  it('keeps prolog, comments, PI, CDATA and attribute order with a one-value diff', () => {
    const index = new DitaSemanticIndex();
    index.loadFiles({
      'golden.ditamap': `<map id="m"><topicref href="lossless.dita"/></map>`,
      'lossless.dita': BEFORE,
    });

    const plan = planElementIdRenameRefactor(index, {
      kind: 'rename-id',
      filePath: 'lossless.dita',
      oldId: 'p1',
      newId: 'p2',
      targetKind: 'element',
      topicId: 'golden',
      rootMapPath: 'golden.ditamap',
    });

    expect(plan.canApply).toBe(true);
    const primary = plan.changes.find((change) => change.filePath === 'lossless.dita')!;
    expect(primary.afterXml.trimEnd()).toBe(BEFORE.replace('id="p1"', 'id="p2"').trimEnd());
    expect(primary.afterXml).toContain('<?xml-model href="urn:oasis:names:tc:dita:rng:concept.rng"?>');
    expect(primary.afterXml).toContain('<!-- keep this comment -->');
    expect(primary.afterXml).toContain('<![CDATA[raw <text>]]>');
    expect(primary.afterXml).toContain('id="golden" xml:lang="en-US"');
    expect(primary.edits).toHaveLength(1);
    expect(primary.edits[0]).toMatchObject({
      attrName: 'id',
      oldValue: 'p1',
      newValue: 'p2',
      tagName: 'p',
    });
    expect(primary.edits[0]!.line).toBeGreaterThan(1);
  });
});
