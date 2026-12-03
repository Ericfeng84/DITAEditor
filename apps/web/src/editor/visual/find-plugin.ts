import type { Node as PMNode } from 'prosemirror-model';
import { closeHistory } from 'prosemirror-history';
import { Plugin, PluginKey, type EditorState, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';

/**
 * In-document find & replace for the visual DITA editor.
 *
 * DITA inline elements (`<b>`, `<i>`, `<codeph>`, `<ph>`, `<keyword>`, …) are ProseMirror *inline
 * nodes*, not marks (`AGENTS.md` §4.2), so a naive `doc.textBetween()` search would be blind to
 * node boundaries and a naive range replacement would delete the inline wrappers. Instead every
 * textblock is flattened into a character → document-position map that walks *through* inline
 * containers, while non-text inline atoms (`<image/>`, an empty `<keyword keyref="…"/>`) become a
 * single `\uFFFC` sentinel. That gives three properties at once:
 *
 * - `Run <b>dita</b> command` matches `"Run dita"` seamlessly across the `<b>` boundary;
 * - `foo<image/>bar` never matches `"foobar"` (the atom breaks the word);
 * - every match keeps exact `from` / `to` document offsets, so replacements only rewrite text runs
 *   and never re-wrap or drop the surrounding inline elements.
 */

/** Sentinel standing in for a non-text inline atom in the flattened textblock text. */
export const INLINE_ATOM_SENTINEL = '\uFFFC';

/** Any Unicode letter / digit / underscore counts as a word character for whole-word matching. */
const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Inline nodes that render media instead of prose. `<image>` may legally carry an `<alt>` caption,
 * so it is *not* a leaf — but the caption must never leak into the searchable text, otherwise
 * `foo<image><alt>icon</alt></image>bar` would match `"fooicon"`.
 */
const OPAQUE_INLINE_TYPES: ReadonlySet<string> = new Set(['dita_image_inline']);

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

export interface VisualFindParams {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface VisualFindMatch {
  /** Start offset in the ProseMirror document. */
  from: number;
  /** End offset (exclusive). */
  to: number;
  /** Matched text as flattened from the textblock (`\uFFFC` marks an inline atom). */
  text: string;
}

export interface VisualFindState extends VisualFindParams {
  /** Bar visibility. Closing keeps the query so Mod-f reopens where the author left off. */
  open: boolean;
  /** Whether the replace row is expanded (Mod-h opens it directly). */
  replaceOpen: boolean;
  replaceText: string;
  /** Raw `RegExp` construction error, captured instead of thrown so typing `(` never explodes. */
  regexError: string | null;
  matches: VisualFindMatch[];
  activeIndex: number;
  decorations: DecorationSet;
}

export type VisualFindPatch = Partial<
  Pick<
    VisualFindState,
    | 'open'
    | 'replaceOpen'
    | 'query'
    | 'replaceText'
    | 'caseSensitive'
    | 'wholeWord'
    | 'regex'
    | 'activeIndex'
  >
>;

export const DITA_FIND_KEY = new PluginKey<VisualFindState>('ditaVisualFind');

interface FlatChar {
  char: string;
  /** Document position of this character (the atom's own position for a sentinel). */
  pos: number;
}

/**
 * Append the flattened characters of an inline container (`containerPos` is the node's own
 * position; its content starts at `containerPos + 1`).
 */
function appendInlineChars(container: PMNode, containerPos: number, out: FlatChar[]): void {
  let offset = 0;
  for (let index = 0; index < container.childCount; index++) {
    const child = container.child(index);
    const childPos = containerPos + 1 + offset;
    if (child.isText) {
      const text = child.text ?? '';
      for (let cursor = 0; cursor < text.length; cursor++) {
        out.push({ char: text[cursor] ?? '', pos: childPos + cursor });
      }
    } else if (
      child.isInline &&
      !child.isLeaf &&
      child.childCount > 0 &&
      !OPAQUE_INLINE_TYPES.has(child.type.name)
    ) {
      // Inline element wrapping text (`<b>`, `<codeph>`, `<ph>`, `<keyword>`, …): walk through it so
      // matches span the boundary instead of stopping at the node token.
      appendInlineChars(child, childPos, out);
    } else {
      // Non-text inline atom (`<image/>`, empty `<keyword keyref="…"/>`) or unexpected block child:
      // one opaque sentinel so a query can never bridge it.
      out.push({ char: INLINE_ATOM_SENTINEL, pos: childPos });
    }
    offset += child.nodeSize;
  }
}

function flattenedTextblock(node: PMNode, pos: number): FlatChar[] {
  const chars: FlatChar[] = [];
  appendInlineChars(node, pos, chars);
  return chars;
}

function buildSearchRegex(params: VisualFindParams): { regex: RegExp } | { error: string } {
  const flags = params.caseSensitive ? 'g' : 'gi';
  if (params.regex) {
    try {
      return { regex: new RegExp(params.query, flags) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
  return { regex: new RegExp(params.query.replace(REGEX_SPECIALS, '\\$&'), flags) };
}

function isWholeWord(chars: FlatChar[], start: number, end: number): boolean {
  const before = start > 0 ? (chars[start - 1]?.char ?? '') : '';
  const after = end < chars.length ? (chars[end]?.char ?? '') : '';
  return !WORD_CHAR.test(before) && !WORD_CHAR.test(after);
}

function matchTextblock(
  chars: FlatChar[],
  regex: RegExp,
  wholeWord: boolean,
  out: VisualFindMatch[],
): void {
  const text = chars.map((entry) => entry.char).join('');
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const found = match[0];
    if (found.length === 0) {
      // Zero-width match (e.g. `^`, `\b`, `a*`): step forward so the loop always terminates.
      regex.lastIndex += 1;
      continue;
    }
    const start = match.index;
    const end = start + found.length;
    const first = chars[start];
    const last = chars[end - 1];
    if (!first || !last) continue;
    if (wholeWord && !isWholeWord(chars, start, end)) continue;
    out.push({ from: first.pos, to: last.pos + 1, text: found });
  }
}

/** Flatten + match every textblock of `doc` (exported for focused unit coverage). */
export function collectVisualFindMatches(
  doc: PMNode,
  params: VisualFindParams,
): { matches: VisualFindMatch[]; regexError: string | null } {
  if (!params.query) return { matches: [], regexError: null };
  const built = buildSearchRegex(params);
  if ('error' in built) return { matches: [], regexError: built.error };

  const matches: VisualFindMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const chars = flattenedTextblock(node, pos);
    if (chars.length > 0) matchTextblock(chars, built.regex, params.wholeWord, matches);
    // A textblock only carries inline content; stop descending so nested inline text is not
    // flattened twice.
    return false;
  });
  return { matches, regexError: null };
}

function buildFindDecorations(
  doc: PMNode,
  matches: VisualFindMatch[],
  activeIndex: number,
): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index];
    if (!match || match.to <= match.from) continue;
    decorations.push(
      Decoration.inline(match.from, match.to, {
        class:
          index === activeIndex ? 'dita-find-match dita-find-match-active' : 'dita-find-match',
      }),
    );
  }
  return DecorationSet.create(doc, decorations);
}

function clampIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(Math.max(index, 0), total - 1);
}

const EMPTY_MATCHES: VisualFindMatch[] = [];

export function createVisualFindPlugin(): Plugin<VisualFindState> {
  return new Plugin<VisualFindState>({
    key: DITA_FIND_KEY,
    state: {
      init: (): VisualFindState => ({
        open: false,
        replaceOpen: false,
        query: '',
        replaceText: '',
        caseSensitive: false,
        wholeWord: false,
        regex: false,
        regexError: null,
        matches: EMPTY_MATCHES,
        activeIndex: 0,
        decorations: DecorationSet.empty,
      }),
      apply(tr, previous) {
        const patch = tr.getMeta(DITA_FIND_KEY) as VisualFindPatch | undefined;
        const merged: VisualFindState = patch ? { ...previous, ...patch } : previous;

        if (!merged.open) {
          if (!previous.open && !patch) return previous;
          return {
            ...merged,
            open: false,
            matches: EMPTY_MATCHES,
            activeIndex: 0,
            regexError: null,
            decorations: DecorationSet.empty,
          };
        }

        // Recompute on every document change while the bar is open so decoration offsets and the
        // match list can never drift out of sync with the text.
        if (!patch && !tr.docChanged) return previous;

        const { matches, regexError } = collectVisualFindMatches(tr.doc, merged);
        const activeIndex = clampIndex(merged.activeIndex, matches.length);
        return {
          ...merged,
          matches,
          regexError,
          activeIndex,
          decorations: buildFindDecorations(tr.doc, matches, activeIndex),
        };
      },
    },
    props: {
      decorations(state) {
        return DITA_FIND_KEY.getState(state)?.decorations ?? null;
      },
    },
  });
}

export function getVisualFindState(state: EditorState): VisualFindState | null {
  return DITA_FIND_KEY.getState(state) ?? null;
}

const SEARCH_FIELDS: ReadonlySet<keyof VisualFindPatch> = new Set([
  'query',
  'caseSensitive',
  'wholeWord',
  'regex',
]);

/**
 * Patch the plugin state. Any change that alters the result set resets `activeIndex` to the first
 * match unless the caller names one explicitly (navigate / replace pass an index).
 */
export function setVisualFindState(view: EditorView, patch: VisualFindPatch): void {
  const keys = Object.keys(patch) as (keyof VisualFindPatch)[];
  const searchChanged = keys.some((key) => SEARCH_FIELDS.has(key));
  const next: VisualFindPatch =
    searchChanged && patch.activeIndex === undefined ? { ...patch, activeIndex: 0 } : patch;
  view.dispatch(view.state.tr.setMeta(DITA_FIND_KEY, next));
}

/** The trimmed single-line text selection, used to pre-fill the query when Mod-f opens the bar. */
export function selectedTextForFind(state: EditorState): string {
  const { from, to, empty } = state.selection;
  if (empty || to - from > 200) return '';
  const text = state.doc.textBetween(from, to, '\n', INLINE_ATOM_SENTINEL).trim();
  if (!text || text.includes('\n')) return '';
  return text;
}

export function openVisualFind(
  view: EditorView,
  options: { replace?: boolean; query?: string } = {},
): void {
  const previous = getVisualFindState(view.state);
  const query = options.query ?? (previous?.open ? undefined : selectedTextForFind(view.state));
  setVisualFindState(view, {
    open: true,
    replaceOpen: options.replace === true ? true : (previous?.replaceOpen ?? false),
    ...(query ? { query, activeIndex: 0 } : {}),
  });
}

export function closeVisualFind(view: EditorView): void {
  setVisualFindState(view, { open: false, replaceOpen: false });
}

function scrollMatchIntoView(view: EditorView, match: VisualFindMatch): void {
  try {
    const at = view.domAtPos(match.from);
    const node = at.node;
    const element =
      node.nodeType === 1 ? (node as HTMLElement) : ((node.parentElement as HTMLElement | null));
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  } catch {
    // The position may already be stale (concurrent edit); the decoration is authoritative.
  }
}

/** Move to the next / previous match (wrapping) and scroll it into view. */
export function navigateVisualFind(view: EditorView, direction: 1 | -1): boolean {
  const find = getVisualFindState(view.state);
  if (!find || !find.open || find.matches.length === 0) return false;
  const total = find.matches.length;
  const next = (find.activeIndex + direction + total) % total;
  view.dispatch(view.state.tr.setMeta(DITA_FIND_KEY, { activeIndex: next }));
  const match = find.matches[next];
  if (match) scrollMatchIntoView(view, match);
  return true;
}

interface TextSegment {
  from: number;
  to: number;
}

/** Contiguous text-node runs covered by a match (inline node tokens are never included). */
function matchTextSegments(doc: PMNode, match: VisualFindMatch): TextSegment[] {
  const segments: TextSegment[] = [];
  doc.nodesBetween(match.from, match.to, (node, pos) => {
    if (!node.isText) return true;
    const from = Math.max(pos, match.from);
    const to = Math.min(pos + node.nodeSize, match.to);
    if (to > from) segments.push({ from, to });
    return false;
  });
  return segments;
}

/** Inline containers fully covered by the match — they may collapse to an empty element. */
function collectEmptiableWrappers(doc: PMNode, match: VisualFindMatch): number[] {
  const positions: number[] = [];
  doc.nodesBetween(match.from, match.to, (node, pos) => {
    if (!node.isInline || node.isLeaf || node.isText || node.childCount === 0) return true;
    const contentStart = pos + 1;
    const contentEnd = pos + node.nodeSize - 1;
    if (contentStart >= match.from && contentEnd <= match.to) positions.push(pos);
    return true;
  });
  return positions;
}

/**
 * Replace one match inside `tr`, rewriting only the text runs it covers (in reverse order) so the
 * surrounding inline elements survive. Inline wrappers whose whole content was consumed are then
 * dropped instead of lingering as empty `<b/>`-style elements.
 */
function applyMatchReplacement(
  tr: Transaction,
  doc: PMNode,
  match: VisualFindMatch,
  replacement: string,
): boolean {
  const segments = matchTextSegments(doc, match);
  if (segments.length === 0) return false;
  const wrappers = collectEmptiableWrappers(doc, match);

  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index];
    if (!segment) continue;
    if (index === 0) tr.insertText(replacement, segment.from, segment.to);
    else tr.delete(segment.from, segment.to);
  }

  if (wrappers.length > 0) {
    const mapped = wrappers
      .map((pos) => tr.mapping.map(pos, 1))
      .filter((pos, index, all) => all.indexOf(pos) === index)
      .sort((a, b) => b - a);
    for (const pos of mapped) {
      const node = tr.doc.nodeAt(pos);
      if (node && node.isInline && !node.isLeaf && node.childCount === 0) {
        tr.delete(pos, pos + node.nodeSize);
      }
    }
  }
  return true;
}

/** Replace the active match and advance to the following one. Returns false when read-only. */
export function replaceActiveVisualMatch(view: EditorView): boolean {
  if (!view.editable) return false;
  const find = getVisualFindState(view.state);
  if (!find || !find.open) return false;
  const match = find.matches[find.activeIndex];
  if (!match) return false;

  const tr = view.state.tr;
  if (!applyMatchReplacement(tr, view.state.doc, match, find.replaceText)) return false;
  // One undoable step per replace keystroke, never merged into the surrounding typing group.
  closeHistory(tr);
  tr.setMeta(DITA_FIND_KEY, { activeIndex: find.activeIndex });
  view.dispatch(tr);
  return true;
}

/**
 * Replace every match in a single ProseMirror transaction (applied back-to-front so positions stay
 * valid), which makes the whole batch a single `undo()`.
 */
export function replaceAllVisualMatches(view: EditorView): number {
  if (!view.editable) return 0;
  const find = getVisualFindState(view.state);
  if (!find || !find.open || find.matches.length === 0) return 0;

  const doc = view.state.doc;
  const tr = view.state.tr;
  let replaced = 0;
  for (let index = find.matches.length - 1; index >= 0; index--) {
    const match = find.matches[index];
    if (!match) continue;
    if (applyMatchReplacement(tr, doc, match, find.replaceText)) replaced += 1;
  }
  if (replaced === 0) return 0;

  closeHistory(tr);
  tr.setMeta(DITA_FIND_KEY, { activeIndex: 0 });
  view.dispatch(tr);
  return replaced;
}
