import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Bold,
  Code,
  Ellipsis,
  FolderTree,
  Italic,
  Keyboard,
  KeyRound,
  ListFilter,
  MessageSquarePlus,
  MousePointerClick,
  Sparkles,
  Tag,
  Tags,
  Terminal,
  Type as TypeIcon,
  Underline,
  Wand2,
  Variable,
  type LucideIcon,
} from 'lucide-react';
import type { DitaElementSpec } from '@dita/core';
import { useInstantTitles } from './useInstantTitles';
import { useI18n } from '../../i18n/index.js';
import { getElementLabel } from '@dita/core';

const TAG_ICONS: Record<string, LucideIcon> = {
  b: Bold,
  i: Italic,
  u: Underline,
  codeph: Code,
  uicontrol: MousePointerClick,
  filepath: FolderTree,
  varname: Variable,
  keyword: KeyRound,
  term: Tag,
  ph: Tags,
  cmdname: Code,
  parmname: Code,
  apiname: Code,
  userinput: Keyboard,
  systemoutput: Terminal,
  wintitle: TypeIcon,
  option: ListFilter,
};

export interface InlineBubbleAnchor {
  /** Viewport y (px) of the bubble's top edge. */
  top: number;
  /** Viewport x (px) of the bubble's horizontal center before clamping. */
  left: number;
}

export interface InlineBubbleToolbarProps {
  anchor: InlineBubbleAnchor;
  contextTag: string | null;
  items: DitaElementSpec[];
  activeTags: Set<string>;
  onApply: (tag: string) => void;
  onOpenMore: (anchorEl: HTMLElement) => void;
  onClose: () => void;
  /** Present only when the document is editable; opens the AI assistant for the selection. */
  onAiRequest?: (kind: 'rewrite' | 'ask') => void;
  /** Phase 24: opens the review comment composer for the current selection. */
  onComment?: () => void;
}

const EDGE_GAP = 8;

/**
 * Floating quick toolbar shown above a text selection in the visual editor.
 * Every button applies a DITA inline element to the highlighted range and keeps
 * the editor selection intact (mousedown is prevented so focus never leaves the view).
 */
export function InlineBubbleToolbar({
  anchor,
  contextTag,
  items,
  activeTags,
  onApply,
  onOpenMore,
  onClose,
  onAiRequest,
  onComment,
}: InlineBubbleToolbarProps) {
  const { t, locale } = useI18n();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [left, setLeft] = useState(anchor.left);
  useInstantTitles(rootRef, { offset: 6, placement: 'top' });

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const width = el.offsetWidth;
    const viewportWidth = typeof window === 'undefined' ? 0 : window.innerWidth;
    const min = EDGE_GAP + width / 2;
    const max = viewportWidth - width / 2 - EDGE_GAP;
    setLeft(max <= min ? viewportWidth / 2 : Math.min(Math.max(anchor.left, min), max));
  }, [anchor.left, anchor.top, items.length]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    },
    [onClose],
  );

  return (
    <div
      ref={rootRef}
      className="dita-bubble"
      role="toolbar"
      aria-label={contextTag ? t('inlineToolbar.ariaContext', { tag: contextTag }) : t('inlineToolbar.aria')}
      style={{ top: anchor.top, left }}
      onKeyDown={handleKeyDown}
      data-testid="inline-bubble-toolbar"
    >
      {items.map((spec) => {
        const Icon = TAG_ICONS[spec.tag] ?? Tag;
        const pressed = activeTags.has(spec.tag);
        return (
          <button
            key={spec.tag}
            type="button"
            className="dita-bubble-btn"
            title={`<${spec.tag}> ${getElementLabel(spec, locale)}${spec.shortcut ? ` · ${spec.shortcut}` : ''}`}
            aria-label={t('inlineToolbar.convertAria', { tag: spec.tag })}
            aria-pressed={pressed}
            data-tag={spec.tag}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onApply(spec.tag)}
          >
            <Icon size={14} aria-hidden />
          </button>
        );
      })}
      {onComment ? (
        <>
          <span className="dita-bubble-sep" aria-hidden />
          <button
            type="button"
            className="dita-bubble-btn"
            title={t('review.comment.addTitle')}
            aria-label={t('review.comment.add')}
            aria-keyshortcuts="Control+Alt+M"
            data-testid="inline-bubble-comment"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onComment()}
          >
            <MessageSquarePlus size={14} aria-hidden />
          </button>
        </>
      ) : null}
      {onAiRequest ? (
        <>
          <span className="dita-bubble-sep" aria-hidden />
          <button
            type="button"
            className="dita-bubble-btn"
            title={t('inlineToolbar.rewrite')}
            aria-label={t('inlineToolbar.rewrite')}
            data-ai-action="rewrite"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onAiRequest('rewrite')}
          >
            <Wand2 size={14} aria-hidden />
          </button>
          <button
            type="button"
            className="dita-bubble-btn"
            title={t('inlineToolbar.ask')}
            aria-label={t('inlineToolbar.ask')}
            data-ai-action="ask"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onAiRequest('ask')}
          >
            <Sparkles size={14} aria-hidden />
          </button>
        </>
      ) : null}
      <span className="dita-bubble-sep" aria-hidden />
      <button
        ref={moreBtnRef}
        type="button"
        className="dita-bubble-btn"
        title={t('inlineToolbar.more')}
        aria-label={t('inlineToolbar.more')}
        data-tag="__more__"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const el = moreBtnRef.current;
          if (el) onOpenMore(el);
        }}
      >
        <Ellipsis size={14} aria-hidden />
      </button>
    </div>
  );
}
