import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { computeRelativeDitaHref, type KeyspaceResult, type RawAttrs } from '@dita/core';
import { Image as ImageIcon, Link2, Upload, X } from 'lucide-react';
import type { UploadAssetResult } from '../services/workspace-api';

export interface ImageDialogValue {
  href: string;
  keyref: string;
  alt: string;
  placement: 'inline' | 'break';
}

/**
 * Pure image-mode initialization (unit-testable without a DOM): edit mode prefills from the
 * target image untouched; insert mode keeps the workspace/default href and alt.
 */
export function resolveImageDialogState(
  initialImage: ImageDialogValue | null | undefined,
  defaultHref: string,
  defaultAlt: string,
): { href: string; keyref: string; alt: string; placement: 'inline' | 'break' } {
  if (initialImage) {
    return {
      href: initialImage.href,
      keyref: initialImage.keyref,
      alt: initialImage.alt,
      placement: initialImage.placement,
    };
  }
  return { href: defaultHref, keyref: '', alt: defaultAlt, placement: 'break' };
}

export interface XrefImageDialogProps {
  mode: 'xref' | 'image' | null;
  activeDocPath?: string | null;
  workspaceMode?: 'api' | 'memory';
  workspaceTopics?: string[];
  workspaceImages?: string[];
  topicTitles?: Record<string, string>;
  keyspace?: KeyspaceResult | null;
  onUploadImage?: (
    file: File,
    targetDir: string,
    fromDocPath?: string,
  ) => Promise<UploadAssetResult>;
  resolvePreviewUrl?: (href: string) => string | null;
  /** Edit mode: prefill from this image (from the canvas NodeView / AttributesPanel). */
  initialImage?: ImageDialogValue | null;
  onClose: () => void;
  onConfirmXref: (attrs: RawAttrs, linkText: string) => void;
  onConfirmImage: (value: ImageDialogValue) => void;
}

export function XrefImageDialog({
  mode,
  activeDocPath,
  workspaceMode = 'memory',
  workspaceTopics = [],
  workspaceImages = [],
  topicTitles = {},
  keyspace = null,
  onUploadImage,
  resolvePreviewUrl,
  initialImage = null,
  onClose,
  onConfirmXref,
  onConfirmImage,
}: XrefImageDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const isEditingImage = mode === 'image' && Boolean(initialImage);

  const [href, setHref] = useState('');
  const [keyref, setKeyref] = useState('');
  const [text, setText] = useState('');
  const [scope, setScope] = useState('local');
  const [format, setFormat] = useState('dita');
  const [placement, setPlacement] = useState<'break' | 'inline'>('break');
  const [alt, setAlt] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);

  // Latest workspace/locale values for the open-effect below: the dialog must initialize only
  // when it opens (or the edit target changes), never on an upload-driven list refresh.
  const latestRef = useRef({ activeDocPath, workspaceTopics, workspaceImages, topicTitles, t });
  latestRef.current = { activeDocPath, workspaceTopics, workspaceImages, topicTitles, t };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (mode) {
      const { activeDocPath: docPath, workspaceTopics: topics, workspaceImages: images, topicTitles: titles, t: translateFn } =
        latestRef.current;
      const defaultTopic = topics.find((t) => t !== docPath) ?? topics[0];
      const defaultImage = images[0];

      if (mode === 'xref') {
        const rel =
          defaultTopic && docPath
            ? computeRelativeDitaHref(docPath, defaultTopic)
            : '../concepts/dita-architecture.dita';
        setHref(rel);
        setText(defaultTopic && titles[defaultTopic] ? titles[defaultTopic]! : translateFn('xref.defaultText'));
      } else if (initialImage) {
        // Edit mode: prefill from the target image, keep placement untouched.
        const prefill = resolveImageDialogState(initialImage, '', '');
        setHref(prefill.href);
        setKeyref(prefill.keyref);
        setAlt(prefill.alt);
        setPlacement(prefill.placement);
      } else {
        const relImg =
          defaultImage && docPath
            ? computeRelativeDitaHref(docPath, defaultImage)
            : '../images/architecture.svg';
        const defaults = resolveImageDialogState(null, relImg, translateFn('xref.defaultAlt'));
        setHref(defaults.href);
        setText('');
        setKeyref(defaults.keyref);
        setPlacement(defaults.placement);
        setAlt(defaults.alt);
      }

      if (mode === 'xref') {
        setKeyref('');
        setScope('local');
        setFormat('dita');
      }
      setUploadErr(null);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
    // Deliberately keyed on the dialog mode + edit target only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, initialImage]);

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

  const handleUploadPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadErr(null);

    if (workspaceMode === 'api' && onUploadImage) {
      setUploading(true);
      try {
        const res = await onUploadImage(file, 'images', activeDocPath ?? undefined);
        setHref(res.relativeHref);
        setKeyref('');
        if (!alt || alt === t('xref.defaultAlt')) {
          setAlt(file.name.replace(/\.[^.]+$/, ''));
        }
      } catch (err) {
        setUploadErr(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading(false);
        e.target.value = '';
      }
      return;
    }

    // Memory mode fallback: embed uploaded image as data URL
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setHref(reader.result);
        setKeyref('');
        if (!alt || alt === t('xref.defaultAlt')) {
          setAlt(file.name.replace(/\.[^.]+$/, ''));
        }
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'xref') {
      const attrs: RawAttrs = [];
      if (href.trim()) attrs.push({ name: 'href', value: href.trim(), namespaceURI: null });
      if (keyref.trim()) attrs.push({ name: 'keyref', value: keyref.trim(), namespaceURI: null });
      if (scope) attrs.push({ name: 'scope', value: scope, namespaceURI: null });
      if (format) attrs.push({ name: 'format', value: format, namespaceURI: null });
      onConfirmXref(attrs, text.trim());
    } else if (mode === 'image') {
      onConfirmImage({
        href: href.trim(),
        keyref: keyref.trim(),
        alt: alt.trim(),
        placement,
      });
    }
    dialogRef.current?.close('ok');
  };

  // Keyref-only images preview through the Root Map keyspace resolution.
  const keyResolvedHref = (() => {
    if (mode !== 'image' || href.trim() || !keyref.trim() || !keyspace) return null;
    const def = keyspace.keys[keyref.trim()];
    if (!def?.resolvedHref) return null;
    return activeDocPath ? computeRelativeDitaHref(activeDocPath, def.resolvedHref) : def.resolvedHref;
  })();
  const previewHref = href.trim() || keyResolvedHref;

  const previewUrl =
    mode === 'image' && previewHref ? (resolvePreviewUrl?.(previewHref) ?? null) : null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="dita-dialog w-full max-w-md rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <h2 id={titleId} className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900">
          {mode === 'image' ? (
            <>
              <ImageIcon className="h-4 w-4 text-blue-600" aria-hidden="true" />
              {isEditingImage ? t('xref.dialogTitleImageEdit') : t('xref.dialogTitleImage')}
            </>
          ) : (
            <>
              <Link2 className="h-4 w-4 text-blue-600" aria-hidden="true" />
              {t('xref.dialogTitleXref')}
            </>
          )}
        </h2>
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
        {/* Quick workspace picker + image upload */}
        {mode === 'image' ? (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-slate-700">{t('xref.uploadOrPick')}</span>
              <button
                type="button"
                disabled={uploading}
                onClick={() => uploadInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Upload className="h-3 w-3" aria-hidden="true" />
                {uploading ? t('xref.uploading') : t('xref.upload')}
              </button>
              <input
                ref={uploadInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.gif,.svg,.webp,.avif"
                onChange={handleUploadPicked}
                className="hidden"
                aria-hidden="true"
              />
            </div>

            {workspaceImages.length > 0 ? (
              <select
                aria-label={t('xref.pickExistingImageAria')}
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  const rel = activeDocPath
                    ? computeRelativeDitaHref(activeDocPath, e.target.value)
                    : e.target.value;
                  setHref(rel);
                  setKeyref('');
                }}
                className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] focus:border-blue-500 focus:outline-none"
              >
                <option value="">{t('xref.pickExistingImage')}</option>
                {workspaceImages.map((img) => (
                  <option key={img} value={img}>
                    {img}
                  </option>
                ))}
              </select>
            ) : null}

            {uploadErr ? <p className="text-[11px] text-rose-600">{uploadErr}</p> : null}
          </div>
        ) : workspaceTopics.length > 0 ? (
          <div>
            <label htmlFor="xref-ws-topic" className="mb-1 block font-medium text-slate-700">
              {t('xref.quickPickTopic')}
            </label>
            <select
              id="xref-ws-topic"
              value=""
              onChange={(e) => {
                if (!e.target.value) return;
                const rel = activeDocPath
                  ? computeRelativeDitaHref(activeDocPath, e.target.value)
                  : e.target.value;
                setHref(rel);
                if (topicTitles[e.target.value]) {
                  setText(topicTitles[e.target.value]!);
                }
              }}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] focus:border-blue-500 focus:outline-none"
            >
              <option value="">{t('xref.pickTopic')}</option>
              {workspaceTopics.map((t) => (
                <option key={t} value={t}>
                  {t} {topicTitles[t] ? `— ${topicTitles[t]}` : ''}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div>
          <label htmlFor="ref-href" className="mb-1 block font-medium text-slate-700">
            {t('xref.targetPath')}
          </label>
          <input
            id="ref-href"
            type="text"
            autoFocus
            value={href}
            onChange={(e) => setHref(e.target.value)}
            placeholder={
              mode === 'xref'
                ? t('xref.targetPathPlaceholder')
                : '../images/diagram.svg'
            }
            className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none"
          />
        </div>

        {previewUrl ? (
          <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 p-2">
            <img
              src={previewUrl}
              alt={alt || t('xref.previewAlt')}
              className="max-h-28 max-w-full rounded object-contain"
            />
          </div>
        ) : null}

        <div>
          <label htmlFor="ref-keyref" className="mb-1 block font-medium text-slate-700">
            {t('xref.keyrefLabel')}
          </label>
          <div className="space-y-1">
            <input
              id="ref-keyref"
              type="text"
              value={keyref}
              onChange={(e) => setKeyref(e.target.value)}
              placeholder={t('xref.keyrefPlaceholder')}
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none"
            />
            {keyspace && Object.keys(keyspace.keys).length > 0 ? (
              <select
                aria-label={t('xref.pickKeyrefAria')}
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  setKeyref(e.target.value);
                  setHref('');
                  const def = keyspace.keys[e.target.value];
                  if (def && !text.trim() && (def.inlineText || def.targetTitle)) {
                    setText(def.inlineText ?? def.targetTitle ?? '');
                  }
                }}
                className="w-full rounded-lg border border-dashed border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] text-slate-700 focus:border-blue-500 focus:outline-none"
              >
                <option value="">{t('xref.pickKeyref')}</option>
                {Object.values(keyspace.keys)
                  .sort((a, b) => a.qualifiedKey.localeCompare(b.qualifiedKey))
                  .map((def) => (
                    <option key={def.qualifiedKey} value={def.qualifiedKey}>
                      {def.qualifiedKey}
                      {def.inlineText ? ` — ${def.inlineText}` : def.resolvedHref ? ` → ${def.resolvedHref}` : ''}
                    </option>
                  ))}
              </select>
            ) : null}
          </div>
        </div>

        {mode === 'xref' ? (
          <>
            <div>
              <label htmlFor="ref-text" className="mb-1 block font-medium text-slate-700">
                {t('xref.linkTextLabel')}
              </label>
              <input
                id="ref-text"
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={t('xref.linkTextPlaceholder')}
                className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="ref-scope" className="mb-1 block font-medium text-slate-700">
                  scope
                </label>
                <select
                  id="ref-scope"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none"
                >
                  <option value="local">local</option>
                  <option value="peer">peer</option>
                  <option value="external">external</option>
                </select>
              </div>
              <div>
                <label htmlFor="ref-format" className="mb-1 block font-medium text-slate-700">
                  format
                </label>
                <select
                  id="ref-format"
                  value={format}
                  onChange={(e) => setFormat(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none"
                >
                  <option value="dita">dita</option>
                  <option value="html">html</option>
                  <option value="pdf">pdf</option>
                  <option value="ditamap">ditamap</option>
                </select>
              </div>
            </div>
          </>
        ) : (
          <>
            <div>
              <label htmlFor="img-alt" className="mb-1 block font-medium text-slate-700">
                {t('xref.altLabel')}
              </label>
              <input
                id="img-alt"
                type="text"
                value={alt}
                onChange={(e) => setAlt(e.target.value)}
                placeholder={t('xref.altPlaceholder')}
                className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="img-placement" className="mb-1 block font-medium text-slate-700">
                {t('xref.placement')}
              </label>
              <select
                id="img-placement"
                value={placement}
                disabled={isEditingImage}
                onChange={(e) => setPlacement(e.target.value as 'break' | 'inline')}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none disabled:opacity-60"
              >
                <option value="break">{t('xref.placementBreak')}</option>
                <option value="inline">{t('xref.placementInline')}</option>
              </select>
            </div>
          </>
        )}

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
            className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white hover:bg-blue-700"
          >
            {isEditingImage ? t('xref.updateImage') : t('xref.confirm')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
