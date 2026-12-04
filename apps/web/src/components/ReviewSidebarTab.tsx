import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  acceptTrackedChange,
  countPendingTrackedChanges,
  deleteOxyComment,
  formatOxyTimestamp,
  parseOxyReviewItems,
  plainTextFromXmlFragment,
  rejectTrackedChange,
  replyOxyComment,
  resolveReviewAnchorInXml,
  setOxyCommentResolved,
  type OxyCommentItem,
  type OxyTrackedChange,
  type ReviewAnchor,
} from '@dita/core';
import type { ReviewThreadView } from '../services/review-api.js';
import {
  AlertTriangle,
  AtSign,
  Check,
  CheckCheck,
  CircleDot,
  FileCode2,
  MessageSquarePlus,
  MessageSquareText,
  Send,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { formatReviewTimestamp, useReviewStore } from '../store/review-store.js';
import type { IdentityUser } from '../services/identity-api';
import type { ReviewFilter, ReviewStoreState } from '../store/review-store.js';
import { useI18n } from '../i18n/index.js';
import { ReviewCommentComposer } from './ReviewCommentComposer.js';

export interface ReviewLocateTarget {
  line?: number;
  pmFrom?: number;
  pmTo?: number;
  elementPath?: number[];
  /** SME thread anchor: lets the visual canvas resolve the quote without any line number. */
  anchor?: ReviewAnchor;
  /** Oxygen `oxy_*` review id (tracked change or XML comment) for the visual PI locator. */
  piId?: string;
}

export interface ReviewSidebarTabProps {
  filePath: string | null;
  xml: string;
  /**
   * role === writer | admin (or `memory` mode): resolving, deleting and applying suggestions are
   * allowed. Deliberately **lock-independent** — a writer who has not checked the file out yet
   * must still see (and be able to trigger) the apply/AI actions; the host takes the lock.
   */
  canManageReview: boolean;
  /** The document buffer is currently editable (checked out, `displayMode === 'all'`). */
  canEdit: boolean;
  /** Document is not editable (no checkout, or a `final` / `original` preview). */
  readOnly: boolean;
  /** Admin: may delete anybody's thread (authors may always delete their own). */
  isAdmin?: boolean;
  /** `aiApplyMode === 'checkout-and-apply'`: the apply button must say “check out and apply”. */
  needsCheckoutToApply?: boolean;
  members: IdentityUser[];
  currentUserId: string | null;
  /** Name of another user holding the file lock, when applying must stay disabled. */
  applyLockedByName?: string | null;
  applySuggestionBusyThreadId?: string | null;
  onLocate: (target: ReviewLocateTarget) => void;
  onApplyXml: (nextXml: string) => void;
  onApplySuggestion: (thread: ReviewThreadView) => void;
  onAiRewrite: (thread: ReviewThreadView) => void;
  onCommentCurrentBlock: () => void;
  onAcceptAll: () => void;
  onRejectAll: () => void;
  /** Write an Oxygen `<?oxy_comment_start?>` pair into the XML buffer (visual-mode only). */
  onWriteXmlComment?: (body: string, from: number, to: number) => void;
}

type ReviewListItem =
  | { kind: 'change'; key: string; line: number; change: OxyTrackedChange }
  | { kind: 'xml-comment'; key: string; line: number; comment: OxyCommentItem }
  | { kind: 'thread'; key: string; line: number; thread: ReviewThreadView; orphaned: boolean };

const FILTER_ORDER: ReviewFilter[] = ['all', 'changes', 'comments', 'mentions', 'resolved'];

/**
 * Is this thread mentioning the *currently signed-in* user?
 *
 * `thread.mentionedMe` is computed by the server for whoever made the request, so it goes stale
 * the moment the identity switches (`@我` would stay empty until a reload). The mention list is
 * identity-independent, so prefer it and only fall back to the server flag when the viewer is
 * unknown.
 */
export function isThreadMentionedMe(
  thread: Pick<ReviewThreadView, 'mentionedUserIds' | 'replies' | 'mentionedMe'>,
  currentUserId: string | null,
): boolean {
  if (!currentUserId) return Boolean(thread.mentionedMe);
  if (thread.mentionedUserIds.includes(currentUserId)) return true;
  return thread.replies.some((reply) => reply.mentionedUserIds.includes(currentUserId));
}

const FILTER_LABEL_KEYS = {
  all: 'review.filter.all',
  changes: 'review.filter.changes',
  comments: 'review.filter.comments',
  mentions: 'review.filter.mentions',
  resolved: 'review.filter.resolved',
} as const satisfies Record<ReviewFilter, string>;

function safeParseOxy(xml: string): { changes: OxyTrackedChange[]; comments: OxyCommentItem[] } {
  try {
    const parsed = parseOxyReviewItems(xml);
    return { changes: parsed.changes, comments: parsed.comments };
  } catch {
    return { changes: [], comments: [] };
  }
}

function pendingCount(xml: string): number {
  try {
    return countPendingTrackedChanges(xml).total;
  } catch {
    return 0;
  }
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part.charAt(0).toUpperCase()).join('') || '?';
}

interface PersonLike {
  displayName: string;
  initials?: string;
  color?: string;
}

function ReviewAvatar({ person, size = 'sm' }: { person: PersonLike; size?: 'sm' | 'md' }) {
  return (
    <span
      className={`dita-review-avatar ${size === 'md' ? 'dita-review-avatar-md' : ''}`}
      style={{ backgroundColor: person.color ?? '#64748b' }}
      title={person.displayName}
      aria-hidden="true"
    >
      {person.initials ?? initialsOf(person.displayName)}
    </span>
  );
}

/**
 * Right-sidebar `review` tab: one unified, document-ordered list of the three review channels the
 * workbench supports — ProseMirror/XML tracked changes (`oxy_insert` / `oxy_delete`), Oxygen XML PI
 * comments, and SQLite SME threads. Track-change and XML-comment mutations are applied as plain XML
 * transformations (`acceptTrackedChange`, `setOxyCommentResolved`, …) and handed back to the host
 * via `onApplyXml`, so the same card works in Visual and Source mode without a second code path.
 */
export function ReviewSidebarTab({
  filePath,
  xml,
  canManageReview,
  canEdit,
  readOnly,
  isAdmin = false,
  needsCheckoutToApply = false,
  members,
  currentUserId,
  applyLockedByName = null,
  applySuggestionBusyThreadId = null,
  onLocate,
  onApplyXml,
  onApplySuggestion,
  onAiRewrite,
  onCommentCurrentBlock,
  onAcceptAll,
  onRejectAll,
  onWriteXmlComment,
}: ReviewSidebarTabProps) {
  const { t } = useI18n();
  const threadsByFile = useReviewStore((state) => state.threadsByFile);
  const filter = useReviewStore((state) => state.filter);
  const setFilter = useReviewStore((state) => state.setFilter);
  const activeItemId = useReviewStore((state) => state.activeItemId);
  const setActiveItemId = useReviewStore((state) => state.setActiveItemId);
  const pendingComposer = useReviewStore((state) => state.pendingComposer);
  const closeComposer = useReviewStore((state) => state.closeComposer);
  const createThread = useReviewStore((state) => state.createThread);
  const addReply = useReviewStore((state) => state.addReply);
  const setThreadStatus = useReviewStore((state) => state.setThreadStatus);
  const removeThread = useReviewStore((state) => state.removeThread);
  const removeReply = useReviewStore((state) => state.removeReply);
  const loadThreads = useReviewStore((state) => state.loadThreads);
  const loadSummaryFromCache = useReviewStore((state) => state.loadSummaryFromCache);
  const recentlyAppliedThreadId = useReviewStore((state) => state.recentlyAppliedThreadId);
  const setRecentlyAppliedThreadId = useReviewStore((state) => state.setRecentlyAppliedThreadId);
  const structuralNotice = useReviewStore((state) => state.structuralNotice);
  const showStructuralNotice = useReviewStore((state) => state.showStructuralNotice);
  const loading = useReviewStore((state) => (filePath ? state.loadingFiles[filePath] : false));
  const error = useReviewStore((state) => state.error);
  const setError = useReviewStore((state) => state.setError);
  const [busyThreadId, setBusyThreadId] = useState<string | null>(null);
  const [composerBusy, setComposerBusy] = useState(false);

  const threads = useMemo(
    () => (filePath ? (threadsByFile[filePath] ?? []) : []),
    [filePath, threadsByFile],
  );

  useEffect(() => {
    if (!filePath) return;
    void loadThreads(filePath);
  }, [filePath, loadThreads]);

  useEffect(() => {
    if (!structuralNotice) return;
    const timer = setTimeout(() => showStructuralNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [structuralNotice, showStructuralNotice]);

  const oxy = useMemo(() => safeParseOxy(xml), [xml]);
  const changesPending = useMemo(() => pendingCount(xml), [xml]);
  const openComments = threads.filter((thread) => thread.status === 'open').length;
  const canMutateReview = canEdit && !readOnly;

  const items = useMemo<ReviewListItem[]>(() => {
    const list: ReviewListItem[] = [];
    for (const change of oxy.changes) {
      list.push({ kind: 'change', key: `change:${change.id}`, line: change.line, change });
    }
    for (const comment of oxy.comments) {
      list.push({
        kind: 'xml-comment',
        key: `xml-comment:${comment.id}`,
        line: comment.line,
        comment,
      });
    }
    for (const thread of threads) {
      let line = Number.MAX_SAFE_INTEGER;
      let orphaned = false;
      try {
        const resolved = resolveReviewAnchorInXml(xml, thread.anchor);
        orphaned = !resolved.matched;
        if (resolved.matched) line = resolved.line;
      } catch {
        orphaned = true;
      }
      list.push({ kind: 'thread', key: `thread:${thread.id}`, line, thread, orphaned });
    }
    return list.sort((left, right) => {
      const leftOrphan = left.kind === 'thread' && left.orphaned ? 1 : 0;
      const rightOrphan = right.kind === 'thread' && right.orphaned ? 1 : 0;
      if (leftOrphan !== rightOrphan) return leftOrphan - rightOrphan;
      if (left.line !== right.line) return left.line - right.line;
      return left.key.localeCompare(right.key);
    });
  }, [oxy, threads, xml]);

  const filtered = useMemo(() => {
    return items.filter((item) => {
      switch (filter) {
        case 'changes':
          return item.kind === 'change';
        case 'comments':
          return item.kind === 'thread' || item.kind === 'xml-comment';
        case 'mentions':
          return item.kind === 'thread' && isThreadMentionedMe(item.thread, currentUserId);
        case 'resolved':
          if (item.kind === 'thread') return item.thread.status === 'resolved';
          if (item.kind === 'xml-comment') return item.comment.resolved;
          return false;
        default:
          return true;
      }
    });
  }, [items, filter, currentUserId]);

  const counts: Record<ReviewFilter, number> = useMemo(
    () => ({
      all: items.length,
      changes: items.filter((item) => item.kind === 'change').length,
      comments: items.filter((item) => item.kind !== 'change').length,
      mentions: items.filter(
        (item) => item.kind === 'thread' && isThreadMentionedMe(item.thread, currentUserId),
      ).length,
      resolved: items.filter((item) =>
        item.kind === 'thread'
          ? item.thread.status === 'resolved'
          : item.kind === 'xml-comment'
            ? item.comment.resolved
            : false,
      ).length,
    }),
    [items, currentUserId],
  );

  const locate = (item: ReviewListItem) => {
    if (item.kind === 'change') {
      setActiveItemId(item.change.id);
      onLocate({
        line: item.change.line,
        elementPath: item.change.elementPath,
        piId: item.change.id,
      });
      return;
    }
    if (item.kind === 'xml-comment') {
      setActiveItemId(item.comment.id);
      onLocate({
        line: item.comment.line,
        elementPath: item.comment.elementPath,
        piId: item.comment.id,
      });
      return;
    }
    setActiveItemId(item.thread.id);
    try {
      const resolved = resolveReviewAnchorInXml(xml, item.thread.anchor);
      onLocate({
        line: resolved.line,
        elementPath: resolved.elementPath,
        anchor: item.thread.anchor,
      });
    } catch {
      onLocate({ anchor: item.thread.anchor });
    }
  };

  const acceptChange = (change: OxyTrackedChange) => {
    try {
      onApplyXml(acceptTrackedChange(xml, change.id));
    } catch (cause) {
      setError(
        t('review.error', { message: cause instanceof Error ? cause.message : String(cause) }),
      );
    }
  };

  const rejectChange = (change: OxyTrackedChange) => {
    try {
      onApplyXml(rejectTrackedChange(xml, change.id));
    } catch (cause) {
      setError(
        t('review.error', { message: cause instanceof Error ? cause.message : String(cause) }),
      );
    }
  };

  const applyXmlComment = (mutate: (input: string) => string) => {
    try {
      const next = mutate(xml);
      if (next !== xml) onApplyXml(next);
    } catch (cause) {
      setError(
        t('review.error', { message: cause instanceof Error ? cause.message : String(cause) }),
      );
    }
  };

  const composerForThisFile = pendingComposer && pendingComposer.filePath === filePath;

  const submitComposer = async (submission: {
    body: string;
    suggestedText: string | null;
    mentionedUserIds: string[];
    writeXml: boolean;
  }) => {
    if (!filePath || !pendingComposer) return;
    if (submission.writeXml && onWriteXmlComment) {
      const from = pendingComposer.pmFrom;
      const to = pendingComposer.pmTo;
      closeComposer();
      if (from === undefined || to === undefined) {
        setError(t('review.comment.xmlWriteFailed', { message: '' }));
        return;
      }
      onWriteXmlComment(submission.body, from, to);
      return;
    }
    setComposerBusy(true);
    try {
      await createThread({
        filePath,
        anchor: pendingComposer.anchor,
        body: submission.body,
        suggestedText: submission.suggestedText,
        mentionedUserIds: submission.mentionedUserIds,
      });
      closeComposer();
      loadSummaryFromCache();
    } finally {
      setComposerBusy(false);
    }
  };

  const runThreadAction = async (threadId: string, action: () => Promise<unknown>) => {
    setBusyThreadId(threadId);
    try {
      await action();
    } finally {
      setBusyThreadId(null);
    }
  };

  return (
    <div className="dita-review-panel" data-testid="review-sidebar-tab">
      <div className="dita-review-toolbar">
        <div className="dita-review-filters" role="group" aria-label={t('review.filterLabel')}>
          {FILTER_ORDER.map((value) => (
            <button
              key={value}
              type="button"
              className={`dita-review-filter ${filter === value ? 'is-active' : ''}`}
              data-testid={`review-filter-${value}`}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {t(FILTER_LABEL_KEYS[value])}
              {counts[value] > 0 ? <span className="dita-review-filter-count">{counts[value]}</span> : null}
            </button>
          ))}
        </div>
        <div className="dita-review-quick-actions">
          <button
            type="button"
            className="dita-review-btn dita-review-btn-ghost"
            data-testid="review-comment-current-block"
            onClick={onCommentCurrentBlock}
            title={t('review.comment.blockComment')}
          >
            <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
            {t('review.comment.blockComment')}
          </button>
          {canMutateReview && changesPending > 0 ? (
            <>
              <button
                type="button"
                className="dita-review-btn dita-review-btn-ghost"
                data-testid="review-accept-all"
                onClick={onAcceptAll}
                title={t('review.comment.acceptAllHint')}
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {t('review.trackChanges.acceptAll')}
              </button>
              <button
                type="button"
                className="dita-review-btn dita-review-btn-ghost"
                data-testid="review-reject-all"
                onClick={onRejectAll}
                title={t('review.comment.rejectAllHint')}
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                {t('review.trackChanges.rejectAll')}
              </button>
            </>
          ) : null}
        </div>
      </div>

      {items.length > 0 ? (
        <p className="dita-review-summary" data-testid="review-summary-line">
          {t('review.comment.summaryLine', { open: openComments, changes: changesPending })}
        </p>
      ) : null}

      {structuralNotice ? (
        <div className="dita-review-notice" role="status" data-testid="review-structural-notice">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{structuralNotice}</span>
          <button
            type="button"
            className="dita-review-icon-btn"
            onClick={() => showStructuralNotice(null)}
            aria-label={t('review.trackChanges.popoverDismiss')}
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="dita-review-notice is-error" role="alert">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
          <button type="button" className="dita-review-icon-btn" onClick={() => setError(null)}>
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {composerForThisFile && pendingComposer ? (
        <ReviewCommentComposer
          selectedText={pendingComposer.selectedText}
          canEdit={canEdit}
          hasSelection={Boolean(pendingComposer.selectedText)}
          members={members}
          busy={composerBusy}
          onSubmit={submitComposer}
          onCancel={closeComposer}
        />
      ) : null}

      {loading && items.length === 0 ? (
        <p className="dita-review-empty">{t('review.loading')}</p>
      ) : filtered.length === 0 ? (
        <p className="dita-review-empty" data-testid="review-empty">
          {items.length === 0 ? t('review.comment.empty') : t('review.filter.empty')}
        </p>
      ) : (
        <ul className="dita-review-list">
          {filtered.map((item) => {
            if (item.kind === 'change') {
              return (
                <li key={item.key}>
                  <TrackChangeCard
                    change={item.change}
                    active={activeItemId === item.change.id}
                    canEdit={canMutateReview}
                    onLocate={() => locate(item)}
                    onAccept={() => acceptChange(item.change)}
                    onReject={() => rejectChange(item.change)}
                  />
                </li>
              );
            }
            if (item.kind === 'xml-comment') {
              return (
                <li key={item.key}>
                  <XmlCommentCard
                    comment={item.comment}
                    members={members}
                    active={activeItemId === item.comment.id}
                    canEdit={canMutateReview}
                    onLocate={() => locate(item)}
                    onResolve={(resolved) =>
                      applyXmlComment((input) =>
                        setOxyCommentResolved(input, item.comment.id, resolved),
                      )
                    }
                    onDelete={() =>
                      applyXmlComment((input) => deleteOxyComment(input, item.comment.id))
                    }
                    onReply={(body) =>
                      applyXmlComment((input) =>
                        replyOxyComment(input, item.comment.id, {
                          author: 'reviewer',
                          comment: body,
                          timestamp: formatOxyTimestamp(),
                        }),
                      )
                    }
                  />
                </li>
              );
            }
            const thread = item.thread;
            return (
              <li key={item.key}>
                <ThreadCard
                  thread={thread}
                  orphaned={item.orphaned}
                  active={activeItemId === thread.id}
                  canManageReview={canManageReview}
                  isAdmin={isAdmin}
                  needsCheckoutToApply={needsCheckoutToApply}
                  members={members}
                  currentUserId={currentUserId}
                  applyLockedByName={applyLockedByName}
                  applyBusy={applySuggestionBusyThreadId === thread.id || busyThreadId === thread.id}
                  recentlyApplied={recentlyAppliedThreadId === thread.id}
                  onLocate={() => locate(item)}
                  onResolve={(resolved) =>
                    runThreadAction(thread.id, () =>
                      setThreadStatus(thread.id, resolved ? 'resolved' : 'open'),
                    )
                  }
                  onDelete={() => runThreadAction(thread.id, () => removeThread(thread.id))}
                  onReply={(body, mentionedUserIds) =>
                    runThreadAction(thread.id, () => addReply(thread.id, { body, mentionedUserIds }))
                  }
                  onDeleteReply={(replyId) =>
                    runThreadAction(thread.id, () => removeReply(thread.id, replyId))
                  }
                  onApplySuggestion={() => onApplySuggestion(thread)}
                  onAiRewrite={() => onAiRewrite(thread)}
                  onDismissApplied={() => setRecentlyAppliedThreadId(null)}
                  onConfirmApplied={() => {
                    setRecentlyAppliedThreadId(null);
                    void setThreadStatus(thread.id, 'resolved');
                  }}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

interface TrackChangeCardProps {
  change: OxyTrackedChange;
  active: boolean;
  canEdit: boolean;
  onLocate: () => void;
  onAccept: () => void;
  onReject: () => void;
}

function TrackChangeCard({ change, active, canEdit, onLocate, onAccept, onReject }: TrackChangeCardProps) {
  const { t } = useI18n();
  const preview = useMemo(() => {
    const text = plainTextFromXmlFragment(change.rawContent).replace(/\s+/g, ' ').trim();
    return text || t('review.trackChanges.emptyPreview');
  }, [change.rawContent, t]);
  return (
    <article
      className={`dita-review-card dita-review-card-change ${active ? 'is-active' : ''}`}
      data-testid="review-change-card"
      data-review-id={change.id}
    >
      <div className="dita-review-card-head">
        <button type="button" className="dita-review-locate" onClick={onLocate}>
          <span
            className={`dita-review-badge ${
              change.kind === 'insert' ? 'is-insert' : 'is-delete'
            }`}
          >
            {change.kind === 'insert'
              ? t('review.trackChanges.insertBadge')
              : t('review.trackChanges.deleteBadge')}
          </span>
          <span className="dita-review-meta">
            {t('review.trackChanges.authorMeta', {
              author: change.author.trim() || t('review.trackChanges.unknownAuthor'),
              time: formatReviewTimestamp(change.timestamp),
            })}
          </span>
        </button>
        {change.isBlockLevel ? (
          <span className="dita-review-badge is-structural">
            {t('review.trackChanges.structuralBadge')}
          </span>
        ) : null}
      </div>
      <p className="dita-review-preview">{preview}</p>
      {canEdit ? (
        <div className="dita-review-card-actions">
          <button
            type="button"
            className="dita-review-btn dita-review-btn-ghost"
            data-testid="review-change-accept"
            onClick={onAccept}
          >
            <Check className="h-3 w-3" aria-hidden="true" />
            {t('review.trackChanges.accept')}
          </button>
          <button
            type="button"
            className="dita-review-btn dita-review-btn-ghost"
            data-testid="review-change-reject"
            onClick={onReject}
          >
            <X className="h-3 w-3" aria-hidden="true" />
            {t('review.trackChanges.reject')}
          </button>
        </div>
      ) : null}
    </article>
  );
}

interface XmlCommentCardProps {
  comment: OxyCommentItem;
  members: IdentityUser[];
  active: boolean;
  canEdit: boolean;
  onLocate: () => void;
  onResolve: (resolved: boolean) => void;
  onDelete: () => void;
  onReply: (body: string) => void;
}

function XmlCommentCard({
  comment,
  active,
  canEdit,
  onLocate,
  onResolve,
  onDelete,
  onReply,
}: XmlCommentCardProps) {
  const { t } = useI18n();
  return (
    <article
      className={`dita-review-card dita-review-card-xml ${active ? 'is-active' : ''} ${
        comment.resolved ? 'is-resolved' : ''
      }`}
      data-testid="review-xml-comment-card"
      data-review-id={comment.id}
    >
      <div className="dita-review-card-head">
        <button type="button" className="dita-review-locate" onClick={onLocate}>
          <span className="dita-review-badge is-xml">
            <FileCode2 className="h-3 w-3" aria-hidden="true" />
            {t('review.comment.xmlBadge')}
          </span>
          <span className="dita-review-meta">
            {t('review.trackChanges.authorMeta', {
              author: comment.author.trim() || t('review.trackChanges.unknownAuthor'),
              time: formatReviewTimestamp(comment.timestamp),
            })}
          </span>
        </button>
        {canEdit ? (
          <button
            type="button"
            className="dita-review-icon-btn"
            title={t('review.comment.delete')}
            aria-label={t('review.comment.delete')}
            data-testid="review-xml-comment-delete"
            onClick={() => {
              if (typeof window !== 'undefined' && !window.confirm(t('review.comment.deleteConfirm'))) {
                return;
              }
              onDelete();
            }}
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <p className="dita-review-body">{comment.comment}</p>
      {comment.textPreview ? (
        <blockquote className="dita-review-quote">{comment.textPreview}</blockquote>
      ) : null}
      {comment.replies.length > 0 ? (
        <ul className="dita-review-replies">
          {comment.replies.map((reply) => (
            <li key={reply.id}>
              <span className="dita-review-meta">
                {t('review.trackChanges.authorMeta', {
                  author: reply.author.trim() || t('review.trackChanges.unknownAuthor'),
                  time: formatReviewTimestamp(reply.timestamp),
                })}
              </span>
              <p className="dita-review-reply-body">{reply.comment}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="dita-review-card-actions">
        {canEdit ? (
          <button
            type="button"
            className="dita-review-btn dita-review-btn-ghost"
            data-testid="review-xml-comment-resolve"
            onClick={() => onResolve(!comment.resolved)}
          >
            {comment.resolved ? (
              <Undo2 className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Check className="h-3 w-3" aria-hidden="true" />
            )}
            {comment.resolved ? t('review.comment.reopen') : t('review.comment.resolve')}
          </button>
        ) : null}
        {canEdit && !comment.resolved ? (
          <ThreadReplyBox placeholder={t('review.comment.replyPlaceholder')} onSubmit={(body) => onReply(body)} />
        ) : null}
      </div>
    </article>
  );
}

interface ThreadCardProps {
  thread: ReviewThreadView;
  orphaned: boolean;
  active: boolean;
  /** role-based: writer / admin / memory mode — independent of the checkout lock. */
  canManageReview: boolean;
  isAdmin: boolean;
  needsCheckoutToApply: boolean;
  members: IdentityUser[];
  currentUserId: string | null;
  applyLockedByName: string | null;
  applyBusy: boolean;
  recentlyApplied: boolean;
  onLocate: () => void;
  onResolve: (resolved: boolean) => void;
  onDelete: () => void;
  onReply: (body: string, mentionedUserIds: string[]) => void;
  onDeleteReply: (replyId: string) => void;
  onApplySuggestion: () => void;
  onAiRewrite: () => void;
  onDismissApplied: () => void;
  onConfirmApplied: () => void;
}

/** Clicks on these never locate: they are buttons, form fields or explicitly opted out. */
const NO_LOCATE_SELECTOR = 'button, a, input, textarea, select, label, [data-no-locate]';

function ThreadCard({
  thread,
  orphaned,
  active,
  canManageReview,
  isAdmin,
  needsCheckoutToApply,
  members,
  currentUserId,
  applyLockedByName,
  applyBusy,
  recentlyApplied,
  onLocate,
  onResolve,
  onDelete,
  onReply,
  onDeleteReply,
  onApplySuggestion,
  onAiRewrite,
  onDismissApplied,
  onConfirmApplied,
}: ThreadCardProps) {
  const { t } = useI18n();
  const author = thread.author;
  const resolved = thread.status === 'resolved';
  const mentionedMe = isThreadMentionedMe(thread, currentUserId);
  const isAuthor = Boolean(currentUserId && author?.id === currentUserId);
  const canResolve = canManageReview || isAuthor;
  const canDelete = isAdmin || isAuthor;
  const applyLocked = Boolean(applyLockedByName);
  const applyDisabled = !canManageReview || applyLocked || applyBusy;
  const applyLabel = applyBusy
    ? t('review.comment.applySuggestionBusy')
    : needsCheckoutToApply && !applyLocked
      ? t('review.comment.checkoutAndApply')
      : t('review.comment.applySuggestion');
  const applyTitle = applyLocked
    ? t('review.comment.lockedByOther', { name: applyLockedByName ?? '' })
    : !canManageReview
      ? t('review.comment.viewerHint')
      : applyLabel;
  const mentionName = (id: string): string =>
    id === currentUserId
      ? t('review.comment.you')
      : (members.find((member) => member.id === id)?.displayName ?? id);

  /**
   * The whole card is a locate affordance (header, body and quote), which is what users expect
   * from a review panel. Interactive descendants opt out so that pressing Resolve/Reply/Delete
   * never also jumps the canvas.
   */
  const handleCardClick = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target;
    if (target instanceof Element && target.closest(NO_LOCATE_SELECTOR)) return;
    onLocate();
  };

  return (
    <article
      className={`dita-review-card dita-review-card-thread is-locatable ${active ? 'is-active' : ''} ${
        resolved ? 'is-resolved' : ''
      } ${orphaned ? 'is-orphaned' : ''}`}
      data-testid="review-thread-card"
      data-review-id={thread.id}
      onClick={handleCardClick}
    >
      {recentlyApplied ? (
        <div className="dita-review-applied-banner" data-testid="review-applied-banner">
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="flex-1">{t('review.comment.appliedBanner')}</span>
          <button
            type="button"
            className="dita-review-btn dita-review-btn-primary dita-review-btn-xs"
            data-testid="review-applied-confirm"
            onClick={onConfirmApplied}
          >
            {t('review.comment.appliedConfirm')}
          </button>
          <button
            type="button"
            className="dita-review-btn dita-review-btn-ghost dita-review-btn-xs"
            data-testid="review-applied-dismiss"
            onClick={onDismissApplied}
          >
            {t('review.comment.appliedDismiss')}
          </button>
        </div>
      ) : null}

      <div className="dita-review-card-head">
        <button type="button" className="dita-review-locate" onClick={onLocate}>
          {author ? (
            <ReviewAvatar person={{ displayName: author.displayName, color: author.color }} />
          ) : (
            <CircleDot className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          )}
          <span className="dita-review-meta">
            {author?.displayName ?? t('review.comment.unknownAuthor')}
            {' · '}
            {formatReviewTimestamp(thread.createdAt)}
          </span>
        </button>
        <div className="dita-review-card-flags">
          <span className="dita-review-badge is-sme">
            <MessageSquareText className="h-3 w-3" aria-hidden="true" />
            {t('review.comment.smeBadge')}
          </span>
          {mentionedMe ? (
            <span className="dita-review-badge is-mention">{t('review.comment.mentionedYou')}</span>
          ) : null}
          {orphaned ? (
            <span className="dita-review-badge is-warning">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {t('review.comment.orphaned')}
            </span>
          ) : null}
          {resolved ? <span className="dita-review-badge is-resolved">{t('review.comment.resolve')}</span> : null}
        </div>
      </div>

      <p className="dita-review-body is-locatable" data-testid="review-thread-body">
        {thread.body}
      </p>

      {thread.anchor.textQuote ? (
        <blockquote
          className="dita-review-quote is-locatable"
          data-testid="review-thread-quote"
          title={thread.anchor.textQuote}
        >
          {thread.anchor.textQuote}
        </blockquote>
      ) : null}

      {thread.mentionedUserIds.length > 0 ? (
        <div className="dita-review-mention-pills">
          <AtSign className="h-3 w-3" aria-hidden="true" />
          {thread.mentionedUserIds.map((id) => (
            <span key={id} className="dita-review-mention-pill">
              {mentionName(id)}
            </span>
          ))}
        </div>
      ) : null}

      {thread.suggestedText ? (
        <div className="dita-review-suggestion" data-testid="review-suggestion-box">
          <span className="dita-review-suggestion-label">
            {t('review.comment.suggestedBy', { author: author?.displayName ?? '' })}
          </span>
          <p>{thread.suggestedText}</p>
          <button
            type="button"
            className="dita-review-btn dita-review-btn-primary dita-review-btn-xs"
            data-testid="review-apply-suggestion"
            disabled={applyDisabled}
            title={applyTitle}
            onClick={onApplySuggestion}
          >
            <Check className="h-3 w-3" aria-hidden="true" />
            {applyLabel}
          </button>
        </div>
      ) : null}

      {thread.replies.length > 0 ? (
        <ul className="dita-review-replies">
          {thread.replies.map((reply) => (
            <li key={reply.id}>
              <div className="dita-review-reply-head">
                {reply.author ? (
                  <ReviewAvatar person={{ displayName: reply.author.displayName, color: reply.author.color }} />
                ) : null}
                <span className="dita-review-meta">
                  {reply.author?.displayName ?? t('review.comment.unknownAuthor')}
                  {' · '}
                  {formatReviewTimestamp(reply.createdAt)}
                </span>
                {isAdmin || reply.author?.id === currentUserId ? (
                  <button
                    type="button"
                    className="dita-review-icon-btn ml-auto"
                    aria-label={t('review.comment.delete')}
                    onClick={() => onDeleteReply(reply.id)}
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <p className="dita-review-reply-body">{reply.body}</p>
              {reply.mentionedUserIds.length > 0 ? (
                <div className="dita-review-mention-pills">
                  <AtSign className="h-3 w-3" aria-hidden="true" />
                  {reply.mentionedUserIds.map((id) => (
                    <span key={id} className="dita-review-mention-pill">
                      {mentionName(id)}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="dita-review-card-actions">
        {canResolve ? (
          <button
            type="button"
            className="dita-review-btn dita-review-btn-ghost"
            data-testid="review-thread-resolve"
            onClick={() => onResolve(!resolved)}
          >
            {resolved ? (
              <Undo2 className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Check className="h-3 w-3" aria-hidden="true" />
            )}
            {resolved ? t('review.comment.reopen') : t('review.comment.resolve')}
          </button>
        ) : null}
        {canManageReview ? (
          <button
            type="button"
            className="dita-review-btn dita-review-btn-ghost"
            data-testid="review-ai-rewrite"
            onClick={onAiRewrite}
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            {t('review.comment.aiRewrite')}
          </button>
        ) : null}
        {canDelete ? (
          <button
            type="button"
            className="dita-review-icon-btn ml-auto"
            title={t('review.comment.delete')}
            aria-label={t('review.comment.delete')}
            data-testid="review-thread-delete"
            onClick={() => {
              if (typeof window !== 'undefined' && !window.confirm(t('review.comment.deleteConfirm'))) {
                return;
              }
              onDelete();
            }}
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {!canManageReview ? <p className="dita-review-hint">{t('review.comment.viewerHint')}</p> : null}

      {!resolved ? (
        <ThreadReplyBox
          placeholder={t('review.comment.replyPlaceholder')}
          members={undefined}
          onSubmit={(body, mentionedUserIds) => onReply(body, mentionedUserIds)}
        />
      ) : null}
    </article>
  );
}

interface ThreadReplyBoxProps {
  placeholder: string;
  members?: IdentityUser[];
  onSubmit: (body: string, mentionedUserIds: string[]) => void;
}

function ThreadReplyBox({ placeholder, onSubmit }: ThreadReplyBoxProps) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const submit = () => {
    const body = value.trim();
    if (!body) return;
    onSubmit(body, []);
    setValue('');
    setOpen(false);
  };
  if (!open) {
    return (
      <button
        type="button"
        className="dita-review-reply-trigger"
        data-testid="review-reply-trigger"
        onClick={() => {
          setOpen(true);
          requestAnimationFrame(() => inputRef.current?.focus());
        }}
      >
        <Send className="h-3 w-3" aria-hidden="true" />
        {t('review.comment.reply')}
      </button>
    );
  }
  return (
    <div className="dita-review-reply-box">
      <textarea
        ref={inputRef}
        className="dita-review-textarea"
        data-testid="review-reply-input"
        aria-label={t('review.comment.reply')}
        placeholder={placeholder}
        rows={2}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setOpen(false);
            setValue('');
          }
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="dita-review-composer-actions">
        <button
          type="button"
          className="dita-review-btn"
          onClick={() => {
            setOpen(false);
            setValue('');
          }}
        >
          {t('review.comment.cancel')}
        </button>
        <button
          type="button"
          className="dita-review-btn dita-review-btn-primary"
          data-testid="review-reply-send"
          disabled={!value.trim()}
          onClick={submit}
        >
          {t('review.comment.send')}
        </button>
      </div>
    </div>
  );
}
