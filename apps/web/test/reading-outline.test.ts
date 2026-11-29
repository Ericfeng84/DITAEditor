/**
 * Reading outline of the bilingual review page — pure kernel, no DOM, no fetch.
 *
 * The review page hands this module a flat segment list in document order (possibly an
 * order-preserving filtered subset), so these tests drive it with plain segment objects and assert
 * the resulting nesting structurally instead of snapshotting it.
 */
import { describe, expect, it } from 'vitest';

import type { TranslationSegmentReviewView } from '../src/services/translation-api.js';
import type { BlockRole } from '../src/translation/review/dita-block-typography.js';
import { buildReadingOutline, type ReadingNode } from '../src/translation/review/reading-outline.js';

function tagFromPath(structuralPath: string): string {
  const steps = structuralPath.split('/').filter((step) => step.length > 0);
  const last = steps.at(-1) ?? '';
  const step = last.startsWith('@') ? (steps.at(-2) ?? '') : last;
  return step.replace(/\[\d+\]$/, '');
}

function makeSegment(
  overrides: Partial<TranslationSegmentReviewView> & { structuralPath: string },
): TranslationSegmentReviewView {
  const path = overrides.structuralPath;
  const attributeName = path.includes('/@') ? path.slice(path.lastIndexOf('@') + 1) : null;
  return {
    segmentId: path.replace(/^\//, ''),
    elementTag: tagFromPath(path),
    elementId: null,
    changeKind: 'unchanged',
    protected: false,
    protectedReason: null,
    attributeName,
    currSourceXml: `<${tagFromPath(path)} />`,
    sourceText: 'Source text',
    prevSourceText: null,
    prevTargetText: null,
    proposedTargetXml: null,
    proposedTargetText: null,
    glossaryHits: [],
    qaIssues: [],
    ...overrides,
    structuralPath: path,
  };
}

type NodeShape =
  | { group: string; key: string; children: NodeShape[] }
  | { leaf: string; role: BlockRole; key: string };

function group(tag: string, key: string, children: NodeShape[]): NodeShape {
  return { group: tag, key, children };
}

function leaf(tag: string, role: BlockRole, key: string): NodeShape {
  return { leaf: tag, role, key };
}

function shape(nodes: ReadingNode[]): NodeShape[] {
  return nodes.map((node) => {
    if (node.kind === 'leaf') {
      return { leaf: node.segment.elementTag, role: node.role, key: node.key };
    }
    return { group: node.tag, key: node.key, children: shape(node.children) };
  });
}

describe('buildReadingOutline', () => {
  it('nests a list inside a list item from the structural path', () => {
    const outline = buildReadingOutline([
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/ul[0]/li[0]/p[0]' }),
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/ul[0]/li[0]/ul[1]/li[0]/p[0]' }),
    ]);

    expect(shape(outline)).toEqual([
      group('concept', '/concept[0]', [
        group('conbody', '/concept[0]/conbody[0]', [
          group('ul', '/concept[0]/conbody[0]/ul[0]', [
            group('li', '/concept[0]/conbody[0]/ul[0]/li[0]', [
              leaf('p', 'paragraph', 'concept[0]/conbody[0]/ul[0]/li[0]/p[0]'),
              group('ul', '/concept[0]/conbody[0]/ul[0]/li[0]/ul[1]', [
                group('li', '/concept[0]/conbody[0]/ul[0]/li[0]/ul[1]/li[0]', [
                  leaf('p', 'paragraph', 'concept[0]/conbody[0]/ul[0]/li[0]/ul[1]/li[0]/p[0]'),
                ]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);
  });

  it('groups a task procedure as steps > step', () => {
    const outline = buildReadingOutline([
      makeSegment({ structuralPath: '/task[0]/taskbody[0]/steps[0]/step[0]/cmd[0]' }),
      makeSegment({ structuralPath: '/task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]' }),
    ]);

    expect(shape(outline)).toEqual([
      group('task', '/task[0]', [
        group('taskbody', '/task[0]/taskbody[0]', [
          group('steps', '/task[0]/taskbody[0]/steps[0]', [
            group('step', '/task[0]/taskbody[0]/steps[0]/step[0]', [
              leaf('cmd', 'step', 'task[0]/taskbody[0]/steps[0]/step[0]/cmd[0]'),
            ]),
            group('step', '/task[0]/taskbody[0]/steps[0]/step[1]', [
              leaf('cmd', 'step', 'task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]'),
            ]),
          ]),
        ]),
      ]),
    ]);
  });

  it('keeps dt/dd leaves of a definition list in document order', () => {
    const outline = buildReadingOutline([
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/dl[0]/dlentry[0]/dt[0]' }),
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/dl[0]/dlentry[0]/dd[0]' }),
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/dl[0]/dlentry[1]/dt[0]' }),
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/dl[0]/dlentry[1]/dd[0]' }),
    ]);

    // `dlentry` is not a block container, so it is transparent: four leaves, no extra level.
    expect(shape(outline)).toEqual([
      group('concept', '/concept[0]', [
        group('conbody', '/concept[0]/conbody[0]', [
          group('dl', '/concept[0]/conbody[0]/dl[0]', [
            leaf('dt', 'definition-term', 'concept[0]/conbody[0]/dl[0]/dlentry[0]/dt[0]'),
            leaf('dd', 'definition', 'concept[0]/conbody[0]/dl[0]/dlentry[0]/dd[0]'),
            leaf('dt', 'definition-term', 'concept[0]/conbody[0]/dl[0]/dlentry[1]/dt[0]'),
            leaf('dd', 'definition', 'concept[0]/conbody[0]/dl[0]/dlentry[1]/dd[0]'),
          ]),
        ]),
      ]),
    ]);
  });

  it('groups unordered and ordered lists with their own tag', () => {
    const outline = buildReadingOutline([
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/ul[0]/li[0]/p[0]' }),
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/ol[0]/li[0]/p[0]' }),
    ]);

    expect(shape(outline)).toEqual([
      group('concept', '/concept[0]', [
        group('conbody', '/concept[0]/conbody[0]', [
          group('ul', '/concept[0]/conbody[0]/ul[0]', [
            group('li', '/concept[0]/conbody[0]/ul[0]/li[0]', [
              leaf('p', 'paragraph', 'concept[0]/conbody[0]/ul[0]/li[0]/p[0]'),
            ]),
          ]),
          group('ol', '/concept[0]/conbody[0]/ol[0]', [
            group('li', '/concept[0]/conbody[0]/ol[0]/li[0]', [
              leaf('p', 'paragraph', 'concept[0]/conbody[0]/ol[0]/li[0]/p[0]'),
            ]),
          ]),
        ]),
      ]),
    ]);
  });

  it('attaches an @navtitle beside the other map children without a topichead group', () => {
    const outline = buildReadingOutline([
      makeSegment({ structuralPath: '/map[0]/title[0]' }),
      makeSegment({ structuralPath: '/map[0]/topichead[0]/title[0]' }),
      makeSegment({ structuralPath: '/map[0]/topichead[0]/@navtitle' }),
      makeSegment({ structuralPath: '/map[0]/topicref[0]/@navtitle' }),
    ]);

    expect(shape(outline)).toEqual([
      group('map', '/map[0]', [
        leaf('title', 'topic-title', 'map[0]/title[0]'),
        leaf('title', 'map-title', 'map[0]/topichead[0]/title[0]'),
        leaf('topichead', 'attribute', 'map[0]/topichead[0]/@navtitle'),
        leaf('topicref', 'attribute', 'map[0]/topicref[0]/@navtitle'),
      ]),
    ]);
  });

  it('nests an order-preserving filtered subset without emitting emptied groups', () => {
    const all = [
      makeSegment({
        structuralPath: '/task[0]/taskbody[0]/steps[0]/step[0]/cmd[0]',
        changeKind: 'modified',
      }),
      makeSegment({ structuralPath: '/task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]' }),
      makeSegment({
        structuralPath: '/task[0]/taskbody[0]/steps[0]/step[2]/cmd[0]',
        changeKind: 'modified',
      }),
      makeSegment({ structuralPath: '/task[0]/taskbody[0]/choices[0]/choice[0]' }),
    ];
    const changed = all.filter((segment) => segment.changeKind === 'modified');

    expect(shape(buildReadingOutline(changed))).toEqual([
      group('task', '/task[0]', [
        group('taskbody', '/task[0]/taskbody[0]', [
          group('steps', '/task[0]/taskbody[0]/steps[0]', [
            group('step', '/task[0]/taskbody[0]/steps[0]/step[0]', [
              leaf('cmd', 'step', 'task[0]/taskbody[0]/steps[0]/step[0]/cmd[0]'),
            ]),
            group('step', '/task[0]/taskbody[0]/steps[0]/step[2]', [
              leaf('cmd', 'step', 'task[0]/taskbody[0]/steps[0]/step[2]/cmd[0]'),
            ]),
          ]),
        ]),
      ]),
    ]);
  });

  it('keeps a readonly container segment a leaf instead of a group', () => {
    const outline = buildReadingOutline([
      makeSegment({ structuralPath: '/concept[0]/section[0]/title[0]' }),
      makeSegment({
        structuralPath: '/concept[0]/section[1]',
        protected: true,
        protectedReason: 'container',
        changeKind: 'protected',
      }),
    ]);

    expect(shape(outline)).toEqual([
      group('concept', '/concept[0]', [
        group('section', '/concept[0]/section[0]', [
          leaf('title', 'section-title', 'concept[0]/section[0]/title[0]'),
        ]),
        leaf('section', 'protected', 'concept[0]/section[1]'),
      ]),
    ]);
  });

  it('hoists children of unknown intermediate wrappers into the parent group', () => {
    const outline = buildReadingOutline([
      makeSegment({ structuralPath: '/concept[0]/conbody[0]/refbodydiv[0]/section[0]/p[0]' }),
    ]);

    // No `refbodydiv` level, but the key keeps the full prefix so containers stay unique.
    expect(shape(outline)).toEqual([
      group('concept', '/concept[0]', [
        group('conbody', '/concept[0]/conbody[0]', [
          group('section', '/concept[0]/conbody[0]/refbodydiv[0]/section[0]', [
            leaf('p', 'paragraph', 'concept[0]/conbody[0]/refbodydiv[0]/section[0]/p[0]'),
          ]),
        ]),
      ]),
    ]);
  });

  it('attaches unparsable paths at the root and tolerates missing leading slashes', () => {
    const outline = buildReadingOutline([
      makeSegment({ structuralPath: '', segmentId: 'orphan-segment' }),
      makeSegment({ structuralPath: 'concept/conbody/p[1]' }),
      makeSegment({ structuralPath: 'concept/conbody/p[2]' }),
    ]);

    expect(shape(outline)).toEqual([
      leaf('', 'other', 'orphan-segment'),
      group('concept', '/concept', [
        group('conbody', '/concept/conbody', [
          leaf('p', 'paragraph', 'concept/conbody/p[1]'),
          leaf('p', 'paragraph', 'concept/conbody/p[2]'),
        ]),
      ]),
    ]);
  });
});
