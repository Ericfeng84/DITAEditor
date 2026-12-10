import type * as slimdom from 'slimdom';
import { describe, expect, it } from 'vitest';
import {
  buildCalsTableXml,
  checkXmlWellFormed,
  computeCalsGrid,
  convertClipboardToDita,
  ditaFragmentsToPmNodes,
  ditaSchema,
  evaluateXPathToFirstNode,
  inlinePlainText,
  looksLikeMarkdown,
  normalizeClipboardHtml,
  parseCalsTgroup,
  parseMarkdownToPasteBlocks,
  parseXml,
  replaceSmartPasteImagePlaceholders,
  slimdomToPmDoc,
  type PasteBlockNode,
  type SmartPasteContext,
} from '../src/index.js';

/* -------------------------------------------------------------------------- */
/* helpers                                                                     */
/* -------------------------------------------------------------------------- */

function ctx(overrides: Partial<SmartPasteContext> & { parentTag: string }): SmartPasteContext {
  return {
    ancestorTags: ['topic', 'body'],
    topicRootTag: 'topic',
    ...overrides,
  };
}

const BODY = ctx({ parentTag: 'body' });
const CONBODY = ctx({ parentTag: 'conbody', ancestorTags: ['concept', 'conbody'] });

function firstElement(xml: string, xpath: string): slimdom.Element {
  const { document } = parseXml(xml);
  const node = evaluateXPathToFirstNode<slimdom.Element>(xpath, document);
  if (!node) throw new Error(`XPath found nothing: ${xpath}`);
  return node;
}

/** Parse a fragment wrapped in `wrapper` and convert it to a ProseMirror doc. */
function pmDocFor(fragment: string, wrapper: string) {
  const parsed = parseXml(`<${wrapper}>${fragment}</${wrapper}>`);
  return slimdomToPmDoc(parsed);
}

function allBlocks(blocks: readonly PasteBlockNode[]): PasteBlockNode[] {
  const out: PasteBlockNode[] = [];
  const walk = (list: readonly PasteBlockNode[]): void => {
    for (const block of list) {
      out.push(block);
      if (block.type === 'list') for (const item of block.items) walk(item.blocks);
      if (block.type === 'blockquote' || block.type === 'note') walk(block.blocks);
    }
  };
  walk(blocks);
  return out;
}

/* -------------------------------------------------------------------------- */
/* HTML normalizer — Word / Google Docs / Feishu / Notion / Confluence         */
/* -------------------------------------------------------------------------- */

describe('normalizeClipboardHtml — Word', () => {
  const wordHtml = `
<!--[if gte mso 9]><xml><o:OfficeDocumentSettings><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
<style><!-- /* Font Definitions */ p.MsoNormal { mso-style-name: normal; }</style>
<meta http-equiv="Content-Type" content="text/html">
<p class="MsoNormal"><span style="mso-bidi-font-family:Calibri">Hello <b>bold</b><o:p></o:p></span></p>
<p class="MsoListParagraphCxSpFirst" style="mso-list:l0 level1 lfo1">
  <!--[if !supportLists]--><span style="mso-list:Ignore">·<span>&nbsp;</span></span><!--[endif]-->
  First bullet
</p>
<p class="MsoListParagraphCxSpMiddle" style="mso-list:l0 level1 lfo1">
  <!--[if !supportLists]--><span style="mso-list:Ignore">·<span>&nbsp;</span></span><!--[endif]-->
  Second bullet
</p>
<p class="MsoListParagraphCxSpMiddle" style="mso-list:l0 level2 lfo1">
  <!--[if !supportLists]--><span style="mso-list:Ignore">1.<span>&nbsp;</span></span><!--[endif]-->
  Nested numbered
</p>
<p class="MsoNormal">Tail paragraph</p>
`;

  it('reconstructs real nested lists from mso-list fake lists', () => {
    const blocks = normalizeClipboardHtml(wordHtml);
    const lists = allBlocks(blocks).filter((b) => b.type === 'list');
    expect(lists.length).toBeGreaterThanOrEqual(2);

    const top = lists.find((b) => b.type === 'list' && b.items.length === 2);
    expect(top).toBeDefined();
    if (top?.type !== 'list') throw new Error('expected list');
    expect(top.ordered).toBe(false);
    expect(inlinePlainText(top.items[0]!.inlines)).toBe('First bullet');
    expect(inlinePlainText(top.items[1]!.inlines)).toBe('Second bullet');

    const nested = top.items[1]!.blocks.find((b) => b.type === 'list');
    expect(nested).toBeDefined();
    if (nested?.type !== 'list') throw new Error('expected nested list');
    expect(nested.ordered).toBe(true);
    expect(inlinePlainText(nested.items[0]!.inlines)).toBe('Nested numbered');
  });

  it('strips <style>/<meta>/<o:p>/conditional comments but keeps text content', () => {
    const blocks = normalizeClipboardHtml(wordHtml);
    const serialized = JSON.stringify(blocks);
    expect(serialized).not.toContain('OfficeDocumentSettings');
    expect(serialized).not.toContain('Font Definitions');
    expect(serialized).not.toContain('mso-');
    expect(serialized).not.toContain('o:p');

    const first = blocks[0];
    expect(first?.type).toBe('paragraph');
    if (first?.type !== 'paragraph') throw new Error('expected paragraph');
    expect(inlinePlainText(first.inlines)).toBe('Hello bold');
  });

  it('drops the literal bullet marker text of mso-list:Ignore spans', () => {
    const blocks = normalizeClipboardHtml(wordHtml);
    const flat = allBlocks(blocks)
      .map((b) => (b.type === 'paragraph' || b.type === 'heading' ? inlinePlainText(b.inlines) : ''))
      .join('|');
    expect(flat).not.toContain('·');
  });
});

describe('normalizeClipboardHtml — Google Docs', () => {
  it('unwraps the docs-internal-guid wrapper without bolding the whole document', () => {
    const html = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234abcd-7fff">
      <p dir="ltr"><span style="font-weight:400;">Plain text</span></p>
      <p dir="ltr"><span style="font-weight:700;">Bold text</span></p>
    </b>`;
    const blocks = normalizeClipboardHtml(html);
    expect(blocks).toHaveLength(2);

    const first = blocks[0]!;
    expect(first.type).toBe('paragraph');
    if (first.type !== 'paragraph') throw new Error('expected paragraph');
    expect(first.inlines.every((n) => n.kind === 'text')).toBe(true);

    const second = blocks[1]!;
    if (second.type !== 'paragraph') throw new Error('expected paragraph');
    expect(second.inlines.some((n) => n.kind === 'bold')).toBe(true);
    expect(second.inlines.filter((n) => n.kind === 'bold')).toHaveLength(1);
  });
});

describe('normalizeClipboardHtml — Feishu / Notion / Confluence', () => {
  it('strips Feishu data-lark chrome but keeps semantic content', () => {
    const html = `<div data-lark-html-role="root"><div class="lark-record-card" data-lark-id="abc">
      <h2 data-lark-html-role="heading">Feishu title</h2>
      <p data-lark-html-role="text">Feishu body <strong>strong</strong></p>
    </div></div>`;
    const blocks = normalizeClipboardHtml(html);
    const heading = blocks.find((b) => b.type === 'heading');
    expect(heading).toBeDefined();
    if (heading?.type !== 'heading') throw new Error('expected heading');
    expect(heading.level).toBe(2);
    expect(inlinePlainText(heading.inlines)).toBe('Feishu title');
    expect(JSON.stringify(blocks)).not.toContain('data-lark');
  });

  it('keeps Notion block content and inline marks', () => {
    const html = `<div class="notion-page-content">
      <div class="notion-block" data-block-id="x1"><h1>Notion H1</h1></div>
      <div class="notion-block" data-block-id="x2"><p>Body with <code>inline()</code> and <em>emphasis</em></p></div>
      <div class="notion-block" data-block-id="x3"><ul><li>one</li><li>two</li></ul></div>
    </div>`;
    const blocks = normalizeClipboardHtml(html);
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list']);
    const para = blocks[1]!;
    if (para.type !== 'paragraph') throw new Error('expected paragraph');
    expect(para.inlines.map((n) => n.kind)).toEqual(['text', 'code', 'text', 'italic']);
  });

  it('keeps Confluence content and unwraps ac:/ri: macros', () => {
    const html = `<div class="content-wrapper">
      <ac:structured-macro ac:name="info"><ac:rich-text-body><p>Confluence note</p></ac:rich-text-body></ac:structured-macro>
      <p>Trailing <a href="https://example.com/docs">link</a></p>
    </div>`;
    const blocks = normalizeClipboardHtml(html);
    const flat = allBlocks(blocks)
      .map((b) => (b.type === 'paragraph' ? inlinePlainText(b.inlines) : ''))
      .join('|');
    expect(flat).toContain('Confluence note');
    expect(flat).toContain('Trailing link');
  });

  it('maps Note/Warning/注意 callouts to a note type hint', () => {
    const html = `<div class="callout"><p><strong>Warning</strong> Be careful</p></div>`;
    const blocks = normalizeClipboardHtml(html);
    const note = blocks.find((b) => b.type === 'note');
    expect(note).toBeDefined();
    if (note?.type !== 'note') throw new Error('expected note');
    expect(note.noteType).toBe('warning');

    const zh = normalizeClipboardHtml(`<div class="callout"><p><b>注意</b> 请小心</p></div>`);
    const zhNote = zh.find((b) => b.type === 'note');
    expect(zhNote?.type === 'note' && zhNote.noteType).toBe('attention');
  });

  it('preserves codeblock language and whitespace', () => {
    const html = `<pre><code class="language-ts">const a = 1;\n  const b = 2;</code></pre>`;
    const blocks = normalizeClipboardHtml(html);
    const code = blocks.find((b) => b.type === 'codeblock');
    expect(code).toBeDefined();
    if (code?.type !== 'codeblock') throw new Error('expected codeblock');
    expect(code.language).toBe('ts');
    expect(code.text).toBe('const a = 1;\n  const b = 2;');
  });
});

/* -------------------------------------------------------------------------- */
/* Hidden clipboard metadata (Word / Orca / Notion / Evernote)                */
/* -------------------------------------------------------------------------- */

describe('normalizeClipboardHtml — hidden elements', () => {
  const flat = (html: string): string =>
    allBlocks(normalizeClipboardHtml(html))
      .map((block) => (block.type === 'paragraph' ? inlinePlainText(block.inlines) : ''))
      .join('|');

  it('drops a display:none transport span (Orca rich-markdown payload)', () => {
    expect(flat('<p>Visible</p><span style="display:none">ORCA_RICH_MD:1234:payload</span>')).toBe(
      'Visible',
    );
  });

  it('drops hidden attributes but keeps hidden="until-found" content', () => {
    expect(flat('<p>Visible</p><div hidden>secret</div>')).toBe('Visible');
    expect(flat('<p>Visible</p><div hidden="until-found"><p>Findable</p></div>')).toContain(
      'Findable',
    );
  });

  it('drops visibility:hidden, mso-hide:all and !important variants case-insensitively', () => {
    expect(flat('<p>Visible</p><span style="visibility: hidden">hidden</span>')).toBe('Visible');
    expect(flat('<p>Visible</p><span style="VISIBILITY:Hidden">hidden</span>')).toBe('Visible');
    expect(flat('<p>Visible</p><span style="mso-hide:all">native</span>')).toBe('Visible');
    expect(flat('<p>Visible</p><div style="display : none !important"><p>gone</p></div>')).toBe(
      'Visible',
    );
  });

  it('keeps visible siblings and inline styling next to a hidden node', () => {
    const blocks = normalizeClipboardHtml(
      '<p>Keep <strong>bold</strong><span style="display:none">x</span> text</p>',
    );
    const para = blocks[0];
    if (para?.type !== 'paragraph') throw new Error('expected paragraph');
    expect(para.inlines.map((n) => n.kind)).toEqual(['text', 'bold', 'text']);
    expect(inlinePlainText(para.inlines)).toBe('Keep bold text');
  });
});

/* -------------------------------------------------------------------------- */
/* Markdown heuristic                                                          */
/* -------------------------------------------------------------------------- */

describe('looksLikeMarkdown', () => {
  it('returns false for ordinary prose (single-line and multi-line)', () => {
    expect(looksLikeMarkdown('Hello world.')).toBe(false);
    expect(looksLikeMarkdown('Hello world.\nThis is a second sentence.')).toBe(false);
    expect(looksLikeMarkdown('Price is 100 and ratio is 3 > 2.')).toBe(false);
    expect(looksLikeMarkdown('')).toBe(false);
    expect(looksLikeMarkdown('   \n  \n ')).toBe(false);
    // A lone "#" style line without a following structural block must not trigger.
    expect(looksLikeMarkdown('# Not really a heading')).toBe(false);
  });

  it('returns true for clear block-level markdown', () => {
    expect(looksLikeMarkdown('```js\nconst a = 1;\n```')).toBe(true);
    expect(looksLikeMarkdown('# Title\n\nBody text')).toBe(true);
    expect(looksLikeMarkdown('- one\n- two')).toBe(true);
    expect(looksLikeMarkdown('1. one\n2. two')).toBe(true);
    expect(looksLikeMarkdown('> quoted\n> more')).toBe(true);
    expect(looksLikeMarkdown('![alt](https://example.com/a.png)')).toBe(true);
    expect(looksLikeMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |')).toBe(true);
  });
});

describe('parseMarkdownToPasteBlocks', () => {
  it('parses headings, paragraphs, nested lists, fenced code, GFM tables, blockquotes and inlines', () => {
    const md = [
      '## Heading two',
      '',
      'Body with **bold**, *italic*, `code()` and [link](https://example.com).',
      '',
      '- one',
      '  - nested',
      '- two',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| a | 1 |',
      '',
      '> quoted text',
      '',
      '![shot](https://example.com/shot.png)',
    ].join('\n');

    const blocks = parseMarkdownToPasteBlocks(md);
    const types = blocks.map((b) => b.type);
    expect(types).toEqual([
      'heading',
      'paragraph',
      'list',
      'codeblock',
      'table',
      'blockquote',
      'image',
    ]);

    const heading = blocks[0]!;
    if (heading.type !== 'heading') throw new Error('expected heading');
    expect(heading.level).toBe(2);

    const para = blocks[1]!;
    if (para.type !== 'paragraph') throw new Error('expected paragraph');
    expect(para.inlines.map((n) => n.kind)).toEqual([
      'text',
      'bold',
      'text',
      'italic',
      'text',
      'code',
      'text',
      'link',
      'text',
    ]);

    const list = blocks[2]!;
    if (list.type !== 'list') throw new Error('expected list');
    expect(list.ordered).toBe(false);
    expect(list.items).toHaveLength(2);
    expect(list.items[0]!.blocks[0]?.type).toBe('list');

    const code = blocks[3]!;
    if (code.type !== 'codeblock') throw new Error('expected codeblock');
    expect(code.language).toBe('ts');
    expect(code.text).toBe('const a = 1;');

    const table = blocks[4]!;
    if (table.type !== 'table') throw new Error('expected table');
    expect(table.table.headRows).toHaveLength(1);
    expect(table.table.bodyRows).toHaveLength(1);
    expect(table.table.headRows[0]!.cells.map((c) => inlinePlainText(c.inlines))).toEqual([
      'Name',
      'Value',
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* CALS builder                                                                */
/* -------------------------------------------------------------------------- */

describe('buildCalsTableXml', () => {
  const table = {
    headRows: [
      {
        cells: [
          { inlines: [{ kind: 'text' as const, text: 'Component' }], blocks: [], colspan: 1, rowspan: 2, isHeader: true },
          { inlines: [{ kind: 'text' as const, text: 'Resource' }], blocks: [], colspan: 2, rowspan: 1, isHeader: true },
          { inlines: [{ kind: 'text' as const, text: 'Notes' }], blocks: [], colspan: 1, rowspan: 2, isHeader: true },
        ],
      },
      {
        cells: [
          { inlines: [{ kind: 'text' as const, text: 'CPU' }], blocks: [], colspan: 1, rowspan: 1, isHeader: true },
          { inlines: [{ kind: 'text' as const, text: 'Memory' }], blocks: [], colspan: 1, rowspan: 1, isHeader: true },
        ],
      },
    ],
    bodyRows: [
      {
        cells: [
          { inlines: [{ kind: 'text' as const, text: 'Java' }], blocks: [], colspan: 1, rowspan: 2, isHeader: false },
          { inlines: [{ kind: 'text' as const, text: '2 vCPU' }], blocks: [], colspan: 1, rowspan: 1, isHeader: false },
          { inlines: [{ kind: 'text' as const, text: '2 GB' }], blocks: [], colspan: 1, rowspan: 1, isHeader: false },
          { inlines: [{ kind: 'text' as const, text: 'ok' }], blocks: [], colspan: 1, rowspan: 1, isHeader: false },
        ],
      },
      {
        cells: [
          { inlines: [{ kind: 'text' as const, text: '4 vCPU' }], blocks: [], colspan: 1, rowspan: 1, isHeader: false },
          { inlines: [{ kind: 'text' as const, text: '8 GB' }], blocks: [], colspan: 1, rowspan: 1, isHeader: false },
          { inlines: [{ kind: 'text' as const, text: 'fine' }], blocks: [], colspan: 1, rowspan: 1, isHeader: false },
        ],
      },
    ],
  };

  it('emits a well-formed CALS table whose parsed spans match exactly', () => {
    const xml = buildCalsTableXml(table, (cell) => inlinePlainText(cell.inlines));
    expect(checkXmlWellFormed(xml).ok).toBe(true);

    const tgroup = firstElement(xml, '//tgroup');
    const model = parseCalsTgroup(tgroup);

    expect(model.cols).toBe(4);
    expect(model.warnings).toEqual([]);
    expect(model.colspecs.map((c) => c.colname)).toEqual(['c1', 'c2', 'c3', 'c4']);

    expect(model.theadRows[0]!.cells).toMatchObject([
      { colIndex: 0, colspan: 1, rowspan: 2 },
      { colIndex: 1, colspan: 2, rowspan: 1 },
      { colIndex: 3, colspan: 1, rowspan: 2 },
    ]);
    expect(model.theadRows[1]!.cells).toMatchObject([
      { colIndex: 1, colspan: 1, rowspan: 1 },
      { colIndex: 2, colspan: 1, rowspan: 1 },
    ]);
    expect(model.tbodyRows[0]!.cells[0]).toMatchObject({ colIndex: 0, rowspan: 2 });
    expect(model.tbodyRows[1]!.cells[0]).toMatchObject({ colIndex: 1, rowspan: 1 });
  });

  it('exposes a grid with zero overlap', () => {
    const grid = computeCalsGrid(table);
    expect(grid.cols).toBe(4);

    const seen = new Set<string>();
    const assertNoOverlap = (section: typeof grid.head): void => {
      for (const row of section.rows) {
        for (const placed of row) {
          for (let dr = 0; dr < placed.rowspan; dr += 1) {
            for (let dc = 0; dc < placed.colspan; dc += 1) {
              const key = `${placed.startRow + dr}:${placed.startCol + dc}`;
              expect(seen.has(key)).toBe(false);
              seen.add(key);
            }
          }
        }
      }
    };
    assertNoOverlap(grid.head);
    const bodySeen = new Set<string>();
    for (const row of grid.body.rows) {
      for (const placed of row) {
        for (let dr = 0; dr < placed.rowspan; dr += 1) {
          for (let dc = 0; dc < placed.colspan; dc += 1) {
            const key = `${placed.startRow + dr}:${placed.startCol + dc}`;
            expect(bodySeen.has(key)).toBe(false);
            bodySeen.add(key);
          }
        }
      }
    }
  });

  it('clamps a rowspan that would spill past the end of its section', () => {
    const xml = buildCalsTableXml(
      {
        headRows: [],
        bodyRows: [
          {
            cells: [
              { inlines: [{ kind: 'text', text: 'a' }], blocks: [], colspan: 1, rowspan: 9, isHeader: false },
              { inlines: [{ kind: 'text', text: 'b' }], blocks: [], colspan: 1, rowspan: 1, isHeader: false },
            ],
          },
        ],
      },
      (cell) => inlinePlainText(cell.inlines),
    );
    const model = parseCalsTgroup(firstElement(xml, '//tgroup'));
    expect(model.warnings).toEqual([]);
    expect(model.tbodyRows[0]!.cells[0]).toMatchObject({ colIndex: 0, rowspan: 1 });
  });
});

/* -------------------------------------------------------------------------- */
/* HTML table → CALS through convertClipboardToDita                            */
/* -------------------------------------------------------------------------- */

describe('convertClipboardToDita — tables', () => {
  const html = `
<table>
  <thead>
    <tr><th rowspan="2">Component</th><th colspan="2">Resource</th><th rowspan="2">Notes</th></tr>
    <tr><th>CPU</th><th>Memory</th></tr>
  </thead>
  <tbody>
    <tr><td rowspan="2">Java</td><td>2 vCPU</td><td>2 GB</td><td>ok</td></tr>
    <tr><td>4 vCPU</td><td>8 GB</td><td>fine</td></tr>
  </tbody>
</table>`;

  it('emits a CALS table with exact spans for a merged-cell HTML table', () => {
    const result = convertClipboardToDita({ html }, CONBODY);
    expect(result.sourceKind).toBe('html');
    expect(result.stats.tables).toBe(1);
    expect(result.ditaXmlFragments).toHaveLength(1);

    const fragment = result.ditaXmlFragments[0]!;
    expect(checkXmlWellFormed(fragment).ok).toBe(true);

    const model = parseCalsTgroup(firstElement(fragment, '//tgroup'));
    expect(model.cols).toBe(4);
    expect(model.warnings).toEqual([]);
    expect(model.theadRows[0]!.cells).toMatchObject([
      { colIndex: 0, colspan: 1, rowspan: 2 },
      { colIndex: 1, colspan: 2, rowspan: 1 },
      { colIndex: 3, colspan: 1, rowspan: 2 },
    ]);
    expect(model.theadRows[1]!.cells).toMatchObject([
      { colIndex: 1, colspan: 1, rowspan: 1 },
      { colIndex: 2, colspan: 1, rowspan: 1 },
    ]);
    expect(model.tbodyRows[0]!.cells[0]).toMatchObject({ colIndex: 0, rowspan: 2 });
    expect(model.tbodyRows[1]!.cells[0]).toMatchObject({ colIndex: 1, colspan: 1, rowspan: 1 });
  });

  it('round-trips the generated table losslessly through ProseMirror', () => {
    const result = convertClipboardToDita({ html }, CONBODY);
    const fragment = result.ditaXmlFragments[0]!;
    const pmDoc = pmDocFor(fragment, 'conbody');
    expect(pmDoc.childCount).toBe(1);
    expect(pmDoc.firstChild?.type.name).toBe('dita_conbody');

    // Every entry must be a cals_entry, and spans survive.
    let entries = 0;
    pmDoc.descendants((node) => {
      if (node.type.name === 'cals_entry') entries += 1;
      return true;
    });
    expect(entries).toBe(12);
  });

  it('flattens the table with a warning when <table> is not allowed', () => {
    const result = convertClipboardToDita({ html }, ctx({ parentTag: 'title' }));
    expect(result.warnings.map((w) => w.code)).toContain('table-flattened');
    expect(result.ditaXmlFragments.join('')).not.toContain('<table');
  });
});

/* -------------------------------------------------------------------------- */
/* Context-aware adaptation                                                    */
/* -------------------------------------------------------------------------- */

describe('convertClipboardToDita — context adaptation', () => {
  const listHtml = '<ul><li>Install the package</li><li>Run the setup wizard</li></ul>';

  it('converts a list into <step><cmd> inside <steps>', () => {
    const result = convertClipboardToDita(
      { html: listHtml },
      ctx({ parentTag: 'steps', ancestorTags: ['task', 'taskbody', 'steps'], topicRootTag: 'task' }),
    );
    expect(result.ditaXmlFragments).toHaveLength(2);
    expect(result.ditaXmlFragments[0]).toBe('<step><cmd>Install the package</cmd></step>');
    expect(result.ditaXmlFragments[1]).toBe('<step><cmd>Run the setup wizard</cmd></step>');
    for (const fragment of result.ditaXmlFragments) {
      expect(checkXmlWellFormed(fragment).ok).toBe(true);
    }
  });

  it('converts a list into bare <cmd>/<info> inside an empty <step>', () => {
    const result = convertClipboardToDita(
      { html: '<ol><li>Do it</li></ol>' },
      ctx({
        parentTag: 'step',
        ancestorTags: ['task', 'taskbody', 'steps', 'step'],
        topicRootTag: 'task',
        siblingTagsBefore: [],
      }),
    );
    expect(result.ditaXmlFragments).toEqual(['<cmd>Do it</cmd>']);
  });

  it('puts extra body content of a list item into <info>', () => {
    const result = convertClipboardToDita(
      { html: '<ul><li>Install<pre><code class="language-bash">npm i</code></pre></li></ul>' },
      ctx({ parentTag: 'steps', topicRootTag: 'task', ancestorTags: ['task', 'taskbody', 'steps'] }),
    );
    expect(result.ditaXmlFragments[0]).toBe(
      '<step><cmd>Install</cmd><info><codeblock outputclass="language-bash">npm i</codeblock></info></step>',
    );
  });

  it('returns plain text only inside whitespace-preserving elements', () => {
    const result = convertClipboardToDita(
      { html: '<p>Hello <b>world</b></p><ul><li>item</li></ul>' },
      ctx({ parentTag: 'codeblock' }),
    );
    expect(result.ditaXmlFragments).toEqual(['Hello world\nitem']);
    expect(result.ditaXmlFragments.join('')).not.toContain('<');
  });

  it('honours context.preserveWhitespace even for a non-preserving tag', () => {
    const result = convertClipboardToDita(
      { html: '<p>Hello <b>world</b></p>' },
      ctx({ parentTag: 'p', preserveWhitespace: true }),
    );
    expect(result.ditaXmlFragments).toEqual(['Hello world']);
  });

  it('flattens blocks into valid inline nodes inside <title>', () => {
    const result = convertClipboardToDita(
      {
        html: '<p>Intro <strong>bold</strong></p><p>See <a href="https://example.com">docs</a></p>',
      },
      ctx({ parentTag: 'title' }),
    );
    const xml = result.ditaXmlFragments.join('');
    expect(xml).not.toContain('<p>');
    expect(xml).toContain('<b>bold</b>');
    expect(xml).toContain('<xref href="https://example.com" format="html" scope="external">docs</xref>');
    expect(checkXmlWellFormed(`<title>${xml}</title>`).ok).toBe(true);
  });

  it('emits <image> without <fig> in an inline context', () => {
    const result = convertClipboardToDita(
      { html: '<img src="data:image/png;base64,AAAA" alt="shot">' },
      ctx({ parentTag: 'title' }),
    );
    const xml = result.ditaXmlFragments.join('');
    expect(xml).toContain('<image href="__SMART_PASTE_IMG_1__"');
    expect(xml).not.toContain('<fig>');
    expect(result.images[0]?.placement).toBe('inline');
  });

  it('groups heading + body into <section> in a block container', () => {
    const result = convertClipboardToDita(
      { html: '<h2>Overview</h2><p>Body text</p><h2>Details</h2><p>More</p>' },
      CONBODY,
    );
    expect(result.ditaXmlFragments).toEqual([
      '<section><title>Overview</title><p>Body text</p></section>',
      '<section><title>Details</title><p>More</p></section>',
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('downgrades headings to <p><b> with a warning where <section> is not allowed', () => {
    const result = convertClipboardToDita(
      { html: '<h3>Overview</h3><p>Body</p>' },
      ctx({ parentTag: 'li' }),
    );
    expect(result.ditaXmlFragments).toEqual(['<p><b>Overview</b></p>', '<p>Body</p>']);
    expect(result.warnings.map((w) => w.code)).toContain('section-downgraded');
  });

  it('downgrades headings inside <entry>', () => {
    const result = convertClipboardToDita(
      { html: '<h2>Cell heading</h2>' },
      ctx({ parentTag: 'entry' }),
    );
    expect(result.ditaXmlFragments).toEqual(['<p><b>Cell heading</b></p>']);
    expect(result.warnings.map((w) => w.code)).toContain('section-downgraded');
  });

  it('emits <codeblock> with outputclass language and verbatim whitespace', () => {
    const result = convertClipboardToDita(
      { html: '<pre><code class="language-python">if x:\n    pass</code></pre>' },
      CONBODY,
    );
    expect(result.ditaXmlFragments).toEqual([
      '<codeblock outputclass="language-python">if x:\n    pass</codeblock>',
    ]);
    expect(result.stats.codeblocks).toBe(1);
  });

  it('emits external links as format="html" scope="external" and mailto as scope="external"', () => {
    const result = convertClipboardToDita(
      {
        html: '<p><a href="https://example.com/a">web</a> and <a href="mailto:a@b.c">mail</a> and <a href="#local">local</a></p>',
      },
      CONBODY,
    );
    const xml = result.ditaXmlFragments.join('');
    expect(xml).toContain('<xref href="https://example.com/a" format="html" scope="external">web</xref>');
    expect(xml).toContain('<xref href="mailto:a@b.c" scope="external">mail</xref>');
    expect(xml).toContain('<xref href="#local">local</xref>');
  });

  it('escapes XML-hostile text and attributes', () => {
    const result = convertClipboardToDita(
      { html: '<p>a &lt; b &amp; c &gt; d</p><p><a href="https://x.test/?a=1&amp;b=2">link</a></p>' },
      CONBODY,
    );
    const xml = result.ditaXmlFragments.join('');
    expect(xml).toContain('a &lt; b &amp; c &gt; d');
    for (const fragment of result.ditaXmlFragments) {
      expect(checkXmlWellFormed(fragment).ok).toBe(true);
    }
  });

  it('forcePlainText returns raw escaped text with sourceKind plain', () => {
    const result = convertClipboardToDita(
      { html: '<p>ignored</p>', plainText: 'a < b', forcePlainText: true },
      CONBODY,
    );
    expect(result.sourceKind).toBe('plain');
    expect(result.ditaXmlFragments).toEqual(['a &lt; b']);
  });

  it('leaves plain prose alone (sourceKind plain, single paragraph)', () => {
    const result = convertClipboardToDita({ plainText: 'Just a sentence.' }, CONBODY);
    expect(result.sourceKind).toBe('plain');
    expect(result.ditaXmlFragments).toEqual(['<p>Just a sentence.</p>']);
  });

  it('detects markdown only when the heuristic fires', () => {
    const md = convertClipboardToDita({ plainText: '# Title\n\nBody' }, CONBODY);
    expect(md.sourceKind).toBe('markdown');
    expect(md.ditaXmlFragments[0]).toBe('<section><title>Title</title><p>Body</p></section>');
  });

  it('returns an empty result for an empty clipboard', () => {
    const result = convertClipboardToDita({}, CONBODY);
    expect(result.ditaXmlFragments).toEqual([]);
    expect(result.images).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Block promotion out of inline-only containers                              */
/* -------------------------------------------------------------------------- */

/** The exact payload from the user's bug report (heading + paragraph + list + GFM table). */
const ESCALATION_MD = `## 告警升级流程

发生 P1 告警时请按以下步骤处理：

1. 确认生产监控面板中告警持续超过 **3 分钟**。
2. 联系当班工程师并执行 \`kubectl get pods -n prod\` 排查异常实例。

| 阶段 | 责任人 | 处理时限 |
| --- | --- | --- |
| 发现 | 值班工程师 | 5 分钟 |
| 响应 | 当班工程师 | 15 分钟 |
| 复盘 | 技术负责人 | 3 个工作日 |`;

const ESCALATION_HTML = `<h2>告警升级流程</h2>
<p>发生 P1 告警时请按以下步骤处理：</p>
<ol><li>确认生产监控面板中告警持续超过 <strong>3 分钟</strong>。</li><li>联系当班工程师并执行 <code>kubectl get pods -n prod</code> 排查异常实例。</li></ol>
<table><thead><tr><th>阶段</th><th>责任人</th><th>处理时限</th></tr></thead><tbody><tr><td>发现</td><td>值班工程师</td><td>5 分钟</td></tr><tr><td>响应</td><td>当班工程师</td><td>15 分钟</td></tr><tr><td>复盘</td><td>技术负责人</td><td>3 个工作日</td></tr></tbody></table>`;

/** Assert the payload became real blocks instead of one flattened `<p>`. */
function expectRealBlocks(result: { ditaXmlFragments: string[] }): string {
  const xml = result.ditaXmlFragments.join('');
  expect(xml).toContain('<ol>');
  expect(xml).toContain('<b>3 分钟</b>');
  expect(xml).toContain('<codeph>kubectl get pods -n prod</codeph>');
  expect(xml).toContain('<table>');
  expect(xml).toContain('<tgroup cols="3">');
  expect(xml).toContain('<colspec colnum="1" colname="c1"/>');
  expect(xml).toContain('<thead>');
  expect(xml).toContain('<tbody>');
  // The old bug flattened everything into one inline run joined by `·` separators.
  expect(xml).not.toContain('·');
  return xml;
}

describe('convertClipboardToDita — block promotion out of <p>', () => {
  it('promotes a markdown payload pasted in <p> inside <conbody> to real blocks', () => {
    const result = convertClipboardToDita(
      { plainText: ESCALATION_MD },
      ctx({
        parentTag: 'p',
        ancestorTags: ['p', 'conbody', 'concept'],
        topicRootTag: 'concept',
        siblingTagsBefore: ['p'],
        siblingTagsAfter: ['p'],
      }),
    );
    expect(result.insertion).toBe('block');
    expect(result.promotion).toBe('block-container');
    expect(result.sourceKind).toBe('markdown');
    // `<conbody>` is `((body.cnt)*, (section | example | conbodydiv)*)`, so a `<section>` may not sit
    // in front of the trailing `<p>`: the heading downgrades, the list and table stay real blocks.
    const xml = expectRealBlocks(result);
    expect(xml).toContain('<p><b>告警升级流程</b></p>');
    expect(xml).not.toContain('<section>');
    expect(xml).toContain('<p>发生 P1 告警时请按以下步骤处理：</p>');
    expect(result.warnings.map((w) => w.code)).toContain('section-downgraded');
    for (const fragment of result.ditaXmlFragments) {
      expect(checkXmlWellFormed(fragment).ok).toBe(true);
    }
  });

  it('emits a real <section> when the paragraph is the last block of <conbody>', () => {
    const result = convertClipboardToDita(
      { plainText: ESCALATION_MD },
      ctx({
        parentTag: 'p',
        ancestorTags: ['p', 'conbody', 'concept'],
        topicRootTag: 'concept',
        siblingTagsBefore: ['p'],
        siblingTagsAfter: [],
      }),
    );
    const xml = expectRealBlocks(result);
    expect(xml).toContain('<section><title>告警升级流程</title>');
    expect(result.warnings).toEqual([]);
  });

  it('promotes a markdown payload pasted in <p> inside <body>', () => {
    const result = convertClipboardToDita(
      { plainText: ESCALATION_MD },
      ctx({ parentTag: 'p', ancestorTags: ['p', 'body', 'topic'] }),
    );
    expect(result.insertion).toBe('block');
    const xml = expectRealBlocks(result);
    expect(xml).toContain('<section><title>告警升级流程</title>');
  });

  it('promotes a rich HTML payload pasted in <p> inside <conbody>', () => {
    const result = convertClipboardToDita(
      { html: ESCALATION_HTML },
      ctx({
        parentTag: 'p',
        ancestorTags: ['p', 'conbody', 'concept'],
        topicRootTag: 'concept',
      }),
    );
    expect(result.insertion).toBe('block');
    expect(result.promotion).toBe('block-container');
    const xml = expectRealBlocks(result);
    expect(xml).toContain('<section><title>告警升级流程</title>');
  });

  it('keeps a single inline paragraph inline inside <p>', () => {
    const result = convertClipboardToDita(
      { html: '<p><strong>hello</strong> <a href="https://example.com">docs</a></p>' },
      ctx({ parentTag: 'p', ancestorTags: ['p', 'conbody', 'concept'], topicRootTag: 'concept' }),
    );
    expect(result.insertion).toBe('inline');
    expect(result.promotion).toBeUndefined();
    expect(result.ditaXmlFragments).toEqual([
      '<b>hello</b> <xref href="https://example.com" format="html" scope="external">docs</xref>',
    ]);
  });

  it('stays inline for a bare <p> with no enclosing block container', () => {
    const result = convertClipboardToDita(
      { plainText: ESCALATION_MD },
      ctx({ parentTag: 'p', ancestorTags: ['p'], siblingTagsBefore: [] }),
    );
    expect(result.insertion).toBe('inline');
    expect(result.promotion).toBeUndefined();
  });

  it('promotes inside a list item paragraph to that <li>', () => {
    const result = convertClipboardToDita(
      { html: '<h3>Steps</h3><ul><li>one</li></ul>' },
      ctx({ parentTag: 'p', ancestorTags: ['p', 'li', 'ul', 'body', 'topic'] }),
    );
    expect(result.insertion).toBe('block');
    expect(result.ditaXmlFragments.join('')).toContain('<ul><li>one</li></ul>');
    expect(result.ditaXmlFragments.join('')).toContain('<p><b>Steps</b></p>');
  });
});

describe('convertClipboardToDita — block promotion out of <step><cmd>', () => {
  const taskCtx: SmartPasteContext = {
    ...ctx({
      parentTag: 'cmd',
      ancestorTags: ['cmd', 'step', 'steps', 'taskbody', 'task'],
      topicRootTag: 'task',
    }),
  };

  it('emits <step><cmd>…</cmd></step> siblings for a list pasted in an empty <cmd>', () => {
    const result = convertClipboardToDita(
      { html: '<ol><li>先确认告警</li><li>再联系工程师</li></ol>' },
      taskCtx,
    );
    expect(result.insertion).toBe('block');
    expect(result.promotion).toBe('steps');
    expect(result.ditaXmlFragments).toEqual([
      '<step><cmd>先确认告警</cmd></step>',
      '<step><cmd>再联系工程师</cmd></step>',
    ]);
  });

  it('keeps a single inline sentence inline inside <cmd>', () => {
    const result = convertClipboardToDita(
      { html: '<p>重启 <codeph>nginx</codeph> 服务。</p>' },
      taskCtx,
    );
    expect(result.insertion).toBe('inline');
    expect(result.promotion).toBeUndefined();
    // `<cmd>` only accepts `cmd`-safe inline tags, so `<codeph>` degrades to its text (unchanged
    // pre-existing emitter behaviour); what matters is that nothing becomes a block.
    expect(result.ditaXmlFragments).toEqual(['重启 nginx 服务。']);
  });

  it('handles <steps-unordered> ancestors too', () => {
    const result = convertClipboardToDita(
      { html: '<ul><li>one</li><li>two</li></ul>' },
      ctx({
        parentTag: 'cmd',
        ancestorTags: ['cmd', 'step', 'steps-unordered', 'taskbody', 'task'],
        topicRootTag: 'task',
      }),
    );
    expect(result.promotion).toBe('steps');
    expect(result.ditaXmlFragments).toHaveLength(2);
  });
});

/* -------------------------------------------------------------------------- */
/* Images                                                                      */
/* -------------------------------------------------------------------------- */

describe('convertClipboardToDita — images', () => {
  const dataUri = 'data:image/png;base64,iVBORw0KGgo=';

  it('records a data-URI placeholder wrapped in <fig> in a block context', () => {
    const result = convertClipboardToDita({ html: `<img src="${dataUri}" alt="shot">` }, CONBODY);
    expect(result.images).toHaveLength(1);
    const image = result.images[0]!;
    expect(image.placeholderId).toBe('__SMART_PASTE_IMG_1__');
    expect(image.sourceKind).toBe('data-uri');
    expect(image.mimeType).toBe('image/png');
    expect(image.alt).toBe('shot');
    expect(image.placement).toBe('break');
    expect(result.ditaXmlFragments[0]).toBe(
      '<fig><image href="__SMART_PASTE_IMG_1__" placement="break"><alt>shot</alt></image></fig>',
    );
  });

  it('counts an `<img>` nested inside a paragraph as an image (inline image regression)', () => {
    const result = convertClipboardToDita(
      { html: `<p>Topology <img src="${dataUri}" alt="topology"> is healthy</p>` },
      CONBODY,
    );
    // The image is hosted inline, so the block tree has a paragraph with an inline image run —
    // `countStats()` used to only look at block-level `image` nodes and reported 0.
    expect(result.images).toHaveLength(1);
    expect(result.stats.images).toBe(1);
    expect(result.stats.paragraphs).toBe(1);
    const fragment = result.ditaXmlFragments.join('');
    expect(fragment).toBe(
      '<p>Topology <image href="__SMART_PASTE_IMG_1__"><alt>topology</alt></image> is healthy</p>',
    );
  });

  it('counts inline images inside list items and table cells', () => {
    const list = convertClipboardToDita(
      { html: `<ul><li>Node <img src="${dataUri}" alt="a"></li></ul>` },
      CONBODY,
    );
    expect(list.stats.images).toBe(1);

    const table = convertClipboardToDita(
      { html: `<table><tbody><tr><td><p><img src="${dataUri}" alt="b"></p></td></tr></tbody></table>` },
      CONBODY,
    );
    expect(table.stats.images).toBe(1);
  });

  it('replaces placeholders with resolved hrefs', () => {
    const result = convertClipboardToDita(
      { html: `<p>a</p><img src="${dataUri}">` },
      CONBODY,
    );
    const resolved = replaceSmartPasteImagePlaceholders(result.ditaXmlFragments, {
      __SMART_PASTE_IMG_1__: 'images/draft-1.png',
    });
    expect(resolved.join('')).toContain('href="images/draft-1.png"');
    expect(resolved.join('')).not.toContain('__SMART_PASTE_IMG_1__');
    // Idempotent / no-op for unrelated maps.
    expect(replaceSmartPasteImagePlaceholders(result.ditaXmlFragments, {})).toEqual(
      result.ditaXmlFragments,
    );
  });

  it('records a clipboard-file placeholder without a src', () => {
    const result = convertClipboardToDita(
      { clipboardImages: [{ mimeType: 'image/png', alt: 'clip' }] },
      CONBODY,
    );
    expect(result.sourceKind).toBe('image');
    expect(result.images[0]).toMatchObject({
      placeholderId: '__SMART_PASTE_IMG_1__',
      sourceKind: 'clipboard-file',
      src: '',
      mimeType: 'image/png',
      alt: 'clip',
    });
  });

  it('never fetches external images: emits scope="external" plus a warning', () => {
    const result = convertClipboardToDita(
      { html: '<img src="https://cdn.example.com/a.png" alt="remote">' },
      CONBODY,
    );
    expect(result.externalImageCount).toBe(1);
    expect(result.warnings).toEqual([{ code: 'external-image', detail: 'https://cdn.example.com/a.png' }]);
    expect(result.images).toEqual([]);
    expect(result.ditaXmlFragments[0]).toBe(
      '<fig><image href="https://cdn.example.com/a.png" scope="external" placement="break"><alt>remote</alt></image></fig>',
    );
  });

  it('numbers multiple placeholders sequentially', () => {
    const result = convertClipboardToDita(
      { html: `<img src="${dataUri}"><img src="${dataUri}">` },
      CONBODY,
    );
    expect(result.images.map((i) => i.placeholderId)).toEqual([
      '__SMART_PASTE_IMG_1__',
      '__SMART_PASTE_IMG_2__',
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Round-trip safety                                                           */
/* -------------------------------------------------------------------------- */

describe('smart paste fragments are well-formed and PM-convertible', () => {
  const html = `
<h2>Title</h2>
<p>Body with <b>bold</b>, <i>italic</i>, <code>code</code>, <a href="https://x.test">link</a>.</p>
<ul><li>one<ul><li>nested</li></ul></li><li>two</li></ul>
<ol><li>first</li></ol>
<pre><code class="language-sh">echo hi</code></pre>
<blockquote><p>quoted</p></blockquote>
<table><tbody><tr><td>a</td><td colspan="2">b</td></tr><tr><td>c</td><td>d</td><td>e</td></tr></tbody></table>
`;

  it('every fragment parses and converts to a schema-valid ProseMirror doc', () => {
    const result = convertClipboardToDita({ html }, BODY);
    expect(result.ditaXmlFragments.length).toBeGreaterThan(0);

    for (const fragment of result.ditaXmlFragments) {
      const wellFormed = checkXmlWellFormed(fragment);
      expect(wellFormed.ok, `not well formed: ${fragment}`).toBe(true);
      const pmDoc = pmDocFor(fragment, 'body');
      expect(pmDoc.childCount).toBe(1);
      expect(pmDoc.firstChild?.type.name).toBe('dita_body');
      let blockCount = 0;
      pmDoc.firstChild?.forEach(() => {
        blockCount += 1;
      });
      expect(blockCount).toBeGreaterThan(0);
    }
  });

  it('produces a valid CALS table inside the block list', () => {
    const result = convertClipboardToDita({ html }, BODY);
    const tableFragment = result.ditaXmlFragments.find((f) => f.includes('<table'));
    expect(tableFragment).toBeDefined();
    const model = parseCalsTgroup(firstElement(tableFragment!, '//tgroup'));
    expect(model.cols).toBe(3);
    expect(model.warnings).toEqual([]);
    expect(model.tbodyRows[0]!.cells[1]).toMatchObject({ colIndex: 1, colspan: 2, rowspan: 1 });
  });
});

/* -------------------------------------------------------------------------- */
/* ditaFragmentsToPmNodes                                                     */
/* -------------------------------------------------------------------------- */

describe('ditaFragmentsToPmNodes', () => {
  it('turns block fragments into schema-compliant ProseMirror nodes', () => {
    const nodes = ditaFragmentsToPmNodes(
      ['<p>Hello</p>', '<ul><li>a</li></ul>', '<codeblock>x &lt; y</codeblock>'],
      'block',
    );
    expect(nodes.map((node) => node.type.name)).toEqual([
      'dita_p',
      'dita_ul',
      'dita_codeblock',
    ]);
  });

  it('turns inline fragments into inline nodes', () => {
    const nodes = ditaFragmentsToPmNodes(['a <b>bold</b> and <codeph>code</codeph>'], 'inline');
    expect(nodes.length).toBeGreaterThan(1);
    expect(nodes.every((node) => node.isInline)).toBe(true);
  });

  it('wraps a bare-text block fragment in a paragraph', () => {
    const nodes = ditaFragmentsToPmNodes(['plain &amp; escaped'], 'block');
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.type.name).toBe('dita_p');
    expect(nodes[0]!.textContent).toBe('plain & escaped');
  });

  it('returns nothing for text insertion mode and for malformed input', () => {
    expect(ditaFragmentsToPmNodes(['text'], 'text')).toEqual([]);
    expect(ditaFragmentsToPmNodes(['<p>unclosed'], 'block')).toEqual([]);
    expect(ditaFragmentsToPmNodes([], 'block')).toEqual([]);
  });

  it('preserves CALS tables produced by the emitter', () => {
    const result = convertClipboardToDita(
      { html: '<table><tr><th colspan="2">H</th></tr><tr><td>a</td><td>b</td></tr></table>' },
      BODY,
    );
    const nodes = ditaFragmentsToPmNodes(result.ditaXmlFragments, result.insertion);
    expect(nodes.map((node) => node.type.name)).toContain('cals_table');
  });
});

/* -------------------------------------------------------------------------- */
/* Schema isolating boundaries                                                */
/* -------------------------------------------------------------------------- */

describe('schema isolating boundaries', () => {
  const ISOLATING_NODES = [
    'dita_section',
    'dita_example',
    'dita_refsyn',
    'dita_note',
    'dita_prolog',
    'dita_fig',
    'dita_codeblock',
    'dita_pre',
    'unknown_pre_block',
    'unknown_block',
    'dita_ul',
    'dita_ol',
    'dita_dl',
    'dita_steps',
    'dita_steps_unordered',
    'dita_steps_informal',
    'dita_prereq',
    'dita_context',
    'dita_result',
    'dita_postreq',
    'dita_tasktroubleshooting',
    'dita_related_links',
    'dita_simpletable',
    'dita_stentry',
    'cals_table',
    'cals_entry',
    'dita_troublebody',
    'dita_condition',
    'dita_troubleSolution',
    'dita_cause',
    'dita_remedy',
    'dita_glossdef',
    'dita_glossBody',
  ];

  it('marks structural containers and cards as isolating gap-cursor boundaries', () => {
    for (const name of ISOLATING_NODES) {
      const type = ditaSchema.nodes[name];
      expect(type, name).toBeDefined();
      expect(type!.spec.isolating, name).toBe(true);
    }
  });

  it('keeps paragraphs mergeable and the CDATA atom unselectable', () => {
    expect(ditaSchema.nodes.dita_p!.spec.isolating).toBeUndefined();
    expect(ditaSchema.nodes.xml_text_block!.spec.isolating).toBeUndefined();
    expect(ditaSchema.nodes.xml_cdata_inline!.spec.selectable).toBe(false);
  });

  /**
   * `prosemirror-gapcursor`'s `GapCursor.valid()` only accepts a boundary when the adjacent node is
   * an atom, isolating, or flagged `createGapCursor`. Text blocks are deliberately *not* isolating
   * (Enter must split and Backspace must join `<p>`s), so they carry `createGapCursor` instead —
   * without it, clicking a between-block divider at `<p> ↔ <p>`, `<p> ↔ <section>` or after a
   * trailing `<p>` fell back to `Selection.near()` and jumped the caret inside the next tag.
   */
  const TEXTBLOCK_GAP_NODES = [
    'xml_text_block',
    'dita_p',
    'dita_title',
    'dita_shortdesc',
    'dita_navtitle',
    'dita_searchtitle',
    'dita_desc',
    'dita_dt',
    'dita_cmd',
    'dita_responsibleParty',
    'dita_glossterm',
    'dita_glossSurfaceForm',
    'dita_glossUsage',
    'dita_glossAcronym',
    'dita_glossAbbreviation',
    'dita_glossShortForm',
    'dita_glossSynonym',
    'dita_prophead',
    'dita_property',
  ];

  const NON_ISOLATING_WRAPPER_GAP_NODES = [
    'dita_p_block',
    'dita_li',
    'dita_step',
    'dita_substep',
    'dita_choice',
    'dita_dd',
    'dita_info',
    'dita_stepxmp',
    'dita_stepresult',
    'dita_dlentry',
    'dita_abstract',
    'dita_bodydiv',
    'dita_conbodydiv',
    'dita_sectiondiv',
    'dita_refbodydiv',
    'dita_linklist',
    'dita_linkpool',
    'dita_linkinfo',
    'dita_link',
    'dita_glossAlt',
    'dita_steptroubleshooting',
    'dita_tutorialinfo',
    'dita_itemgroup',
    'dita_choicetable',
  ];

  /** `createGapCursor` is a documented `prosemirror-gapcursor` flag missing from `NodeSpec`. */
  const createGapCursorOf = (name: string): boolean | undefined =>
    (ditaSchema.nodes[name]!.spec as { createGapCursor?: boolean }).createGapCursor;

  it('allows a gap cursor beside every text block without making it isolating', () => {
    for (const name of TEXTBLOCK_GAP_NODES) {
      expect(ditaSchema.nodes[name], name).toBeDefined();
      expect(createGapCursorOf(name), name).toBe(true);
    }
    // The merge contract must survive: `<p>` and mixed-content text still split/join on Enter and
    // Backspace, so neither may become isolating.
    expect(ditaSchema.nodes.dita_p!.spec.isolating).toBeUndefined();
    expect(ditaSchema.nodes.xml_text_block!.spec.isolating).toBeUndefined();
  });

  it('allows a gap cursor beside non-isolating block wrappers', () => {
    for (const name of NON_ISOLATING_WRAPPER_GAP_NODES) {
      expect(ditaSchema.nodes[name], name).toBeDefined();
      expect(createGapCursorOf(name), name).toBe(true);
    }
    // `<li>`/`<step>`/… stay non-isolating so list items keep merging on Backspace.
    expect(ditaSchema.nodes.dita_li!.spec.isolating).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* Container-gap paste (GapCursor directly inside a block container)          */
/* -------------------------------------------------------------------------- */

const UL_GAP = ctx({
  parentTag: 'ul',
  ancestorTags: ['topic', 'body', 'ul'],
  inContainerGap: true,
});
const OL_GAP = ctx({
  parentTag: 'ol',
  ancestorTags: ['topic', 'body', 'ol'],
  inContainerGap: true,
});
const DL_GAP = ctx({
  parentTag: 'dl',
  ancestorTags: ['topic', 'body', 'dl'],
  inContainerGap: true,
});
const FIG_GAP = ctx({
  parentTag: 'fig',
  ancestorTags: ['topic', 'body', 'fig'],
  inContainerGap: true,
});
const TASKBODY_GAP = ctx({
  parentTag: 'taskbody',
  ancestorTags: ['task', 'taskbody'],
  topicRootTag: 'task',
  inContainerGap: true,
});
const TOPIC_ROOT_GAP = ctx({
  parentTag: 'topic',
  ancestorTags: ['topic'],
  inContainerGap: true,
});
const FIG_IMAGE_HTML = '<p>Caption</p>';

describe('convertClipboardToDita — container gap emission', () => {
  it('wraps pasted blocks and expands pasted lists as <li> in a <ul> gap', () => {
    const result = convertClipboardToDita(
      { html: '<p>Intro</p><ul><li>a</li><li>b</li></ul>' },
      UL_GAP,
    );
    expect(result.insertion).toBe('block');
    expect(result.ditaXmlFragments).toEqual(['<li>Intro</li>', '<li>a</li>', '<li>b</li>']);
    for (const fragment of result.ditaXmlFragments) {
      expect(checkXmlWellFormed(fragment).ok).toBe(true);
    }
  });

  it('keeps the list form for a gap directly inside <ol>', () => {
    const result = convertClipboardToDita({ html: '<ol><li>one</li><li>two</li></ol>' }, OL_GAP);
    expect(result.ditaXmlFragments).toEqual(['<li>one</li>', '<li>two</li>']);
  });

  it('wraps prose into <context> and lists into <steps> in a <taskbody> gap', () => {
    const result = convertClipboardToDita(
      { html: '<p>Intro</p><ol><li>one</li><li>two</li></ol>' },
      TASKBODY_GAP,
    );
    expect(result.insertion).toBe('block');
    expect(result.ditaXmlFragments).toEqual([
      '<context><p>Intro</p></context>',
      '<steps><step><cmd>one</cmd></step><step><cmd>two</cmd></step></steps>',
    ]);
  });

  it('uses <steps-unordered> for an unordered payload in a <taskbody> gap', () => {
    const result = convertClipboardToDita({ html: '<ul><li>alpha</li></ul>' }, TASKBODY_GAP);
    expect(result.ditaXmlFragments).toEqual([
      '<steps-unordered><step><cmd>alpha</cmd></step></steps-unordered>',
    ]);
  });

  it('falls back to <example> when a <taskbody> already has <steps>', () => {
    const result = convertClipboardToDita(
      { html: '<p>Note</p><ul><li>a</li></ul>' },
      ctx({
        parentTag: 'taskbody',
        ancestorTags: ['task', 'taskbody'],
        topicRootTag: 'task',
        siblingTagsBefore: ['steps'],
        inContainerGap: true,
      }),
    );
    expect(result.ditaXmlFragments).toEqual([
      '<example><p>Note</p></example>',
      '<postreq><ul><li>a</li></ul></postreq>',
    ]);
    expect(result.warnings.map((warning) => warning.code)).toContain('structure-adapted');
  });

  it('wraps blocks into <body> at a topic root gap', () => {
    const result = convertClipboardToDita({ plainText: 'Hello' }, TOPIC_ROOT_GAP);
    expect(result.ditaXmlFragments).toEqual(['<body><p>Hello</p></body>']);
    expect(result.promotion).toBeUndefined();
  });

  it('wraps blocks into the matching body wrapper for concept and task roots', () => {
    const concept = convertClipboardToDita(
      { plainText: 'Hello' },
      ctx({ parentTag: 'concept', ancestorTags: ['concept'], inContainerGap: true }),
    );
    expect(concept.ditaXmlFragments).toEqual(['<conbody><p>Hello</p></conbody>']);

    const task = convertClipboardToDita(
      { plainText: 'Hello' },
      ctx({
        parentTag: 'task',
        ancestorTags: ['task'],
        topicRootTag: 'task',
        inContainerGap: true,
      }),
    );
    expect(task.ditaXmlFragments).toEqual([
      '<taskbody><context><p>Hello</p></context></taskbody>',
    ]);
  });

  it('emits body children with a block-container promotion when the root already has a body', () => {
    const result = convertClipboardToDita(
      { plainText: 'Hello' },
      ctx({
        parentTag: 'topic',
        ancestorTags: ['topic'],
        siblingTagsBefore: ['title', 'shortdesc', 'body'],
        inContainerGap: true,
      }),
    );
    expect(result.ditaXmlFragments).toEqual(['<p>Hello</p>']);
    expect(result.promotion).toBe('block-container');
  });

  it('wraps a <dl> gap payload into <dlentry><dt>…</dt><dd>…</dd></dlentry>', () => {
    const result = convertClipboardToDita({ plainText: 'Term' }, DL_GAP);
    expect(result.ditaXmlFragments).toEqual(['<dlentry><dt>Term</dt><dd></dd></dlentry>']);
  });

  it('allows legal <p> and a bare block <image> in a <fig> gap without nesting <fig>', () => {
    const paragraph = convertClipboardToDita({ html: FIG_IMAGE_HTML }, FIG_GAP);
    expect(paragraph.ditaXmlFragments).toEqual(['<p>Caption</p>']);

    const image = convertClipboardToDita(
      { clipboardImages: [{ mimeType: 'image/png', alt: 'shot' }] },
      FIG_GAP,
    );
    expect(image.ditaXmlFragments).toEqual([
      '<image href="__SMART_PASTE_IMG_1__" placement="break"><alt>shot</alt></image>',
    ]);
    expect(image.ditaXmlFragments[0]).not.toContain('<fig>');
  });

  it('wraps prose into a <section> when <conbody> is past its block slot', () => {
    const result = convertClipboardToDita(
      { html: '<p>More text</p>' },
      ctx({
        parentTag: 'conbody',
        ancestorTags: ['concept', 'conbody'],
        siblingTagsBefore: ['section'],
        inContainerGap: true,
      }),
    );
    expect(result.ditaXmlFragments).toEqual(['<section><p>More text</p></section>']);
    expect(result.warnings.map((warning) => warning.code)).toContain('structure-adapted');
  });

  it('emits container gap fragments as matching ProseMirror nodes', () => {
    const cases: Array<{
      context: SmartPasteContext;
      target: string;
      input: { html?: string; plainText?: string };
      expected: string[];
    }> = [
      {
        context: UL_GAP,
        target: 'ul',
        input: { html: '<p>Intro</p><ol><li>one</li></ol>' },
        expected: ['dita_li', 'dita_li'],
      },
      {
        context: OL_GAP,
        target: 'ol',
        input: { html: '<ol><li>one</li><li>two</li></ol>' },
        expected: ['dita_li', 'dita_li'],
      },
      { context: DL_GAP, target: 'dl', input: { plainText: 'Term' }, expected: ['dita_dlentry'] },
      {
        context: TASKBODY_GAP,
        target: 'taskbody',
        input: { html: '<p>Intro</p><ol><li>one</li></ol>' },
        expected: ['dita_context', 'dita_steps'],
      },
      {
        context: TOPIC_ROOT_GAP,
        target: 'topic',
        input: { plainText: 'Hello' },
        expected: ['dita_body'],
      },
    ];
    for (const testCase of cases) {
      const result = convertClipboardToDita(testCase.input, testCase.context);
      const nodes = ditaFragmentsToPmNodes(
        result.ditaXmlFragments,
        result.insertion,
        testCase.target,
      );
      expect(nodes.map((node) => node.type.name), testCase.target).toEqual(testCase.expected);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* ditaFragmentsToPmNodes — target container scaffolds                        */
/* -------------------------------------------------------------------------- */

describe('ditaFragmentsToPmNodes — target container scaffolds', () => {
  it('parses <li>, <step> and <dlentry> fragments against their container', () => {
    expect(
      ditaFragmentsToPmNodes(['<li>a</li>', '<li>b</li>'], 'block', 'ul').map(
        (node) => node.type.name,
      ),
    ).toEqual(['dita_li', 'dita_li']);
    expect(
      ditaFragmentsToPmNodes(['<step><cmd>one</cmd></step>'], 'block', 'steps').map(
        (node) => node.type.name,
      ),
    ).toEqual(['dita_step']);
    expect(
      ditaFragmentsToPmNodes(
        ['<dlentry><dt>Term</dt><dd>Desc</dd></dlentry>'],
        'block',
        'dl',
      ).map((node) => node.type.name),
    ).toEqual(['dita_dlentry']);
  });

  it('parses body wrappers against their topic root', () => {
    expect(
      ditaFragmentsToPmNodes(['<body><p>x</p></body>'], 'block', 'topic').map(
        (node) => node.type.name,
      ),
    ).toEqual(['dita_body']);
    expect(
      ditaFragmentsToPmNodes(['<conbody><p>x</p></conbody>'], 'block', 'concept').map(
        (node) => node.type.name,
      ),
    ).toEqual(['dita_conbody']);
    expect(
      ditaFragmentsToPmNodes(['<taskbody><context><p>x</p></context></taskbody>'], 'block', 'task').map(
        (node) => node.type.name,
      ),
    ).toEqual(['dita_taskbody']);
  });

  it('wraps bare text in the target container’s legal child', () => {
    const nodes = ditaFragmentsToPmNodes(['plain &amp; escaped'], 'block', 'ul');
    expect(nodes.map((node) => node.type.name)).toEqual(['dita_li']);
    expect(nodes[0]!.textContent).toBe('plain & escaped');
  });

  it('still returns nothing for malformed fragments with a target container', () => {
    expect(ditaFragmentsToPmNodes(['<li>unclosed'], 'block', 'ul')).toEqual([]);
  });
});
