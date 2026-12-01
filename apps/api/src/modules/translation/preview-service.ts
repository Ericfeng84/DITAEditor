import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  extractTranslatableSegments,
  parseXml,
  planIncrementalTranslation,
  type AlignedTranslationSegment,
  type TranslatableSegment,
  type TranslationQaIssue,
} from '@dita/core';
import { and, eq } from 'drizzle-orm';
import type { DitaDatabase } from '../../db/client.js';
import {
  translationFileStates,
  translationItems,
  type TranslationFileStateRow,
  type TranslationItemRow,
  type TranslationLinkRow,
} from '../../db/schema.js';
import type { ApiMessageKey } from '../../i18n/messages.js';
import { httpError } from '../errors.js';
import type { GitCommitEntry, GitFileDiff, GitManager } from '../git/git-manager.js';
import type { LockService } from '../locks/lock-service.js';
import type { ManualRegistryService } from '../manuals/manual-registry-service.js';
import { readLinkRow } from './link-service.js';
import type { IncrementalSyncService } from './sync-service.js';
import {
  parseAiReviewReport,
  parseDitaOtItemReport,
  type TranslationAiReviewIssue,
  type TranslationDitaOtStatus,
  type TranslationFileChangeSummary,
  type TranslationFileKind,
  type TranslationFilePreviewPayload,
  type TranslationFileQualitySummary,
  type TranslationFileStateView,
  type TranslationFileStatus,
  type TranslationLockInfo,
  type TranslationPreviewSegment,
  type TranslationQaReport,
  type TranslationSourceChangeCommit,
  type TranslationSourceChangesPayload,
} from './types.js';

/** `nodeType` constant checks only — never `instanceof slimdom.*` (AGENTS.md §4.5). */
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_NODE = 4;

/** Bounded in-memory caches: no DB migration, and a restart only costs a re-read. */
const TITLE_CACHE_LIMIT = 2000;
const PLAN_CACHE_LIMIT = 2000;

/** Miss concurrency cap for one `enrichFileStates` batch, so a 500-file manual stays stable. */
const ENRICH_CONCURRENCY = 4;

/** Per-file commit timeline cap rendered by the quick-look inspector. */
const PREVIEW_COMMIT_LIMIT = 10;

const ERROR_SNIPPET_MAX = 240;
const METADATA_DIFF_MAX_LINES = 60;
const METADATA_DIFF_MAX_CHARS = 2000;

const XML_FILE_KINDS: ReadonlySet<TranslationFileKind> = new Set<TranslationFileKind>([
  'topic',
  'map',
  'keydef_map',
]);

/** Statuses whose change scale is structural rather than segment-level. */
const STRUCTURAL_FILE_STATUSES: ReadonlySet<string> = new Set([
  'source_renamed',
  'source_deleted',
  'outdated_metadata_only',
]);

/** Minimal structural view over slimdom nodes produced by `parseXml`. */
interface DomNodeLike {
  nodeType: number;
  localName?: string | null;
  tagName?: string | null;
  childNodes: ArrayLike<DomNodeLike>;
  data?: string | null;
}

interface ResolvedManualWorkDir {
  rootDir: string;
  workDir: string;
}

interface PreviewPlanStats {
  total: number;
  unchanged: number;
  modified: number;
  added: number;
  deleted: number;
  protected: number;
  structuralDivergence: boolean;
}

export interface TranslationPreviewServiceOptions {
  db: DitaDatabase;
  git: GitManager;
  registry: ManualRegistryService;
  locks: LockService;
  /** Owns the enriched file list; previews reuse it so `file` always matches `GET /files`. */
  sync: IncrementalSyncService;
}

/** Item rows already loaded by `listFileStates`, keyed by `sourcePath`. */
export interface TranslationPreviewEnrichmentContext {
  activeItemsByPath: ReadonlyMap<string, TranslationItemRow>;
  checkedInItemsByPath: ReadonlyMap<string, TranslationItemRow>;
}

function isElement(node: DomNodeLike): boolean {
  return node.nodeType === ELEMENT_NODE;
}

function localTagName(node: DomNodeLike): string {
  return (node.localName ?? node.tagName ?? '').trim();
}

function collectText(node: DomNodeLike): string {
  if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_NODE) {
    return node.data ?? '';
  }
  if (!isElement(node)) return '';
  let text = '';
  const children = node.childNodes;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (child) text += collectText(child);
  }
  return text;
}

/**
 * Extracts the first-level DITA `<title>` text of a document.
 *
 * Only the root's own element children are inspected (`<topic><title>`, `<map><title>`,
 * `<concept><title>` …), so a nested section/topic title never masquerades as the document title.
 * Any parse failure degrades to `null`: a preview must never fail because one file is broken.
 */
export function extractDitaTitle(xml: string): string | null {
  try {
    const parsed = parseXml(xml, { position: false });
    const root = parsed.document.documentElement as unknown as DomNodeLike | null;
    if (!root || !isElement(root)) return null;
    const children = root.childNodes;
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      if (!child || !isElement(child)) continue;
      if (localTagName(child) !== 'title') continue;
      const text = collectText(child).replace(/\s+/g, ' ').trim();
      return text.length > 0 ? text : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Parses a stored `qa_report_json` blob without trusting its shape. */
export function parseStoredQaReport(json: string | null): TranslationQaReport | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as {
      issues?: unknown;
      errorCount?: unknown;
      warningCount?: unknown;
      checkedSegments?: unknown;
    };
    const issues = Array.isArray(parsed.issues) ? (parsed.issues as TranslationQaIssue[]) : [];
    const errorCount =
      typeof parsed.errorCount === 'number'
        ? parsed.errorCount
        : issues.filter((issue) => issue.severity === 'error').length;
    const warningCount =
      typeof parsed.warningCount === 'number'
        ? parsed.warningCount
        : issues.filter((issue) => issue.severity === 'warning').length;
    return {
      issues,
      errorCount,
      warningCount,
      checkedSegments: typeof parsed.checkedSegments === 'number' ? parsed.checkedSegments : 0,
    };
  } catch {
    return null;
  }
}

/** Parses a stored `segments_json` blob, dropping records without an id. */
function parseStoredSegments(json: string | null): AlignedTranslationSegment[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is AlignedTranslationSegment => {
      if (!entry || typeof entry !== 'object') return false;
      const record = entry as Partial<AlignedTranslationSegment>;
      return typeof record.segmentId === 'string' && typeof record.currSourceXml === 'string';
    });
  } catch {
    return [];
  }
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function firstLine(value: string | null): string | null {
  if (!value) return null;
  const line = value.split('\n').find((entry) => entry.trim().length > 0) ?? '';
  const trimmed = line.trim();
  return trimmed ? truncate(trimmed, ERROR_SNIPPET_MAX) : null;
}

/**
 * Runs thunks with a bounded number in flight. Errors are swallowed per task on purpose: one
 * unreadable blob must degrade a single row, never the whole file list.
 */
async function runBatched(tasks: ReadonlyArray<() => Promise<void>>, limit: number): Promise<void> {
  if (tasks.length === 0) return;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const task = tasks[index];
      if (!task) return;
      await task().catch(() => undefined);
    }
  });
  await Promise.all(workers);
}

/** Minimal line diff excerpt for structural rows (`metadataDiff` on the wire). */
function buildMetadataExcerpt(diff: GitFileDiff): string | null {
  const oldLines = diff.oldText.length > 0 ? diff.oldText.split('\n') : [];
  const newLines = diff.newText.length > 0 ? diff.newText.split('\n') : [];
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start += 1;
  }
  let endOld = oldLines.length;
  let endNew = newLines.length;
  while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld -= 1;
    endNew -= 1;
  }
  const removed = oldLines.slice(start, endOld);
  const added = newLines.slice(start, endNew);
  if (removed.length === 0 && added.length === 0) return null;
  const lines: string[] = [
    `--- a/${diff.path}`,
    `+++ b/${diff.path}`,
    `@@ -${start + 1},${removed.length} +${start + 1},${added.length} @@`,
  ];
  for (const line of removed) {
    if (lines.length >= METADATA_DIFF_MAX_LINES) break;
    lines.push(`-${line}`);
  }
  for (const line of added) {
    if (lines.length >= METADATA_DIFF_MAX_LINES) break;
    lines.push(`+${line}`);
  }
  const truncated = removed.length + added.length + 3 > lines.length;
  if (truncated) lines.push('…');
  return truncate(lines.join('\n'), METADATA_DIFF_MAX_CHARS);
}

/**
 * Phase 20 — read-only preview, change insight and source-change aggregation.
 *
 * Strict Phase 13 reader: worktrees are resolved with `createIfMissing: false`, nothing is written
 * to the shared `workDir`, SQLite or Git. Everything expensive is memoized in-process against
 * immutable Git object ids (`blobHash`, `commit`), so a `GET /files` poll after a source change
 * only pays for the files whose content actually moved.
 */
export class TranslationPreviewService {
  private readonly db: DitaDatabase;
  private readonly git: GitManager;
  private readonly registry: ManualRegistryService;
  private readonly locks: LockService;
  private readonly sync: IncrementalSyncService;

  /** `<sourceBlobHash>` → document title (LRU, cap 2000). */
  private readonly titleCache = new Map<string, string | null>();
  /** `<commit>:<sourceBlobHash>:<targetBlobHash>` → S0→S1 plan stats (LRU, cap 2000). */
  private readonly planCache = new Map<string, PreviewPlanStats>();
  /** `untranslated:<sourceBlobHash>` → translatable segment count (LRU, cap 2000). */
  private readonly untranslatedCache = new Map<string, number>();

  constructor(options: TranslationPreviewServiceOptions) {
    this.db = options.db;
    this.git = options.git;
    this.registry = options.registry;
    this.locks = options.locks;
    this.sync = options.sync;
  }

  /* ----------------------------------------------------------------------- */
  /* Worktree resolution (never creates a ref, a branch or a worktree)        */
  /* ----------------------------------------------------------------------- */

  private async resolveWorkDir(
    manualId: string,
    branch: string | null,
    missingKey: ApiMessageKey,
  ): Promise<ResolvedManualWorkDir> {
    const row = await this.registry.requireRow(manualId).catch(() => {
      throw httpError(404, missingKey, { path: manualId });
    });
    const rootDir = path.resolve(row.rootDir);
    if (!existsSync(rootDir)) throw httpError(404, missingKey, { path: row.rootDir });
    if (!this.git.isRepository(rootDir)) return { rootDir, workDir: rootDir };
    const targetBranch = (branch ?? '').trim() || (await this.git.currentBranch(rootDir));
    const workDir = await this.git.ensureWorktree(rootDir, targetBranch, {
      createIfMissing: false,
    });
    return { rootDir, workDir };
  }

  private sourceWorkDir(link: TranslationLinkRow): Promise<ResolvedManualWorkDir> {
    return this.resolveWorkDir(link.sourceManualId, link.sourceBranch, 'translation.sourceManualMissing');
  }

  private targetWorkDir(link: TranslationLinkRow): Promise<ResolvedManualWorkDir> {
    return this.resolveWorkDir(link.targetManualId, link.targetBranch, 'translation.targetManualMissing');
  }

  /** `sourcePath → blobHash` of a worktree's HEAD tree (empty when the repo has no commits). */
  private async headTree(workDir: string): Promise<Map<string, string>> {
    const files = await this.git.listTreeFiles(workDir, 'HEAD');
    return new Map(files.map((file) => [file.path, file.blobHash]));
  }

  /* ----------------------------------------------------------------------- */
  /* Bounded caches                                                          */
  /* ----------------------------------------------------------------------- */

  private static remember<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): V {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
    return value;
  }

  private cachedTitle(blobHash: string): string | null | undefined {
    const cached = this.titleCache.get(blobHash);
    if (cached === undefined) return undefined;
    this.titleCache.delete(blobHash);
    this.titleCache.set(blobHash, cached);
    return cached;
  }

  private titleOfBlob(
    workDir: string,
    filePath: string,
    blobHash: string | null | undefined,
  ): Promise<string | null> {
    if (!blobHash) return Promise.resolve(null);
    const cached = this.cachedTitle(blobHash);
    if (cached !== undefined) return Promise.resolve(cached);
    return this.git
      .fileAtRevision(workDir, 'HEAD', filePath)
      .then((xml) => {
        const title = xml === null ? null : extractDitaTitle(xml);
        TranslationPreviewService.remember(
          this.titleCache,
          blobHash,
          title,
          TITLE_CACHE_LIMIT,
        );
        return title;
      })
      .catch(() => null);
  }

  /**
   * Title of the file as it stands at `HEAD`. Untranslated rows carry no `lastSourceBlobHash`, so
   * the hash is resolved from the HEAD tree — the cache key stays immutable either way.
   */
  private async titleOfWorking(
    workDir: string,
    filePath: string,
    blobHash: string | null | undefined,
  ): Promise<string | null> {
    const key = blobHash ?? (await this.headTree(workDir)).get(filePath) ?? null;
    return await this.titleOfBlob(workDir, filePath, key);
  }

  /* ----------------------------------------------------------------------- */
  /* List enrichment                                                         */
  /* ----------------------------------------------------------------------- */

  /** QA / AI review / DITA-OT projection of the newest workflow item (zero extra Git reads). */
  private qualitySummary(item: TranslationItemRow): TranslationFileQualitySummary {
    const qa = parseStoredQaReport(item.qaReportJson);
    const aiReview = parseAiReviewReport(item.aiReviewJson);
    const ditaOt = parseDitaOtItemReport(item.ditaOtReportJson);
    const aiReviewErrorCount = aiReview
      ? aiReview.issues.filter((issue) => issue.severity === 'error').length
      : 0;
    const aiReviewWarningCount = aiReview
      ? aiReview.issues.filter((issue) => issue.severity === 'warning').length
      : 0;
    const ditaOtStatus: TranslationDitaOtStatus | null = ditaOt?.status ?? null;
    return {
      qaErrorCount: qa?.errorCount ?? 0,
      qaWarningCount: qa?.warningCount ?? 0,
      qaRepairedCount: aiReview?.repairedSegments ?? 0,
      aiReviewVerdict: aiReview?.verdict ?? null,
      aiReviewErrorCount,
      aiReviewWarningCount,
      ditaOtStatus,
      ditaOtErrorCount: ditaOt?.errorCount ?? 0,
      ditaOtWarningCount: ditaOt?.warningCount ?? 0,
      hasFailure: (qa?.errorCount ?? 0) > 0 || aiReviewErrorCount > 0 || ditaOtStatus === 'failed',
      errorSnippet: firstLine(item.error),
    };
  }

  private translatedChangeSummary(item: TranslationItemRow): TranslationFileChangeSummary {
    return {
      kind: 'translated',
      totalSegments: item.reusedSegments + item.translatedSegments,
      reusedSegments: item.reusedSegments,
      translatedSegments: item.translatedSegments,
      modeUsed: item.modeUsed,
    };
  }

  /**
   * Projects titles, change scales and quality signals onto an already-loaded file list.
   *
   * `activeItemsByPath` / `checkedInItemsByPath` come straight from `listFileStates`, so a quality
   * card never costs a query. Only `outdated` / `untranslated` XML rows touch Git, and only on a
   * cache miss — keyed by immutable blob hashes so any source or target commit invalidates itself.
   */
  async enrichFileStates(
    link: TranslationLinkRow,
    files: readonly TranslationFileStateView[],
    items: TranslationPreviewEnrichmentContext,
  ): Promise<TranslationFileStateView[]> {
    if (files.length === 0) return [];
    const enriched: TranslationFileStateView[] = files.map((file) => ({ ...file }));

    let sourceWorkDir: string | null = null;
    let targetWorkDir: string | null = null;
    try {
      sourceWorkDir = (await this.sourceWorkDir(link)).workDir;
      targetWorkDir = (await this.targetWorkDir(link)).workDir;
    } catch {
      // A missing manual folder must not fail the ledger: rows keep paths and statuses only.
      sourceWorkDir = sourceWorkDir ?? null;
      targetWorkDir = targetWorkDir ?? null;
    }

    const sourceTree = sourceWorkDir ? await this.headTree(sourceWorkDir) : new Map<string, string>();
    const targetTree = targetWorkDir ? await this.headTree(targetWorkDir) : new Map<string, string>();

    const tasks: Array<() => Promise<void>> = [];

    for (const file of enriched) {
      const activeItem = items.activeItemsByPath.get(file.sourcePath) ?? null;
      const checkedInItem = items.checkedInItemsByPath.get(file.sourcePath) ?? null;
      const isXml = XML_FILE_KINDS.has(file.fileKind);

      // Historical QA / AI review / DITA-OT signals stay visible even after the source moved on,
      // so the quality card projects from the newest workflow item regardless of the change scale.
      const qualityItem = activeItem ?? checkedInItem;
      if (qualityItem) file.qualitySummary = this.qualitySummary(qualityItem);

      // Change scale is decided by *live* state first: an `outdated` row must show the real
      // S0 → S1 delta even when the path also owns a historical `checked_in` item (whose
      // `reused`/`translated` split describes the first check-in, not the current source).
      if (activeItem) {
        file.changeSummary = this.translatedChangeSummary(activeItem);
      } else if (STRUCTURAL_FILE_STATUSES.has(file.status) || file.fileKind === 'ditaval') {
        file.changeSummary = { kind: 'structural' };
      } else if (file.status === 'untranslated' && isXml) {
        const key = `untranslated:${sourceTree.get(file.sourcePath) ?? file.lastSourceBlobHash ?? ''}`;
        const cachedCount = this.untranslatedCache.get(key);
        if (cachedCount !== undefined) {
          file.changeSummary = { kind: 'untranslated', totalSegments: cachedCount };
        } else if (sourceWorkDir) {
          const workDir = sourceWorkDir;
          tasks.push(async () => {
            const xml = await this.git.fileAtRevision(workDir, 'HEAD', file.sourcePath);
            if (xml === null) return;
            const count = extractTranslatableSegments(xml).length;
            TranslationPreviewService.remember(
              this.untranslatedCache,
              key,
              count,
              PLAN_CACHE_LIMIT,
            );
            file.changeSummary = { kind: 'untranslated', totalSegments: count };
          });
        }
      } else if (file.status === 'outdated' && isXml) {
        const sourceHash = sourceTree.get(file.sourcePath) ?? file.lastSourceBlobHash;
        const targetHash = targetTree.get(file.targetPath) ?? file.lastTargetBlobHash;
        const key = `${file.lastSourceCommit ?? ''}:${sourceHash ?? ''}:${targetHash ?? ''}`;
        const cached = this.planCache.get(key);
        if (cached) {
          file.changeSummary = {
            kind: 'source_delta',
            totalSegments: cached.total,
            unchangedSegments: cached.unchanged,
            modifiedSegments: cached.modified,
            addedSegments: cached.added,
            deletedSegments: cached.deleted,
            structuralDivergence: cached.structuralDivergence,
          };
        } else if (sourceWorkDir) {
          const workDir = sourceWorkDir;
          const targetDir = targetWorkDir;
          const baseCommit = file.lastSourceCommit;
          tasks.push(async () => {
            const [s1, s0, t0] = await Promise.all([
              this.git.fileAtRevision(workDir, 'HEAD', file.sourcePath),
              baseCommit
                ? this.git.fileAtRevision(workDir, baseCommit, file.sourcePath)
                : Promise.resolve(null),
              targetDir
                ? this.git.fileAtRevision(targetDir, 'HEAD', file.targetPath)
                : Promise.resolve(null),
            ]);
            if (s1 === null) return;
            const plan = planIncrementalTranslation({
              prevSourceXml: s0,
              currSourceXml: s1,
              prevTargetXml: t0,
            });
            const stats: PreviewPlanStats = {
              total: plan.stats.total,
              unchanged: plan.stats.unchanged,
              modified: plan.stats.modified,
              added: plan.stats.added,
              deleted: plan.stats.deleted,
              protected: plan.stats.protected,
              structuralDivergence: plan.structuralDivergence,
            };
            TranslationPreviewService.remember(this.planCache, key, stats, PLAN_CACHE_LIMIT);
            file.changeSummary = {
              kind: 'source_delta',
              totalSegments: stats.total,
              unchangedSegments: stats.unchanged,
              modifiedSegments: stats.modified,
              addedSegments: stats.added,
              deletedSegments: stats.deleted,
              structuralDivergence: stats.structuralDivergence,
            };
          });
        }
      } else if (checkedInItem) {
        // Last resort: no live delta applies, so the historical check-in is the truthful scale.
        file.changeSummary = this.translatedChangeSummary(checkedInItem);
      }

      if (isXml && sourceWorkDir) {
        const workDir = sourceWorkDir;
        const blobHash = sourceTree.get(file.sourcePath) ?? file.lastSourceBlobHash;
        const cached = blobHash ? this.cachedTitle(blobHash) : undefined;
        if (cached !== undefined) {
          file.sourceTitle = cached;
        } else if (blobHash) {
          tasks.push(async () => {
            const title = await this.git
              .fileAtRevision(workDir, 'HEAD', file.sourcePath)
              .then((xml) => (xml === null ? null : extractDitaTitle(xml)))
              .catch(() => null);
            TranslationPreviewService.remember(this.titleCache, blobHash, title, TITLE_CACHE_LIMIT);
            file.sourceTitle = title;
          });
        }
      }
    }

    await runBatched(tasks, ENRICH_CONCURRENCY);
    return enriched;
  }

  /* ----------------------------------------------------------------------- */
  /* Single-file preview                                                     */
  /* ----------------------------------------------------------------------- */

  private loadItemRow(itemId: string): TranslationItemRow | null {
    const row = this.db
      .select()
      .from(translationItems)
      .where(eq(translationItems.id, itemId))
      .limit(1)
      .get();
    return row ?? null;
  }

  private loadFileRow(linkId: string, sourcePath: string): TranslationFileStateRow | null {
    const row = this.db
      .select()
      .from(translationFileStates)
      .where(
        and(
          eq(translationFileStates.linkId, linkId),
          eq(translationFileStates.sourcePath, sourcePath),
        ),
      )
      .limit(1)
      .get();
    return row ?? null;
  }

  /** Phase 13 target lock projection (`null` when nothing is checked out). */
  private toLock(
    targetRootDir: string | null,
    link: TranslationLinkRow,
    targetPath: string,
    currentUserId: string | null,
  ): TranslationLockInfo | null {
    if (!targetRootDir) return null;
    try {
      const projectId = this.locks.projectIdForManual(targetRootDir, link.targetManualId);
      const lock = this.locks.find(projectId, link.targetBranch, targetPath);
      if (!lock) return null;
      return {
        userId: lock.userId,
        userName: lock.userName,
        lockedAt: lock.lockedAt,
        updatedAt: lock.updatedAt,
        isMine: Boolean(currentUserId && lock.userId === currentUserId),
      };
    } catch {
      return null;
    }
  }

  private toPreviewSegment(
    segment: AlignedTranslationSegment,
    qaBySegment: ReadonlyMap<string, TranslationQaIssue[]>,
    aiBySegment: ReadonlyMap<string, TranslationAiReviewIssue[]>,
    target: { xml: string | null; text: string | null },
  ): TranslationPreviewSegment {
    return {
      segmentId: segment.segmentId,
      elementTag: segment.elementTag,
      elementId: segment.elementId || null,
      structuralPath: segment.structuralPath,
      changeKind: segment.changeKind,
      protected: segment.protected,
      protectedReason: segment.protectedReason ?? null,
      attributeName: segment.attributeName ?? null,
      prevSourceXml: segment.prevSourceXml ?? null,
      prevSourceText: segment.prevSourceText ?? null,
      currSourceXml: segment.currSourceXml,
      currSourceText: segment.currSourceText,
      targetXml: target.xml,
      targetText: target.text,
      qaIssues: qaBySegment.get(segment.segmentId) ?? [],
      aiIssues: aiBySegment.get(segment.segmentId) ?? [],
    };
  }

  private static groupBySegment<T extends { segmentId?: string | undefined }>(
    issues: readonly T[],
  ): Map<string, T[]> {
    const buckets = new Map<string, T[]>();
    for (const issue of issues) {
      if (!issue.segmentId) continue;
      const bucket = buckets.get(issue.segmentId) ?? [];
      bucket.push(issue);
      buckets.set(issue.segmentId, bucket);
    }
    return buckets;
  }

  /**
   * Read-only quick-look payload for one tracked file.
   *
   * Covers the six inspector modes. `file` is taken from the enriched list so the row and the
   * inspector can never disagree about status, title or quality; only JSON blobs of the newest
   * workflow item are read here, and no write of any kind happens on the Phase 13 boundary.
   */
  async getFilePreview(
    linkId: string,
    sourcePath: string,
    currentUserId: string | null = null,
  ): Promise<TranslationFilePreviewPayload> {
    const link = readLinkRow(this.db, linkId);
    const normalized = sourcePath.replace(/\\/g, '/').trim();
    if (!normalized) throw httpError(400, 'translation.invalidPath', { path: sourcePath });

    const files = await this.sync.listFileStates(linkId, {}, currentUserId ?? undefined);
    const file = files.find((entry) => entry.sourcePath === normalized);
    if (!file) throw httpError(404, 'translation.fileNotFound', { path: normalized });

    const source = await this.sourceWorkDir(link);
    const target = await this.targetWorkDir(link).catch(() => null);

    const itemId = file.activeItem?.id ?? file.checkedInItem?.id ?? null;
    const item = itemId ? this.loadItemRow(itemId) : null;

    const qaReport = item ? parseStoredQaReport(item.qaReportJson) : null;
    const aiReview = item ? parseAiReviewReport(item.aiReviewJson) : null;
    const ditaOtReport = item ? parseDitaOtItemReport(item.ditaOtReportJson) : null;
    const qaBySegment = TranslationPreviewService.groupBySegment(qaReport?.issues ?? []);
    const aiBySegment = TranslationPreviewService.groupBySegment(aiReview?.issues ?? []);

    const isXml = XML_FILE_KINDS.has(file.fileKind);
    const lock = this.toLock(target?.rootDir ?? null, link, file.targetPath, currentUserId);

    const sourceTitle = isXml
      ? await this.titleOfWorking(source.workDir, file.sourcePath, file.lastSourceBlobHash)
      : null;
    const targetTitle =
      isXml && target
        ? await this.titleOfWorking(target.workDir, file.targetPath, file.lastTargetBlobHash)
        : null;

    const payload: TranslationFilePreviewPayload = {
      file,
      mode: 'structural',
      sourceTitle,
      targetTitle,
      changeStats: {
        total: 0,
        unchanged: 0,
        modified: 0,
        added: 0,
        deleted: 0,
        protected: 0,
        reused: 0,
        translated: 0,
      },
      segments: [],
      deletedSegments: [],
      commits: [],
      qaReport,
      aiReview,
      ditaOtReport,
      lock,
    };

    // Routing is live-state first: a historical `checked_in` item must never mask an `outdated`
    // row, or the inspector would replay the first check-in's 100%-added segments instead of the
    // real S0 → S1 delta. `item`/`qaBySegment`/`aiBySegment` still describe the newest workflow
    // item, but they are only *attached* to segments in the item modes.
    if (item && file.activeItem) {
      return await this.buildItemPreview(payload, 'active_item', item, source.workDir, file, qaBySegment, aiBySegment);
    }

    // Image rows next: segment stats are meaningless for a binary asset.
    if (file.fileKind === 'asset') {
      return await this.buildAssetPreview(payload, link, source.workDir, target?.workDir ?? null, currentUserId);
    }

    if (file.status === 'outdated' && isXml) {
      // The stored segment ids belong to the checked-in revision, so attaching their QA/AI issues
      // to the delta's fresh ids would mislabel segments: reset only the per-segment buckets and
      // keep the report summaries in the payload as the historical record.
      return await this.buildSourceDeltaPreview(
        payload,
        source.workDir,
        target?.workDir ?? null,
        file,
        new Map(),
        new Map(),
      );
    }

    if (file.status === 'untranslated' && isXml) {
      return await this.buildUntranslatedPreview(payload, source.workDir, file);
    }

    if (STRUCTURAL_FILE_STATUSES.has(file.status) || file.fileKind === 'ditaval') {
      return await this.buildStructuralPreview(payload, source.workDir, file);
    }

    if (item && file.checkedInItem) {
      return await this.buildItemPreview(payload, 'checked_in_item', item, source.workDir, file, qaBySegment, aiBySegment);
    }

    return await this.buildStructuralPreview(payload, source.workDir, file);
  }

  private async buildItemPreview(
    payload: TranslationFilePreviewPayload,
    mode: 'active_item' | 'checked_in_item',
    item: TranslationItemRow,
    sourceWorkDir: string,
    file: TranslationFileStateView,
    qaBySegment: ReadonlyMap<string, TranslationQaIssue[]>,
    aiBySegment: ReadonlyMap<string, TranslationAiReviewIssue[]>,
  ): Promise<TranslationFilePreviewPayload> {
    const stored = parseStoredSegments(item.segmentsJson);
    const segments = stored.map((segment) =>
      this.toPreviewSegment(segment, qaBySegment, aiBySegment, {
        xml: segment.proposedTargetXml ?? segment.prevTargetXml ?? null,
        text: segment.proposedTargetText ?? segment.prevTargetText ?? null,
      }),
    );
    const stats = {
      total: segments.length,
      unchanged: segments.filter((segment) => segment.changeKind === 'unchanged').length,
      modified: segments.filter((segment) => segment.changeKind === 'modified').length,
      added: segments.filter((segment) => segment.changeKind === 'added').length,
      deleted: 0,
      protected: segments.filter((segment) => segment.changeKind === 'protected').length,
      reused: item.reusedSegments,
      translated: item.translatedSegments,
    };
    const from =
      item.prevSourceCommit && item.prevSourceCommit !== item.sourceCommit
        ? item.prevSourceCommit
        : undefined;
    const commits = await this.git.logRange(sourceWorkDir, {
      ...(from ? { from } : {}),
      to: item.sourceCommit ?? 'HEAD',
      path: file.sourcePath,
      limit: PREVIEW_COMMIT_LIMIT,
    });
    return {
      ...payload,
      mode,
      changeStats: stats,
      segments,
      deletedSegments: [],
      commits,
    };
  }

  private async buildSourceDeltaPreview(
    payload: TranslationFilePreviewPayload,
    sourceWorkDir: string,
    targetWorkDir: string | null,
    file: TranslationFileStateView,
    qaBySegment: ReadonlyMap<string, TranslationQaIssue[]>,
    aiBySegment: ReadonlyMap<string, TranslationAiReviewIssue[]>,
  ): Promise<TranslationFilePreviewPayload> {
    const [s1, s0, t0, commits] = await Promise.all([
      this.git.fileAtRevision(sourceWorkDir, 'HEAD', file.sourcePath),
      file.lastSourceCommit
        ? this.git.fileAtRevision(sourceWorkDir, file.lastSourceCommit, file.sourcePath)
        : Promise.resolve(null),
      targetWorkDir
        ? this.git.fileAtRevision(targetWorkDir, 'HEAD', file.targetPath)
        : Promise.resolve(null),
      this.git.logRange(sourceWorkDir, {
        ...(file.lastSourceCommit ? { from: file.lastSourceCommit } : {}),
        to: 'HEAD',
        path: file.sourcePath,
        limit: PREVIEW_COMMIT_LIMIT,
      }),
    ]);
    if (s1 === null) throw httpError(404, 'translation.sourceMissing', { path: file.sourcePath });

    const plan = planIncrementalTranslation({
      prevSourceXml: s0,
      currSourceXml: s1,
      prevTargetXml: t0,
    });
    const segments: TranslationPreviewSegment[] = plan.segments.map((segment) =>
      this.toPreviewSegment(segment, qaBySegment, aiBySegment, {
        xml: segment.prevTargetXml ?? segment.proposedTargetXml ?? null,
        text: segment.prevTargetText ?? segment.proposedTargetText ?? null,
      }),
    );
    return {
      ...payload,
      mode: 'source_delta',
      changeStats: {
        total: plan.stats.total,
        unchanged: plan.stats.unchanged,
        modified: plan.stats.modified,
        added: plan.stats.added,
        deleted: plan.stats.deleted,
        protected: plan.stats.protected,
        reused: 0,
        translated: 0,
      },
      segments,
      deletedSegments: plan.deletedSegments,
      commits,
    };
  }

  private async buildUntranslatedPreview(
    payload: TranslationFilePreviewPayload,
    sourceWorkDir: string,
    file: TranslationFileStateView,
  ): Promise<TranslationFilePreviewPayload> {
    const [xml, commits] = await Promise.all([
      this.git.fileAtRevision(sourceWorkDir, 'HEAD', file.sourcePath),
      this.git.logRange(sourceWorkDir, {
        path: file.sourcePath,
        limit: PREVIEW_COMMIT_LIMIT,
      }),
    ]);
    if (xml === null) throw httpError(404, 'translation.sourceMissing', { path: file.sourcePath });

    const translatable: TranslatableSegment[] = extractTranslatableSegments(xml);
    const segments: TranslationPreviewSegment[] = translatable.map((segment) => ({
      segmentId: segment.segmentId,
      elementTag: segment.elementTag,
      elementId: segment.elementId || null,
      structuralPath: segment.structuralPath,
      changeKind: 'added',
      protected: segment.protected,
      protectedReason: segment.protectedReason ?? null,
      attributeName: segment.attributeName ?? null,
      prevSourceXml: null,
      prevSourceText: null,
      currSourceXml: segment.sourceXml,
      currSourceText: segment.plainText,
      targetXml: null,
      targetText: null,
      qaIssues: [],
      aiIssues: [],
    }));
    const protectedCount = segments.filter((segment) => segment.protected).length;
    return {
      ...payload,
      mode: 'untranslated',
      changeStats: {
        total: segments.length,
        unchanged: 0,
        modified: 0,
        added: segments.length - protectedCount,
        deleted: 0,
        protected: protectedCount,
        reused: 0,
        translated: 0,
      },
      segments,
      deletedSegments: [],
      commits,
    };
  }

  private async buildAssetPreview(
    payload: TranslationFilePreviewPayload,
    link: TranslationLinkRow,
    sourceWorkDir: string,
    targetWorkDir: string | null,
    currentUserId: string | null,
  ): Promise<TranslationFilePreviewPayload> {
    const file = payload.file;
    const [sourceBuffer, targetBuffer, commits] = await Promise.all([
      this.git.fileBufferAtRevision(sourceWorkDir, 'HEAD', file.sourcePath),
      targetWorkDir
        ? this.git.fileBufferAtRevision(targetWorkDir, 'HEAD', file.targetPath)
        : Promise.resolve(null),
      this.git.logRange(sourceWorkDir, { path: file.sourcePath, limit: PREVIEW_COMMIT_LIMIT }),
    ]);

    const assetUrl = (manualId: string, branch: string, filePath: string): string => {
      const params = new URLSearchParams({
        manualId,
        branch,
        path: filePath,
      });
      // Owner-scoped on purpose: a personal draft image must never render for a colleague.
      if (currentUserId) params.set('userId', currentUserId);
      return `/api/assets/raw?${params.toString()}`;
    };

    return {
      ...payload,
      mode: 'asset',
      assetPreview: {
        sourceUrl: assetUrl(link.sourceManualId, link.sourceBranch, file.sourcePath),
        targetUrl: targetBuffer
          ? assetUrl(link.targetManualId, link.targetBranch, file.targetPath)
          : null,
        sourceBytes: sourceBuffer?.length ?? null,
        targetBytes: targetBuffer?.length ?? null,
        localizedOverride: file.localizedAssetOverride,
        isSvg: /\.svg$/i.test(file.sourcePath),
      },
      commits,
    };
  }

  private async buildStructuralPreview(
    payload: TranslationFilePreviewPayload,
    sourceWorkDir: string,
    file: TranslationFileStateView,
  ): Promise<TranslationFilePreviewPayload> {
    const pathForLog = file.renamedFromPath ?? file.sourcePath;
    const [commits, plainCommits, diff] = await Promise.all([
      file.renamedFromPath
        ? this.git.logRange(sourceWorkDir, { path: file.sourcePath, limit: PREVIEW_COMMIT_LIMIT })
        : Promise.resolve<GitCommitEntry[]>([]),
      this.git.logRange(sourceWorkDir, { path: pathForLog, limit: PREVIEW_COMMIT_LIMIT }),
      file.status === 'source_renamed'
        ? Promise.resolve<GitFileDiff | null>(null)
        : this.git.diffFile(
            sourceWorkDir,
            file.sourcePath,
            file.lastSourceCommit ?? undefined,
            'HEAD',
          ),
    ]);

    // A rename touches both paths: merge the two timelines newest-first without duplicates.
    const seen = new Set<string>();
    const merged = [...commits, ...plainCommits]
      .filter((entry) => {
        if (seen.has(entry.hash)) return false;
        seen.add(entry.hash);
        return true;
      })
      .sort((left, right) => (left.date < right.date ? 1 : left.date > right.date ? -1 : 0));

    let metadataDiff: string | null = null;
    if (file.status === 'source_renamed' && file.renamedFromPath) {
      metadataDiff = `--- a/${file.renamedFromPath}\n+++ b/${file.sourcePath}\n@@ renamed @@`;
    } else if (diff) {
      metadataDiff = buildMetadataExcerpt(diff);
    }

    return {
      ...payload,
      mode: 'structural',
      metadataDiff,
      commits: merged.slice(0, PREVIEW_COMMIT_LIMIT),
    };
  }

  /* ----------------------------------------------------------------------- */
  /* Source-change aggregation                                               */
  /* ----------------------------------------------------------------------- */

  /**
   * Baseline commit for the source-change timeline.
   *
   * The link's scan watermark wins; a link that was never scanned falls back to the *earliest*
   * `lastSourceCommit` among its non-`synced` rows (the least-progressed file is the only base that
   * cannot replay history). With several candidates the oldest is picked by commit distance to HEAD.
   */
  private async resolveBaseCommit(
    workDir: string,
    link: TranslationLinkRow,
    rows: readonly TranslationFileStateRow[],
  ): Promise<string | null> {
    const scanned = link.lastScannedSourceCommit?.trim();
    if (scanned) return scanned;
    const candidates = [
      ...new Set(
        rows
          .filter((row) => row.status !== 'synced' && row.lastSourceCommit)
          .map((row) => row.lastSourceCommit as string),
      ),
    ];
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0] ?? null;
    let best: string | null = null;
    let bestAhead = -1;
    for (const candidate of candidates) {
      const ahead = await this.git.countCommitsBetween(workDir, candidate, 'HEAD');
      if (ahead > bestAhead) {
        best = candidate;
        bestAhead = ahead;
      }
    }
    return best;
  }

  /** Number shown on the masthead's "source commits ahead" pill (`0` when unknowable). */
  async countSourceChangesAhead(link: TranslationLinkRow): Promise<number> {
    try {
      const workDir = (await this.sourceWorkDir(link)).workDir;
      const rows = this.db
        .select()
        .from(translationFileStates)
        .where(eq(translationFileStates.linkId, link.id))
        .all();
      const base = await this.resolveBaseCommit(workDir, link, rows);
      if (!base) return 0;
      return await this.git.countCommitsBetween(workDir, base, 'HEAD');
    } catch {
      return 0;
    }
  }

  /**
   * Source commits since the baseline plus the tracked files each one touched.
   *
   * Renames are expanded with `git diff -M` so an affected row is reported by its *current* source
   * path; untracked files are dropped, because the drawer exists to jump into the file ledger.
   */
  async getSourceChanges(linkId: string, limit = 20): Promise<TranslationSourceChangesPayload> {
    const link = readLinkRow(this.db, linkId);
    const bounded = Math.min(Math.max(Number.isFinite(limit) ? Math.trunc(limit) : 20, 1), 50);
    const rows = this.db
      .select()
      .from(translationFileStates)
      .where(eq(translationFileStates.linkId, linkId))
      .all();
    const workDir = (await this.sourceWorkDir(link)).workDir;
    const sourceHead = await this.git.headCommit(workDir);
    const baseCommit = await this.resolveBaseCommit(workDir, link, rows);
    const commitsAhead = baseCommit
      ? await this.git.countCommitsBetween(workDir, baseCommit, 'HEAD')
      : 0;

    const byPath = new Map<string, TranslationFileStateRow>();
    for (const row of rows) {
      byPath.set(row.sourcePath, row);
      if (row.renamedFromPath) byPath.set(row.renamedFromPath, row);
    }

    const entries = await this.git.logRange(workDir, {
      ...(baseCommit ? { from: baseCommit } : {}),
      to: 'HEAD',
      limit: bounded,
    });

    const commits: TranslationSourceChangeCommit[] = [];
    for (const entry of entries) {
      const nameStatus = await this.git.diffNameStatusBetween(
        workDir,
        `${entry.hash}^`,
        entry.hash,
      );
      const changes: Array<{ status: 'A' | 'M' | 'D' | 'R' | 'C'; path: string; oldPath?: string }> =
        nameStatus.length > 0
          ? nameStatus
          : (await this.git.commitChangedFiles(workDir, entry.hash)).map((changed) => ({
              status: 'A' as const,
              path: changed,
            }));
      const affectedFiles: TranslationSourceChangeCommit['affectedFiles'] = [];
      for (const change of changes) {
        const row = byPath.get(change.path) ?? (change.oldPath ? byPath.get(change.oldPath) : undefined);
        if (!row) continue;
        const changeType = change.status === 'C' ? 'A' : change.status;
        affectedFiles.push({
          path: row.sourcePath,
          changeType,
          fileKind: row.fileKind as TranslationFileKind,
          translationStatus: row.status as TranslationFileStatus,
        });
      }
      commits.push({
        hash: entry.hash,
        shortHash: entry.shortHash,
        authorName: entry.authorName,
        date: entry.date,
        message: entry.message,
        affectedFiles,
      });
    }

    return {
      linkId,
      sourceBranch: link.sourceBranch,
      sourceHead,
      baseCommit,
      commitsAhead,
      commits,
    };
  }
}
