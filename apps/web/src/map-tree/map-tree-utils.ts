import { getCurrentLocale, translate } from '../i18n/index.js';
import {
  checkMapChildInsertion,
  computeRelativeDitaHref,
  DITA_MAP_CONTAINER_NODE_TAGS,
  evaluateElementConditions,
  formatStructureIssue,
  moveMapNodes,
  resolveDitaHref,
  transferMapNode,
  tryParseDitaMap,
  type DitaMapKind,
  type DitaMapTreeNode,
  type DitavalDisplayMode,
  type ElementConditionEvaluation,
  type ParsedDitaMap,
  type ParsedDitaval,
  type StructureIssueCode,
  type XmlAttributeEntry,
  type XmlParseError,
} from '@dita/core';

/**
 * Verdict for one `topicref` / `mapref` target.
 *
 * - `ok`       target file exists in the current view (Baseline + caller overlay)
 * - `external` `scope="external|peer"` or an absolute URL — nothing to resolve, never an error
 * - `missing`  a valid workspace-relative `href` whose file has not been created yet (a hint, not an error)
 * - `escaped`  `href` resolves outside the workspace root or is malformed — a real authoring error
 * - `cycle`    `mapref` that re-enters a map already on the expansion stack
 */
export type MapTargetStatus = 'ok' | 'external' | 'missing' | 'escaped' | 'cycle';

export interface MapTargetResolution {
  status: MapTargetStatus;
  /** Workspace-relative target path the `href` points at (undefined for `external`). */
  targetPath?: string;
  /** True only when the target can actually be opened. */
  exists: boolean;
}

/**
 * Single source of truth for “is this map reference healthy?”.
 *
 * The Map Tree row, the Map overview reference list and the missing-target quick fix all call
 * this instead of re-deriving `escapesRoot || !targetPath || !fileSet.has(…)` by hand: a newly
 * saved draft used to be reported as broken in one place and healthy in another.
 */
export function resolveMapTargetStatus(
  mapPath: string,
  href: string,
  fileSet: ReadonlySet<string>,
  scope?: string,
): MapTargetResolution {
  if (scope === 'external' || scope === 'peer') {
    return { status: 'external', exists: true };
  }
  const res = resolveDitaHref(mapPath, href);
  if (res.isExternal) {
    return { status: 'external', exists: true };
  }
  const targetPath = res.targetPath || undefined;
  if (res.escapesRoot) {
    return { status: 'escaped', targetPath, exists: false };
  }
  if (!targetPath) {
    return { status: 'missing', exists: false };
  }
  const exists = fileSet.has(targetPath);
  return { status: exists ? 'ok' : 'missing', targetPath, exists };
}

export interface MapBufferState {
  path: string;
  baselineXml: string;
  xml: string;
  undoStack: string[];
  redoStack: string[];
  xmlError: XmlParseError | null;
  /**
   * P3: parsed form of `xml`, kept in sync by every writer of this buffer so the
   * Map tree / closure walk / inspector never re-parse the same bytes. `undefined`
   * when the XML is not well-formed (or not a `<map>` root) — `xmlError` carries why.
   */
  parsed?: ParsedDitaMap;
  /** Phase 13: hash of the bytes last read from / written to disk (optimistic concurrency). */
  contentHash?: string | null;
}

export interface CompositeMapTreeNode {
  id: string;
  ownerMapPath: string;
  elementPath: number[];
  tagName: string;
  label: string;
  href?: string;
  keys?: string;
  keyref?: string;
  navtitle?: string;
  /** Resolved inline text of a `<keydef>` (`<keyword>`/`<linktext>`), shown as a row preview. */
  inlineText?: string;
  inlineTextSource?: 'keyword' | 'linktext' | 'navtitle' | 'none';
  format?: string;
  scope?: string;
  processingRole?: string;
  toc?: string;
  topicType?: string;
  rawAttrs: XmlAttributeEntry[];
  isSubmapRef: boolean;
  resolvedTargetPath?: string;
  targetExists: boolean;
  /** Fine-grained reason behind `targetExists`, so every surface colours the row identically. */
  targetStatus?: MapTargetStatus;
  resolvedTitle?: string;
  isSubmapChild: boolean;
  isCyclicRef?: boolean;
  line?: number;
  column?: number;
  conditionEval?: ElementConditionEvaluation;
  isExcluded?: boolean;
  profilingSummary?: { name: string; values: string[] }[];
  children?: CompositeMapTreeNode[];
}

export interface CompositeMapTreeResult {
  parsedRoot: ParsedDitaMap | null;
  nodes: CompositeMapTreeNode[];
  parseError: XmlParseError | null;
  hiddenCount: number;
  excludedCount: number;
  flaggedCount: number;
}

export interface BuildCompositeMapTreeOptions {
  ditaval?: ParsedDitaval | null;
  ditavalDisplayMode?: DitavalDisplayMode;
  /**
   * Root-element topic type of each workspace file. When a `topicref` does not declare its
   * own `type=` attribute, the real type of the referenced file drives the row icon.
   */
  topicTypes?: Record<string, string>;
  /**
   * P3: per-map parsed trees already computed by the store (from `MapBufferState.parsed`).
   * When present for a path, that map is never re-parsed here; only maps without a cached
   * parse go through a single `tryParseDitaMap`.
   */
  parsedByPath?: Record<string, ParsedDitaMap>;
}

/** Map buffer shape accepted by the composite builder (a `MapBufferState` satisfies it). */
export type MapBufferLike = { xml: string; parsed?: ParsedDitaMap };

/**
 * Build a unified composite tree for `react-arborist` starting from `rootMapPath`,
 * recursively expanding `<mapref>` entries whose target map exists in `mapBuffers`
 * while guarding against circular `<mapref>` cycles and projecting active DITAVAL conditions.
 */
export function buildCompositeMapTree(
  rootMapPath: string | null,
  mapBuffers: Record<string, MapBufferLike>,
  fileSet: ReadonlySet<string>,
  topicTitles: Record<string, string>,
  options: BuildCompositeMapTreeOptions = {},
): CompositeMapTreeResult {
  const ditaval = options.ditaval ?? null;
  const ditavalDisplayMode = options.ditavalDisplayMode ?? 'dim-excluded';
  const topicTypes = options.topicTypes;

  if (!rootMapPath) {
    return {
      parsedRoot: null,
      nodes: [],
      parseError: null,
      hiddenCount: 0,
      excludedCount: 0,
      flaggedCount: 0,
    };
  }

  const rootBuffer = mapBuffers[rootMapPath];
  if (!rootBuffer) {
    return {
      parsedRoot: null,
      nodes: [],
      parseError: null,
      hiddenCount: 0,
      excludedCount: 0,
      flaggedCount: 0,
    };
  }

  // P3: prefer the caller-supplied or buffer-cached parse; a single `tryParseDitaMap`
  // replaces the old `checkXmlWellFormed` + `parseDitaMap` double parse.
  const cachedRoot = options.parsedByPath?.[rootMapPath] ?? rootBuffer.parsed ?? null;
  let parsedRoot: ParsedDitaMap;
  if (cachedRoot) {
    parsedRoot = cachedRoot;
  } else {
    const res = tryParseDitaMap(rootBuffer.xml);
    if (!res.ok) {
      return {
        parsedRoot: null,
        nodes: [],
        parseError: res.error,
        hiddenCount: 0,
        excludedCount: 0,
        flaggedCount: 0,
      };
    }
    parsedRoot = res.parsed;
  }

  let hiddenCount = 0;
  let excludedCount = 0;
  let flaggedCount = 0;

  // P3: when the same sub-map is referenced by several `mapref` entries and no cached
  // parse exists, parse it once here instead of once per reference.
  const subParsedCache = new Map<string, ParsedDitaMap>();
  const resolveSubParsed = (targetPath: string): ParsedDitaMap | null => {
    const cached =
      options.parsedByPath?.[targetPath] ?? mapBuffers[targetPath]?.parsed ?? subParsedCache.get(targetPath);
    if (cached) return cached;
    const xml = mapBuffers[targetPath]?.xml;
    if (xml === undefined) return null;
    const res = tryParseDitaMap(xml);
    if (!res.ok) return null;
    subParsedCache.set(targetPath, res.parsed);
    return res.parsed;
  };

  const rootEval = evaluateElementConditions(parsedRoot.rootAttrs, ditaval);
  const rootExcluded = rootEval.status === 'exclude';

  const convertMapNodes = (
    rawNodes: readonly DitaMapTreeNode[],
    ownerMapPath: string,
    instancePrefix: string,
    isSubmapChild: boolean,
    visitedStack: ReadonlySet<string>,
    inheritedExcluded: boolean,
  ): CompositeMapTreeNode[] => {
    const out: CompositeMapTreeNode[] = [];

    for (const node of rawNodes) {
      const nodeId = `${instancePrefix}${ownerMapPath}::${node.elementPath.join('.')}`;

      const condEval = evaluateElementConditions(node.rawAttrs, ditaval);
      const isExcluded = inheritedExcluded || condEval.status === 'exclude';
      if (isExcluded) excludedCount++;
      else if (condEval.status === 'flag') flaggedCount++;

      if (isExcluded && ditaval && ditavalDisplayMode === 'hide-excluded') {
        hiddenCount++;
        continue;
      }

      const profilingSummary = Object.entries(condEval.presentAttrs).map(([name, values]) => ({
        name,
        values: values ?? [],
      }));

      let resolvedTargetPath: string | undefined;
      let targetExists = true;
      let targetStatus: MapTargetStatus | undefined;
      let isCyclicRef = false;
      let resolvedTitle: string | undefined;

      if (node.href) {
        const resolution = resolveMapTargetStatus(ownerMapPath, node.href, fileSet, node.scope);
        targetStatus = resolution.status;
        resolvedTargetPath = resolution.targetPath;
        targetExists = resolution.exists;
        if (resolvedTargetPath) {
          resolvedTitle = topicTitles[resolvedTargetPath];
        }
      }

      let children: CompositeMapTreeNode[] | undefined;
      if (node.isSubmapRef && resolvedTargetPath) {
        if (visitedStack.has(resolvedTargetPath)) {
          isCyclicRef = true;
          targetStatus = 'cycle';
        } else if (targetExists && mapBuffers[resolvedTargetPath]) {
          const subParsed = resolveSubParsed(resolvedTargetPath);
          if (subParsed) {
            const nextVisited = new Set(visitedStack);
            nextVisited.add(resolvedTargetPath);
            children = convertMapNodes(
              subParsed.nodes,
              resolvedTargetPath,
              `${nodeId}>>`,
              true,
              nextVisited,
              isExcluded,
            );
          }
        }
      } else if (node.children) {
        children = convertMapNodes(
          node.children,
          ownerMapPath,
          instancePrefix,
          isSubmapChild,
          visitedStack,
          isExcluded,
        );
      } else if (DITA_MAP_CONTAINER_NODE_TAGS.has(node.tagName)) {
        children = [];
      }

      // Prefer explicit navtitle/label; if label fell back to raw href, show resolved topic title
      const displayLabel =
        node.navtitle ||
        (node.keys ? `key: ${node.keys}` : '') ||
        resolvedTitle ||
        node.label;

      out.push({
        id: nodeId,
        ownerMapPath,
        elementPath: node.elementPath,
        tagName: node.tagName,
        label: displayLabel,
        href: node.href,
        keys: node.keys,
        keyref: node.keyref,
        navtitle: node.navtitle,
        inlineText: node.inlineText,
        inlineTextSource: node.inlineTextSource,
        format: node.format,
        scope: node.scope,
        processingRole: node.processingRole,
        toc: node.toc,
        topicType:
          node.topicType ??
          (resolvedTargetPath ? topicTypes?.[resolvedTargetPath] : undefined),
        rawAttrs: node.rawAttrs,
        isSubmapRef: node.isSubmapRef,
        resolvedTargetPath,
        targetExists,
        targetStatus,
        resolvedTitle,
        isSubmapChild,
        isCyclicRef,
        line: node.line,
        column: node.column,
        conditionEval: condEval,
        isExcluded,
        profilingSummary: profilingSummary.length > 0 ? profilingSummary : undefined,
        children,
      });
    }

    return out;
  };

  const visited = new Set<string>([rootMapPath]);
  const nodes = convertMapNodes(parsedRoot.nodes, rootMapPath, '', false, visited, rootExcluded);

  return {
    parsedRoot,
    nodes,
    parseError: null,
    hiddenCount,
    excludedCount,
    flaggedCount,
  };
}

/**
 * The structure tree shows authoring order (topics and containers) only: every `<keydef>` is
 * owned by the Keyspace tab, so strip those rows — recursively, keeping the remaining order and
 * node identities intact for drag & drop.
 */
export function stripKeydefNodes(nodes: CompositeMapTreeNode[]): CompositeMapTreeNode[] {
  const out: CompositeMapTreeNode[] = [];
  for (const node of nodes) {
    if (node.tagName === 'keydef') continue;
    out.push(node.children ? { ...node, children: stripKeydefNodes(node.children) } : node);
  }
  return out;
}

function isSameOrDescendantPath(ancestor: readonly number[], candidate: readonly number[]): boolean {
  if (ancestor.length > candidate.length) return false;
  for (let i = 0; i < ancestor.length; i++) {
    if (ancestor[i] !== candidate[i]) return false;
  }
  return true;
}

function subtreeReferencesMap(node: CompositeMapTreeNode, targetMapPath: string): boolean {
  if (node.isSubmapRef && node.resolvedTargetPath === targetMapPath) {
    return true;
  }
  return Boolean(node.children?.some((child) => subtreeReferencesMap(child, targetMapPath)));
}

export interface PlannedMapMoveResult {
  ok: boolean;
  updates: { mapPath: string; xml: string }[];
  /** Localized explanation when the move was rejected (EMPTY container, cardinality, …). */
  reason?: string;
  /** The kernel moved the node into its OASIS slot instead of the requested one. */
  clampedToSlot?: boolean;
}

/** Parse only the map `kind` of a buffer, never assuming the root map's kind. */
export function mapKindOfXml(xml: string): DitaMapKind {
  const parsed = tryParseDitaMap(xml);
  return parsed.ok ? parsed.parsed.kind : 'map';
}

function sameParentPath(a: readonly number[], b: readonly number[] | null): boolean {
  const target = b ?? [];
  return a.length === target.length && a.every((value, index) => value === target[index]);
}

/** Localized reason for a rejected move, reusing the shared structure wording. */
function blockedMoveReason(
  parentTag: string,
  childTag: string,
  code: StructureIssueCode,
): string {
  return formatStructureIssue(
    { code, parentTag, childTag },
    getCurrentLocale(),
  );
}

/**
 * Plan and execute a drag-and-drop move on the composite Map Tree, supporting both
 * same-map reordering/reparenting and cross-map subtree transfers (with automatic POSIX `href` rewriting).
 */
export function planMapNodeMove(options: {
  rootMapPath: string;
  dragNodes: CompositeMapTreeNode[];
  targetParentNode: CompositeMapTreeNode | null;
  targetIndex: number;
  mapBuffers: Record<string, { xml: string }>;
}): PlannedMapMoveResult {
  const { rootMapPath, dragNodes, targetParentNode, targetIndex, mapBuffers } = options;
  if (dragNodes.length === 0) {
    return { ok: false, updates: [] };
  }

  // Determine destination map & DOM parent path
  let targetMapPath = rootMapPath;
  let targetParentPath: number[] | null = null;

  if (targetParentNode) {
    if (targetParentNode.isSubmapRef) {
      if (!targetParentNode.resolvedTargetPath || !mapBuffers[targetParentNode.resolvedTargetPath]) {
        return {
          ok: false,
          updates: [],
          reason: translate(getCurrentLocale(), 'mapDnd.notLoaded'),
        };
      }
      targetMapPath = targetParentNode.resolvedTargetPath;
      targetParentPath = null;
    } else if (DITA_MAP_CONTAINER_NODE_TAGS.has(targetParentNode.tagName)) {
      targetMapPath = targetParentNode.ownerMapPath;
      targetParentPath = targetParentNode.elementPath;
    } else {
      return {
        ok: false,
        updates: [],
        reason: translate(getCurrentLocale(), 'mapDnd.noChildren', { tag: targetParentNode.tagName }),
      };
    }
  }

  const targetBuffer = mapBuffers[targetMapPath];
  if (!targetBuffer) {
    return { ok: false, updates: [] };
  }

  // The destination map's REAL kind — a submap child may be a bookmap under a map root.
  const targetParsed = tryParseDitaMap(targetBuffer.xml);
  const targetParentTag = targetParentPath
    ? (targetParentNode?.tagName ?? (targetParsed.ok ? targetParsed.parsed.rootTag : 'map'))
    : targetParsed.ok
      ? targetParsed.parsed.rootTag
      : 'map';

  // Filter out dragged nodes whose ancestor is also dragged
  const dragIds = new Set(dragNodes.map((n) => n.id));
  const topDragged = dragNodes.filter((node) => {
    for (const other of dragNodes) {
      if (other.id === node.id) continue;
      if (
        other.ownerMapPath === node.ownerMapPath &&
        isSameOrDescendantPath(other.elementPath, node.elementPath)
      ) {
        return false;
      }
    }
    return dragIds.has(node.id);
  });

  // Guard against dragging a node into itself / descendant or creating submap cycles
  for (const dragged of topDragged) {
    if (
      targetParentNode &&
      dragged.ownerMapPath === targetMapPath &&
      targetParentPath &&
      isSameOrDescendantPath(dragged.elementPath, targetParentPath)
    ) {
      return { ok: false, updates: [], reason: translate(getCurrentLocale(), 'mapDnd.self') };
    }
    if (subtreeReferencesMap(dragged, targetMapPath)) {
      return { ok: false, updates: [], reason: translate(getCurrentLocale(), 'mapDnd.cycle') };
    }
  }

  // Content-model pre-check: a reorder inside the SAME parent is always legal, everything else
  // must satisfy membership, EMPTY parents, cardinality and the exclusive bookmap slots.
  // Cross-map batches are validated up front so a partial batch never mutates only one map.
  for (const dragged of topDragged) {
    if (
      dragged.ownerMapPath === targetMapPath &&
      sameParentPath(dragged.elementPath.slice(0, -1), targetParentPath)
    ) {
      continue;
    }
    const check = checkMapChildInsertion(targetBuffer.xml, targetParentPath, dragged.tagName);
    if (!check.ok && check.issue) {
      return {
        ok: false,
        updates: [],
        reason: formatStructureIssue(check.issue, getCurrentLocale()),
      };
    }
  }

  // Case A: all dragged nodes belong to `targetMapPath` -> atomic single-DOM move
  if (topDragged.every((n) => n.ownerMapPath === targetMapPath)) {
    const res = moveMapNodes(
      targetBuffer.xml,
      topDragged.map((n) => n.elementPath),
      targetParentPath,
      targetIndex,
    );
    if (!res.moved) {
      return {
        ok: false,
        updates: [],
        reason: res.blockedReason
          ? blockedMoveReason(targetParentTag, topDragged[0]!.tagName, res.blockedReason)
          : undefined,
      };
    }
    return {
      ok: true,
      updates: [{ mapPath: targetMapPath, xml: res.xml }],
      ...(res.clampedToSlot ? { clampedToSlot: true } : {}),
    };
  }

  // Case B: cross-map move (single or sequential transfer with relative href rewriting)
  const workingBuffers: Record<string, string> = {};
  for (const [p, buf] of Object.entries(mapBuffers)) {
    workingBuffers[p] = buf.xml;
  }

  // Process from deepest/reverse index in source maps so earlier sibling removals don't shift later paths
  const ordered = [...topDragged].sort((a, b) => {
    if (a.ownerMapPath !== b.ownerMapPath) {
      return a.ownerMapPath.localeCompare(b.ownerMapPath);
    }
    const len = Math.min(a.elementPath.length, b.elementPath.length);
    for (let i = 0; i < len; i++) {
      if (a.elementPath[i] !== b.elementPath[i]) {
        return b.elementPath[i]! - a.elementPath[i]!;
      }
    }
    return b.elementPath.length - a.elementPath.length;
  });

  const touchedMaps = new Set<string>();
  let insertOffset = targetIndex;
  let clampedToSlot = false;

  for (const node of ordered) {
    const srcXml = workingBuffers[node.ownerMapPath];
    const dstXml = workingBuffers[targetMapPath];
    if (!srcXml || !dstXml) continue;

    if (node.ownerMapPath === targetMapPath) {
      const moved = moveMapNodes(dstXml, [node.elementPath], targetParentPath, insertOffset);
      if (!moved.moved) {
        return {
          ok: false,
          updates: [],
          reason: moved.blockedReason
            ? blockedMoveReason(targetParentTag, node.tagName, moved.blockedReason)
            : undefined,
        };
      }
      workingBuffers[targetMapPath] = moved.xml;
      touchedMaps.add(targetMapPath);
      insertOffset++;
      if (moved.clampedToSlot) clampedToSlot = true;
    } else {
      const res = transferMapNode(
        srcXml,
        node.elementPath,
        dstXml,
        targetParentPath,
        insertOffset,
        (href) => {
          const resolved = resolveDitaHref(node.ownerMapPath, href);
          if (resolved.isExternal || resolved.escapesRoot || !resolved.targetPath) {
            return href;
          }
          const rel = computeRelativeDitaHref(targetMapPath, resolved.targetPath);
          return resolved.fragment ? `${rel}#${resolved.fragment}` : rel;
        },
      );
      if (!res.moved) {
        // Discard every intermediate buffer: never leave a batch half-applied across maps.
        return {
          ok: false,
          updates: [],
          reason: res.blockedReason
            ? blockedMoveReason(targetParentTag, node.tagName, res.blockedReason)
            : undefined,
        };
      }
      workingBuffers[node.ownerMapPath] = res.sourceXml;
      workingBuffers[targetMapPath] = res.targetXml;
      touchedMaps.add(node.ownerMapPath);
      touchedMaps.add(targetMapPath);
      insertOffset++;
      if (res.clampedToSlot) clampedToSlot = true;
    }
  }

  if (touchedMaps.size === 0) {
    return { ok: false, updates: [] };
  }

  return {
    ok: true,
    updates: Array.from(touchedMaps).map((mapPath) => ({
      mapPath,
      xml: workingBuffers[mapPath]!,
    })),
    ...(clampedToSlot ? { clampedToSlot: true } : {}),
  };
}

/**
 * Find all unique directory paths present in a workspace file tree.
 */
export function collectWorkspaceDirectoryPaths(
  nodes: { path: string; kind: string; children?: unknown[] }[],
): string[] {
  const dirs: string[] = [''];
  const walk = (list: { path: string; kind: string; children?: unknown[] }[]) => {
    for (const item of list) {
      if (item.kind === 'directory') {
        dirs.push(item.path);
        if (Array.isArray(item.children)) {
          walk(item.children as { path: string; kind: string; children?: unknown[] }[]);
        }
      }
    }
  };
  walk(nodes);
  return dirs;
}

/**
 * Collect all file paths matching any of the given DITA file kinds from a workspace file tree.
 */
export function collectWorkspaceFilesByKind(
  nodes: { path: string; kind: string; children?: unknown[] }[],
  kinds: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  const walk = (list: { path: string; kind: string; children?: unknown[] }[]) => {
    for (const item of list) {
      if (item.kind === 'directory') {
        if (Array.isArray(item.children)) {
          walk(item.children as { path: string; kind: string; children?: unknown[] }[]);
        }
      } else if (kinds.has(item.kind)) {
        out.push(item.path);
      }
    }
  };
  walk(nodes);
  return out.sort();
}
