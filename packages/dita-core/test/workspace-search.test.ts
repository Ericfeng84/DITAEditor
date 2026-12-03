import { describe, expect, it } from 'vitest';
import {
  DitaSemanticIndex,
  planWorkspaceReplace,
  searchWorkspace,
  WorkspaceSearchError,
  extractXmlTextSegments,
  escapeXmlTextContent,
  compileWorkspaceGlob,
} from '../src/index.js';

function buildWorkspace(): Record<string, string> {
  return {
    'root.ditamap': `<?xml version="1.0" encoding="UTF-8"?>
<map id="root_map">
  <title>Root Map</title>
  <topicref href="topics/alpha.dita"/>
  <topicref href="topics/beta.dita"/>
  <keydef keys="prod" href="topics/alpha.dita"/>
</map>`,
    'topics/alpha.dita': `<?xml version="1.0" encoding="UTF-8"?>
<concept id="alpha"><title>Alpha Widget</title>
<conbody>
  <p id="p1" otherprops="Widget" class="note">The Widget &amp; gadget guide.</p>
  <codeblock>&lt;widget&gt;</codeblock>
</conbody></concept>`,
    'topics/beta.dita': `<?xml version="1.0" encoding="UTF-8"?>
<task id="beta"><title>Beta Task</title>
<!-- breakme -->
<taskbody><p>widget lowercase mention</p></taskbody></task>`,
    'topics/orphan.dita': `<?xml version="1.0" encoding="UTF-8"?>
<concept id="orphan"><title>Orphan Widget</title><conbody><p>nothing here</p></conbody></concept>`,
  };
}

function freshIndex(): DitaSemanticIndex {
  const index = new DitaSemanticIndex();
  index.loadFiles(buildWorkspace());
  return index;
}

describe('workspace search helpers', () => {
  it('lexically extracts XML text segments only', () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE concept [<!ENTITY foo "bar">]><!-- hidden --><concept id="c"><title>Visible</title><p a="attr">Text &amp; more</p><![CDATA[cdata text]]></concept>`;
    const segments = extractXmlTextSegments(xml);
    const joined = segments.map((segment) => segment.text).join('');

    expect(joined).toContain('Visible');
    expect(joined).toContain('Text &amp; more');
    expect(joined).toContain('cdata text');
    expect(joined).not.toContain('hidden');
    expect(joined).not.toContain('attr');
    expect(joined).not.toContain('ENTITY');
  });

  it('compiles POSIX globs with ** and ?', () => {
    expect(compileWorkspaceGlob('topics/**/*.dita').test('topics/a/b/c.dita')).toBe(true);
    expect(compileWorkspaceGlob('topics/*.dita').test('topics/a/b.dita')).toBe(false);
    expect(compileWorkspaceGlob('topics/?.dita').test('topics/a.dita')).toBe(true);
    expect(compileWorkspaceGlob('topics/?.dita').test('topics/ab.dita')).toBe(false);
    expect(compileWorkspaceGlob('a+b.dita').test('a+b.dita')).toBe(true);
  });

  it('escapes XML text content', () => {
    expect(escapeXmlTextContent('a & b < c > d')).toBe('a &amp; b &lt; c &gt; d');
  });
});

describe('searchWorkspace plain + regex', () => {
  it('searches case-insensitively by default and honours caseSensitive', () => {
    const index = freshIndex();
    const insensitive = searchWorkspace(index, { mode: 'plain', query: 'widget' });
    expect(insensitive.files.length).toBe(3);
    expect(insensitive.totalMatches).toBeGreaterThanOrEqual(5);

    const sensitive = searchWorkspace(index, { mode: 'plain', query: 'Widget', caseSensitive: true });
    expect(sensitive.files.map((group) => group.filePath).sort()).toEqual([
      'topics/alpha.dita',
      'topics/orphan.dita',
    ]);
  });

  it('textOnly matches XML text content but never attributes, tags or comments', () => {
    const index = freshIndex();
    const raw = searchWorkspace(index, { mode: 'plain', query: 'Widget', caseSensitive: true });
    const textOnly = searchWorkspace(index, { mode: 'plain', query: 'Widget', caseSensitive: true, textOnly: true });

    expect(textOnly.totalMatches).toBeLessThan(raw.totalMatches);
    const alphaRaw = raw.files.find((group) => group.filePath === 'topics/alpha.dita')!;
    const alphaText = textOnly.files.find((group) => group.filePath === 'topics/alpha.dita')!;
    expect(alphaRaw.matches.length).toBe(3);
    expect(alphaText.matches.length).toBe(2);

    // Tag names are not text.
    const tagSearch = searchWorkspace(index, { mode: 'plain', query: 'conbody', textOnly: true });
    expect(tagSearch.totalMatches).toBe(0);
  });

  it('reports line, column and in-line offsets', () => {
    const index = freshIndex();
    const result = searchWorkspace(index, { mode: 'plain', query: 'gadget', textOnly: true });
    const match = result.files[0]?.matches[0];
    expect(match).toBeDefined();
    expect(match!.line).toBeGreaterThan(1);
    expect(match!.column).toBeGreaterThan(1);
    expect(match!.lineText.slice(match!.matchStartInLine, match!.matchEndInLine)).toBe('gadget');
    expect(match!.id).toBe(
      `${match!.filePath}:${match!.startOffset}:${match!.endOffset}`,
    );
    expect(match!.replaceable).toBe(true);
  });

  it('supports regex with a zero-length guard and structured errors', () => {
    const index = freshIndex();
    const zeroLength = searchWorkspace(index, { mode: 'regex', query: 'w*', textOnly: true });
    expect(zeroLength.totalMatches).toBeGreaterThan(0);
    expect(zeroLength.files.every((group) => group.matches.every((match) => match.matchedText.length > 0))).toBe(true);

    expect(() => searchWorkspace(index, { mode: 'regex', query: '([a-z' })).toThrow(WorkspaceSearchError);
    try {
      searchWorkspace(index, { mode: 'regex', query: '([a-z' });
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceSearchError);
      expect((err as WorkspaceSearchError).code).toBe('invalid-regex');
    }

    expect(() => searchWorkspace(index, { mode: 'plain', query: '   ' })).toThrow(WorkspaceSearchError);
    expect(() => searchWorkspace(index, { mode: 'plain', query: 'x', pathGlob: '' })).toThrow(WorkspaceSearchError);
  });

  it('filters by glob, file kinds and topic types', () => {
    const index = freshIndex();

    const globbed = searchWorkspace(index, { mode: 'plain', query: 'e', pathGlob: 'topics/**/*.dita' });
    expect(globbed.files.every((group) => group.filePath.startsWith('topics/'))).toBe(true);

    const basenameGlob = searchWorkspace(index, { mode: 'plain', query: 'e', pathGlob: '*.dita' });
    expect(basenameGlob.files.every((group) => group.filePath.endsWith('.dita'))).toBe(true);

    const maps = searchWorkspace(index, { mode: 'plain', query: 'e', fileKinds: ['ditamap'] });
    expect(maps.files.map((group) => group.filePath)).toEqual(['root.ditamap']);
    expect(maps.files[0]?.fileKind).toBe('ditamap');

    const tasks = searchWorkspace(index, { mode: 'plain', query: 'e', topicTypes: ['task'] });
    expect(tasks.files.map((group) => group.filePath)).toEqual(['topics/beta.dita']);
    expect(tasks.files[0]?.rootTag).toBe('task');
  });

  it('filters by scope (current file and active Root Map closure)', () => {
    const index = freshIndex();

    const current = searchWorkspace(index, {
      mode: 'plain',
      query: 'widget',
      scope: 'current-file',
      currentFilePath: 'topics/beta.dita',
    });
    expect(current.files.map((group) => group.filePath)).toEqual(['topics/beta.dita']);

    const closure = searchWorkspace(index, {
      mode: 'plain',
      query: 'widget',
      scope: 'active-map-closure',
      rootMapPath: 'root.ditamap',
    });
    expect(closure.files.map((group) => group.filePath).sort()).toEqual([
      'topics/alpha.dita',
      'topics/beta.dita',
    ]);
  });


  it('honours whole-word matching for plain and regex modes', () => {
    const index = freshIndex();

    const beta = { scope: 'current-file' as const, currentFilePath: 'topics/beta.dita' };

    expect(searchWorkspace(index, { ...beta, mode: 'plain', query: 'wid', wholeWord: true }).totalMatches).toBe(0);
    expect(searchWorkspace(index, { ...beta, mode: 'plain', query: 'wid' }).totalMatches).toBe(1);
    expect(searchWorkspace(index, { ...beta, mode: 'plain', query: 'widget', wholeWord: true }).totalMatches).toBe(1);

    const regex = searchWorkspace(index, { ...beta, mode: 'regex', query: 'wid|widget', wholeWord: true });
    expect(regex.totalMatches).toBe(1);
    expect(regex.files[0]?.matches[0]?.matchedText).toBe('widget');
  });

  it('caps matches with maxMatches and flags truncation', () => {
    const index = freshIndex();
    const result = searchWorkspace(index, { mode: 'plain', query: 'e', maxMatches: 3 });
    expect(result.totalMatches).toBe(3);
    expect(result.truncated).toBe(true);
    expect(result.files.reduce((sum, group) => sum + group.matches.length, 0)).toBe(3);
  });
});

describe('searchWorkspace xpath + element-attr', () => {
  it('returns read-only structured xpath matches', () => {
    const index = freshIndex();
    const result = searchWorkspace(index, { mode: 'xpath', query: "//p[@id='p1']" });
    expect(result.totalMatches).toBe(1);
    const match = result.files[0]?.matches[0];
    expect(match?.tagName).toBe('p');
    expect(match?.replaceable).toBe(false);
    expect(match?.elementPath).toEqual([1, 0]);

    expect(() => searchWorkspace(index, { mode: 'xpath', query: '//*[' })).toThrow(WorkspaceSearchError);
    try {
      searchWorkspace(index, { mode: 'xpath', query: '//*[' });
    } catch (err) {
      expect((err as WorkspaceSearchError).code).toBe('invalid-xpath');
    }
  });


  it('reports attribute and text node xpath matches with source positions', () => {
    const index = freshIndex();

    const attrResult = searchWorkspace(index, { mode: 'xpath', query: '//p/@otherprops' });
    expect(attrResult.totalMatches).toBe(1);
    const attrMatch = attrResult.files[0]?.matches[0];
    expect(attrMatch?.attrName).toBe('otherprops');
    expect(attrMatch?.matchedText).toBe('Widget');
    expect(attrMatch?.line).toBeGreaterThan(1);
    expect(attrMatch?.replaceable).toBe(false);

    const textResult = searchWorkspace(index, { mode: 'xpath', query: "//p[@id='p1']/text()" });
    expect(textResult.totalMatches).toBe(1);
    const textMatch = textResult.files[0]?.matches[0];
    expect(textMatch?.tagName).toBe('p');
    expect(textMatch?.matchedText).toContain('Widget');
    expect(textMatch?.lineText).toContain('gadget');
  });

  it('filters elements by tag, attribute value and text', () => {
    const index = freshIndex();
    const result = searchWorkspace(index, {
      mode: 'element-attr',
      query: '',
      elementFilter: {
        tagName: 'p',
        attrName: 'otherprops',
        attrValue: 'Widget',
        attrValueMatch: 'exact',
      },
    });

    expect(result.totalMatches).toBe(1);
    const match = result.files[0]?.matches[0];
    expect(match?.filePath).toBe('topics/alpha.dita');
    expect(match?.matchedText).toBe('Widget');
    expect(match?.attrName).toBe('otherprops');
    expect(match?.replaceable).toBe(true);

    expect(() =>
      searchWorkspace(index, { mode: 'element-attr', query: '', elementFilter: {} }),
    ).toThrow(WorkspaceSearchError);
  });
});

describe('planWorkspaceReplace', () => {
  it('replaces plain text inside text nodes and escapes the replacement', () => {
    const index = freshIndex();
    const plan = planWorkspaceReplace(
      index,
      { mode: 'plain', query: 'gadget', textOnly: true },
      'A & B',
    );

    expect(plan.totalReplacements).toBe(1);
    expect(plan.wellFormed).toBe(true);
    const change = plan.files[0]!;
    expect(change.filePath).toBe('topics/alpha.dita');
    expect(change.afterXml).toContain('A &amp; B');
    expect(change.afterXml).not.toContain('gadget guide');
    expect(change.wellFormed).toBe(true);
  });

  it('rewrites an attribute in place while preserving attribute order', () => {
    const index = freshIndex();
    const plan = planWorkspaceReplace(
      index,
      {
        mode: 'element-attr',
        query: '',
        elementFilter: {
          tagName: 'p',
          attrName: 'otherprops',
          attrValue: 'Widget',
          attrValueMatch: 'exact',
        },
      },
      'Gadget',
    );

    expect(plan.wellFormed).toBe(true);
    const change = plan.files[0]!;
    expect(change.afterXml).toContain('<p id="p1" otherprops="Gadget" class="note">');
    expect(change.replacedMatchIds.length).toBe(1);
    expect(change.matchCount).toBe(1);
  });

  it('supports regex capture groups and selection by match id', () => {
    const index = freshIndex();
    const search = searchWorkspace(index, { mode: 'regex', query: 'gadget', textOnly: true });
    const targetId = search.files[0]!.matches[0]!.id;

    const plan = planWorkspaceReplace(
      index,
      { mode: 'regex', query: '(gad)(get)', textOnly: true },
      '$1-$2',
      [targetId],
    );

    expect(plan.totalReplacements).toBe(1);
    expect(plan.files[0]?.afterXml).toContain('gad-get');
    expect(plan.wellFormed).toBe(true);
  });


  it('marks and blocks replacements that would break XML well-formedness', () => {
    const index = freshIndex();
    const plan = planWorkspaceReplace(index, { mode: 'plain', query: 'breakme' }, 'x -- y');

    expect(plan.totalReplacements).toBe(1);
    const change = plan.files[0]!;
    expect(change.filePath).toBe('topics/beta.dita');
    expect(change.wellFormed).toBe(false);
    expect(change.xmlError).toBeDefined();
    expect(plan.wellFormed).toBe(false);
    expect(plan.warnings.join(' ')).toMatch(/malformed/i);
  });

  it('never applies an xpath plan as a replacement', () => {
    const index = freshIndex();
    const plan = planWorkspaceReplace(index, { mode: 'xpath', query: '//p' }, 'x');
    expect(plan.totalReplacements).toBe(0);
    expect(plan.files).toHaveLength(0);
    expect(plan.warnings.some((warning) => warning.includes('read-only'))).toBe(true);
  });
});
