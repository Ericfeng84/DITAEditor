/**
 * Do-not-translate path rules — the matcher behind
 * `translation_links.options_json.doNotTranslatePaths`.
 *
 * Both `@dita/api` (automatic incremental translation candidate filtering) and `@dita/web`
 * (pending-document counts, settings preview) must agree byte-for-byte on which files a rule
 * excludes, so the logic lives here as pure, isomorphic TypeScript (no `node:*` imports).
 *
 * ## Normalisation
 *
 * Both the file path and the rule are normalised before comparison:
 * - trim surrounding whitespace;
 * - `\\` becomes `/` (POSIX separators);
 * - repeated `//` collapse to a single `/`;
 * - leading `./` and leading `/` are stripped (repeatedly, so `././legal/a.dita` works).
 *
 * A rule or path that normalises to the empty string never matches.
 *
 * ## Rule syntax
 *
 * 1. **Trailing `/` — directory rule.** `legal/` matches every file inside `legal/` at any
 *    depth (`legal/notice.dita`, `legal/sub/terms.dita`) and never a sibling prefix such as
 *    `legal-extra/a.dita`. It is equivalent to `legal/**`.
 * 2. **Trailing `/*` — everything under a directory.** `images/*` also matches every file
 *    inside `images/` at any depth (`images/logo.png`, `images/sub/logo.png`); it is likewise
 *    equivalent to `images/**`. Users write this form, so it must not be treated as a
 *    single-segment glob.
 * 3. **`**` — crosses path segments**, including zero segments. The rule `**` + `/draft/*.dita`
 *    matches `draft/a.dita` as well as `a/b/draft/c.dita`; a standalone `**` matches
 *    everything.
 * 4. **`*` — a single path segment.** In the middle of a rule it expands to `[^/]*`, so
 *    `topics/internal-*.dita` matches `topics/internal-a.dita` but not
 *    `topics/sub/internal-a.dita`.
 * 5. **Literal rule** (no trailing `/`, no `*`) is an exact, case-sensitive path match:
 *    `legal/notice.dita` matches only that file.
 *
 * Matching is always anchored to the whole normalised path (no prefix/suffix leakage) and is
 * case-sensitive, exactly like a POSIX file system.
 */

/** Compiled-regex cache keyed by the normalised rule; bounded to avoid unbounded growth. */
const REGEXP_CACHE = new Map<string, RegExp>();
const REGEXP_CACHE_LIMIT = 512;

/** Collapse `//`, convert `\` and strip leading `./` / `/` so both sides compare alike. */
function normalizePath(value: string): string {
  let normalized = value.trim().replace(/\\/g, '/');
  if (normalized.length === 0) return '';
  normalized = normalized.replace(/\/{2,}/g, '/');
  for (;;) {
    if (normalized.startsWith('./')) {
      normalized = normalized.slice(2);
      continue;
    }
    if (normalized.startsWith('/')) {
      normalized = normalized.slice(1);
      continue;
    }
    break;
  }
  return normalized;
}

function escapeRegExpChar(ch: string): string {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

/** Translate one normalised rule into an anchored, case-sensitive regular expression. */
function compileRule(normalizedRule: string): RegExp {
  const cached = REGEXP_CACHE.get(normalizedRule);
  if (cached) return cached;

  // "directory/" and "directory/*" both mean "everything beneath directory" at any depth.
  let effective = normalizedRule;
  if (effective.endsWith('/')) {
    effective = `${effective.slice(0, -1)}/**`;
  } else if (effective.endsWith('/*')) {
    effective = `${effective.slice(0, -1)}**`;
  }

  let source = '';
  let index = 0;
  while (index < effective.length) {
    const ch = effective[index]!;
    if (ch === '*') {
      let starCount = 0;
      while (effective[index + starCount] === '*') starCount += 1;
      const afterStars = index + starCount;
      if (starCount >= 2) {
        if (effective[afterStars] === '/') {
          // `**/` also matches zero segments: `**/draft/*.dita` matches `draft/a.dita`.
          source += '(?:.*/)?';
          index = afterStars + 1;
        } else {
          source += '.*';
          index = afterStars;
        }
      } else {
        source += '[^/]*';
        index = afterStars;
      }
      continue;
    }
    source += escapeRegExpChar(ch);
    index += 1;
  }

  const compiled = new RegExp(`^${source}$`);
  if (REGEXP_CACHE.size >= REGEXP_CACHE_LIMIT) REGEXP_CACHE.clear();
  REGEXP_CACHE.set(normalizedRule, compiled);
  return compiled;
}

function matchesNormalized(normalizedPath: string, normalizedRule: string): boolean {
  return compileRule(normalizedRule).test(normalizedPath);
}

/**
 * Test whether a single do-not-translate rule excludes a repository-relative file path.
 *
 * @param filePath Repo-relative file path (POSIX or Windows separators both accepted).
 * @param rule A rule from `translation_links.options_json.doNotTranslatePaths`.
 * @returns `true` when the rule excludes the file. Empty path or empty rule returns `false`.
 *
 * @example
 * matchesDoNotTranslateRule('legal/notice.dita', 'legal/'); // true
 * matchesDoNotTranslateRule('legal/sub/terms.dita', 'legal/'); // true
 * matchesDoNotTranslateRule('legal-extra/a.dita', 'legal/'); // false
 * matchesDoNotTranslateRule('images/sub/logo.png', 'images/*'); // true
 * matchesDoNotTranslateRule('topics/internal-a.dita', 'topics/internal-*.dita'); // true
 * matchesDoNotTranslateRule('draft/a.dita', '**\/draft/*.dita'); // true
 * matchesDoNotTranslateRule('a/b/draft/c.dita', '**\/draft/*.dita'); // true
 */
export function matchesDoNotTranslateRule(filePath: string, rule: string): boolean {
  const normalizedPath = normalizePath(filePath);
  const normalizedRule = normalizePath(rule);
  if (normalizedPath.length === 0 || normalizedRule.length === 0) return false;
  return matchesNormalized(normalizedPath, normalizedRule);
}

/**
 * Test whether any rule in a do-not-translate list excludes the file path.
 *
 * Blank or whitespace-only rules are ignored. An empty (or non-array) list never matches.
 *
 * @example
 * matchesAnyDoNotTranslateRule('legal/notice.dita', ['images/*', 'legal/']); // true
 * matchesAnyDoNotTranslateRule('topics/a.dita', []); // false
 */
export function matchesAnyDoNotTranslateRule(filePath: string, rules: readonly string[]): boolean {
  const normalizedPath = normalizePath(filePath);
  if (normalizedPath.length === 0 || !Array.isArray(rules) || rules.length === 0) return false;
  for (const rule of rules) {
    if (typeof rule !== 'string') continue;
    const normalizedRule = normalizePath(rule);
    if (normalizedRule.length === 0) continue;
    if (matchesNormalized(normalizedPath, normalizedRule)) return true;
  }
  return false;
}
