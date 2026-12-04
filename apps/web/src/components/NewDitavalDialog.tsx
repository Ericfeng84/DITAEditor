import { useEffect, useId, useRef, useState } from 'react';
import { Filter, X } from 'lucide-react';
import { useI18n } from '../i18n/index.js';

export interface NewDitavalDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * Creates the file and opens it in the visual rule editor. The store action appends the
   * `.ditaval` extension, de-duplicates the name and persists through `createWorkspaceFile`
   * (api mode) or the in-memory file set (offline mode).
   */
  onCreate: (options: {
    fileName: string;
    targetDir: string;
    description?: string;
    starterRules: boolean;
  }) => void;
  /** Folder prefilled in the dialog; defaults to `ditaval`. */
  defaultDir?: string;
}

export function NewDitavalDialog({
  open,
  onClose,
  onCreate,
  defaultDir = 'ditaval',
}: NewDitavalDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [fileName, setFileName] = useState('');
  const [targetDir, setTargetDir] = useState(defaultDir);
  const [description, setDescription] = useState('');
  const [starterRules, setStarterRules] = useState(true);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setFileName(`filter_${Date.now().toString(36).slice(-4)}.ditaval`);
      setTargetDir(defaultDir);
      setDescription('');
      setStarterRules(true);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, defaultDir]);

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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedDescription = description.trim();
    onCreate({
      fileName: fileName.trim() || 'filter.ditaval',
      targetDir: targetDir.trim(),
      ...(trimmedDescription ? { description: trimmedDescription } : {}),
      starterRules,
    });
    dialogRef.current?.close('ok');
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="dita-dialog w-full max-w-md rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <div>
          <h2 id={titleId} className="text-sm font-semibold text-slate-900">
            {t('newDitaval.title')}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">{t('newDitaval.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label={t('newDitaval.closeAria')}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3.5 p-5 text-xs">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="new-ditaval-file" className="mb-1 block font-medium text-slate-700">
              {t('newDitaval.fileName')}
            </label>
            <input
              id="new-ditaval-file"
              data-testid="new-ditaval-file"
              type="text"
              autoFocus
              required
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="new-ditaval-dir" className="mb-1 block font-medium text-slate-700">
              {t('newDitaval.dirLabel')}
            </label>
            <input
              id="new-ditaval-dir"
              data-testid="new-ditaval-dir"
              type="text"
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
              placeholder={t('newDitaval.dirPlaceholder')}
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label htmlFor="new-ditaval-desc" className="mb-1 block font-medium text-slate-700">
            {t('newDitaval.descLabel')}
          </label>
          <input
            id="new-ditaval-desc"
            data-testid="new-ditaval-desc"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('newDitaval.descPlaceholder')}
            className="w-full rounded-lg border border-slate-200 px-3 py-1.5 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
          <input
            type="checkbox"
            data-testid="new-ditaval-starter"
            checked={starterRules}
            onChange={(e) => setStarterRules(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5"
          />
          <span>
            <span className="flex items-center gap-1 font-medium text-slate-700">
              <Filter className="h-3.5 w-3.5 text-teal-600" aria-hidden="true" />
              {t('newDitaval.starterLabel')}
            </span>
            <span className="mt-0.5 block text-[11px] text-slate-500">
              {t('newDitaval.starterDesc')}
            </span>
          </span>
        </label>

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
            data-testid="new-ditaval-submit"
            className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white hover:bg-blue-700"
          >
            {t('newDitaval.submit')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
