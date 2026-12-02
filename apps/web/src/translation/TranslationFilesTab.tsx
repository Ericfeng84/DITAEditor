import { matchesAnyDoNotTranslateRule } from '@dita/core';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileText,
  FolderTree,
  GitBranch,
  Image as ImageGlyph,
  Layers,
  Loader2,
  Map as MapGlyph,
  MoreHorizontal,
  PanelRight,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { formatRelativeTime, useI18n, type MessageKey } from '../i18n/index.js';
import type { IdentityResponse } from '../services/identity-api.js';
import type {
  TranslationFileKind,
  TranslationFileStateView,
  TranslationLinkView,
  TranslationScanSummary,
} from '../services/translation-api.js';
import { useGitStore } from '../store/git-store';
import { useTranslationStore } from '../store/translation-store';
import { FileStatusBadge, TranslationFileInspectorDrawer } from './TranslationFileInspectorDrawer.js';
import { TranslationPipelineBar } from './TranslationPipelineBar.js';
import { TranslationScenarioBanner } from './TranslationScenarioBanner.js';
import { COMPACT_QUERY, useMediaQuery } from './use-media-query.js';
import {
  classifyWorkspaceScope,
  computeTodoSubCounts,
  countQualityAlertFiles,
  computeScopeCounts,
  computeScopePendingCounts,
  computeStageCounts,
  defaultCollapsedStages,
  deriveRecommendedScenario,
  filterByReviewer,
  firstActiveItemId,
  getBatchCapabilities,
  getRowCapabilities,
  getRowMenuActions,
  groupFilesByFolder,
  groupFilesByStage,
  hasQualityAlert,
  isForeignDraft,
  isSvgAssetPath,
  pathClickTarget,
  pickDefaultInspectedPath,
  stageOfFile,
  type FileGroupingMode,
  type FileStage,
  type PipelineStage,
  type ReviewerFilter,
  type RowActionId,
  type RowHintId,
  type WorkspaceScope,
} from './translation-workflow.js';

const OFFLINE = import.meta.env.VITE_STATIC_DEMO === 'true';

const SCOPE_ORDER: readonly WorkspaceScope[] = ['docs', 'assets', 'structure'];

const SCOPE_LABEL: Record<WorkspaceScope, MessageKey> = {
  docs: 'translation.scope.docs',
  assets: 'translation.scope.assets',
  structure: 'translation.scope.structure',
};

const KIND_LABEL: Record<TranslationFileStateView['fileKind'], MessageKey> = {
  topic: 'translation.fileKind.topic',
  map: 'translation.fileKind.map',
  keydef_map: 'translation.fileKind.keydef_map',
  ditaval: 'translation.fileKind.ditaval',
  asset: 'translation.fileKind.asset',
};

/** Per-kind glyph in the ledger path cell (topic stays glyph-only, everything else gets a tag). */
const KIND_ICON: Record<TranslationFileKind, typeof FileText> = {
  topic: FileText,
  map: MapGlyph,
  keydef_map: MapGlyph,
  ditaval: FileCode2,
  asset: ImageGlyph,
};

const HINT_LABEL: Record<RowHintId, MessageKey> = {
  keydef_map: 'translation.row.hint.keydef_map',
  map: 'translation.row.hint.map',
  svg: 'translation.row.hint.svg',
  asset_override: 'translation.row.hint.asset_override',
  metadata_only: 'translation.row.hint.metadata_only',
  renamed: 'translation.row.hint.renamed',
  deleted: 'translation.row.hint.deleted',
};

const ROW_ACTION: Record<RowActionId, { label: MessageKey; tone: 'primary' | 'quiet' | 'danger' }> = {
  ai_translate: { label: 'translation.row.aiTranslate', tone: 'primary' },
  retranslate: { label: 'translation.row.retranslate', tone: 'quiet' },
  open_queue: { label: 'translation.row.openQueue', tone: 'primary' },
  open_review: { label: 'translation.files.openReview', tone: 'primary' },
  apply_draft: { label: 'translation.row.applyDraft', tone: 'quiet' },
  checkin: { label: 'translation.row.checkin', tone: 'primary' },
  mark_synced: { label: 'translation.row.markSynced', tone: 'quiet' },
  sync_asset: { label: 'translation.row.syncAsset', tone: 'primary' },
  keep_local_version: { label: 'translation.row.keepLocal', tone: 'primary' },
  override_with_source: { label: 'translation.row.overrideSource', tone: 'quiet' },
  sync_passthrough: { label: 'translation.row.syncPassthrough', tone: 'primary' },
  stage_delete: { label: 'translation.row.stageDelete', tone: 'danger' },
  keep_target: { label: 'translation.row.keepTarget', tone: 'primary' },
  open_target_editor: { label: 'translation.row.openTarget', tone: 'quiet' },
  migrate_renamed: { label: 'translation.row.migrateRenamed', tone: 'primary' },
};

/** Row primary button: white mini button, per the proof-desk row spec (ink is reserved for the
    tray and the band, so a table full of rows never turns into a wall of black buttons). */
const ROW_BUTTON_MINI =
  'inline-flex items-center gap-0.5 rounded border border-slate-300 bg-white px-1.5 py-px text-[10.5px] font-medium text-slate-800 transition-colors hover:border-slate-500 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-40';
const ROW_MENU_ITEM =
  'flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[10.5px] text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-none';

const BATCH_BUTTON =
  'inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50';
/** Tray / band primary: ink black — the "hands on the object" action of the Two Hands Rule. */
const TRAY_PRIMARY =
  'inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white shadow-xs transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50';
const BATCH_DANGER =
  'inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-700 transition-colors hover:border-rose-300 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600 disabled:cursor-not-allowed disabled:opacity-50';

type CheckinMode = 'checkin' | 'apply' | 'sync' | 'rename';

/** Ledger group-head metadata, shared with the pipeline bar's stage list. */
const STAGE_LABEL: Record<FileStage, MessageKey> = {
  todo: 'translation.pipeline.todo',
  translating: 'translation.pipeline.translating',
  review: 'translation.pipeline.review',
  checkin: 'translation.pipeline.checkin',
  synced: 'translation.pipeline.synced',
};

const STAGE_HINT: Record<FileStage, MessageKey> = {
  todo: 'translation.pipeline.hint.todo',
  translating: 'translation.pipeline.hint.translating',
  review: 'translation.pipeline.hint.review',
  checkin: 'translation.pipeline.hint.checkin',
  synced: 'translation.pipeline.hint.synced',
};

const STAGE_DOT: Record<FileStage, string> = {
  todo: 'bg-slate-400',
  translating: 'bg-blue-500',
  review: 'bg-amber-400',
  checkin: 'bg-amber-500',
  synced: 'bg-emerald-500',
};

interface CheckinRequest {
  mode: CheckinMode;
  paths: string[];
}

interface Feedback {
  tone: 'ok' | 'error';
  text: string;
}

export interface TranslationFilesTabProps {
  link: TranslationLinkView;
  /** Identity roster, so the reviewer column can offer people instead of raw ids. */
  identity: IdentityResponse | null;
  onOpenReview: (itemId: string) => void;
  onOpenQueue: () => void;
  onOpenTargetEditor: () => void;
  /**
   * Phase 20 — "quality alerts only" is owned by the masthead pill, so the ledger takes it as a
   * controlled filter instead of hiding a second, disagreeing copy in its own state.
   */
  qualityAlertsOnly?: boolean;
  onQualityAlertsOnlyChange?: (next: boolean) => void;
  /**
   * Phase 20 — a `sourcePath` to inspect right away (the source-changes drawer jumps through here).
   * The tab selects the row, opens the drawer and calls `onFocusPathHandled` so the request runs once.
   */
  focusPath?: string | null;
  onFocusPathHandled?: () => void;
}

/** Ledger grid: checkbox · file/title (the only flexing column) · status · quality · reviewer · actions. */
const LEDGER_GRID = 'grid-cols-[22px_minmax(180px,1fr)_144px_128px_104px_92px]';
const INSPECTOR_OPEN_KEY = 'ditaeditor.translation.inspector.open';
/** ≥1280px keeps a docked five-column ledger next to the inspector without crushing either. */
const WIDE_QUERY = '(min-width: 1280px)';

function readInspectorPreference(): boolean | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage?.getItem(INSPECTOR_OPEN_KEY);
  if (raw === null || raw === undefined) return null;
  return raw === '1';
}

/**
 * Phase 21 — `link.options.doNotTranslatePaths` is persisted arbitrary JSON, so normalise it before
 * handing it to `@dita/core`'s matcher (the same rules the API's auto gate applies).
 */
function doNotTranslateRules(options: Record<string, unknown> | undefined): string[] {
  const raw = options?.doNotTranslatePaths;
  if (!Array.isArray(raw)) return [];
  return raw.filter((rule): rule is string => typeof rule === 'string' && rule.trim().length > 0);
}

/**
 * Phase 16 — scenario-driven Files tab.
 *
 * The old tab was a filterable state dump. It now answers three questions in order: what is the
 * single next step (banner), which slice of the work am I looking at (scope tabs + pipeline), and
 * what may I legally do with the rows I selected (capability-driven batch bar). All legality lives
 * in `translation-workflow.ts`; this file only renders it and wires the REST calls.
 */
export function TranslationFilesTab({
  link,
  identity,
  onOpenReview,
  onOpenQueue,
  onOpenTargetEditor,
  qualityAlertsOnly = false,
  onQualityAlertsOnlyChange,
  focusPath = null,
  onFocusPathHandled,
}: TranslationFilesTabProps) {
  const { t } = useI18n();
  const files = useTranslationStore((state) => state.files);
  const filesLoading = useTranslationStore((state) => state.filesLoading);
  const filesError = useTranslationStore((state) => state.filesError);
  const scanning = useTranslationStore((state) => state.scanning);
  const syncBusy = useTranslationStore((state) => state.syncBusy);
  const actionError = useTranslationStore((state) => state.actionError);
  const jobs = useTranslationStore((state) => state.jobs);
  /** Phase 21 — source commits this pair has not absorbed yet; a key input of the fallback gate. */
  const sourceChangesAhead = useTranslationStore((state) => state.sourceChangesAhead);
  const store = useTranslationStore.getState;
  const currentUser = useGitStore((state) => state.currentUser);

  const [scope, setScope] = useState<WorkspaceScope>('docs');
  const [stage, setStage] = useState<PipelineStage>('all');
  const [search, setSearch] = useState('');
  const [reviewerFilter, setReviewerFilter] = useState<ReviewerFilter>('all');
  const [batchReviewerId, setBatchReviewerId] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [checkinRequest, setCheckinRequest] = useState<CheckinRequest | null>(null);
  const [checkinMessage, setCheckinMessage] = useState('');
  const [checkinMissing, setCheckinMissing] = useState(false);
  // A full re-translation overwrites every segment of the file, so it asks before enqueuing.
  const [retranslateRequest, setRetranslateRequest] = useState<{ paths: string[] } | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [loadedLinkId, setLoadedLinkId] = useState<string | null>(null);
  /**
   * Phase 21 — which link's job list has actually landed. The auto-translate fallback must not fire
   * before we know whether a `liveJob` already exists, or it would enqueue a duplicate job.
   */
  const [jobsLoadedLinkId, setJobsLoadedLinkId] = useState<string | null>(null);
  /** Explicitly collapsed ledger groups; `null` falls back to `defaultCollapsedStages(scopeFiles)`. */
  const [collapsedStages, setCollapsedStages] = useState<ReadonlySet<FileStage> | null>(null);
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const [trayMoreOpen, setTrayMoreOpen] = useState(false);
  /**
   * Scan summaries are keyed by link, not held globally: switching a pair after scanning used to
   * carry the previous pair's "last check" into the new colophon. Session-only by design — the
   * proof desk reports what this session actually ran, never a guessed timestamp.
   */
  const [scanSummaries, setScanSummaries] = useState<Record<string, TranslationScanSummary>>({});
  const rowMenuRef = useRef<HTMLDivElement | null>(null);
  const trayMoreRef = useRef<HTMLDivElement | null>(null);
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const autoScanned = useRef<Set<string>>(new Set());
  const subscribedJob = useRef<string | null>(null);
  /** Phase 21 — dedupe keys already sent to `POST /auto-translate` (one request per state). */
  const autoTriggeredKeys = useRef<Set<string>>(new Set());
  const compact = useMediaQuery(COMPACT_QUERY);
  /** ≥1280px: the inspector is a docked third pane. Below it, the same panel is a slide-over. */
  const wide = useMediaQuery(WIDE_QUERY);
  const [grouping, setGrouping] = useState<FileGroupingMode>('stage');
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(
    () => readInspectorPreference() ?? wide,
  );
  const filePreview = useTranslationStore((state) => state.filePreview);
  const filePreviewPath = useTranslationStore((state) => state.filePreviewPath);
  const filePreviewLoading = useTranslationStore((state) => state.filePreviewLoading);
  const filePreviewError = useTranslationStore((state) => state.filePreviewError);

  const canEdit = !currentUser || currentUser.role !== 'viewer';

  // Transient row menu: an outside pointer or Escape closes it, so it never covers the ledger.
  useEffect(() => {
    if (!rowMenuId && !trayMoreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rowMenuId && !rowMenuRef.current?.contains(event.target as Node)) setRowMenuId(null);
      if (trayMoreOpen && !trayMoreRef.current?.contains(event.target as Node)) {
        setTrayMoreOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setRowMenuId(null);
        setTrayMoreOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [rowMenuId, trayMoreOpen]);

  // The confirmation is a transient row, so Escape dismisses it.
  useEffect(() => {
    if (!retranslateRequest) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRetranslateRequest(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [retranslateRequest]);

  /* ------------------------------------------------------------ loading */

  // The whole matrix is loaded once per pair and filtered client-side: instant tab switches and
  // badge counts that already agree with the table.
  useEffect(() => {
    let cancelled = false;
    setLoadedLinkId(null);
    setCollapsedStages(null);
    setRowMenuId(null);
    setTrayMoreOpen(false);
    // Selection is path-keyed and the same path can exist in two pairs; never carry it across.
    setSelected(new Set());
    void store()
      .loadFiles(link.id)
      .finally(() => {
        if (!cancelled) setLoadedLinkId(link.id);
      });
    return () => {
      cancelled = true;
    };
  }, [link.id, store]);

  useEffect(() => {
    let cancelled = false;
    setJobsLoadedLinkId(null);
    void store()
      .loadJobs({ linkId: link.id })
      .finally(() => {
        if (!cancelled) setJobsLoadedLinkId(link.id);
      });
    return () => {
      cancelled = true;
    };
  }, [link.id, store]);

  const liveJob = useMemo(
    () =>
      jobs.find(
        (job) =>
          job.linkId === link.id && (job.status === 'queued' || job.status === 'running'),
      ) ?? null,
    [jobs, link.id],
  );

  /**
   * Phase 21 — the rows the auto gate is allowed to pick up: translatable document kinds that are
   * genuinely pending, minus the pair's do-not-translate rules. Asset/ditaval rows, metadata-only
   * drift and renames stay human work on purpose.
   */
  const autoTranslatablePaths = useMemo(
    () => {
      const rules = doNotTranslateRules(link.options);
      return files
        .filter(
          (file) =>
            (file.fileKind === 'topic' ||
              file.fileKind === 'map' ||
              file.fileKind === 'keydef_map') &&
            (file.status === 'untranslated' || file.status === 'outdated') &&
            !matchesAnyDoNotTranslateRule(file.sourcePath, rules),
        )
        .map((file) => file.sourcePath);
    },
    [files, link.options],
  );

  // Watch the running job from *this* tab so the inline progress bar updates without navigating.
  // One subscription per job id: the store stream is shared, so re-subscribing on every render
  // would reconnect after a completed stream and spin.
  useEffect(() => {
    if (!liveJob) return;
    if (subscribedJob.current === liveJob.id) return;
    subscribedJob.current = liveJob.id;
    store().subscribeJob(liveJob.id);
  }, [liveJob, store]);

  const runScan = useCallback(async () => {
    setFeedback(null);
    const result = await store().scanLink(link.id);
    if (!result) return;
    setScanSummaries((prev) => ({ ...prev, [link.id]: result.summary }));
    const { created, updated, removed, renames } = result.summary;
    // Phase 21 — a scan can itself enqueue an incremental job; say so instead of a bare diff line.
    const autoCount = result.autoTrigger?.triggered ? result.autoTrigger.enqueuedCount : 0;
    setFeedback({
      tone: 'ok',
      text:
        autoCount > 0
          ? t('translation.scenario.scanAutoEnqueued', {
              created,
              updated,
              removed,
              renames,
              count: autoCount,
            })
          : t('translation.scenario.scanSummary', { created, updated, removed, renames }),
    });
  }, [link.id, store, t]);

  // First visit on an unscanned pair self-heals instead of showing an empty table with a button.
  useEffect(() => {
    if (OFFLINE || !canEdit) return;
    if (loadedLinkId !== link.id) return;
    if (filesLoading || scanning || files.length > 0) return;
    if (autoScanned.current.has(link.id)) return;
    autoScanned.current.add(link.id);
    void runScan();
  }, [canEdit, files.length, filesLoading, link.id, loadedLinkId, runScan, scanning]);

  /* ----------------------------------------------------------- handlers */

  const finish = (text: string) => setFeedback({ tone: 'ok', text });

  /**
   * Phase 21 — front-end fallback trigger.
   *
   * The backend already fires on check-in / new link / scan, but a pair opened after a merge, a
   * failed worker, or from an older tab can still hold pending rows with no job behind them. One
   * request per (link, pending set, source drift) state keeps this idempotent on the client too.
   */
  useEffect(() => {
    if (OFFLINE || !canEdit) return;
    if (loadedLinkId !== link.id || jobsLoadedLinkId !== link.id) return;
    if (filesLoading || scanning || liveJob) return;
    if (link.options?.autoTranslateEnabled === false) return;
    if (autoTranslatablePaths.length === 0 && sourceChangesAhead <= 0) return;
    const key = `${link.id}|${sourceChangesAhead}|${autoTranslatablePaths.join(',')}`;
    if (autoTriggeredKeys.current.has(key)) return;
    autoTriggeredKeys.current.add(key);
    void store()
      .triggerAutoTranslate(link.id)
      .then((result) => {
        if (result?.triggered && result.enqueuedCount > 0) {
          finish(t('translation.files.autoEnqueued', { count: result.enqueuedCount }));
        }
      });
  }, [
    autoTranslatablePaths,
    canEdit,
    filesLoading,
    jobsLoadedLinkId,
    link.id,
    link.options?.autoTranslateEnabled,
    liveJob,
    loadedLinkId,
    scanning,
    sourceChangesAhead,
    store,
    t,
  ]);

  const enqueueJob = async (paths: string[], mode: 'incremental' | 'full') => {
    setFeedback(null);
    const snapshot = await store().enqueue({ linkId: link.id, paths, mode });
    if (snapshot) finish(t('translation.files.enqueued', { count: paths.length }));
  };

  const applyDrafts = async (paths: string[]) => {
    setFeedback(null);
    const result = await store().batchApplyDrafts(link.id, { paths });
    if (!result) return;
    if (result.applied.length > 0) {
      finish(
        t('translation.files.batchApplyDone', {
          applied: result.applied.length,
          locked: result.skippedLocked.length,
          skipped: result.skippedInvalid.length + result.skippedNoProposal.length,
        }),
      );
    } else {
      finish(
        t('translation.files.batchApplyEmpty', {
          locked: result.skippedLocked.length,
          skipped: result.skippedInvalid.length + result.skippedNoProposal.length,
        }),
      );
    }
  };

  const runSyncAssets = async (paths: string[], force: boolean) => {
    setFeedback(null);
    const result = await store().syncAssets(link.id, paths, force ? { force: true } : {});
    if (!result) return;
    finish(
      t('translation.files.syncDone', {
        synced: result.synced.length,
        locked: result.skippedLocked.length,
        override: result.skippedOverride.length,
      }),
    );
  };

  const runSyncPassthrough = async (paths: string[]) => {
    setFeedback(null);
    const result = await store().syncPassthrough(link.id, paths);
    if (!result) return;
    finish(
      t('translation.batch.passthroughDone', {
        synced: result.synced.length,
        locked: result.skippedLocked.length,
      }),
    );
  };

  const runMarkSynced = async (paths: string[]) => {
    setFeedback(null);
    const result = await store().markSynced(link.id, paths);
    if (!result) return;
    finish(t('translation.files.markedDone', { count: result.marked.length }));
  };

  const runResolveDeleted = async (paths: string[], action: 'stage_delete' | 'keep_target') => {
    setFeedback(null);
    const result = await store().resolveDeleted(link.id, { paths, action });
    if (!result) return;
    finish(
      t('translation.batch.deleteDone', {
        staged: result.staged.length,
        dismissed: result.dismissed.length,
      }),
    );
  };

  /**
   * Rename migration: move the existing translated file to the new source path inside the caller's
   * draft overlay instead of throwing the old translation away and re-running the AI.
   */
  const runResolveRenamed = async (paths: string[]) => {
    setFeedback(null);
    const result = await store().resolveRenamed(link.id, { paths });
    if (!result) return;
    if (result.migrated.length === 0) {
      finish(
        t('translation.batch.renameEmpty', {
          locked: result.skippedLocked.length,
          missing: result.skippedMissingSource.length,
        }),
      );
      return;
    }
    finish(
      t('translation.batch.renameDone', {
        migrated: result.migrated.length,
        locked: result.skippedLocked.length,
      }),
    );
  };

  /**
   * Phase 16 — assigns one reviewer to every selected file in a single call.
   *
   * Assignment is metadata only (no status moves), so the selection is cleared and the refreshed
   * matrix is what proves the write landed. Paths the API cannot place come back as `skipped`.
   */
  const assignSelectedReviewer = async (reviewerId: string | null) => {
    const count = selectedFiles.length;
    if (count === 0) return;
    setFeedback(null);
    const ok = await store().assignFileReviewer(
      link.id,
      selectedFiles.map((file) => file.sourcePath),
      reviewerId,
    );
    if (!ok) return;
    setSelected(new Set());
    setBatchReviewerId('');
    finish(t('translation.batch.assignReviewerDone', { count }));
  };

  const requestCheckin = (paths: string[], mode: CheckinMode) => {
    if (paths.length === 0) return;
    setCheckinMissing(false);
    setCheckinMessage(
      t('translation.batch.defaultMessage', {
        count: paths.length,
        date: new Date().toISOString().slice(0, 10),
      }),
    );
    setCheckinRequest({ mode, paths });
  };

  /**
   * Only the destructive half of the queue asks first: `full` regenerates every segment and
   * overwrites those files' uncommitted drafts, while incremental stays a one-click action.
   */
  const requestRetranslate = (paths: string[]) => {
    if (paths.length === 0) return;
    setRetranslateRequest({ paths });
  };

  const confirmRetranslate = () => {
    if (!retranslateRequest) return;
    const { paths } = retranslateRequest;
    setRetranslateRequest(null);
    void enqueueJob(paths, 'full');
  };

  const confirmCheckin = async () => {
    if (!checkinRequest) return;
    const message = checkinMessage.trim();
    if (!message) {
      setCheckinMissing(true);
      return;
    }
    const { mode, paths } = checkinRequest;
    setCheckinRequest(null);
    setCheckinMissing(false);
    setFeedback(null);

    // Check-in only commits files that exist in the caller's draft overlay, and `paths` holds
    // *source* paths. Apply/sync therefore have to hand over the target paths they actually wrote
    // (a locked or skipped file has no draft, so passing the selection would fail the whole run).
    let checkinPaths = paths;
    let appliedCount = 0;
    let syncedCount = 0;
    let migratedCount = 0;

    if (mode === 'apply') {
      const applied = await store().batchApplyDrafts(link.id, { paths });
      if (!applied) return;
      if (applied.applied.length === 0) {
        finish(
          t('translation.files.batchApplyEmpty', {
            locked: applied.skippedLocked.length,
            skipped: applied.skippedInvalid.length + applied.skippedNoProposal.length,
          }),
        );
        return;
      }
      appliedCount = applied.applied.length;
      checkinPaths = applied.applied.map((entry) => entry.targetPath);
    } else if (mode === 'sync') {
      // `paths` mixes two different writers: bitmaps/SVG go through `syncAssets` (override aware),
      // DITAVAL configs through `syncPassthrough`. Calling only `syncAssets` silently dropped every
      // `.ditaval` row, which then failed check-in as "not in the draft overlay" (Bug 2).
      const kindByPath = new Map(files.map((file) => [file.sourcePath, file.fileKind]));
      const assetPaths = paths.filter((path) => kindByPath.get(path) === 'asset');
      const ditavalPaths = paths.filter((path) => kindByPath.get(path) === 'ditaval');
      const syncedTargets: string[] = [];
      let lockedCount = 0;
      let overrideCount = 0;

      if (assetPaths.length > 0) {
        const assets = await store().syncAssets(link.id, assetPaths);
        if (!assets) return;
        syncedTargets.push(...assets.synced);
        lockedCount += assets.skippedLocked.length;
        overrideCount += assets.skippedOverride.length;
      }
      if (ditavalPaths.length > 0) {
        const passthrough = await store().syncPassthrough(link.id, ditavalPaths);
        if (!passthrough) return;
        syncedTargets.push(...passthrough.synced);
        lockedCount += passthrough.skippedLocked.length;
      }

      if (syncedTargets.length === 0) {
        finish(
          t('translation.batch.syncCheckinEmpty', {
            locked: lockedCount,
            override: overrideCount,
          }),
        );
        return;
      }
      syncedCount = syncedTargets.length;
      checkinPaths = syncedTargets;
    } else if (mode === 'rename') {
      // Rename migration stages the *existing* translation under the new path; only the drafts it
      // actually produced can be checked in (locked or missing sources never yield a draft).
      const resolved = await store().resolveRenamed(link.id, { paths });
      if (!resolved) return;
      if (resolved.migrated.length === 0) {
        finish(
          t('translation.batch.renameEmpty', {
            locked: resolved.skippedLocked.length,
            missing: resolved.skippedMissingSource.length,
          }),
        );
        return;
      }
      const targetBySource = new Map(files.map((file) => [file.sourcePath, file.targetPath]));
      migratedCount = resolved.migrated.length;
      // The API reports source paths; fall back to the value itself if it ever reports targets.
      checkinPaths = resolved.migrated.map((path) => targetBySource.get(path) ?? path);
    }

    const result = await store().batchCheckin(link.id, { paths: checkinPaths, message });
    if (!result) return;
    // Every selected draft already matched the target baseline, so no commit was created. The
    // server closed those drafts as `synced`; saying "checked in" without a hash would be a lie.
    if (!result.commit) {
      finish(
        t('translation.files.alreadySynced', {
          count: (result.alreadySyncedPaths ?? result.syncedFiles).length,
        }),
      );
      return;
    }
    if (mode === 'apply') {
      finish(
        t('translation.batch.applyCheckinDone', {
          applied: appliedCount,
          hash: result.commit.shortHash,
        }),
      );
      return;
    }
    if (mode === 'sync') {
      finish(
        t('translation.batch.syncCheckinDone', {
          synced: syncedCount,
          hash: result.commit.shortHash,
        }),
      );
      return;
    }
    if (mode === 'rename') {
      finish(
        t('translation.batch.renameCheckinDone', {
          migrated: migratedCount,
          hash: result.commit.shortHash,
        }),
      );
      return;
    }
    finish(
      t('translation.files.checkinDone', {
        count: result.checkedInPaths.length,
        hash: result.commit.shortHash,
      }),
    );
  };

  const runRowAction = (file: TranslationFileStateView, action: RowActionId) => {
    switch (action) {
      case 'ai_translate':
        void enqueueJob([file.sourcePath], 'incremental');
        return;
      case 'retranslate':
        requestRetranslate([file.sourcePath]);
        return;
      case 'open_queue':
        onOpenQueue();
        return;
      case 'open_review':
        if (file.activeItem) onOpenReview(file.activeItem.id);
        return;
      case 'apply_draft':
        void applyDrafts([file.sourcePath]);
        return;
      case 'checkin':
        requestCheckin([file.sourcePath], 'checkin');
        return;
      case 'mark_synced':
        void runMarkSynced([file.sourcePath]);
        return;
      case 'sync_asset':
        void runSyncAssets([file.sourcePath], false);
        return;
      case 'override_with_source':
        void runSyncAssets([file.sourcePath], true);
        return;
      case 'keep_local_version':
        void runMarkSynced([file.sourcePath]);
        return;
      case 'sync_passthrough':
        void runSyncPassthrough([file.sourcePath]);
        return;
      case 'migrate_renamed':
        void runResolveRenamed([file.sourcePath]);
        return;
      case 'stage_delete':
        if (window.confirm(t('translation.batch.deleteConfirm', { count: 1 }))) {
          void runResolveDeleted([file.sourcePath], 'stage_delete');
        }
        return;
      case 'keep_target':
        void runResolveDeleted([file.sourcePath], 'keep_target');
        return;
      case 'open_target_editor':
        onOpenTargetEditor();
        return;
    }
  };

  /* ------------------------------------------------------------- derived */

  const scopeCounts = useMemo(() => computeScopeCounts(files), [files]);
  const scopePendingCounts = useMemo(() => computeScopePendingCounts(files), [files]);
  const stageCounts = useMemo(() => computeStageCounts(files, scope), [files, scope]);
  const scenario = useMemo(() => deriveRecommendedScenario(files, liveJob), [files, liveJob]);
  const selectedFiles = useMemo(
    () => files.filter((file) => selected.has(file.sourcePath)),
    [files, selected],
  );
  const batch = useMemo(() => getBatchCapabilities(selectedFiles), [selectedFiles]);

  const scopeFiles = useMemo(
    () => files.filter((file) => classifyWorkspaceScope(file) === scope),
    [files, scope],
  );

  const visibleFiles = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const inScope = files.filter((file) => {
      if (classifyWorkspaceScope(file) !== scope) return false;
      if (stage !== 'all' && stageOfFile(file) !== stage) return false;
      // The masthead pill owns this filter, so the ledger only obeys it.
      if (qualityAlertsOnly && !hasQualityAlert(file)) return false;
      if (!needle) return true;
      return (
        file.sourcePath.toLowerCase().includes(needle) ||
        file.targetPath.toLowerCase().includes(needle) ||
        (file.sourceTitle ?? '').toLowerCase().includes(needle)
      );
    });
    // Reviewer is a people filter, not a status filter: it narrows whatever the tabs already show.
    return filterByReviewer(inScope, reviewerFilter, currentUser?.id ?? null);
  }, [currentUser?.id, files, qualityAlertsOnly, reviewerFilter, scope, search, stage]);

  /* ---------------------------------------------------- inspector drawer */

  const inspectedIndex = useMemo(
    () => visibleFiles.findIndex((file) => file.sourcePath === inspectedPath),
    [inspectedPath, visibleFiles],
  );
  const inspectedFile = inspectedIndex >= 0 ? (visibleFiles[inspectedIndex] ?? null) : null;

  /**
   * Clicking a row inspects it. Below 1280px the same panel is a slide-over, so a click has to open
   * it; on a wide screen the docked drawer is already there and only the selection moves.
   */
  const openInspectorFor = (sourcePath: string) => {
    setInspectedPath(sourcePath);
    if (!wide) setInspectorOpen(true);
  };

  const applyInspectorOpen = (next: boolean) => {
    setInspectorOpen(next);
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem(INSPECTOR_OPEN_KEY, next ? '1' : '0');
    }
    if (!next) store().clearFilePreview();
  };

  const moveInspector = (offset: number) => {
    if (visibleFiles.length === 0) return;
    const base = inspectedIndex < 0 ? 0 : inspectedIndex + offset;
    const next = Math.min(visibleFiles.length - 1, Math.max(0, base));
    const target = visibleFiles[next];
    if (target) openInspectorFor(target.sourcePath);
  };

  /**
   * Wide screens preselect the row worth opening first (`pickDefaultInspectedPath`), so the docked
   * drawer is never a blank panel — and it follows the scope, not the first row of the matrix.
   */
  useEffect(() => {
    if (!inspectorOpen) return;
    if (inspectedPath && visibleFiles.some((file) => file.sourcePath === inspectedPath)) return;
    const next = pickDefaultInspectedPath(visibleFiles, 'all');
    if (next && next !== inspectedPath) setInspectedPath(next);
  }, [inspectedPath, inspectorOpen, visibleFiles]);

  // The preview is read-only and race-safe in the store, so it re-loads whenever the row changes.
  useEffect(() => {
    if (!inspectorOpen || !inspectedPath) return;
    void store().loadFilePreview(link.id, inspectedPath);
  }, [inspectedPath, inspectorOpen, link.id, store]);

  /**
   * Ledger keyboard sweep: ↑/↓ move the inspected row, Enter opens the full bilingual review and
   * Escape closes the drawer. Typing in the search box or a reviewer select must never be hijacked.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() ?? '';
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if (target?.isContentEditable) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (visibleFiles.length === 0) return;
        event.preventDefault();
        moveInspector(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (event.key === 'Enter' && inspectorOpen && inspectedFile) {
        const itemId = inspectedFile.activeItem?.id ?? inspectedFile.checkedInItem?.id ?? null;
        if (itemId) {
          event.preventDefault();
          onOpenReview(itemId);
        }
        return;
      }
      if (event.key === 'Escape' && inspectorOpen) applyInspectorOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // A jump request from the source-changes drawer lands here: inspect that row, then clear it.
  useEffect(() => {
    if (!focusPath) return;
    setInspectedPath(focusPath);
    setInspectorOpen(true);
    onFocusPathHandled?.();
  }, [focusPath, onFocusPathHandled]);

  const reviewerFilterValue =
    typeof reviewerFilter === 'string' ? reviewerFilter : `user:${reviewerFilter.userId}`;

  const changeReviewerFilter = (value: string) => {
    setReviewerFilter(
      value === 'all' || value === 'unassigned' || value === 'mine'
        ? value
        : { userId: value.slice('user:'.length) },
    );
  };

  const togglePath = (path: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  /* The scenario CTA maps onto the same handlers the batch bar uses, so there is exactly one
     implementation per wire call. */
  const runScenarioPrimary = () => {
    switch (scenario.id) {
      case 'running_job':
        onOpenQueue();
        return;
      case 'draft_ready': {
        // A draft owned by someone else can never be checked in by this user: previewing the
        // target editor is the only honest primary action left.
        const paths = files
          .filter((file) => file.status === 'draft_ready' && !isForeignDraft(file))
          .map((file) => file.sourcePath);
        if (scenario.foreignOnly || paths.length === 0) {
          onOpenTargetEditor();
          return;
        }
        requestCheckin(paths, 'checkin');
        return;
      }
      case 'in_review':
        if (scenario.itemId) onOpenReview(scenario.itemId);
        else onOpenQueue();
        return;
      case 'first_translation':
      case 'source_updated': {
        const paths = files
          .filter((file) => classifyWorkspaceScope(file) === 'docs' && stageOfFile(file) === 'todo')
          .map((file) => file.sourcePath);
        void enqueueJob(paths, 'incremental');
        return;
      }
      case 'assets_or_structure':
        setScope(scenario.scope ?? 'assets');
        setStage('todo');
        return;
      case 'all_synced':
        // Proof-desk decision: the fully-synced primary action is the source check; the editor
        // moves to the masthead / quiet secondary so no green banner is needed.
        void runScan();
        return;
      case 'empty':
        void runScan();
        return;
    }
  };

  const runScenarioSecondary = () => {
    if (scenario.id === 'draft_ready' || scenario.id === 'all_synced') {
      onOpenTargetEditor();
      return;
    }
    if (scenario.id === 'in_review') {
      setScope('docs');
      setStage('review');
    }
  };

  const cancelLiveJob = () => {
    if (!liveJob) return;
    setFeedback(null);
    void store().cancelJob(liveJob.id);
  };

  const guidance =
    scope === 'assets'
      ? t('translation.scope.guidance.assets')
      : scope === 'structure'
        ? t('translation.scope.guidance.structure')
        : null;

  const busy = syncBusy || filesLoading;
  const lastScan = scanSummaries[link.id] ?? null;

  /**
   * Ledger groups come from the *visible* rows, so the group counts always agree with the table
   * (and with the rail above). Collapsed groups keep their header counts but hide their rows.
   */
  const ledgerGroups = useMemo(() => groupFilesByStage(visibleFiles), [visibleFiles]);
  const folderGroups = useMemo(() => groupFilesByFolder(visibleFiles), [visibleFiles]);
  const qualityAlertCount = useMemo(() => countQualityAlertFiles(files), [files]);
  const todoSubCounts = useMemo(() => computeTodoSubCounts(files, scope), [files, scope]);
  const effectiveCollapsed = collapsedStages ?? defaultCollapsedStages(scopeFiles);
  /**
   * The default fold is a property of the *scope*, not of the whole pair: a workspace whose own
   * rows are all settled must open, even when another workspace still has work above it.
   */
  useEffect(() => {
    setCollapsedStages(null);
  }, [scope]);
  /**
   * Rail filter and group collapse share the same lifecycle names, so filtering to a stage must
   * expand that group: landing on a collapsed, empty ledger after clicking its own segment reads
   * as a broken filter. Clearing back to `all` restores the ledger's default folded state.
   */
  const changeStageFilter = (next: PipelineStage) => {
    setStage(next);
    if (next === 'all') {
      setCollapsedStages(null);
      return;
    }
    setCollapsedStages((current) => {
      const base = current ?? defaultCollapsedStages(scopeFiles);
      if (!base.has(next)) return current;
      const copy = new Set(base);
      copy.delete(next);
      return copy;
    });
  };
  const toggleStage = (target: FileStage) => {
    setCollapsedStages((current) => {
      const base = current ?? defaultCollapsedStages(scopeFiles);
      const next = new Set(base);
      if (next.has(target)) next.delete(target);
      else next.add(target);
      return next;
    });
  };

  /**
   * The toolbar select-all sweeps exactly the rows the ledger is showing: collapsed groups stay
   * out of the sweep, so the tray count always matches the checked boxes on screen. Expanding a
   * group before ticking is the explicit way to include its settled rows in a batch.
   */
  const renderedPaths =
    grouping === 'stage'
      ? ledgerGroups
          .filter((group) => !effectiveCollapsed.has(group.stage))
          .flatMap((group) => group.files.map((file) => file.sourcePath))
      : visibleFiles.map((file) => file.sourcePath);
  const allSelected =
    renderedPaths.length > 0 && renderedPaths.every((path) => selected.has(path));
  const someSelected = renderedPaths.some((path) => selected.has(path));

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected && !allSelected;
    }
  }, [someSelected, allSelected]);

  const toggleVisibleSelection = () => {
    setSelected((current) => {
      const next = new Set(current);
      const everySelected =
        renderedPaths.length > 0 && renderedPaths.every((path) => current.has(path));
      for (const path of renderedPaths) {
        if (everySelected) next.delete(path);
        else next.add(path);
      }
      return next;
    });
  };

  /**
   * The tray's single ink primary follows the same urgency order as the band: check-in first,
   * then review, apply, translate — the rest moves into the "more actions" popover.
   */
  const trayActions = useMemo(() => {
    const entries: { id: string; label: string; testid: string | null; onClick: () => void; disabled?: boolean }[] = [];
    if (batch.draftReadyPaths.length > 0) {
      entries.push({
        id: 'checkin',
        label: t('translation.batch.checkin', { count: batch.draftReadyPaths.length }),
        testid: 'translation-batch-checkin',
        onClick: () => requestCheckin(batch.draftReadyPaths, 'checkin'),
      });
    }
    if (batch.reviewablePaths.length > 0) {
      entries.push({
        id: 'review',
        label: t('translation.batch.review', { count: batch.reviewablePaths.length }),
        testid: 'translation-batch-review',
        onClick: () => {
          const itemId = firstActiveItemId(selectedFiles, batch.reviewablePaths);
          if (itemId) onOpenReview(itemId);
        },
      });
    }
    if (batch.applicablePaths.length > 0) {
      entries.push({
        id: 'apply',
        label: t('translation.files.batchApplyDraft'),
        testid: 'translation-files-batch-apply',
        onClick: () => void applyDrafts(batch.applicablePaths),
      });
    }
    if (batch.translatablePaths.length > 0) {
      entries.push({
        id: 'translate',
        label: t('translation.batch.translate', { count: batch.translatablePaths.length }),
        testid: 'translation-batch-translate',
        onClick: () => void enqueueJob(batch.translatablePaths, 'incremental'),
      });
    }
    if (batch.syncableAssetPaths.length > 0) {
      entries.push({
        id: 'sync-assets',
        label: t('translation.batch.reuseSource', { count: batch.syncableAssetPaths.length }),
        testid: 'translation-batch-sync-assets',
        onClick: () => void runSyncAssets(batch.syncableAssetPaths, false),
      });
    }
    if (batch.syncableDitavalPaths.length > 0) {
      entries.push({
        id: 'sync-config',
        label: t('translation.batch.syncConfig', { count: batch.syncableDitavalPaths.length }),
        testid: 'translation-batch-sync-config',
        onClick: () => void runSyncPassthrough(batch.syncableDitavalPaths),
      });
    }
    if (batch.metadataOnlyPaths.length > 0) {
      entries.push({
        id: 'confirm-synced',
        label: t('translation.batch.confirmSynced', { count: batch.metadataOnlyPaths.length }),
        testid: 'translation-batch-confirm-synced',
        onClick: () => void runMarkSynced(batch.metadataOnlyPaths),
      });
    }
    if (batch.keepLocalPaths.length > 0) {
      entries.push({
        id: 'keep-local',
        label: t('translation.batch.keepLocal', { count: batch.keepLocalPaths.length }),
        testid: 'translation-batch-keep-local',
        onClick: () => void runMarkSynced(batch.keepLocalPaths),
      });
    }
    if (batch.migratableRenamedPaths.length > 0) {
      entries.push({
        id: 'migrate-renamed',
        label: t('translation.batch.migrateRenamed', { count: batch.migratableRenamedPaths.length }),
        testid: 'translation-batch-migrate-renamed',
        onClick: () => void runResolveRenamed(batch.migratableRenamedPaths),
      });
    }
    // Deleting a source file is a decision, not an emergency: keeping the finished target is the
    // non-destructive half of the pair and therefore belongs on the bar, not behind “more”.
    if (batch.deletedPaths.length > 0) {
      entries.push({
        id: 'keep-target',
        label: t('translation.batch.keepTarget', { count: batch.deletedPaths.length }),
        testid: 'translation-batch-keep-target',
        onClick: () => void runResolveDeleted(batch.deletedPaths, 'keep_target'),
      });
    }
    return entries;
    // Handlers close over the same `files`/`batch` snapshots the buttons render with.
  }, [batch, selectedFiles, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const trayPrimary = trayActions[0] ?? null;
  const trayRest = trayActions.slice(1);
  /**
   * A full re-translation is only offered as its own button when nothing more urgent exists —
   * otherwise the incremental translate primary already owns that slot and "full" stays in the
   * overflow menu. Both routes go through the same confirmation form, never straight to a job.
   */
  const showRetranslateOnBar =
    canEdit && trayPrimary === null && batch.retranslatablePaths.length > 0;
  /**
   * Honest empty state of the bar: no document/asset/structure action exists at all. A viewer
   * never counts the editor-only re-translate as executable, and foreign drafts are excluded
   * because their own hint (not this one) explains the situation.
   */
  const noLegalBatchAction =
    batch.foreignDraftReadyPaths.length === 0 &&
    trayActions.length === 0 &&
    !(canEdit && batch.retranslatablePaths.length > 0);

  /* -------------------------------------------------------------- render */

  const renderRowNotes = (file: TranslationFileStateView) => {
    const hintKey = getRowCapabilities(file).hint;
    return (
      <>
        {file.needsHumanReview ? (
          <span
            className="flex shrink-0 items-center gap-1 text-[10px] text-amber-800"
            data-testid={`translation-needs-review-${file.id}`}
          >
            <span aria-hidden="true">·</span>
            <span>{t('translation.files.needsHumanReview')}</span>
          </span>
        ) : null}
        {file.localizedAssetOverride ? (
          <span
            className="flex shrink-0 items-center gap-1 text-[10px] text-slate-500"
            data-testid={`translation-asset-override-${file.id}`}
          >
            <span aria-hidden="true">·</span>
            <span>{t('translation.files.assetOverride')}</span>
          </span>
        ) : null}
        {hintKey && !(file.needsHumanReview && hintKey === 'keydef_map') ? (
          <span
            className="flex shrink-0 items-center gap-1 text-[10px] text-slate-500"
            data-testid={`translation-row-hint-${file.id}`}
          >
            <span aria-hidden="true">·</span>
            <span>{t(HINT_LABEL[hintKey])}</span>
          </span>
        ) : null}
      </>
    );
  };

  const renderReviewerCell = (file: TranslationFileStateView) => {
    // A synced row is settled: it shows a quiet em dash instead of an "unassigned" nag.
    if (file.status === 'synced') {
      return (
        <span className="block truncate text-[10.5px] text-slate-400" aria-label={t('translation.files.reviewerSettled')}>
          —
        </span>
      );
    }
    // The compact card has no room for a 120px select: a native chevron floating far from the
    // name read as a broken control. Assignment stays on the desktop table; the phone shows the
    // settled fact (who owns the row), which is all the second line is for.
    if (compact) {
      return (
        <span
          className={`block truncate text-[10.5px] ${file.reviewer ? 'text-slate-600' : 'text-slate-400'}`}
          title={file.reviewer?.userName}
        >
          {file.reviewer?.userName ?? t('translation.queue.unassigned')}
        </span>
      );
    }
    if (canEdit) {
      return (
        <select
          data-testid={`translation-row-reviewer-${file.id}`}
          aria-label={t('translation.files.assignReviewerAria', { path: file.sourcePath })}
          title={t('translation.files.assignReviewerAria', { path: file.sourcePath })}
          value={file.reviewer?.userId ?? ''}
          onChange={(event) =>
            void store().assignFileReviewer(link.id, [file.sourcePath], event.target.value || null)
          }
          className="h-5 w-fit max-w-full rounded border border-transparent bg-transparent px-1 text-[10.5px] text-slate-700 transition-colors hover:border-slate-200 hover:bg-white focus-visible:border-blue-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
        >
          <option value="">{t('translation.queue.unassigned')}</option>
          {(identity?.users ?? []).map((user) => (
            <option key={user.id} value={user.id}>
              {user.displayName}
            </option>
          ))}
        </select>
      );
    }
    if (file.reviewer) {
      return (
        <span className="block truncate text-[10.5px] text-slate-600" title={file.reviewer.userName}>
          {file.reviewer.userName}
        </span>
      );
    }
    return (
      <span className="block truncate text-[10.5px] text-slate-400">
        {t('translation.queue.unassigned')}
      </span>
    );
  };

  const renderRowMenu = (file: TranslationFileStateView) => {
    const menu = getRowMenuActions(file);
    if (menu.primary === null && menu.menu.length === 0 && menu.danger.length === 0) {
      return <span className="text-[10.5px] text-slate-300">—</span>;
    }
    const open = rowMenuId === file.id;
    const foreign = isForeignDraft(file);
    const actionLabel = (action: RowActionId, inMenu: boolean) => {
      if (foreign && action === 'open_target_editor') return t('translation.row.preview');
      if (inMenu && action === 'open_review') return t('translation.row.reviewHistory');
      return t(ROW_ACTION[action].label);
    };
    return (
      <div ref={open ? rowMenuRef : undefined} className="relative flex items-center justify-end gap-0.5">
        {menu.primary ? (
          <button
            type="button"
            data-testid={`translation-row-action-${menu.primary}-${file.id}`}
            onClick={() => runRowAction(file, menu.primary!)}
            disabled={!canEdit || busy}
            className={ROW_BUTTON_MINI}
          >
            {actionLabel(menu.primary, false)}
          </button>
        ) : null}
        {menu.menu.length > 0 || menu.danger.length > 0 ? (
          <>
            <button
              type="button"
              data-testid={`translation-row-menu-${file.id}`}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={t('translation.row.more')}
              title={t('translation.row.more')}
              onClick={() => setRowMenuId(open ? null : file.id)}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
            >
              <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {open ? (
              <div
                role="menu"
                data-testid={`translation-row-menu-list-${file.id}`}
                className="absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-slate-200 bg-white p-1 shadow-lg"
              >
                {menu.menu.map((action) => (
                  <button
                    key={action}
                    type="button"
                    role="menuitem"
                    data-testid={`translation-row-action-${action}-${file.id}`}
                    onClick={() => {
                      setRowMenuId(null);
                      runRowAction(file, action);
                    }}
                    disabled={!canEdit || busy}
                    className={ROW_MENU_ITEM}
                  >
                    {actionLabel(action, true)}
                  </button>
                ))}
                {menu.danger.length > 0 ? (
                  <>
                    <div className="my-1 border-t border-slate-100" aria-hidden="true" />
                    {menu.danger.map((action) => (
                      <button
                        key={action}
                        type="button"
                        role="menuitem"
                        data-testid={`translation-row-action-${action}-${file.id}`}
                        onClick={() => {
                          setRowMenuId(null);
                          runRowAction(file, action);
                        }}
                        disabled={!canEdit || busy}
                        className={`${ROW_MENU_ITEM} text-rose-700 hover:bg-rose-50`}
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        {t(ROW_ACTION[action].label)}
                      </button>
                    ))}
                  </>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    );
  };

  /** Status & changes column — the fine-grained status plus the arithmetic behind it. */
  const renderChangeSummary = (file: TranslationFileStateView) => {
    const change = file.changeSummary ?? null;
    if (!change) {
      return (
        <span className="truncate text-[9.5px] text-slate-400">
          {t('translation.ledger.change.pending')}
        </span>
      );
    }
    if (change.kind === 'source_delta') {
      const added = change.addedSegments ?? 0;
      const modified = change.modifiedSegments ?? 0;
      const deleted = change.deletedSegments ?? 0;
      return (
        <span
          data-testid={`translation-row-delta-${file.id}`}
          title={t('translation.ledger.change.deltaTitle', { added, modified, deleted })}
          className="truncate font-mono text-[9.5px] tabular-nums text-slate-600"
        >
          {t('translation.ledger.change.delta', { added, modified, deleted })}
        </span>
      );
    }
    if (change.kind === 'untranslated') {
      return (
        <span className="truncate text-[9.5px] tabular-nums text-slate-500">
          {t('translation.ledger.change.total', { count: change.totalSegments ?? 0 })}
        </span>
      );
    }
    if (change.kind === 'translated') {
      return (
        <span className="truncate text-[9.5px] tabular-nums text-slate-500">
          {t('translation.ledger.change.reuse', {
            reused: change.reusedSegments ?? 0,
            translated: change.translatedSegments ?? 0,
          })}
        </span>
      );
    }
    return (
      <span className="truncate text-[9.5px] text-slate-500">
        {t(
          change.structuralDivergence
            ? 'translation.ledger.change.divergence'
            : 'translation.ledger.change.structural',
        )}
      </span>
    );
  };

  /** Quality signals column — QA → AI review → DITA-OT, only the two loudest chips fit 120px. */
  const renderQualitySignals = (file: TranslationFileStateView) => {
    const quality = file.qualitySummary ?? null;
    const chips: { key: string; label: string; tone: string }[] = [];
    if (quality) {
      if (quality.qaErrorCount > 0) {
        chips.push({
          key: 'qa-error',
          label: t('translation.ledger.quality.qaErrors', { count: quality.qaErrorCount }),
          tone: 'bg-rose-50 text-rose-700 ring-rose-200',
        });
      }
      if (quality.qaWarningCount > 0) {
        chips.push({
          key: 'qa-warning',
          label: t('translation.ledger.quality.qaWarnings', { count: quality.qaWarningCount }),
          tone: 'bg-amber-50 text-amber-800 ring-amber-200',
        });
      }
      if (quality.aiReviewVerdict === 'revise') {
        chips.push({
          key: 'ai-revise',
          label: t('translation.ledger.quality.aiRevise'),
          tone: 'bg-amber-50 text-amber-800 ring-amber-200',
        });
      }
      if (quality.aiReviewVerdict === 'error' || quality.aiReviewErrorCount > 0) {
        chips.push({
          key: 'ai-error',
          label: t('translation.ledger.quality.aiError'),
          tone: 'bg-rose-50 text-rose-700 ring-rose-200',
        });
      }
      if (quality.ditaOtStatus === 'failed') {
        chips.push({
          key: 'dita-ot-failed',
          label: t('translation.ledger.quality.ditaOtFailed'),
          tone: 'bg-rose-50 text-rose-700 ring-rose-200',
        });
      } else if (quality.ditaOtStatus === 'passed') {
        chips.push({
          key: 'dita-ot-passed',
          label: t('translation.ledger.quality.ditaOtPassed'),
          tone: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
        });
      }
      if (quality.hasFailure && chips.length === 0) {
        chips.push({
          key: 'job-failed',
          label: t('translation.ledger.quality.jobFailed'),
          tone: 'bg-rose-50 text-rose-700 ring-rose-200',
        });
      }
    }
    if (chips.length === 0) {
      return (
        <span
          className="text-[10px] text-slate-300"
          title={t('translation.ledger.quality.none')}
          data-testid={`translation-row-quality-${file.id}`}
        >
          —
        </span>
      );
    }
    const shown = chips.slice(0, 2);
    return (
      <span
        className="flex min-w-0 flex-wrap items-center gap-0.5"
        data-testid={`translation-row-quality-${file.id}`}
        title={quality?.errorSnippet ?? undefined}
      >
        {shown.map((chip) => (
          <span
            key={chip.key}
            data-quality={chip.key}
            className={`truncate rounded px-1 text-[9px] font-medium leading-[14px] ring-1 ring-inset ${chip.tone}`}
          >
            {chip.label}
          </span>
        ))}
        {chips.length > shown.length ? (
          <span className="text-[9px] tabular-nums text-slate-400">
            {`+${chips.length - shown.length}`}
          </span>
        ) : null}
      </span>
    );
  };

  const renderRow = (file: TranslationFileStateView) => {
    const KindIcon = KIND_ICON[file.fileKind];
    const selectedRow = selected.has(file.sourcePath);
    const inspected = inspectedPath === file.sourcePath;
    const pathTarget = pathClickTarget(file);
    const foreign = isForeignDraft(file);
    const title = file.sourceTitle?.trim() || file.sourcePath;
    const primary = getRowMenuActions(file).primary;

    const pathCell = (
      <>
        {file.fileKind !== 'topic' ? (
          <span className="shrink-0 rounded border border-slate-200 bg-white px-[3px] text-[10px] leading-[14px] text-slate-500">
            {isSvgAssetPath(file.sourcePath) ? t('translation.row.svgKind') : t(KIND_LABEL[file.fileKind])}
          </span>
        ) : null}
        <span
          className={`min-w-0 truncate text-[11px] font-medium ${
            inspected ? 'text-blue-900' : 'text-slate-800'
          }`}
          data-testid={`translation-row-title-${file.id}`}
          title={title}
        >
          {title}
        </span>
        {foreign ? (
          <span
            data-testid={`translation-foreign-draft-badge-${file.id}`}
            className="shrink-0 text-[10px] font-medium text-amber-800"
            title={t('translation.batch.foreignDraftsHint', {
              count: 1,
              owners: file.draftOwner?.userName ?? '',
            })}
          >
            · {t('translation.files.foreignDraftBadge', { owner: file.draftOwner?.userName ?? '' })}
          </span>
        ) : null}
        {renderRowNotes(file)}
      </>
    );

    if (compact) {
      // <900px: a two-line card — title + action on line one, status + reviewer on line two.
      return (
        <div
          key={file.id}
          data-testid={`translation-file-row-${file.id}`}
          data-selected={selectedRow || undefined}
          data-inspected={inspected || undefined}
          onClick={() => openInspectorFor(file.sourcePath)}
          className={`relative flex cursor-default flex-col gap-0.5 border-t border-slate-100 px-3 py-1.5 pl-8 ${
            inspected ? 'bg-blue-50/70 ring-1 ring-inset ring-blue-200' : 'bg-white hover:bg-slate-50/70'
          }`}
        >
          <input
            type="checkbox"
            checked={selectedRow}
            onClick={(event) => event.stopPropagation()}
            onChange={() => togglePath(file.sourcePath)}
            aria-label={t('translation.files.selectRow', { path: file.sourcePath })}
            className="absolute left-3 top-2.5 h-3 w-3 rounded border-slate-300 text-blue-600 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
          />
          <div className="flex min-w-0 items-center gap-1.5">
            <KindIcon
              className={`h-3 w-3 shrink-0 ${foreign ? 'text-amber-600' : 'text-slate-400'}`}
              aria-hidden="true"
            />
            {pathCell}
            <span className="min-w-2 flex-1" aria-hidden="true" />
            {renderRowMenu(file)}
          </div>
          <div className="flex min-w-0 items-center gap-1.5 pl-4 text-[10px] text-slate-500">
            <FileStatusBadge status={file.status} testId={`translation-row-status-${file.id}`} />
            {renderChangeSummary(file)}
            <span className="ml-auto shrink-0">{renderReviewerCell(file)}</span>
          </div>
        </div>
      );
    }

    return (
      <div
        key={file.id}
        data-testid={`translation-file-row-${file.id}`}
        data-selected={selectedRow || undefined}
        data-inspected={inspected || undefined}
        data-quality-alert={hasQualityAlert(file) || undefined}
        onClick={() => openInspectorFor(file.sourcePath)}
        onDoubleClick={() => {
          if (primary) runRowAction(file, primary);
        }}
        className={`grid h-[46px] cursor-default items-center border-t border-slate-100 px-2.5 ${LEDGER_GRID} ${
          inspected
            ? 'bg-blue-50/70 ring-1 ring-inset ring-blue-200'
            : 'bg-white hover:bg-slate-50/70'
        }`}
      >
        <input
          type="checkbox"
          checked={selectedRow}
          onClick={(event) => event.stopPropagation()}
          onChange={() => togglePath(file.sourcePath)}
          aria-label={t('translation.files.selectRow', { path: file.sourcePath })}
          className="h-3 w-3 rounded border-slate-300 text-blue-600 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
        />
        {/* File / title: the DITA title is the primary line, the path the machine-readable one. */}
        <div className="flex min-w-0 flex-col gap-px pr-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <KindIcon
              className={`h-3 w-3 shrink-0 ${foreign ? 'text-amber-600' : 'text-slate-400'}`}
              aria-hidden="true"
            />
            {pathCell}
          </div>
          <code
            className="min-w-0 truncate pl-[18px] font-mono text-[9.5px] text-slate-400"
            title={file.sourcePath}
          >
            {pathTarget ? (
              <button
                type="button"
                data-testid={
                  pathTarget.kind === 'review'
                    ? `translation-file-open-review-${file.id}`
                    : `translation-file-open-target-${file.id}`
                }
                onClick={(event) => {
                  event.stopPropagation();
                  if (pathTarget.kind === 'review') onOpenReview(pathTarget.itemId);
                  else onOpenTargetEditor();
                }}
                title={
                  pathTarget.kind === 'review'
                    ? pathTarget.readOnly
                      ? t('translation.files.openCheckedInReview')
                      : t('translation.files.openReview')
                    : t('translation.files.openTargetEditor')
                }
                className="block max-w-full truncate text-left transition-colors hover:text-blue-700 hover:underline hover:underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                {file.sourcePath}
              </button>
            ) : (
              file.sourcePath
            )}
          </code>
        </div>
        {/* Status & changes */}
        <div className="flex min-w-0 flex-col items-start gap-0.5 pr-2">
          <FileStatusBadge status={file.status} testId={`translation-row-status-${file.id}`} />
          {renderChangeSummary(file)}
        </div>
        {/* Quality signals */}
        <div className="flex min-w-0 items-center pr-1">{renderQualitySignals(file)}</div>
        {/* Reviewer / updated */}
        <div className="flex min-w-0 flex-col gap-px pr-1">
          <div data-testid={`translation-row-reviewer-cell-${file.id}`}>
            {renderReviewerCell(file)}
          </div>
          <span className="block truncate pl-1 text-[9px] tabular-nums text-slate-400">
            {formatRelativeTime(file.updatedAt)}
          </span>
        </div>
        <div className="flex min-w-0 items-center justify-end">{renderRowMenu(file)}</div>
      </div>
    );
  };

  return (
    <section data-testid="translation-files-tab" className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
      {/* Next-step action strip — ONE calm 38px bar directly above the master–detail split.
          A scenario is an action, not a hierarchy level, so it no longer shares a card with the
          lifecycle filters (which are a *child* of the scope selector inside the ledger). */}
      <TranslationScenarioBanner
        scenario={scenario}
        files={files}
        progressPercent={link.counts.progressPercent}
        busy={busy}
        canEdit={canEdit}
        onPrimary={runScenarioPrimary}
        onSecondary={runScenarioSecondary}
        onCancelJob={liveJob && canEdit ? cancelLiveJob : null}
      />

      {/* Master–detail split: Zone 3 (File Ledger) and Zone 4 (Inspector) are two distinct
          elevated cards separated by a crisp 12px gutter. */}
      <div className="flex min-h-0 min-w-0 flex-1 items-stretch gap-3">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          {feedback ? (
            <p
              className={`flex shrink-0 items-start gap-1 border-b border-slate-200/70 px-3 py-1.5 text-[11px] ${
                feedback.tone === 'ok' ? 'bg-white text-emerald-700' : 'bg-white text-rose-700'
              }`}
            >
              {feedback.tone === 'ok' ? (
                <Check className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span className="min-w-0">{feedback.text}</span>
            </p>
          ) : null}

          {actionError ? (
            <p className="flex shrink-0 items-start gap-1 border-b border-slate-200/70 bg-white px-3 py-1.5 text-[11px] text-rose-700">
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              {t('translation.error', { message: actionError })}
            </p>
          ) : null}

          {filesError ? (
            <p className="shrink-0 border-b border-slate-200/70 bg-white px-3 py-1.5 text-[11px] text-rose-700">
              {t('translation.error.loadFailed', { message: filesError })}
            </p>
          ) : null}

          {/* Row 1 — the parent selector: workspace scope, then the query controls that narrow
              whatever the scope shows. Scope owns the lifecycle filters below, never the reverse. */}
          <div
            data-testid="translation-ledger-toolbar"
            role="toolbar"
            aria-label={t('translation.ledger.toolbarAria')}
            className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-3 py-1.5"
          >
            <div
              role="group"
              aria-label={t('translation.scope.aria')}
              className="inline-flex min-w-0 items-center gap-0.5 rounded-md bg-slate-100/80 p-0.5"
            >
              {SCOPE_ORDER.map((entry) => {
                const active = scope === entry;
                const total = scopeCounts[entry];
                const pending = scopePendingCounts[entry];
                return (
                  <button
                    key={entry}
                    type="button"
                    aria-pressed={active}
                    data-testid={`translation-files-scope-${entry}`}
                    onClick={() => setScope(entry)}
                    className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded px-2 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
                      active
                        ? 'bg-white text-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                        : 'text-slate-600 hover:bg-white/60 hover:text-slate-900'
                    }`}
                  >
                    {t(SCOPE_LABEL[entry])}
                    {pending > 0 ? (
                      <span
                        data-testid={`translation-files-scope-pending-${entry}`}
                        data-pending={pending}
                        data-total={total}
                        title={t('translation.scope.pendingTooltip', { pending, total })}
                        className="rounded bg-amber-100 px-1 text-[9.5px] font-semibold tabular-nums text-amber-800"
                      >
                        {t('translation.scope.pending', { pending, total })}
                      </span>
                    ) : (
                      <span
                        data-testid={`translation-files-scope-count-${entry}`}
                        data-pending={0}
                        data-total={total}
                        className={`text-[9.5px] font-semibold tabular-nums ${
                          active ? 'text-slate-500' : 'text-slate-400'
                        }`}
                      >
                        {total}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <select
                data-testid="translation-files-reviewer-filter"
                aria-label={t('translation.files.colReviewer')}
                value={reviewerFilterValue}
                onChange={(event) => changeReviewerFilter(event.target.value)}
                className="h-6 max-w-[7.5rem] rounded border border-slate-200 bg-white px-1 text-[10.5px] text-slate-700 focus:border-blue-400 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
              >
                <option value="all">{t('translation.files.reviewerAll')}</option>
                <option value="unassigned">{t('translation.queue.unassigned')}</option>
                <option value="mine">{t('translation.files.reviewerMine')}</option>
                {(identity?.users ?? []).map((user) => (
                  <option key={user.id} value={`user:${user.id}`}>
                    {user.displayName}
                  </option>
                ))}
              </select>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t('translation.ledger.searchPlaceholder')}
                  aria-label={t('translation.ledger.searchAria')}
                  className="h-6 w-44 rounded border border-slate-200 bg-white pl-6 pr-2 text-[10.5px] text-slate-700 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 min-[1600px]:w-52"
                />
              </div>
              <button
                type="button"
                aria-pressed={inspectorOpen}
                data-testid="translation-inspector-toggle"
                title={t(inspectorOpen ? 'translation.ledger.inspectorHide' : 'translation.ledger.inspectorShow')}
                aria-label={t(
                  inspectorOpen ? 'translation.ledger.inspectorHide' : 'translation.ledger.inspectorShow',
                )}
                onClick={() => applyInspectorOpen(!inspectorOpen)}
                className={`inline-flex h-6 shrink-0 items-center gap-1 rounded border px-1.5 text-[10.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
                  inspectorOpen
                    ? 'border-blue-200 bg-blue-50 text-blue-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-800'
                }`}
              >
                <PanelRight className="h-3 w-3" aria-hidden="true" />
                {t('translation.ledger.inspectorToggle')}
              </button>
            </div>
          </div>

          {/* Row 2 — the child filter: the lifecycle pill strip, with the quality gate and the
              grouping switch on the same single line. */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/75 px-3 py-1.5">
            <TranslationPipelineBar
              counts={stageCounts}
              stage={stage}
              onChange={changeStageFilter}
              todoSub={todoSubCounts}
              rightSlot={
                <>
                  <button
                    type="button"
                    aria-pressed={qualityAlertsOnly}
                    data-testid="translation-files-quality-filter"
                    title={t('translation.ledger.qualityFilterTitle')}
                    onClick={() => onQualityAlertsOnlyChange?.(!qualityAlertsOnly)}
                    disabled={qualityAlertCount === 0 && !qualityAlertsOnly}
                    className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 disabled:opacity-40 ${
                      qualityAlertsOnly
                        ? 'border-amber-300 bg-amber-50 text-amber-900'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-amber-200 hover:bg-amber-50/60 hover:text-amber-800'
                    }`}
                  >
                    <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
                    {t('translation.ledger.qualityFilter')}
                    <span
                      data-testid="translation-files-quality-filter-count"
                      className="rounded bg-amber-100 px-1 text-[9.5px] font-semibold tabular-nums text-amber-800"
                    >
                      {qualityAlertCount}
                    </span>
                  </button>
                  <div
                    role="group"
                    aria-label={t('translation.ledger.groupAria')}
                    className="inline-flex h-7 items-center gap-0.5 rounded-full border border-slate-200 bg-white p-0.5"
                  >
                    {(['stage', 'folder'] as const).map((entry) => {
                      const active = grouping === entry;
                      const Icon = entry === 'stage' ? Layers : FolderTree;
                      return (
                        <button
                          key={entry}
                          type="button"
                          aria-pressed={active}
                          data-testid={`translation-ledger-groupby-${entry}`}
                          title={t(`translation.ledger.group.${entry}` as MessageKey)}
                          onClick={() => setGrouping(entry)}
                          className={`inline-flex h-5 items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
                            active
                              ? 'bg-slate-100 text-slate-800'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          <Icon className="h-3 w-3" aria-hidden="true" />
                          {t(`translation.ledger.group.${entry}` as MessageKey)}
                        </button>
                      );
                    })}
                  </div>
                </>
              }
            />
          </div>
          {guidance ? (
            <p
              data-testid="translation-scope-guidance"
              className="shrink-0 border-b border-slate-200/60 bg-white px-3 py-1.5 text-[10.5px] leading-relaxed text-slate-600"
            >
              {guidance}
            </p>
          ) : null}

          {/* Viewport-locked: Zone 3 owns the only vertical scrollbar, so the docked inspector
              never stacks a second page scroll on top of it. */}
          <div className="dita-scroller min-h-0 flex-1 overflow-auto" data-testid="translation-ledger">
            <div className="min-w-[680px]">
              {/* Explicit sticky header: select-all lives in the leading cell where every modern
                  table puts it, and the five label cells stay legible after a long scroll. */}
              <div
                data-testid="translation-ledger-header"
                className={`sticky top-0 z-10 grid h-[26px] items-center border-b border-slate-200 bg-slate-100/80 px-2.5 text-[9.5px] font-semibold uppercase tracking-wide text-slate-600 backdrop-blur ${LEDGER_GRID}`}
              >
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  data-testid="translation-files-select-all"
                  checked={allSelected}
                  disabled={renderedPaths.length === 0}
                  onChange={toggleVisibleSelection}
                  title={t(
                    allSelected ? 'translation.files.deselectAllAria' : 'translation.files.selectAllAria',
                    { count: renderedPaths.length },
                  )}
                  aria-label={t(
                    allSelected ? 'translation.files.deselectAllAria' : 'translation.files.selectAllAria',
                    { count: renderedPaths.length },
                  )}
                  className="h-3 w-3 cursor-pointer rounded border-slate-300 accent-blue-600 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
                />
                <span className="truncate pr-2">{t('translation.ledger.col.title')}</span>
                <span className="truncate pr-2">{t('translation.ledger.col.statusChanges')}</span>
                <span className="truncate pr-1">{t('translation.ledger.col.quality')}</span>
                <span className="truncate pr-1">{t('translation.ledger.col.reviewerUpdated')}</span>
                <span className="truncate text-right">{t('translation.ledger.col.actions')}</span>
              </div>
              {visibleFiles.length === 0 ? (
                <div className="flex items-center gap-2 px-4 py-6 text-[11.5px] text-slate-500">
                  {filesLoading && files.length === 0 ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : null}
                  {filesLoading && files.length === 0
                    ? t('translation.loading')
                    : files.length === 0
                      ? t('translation.files.empty')
                      : scopeCounts[scope] === 0
                        ? t('translation.scope.empty')
                        : t('translation.files.emptyFiltered')}
                </div>
              ) : grouping === 'stage' ? (
                ledgerGroups.map((group) => {
                  const collapsed = effectiveCollapsed.has(group.stage);
                  const empty = stageCounts[group.stage] === 0;
                  return (
                    <section
                      key={group.stage}
                      data-stage={group.stage}
                      data-testid={`translation-ledger-group-${group.stage}`}
                    >
                      <button
                        type="button"
                        data-collapsed={collapsed || undefined}
                        aria-expanded={!collapsed}
                        data-testid={`translation-ledger-head-${group.stage}`}
                        onClick={() => toggleStage(group.stage)}
                        aria-label={t('translation.ledger.toggleAria', {
                          stage: t(STAGE_LABEL[group.stage]),
                        })}
                        className="flex h-[30px] w-full items-center gap-1.5 border-y border-slate-200/80 bg-slate-50/90 px-3 text-left first:border-t-0 hover:bg-slate-100/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 min-[1025px]:px-4"
                      >
                        {collapsed ? (
                          <ChevronRight className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                        )}
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${STAGE_DOT[group.stage]} ${empty ? 'opacity-40' : ''}`}
                          aria-hidden="true"
                        />
                        <span className="shrink-0 text-[11px] font-semibold text-slate-800">
                          {t(STAGE_LABEL[group.stage])}
                        </span>
                        <span className="shrink-0 rounded bg-slate-200/70 px-1 text-[10px] font-semibold tabular-nums text-slate-500">
                          {group.files.length}
                        </span>
                        <span className="min-w-0 truncate text-[10.5px] text-slate-400">
                          {t(STAGE_HINT[group.stage])}
                        </span>
                      </button>
                      {!collapsed ? (
                        <div className="flex flex-col">
                          {group.files.map((file) => renderRow(file))}
                        </div>
                      ) : null}
                    </section>
                  );
                })
              ) : (
                folderGroups.map((group) => (
                  <section
                    key={group.folder}
                    data-folder={group.folder}
                    data-testid={`translation-ledger-folder-${group.folder || 'root'}`}
                  >
                    <div className="flex h-[30px] items-center gap-1.5 border-y border-slate-200/80 bg-slate-50/90 px-3 first:border-t-0 min-[1025px]:px-4">
                      <FolderTree className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                      <span
                        className="min-w-0 truncate font-mono text-[10.5px] text-slate-700"
                        data-testid="translation-ledger-folder-label"
                      >
                        {group.folder || t('translation.ledger.group.folderRoot')}
                      </span>
                      <span className="shrink-0 rounded bg-slate-200/70 px-1 text-[10px] font-semibold tabular-nums text-slate-500">
                        {t('translation.ledger.group.folderCount', { count: group.totalCount })}
                      </span>
                      {group.todoCount > 0 ? (
                        <span className="shrink-0 text-[10px] text-amber-700">
                          {t('translation.ledger.group.folderTodo', { count: group.todoCount })}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-col">
                      {group.files.map((file) => renderRow(file))}
                    </div>
                  </section>
                ))
              )}
            </div>
          </div>

          {/* ---------------------------------------------------------------- forms */}
          {checkinRequest ? (
            <form
              data-testid="translation-files-checkin-form"
              onSubmit={(event) => {
                event.preventDefault();
                void confirmCheckin();
              }}
              className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-slate-200 bg-white px-4 py-2"
            >
              <label className="text-[11px] font-medium text-slate-700" htmlFor="translation-checkin-message">
                {t('translation.batch.checkinMessage')}
              </label>
              <input
                id="translation-checkin-message"
                value={checkinMessage}
                onChange={(event) => {
                  setCheckinMessage(event.target.value);
                  setCheckinMissing(false);
                }}
                placeholder={t('translation.batch.checkinPlaceholder')}
                aria-invalid={checkinMissing}
                className="h-6 min-w-[16rem] flex-1 rounded border border-slate-200 bg-white px-2 text-[11px] text-slate-700 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
              />
              <button type="submit" disabled={!canEdit || busy} className={TRAY_PRIMARY}>
                {t('translation.batch.checkinConfirm')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCheckinRequest(null);
                  setCheckinMissing(false);
                }}
                className={BATCH_BUTTON}
              >
                {t('translation.batch.checkinCancel')}
              </button>
              {checkinMissing ? (
                <span className="text-[10.5px] text-rose-600">{t('translation.batch.checkinRequired')}</span>
              ) : null}
            </form>
          ) : null}

          {retranslateRequest ? (
            <form
              data-testid="translation-files-retranslate-confirm"
              onSubmit={(event) => {
                event.preventDefault();
                confirmRetranslate();
              }}
              className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-slate-200 bg-white px-4 py-2"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
              <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-slate-700">
                {t('translation.files.retranslateConfirmBody', {
                  count: retranslateRequest.paths.length,
                })}
              </p>
              <button
                type="submit"
                data-testid="translation-files-retranslate-confirm-button"
                disabled={!canEdit || busy}
                className={TRAY_PRIMARY}
              >
                {t('translation.files.retranslateConfirm')}
              </button>
              <button type="button" onClick={() => setRetranslateRequest(null)} className={BATCH_BUTTON}>
                {t('translation.batch.checkinCancel')}
              </button>
            </form>
          ) : null}

          {/* ----------------------------------------------------------- selection tray */}
          {selectedFiles.length > 0 ? (
            <div
              data-testid="translation-files-batch-bar"
              role="region"
              aria-label={t('translation.batch.aria')}
              className="relative z-20 flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-200 bg-slate-50/95 px-3 py-2 shadow-[0_-4px_12px_rgba(15,23,42,0.06)]"
            >
              <span className="text-[10.5px] text-slate-500">
                <b className="font-semibold text-slate-900">
                  {t('translation.tray.selected', { count: selectedFiles.length })}
                </b>
                {batch.reviewablePaths.length > 0 || batch.draftReadyPaths.length > 0 ? (
                  <span className="ml-1.5 font-mono text-slate-600">
                    {t('translation.tray.breakdown', {
                      review: batch.reviewablePaths.length,
                      checkin: batch.draftReadyPaths.length,
                    })}
                  </span>
                ) : null}
              </span>
              <span className="h-4 w-px bg-slate-200" aria-hidden="true" />

              {batch.foreignDraftReadyPaths.length > 0 ? (
                <span
                  data-testid="translation-batch-foreign-drafts"
                  className="inline-flex items-center gap-1 text-[10.5px] font-medium text-amber-800"
                >
                  <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                  {t('translation.batch.foreignDraftsHint', {
                    count: batch.foreignDraftReadyPaths.length,
                    owners: batch.foreignDraftOwners.join(', '),
                  })}
                </span>
              ) : null}

              {trayPrimary ? (
                <button
                  type="button"
                  data-testid={trayPrimary.testid ?? undefined}
                  disabled={!canEdit || busy}
                  onClick={trayPrimary.onClick}
                  className={TRAY_PRIMARY}
                >
                  {trayPrimary.label}
                </button>
              ) : null}

              {showRetranslateOnBar ? (
                <button
                  type="button"
                  data-testid="translation-batch-retranslate"
                  disabled={!canEdit || busy}
                  onClick={() => requestRetranslate(batch.retranslatablePaths)}
                  className={BATCH_BUTTON}
                >
                  {t('translation.batch.translateFull', {
                    count: batch.retranslatablePaths.length,
                  })}
                </button>
              ) : null}

              {noLegalBatchAction ? (
                <span
                  data-testid="translation-batch-no-legal"
                  className="text-[10.5px] text-slate-500"
                >
                  {t('translation.batch.noLegal')}
                </span>
              ) : null}

              {trayRest.length > 0 || canEdit ? (
                <div ref={trayMoreRef} className="relative">
                  <button
                    type="button"
                    data-testid="translation-batch-more"
                    aria-haspopup="menu"
                    aria-expanded={trayMoreOpen}
                    onClick={() => setTrayMoreOpen((open) => !open)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                  >
                    {t('translation.tray.more')}
                    <ChevronDown className="h-3 w-3" aria-hidden="true" />
                  </button>
                  {trayMoreOpen ? (
                    <div
                      role="menu"
                      data-testid="translation-batch-more-menu"
                      className="absolute bottom-full left-0 z-30 mb-1.5 flex max-h-[min(320px,60vh)] w-64 flex-col gap-0.5 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 shadow-lg"
                    >
                      {/* Reviewer assignment works on any status, including already-synced rows. */}
                      {canEdit ? (
                        <div className="flex items-center gap-1 border-b border-slate-100 pb-1.5">
                          <select
                            aria-label={t('translation.batch.assignReviewer')}
                            value={batchReviewerId}
                            onChange={(event) => setBatchReviewerId(event.target.value)}
                            className="h-6 min-w-0 flex-1 rounded border border-slate-200 bg-white px-1 text-[10.5px] text-slate-700 focus-visible:border-blue-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
                          >
                            <option value="">{t('translation.queue.unassigned')}</option>
                            {(identity?.users ?? []).map((user) => (
                              <option key={user.id} value={user.id}>
                                {user.displayName}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            data-testid="translation-batch-assign-reviewer"
                            disabled={busy}
                            onClick={() => void assignSelectedReviewer(batchReviewerId || null)}
                            className={BATCH_BUTTON}
                          >
                            {t('translation.batch.assignReviewerApply')}
                          </button>
                        </div>
                      ) : null}
                      {trayRest.map((entry) => (
                        <div key={entry.id} className="flex items-center gap-1">
                          <button
                            type="button"
                            data-testid={entry.testid ?? undefined}
                            disabled={!canEdit || busy}
                            onClick={entry.onClick}
                            className={`${BATCH_BUTTON} flex-1 justify-start`}
                          >
                            {entry.label}
                          </button>
                        </div>
                      ))}
                      {!showRetranslateOnBar && batch.retranslatablePaths.length > 0 ? (
                        <button
                          type="button"
                          disabled={!canEdit || busy}
                          onClick={() => requestRetranslate(batch.retranslatablePaths)}
                          className={`${BATCH_BUTTON} justify-start`}
                        >
                          {t('translation.batch.translateFull', { count: batch.retranslatablePaths.length })}
                        </button>
                      ) : null}
                      {batch.applicablePaths.length > 0 ? (
                        <button
                          type="button"
                          disabled={!canEdit || busy}
                          data-testid="translation-batch-apply-and-checkin"
                          onClick={() => requestCheckin(batch.applicablePaths, 'apply')}
                          className={`${BATCH_BUTTON} justify-start`}
                        >
                          {t('translation.batch.applyAndCheckin', { count: batch.applicablePaths.length })}
                        </button>
                      ) : null}
                      {batch.syncableAssetPaths.length + batch.syncableDitavalPaths.length > 0 ? (
                        <button
                          type="button"
                          disabled={!canEdit || busy}
                          data-testid="translation-batch-sync-and-checkin"
                          onClick={() =>
                            requestCheckin(
                              [...batch.syncableAssetPaths, ...batch.syncableDitavalPaths],
                              'sync',
                            )
                          }
                          className={`${BATCH_BUTTON} justify-start`}
                        >
                          {t('translation.batch.syncAndCheckin', {
                            count: batch.syncableAssetPaths.length + batch.syncableDitavalPaths.length,
                          })}
                        </button>
                      ) : null}
                      {batch.migratableRenamedPaths.length > 0 ? (
                        <button
                          type="button"
                          disabled={!canEdit || busy}
                          data-testid="translation-batch-migrate-and-checkin"
                          onClick={() => requestCheckin(batch.migratableRenamedPaths, 'rename')}
                          className={`${BATCH_BUTTON} justify-start`}
                        >
                          <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {t('translation.batch.migrateAndCheckin', {
                            count: batch.migratableRenamedPaths.length,
                          })}
                        </button>
                      ) : null}
                      {batch.deletedPaths.length > 0 ? (
                        <button
                          type="button"
                          disabled={!canEdit || busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                t('translation.batch.deleteConfirm', {
                                  count: batch.deletedPaths.length,
                                }),
                              )
                            ) {
                              void runResolveDeleted(batch.deletedPaths, 'stage_delete');
                            }
                          }}
                          className={`${BATCH_DANGER} justify-start`}
                        >
                          <Trash2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {t('translation.batch.stageDelete', { count: batch.deletedPaths.length })}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="ml-auto px-1 text-[10.5px] font-medium text-slate-500 transition-colors hover:text-slate-800"
              >
                <X className="mr-0.5 inline h-3 w-3 align-[-2px]" aria-hidden="true" />
                {t('translation.files.clearSelection')}
              </button>
            </div>
          ) : null}
          {/* ------------------------------------------------------------- colophon */}
          <div
            data-testid="translation-colophon"
            className="flex min-h-8 shrink-0 flex-wrap items-center gap-1.5 border-t border-slate-200/80 bg-slate-50/60 px-3 py-1 text-[10.5px] text-slate-400"
          >
            <button
              type="button"
              data-testid="translation-files-scan"
              onClick={() => void runScan()}
              disabled={scanning || !canEdit}
              title={t('translation.scenario.scan')}
              className="inline-flex items-center gap-1 text-[10.5px] font-medium text-slate-500 transition-colors hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {scanning ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
              )}
              {scanning ? t('translation.scenario.scanBusy') : t('translation.scenario.scan')}
            </button>
            <span aria-hidden="true">·</span>
            {lastScan ? (
              <span data-testid="translation-colophon-lastscan">
                {t('translation.colophon.lastScan', {
                  created: lastScan.created,
                  updated: lastScan.updated,
                  removed: lastScan.removed,
                  renames: lastScan.renames,
                })}
              </span>
            ) : (
              <span>{t('translation.colophon.noScan')}</span>
            )}
            <span className="ml-auto hidden tabular-nums sm:inline">
              {t('translation.colophon.totals', {
                count: files.length,
                docs: scopeCounts.docs,
                assets: scopeCounts.assets,
                structure: scopeCounts.structure,
              })}
            </span>
          </div>
        </div>

        {inspectorOpen && inspectedFile ? (
          <TranslationFileInspectorDrawer
            file={inspectedFile}
            preview={filePreviewPath === inspectedFile.sourcePath ? filePreview : null}
            loading={filePreviewLoading}
            error={filePreviewPath === inspectedFile.sourcePath ? filePreviewError : null}
            onRetry={() => void store().loadFilePreview(link.id, inspectedFile.sourcePath)}
            onClose={() => applyInspectorOpen(false)}
            onPrev={() => moveInspector(-1)}
            onNext={() => moveInspector(1)}
            canPrev={inspectedIndex > 0}
            canNext={inspectedIndex >= 0 && inspectedIndex < visibleFiles.length - 1}
            identity={identity}
            canEdit={canEdit}
            busy={busy}
            variant={wide ? 'docked' : 'overlay'}
            onAssignReviewer={(path, reviewerId) =>
              void store().assignFileReviewer(link.id, [path], reviewerId)
            }
            onRowAction={runRowAction}
            onOpenFullReview={onOpenReview}
          />
        ) : null}
      </div>
    </section>
  );
}
