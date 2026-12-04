import type * as slimdom from 'slimdom';
import { extractElementAttrs } from '../cals/cals-table.js';
import {
  DITA_MAP_CONTAINER_NODE_TAGS,
  DITA_MAP_ROOT_TAGS,
  DITA_MAP_TREE_NODE_TAGS,
  DITA_TOPIC_ROOT_TAGS,
} from '../model/dita-elements.js';
import { getRawAttr, setRawAttr } from '../model/dita-rules.js';
import { checkXmlWellFormed, getNodeSourceRange, parseXml } from '../xml/parser.js';
import { serializeXml } from '../xml/serializer.js';
import type { DitaTopicTemplateType } from '../templates/topic-templates.js';
import type { ParsedXmlDocument, XmlAttributeEntry, XmlParseError } from '../xml/types.js';
import { findDomElementByPath } from '../prosemirror/helpers.js';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const COMMENT_NODE = 8;
const PROCESSING_INSTRUCTION_NODE = 7;

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

export type DitaMapKind = 'map' | 'bookmap';

/**
 * Book-level metadata a `<bookmap>` carries under `<booktitle>` / `<bookmeta>` (Phase 25 Stage 3).
 *
 * Every field is a plain string extracted from (or written back into) a single leaf element so the
 * Map Overview pane can edit them as a grouped form while the XML stays OASIS-valid.
 */
export interface BookmapMetadata {
  /** `<booktitle>/<booklibrary>` — owning library / imprint. */
  booklibrary?: string;
  /** `<booktitle>/<mainbooktitle>` — the book's main title (mirrors `ParsedDitaMap.title`). */
  mainbooktitle?: string;
  /** `<booktitle>/<booktitlealt>` — alternate / subtitle. */
  booktitlealt?: string;
  /** `<bookmeta>/<author>` — primary author name. */
  author?: string;
  /** `<bookmeta>/<publisherinformation>/<publisher>` — publisher name. */
  publisher?: string;
  /** `<bookmeta>/<bookid>/<edition>` — edition label. */
  edition?: string;
  /** `<bookmeta>/<bookid>/<booknumber>` — internal book number. */
  booknumber?: string;
  /** `<bookmeta>/<bookid>/<isbn>` — ISBN. */
  isbn?: string;
  /** `<bookmeta>/<bookrights>/<bookowner>/<organization>` (falls back to `<person>`). */
  copyrightHolder?: string;
  /** `<bookmeta>/<bookrights>/<copyrfirst>/<year>` text. */
  copyrightFirstYear?: string;
  /** `<bookmeta>/<bookrights>/<copyrlast>/<year>` text. */
  copyrightLastYear?: string;
}

/**
 * Canonical DITA 1.3 key name shape (an NMTOKEN without `#`, `/`, whitespace or `$`).
 * Every Key management surface validates user input against this single pattern so a new or
 * renamed key can never produce XML that DITA-OT would reject.
 */
export const DITA_KEY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** Where a map node's human-readable key value comes from, in DITA resolution priority order. */
export type DitaMapInlineTextSource = 'keyword' | 'linktext' | 'navtitle' | 'none';

export interface DitaMapTreeNode {
  /** Deterministic node identifier within this map (`node:<elementPath>`). */
  id: string;
  /** 0-based element child index path from the document root element. */
  elementPath: number[];
  tagName: string;
  label: string;
  href?: string;
  keys?: string;
  keyref?: string;
  navtitle?: string;
  format?: string;
  scope?: string;
  processingRole?: string;
  toc?: string;
  topicType?: string;
  rawAttrs: XmlAttributeEntry[];
  isSubmapRef: boolean;
  /**
   * Human-readable key/link value of this map entry, extracted with the same priority as the
   * Keyspace indexer: `<topicmeta>/<keywords>/<keyword>` > `<topicmeta>/<linktext>` >
   * `<topicmeta>/<navtitle>` > `@navtitle`.
   */
  inlineText?: string;
  /** Element (or attribute) that supplied {@link inlineText}; `'none'` when there is no value. */
  inlineTextSource?: DitaMapInlineTextSource;
  line?: number;
  column?: number;
  /** Empty array `[]` for container-capable nodes so tree widgets allow dropping inside them. */
  children?: DitaMapTreeNode[];
}

export interface DitaMapReferenceInfo {
  elementPath: number[];
  tagName: string;
  href: string;
  format?: string;
  scope?: string;
  isSubmapRef: boolean;
  line?: number;
  column?: number;
}

export interface ParsedDitaMap {
  kind: DitaMapKind;
  rootTag: string;
  id?: string;
  title: string;
  rootAttrs: XmlAttributeEntry[];
  nodes: DitaMapTreeNode[];
  preservedMetaSummary: {
    hasDoctype: boolean;
    commentCount: number;
    piCount: number;
    hasReltable: boolean;
    hasTopicmeta: boolean;
  };
  references: DitaMapReferenceInfo[];
  /** Present only when the root element is `<bookmap>` (Phase 25 Stage 3). */
  bookMeta?: BookmapMetadata;
}

/**
 * Quickly check if an XML string has a `<map>` or `<bookmap>` root element.
 */
export function isDitaMapXml(xml: string): boolean {
  try {
    const parsed = parseXml(xml, { position: false });
    const rootTag = parsed.document.documentElement?.tagName ?? '';
    return DITA_MAP_ROOT_TAGS.has(rootTag);
  } catch {
    return false;
  }
}

function findDirectChildElement(
  parent: slimdom.Element,
  tagName: string,
): slimdom.Element | null {
  for (const child of parent.childNodes) {
    if (child.nodeType === ELEMENT_NODE && (child as slimdom.Element).tagName === tagName) {
      return child as slimdom.Element;
    }
  }
  return null;
}

function extractElementPlainText(el: slimdom.Element | null): string {
  if (!el) return '';
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Extract the display title of a DITA topic or map from an
 * already-parsed XML document. Callers that already parsed the XML should use
 * this to avoid a second full parse.
 */
export function extractDitaDocumentTitleFromDocument(document: slimdom.Document): string | null {
  const root = document.documentElement;
  if (!root) return null;

  // `<bookmap>` keeps its title under `<booktitle>/<mainbooktitle>`; a plain `<title>` is not part
  // of the OASIS bookmap content model, so the booktitle wins whenever it exists (Stage 3).
  if (root.tagName === 'bookmap') {
    const booktitle = findDirectChildElement(root, 'booktitle');
    if (booktitle) {
      const mainTitle = extractElementPlainText(findDirectChildElement(booktitle, 'mainbooktitle'));
      if (mainTitle) return mainTitle;
      const bookTitleText = extractElementPlainText(booktitle);
      if (bookTitleText) return bookTitleText;
    }
  }

  const titleEl = findDirectChildElement(root, 'title');
  const titleText = extractElementPlainText(titleEl);
  if (titleText) return titleText;

  // `<glossentry>` has no `<title>`: OASIS DITA 1.3 uses `<glossterm>` as its heading element.
  if (root.tagName === 'glossentry') {
    const glossTermText = extractElementPlainText(findDirectChildElement(root, 'glossterm'));
    if (glossTermText) return glossTermText;
  }

  const attrTitle = root.getAttribute('title')?.trim();
  return attrTitle || null;
}

/**
 * Extract the display title of any DITA topic or map document.
 */
export function extractDitaDocumentTitle(xml: string): string | null {
  try {
    const parsed = parseXml(xml, { position: false });
    return extractDitaDocumentTitleFromDocument(parsed.document);
  } catch {
    return null;
  }
}

/**
 * Detect which DITA topic type a document's root element declares.
 *
 * Specialized or non-topic roots return `null`, so callers can keep showing a neutral
 * icon instead of guessing. Used by the workspace scan to label map-tree rows with the
 * real type of the referenced file rather than the optional `type=` attribute.
 */
export function extractDitaTopicTypeFromDocument(
  document: slimdom.Document,
): DitaTopicTemplateType | null {
  const root = document.documentElement;
  if (!root) return null;
  const tagName = root.tagName;
  if (!DITA_TOPIC_ROOT_TAGS.has(tagName)) return null;
  return tagName as DitaTopicTemplateType;
}

/** Detect the DITA topic type of a topic XML string (`null` when unknown or not a topic). */
export function extractDitaTopicType(xml: string): DitaTopicTemplateType | null {
  try {
    const parsed = parseXml(xml, { position: false });
    return extractDitaTopicTypeFromDocument(parsed.document);
  } catch {
    return null;
  }
}

function isSubmapElement(tagName: string, href?: string, format?: string): boolean {
  if (tagName === 'mapref' || format === 'ditamap' || format === 'bookmap') return true;
  if (!href) return false;
  // `.bookmap` is a `<map>` specialization and is referenced exactly like a `.ditamap`.
  return /\.(?:ditamap|bookmap)(#|$)/i.test(href.trim());
}

/**
 * Extract the inline key value of a map entry exactly like the Keyspace indexer does, so the Map
 * tree, the inspector and the Keyspace panel always agree on which element holds the value.
 */
function extractMapNodeInlineText(el: slimdom.Element): {
  text?: string;
  source: DitaMapInlineTextSource;
} {
  const topicmeta = findDirectChildElement(el, 'topicmeta');
  if (topicmeta) {
    const keywords = findDirectChildElement(topicmeta, 'keywords');
    if (keywords) {
      const keywordText = extractElementPlainText(findDirectChildElement(keywords, 'keyword'));
      if (keywordText) return { text: keywordText, source: 'keyword' };
    }

    const linktextText = extractElementPlainText(findDirectChildElement(topicmeta, 'linktext'));
    if (linktextText) return { text: linktextText, source: 'linktext' };

    const navtitleText = extractElementPlainText(findDirectChildElement(topicmeta, 'navtitle'));
    if (navtitleText) return { text: navtitleText, source: 'navtitle' };
  }

  const attrNavtitle = el.getAttribute('navtitle')?.trim();
  if (attrNavtitle) return { text: attrNavtitle, source: 'navtitle' };

  return { source: 'none' };
}

function resolveMapNodeLabel(el: slimdom.Element, rawAttrs: XmlAttributeEntry[]): string {
  const navtitleAttr = getRawAttr(rawAttrs, 'navtitle')?.trim();
  if (navtitleAttr) return navtitleAttr;

  const topicmeta = findDirectChildElement(el, 'topicmeta');
  const metaNavtitle = topicmeta
    ? extractElementPlainText(findDirectChildElement(topicmeta, 'navtitle'))
    : '';
  if (metaNavtitle) return metaNavtitle;

  const keys = getRawAttr(rawAttrs, 'keys')?.trim();
  if (keys) return `key: ${keys}`;

  const href = getRawAttr(rawAttrs, 'href')?.trim();
  if (href) return href;

  return `<${el.tagName}>`;
}

function getDirectTreeChildrenElements(parent: slimdom.Element): slimdom.Element[] {
  const out: slimdom.Element[] = [];
  for (const child of parent.childNodes) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    const el = child as slimdom.Element;
    if (DITA_MAP_TREE_NODE_TAGS.has(el.tagName)) {
      out.push(el);
    }
  }
  return out;
}

function computeElementPath(root: slimdom.Element, target: slimdom.Element): number[] {
  const path: number[] = [];
  let current: slimdom.Node | null = target;

  while (current && current !== root) {
    const parent: slimdom.Node | null = current.parentNode;
    if (!parent || parent.nodeType !== ELEMENT_NODE) break;

    let elemIdx = 0;
    for (const child of parent.childNodes) {
      if (child.nodeType !== ELEMENT_NODE) continue;
      if (child === current) {
        path.unshift(elemIdx);
        break;
      }
      elemIdx++;
    }
    current = parent;
  }

  return path;
}

function countCommentsAndPis(root: slimdom.Element): { commentCount: number; piCount: number } {
  let commentCount = 0;
  let piCount = 0;

  const walk = (node: slimdom.Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === COMMENT_NODE) {
        commentCount++;
      } else if (child.nodeType === PROCESSING_INSTRUCTION_NODE) {
        piCount++;
      } else if (child.nodeType === ELEMENT_NODE) {
        walk(child);
      }
    }
  };

  if (root.ownerDocument) {
    walk(root.ownerDocument);
  } else {
    walk(root);
  }
  return { commentCount, piCount };
}

function applyElementAttrsPreservingOrder(
  doc: slimdom.Document,
  el: slimdom.Element,
  nextRawAttrs: readonly XmlAttributeEntry[],
): void {
  const existing = Array.from(el.attributes);
  for (const attr of existing) {
    el.removeAttributeNode(attr);
  }

  for (const entry of nextRawAttrs) {
    let ns: string | null = entry.namespaceURI ?? null;
    if (entry.name === 'xmlns' || entry.name.startsWith('xmlns:')) {
      ns = XMLNS_NS;
    } else if (entry.name.startsWith('xml:')) {
      ns = XML_NS;
    }
    const attrNode = doc.createAttributeNS(ns, entry.name);
    attrNode.value = entry.value;
    el.setAttributeNodeNS(attrNode);
  }
}

/**
 * OASIS DITA 1.3 ordered child slots for the Bookmap element families (Phase 25 Stage 3).
 *
 * Each entry lists the container's slots in declaration order; tags sharing one inner array are
 * alternatives of the same slot (`part | chapter`) and may interleave freely. Tags that are not
 * listed keep their current position and are never reordered.
 *
 * Only genuinely ordered containers appear here — navigation containers such as `<part>` or
 * `<chapter>` keep tree-index semantics so drag-and-drop reordering inside them still works.
 */
const MAP_CHILD_SLOT_GROUPS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  bookmap: [
    ['booktitle'],
    ['bookmeta'],
    ['frontmatter'],
    ['part', 'chapter'],
    ['appendix'],
    ['backmatter'],
    ['reltable'],
  ],
  booktitle: [['booklibrary'], ['mainbooktitle'], ['booktitlealt']],
  // Slot order mirrors `bookmeta.content` in OASIS `bookmap.mod`: author* → source? →
  // publisherinformation* → … → bookid? → bookchangehistory* → bookrights* → data*. Listing
  // `bookid` before `author` produced XML that DITA-OT rejects under `--validate=yes`.
  bookmeta: [
    ['linktext'],
    ['searchtitle'],
    ['shortdesc'],
    ['author'],
    ['source'],
    ['publisherinformation'],
    ['critdates'],
    ['permissions'],
    ['metadata'],
    ['audience'],
    ['category'],
    ['keywords'],
    ['prodinfo'],
    ['othermeta'],
    ['resourceid'],
    ['ux-window'],
    ['bookid'],
    ['bookchangehistory'],
    ['bookrights'],
    ['data'],
  ],
  bookid: [['bookpartno'], ['edition'], ['isbn'], ['booknumber'], ['volume'], ['maintainer']],
  bookrights: [['copyrfirst'], ['copyrlast'], ['bookowner'], ['bookrestriction'], ['summary']],
  bookowner: [['person'], ['organization']],
  // `publisher` / `publishername` / `publishtype` are `data` / `published` specializations, so they
  // belong after `printlocation` / `published` rather than before them.
  publisherinformation: [
    ['person', 'organization'],
    ['printlocation'],
    ['published'],
    ['publisher', 'publishername', 'publishtype'],
  ],
  bookevent: [['bookeventtype'], ['revision'], ['person'], ['organization'], ['summary']],
  bookchangehistory: [['bookevent']],
};

/** 0-based slot index of `tag` inside `groups`, or `-1` when the tag is not part of the model. */
function slotRankOf(groups: readonly (readonly string[])[], tag: string): number {
  for (let i = 0; i < groups.length; i++) {
    if (groups[i]!.includes(tag)) return i;
  }
  return -1;
}

/**
 * Resolve the DOM sibling before which elements of `insertedTagNames` must be inserted so they
 * land in their OASIS slot. Returns `undefined` when the model has no opinion (unknown tag or
 * container without an ordered model) so the caller keeps its tree-index behaviour.
 */
function findSlotOrderedAnchor(
  parentEl: slimdom.Element,
  groups: readonly (readonly string[])[],
  insertedTagNames: readonly string[],
): slimdom.Node | null | undefined {
  const ranks = insertedTagNames.map((tag) => slotRankOf(groups, tag)).filter((rank) => rank >= 0);
  if (ranks.length === 0) return undefined;
  const maxRank = Math.max(...ranks);

  for (const child of parentEl.childNodes) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    const rank = slotRankOf(groups, (child as slimdom.Element).tagName);
    if (rank > maxRank) return child;
  }
  return null;
}

/**
 * Find the DOM sibling node before which a newly moved/inserted tree element should be placed
 * inside `parentEl` so non-tree metadata (`<title>`, `<booktitle>`, `<bookmeta>`, `<topicmeta>`)
 * stays at the top and trailing `<reltable>` remains at the end.
 *
 * When the parent declares an OASIS slot order (Bookmap families) and the inserted tags belong to
 * it, the slot order wins over the requested tree index so a drop can never produce invalid XML.
 */
function findDomInsertionAnchor(
  parentEl: slimdom.Element,
  remainingTreeChildren: readonly slimdom.Element[],
  adjustedTreeIndex: number,
  insertedTagNames: readonly string[] = [],
): slimdom.Node | null {
  const groups = MAP_CHILD_SLOT_GROUPS[parentEl.tagName];
  if (groups && insertedTagNames.length > 0) {
    const slotAnchor = findSlotOrderedAnchor(parentEl, groups, insertedTagNames);
    if (slotAnchor !== undefined) return slotAnchor;
  }

  const clamped = Math.max(0, Math.min(adjustedTreeIndex, remainingTreeChildren.length));
  if (clamped < remainingTreeChildren.length) {
    return remainingTreeChildren[clamped]!;
  }
  if (remainingTreeChildren.length > 0) {
    return remainingTreeChildren[remainingTreeChildren.length - 1]!.nextSibling;
  }

  for (const child of parentEl.childNodes) {
    if (child.nodeType === ELEMENT_NODE) {
      const childEl = child as slimdom.Element;
      if (childEl.tagName === 'reltable') {
        return childEl;
      }
    }
  }
  return null;
}

/**
 * Parse a DITA `.ditamap` / `.bookmap` into a structured `ParsedDitaMap` tree while
 * capturing exact element paths, attributes in original XML order, and source positions.
 */
export function parseDitaMap(xml: string): ParsedDitaMap {
  const parsed = parseXml(xml, { position: true });
  const root = parsed.document.documentElement;
  if (!root || !DITA_MAP_ROOT_TAGS.has(root.tagName)) {
    throw new Error(
      `Expected <map> or <bookmap> root element, got <${root?.tagName ?? 'none'}>.`,
    );
  }
  return parseDitaMapFromDocument(parsed.document, parsed.doctype);
}

/**
 * Build a `ParsedDitaMap` from an already-parsed slimdom document.
 *
 * Callers that parsed the XML themselves (e.g. `tryParseDitaMap`) must reuse this so the
 * same bytes are never parsed twice; `doctype` feeds `preservedMetaSummary.hasDoctype`.
 */
export function parseDitaMapFromDocument(
  document: slimdom.Document,
  doctype?: { name: string; publicId: string; systemId: string } | null,
): ParsedDitaMap {
  const root = document.documentElement;
  if (!root || !DITA_MAP_ROOT_TAGS.has(root.tagName)) {
    throw new Error(
      `Expected <map> or <bookmap> root element, got <${root?.tagName ?? 'none'}>.`,
    );
  }

  const kind: DitaMapKind = root.tagName === 'bookmap' ? 'bookmap' : 'map';
  const rootAttrs = extractElementAttrs(root);
  const title =
    extractDitaDocumentTitleFromDocument(document) ?? 'Untitled Map';

  const references: DitaMapReferenceInfo[] = [];
  let hasReltable = false;
  let hasTopicmeta = false;

  const collectSubtreeRefs = (container: slimdom.Element, containerPath: number[]) => {
    let elemIdx = 0;
    for (const child of container.childNodes) {
      if (child.nodeType !== ELEMENT_NODE) continue;
      const el = child as slimdom.Element;
      const currentPath = [...containerPath, elemIdx];
      elemIdx++;

      const href = el.getAttribute('href');
      if (href) {
        const format = el.getAttribute('format') ?? undefined;
        const scope = el.getAttribute('scope') ?? undefined;
        const range = getNodeSourceRange(el);
        references.push({
          elementPath: currentPath,
          tagName: el.tagName,
          href,
          format,
          scope,
          isSubmapRef: isSubmapElement(el.tagName, href, format),
          line: range.open?.line,
          column: range.open?.column,
        });
      }
      collectSubtreeRefs(el, currentPath);
    }
  };

  const collectTreeNodes = (parent: slimdom.Element, parentPath: number[]): DitaMapTreeNode[] => {
    const result: DitaMapTreeNode[] = [];
    let elemIdx = 0;

    for (const child of parent.childNodes) {
      if (child.nodeType !== ELEMENT_NODE) continue;
      const el = child as slimdom.Element;
      const currentPath = [...parentPath, elemIdx];
      elemIdx++;

      if (el.tagName === 'reltable') hasReltable = true;
      if (el.tagName === 'topicmeta') hasTopicmeta = true;

      if (!DITA_MAP_TREE_NODE_TAGS.has(el.tagName)) {
        // Non-tree metadata or <reltable> subtree: still inspect descendants for href references
        const href = el.getAttribute('href');
        if (href) {
          const format = el.getAttribute('format') ?? undefined;
          const scope = el.getAttribute('scope') ?? undefined;
          const range = getNodeSourceRange(el);
          references.push({
            elementPath: currentPath,
            tagName: el.tagName,
            href,
            format,
            scope,
            isSubmapRef: isSubmapElement(el.tagName, href, format),
            line: range.open?.line,
            column: range.open?.column,
          });
        }
        collectSubtreeRefs(el, currentPath);
        continue;
      }

      const rawAttrs = extractElementAttrs(el);
      const href = getRawAttr(rawAttrs, 'href');
      const format = getRawAttr(rawAttrs, 'format');
      const scope = getRawAttr(rawAttrs, 'scope');
      const submap = isSubmapElement(el.tagName, href, format);
      const range = getNodeSourceRange(el);
      const topicmeta = findDirectChildElement(el, 'topicmeta');
      const metaNavtitle = topicmeta
        ? extractElementPlainText(findDirectChildElement(topicmeta, 'navtitle'))
        : '';
      const inline = extractMapNodeInlineText(el);

      if (href) {
        references.push({
          elementPath: currentPath,
          tagName: el.tagName,
          href,
          format,
          scope,
          isSubmapRef: submap,
          line: range.open?.line,
          column: range.open?.column,
        });
      }

      const childNodes = collectTreeNodes(el, currentPath);
      const canContainChildren = DITA_MAP_CONTAINER_NODE_TAGS.has(el.tagName);

      result.push({
        id: `node:${currentPath.join('.')}`,
        elementPath: currentPath,
        tagName: el.tagName,
        label: resolveMapNodeLabel(el, rawAttrs),
        href,
        keys: getRawAttr(rawAttrs, 'keys'),
        keyref: getRawAttr(rawAttrs, 'keyref'),
        navtitle: getRawAttr(rawAttrs, 'navtitle') ?? (metaNavtitle || undefined),
        format,
        scope,
        processingRole: getRawAttr(rawAttrs, 'processing-role'),
        toc: getRawAttr(rawAttrs, 'toc'),
        topicType: getRawAttr(rawAttrs, 'type'),
        rawAttrs,
        isSubmapRef: submap,
        inlineText: inline.text,
        inlineTextSource: inline.source,
        line: range.open?.line,
        column: range.open?.column,
        children: canContainChildren
          ? childNodes
          : childNodes.length > 0
            ? childNodes
            : undefined,
      });
    }

    return result;
  };

  const nodes = collectTreeNodes(root, []);
  const { commentCount, piCount } = countCommentsAndPis(root);

  return {
    kind,
    rootTag: root.tagName,
    id: getRawAttr(rootAttrs, 'id'),
    title,
    rootAttrs,
    nodes,
    preservedMetaSummary: {
      hasDoctype: Boolean(doctype),
      commentCount,
      piCount,
      hasReltable,
      hasTopicmeta,
    },
    references,
    ...(kind === 'bookmap' ? { bookMeta: extractBookmapMetadataFromDocument(document) } : {}),
  };
}

export type TryParseDitaMapResult =
  | { ok: true; parsed: ParsedDitaMap }
  | { ok: false; error: XmlParseError };

const NON_MAP_ROOT_ERROR_LINE = 1;

/**
 * Parse a `.ditamap` exactly once and return either its structured tree or a
 * structured parse error. Non-`<map>` roots are reported as `ok: false` with the
 * same message `parseDitaMap` throws, so callers never need a second parse to
 * distinguish "malformed XML" from "not a map".
 */
export function tryParseDitaMap(xml: string): TryParseDitaMapResult {
  const check = checkXmlWellFormed(xml, { position: true });
  if (!check.ok) return { ok: false, error: check.error };
  const root = check.parsed.document.documentElement;
  if (!root || !DITA_MAP_ROOT_TAGS.has(root.tagName)) {
    return {
      ok: false,
      error: {
        message: `Expected <map> or <bookmap> root element, got <${root?.tagName ?? 'none'}>.`,
        line: NON_MAP_ROOT_ERROR_LINE,
        column: NON_MAP_ROOT_ERROR_LINE,
        offset: 0,
      },
    };
  }
  return {
    ok: true,
    parsed: parseDitaMapFromDocument(check.parsed.document, check.parsed.doctype),
  };
}

/** Title + root topic type of a DITA document from a single parse. */
export interface DitaDocumentSummary {
  title: string | null;
  topicType: DitaTopicTemplateType | null;
  wellFormed: boolean;
  error?: XmlParseError;
}

/**
 * Extract a topic/map document's title and root topic type with one parse.
 *
 * `scanWorkspace` previously parsed every topic twice (`extractDitaDocumentTitle`
 * + `extractDitaTopicType`); callers should use this instead.
 */
export function extractDitaDocumentSummary(xml: string): DitaDocumentSummary {
  const check = checkXmlWellFormed(xml, { position: false });
  if (!check.ok) {
    return { title: null, topicType: null, wellFormed: false, error: check.error };
  }
  return {
    title: extractDitaDocumentTitleFromDocument(check.parsed.document),
    topicType: extractDitaTopicTypeFromDocument(check.parsed.document),
    wellFormed: true,
  };
}

function isDescendantOrSelf(candidate: slimdom.Element, potentialAncestor: slimdom.Element): boolean {
  let curr: slimdom.Node | null = candidate;
  while (curr) {
    if (curr === potentialAncestor) return true;
    curr = curr.parentNode;
  }
  return false;
}

function resolveTargetParentElement(
  parsed: ParsedXmlDocument,
  parentPath: number[] | null,
): slimdom.Element | null {
  const root = parsed.document.documentElement;
  if (!root) return null;
  if (!parentPath || parentPath.length === 0) return root;
  return findDomElementByPath(parsed.document, parentPath);
}

/**
 * Move one or more map tree nodes inside the same `.ditamap` DOM while preserving
 * all metadata, comments, PIs, DOCTYPE, and attribute order.
 * Follows `react-arborist` pre-removal `index` semantics.
 */
export function moveMapNodes(
  xml: string,
  dragPaths: readonly (readonly number[])[],
  targetParentPath: number[] | null,
  targetTreeIndex: number,
): { xml: string; moved: boolean } {
  if (dragPaths.length === 0) return { xml, moved: false };

  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return { xml, moved: false };

  const targetParentEl = resolveTargetParentElement(parsed, targetParentPath);
  if (!targetParentEl) return { xml, moved: false };

  const rawDragged: slimdom.Element[] = [];
  for (const path of dragPaths) {
    if (path.length === 0) continue;
    const el = findDomElementByPath(parsed.document, path);
    if (el && el !== root && !rawDragged.includes(el)) {
      rawDragged.push(el);
    }
  }
  if (rawDragged.length === 0) return { xml, moved: false };

  // Filter out dragged nodes whose ancestor is also dragged, preserving selection order
  const draggedSet = new Set(rawDragged);
  const topDragged = rawDragged.filter((el) => {
    let p = el.parentNode;
    while (p && p.nodeType === ELEMENT_NODE) {
      if (draggedSet.has(p as slimdom.Element)) return false;
      p = p.parentNode;
    }
    return true;
  });

  // Prevent cycles: target parent cannot be inside (or equal to) any dragged element
  for (const el of topDragged) {
    if (isDescendantOrSelf(targetParentEl, el)) {
      return { xml, moved: false };
    }
  }

  // Compute post-removal index matching react-arborist pre-removal slot semantics
  const preRemovalTreeChildren = getDirectTreeChildrenElements(targetParentEl);
  const slot = Math.max(0, Math.min(targetTreeIndex, preRemovalTreeChildren.length));
  const topDraggedSet = new Set(topDragged);
  let shift = 0;
  for (let i = 0; i < slot; i++) {
    if (topDraggedSet.has(preRemovalTreeChildren[i]!)) {
      shift++;
    }
  }
  const adjustedTreeIndex = slot - shift;

  for (const el of topDragged) {
    el.parentNode?.removeChild(el);
  }

  const remainingTreeChildren = getDirectTreeChildrenElements(targetParentEl);
  const anchor = findDomInsertionAnchor(
    targetParentEl,
    remainingTreeChildren,
    adjustedTreeIndex,
    topDragged.map((el) => el.tagName),
  );

  for (const el of topDragged) {
    targetParentEl.insertBefore(el, anchor);
  }

  return {
    xml: serializeXml(parsed),
    moved: true,
  };
}

function rewriteSubtreeHrefs(
  el: slimdom.Element,
  rewriteHref: (href: string) => string,
): void {
  const href = el.getAttribute('href');
  if (href) {
    el.setAttribute('href', rewriteHref(href));
  }
  for (const child of el.childNodes) {
    if (child.nodeType === ELEMENT_NODE) {
      rewriteSubtreeHrefs(child as slimdom.Element, rewriteHref);
    }
  }
}

/**
 * Move a map node (and its entire subtree, metadata, comments, and attributes)
 * from `sourceXml` into `targetXml` at `targetParentPath` / `targetTreeIndex`,
 * optionally rewriting local `href` attributes to match the destination map's directory.
 */
export function transferMapNode(
  sourceXml: string,
  sourcePath: readonly number[],
  targetXml: string,
  targetParentPath: readonly number[] | null,
  targetTreeIndex: number,
  rewriteHref?: (href: string) => string,
): { sourceXml: string; targetXml: string; moved: boolean } {
  if (sourcePath.length === 0) {
    return { sourceXml, targetXml, moved: false };
  }

  const parsedSource = parseXml(sourceXml, { position: false });
  const sourceRoot = parsedSource.document.documentElement;
  if (!sourceRoot) return { sourceXml, targetXml, moved: false };

  const sourceEl = findDomElementByPath(parsedSource.document, sourcePath);
  if (!sourceEl || sourceEl === sourceRoot || !sourceEl.parentNode) {
    return { sourceXml, targetXml, moved: false };
  }

  const parsedTarget = parseXml(targetXml, { position: false });
  const targetRoot = parsedTarget.document.documentElement;
  if (!targetRoot) return { sourceXml, targetXml, moved: false };

  const targetParentEl = resolveTargetParentElement(
    parsedTarget,
    targetParentPath ? [...targetParentPath] : null,
  );
  if (!targetParentEl) return { sourceXml, targetXml, moved: false };

  // Import node deeply into target slimdom Document
  const imported = parsedTarget.document.importNode(sourceEl, true) as slimdom.Element;
  if (rewriteHref) {
    rewriteSubtreeHrefs(imported, rewriteHref);
  }

  const remainingTreeChildren = getDirectTreeChildrenElements(targetParentEl);
  const anchor = findDomInsertionAnchor(
    targetParentEl,
    remainingTreeChildren,
    targetTreeIndex,
    [imported.tagName],
  );
  targetParentEl.insertBefore(imported, anchor);

  sourceEl.parentNode.removeChild(sourceEl);

  return {
    sourceXml: serializeXml(parsedSource),
    targetXml: serializeXml(parsedTarget),
    moved: true,
  };
}

export interface InsertMapNodeOptions {
  parentPath: number[] | null;
  index?: number;
  tagName: string;
  attrs?: readonly XmlAttributeEntry[];
  navtitle?: string;
  /** Optional inline keyword text nested inside `<topicmeta><keywords><keyword>...</keyword></keywords></topicmeta>` (useful for `<keydef>`). */
  keydefKeyword?: string;
  /** Optional `<topicmeta><linktext>...</linktext>` value (useful for `<keydef>` bound to a URL/file). */
  keydefLinktext?: string;
  /** Store `navtitle` inside `<topicmeta><navtitle>` instead of `@navtitle` attribute. */
  useTopicmetaNavtitle?: boolean;
}

/**
 * Insert a new map tree entry (`topicref`, `mapref`, `topichead`, `topicgroup`, `keydef`, `chapter`, etc.)
 * into the DOM at the given parent path and tree index, returning serialized XML and the new element path.
 */
export function insertMapNode(
  xml: string,
  options: InsertMapNodeOptions,
): { xml: string; insertedPath: number[] } {
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) {
    throw new Error('Cannot insert map node into an XML document without a root element.');
  }

  const doc = parsed.document;
  const parentEl = resolveTargetParentElement(parsed, options.parentPath) ?? root;
  const el = doc.createElementNS(null, options.tagName);

  let finalAttrs: XmlAttributeEntry[] = [...(options.attrs ?? [])];
  const trimmedNavtitle = options.navtitle?.trim();
  const trimmedLinktext = options.keydefLinktext?.trim();
  const trimmedKeyword = options.keydefKeyword?.trim();

  if (trimmedNavtitle && !options.useTopicmetaNavtitle && !getRawAttr(finalAttrs, 'navtitle')) {
    finalAttrs = setRawAttr(finalAttrs, 'navtitle', trimmedNavtitle);
  }

  applyElementAttrsPreservingOrder(doc, el, finalAttrs);

  if (
    (trimmedNavtitle && options.useTopicmetaNavtitle) ||
    trimmedLinktext ||
    trimmedKeyword
  ) {
    const topicmeta = doc.createElementNS(null, 'topicmeta');
    // DITA 1.3 <topicmeta> order: <navtitle> -> <linktext> -> <keywords>
    if (trimmedNavtitle && options.useTopicmetaNavtitle) {
      const navtitleEl = doc.createElementNS(null, 'navtitle');
      navtitleEl.appendChild(doc.createTextNode(trimmedNavtitle));
      topicmeta.appendChild(navtitleEl);
    }
    if (trimmedLinktext) {
      const linktextEl = doc.createElementNS(null, 'linktext');
      linktextEl.appendChild(doc.createTextNode(trimmedLinktext));
      topicmeta.appendChild(linktextEl);
    }
    if (trimmedKeyword) {
      const keywords = doc.createElementNS(null, 'keywords');
      const kw = doc.createElementNS(null, 'keyword');
      kw.appendChild(doc.createTextNode(trimmedKeyword));
      keywords.appendChild(kw);
      topicmeta.appendChild(keywords);
    }
    el.appendChild(topicmeta);
  }

  const existingTreeChildren = getDirectTreeChildrenElements(parentEl);
  const targetIdx =
    options.index === undefined
      ? existingTreeChildren.length
      : Math.max(0, Math.min(options.index, existingTreeChildren.length));
  const anchor = findDomInsertionAnchor(parentEl, existingTreeChildren, targetIdx, [
    options.tagName,
  ]);

  parentEl.insertBefore(el, anchor);

  return {
    xml: serializeXml(parsed),
    insertedPath: computeElementPath(root, el),
  };
}

/**
 * Remove a map node identified by `targetPath` from the Map DOM.
 */
export function deleteMapNode(
  xml: string,
  targetPath: readonly number[],
): { xml: string; deleted: boolean } {
  if (targetPath.length === 0) return { xml, deleted: false };
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return { xml, deleted: false };

  const target = findDomElementByPath(parsed.document, targetPath);
  if (!target || target === root || !target.parentNode) {
    return { xml, deleted: false };
  }

  target.parentNode.removeChild(target);
  return {
    xml: serializeXml(parsed),
    deleted: true,
  };
}

/**
 * Set, update in-place, or remove (`value === null`) an attribute on a map root or node
 * while preserving exact XML attribute ordering.
 */
export function updateMapNodeAttr(
  xml: string,
  targetPath: readonly number[] | null,
  attrName: string,
  value: string | null,
): { xml: string } {
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return { xml };

  const target =
    !targetPath || targetPath.length === 0
      ? root
      : findDomElementByPath(parsed.document, targetPath);
  if (!target) return { xml };

  const existing = extractElementAttrs(target);
  const next = setRawAttr(existing, attrName, value);
  applyElementAttrsPreservingOrder(parsed.document, target, next);

  return {
    xml: serializeXml(parsed),
  };
}

/**
 * Rename one whitespace-separated token of a map node's `keys` attribute (DITA 1.3 key names are
 * NMTOKENs, so `<keydef keys="a b c">` defines three keys). Every other token and the exact
 * attribute order are preserved, so a Keyspace rename only touches the renamed token in the XML.
 */
export function renameMapNodeKeyToken(
  xml: string,
  targetPath: readonly number[] | null,
  fromKey: string,
  toKey: string,
): { xml: string; changed: boolean } {
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return { xml, changed: false };

  const target =
    !targetPath || targetPath.length === 0
      ? root
      : findDomElementByPath(parsed.document, targetPath);
  if (!target) return { xml, changed: false };

  const existing = extractElementAttrs(target);
  const keysEntry = existing.find((entry) => entry.name === 'keys' && !entry.namespaceURI);
  if (!keysEntry) return { xml, changed: false };

  const tokens = keysEntry.value.split(/\s+/).filter(Boolean);
  const tokenIndex = tokens.indexOf(fromKey);
  const trimmedToKey = toKey.trim();
  if (tokenIndex < 0 || !trimmedToKey) return { xml, changed: false };

  tokens[tokenIndex] = trimmedToKey;
  const next = setRawAttr(existing, 'keys', tokens.join(' '));
  applyElementAttrsPreservingOrder(parsed.document, target, next);

  return { xml: serializeXml(parsed), changed: true };
}

/** Where the human-readable value of a key definition lives in the DITA map source. */
export type MapKeyValueSource = 'keyword' | 'linktext' | 'navtitle';

/**
 * Rewrite the display value of a key definition (`<topicmeta>/<keywords>/<keyword>`,
 * `<topicmeta>/<linktext>`, `<topicmeta>/<navtitle>` or a `@navtitle` attribute) in place.
 *
 * Only pure-text values are rewritten: when the holder mixes in inline markup the edit is refused
 * (`changed: false`) so a Keyspace value edit can never silently drop elements. The value's element
 * and every attribute stay untouched, so the serialized map keeps its exact formatting.
 */
export function updateMapKeyValueText(
  xml: string,
  targetPath: readonly number[],
  source: MapKeyValueSource,
  value: string,
): { xml: string; changed: boolean } {
  const trimmed = value.trim();
  if (!trimmed || !targetPath || targetPath.length === 0) return { xml, changed: false };

  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return { xml, changed: false };

  const target = findDomElementByPath(parsed.document, targetPath);
  if (!target || target === root) return { xml, changed: false };

  const topicmeta = findDirectChildElement(target, 'topicmeta');

  if (source === 'navtitle') {
    const metaNav = topicmeta ? findDirectChildElement(topicmeta, 'navtitle') : null;
    if (!metaNav) {
      const existing = extractElementAttrs(target);
      const navtitleEntry = existing.find(
        (entry) => entry.name === 'navtitle' && !entry.namespaceURI,
      );
      if (!navtitleEntry) return { xml, changed: false };
      applyElementAttrsPreservingOrder(
        parsed.document,
        target,
        setRawAttr(existing, 'navtitle', trimmed),
      );
      return { xml: serializeXml(parsed), changed: true };
    }
    if (!setElementPlainText(parsed.document, metaNav, trimmed)) return { xml, changed: false };
    return { xml: serializeXml(parsed), changed: true };
  }

  if (!topicmeta) return { xml, changed: false };

  let holder: slimdom.Element | null = null;
  if (source === 'keyword') {
    const keywords = findDirectChildElement(topicmeta, 'keywords');
    holder = keywords ? findDirectChildElement(keywords, 'keyword') : null;
  } else {
    holder = findDirectChildElement(topicmeta, 'linktext');
  }

  if (!holder) return { xml, changed: false };
  if (!setElementPlainText(parsed.document, holder, trimmed)) return { xml, changed: false };
  return { xml: serializeXml(parsed), changed: true };
}

/** Replace an element's children with one text node, refusing when it holds child elements. */
function setElementPlainText(
  doc: slimdom.Document,
  el: slimdom.Element,
  text: string,
): boolean {
  for (const child of el.childNodes) {
    if (child.nodeType === ELEMENT_NODE) return false;
  }
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
  el.appendChild(doc.createTextNode(text));
  return true;
}

/** DITA 1.3 `<topicmeta>` child order; used to insert a missing metadata element in the right slot. */
const TOPICMETA_CHILD_ORDER: readonly string[] = [
  'navtitle',
  'linktext',
  'shortdesc',
  'keywords',
  'author',
  'critdates',
  'othermeta',
];

function hasElementChild(el: slimdom.Element): boolean {
  for (const child of el.childNodes) {
    if (child.nodeType === ELEMENT_NODE) return true;
  }
  return false;
}

/** True when an element holds no element, comment, or PI children (only text/whitespace). */
function isEmptyMetadataContainer(el: slimdom.Element): boolean {
  for (const child of el.childNodes) {
    if (
      child.nodeType === ELEMENT_NODE ||
      child.nodeType === COMMENT_NODE ||
      child.nodeType === PROCESSING_INSTRUCTION_NODE
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Drop indentation-only text so a map entry that just lost its last child serializes self-closing
 * (`<keydef keys="x"/>`) instead of emitting empty indented lines.
 */
function collapseFormattingWhitespace(el: slimdom.Element): void {
  if (!isEmptyMetadataContainer(el)) return;
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === TEXT_NODE) el.removeChild(child);
  }
}

/**
 * Insert `child` beside its siblings following DITA's element order, so a newly created
 * `<navtitle>` / `<linktext>` / `<keywords>` never lands after a later-slot sibling.
 */
function insertChildInOrder(parent: slimdom.Element, child: slimdom.Element): void {
  const childRank = TOPICMETA_CHILD_ORDER.indexOf(child.tagName);

  if (childRank >= 0) {
    for (const sibling of parent.childNodes) {
      if (sibling.nodeType !== ELEMENT_NODE) continue;
      const rank = TOPICMETA_CHILD_ORDER.indexOf((sibling as slimdom.Element).tagName);
      if (rank > childRank) {
        parent.insertBefore(child, sibling);
        return;
      }
    }
  }

  const last = parent.lastChild;
  if (last && last.nodeType === TEXT_NODE && (last.nodeValue ?? '').trim().length === 0) {
    parent.insertBefore(child, last);
    return;
  }
  parent.appendChild(child);
}

/**
 * Create `<topicmeta>` as the first child of a map entry: DITA 1.3 places `topicmeta` before every
 * navigational child, so the new metadata element is inserted ahead of the existing tree children.
 */
function insertTopicmetaFirst(target: slimdom.Element, topicmeta: slimdom.Element): void {
  for (const child of target.childNodes) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    target.insertBefore(topicmeta, child);
    return;
  }
  target.appendChild(topicmeta);
}

/**
 * Set, replace, or clear the inline text value of a key (`<topicmeta>/<keywords>/<keyword>` for
 * `'keyword'`, `<topicmeta>/<linktext>` for `'linktext'`) without touching anything else.
 *
 * - Non-empty value: an existing pure-text holder is updated in place (attributes kept); when the
 *   holder mixes inline markup the edit is refused (`changed: false`). A missing holder is created
 *   minimally — `<topicmeta>` is added first (before non-metadata children), then `<linktext>` or
 *   `<keywords><keyword>` at its DITA 1.3 position inside `<topicmeta>`.
 * - Empty / `null` value: a pure-text holder is removed, and `<keywords>` / `<topicmeta>` are
 *   dropped once they contain no element/comment/PI children any more. Nothing to remove means
 *   `changed: false`, so callers can skip a save.
 */
export function upsertMapKeyInlineText(
  xml: string,
  targetPath: readonly number[],
  source: 'keyword' | 'linktext',
  value: string | null,
): { xml: string; changed: boolean } {
  if (!targetPath || targetPath.length === 0) return { xml, changed: false };

  const trimmed = value?.trim() ?? '';
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return { xml, changed: false };

  const target = findDomElementByPath(parsed.document, targetPath);
  if (!target || target === root) return { xml, changed: false };

  const doc = parsed.document;
  const topicmeta = findDirectChildElement(target, 'topicmeta');
  const keywords = topicmeta ? findDirectChildElement(topicmeta, 'keywords') : null;
  const holder =
    source === 'keyword'
      ? keywords
        ? findDirectChildElement(keywords, 'keyword')
        : null
      : topicmeta
        ? findDirectChildElement(topicmeta, 'linktext')
        : null;

  if (trimmed) {
    if (holder) {
      if (!setElementPlainText(doc, holder, trimmed)) return { xml, changed: false };
      return { xml: serializeXml(parsed), changed: true };
    }

    let targetTopicmeta = topicmeta;
    if (!targetTopicmeta) {
      targetTopicmeta = doc.createElementNS(null, 'topicmeta');
      insertTopicmetaFirst(target, targetTopicmeta);
    }

    if (source === 'keyword') {
      let targetKeywords = keywords;
      if (!targetKeywords) {
        targetKeywords = doc.createElementNS(null, 'keywords');
        insertChildInOrder(targetTopicmeta, targetKeywords);
      }
      const kw = doc.createElementNS(null, 'keyword');
      kw.appendChild(doc.createTextNode(trimmed));
      targetKeywords.appendChild(kw);
    } else {
      const linktextEl = doc.createElementNS(null, 'linktext');
      linktextEl.appendChild(doc.createTextNode(trimmed));
      insertChildInOrder(targetTopicmeta, linktextEl);
    }

    return { xml: serializeXml(parsed), changed: true };
  }

  if (!holder) return { xml, changed: false };
  if (hasElementChild(holder)) return { xml, changed: false };

  holder.parentNode?.removeChild(holder);

  if (source === 'keyword' && keywords && isEmptyMetadataContainer(keywords)) {
    keywords.parentNode?.removeChild(keywords);
  }
  if (topicmeta && isEmptyMetadataContainer(topicmeta)) {
    topicmeta.parentNode?.removeChild(topicmeta);
  }

  collapseFormattingWhitespace(target);

  return { xml: serializeXml(parsed), changed: true };
}

/**
 * Delete one key from a map entry's `@keys` attribute.
 *
 * A `<keydef>` that defines exactly this one key is removed entirely (`removedElement: true`).
 * Everything else — a `<keydef keys="a b">` defining several keys, or a navigational element such
 * as `<topicref keys="a">` — only loses that token, and `@keys` itself is dropped when it would
 * become empty. Attribute order, DOCTYPE, comments and PIs stay byte-identical.
 */
export function removeMapNodeKey(
  xml: string,
  targetPath: readonly number[],
  keyName: string,
): { xml: string; changed: boolean; removedElement: boolean } {
  const key = keyName.trim();
  const noop = { xml, changed: false, removedElement: false };
  if (!targetPath || targetPath.length === 0 || !key) return noop;

  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return noop;

  const target = findDomElementByPath(parsed.document, targetPath);
  if (!target || target === root) return noop;

  const existing = extractElementAttrs(target);
  const keysEntry = existing.find((entry) => entry.name === 'keys' && !entry.namespaceURI);
  if (!keysEntry) return noop;

  const tokens = keysEntry.value.split(/\s+/).filter(Boolean);
  if (!tokens.includes(key)) return noop;

  if (target.tagName === 'keydef' && tokens.length === 1) {
    if (!target.parentNode) return noop;
    target.parentNode.removeChild(target);
    return { xml: serializeXml(parsed), changed: true, removedElement: true };
  }

  const remaining = tokens.filter((token) => token !== key);
  const next = setRawAttr(existing, 'keys', remaining.length > 0 ? remaining.join(' ') : null);
  applyElementAttrsPreservingOrder(parsed.document, target, next);

  return { xml: serializeXml(parsed), changed: true, removedElement: false };
}

/**
 * Update a map node's navigation title (preferring existing `<topicmeta>/<navtitle>`, otherwise `@navtitle`).
 */
export function updateMapNodeNavtitle(
  xml: string,
  targetPath: readonly number[],
  navtitle: string,
): { xml: string } {
  if (targetPath.length === 0) return { xml };
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return { xml };

  const target = findDomElementByPath(parsed.document, targetPath);
  if (!target || target === root) return { xml };

  const trimmed = navtitle.trim();
  const topicmeta = findDirectChildElement(target, 'topicmeta');
  const metaNav = topicmeta ? findDirectChildElement(topicmeta, 'navtitle') : null;

  if (metaNav) {
    while (metaNav.firstChild) {
      metaNav.removeChild(metaNav.firstChild);
    }
    if (trimmed) {
      metaNav.appendChild(parsed.document.createTextNode(trimmed));
    }
  } else {
    const existing = extractElementAttrs(target);
    const next = setRawAttr(existing, 'navtitle', trimmed ? trimmed : null);
    applyElementAttrsPreservingOrder(parsed.document, target, next);
  }

  return {
    xml: serializeXml(parsed),
  };
}

/**
 * Update the root title of a `.ditamap` (`<title>`) or a `.bookmap` (`<booktitle>/<mainbooktitle>`).
 *
 * OASIS DITA 1.3 has no `<title>` in the bookmap content model, so writing one would produce an
 * invalid document; a `<bookmap>` is always updated through its `<mainbooktitle>` instead.
 */
export function updateMapTitle(xml: string, newTitle: string): { xml: string } {
  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root) return { xml };

  const doc = parsed.document;
  const trimmed = newTitle.trim() || 'Untitled Map';

  if (root.tagName === 'bookmap') {
    const booktitle = ensureChildInSlot(doc, root, 'booktitle');
    const mainTitle = ensureChildInSlot(doc, booktitle, 'mainbooktitle');
    replaceLeafText(doc, mainTitle, trimmed);
    return {
      xml: serializeXml(parsed),
    };
  }

  let titleEl = findDirectChildElement(root, 'title');
  if (!titleEl) {
    titleEl = doc.createElementNS(null, 'title');
    root.insertBefore(titleEl, root.firstChild);
  }
  while (titleEl.firstChild) titleEl.removeChild(titleEl.firstChild);
  titleEl.appendChild(doc.createTextNode(trimmed));

  return {
    xml: serializeXml(parsed),
  };
}

// ---------------------------------------------------------------------------
// Bookmap first-class support (Phase 25 Stage 3)
// ---------------------------------------------------------------------------

/** Tags a `<map>` may directly contain, in OASIS order (used by guided add-child menus). */
const MAP_ALLOWED_CHILD_TAGS: Readonly<Record<string, readonly string[]>> = {
  map: [
    'title',
    'topicmeta',
    'topicref',
    'mapref',
    'topichead',
    'topicgroup',
    'keydef',
    'topicset',
    'ditavalref',
    'reltable',
  ],
  topicref: ['topicmeta', 'topicref', 'mapref', 'topichead', 'topicgroup', 'keydef'],
  topichead: ['topicmeta', 'topicref', 'mapref', 'topichead', 'topicgroup', 'keydef'],
  topicgroup: ['topicmeta', 'topicref', 'mapref', 'topichead', 'topicgroup', 'keydef'],
  topicset: ['topicmeta', 'topicref', 'mapref', 'topichead', 'topicgroup', 'keydef'],
  keydef: ['topicmeta'],
  relcell: ['topicref', 'topicgroup'],
};

/** Navigation children shared by every Bookmap topicref specialization. */
const BOOKMAP_NAV_CHILDREN: readonly string[] = [
  'topicref',
  'mapref',
  'topichead',
  'topicgroup',
  'keydef',
  'topicset',
  'anchorref',
  'ditavalref',
];

/** Tags a `<bookmap>` (and its specializations) may directly contain, in OASIS order. */
const BOOKMAP_ALLOWED_CHILD_TAGS: Readonly<Record<string, readonly string[]>> = {
  bookmap: [
    'booktitle',
    'bookmeta',
    'frontmatter',
    'part',
    'chapter',
    'appendix',
    'backmatter',
    'reltable',
  ],
  booktitle: ['booklibrary', 'mainbooktitle', 'booktitlealt'],
  bookmeta: [
    'linktext',
    'searchtitle',
    'shortdesc',
    'author',
    'source',
    'publisherinformation',
    'critdates',
    'permissions',
    'metadata',
    'audience',
    'category',
    'keywords',
    'prodinfo',
    'othermeta',
    'resourceid',
    'ux-window',
    'bookid',
    'bookchangehistory',
    'bookrights',
    'data',
  ],
  bookid: ['bookpartno', 'edition', 'isbn', 'booknumber', 'volume', 'maintainer'],
  bookrights: ['copyrfirst', 'copyrlast', 'bookowner', 'bookrestriction', 'summary'],
  bookowner: ['person', 'organization'],
  // `publisher` is a base-metadata element that OASIS does not allow inside
  // `publisherinformation`; the publisher's name belongs in `<organization>` / `<person>`.
  publisherinformation: ['person', 'organization', 'printlocation', 'published', 'publishtype'],
  bookchangehistory: ['bookevent'],
  bookevent: ['bookeventtype', 'revision', 'person', 'organization', 'summary'],
  frontmatter: [
    'bookabstract',
    'draftintro',
    'dedication',
    'preface',
    'notices',
    'booklists',
    'colophon',
  ],
  backmatter: [
    'amendments',
    'booklists',
    'colophon',
    'dedication',
    'glossarylist',
    'indexlist',
    'notices',
    'topicref',
  ],
  booklists: [
    'toc',
    'figurelist',
    'tablelist',
    'glossarylist',
    'indexlist',
    'abbreviatedlist',
    'trademarklist',
    'bibliolist',
  ],
  part: ['topicmeta', 'chapter', ...BOOKMAP_NAV_CHILDREN],
  chapter: ['topicmeta', ...BOOKMAP_NAV_CHILDREN],
  appendix: ['topicmeta', ...BOOKMAP_NAV_CHILDREN],
  preface: ['topicmeta', ...BOOKMAP_NAV_CHILDREN],
  notices: ['topicmeta', ...BOOKMAP_NAV_CHILDREN],
  glossarylist: ['topicmeta', 'glossref', 'topicref', 'mapref', 'keydef', 'topichead', 'topicgroup'],
};

/**
 * Tags a map node may directly contain, used by the context-aware "Add child" menu and by guided
 * drag-and-drop validation.
 *
 * Unknown / specialized parents return an empty list: callers must treat that as "no guidance"
 * rather than "nothing allowed", so lossless passthrough content keeps working.
 */
export function getAllowedMapChildTags(
  parentTag: string,
  mapKind: DitaMapKind,
): readonly string[] {
  if (mapKind === 'bookmap') {
    const book = BOOKMAP_ALLOWED_CHILD_TAGS[parentTag];
    if (book) return book;
  }
  return MAP_ALLOWED_CHILD_TAGS[parentTag] ?? [];
}

/**
 * Whether `parentTag` may directly contain `childTag` in a map of `mapKind`.
 *
 * Parents without a modelled content model return `true` so specialized / unknown elements are
 * never blocked — this is guidance for the UI, not a hard gate on the XML.
 */
export function canMapNodeAcceptChild(
  parentTag: string,
  childTag: string,
  mapKind: DitaMapKind,
): boolean {
  const allowed = getAllowedMapChildTags(parentTag, mapKind);
  if (allowed.length === 0) return true;
  return allowed.includes(childTag);
}

/**
 * Read every Bookmap metadata leaf a `<bookmap>` carries under `<booktitle>` / `<bookmeta>`.
 * Missing elements simply yield no entry.
 */
export function extractBookmapMetadataFromDocument(document: slimdom.Document): BookmapMetadata {
  const meta: BookmapMetadata = {};
  const root = document.documentElement;
  if (!root || root.tagName !== 'bookmap') return meta;

  const set = (key: keyof BookmapMetadata, value: string) => {
    const trimmed = value.trim();
    if (trimmed) meta[key] = trimmed;
  };

  const booktitle = findDirectChildElement(root, 'booktitle');
  if (booktitle) {
    set('booklibrary', extractElementPlainText(findDirectChildElement(booktitle, 'booklibrary')));
    set(
      'mainbooktitle',
      extractElementPlainText(findDirectChildElement(booktitle, 'mainbooktitle')),
    );
    set('booktitlealt', extractElementPlainText(findDirectChildElement(booktitle, 'booktitlealt')));
  }

  const bookmeta = findDirectChildElement(root, 'bookmeta');
  if (bookmeta) {
    set('author', extractElementPlainText(findDirectChildElement(bookmeta, 'author')));

    const bookid = findDirectChildElement(bookmeta, 'bookid');
    if (bookid) {
      set('edition', extractElementPlainText(findDirectChildElement(bookid, 'edition')));
      set('booknumber', extractElementPlainText(findDirectChildElement(bookid, 'booknumber')));
      set('isbn', extractElementPlainText(findDirectChildElement(bookid, 'isbn')));
    }

    const publisherinformation = findDirectChildElement(bookmeta, 'publisherinformation');
    if (publisherinformation) {
      // `<organization>` is the OASIS-valid slot; `publisher` / `publishername` are kept as
      // read-only fallbacks so older bookmaps still surface their publisher.
      const publisher =
        findDirectChildElement(publisherinformation, 'organization') ??
        findDirectChildElement(publisherinformation, 'publisher') ??
        findDirectChildElement(publisherinformation, 'publishername');
      set('publisher', extractElementPlainText(publisher));
    }

    const bookrights = findDirectChildElement(bookmeta, 'bookrights');
    if (bookrights) {
      const bookowner = findDirectChildElement(bookrights, 'bookowner');
      if (bookowner) {
        const holder =
          findDirectChildElement(bookowner, 'organization') ??
          findDirectChildElement(bookowner, 'person');
        set('copyrightHolder', extractElementPlainText(holder));
      }
      // `copyrfirst` / `copyrlast` hold a `<year>` child in OASIS DITA 1.3; the `@year` attribute is
      // a legacy shape kept as a read-only fallback.
      set('copyrightFirstYear', extractCopyrightYear(bookrights, 'copyrfirst'));
      set('copyrightLastYear', extractCopyrightYear(bookrights, 'copyrlast'));
    }
  }

  return meta;
}

/** Read Bookmap metadata from an XML string (empty object when the root is not `<bookmap>`). */
export function extractBookmapMetadata(xml: string): BookmapMetadata {
  try {
    const parsed = parseXml(xml, { position: false });
    return extractBookmapMetadataFromDocument(parsed.document);
  } catch {
    return {};
  }
}

/**
 * Find (or create) a direct child element of `parent`, inserted at its OASIS slot position when
 * the parent declares an ordered model. Attributes and existing children are never touched.
 */
function ensureChildInSlot(
  doc: slimdom.Document,
  parent: slimdom.Element,
  tag: string,
): slimdom.Element {
  const existing = findDirectChildElement(parent, tag);
  if (existing) return existing;

  const el = doc.createElementNS(null, tag);
  const groups = MAP_CHILD_SLOT_GROUPS[parent.tagName];
  const rank = groups ? slotRankOf(groups, tag) : -1;

  if (groups && rank >= 0) {
    for (const child of parent.childNodes) {
      if (child.nodeType !== ELEMENT_NODE) continue;
      const childRank = slotRankOf(groups, (child as slimdom.Element).tagName);
      if (childRank > rank) {
        parent.insertBefore(el, child);
        return el;
      }
    }
  }

  // Keep a trailing indentation text node last so the new element lands on its own line.
  const last = parent.lastChild;
  if (last && last.nodeType === TEXT_NODE && (last.nodeValue ?? '').trim().length === 0) {
    parent.insertBefore(el, last);
    return el;
  }
  parent.appendChild(el);
  return el;
}

/** Move a legacy `<copyrfirst year="…"/>` attribute into an OASIS `<year>` child element. */
function migrateLegacyCopyrightYear(
  doc: slimdom.Document,
  root: slimdom.Element,
  tag: 'copyrfirst' | 'copyrlast',
): void {
  const bookmeta = findDirectChildElement(root, 'bookmeta');
  const bookrights = bookmeta ? findDirectChildElement(bookmeta, 'bookrights') : null;
  const holder = bookrights ? findDirectChildElement(bookrights, tag) : null;
  if (!holder || findDirectChildElement(holder, 'year')) return;
  const legacy = holder.getAttribute('year');
  if (legacy === null) return;
  holder.removeAttribute('year');
  const child = doc.createElement('year');
  child.textContent = legacy;
  holder.appendChild(child);
}

/** Read `<copyrfirst>` / `<copyrlast>` year text, tolerating the legacy `@year` attribute. */
function extractCopyrightYear(bookrights: slimdom.Element, tag: 'copyrfirst' | 'copyrlast'): string {
  const holder = findDirectChildElement(bookrights, tag);
  if (!holder) return '';
  const yearEl = findDirectChildElement(holder, 'year');
  return extractElementPlainText(yearEl) || holder.getAttribute('year') || '';
}

/** Replace an element's content with a single text node, keeping its attributes. */
function replaceLeafText(doc: slimdom.Document, el: slimdom.Element, text: string): void {
  while (el.firstChild) el.removeChild(el.firstChild);
  el.appendChild(doc.createTextNode(text));
}

/**
 * Write (or clear) one Bookmap metadata leaf addressed by its element path below `<bookmap>`.
 *
 * - A blank `value` removes the leaf and prunes any wrapper that became empty, so clearing a field
 *   never leaves `<bookmeta/>` noise behind.
 * - A non-blank `value` creates the missing wrappers at their OASIS slot; every other child,
 *   attribute, comment and PI is left untouched.
 */
function applyBookmapField(
  doc: slimdom.Document,
  root: slimdom.Element,
  path: readonly string[],
  value: string | undefined,
  attrName?: string,
): void {
  if (value === undefined || path.length === 0) return;
  const trimmed = value.trim();
  const leafTag = path[path.length - 1]!;

  const wrappers: slimdom.Element[] = [];
  let cursor: slimdom.Element | null = root;
  for (let i = 0; i < path.length - 1; i++) {
    const next: slimdom.Element | null = cursor
      ? findDirectChildElement(cursor, path[i]!)
      : null;
    if (!next) {
      cursor = null;
      break;
    }
    wrappers.push(next);
    cursor = next;
  }
  const existingLeaf = cursor ? findDirectChildElement(cursor, leafTag) : null;

  if (!trimmed) {
    if (!existingLeaf) return;
    existingLeaf.parentNode?.removeChild(existingLeaf);
    for (let i = wrappers.length - 1; i >= 0; i--) {
      const wrapper = wrappers[i]!;
      if (!isEmptyMetadataContainer(wrapper)) break;
      wrapper.parentNode?.removeChild(wrapper);
    }
    return;
  }

  let parent = root;
  for (let i = 0; i < path.length - 1; i++) {
    parent = ensureChildInSlot(doc, parent, path[i]!);
  }
  const leaf = ensureChildInSlot(doc, parent, leafTag);

  if (attrName) {
    while (leaf.firstChild) leaf.removeChild(leaf.firstChild);
    leaf.setAttribute(attrName, trimmed);
  } else {
    replaceLeafText(doc, leaf, trimmed);
  }
}

/**
 * Losslessly patch `<booktitle>` / `<bookmeta>` leaf values of a `<bookmap>`.
 *
 * Only the fields present in `patch` are touched; every other element, attribute, comment, PI and
 * the DOCTYPE survive byte-for-byte, so the resulting Git diff stays minimal. Non-`<bookmap>`
 * documents are returned unchanged.
 */
export function updateBookmapMetadata(xml: string, patch: Partial<BookmapMetadata>): string {
  const keys = Object.keys(patch) as (keyof BookmapMetadata)[];
  if (keys.length === 0) return xml;

  const parsed = parseXml(xml, { position: false });
  const root = parsed.document.documentElement;
  if (!root || root.tagName !== 'bookmap') return xml;
  const doc = parsed.document;

  applyBookmapField(doc, root, ['booktitle', 'booklibrary'], patch.booklibrary);
  applyBookmapField(doc, root, ['booktitle', 'mainbooktitle'], patch.mainbooktitle);
  applyBookmapField(doc, root, ['booktitle', 'booktitlealt'], patch.booktitlealt);

  applyBookmapField(doc, root, ['bookmeta', 'author'], patch.author);
  applyBookmapField(
    doc,
    root,
    ['bookmeta', 'publisherinformation', 'organization'],
    patch.publisher,
  );
  applyBookmapField(doc, root, ['bookmeta', 'bookid', 'edition'], patch.edition);
  applyBookmapField(doc, root, ['bookmeta', 'bookid', 'booknumber'], patch.booknumber);
  applyBookmapField(doc, root, ['bookmeta', 'bookid', 'isbn'], patch.isbn);
  applyBookmapField(
    doc,
    root,
    ['bookmeta', 'bookrights', 'bookowner', 'organization'],
    patch.copyrightHolder,
  );
  // Legacy bookmaps wrote the year as a `@year` attribute; upgrade it to the OASIS `<year>` child so
  // both editing and clearing operate on a DTD-valid shape.
  if (patch.copyrightFirstYear !== undefined || patch.copyrightLastYear !== undefined) {
    migrateLegacyCopyrightYear(doc, root, 'copyrfirst');
    migrateLegacyCopyrightYear(doc, root, 'copyrlast');
  }
  applyBookmapField(
    doc,
    root,
    ['bookmeta', 'bookrights', 'copyrfirst', 'year'],
    patch.copyrightFirstYear,
  );
  applyBookmapField(
    doc,
    root,
    ['bookmeta', 'bookrights', 'copyrlast', 'year'],
    patch.copyrightLastYear,
  );
  // `bookrights.content` requires `<bookowner>`. A year-only edit that just created `<bookrights>`
  // would otherwise serialize DTD-invalid XML, so seed an empty owner the author can complete.
  const bookrights = findDirectChildElement(findDirectChildElement(root, 'bookmeta') ?? root, 'bookrights');
  if (bookrights && !findDirectChildElement(bookrights, 'bookowner')) {
    ensureChildInSlot(doc, bookrights, 'bookowner');
  }

  return serializeXml(parsed);
}
