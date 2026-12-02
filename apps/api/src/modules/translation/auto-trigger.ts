import { matchesAnyDoNotTranslateRule } from '@dita/core';

/**
 * Phase 21 — pure decision kernel for the automatic incremental AI translation pipeline.
 *
 * Everything here is a deterministic function over plain rows, so the "which documents should be
 * translated next" question can be unit tested without SQLite, Git or a model. The queue service
 * (`queue-service.ts`) owns the I/O around these two steps.
 */

/** File kinds the automatic trigger may enqueue. Assets and `.ditaval` stay manual. */
export const AUTO_TRANSLATABLE_KINDS: ReadonlySet<string> = new Set([
  'topic',
  'map',
  'keydef_map',
]);

/**
 * File statuses that mean "there is real translation work". Deliberately excludes
 * `outdated_metadata_only` (title / `navtitle` only), `source_renamed`, `source_deleted`,
 * `in_queue`, `in_review` and `draft_ready`.
 */
export const AUTO_TRANSLATABLE_STATUSES: ReadonlySet<string> = new Set(['untranslated', 'outdated']);

/** Minimal projection of one `translation_file_states` row. */
export interface AutoTriggerFileStateRow {
  sourcePath: string;
  fileKind: string;
  status: string;
}

/** Minimal projection of one `translation_items` row. */
export interface AutoTriggerLatestItemRow {
  sourcePath: string;
  status: string;
  sourceCommit: string | null;
}

export interface SelectAutoTranslatableCandidatesResult {
  /** Source paths to translate, in file-state order, de-duplicated. */
  candidates: string[];
  /** Paths that would have qualified but are excluded by `doNotTranslatePaths`. */
  excludedByRule: string[];
}

/**
 * Picks the documents the automatic trigger may enqueue.
 *
 * A row must be a translatable kind in a pending status, and its source path must not match any
 * `doNotTranslatePaths` rule (`legal/`, `images/*`, `**\/draft/*.dita`, …).
 */
export function selectAutoTranslatableCandidates(
  states: readonly AutoTriggerFileStateRow[],
  doNotTranslatePaths: readonly string[],
): SelectAutoTranslatableCandidatesResult {
  const candidates: string[] = [];
  const excludedByRule: string[] = [];
  const seen = new Set<string>();

  for (const row of states) {
    if (!AUTO_TRANSLATABLE_KINDS.has(row.fileKind)) continue;
    if (!AUTO_TRANSLATABLE_STATUSES.has(row.status)) continue;
    const sourcePath = row.sourcePath;
    if (!sourcePath || seen.has(sourcePath)) continue;
    seen.add(sourcePath);
    if (doNotTranslatePaths.length > 0 && matchesAnyDoNotTranslateRule(sourcePath, doNotTranslatePaths)) {
      excludedByRule.push(sourcePath);
      continue;
    }
    candidates.push(sourcePath);
  }

  return { candidates, excludedByRule };
}

export interface FilterSuppressedPathsInput {
  candidates: readonly string[];
  /** Newest `translation_items` row per source path for this link. */
  latestItemsByPath: ReadonlyMap<string, AutoTriggerLatestItemRow>;
  /** Current source `HEAD` commit. */
  sourceHead: string | null;
  /** `sourcePath → blob hash` at the current source `HEAD`. */
  headBlobHashes: ReadonlyMap<string, string>;
  /** Resolves a path's blob hash at an arbitrary commit (`null` when it did not exist). */
  getBlobHashAt: (commit: string, path: string) => Promise<string | null>;
}

export interface FilterSuppressedPathsResult {
  eligiblePaths: string[];
  suppressedPaths: string[];
}

/**
 * Anti-loop guard: a document whose last attempt was `cancelled` or `failed` is only retried once
 * its source content actually changed.
 *
 * - same commit as the cancel/fail → suppressed with zero Git calls;
 * - different commit but identical blob → suppressed (the commit touched other files);
 * - different blob → eligible again (a real source edit re-arms the automatic trigger).
 */
export async function filterSuppressedPaths(
  input: FilterSuppressedPathsInput,
): Promise<FilterSuppressedPathsResult> {
  const eligiblePaths: string[] = [];
  const suppressedPaths: string[] = [];

  for (const sourcePath of input.candidates) {
    const latest = input.latestItemsByPath.get(sourcePath);
    const isBlocking = latest !== undefined && (latest.status === 'cancelled' || latest.status === 'failed');
    if (!latest || !isBlocking) {
      eligiblePaths.push(sourcePath);
      continue;
    }

    // 1. Same commit as the previous attempt: nothing can have changed.
    if (input.sourceHead !== null && latest.sourceCommit === input.sourceHead) {
      suppressedPaths.push(sourcePath);
      continue;
    }

    // 2. A later commit that did not touch this file keeps the block in place.
    if (latest.sourceCommit) {
      const prevBlob = await input.getBlobHashAt(latest.sourceCommit, sourcePath);
      const currBlob = input.headBlobHashes.get(sourcePath) ?? null;
      if (prevBlob && currBlob && prevBlob === currBlob) {
        suppressedPaths.push(sourcePath);
        continue;
      }
    }

    eligiblePaths.push(sourcePath);
  }

  return { eligiblePaths, suppressedPaths };
}
