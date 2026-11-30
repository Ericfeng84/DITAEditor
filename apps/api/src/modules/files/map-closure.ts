import { resolveDitaHref, tryParseDitaMap, type XmlParseError } from '@dita/core';
import { computeContentHash, type DraftService } from '../locks/draft-service.js';
import {
  WorkspaceNotFoundError,
  type WorkspaceManager,
} from './workspace-fs.js';
import { readFileWithOverlay, type OverlayScope } from './overlay-workspace.js';

/**
 * Phase P2 (map-load performance) — one-request Map closure bundle.
 *
 * `buildMapClosureBundle` walks the `<mapref>` closure of a root map and returns every
 * reachable map's content in a single read-only response. It must never create a worktree,
 * write the shared branch `workDir` or touch file locks: every byte goes through
 * `WorkspaceManager.readFile` (or the Phase 13 draft overlay read), so the caller sees
 * `Baseline ⊎ 本人草稿` without any mutation.
 */

/** Safety valves so a hostile/accidental mapref loop cannot produce an unbounded response. */
export interface MapClosureLimits {
  /** Maximum number of maps returned (the root always counts, even when the limit is 0/1). */
  maxMaps?: number;
  /** Maximum total UTF-8 payload across all returned maps. */
  maxBytes?: number;
  /** Maximum `<mapref>` nesting depth (root = depth 0). */
  maxDepth?: number;
}

export const DEFAULT_MAP_CLOSURE_LIMITS: Required<MapClosureLimits> = {
  maxMaps: 300,
  maxBytes: 16 * 1024 * 1024,
  maxDepth: 32,
};

export type MapClosureTruncationReason = 'maxMaps' | 'maxBytes' | 'maxDepth';

export interface MapClosureEntry {
  /** Workspace-relative POSIX path exactly as requested (never a draft-internal path). */
  path: string;
  content: string;
  /** Stable short hash of `content`, reused by the client as the Phase 13 optimistic-lock base. */
  contentHash: string;
  /** True when the bytes came from the caller's personal draft overlay. */
  isDraft: boolean;
  wellFormed: boolean;
  xmlError?: XmlParseError;
  /** `Buffer.byteLength(content, 'utf8')` — server-side source of truth for the byte budget. */
  size: number;
  mtimeMs?: number;
}

export interface MapClosureBundle {
  root: string;
  /** Breadth-first order: the root map is always the first entry. */
  maps: MapClosureEntry[];
  /** Sub-map targets that do not exist (deleted draft, dangling `mapref`, …). */
  missing: string[];
  /** True when a safety limit stopped the walk early. */
  truncated: boolean;
  truncationReason?: MapClosureTruncationReason;
  /** Sum of every returned entry's `size`. */
  totalBytes: number;
}

/** Single read as the caller sees it: their draft text, else clean baseline content. */
async function readMapContent(
  workspace: WorkspaceManager,
  drafts: DraftService | null,
  overlay: OverlayScope | null,
  filePath: string,
): Promise<Omit<MapClosureEntry, 'path' | 'size'>> {
  if (drafts && overlay) {
    const merged = await readFileWithOverlay(workspace, drafts, overlay, filePath);
    return {
      content: merged.content,
      contentHash: merged.contentHash,
      isDraft: merged.isDraft,
      wellFormed: merged.wellFormed,
      ...(merged.xmlError ? { xmlError: merged.xmlError } : {}),
      ...(merged.mtimeMs !== undefined ? { mtimeMs: merged.mtimeMs } : {}),
    };
  }
  const baseline = await workspace.readFile(filePath);
  return {
    content: baseline.content,
    contentHash: computeContentHash(baseline.content),
    isDraft: false,
    wellFormed: baseline.wellFormed,
    ...(baseline.xmlError ? { xmlError: baseline.xmlError } : {}),
    mtimeMs: baseline.mtimeMs,
  };
}

/**
 * Walk the `<mapref>` closure starting at `rootPosixPath` (already workspace-relative and
 * normalized by the route's `resolveSafeWorkspacePathFor`).
 *
 * Failure model:
 * - root missing → the underlying `WorkspaceNotFoundError` propagates (route answers 404);
 * - missing sub-map → recorded in `missing` and the walk continues;
 * - malformed map → returned with `wellFormed: false`, its references are not followed;
 * - cycles / repeated references → deduplicated by the visited set.
 */
export async function buildMapClosureBundle(
  workspace: WorkspaceManager,
  drafts: DraftService | null,
  overlay: OverlayScope | null,
  rootPosixPath: string,
  limits: MapClosureLimits = {},
): Promise<MapClosureBundle> {
  const resolvedLimits = { ...DEFAULT_MAP_CLOSURE_LIMITS, ...limits };
  const maps: MapClosureEntry[] = [];
  const missing: string[] = [];
  const visited = new Set<string>();
  let totalBytes = 0;
  let truncated = false;
  let truncationReason: MapClosureTruncationReason | undefined;

  interface QueueItem {
    path: string;
    depth: number;
  }
  const queue: QueueItem[] = [{ path: rootPosixPath, depth: 0 }];

  while (queue.length > 0) {
    const item = queue.shift()!;
    if (visited.has(item.path)) continue;

    // The root map is always served at least once, even with zeroed limits.
    if (item.depth > 0) {
      if (maps.length >= resolvedLimits.maxMaps) {
        truncated = true;
        truncationReason = 'maxMaps';
        break;
      }
      if (item.depth > resolvedLimits.maxDepth) {
        truncated = true;
        truncationReason = 'maxDepth';
        break;
      }
      if (totalBytes >= resolvedLimits.maxBytes) {
        truncated = true;
        truncationReason = 'maxBytes';
        break;
      }
    }

    visited.add(item.path);

    let read: Awaited<ReturnType<typeof readMapContent>>;
    try {
      read = await readMapContent(workspace, drafts, overlay, item.path);
    } catch (err) {
      if (item.depth === 0) {
        // A missing root is a hard 404 (handled by the route's `handleWorkspaceError`).
        throw err;
      }
      if (err instanceof WorkspaceNotFoundError) {
        missing.push(item.path);
        continue;
      }
      throw err;
    }

    const size = Buffer.byteLength(read.content, 'utf8');

    // Enforce the byte budget before appending a sub-map: the pre-check above only stops
    // once the budget is already exhausted, which would let one more (arbitrarily large)
    // map through. The root is exempt so a single huge root is still diagnosable.
    if (item.depth > 0 && totalBytes + size > resolvedLimits.maxBytes) {
      truncated = true;
      truncationReason = 'maxBytes';
      break;
    }

    maps.push({
      path: item.path,
      content: read.content,
      contentHash: read.contentHash,
      isDraft: read.isDraft,
      wellFormed: read.wellFormed,
      ...(read.xmlError ? { xmlError: read.xmlError } : {}),
      size,
      ...(read.mtimeMs !== undefined ? { mtimeMs: read.mtimeMs } : {}),
    });
    totalBytes += size;

    if (!read.wellFormed) continue;

    let subTargets: string[];
    // P3: one parse instead of the readFile well-formedness check + parseDitaMap pair;
    // a map that parses as XML but not as a DITA map simply has no traversable references.
    const parsedRes = tryParseDitaMap(read.content);
    if (!parsedRes.ok) {
      subTargets = [];
    } else {
      subTargets = [];
      for (const ref of parsedRes.parsed.references) {
        if (!ref.isSubmapRef) continue;
        const resolved = resolveDitaHref(item.path, ref.href);
        if (resolved.isExternal || resolved.escapesRoot || !resolved.targetPath) continue;
        subTargets.push(resolved.targetPath);
      }
    }
    for (const target of subTargets) {
      if (!visited.has(target)) {
        queue.push({ path: target, depth: item.depth + 1 });
      }
    }
  }

  return {
    root: rootPosixPath,
    maps,
    missing,
    truncated,
    ...(truncationReason ? { truncationReason } : {}),
    totalBytes,
  };
}
