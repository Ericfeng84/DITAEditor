import { z } from 'zod';
import type { ReviewAnchor } from '@dita/core';
import type { AssignmentPerson } from '../assignments/assignment-service.js';

/**
 * Phase 24 Stage 2 — SME review thread contracts.
 *
 * Design: docs/plans/phase24-comments-track-changes-review.md §Stage 2.
 * Track changes / Oxygen comments live in the document (`<?oxy_*?>` PIs); these threads are the
 * **lock-free** reviewer conversation persisted in SQLite, so a `viewer` never needs a check-out.
 */

export const reviewThreadStatusSchema = z.enum(['open', 'resolved']);
export type ReviewThreadStatus = z.infer<typeof reviewThreadStatusSchema>;

export const reviewThreadStatusFilterSchema = z.enum(['all', 'open', 'resolved']);
export type ReviewThreadStatusFilter = z.infer<typeof reviewThreadStatusFilterSchema>;

/** Mirrors `@dita/core`'s `ReviewAnchor`; kept explicit so a stale client cannot widen the DB. */
export const reviewAnchorSchema = z.object({
  elementId: z.string().max(200).nullable().optional(),
  structuralPath: z.string().min(1).max(2000),
  elementPath: z.array(z.number().int().min(0)).max(64).optional(),
  textQuote: z.string().max(4000),
  textPrefix: z.string().max(200).optional(),
  textSuffix: z.string().max(200).optional(),
  quoteOffset: z.number().int().min(0).optional(),
});
export type ReviewAnchorInput = z.infer<typeof reviewAnchorSchema>;

const bodySchema = z.string().trim().min(1).max(8000);
const suggestedTextSchema = z.string().max(20_000).nullable().optional();

export const createReviewThreadSchema = z.object({
  filePath: z.string().trim().min(1).max(1000),
  anchor: reviewAnchorSchema,
  body: bodySchema,
  suggestedText: suggestedTextSchema,
  mentionedUserIds: z.array(z.string().min(1).max(200)).max(50).optional(),
});
export type CreateReviewThreadInput = z.infer<typeof createReviewThreadSchema>;

export const createReviewReplySchema = z.object({
  body: bodySchema,
  suggestedText: suggestedTextSchema,
  mentionedUserIds: z.array(z.string().min(1).max(200)).max(50).optional(),
});
export type CreateReviewReplyInput = z.infer<typeof createReviewReplySchema>;

export const updateReviewThreadSchema = z
  .object({
    status: reviewThreadStatusSchema.optional(),
    body: bodySchema.optional(),
    suggestedText: suggestedTextSchema,
  })
  .refine(
    (value) =>
      value.status !== undefined || value.body !== undefined || value.suggestedText !== undefined,
    { message: 'Provide one of status, body or suggestedText.' },
  );
export type UpdateReviewThreadInput = z.infer<typeof updateReviewThreadSchema>;

/** One reply, hydrated with its author for the sidebar timeline. */
export interface ReviewReplyView {
  id: string;
  threadId: string;
  body: string;
  suggestedText: string | null;
  mentionedUserIds: string[];
  author: AssignmentPerson | null;
  createdAt: string;
  updatedAt: string;
}

/** One thread, hydrated with authors, resolvedBy person, anchor and ordered replies. */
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
  mentionedMe: boolean;
  author: AssignmentPerson | null;
  resolvedByPerson: AssignmentPerson | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  replies: ReviewReplyView[];
}

/** `(manualId, branch)` wide badge counters for the file tree and map tree (Stage 3). */
export interface ReviewSummary {
  totalOpen: number;
  mentionedMeOpen: number;
  byFile: Record<string, { open: number; mentionedMe: number }>;
}

export interface ReviewThreadListQuery {
  filePath?: string;
  status?: ReviewThreadStatusFilter;
  mentionedMe?: boolean;
}

/** The minimal `(manual, branch)` pair a review operation needs — never a worktree. */
export interface ReviewScope {
  manualId: string;
  branch: string;
}
