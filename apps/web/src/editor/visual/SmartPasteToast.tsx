/**
 * Phase 25 Stage 2 — Smart Paste toast.
 *
 * Non-blocking, compact bottom-right notice rendered inside the visual editor container. It
 * summarises what the Smart Paste engine produced, warns about external images that were
 * deliberately not downloaded, and offers a one-click "switch to plain text" that replaces the
 * converted content with the raw clipboard text in a single undoable transaction.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Sparkles, X } from 'lucide-react';
import { useI18n, type MessageKey } from '../../i18n';
import type { SmartPasteAppliedInfo } from './smart-paste-plugin';

export interface SmartPasteToastProps {
  info: SmartPasteAppliedInfo | null;
  onDismiss: () => void;
  /** Auto-dismiss delay in milliseconds; hover / focus pauses the timer. */
  autoDismissMs?: number;
}

const DEFAULT_AUTO_DISMISS_MS = 6000;

export function SmartPasteToast({
  info,
  onDismiss,
  autoDismissMs = DEFAULT_AUTO_DISMISS_MS,
}: SmartPasteToastProps) {
  const { t } = useI18n();
  const [paused, setPaused] = useState(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!info || paused) return undefined;
    const timer = window.setTimeout(() => onDismissRef.current(), autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [info, paused, autoDismissMs]);

  const warningKeys = useMemo(() => {
    if (!info) return [];
    const keys: MessageKey[] = [];
    const seen = new Set<string>();
    for (const warning of info.warnings) {
      if (warning.code === 'external-image') continue;
      const key: MessageKey =
        warning.code === 'table-flattened'
          ? 'smartPaste.warning.tableFlattened'
          : warning.code === 'section-downgraded'
            ? 'smartPaste.warning.sectionDowngraded'
            : 'smartPaste.warning.structureAdapted';
      if (seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
    return keys;
  }, [info]);

  const summary = useMemo(() => {
    if (!info) return '';
    if (info.sourceKind === 'image') {
      return t('smartPaste.summary.image', { images: info.stats.images });
    }
    const key: MessageKey =
      info.sourceKind === 'markdown'
        ? 'smartPaste.summary.markdown'
        : 'smartPaste.summary.html';
    return t(key, {
      paragraphs: info.stats.paragraphs,
      lists: info.stats.lists,
      tables: info.stats.tables,
      codeblocks: info.stats.codeblocks,
      images: info.stats.images,
    });
  }, [info, t]);

  const handlePlainText = useCallback(() => {
    if (!info) return;
    info.undoToPlainText();
    onDismiss();
  }, [info, onDismiss]);

  if (!info) return null;

  return (
    <div
      className="dita-smart-paste-toast absolute bottom-4 right-4 z-50 flex max-w-sm flex-col gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
      role="status"
      aria-live="polite"
      aria-label={t('smartPaste.aria')}
      data-testid="smart-paste-toast"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="flex items-start gap-2">
        <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" aria-hidden="true" />
        <span className="flex-1 leading-snug">{summary}</span>
        <button
          type="button"
          className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          onClick={onDismiss}
          aria-label={t('smartPaste.dismiss')}
          data-testid="smart-paste-dismiss-btn"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>

      {info.externalImageCount > 0 ? (
        <div
          className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400"
          data-testid="smart-paste-external-warning"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t('smartPaste.externalImage', { count: info.externalImageCount })}</span>
        </div>
      ) : null}

      {warningKeys.map((key) => (
        <p key={key} className="pl-5 text-[11px] text-slate-500 dark:text-slate-400">
          {t(key)}
        </p>
      ))}

      {info.rawPlainText ? (
        <div className="flex justify-end">
          <button
            type="button"
            className="rounded border border-slate-300 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            onClick={handlePlainText}
            data-testid="smart-paste-plain-btn"
          >
            {t('smartPaste.plainButton')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default SmartPasteToast;
