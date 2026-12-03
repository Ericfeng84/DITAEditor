import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Regex as RegexIcon,
  Replace as ReplaceIcon,
  ReplaceAll as ReplaceAllIcon,
  Undo2,
  WholeWord,
  X,
} from 'lucide-react';
import { useI18n } from '../../i18n/index.js';
import type { VisualFindPatch, VisualFindState } from './find-plugin';

export interface VisualFindBarProps {
  state: VisualFindState;
  /** Read-only topics still allow finding; the replace row is hidden with a check-out hint. */
  readOnly?: boolean;
  onPatch: (patch: VisualFindPatch) => void;
  onNext: () => void;
  onPrev: () => void;
  onReplace: () => void;
  onReplaceAll: () => void;
  /**
   * The editor stacks each replacement as its own history step, so an explicit affordance can take
   * exactly one back without asking the author to remember that a keyboard undo would do it.
   */
  canUndoReplace?: boolean;
  onUndoReplace?: () => void;
  onClose: () => void;
}

const TOGGLE_BASE =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border transition-colors';
const TOGGLE_IDLE =
  'border-transparent text-slate-500 hover:bg-slate-100 hover:text-slate-700';
const TOGGLE_ACTIVE = 'border-amber-300 bg-amber-100 text-amber-800';
const ICON_BUTTON =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40';
const ACTION_BUTTON =
  'shrink-0 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 disabled:cursor-not-allowed disabled:opacity-40';

/**
 * In-document find & replace bar for the visual editor.
 *
 * It is rendered *inside* the visual document pane (under the formatting row and above the paper),
 * never across `EditorTabBar` / `TopicInspector` — the workbench shell rule keeps every
 * document-scoped affordance within its own pane (`docs/design/workbench-ux-architecture.md`).
 * All copy comes from `visualFind.*` catalogue keys so zh-CN and en stay in parity.
 */
export function VisualFindBar({
  state,
  readOnly = false,
  onPatch,
  onNext,
  onPrev,
  onReplace,
  onReplaceAll,
  canUndoReplace = false,
  onUndoReplace,
  onClose,
}: VisualFindBarProps) {
  const { t } = useI18n();
  const queryRef = useRef<HTMLInputElement | null>(null);
  const replaceRef = useRef<HTMLInputElement | null>(null);

  // Focus follows the bar: opening focuses the query field (with the pre-filled selection
  // selected), expanding replace jumps to the replacement field.
  useEffect(() => {
    if (!state.open) return;
    queryRef.current?.focus();
    queryRef.current?.select();
    // Only on the closed -> open transition, not on every query keystroke re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.open]);

  useEffect(() => {
    if (!state.open || !state.replaceOpen || readOnly) return;
    replaceRef.current?.focus();
    replaceRef.current?.select();
  }, [state.open, state.replaceOpen, readOnly]);

  if (!state.open) return null;

  const total = state.matches.length;
  const counter = total === 0 ? '0 / 0' : `${state.activeIndex + 1} / ${total}`;

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && key === 'f') {
      event.preventDefault();
      queryRef.current?.focus();
      queryRef.current?.select();
      return;
    }
    if (mod && key === 'h') {
      event.preventDefault();
      if (!readOnly) onPatch({ replaceOpen: true });
      replaceRef.current?.focus();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.target === replaceRef.current && !readOnly) {
        onReplace();
        return;
      }
      if (event.shiftKey) onPrev();
      else onNext();
    }
  };

  return (
    <div
      data-testid="visual-find-bar"
      role="search"
      aria-label={t('visualFind.barAria')}
      className="flex shrink-0 justify-end border-b border-slate-200 bg-white px-3 py-1.5 text-xs"
      onKeyDown={handleKeyDown}
    >
      <div className="flex w-full max-w-[680px] flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="visual-find-toggle-replace"
            aria-label={t('visualFind.toggleReplace')}
            aria-expanded={state.replaceOpen}
            title={t('visualFind.toggleReplace')}
            disabled={readOnly}
            onClick={() => onPatch({ replaceOpen: !state.replaceOpen })}
            className={`${TOGGLE_BASE} ${state.replaceOpen ? TOGGLE_ACTIVE : TOGGLE_IDLE}`}
          >
            <ChevronRight
              className={`h-3.5 w-3.5 transition-transform ${state.replaceOpen ? 'rotate-90' : ''}`}
              aria-hidden="true"
            />
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded-md border border-slate-300 bg-white px-1 py-0.5 focus-within:border-amber-400 focus-within:ring-2 focus-within:ring-amber-100">
            <input
              ref={queryRef}
              data-testid="visual-find-input"
              type="text"
              role="searchbox"
              value={state.query}
              placeholder={t('visualFind.inputPlaceholder')}
              aria-label={t('visualFind.inputAria')}
              aria-invalid={state.regexError ? true : undefined}
              onChange={(event) => onPatch({ query: event.target.value })}
              className="min-w-0 flex-1 bg-transparent px-1 py-0.5 text-xs text-slate-800 outline-none placeholder:text-slate-400"
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              data-testid="visual-find-case"
              aria-label={t('visualFind.caseSensitive')}
              aria-pressed={state.caseSensitive}
              title={t('visualFind.caseSensitive')}
              onClick={() => onPatch({ caseSensitive: !state.caseSensitive })}
              className={`${TOGGLE_BASE} ${state.caseSensitive ? TOGGLE_ACTIVE : TOGGLE_IDLE}`}
            >
              <CaseSensitive className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="visual-find-whole-word"
              aria-label={t('visualFind.wholeWord')}
              aria-pressed={state.wholeWord}
              title={t('visualFind.wholeWord')}
              onClick={() => onPatch({ wholeWord: !state.wholeWord })}
              className={`${TOGGLE_BASE} ${state.wholeWord ? TOGGLE_ACTIVE : TOGGLE_IDLE}`}
            >
              <WholeWord className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="visual-find-regex"
              aria-label={t('visualFind.regex')}
              aria-pressed={state.regex}
              title={t('visualFind.regex')}
              onClick={() => onPatch({ regex: !state.regex })}
              className={`${TOGGLE_BASE} ${state.regex ? TOGGLE_ACTIVE : TOGGLE_IDLE}`}
            >
              <RegexIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <span
            data-testid="visual-find-count"
            aria-live="polite"
            className={`shrink-0 font-mono text-[10.5px] tabular-nums ${
              total === 0 && state.query ? 'text-rose-600' : 'text-slate-500'
            }`}
          >
            {counter}
          </span>

          <button
            type="button"
            data-testid="visual-find-prev"
            aria-label={t('visualFind.prev')}
            title={t('visualFind.prev')}
            disabled={total === 0}
            onClick={onPrev}
            className={ICON_BUTTON}
          >
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="visual-find-next"
            aria-label={t('visualFind.next')}
            title={t('visualFind.next')}
            disabled={total === 0}
            onClick={onNext}
            className={ICON_BUTTON}
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {readOnly ? (
            <span
              data-testid="visual-find-readonly"
              className="shrink-0 text-[10.5px] text-slate-500"
            >
              {t('visualFind.readOnly')}
            </span>
          ) : null}

          <button
            type="button"
            data-testid="visual-find-close"
            aria-label={t('visualFind.close')}
            title={t('visualFind.close')}
            onClick={onClose}
            className={ICON_BUTTON}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {state.replaceOpen && !readOnly ? (
          <div className="flex items-center gap-1.5 pl-7">
            <div className="flex min-w-0 flex-1 items-center rounded-md border border-slate-300 bg-white px-1 py-0.5 focus-within:border-amber-400 focus-within:ring-2 focus-within:ring-amber-100">
              <input
                ref={replaceRef}
                data-testid="visual-replace-input"
                type="text"
                value={state.replaceText}
                placeholder={t('visualFind.replacePlaceholder')}
                aria-label={t('visualFind.replaceAria')}
                onChange={(event) => onPatch({ replaceText: event.target.value })}
                className="min-w-0 flex-1 bg-transparent px-1 py-0.5 text-xs text-slate-800 outline-none placeholder:text-slate-400"
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <button
              type="button"
              data-testid="visual-replace"
              title={t('visualFind.replace')}
              disabled={total === 0}
              onClick={onReplace}
              className={`${ACTION_BUTTON} inline-flex items-center gap-1`}
            >
              <ReplaceIcon className="h-3 w-3" aria-hidden="true" />
              {t('visualFind.replace')}
            </button>
            <button
              type="button"
              data-testid="visual-replace-all"
              title={t('visualFind.replaceAll')}
              disabled={total === 0}
              onClick={onReplaceAll}
              className={`${ACTION_BUTTON} inline-flex items-center gap-1`}
            >
              <ReplaceAllIcon className="h-3 w-3" aria-hidden="true" />
              {t('visualFind.replaceAll')}
            </button>
            <button
              type="button"
              data-testid="visual-find-undo-replace"
              title={t('visualFind.undoReplace')}
              disabled={!canUndoReplace || readOnly || !onUndoReplace}
              onClick={onUndoReplace}
              className={`${ACTION_BUTTON} inline-flex items-center gap-1`}
            >
              <Undo2 className="h-3 w-3" aria-hidden="true" />
              {t('visualFind.undoReplace')}
            </button>
          </div>
        ) : null}

        {state.regexError ? (
          <p data-testid="visual-find-regex-error" className="pl-7 text-[10.5px] text-rose-600">
            {t('visualFind.regexInvalid', { message: state.regexError })}
          </p>
        ) : null}
      </div>
    </div>
  );
}
