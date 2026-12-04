/**
 * Pure isomorphic workspace search engine + XML-safe batch replacement planner
 * (Phase 23 · Stage 1).
 *
 * Four search modes (`plain`, `regex`, `xpath`, `element-attr`), POSIX glob / scope /
 * file-kind / topic-type filters, and a replacement planner whose every generated document
 * must pass `checkXmlWellFormed()` before it can be applied.
 *
 * Isomorphic: zero `node:*` imports, node-type checks use `node.nodeType` constants only.
 */

import type * as slimdom from 'slimdom';
import type { DitaFileKind } from '../map/path-utils.js';
import { classifyDitaFileKind, normalizePosixPath } from '../map/path-utils.js';
import { DITA_TOPIC_ROOT_TAGS } from '../model/dita-elements.js';
import { checkXmlWellFormed, getNodeSourceRange } from '../xml/parser.js';
import { evaluateXPathToNodes } from '../xml/xpath.js';
import { serializeXml } from '../xml/serializer.js';
import type { XmlParseError } from '../xml/types.js';
import { collectMapClosure, findElementByElementPath } from './reference-graph.js';
import type { DitaSemanticIndex } from './semantic-engine.js';

const ELEMENT_NODE = 1;
const ATTRIBUTE_NODE = 2;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;
const PROCESSING_INSTRUCTION_NODE = 7;
const COMMENT_NODE = 8;

export type WorkspaceSearchMode = 'plain' | 'regex' | 'xpath' | 'element-attr';
export type WorkspaceSearchScope = 'workspace' | 'active-map-closure' | 'current-file';

export type WorkspaceSearchErrorCode =
  | 'empty-query'
  | 'invalid-regex'
  | 'invalid-xpath'
  | 'invalid-query'
  | 'invalid-glob';

/** Structured, locale-neutral search failure surfaced to the API layer. */
export class WorkspaceSearchError extends Error {
  readonly code: WorkspaceSearchErrorCode;

  constructor(code: WorkspaceSearchErrorCode, message: string) {
    super(message);
    this.name = 'WorkspaceSearchError';
    this.code = code;
  }
}

export interface ElementAttrFilter {
  tagName?: string;
  attrName?: string;
  attrValue?: string;
  attrValueMatch?: 'contains' | 'exact' | 'regex';
  textContains?: string;
}

export interface WorkspaceSearchQuery {
  mode: WorkspaceSearchMode;
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  /** Plain/Regex only: when true, match only inside XML text nodes (skipping tags, attrs, comments, DOCTYPE). */
  textOnly?: boolean;
  elementFilter?: ElementAttrFilter;
  scope?: WorkspaceSearchScope;
  currentFilePath?: string | null;
  rootMapPath?: string | null;
  fileKinds?: ReadonlyArray<'topic' | 'ditamap' | 'ditaval'>;
  /**
   * Topic root tags to keep. `troubleshooting` / `glossentry` are Phase 25 Stage 1 topic
   * types; `topicTypeOf()` returns the literal root tag, so widening the union here is
   * what makes them filterable instead of silently matching nothing.
   */
  topicTypes?: ReadonlyArray<
    'concept' | 'task' | 'reference' | 'troubleshooting' | 'glossentry' | 'topic'
  >;
  pathGlob?: string;
  maxMatches?: number;
}

export interface WorkspaceSearchMatch {
  id: string;
  filePath: string;
  line: number;
  column: number;
  startOffset: number;
  endOffset: number;
  matchedText: string;
  lineText: string;
  matchStartInLine: number;
  matchEndInLine: number;
  tagName?: string;
  attrName?: string;
  elementPath?: number[];
  replaceable: boolean;
}

export interface WorkspaceSearchFileGroup {
  filePath: string;
  fileKind: DitaFileKind;
  title?: string;
  rootTag?: string;
  matches: WorkspaceSearchMatch[];
}

export interface WorkspaceSearchResult {
  mode: WorkspaceSearchMode;
  totalMatches: number;
  totalFiles: number;
  truncated: boolean;
  durationMs: number;
  files: WorkspaceSearchFileGroup[];
  warnings: string[];
}

export interface WorkspaceReplaceFilePlan {
  filePath: string;
  beforeXml: string;
  afterXml: string;
  matchCount: number;
  replacedMatchIds: string[];
  wellFormed: boolean;
  xmlError?: XmlParseError;
}

export interface WorkspaceReplacePlan {
  mode: WorkspaceSearchMode;
  replacement: string;
  totalReplacements: number;
  wellFormed: boolean;
  warnings: string[];
  files: WorkspaceReplaceFilePlan[];
}

export const DEFAULT_WORKSPACE_MAX_MATCHES = 2000;

// ---------------------------------------------------------------------------
// Position / lexical helpers
// ---------------------------------------------------------------------------

function buildLineStarts(xml: string): number[] {
  const starts = [0];
  for (let i = 0; i < xml.length; i++) {
    if (xml.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function offsetToLineColumn(lineStarts: readonly number[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStarts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: offset - lineStarts[low]! + 1 };
}

function lineBounds(
  lineStarts: readonly number[],
  line: number,
  length: number,
): { start: number; end: number } {
  const start = lineStarts[line - 1] ?? 0;
  const nextStart = lineStarts[line];
  const end = nextStart === undefined ? length : nextStart - 1;
  return { start, end: Math.min(end, length) };
}

interface TextSegment {
  start: number;
  end: number;
  text: string;
  /** CDATA payload: searchable text, but never auto-replaced (escaping would be literal there). */
  cdata?: boolean;
}

function findTagEnd(xml: string, from: number): number {
  let i = from;
  let quote: string | null = null;
  while (i < xml.length) {
    const ch = xml[i]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
    i++;
  }
  return -1;
}

function findDoctypeEnd(xml: string, from: number): number {
  let i = from;
  let depth = 0;
  let quote: string | null = null;
  while (i < xml.length) {
    const ch = xml[i]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth = Math.max(0, depth - 1);
    } else if (ch === '>' && depth === 0) {
      return i;
    }
    i++;
  }
  return -1;
}

/**
 * Lexically extract XML text segments (prolog, comments, CDATA, tags, DOCTYPE and PIs are
 * skipped) so `textOnly` search never matches markup or attribute values.
 */
export function extractXmlTextSegments(xml: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let i = 0;
  while (i < xml.length) {
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', i)) {
      const end = xml.indexOf(']]>', i + 9);
      if (end < 0) break;
      if (end > i + 9) {
        segments.push({ start: i + 9, end, text: xml.slice(i + 9, end), cdata: true });
      }
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<?', i)) {
      const end = xml.indexOf('?>', i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!DOCTYPE', i)) {
      const end = findDoctypeEnd(xml, i + 9);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (xml[i] === '<') {
      const end = findTagEnd(xml, i + 1);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    let next = xml.indexOf('<', i);
    if (next < 0) next = xml.length;
    if (next > i) {
      segments.push({ start: i, end: next, text: xml.slice(i, next) });
    }
    i = next;
  }
  return segments;
}

export function escapeXmlTextContent(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// Glob helper (POSIX, zero dependencies)
// ---------------------------------------------------------------------------

export function compileWorkspaceGlob(pattern: string): RegExp {
  const trimmed = pattern.trim();
  if (!trimmed) throw new WorkspaceSearchError('invalid-glob', 'Glob pattern must not be empty.');

  let out = '';
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    if (ch === '*') {
      if (trimmed[i + 1] === '*') {
        out += '.*';
        i += 2;
        if (trimmed[i] === '/') i++;
        continue;
      }
      out += '[^/]*';
      i++;
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i++;
      continue;
    }
    out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    i++;
  }

  try {
    return new RegExp(`^${out}$`);
  } catch (err) {
    throw new WorkspaceSearchError(
      'invalid-glob',
      err instanceof Error ? err.message : String(err),
    );
  }
}

function matchesGlob(pattern: RegExp, includeBasename: boolean, filePath: string): boolean {
  if (pattern.test(filePath)) return true;
  if (!includeBasename) return false;
  const base = filePath.slice(filePath.lastIndexOf('/') + 1);
  return pattern.test(base);
}

// ---------------------------------------------------------------------------
// Search implementation
// ---------------------------------------------------------------------------

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[A-Za-z0-9_]/.test(ch);
}

interface RawMatch {
  start: number;
  end: number;
  text: string;
}

function findMatchesInText(
  text: string,
  baseOffset: number,
  query: string,
  mode: 'plain' | 'regex',
  caseSensitive: boolean,
  wholeWord: boolean,
  regex: RegExp | null,
): RawMatch[] {
  const matches: RawMatch[] = [];

  if (mode === 'plain') {
    const needle = caseSensitive ? query : query.toLowerCase();
    const haystack = caseSensitive ? text : text.toLowerCase();
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, from);
      if (idx < 0) break;
      const end = idx + needle.length;
      if (!wholeWord || (!isWordChar(text[idx - 1]) && !isWordChar(text[end]))) {
        matches.push({ start: baseOffset + idx, end: baseOffset + end, text: text.slice(idx, end) });
      }
      from = idx + Math.max(1, needle.length);
    }
    return matches;
  }

  const re = regex;
  if (!re) return matches;
  re.lastIndex = 0;
  let guard = 0;
  while (guard < 1000000) {
    guard++;
    const exec = re.exec(text);
    if (!exec) break;
    const matched = exec[0] ?? '';
    if (matched.length === 0) {
      // Zero-length match guard: never loop forever, never emit an empty match.
      re.lastIndex = Math.max(re.lastIndex + 1, exec.index + 1);
      if (re.lastIndex > text.length) break;
      continue;
    }
    const start = exec.index;
    const end = start + matched.length;
    if (!wholeWord || (!isWordChar(text[start - 1]) && !isWordChar(text[end]))) {
      matches.push({ start: baseOffset + start, end: baseOffset + end, text: matched });
    }
    if (re.lastIndex <= start) re.lastIndex = start + 1;
  }
  return matches;
}

function elementPathOfNode(node: slimdom.Node): number[] {
  const path: number[] = [];
  let current: slimdom.Node | null = node;
  while (current && current.nodeType === ELEMENT_NODE) {
    const el = current as slimdom.Element;
    const parent: slimdom.Node | null = el.parentNode;
    if (!parent || parent.nodeType !== ELEMENT_NODE) break;
    let index = 0;
    for (const sibling of parent.childNodes) {
      if (sibling.nodeType !== ELEMENT_NODE) continue;
      if (sibling === el) break;
      index++;
    }
    path.unshift(index);
    current = parent;
  }
  return path;
}

function parentElementOf(node: slimdom.Node): slimdom.Element | null {
  let current: slimdom.Node | null = node;
  while (current) {
    if (current.nodeType === ELEMENT_NODE) return current as slimdom.Element;
    current = current.parentNode;
  }
  return null;
}

function collapse(value: string, maxLength = 200): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 1)}…` : normalized;
}

function matchLineInfo(
  xml: string,
  lineStarts: readonly number[],
  startOffset: number,
  endOffset: number,
): { line: number; column: number; lineText: string; matchStartInLine: number; matchEndInLine: number } {
  const { line, column } = offsetToLineColumn(lineStarts, startOffset);
  const bounds = lineBounds(lineStarts, line, xml.length);
  const lineText = xml.slice(bounds.start, bounds.end).replace(/\r$/, '');
  const matchStartInLine = Math.max(0, startOffset - bounds.start);
  const matchEndInLine = Math.min(lineText.length, Math.max(matchStartInLine, endOffset - bounds.start));
  return { line, column, lineText, matchStartInLine, matchEndInLine };
}

function makeFileMatch(
  filePath: string,
  xml: string,
  lineStarts: readonly number[],
  startOffset: number,
  endOffset: number,
  matchedText: string,
  extra: Partial<WorkspaceSearchMatch> = {},
): WorkspaceSearchMatch {
  const info = matchLineInfo(xml, lineStarts, startOffset, endOffset);
  const idSuffix = extra.attrName ?? '';
  return {
    id: `${filePath}:${startOffset}:${endOffset}${idSuffix ? `:${idSuffix}` : ''}`,
    filePath,
    line: info.line,
    column: info.column,
    startOffset,
    endOffset,
    matchedText,
    lineText: info.lineText,
    matchStartInLine: info.matchStartInLine,
    matchEndInLine: info.matchEndInLine,
    replaceable: true,
    ...extra,
  };
}

function nodeSourceOffsets(
  node: slimdom.Node,
  xmlLength: number,
): { start: number; end: number } {
  let range = getNodeSourceRange(node);
  if (node.nodeType === ATTRIBUTE_NODE) {
    const owner = (node as slimdom.Attr).ownerElement;
    if (owner) range = getNodeSourceRange(owner);
  }
  const start = range.open?.start ?? 0;
  const end = range.close?.end ?? range.open?.end ?? start;
  return { start: Math.max(0, Math.min(start, xmlLength)), end: Math.max(start, Math.min(end, xmlLength)) };
}

function topicTypeOf(index: DitaSemanticIndex, filePath: string): string | undefined {
  const rootTag =
    index.getTopicIndex(filePath)?.rootTag ?? index.getParsedDoc(filePath)?.document.documentElement?.tagName;
  if (!rootTag) return undefined;
  return rootTag === 'dita' ? 'topic' : rootTag;
}

function resolveFileSet(
  index: DitaSemanticIndex,
  query: WorkspaceSearchQuery,
): string[] {
  let filePaths = index.getFilePaths();

  if (query.fileKinds && query.fileKinds.length > 0) {
    const allowed = new Set<string>(query.fileKinds);
    filePaths = filePaths.filter((filePath) => allowed.has(classifyDitaFileKind(filePath)));
  }

  if (query.topicTypes && query.topicTypes.length > 0) {
    const allowed = new Set<string>(query.topicTypes);
    filePaths = filePaths.filter((filePath) => {
      const kind = classifyDitaFileKind(filePath);
      if (kind !== 'topic') return false;
      const topicType = topicTypeOf(index, filePath);
      return topicType !== undefined && allowed.has(topicType);
    });
  }

  if (query.pathGlob !== undefined) {
    const regex = compileWorkspaceGlob(query.pathGlob);
    const includeBasename = !query.pathGlob.includes('/');
    filePaths = filePaths.filter((filePath) => matchesGlob(regex, includeBasename, filePath));
  }

  const scope = query.scope ?? 'workspace';
  if (scope === 'current-file') {
    const current = query.currentFilePath ? normalizePosixPath(query.currentFilePath) : '';
    filePaths = filePaths.filter((filePath) => filePath === current);
  } else if (scope === 'active-map-closure') {
    const rootMap = query.rootMapPath ? normalizePosixPath(query.rootMapPath) : '';
    if (rootMap && index.hasFile(rootMap)) {
      const closure = collectMapClosure(index.getReferenceGraph(), rootMap);
      for (const topic of index.getKeyspace(rootMap).referencedTopics) {
        closure.add(normalizePosixPath(topic));
      }
      filePaths = filePaths.filter((filePath) => closure.has(filePath));
    }
  }

  return filePaths.sort();
}

function buildRegex(query: WorkspaceSearchQuery): RegExp {
  const flags = `${query.caseSensitive ? '' : 'i'}g`;
  // Anchor whole-word regexes with lookarounds so backtracking still finds the longest alternative.
  const source = query.wholeWord
    ? `(?<![A-Za-z0-9_])(?:${query.query})(?![A-Za-z0-9_])`
    : query.query;
  try {
    return new RegExp(source, flags);
  } catch (err) {
    throw new WorkspaceSearchError(
      'invalid-regex',
      err instanceof Error ? err.message : String(err),
    );
  }
}

function validateQuery(query: WorkspaceSearchQuery): void {
  if (!query || typeof query !== 'object') {
    throw new WorkspaceSearchError('invalid-query', 'A search query object is required.');
  }
  if (query.mode !== 'plain' && query.mode !== 'regex' && query.mode !== 'xpath' && query.mode !== 'element-attr') {
    throw new WorkspaceSearchError('invalid-query', `Unsupported search mode: ${String(query.mode)}`);
  }
  if (query.mode === 'element-attr') {
    const filter = query.elementFilter ?? {};
    const hasCondition = Boolean(
      filter.tagName || filter.attrName || filter.attrValue || filter.textContains,
    );
    if (!hasCondition) {
      throw new WorkspaceSearchError(
        'invalid-query',
        'element-attr mode requires at least one element filter condition.',
      );
    }
    if (!query.query) query.query = '';
  } else if (!query.query || !query.query.trim()) {
    throw new WorkspaceSearchError('empty-query', 'Search query must not be empty.');
  }
}

function elementMatchesFilter(el: slimdom.Element, filter: ElementAttrFilter): boolean {
  if (filter.tagName && filter.tagName !== '*' && el.tagName !== filter.tagName) return false;

  if (filter.attrName) {
    const value = el.getAttribute(filter.attrName);
    if (value === null) return false;
    if (filter.attrValue !== undefined && filter.attrValue !== '') {
      const mode = filter.attrValueMatch ?? 'contains';
      if (mode === 'exact') {
        if (value !== filter.attrValue) return false;
      } else if (mode === 'regex') {
        let re: RegExp;
        try {
          re = new RegExp(filter.attrValue);
        } catch (err) {
          throw new WorkspaceSearchError(
            'invalid-regex',
            err instanceof Error ? err.message : String(err),
          );
        }
        if (!re.test(value)) return false;
      } else if (!value.includes(filter.attrValue)) {
        return false;
      }
    }
  } else if (filter.attrValue !== undefined && filter.attrValue !== '') {
    // No explicit attribute: any attribute value may satisfy the filter.
    const mode = filter.attrValueMatch ?? 'contains';
    let found = false;
    for (const attr of el.attributes) {
      if (mode === 'exact' ? attr.value === filter.attrValue : attr.value.includes(filter.attrValue)) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }

  if (filter.textContains && !collapse(el.textContent ?? '').includes(filter.textContains)) {
    return false;
  }
  return true;
}

function walkElements(
  root: slimdom.Element,
  visit: (el: slimdom.Element, path: number[]) => void,
): void {
  const stack: Array<{ el: slimdom.Element; path: number[] }> = [{ el: root, path: [] }];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    visit(frame.el, frame.path);
    const children: slimdom.Element[] = [];
    for (const child of frame.el.childNodes) {
      if (child.nodeType === ELEMENT_NODE) children.push(child as slimdom.Element);
    }
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ el: children[i]!, path: [...frame.path, i] });
    }
  }
}

/**
 * Search the whole workspace (or a filtered subset) for a plain / regex / XPath / element-attr
 * query. Throws `WorkspaceSearchError` for malformed regular expressions, XPath expressions or
 * empty queries.
 */
export function searchWorkspace(
  index: DitaSemanticIndex,
  query: WorkspaceSearchQuery,
): WorkspaceSearchResult {
  const startedAt = Date.now();
  validateQuery(query);

  const maxMatches =
    typeof query.maxMatches === 'number' && query.maxMatches > 0
      ? Math.min(query.maxMatches, 5000)
      : DEFAULT_WORKSPACE_MAX_MATCHES;
  const warnings: string[] = [];
  const files: WorkspaceSearchFileGroup[] = [];
  let totalMatches = 0;
  let truncated = false;

  const filePaths = resolveFileSet(index, query);
  const regex = query.mode === 'regex' ? buildRegex(query) : null;

  let xpathNodesCache: Map<string, slimdom.Node[]> | null = null;
  if (query.mode === 'xpath') {
    xpathNodesCache = new Map();
  }

  for (const filePath of filePaths) {
    if (totalMatches >= maxMatches) {
      truncated = true;
      break;
    }
    const xml = index.getFileContent(filePath);
    if (xml === undefined) continue;
    const parsed = index.getParsedDoc(filePath);
    const fileKind = classifyDitaFileKind(filePath);
    const lineStarts = buildLineStarts(xml);
    const matches: WorkspaceSearchMatch[] = [];

    if (query.mode === 'plain' || query.mode === 'regex') {
      const textSegments = query.textOnly ? extractXmlTextSegments(xml) : null;
      if (textSegments) {
        for (const segment of textSegments) {
          for (const raw of findMatchesInText(
            segment.text,
            segment.start,
            query.query,
            query.mode,
            query.caseSensitive ?? false,
            query.wholeWord ?? false,
            regex,
          )) {
            matches.push(
              makeFileMatch(filePath, xml, lineStarts, raw.start, raw.end, raw.text, {
                replaceable: !segment.cdata,
              }),
            );
          }
        }
      } else {
        for (const raw of findMatchesInText(
          xml,
          0,
          query.query,
          query.mode,
          query.caseSensitive ?? false,
          query.wholeWord ?? false,
          regex,
        )) {
          matches.push(makeFileMatch(filePath, xml, lineStarts, raw.start, raw.end, raw.text));
        }
      }
    } else if (query.mode === 'xpath') {
      if (!parsed) {
        warnings.push(`Skipped malformed XML file: ${filePath}`);
        continue;
      }
      let nodes: slimdom.Node[];
      try {
        nodes = evaluateXPathToNodes<slimdom.Node>(query.query, parsed.document);
      } catch (err) {
        throw new WorkspaceSearchError(
          'invalid-xpath',
          err instanceof Error ? err.message : String(err),
        );
      }
      xpathNodesCache!.set(filePath, nodes);
      let nodeIndex = 0;
      for (const node of nodes) {
        nodeIndex++;
        const { start, end } = nodeSourceOffsets(node, xml.length);
        let tagName: string | undefined;
        let attrName: string | undefined;
        let elementPath: number[] | undefined;
        let matchedText = '';

        if (node.nodeType === ELEMENT_NODE) {
          const el = node as slimdom.Element;
          tagName = el.tagName;
          elementPath = elementPathOfNode(el);
          matchedText = collapse(el.textContent ?? '') || `<${el.tagName}>`;
        } else if (node.nodeType === ATTRIBUTE_NODE) {
          const attr = node as slimdom.Attr;
          attrName = attr.name;
          tagName = attr.ownerElement?.tagName;
          elementPath = attr.ownerElement ? elementPathOfNode(attr.ownerElement) : undefined;
          matchedText = attr.value;
        } else if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_SECTION_NODE) {
          matchedText = collapse(node.nodeValue ?? '');
          const parent = parentElementOf(node);
          tagName = parent?.tagName;
          elementPath = parent ? elementPathOfNode(parent) : undefined;
        } else if (node.nodeType === COMMENT_NODE || node.nodeType === PROCESSING_INSTRUCTION_NODE) {
          matchedText = collapse(node.nodeValue ?? '');
          const parent = parentElementOf(node);
          tagName = parent?.tagName;
          elementPath = parent ? elementPathOfNode(parent) : undefined;
        }

        matches.push(
          makeFileMatch(filePath, xml, lineStarts, start, end, matchedText, {
            tagName,
            attrName,
            elementPath,
            replaceable: false,
            id: `${filePath}:${start}:${end}:xpath:${nodeIndex}`,
          }),
        );
      }
    } else {
      // element-attr
      if (!parsed) {
        warnings.push(`Skipped malformed XML file: ${filePath}`);
        continue;
      }
      const filter = query.elementFilter ?? {};
      const root = parsed.document.documentElement;
      if (root) {
        walkElements(root, (el, path) => {
          if (!elementMatchesFilter(el, filter)) return;
          const { start, end } = nodeSourceOffsets(el, xml.length);
          if (filter.attrName) {
            const value = el.getAttribute(filter.attrName) ?? '';
            matches.push(
              makeFileMatch(filePath, xml, lineStarts, start, end, value, {
                tagName: el.tagName,
                attrName: filter.attrName,
                elementPath: path,
                replaceable: true,
                id: `${filePath}:${start}:${end}:${filter.attrName}`,
              }),
            );
          } else {
            matches.push(
              makeFileMatch(filePath, xml, lineStarts, start, end, collapse(el.textContent ?? ''), {
                tagName: el.tagName,
                elementPath: path,
                replaceable: false,
                id: `${filePath}:${start}:${end}:element`,
              }),
            );
          }
        });
      }
    }

    if (matches.length === 0) continue;

    const remaining = maxMatches - totalMatches;
    if (matches.length > remaining) {
      matches.length = remaining;
      truncated = true;
    }
    totalMatches += matches.length;

    const topicIndex = index.getTopicIndex(filePath);
    files.push({
      filePath,
      fileKind,
      title: topicIndex?.title,
      rootTag:
        topicIndex?.rootTag ??
        (parsed?.document.documentElement &&
        DITA_TOPIC_ROOT_TAGS.has(parsed.document.documentElement.tagName)
          ? parsed.document.documentElement.tagName
          : undefined),
      matches,
    });
  }

  return {
    mode: query.mode,
    totalMatches,
    totalFiles: files.length,
    truncated,
    durationMs: Math.max(0, Date.now() - startedAt),
    files,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Replacement planning
// ---------------------------------------------------------------------------

function escapeReplacementPreservingGroups(replacement: string): string {
  const parts = replacement.split(/(\$\d{1,2}|\$&|\$\$)/g);
  return parts
    .map((part) => {
      if (/^\$\d{1,2}$/.test(part) || part === '$&' || part === '$$') return part;
      return escapeXmlTextContent(part);
    })
    .join('');
}

function expandRegexReplacement(
  matchedText: string,
  pattern: string,
  caseSensitive: boolean,
  replacement: string,
): string {
  let re: RegExp;
  try {
    re = new RegExp(pattern, caseSensitive ? '' : 'i');
  } catch {
    return replacement;
  }
  try {
    return matchedText.replace(re, replacement);
  } catch {
    return replacement;
  }
}

function applyMatchesToXml(
  beforeXml: string,
  matches: readonly WorkspaceSearchMatch[],
  query: WorkspaceSearchQuery,
  replacement: string,
): string {
  const ordered = [...matches].sort((a, b) => b.startOffset - a.startOffset);
  let out = beforeXml;
  for (const match of ordered) {
    if (!match.replaceable) continue;
    if (match.startOffset < 0 || match.endOffset > out.length || match.endOffset < match.startOffset) {
      continue;
    }
    let nextValue: string;
    if (query.mode === 'regex') {
      nextValue = expandRegexReplacement(
        out.slice(match.startOffset, match.endOffset),
        query.query,
        query.caseSensitive ?? false,
        query.textOnly ? escapeReplacementPreservingGroups(replacement) : replacement,
      );
    } else {
      nextValue = query.textOnly ? escapeXmlTextContent(replacement) : replacement;
    }
    out = `${out.slice(0, match.startOffset)}${nextValue}${out.slice(match.endOffset)}`;
  }
  return out;
}

function applyElementAttrReplacement(
  beforeXml: string,
  matches: readonly WorkspaceSearchMatch[],
  query: WorkspaceSearchQuery,
  replacement: string,
): { afterXml: string; replaced: number } {
  const attrName = query.elementFilter?.attrName;
  if (!attrName) return { afterXml: beforeXml, replaced: 0 };

  const check = checkXmlWellFormed(beforeXml, { position: true });
  if (!check.ok) return { afterXml: beforeXml, replaced: 0 };

  const root = check.parsed.document.documentElement;
  if (!root) return { afterXml: beforeXml, replaced: 0 };

  let replaced = 0;
  for (const match of matches) {
    if (!match.elementPath) continue;
    const el = findElementByElementPath(root, match.elementPath);
    if (!el) continue;
    if (el.getAttribute(attrName) === replacement) continue;
    setAttributeInPlace(el, attrName, replacement);
    replaced++;
  }
  if (replaced === 0) return { afterXml: beforeXml, replaced: 0 };
  return { afterXml: serializeXml(check.parsed), replaced };
}

/**
 * Set an attribute value while preserving the element's original attribute order
 * (removing and re-adding an attribute would move it to the end and enlarge the Git diff).
 */
export function setAttributeInPlace(el: slimdom.Element, attrName: string, newValue: string): void {
  for (const attr of el.attributes) {
    if (attr.name === attrName) {
      attr.value = newValue;
      return;
    }
  }
  el.setAttribute(attrName, newValue);
}

/**
 * Plan a workspace-wide replacement. Every candidate file's generated XML is validated with
 * `checkXmlWellFormed()`; a file that would become malformed keeps `wellFormed: false` and the
 * plan reports `wellFormed: false` so the caller must refuse to apply it.
 */
export function planWorkspaceReplace(
  index: DitaSemanticIndex,
  query: WorkspaceSearchQuery,
  replacement: string,
  selectedMatchIds?: readonly string[],
): WorkspaceReplacePlan {
  const searchResult = searchWorkspace(index, query);
  const selected = selectedMatchIds && selectedMatchIds.length > 0
    ? new Set(selectedMatchIds)
    : null;

  const warnings = [...searchResult.warnings];
  if (query.mode === 'xpath') {
    warnings.push('XPath matches are read-only and cannot be replaced automatically.');
  }

  const files: WorkspaceReplaceFilePlan[] = [];
  let totalReplacements = 0;
  let allWellFormed = true;

  for (const group of searchResult.files) {
    const matches = group.matches.filter(
      (match) => match.replaceable && (!selected || selected.has(match.id)),
    );
    if (matches.length === 0) continue;

    const beforeXml = index.getFileContent(group.filePath);
    if (beforeXml === undefined) continue;

    let afterXml = beforeXml;
    let replaced = 0;
    if (query.mode === 'element-attr' && query.elementFilter?.attrName) {
      const result = applyElementAttrReplacement(beforeXml, matches, query, replacement);
      afterXml = result.afterXml;
      replaced = result.replaced;
    } else {
      afterXml = applyMatchesToXml(beforeXml, matches, query, replacement);
      replaced = matches.length;
    }

    if (replaced === 0) continue;

    const check = checkXmlWellFormed(afterXml);
    const wellFormed = check.ok;
    if (!wellFormed) {
      allWellFormed = false;
      warnings.push(`Replacement would produce malformed XML: ${group.filePath}`);
    }

    totalReplacements += replaced;
    files.push({
      filePath: group.filePath,
      beforeXml,
      afterXml,
      matchCount: replaced,
      replacedMatchIds: matches.map((match) => match.id),
      wellFormed,
      xmlError: check.ok ? undefined : check.error,
    });
  }

  return {
    mode: query.mode,
    replacement,
    totalReplacements,
    wellFormed: allWellFormed,
    warnings,
    files,
  };
}
