/**
 * Phase 25 Stage 2 — DITA XML fragments → ProseMirror nodes (isomorphic).
 *
 * The Smart Paste emitter returns well-formed DITA XML fragments. To insert them into the
 * visual editor they must become schema-compliant ProseMirror nodes, and the only lossless way
 * to do that is to run them through the real converter (`parseXml` → `slimdomToPmDoc`).
 *
 * Every fragment list is therefore wrapped in a minimal, deterministic `<topic>` scaffold. Without
 * a `targetParentTag` the scaffold hosts a `<body>` (legacy behaviour). With one — the Smart Paste
 * plan's resolved `parentTag`, which may be a container gap like `<ul>`, `<taskbody>`, `<dl>` or a
 * topic root — the scaffold instead mirrors that container, so the parser returns exactly the
 * children the host has to splice into it (e.g. `<li>` nodes for a `<ul>` gap).
 */

import type { Node as PMNode } from 'prosemirror-model';
import { slimdomToPmDoc } from '../prosemirror/converter.js';
import { parseXml } from '../xml/parser.js';
import type { SmartPasteInsertion } from './types.js';

const ROOT_BASE = '<?xml version="1.0" encoding="UTF-8"?><topic id="smart-paste">';
const ROOT_TITLE = '<title>smart-paste</title>';
const ROOT_CLOSE = '</topic>';

/** Topic roots: fragments there are the root's own children (usually one body wrapper). */
const TOPIC_ROOTS: ReadonlySet<string> = new Set([
  'topic',
  'concept',
  'task',
  'reference',
  'troubleshooting',
  'glossentry',
]);

/**
 * Bare-text fragments are only produced when the emitter had to degrade a block. Wrap them in the
 * smallest legal child the target container accepts, so the converter never sees stray text where
 * a block element belongs.
 */
const TEXT_WRAPPER_BY_TARGET: Readonly<Record<string, string>> = {
  ul: 'li',
  ol: 'li',
  taskbody: 'context',
  troublebody: 'condition',
  topic: 'body',
  concept: 'conbody',
  task: 'taskbody',
  reference: 'refbody',
  troubleshooting: 'troublebody',
};

function containerNodeType(tag: string): string {
  return `dita_${tag.replace(/-/g, '_')}`;
}

/**
 * ProseMirror node types that can represent `tag`. Most DITA tags map 1:1 (`dita_section`), but a
 * `<p>` with block children becomes `dita_p_block` and an `<image>` can be the block or inline
 * variant, so both candidates must be considered before falling back.
 */
function containerNodeTypes(tag: string): readonly string[] {
  switch (tag) {
    case 'p':
      return ['dita_p', 'dita_p_block'];
    case 'image':
      return ['dita_image_block', 'dita_image_inline'];
    case 'table':
      return ['cals_table', 'dita_simpletable'];
    case 'li':
      return ['dita_li'];
    case 'step':
      return ['dita_step'];
    default:
      return [containerNodeType(tag)];
  }
}

function wrapBareText(fragment: string, targetTag: string | undefined): string {
  if (fragment.trimStart().startsWith('<')) return fragment;
  const wrapper = targetTag ? TEXT_WRAPPER_BY_TARGET[targetTag] : undefined;
  if (!wrapper) return `<p>${fragment}</p>`;
  // `<li>` / `<context>` / `<condition>` hold inline and block content respectively; the fragment
  // is already XML-escaped by the emitter, so no second escaping happens here.
  return `<${wrapper}>${fragment}</${wrapper}>`;
}

function buildScaffold(inner: string, targetTag?: string): string {
  if (!targetTag) return `${ROOT_BASE}${ROOT_TITLE}<body>${inner}</body>${ROOT_CLOSE}`;
  // A topic root hosts body wrappers directly; omitting the scaffold title keeps the returned
  // children exactly equal to the pasted fragments (no synthetic node leaks into the document).
  if (TOPIC_ROOTS.has(targetTag)) return `${ROOT_BASE}${inner}${ROOT_CLOSE}`;
  return `${ROOT_BASE}${ROOT_TITLE}<${targetTag}>${inner}</${targetTag}>${ROOT_CLOSE}`;
}

function collectChildrenOf(doc: PMNode, typeNames: readonly string[]): PMNode[] | null {
  let result: PMNode[] | null = null;
  doc.descendants((node) => {
    if (result) return false;
    if (!typeNames.includes(node.type.name)) return true;
    const nodes: PMNode[] = [];
    node.forEach((child) => {
      nodes.push(child);
    });
    result = nodes;
    return false;
  });
  return result;
}

/**
 * Convert Smart Paste DITA XML fragments into ProseMirror nodes ready for
 * `transaction.replaceSelection(new Slice(Fragment.from(nodes), 0, 0))`.
 *
 * - `block` — fragments are wrapped in `<body>` (or in `targetParentTag` when the plan resolved a
 *   container gap such as `<ul>`, `<dl>`, `<taskbody>` or a topic root); the wrapper's children are
 *   returned.
 * - `inline` — fragments are wrapped in `<p>` and the paragraph's inline children are returned.
 * - `text` — the caller should insert the (already escaped) text directly; this function returns
 *   an empty list for that mode.
 *
 * Never throws: malformed input yields `[]` so the host can fall back to a plain-text paste.
 */
export function ditaFragmentsToPmNodes(
  fragments: readonly string[],
  insertion: SmartPasteInsertion,
  targetParentTag?: string,
): PMNode[] {
  if (insertion === 'text') return [];
  const usable = fragments.filter((fragment) => fragment.length > 0);
  if (usable.length === 0) return [];

  if (insertion === 'inline') {
    try {
      const doc = slimdomToPmDoc(parseXml(buildScaffold(`<p>${usable.join('')}</p>`)));
      return collectChildrenOf(doc, ['dita_p', 'dita_p_block']) ?? [];
    } catch {
      return [];
    }
  }

  const target = targetParentTag && targetParentTag.length > 0 ? targetParentTag : undefined;
  const wrapped = usable.map((fragment) => wrapBareText(fragment, target));

  try {
    const doc = slimdomToPmDoc(parseXml(buildScaffold(wrapped.join(''), target)));
    if (!target) return collectChildrenOf(doc, ['dita_body']) ?? [];
    if (TOPIC_ROOTS.has(target)) return collectChildrenOf(doc, ['dita_topic']) ?? [];
    return collectChildrenOf(doc, containerNodeTypes(target)) ?? [];
  } catch {
    return [];
  }
}
