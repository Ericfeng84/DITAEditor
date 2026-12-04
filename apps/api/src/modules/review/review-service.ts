import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, like, or, type SQL } from 'drizzle-orm';
import type { PublishSmeCommentInput, ReviewAnchor } from '@dita/core';
import type { DitaDatabase } from '../../db/client.js';
import {
  reviewReplies,
  reviewThreads,
  type ReviewReplyRow,
  type ReviewThreadRow,
} from '../../db/schema.js';
import { httpError } from '../errors.js';
import type { AssignmentPerson } from '../assignments/assignment-service.js';
import type { IdentityService, IdentityUser, UserRole } from '../identity/identity-service.js';
import type {
  CreateReviewReplyInput,
  CreateReviewThreadInput,
  ReviewReplyView,
  ReviewScope,
  ReviewSummary,
  ReviewThreadListQuery,
  ReviewThreadStatus,
  ReviewThreadView,
  UpdateReviewThreadInput,
} from './types.js';

/**
 * Phase 24 Stage 2 — SME review threads.
 *
 * Invariants (docs/plans/phase24-comments-track-changes-review.md):
 * - **Zero Git / lock / draft side effects**: threads live only in SQLite, so a `viewer` can
 *   comment on a topic without checking it out and without dirtying the shared branch `workDir`.
 * - **No implicit branch or worktree creation**: every read is a pure SQLite query on
 *   `(manualId, branch)`; this service never touches `GitManager` at all.
 * - **Rename follows the document**: `syncRename()` moves threads (and their folder prefix) when a
 *   draft rename is committed, so open comments never become orphans.
 */

/** Every role may comment; only writers/admins hold check-out powers elsewhere. */
const COMMENT_ROLES: readonly UserRole[] = ['viewer', 'writer', 'admin'];
const STATUS_CHANGE_ROLES: readonly UserRole[] = ['writer', 'admin'];

export interface ReviewServiceOptions {
  db: DitaDatabase;
  identity: IdentityService;
}

function parseJsonArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === 'string');
  } catch {
    return [];
  }
}

function parseAnchor(raw: string): ReviewAnchor {
  try {
    const parsed = JSON.parse(raw) as ReviewAnchor;
    if (parsed && typeof parsed.structuralPath === 'string') return parsed;
  } catch {
    // Fall through to the lossless placeholder below: a corrupted anchor must not hide a thread.
  }
  return { structuralPath: '/', textQuote: '' };
}

function toPerson(user: IdentityUser | undefined): AssignmentPerson | null {
  if (!user) return null;
  return {
    id: user.id,
    displayName: user.displayName,
    color: user.color,
    initials: user.initials,
    role: user.role,
  };
}

function isoOrNull(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * Scans a comment body for `@<displayName>` / `@<userId>` and merges the matches into the caller's
 * explicit mention list. Pure local matching against the seeded `users` table — no notification
 * pipeline and nothing that could leak a user list to a client.
 */
export function extractMentionedUserIds(
  body: string,
  explicit: readonly string[],
  users: readonly IdentityUser[],
): string[] {
  const found = new Set<string>(explicit.filter((id) => users.some((user) => user.id === id)));
  for (const user of users) {
    if (body.includes(`@${user.displayName}`) || body.includes(`@${user.id}`)) {
      found.add(user.id);
    }
  }
  return [...found].sort();
}

export class ReviewService {
  private readonly db: DitaDatabase;
  private readonly identity: IdentityService;

  constructor(options: ReviewServiceOptions) {
    this.db = options.db;
    this.identity = options.identity;
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  list(scope: ReviewScope, user: IdentityUser, query: ReviewThreadListQuery = {}): ReviewThreadView[] {
    const filters: SQL[] = [
      eq(reviewThreads.manualId, scope.manualId),
      eq(reviewThreads.branch, scope.branch),
    ];
    if (query.filePath) filters.push(eq(reviewThreads.filePath, query.filePath));
    if (query.status && query.status !== 'all') filters.push(eq(reviewThreads.status, query.status));

    const rows = this.db
      .select()
      .from(reviewThreads)
      .where(and(...filters))
      .orderBy(asc(reviewThreads.createdAt))
      .all();
    if (rows.length === 0) return [];

    const replyRows = this.db
      .select()
      .from(reviewReplies)
      .where(
        inArray(
          reviewReplies.threadId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(reviewReplies.createdAt))
      .all();

    const people = new Map(this.identity.list().map((person) => [person.id, person]));
    const repliesByThread = new Map<string, ReviewReplyRow[]>();
    for (const reply of replyRows) {
      const bucket = repliesByThread.get(reply.threadId);
      if (bucket) bucket.push(reply);
      else repliesByThread.set(reply.threadId, [reply]);
    }

    const threads = rows.map((row) =>
      this.toView(row, repliesByThread.get(row.id) ?? [], people, user),
    );
    return query.mentionedMe === undefined
      ? threads
      : threads.filter((thread) => thread.mentionedMe === query.mentionedMe);
  }

  summary(scope: ReviewScope, user: IdentityUser): ReviewSummary {
    const rows = this.db
      .select({
        filePath: reviewThreads.filePath,
        mentionedUserIdsJson: reviewThreads.mentionedUserIdsJson,
      })
      .from(reviewThreads)
      .where(
        and(
          eq(reviewThreads.manualId, scope.manualId),
          eq(reviewThreads.branch, scope.branch),
          eq(reviewThreads.status, 'open'),
        ),
      )
      .all();

    const byFile: Record<string, { open: number; mentionedMe: number }> = {};
    let mentionedMeOpen = 0;
    for (const row of rows) {
      const bucket = byFile[row.filePath] ?? { open: 0, mentionedMe: 0 };
      bucket.open += 1;
      if (parseJsonArray(row.mentionedUserIdsJson).includes(user.id)) {
        bucket.mentionedMe += 1;
        mentionedMeOpen += 1;
      }
      byFile[row.filePath] = bucket;
    }
    return { totalOpen: rows.length, mentionedMeOpen, byFile };
  }

  /**
   * Open threads for one `(manual, branch)`, keyed by topic path, in the exact shape
   * `preprocessTopicXmlForPublish()` expects when `includeSmeComments` is on.
   */
  listOpenThreadsForPublish(
    manualId: string,
    branch: string,
  ): Map<string, PublishSmeCommentInput[]> {
    const rows = this.db
      .select()
      .from(reviewThreads)
      .where(
        and(
          eq(reviewThreads.manualId, manualId),
          eq(reviewThreads.branch, branch),
          eq(reviewThreads.status, 'open'),
        ),
      )
      .orderBy(asc(reviewThreads.createdAt))
      .all();
    if (rows.length === 0) return new Map();

    const replyRows = this.db
      .select()
      .from(reviewReplies)
      .where(
        inArray(
          reviewReplies.threadId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(reviewReplies.createdAt))
      .all();
    const people = new Map(this.identity.list().map((person) => [person.id, person]));

    const byFile = new Map<string, PublishSmeCommentInput[]>();
    for (const row of rows) {
      const author = people.get(row.authorId);
      const comment: PublishSmeCommentInput = {
        id: row.id,
        authorName: author?.displayName ?? row.authorId,
        createdAt: iso(row.createdAt),
        body: row.body,
        suggestedText: row.suggestedText,
        anchor: parseAnchor(row.anchorJson),
        replies: replyRows
          .filter((reply) => reply.threadId === row.id)
          .map((reply) => ({
            authorName: people.get(reply.authorId)?.displayName ?? reply.authorId,
            createdAt: iso(reply.createdAt),
            body: reply.body,
          })),
      };
      const bucket = byFile.get(row.filePath);
      if (bucket) bucket.push(comment);
      else byFile.set(row.filePath, [comment]);
    }
    return byFile;
  }

  // -------------------------------------------------------------------------
  // Writes (never touch Git, locks or drafts)
  // -------------------------------------------------------------------------

  createThread(
    scope: ReviewScope,
    user: IdentityUser,
    input: CreateReviewThreadInput,
  ): ReviewThreadView {
    this.assertCanComment(user);
    const now = Date.now();
    const mentionedUserIds = extractMentionedUserIds(
      input.body,
      input.mentionedUserIds ?? [],
      this.identity.list(),
    );
    const row: ReviewThreadRow = {
      id: `rt-${randomUUID()}`,
      manualId: scope.manualId,
      branch: scope.branch,
      filePath: input.filePath,
      status: 'open',
      anchorJson: JSON.stringify(input.anchor),
      body: input.body,
      suggestedText: input.suggestedText ?? null,
      mentionedUserIdsJson: JSON.stringify(mentionedUserIds),
      authorId: user.id,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(reviewThreads).values(row).run();
    return this.toView(row, [], this.peopleMap(), user);
  }

  addReply(
    scope: ReviewScope,
    user: IdentityUser,
    threadId: string,
    input: CreateReviewReplyInput,
  ): ReviewReplyView {
    this.assertCanComment(user);
    const thread = this.requireThread(scope, threadId);
    const now = Date.now();
    const row: ReviewReplyRow = {
      id: `rr-${randomUUID()}`,
      threadId: thread.id,
      body: input.body,
      suggestedText: input.suggestedText ?? null,
      mentionedUserIdsJson: JSON.stringify(
        extractMentionedUserIds(input.body, input.mentionedUserIds ?? [], this.identity.list()),
      ),
      authorId: user.id,
      createdAt: now,
      updatedAt: now,
    };
    this.db.transaction((tx) => {
      tx.insert(reviewReplies).values(row).run();
      // A reply re-opens the conversation for sorting purposes but never changes `status`.
      tx.update(reviewThreads)
        .set({ updatedAt: now })
        .where(eq(reviewThreads.id, thread.id))
        .run();
    });
    return this.toReplyView(row, this.peopleMap());
  }

  updateThread(
    scope: ReviewScope,
    user: IdentityUser,
    threadId: string,
    input: UpdateReviewThreadInput,
  ): ReviewThreadView {
    const thread = this.requireThread(scope, threadId);
    const isAuthor = thread.authorId === user.id;
    const patch: Partial<ReviewThreadRow> = {};
    const now = Date.now();

    if (input.status !== undefined && input.status !== thread.status) {
      if (!isAuthor && !STATUS_CHANGE_ROLES.includes(user.role)) {
        throw httpError(403, 'review.statusForbidden', { role: user.role });
      }
      patch.status = input.status;
      patch.resolvedBy = input.status === 'resolved' ? user.id : null;
      patch.resolvedAt = input.status === 'resolved' ? now : null;
    }
    if (input.body !== undefined && input.body !== thread.body) {
      if (!isAuthor) throw httpError(403, 'review.authorOnly', { role: user.role });
      patch.body = input.body;
    }
    if (input.suggestedText !== undefined && (input.suggestedText ?? null) !== thread.suggestedText) {
      if (!isAuthor) throw httpError(403, 'review.authorOnly', { role: user.role });
      patch.suggestedText = input.suggestedText ?? null;
    }

    if (Object.keys(patch).length === 0) {
      return this.hydrate(scope, thread, user);
    }
    patch.updatedAt = now;
    this.db.update(reviewThreads).set(patch).where(eq(reviewThreads.id, thread.id)).run();
    const updated = this.db
      .select()
      .from(reviewThreads)
      .where(eq(reviewThreads.id, thread.id))
      .get();
    return this.hydrate(scope, updated ?? thread, user);
  }

  deleteThread(scope: ReviewScope, user: IdentityUser, threadId: string): { deleted: true } {
    const thread = this.requireThread(scope, threadId);
    this.assertCanDelete(user, thread.authorId);
    this.db.transaction((tx) => {
      tx.delete(reviewReplies).where(eq(reviewReplies.threadId, thread.id)).run();
      tx.delete(reviewThreads).where(eq(reviewThreads.id, thread.id)).run();
    });
    return { deleted: true };
  }

  deleteReply(scope: ReviewScope, user: IdentityUser, replyId: string): { deleted: true } {
    const reply = this.db.select().from(reviewReplies).where(eq(reviewReplies.id, replyId)).get();
    if (!reply) throw httpError(404, 'review.replyNotFound', { id: replyId });
    // Scope check: the parent thread must belong to the caller's (manual, branch).
    const thread = this.requireThread(scope, reply.threadId);
    this.assertCanDelete(user, reply.authorId);
    this.db.transaction((tx) => {
      tx.delete(reviewReplies).where(eq(reviewReplies.id, reply.id)).run();
      tx.update(reviewThreads)
        .set({ updatedAt: Date.now() })
        .where(eq(reviewThreads.id, thread.id))
        .run();
    });
    return { deleted: true };
  }

  // -------------------------------------------------------------------------
  // Lifecycle hooks
  // -------------------------------------------------------------------------

  /**
   * Moves threads when a draft rename is committed: an exact file rename and any folder-prefix
   * rename are both followed, so replies stay attached to the document at its new path.
   */
  syncRename(manualId: string, branch: string, fromPath: string, toPath: string): number {
    const from = fromPath.replace(/\\/g, '/');
    const to = toPath.replace(/\\/g, '/');
    if (from === to) return 0;
    const rows = this.db
      .select({ id: reviewThreads.id, filePath: reviewThreads.filePath })
      .from(reviewThreads)
      .where(
        and(
          eq(reviewThreads.manualId, manualId),
          eq(reviewThreads.branch, branch),
          or(eq(reviewThreads.filePath, from), like(reviewThreads.filePath, `${from}/%`)),
        ),
      )
      .all();
    if (rows.length === 0) return 0;
    const now = Date.now();
    this.db.transaction((tx) => {
      for (const row of rows) {
        tx.update(reviewThreads)
          .set({ filePath: `${to}${row.filePath.slice(from.length)}`, updatedAt: now })
          .where(eq(reviewThreads.id, row.id))
          .run();
      }
    });
    return rows.length;
  }

  /** Purge hook: drops every thread/reply of a physically deleted manual. */
  deleteForManual(manualId: string): number {
    const rows = this.db
      .select({ id: reviewThreads.id })
      .from(reviewThreads)
      .where(eq(reviewThreads.manualId, manualId))
      .all();
    if (rows.length === 0) return 0;
    const ids = rows.map((row) => row.id);
    this.db.transaction((tx) => {
      tx.delete(reviewReplies).where(inArray(reviewReplies.threadId, ids)).run();
      tx.delete(reviewThreads).where(inArray(reviewThreads.id, ids)).run();
    });
    return ids.length;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private peopleMap(): Map<string, IdentityUser> {
    return new Map(this.identity.list().map((person) => [person.id, person]));
  }

  private assertCanComment(user: IdentityUser): void {
    if (!COMMENT_ROLES.includes(user.role)) {
      throw httpError(403, 'review.commentForbidden', { role: user.role });
    }
  }

  private assertCanDelete(user: IdentityUser, authorId: string): void {
    if (user.role === 'admin' || user.id === authorId) return;
    throw httpError(403, 'review.deleteForbidden', { role: user.role });
  }

  private requireThread(scope: ReviewScope, threadId: string): ReviewThreadRow {
    const row = this.db
      .select()
      .from(reviewThreads)
      .where(
        and(
          eq(reviewThreads.id, threadId),
          eq(reviewThreads.manualId, scope.manualId),
          eq(reviewThreads.branch, scope.branch),
        ),
      )
      .get();
    if (!row) throw httpError(404, 'review.threadNotFound', { id: threadId });
    return row;
  }

  private hydrate(
    _scope: ReviewScope,
    row: ReviewThreadRow,
    user: IdentityUser,
  ): ReviewThreadView {
    const replies = this.db
      .select()
      .from(reviewReplies)
      .where(eq(reviewReplies.threadId, row.id))
      .orderBy(asc(reviewReplies.createdAt))
      .all();
    return this.toView(row, replies, this.peopleMap(), user);
  }

  private toReplyView(
    row: ReviewReplyRow,
    people: Map<string, IdentityUser>,
  ): ReviewReplyView {
    return {
      id: row.id,
      threadId: row.threadId,
      body: row.body,
      suggestedText: row.suggestedText,
      mentionedUserIds: parseJsonArray(row.mentionedUserIdsJson),
      author: toPerson(people.get(row.authorId)),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toView(
    row: ReviewThreadRow,
    replies: readonly ReviewReplyRow[],
    people: Map<string, IdentityUser>,
    user: IdentityUser,
  ): ReviewThreadView {
    const mentionedUserIds = parseJsonArray(row.mentionedUserIdsJson);
    const status: ReviewThreadStatus = row.status === 'resolved' ? 'resolved' : 'open';
    return {
      id: row.id,
      manualId: row.manualId,
      branch: row.branch,
      filePath: row.filePath,
      status,
      anchor: parseAnchor(row.anchorJson),
      body: row.body,
      suggestedText: row.suggestedText,
      mentionedUserIds,
      mentionedMe: mentionedUserIds.includes(user.id),
      author: toPerson(people.get(row.authorId)),
      resolvedByPerson: toPerson(row.resolvedBy ? people.get(row.resolvedBy) : undefined),
      resolvedAt: isoOrNull(row.resolvedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      replies: replies.map((reply) => this.toReplyView(reply, people)),
    };
  }
}
