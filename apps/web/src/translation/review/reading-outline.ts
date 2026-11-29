/**
 * Reading outline for the bilingual translation review page.
 *
 * `TranslationSegmentReviewView[]` is a flat list of translatable leaf blocks: the DITA containers
 * that give those blocks their shape (`conbody`, `ul`, `li`, `steps`, `step`, `table`, `row`, …)
 * never become segments and only survive inside `structuralPath`. Rebuilding the nesting from that
 * path — instead of re-parsing the XML — keeps the outline in sync with whatever the page shows:
 * the array is already in document order and may be an order-preserving *filtered subset*, so every
 * group is created lazily from a leaf that actually survived the filter (an empty group can never
 * be emitted) and sibling leaves keep their input order.
 *
 * Only known block containers earn a group; every other intermediate step (`topicref`,
 * `topichead`, `titlealts`, `refbodydiv`, specialized wrappers) is transparent, so the outline never
 * invents hierarchy a reader cannot see. Attribute values (`@navtitle`, map `title`) belong to their
 * owning element's position, so the `@name` step is dropped and the value renders beside the
 * owner's siblings.
 */
import type { TranslationSegmentReviewView } from '../../services/translation-api.js';
import { resolveBlockRole, type BlockRole } from './dita-block-typography.js';

export type ReadingNode =
  | { kind: 'leaf'; segment: TranslationSegmentReviewView; role: BlockRole; key: string }
  | { kind: 'group'; tag: string; key: string; children: ReadingNode[] };

type ReadingGroup = Extract<ReadingNode, { kind: 'group' }>;

/**
 * Containers that deserve their own outline group. Anything missing here is hoisted, which keeps
 * specialized wrappers from breaking the visual nesting of the core DITA content models.
 */
const GROUP_TAGS = new Set([
  'body',
  'conbody',
  'taskbody',
  'refbody',
  'concept',
  'task',
  'reference',
  'topic',
  'glossentry',
  'section',
  'example',
  'abstract',
  'note',
  'lq',
  'dl',
  'ul',
  'ol',
  'sl',
  'li',
  'steps',
  'substeps',
  'step',
  'choices',
  'choicetable',
  'table',
  'tgroup',
  'thead',
  'tbody',
  'row',
  'simpletable',
  'strow',
  'topicmeta',
  'map',
  'bookmap',
  'properties',
  'prophead',
]);

/** `ul[2]` → `ul`; `@navtitle` → `null` (an attribute step never starts a group). */
const STRUCTURAL_STEP = /^([^[\]]+)(?:\[\d+\])?$/;

function parseSteps(structuralPath: string): string[] {
  return structuralPath.split('/').filter((step) => step.length > 0);
}

function stepTag(step: string): string | null {
  if (step.startsWith('@')) return null;
  const tag = STRUCTURAL_STEP.exec(step)?.[1];
  return tag ? tag.toLowerCase() : null;
}

/**
 * Drop the steps that only locate the text rather than contain it: an attribute's `@name` step
 * and, in both cases, the segment's own element step (the last remaining one). What is left is the
 * chain of ancestors that may become groups.
 */
function parentStepsFor(structuralPath: string): string[] {
  const steps = parseSteps(structuralPath);
  const withoutAttribute = steps.at(-1)?.startsWith('@') ? steps.slice(0, -1) : steps;
  return withoutAttribute.slice(0, -1);
}

function pruneEmptyGroups(nodes: ReadingNode[]): ReadingNode[] {
  const kept: ReadingNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'leaf') {
      kept.push(node);
      continue;
    }
    const children = pruneEmptyGroups(node.children);
    if (children.length > 0) kept.push({ ...node, children });
  }
  return kept;
}

export function buildReadingOutline(segments: TranslationSegmentReviewView[]): ReadingNode[] {
  const roots: ReadingNode[] = [];
  const groups = new Map<string, ReadingGroup>();

  for (const segment of segments) {
    let siblings = roots;
    let key = '';
    for (const step of parentStepsFor(segment.structuralPath)) {
      // Keys always use the full prefix (including transparent steps) so two containers with the
      // same tag never collide, and so the key survives a path written without a leading slash.
      key = `${key}/${step}`;
      const tag = stepTag(step);
      if (!tag || !GROUP_TAGS.has(tag)) continue;
      let group = groups.get(key);
      if (!group) {
        group = { kind: 'group', tag, key, children: [] };
        groups.set(key, group);
        siblings.push(group);
      }
      siblings = group.children;
    }
    siblings.push({
      kind: 'leaf',
      segment,
      role: resolveBlockRole(segment),
      key: segment.segmentId,
    });
  }

  return pruneEmptyGroups(roots);
}
