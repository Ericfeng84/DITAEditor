/**
 * Incremental DITA 1.3 out-edge reference graph (Phase 23 · Stage 1).
 *
 * Every well-formed document contributes its local reference edges (`href` / `conref` /
 * `conkeyref` / `conrefend` / `keyref`) once; the graph then answers reverse "Where-Used"
 * queries in O(1) through lazily built reverse indexes and produces a workspace health report
 * that distinguishes orphan topics, unmounted (warehouse) topics and unused image assets.
 *
 * Isomorphic: zero `node:*` imports, node kinds are checked with `node.nodeType` constants.
 */

import type * as slimdom from 'slimdom';
import { classifyDitaFileKind, normalizePosixPath, resolveDitaHref } from '../map/path-utils.js';
import type { DitaFileKind } from '../map/path-utils.js';
import { DITA_TOPIC_ROOT_TAGS } from '../model/dita-elements.js';
import { getNodeSourceRange } from '../xml/parser.js';
import type { ParsedXmlDocument } from '../xml/types.js';
import type { KeyDefinition, KeyspaceResult } from './types.js';

const ELEMENT_NODE = 1;

export type ReferenceKind =
  | 'map-topicref'
  | 'map-mapref'
  | 'map-keydef'
  | 'ditavalref'
  | 'xref'
  | 'link'
  | 'conref'
  | 'conkeyref'
  | 'keyref'
  | 'image';

export interface ReferenceEdge {
  id: string;
  kind: ReferenceKind;
  sourceFilePath: string;
  sourceTagName: string;
  attrName: 'href' | 'conref' | 'conkeyref' | 'keyref' | 'conrefend';
  rawValue: string;
  line: number;
  column: number;
  elementPath: number[];
  contextSnippet: string;
  targetFilePath?: string;
  targetTopicId?: string;
  targetElementId?: string;
  targetKeyName?: string;
  /** Present on indirect key-based lookups resolved against an active Root Map keyspace. */
  viaKey?: string;
}

export type WhereUsedTarget =
  | { kind: 'file'; filePath: string }
  | { kind: 'element'; filePath: string; topicId: string; elementId?: string }
  | { kind: 'key'; key: string; keyscope?: string }
  | { kind: 'asset'; filePath: string };

export interface WhereUsedResult {
  target: WhereUsedTarget;
  rootMapPath: string | null;
  totalCount: number;
  directCount: number;
  indirectCount: number;
  references: ReferenceEdge[];
  /** Populated for `kind: 'key'`: all matching definitions in the active keyspace (winning + shadowed). */
  definitions?: KeyDefinition[];
}

export interface WorkspaceHealthTargetSummary {
  kind: 'file' | 'element' | 'key' | 'asset';
  label: string;
  filePath?: string;
  topicId?: string;
  elementId?: string;
  key?: string;
  referenceCount: number;
}

export interface WorkspaceHealthReport {
  rootMapPath: string | null;
  stats: {
    totalTopics: number;
    totalMaps: number;
    totalDitavals: number;
    totalAssets: number;
    totalReferences: number;
    orphanTopicCount: number;
    unmountedTopicCount: number;
    unusedImageCount: number;
  };
  /** Topics neither reachable from Root Map (or any map) nor referenced by any xref/link/conref/keydef. */
  orphanTopics: Array<{ filePath: string; title?: string; rootTag: string }>;
  /** Topics not reachable from the active Root Map closure (may still be warehouse/conref targets). */
  unmountedTopics: Array<{
    filePath: string;
    title?: string;
    rootTag: string;
    incomingRefCount: number;
  }>;
  /** Image assets with zero incoming references from any topic or map. */
  unusedImages: Array<{ filePath: string }>;
  /** Top-N most referenced targets (files, elements, keys) for quick impact visibility. */
  mostReusedTargets: WorkspaceHealthTargetSummary[];
}

export interface WhereUsedQueryOptions {
  /** Defaults to `true`: key definitions that resolve to the target are included as `viaKey` edges. */
  includeIndirect?: boolean;
}

export interface ReferenceFileMeta {
  filePath: string;
  kind: DitaFileKind;
  rootTag: string;
  title?: string;
}

interface WalkFrame {
  element: slimdom.Element;
  path: number[];
  topicId?: string;
}

function childElements(element: slimdom.Element): slimdom.Element[] {
  const out: slimdom.Element[] = [];
  for (const child of element.childNodes) {
    if (child.nodeType === ELEMENT_NODE) out.push(child as slimdom.Element);
  }
  return out;
}

function normalizedText(value: string | null | undefined, maxLength = 160): string {
  const collapsed = (value ?? '').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLength - 1))}…`;
}

function contextSnippetOf(element: slimdom.Element): string {
  const text = normalizedText(element.textContent);
  if (text) return text;
  const attrs: string[] = [];
  for (const attr of element.attributes) {
    if (attr.name === 'id' || attr.name === 'href' || attr.name === 'keys' || attr.name === 'keyref') {
      attrs.push(`${attr.name}="${attr.value}"`);
    }
    if (attrs.length >= 2) break;
  }
  const suffix = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
  return `<${element.tagName}${suffix}>`;
}

export function findElementByElementPath(
  root: slimdom.Element,
  elementPath: readonly number[],
): slimdom.Element | null {
  let current: slimdom.Element = root;
  for (const index of elementPath) {
    const children = childElements(current);
    const next = children[index];
    if (!next) return null;
    current = next;
  }
  return current;
}

interface ParsedFragment {
  topicId?: string;
  elementId?: string;
  sameTopicShorthand?: boolean;
}

/** Parse a DITA 1.3 fragment (`topicId`, `topicId/elemId`, `./elemId`). */
export function parseDitaFragment(fragment: string | undefined): ParsedFragment {
  const raw = (fragment ?? '').trim();
  if (!raw) return {};
  if (raw.startsWith('./')) {
    const rest = raw.slice(2).trim();
    return rest ? { sameTopicShorthand: true, elementId: rest } : {};
  }
  const parts = raw.split('/').filter(Boolean);
  if (parts.length === 0) return {};
  if (parts.length === 1) return { topicId: parts[0] };
  return { topicId: parts[0], elementId: parts.slice(1).join('/') };
}

/** Split an `href`-like value into its local path and fragment (fragment excludes `#`). */
export function splitHrefFragment(rawValue: string): { pathPart: string; fragment?: string } {
  const hashIdx = rawValue.indexOf('#');
  if (hashIdx < 0) return { pathPart: rawValue };
  return {
    pathPart: rawValue.slice(0, hashIdx),
    fragment: rawValue.slice(hashIdx + 1) || undefined,
  };
}

/** Split a key reference value (`scope.key/elemId`) into its key token and element suffix. */
export function splitKeyRefValue(rawValue: string): { keyToken: string; elementId?: string } {
  const trimmed = rawValue.trim();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx < 0) return { keyToken: trimmed };
  return {
    keyToken: trimmed.slice(0, slashIdx).trim(),
    elementId: trimmed.slice(slashIdx + 1).trim() || undefined,
  };
}

function isExternalScope(scope: string | null | undefined): boolean {
  return scope === 'external' || scope === 'peer';
}

function titleOf(root: slimdom.Element): string | undefined {
  let booktitle: slimdom.Element | null = null;
  for (const child of root.childNodes) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    const el = child as slimdom.Element;
    if (el.tagName === 'title' || el.tagName === 'navtitle') {
      const text = normalizedText(el.textContent, 300);
      if (text) return text;
    }
    // `<glossentry>` has no `<title>`: OASIS DITA 1.3 uses `<glossterm>` as its heading element.
    if (el.tagName === 'glossterm') {
      const text = normalizedText(el.textContent, 300);
      if (text) return text;
    }
    if (el.tagName === 'booktitle') booktitle = el;
  }
  // `<bookmap>` keeps its title under `<booktitle>/<mainbooktitle>` (Stage 3 readiness).
  if (booktitle) {
    for (const child of booktitle.childNodes) {
      if (child.nodeType !== ELEMENT_NODE) continue;
      const el = child as slimdom.Element;
      if (el.tagName === 'mainbooktitle') {
        const text = normalizedText(el.textContent, 300);
        if (text) return text;
      }
    }
    const fallback = normalizedText(booktitle.textContent, 300);
    if (fallback) return fallback;
  }
  return undefined;
}

interface EdgeBuilderParams {
  filePath: string;
  element: slimdom.Element;
  elementPath: number[];
  kind: ReferenceKind;
  attrName: ReferenceEdge['attrName'];
  rawValue: string;
  topicId?: string;
  /** When true the value is a key reference (`key/elemId`) rather than a URI reference. */
  keyBased?: boolean;
}

function buildEdge(params: EdgeBuilderParams): ReferenceEdge | null {
  const { filePath, element, elementPath, kind, attrName, rawValue } = params;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  const range = getNodeSourceRange(element);
  const line = range.open?.line ?? 1;
  const column = range.open?.column ?? 1;

  const edge: ReferenceEdge = {
    id: `${filePath}#${elementPath.join('.')}:${attrName}:${kind}`,
    kind,
    sourceFilePath: filePath,
    sourceTagName: element.tagName,
    attrName,
    rawValue: trimmed,
    line,
    column,
    elementPath: [...elementPath],
    contextSnippet: contextSnippetOf(element),
  };

  if (attrName === 'keyref' || attrName === 'conkeyref' || params.keyBased) {
    const { keyToken, elementId } = splitKeyRefValue(trimmed);
    if (!keyToken) return null;
    edge.targetKeyName = keyToken;
    if (elementId) edge.targetElementId = elementId;
    return edge;
  }

  const resolved = resolveDitaHref(filePath, trimmed);
  if (resolved.isExternal) return null;
  if (resolved.escapesRoot) return null;
  if (isExternalScope(element.getAttribute('scope'))) return null;

  const targetFilePath = normalizePosixPath(resolved.targetPath || filePath);
  if (!targetFilePath) return null;
  edge.targetFilePath = targetFilePath;

  const parsed = parseDitaFragment(resolved.fragment);
  if (parsed.sameTopicShorthand) {
    edge.targetTopicId = params.topicId;
    edge.targetElementId = parsed.elementId;
  } else if (parsed.elementId) {
    edge.targetTopicId = parsed.topicId;
    edge.targetElementId = parsed.elementId;
  } else if (parsed.topicId) {
    if (targetFilePath === filePath && params.topicId && parsed.topicId !== params.topicId) {
      // `#elemId` inside a topic addresses an element of the current topic.
      edge.targetTopicId = params.topicId;
      edge.targetElementId = parsed.topicId;
    } else {
      edge.targetTopicId = parsed.topicId;
    }
  }

  return edge;
}

function mapHrefKind(element: slimdom.Element, href: string, format: string | undefined): ReferenceKind {
  if (element.tagName === 'ditavalref') return 'ditavalref';
  if (
    element.tagName === 'mapref' ||
    format === 'ditamap' ||
    format === 'bookmap' ||
    /\.(?:ditamap|bookmap)(#|$)/i.test(href)
  ) {
    return 'map-mapref';
  }
  if (element.tagName === 'keydef') return 'map-keydef';
  return 'map-topicref';
}

/**
 * Extract every local reference edge from one already parsed document.
 *
 * External / peer targets and paths escaping the workspace root are skipped; `#./elemId`
 * same-topic shorthand and `#topicId` / `#topicId/elemId` same-file fragments are resolved
 * to concrete `targetFilePath` / `targetTopicId` / `targetElementId` values.
 */
export function extractFileReferences(
  filePath: string,
  parsedDoc: ParsedXmlDocument,
): ReferenceEdge[] {
  const normalizedPath = normalizePosixPath(filePath);
  const root = parsedDoc.document.documentElement;
  if (!root || !normalizedPath) return [];

  const fileKind = classifyDitaFileKind(normalizedPath);
  const isMap = fileKind === 'ditamap';
  const edges: ReferenceEdge[] = [];
  const seen = new Set<string>();

  const push = (edge: ReferenceEdge | null) => {
    if (!edge) return;
    if (seen.has(edge.id)) return;
    seen.add(edge.id);
    edges.push(edge);
  };

  const rootTopicId = DITA_TOPIC_ROOT_TAGS.has(root.tagName)
    ? root.getAttribute('id')?.trim() || undefined
    : undefined;

  const stack: WalkFrame[] = [{ element: root, path: [], topicId: rootTopicId }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const { element, path, topicId } = frame;
    const tagName = element.tagName;
    const base = {
      filePath: normalizedPath,
      element,
      elementPath: path,
      topicId,
    };

    if (isMap) {
      const href = element.getAttribute('href');
      const format = element.getAttribute('format')?.trim() || undefined;
      if (href && href.trim() && !isExternalScope(element.getAttribute('scope'))) {
        push(
          buildEdge({
            ...base,
            kind: mapHrefKind(element, href, format),
            attrName: 'href',
            rawValue: href,
          }),
        );
      }

    } else if (tagName === 'xref' || tagName === 'link' || tagName === 'image') {
      const href = element.getAttribute('href');
      if (href && href.trim() && !isExternalScope(element.getAttribute('scope'))) {
        push(
          buildEdge({
            ...base,
            kind: tagName as 'xref' | 'link' | 'image',
            attrName: 'href',
            rawValue: href,
          }),
        );
      }
    }

    const conref = element.getAttribute('conref');
    if (conref && conref.trim() && !isExternalScope(element.getAttribute('scope'))) {
      push(buildEdge({ ...base, kind: 'conref', attrName: 'conref', rawValue: conref }));
    }

    const conkeyref = element.getAttribute('conkeyref');
    if (conkeyref && conkeyref.trim()) {
      push(buildEdge({ ...base, kind: 'conkeyref', attrName: 'conkeyref', rawValue: conkeyref }));
    }

    const conrefend = element.getAttribute('conrefend');
    if (conrefend && conrefend.trim() && !isExternalScope(element.getAttribute('scope'))) {
      push(
        buildEdge({
          ...base,
          kind: 'conref',
          attrName: 'conrefend',
          rawValue: conrefend,
          // A conrefend paired with conkeyref is key-scoped (`key/elemId`), never a file path.
          keyBased: Boolean(conkeyref && conkeyref.trim()),
        }),
      );
    }

    const keyref = element.getAttribute('keyref');
    if (keyref && keyref.trim()) {
      push(buildEdge({ ...base, kind: 'keyref', attrName: 'keyref', rawValue: keyref }));
    }

    const children = childElements(element);
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]!;
      const childTopicId = DITA_TOPIC_ROOT_TAGS.has(child.tagName)
        ? child.getAttribute('id')?.trim() || topicId
        : topicId;
      stack.push({ element: child, path: [...path, i], topicId: childTopicId });
    }
  }

  return edges;
}

function normalizeTargetPath(filePath: string): string {
  return normalizePosixPath(filePath);
}

function edgeSortKey(edge: ReferenceEdge): string {
  return `${edge.sourceFilePath}\u0000${String(edge.line).padStart(8, '0')}\u0000${String(
    edge.column,
  ).padStart(8, '0')}\u0000${edge.id}`;
}

/**
 * Incremental reverse-reference graph shared by `DitaSemanticIndex` and the Phase 23
 * search / Where-Used / refactor services.
 */
export class ReferenceGraph {
  private readonly edgesBySource = new Map<string, ReferenceEdge[]>();
  private readonly metaByFile = new Map<string, ReferenceFileMeta>();

  private targetFileIndex: Map<string, ReferenceEdge[]> | null = null;
  private targetKeyIndex: Map<string, ReferenceEdge[]> | null = null;

  /** Replace all out-edges and cached metadata of one file from an already parsed document. */
  updateFromParsedDoc(filePath: string, parsed: ParsedXmlDocument): void {
    const normalized = normalizeTargetPath(filePath);
    if (!normalized) return;

    const root = parsed.document.documentElement;
    if (!root) {
      this.removeFile(normalized);
      return;
    }

    this.edgesBySource.set(normalized, extractFileReferences(normalized, parsed));
    this.metaByFile.set(normalized, {
      filePath: normalized,
      kind: classifyDitaFileKind(normalized),
      rootTag: root.tagName,
      title: titleOf(root),
    });
    this.invalidateReverseIndexes();
  }

  /** Remove a file and every out-edge it owned. Incoming edges from other files are untouched. */
  removeFile(filePath: string): void {
    const normalized = normalizeTargetPath(filePath);
    if (!normalized) return;
    const existed = this.edgesBySource.delete(normalized);
    const hadMeta = this.metaByFile.delete(normalized);
    if (existed || hadMeta) this.invalidateReverseIndexes();
  }

  /** Move one file's own out-edges to a new path (incoming edges are owned by other files). */
  renameFile(fromPath: string, toPath: string): void {
    const from = normalizeTargetPath(fromPath);
    const to = normalizeTargetPath(toPath);
    if (!from || !to || from === to) return;
    this.removeFile(to);
    const edges = this.edgesBySource.get(from);
    const meta = this.metaByFile.get(from);
    this.edgesBySource.delete(from);
    this.metaByFile.delete(from);
    if (edges) {
      this.edgesBySource.set(
        to,
        edges.map((edge) => ({
          ...edge,
          id: edge.id.replace(`${from}#`, `${to}#`),
          sourceFilePath: to,
        })),
      );
    }
    if (meta) {
      this.metaByFile.set(to, { ...meta, filePath: to });
    }
    this.invalidateReverseIndexes();
  }

  clear(): void {
    this.edgesBySource.clear();
    this.metaByFile.clear();
    this.invalidateReverseIndexes();
  }

  /** Shallow copy for `DitaSemanticIndex.cloneWithOverlay()` (zero re-parsing of untouched files). */
  clone(): ReferenceGraph {
    const clone = new ReferenceGraph();
    for (const [filePath, edges] of this.edgesBySource) {
      clone.edgesBySource.set(filePath, edges.slice());
    }
    for (const [filePath, meta] of this.metaByFile) {
      clone.metaByFile.set(filePath, meta);
    }
    return clone;
  }

  getFilePaths(): string[] {
    return Array.from(this.metaByFile.keys()).sort();
  }

  hasFile(filePath: string): boolean {
    return this.metaByFile.has(normalizeTargetPath(filePath));
  }

  getFileMeta(filePath: string): ReferenceFileMeta | null {
    return this.metaByFile.get(normalizeTargetPath(filePath)) ?? null;
  }

  getFileEdges(filePath: string): ReferenceEdge[] {
    return this.edgesBySource.get(normalizeTargetPath(filePath)) ?? [];
  }

  getAllEdges(): ReferenceEdge[] {
    const out: ReferenceEdge[] = [];
    for (const edges of this.edgesBySource.values()) {
      out.push(...edges);
    }
    return out;
  }

  private invalidateReverseIndexes(): void {
    this.targetFileIndex = null;
    this.targetKeyIndex = null;
  }

  private ensureReverseIndexes(): void {
    if (this.targetFileIndex && this.targetKeyIndex) return;
    const fileIndex = new Map<string, ReferenceEdge[]>();
    const keyIndex = new Map<string, ReferenceEdge[]>();
    for (const edges of this.edgesBySource.values()) {
      for (const edge of edges) {
        if (edge.targetFilePath) {
          const bucket = fileIndex.get(edge.targetFilePath);
          if (bucket) bucket.push(edge);
          else fileIndex.set(edge.targetFilePath, [edge]);
        }
        if (edge.targetKeyName) {
          const bucket = keyIndex.get(edge.targetKeyName);
          if (bucket) bucket.push(edge);
          else keyIndex.set(edge.targetKeyName, [edge]);
        }
      }
    }
    this.targetFileIndex = fileIndex;
    this.targetKeyIndex = keyIndex;
  }

  /** Direct edges whose resolved target file equals `filePath`. */
  getIncomingFileEdges(filePath: string): ReferenceEdge[] {
    this.ensureReverseIndexes();
    return (this.targetFileIndex!.get(normalizeTargetPath(filePath)) ?? []).slice();
  }

  /** Direct edges whose key reference token equals `keyToken`. */
  getIncomingKeyEdges(keyToken: string): ReferenceEdge[] {
    this.ensureReverseIndexes();
    return (this.targetKeyIndex!.get(keyToken) ?? []).slice();
  }

  /**
   * Reverse lookup for files, elements, keys and image assets.
   *
   * `keyspace` is the caller's active Root Map keyspace; when present (and
   * `includeIndirect !== false`) file / element queries additionally return references made
   * through keys whose definition resolves to the target, marked with `viaKey`.
   */
  queryWhereUsed(
    target: WhereUsedTarget,
    keyspace: KeyspaceResult | null,
    options: WhereUsedQueryOptions = {},
  ): WhereUsedResult {
    const includeIndirect = options.includeIndirect !== false;
    const keys = keyspace ?? null;
    const rootMapPath = keys?.rootMapPath ?? null;
    const collected = new Map<string, ReferenceEdge>();
    const definitions: KeyDefinition[] | undefined =
      target.kind === 'key' ? this.collectKeyDefinitions(target, keys) : undefined;

    const add = (edge: ReferenceEdge) => {
      if (!collected.has(edge.id)) collected.set(edge.id, edge);
    };

    switch (target.kind) {
      case 'file':
      case 'asset': {
        const filePath = normalizeTargetPath(target.filePath);
        for (const edge of this.getIncomingFileEdges(filePath)) add(edge);
        if (includeIndirect && keys) {
          for (const def of keys.allDefinitions) {
            if (!def.resolvedHref) continue;
            if (normalizeTargetPath(def.resolvedHref) !== filePath) continue;
            for (const edge of this.edgesForDefinition(def)) {
              add({ ...edge, viaKey: def.qualifiedKey });
            }
          }
        }
        break;
      }
      case 'element': {
        const filePath = normalizeTargetPath(target.filePath);
        for (const edge of this.getIncomingFileEdges(filePath)) {
          if (!this.edgeTargetsElement(edge, filePath, target.topicId, target.elementId)) continue;
          add(edge);
        }
        if (includeIndirect && keys) {
          for (const def of keys.allDefinitions) {
            if (!def.resolvedHref) continue;
            if (normalizeTargetPath(def.resolvedHref) !== filePath) continue;
            const defTopic = parseDitaFragment(def.fragment).topicId;
            if (target.topicId && defTopic && defTopic !== target.topicId) continue;
            for (const edge of this.edgesForDefinition(def)) {
              if (!target.elementId) {
                add({ ...edge, viaKey: def.qualifiedKey });
                continue;
              }
              const { elementId } = splitKeyRefValue(edge.rawValue);
              if (elementId === target.elementId) {
                add({ ...edge, viaKey: def.qualifiedKey });
              }
            }
          }
        }
        break;
      }
      case 'key': {
        for (const edge of this.getIncomingKeyEdges(target.key)) add(edge);
        if (keys) {
          for (const def of keys.allDefinitions) {
            if (def.key !== target.key && def.qualifiedKey !== target.key) continue;
            if (target.keyscope !== undefined && (def.keyscope ?? '') !== target.keyscope) continue;
            for (const edge of this.edgesForDefinition(def)) add(edge);
          }
        }
        break;
      }
      default:
        break;
    }

    const references = Array.from(collected.values()).sort((a, b) =>
      edgeSortKey(a).localeCompare(edgeSortKey(b)),
    );
    const indirectCount = references.filter((edge) => edge.viaKey !== undefined).length;
    const result: WhereUsedResult = {
      target,
      rootMapPath,
      totalCount: references.length,
      directCount: references.length - indirectCount,
      indirectCount,
      references,
    };
    if (definitions) result.definitions = definitions;
    return result;
  }

  private edgeTargetsElement(
    edge: ReferenceEdge,
    filePath: string,
    topicId: string,
    elementId: string | undefined,
  ): boolean {
    if (!edge.targetFilePath || normalizeTargetPath(edge.targetFilePath) !== filePath) return false;
    if (!elementId) {
      // Topic-level target: `#topicId`, `#topicId/elemId`, or a reference to the file itself.
      if (edge.targetTopicId && edge.targetTopicId !== topicId) return false;
      if (edge.targetElementId && edge.targetTopicId === topicId) return true;
      return true;
    }
    if (edge.targetElementId !== elementId) return false;
    if (edge.targetTopicId && edge.targetTopicId !== topicId) return false;
    return true;
  }

  private edgesForDefinition(def: KeyDefinition): ReferenceEdge[] {
    const out = new Map<string, ReferenceEdge>();
    const tokens = new Set<string>([def.qualifiedKey, def.key]);
    if (def.keyscope) tokens.add(`${def.keyscope}.${def.key}`);
    for (const token of tokens) {
      for (const edge of this.getIncomingKeyEdges(token)) {
        out.set(edge.id, edge);
      }
    }
    return Array.from(out.values());
  }

  private collectKeyDefinitions(
    target: Extract<WhereUsedTarget, { kind: 'key' }>,
    keyspace: KeyspaceResult | null,
  ): KeyDefinition[] {
    if (!keyspace) return [];
    return keyspace.allDefinitions
      .filter((def) => {
        const matchesName = def.key === target.key || def.qualifiedKey === target.key;
        if (!matchesName) return false;
        if (target.keyscope !== undefined) return (def.keyscope ?? '') === target.keyscope;
        return true;
      })
      .sort((a, b) => {
        const byKey = a.qualifiedKey.localeCompare(b.qualifiedKey);
        if (byKey !== 0) return byKey;
        return `${a.sourceMapPath}:${a.line}:${a.column}`.localeCompare(
          `${b.sourceMapPath}:${b.line}:${b.column}`,
        );
      });
  }

  private collectReachable(maxDepthRoots: string[]): Set<string> {
    const reachable = new Set<string>();
    const visitedMaps = new Set<string>();
    const queue: string[] = [];
    for (const root of maxDepthRoots) {
      const normalized = normalizeTargetPath(root);
      if (!normalized) continue;
      if (this.metaByFile.get(normalized)?.kind !== 'ditamap') continue;
      queue.push(normalized);
    }

    while (queue.length > 0) {
      const mapPath = queue.shift()!;
      if (visitedMaps.has(mapPath)) continue;
      visitedMaps.add(mapPath);
      for (const edge of this.edgesBySource.get(mapPath) ?? []) {
        const target = edge.targetFilePath;
        if (!target) continue;
        const normalized = normalizeTargetPath(target);
        if (!normalized) continue;
        if (edge.kind === 'map-mapref') {
          if (!visitedMaps.has(normalized)) queue.push(normalized);
          continue;
        }
        if (edge.kind === 'ditavalref') continue;
        reachable.add(normalized);
      }
    }
    return reachable;
  }

  /**
   * Compute the workspace health report (orphans, unmounted warehouse topics, unused images,
   * most reused targets) for the active Root Map or, when none is given, across every map.
   */
  computeWorkspaceHealth(
    rootMapPath: string | null,
    assetPaths: ReadonlySet<string> = new Set<string>(),
  ): WorkspaceHealthReport {
    const normalizedRoot = rootMapPath ? normalizeTargetPath(rootMapPath) : null;
    const activeRoot =
      normalizedRoot && this.metaByFile.get(normalizedRoot)?.kind === 'ditamap'
        ? normalizedRoot
        : null;

    const allMapPaths = this.getFilePaths().filter(
      (filePath) => this.metaByFile.get(filePath)?.kind === 'ditamap',
    );
    const reachableFromAnyMap = this.collectReachable(allMapPaths);
    const reachableFromActive = activeRoot
      ? this.collectReachable([activeRoot])
      : reachableFromAnyMap;

    const incoming = new Map<string, number>();
    const elementCounts = new Map<string, { edge: ReferenceEdge; count: number }>();
    const keyCounts = new Map<string, number>();
    let totalReferences = 0;

    for (const edges of this.edgesBySource.values()) {
      for (const edge of edges) {
        totalReferences++;
        if (edge.targetFilePath) {
          const target = normalizeTargetPath(edge.targetFilePath);
          incoming.set(target, (incoming.get(target) ?? 0) + 1);
          if (edge.targetElementId) {
            const label = `${target}#${edge.targetTopicId ?? ''}/${edge.targetElementId}`;
            const existing = elementCounts.get(label);
            if (existing) existing.count++;
            else elementCounts.set(label, { edge, count: 1 });
          }
        }
        if (edge.targetKeyName) {
          keyCounts.set(edge.targetKeyName, (keyCounts.get(edge.targetKeyName) ?? 0) + 1);
        }
      }
    }

    const topicPaths: string[] = [];
    const mapPaths: string[] = [];
    const ditavalPaths: string[] = [];
    for (const filePath of this.getFilePaths()) {
      const kind = this.metaByFile.get(filePath)?.kind;
      if (kind === 'topic') topicPaths.push(filePath);
      else if (kind === 'ditamap') mapPaths.push(filePath);
      else if (kind === 'ditaval') ditavalPaths.push(filePath);
    }

    const orphanTopics: WorkspaceHealthReport['orphanTopics'] = [];
    const unmountedTopics: WorkspaceHealthReport['unmountedTopics'] = [];
    for (const filePath of topicPaths) {
      const meta = this.metaByFile.get(filePath)!;
      const incomingRefCount = incoming.get(filePath) ?? 0;
      if (!reachableFromActive.has(filePath) && incomingRefCount > 0) {
        unmountedTopics.push({
          filePath,
          title: meta.title,
          rootTag: meta.rootTag,
          incomingRefCount,
        });
      }
      if (!reachableFromAnyMap.has(filePath) && incomingRefCount === 0) {
        orphanTopics.push({ filePath, title: meta.title, rootTag: meta.rootTag });
      }
    }

    const normalizedAssets = new Set<string>();
    for (const assetPath of assetPaths) {
      const normalized = normalizeTargetPath(assetPath);
      if (normalized) normalizedAssets.add(normalized);
    }
    const unusedImages: WorkspaceHealthReport['unusedImages'] = [];
    for (const assetPath of Array.from(normalizedAssets).sort()) {
      if ((incoming.get(assetPath) ?? 0) === 0) {
        unusedImages.push({ filePath: assetPath });
      }
    }

    const summaries: WorkspaceHealthTargetSummary[] = [];
    for (const [filePath, count] of incoming) {
      if (normalizedAssets.has(filePath)) {
        summaries.push({ kind: 'asset', label: filePath, filePath, referenceCount: count });
      } else {
        summaries.push({ kind: 'file', label: filePath, filePath, referenceCount: count });
      }
    }
    for (const [label, entry] of elementCounts) {
      summaries.push({
        kind: 'element',
        label,
        filePath: normalizeTargetPath(entry.edge.targetFilePath ?? ''),
        topicId: entry.edge.targetTopicId,
        elementId: entry.edge.targetElementId,
        referenceCount: entry.count,
      });
    }
    for (const [key, count] of keyCounts) {
      summaries.push({ kind: 'key', label: key, key, referenceCount: count });
    }

    const mostReusedTargets = summaries
      .sort((a, b) => {
        if (b.referenceCount !== a.referenceCount) return b.referenceCount - a.referenceCount;
        if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
        return a.label.localeCompare(b.label);
      })
      .slice(0, 10)
      .map((summary) => ({
        kind: summary.kind,
        label: summary.label,
        filePath: summary.filePath,
        topicId: summary.topicId,
        elementId: summary.elementId,
        key: summary.key,
        referenceCount: summary.referenceCount,
      }));

    orphanTopics.sort((a, b) => a.filePath.localeCompare(b.filePath));
    unmountedTopics.sort((a, b) => a.filePath.localeCompare(b.filePath));

    return {
      rootMapPath: activeRoot,
      stats: {
        totalTopics: topicPaths.length,
        totalMaps: mapPaths.length,
        totalDitavals: ditavalPaths.length,
        totalAssets: normalizedAssets.size,
        totalReferences,
        orphanTopicCount: orphanTopics.length,
        unmountedTopicCount: unmountedTopics.length,
        unusedImageCount: unusedImages.length,
      },
      orphanTopics,
      unmountedTopics,
      unusedImages,
      mostReusedTargets,
    };
  }
}

/**
 * Expand a Root Map into its workspace closure: the root map itself, every reachable sub-map,
 * mounted topics and referenced assets (including `<ditavalref>` targets).
 */
export function collectMapClosure(
  graph: ReferenceGraph,
  rootMapPath: string | null,
): Set<string> {
  const closure = new Set<string>();
  const roots = rootMapPath
    ? [normalizePosixPath(rootMapPath)]
    : graph
        .getFilePaths()
        .filter((filePath) => graph.getFileMeta(filePath)?.kind === 'ditamap');

  const visitedMaps = new Set<string>();
  const queue: string[] = [];
  for (const root of roots) {
    if (!root) continue;
    closure.add(root);
    queue.push(root);
  }

  while (queue.length > 0) {
    const mapPath = queue.shift()!;
    if (visitedMaps.has(mapPath)) continue;
    visitedMaps.add(mapPath);
    for (const edge of graph.getFileEdges(mapPath)) {
      const target = edge.targetFilePath ? normalizePosixPath(edge.targetFilePath) : '';
      if (!target) continue;
      closure.add(target);
      if (edge.kind === 'map-mapref' && !visitedMaps.has(target)) {
        queue.push(target);
      }
    }
  }
  return closure;
}
