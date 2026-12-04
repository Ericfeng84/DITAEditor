/**
 * Publish helpers for Stage 2 specs.
 *
 * These drive the *real* DITA-OT 4.2.1 pipeline through the API instead of clicking the dialog: a
 * spec that asserts on published output should not also depend on the layout of a job list. The UI
 * side of publishing (theme pickers, profile persistence, job history) is exercised by
 * `07-validation-and-publish-themes`.
 */
import { E2E_USERS, type E2eServer, type E2EUserId } from './server-fixture';
import type { ManualView } from './manuals';

export type PublishFormat = 'html5' | 'pdf';
/** Mirrors `PublishReviewMode` (`packages/dita-core/src/review/types.ts`). */
export type PublishReviewMode = 'clean-reject' | 'clean-accept' | 'review-highlight';
export type PublishStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface PublishDiagnostic {
  severity: string;
  message: string;
  file?: string | null;
  line?: number | null;
  column?: number | null;
}

/** Subset of `PublishJobView` (`apps/api/src/modules/publish/publish-service.ts`). */
export interface PublishJobView {
  id: string;
  projectId: string;
  branch: string;
  rootMap: string;
  format: PublishFormat;
  ditaval: string | null;
  title: string;
  status: PublishStatus;
  exitCode: number | null;
  error: string | null;
  artifactName: string | null;
  artifactSize: number | null;
  diagnostics: PublishDiagnostic[];
  previewUrl: string | null;
  artifactUrl: string | null;
  logUrl: string;
  themeId: string | null;
  pdfThemeId: string | null;
  sourceMode: string;
  isDirty: boolean;
}

export interface StartPublishOptions {
  rootMap: string;
  format?: PublishFormat;
  ditaval?: string | null;
  title?: string;
  themeId?: string;
  htmlThemeOptions?: Record<string, unknown>;
  pdfThemeId?: string;
  pdfThemeOptions?: Record<string, unknown>;
  sourceMode?: 'baseline' | 'tag' | 'commit' | 'my_drafts';
  saveAsDefault?: boolean;
  /** Phase 24: `clean-reject` (default) / `clean-accept` / `review-highlight`. */
  reviewMode?: PublishReviewMode;
  /** Phase 24: append the manual's open SME review threads to the output. */
  includeSmeComments?: boolean;
}

function scope(server: E2eServer, manual: Pick<ManualView, 'id' | 'currentBranch'>, userId: E2EUserId) {
  void server;
  return { user: userId, manualId: manual.id, branch: manual.currentBranch };
}

/** `POST /api/publish/jobs` — returns 202 with the queued job. */
export async function startPublish(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  options: StartPublishOptions,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<PublishJobView> {
  const response = await server.api.post<{ job: PublishJobView }>(
    '/api/publish/jobs',
    {
      rootMap: options.rootMap,
      format: options.format ?? 'html5',
      ditaval: options.ditaval ?? null,
      title: options.title,
      themeId: options.themeId,
      htmlThemeOptions: options.htmlThemeOptions,
      pdfThemeId: options.pdfThemeId,
      pdfThemeOptions: options.pdfThemeOptions,
      sourceMode: options.sourceMode ?? 'baseline',
      saveAsDefault: options.saveAsDefault,
      ...(options.reviewMode === undefined ? {} : { reviewMode: options.reviewMode }),
      ...(options.includeSmeComments === undefined
        ? {}
        : { includeSmeComments: options.includeSmeComments }),
    },
    scope(server, manual, userId),
  );
  return response.job;
}

export async function getPublishJob(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  jobId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<PublishJobView> {
  const response = await server.api.get<{ job: PublishJobView }>(
    `/api/publish/jobs/${jobId}`,
    scope(server, manual, userId),
  );
  return response.job;
}

/** Polls the job until it reaches a terminal status; DITA-OT builds take tens of seconds. */
export async function waitForPublish(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  jobId: string,
  options: { timeoutMs?: number; intervalMs?: number; userId?: E2EUserId } = {},
): Promise<PublishJobView> {
  const timeoutMs = options.timeoutMs ?? 240_000;
  const intervalMs = options.intervalMs ?? 500;
  const deadline = Date.now() + timeoutMs;
  let last: PublishJobView | null = null;
  while (Date.now() < deadline) {
    last = await getPublishJob(server, manual, jobId, options.userId ?? E2E_USERS.admin);
    if (last.status === 'succeeded' || last.status === 'failed' || last.status === 'cancelled') {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`publish job ${jobId} did not finish in ${timeoutMs}ms (last status: ${last?.status})`);
}

/** Convenience: start + wait in one call. */
export async function publishAndWait(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  options: StartPublishOptions,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<PublishJobView> {
  const queued = await startPublish(server, manual, options, userId);
  return waitForPublish(server, manual, queued.id, { userId });
}

/** `GET /api/publish/jobs/:id/log` — the DITA-OT console transcript. */
export async function readPublishLog(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  jobId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<string> {
  const response = await server.api.get<{ log?: string; content?: string }>(
    `/api/publish/jobs/${jobId}/log`,
    scope(server, manual, userId),
  );
  return response.log ?? response.content ?? '';
}

/** Fetches one published HTML file straight from the preview mount (relative paths only). */
export async function fetchPreviewFile(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  jobId: string,
  relativePath: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<{ status: number; body: string; contentType: string | null }> {
  const url = new URL(
    `/api/publish/jobs/${jobId}/preview/${relativePath.replace(/^\/+/, '')}`,
    server.origin,
  );
  url.searchParams.set('manualId', manual.id);
  url.searchParams.set('branch', manual.currentBranch);
  url.searchParams.set('userId', userId);
  const response = await fetch(url);
  return {
    status: response.status,
    body: await response.text(),
    contentType: response.headers.get('content-type'),
  };
}

/** Downloads the published artifact (HTML5 ZIP or PDF bytes). */
export async function downloadArtifact(
  server: E2eServer,
  manual: Pick<ManualView, 'id' | 'currentBranch'>,
  jobId: string,
  userId: E2EUserId = E2E_USERS.admin,
): Promise<Buffer> {
  const url = new URL(`/api/publish/jobs/${jobId}/artifact`, server.origin);
  url.searchParams.set('manualId', manual.id);
  url.searchParams.set('branch', manual.currentBranch);
  url.searchParams.set('userId', userId);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`artifact download failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** Distinct job-level errors a spec asserts on (FOP fonts, Fontconfig, DTD errors, …). */
export function jobMessages(job: PublishJobView): string[] {
  return [job.error ?? '', ...job.diagnostics.map((diagnostic) => diagnostic.message)].filter(Boolean);
}
