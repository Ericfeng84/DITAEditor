/**
 * Phase 24 Stage 3 — typed client for `/api/review/*` (SME review threads).
 *
 * Every request goes through `requestJson`, so the Phase 4 scope headers
 * (`x-dita-user-id`, `x-dita-manual-id`, `x-dita-branch`) and the locale header are attached
 * exactly like every other workbench call. Threads are keyed by `(manualId, branch, filePath)`.
 */
import type { ReviewAnchor } from '@dita/core';
import { requestJson } from './workspace-api.js';

export type ReviewThreadStatus = 'open' | 'resolved';
export type ReviewThreadStatusFilter = 'all' | 'open' | 'resolved';

/** Author projection shared with the assignment views (`AssignmentPerson` on the API). */
export interface ReviewPerson {
  id: string;
  displayName: string;
  color: string;
  initials: string;
  role: string;
}

export interface ReviewReplyView {
  id: string;
  threadId: string;
  body: string;
  suggestedText: string | null;
  mentionedUserIds: string[];
  author: ReviewPerson | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewThreadView {
  id: string;
  manualId: string;
  branch: string;
  filePath: string;
  status: ReviewThreadStatus;
  anchor: ReviewAnchor;
  body: string;
  suggestedText: string | null;
  mentionedUserIds: string[];
  /** True when the current caller is in `mentionedUserIds`. */
  mentionedMe: boolean;
  author: ReviewPerson | null;
  resolvedByPerson: ReviewPerson | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  replies: ReviewReplyView[];
}

export interface ReviewSummary {
  totalOpen: number;
  mentionedMeOpen: number;
  byFile: Record<string, { open: number; mentionedMe: number }>;
}

export const EMPTY_REVIEW_SUMMARY: ReviewSummary = { totalOpen: 0, mentionedMeOpen: 0, byFile: {} };

export interface ReviewThreadListQuery {
  filePath?: string;
  status?: ReviewThreadStatusFilter;
  mentionedMe?: boolean;
}

export interface CreateReviewThreadInput {
  filePath: string;
  anchor: ReviewAnchor;
  body: string;
  suggestedText?: string | null;
  mentionedUserIds?: string[];
}

export interface CreateReviewReplyInput {
  body: string;
  suggestedText?: string | null;
  mentionedUserIds?: string[];
}

export interface UpdateReviewThreadInput {
  status?: ReviewThreadStatus;
  body?: string;
  suggestedText?: string | null;
}

function reviewQuery(query: ReviewThreadListQuery): string {
  const params = new URLSearchParams();
  if (query.filePath) params.set('filePath', query.filePath);
  if (query.status && query.status !== 'all') params.set('status', query.status);
  if (query.mentionedMe) params.set('mentionedMe', 'true');
  const text = params.toString();
  return text ? `?${text}` : '';
}

export async function fetchReviewThreads(
  query: ReviewThreadListQuery = {},
): Promise<ReviewThreadView[]> {
  const result = await requestJson<{ threads: ReviewThreadView[] }>(
    `/api/review/threads${reviewQuery(query)}`,
    { cache: 'no-store' },
  );
  return result.threads;
}

export async function fetchReviewSummary(): Promise<ReviewSummary> {
  const result = await requestJson<{ summary: ReviewSummary }>('/api/review/summary', {
    cache: 'no-store',
  });
  return result.summary;
}

export async function createReviewThread(
  input: CreateReviewThreadInput,
): Promise<ReviewThreadView> {
  const result = await requestJson<{ thread: ReviewThreadView }>('/api/review/threads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  return result.thread;
}

export async function createReviewReply(
  threadId: string,
  input: CreateReviewReplyInput,
): Promise<ReviewReplyView> {
  const result = await requestJson<{ reply: ReviewReplyView }>(
    `/api/review/threads/${encodeURIComponent(threadId)}/replies`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return result.reply;
}

export async function updateReviewThread(
  threadId: string,
  input: UpdateReviewThreadInput,
): Promise<ReviewThreadView> {
  const result = await requestJson<{ thread: ReviewThreadView }>(
    `/api/review/threads/${encodeURIComponent(threadId)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return result.thread;
}

export async function deleteReviewThread(threadId: string): Promise<void> {
  await requestJson<{ deleted: true }>(`/api/review/threads/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
  });
}

export async function deleteReviewReply(replyId: string): Promise<void> {
  await requestJson<{ deleted: true }>(`/api/review/replies/${encodeURIComponent(replyId)}`, {
    method: 'DELETE',
  });
}
