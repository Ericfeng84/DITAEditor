import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { classifyDitaFileKind, computeRelativeDitaHref, type DitaMapKind } from '@dita/core';
import { Check, Link2, Search, X } from 'lucide-react';
import { useI18n } from '../i18n/index.js';
import type { MountExistingBatchItem } from '../store/editor-store/types';

/** Stable empty set so a host without mount information does not re-create it on every render. */
const NO_MOUNTED_FILES: ReadonlySet<string> = new Set<string>();

/**
 * Placement decision for a batch mount at a `<bookmap>` root: the store needs to know whether to
 * wrap the batch in a new `<chapter>`, mount the topics as top-level `<chapter>`/`<appendix>`, or
 * place them inside an existing container (`targetParentPath`).
 */
export interface MountExistingPlacement {
  targetParentPath?: number[] | null;
  wrapInNewChapterTitle?: string;
  rootMountTag?: 'chapter' | 'appendix';
}

/** Existing bookmap container the author may mount into (`<chapter>`, `<part>`, `<frontmatter>`…). */
export interface MountTargetContainer {
  label: string;
  tagName: string;
  parentPath: number[];
}

export interface MountExistingDialogProps {
  open: boolean;
  mapPath: string;
  parentLabel: string;
  availableFiles: string[];
  topicTitles: Record<string, string>;
  /** Files the target map already references — shown as a `Mounted` badge, never hidden. */
  mountedFiles?: ReadonlySet<string>;
  /** Real kind of the target map, so a `<bookmap>` root offers book-safe placements only. */
  mapKind?: DitaMapKind;
  /** Tag of the receiving element; `'bookmap'` marks the root-mount case. */
  parentTag?: string;
  /** Existing containers of the target map, offered as explicit mount targets. */
  targetContainers?: readonly MountTargetContainer[];
  /** false when `<appendices>` already exists, because a top-level `<appendix>` would be invalid. */
  allowRootAppendix?: boolean;
  onClose: () => void;
  /** Legacy single-file contract; still used when only one file is selected. */
  onConfirm?: (
    options: { targetFilePath: string; tagName: string; navtitle?: string },
    placement?: MountExistingPlacement,
  ) => void;
  /** Batch contract: one atomic map edit (a single undo step) for every selected file. */
  onConfirmBatch?: (items: MountExistingBatchItem[], placement?: MountExistingPlacement) => void;
}

/**
 * Phase 26 — mount existing workspace files under the selected map node.
 *
 * The dialog starts as a searchable multi-select checklist instead of a bare `<select>`: authors
 * mounting a chapter usually need five topics at once, and a native select forced five round-trips
 * (five map writes, five undo steps). It keeps the tag / navtitle controls because those are
 * per-reference decisions, but only exposes the navtitle input for a single selection — writing one
 * `navtitle` into ten `topicref`s would flatten every topic's own title.
 */
export function MountExistingDialog({
  open,
  mapPath,
  parentLabel,
  availableFiles,
  topicTitles,
  mountedFiles = NO_MOUNTED_FILES,
  mapKind,
  parentTag,
  targetContainers,
  allowRootAppendix = true,
  onClose,
  onConfirm,
  onConfirmBatch,
}: MountExistingDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const searchId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [search, setSearch] = useState('');
  const [unmountedOnly, setUnmountedOnly] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [tagName, setTagName] = useState('topicref');
  const [navtitle, setNavtitle] = useState('');
  // Bookmap root only: explicit placement (`new-chapter` / `root-chapter` / `root-appendix` /
  // `container:<index>`). `null` means “no explicit choice yet”, which follows the smart default.
  const [mountTargetChoice, setMountTargetChoice] = useState<string | null>(null);
  const [chapterTitle, setChapterTitle] = useState('');

  const mountableFiles = useMemo(
    () => availableFiles.filter((p) => p !== mapPath),
    [availableFiles, mapPath],
  );

  // Reset the whole draft every time the dialog opens, so a cancelled batch never leaks into the
  // next mount and a reopened dialog never starts with files from another node.
  useEffect(() => {
    if (!open) return;
    setSearch('');
    setUnmountedOnly(false);
    setSelected([]);
    setTagName('topicref');
    setNavtitle('');
    setMountTargetChoice(null);
    setChapterTitle('');
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  const visibleFiles = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return mountableFiles.filter((path) => {
      if (unmountedOnly && mountedFiles.has(path)) return false;
      if (!needle) return true;
      const title = topicTitles[path] ?? '';
      return path.toLowerCase().includes(needle) || title.toLowerCase().includes(needle);
    });
  }, [mountableFiles, mountedFiles, search, topicTitles, unmountedOnly]);

  const singleSelection = selected.length === 1 ? selected[0]! : null;
  // A `.ditamap` / `.bookmap` can only be referenced as `<mapref>`, so the control reflects that
  // instead of letting the author pick an invalid `<topicref>`.
  const autoSubmap = singleSelection ? classifyDitaFileKind(singleSelection) === 'ditamap' : false;
  const effectiveTagName = singleSelection
    ? autoSubmap
      ? 'mapref'
      : tagName === 'mapref'
        ? 'mapref'
        : 'topicref'
    : tagName;
  const previewHref = singleSelection ? computeRelativeDitaHref(mapPath, singleSelection) : '';

  // ---- Bookmap root placement ---------------------------------------------------------------
  // A `<topicref>` / `<mapref>` may never be a direct child of `<bookmap>`, so a root mount always
  // resolves to a chapter/appendix wrapper or an existing container. The default follows the batch:
  // several files or any sub-map need a new `<chapter>` (a `<mapref>` cannot be a bookmap child),
  // a single topic goes into an existing `<chapter>` when the book already has one.
  const isBookmapRoot = mapKind === 'bookmap' && parentTag === 'bookmap';
  const containers = targetContainers ?? [];
  const anySubmapSelected = selected.some((path) => classifyDitaFileKind(path) === 'ditamap');
  const defaultChapterTitle = t('mountDialog.defaultChapterTitle');
  const preferredChapterIndex = containers.findIndex((c) => c.tagName === 'chapter');
  const defaultMountTarget = !isBookmapRoot
    ? null
    : selected.length > 1 || anySubmapSelected || preferredChapterIndex < 0
      ? 'new-chapter'
      : `container:${preferredChapterIndex}`;

  // An explicit choice is honoured only while it still describes a legal placement.
  const resolvedMountTarget = (() => {
    if (!isBookmapRoot) return 'parent';
    const raw = mountTargetChoice ?? defaultMountTarget ?? 'new-chapter';
    if (raw.startsWith('container:')) {
      if (containers[Number(raw.slice('container:'.length))]) return raw;
      return preferredChapterIndex >= 0 ? `container:${preferredChapterIndex}` : 'new-chapter';
    }
    if (raw === 'root-chapter') return anySubmapSelected ? 'new-chapter' : 'root-chapter';
    if (raw === 'root-appendix') {
      return !allowRootAppendix || anySubmapSelected ? 'new-chapter' : 'root-appendix';
    }
    return 'new-chapter';
  })();

  const placementForTarget = (): MountExistingPlacement | undefined => {
    if (!isBookmapRoot) return undefined;
    if (resolvedMountTarget === 'new-chapter') {
      return { wrapInNewChapterTitle: chapterTitle.trim() || defaultChapterTitle };
    }
    if (resolvedMountTarget.startsWith('container:')) {
      const container = containers[Number(resolvedMountTarget.slice('container:'.length))];
      if (container) return { targetParentPath: container.parentPath };
      return { wrapInNewChapterTitle: chapterTitle.trim() || defaultChapterTitle };
    }
    return { rootMountTag: resolvedMountTarget === 'root-appendix' ? 'appendix' : 'chapter' };
  };

  const toggleFile = (path: string) => {
    const next = selected.includes(path)
      ? selected.filter((p) => p !== path)
      : [...selected, path];
    setSelected(next);
    if (next.length === 1) setNavtitle(topicTitles[next[0]!] ?? '');
    else if (next.length === 0) setNavtitle('');
  };

  const selectAllVisible = () => {
    const next = [...selected, ...visibleFiles.filter((path) => !selected.includes(path))];
    setSelected(next);
    if (next.length === 1) setNavtitle(topicTitles[next[0]!] ?? '');
  };

  const clearSelection = () => {
    setSelected([]);
    setNavtitle('');
  };

  const buildItems = (): MountExistingBatchItem[] =>
    selected.map((path) => ({
      targetFilePath: path,
      tagName: classifyDitaFileKind(path) === 'ditamap' ? 'mapref' : tagName,
      // Only a single selection can carry an explicit navtitle.
      navtitle: selected.length === 1 ? navtitle.trim() || undefined : undefined,
    }));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (selected.length === 0) return;
    const items = buildItems();
    // Only pass a placement for a bookmap-root mount, so every non-bookmap host keeps the
    // original single-argument callback contract.
    const placement = placementForTarget();
    if (onConfirmBatch) {
      if (placement) onConfirmBatch(items, placement);
      else onConfirmBatch(items);
    } else if (onConfirm) {
      for (const item of items) {
        if (placement) onConfirm(item, placement);
        else onConfirm(item);
      }
    }
    dialogRef.current?.close('ok');
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="dita-dialog w-full max-w-lg rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <div className="min-w-0">
          <h2 id={titleId} className="inline-flex items-center gap-1.5 text-sm font-semibold">
            <Link2 className="h-4 w-4 text-blue-600" aria-hidden="true" />
            <span>{t('mountDialog.title')}</span>
          </h2>
          <p className="mt-0.5 truncate text-xs text-slate-500">
            {t('mountDialog.location', { parent: parentLabel, path: mapPath })}
          </p>
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label={t('common.close')}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3 p-5 text-xs">
        <div>
          <label htmlFor={searchId} className="mb-1 block font-medium text-slate-700">
            {t('mountDialog.pickFile')}
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              id={searchId}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('mountDialog.searchPlaceholder')}
              aria-label={t('mountDialog.searchAria')}
              data-testid="mount-dialog-search"
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-600">
            <input
              type="checkbox"
              checked={unmountedOnly}
              onChange={(e) => setUnmountedOnly(e.target.checked)}
              data-testid="mount-dialog-unmounted-only"
              className="h-3.5 w-3.5 rounded border-slate-300"
            />
            {t('mountDialog.unmountedOnly')}
          </label>
          <div className="flex items-center gap-1.5">
            <span className="tabular-nums text-[11px] text-slate-500">
              {t('mountDialog.selectedCount', { count: selected.length })}
            </span>
            <button
              type="button"
              onClick={selectAllVisible}
              disabled={visibleFiles.length === 0}
              data-testid="mount-dialog-select-all"
              className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40"
            >
              {t('mountDialog.selectAllVisible')}
            </button>
            <button
              type="button"
              onClick={clearSelection}
              disabled={selected.length === 0}
              data-testid="mount-dialog-clear"
              className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40"
            >
              {t('mountDialog.clearSelection')}
            </button>
          </div>
        </div>

        <div
          role="group"
          aria-label={t('mountDialog.pickFile')}
          className="max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200"
        >
          {visibleFiles.length === 0 ? (
            <p className="px-3 py-4 text-center text-[11px] text-slate-500">
              {t('mountDialog.noMatch')}
            </p>
          ) : (
            visibleFiles.map((path) => {
              const checked = selected.includes(path);
              const mounted = mountedFiles.has(path);
              const kind = classifyDitaFileKind(path);
              return (
                <label
                  key={path}
                  data-testid={`mount-existing-${path}`}
                  className={`flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition-colors ${
                    checked ? 'bg-blue-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleFile(path)}
                    data-testid={`mount-existing-checkbox-${path}`}
                    className="h-3.5 w-3.5 shrink-0 rounded border-slate-300"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1">
                      <span className="truncate text-[11px] font-medium text-slate-800">
                        {topicTitles[path] || path.split('/').pop() || path}
                      </span>
                      {mounted ? (
                        <span
                          data-testid={`mount-existing-mounted-${path}`}
                          className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1 py-px text-[9px] font-semibold uppercase tracking-wide text-emerald-700"
                        >
                          <Check className="h-2.5 w-2.5" aria-hidden="true" />
                          {t('mountDialog.alreadyMounted')}
                        </span>
                      ) : null}
                    </span>
                    <span className="block truncate font-mono text-[10px] text-slate-400">{path}</span>
                  </span>
                  <span className="shrink-0 rounded bg-slate-100 px-1 py-px font-mono text-[9px] text-slate-500">
                    {kind === 'ditamap' ? '<mapref>' : '<topicref>'}
                  </span>
                </label>
              );
            })
          )}
        </div>

        {isBookmapRoot ? (
          <div
            data-testid="mount-bookmap-target"
            className="rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2"
          >
            <p className="text-[11px] font-semibold text-sky-900">{t('mountDialog.bookmapTarget')}</p>
            <div className="mt-1.5 space-y-1">
              <label className="flex items-start gap-1.5 text-[11px] text-slate-700">
                <input
                  type="radio"
                  name="mount-bookmap-target"
                  data-testid="mount-target-new-chapter"
                  checked={resolvedMountTarget === 'new-chapter'}
                  onChange={() => setMountTargetChoice('new-chapter')}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                />
                <span>{t('mountDialog.newChapterOption')}</span>
              </label>
              {resolvedMountTarget === 'new-chapter' ? (
                <div className="ml-5">
                  <label
                    htmlFor="mount-new-chapter-title"
                    className="mb-1 block text-[10px] font-medium text-slate-600"
                  >
                    {t('mountDialog.newChapterTitle')}
                  </label>
                  <input
                    id="mount-new-chapter-title"
                    type="text"
                    value={chapterTitle}
                    onChange={(e) => setChapterTitle(e.target.value)}
                    placeholder={defaultChapterTitle}
                    data-testid="mount-new-chapter-title"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1 text-xs focus:border-blue-500 focus:outline-none"
                  />
                </div>
              ) : null}
              {containers.map((container, index) => (
                <label
                  key={`${container.tagName}-${index}`}
                  className="flex items-start gap-1.5 text-[11px] text-slate-700"
                >
                  <input
                    type="radio"
                    name="mount-bookmap-target"
                    data-testid={`mount-target-container-${container.tagName}`}
                    checked={resolvedMountTarget === `container:${index}`}
                    onChange={() => setMountTargetChoice(`container:${index}`)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  />
                  <span>{container.label}</span>
                  <code className="font-mono text-[10px] text-slate-500">
                    &lt;{container.tagName}&gt;
                  </code>
                </label>
              ))}
              <label className="flex items-start gap-1.5 text-[11px] text-slate-700">
                <input
                  type="radio"
                  name="mount-bookmap-target"
                  data-testid="mount-target-root-chapter"
                  disabled={anySubmapSelected}
                  checked={resolvedMountTarget === 'root-chapter'}
                  onChange={() => setMountTargetChoice('root-chapter')}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                />
                <span>{t('mountDialog.rootChapterOption')}</span>
              </label>
              <label className="flex items-start gap-1.5 text-[11px] text-slate-700">
                <input
                  type="radio"
                  name="mount-bookmap-target"
                  data-testid="mount-target-root-appendix"
                  disabled={anySubmapSelected || !allowRootAppendix}
                  checked={resolvedMountTarget === 'root-appendix'}
                  onChange={() => setMountTargetChoice('root-appendix')}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                />
                <span>{t('mountDialog.rootAppendixOption')}</span>
              </label>
              {anySubmapSelected ? (
                <p data-testid="mount-bookmap-submap-hint" className="text-[10px] leading-snug text-amber-700">
                  {t('mountDialog.bookmapMaprefHint')}
                </p>
              ) : null}
              {!allowRootAppendix ? (
                <p data-testid="mount-bookmap-appendix-hint" className="text-[10px] leading-snug text-amber-700">
                  {t('mountDialog.appendixUnavailable')}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="mount-tag-select" className="mb-1 block font-medium text-slate-700">
              {t('mountDialog.refTag')}
            </label>
            <select
              id="mount-tag-select"
              value={effectiveTagName}
              disabled={autoSubmap}
              title={autoSubmap ? t('mountDialog.autoTagHint') : undefined}
              onChange={(e) => setTagName(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
            >
              <option value="topicref">&lt;topicref&gt;</option>
              <option value="mapref">&lt;mapref&gt;</option>
            </select>
            {autoSubmap ? (
              <p className="mt-1 text-[10px] text-slate-500">{t('mountDialog.autoTagHint')}</p>
            ) : null}
          </div>
          <div>
            <label htmlFor="mount-navtitle" className="mb-1 block font-medium text-slate-700">
              {t('mountDialog.navtitle')}
            </label>
            {singleSelection ? (
              <input
                id="mount-navtitle"
                type="text"
                value={navtitle}
                onChange={(e) => setNavtitle(e.target.value)}
                placeholder={t('mountDialog.navtitlePlaceholder')}
                className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
              />
            ) : (
              <p className="rounded-lg border border-dashed border-slate-200 px-2.5 py-1.5 text-[10px] leading-snug text-slate-500">
                {t('mountDialog.batchNavtitleHint')}
              </p>
            )}
          </div>
        </div>

        <div className="rounded-lg bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-600">
          {singleSelection ? (
            <>
              {t('mountDialog.hrefPreview')}
              <span className="text-blue-700">{previewHref || '—'}</span>
            </>
          ) : (
            <span>{t('mountDialog.hrefPreviewBatch', { count: selected.length })}</span>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="rounded-lg border border-slate-200 px-3.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={selected.length === 0}
            data-testid="mount-dialog-submit"
            className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
          >
            {selected.length > 1
              ? t('mountDialog.submitCount', { count: selected.length })
              : t('mountDialog.submit')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
