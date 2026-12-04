import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BookOpen, ExternalLink, X } from 'lucide-react';
import type { MessageKey } from '../../i18n/index.js';
import { useI18n } from '../../i18n/index.js';
import type { GlossaryHoverRequest } from './node-views';

export interface GlossaryHoverCardProps {
  /** Latest hover request from a `<term keyref>` / `<abbreviated-form keyref>` node view. */
  request: GlossaryHoverRequest | null;
  /** Called when the card decides to close (pointer left the card, or Escape). */
  onClose: () => void;
  /** Opens the glossary topic without changing the current editor view mode. */
  onOpenEntry?: (filePath: string) => void;
}

/** Card geometry: fixed width keeps the flip/clamp math deterministic before first measure. */
const CARD_WIDTH = 320;
const VIEWPORT_MARGIN = 12;
const ANCHOR_GAP = 8;
/** Grace period so the pointer can travel from the inline element onto the card. */
const CLOSE_DELAY_MS = 160;

const PART_OF_SPEECH_KEYS: Readonly<Record<string, MessageKey>> = {
  noun: 'glossaryCard.pos.noun',
  verb: 'glossaryCard.pos.verb',
  adjective: 'glossaryCard.pos.adjective',
  adverb: 'glossaryCard.pos.adverb',
  'proper noun': 'glossaryCard.pos.properNoun',
  other: 'glossaryCard.pos.other',
};

const STATUS_KEYS: Readonly<Record<string, MessageKey>> = {
  preferred: 'glossaryCard.status.preferred',
  optional: 'glossaryCard.status.optional',
  deprecated: 'glossaryCard.status.deprecated',
};

interface CardPosition {
  top: number;
  left: number;
  flipped: boolean;
}

/**
 * Viewport-clamped placement: centre the card on the anchor, clamp it inside the viewport
 * horizontally, and flip it above the anchor when there is not enough room below.
 */
function computeCardPosition(anchor: HTMLElement, card: HTMLElement | null): CardPosition {
  const rect = anchor.getBoundingClientRect();
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = card?.offsetWidth || CARD_WIDTH;
  const height = card?.offsetHeight || 180;

  const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN);
  const centered = rect.left + rect.width / 2 - width / 2;
  const left = Math.min(Math.max(centered, VIEWPORT_MARGIN), maxLeft);

  const below = rect.bottom + ANCHOR_GAP;
  const above = rect.top - ANCHOR_GAP - height;
  const fitsBelow = below + height <= viewportHeight - VIEWPORT_MARGIN;
  const flipped = !fitsBelow && above >= VIEWPORT_MARGIN;

  const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - height - VIEWPORT_MARGIN);
  const top = flipped ? above : Math.min(below, maxTop);

  return { top, left, flipped };
}

/**
 * Phase 25 Stage 1: rich hover card for glossary-backed key references.
 *
 * It is rendered by `VisualEditor` outside the ProseMirror DOM (`position: fixed`) so it can never
 * be clipped by the editor scroll container, and it stays open while the pointer travels from the
 * inline element onto the card.
 */
export function GlossaryHoverCard({ request, onClose, onOpenEntry }: GlossaryHoverCardProps) {
  const { t } = useI18n();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  /** Keeps the last payload alive while the card fades out after `request` became `null`. */
  const [rendered, setRendered] = useState<GlossaryHoverRequest | null>(request);
  const [visible, setVisible] = useState(request !== null);
  const [position, setPosition] = useState<CardPosition | null>(null);

  const cancelPendingClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (request) {
      cancelPendingClose();
      setRendered(request);
      setVisible(true);
      return;
    }
    cancelPendingClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setVisible(false);
    }, CLOSE_DELAY_MS);
  }, [request]);

  useEffect(() => cancelPendingClose, []);

  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setVisible(false);
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visible, onClose]);

  useLayoutEffect(() => {
    if (!rendered || !visible) return;
    const update = () => setPosition(computeCardPosition(rendered.anchor, cardRef.current));
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [rendered, visible]);

  if (!rendered) return null;

  const { glossary, keyref, targetFilePath } = rendered;
  const partOfSpeechKey = glossary.partOfSpeech
    ? PART_OF_SPEECH_KEYS[glossary.partOfSpeech]
    : undefined;
  const statusKey = glossary.status ? STATUS_KEYS[glossary.status] : undefined;
  const synonyms = glossary.synonyms?.filter((value) => value.trim() !== '') ?? [];
  const canOpenEntry = Boolean(targetFilePath && onOpenEntry);

  const detailRows: { label: string; value: string }[] = [];
  if (glossary.surfaceForm) {
    detailRows.push({ label: t('glossaryCard.surfaceForm'), value: glossary.surfaceForm });
  }
  if (glossary.acronym) {
    detailRows.push({ label: t('glossaryCard.acronym'), value: glossary.acronym });
  }
  if (glossary.abbreviation) {
    detailRows.push({ label: t('glossaryCard.abbreviation'), value: glossary.abbreviation });
  }
  if (glossary.shortForm) {
    detailRows.push({ label: t('glossaryCard.shortForm'), value: glossary.shortForm });
  }
  if (synonyms.length > 0) {
    detailRows.push({ label: t('glossaryCard.synonyms'), value: synonyms.join(', ') });
  }

  return (
    <div
      ref={cardRef}
      role="tooltip"
      data-testid="glossary-hover-card"
      data-flipped={position?.flipped ? 'true' : 'false'}
      className={`fixed z-50 rounded-lg border border-slate-200 bg-white p-3 text-slate-700 shadow-lg transition-opacity duration-150 ${
        visible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`}
      style={{
        top: position?.top ?? VIEWPORT_MARGIN,
        left: position?.left ?? VIEWPORT_MARGIN,
        width: CARD_WIDTH,
        maxWidth: `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`,
      }}
      onMouseEnter={() => {
        cancelPendingClose();
        setVisible(true);
      }}
      onMouseLeave={() => {
        cancelPendingClose();
        setVisible(false);
        onClose();
      }}
    >
      <div className="flex items-start gap-2">
        <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-600" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
            {t('glossaryCard.title')}
          </p>
          <p className="truncate text-sm font-semibold text-slate-900" data-testid="glossary-hover-term">
            {glossary.term}
          </p>
        </div>
        <button
          type="button"
          className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          aria-label={t('glossaryCard.closeAria')}
          onClick={() => {
            setVisible(false);
            onClose();
          }}
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>

      {(partOfSpeechKey || statusKey) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {partOfSpeechKey && (
            <span
              className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[11px] text-violet-800"
              data-testid="glossary-hover-pos"
            >
              {t('glossaryCard.partOfSpeech')}: {t(partOfSpeechKey)}
            </span>
          )}
          {statusKey && (
            <span
              className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-600"
              data-testid="glossary-hover-status"
            >
              {t('glossaryCard.status')}: {t(statusKey)}
            </span>
          )}
        </div>
      )}

      {detailRows.length > 0 && (
        <dl className="mt-2 space-y-1 text-xs">
          {detailRows.map((row) => (
            <div key={row.label} className="flex gap-2">
              <dt className="shrink-0 text-slate-400">{row.label}</dt>
              <dd className="min-w-0 flex-1 break-words text-slate-700">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="mt-2 border-t border-slate-100 pt-2">
        <p className="text-[11px] text-slate-400">{t('glossaryCard.definition')}</p>
        <p className="mt-0.5 line-clamp-4 text-xs leading-relaxed text-slate-700">
          {glossary.definition ?? t('glossaryCard.noDefinition')}
        </p>
      </div>

      {glossary.usage && (
        <div className="mt-2">
          <p className="text-[11px] text-slate-400">{t('glossaryCard.usage')}</p>
          <p className="mt-0.5 line-clamp-3 text-xs leading-relaxed text-slate-600">
            {glossary.usage}
          </p>
        </div>
      )}

      <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
        <span className="truncate text-[11px] text-slate-400">
          {t('glossaryCard.keyrefLabel', { key: keyref })}
        </span>
        {canOpenEntry && (
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            data-testid="glossary-hover-open"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (targetFilePath) onOpenEntry?.(targetFilePath);
            }}
          >
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
            {t('glossaryCard.openEntry')}
          </button>
        )}
      </div>
    </div>
  );
}
