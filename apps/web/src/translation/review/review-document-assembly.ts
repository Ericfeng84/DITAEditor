/**
 * Phase 21 — build the *whole document* a bilingual review renders in Focus Reading.
 *
 * Focus Reading used to show a hand-built outline of the visible segments. Since Slice 1 the
 * review can instead render the real DITA topic with read-only ProseMirror: the paper looks
 * exactly like the visual editor, and every translatable block is addressable through the
 * structural-path index (`indexPmStructuralPaths`) so decorations and inline edit can find it.
 *
 * This module owns one decision only: **which XML string** the paper shows, and whether that XML
 * is renderable at all. Everything else (scope, images, semantics) stays in the components.
 *
 * Assembly rules (plan §5.4):
 * - `primary === 'source'` → the source XML verbatim.
 * - `primary === 'target'` + dirty draft → the XML draft verbatim (the reviewer's own text wins).
 * - `primary === 'target'` + clean draft → the proposed target XML with only the dirty segments
 *   spliced in; when no proposal exists (older payloads) the source XML is the skeleton and every
 *   segment draft is spliced in.
 *
 * Anything that cannot render losslessly (a map, malformed XML, an unmapped segment) falls back to
 * the outline view instead of showing a half-empty paper.
 */
import {
  assembleTranslatedXml,
  checkXmlWellFormed,
  classifyDitaFileKind,
  indexPmStructuralPaths,
  xmlToPmDoc,
  type PmStructuralPathEntry,
} from '@dita/core';
import type { Node as PMNode } from 'prosemirror-model';

import type { TranslationSegmentReviewView } from '../../services/translation-api.js';
import { buildTargetXmlForSave } from './segment-xml-utils.js';

export type ReviewDocumentPrimary = 'target' | 'source';

export interface ReviewDocumentAssemblyParams {
  /** Reviewed file path (used to reject `.ditamap` from the visual paper). */
  activePath: string;
  primary: ReviewDocumentPrimary;
  sourceXml: string;
  proposedXml: string;
  xmlDraft: string;
  xmlDirty: boolean;
  segments: TranslationSegmentReviewView[];
  drafts: Record<string, string>;
  dirtySegments: Set<string>;
}

export interface ReviewVisualDocument {
  kind: 'visual';
  xml: string;
  pmDoc: PMNode;
  pathIndex: Map<string, PmStructuralPathEntry>;
}

export interface ReviewDocumentFallback {
  kind: 'fallback';
  reason: string;
}

export type ReviewDocumentResolution = ReviewVisualDocument | ReviewDocumentFallback;

/**
 * Translatable attributes (`/map[0]/topichead[0]/@navtitle`) have no ProseMirror node of their
 * own, so they must not fail the "every segment is mapped" gate. Mirrors the extractor's own
 * suffix matcher in `packages/dita-core/src/translation/segment-extractor.ts`.
 */
const ATTRIBUTE_PATH_SUFFIX = /\/@[A-Za-z_][\w.:-]*$/;

export function isAttributeStructuralPath(structuralPath: string): boolean {
  return ATTRIBUTE_PATH_SUFFIX.test(structuralPath.trim());
}

/** Structural paths are stored without the leading slash in older payloads. */
export function normalizeStructuralPath(structuralPath: string): string {
  const trimmed = structuralPath.trim();
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function xmlString(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Splice the given segment drafts into `baseXml`; keep `baseXml` when nothing applies. */
function spliceSegments(
  baseXml: string,
  segments: TranslationSegmentReviewView[],
  drafts: Record<string, string>,
): string {
  const translated = new Map<string, string>();
  for (const segment of segments) {
    const draft = drafts[segment.segmentId];
    if (typeof draft !== 'string') continue;
    translated.set(normalizeStructuralPath(segment.structuralPath), buildTargetXmlForSave(segment, draft));
  }
  if (translated.size === 0) return baseXml;
  const assembled = assembleTranslatedXml({
    sourceXml: baseXml,
    translatedSegments: translated,
    // The paper is validated by `xmlToPmDoc()` below, so the extra topic-root probe is redundant.
    checkPm: false,
  });
  return assembled.ok ? assembled.xml : baseXml;
}

/** The XML the paper should show for the current primary side. */
function resolvePrimaryXml(params: ReviewDocumentAssemblyParams): string {
  if (params.primary === 'source') return params.sourceXml;

  // Unsaved edits are the reviewer's single source of truth for the target side.
  if (params.xmlDirty) return params.xmlDraft;

  const proposed = xmlString(params.proposedXml);
  if (proposed) {
    // A clean draft: only the segments edited in this session may differ from the proposal.
    return spliceSegments(
      proposed,
      params.segments.filter((segment) => params.dirtySegments.has(segment.segmentId)),
      params.drafts,
    );
  }

  // No proposal at all (legacy payload / never proposed): translate from the clean source.
  return spliceSegments(
    params.sourceXml,
    params.segments.filter((segment) => !segment.protected),
    params.drafts,
  );
}

function hasMapRoot(parsedRootTagName: string): boolean {
  const tag = parsedRootTagName.toLowerCase();
  return tag === 'map' || tag === 'bookmap';
}

/**
 * Resolve the XML + ProseMirror document Focus Reading renders, or explain why it must fall back
 * to the tagless outline.
 */
export function resolveReviewDocument(
  params: ReviewDocumentAssemblyParams,
): ReviewDocumentResolution {
  if (classifyDitaFileKind(params.activePath) === 'ditamap') {
    return { kind: 'fallback', reason: 'map-file' };
  }

  let xml: string;
  try {
    xml = resolvePrimaryXml(params);
  } catch {
    return { kind: 'fallback', reason: 'assembly-failed' };
  }
  if (!xml.trim()) return { kind: 'fallback', reason: 'empty-document' };

  const wellFormed = checkXmlWellFormed(xml, { position: false });
  if (!wellFormed.ok) return { kind: 'fallback', reason: 'malformed-xml' };
  const rootElement = wellFormed.parsed.document.documentElement;
  if (!rootElement) return { kind: 'fallback', reason: 'empty-document' };
  // A `.xml` file may still be a map; the paper only ever shows topics.
  if (hasMapRoot(rootElement.tagName)) return { kind: 'fallback', reason: 'map-root' };

  let pmDoc: PMNode;
  try {
    pmDoc = xmlToPmDoc(xml, { position: false }).pmDoc;
  } catch {
    return { kind: 'fallback', reason: 'not-renderable' };
  }

  const pathIndex = indexPmStructuralPaths(pmDoc);

  /*
   * With unsaved (live) edits the rendered XML is the draft, which may legitimately contain blocks
   * the saved segment list does not know yet — only the clean document must map completely.
   */
  if (!params.xmlDirty) {
    const unmapped = params.segments.find(
      (segment) =>
        !isAttributeStructuralPath(segment.structuralPath) &&
        !pathIndex.has(normalizeStructuralPath(segment.structuralPath)),
    );
    if (unmapped) return { kind: 'fallback', reason: `unmapped-segment:${unmapped.segmentId}` };
  }

  return { kind: 'visual', xml, pmDoc, pathIndex };
}
