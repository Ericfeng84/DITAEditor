/**
 * Pure isomorphic refactor planner (Phase 23 · Stage 1).
 *
 * Produces *plans*, never writes files: every edit is expressed as an attribute-value rewrite on a
 * freshly parsed slimdom document that preserves the original attribute order, then serialized with
 * the deterministic `serializeXml()` and re-validated with `checkXmlWellFormed()`.
 *
 * Isomorphic: zero `node:*` imports, node-type checks use `node.nodeType` constants only.
 */

import type * as slimdom from 'slimdom';
import { DITA_KEY_NAME_PATTERN } from '../map/dita-map.js';
import {
  classifyDitaFileKind,
  computeRelativeDitaHref,
  dirnamePosix,
  normalizePosixPath,
  resolveDitaHref,
} from '../map/path-utils.js';
import { checkXmlWellFormed, getNodeSourceRange } from '../xml/parser.js';
import type { ParsedXmlDocument, XmlParseError } from '../xml/types.js';
import { serializeXml } from '../xml/serializer.js';
import { parseDitaFragment, splitHrefFragment, splitKeyRefValue } from './reference-graph.js';
import type { DitaSemanticIndex } from './semantic-engine.js';

const ELEMENT_NODE = 1;

const XML_NCNAME_PATTERN = /^[A-Za-z_][A-Za-z0-9._-]*$/;

/** Attribute names that carry a local file path (nothing key-based). */
const HREF_ATTRIBUTES = new Set(['href', 'conref', 'conrefend']);

export type RefactorRequest =
  | { kind: 'rename-file'; fromPath: string; toPath: string; rootMapPath?: string | null }
  | {
      kind: 'rename-key';
      oldKey: string;
      newKey: string;
      keyscope?: string;
      rootMapPath?: string | null;
    }
  | {
      kind: 'rename-id';
      filePath: string;
      oldId: string;
      newId: string;
      targetKind: 'topic' | 'element';
      topicId?: string;
      rootMapPath?: string | null;
    };

export interface RefactorEditItem {
  line: number;
  column: number;
  tagName: string;
  attrName: string;
  oldValue: string;
  newValue: string;
  reason: string;
}

export interface RefactorFileChange {
  filePath: string;
  newFilePath?: string;
  role: 'primary' | 'reference' | 'keydef';
  isBinary?: boolean;
  beforeXml: string;
  afterXml: string;
  edits: RefactorEditItem[];
  wellFormed: boolean;
  xmlError?: XmlParseError;
}

export interface RefactorPlan {
  kind: RefactorRequest['kind'];
  canApply: boolean;
  blockingErrors: string[];
  warnings: string[];
  notes: string[];
  preservedIndirectCount: number;
  changes: RefactorFileChange[];
}

// ---------------------------------------------------------------------------
// Internal mutation helpers
// ---------------------------------------------------------------------------

interface FileMutation {
  filePath: string;
  beforeXml: string;
  parsed?: ParsedXmlDocument;
  edits: RefactorEditItem[];
  error?: XmlParseError;
}

function elementPathOf(el: slimdom.Element): number[] {
  const path: number[] = [];
  let current: slimdom.Node | null = el;
  while (current && current.nodeType === ELEMENT_NODE) {
    const parent: slimdom.Node | null = current.parentNode;
    if (!parent || parent.nodeType !== ELEMENT_NODE) break;
    let index = 0;
    for (const sibling of parent.childNodes) {
      if (sibling.nodeType !== ELEMENT_NODE) continue;
      if (sibling === current) break;
      index++;
    }
    path.unshift(index);
    current = parent;
  }
  return path;
}

function childElements(el: slimdom.Element): slimdom.Element[] {
  const out: slimdom.Element[] = [];
  for (const child of el.childNodes) {
    if (child.nodeType === ELEMENT_NODE) out.push(child as slimdom.Element);
  }
  return out;
}

function walkElements(
  el: slimdom.Element,
  visit: (el: slimdom.Element, elementPath: number[]) => void,
  prefix: number[] = [],
): void {
  visit(el, prefix);
  const children = childElements(el);
  for (let i = 0; i < children.length; i++) {
    walkElements(children[i]!, visit, [...prefix, i]);
  }
}

function locateElementWithId(
  root: slimdom.Element,
  id: string,
  scopeTopicId?: string,
): { element: slimdom.Element; elementPath: number[] } | null {
  const scopeRoot = scopeTopicId ? findFirstElementWithId(root, scopeTopicId) ?? root : root;
  const stack: Array<{ el: slimdom.Element; elementPath: number[] }> = [
    { el: scopeRoot, elementPath: elementPathOf(scopeRoot) },
  ];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.el.getAttribute('id') === id) {
      return { element: current.el, elementPath: current.elementPath };
    }
    const children = childElements(current.el);
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ el: children[i]!, elementPath: [...current.elementPath, i] });
    }
  }
  return null;
}

function findFirstElementWithId(root: slimdom.Element, id: string): slimdom.Element | null {
  const stack: slimdom.Element[] = [root];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (el.getAttribute('id') === id) return el;
    const children = childElements(el);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return null;
}

function findAttr(el: slimdom.Element, attrName: string): slimdom.Attr | null {
  for (const attr of el.attributes) {
    if (attr.name === attrName) return attr;
  }
  return null;
}

/**
 * Set an attribute value in place so that the element's original attribute order survives.
 * Removing and re-adding the attribute would move it to the end and inflate the Git diff.
 */
export function setAttrInPlace(el: slimdom.Element, attrName: string, newValue: string): void {
  const existing = findAttr(el, attrName);
  if (existing) {
    existing.value = newValue;
    return;
  }
  el.setAttribute(attrName, newValue);
}

function pushEdit(
  mutation: FileMutation,
  el: slimdom.Element,
  _elementPath: number[],
  attrName: string,
  nextValue: string,
  reason: string,
): boolean {
  const attr = findAttr(el, attrName);
  if (!attr || attr.value === nextValue) return false;
  const oldValue = attr.value;
  const range = getNodeSourceRange(el);
  setAttrInPlace(el, attrName, nextValue);
  mutation.edits.push({
    line: range.open?.line ?? 1,
    column: range.open?.column ?? 1,
    tagName: el.tagName,
    attrName,
    oldValue,
    newValue: nextValue,
    reason,
  });
  return true;
}

function getMutation(
  index: DitaSemanticIndex,
  filePath: string,
  cache: Map<string, FileMutation>,
): FileMutation | null {
  const normalized = normalizePosixPath(filePath);
  const cached = cache.get(normalized);
  if (cached) return cached;

  const beforeXml = index.getFileContent(normalized);
  if (beforeXml === undefined) {
    cache.set(normalized, { filePath: normalized, beforeXml: '', edits: [], error: undefined });
    return null;
  }

  const check = checkXmlWellFormed(beforeXml, { position: true });
  const mutation: FileMutation = {
    filePath: normalized,
    beforeXml,
    edits: [],
    parsed: check.ok ? check.parsed : undefined,
    error: check.ok ? undefined : check.error,
  };
  cache.set(normalized, mutation);
  return mutation;
}

function finishMutation(mutation: FileMutation): RefactorFileChange {
  if (!mutation.parsed) {
    return {
      filePath: mutation.filePath,
      role: 'reference',
      beforeXml: mutation.beforeXml,
      afterXml: mutation.beforeXml,
      edits: mutation.edits,
      wellFormed: false,
      xmlError: mutation.error,
    };
  }
  const afterXml = serializeXml(mutation.parsed);
  const check = checkXmlWellFormed(afterXml);
  return {
    filePath: mutation.filePath,
    role: 'reference',
    beforeXml: mutation.beforeXml,
    afterXml,
    edits: mutation.edits,
    wellFormed: check.ok,
    xmlError: check.ok ? undefined : check.error,
  };
}

// ---------------------------------------------------------------------------
// Reference helpers
// ---------------------------------------------------------------------------

const EXTERNAL_VALUE_PATTERN = /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/|\/)/;

function isExternalValue(rawValue: string, scope: string | null | undefined): boolean {
  if (scope === 'external' || scope === 'peer') return true;
  const trimmed = rawValue.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('#')) return false;
  return EXTERNAL_VALUE_PATTERN.test(trimmed);
}

function scopeOf(el: slimdom.Element): string | null {
  return findAttr(el, 'scope')?.value ?? null;
}

function isBinaryAsset(filePath: string): boolean {
  return classifyDitaFileKind(filePath) === 'image';
}

function isXmlKind(filePath: string): boolean {
  const kind = classifyDitaFileKind(filePath);
  return kind === 'ditamap' || kind === 'topic' || kind === 'ditaval';
}

/** Rewrite a local `href`/`conref`/`conrefend` value while keeping its fragment byte-identical. */
function rewriteHrefValue(
  rawValue: string,
  sourceFilePath: string,
  fromPath: string,
  toPath: string,
): string | null {
  if (!rawValue.trim() || rawValue.trim().startsWith('#')) return null;
  const resolved = resolveDitaHref(sourceFilePath, rawValue);
  if (resolved.isExternal || resolved.escapesRoot) return null;
  if (normalizePosixPath(resolved.targetPath) !== fromPath) return null;

  const { fragment } = splitHrefFragment(rawValue);
  const nextPath = computeRelativeDitaHref(sourceFilePath, toPath);
  return fragment === undefined ? nextPath : `${nextPath}#${fragment}`;
}

function fragmentOf(rawValue: string): string | undefined {
  return splitHrefFragment(rawValue).fragment;
}

interface FragmentRewriteContext {
  targetKind: 'topic' | 'element';
  oldId: string;
  newId: string;
  /** `id` of the root element of the topic that owns the renamed definition. */
  topicRootId: string | null;
  /** Topic that owns the renamed element (defaults to the root topic). */
  effectiveTopicId?: string;
}

/**
 * Rewrite a `#fragment` for an id rename, respecting whether the renamed id belongs to the
 * topic root (`targetKind === 'topic'`) or to a descendant element (`targetKind === 'element'`).
 *
 * - topic renames only touch `#oldId` / `#oldId/child`; `#./oldId` and `#other/oldId` stay put.
 * - element renames only touch element-addressed fragments (`#./oldId`, `#topic/oldId`,
 *   same-file `#oldId`); a topic prefix (`#oldId/child`) is never rewritten.
 */
function rewriteFragmentForKind(
  parsed: ReturnType<typeof parseDitaFragment>,
  pathPart: string,
  context: FragmentRewriteContext,
): string | null {
  const { targetKind, oldId, newId, topicRootId, effectiveTopicId } = context;

  if (targetKind === 'topic') {
    if (parsed.sameTopicShorthand) return null;
    if (parsed.topicId !== oldId) return null;
    return parsed.elementId ? `${newId}/${parsed.elementId}` : newId;
  }

  if (parsed.sameTopicShorthand) {
    return parsed.elementId === oldId ? `./${newId}` : null;
  }
  if (parsed.elementId) {
    if (parsed.elementId !== oldId) return null;
    if (!parsed.topicId) return newId;
    if (!effectiveTopicId || parsed.topicId === effectiveTopicId) {
      return `${parsed.topicId}/${newId}`;
    }
    return null;
  }
  // Bare same-file fragment (`#oldId`) addresses an element of the current topic, never the root.
  if (pathPart !== '') return null;
  if (parsed.topicId !== oldId) return null;
  if (topicRootId !== null && oldId === topicRootId) return null;
  return newId;
}

function rewriteFragmentReference(
  rawValue: string,
  context: FragmentRewriteContext,
): string | null {
  const hashIdx = rawValue.indexOf('#');
  if (hashIdx < 0) return null;
  const pathPart = rawValue.slice(0, hashIdx);
  const fragment = rawValue.slice(hashIdx + 1);
  if (!fragment) return null;
  const nextFragment = rewriteFragmentForKind(parseDitaFragment(fragment), pathPart, context);
  if (nextFragment === null) return null;
  return `${pathPart}#${nextFragment}`;
}

function replaceKeyValueElementId(rawValue: string, oldId: string, newId: string): string | null {
  const { elementId } = splitKeyRefValue(rawValue);
  if (!elementId || elementId !== oldId) return null;
  const trimmed = rawValue.trim();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx < 0) return null;
  return `${trimmed.slice(0, slashIdx + 1)}${newId}`;
}

export interface KeyDefinitionInfo {
  keyName: string;
  keyscope?: string;
  sourceFilePath: string;
  targetFilePath?: string;
  fragment?: string;
}

/**
 * Collect every DITA 1.3 key definition, preferring the active Root Map keyspace (which already
 * handles scoping and shadowing) and falling back to a workspace-wide `<keydef>` scan.
 */
function collectKeyDefinitions(
  index: DitaSemanticIndex,
  rootMapPath?: string | null,
): KeyDefinitionInfo[] {
  if (rootMapPath && index.hasFile(rootMapPath)) {
    const keyspace = index.getKeyspace(rootMapPath);
    if (keyspace) {
      return keyspace.allDefinitions.map((definition) => ({
        keyName: definition.key,
        keyscope: definition.keyscope,
        sourceFilePath: definition.sourceMapPath,
        targetFilePath: definition.resolvedHref
          ? normalizePosixPath(definition.resolvedHref)
          : undefined,
        fragment: definition.fragment,
      }));
    }
  }

  const out: KeyDefinitionInfo[] = [];
  for (const filePath of index.getFilePaths()) {
    if (classifyDitaFileKind(filePath) !== 'ditamap') continue;
    const root = index.getParsedDoc(filePath)?.document.documentElement;
    if (!root) continue;
    walkElements(root, (el) => {
      const keys = findAttr(el, 'keys');
      if (!keys || !keys.value.trim()) return;
      const href = findAttr(el, 'href');
      let targetFilePath: string | undefined;
      let fragment: string | undefined;
      if (href && href.value.trim()) {
        const resolved = resolveDitaHref(filePath, href.value.trim());
        if (!resolved.isExternal && !resolved.escapesRoot) {
          targetFilePath = normalizePosixPath(resolved.targetPath || filePath);
          fragment = resolved.fragment;
        }
      }
      for (const token of keys.value.split(/\s+/).filter(Boolean)) {
        out.push({ keyName: token, sourceFilePath: filePath, targetFilePath, fragment });
      }
    });
  }
  return out;
}

function keyPointsAtFile(
  definitions: readonly KeyDefinitionInfo[],
  keyToken: string,
  filePath: string,
): boolean {
  return definitions.some(
    (definition) =>
      definition.keyName === keyToken &&
      definition.targetFilePath !== undefined &&
      definition.targetFilePath === filePath,
  );
}

/** Dotted path of `@keyscope` values inherited by an element (outermost first). */
function ancestorKeyscopePath(el: slimdom.Element): string {
  const names: string[] = [];
  let current: slimdom.Node | null = el.parentNode;
  while (current && current.nodeType === ELEMENT_NODE) {
    const parent = current as slimdom.Element;
    const attr = findAttr(parent, 'keyscope');
    if (attr?.value.trim()) {
      names.unshift(...attr.value.trim().split(/\s+/).filter(Boolean));
    }
    current = parent.parentNode;
  }
  return names.join('.');
}

function keyscopeMatches(effective: string, requested: string): boolean {
  if (!effective) return false;
  return effective === requested || effective.endsWith(`.${requested}`);
}

// ---------------------------------------------------------------------------
// File rename
// ---------------------------------------------------------------------------

export type FileRenameRequest = Extract<RefactorRequest, { kind: 'rename-file' }>;
export type KeyRenameRequest = Extract<RefactorRequest, { kind: 'rename-key' }>;
export type IdRenameRequest = Extract<RefactorRequest, { kind: 'rename-id' }>;

export interface FileRenameOptions {
  /** Extra workspace assets (images, PDFs, …) that are not XML documents in the index. */
  assetPaths?: ReadonlySet<string>;
}

export function planFileRenameRefactor(
  index: DitaSemanticIndex,
  request: FileRenameRequest,
  options: FileRenameOptions = {},
): RefactorPlan {
  const fromPath = normalizePosixPath(request.fromPath);
  const toPath = normalizePosixPath(request.toPath);
  const rootMapPath = request.rootMapPath ?? null;
  const blockingErrors: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  const changes: RefactorFileChange[] = [];
  const cache = new Map<string, FileMutation>();

  if (!fromPath || !toPath) {
    blockingErrors.push('Source and target paths must not be empty.');
  }
  if (fromPath === toPath) {
    blockingErrors.push('Source and target paths are identical.');
  }
  if (toPath.startsWith('../') || toPath === '..') {
    blockingErrors.push('Target path escapes the workspace root.');
  }
  const assetPaths = options.assetPaths ?? new Set<string>();
  const targetTaken = index.hasFile(toPath) || assetPaths.has(normalizePosixPath(toPath));
  if (targetTaken) {
    blockingErrors.push(`Target path already exists in the workspace: ${toPath}`);
  }
  const sourceIsAsset = assetPaths.has(fromPath) || isBinaryAsset(fromPath);
  if (!index.hasFile(fromPath) && !sourceIsAsset) {
    blockingErrors.push(`Source file is not part of the workspace index: ${fromPath}`);
  }
  if (rootMapPath && !index.hasFile(normalizePosixPath(rootMapPath))) {
    warnings.push(`Root map is not part of the workspace index: ${normalizePosixPath(rootMapPath)}`);
  }

  const graph = index.getReferenceGraph();
  const directoryChanged = dirnamePosix(fromPath) !== dirnamePosix(toPath);

  // 1. References from every other file (and the moved file's own absolute-ish relative links).
  for (const filePath of index.getFilePaths()) {
    if (filePath === fromPath) continue;
    if (!isXmlKind(filePath)) continue;
    const mutation = getMutation(index, filePath, cache);
    if (!mutation?.parsed) {
      if (mutation && mutation.error) warnings.push(`Skipped malformed XML file: ${filePath}`);
      continue;
    }
    const root = mutation.parsed.document.documentElement;
    if (!root) continue;

    walkElements(root, (el, elementPath) => {
      for (const attr of [...el.attributes]) {
        if (!HREF_ATTRIBUTES.has(attr.name)) continue;
        if (isExternalValue(attr.value, scopeOf(el))) continue;
        const next = rewriteHrefValue(attr.value, filePath, fromPath, toPath);
        if (next !== null) {
          pushEdit(mutation, el, elementPath, attr.name, next, `rename ${fromPath} -> ${toPath}`);
        }
      }
    });
  }

  // 2. The moved file's own relative references. A directory change rebases every relative
  //    link; a same-directory rename still rewrites explicit self references (`old.dita#frag` →
  //    `new.dita#frag`) while leaving links to other files untouched.
  const primary = sourceIsAsset ? null : getMutation(index, fromPath, cache);
  if (primary?.parsed) {
    const root = primary.parsed.document.documentElement;
    if (root) {
      walkElements(root, (el, elementPath) => {
        for (const attr of [...el.attributes]) {
          if (!HREF_ATTRIBUTES.has(attr.name)) continue;
          if (isExternalValue(attr.value, scopeOf(el))) continue;
          const trimmed = attr.value.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const resolved = resolveDitaHref(fromPath, trimmed);
          if (resolved.isExternal || resolved.escapesRoot || !resolved.targetPath) continue;
          const targetPath = normalizePosixPath(resolved.targetPath);
          const pointsToSelf = targetPath === fromPath;
          if (!directoryChanged && !pointsToSelf) continue;
          const fragment = fragmentOf(trimmed);
          const nextPath = pointsToSelf
            ? computeRelativeDitaHref(toPath, toPath)
            : computeRelativeDitaHref(toPath, targetPath);
          const next = fragment === undefined ? nextPath : `${nextPath}#${fragment}`;
          pushEdit(
            primary,
            el,
            elementPath,
            attr.name,
            next,
            pointsToSelf && !directoryChanged
              ? 'rewrite explicit self reference after same-directory rename'
              : 'rebase relative reference after file move',
          );
        }
      });
    }
  } else if (primary?.error) {
    blockingErrors.push(
      `Source file has malformed XML and cannot be moved safely: ${fromPath}`,
    );
  }

  // 3. Count references that survive through a key (they need no textual rewrite).
  const keyDefinitions = collectKeyDefinitions(index, rootMapPath);
  let preservedIndirectCount = 0;
  for (const edge of graph.getAllEdges()) {
    if (edge.kind !== 'keyref' && edge.kind !== 'conkeyref') continue;
    if (edge.targetKeyName && keyPointsAtFile(keyDefinitions, edge.targetKeyName, fromPath)) {
      preservedIndirectCount++;
    }
  }
  if (preservedIndirectCount > 0) {
    notes.push(
      `${preservedIndirectCount} key-based reference(s) keep working without edits because they resolve through a key definition.`,
    );
  }

  if (sourceIsAsset) {
    changes.push({
      filePath: fromPath,
      newFilePath: toPath,
      role: 'primary',
      isBinary: true,
      beforeXml: primary?.beforeXml ?? '',
      afterXml: primary?.beforeXml ?? '',
      edits: [],
      wellFormed: true,
    });
    notes.push('Binary asset rename: only the asset path changes, no XML is generated.');
  } else if (primary?.parsed) {
    const primaryChange = finishMutation(primary);
    primaryChange.newFilePath = toPath;
    primaryChange.role = 'primary';
    if (primaryChange.edits.length === 0) {
      primaryChange.afterXml = primaryChange.beforeXml;
    }
    changes.push(primaryChange);
  }

  for (const mutation of cache.values()) {
    if (mutation.filePath === fromPath) continue;
    if (mutation.edits.length === 0) continue;
    const change = finishMutation(mutation);
    change.role = mutation.edits.some((edit) => edit.tagName === 'keydef') ? 'keydef' : 'reference';
    changes.push(change);
  }

  const wellFormed = changes.every((change) => change.wellFormed);
  if (!wellFormed) {
    blockingErrors.push('At least one generated XML document would be malformed.');
  }

  if (!rootMapPath) {
    warnings.push('No root map supplied: key-based indirect references were counted globally.');
  }

  return {
    kind: 'rename-file',
    canApply: blockingErrors.length === 0 && wellFormed,
    blockingErrors,
    warnings,
    notes,
    preservedIndirectCount,
    changes,
  };
}

// ---------------------------------------------------------------------------
// Key rename
// ---------------------------------------------------------------------------

export function planKeyRenameRefactor(
  index: DitaSemanticIndex,
  request: KeyRenameRequest,
): RefactorPlan {
  const rootMapPath = request.rootMapPath ?? null;
  const blockingErrors: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  const changes: RefactorFileChange[] = [];
  const cache = new Map<string, FileMutation>();

  const oldToken = request.oldKey.trim();
  const newToken = request.newKey.trim();
  const keyscope = request.keyscope?.trim() || undefined;

  if (!DITA_KEY_NAME_PATTERN.test(newToken)) {
    blockingErrors.push(
      `Invalid key name "${newToken}": keys must match ${DITA_KEY_NAME_PATTERN.source}`,
    );
  }
  if (oldToken === newToken) {
    blockingErrors.push('Old and new key names are identical.');
  }

  const graph = index.getReferenceGraph();
  const allDefinitions = collectKeyDefinitions(index, rootMapPath);
  const definitions =
    keyscope === undefined
      ? allDefinitions
      : allDefinitions.filter((definition) => keyscopeMatches(definition.keyscope ?? '', keyscope));
  const existingDefinitions = definitions.filter((definition) => definition.keyName === newToken);
  if (existingDefinitions.length > 0 && newToken !== oldToken) {
    blockingErrors.push(`Key "${newToken}" is already defined in the workspace.`);
  }
  if (!definitions.some((definition) => definition.keyName === oldToken)) {
    blockingErrors.push(`Key "${oldToken}" is not defined in the workspace.`);
  }

  const requestedScope = keyscope;
  let unscopedUsageCount = 0;
  const renameReferenceToken = (keyToken: string): string | null => {
    if (requestedScope === undefined) return keyToken === oldToken ? newToken : null;
    if (keyToken === `${requestedScope}.${oldToken}`) return `${requestedScope}.${newToken}`;
    if (keyToken === oldToken) unscopedUsageCount++;
    return null;
  };

  let rewrittenKeysAttributes = 0;
  let rewrittenReferences = 0;
  let preservedIndirectCount = 0;

  for (const filePath of index.getFilePaths()) {
    const mutation = getMutation(index, filePath, cache);
    if (!mutation?.parsed) {
      if (mutation && mutation.error) warnings.push(`Skipped malformed XML file: ${filePath}`);
      continue;
    }
    const root = mutation.parsed.document.documentElement;
    if (!root) continue;

    walkElements(root, (el, elementPath) => {
      const keysAttr = findAttr(el, 'keys');
      if (keysAttr) {
        const inScope =
          requestedScope === undefined ||
          keyscopeMatches(ancestorKeyscopePath(el), requestedScope);
        if (inScope) {
          const tokens = keysAttr.value.split(/\s+/).filter(Boolean);
          const next = tokens.map((token) => (token === oldToken ? newToken : token)).join(' ');
          if (next !== tokens.join(' ') && pushEdit(mutation, el, elementPath, 'keys', next, `rename key ${oldToken} -> ${newToken}`)) {
            rewrittenKeysAttributes++;
          }
        }
      }

      for (const attrName of ['keyref', 'conkeyref']) {
        const attr = findAttr(el, attrName);
        if (!attr) continue;
        const { keyToken, elementId } = splitKeyRefValue(attr.value);
        const renamedToken = renameReferenceToken(keyToken);
        if (renamedToken === null) continue;
        const next = elementId ? `${renamedToken}/${elementId}` : renamedToken;
        if (pushEdit(mutation, el, elementPath, attrName, next, `rename key ${oldToken} -> ${newToken}`)) {
          rewrittenReferences++;
        }
      }

      // `@conrefend` is only a key reference when the same element carries a key-based
      // `@conkeyref`; otherwise it is a plain path (`concepts/w.dita#w/p2`) and must stay intact.
      const conkeyrefAttr = findAttr(el, 'conkeyref');
      const conrefend = findAttr(el, 'conrefend');
      if (conrefend && conkeyrefAttr?.value.trim()) {
        const { keyToken, elementId } = splitKeyRefValue(conrefend.value);
        const renamedToken = renameReferenceToken(keyToken);
        if (renamedToken !== null) {
          const next = elementId ? `${renamedToken}/${elementId}` : renamedToken;
          if (pushEdit(mutation, el, elementPath, 'conrefend', next, `rename key ${oldToken} -> ${newToken}`)) {
            rewrittenReferences++;
          }
        }
      }
    });
  }

  // References that reach the same targets through a *third* key are untouched.
  const renamedTargets = new Set(
    definitions
      .filter((definition) => definition.keyName === oldToken && definition.targetFilePath)
      .map((definition) => definition.targetFilePath!),
  );
  preservedIndirectCount = graph.getAllEdges().filter((edge) => {
    if (edge.kind !== 'keyref' && edge.kind !== 'conkeyref') return false;
    const token = edge.targetKeyName;
    if (!token || token === oldToken) return false;
    return definitions.some(
      (definition) =>
        definition.keyName === token &&
        definition.targetFilePath !== undefined &&
        renamedTargets.has(definition.targetFilePath),
    );
  }).length;

  for (const mutation of cache.values()) {
    if (mutation.edits.length === 0) continue;
    const change = finishMutation(mutation);
    change.role = mutation.edits.some((edit) => edit.attrName === 'keys') ? 'keydef' : 'reference';
    changes.push(change);
  }

  const wellFormed = changes.every((change) => change.wellFormed);
  if (!wellFormed) blockingErrors.push('At least one generated XML document would be malformed.');

  if (rewrittenKeysAttributes === 0) {
    warnings.push(`No keys="${oldToken}" attribute was found; only references were rewritten.`);
  }
  if (unscopedUsageCount > 0) {
    warnings.push(
      `${unscopedUsageCount} unscoped reference(s) to "${oldToken}" were left unchanged because the rename targets keyscope "${requestedScope}".`,
    );
  }
  if (!rootMapPath) {
    notes.push('No root map supplied: key definitions were discovered across the whole workspace.');
  }

  return {
    kind: 'rename-key',
    canApply: blockingErrors.length === 0 && wellFormed,
    blockingErrors,
    warnings,
    notes,
    preservedIndirectCount,
    changes,
  };
}

// ---------------------------------------------------------------------------
// Element / topic id rename
// ---------------------------------------------------------------------------

export function planElementIdRenameRefactor(
  index: DitaSemanticIndex,
  request: IdRenameRequest,
): RefactorPlan {
  const filePath = normalizePosixPath(request.filePath);
  const newId = request.newId.trim();
  const oldToken = request.oldId.trim();
  const targetKind = request.targetKind;
  const topicId = request.topicId;
  const rootMapPath = request.rootMapPath ?? null;
  const blockingErrors: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  const changes: RefactorFileChange[] = [];
  const cache = new Map<string, FileMutation>();

  if (!XML_NCNAME_PATTERN.test(newId)) {
    blockingErrors.push(
      `Invalid XML id "${newId}": ids must be valid NCNames (${XML_NCNAME_PATTERN.source}).`,
    );
  }
  if (oldToken === newId) blockingErrors.push('Old and new ids are identical.');
  if (!index.hasFile(filePath)) {
    blockingErrors.push(`Target file is not part of the workspace index: ${filePath}`);
  }

  const graph = index.getReferenceGraph();
  const topicRootId = index.getParsedDoc(filePath)?.document.documentElement?.getAttribute('id') ?? null;
  const effectiveTopicId = topicId ?? topicRootId ?? undefined;

  // Locate the definition and check for collisions inside the same topic scope.
  const primaryMutation = getMutation(index, filePath, cache);
  if (primaryMutation && !primaryMutation.parsed) {
    blockingErrors.push(`Target file has malformed XML: ${filePath}`);
  }
  const primaryRoot = primaryMutation?.parsed?.document.documentElement ?? null;
  const scopedTopicId =
    effectiveTopicId && effectiveTopicId !== topicRootId ? effectiveTopicId : undefined;
  const definition =
    primaryRoot && targetKind === 'element'
      ? locateElementWithId(primaryRoot, oldToken, scopedTopicId)
      : primaryRoot && primaryRoot.getAttribute('id') === oldToken
        ? { element: primaryRoot, elementPath: [] as number[] }
        : null;

  if (primaryRoot && !definition) {
    blockingErrors.push(
      `No ${targetKind} with id "${oldToken}" exists in ${filePath}.`,
    );
  }

  if (primaryRoot && newId && newId !== oldToken) {
    const colliding = findFirstElementWithId(primaryRoot, newId);
    if (colliding && colliding !== definition?.element) {
      blockingErrors.push(`Id "${newId}" is already used in ${filePath}.`);
    }
  }

  // Rewrite the definition in place.
  if (definition && primaryMutation) {
    pushEdit(
      primaryMutation,
      definition.element,
      definition.elementPath,
      'id',
      newId,
      `rename ${targetKind} id ${oldToken} -> ${newId}`,
    );
  }

  // Rewrite every reference across the workspace.
  const keyDefs = collectKeyDefinitions(index, rootMapPath)
    .filter((definition) => definition.targetFilePath === filePath)
    .map((definition) => definition.keyName);
  const fragmentContext: FragmentRewriteContext = {
    targetKind,
    oldId: oldToken,
    newId,
    topicRootId,
    effectiveTopicId,
  };

  for (const sourcePath of index.getFilePaths()) {
    const mutation = sourcePath === filePath ? primaryMutation : getMutation(index, sourcePath, cache);
    if (!mutation?.parsed) continue;
    const root = mutation.parsed.document.documentElement;
    if (!root) continue;

    walkElements(root, (el, elementPath) => {
      for (const attrName of ['href', 'conref', 'conrefend']) {
        const attr = findAttr(el, attrName);
        if (!attr) continue;
        const trimmed = attr.value.trim();
        if (!trimmed || isExternalValue(trimmed, scopeOf(el))) continue;

        if (trimmed.startsWith('#')) {
          if (sourcePath !== filePath) continue;
          const next = rewriteFragmentReference(trimmed, fragmentContext);
          if (next !== null) {
            pushEdit(mutation, el, elementPath, attrName, next, `rename id ${oldToken} -> ${newId}`);
          }
          continue;
        }

        const resolved = resolveDitaHref(sourcePath, trimmed);
        if (resolved.isExternal || resolved.escapesRoot) continue;
        if (normalizePosixPath(resolved.targetPath) !== filePath) continue;
        const next = rewriteFragmentReference(trimmed, fragmentContext);
        if (next !== null) {
          pushEdit(mutation, el, elementPath, attrName, next, `rename id ${oldToken} -> ${newId}`);
        }
      }

      if (targetKind !== 'element') return;

      let conkeyrefKey: string | undefined;
      for (const attrName of ['keyref', 'conkeyref']) {
        const attr = findAttr(el, attrName);
        if (!attr) continue;
        const { keyToken } = splitKeyRefValue(attr.value);
        if (attrName === 'conkeyref') conkeyrefKey = keyToken;
        if (!keyDefs.includes(keyToken)) continue;
        const next = replaceKeyValueElementId(attr.value, oldToken, newId);
        if (next !== null) {
          pushEdit(
            mutation,
            el,
            elementPath,
            attrName,
            next,
            `rename id ${oldToken} -> ${newId} through key ${keyToken}`,
          );
        }
      }

      // A key-based `conrefend` is only a key reference when the element also has `@conkeyref`;
      // otherwise it is an ordinary path and must never be split on `/`.
      if (conkeyrefKey && keyDefs.includes(conkeyrefKey)) {
        const conrefend = findAttr(el, 'conrefend');
        if (conrefend) {
          const next = replaceKeyValueElementId(conrefend.value, oldToken, newId);
          if (next !== null) {
            pushEdit(
              mutation,
              el,
              elementPath,
              'conrefend',
              next,
              `rename id ${oldToken} -> ${newId} through key ${conkeyrefKey}`,
            );
          }
        }
      }
    });
  }

  // Topic-id renames also affect `#topicId` fragments and `<keydef href="...#topicId">` values.
  if (targetKind === 'topic' && primaryRoot && !blockingErrors.length) {
    notes.push('Topic-id rename also rewrites `#topicId/elemId` fragments and keydef href fragments.');
  }

  const indirectCount = graph
    .getAllEdges()
    .filter(
      (edge) =>
        (edge.kind === 'keyref' || edge.kind === 'conkeyref') &&
        edge.targetElementId === oldToken,
    ).length;
  if (indirectCount > 0 && keyDefs.length === 0) {
    warnings.push(
      `${indirectCount} indirect key-based reference(s) may need a key definition pointing at ${filePath}.`,
    );
  }

  for (const mutation of cache.values()) {
    if (mutation.edits.length === 0) continue;
    const change = finishMutation(mutation);
    change.role = mutation.filePath === filePath
      ? 'primary'
      : mutation.edits.some((edit) => edit.tagName === 'keydef')
        ? 'keydef'
        : 'reference';
    changes.push(change);
  }

  const wellFormed = changes.every((change) => change.wellFormed);
  if (!wellFormed) blockingErrors.push('At least one generated XML document would be malformed.');

  if (!rootMapPath) {
    notes.push('No root map supplied: keydef-based indirect rewrites were resolved workspace-wide.');
  }

  return {
    kind: 'rename-id',
    canApply: blockingErrors.length === 0 && wellFormed,
    blockingErrors,
    warnings,
    notes,
    preservedIndirectCount: 0,
    changes,
  };
}
