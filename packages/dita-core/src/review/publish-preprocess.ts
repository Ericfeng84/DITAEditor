/**
 * Publish-time review preprocessing (Phase 24).
 *
 * Turns a topic that still carries Oxygen `<?oxy_*?>` revision/comment PIs into a clean,
 * DTD-valid DITA topic for DITA-OT: either silently accept/reject revisions, or highlight
 * them with `outputclass`-driven `<ph>` / `<div>` wrappers that the publish themes style.
 *
 * The result is always validated with `checkXmlWellFormed()`; when highlighting cannot
 * produce well-formed XML the function degrades to `clean-reject` and reports a warning.
 * All edits are source-range splices on the original string, so unrelated XML (declaration,
 * DOCTYPE, comments, PIs, CDATA, namespaces, attribute order) stays byte-identical.
 */

import * as slimdom from 'slimdom';
import { isChildAllowed } from '../model/dita-rules.js';
import { checkXmlWellFormed, getNodeSourceRange, parseXml } from '../xml/parser.js';
import { resolveReviewAnchorInXml } from './anchor.js';
import {
  acceptAllTrackedChanges,
  collectOxyReviewRanges,
  isWellFormedXmlFragment,
  rejectAllTrackedChanges,
  stripOxyCommentPis,
  stripOxyPis,
} from './oxy-pi.js';
import type { OxyReviewRange } from './oxy-pi.js';
import type { PublishReviewMode, PublishSmeCommentInput } from './types.js';

const ELEMENT_NODE = 1;

/** Elements whose content model cannot host a `<ph>` even when `isChildAllowed` is permissive. */
const NO_PH_PARENTS: ReadonlySet<string> = new Set(['alt', 'keyword', 'indexterm']);

const OUTPUTCLASS = {
  insert: 'ditaeditor-oxy-insert',
  insertBlock: 'ditaeditor-oxy-insert-block',
  delete: 'ditaeditor-oxy-delete',
  deleteBlock: 'ditaeditor-oxy-delete-block',
  comment: 'ditaeditor-oxy-comment',
  commentBlock: 'ditaeditor-oxy-comment-block',
  commentNote: 'ditaeditor-oxy-comment-note',
  smeNote: 'ditaeditor-sme-note',
  smeSummary: 'ditaeditor-sme-summary',
  smeSummaryItem: 'ditaeditor-sme-summary-item',
} as const;

export interface PreprocessTopicXmlOptions {
  /** SME review threads to render as inline notes / a trailing summary section. */
  smeComments?: PublishSmeCommentInput[];
}

export interface PreprocessTopicXmlResult {
  xml: string;
  warnings: string[];
}

interface Splice {
  start: number;
  end: number;
  text: string;
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function applySplices(xml: string, splices: readonly Splice[]): string {
  const sorted = [...splices].sort((a, b) => b.start - a.start);
  let output = xml;
  for (const splice of sorted) {
    output = output.slice(0, splice.start) + splice.text + output.slice(splice.end);
  }
  return output;
}

function isWellFormed(xml: string): boolean {
  return checkXmlWellFormed(xml).ok;
}

function canHostWrapper(parentTag: string, wrapper: 'ph' | 'div'): boolean {
  if (!parentTag) return false;
  if (wrapper === 'ph' && NO_PH_PARENTS.has(parentTag)) return false;
  return isChildAllowed(parentTag, wrapper);
}

function degradedWarning(range: OxyReviewRange): string {
  const element = range.parentTag ? `<${range.parentTag}>` : 'the document root';
  return (
    `Review ${range.kind} "${range.id}" in ${element} cannot be wrapped without breaking ` +
    'the DITA content model; markers were removed and the text kept.'
  );
}

interface HighlightPlan {
  splices: Splice[];
  warnings: string[];
  summaryNotes: string[];
}

function planInsert(range: OxyReviewRange, plan: HighlightPlan): void {
  if (canHostWrapper(range.parentTag, 'div') && range.isBlockLevel) {
    plan.splices.push(
      {
        start: range.startPiStart,
        end: range.startPiEnd,
        text: `<div outputclass="${OUTPUTCLASS.insertBlock}">`,
      },
      { start: range.endPiStart!, end: range.endPiEnd!, text: '</div>' },
    );
    return;
  }
  if (canHostWrapper(range.parentTag, 'ph') && !range.isBlockLevel) {
    plan.splices.push(
      {
        start: range.startPiStart,
        end: range.startPiEnd,
        text: `<ph outputclass="${OUTPUTCLASS.insert}">`,
      },
      { start: range.endPiStart!, end: range.endPiEnd!, text: '</ph>' },
    );
    return;
  }
  // Degrade: drop the two markers, keep the inserted content visible.
  plan.splices.push(
    { start: range.startPiStart, end: range.startPiEnd, text: '' },
    { start: range.endPiStart!, end: range.endPiEnd!, text: '' },
  );
  plan.warnings.push(degradedWarning(range));
}

function planDelete(range: OxyReviewRange, plan: HighlightPlan): void {
  const rawContent = range.content ?? '';
  const inner = isWellFormedXmlFragment(rawContent) ? rawContent : escapeXmlText(rawContent);

  if (range.isBlockLevel && canHostWrapper(range.parentTag, 'div')) {
    plan.splices.push({
      start: range.startPiStart,
      end: range.startPiEnd,
      text: `<div outputclass="${OUTPUTCLASS.deleteBlock}">${inner}</div>`,
    });
    return;
  }
  if (!range.isBlockLevel && canHostWrapper(range.parentTag, 'ph')) {
    plan.splices.push({
      start: range.startPiStart,
      end: range.startPiEnd,
      text: inner.length > 0
        ? `<ph outputclass="${OUTPUTCLASS.delete}">${inner}</ph>`
        : `<ph outputclass="${OUTPUTCLASS.delete}"/>`,
    });
    return;
  }
  // Degrade: keep the deleted text as plain content, drop the marker.
  plan.splices.push({ start: range.startPiStart, end: range.startPiEnd, text: inner });
  plan.warnings.push(degradedWarning(range));
}

function planComment(range: OxyReviewRange, plan: HighlightPlan): void {
  const noteText = escapeXmlText(`[${range.author}: ${range.comment ?? ''}]`);
  const note = `<ph outputclass="${OUTPUTCLASS.commentNote}">${noteText}</ph>`;

  if (range.isBlockLevel && canHostWrapper(range.parentTag, 'div')) {
    plan.splices.push(
      {
        start: range.startPiStart,
        end: range.startPiEnd,
        text: `<div outputclass="${OUTPUTCLASS.commentBlock}">${note}`,
      },
      { start: range.endPiStart!, end: range.endPiEnd!, text: '</div>' },
    );
    return;
  }
  if (!range.isBlockLevel && canHostWrapper(range.parentTag, 'ph')) {
    plan.splices.push(
      {
        start: range.startPiStart,
        end: range.startPiEnd,
        text: `<ph outputclass="${OUTPUTCLASS.comment}">${note}`,
      },
      { start: range.endPiStart!, end: range.endPiEnd!, text: '</ph>' },
    );
    return;
  }
  // Degrade: keep the annotated body text, drop the comment markers.
  plan.splices.push(
    { start: range.startPiStart, end: range.startPiEnd, text: '' },
    { start: range.endPiStart!, end: range.endPiEnd!, text: '' },
  );
  plan.warnings.push(degradedWarning(range));
}

function directElementChildren(parent: slimdom.Element): slimdom.Element[] {
  const children: slimdom.Element[] = [];
  for (const child of parent.childNodes) {
    if (child.nodeType === ELEMENT_NODE) children.push(child as slimdom.Element);
  }
  return children;
}

function findElementByPath(
  root: slimdom.Element,
  path: readonly number[],
): slimdom.Element | null {
  let current: slimdom.Element | null = root;
  for (const index of path) {
    if (!current) return null;
    current = directElementChildren(current)[index] ?? null;
  }
  return current;
}

function findTopicBody(root: slimdom.Element): slimdom.Element | null {
  for (const child of directElementChildren(root)) {
    if (child.tagName === 'body') return child;
  }
  return null;
}

function smeNoteText(comment: PublishSmeCommentInput): string {
  const base = `[SME · ${comment.authorName}: ${comment.body}]`;
  const suggested = comment.suggestedText?.trim();
  return suggested ? `${base} | Suggested: ${suggested}` : base;
}

function planSmeComments(
  xml: string,
  comments: readonly PublishSmeCommentInput[],
  plan: HighlightPlan,
): void {
  const parsed = parseXml(xml);
  const root = parsed.document.documentElement;
  if (!root) return;

  for (const comment of comments) {
    let noteSplice: Splice | null = null;
    try {
      const resolved = resolveReviewAnchorInXml(xml, comment.anchor);
      {
        const element = findElementByPath(root, resolved.elementPath);
        if (element) {
          const range = getNodeSourceRange(element);
          const tag = element.tagName;
          const emptyElement = !range.close;
          const allowed =
            !emptyElement && !NO_PH_PARENTS.has(tag) && isChildAllowed(tag, 'ph');
          if (allowed && range.close) {
            noteSplice = {
              start: range.close.start,
              end: range.close.start,
              text: `<ph outputclass="${OUTPUTCLASS.smeNote}">${escapeXmlText(
                smeNoteText(comment),
              )}</ph>`,
            };
          }
        }
      }
    } catch {
      noteSplice = null;
    }

    if (noteSplice) {
      plan.splices.push(noteSplice);
      continue;
    }

    const replies = comment.replies ?? [];
    plan.summaryNotes.push(
      `${smeNoteText(comment)}${
        replies.length > 0
          ? ` | replies: ${replies
              .map((reply) => `${reply.authorName}: ${reply.body}`)
              .join('; ')}`
          : ''
      }`,
    );
  }
}

function buildSummarySection(notes: readonly string[]): string {
  const title = `<title>Review comments (${notes.length})</title>`;
  const items = notes
    .map(
      (note) =>
        `<p outputclass="${OUTPUTCLASS.smeSummaryItem}">${escapeXmlText(note)}</p>`,
    )
    .join('');
  return `<section outputclass="${OUTPUTCLASS.smeSummary}">${title}${items}</section>`;
}

function planSmeSummary(
  xml: string,
  notes: readonly string[],
  plan: HighlightPlan,
): void {
  if (notes.length === 0) return;
  try {
    const parsed = parseXml(xml);
    const root = parsed.document.documentElement;
    if (!root) return;
    const body = findTopicBody(root);
    if (!body) {
      plan.warnings.push(
        'SME review notes could not be placed: the document has no <body> element.',
      );
      return;
    }
    const range = getNodeSourceRange(body);
    if (!range.close) return;
    plan.splices.push({
      start: range.close.start,
      end: range.close.start,
      text: buildSummarySection(notes),
    });
  } catch {
    plan.warnings.push('SME review summary could not be generated for this document.');
  }
}

function preprocessReviewHighlight(
  xml: string,
  options: PreprocessTopicXmlOptions | undefined,
): PreprocessTopicXmlResult {
  const plan: HighlightPlan = { splices: [], warnings: [], summaryNotes: [] };

  for (const range of collectOxyReviewRanges(xml)) {
    if (range.kind === 'insert') planInsert(range, plan);
    else if (range.kind === 'delete') planDelete(range, plan);
    else planComment(range, plan);
  }

  const smeComments = options?.smeComments ?? [];
  if (smeComments.length > 0) {
    planSmeComments(xml, smeComments, plan);
    planSmeSummary(xml, plan.summaryNotes, plan);
  }

  // Unpaired `oxy_*` PIs are not part of any range, but DITA-OT must never see them.
  const candidate = stripOxyPis(applySplices(xml, plan.splices));
  if (isWellFormed(candidate)) {
    return { xml: candidate, warnings: plan.warnings };
  }

  // Safety net: never hand DITA-OT a malformed topic.
  const fallbackWarnings = [
    ...plan.warnings,
    'Review highlighting produced malformed XML; fell back to clean-reject.',
  ];
  const fallback = cleanReject(xml);
  if (isWellFormed(fallback)) {
    return { xml: fallback, warnings: fallbackWarnings };
  }
  return { xml, warnings: [...fallbackWarnings, 'clean-reject fallback was not well-formed either.'] };
}

function cleanReject(xml: string): string {
  const rejected = rejectAllTrackedChanges(xml);
  return stripOxyPis(stripOxyCommentPis(rejected.xml));
}

function cleanAccept(xml: string): string {
  const accepted = acceptAllTrackedChanges(xml);
  return stripOxyPis(stripOxyCommentPis(accepted.xml));
}

/**
 * Preprocess a topic XML string for publishing.
 *
 * - `clean-reject`: reject every tracked change (restore deleted text) and strip comment PIs.
 * - `clean-accept`: accept every tracked change and strip comment PIs.
 * - `review-highlight`: keep revisions visible as `outputclass`-styled `<ph>` / `<div>`
 *   wrappers, optionally injecting SME review notes.
 */
export function preprocessTopicXmlForPublish(
  xml: string,
  mode: PublishReviewMode,
  options?: PreprocessTopicXmlOptions,
): PreprocessTopicXmlResult {
  if (mode === 'clean-reject') {
    const candidate = cleanReject(xml);
    if (isWellFormed(candidate)) return { xml: candidate, warnings: [] };
    return { xml, warnings: ['clean-reject produced malformed XML; the topic was returned unchanged.'] };
  }

  if (mode === 'clean-accept') {
    const candidate = cleanAccept(xml);
    if (isWellFormed(candidate)) return { xml: candidate, warnings: [] };
    return { xml, warnings: ['clean-accept produced malformed XML; the topic was returned unchanged.'] };
  }

  try {
    return preprocessReviewHighlight(xml, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const fallback = cleanReject(xml);
    const warnings = [
      `Review highlighting failed (${message}); fell back to clean-reject.`,
    ];
    return isWellFormed(fallback)
      ? { xml: fallback, warnings }
      : { xml, warnings };
  }
}
