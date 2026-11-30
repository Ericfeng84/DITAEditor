import {
  resolveDitaHref,
  tryParseDitaMap,
  type ParsedDitaMap,
  type XmlParseError,
} from '@dita/core';
import type { MapBufferState } from './map-tree-utils';

/**
 * Phase P2 (map-load performance) — pure Map-closure helpers shared by the bundle and
 * per-file loading paths in `editor-store/runtime.ts`.
 *
 * Everything here is synchronous (or driven by an injected fetch callback) so the merge /
 * completeness semantics can be unit-tested without the zustand store or the network.
 */

/** One map's content as the loader received it (bundle entry or per-file fetch). */
export interface MapClosureEntryInput {
  /** Workspace-relative POSIX path the map was requested under. */
  path: string;
  content: string;
  /** Hash of `content` as read; `null` when the transport could not provide one. */
  contentHash: string | null;
  wellFormed: boolean;
  xmlError?: XmlParseError | null;
  /**
   * P3: parsed form of `content`, produced by the same single `tryParseDitaMap` that
   * decided `wellFormed`; `undefined` when the XML could not be parsed as a map.
   */
  parsed?: ParsedDitaMap;
}

export interface MapClosureFileResult {
  content: string;
  contentHash: string | null;
}

export interface MapBufferMergeResult {
  buffers: Record<string, MapBufferState>;
  /** Paths whose buffer was created or refreshed from server content. */
  appliedPaths: string[];
  /** Dirty buffers (`xml !== baselineXml`) the merge deliberately did NOT overwrite. */
  preservedDirtyPaths: string[];
}

/** Run the (single) parse for a per-file fetch; `parsed` rides along for the closure walk. */
export function toMapClosureEntryInput(
  mapPath: string,
  content: string,
  contentHash: string | null,
): MapClosureEntryInput {
  const res = tryParseDitaMap(content);
  return {
    path: mapPath,
    content,
    contentHash,
    wellFormed: res.ok,
    xmlError: res.ok ? null : res.error,
    parsed: res.ok ? res.parsed : undefined,
  };
}

/**
 * All sub-map targets a map XML references, resolved against its own path. Malformed XML
 * yields an empty list — the closure walk simply treats the map as a leaf. Pass a cached
 * `parsed` tree (buffer or closure entry) to avoid re-parsing the same bytes.
 */
export function collectSubmapTargetPaths(
  mapPath: string,
  xml: string,
  parsed?: ParsedDitaMap,
): string[] {
  let effectiveParsed = parsed;
  if (!effectiveParsed) {
    const res = tryParseDitaMap(xml);
    if (!res.ok) return [];
    effectiveParsed = res.parsed;
  }
  const targets: string[] = [];
  for (const ref of effectiveParsed.references) {
    if (!ref.isSubmapRef) continue;
    const resolved = resolveDitaHref(mapPath, ref.href);
    if (resolved.isExternal || resolved.escapesRoot || !resolved.targetPath) continue;
    targets.push(resolved.targetPath);
  }
  return targets;
}

/**
 * Sub-map paths of `rootMapPath`'s closure that do NOT have a buffer yet. An empty result
 * means the whole closure is loaded and `loadMapTreeBuffers(false)` needs no network at all.
 */
export function collectMissingClosurePaths(
  rootMapPath: string,
  buffers: Record<string, MapBufferState>,
): string[] {
  const missing: string[] = [];
  const visited = new Set<string>();
  const queue: string[] = [rootMapPath];
  while (queue.length > 0) {
    const mapPath = queue.shift()!;
    if (visited.has(mapPath)) continue;
    visited.add(mapPath);
    const buffer = buffers[mapPath];
    if (!buffer) {
      missing.push(mapPath);
      continue;
    }
    for (const target of collectSubmapTargetPaths(mapPath, buffer.xml, buffer.parsed)) {
      if (!visited.has(target)) queue.push(target);
    }
  }
  return missing;
}

/** True when `rootMapPath` and every referenced sub-map already sit in `buffers`. */
export function isMapClosureLoaded(
  rootMapPath: string,
  buffers: Record<string, MapBufferState>,
): boolean {
  return collectMissingClosurePaths(rootMapPath, buffers).length === 0;
}

/**
 * Merge map contents into the workbench buffers without ever clobbering unsaved edits:
 *
 * - dirty buffer (`xml !== baselineXml`) → kept byte-for-byte (xml, baselineXml, contentHash,
 *   undo/redo); its optimistic-lock hash is deliberately not updated;
 * - clean/new buffer → server content wins (`baselineXml = content`, hash refreshed), the
 *   existing undo/redo stacks survive;
 * - `wellFormed: false` entries are still applied (with `xmlError`), they just have nothing
 *   to traverse.
 */
export function mergeMapClosureEntries(
  current: Record<string, MapBufferState>,
  entries: readonly MapClosureEntryInput[],
): MapBufferMergeResult {
  const buffers: Record<string, MapBufferState> = { ...current };
  const appliedPaths: string[] = [];
  const preservedDirtyPaths: string[] = [];

  for (const entry of entries) {
    const existing = buffers[entry.path];
    if (existing && existing.xml !== existing.baselineXml) {
      preservedDirtyPaths.push(entry.path);
      continue;
    }
    buffers[entry.path] = {
      path: entry.path,
      baselineXml: entry.content,
      xml: entry.content,
      undoStack: existing?.undoStack ?? [],
      redoStack: existing?.redoStack ?? [],
      xmlError: entry.wellFormed ? null : (entry.xmlError ?? null),
      // P3: `parsed` comes from the same parse that decided `wellFormed`, so buffer and
      // AST can never drift. Dirty buffers above keep their own (still in-sync) parse.
      parsed: entry.parsed,
      contentHash: entry.contentHash,
    };
    appliedPaths.push(entry.path);
  }

  return { buffers, appliedPaths, preservedDirtyPaths };
}

export interface WalkedMapClosure {
  entries: MapClosureEntryInput[];
  /** Map paths (including the root) the injected fetch could not provide. */
  missing: string[];
  /** Peak number of concurrent in-flight fetches (≤ `concurrency`). */
  maxConcurrentFetches: number;
}

export interface WalkMapClosureOptions {
  /** Worker-pool size for the BFS; defaults to 6. */
  concurrency?: number;
  /**
   * Fired as soon as the root map has been read and buffered, before the rest of the
   * closure finishes — the progressive-render hook.
   */
  onRootEntry?: (rootEntry: MapClosureEntryInput) => void;
}

/**
 * BFS the `<mapref>` closure by fetching each map individually through `fetchFile`
 * (`null` = missing) with a bounded worker pool. The root is always the first fetched
 * path so `onRootEntry` can commit it before the walk completes.
 */
export async function walkMapClosureByFile(
  rootMapPath: string,
  fetchFile: (mapPath: string) => Promise<MapClosureFileResult | null>,
  options: WalkMapClosureOptions = {},
): Promise<WalkedMapClosure> {
  const concurrency = Math.max(1, options.concurrency ?? 6);
  const visited = new Set<string>([rootMapPath]);
  const queue: string[] = [rootMapPath];
  const entries: MapClosureEntryInput[] = [];
  const missing: string[] = [];
  let maxConcurrentFetches = 0;
  let inFlight = 0;
  let rootCommitted = false;
  /**
   * Workers parked because the queue is momentarily empty while another worker is mid-fetch.
   * Waking them with a `Promise` (not a microtask spin) is essential: a `while` + `await
   * Promise.resolve()` loop never yields to the task queue, so a real `fetch` reply could
   * never be delivered and the walk would deadlock.
   */
  const waiting: Array<() => void> = [];
  const wakeWaiters = () => {
    const parked = waiting.splice(0);
    for (const resume of parked) resume();
  };

  const processOne = async (mapPath: string, isRoot: boolean): Promise<void> => {
    let result: MapClosureFileResult | null = null;
    inFlight += 1;
    maxConcurrentFetches = Math.max(maxConcurrentFetches, inFlight);
    try {
      result = await fetchFile(mapPath);
    } catch {
      // A single unreadable map must degrade to a missing target, not abort the closure.
      result = null;
    } finally {
      inFlight -= 1;
    }
    if (!result) {
      missing.push(mapPath);
      return;
    }
    const entry = toMapClosureEntryInput(mapPath, result.content, result.contentHash);
    entries.push(entry);
    if (isRoot && !rootCommitted) {
      rootCommitted = true;
      options.onRootEntry?.(entry);
    }
    if (!entry.wellFormed) return;
    for (const target of collectSubmapTargetPaths(mapPath, entry.content, entry.parsed)) {
      if (!visited.has(target)) {
        visited.add(target);
        queue.push(target);
      }
    }
  };

  const worker = async (): Promise<void> => {
    while (true) {
      const mapPath = queue.shift();
      if (mapPath !== undefined) {
        try {
          await processOne(mapPath, mapPath === rootMapPath);
        } finally {
          // `processOne` may have enqueued children before this point; wake parked workers.
          wakeWaiters();
        }
        continue;
      }
      // Queue drained: only a still-in-flight fetch can add more work. When none is left,
      // this worker is done for good.
      if (inFlight === 0) return;
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return { entries, missing, maxConcurrentFetches };
}

/**
 * P3: server bundle entries arrive without a client-side parse (the wire protocol is
 * unchanged), so the store parses each entry exactly once here to attach `parsed`
 * alongside `wellFormed` / `xmlError`.
 */
export function withLocalParse(entry: MapClosureEntryInput): MapClosureEntryInput {
  if (entry.parsed) return entry;
  const res = tryParseDitaMap(entry.content);
  return {
    ...entry,
    wellFormed: res.ok,
    xmlError: res.ok ? null : res.error,
    parsed: res.ok ? res.parsed : undefined,
  };
}

/**
 * P3: true when the set of resolvable sub-map targets changed between the previous and
 * next parse of one map. Editing a `navtitle`, `keys` or ordinary `topicref` keeps the
 * set identical, so the caller can skip the whole closure reload; any missing side is
 * treated conservatively as "changed" (e.g. freshly invalid XML).
 */
export function mapRefTargetsChanged(
  mapPath: string,
  previous: ParsedDitaMap | undefined,
  next: ParsedDitaMap | undefined,
): boolean {
  if (!previous || !next) return true;
  const collect = (parsed: ParsedDitaMap): string[] => {
    const targets: string[] = [];
    for (const ref of parsed.references) {
      if (!ref.isSubmapRef) continue;
      const resolved = resolveDitaHref(mapPath, ref.href);
      if (resolved.isExternal || resolved.escapesRoot || !resolved.targetPath) continue;
      targets.push(resolved.targetPath);
    }
    return targets.sort();
  };
  const before = collect(previous);
  const after = collect(next);
  if (before.length !== after.length) return true;
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) return true;
  }
  return false;
}
