import { useEffect, useState, type ReactNode } from 'react';
import { App } from './App';
import { DesktopBootstrapBanner } from './desktop/DesktopBootstrapBanner.js';
import { DesktopSettingsDialog } from './desktop/DesktopSettingsDialog.js';
import { DesktopUpdateBanner } from './desktop/DesktopUpdateBanner.js';
import { applyDocumentLocale, t, useI18n } from './i18n/index.js';
import { hubPath, navigate, useAppRoute } from './router/app-router.js';
import { clearActiveScope, setActiveScope } from './services/active-scope';
import { isDesktopApp } from './services/desktop-bridge.js';
import { fetchManual, type Manual } from './services/manuals-api.js';
import { useAssignmentStore } from './store/assignment-store';
import { useDesktopStore } from './store/desktop-store.js';
import { usePublishStore } from './store/publish-store';
import { useWorkbenchStore } from './store/workbench-store';
import { BilingualReviewPage } from './translation/BilingualReviewPage.js';
import { GlossaryManagerPage } from './translation/GlossaryManagerPage.js';
import { TranslationCenterPage } from './translation/TranslationCenterPage.js';
import { WorkbenchHubPage } from './workbench/WorkbenchHubPage';

const OFFLINE = import.meta.env.VITE_STATIC_DEMO === 'true';

/**
 * P0: React StrictMode mounts the shell effect twice. A manual GET is idempotent and its
 * response is identical for both callers, so they share one request instead of hitting
 * `/api/manuals/:id` twice before the editor even mounts.
 */
const manualLoads = new Map<string, Promise<{ manual: Manual }>>();

function loadManualOnce(manualId: string): Promise<{ manual: Manual }> {
  const existing = manualLoads.get(manualId);
  if (existing) return existing;
  const run = fetchManual(manualId);
  manualLoads.set(manualId, run);
  const clear = () => {
    if (manualLoads.get(manualId) === run) manualLoads.delete(manualId);
  };
  run.then(clear, clear);
  return run;
}

type EditorState =
  | { status: 'loading' }
  | { status: 'ready'; manual: Manual }
  | { status: 'error'; message: string };

/**
 * Phase 10 shell: picks the screen from the URL and owns the *scope* transition.
 *
 * The scope headers (`x-dita-manual-id` / `x-dita-branch`) must be in place before the
 * editor mounts, because every request the editor makes on boot — workspace snapshot, git
 * status, locks — has to land on the manual's branch worktree. The editor is therefore only
 * rendered once its manual resolved, and each manual gets a fresh `key` so two sessions can
 * never share state.
 */
export function AppShell() {
  const route = useAppRoute();
  const { locale } = useI18n();

  /**
   * BUG-09: the locale must reach the document on every route, not only in `App` (editor).
   * Cold-booting at `/` or any AppShell route previously left `<html lang>` at the static
   * `zh-CN` and omitted `data-locale` until the user opened an editor or switched locale.
   */
  useEffect(() => {
    applyDocumentLocale(locale);
    document.title = t('app.title');
  }, [locale]);
  const manualId = route.name === 'editor' ? route.manualId : null;
  const branchParam = route.name === 'editor' ? route.branch : null;
  const topicPath = route.name === 'editor' ? route.topicPath : null;
  const assignmentId = route.name === 'editor' ? route.assignmentId : null;

  const [editor, setEditor] = useState<EditorState>({ status: 'loading' });

  /**
   * Desktop update plumbing lives here, once for every route.
   *
   * The hub and the editor each mount their own `<DesktopSettingsDialog>` (they need to wire
   * `onOpenParserSettings`), so a listener registered there would double-fire on `CmdOrCtrl+,`
   * when both routes are mounted during a transition. `AppShell` never unmounts, so this is the
   * only place that listens for the shell's update broadcasts and menu shortcut.
   */
  const desktop = isDesktopApp();
  const openDesktopDialog = useDesktopStore((state) => state.openDialog);
  const refreshUpdateState = useDesktopStore((state) => state.refreshUpdateState);
  const refreshBootstrapState = useDesktopStore((state) => state.refreshBootstrapState);

  useEffect(() => {
    if (!desktop) return;
    void refreshUpdateState();
    void refreshBootstrapState();
    const bridge = window.ditaDesktop;
    if (!bridge) return;
    const offUpdateState = bridge.onUpdateStateChanged?.((state) => {
      useDesktopStore.getState().setUpdateState(state);
    });
    const offBootstrapState = bridge.onBootstrapStateChanged?.((state) => {
      useDesktopStore.getState().setBootstrapState(state);
    });
    const offSettings = bridge.onOpenDesktopSettings?.((tab) => {
      openDesktopDialog(tab ?? 'storage');
    });
    return () => {
      offUpdateState?.();
      offBootstrapState?.();
      offSettings?.();
    };
  }, [desktop, openDesktopDialog, refreshUpdateState, refreshBootstrapState]);

  /**
   * Chrome for the routes that do not mount the desktop dialog themselves: the update ribbon on
   * top plus the dialog (so `CmdOrCtrl+,` still works there). The hub and the editor must NOT use
   * this — they render their own wired dialog, and two dialogs would stack.
   */
  const chrome = (content: ReactNode) =>
    desktop ? (
      <>
        <DesktopUpdateBanner compact />
        <DesktopBootstrapBanner compact />
        {content}
        <DesktopSettingsDialog />
      </>
    ) : (
      content
    );

  useEffect(() => {
    if (!manualId) return;
    if (OFFLINE) {
      // Static demo: no API at all, the editor falls back to its in-memory workspace.
      setEditor({
        status: 'ready',
        manual: {
          id: manualId,
          name: t('workbench.offlineDemoName'),
          description: t('workbench.offlineDemoDescription'),
          rootDir: '(offline)',
          defaultRootMap: null,
          isBuiltin: true,
          archived: false,
          exists: true,
          currentBranch: 'main',
          stats: { totalTopics: 0, totalMaps: 0 },
          activeAssignmentCount: 0,
          myActiveAssignmentCount: 0,
          createdBy: 'system',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          lastOpenedAt: null,
        },
      });
      return;
    }
    let cancelled = false;
    setEditor({ status: 'loading' });
    loadManualOnce(manualId)
      .then(({ manual }) => {
        if (!cancelled) setEditor({ status: 'ready', manual });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setEditor({
          status: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [manualId]);

  if (route.name === 'translation-center') {
    // Translation screens are cross-manual by nature (source + target pair), so the
    // editor scope headers must be dropped before they fire their own requests.
    if (!OFFLINE) clearActiveScope();
    return chrome(
      <TranslationCenterPage
        manualId={route.manualId}
        branch={route.branch}
        linkId={route.linkId}
        tab={route.tab}
      />,
    );
  }

  if (route.name === 'translation-review') {
    if (!OFFLINE) clearActiveScope();
    return chrome(
      <BilingualReviewPage manualId={route.manualId} itemId={route.itemId} branch={route.branch} />,
    );
  }

  if (route.name === 'glossaries') {
    if (!OFFLINE) clearActiveScope();
    return chrome(<GlossaryManagerPage glossaryId={route.glossaryId} />);
  }

  if (!manualId) {
    // Hub requests must stay unscoped so the list is cross-manual.
    if (OFFLINE) return <WorkbenchHubPage />;
    clearActiveScope();
    return <WorkbenchHubPage />;
  }

  if (editor.status === 'error') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-xl border border-rose-200 bg-white p-5 text-center">
          <h1
            className="text-sm font-semibold text-slate-900"
            data-testid="manual-load-error"
          >
            {t('workbench.error', { message: editor.message })}
          </h1>
          <button
            type="button"
            data-testid="manual-load-error-home"
            onClick={() => navigate(hubPath())}
            className="mt-3 rounded-md bg-slate-900 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-slate-800"
          >
            {t('workbench.title')}
          </button>
        </div>
      </div>
    );
  }

  if (editor.status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-[12px] text-slate-500">
        {t('workbench.loading')}
      </div>
    );
  }

  const branch = branchParam ?? editor.manual.currentBranch;
  if (!OFFLINE) setActiveScope({ manualId, branch });

  return (
    <App
      key={`${manualId}::${branch}`}
      manualId={manualId}
      manualName={editor.manual.name}
      manualSourceLang={editor.manual.sourceLang ?? null}
      branch={branch}
      topicPath={topicPath}
      defaultRootMap={editor.manual.defaultRootMap ?? null}
      assignmentId={assignmentId}
      onLeaveSession={() => {
        clearActiveScope();
        useAssignmentStore.getState().clear();
        // DITA-OT strict results belong to the session we are leaving.
        usePublishStore.getState().clearStrictValidation();
        void useWorkbenchStore.getState().refresh();
        void useWorkbenchStore.getState().refreshAssignments();
        navigate(hubPath());
      }}
    />
  );
}
