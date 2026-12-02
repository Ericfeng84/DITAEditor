import { describe, expect, it } from 'vitest';
import {
  matchesAnyDoNotTranslateRule,
  matchesDoNotTranslateRule,
} from '../src/translation/index.js';

describe('matchesDoNotTranslateRule — normalisation', () => {
  it('accepts Windows separators on both the path and the rule', () => {
    expect(matchesDoNotTranslateRule('legal\\notice.dita', 'legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/notice.dita', 'legal\\notice.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('legal\\sub\\terms.dita', 'legal\\')).toBe(true);
  });

  it('strips leading "./" and "/" from paths and rules', () => {
    expect(matchesDoNotTranslateRule('./legal/a.dita', 'legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('/legal/a.dita', 'legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('././legal/a.dita', 'legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/a.dita', './legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/a.dita', '/legal/a.dita')).toBe(true);
  });

  it('collapses duplicate slashes', () => {
    expect(matchesDoNotTranslateRule('legal//sub///a.dita', 'legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/a.dita', 'legal//a.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/a.dita', 'legal//')).toBe(true);
  });

  it('trims surrounding whitespace on both sides', () => {
    expect(matchesDoNotTranslateRule('  legal/a.dita  ', '  legal/  ')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/a.dita', '\tlegal/a.dita\n')).toBe(true);
  });

  it('returns false for an empty path or an empty rule', () => {
    expect(matchesDoNotTranslateRule('', 'legal/')).toBe(false);
    expect(matchesDoNotTranslateRule('   ', 'legal/')).toBe(false);
    expect(matchesDoNotTranslateRule('legal/a.dita', '')).toBe(false);
    expect(matchesDoNotTranslateRule('legal/a.dita', '   ')).toBe(false);
    expect(matchesDoNotTranslateRule('./', 'legal/')).toBe(false);
    expect(matchesDoNotTranslateRule('legal/a.dita', '/')).toBe(false);
  });
});

describe('matchesDoNotTranslateRule — literal rules', () => {
  it('matches one exact path only', () => {
    expect(matchesDoNotTranslateRule('legal/notice.dita', 'legal/notice.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/notice.dita', './legal/notice.dita')).toBe(true);
  });

  it('does not treat a literal path as a directory prefix', () => {
    expect(matchesDoNotTranslateRule('legal/notice.dita.bak', 'legal/notice.dita')).toBe(false);
    expect(matchesDoNotTranslateRule('legal/notice.dita/sub', 'legal/notice.dita')).toBe(false);
    expect(matchesDoNotTranslateRule('legal/notice.ditamap', 'legal/notice.dita')).toBe(false);
  });

  it('is case-sensitive', () => {
    expect(matchesDoNotTranslateRule('Legal/Notice.dita', 'legal/notice.dita')).toBe(false);
    expect(matchesDoNotTranslateRule('legal/notice.dita', 'Legal/notice.dita')).toBe(false);
  });
});

describe('matchesDoNotTranslateRule — trailing "/" directory rules', () => {
  it('matches files inside the directory at any depth', () => {
    expect(matchesDoNotTranslateRule('legal/notice.dita', 'legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/sub/terms.dita', 'legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('legal/a/b/c/deep.dita', 'legal/')).toBe(true);
  });

  it('matches nested directory rules', () => {
    expect(matchesDoNotTranslateRule('docs/legal/notice.dita', 'docs/legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('docs/legal/sub/terms.dita', 'docs/legal/')).toBe(true);
    expect(matchesDoNotTranslateRule('docs/public/notice.dita', 'docs/legal/')).toBe(false);
    expect(matchesDoNotTranslateRule('legal/notice.dita', 'docs/legal/')).toBe(false);
  });

  it('never matches a sibling prefix sharing the name', () => {
    expect(matchesDoNotTranslateRule('legal-extra/a.dita', 'legal/')).toBe(false);
    expect(matchesDoNotTranslateRule('legalx/a.dita', 'legal/')).toBe(false);
    expect(matchesDoNotTranslateRule('legal/a.dita', 'legal-extra/')).toBe(false);
  });

  it('does not match the bare directory name as a file', () => {
    expect(matchesDoNotTranslateRule('legal', 'legal/')).toBe(false);
  });

  it('does not match a directory name that only appears lower in the path', () => {
    expect(matchesDoNotTranslateRule('docs/legal/notice.dita', 'legal/')).toBe(false);
  });
});

describe('matchesDoNotTranslateRule — trailing "/*" rules', () => {
  it('matches every file under the directory, including nested ones', () => {
    expect(matchesDoNotTranslateRule('images/logo.png', 'images/*')).toBe(true);
    expect(matchesDoNotTranslateRule('images/sub/logo.png', 'images/*')).toBe(true);
    expect(matchesDoNotTranslateRule('images/a/b/c/logo.png', 'images/*')).toBe(true);
  });

  it('does not match siblings or a different directory', () => {
    expect(matchesDoNotTranslateRule('image/logo.png', 'images/*')).toBe(false);
    expect(matchesDoNotTranslateRule('images-extra/logo.png', 'images/*')).toBe(false);
    expect(matchesDoNotTranslateRule('other/images/logo.png', 'images/*')).toBe(false);
  });
});

describe('matchesDoNotTranslateRule — single "*" segments', () => {
  it('matches within one path segment', () => {
    expect(matchesDoNotTranslateRule('topics/internal-a.dita', 'topics/internal-*.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('topics/internal-.dita', 'topics/internal-*.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('topics/internal-2024-01.dita', 'topics/internal-*.dita')).toBe(
      true,
    );
  });

  it('does not cross a path separator', () => {
    expect(matchesDoNotTranslateRule('topics/sub/internal-a.dita', 'topics/internal-*.dita')).toBe(
      false,
    );
    expect(matchesDoNotTranslateRule('topics/internal-a.xml', 'topics/internal-*.dita')).toBe(false);
  });

  it('matches a single segment when the rule is exactly "*"', () => {
    expect(matchesDoNotTranslateRule('a.dita', '*')).toBe(true);
    expect(matchesDoNotTranslateRule('sub/a.dita', '*')).toBe(false);
  });
});

describe('matchesDoNotTranslateRule — "**" across segments', () => {
  it('matches zero or more leading segments', () => {
    expect(matchesDoNotTranslateRule('draft/a.dita', '**/draft/*.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('a/b/draft/c.dita', '**/draft/*.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('x/draft/y.dita', '**/draft/*.dita')).toBe(true);
  });

  it('does not match unrelated segment names or extensions', () => {
    expect(matchesDoNotTranslateRule('drafts/a.dita', '**/draft/*.dita')).toBe(false);
    expect(matchesDoNotTranslateRule('draft/a.xml', '**/draft/*.dita')).toBe(false);
    expect(matchesDoNotTranslateRule('draft/sub/a.dita', '**/draft/*.dita')).toBe(false);
  });

  it('matches in the middle of a rule', () => {
    expect(matchesDoNotTranslateRule('a/b.dita', 'a/**/b.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('a/x/b.dita', 'a/**/b.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('a/x/y/z/b.dita', 'a/**/b.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('x/a/b.dita', 'a/**/b.dita')).toBe(false);
  });

  it('matches any depth when the rule is "**"', () => {
    expect(matchesDoNotTranslateRule('a.dita', '**')).toBe(true);
    expect(matchesDoNotTranslateRule('a/b/c.dita', '**')).toBe(true);
  });

  it('supports "**/*.ext"', () => {
    expect(matchesDoNotTranslateRule('a.dita', '**/*.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('a/b/c.dita', '**/*.dita')).toBe(true);
    expect(matchesDoNotTranslateRule('a/b/c.xml', '**/*.dita')).toBe(false);
  });
});

describe('matchesAnyDoNotTranslateRule', () => {
  it('matches when any rule matches', () => {
    expect(matchesAnyDoNotTranslateRule('legal/notice.dita', ['images/*', 'legal/'])).toBe(true);
    expect(
      matchesAnyDoNotTranslateRule('topics/internal-a.dita', [
        'images/*',
        '**/draft/*.dita',
        'topics/internal-*.dita',
      ]),
    ).toBe(true);
  });

  it('returns false when no rule matches or the list is empty', () => {
    expect(matchesAnyDoNotTranslateRule('topics/a.dita', ['images/*', 'legal/'])).toBe(false);
    expect(matchesAnyDoNotTranslateRule('topics/a.dita', [])).toBe(false);
    expect(matchesAnyDoNotTranslateRule('', ['**'])).toBe(false);
  });

  it('ignores blank rules', () => {
    expect(matchesAnyDoNotTranslateRule('topics/a.dita', ['', '   ', 'legal/'])).toBe(false);
    expect(matchesAnyDoNotTranslateRule('legal/a.dita', ['', '   ', 'legal/'])).toBe(true);
  });

  it('normalises the path once for every rule', () => {
    expect(matchesAnyDoNotTranslateRule('./legal//sub/a.dita', ['nope/', 'legal/'])).toBe(true);
  });
});
