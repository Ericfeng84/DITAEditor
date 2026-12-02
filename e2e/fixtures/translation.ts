/**
 * Translation-specific API helpers (Phase 10/11 + 16 surface).
 *
 * Review, queue and check-in are all driven through the real HTTP API so a spec can set up a
 * bilingual pair in a couple of calls and then spend its time on the UI it actually tests. The
 * shapes below are the subset of `apps/web/src/services/translation-api.ts` the specs read.
 */
import { E2E_USERS, type E2eApi, type E2eServer, type E2EUserId } from './server-fixture';

export interface TranslationLinkView {
  id: string;
  sourceManualId: string;
  sourceBranch: string;
  sourceLang: string;
  targetManualId: string;
  targetBranch: string;
  targetLang: string;
  options: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  counts?: TranslationFileCounts;
}

export interface TranslationFileCounts {
  total: number;
  synced: number;
  outdated: number;
  untranslated: number;
  inQueue: number;
  inReview: number;
  draftReady: number;
  metadataOnly: number;
  sourceDeleted: number;
  sourceRenamed: number;
  progressPercent: number;
}

export interface TranslationFileStateView {
  id: string;
  linkId: string;
  sourcePath: string;
  targetPath: string;
  fileKind: string;
  status: string;
  lastSourceCommit: string | null;
  lastTargetCommit: string | null;
  needsHumanReview: boolean;
  updatedAt: string;
  activeItem: { id: string; jobId: string; status: string; reviewerId: string | null } | null;
  checkedInItem?: { id: string; status: string } | null;
  draftOwner?: { userId: string; userName: string } | null;
  reviewer: { userId: string; userName: string } | null;
  sourceTitle?: string | null;
}

export interface TranslationJobItemView {
  id: string;
  jobId: string;
  linkId: string;
  sourcePath: string;
  targetPath: string;
  status: string;
  sourceCommit: string | null;
  translatedSegments: number;
  retryCount: number;
  error: string | null;
  reviewerId: string | null;
  qaErrorCount: number;
  qaWarningCount: number;
}

export interface TranslationJobView {
  id: string;
  linkId: string;
  userId: string;
  mode: string;
  status: string;
  sourceCommit: string | null;
  totalItems: number;
  completedItems: number;
  failedItems: number;
}

export interface TranslationJobSnapshot {
  job: TranslationJobView;
  items: TranslationJobItemView[];
}

export interface TranslationSegmentReviewView {
  id: string;
  segmentId: string;
  sourceXml: string;
  targetXml: string;
  proposedTargetXml: string;
  status: string;
  protected: boolean;
  qa: { errorCount: number; warningCount: number } | null;
}

export interface TranslationReviewPayload {
  link: TranslationLinkView;
  item: {
    id: string;
    linkId: string;
    status: string;
    sourcePath: string;
    targetPath: string;
    reviewerId: string | null;
    sourceCommit: string | null;
  };
  segments: TranslationSegmentReviewView[];
  /** current source (S1), previous source (S0) and the current target baseline (T0) */
  sourceXml: string;
  prevSourceXml: string | null;
  targetBaselineXml: string | null;
  /** the assembled target proposal the reviewer edits (full topic XML) */
  proposedXml: string;
}

export interface CreateLinkInput {
  sourceManualId: string;
  sourceBranch?: string;
  sourceLang?: string;
  targetLang: string;
  targetManualId?: string;
  targetManualName?: string;
  targetBranch?: string;
  createTargetManual?: boolean;
  options?: {
    glossaryIds?: string[];
    aiReviewEnabled?: boolean;
    ditaOtStrictEnabled?: boolean;
    maxQaRepairRounds?: number;
    segmentReuse?: boolean;
    qaStrict?: boolean;
  };
}

/** `POST /api/translation/links` — creates the target edition (Git-initialised) and the link row. */
export async function createTranslationLink(
  api: E2eApi,
  input: CreateLinkInput,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<TranslationLinkView> {
  const response = await api.post<{ link: TranslationLinkView }>('/api/translation/links', input, {
    user: userId,
  });
  return response.link;
}

/** `POST /api/translation/links/:id/scan` — tracks every source topic/map (+ renames, deletions). */
export async function scanTranslationLink(
  api: E2eApi,
  linkId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<{ summary: Record<string, unknown>; counts?: TranslationFileCounts }> {
  return api.post(`/api/translation/links/${encodeURIComponent(linkId)}/scan`, {}, { user: userId });
}

/** `GET /api/translation/links/:id/files` */
export async function listTranslationFiles(
  api: E2eApi,
  linkId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<{ files: TranslationFileStateView[]; counts: TranslationFileCounts }> {
  return api.get(
    `/api/translation/links/${encodeURIComponent(linkId)}/files`,
    { user: userId },
  );
}

/** `PATCH /api/translation/links/:id/reviewer` — file-level (soft) reviewer assignment. */
export async function assignLinkReviewer(
  api: E2eApi,
  linkId: string,
  paths: string[],
  reviewerId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<unknown> {
  return api.patch(
    `/api/translation/links/${encodeURIComponent(linkId)}/reviewer`,
    { paths, reviewerId },
    { user: userId },
  );
}

/** `POST /api/translation/jobs` — enqueues a real translation job for the given source paths. */
export async function enqueueTranslationJob(
  api: E2eApi,
  input: { linkId: string; paths: string[]; mode?: string; reviewerId?: string },
  userId: E2EUserId = E2E_USERS.admin,
): Promise<TranslationJobSnapshot> {
  return api.post<TranslationJobSnapshot>(
    '/api/translation/jobs',
    {
      linkId: input.linkId,
      paths: input.paths,
      ...(input.mode === undefined ? {} : { mode: input.mode }),
      ...(input.reviewerId === undefined ? {} : { reviewerId: input.reviewerId }),
    },
    { user: userId },
  );
}

export async function fetchTranslationJob(
  api: E2eApi,
  jobId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<TranslationJobSnapshot> {
  return api.get<TranslationJobSnapshot>(`/api/translation/jobs/${encodeURIComponent(jobId)}`, {
    user: userId,
  });
}

export const TERMINAL_JOB_STATUSES = [
  'completed',
  'completed_with_errors',
  'failed',
  'cancelled',
] as const;

/** Polls a job until it reaches a terminal status; throws with the item errors on failure. */
export async function waitForTranslationJob(
  api: E2eApi,
  jobId: string,
  options: { timeoutMs?: number; userId?: E2EUserId; pollMs?: number } = {},
): Promise<TranslationJobSnapshot> {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const pollMs = options.pollMs ?? 1_000;
  const deadline = Date.now() + timeoutMs;
  let last: TranslationJobSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await fetchTranslationJob(api, jobId, options.userId ?? E2E_USERS.admin);
    if ((TERMINAL_JOB_STATUSES as readonly string[]).includes(last.job.status)) return last;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  const detail = last
    ? `${last.job.status} (${last.job.completedItems}/${last.job.totalItems} items)`
    : 'no snapshot';
  throw new Error(`[e2e] translation job ${jobId} did not finish within ${timeoutMs}ms: ${detail}`);
}

/** `GET /api/translation/items/:id/review` — the payload `BilingualReviewPage` renders. */
export async function fetchTranslationReview(
  api: E2eApi,
  itemId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<TranslationReviewPayload> {
  return api.get<TranslationReviewPayload>(
    `/api/translation/items/${encodeURIComponent(itemId)}/review`,
    { user: userId },
  );
}

/** `POST /api/translation/links/:id/batch-checkin` — commits the draft into the target branch. */
export async function batchCheckinTranslation(
  api: E2eApi,
  linkId: string,
  input: { itemIds: string[]; message: string },
  userId: E2EUserId = E2E_USERS.admin,
): Promise<unknown> {
  return api.post(
    `/api/translation/links/${encodeURIComponent(linkId)}/batch-checkin`,
    input,
    { user: userId },
  );
}

/** Applies the reviewed draft into the caller's Phase 13 overlay (required before check-in). */
export async function applyTranslationDraft(
  api: E2eApi,
  itemId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<unknown> {
  return api.post(
    `/api/translation/items/${encodeURIComponent(itemId)}/apply-draft`,
    {},
    { user: userId },
  );
}

export interface GlossaryView {
  id: string;
  name: string;
  scope: 'global' | 'manual';
  manualId: string | null;
  sourceLang: string;
  enabled?: boolean;
}

export interface GlossaryTermView {
  id: string;
  glossaryId: string;
  sourceTerm: string;
  synonyms: string[];
  translations: Array<{ targetLang: string; targetTerm: string }>;
}

/** `POST /api/glossaries` */
export async function createGlossary(
  api: E2eApi,
  input: {
    name: string;
    sourceLang: string;
    scope?: 'global' | 'manual';
    manualId?: string;
    description?: string;
  },
  userId: E2EUserId = E2E_USERS.admin,
): Promise<GlossaryView> {
  const response = await api.post<{ glossary: GlossaryView }>('/api/glossaries', input, {
    user: userId,
  });
  return response.glossary;
}

/** `POST /api/glossaries/:id/terms` */
export async function createGlossaryTerm(
  api: E2eApi,
  glossaryId: string,
  input: {
    sourceTerm: string;
    synonyms?: string[];
    translations: Array<{ targetLang: string; targetTerm: string }>;
  },
  userId: E2EUserId = E2E_USERS.admin,
): Promise<GlossaryTermView> {
  const response = await api.post<{ term: GlossaryTermView }>(
    `/api/glossaries/${encodeURIComponent(glossaryId)}/terms`,
    input,
    { user: userId },
  );
  return response.term;
}

/** `GET /api/glossaries?scope=global` — every glossary the workbench would show on `/glossaries`. */
export async function listGlossaries(
  api: E2eApi,
  filter: { scope?: 'global' | 'manual'; manualId?: string } = {},
  userId: E2EUserId = E2E_USERS.admin,
): Promise<GlossaryView[]> {
  const params = new URLSearchParams();
  if (filter.scope) params.set('scope', filter.scope);
  if (filter.manualId) params.set('manualId', filter.manualId);
  const query = params.toString();
  const response = await api.get<{ glossaries: GlossaryView[] }>(
    `/api/glossaries${query ? `?${query}` : ''}`,
    { user: userId },
  );
  return response.glossaries;
}

/** `GET /api/glossaries/:id/terms` */
export async function listGlossaryTerms(
  api: E2eApi,
  glossaryId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<GlossaryTermView[]> {
  const response = await api.get<{ terms: GlossaryTermView[] }>(
    `/api/glossaries/${encodeURIComponent(glossaryId)}/terms`,
    { user: userId },
  );
  return response.terms;
}

/**
 * `GET /api/translation/links?manualId=` — plus client-side `sourceManualId` / `targetManualId` narrowing.
 *
 * The route only knows `manualId` (it expands to the whole connected family) and `branch`; sending
 * `sourceManualId` was silently ignored by the zod query schema, so the server answered with *every*
 * link of *every* manual and a `toHaveLength(1)` assertion became "however many specs ran in
 * parallel" — a leaked `stage3-translate-*` link from another worker failed spec 11.
 */
export async function listTranslationLinks(
  api: E2eApi,
  filter: { sourceManualId?: string; targetManualId?: string; manualId?: string } = {},
  userId: E2EUserId = E2E_USERS.admin,
): Promise<TranslationLinkView[]> {
  const familyManualId = filter.manualId ?? filter.sourceManualId ?? filter.targetManualId;
  const query = familyManualId
    ? `?${new URLSearchParams({ manualId: familyManualId }).toString()}`
    : '';
  const response = await api.get<{ links: TranslationLinkView[] }>(
    `/api/translation/links${query}`,
    { user: userId },
  );
  return response.links.filter(
    (link) =>
      (!filter.sourceManualId || link.sourceManualId === filter.sourceManualId) &&
      (!filter.targetManualId || link.targetManualId === filter.targetManualId),
  );
}

/** Convenience: the tracked target path whose `activeItem` is still waiting for a human. */
export function findActionableFile(
  files: TranslationFileStateView[],
): TranslationFileStateView | undefined {
  return files.find(
    (file) =>
      file.fileKind === 'topic' &&
      file.activeItem !== null &&
      ['ready_for_review', 'in_review', 'approved_draft'].includes(file.activeItem.status),
  );
}

export type { E2eServer };
