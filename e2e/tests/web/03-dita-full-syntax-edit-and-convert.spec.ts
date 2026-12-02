/**
 * Stage 2 · Spec 03 — full DITA 1.3 syntax: edit, modify and convert.
 *
 * Covers the syntax matrix from `docs/plans/e2e-testing-plan.md` §3 against the
 * `e2e/fixtures/sample-files/dita-full-syntax/` fixture: the four topic types, headers/metadata,
 * the attributes panel, concept/task/reference structure, both table flavours, every modeled inline
 * element, keys/conref/DITAVAL, lossless XML metadata, and — at the end — the real DITA-OT 4.2.1
 * pipeline (strict validation, HTML5 with themes + DITAVAL, PDF with a Phase 15 theme).
 */
import { expect, test } from '../../fixtures/multi-user-fixture';
import { E2E_USERS, type E2eServer } from '../../fixtures/server-fixture';
import { readGitStatus, readManualText, uniqueName } from '../../fixtures/manuals';
import {
  FULL_SYNTAX_CONCEPT,
  FULL_SYNTAX_DITAVAL,
  FULL_SYNTAX_EDGE_CASES,
  FULL_SYNTAX_INFORMAL_TASK,
  FULL_SYNTAX_IMAGE,
  FULL_SYNTAX_MAP,
  FULL_SYNTAX_REFERENCE,
  FULL_SYNTAX_TASK,
  FULL_SYNTAX_TOPIC,
  FULL_SYNTAX_UNORDERED_TASK,
  FULL_SYNTAX_WAREHOUSE,
  createFullSyntaxManual,
} from '../../fixtures/dita-full-syntax';
import {
  downloadArtifact,
  fetchPreviewFile,
  jobMessages,
  publishAndWait,
  readPublishLog,
} from '../../fixtures/publish';
import { describeDiagnostics, readValidationRuntime, validateStrict } from '../../fixtures/validate';
import { EditorPage } from '../../pages/editor.page';
import { MapTreePage } from '../../pages/map-tree.page';
import type { ManualView } from '../../fixtures/manuals';
import type { Page } from '@playwright/test';

/** Every `data-dita-tag` rendered in the visual document, in document order. */
async function visualTags(editor: EditorPage): Promise<string[]> {
  return editor.visualEditor
    .locator('[data-dita-tag]')
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-dita-tag') ?? ''),
    );
}

/** Opens a fixture topic already checked out, so editing commands and the outline drag grips exist. */
async function openCheckedOutTopic(
  page: Page,
  server: E2eServer,
  topic: string,
  manualName = uniqueName('DITA syntax'),
): Promise<{ manual: ManualView; editor: EditorPage }> {
  const manual = await createFullSyntaxManual(server, manualName);
  const editor = new EditorPage(page);
  await editor.open(manual.id, { branch: manual.currentBranch, topic });
  await editor.checkout();
  return { manual, editor };
}

test.describe('DITA 1.3 full syntax — rendering', () => {
  test('renders every modeled element of a topic', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA render'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    const tags = await visualTags(editor);
    for (const tag of [
      // structural
      'topic',
      'title',
      'titlealts',
      'navtitle',
      'searchtitle',
      'shortdesc',
      'prolog',
      'body',
      // blocks & lists
      'p',
      'note',
      'ul',
      'ol',
      'li',
      'dl',
      'dlentry',
      'dt',
      'dd',
      'section',
      'sectiondiv',
      'example',
      'fig',
      'desc',
      'codeblock',
      'pre',
      'screen',
      'lines',
      // media
      'image',
      // tables
      'simpletable',
      'sthead',
      'strow',
      'stentry',
      'table',
      'tgroup',
      'colspec',
      'thead',
      'tbody',
      'row',
      'entry',
      // inline
      'b',
      'i',
      'u',
      'codeph',
      'uicontrol',
      'filepath',
      'varname',
      'cmdname',
      'parmname',
      'userinput',
      'systemoutput',
      'wintitle',
      'menucascade',
      'term',
      'option',
      'apiname',
      'cite',
      'msgnum',
      'ph',
      'keyword',
      'xref',
      'fn',
    ]) {
      expect(tags, `expected a modeled <${tag}> node view`).toContain(tag);
    }

    // Whitespace preservation: these three elements must keep their exact newlines and indentation.
    const codeblock = await editor.visualEditor
      .locator('[data-dita-tag="codeblock"] .dita-nv-code-pre')
      .first()
      .textContent();
    expect(codeblock?.replace(/\r\n/g, '\n').trimEnd()).toBe(
      [
        'dita --input=full-syntax.ditamap \\',
        '  --format=html5 \\',
        '  --output=out/html5',
      ].join('\n'),
    );
    // `<lines>` is not a modeled node: it passes through as a whitespace-preserving unknown block.
    const lines = await editor.visualEditor
      .locator('[data-dita-tag="lines"] .dita-nv-unknown-content')
      .first()
      .textContent();
    expect(lines?.replace(/\r\n/g, '\n').trimEnd()).toBe(['alpha', '  beta', 'gamma'].join('\n'));
    const pre = await editor.visualEditor
      .locator('[data-dita-tag="pre"] .dita-nv-code-pre')
      .first()
      .textContent();
    expect(pre?.replace(/\r\n/g, '\n').trimEnd()).toBe(
      ['Line one', '  indented line two', 'line three'].join('\n'),
    );

    // Keyref-resolved text is rendered readably while the source keeps `<keyword keyref="…"/>`.
    await expect(editor.visualEditor).toContainText('DITAEditor');
  });

  test('renders concept, strict task, general task and reference structures', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA types'));
    const editor = new EditorPage(adminPage);

    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    let tags = await visualTags(editor);
    for (const tag of ['concept', 'conbody', 'conbodydiv', 'section', 'sectiondiv', 'example']) {
      expect(tags, `concept should render <${tag}>`).toContain(tag);
    }

    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TASK });
    tags = await visualTags(editor);
    for (const tag of [
      'task',
      'taskbody',
      'prereq',
      'context',
      'steps',
      'stepsection',
      'step',
      'cmd',
      'info',
      'substeps',
      'stepxmp',
      'choices',
      'choice',
      'choicetable',
      'stepresult',
      'steptroubleshooting',
      'tutorialinfo',
      'itemgroup',
      'result',
      'tasktroubleshooting',
      'postreq',
    ]) {
      expect(tags, `strict task should render <${tag}>`).toContain(tag);
    }

    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_UNORDERED_TASK });
    tags = await visualTags(editor);
    expect(tags).toContain('steps-unordered');
    expect(tags).toContain('abstract');

    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_INFORMAL_TASK });
    tags = await visualTags(editor);
    expect(tags).toContain('steps-informal');

    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_REFERENCE });
    tags = await visualTags(editor);
    for (const tag of [
      'reference',
      'refbody',
      'refsyn',
      'refbodydiv',
      'properties',
      'prophead',
      'property',
      'proptype',
      'propdesc',
    ]) {
      expect(tags, `reference should render <${tag}>`).toContain(tag);
    }
  });
});

test.describe('DITA 1.3 full syntax — editing', () => {
  test('insert menu offers only context-legal elements', async ({ adminPage, e2eServer }) => {
    const { editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_TASK);

    // Inside <cmd> only inline elements are legal.
    await editor.caretIn('cmd', 'Open the publish panel.');
    const cmdOptions = await editor.openInsertMenu();
    expect(cmdOptions).toContain('b');
    expect(cmdOptions).toContain('codeph');
    expect(cmdOptions, 'a <cmd> cannot contain <steps>').not.toContain('steps');
    expect(cmdOptions, 'a <cmd> cannot contain <section>').not.toContain('section');
    await adminPage.keyboard.press('Escape');

    // Directly in <taskbody> block elements are legal (the DITA_SEQUENCE_MODEL still hides elements
    // that cannot come after the existing siblings, so assert on the stable core of the list).
    await editor.focusFirstBodyParagraph();
    const bodyOptions = await editor.openInsertMenu();
    expect(bodyOptions).toEqual(expect.arrayContaining(['p', 'note', 'dl', 'table']));
    await adminPage.keyboard.press('Escape');
  });

  test('edits headers, metadata and attributes without losing the source', async ({
    adminPage,
    e2eServer,
  }) => {
    const { manual, editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_TOPIC);

    // Title text.
    const title = editor.visualEditor.locator('[data-dita-tag="title"]').first();
    await title.click();
    await adminPage.keyboard.press('End');
    await editor.typeText(' — edited');

    // Metadata attribute on the topic root + enumerated attribute on a note.
    await editor.selectElement('topic', { text: 'Full DITA 1.3 Syntax Sample' });
    await editor.setAttribute('xml:lang', 'de-DE');
    // `audience` is a token-list attribute: the panel appends the token instead of replacing it.
    await editor.setAttribute('audience', 'administrator');

    await editor.selectElement('note', { id: 'note_warning', text: 'A warning note for the DITAVAL flagging pass.' });
    await editor.setAttribute('type', 'caution');

    await editor.selectElement('p', { id: 'p_intro', text: 'General paragraph with' });
    await editor.setAttribute('outputclass', 'lead-paragraph');

    await editor.saveDraft();

    const xml = await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC);
    expect(xml).toContain('— edited');
    expect(xml).toContain('xml:lang="de-DE"');
    expect(xml).toMatch(/audience="[^"]*administrator[^"]*"/);
    expect(xml).toMatch(/<note[^>]*\btype="caution"[^>]*\bid="note_warning"/);
    expect(xml).toMatch(/outputclass="lead-paragraph"/);
    // Untouched neighbours stay byte-identical.
    expect(xml).toContain('<navtitle>Full syntax</navtitle>');
    expect(xml).toContain('<searchtitle>DITA 1.3 full syntax sample</searchtitle>');
  });

  test('keeps inline nesting order and empty inline elements', async ({ adminPage, e2eServer }) => {
    // Activating <b> then <i> and typing produces <b><i>…</i></b>; the reverse order nests the other way.
    // Both orders are proven in the two assertions below by reloading the topic for the second pass.
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA inline'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });
    await editor.checkout();

    await editor.focusFirstBodyParagraph();
    await adminPage.keyboard.press('End');
    await editor.typeText(' ');
    await editor.applyInlineShortcut('b');
    await editor.applyInlineShortcut('i');
    await editor.typeText('bolditalic');
    // An empty inline element inserted from the menu must stay empty and self-contained.
    await editor.insertElement('keyword');
    // The caret rests inside the freshly inserted empty element, so step out before saving.
    await adminPage.keyboard.press('ArrowRight');
    await editor.saveDraft();

    const xml = await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC);
    expect(xml).toContain('<b><i>bolditalic<keyword/></i></b>');
  });

  test('nests <i><b> when the author activates italic before bold', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA inline reverse'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });
    await editor.checkout();

    await editor.focusFirstBodyParagraph();
    await adminPage.keyboard.press('End');
    await editor.typeText(' ');
    await editor.applyInlineShortcut('i');
    await editor.applyInlineShortcut('b');
    await editor.typeText('italicbold');
    await editor.saveDraft();

    const xml = await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC);
    expect(xml).toContain('<i><b>italicbold</b></i>');
  });

  test('navigates and reorders concept structure from the outline', async ({
    adminPage,
    e2eServer,
  }) => {
    const { manual, editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_CONCEPT);
    await editor.openOutline();

    const structure = await editor.outlineStructure();
    const tags = structure.map((row) => row.tag);
    for (const tag of ['conbodydiv', 'section', 'sectiondiv', 'example']) {
      expect(tags, `outline should list <${tag}>`).toContain(tag);
    }
    expect(structure.some((row) => row.label.includes('Third concept section'))).toBe(true);

    // Navigation: clicking an outline row selects that block in the document.
    await editor.clickOutlineRow('Third concept section');
    await expect(editor.visualEditor).toContainText('Third concept section');

    // Reorder: drag the trailing <example> above the second section, both direct <conbody> children.
    const before = await readManualText(e2eServer, manual, FULL_SYNTAX_CONCEPT);
    expect(before.indexOf('ex_concept_outer')).toBeGreaterThan(
      before.indexOf('sec_concept_second'),
    );
    // Address the rows by structural path: two <example> blocks exist and only `2/4` is a conbody child.
    await editor.dragOutlineRow({ path: '2/4' }, { path: '2/3' }, 'before');
    await editor.saveDraft();

    const after = await readManualText(e2eServer, manual, FULL_SYNTAX_CONCEPT);
    expect(after.indexOf('ex_concept_outer')).toBeLessThan(after.indexOf('sec_concept_second'));
  });

  test('switches the task model between strict and general task', async ({
    adminPage,
    e2eServer,
  }) => {
    const { editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_TASK);

    await expect(editor.taskModelSelect).toHaveValue('auto');
    // `task-model-resolved` only renders while the setting is `auto`; explicit choices show in the select.
    await expect(adminPage.getByTestId('task-model-resolved')).toContainText(/strict/i);

    await editor.setTaskModel('general');
    await expect(editor.taskModelSelect).toHaveValue('general');
    await expect(adminPage.getByTestId('task-model-resolved')).toHaveCount(0);

    await editor.setTaskModel('strict');
    await expect(editor.taskModelSelect).toHaveValue('strict');

    await editor.setTaskModel('auto');
    await expect(adminPage.getByTestId('task-model-resolved')).toContainText(/strict/i);

    // The insert menu only offers what the current model allows: a strict <taskbody> takes block
    // content but never a concept-only <section>.
    await editor.focusFirstBodyParagraph();
    const options = await editor.openInsertMenu();
    expect(options).toEqual(expect.arrayContaining(['p', 'note', 'dl', 'codeblock']));
    expect(options).not.toContain('section');
    await adminPage.keyboard.press('Escape');
  });

  test('edits blocks, lists, notes, media and preformatted text', async ({
    adminPage,
    e2eServer,
  }) => {
    const { manual, editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_TOPIC);

    // Extend a list item.
    await editor.selectById('ul_general');
    const firstItem = editor.visualEditor.locator('[data-dita-tag="li"]').first();
    await firstItem.click();
    await adminPage.keyboard.press('End');
    await editor.typeText(' (extended)');

    // Add a note block through the menu, then give it a type through the attributes panel.
    await editor.focusFirstBodyParagraph();
    await adminPage.keyboard.press('End');
    await editor.insertElement('note');
    await editor.typeText('Inserted staging note');
    await editor.selectElement('note', { text: 'Inserted staging note' });
    await editor.setAttribute('type', 'important');

    // Edit the codeblock body and prove its whitespace survives.
    const codeblock = editor.visualEditor.locator('[data-dita-tag="codeblock"]').first();
    await codeblock.click();
    await adminPage.keyboard.press('ControlOrMeta+End');
    await adminPage.keyboard.press('Enter');
    await editor.typeText('  --transtype html5');

    await editor.saveDraft();

    const xml = await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC);
    expect(xml).toContain('(extended)');
    expect(xml).toContain('Inserted staging note');
    expect(xml).toMatch(/type="important"/);
    expect(xml).toContain('--transtype html5');
    // Whitespace-preserving content keeps its original indentation of the untouched lines.
    expect(xml).toContain('  --format=html5 \\');
  });

  test('edits simpletable and CALS tables including merges and splits', async ({
    adminPage,
    e2eServer,
  }) => {
    const { manual, editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_TOPIC);

    // --- simpletable: edit a cell, then add a row.
    const valueCell = editor.visualEditor.locator('[data-dita-tag="stentry"]').filter({ hasText: 'html5' }).first();
    await valueCell.click();
    await expect(editor.tableStrip).toContainText(/simpletable/);
    await adminPage.keyboard.press('End');
    await editor.typeText(' and css');
    await editor.tableAction('Insert row below');
    await editor.saveDraft();

    let xml = await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC);
    expect(xml).toContain('html5 and css');
    const simpletable = xml.slice(xml.indexOf('<simpletable'), xml.indexOf('</simpletable>'));
    expect((simpletable.match(/<strow/g) ?? []).length).toBeGreaterThanOrEqual(3);

    // --- CALS: merge a cell right (namest/nameend), then split it again.
    const countNameend = (source: string) => (source.match(/nameend=/g) ?? []).length;
    const calsBefore = xml.slice(xml.indexOf('<table'), xml.indexOf('</table>'));
    const mergesBefore = countNameend(calsBefore);

    await editor.focusTableCell('Left');
    await expect(editor.tableStrip).toContainText(/CALS table/);

    await editor.tableAction('Merge cell to the right (adds namest/nameend)');
    await editor.saveDraft();
    xml = await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC);
    const afterMerge = xml.slice(xml.indexOf('<table'), xml.indexOf('</table>'));
    expect(countNameend(afterMerge)).toBe(mergesBefore + 1);
    expect(afterMerge).toMatch(/<entry[^>]*namest="c1"[^>]*nameend="c2"[^>]*>Left/);

    await editor.focusTableCell('Left');
    await editor.tableAction('Split the current merged cell');
    await editor.saveDraft();
    xml = await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC);
    // The pre-existing fixture merge (c1..c2 + morerows) must survive untouched.
    expect(xml).toContain('namest="c1"');
    expect(xml).toContain('nameend="c2"');
    expect(xml).toContain('morerows="1"');
    // Column specs keep their declaration order.
    const cals = xml.slice(xml.indexOf('<table'), xml.indexOf('</table>'));
    expect(cals.indexOf('colname="c1"')).toBeLessThan(cals.indexOf('colname="c2"'));
    expect(cals.indexOf('colname="c2"')).toBeLessThan(cals.indexOf('colname="c3"'));
  });
});

test.describe('DITA 1.3 full syntax — keys, reuse, DITAVAL', () => {
  test('creates a keyref and a conref reference into the reuse warehouse', async ({
    adminPage,
    e2eServer,
  }) => {
    const { manual, editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_TOPIC);

    // Toolbar keyref dialog inserts `<keyword keyref="…">fallback</keyword>`.
    await editor.focusFirstBodyParagraph();
    await adminPage.keyboard.press('End');
    await editor.insertKeyref('prod_name', 'DITAEditor');

    // Insert menu → Reuse & snippets → create a reusable note in the existing warehouse file.
    await editor.insertConref({
      targetPath: FULL_SYNTAX_WAREHOUSE,
      tag: 'note',
      content: 'Reused warehouse note body',
      id: 'stage2_reused_note',
    });
    await editor.saveDraft();

    const xml = await readManualText(e2eServer, manual, FULL_SYNTAX_TOPIC);
    expect(xml).toContain('keyref="prod_name"');
    // The fixture root map binds `reuse_note` to the warehouse file, so the editor prefers conkeyref.
    expect(xml).toMatch(/con(?:key)?ref="(?:reuse_note\/)?[^"]*stage2_reused_note"/);

    // The warehouse topic really gained the fragment, so the reference resolves.
    const warehouse = await readManualText(e2eServer, manual, FULL_SYNTAX_WAREHOUSE);
    expect(warehouse).toContain('id="stage2_reused_note"');
    expect(warehouse).toContain('Reused warehouse note body');
  });

  test('applies DITAVAL conditional filtering to the visual document', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA ditaval'));
    const editor = new EditorPage(adminPage);
    const mapTree = new MapTreePage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    // No profile active yet: the excluded paragraph renders normally.
    const draftParagraph = editor.visualEditor.locator('[data-dita-id="p_draft_only"]');
    await expect(draftParagraph).toBeVisible();
    await expect(draftParagraph).not.toHaveClass(/dita-ditaval-excluded/);

    // Activate the fixture .ditaval and ask the editor to hide excluded content.
    await mapTree.open();
    await mapTree.selectDitaval(FULL_SYNTAX_DITAVAL);
    await mapTree.setDitavalMode('Hide');

    await expect(draftParagraph).toHaveClass(/dita-ditaval-excluded-hide/);

    // Dim mode re-projects the same content without dropping it from the document.
    await mapTree.setDitavalMode('Dim');
    await expect(draftParagraph).toHaveClass(/dita-ditaval-excluded-dim/);

    // Turning filtering off restores plain rendering.
    await mapTree.selectDitaval(null);
    await expect(draftParagraph).not.toHaveClass(/dita-ditaval-excluded/);
  });
});

test.describe('DITA 1.3 full syntax — lossless XML', () => {
  test('keeps declaration, doctype, comments, PIs, CDATA and unknown elements', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA lossless'));
    const original = await readManualText(e2eServer, manual, FULL_SYNTAX_EDGE_CASES);
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_EDGE_CASES });
    await editor.checkout();

    // Touch one text node only.
    const paragraph = editor.visualEditor
      .locator('[data-dita-tag="p"]')
      .filter({ hasText: 'A paragraph that owns block children' })
      .first();
    await paragraph.click();
    await adminPage.keyboard.press('End');
    await editor.typeText(' touched');
    await editor.saveDraft();

    const updated = await readManualText(e2eServer, manual, FULL_SYNTAX_EDGE_CASES);
    expect(updated).toContain('touched');
    expect(updated).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(updated).toContain('<!DOCTYPE topic PUBLIC');
    expect(updated).toContain('<?xml-model');
    expect(updated).toContain('<?oxy_comment_start');
    expect(updated).toContain('<![CDATA[');
    expect(updated).toContain('<!--');
    expect(updated).toContain('acme:widget');
    expect(updated).toContain('xmlns:acme="urn:acme:widget"');
    expect(updated).toContain('<pre id="pre_preserve" xml:space="preserve">  two leading spaces');
    expect(updated).toContain('trailing spaces   </pre>');

    // The unknown/specialized elements and their attribute order survive the save.
    expect(updated).toContain('<acme:widget xmlns:acme="urn:acme:widget" outputclass="vendor" audience="admin" id="widget_1">');
    expect(updated).toContain('<acme:label acme:weight="bold">Vendor label</acme:label>');
    expect(original).toContain('<acme:widget xmlns:acme="urn:acme:widget" outputclass="vendor" audience="admin" id="widget_1">');
  });

  test('writes a minimal diff: one edited line, every other line untouched', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA diff'));
    const before = await readManualText(e2eServer, manual, FULL_SYNTAX_CONCEPT);
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await editor.checkout();

    await editor.focusFirstBodyParagraph();
    await adminPage.keyboard.press('End');
    await editor.typeText(' minimal');
    await editor.saveDraft();

    const after = await readManualText(e2eServer, manual, FULL_SYNTAX_CONCEPT);
    const beforeLines = before.split('\n');
    const afterLines = after.split('\n');
    expect(afterLines.length).toBe(beforeLines.length);
    const changed = afterLines.filter((line, index) => line !== beforeLines[index]);
    expect(changed).toHaveLength(1);
    expect(changed[0]).toContain('minimal');
    expect(changed[0]).toContain('id="p_concept_intro"');
  });

  // BUG-03: a `<p>` that owns block children must keep its original single-line form, so opening
  // and editing the topic rewrites exactly one line instead of re-indenting the mixed content.
  test('keeps a mixed-content paragraph on its original line', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA mixed block'));
    const before = await readManualText(e2eServer, manual, FULL_SYNTAX_EDGE_CASES);
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_EDGE_CASES });
    await editor.checkout();

    const paragraph = editor.visualEditor
      .locator('[data-dita-tag="p"]')
      .filter({ hasText: 'A paragraph that owns block children' })
      .first();
    // The `<p>` is rendered as a block with `contenteditable=false` tag chips; clicking the container
    // hits the chip and leaves the caret at offset 0. Target the virtual text block itself (the
    // paragraph's own text run) so the caret really sits at the end of `…block children.` and `End`
    // cannot move past it into the nested `<ul>`.
    await paragraph.locator('[data-dita-virtual="text-block"]').first().click();
    await adminPage.keyboard.press('End');
    await editor.typeText(' touched');
    await editor.saveDraft();

    const after = await readManualText(e2eServer, manual, FULL_SYNTAX_EDGE_CASES);
    const beforeLines = before.split('\n');
    const afterLines = after.split('\n');
    expect(afterLines.length, 'the mixed-content paragraph stays on one line').toBe(
      beforeLines.length,
    );
    const changed = afterLines.filter((line, index) => line !== beforeLines[index]);
    expect(changed, 'only the edited paragraph line changes').toEqual([
      '    <p id="p_nested_blocks">A paragraph that owns block children. touched<ul><li>Nested bullet inside the paragraph</li></ul></p>',
    ]);
    expect(changed[0]).toContain('<ul><li>Nested bullet inside the paragraph</li></ul></p>');
  });

  // A normal text edit anywhere in the paragraph must leave the CDATA section intact.
  test('keeps the CDATA section when its paragraph is edited', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA cdata'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_EDGE_CASES });
    await editor.checkout();

    const paragraph = editor.visualEditor
      .locator('[data-dita-tag="p"]')
      .filter({ hasText: 'CDATA example' })
      .first();
    // Click the leading text run, never the inline CDATA marker (that would replace the atom).
    await paragraph.click({ position: { x: 6, y: 8 } });
    await adminPage.keyboard.press('End');
    await editor.typeText('Touched: ');
    await editor.saveDraft();

    const after = await readManualText(e2eServer, manual, FULL_SYNTAX_EDGE_CASES);
    expect(after).toContain('<![CDATA[if (a < b) { return "raw & unescaped"; }]]>');
    expect(after).toContain('end of CDATA.');
  });

  // BUG-04: clicking the inline CDATA marker must not select (and therefore replace) the atom; the
  // next keystroke lands next to it and the `<![CDATA[…]]>` section stays byte-identical.
  test('keeps the CDATA section when its inline marker is clicked', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA cdata atom'));
    const before = await readManualText(e2eServer, manual, FULL_SYNTAX_EDGE_CASES);
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_EDGE_CASES });
    await editor.checkout();

    const paragraph = editor.visualEditor
      .locator('[data-dita-tag="p"]')
      .filter({ hasText: 'CDATA example' })
      .first();
    // Click the CDATA atom itself (the `<code data-xml-cdata>` marker). Before the fix this placed a
    // NodeSelection on the atom and the next keystroke replaced it; now the caret parks next to the
    // atom and the keystroke must leave the section byte-identical.
    const cdataAtom = paragraph.locator('[data-xml-cdata="true"]');
    await expect(cdataAtom).toBeVisible();
    // Type immediately after the click: do NOT press `End` first. `End` is OS-dependent in Chromium
    // (on macOS it scrolls instead of moving the text caret, on Linux it jumps to the end of the
    // paragraph), so relying on it would make the expected insertion OS-specific and could even
    // clear a NodeSelection on the atom, masking a BUG-04 regression. Clicking and typing keeps this
    // test about the click itself on every platform.
    await cdataAtom.click();
    await editor.typeText(' touched');
    await editor.saveDraft();

    const after = await readManualText(e2eServer, manual, FULL_SYNTAX_EDGE_CASES);
    expect(after).toContain('<![CDATA[if (a < b) { return "raw & unescaped"; }]]>');
    const beforeLines = before.split('\n');
    const afterLines = after.split('\n');
    expect(afterLines.length, 'typing next to the CDATA atom adds no line').toBe(
      beforeLines.length,
    );
    const changed = afterLines.filter((line, index) => line !== beforeLines[index]);
    // `contenteditable` stores a space typed at a line boundary as U+00A0; that is a DOM-editing
    // artefact unrelated to the CDATA node, so normalise it before the byte comparison.
    const normalized = changed.map((line) => line.replaceAll('\u00a0', ' '));
    expect(normalized, 'the edit only appends text and keeps the CDATA section intact').toHaveLength(
      1,
    );
    const cdataBytes = '<![CDATA[if (a < b) { return "raw & unescaped"; }]]>';
    // Browser click hit-testing can park the caret on either side of the atom, so accept both exact
    // insertions next to the CDATA section as long as the CDATA bytes themselves stay untouched.
    const expectedBefore = `    <p id="p_cdata">CDATA example:  touched${cdataBytes} end of CDATA.</p>`;
    const expectedAfter = `    <p id="p_cdata">CDATA example: ${cdataBytes} touched end of CDATA.</p>`;
    expect(normalized[0]).toContain(cdataBytes);
    expect(
      [expectedBefore, expectedAfter],
      'the single changed line is the original paragraph with ` touched` inserted next to the CDATA section',
    ).toContain(normalized[0]);
  });

  test('reports no draft in the shared worktree after an interactive edit', async ({
    adminPage,
    e2eServer,
  }) => {
    const { manual, editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_CONCEPT);
    await editor.focusFirstBodyParagraph();
    await adminPage.keyboard.press('End');
    await editor.typeText(' draft-only edit');
    await editor.saveDraft();

    const status = await readGitStatus(e2eServer, manual, E2E_USERS.admin);
    expect(
      status.externalDirtyCount,
      'Phase 13: edits live in the draft overlay, never as on-disk worktree changes',
    ).toBe(0);
    expect(status.dirtyFiles.map((file) => file.path)).toContain(FULL_SYNTAX_CONCEPT);
    expect(status.externalDirtyFiles).toEqual([]);
  });
});

test.describe('DITA 1.3 full syntax — real DITA-OT 4.2.1', () => {
  test('passes strict validation and links a DTD violation to the problems panel', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(180_000);
    const runtime = await readValidationRuntime(e2eServer);
    expect(runtime.available, 'DITA-OT must be configured on this machine').toBe(true);

    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA validate'));
    const positive = await validateStrict(e2eServer, manual, { rootMapPath: FULL_SYNTAX_MAP });
    expect(positive.available).toBe(true);
    expect(positive.diagnostics.filter((d) => d.severity === 'error'), describeDiagnostics(positive))
      .toEqual([]);

    // Negative: a draft that violates the DITA 1.3 DTD must be caught and shown in the Problems panel.
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_CONCEPT });
    await editor.checkout();
    const xml = await readManualText(e2eServer, manual, FULL_SYNTAX_CONCEPT);
    const broken = xml.replace(
      '<conbody>',
      '<conbody>\n    <title>Illegal title directly inside conbody.</title>',
    );
    expect(broken).not.toBe(xml);
    await editor.setMode('source');
    await editor.setSourceXml(broken);
    await editor.saveDraft();

    const negative = await validateStrict(e2eServer, manual, { path: FULL_SYNTAX_CONCEPT });
    expect(negative.diagnostics.length, describeDiagnostics(negative)).toBeGreaterThan(0);
    expect(describeDiagnostics(negative)).toMatch(/conbody|content|not allowed|invalid/i);

    // The same failure surfaces in the UI: Problems panel → strict validation → offending file.
    await editor.openProblems();
    await adminPage
      .getByTitle('Run DITA-OT DTD/RNG strict validation on the root map')
      .click();
    const strictDialog = adminPage.getByRole('dialog', { name: 'DITA-OT strict validation' });
    await expect(strictDialog).toBeVisible({ timeout: 120_000 });
    await expect(strictDialog).toContainText(/conbody|not allowed|DOTJ0/i, { timeout: 120_000 });
    await strictDialog.getByTestId('strict-view-in-problems').click();
    await expect(editor.problemsPanel).toContainText(/DITA-OT/i);
    await expect(editor.problemsPanel).toContainText(FULL_SYNTAX_CONCEPT);

    // Discard the bad draft so the manual is publishable again.
    await e2eServer.api.post(
      '/api/git/discard',
      { path: FULL_SYNTAX_CONCEPT },
      { user: E2E_USERS.admin, manualId: manual.id, branch: manual.currentBranch },
    );
    await editor.reload().catch(() => undefined);
  });

  test('publishes HTML5 with vanilla and a themed build, DITAVAL applied', async ({
    adminPage,
    e2eServer,
  }) => {
    test.setTimeout(300_000);
    const { manual, editor } = await openCheckedOutTopic(adminPage, e2eServer, FULL_SYNTAX_TOPIC);

    // Make one real edit and check in through the UI so the published build runs on a clean baseline.
    await editor.focusFirstBodyParagraph();
    await adminPage.keyboard.press('End');
    await editor.typeText(' baseline edit');
    await editor.saveDraft();
    await editor.checkin('Stage 2 full syntax baseline');

    const vanilla = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'html5',
      themeId: 'vanilla',
      ditaval: FULL_SYNTAX_DITAVAL,
      sourceMode: 'baseline',
      title: 'Stage 2 vanilla',
    });
    expect(vanilla.status, jobMessages(vanilla).join('\n')).toBe('succeeded');
    expect(vanilla.previewUrl).toBe(`/api/publish/jobs/${vanilla.id}/preview/index.html`);

    const index = await fetchPreviewFile(e2eServer, manual, vanilla.id, 'index.html');
    expect(index.status).toBe(200);
    expect(index.body).toContain('<html');
    // Every published topic type renders.
    for (const topic of [
      'topics/full-topic.html',
      'topics/full-concept.html',
      'topics/full-task.html',
      'topics/full-reference.html',
    ]) {
      const page = await fetchPreviewFile(e2eServer, manual, vanilla.id, topic);
      expect(page.status, `${topic} should be published`).toBe(200);
    }

    const topic = await fetchPreviewFile(e2eServer, manual, vanilla.id, 'topics/full-topic.html');
    // CALS merges, keyref resolution and preformatted whitespace survive the conversion.
    expect(topic.body).toContain('colspan="2"');
    expect(topic.body).toContain('rowspan="2"');
    expect(topic.body).toContain('DITAEditor');
    expect(topic.body).toContain('--format=html5');
    // DITAVAL excluded the draft-only paragraph.
    expect(topic.body).not.toContain('Draft only paragraph');
    // Themed builds only inject the search index; vanilla keeps DITA-OT's own output.
    const searchIndex = await fetchPreviewFile(
      e2eServer,
      manual,
      vanilla.id,
      '_ditaeditor/search-index.js',
    );
    expect([200, 404]).toContain(searchIndex.status);

    // Themed build: branding + search index + relative paths only.
    const themed = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'html5',
      themeId: 'tech-docs',
      htmlThemeOptions: { accent: '#1D4ED8', siteTitle: 'Stage 2 themed' },
      sourceMode: 'baseline',
      title: 'Stage 2 themed',
    });
    expect(themed.status, jobMessages(themed).join('\n')).toBe('succeeded');

    const themedTopic = await fetchPreviewFile(
      e2eServer,
      manual,
      themed.id,
      'topics/full-topic.html',
    );
    expect(themedTopic.status).toBe(200);
    expect(themedTopic.body).toContain('Stage 2 themed');
    expect(themedTopic.body).not.toMatch(/href="\/(?!\/)/);
    expect(themedTopic.body).not.toMatch(/src="\/(?!\/)/);

    const themedIndex = await fetchPreviewFile(
      e2eServer,
      manual,
      themed.id,
      '_ditaeditor/search-index.js',
    );
    expect(themedIndex.status).toBe(200);
    expect(themedIndex.body).toContain('__DITA_SEARCH_INDEX__');
    expect(themedIndex.body).toContain('Full DITA 1.3 Syntax Sample');

    // Image asset is served over HTTP.
    const image = await e2eServer.api.raw(
      `/api/publish/jobs/${themed.id}/preview/images/pixel.png?manualId=${manual.id}&branch=${manual.currentBranch}`,
      {},
      { user: E2E_USERS.admin, manualId: manual.id, branch: manual.currentBranch },
    );
    expect(image.status).toBe(200);

    // ZIP download is a real ZIP.
    const zip = await downloadArtifact(e2eServer, manual, themed.id);
    expect(zip.subarray(0, 4).toString('binary')).toBe('PK\u0003\u0004');
    expect(zip.byteLength).toBeGreaterThan(1000);

    const log = await readPublishLog(e2eServer, manual, themed.id);
    expect(log).toMatch(/BUILD SUCCESSFUL|build succeeded|Processing/i);
  });

  test('publishes a themed PDF from the Phase 15 pipeline', async ({ adminPage, e2eServer }) => {
    test.setTimeout(300_000);
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('DITA pdf'));

    const job = await publishAndWait(e2eServer, manual, {
      rootMap: FULL_SYNTAX_MAP,
      format: 'pdf',
      pdfThemeId: 'tech-manual',
      sourceMode: 'baseline',
      title: 'Stage 2 PDF',
    });
    const messages = jobMessages(job).join('\n');
    expect(job.status, messages).toBe('succeeded');
    expect(messages).not.toMatch(/Fontconfig head is null/i);
    expect(messages).not.toMatch(/\[PDFX013F\]|font.*(not found|missing)/i);

    const pdf = await downloadArtifact(e2eServer, manual, job.id);
    expect(pdf.subarray(0, 5).toString('binary')).toBe('%PDF-');
    expect(pdf.byteLength).toBeGreaterThan(10_000);
    expect(job.artifactSize ?? 0).toBeGreaterThan(10_000);
    void FULL_SYNTAX_IMAGE;
  });
});
