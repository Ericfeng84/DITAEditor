/**
 * "Turn into" conversions between DITA block elements.
 *
 * The rules here are the single source of truth for both the gutter conversion menu and the
 * command that executes a conversion, so a menu entry can never resolve to a no-op.
 *
 * Modeled elements keep their dedicated ProseMirror node. Unmodeled (passthrough) elements fall
 * back to `unknown_block` / `unknown_pre_block` **with an explicit `tagName`**, because those node
 * types are the schema's `any_block` passthrough and their XML tag comes from the attribute — a
 * missing `tagName` would silently erase the element name on serialization.
 */

import { Fragment, type Node as PMNode, type NodeType } from 'prosemirror-model';
import { isWhitespacePreservingElement } from '../model/dita-elements.js';
import {
  getAllowedChildElementTags,
  getElementSpec,
  isChildAllowed,
  type DitaElementSpec,
} from '../model/dita-rules.js';
import type { TaskContentModel } from '../model/task-model.js';
import { getPmNodeTagName } from './helpers.js';
import { ditaSchema } from './schema.js';

/**
 * How the source content moves into the target element:
 * - `inline`: the target holds the source's inline content directly (`<li>`, `<dd>`, …);
 * - `wrap-inline`: the target holds one `<p>` with the source's inline content (`<note>`, `<section>`, …);
 * - `wrap-block`: the target wraps the whole source block, block content included;
 * - `text`: the target only holds flattened plain text (`<codeblock>`, `<pre>`, …).
 */
export type BlockConvertMode = 'inline' | 'wrap-inline' | 'wrap-block' | 'text';

/**
 * Blocks whose content model is "phrasing content + mixed text": a conversion can move the
 * original inline content straight into them (e.g. `<p>` → `<li>`).
 */
const INLINE_HOST_TAGS: ReadonlySet<string> = new Set([
  'p',
  'li',
  'dd',
  'dt',
  'entry',
  'stentry',
  'cmd',
  'stepresult',
  'stepxmp',
  'info',
  'title',
  'shortdesc',
  'desc',
  'linktext',
  'searchtitle',
  'navtitle',
]);

/** Tags that only hold code/verbatim text: conversions flatten their content to plain text. */
const TEXT_ONLY_TAGS: ReadonlySet<string> = new Set([
  'codeblock',
  'pre',
  'lines',
  'screen',
  'msgblock',
]);

/** Passthrough node types (`any_block` group / `inline*` for the pre variant). */
const PASSTHROUGH_NODE_TYPES: ReadonlySet<string> = new Set([
  'unknown_block',
  'unknown_pre_block',
]);

function isInlineOnlyContent(node: PMNode): boolean {
  let inlineOnly = true;
  node.forEach((child) => {
    if (!child.isText && !child.isInline) inlineOnly = false;
  });
  return inlineOnly;
}

function acceptsBlockContent(tag: string, taskModel: TaskContentModel): boolean {
  return getAllowedChildElementTags(tag, taskModel).some(
    (childTag) => (getElementSpec(childTag)?.kind ?? 'block') === 'block',
  );
}

/**
 * Resolve how `src` (a block carrying `srcTag`) becomes `targetTag`, or `null` when the content
 * model forbids it. `taskModel` must be the document's effective task model
 * (`strict` / `general`), because `<taskbody>` allows extra slots in `generalTask.dtd`.
 */
export function resolveBlockConvertMode(
  src: PMNode,
  srcTag: string,
  targetTag: string,
  taskModel: TaskContentModel = 'strict',
): BlockConvertMode | null {
  const inlineOnly = isInlineOnlyContent(src);
  if (!inlineOnly) {
    return isChildAllowed(targetTag, srcTag, taskModel) ? 'wrap-block' : null;
  }
  if (INLINE_HOST_TAGS.has(targetTag)) return 'inline';
  if (TEXT_ONLY_TAGS.has(targetTag)) return 'text';
  if (isChildAllowed(targetTag, 'p', taskModel)) return 'wrap-inline';
  if (acceptsBlockContent(targetTag, taskModel) && isChildAllowed(targetTag, srcTag, taskModel)) {
    return 'wrap-block';
  }
  return null;
}

/**
 * Conversion feasibility used by BOTH the block menu and `convertDitaBlockAtPos()`.
 * Returns the conversion mode, or `null` when the block cannot become `targetTag` here.
 */
export function canConvertBlock(
  src: PMNode,
  parentTag: string,
  targetTag: string,
  taskModel: TaskContentModel = 'strict',
): BlockConvertMode | null {
  const srcTag = getPmNodeTagName(src);
  if (!srcTag || srcTag === targetTag) return null;
  const spec = getElementSpec(targetTag);
  if (!spec || !isChildAllowed(parentTag, targetTag, taskModel)) return null;
  const mode = resolveBlockConvertMode(src, srcTag, targetTag, taskModel);
  if (!mode) return null;
  // A target with neither a dedicated node nor a passthrough node cannot be built at all.
  return resolveBlockPmNodeType(spec, mode) ? mode : null;
}

function resolveDedicatedPmNodeType(spec: DitaElementSpec): NodeType | null {
  const typeName = spec.pmNodeType ?? `dita_${spec.tag.replace(/-/g, '_')}`;
  return ditaSchema.nodes[typeName] ?? null;
}

/**
 * ProseMirror node type that carries `spec` after the conversion.
 *
 * Modeled targets keep their dedicated node type. Unmodeled targets fall back to the passthrough
 * nodes: `unknown_pre_block` for whitespace-preserving tags converted to plain text (it holds
 * inline content), `unknown_block` for everything else.
 */
export function resolveBlockPmNodeType(
  spec: DitaElementSpec,
  mode: BlockConvertMode = 'wrap-block',
): NodeType | null {
  const dedicated = resolveDedicatedPmNodeType(spec);
  if (dedicated) return dedicated;
  if (mode === 'text' && isWhitespacePreservingElement(spec.tag)) {
    return ditaSchema.nodes['unknown_pre_block'] ?? ditaSchema.nodes['unknown_block'] ?? null;
  }
  return ditaSchema.nodes['unknown_block'] ?? ditaSchema.nodes['unknown_pre_block'] ?? null;
}

function passthroughAttrs(spec: DitaElementSpec, mode: BlockConvertMode): Record<string, unknown> {
  return {
    tagName: spec.tag,
    rawAttrs: [],
    namespaceURI: null,
    preserveWhitespace: mode === 'text' || isWhitespacePreservingElement(spec.tag),
  };
}

/**
 * Build a passthrough (`unknown_*`) block for an unmodeled target.
 *
 * `unknown_block`'s content model is `any_block*`, so inline content must travel inside a
 * container node: a synthesized `<p>` (wrap-inline) or the virtual `xml_text_block` (inline), which
 * emits no XML wrapper of its own.
 */
function buildPassthroughBlock(
  type: NodeType,
  spec: DitaElementSpec,
  mode: BlockConvertMode,
  src: PMNode,
): PMNode | null {
  const attrs = passthroughAttrs(spec, mode);

  if (mode === 'text') {
    const text = src.textContent;
    const textNode = text.length > 0 ? ditaSchema.text(text) : null;
    // `unknown_pre_block` holds inline content; `unknown_block` (any_block*) needs the virtual
    // text block so the flattened text stays inside a legal child.
    if (type.name === 'unknown_pre_block') return type.create(attrs, textNode);
    const textBlockType = ditaSchema.nodes['xml_text_block'];
    if (!textBlockType) return null;
    return type.create(attrs, Fragment.from(textBlockType.create(null, textNode)));
  }

  const textBlockType = ditaSchema.nodes['xml_text_block'];
  if (mode === 'inline') {
    if (!textBlockType) return null;
    return type.create(attrs, Fragment.from(textBlockType.create(null, src.content)));
  }

  if (mode === 'wrap-inline') {
    const paragraphType = ditaSchema.nodes['dita_p'];
    if (!paragraphType) return null;
    const paragraph = paragraphType.create({ rawAttrs: [], namespaceURI: null }, src.content);
    return type.create(attrs, Fragment.from(paragraph));
  }

  return type.create(attrs, Fragment.from(src));
}

/**
 * Build the converted block node (attributes are dropped: they belong to the old tag).
 *
 * `taskModel` should be the document's effective model; it only changes feasibility, never the
 * produced node type.
 */
export function buildConvertedBlock(
  src: PMNode,
  spec: DitaElementSpec,
  taskModel: TaskContentModel = 'strict',
): PMNode | null {
  const srcTag = getPmNodeTagName(src) ?? '';
  const mode = resolveBlockConvertMode(src, srcTag, spec.tag, taskModel);
  if (!mode) return null;
  const type = resolveBlockPmNodeType(spec, mode);
  if (!type) return null;

  if (PASSTHROUGH_NODE_TYPES.has(type.name)) {
    return buildPassthroughBlock(type, spec, mode, src);
  }

  const attrs = { rawAttrs: [], namespaceURI: null };

  if (mode === 'inline') {
    return type.create(attrs, src.content);
  }
  if (mode === 'wrap-inline') {
    const paragraphType = ditaSchema.nodes['dita_p'];
    if (!paragraphType) return null;
    const paragraph = paragraphType.create(attrs, src.content);
    return type.create(attrs, Fragment.from(paragraph));
  }
  if (mode === 'text') {
    const text = src.textContent;
    return type.create(attrs, text.length > 0 ? ditaSchema.text(text) : null);
  }
  return type.create(attrs, Fragment.from(src));
}
