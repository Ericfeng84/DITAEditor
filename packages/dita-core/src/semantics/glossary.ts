import type * as slimdom from 'slimdom';
import type { ParsedXmlDocument } from '../xml/types.js';
import type { GlossaryEntrySummary } from './types.js';

const ELEMENT_NODE = 1;

/** Maximum number of characters kept for a `<glossdef>` excerpt. */
const MAX_DEFINITION_LENGTH = 400;
/** Maximum number of `<glossSynonym>` values kept in a summary. */
const MAX_SYNONYMS = 8;

function normalizeText(value: string | null | undefined, maxLength?: number): string {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!maxLength || text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function directChildElements(parent: slimdom.Element, tagName: string): slimdom.Element[] {
  const out: slimdom.Element[] = [];
  for (const child of parent.childNodes) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    const el = child as slimdom.Element;
    if (el.tagName === tagName) out.push(el);
  }
  return out;
}

function firstDirectChild(parent: slimdom.Element, tagName: string): slimdom.Element | null {
  return directChildElements(parent, tagName)[0] ?? null;
}

/** Text of the first direct child with the given tag name, or `undefined` when absent/empty. */
function directChildText(
  parent: slimdom.Element,
  tagName: string,
  maxLength?: number,
): string | undefined {
  const el = firstDirectChild(parent, tagName);
  if (!el) return undefined;
  const text = normalizeText(el.textContent, maxLength);
  return text || undefined;
}

/** `@value` of the first direct child with the given tag name (used by atom elements). */
function directChildValue(parent: slimdom.Element, tagName: string): string | undefined {
  const el = firstDirectChild(parent, tagName);
  if (!el) return undefined;
  const value = el.getAttribute('value')?.trim();
  return value || undefined;
}

/**
 * Collect a named alternate form from `<glossBody>` — either directly under `<glossBody>`
 * (lenient, for non-conforming documents) or inside any `<glossAlt>` (OASIS DITA 1.3).
 */
function collectAltText(glossBody: slimdom.Element | null, tagName: string): string | undefined {
  if (!glossBody) return undefined;
  const direct = directChildText(glossBody, tagName);
  if (direct) return direct;
  for (const glossAlt of directChildElements(glossBody, 'glossAlt')) {
    const text = directChildText(glossAlt, tagName);
    if (text) return text;
  }
  return undefined;
}

function collectSynonyms(glossBody: slimdom.Element | null): string[] | undefined {
  if (!glossBody) return undefined;
  const found: string[] = [];
  const push = (el: slimdom.Element): void => {
    const text = normalizeText(el.textContent);
    if (text && !found.includes(text) && found.length < MAX_SYNONYMS) found.push(text);
  };
  for (const el of directChildElements(glossBody, 'glossSynonym')) push(el);
  for (const glossAlt of directChildElements(glossBody, 'glossAlt')) {
    for (const el of directChildElements(glossAlt, 'glossSynonym')) push(el);
  }
  return found.length > 0 ? found : undefined;
}

function extractDefinition(root: slimdom.Element): string | undefined {
  const glossdef = firstDirectChild(root, 'glossdef');
  if (!glossdef) return undefined;
  const firstParagraph = firstDirectChild(glossdef, 'p');
  const text = normalizeText(
    (firstParagraph ?? glossdef).textContent,
    MAX_DEFINITION_LENGTH,
  );
  return text || undefined;
}

/**
 * Extract a compact {@link GlossaryEntrySummary} from a parsed `<glossentry>` document.
 *
 * Returns `null` for every non-`glossentry` root and for malformed entries without a
 * `<glossterm>` — callers may treat `null` as "this file is not a glossary entry".
 */
export function extractGlossaryEntrySummary(
  filePath: string,
  parsed: ParsedXmlDocument,
): GlossaryEntrySummary | null {
  const root = parsed.document.documentElement;
  if (!root || root.tagName !== 'glossentry') return null;

  const term = directChildText(root, 'glossterm');
  if (!term) return null;

  const glossBody = firstDirectChild(root, 'glossBody');

  const summary: GlossaryEntrySummary = {
    filePath,
    term,
  };

  const id = root.getAttribute('id')?.trim();
  if (id) summary.id = id;

  const definition = extractDefinition(root);
  if (definition) summary.definition = definition;

  const partOfSpeech = glossBody ? directChildValue(glossBody, 'glossPartOfSpeech') : undefined;
  if (partOfSpeech) summary.partOfSpeech = partOfSpeech;

  const status = glossBody ? directChildValue(glossBody, 'glossStatus') : undefined;
  if (status) summary.status = status;

  const surfaceForm = glossBody ? directChildText(glossBody, 'glossSurfaceForm') : undefined;
  if (surfaceForm) summary.surfaceForm = surfaceForm;

  const acronym = collectAltText(glossBody, 'glossAcronym');
  if (acronym) summary.acronym = acronym;

  const abbreviation = collectAltText(glossBody, 'glossAbbreviation');
  if (abbreviation) summary.abbreviation = abbreviation;

  const shortForm = collectAltText(glossBody, 'glossShortForm');
  if (shortForm) summary.shortForm = shortForm;

  const synonyms = collectSynonyms(glossBody);
  if (synonyms) summary.synonyms = synonyms;

  const usage = glossBody ? directChildText(glossBody, 'glossUsage') : undefined;
  if (usage) summary.usage = usage;

  return summary;
}

/**
 * Display text for an `<abbreviated-form keyref="…">` element.
 *
 * Priority follows OASIS DITA 1.3 processing expectations:
 * `<glossSurfaceForm>` > `<glossAcronym>` / `<glossAbbreviation>` > `<glossterm>`.
 */
export function glossaryAbbreviatedFormText(summary: GlossaryEntrySummary): string {
  return (
    summary.surfaceForm ||
    summary.acronym ||
    summary.abbreviation ||
    summary.shortForm ||
    summary.term
  );
}
