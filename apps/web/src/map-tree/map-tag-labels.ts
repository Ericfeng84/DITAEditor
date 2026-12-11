import type { MessageKey, MessageParams } from '../i18n/index.js';

/**
 * Phase 25 Stage 3 — Bookmap (and map) navigation tags that get a localized pill label and menu
 * entry instead of the raw element name. Keys mirror `mapTag.*` in both catalogues; a tag without
 * an entry falls back to its raw name so specialized elements keep rendering verbatim.
 */
const MAP_TAG_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  frontmatter: 'mapTag.frontmatter',
  backmatter: 'mapTag.backmatter',
  part: 'mapTag.part',
  chapter: 'mapTag.chapter',
  appendix: 'mapTag.appendix',
  appendices: 'mapTag.appendices',
  preface: 'mapTag.preface',
  notices: 'mapTag.notices',
  booklists: 'mapTag.booklists',
  booklist: 'mapTag.booklist',
  toc: 'mapTag.toc',
  figurelist: 'mapTag.figurelist',
  tablelist: 'mapTag.tablelist',
  glossarylist: 'mapTag.glossarylist',
  indexlist: 'mapTag.indexlist',
  abbrevlist: 'mapTag.abbrevlist',
  trademarklist: 'mapTag.trademarklist',
  bibliolist: 'mapTag.bibliolist',
  colophon: 'mapTag.colophon',
  dedication: 'mapTag.dedication',
  draftintro: 'mapTag.draftintro',
  bookabstract: 'mapTag.bookabstract',
  amendments: 'mapTag.amendments',
  glossref: 'mapTag.glossref',
  reltable: 'mapTag.reltable',
  topichead: 'mapTag.topichead',
  topicgroup: 'mapTag.topicgroup',
  mapref: 'mapTag.mapref',
  keydef: 'mapTag.keydef',
  topicset: 'mapTag.topicset',
  ditavalref: 'mapTag.ditavalref',
  anchorref: 'mapTag.anchorref',
};

export function mapTagLabelKey(tagName: string): MessageKey | undefined {
  return MAP_TAG_LABEL_KEYS[tagName];
}

/** Localized label for a map element tag, falling back to the raw tag name. */
export function localizedMapTagLabel(
  t: (key: MessageKey, params?: MessageParams) => string,
  tagName: string,
): string {
  const key = MAP_TAG_LABEL_KEYS[tagName];
  return key ? t(key) : tagName;
}

/**
 * Tags the "Add child" menu may insert as a tree node. Metadata wrappers (`topicmeta`,
 * `bookmeta`, `bookid`, …) are excluded: they are edited through the node inspector / the
 * Bookmap metadata card, never as a navigation row.
 */
export const INSERTABLE_MAP_CHILD_TAGS: ReadonlySet<string> = new Set([
  'topicref',
  'mapref',
  'topichead',
  'topicgroup',
  'keydef',
  'topicset',
  'anchorref',
  'ditavalref',
  'reltable',
  'frontmatter',
  'backmatter',
  'part',
  'chapter',
  'appendix',
  'appendices',
  'preface',
  'notices',
  'booklists',
  'booklist',
  'toc',
  'figurelist',
  'tablelist',
  'glossarylist',
  'indexlist',
  'abbrevlist',
  'trademarklist',
  'bibliolist',
  'colophon',
  'dedication',
  'draftintro',
  'bookabstract',
  'amendments',
  'glossref',
]);
