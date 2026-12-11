/**
 * Lossless Bookmap structure repair (OASIS DITA 1.3 `bookmap.mod`).
 *
 * A hand-written or AI-generated `<bookmap>` can easily violate the OASIS content model in ways the
 * editor can diagnose but a user should not have to fix by hand:
 *
 * - `<keydef>` placed directly on `<bookmap>` instead of `<bookmap>/<frontmatter>`,
 * - navigation entries (`topicref`, `mapref`, …) placed directly on `<bookmap>`,
 * - `<glossarylist>` / `<indexlist>` placed directly on `<backmatter>` instead of `<booklists>`,
 * - direct `<bookmap>` children in an order the DTD does not allow.
 *
 * `repairBookmapStructure()` rewrites only those positions. XML declaration, DOCTYPE, comments,
 * processing instructions, attribute order, and every attribute value are preserved, and the result
 * is stable: running it twice reports `changed: false`.
 */

import type * as slimdom from 'slimdom';
import { findDomInsertionAnchor } from './dita-map.js';
import { checkXmlWellFormed } from '../xml/parser.js';
import { serializeXml } from '../xml/serializer.js';
import { checkXmlStructure, type XmlStructureIssue } from '../xml/structure-check.js';

const ELEMENT_NODE = 1;

/** One repair that `repairBookmapStructure()` applied. */
export type BookmapRepairActionKind =
  | 'create-frontmatter'
  | 'move-keydef-to-frontmatter'
  | 'wrap-nav-in-chapter'
  | 'create-booklists'
  | 'move-backmatter-list-to-booklists'
  | 'reorder-bookmap-children';

export interface BookmapRepairAction {
  kind: BookmapRepairActionKind;
  /** Human-readable (English) detail used for diagnostics/telemetry, never for UI copy. */
  detail: string;
}

export interface BookmapRepairOptions {
  /**
   * Fallback `@navtitle` for a `<chapter>` created from a direct navigation entry that carries no
   * `@navtitle`, `<topicmeta>/<navtitle>`, or resolvable `@href`.
   */
  wrappedChapterTitle?: string;
}

export interface BookmapRepairResult {
  xml: string;
  changed: boolean;
  actions: BookmapRepairAction[];
  /** Content-model issues that remain after the repair (empty when the map is clean). */
  remainingIssues: XmlStructureIssue[];
}

/** Navigation entries OASIS allows inside `<chapter>`, `<part>`, `<frontmatter>`, … */
const NAVIGATION_ENTRY_TAGS: ReadonlySet<string> = new Set([
  'topicref',
  'mapref',
  'topichead',
  'topicgroup',
  'topicset',
  'topicsetref',
  'anchorref',
  'ditavalref',
  'glossref',
]);

/** Direct `<bookmap>` child slot groups, in OASIS `bookmap.mod` order. */
const BOOKMAP_ROOT_SLOT_GROUPS: readonly (readonly string[])[] = [
  ['title', 'booktitle'],
  ['bookmeta'],
  ['frontmatter'],
  ['chapter'],
  ['part'],
  ['appendices', 'appendix'],
  ['backmatter'],
  ['reltable'],
];

function directElementChildren(parent: slimdom.Element): slimdom.Element[] {
  const children: slimdom.Element[] = [];
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === ELEMENT_NODE) children.push(child as slimdom.Element);
  }
  return children;
}

function findDirectElement(parent: slimdom.Element, tagName: string): slimdom.Element | null {
  for (const child of directElementChildren(parent)) {
    if (child.tagName === tagName) return child;
  }
  return null;
}

/** Create a direct child in its OASIS slot and return the new element. */
function createInSlot(
  document: slimdom.Document,
  root: slimdom.Element,
  tagName: string,
  insertedTags: readonly string[] = [tagName],
): slimdom.Element {
  const el = document.createElementNS(null, tagName);
  const siblings = directElementChildren(root);
  const insertion = findDomInsertionAnchor(root, siblings, siblings.length, insertedTags);
  root.insertBefore(el, insertion.anchor);
  return el;
}

/** Text of `el/…/<navtitle>` (first descendant, shallow scan) trimmed, or `undefined`. */
function findNavtitleText(el: slimdom.Element): string | undefined {
  const topicmeta = findDirectElement(el, 'topicmeta');
  if (!topicmeta) return undefined;
  for (const child of directElementChildren(topicmeta)) {
    if (child.tagName !== 'navtitle' && child.tagName !== 'linktext') continue;
    const text = (child.textContent ?? '').trim();
    if (text) return text;
  }
  return undefined;
}

function hrefBasename(href: string): string | undefined {
  const withoutFragment = href.split('#')[0] ?? '';
  const file = withoutFragment.split('/').pop() ?? '';
  const stem = file.replace(/\.(dita|xml|ditamap)$/i, '').trim();
  return stem || undefined;
}

function deriveChapterTitle(el: slimdom.Element, fallback: string): string {
  const navtitle = el.getAttribute('navtitle')?.trim();
  if (navtitle) return navtitle;
  const topicmetaTitle = findNavtitleText(el);
  if (topicmetaTitle) return topicmetaTitle;
  const href = el.getAttribute('href')?.trim();
  if (href) {
    const base = hrefBasename(href);
    if (base) return base;
  }
  return fallback;
}

function slotRank(tagName: string): number {
  const index = BOOKMAP_ROOT_SLOT_GROUPS.findIndex((group) => group.includes(tagName));
  return index === -1 ? BOOKMAP_ROOT_SLOT_GROUPS.length : index;
}

/**
 * Repair an OASIS DITA 1.3 `<bookmap>` while preserving every non-positional byte of information.
 *
 * Non-bookmap documents are returned untouched (with their own structure issues reported).
 */
export function repairBookmapStructure(
  xml: string,
  options: BookmapRepairOptions = {},
): BookmapRepairResult {
  // Malformed source (a half-typed buffer, a duplicated `<?xml ...?>` declaration, an unclosed tag)
  // must never throw here: the Map tree calls this from a React `useMemo` on every keystroke, and
  // an exception would take down the whole panel. A malformed document simply has nothing to repair.
  const wellFormed = checkXmlWellFormed(xml, { position: false });
  if (!wellFormed.ok) {
    return { xml, changed: false, actions: [], remainingIssues: [] };
  }
  const parsed = wellFormed.parsed;
  const root = parsed.document.documentElement;
  if (!root || root.tagName !== 'bookmap') {
    const check = checkXmlStructure(xml, { taskModel: 'auto' });
    return {
      xml,
      changed: false,
      actions: [],
      remainingIssues: check.ok ? check.issues : [],
    };
  }

  const actions: BookmapRepairAction[] = [];
  const fallbackChapterTitle = options.wrappedChapterTitle?.trim() || 'Chapter';

  // (1) Direct `<keydef>` on `<bookmap>` -> `<frontmatter>` (reuse, or create in its OASIS slot).
  const directKeydefs = directElementChildren(root).filter((el) => el.tagName === 'keydef');
  if (directKeydefs.length > 0) {
    let frontmatter = findDirectElement(root, 'frontmatter');
    if (!frontmatter) {
      frontmatter = createInSlot(parsed.document, root, 'frontmatter');
      actions.push({
        kind: 'create-frontmatter',
        detail: 'Created <frontmatter> for direct <keydef> entries.',
      });
    }
    for (const keydef of directKeydefs) {
      const siblings = directElementChildren(frontmatter);
      const insertion = findDomInsertionAnchor(frontmatter, siblings, siblings.length, ['keydef']);
      frontmatter.insertBefore(keydef, insertion.anchor);
      actions.push({
        kind: 'move-keydef-to-frontmatter',
        detail: 'Moved a direct <keydef> into <frontmatter>.',
      });
    }
  }

  // (2) Direct navigation entries on `<bookmap>` -> one `<chapter navtitle="…">` each, in the
  //     `chapter*` slot so they stay ahead of `<part>` / `<appendices>` / `<backmatter>`.
  const directNav = directElementChildren(root).filter((el) => NAVIGATION_ENTRY_TAGS.has(el.tagName));
  for (const nav of directNav) {
    const chapter = parsed.document.createElementNS(null, 'chapter');
    chapter.setAttribute('navtitle', deriveChapterTitle(nav, fallbackChapterTitle));
    chapter.appendChild(nav);
    const siblings = directElementChildren(root);
    const insertion = findDomInsertionAnchor(root, siblings, siblings.length, ['chapter']);
    root.insertBefore(chapter, insertion.anchor);
    actions.push({
      kind: 'wrap-nav-in-chapter',
      detail: `Wrapped direct <${nav.tagName}> in a <chapter>.`,
    });
  }

  // (3) Direct `<glossarylist>` / `<indexlist>` under `<backmatter>` -> `<backmatter>/<booklists>`.
  const backmatter = findDirectElement(root, 'backmatter');
  if (backmatter) {
    const misplacedLists = directElementChildren(backmatter).filter(
      (el) => el.tagName === 'glossarylist' || el.tagName === 'indexlist',
    );
    if (misplacedLists.length > 0) {
      let booklists = findDirectElement(backmatter, 'booklists');
      if (!booklists) {
        const siblings = directElementChildren(backmatter);
        const insertion = findDomInsertionAnchor(backmatter, siblings, siblings.length, ['booklists']);
        booklists = parsed.document.createElementNS(null, 'booklists');
        backmatter.insertBefore(booklists, insertion.anchor);
        actions.push({
          kind: 'create-booklists',
          detail: 'Created <booklists> inside <backmatter>.',
        });
      }
      for (const list of misplacedLists) {
        const siblings = directElementChildren(booklists);
        const insertion = findDomInsertionAnchor(booklists, siblings, siblings.length, [list.tagName]);
        booklists.insertBefore(list, insertion.anchor);
        actions.push({
          kind: 'move-backmatter-list-to-booklists',
          detail: `Moved <${list.tagName}> into <booklists>.`,
        });
      }
    }
  }

  // (4) Stable-sort direct `<bookmap>` children by OASIS slot rank.
  const rootChildren = directElementChildren(root);
  const sortedChildren = [...rootChildren].sort((a, b) => slotRank(a.tagName) - slotRank(b.tagName));
  const needsReorder = sortedChildren.some((el, index) => el !== rootChildren[index]);
  if (needsReorder) {
    const lastElement = rootChildren[rootChildren.length - 1];
    // Keep whatever followed the last element (trailing comments / PIs) after the sorted block.
    const trailingAnchor = lastElement ? lastElement.nextSibling : null;
    for (const el of sortedChildren) root.insertBefore(el, trailingAnchor);
    actions.push({
      kind: 'reorder-bookmap-children',
      detail: 'Reordered direct <bookmap> children into OASIS slot order.',
    });
  }

  const changed = actions.length > 0;
  const nextXml = changed ? serializeXml(parsed) : xml;
  const check = checkXmlStructure(nextXml, { taskModel: 'auto' });
  return {
    xml: nextXml,
    changed,
    actions,
    remainingIssues: check.ok ? check.issues : [],
  };
}
