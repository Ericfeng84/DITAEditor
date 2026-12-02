import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { editorPath, navigate } from '../router/app-router.js';
import type { Assignment } from '../services/assignments-api';
import type { Manual, ManualCreateInput, ManualUpdateInput } from '../services/manuals-api.js';
import { fetchTranslationLinks, type TranslationLinkView } from '../services/translation-api.js';
import { useGitStore } from '../store/git-store';
import { useWorkbenchStore } from '../store/workbench-store';
import { useAiStore } from '../ai/ai-store';
import { HubHeader } from './HubHeader';
import { ManualFormDialog, type ManualFormMode } from './ManualFormDialog';
import { ManualListSection } from './ManualListSection';
import { MyAssignmentsPanel } from './MyAssignmentsPanel';
import { PurgeManualDialog } from './PurgeManualDialog';
import {
  groupHubManualsByLanguageFamily,
  type ManualLanguageEdition,
} from './manual-language-families.js';
import { DocumentIngestDialog } from '../ingest/DocumentIngestDialog.js';
import { DesktopBootstrapBanner } from '../desktop/DesktopBootstrapBanner.js';
import { DesktopPluginBanner } from '../desktop/DesktopPluginBanner.js';
import { DesktopUpdateBanner } from '../desktop/DesktopUpdateBanner.js';
import { DesktopSettingsDialog } from '../desktop/DesktopSettingsDialog.js';
import { isDesktopApp } from '../services/desktop-bridge.js';

const FOCUS_REFRESH_THROTTLE_MS = 3000;

/** BUG-07: static demo builds have no backend at all; never issue `/api/*` on mount. */
const STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === 'true';

/**
 * Phase 10 hub: one screen that lists the manuals of this installation, creates or
 * attaches more, and surfaces the caller's own assignments. Opening a manual navigates to
 * `/manuals/:id`, where the editor runs against its own isolated session.
 */
export function WorkbenchHubPage() {
  const { t } = useI18n();
  const identity = useGitStore((state) => state.identity);
  const currentUser = useGitStore((state) => state.currentUser);
  const initializeIdentity = useGitStore((state) => state.initialize);
  const switchUser = useGitStore((state) => state.switchUser);

  const manuals = useWorkbenchStore((state) => state.manuals);
  const loading = useWorkbenchStore((state) => state.loading);
  const error = useWorkbenchStore((state) => state.error);
  const offline = useWorkbenchStore((state) => state.offline);
  const query = useWorkbenchStore((state) => state.query);
  const includeArchived = useWorkbenchStore((state) => state.includeArchived);
  const busyManualId = useWorkbenchStore((state) => state.busyManualId);
  const summary = useWorkbenchStore((state) => state.summary);
  const myAssignments = useWorkbenchStore((state) => state.myAssignments);
  const delegatedAssignments = useWorkbenchStore((state) => state.delegatedAssignments);
  const assignmentsLoading = useWorkbenchStore((state) => state.assignmentsLoading);
  const refresh = useWorkbenchStore((state) => state.refresh);
  const refreshAssignments = useWorkbenchStore((state) => state.refreshAssignments);
  const setQuery = useWorkbenchStore((state) => state.setQuery);
  const setIncludeArchived = useWorkbenchStore((state) => state.setIncludeArchived);
  const createManual = useWorkbenchStore((state) => state.createManual);
  const updateManual = useWorkbenchStore((state) => state.updateManual);
  const deleteManual = useWorkbenchStore((state) => state.deleteManual);
  const exportManual = useWorkbenchStore((state) => state.exportManual);
  const touchManual = useWorkbenchStore((state) => state.touchManual);
  const setAssignmentStatus = useWorkbenchStore((state) => state.setAssignmentStatus);
  const cancelAssignment = useWorkbenchStore((state) => state.cancelAssignment);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<ManualFormMode>('create');
  const [formManual, setFormManual] = useState<Manual | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<Manual | null>(null);
  const [translationLinks, setTranslationLinks] = useState<TranslationLinkView[]>([]);

  const lastFocusRefresh = useRef(0);
  const desktop = isDesktopApp();
  const openSettings = useAiStore((s) => s.openSettings);

  // The Electron menu item (CmdOrCtrl+,) is wired once in `AppShell`, which stays mounted across
  // every route — listening here too would open the dialog twice per keystroke.

  const openParserSettings = () => {
    openSettings('parsers');
  };

  // Identity first: the manual list is per-user (assignment counts), so load it after.
  // BUG-07: an offline/static-demo workbench has no `/api/identity` to call — fetching it only
  // produced a 404 in the browser console (and a stale error banner).
  useEffect(() => {
    if (STATIC_DEMO || offline) return;
    void initializeIdentity();
  }, [initializeIdentity, offline]);

  // Language families: translated manuals are editions of their source manual, never extra cards.
  const loadTranslationLinks = useCallback(async () => {
    if (offline) {
      setTranslationLinks([]);
      return;
    }
    try {
      const { links } = await fetchTranslationLinks();
      setTranslationLinks(links);
    } catch {
      // The hub must stay usable when the translation module is unavailable (older API, offline).
      setTranslationLinks([]);
    }
  }, [offline]);

  const { visibleManuals, editionsByManualId } = useMemo(
    () => groupHubManualsByLanguageFamily(manuals, translationLinks),
    [manuals, translationLinks],
  );

  useEffect(() => {
    void refresh();
    void refreshAssignments();
    void loadTranslationLinks();
  }, [refresh, refreshAssignments, loadTranslationLinks, currentUser?.id]);

  // Freshness without polling: re-read on focus/visibility with a 3s throttle.
  useEffect(() => {
    const maybeRefresh = (force: boolean) => {
      const now = Date.now();
      if (!force && now - lastFocusRefresh.current < FOCUS_REFRESH_THROTTLE_MS) return;
      lastFocusRefresh.current = now;
      void refresh();
      void refreshAssignments();
      void loadTranslationLinks();
    };
    const onFocus = () => maybeRefresh(false);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') maybeRefresh(false);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh, refreshAssignments, loadTranslationLinks]);

  const openEdition = async (edition: ManualLanguageEdition) => {
    if (!offline) await touchManual(edition.manualId);
    navigate(editorPath(edition.manualId, { branch: edition.branch }));
  };

  const openManual = async (manual: Manual, assignmentId?: string) => {
    if (offline) {
      navigate(editorPath(manual.id, { branch: manual.currentBranch }));
      return;
    }
    await touchManual(manual.id);
    navigate(
      editorPath(manual.id, { branch: manual.currentBranch, assignmentId: assignmentId ?? null }),
    );
  };

  const openAssignment = (assignment: Assignment) => {
    navigate(
      editorPath(assignment.manualId, {
        branch: assignment.branch,
        topicPath: assignment.topicPath,
        assignmentId: assignment.id,
      }),
    );
  };

  const handleCreate = async (input: ManualCreateInput) => {
    setFormBusy(true);
    const manual = await createManual(input);
    setFormBusy(false);
    if (manual) {
      setFormOpen(false);
      navigate(editorPath(manual.id, { branch: manual.currentBranch }));
    }
  };

  const handleUpdate = async (id: string, patch: ManualUpdateInput) => {
    setFormBusy(true);
    const manual = await updateManual(id, patch);
    setFormBusy(false);
    // BUG-10: keep the dialog open on failure so its error banner (and the entered values) stay
    // visible; only a successful update closes it.
    if (manual) setFormOpen(false);
  };

  const handleToggleArchive = async (manual: Manual) => {
    await updateManual(manual.id, { archived: !manual.archived });
  };

  const handleRemove = async (manual: Manual) => {
    const confirmed = window.confirm(t('workbench.removeConfirm', { name: manual.name }));
    if (!confirmed) return;
    await deleteManual(manual.id);
  };

  const canManage = currentUser ? currentUser.role !== 'viewer' : false;
  // Phase 18: exporting an entire manual is a read-only operation open to every role; physically
  // deleting one is admin-only.
  const isAdmin = currentUser?.role === 'admin';

  const handleExport = (manual: Manual) => {
    void exportManual(manual.id);
  };

  const handlePurge = (manual: Manual) => {
    setPurgeTarget(manual);
    setPurgeOpen(true);
  };

  const closePurge = () => {
    const purgedId = purgeTarget?.id ?? null;
    setPurgeOpen(false);
    setPurgeTarget(null);
    // A successful purge removes the manual from the store; its translation links must go too,
    // otherwise the language strip keeps offering a pill to a folder that no longer exists.
    const stillListed =
      purgedId !== null &&
      useWorkbenchStore.getState().manuals.some((manual) => manual.id === purgedId);
    if (purgedId && !stillListed) void loadTranslationLinks();
  };

  /* A finished import creates the manual server-side; reload the list, then open it. */
  const handleIngestManualCreated = (newManualId: string) => {
    setIngestOpen(false);
    void refresh().then(() => {
      const created = useWorkbenchStore.getState().manuals.find((manual) => manual.id === newManualId);
      navigate(editorPath(newManualId, created ? { branch: created.currentBranch } : {}));
    });
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <HubHeader
        identity={identity}
        currentUser={currentUser}
        onSwitchIdentity={(userId) => void switchUser(userId)}
        onRefresh={() => {
          void refresh();
          void refreshAssignments();
          void loadTranslationLinks();
        }}
        loading={loading}
        offline={offline}
      />

      <main className="mx-auto max-w-6xl px-5 py-5">
        <div className="mb-3">
          <h1 className="text-[17px] font-semibold tracking-tight text-slate-900">
            {t('workbench.title')}
          </h1>
          <p className="mt-0.5 text-[11.5px] text-slate-500">{t('workbench.subtitle')}</p>
        </div>

        {desktop ? (
          <div className="mb-3 space-y-2">
            <DesktopUpdateBanner />
            <DesktopBootstrapBanner />
            <DesktopPluginBanner />
          </div>
        ) : null}

        {offline ? (
          <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11.5px] text-amber-800">
            <span className="font-semibold">{t('workbench.offlineTitle')}</span> ·{' '}
            {t('workbench.offlineDescription')}
          </div>
        ) : null}

        {error && !offline ? (
          <div
            role="alert"
            className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] text-rose-700"
          >
            <span>{t('workbench.error', { message: error })}</span>
            <button
              type="button"
              aria-label={t('workbench.dismissError')}
              onClick={() => useWorkbenchStore.setState({ error: null })}
              className="shrink-0 rounded px-1 text-rose-500 hover:bg-rose-100"
            >
              ✕
            </button>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_310px]">
          <ManualListSection
            manuals={visibleManuals}
            editionsByManualId={editionsByManualId}
            onOpenEdition={(edition) => void openEdition(edition)}
            loading={loading}
            query={query}
            includeArchived={includeArchived}
            busyManualId={busyManualId}
            canManage={canManage}
            isAdmin={isAdmin}
            offline={offline}
            onQueryChange={setQuery}
            onToggleArchived={setIncludeArchived}
            onCreate={() => {
              setFormMode('create');
              setFormManual(null);
              setFormOpen(true);
            }}
            onAttach={() => {
              setFormMode('attach');
              setFormManual(null);
              setFormOpen(true);
            }}
            onImport={() => setIngestOpen(true)}
            onOpen={(manual) => void openManual(manual)}
            onEdit={(manual) => {
              setFormMode('edit');
              setFormManual(manual);
              setFormOpen(true);
            }}
            onToggleArchive={(manual) => void handleToggleArchive(manual)}
            onRemove={(manual) => void handleRemove(manual)}
            onExport={handleExport}
            onPurge={handlePurge}
          />

          <MyAssignmentsPanel
            mine={myAssignments}
            delegated={delegatedAssignments}
            summary={summary}
            loading={assignmentsLoading}
            offline={offline}
            onOpen={openAssignment}
            onComplete={(assignment) => void setAssignmentStatus(assignment.id, 'done')}
            onCancel={(assignment) => void cancelAssignment(assignment.id)}
          />
        </div>
      </main>

      <ManualFormDialog
        open={formOpen}
        mode={formMode}
        manual={formManual}
        busy={formBusy}
        error={error}
        onClose={() => setFormOpen(false)}
        onCreate={(input) => void handleCreate(input)}
        onUpdate={(id, patch) => void handleUpdate(id, patch)}
      />

      <PurgeManualDialog open={purgeOpen} manual={purgeTarget} onClose={closePurge} />

      {canManage && !offline ? (
        <DocumentIngestDialog
          open={ingestOpen}
          origin="hub"
          defaultTargetMode="new_manual"
          onClose={() => setIngestOpen(false)}
          onOpenSettings={() => {
            setIngestOpen(false);
            openParserSettings();
          }}
          onManualCreated={handleIngestManualCreated}
        />
      ) : null}

      {desktop ? <DesktopSettingsDialog onOpenParserSettings={openParserSettings} /> : null}
    </div>
  );
}
