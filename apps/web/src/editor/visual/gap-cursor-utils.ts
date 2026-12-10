import type { Node as PMNode, ResolvedPos } from 'prosemirror-model';
import { Selection } from 'prosemirror-state';
import { GapCursor } from 'prosemirror-gapcursor';

/**
 * `prosemirror-gapcursor@1.4.1` exposes `GapCursor.valid($pos)` at runtime but forgets to declare it
 * in `dist/index.d.ts`. Bridge that one missing static through a narrow local interface (the
 * documented way to reach untyped third-party internals) rather than casting at every call site.
 */
interface GapCursorApi {
  valid($pos: ResolvedPos): boolean;
}

const gapCursorApi = GapCursor as unknown as GapCursorApi;

/** `true` when `prosemirror-gapcursor` would render a gap cursor at `$pos`. */
export function isValidGapCursor($pos: ResolvedPos): boolean {
  return gapCursorApi.valid($pos);
}

/**
 * The selection for a clicked between-block divider.
 *
 * A real `GapCursor` is used whenever the boundary is legal (any neighbour that is an atom,
 * isolating, or `createGapCursor` — which now includes `<p>`, `<title>` and the non-isolating
 * wrappers). Only genuinely illegal boundaries (e.g. a position inside a text block) fall back to
 * the nearest text position; that fallback must never be the first move for a block divider.
 */
export function gapFocusSelectionAt(doc: PMNode, insertPos: number): Selection {
  const max = doc.content.size;
  const pos = Math.max(0, Math.min(insertPos, max));
  const $pos = doc.resolve(pos);
  if (isValidGapCursor($pos)) return new GapCursor($pos);
  return Selection.near($pos, pos >= max ? -1 : 1);
}
