import { useEffect, useMemo, useRef, useState } from 'react';
import { AtSign, ChevronDown, ChevronRight, FileCode2, MessageSquarePlus } from 'lucide-react';
import type { IdentityUser } from '../services/identity-api';
import { useI18n } from '../i18n/index.js';

export interface ReviewComposerSubmission {
  body: string;
  suggestedText: string | null;
  mentionedUserIds: string[];
  /** Write an Oxygen-compatible `<?oxy_comment_start?>` pair into the topic XML. */
  writeXml: boolean;
}

export interface ReviewCommentComposerProps {
  /** Quote of the anchored selection, shown as context above the body field. */
  selectedText: string;
  /** Writer / admin with an editable document: XML comments can be written. */
  canEdit: boolean;
  hasSelection: boolean;
  members: IdentityUser[];
  busy?: boolean;
  onSubmit: (submission: ReviewComposerSubmission) => void;
  onCancel: () => void;
}

interface MentionQuery {
  start: number;
  query: string;
}

/**
 * Inline composer for a new SME review thread.
 *
 * Three things are deliberately part of the first screen: the anchored quote (so the author knows
 * what they are commenting on), a body field with `@` member autocomplete, and an optional
 * "Suggested replacement" box that later drives the one-click *Apply Suggestion* flow. Writing the
 * comment as an Oxygen XML PI is an opt-in checkbox, never the default.
 */
export function ReviewCommentComposer({
  selectedText,
  canEdit,
  hasSelection,
  members,
  busy = false,
  onSubmit,
  onCancel,
}: ReviewCommentComposerProps) {
  const { t } = useI18n();
  const [body, setBody] = useState('');
  const [suggestedText, setSuggestedText] = useState('');
  const [suggestedOpen, setSuggestedOpen] = useState(false);
  const [writeXml, setWriteXml] = useState(false);
  const [mentionedUserIds, setMentionedUserIds] = useState<string[]>([]);
  const [mention, setMention] = useState<MentionQuery | null>(null);
  const [activeMentionIndex, setActiveMentionIndex] = useState(0);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    bodyRef.current?.focus();
  }, []);

  const mentionCandidates = useMemo(() => {
    if (!mention) return [];
    const query = mention.query.toLowerCase();
    return members
      .filter((member) => member.displayName.toLowerCase().includes(query))
      .slice(0, 6);
  }, [mention, members]);

  useEffect(() => {
    setActiveMentionIndex(0);
  }, [mention?.start, mention?.query]);

  const syncMentionQuery = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (!match) {
      setMention(null);
      return;
    }
    const query = match[1] ?? '';
    setMention({ start: caret - query.length - 1, query });
  };

  const applyMention = (member: IdentityUser) => {
    if (!mention) return;
    const el = bodyRef.current;
    const caret = el?.selectionStart ?? body.length;
    const nextBody = `${body.slice(0, mention.start)}@${member.displayName} ${body.slice(caret)}`;
    const nextCaret = mention.start + member.displayName.length + 2;
    setBody(nextBody);
    setMentionedUserIds((prev) => (prev.includes(member.id) ? prev : [...prev, member.id]));
    setMention(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const canSubmit = body.trim().length > 0 && !busy;

  const submit = () => {
    if (!canSubmit) return;
    onSubmit({
      body: body.trim(),
      suggestedText: suggestedText.trim() ? suggestedText.trim() : null,
      mentionedUserIds,
      writeXml: canEdit && hasSelection && writeXml,
    });
  };

  return (
    <form
      className="dita-review-composer"
      data-testid="review-comment-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="dita-review-composer-head">
        <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{t('review.comment.composerTitle')}</span>
      </div>

      {selectedText ? (
        <blockquote className="dita-review-quote" title={selectedText}>
          {selectedText}
        </blockquote>
      ) : null}

      <div className="relative">
        <textarea
          ref={bodyRef}
          className="dita-review-textarea"
          data-testid="review-composer-body"
          aria-label={t('review.comment.composerBodyLabel')}
          placeholder={t('review.comment.composerPlaceholder')}
          rows={3}
          value={body}
          disabled={busy}
          onChange={(event) => {
            setBody(event.target.value);
            syncMentionQuery(event.target.value, event.target.selectionStart ?? 0);
          }}
          onKeyDown={(event) => {
            if (mention && mentionCandidates.length > 0) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveMentionIndex((index) => (index + 1) % mentionCandidates.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveMentionIndex(
                  (index) => (index - 1 + mentionCandidates.length) % mentionCandidates.length,
                );
                return;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                const member = mentionCandidates[activeMentionIndex];
                if (member) {
                  event.preventDefault();
                  applyMention(member);
                  return;
                }
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setMention(null);
                return;
              }
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              onCancel();
            }
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          }}
        />
        {mention ? (
          mentionCandidates.length > 0 ? (
            <ul className="dita-review-mention-menu" role="listbox" data-testid="review-mention-menu">
              {mentionCandidates.map((member, index) => (
                <li key={member.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === activeMentionIndex}
                    className={`dita-review-mention-option ${
                      index === activeMentionIndex ? 'is-active' : ''
                    }`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applyMention(member);
                    }}
                  >
                    <span className="dita-review-avatar" style={{ backgroundColor: member.color }}>
                      {member.initials}
                    </span>
                    <span className="truncate">{member.displayName}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dita-review-mention-empty">{t('review.comment.noMembers')}</p>
          )
        ) : null}
      </div>

      {mentionedUserIds.length > 0 ? (
        <div className="dita-review-mention-pills">
          <AtSign className="h-3 w-3" aria-hidden="true" />
          {mentionedUserIds.map((id) => {
            const member = members.find((item) => item.id === id);
            if (!member) return null;
            return (
              <span key={id} className="dita-review-mention-pill">
                {member.displayName}
              </span>
            );
          })}
        </div>
      ) : null}

      <button
        type="button"
        className="dita-review-composer-toggle"
        aria-expanded={suggestedOpen}
        data-testid="review-composer-suggested-toggle"
        onClick={() => setSuggestedOpen((open) => !open)}
      >
        {suggestedOpen ? (
          <ChevronDown className="h-3 w-3" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3 w-3" aria-hidden="true" />
        )}
        {t('review.comment.suggestedToggle')}
      </button>
      {suggestedOpen ? (
        <textarea
          className="dita-review-textarea"
          data-testid="review-composer-suggested"
          aria-label={t('review.comment.suggestedLabel')}
          placeholder={t('review.comment.suggestedPlaceholder')}
          rows={2}
          value={suggestedText}
          disabled={busy}
          onChange={(event) => setSuggestedText(event.target.value)}
        />
      ) : null}

      {canEdit && hasSelection ? (
        <label className="dita-review-checkbox" title={t('review.comment.writeXmlHint')}>
          <input
            type="checkbox"
            data-testid="review-composer-write-xml"
            checked={writeXml}
            onChange={(event) => setWriteXml(event.target.checked)}
          />
          <FileCode2 className="h-3 w-3" aria-hidden="true" />
          <span>{t('review.comment.writeXml')}</span>
        </label>
      ) : null}

      <div className="dita-review-composer-actions">
        <button
          type="button"
          className="dita-review-btn"
          onClick={onCancel}
          disabled={busy}
          data-testid="review-composer-cancel"
        >
          {t('review.comment.cancel')}
        </button>
        <button
          type="submit"
          className="dita-review-btn dita-review-btn-primary"
          disabled={!canSubmit}
          data-testid="review-composer-submit"
        >
          {busy ? t('review.comment.saving') : t('review.comment.submit')}
        </button>
      </div>
    </form>
  );
}
