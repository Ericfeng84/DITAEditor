/**
 * Phase 25 Stage 2 — DITA XML fragments → ProseMirror nodes (isomorphic).
 *
 * The Smart Paste emitter returns well-formed DITA XML fragments. To insert them into the
 * visual editor they must become schema-compliant ProseMirror nodes, and the only lossless way
 * to do that is to run them through the real converter (`parseXml` → `slimdomToPmDoc`).
 *
 * Every fragment list is therefore wrapped in a minimal, deterministic `<topic>` scaffold whose
 * container tag matches the insertion mode, and the container's children are returned.
 */

import type { Node as PMNode } from 'prosemirror-model';
import { slimdomToPmDoc } from '../prosemirror/converter.js';
import { parseXml } from '../xml/parser.js';
import type { SmartPasteInsertion } from './types.js';

const SCAFFOLD_PREFIX =
  '<?xml version="1.0" encoding="UTF-8"?><topic id="smart-paste"><title>smart-paste</title><body>';
const SCAFFOLD_SUFFIX = '</body></topic>';

function buildScaffold(inner: string): string {
  return `${SCAFFOLD_PREFIX}${inner}${SCAFFOLD_SUFFIX}`;
}

function collectChildren(doc: PMNode, containerType: string): PMNode[] {
  const nodes: PMNode[] = [];
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === containerType) {
      found = true;
      node.forEach((child) => {
        nodes.push(child);
      });
      return false;
    }
    return true;
  });
  return nodes;
}

/**
 * Convert Smart Paste DITA XML fragments into ProseMirror nodes ready for
 * `transaction.replaceSelection(new Slice(Fragment.from(nodes), 0, 0))`.
 *
 * - `block` — fragments are wrapped in `<body>`; every block node type is accepted there because
 *   all block containers in the DITA schema use the `any_block*` content expression.
 * - `inline` — fragments are wrapped in `<p>` and the paragraph's inline children are returned.
 * - `text` — the caller should insert the (already escaped) text directly; this function returns
 *   an empty list for that mode.
 *
 * Never throws: malformed input yields `[]` so the host can fall back to a plain-text paste.
 */
export function ditaFragmentsToPmNodes(
  fragments: readonly string[],
  insertion: SmartPasteInsertion,
): PMNode[] {
  if (insertion === 'text') return [];
  const usable = fragments.filter((fragment) => fragment.length > 0);
  if (usable.length === 0) return [];

  if (insertion === 'inline') {
    try {
      const doc = slimdomToPmDoc(parseXml(buildScaffold(`<p>${usable.join('')}</p>`)));
      return collectChildren(doc, 'dita_p');
    } catch {
      return [];
    }
  }

  // Block mode: a fragment that is bare text (possible when the emitter had to degrade a block
  // because the container forbids `<p>`) must be wrapped so it does not become a stray text node
  // directly inside `<body>`. The emitter already XML-escaped it, so no second escaping here.
  const wrapped = usable.map((fragment) =>
    fragment.trimStart().startsWith('<') ? fragment : `<p>${fragment}</p>`,
  );

  try {
    const doc = slimdomToPmDoc(parseXml(buildScaffold(wrapped.join(''))));
    return collectChildren(doc, 'dita_body');
  } catch {
    return [];
  }
}
