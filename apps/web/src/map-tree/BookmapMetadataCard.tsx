import { useEffect, useState } from 'react';
import { BookOpen, Info } from 'lucide-react';
import type { BookmapMetadata } from '@dita/core';
import { useI18n } from '../i18n/index.js';

export interface BookmapMetadataCardProps {
  /** Leaf values read from `<booktitle>` / `<bookmeta>`; missing leaves arrive as `undefined`. */
  metadata: BookmapMetadata;
  /**
   * Phase 17 parity with `MapOverviewPane`: a viewer (or an author who has not checked the map
   * out) still sees the values, but any edit attempt nudges the host instead of silently failing.
   */
  readOnly?: boolean;
  onReadOnlyEditAttempt?: () => void;
  /** Commits only the touched leaf so `updateBookmapMetadata()` keeps the Git diff minimal. */
  onChange?: (patch: Partial<BookmapMetadata>) => void;
}

type FieldKey = keyof BookmapMetadata;

interface FieldProps {
  fieldKey: FieldKey;
  label: string;
  value: string;
  readOnly: boolean;
  onReadOnlyEditAttempt?: () => void;
  onCommit: (key: FieldKey, value: string) => void;
}
function MetadataField({
  fieldKey,
  label,
  value,
  readOnly,
  onReadOnlyEditAttempt,
  onCommit,
}: FieldProps) {
  const [draft, setDraft] = useState(value);
  const inputId = `bookmap-field-${fieldKey}`;

  // External updates (check-in, undo, another writer) must win over a stale local draft.
  useEffect(() => {
    setDraft(value);
  }, [value]);

  return (
    <div className="min-w-0">
      <label
        htmlFor={inputId}
        className="block text-[11px] font-medium text-slate-500"
      >
        {label}
      </label>
      <input
        id={inputId}
        data-testid={`bookmap-field-${fieldKey}`}
        type="text"
        value={draft}
        readOnly={readOnly}
        aria-readonly={readOnly || undefined}
        onBeforeInput={
          readOnly
            ? (e) => {
                e.preventDefault();
                onReadOnlyEditAttempt?.();
              }
            : undefined
        }
        onChange={(e) => {
          if (readOnly) {
            onReadOnlyEditAttempt?.();
            return;
          }
          setDraft(e.target.value);
        }}
        onBlur={() => {
          if (readOnly) return;
          if (draft !== value) onCommit(fieldKey, draft);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        className={`mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none ${
          readOnly ? 'cursor-default bg-slate-50 text-slate-600' : ''
        }`}
      />
    </div>
  );
}

/**
 * Phase 25 Stage 3 — first-class `<bookmap>` metadata editing.
 *
 * Groups the OASIS `<booktitle>` and `<bookmeta>` leaves into one Slate-consistent form. The main
 * title is the same value the Map Overview title input edits (`<mainbooktitle>`), and every other
 * leaf feeds the Phase 15 PDF cover / header typography.
 */
export function BookmapMetadataCard({
  metadata,
  readOnly = false,
  onReadOnlyEditAttempt,
  onChange,
}: BookmapMetadataCardProps) {
  const { t } = useI18n();

  const commit = (key: FieldKey, value: string) => {
    onChange?.({ [key]: value } as Partial<BookmapMetadata>);
  };

  const field = (key: FieldKey) => (
    <MetadataField
      key={key}
      fieldKey={key}
      label={t(`bookmap.field.${key}` as Parameters<typeof t>[0])}
      value={metadata[key] ?? ''}
      readOnly={readOnly}
      {...(onReadOnlyEditAttempt ? { onReadOnlyEditAttempt } : {})}
      onCommit={commit}
    />
  );

  return (
    <section
      data-testid="bookmap-metadata-card"
      aria-label={t('bookmap.card.title')}
      className="rounded-xl border border-slate-200 bg-slate-50/70 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
          <BookOpen className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />
          {t('bookmap.card.title')}
        </h3>
        <span className="rounded bg-sky-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-sky-800">
          &lt;bookmap&gt;
        </span>
      </div>

      <p className="mt-1.5 inline-flex items-start gap-1 text-[11px] text-slate-500">
        <Info className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
        <span>{t('bookmap.card.hint')}</span>
      </p>

      {readOnly ? (
        <p
          data-testid="bookmap-readonly-hint"
          className="mt-1.5 text-[11px] font-medium text-amber-700"
        >
          {t('bookmap.readOnlyHint')}
        </p>
      ) : null}

      <div className="mt-3 space-y-3">
        <fieldset className="space-y-2">
          <legend className="font-mono text-[10.5px] font-semibold text-slate-500">
            {t('bookmap.group.booktitle')}
          </legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {field('mainbooktitle')}
            {field('booktitlealt')}
            {field('booklibrary')}
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="font-mono text-[10.5px] font-semibold text-slate-500">
            {t('bookmap.group.bookmeta')}
          </legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            {field('author')}
            {field('publisher')}
            {field('edition')}
            {field('booknumber')}
            {field('isbn')}
            {field('copyrightHolder')}
            {field('copyrightFirstYear')}
            {field('copyrightLastYear')}
          </div>
        </fieldset>
      </div>
    </section>
  );
}
