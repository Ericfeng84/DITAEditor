import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowUpRight, KeyRound, Loader2, Wand2, X } from 'lucide-react';
import type {
  ReferenceEdge,
  ReferenceKind,
  WhereUsedResult,
  WhereUsedTarget,
} from '../services/search-refactor-api.js';
import { useI18n } from '../i18n/index.js';

export interface WhereUsedDrawerProps {
  open: boolean;
  /** Display name of the target (file name, key, `#id`). */
  targetLabel: string;
  target: WhereUsedTarget | null;
  result: WhereUsedResult | null;
  loading: boolean;
  error: string | null;
  /** `writer`/`admin` only: shows the Safe Rename CTA. */
  canRename: boolean;
  onClose: () => void;
  onJump: (edge: ReferenceEdge) => void;
  onSafeRename?: (target: WhereUsedTarget) => void;
}

const FILTERABLE_KINDS: ReferenceKind[] = [
  'xref',
  'link',
  'conref',
  'conkeyref',
  'keyref',
  'image',
  'map-topicref',
  'map-mapref',
  'map-keydef',
  'ditavalref',
];

/**
 * Slide-over "Where used" panel. Read-only: it lists direct and Key-indirect references and hands
 * the target back to the shell when the author asks for a safe rename.
 */
export function WhereUsedDrawer({
  open,
  targetLabel,
  target,
  result,
  loading,
  error,
  canRename,
  onClose,
  onJump,
  onSafeRename,
}: WhereUsedDrawerProps) {
  const { t } = useI18n();
  const [kindFilter, setKindFilter] = useState<ReferenceKind | 'all'>('all');
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (open) setKindFilter('all');
  }, [open, target]);

  const references = result?.references ?? [];
  const availableKinds = useMemo(() => {
    const seen = new Set(references.map((edge) => edge.kind));
    return FILTERABLE_KINDS.filter((kind) => seen.has(kind));
  }, [references]);
  const visible = useMemo(
    () => (kindFilter === 'all' ? references : references.filter((edge) => edge.kind === kindFilter)),
    [references, kindFilter],
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end" data-testid="where-used-drawer-root">
      <div
        className="absolute inset-0 bg-slate-950/30"
        onClick={onClose}
        aria-hidden="true"
        data-testid="where-used-backdrop"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('sr.whereUsed.title')}
        data-testid="where-used-drawer"
        className="relative flex h-full w-[min(420px,92vw)] flex-col border-l border-slate-200 bg-white shadow-2xl"
      >
        <header className="flex shrink-0 items-start gap-2 border-b border-slate-200 px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <h2 className="text-xs font-semibold text-slate-800">{t('sr.whereUsed.title')}</h2>
            <p className="mt-0.5 truncate font-mono text-[11px] text-slate-600" title={targetLabel}>
              {targetLabel}
            </p>
            {result ? (
              <p className="mt-0.5 text-[10.5px] text-slate-400">
                {t('sr.whereUsed.total', { count: result.totalCount })}
                {result.rootMapPath
                  ? ` · ${t('sr.whereUsed.rootMap', { path: result.rootMapPath })}`
                  : ''}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('sr.whereUsed.close')}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </header>

        {result ? (
          <div className="grid shrink-0 grid-cols-3 gap-1 border-b border-slate-200 bg-slate-50/70 px-3 py-2">
            <Metric label={t('sr.whereUsed.directLabel')} value={result.directCount} />
            <Metric label={t('sr.whereUsed.indirectLabel')} value={result.indirectCount} />
            <Metric label={t('sr.whereUsed.totalLabel')} value={result.totalCount} />
          </div>
        ) : null}

        {result && result.indirectCount > 0 ? (
          <p className="shrink-0 border-b border-slate-200 bg-blue-50/60 px-3 py-1.5 text-[10.5px] leading-snug text-blue-900">
            {t('sr.whereUsed.indirectNote')}
          </p>
        ) : null}

        {availableKinds.length > 1 ? (
          <div
            className="flex shrink-0 flex-wrap gap-1 border-b border-slate-200 px-3 py-1.5"
            role="group"
            aria-label={t('sr.whereUsed.filterAria')}
          >
            {(['all', ...availableKinds] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                aria-pressed={kindFilter === kind}
                data-testid={`where-used-filter-${kind}`}
                onClick={() => setKindFilter(kind)}
                className={`rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] transition-colors ${
                  kindFilter === kind
                    ? 'border-blue-500 bg-blue-50 text-blue-800'
                    : 'border-slate-200 text-slate-500 hover:bg-slate-50'
                }`}
              >
                {kind === 'all' ? t('sr.whereUsed.filter.all') : kind}
              </button>
            ))}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-auto" data-testid="where-used-list">
          {loading ? (
            <p className="flex items-center gap-1.5 px-3 py-3 text-[11px] text-slate-500">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              {t('sr.whereUsed.loading')}
            </p>
          ) : error ? (
            <p className="flex items-start gap-1 px-3 py-3 text-[11px] text-rose-700" role="alert">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              {error}
            </p>
          ) : visible.length === 0 ? (
            <p className="px-3 py-3 text-[11px] text-slate-400">{t('sr.whereUsed.empty')}</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {visible.map((edge) => (
                <li key={edge.id}>
                  <button
                    type="button"
                    onClick={() => onJump(edge)}
                    title={t('sr.whereUsed.jump', { line: edge.line })}
                    data-testid="where-used-row"
                    data-file-path={edge.sourceFilePath}
                    className="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-slate-50"
                  >
                    <span className="flex items-center gap-1">
                      <span className="shrink-0 rounded bg-slate-100 px-1 font-mono text-[9px] font-semibold text-slate-600">
                        {edge.kind}
                      </span>
                      <span
                        className="truncate font-mono text-[10.5px] text-slate-700"
                        title={edge.sourceFilePath}
                      >
                        {edge.sourceFilePath}
                      </span>
                      <span className="ml-auto shrink-0 font-mono text-[9.5px] text-slate-400">
                        L{edge.line}
                      </span>
                      <ArrowUpRight className="h-2.5 w-2.5 shrink-0 text-slate-300" aria-hidden="true" />
                    </span>
                    <span className="truncate font-mono text-[9.5px] text-slate-400">
                      {t('sr.whereUsed.context', { line: edge.line, tag: edge.sourceTagName })}
                      {edge.viaKey ? (
                        <span className="ml-1 inline-flex items-center gap-0.5 text-blue-700">
                          <KeyRound className="h-2.5 w-2.5" aria-hidden="true" />
                          {t('sr.whereUsed.viaKey', { key: edge.viaKey })}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {canRename && target && onSafeRename ? (
          <footer className="shrink-0 border-t border-slate-200 p-2">
            <button
              type="button"
              onClick={() => onSafeRename(target)}
              data-testid="where-used-safe-rename"
              className="inline-flex w-full items-center justify-center gap-1 rounded-md bg-blue-600 px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-500"
            >
              <Wand2 className="h-3 w-3" aria-hidden="true" />
              {t('sr.whereUsed.safeRename')}
            </button>
          </footer>
        ) : null}
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0 rounded border border-slate-200 bg-white px-1.5 py-1">
      <div className="truncate text-[9px] text-slate-400" title={label}>
        {label}
      </div>
      <div className="font-mono text-[13px] font-semibold text-slate-800">{value}</div>
    </div>
  );
}
