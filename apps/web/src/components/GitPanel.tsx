import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/index.js';
import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Lock,
  LockOpen,
  MoreHorizontal,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Undo2,
  UserRoundPlus,
  X,
} from 'lucide-react';
import { useGitStore } from '../store/git-store';
import { useEditorStore } from '../store/editor-store';
import { roleLabel } from '../services/identity-api';
import type { MessageKey } from '../i18n/messages/index.js';
import type { DraftView, FileLock } from '../services/git-api';

/** Low-frequency sections that live behind an accordion toggle. */
export type GitSectionId = 'branch' | 'history' | 'tags' | 'audit';

export interface GitPanelProps {
  activePath: string | null;
  onOpenDiff: (options: { path: string; from?: string; to?: string }) => void;
  onOpenCheckin: (paths: string[]) => void;
  /** Phase 13: opens the safe-merge dialog (branch selectors, preview, conflicts). */
  onOpenMerge?: () => void;
  /**
   * P0: the sidebar keeps every panel mounted (so tab switches keep their state). History,
   * tags and branches are only read when this panel is actually visible, not on boot.
   */
  active?: boolean;
  /**
   * Initial accordion state. Every low-frequency section is collapsed by default so the daily
   * job (my changes → diff → check in) owns the first screen; tests and deep links may open one.
   */
  initialOpen?: Partial<Record<GitSectionId, boolean>>;
}

function shortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Phase 13 draft op badge (`edit` / `create` / `delete` / `rename`). */
function draftOpKey(op: DraftView['op']): MessageKey {
  switch (op) {
    case 'create':
      return 'git.draftOp.create';
    case 'delete':
      return 'git.draftOp.delete';
    case 'rename':
      return 'git.draftOp.rename';
    default:
      return 'git.draftOp.edit';
  }
}

const draftOpTone: Record<DraftView['op'], string> = {
  edit: 'bg-sky-100 text-sky-700',
  create: 'bg-emerald-100 text-emerald-700',
  delete: 'bg-rose-100 text-rose-700',
  rename: 'bg-amber-100 text-amber-800',
};

/**
 * One row of the "my changes" list.
 *
 * The three sources (draft overlay, my check-out locks, unsaved map buffers) are merged by path
 * here: `/api/git/status` derives `dirtyFiles` from `userDrafts`, so rendering drafts *and*
 * working-tree changes used to print the same file up to three times in one panel.
 */
interface MyChangeRow {
  path: string;
  originalPath: string | null;
  /** `checkedout` = I hold the lock but there is no draft yet. */
  op: DraftView['op'] | 'checkedout';
  hasDraft: boolean;
  hasLock: boolean;
  /** Edited in memory only (a map buffer that is not on disk yet). */
  unsaved: boolean;
  updatedAt: string | null;
}

interface OtherLockGroup {
  userId: string;
  userName: string;
  userColor: string;
  locks: FileLock[];
}

interface SectionProps {
  title: string;
  open: boolean;
  onToggle: () => void;
  testId: string;
  right?: ReactNode;
  children: ReactNode;
}

/** Flat accordion section: a divider plus a title row, no card-in-card chrome. */
function AccordionSection({ title, open, onToggle, testId, right, children }: SectionProps) {
  const { t } = useI18n();
  return (
    <section className="border-t border-slate-100">
      <div className="flex items-center justify-between gap-1 px-2.5 py-1.5">
        <button
          type="button"
          data-testid={testId}
          aria-expanded={open}
          title={open ? t('git.sectionCollapse') : t('git.sectionExpand')}
          onClick={onToggle}
          className="flex min-w-0 items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900"
        >
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{title}</span>
        </button>
        {right}
      </div>
      {open ? <div className="px-2.5 pb-2">{children}</div> : null}
    </section>
  );
}

export function GitPanel({
  activePath,
  onOpenDiff,
  onOpenCheckin,
  onOpenMerge,
  active = true,
  initialOpen,
}: GitPanelProps) {
  const { t } = useI18n();
  const identity = useGitStore((state) => state.identity);
  const currentUser = useGitStore((state) => state.currentUser);
  const status = useGitStore((state) => state.status);
  const branches = useGitStore((state) => state.branches);
  const branch = useGitStore((state) => state.branch);
  const locks = useGitStore((state) => state.locks);
  const userDrafts = useGitStore((state) => state.userDrafts);
  const externalDirtyFiles = useGitStore((state) => state.externalDirtyFiles);
  const tags = useGitStore((state) => state.tags);
  const auditLogs = useGitStore((state) => state.auditLogs);
  const history = useGitStore((state) => state.history);
  const loading = useGitStore((state) => state.loading);
  const error = useGitStore((state) => state.error);
  const notice = useGitStore((state) => state.notice);
  const clearError = useGitStore((state) => state.clearError);
  const clearNotice = useGitStore((state) => state.clearNotice);
  const busyPath = useGitStore((state) => state.busyPath);
  const refreshAll = useGitStore((state) => state.refreshAll);
  const loadBranches = useGitStore((state) => state.loadBranches);
  const initGit = useGitStore((state) => state.initGit);
  const createBranch = useGitStore((state) => state.createBranch);
  const switchBranch = useGitStore((state) => state.switchBranch);
  const deleteBranch = useGitStore((state) => state.deleteBranch);
  const loadHistory = useGitStore((state) => state.loadHistory);
  const release = useGitStore((state) => state.release);
  const cancel = useGitStore((state) => state.cancel);
  const forceUnlock = useGitStore((state) => state.forceUnlock);
  const handoff = useGitStore((state) => state.handoff);
  const loadTags = useGitStore((state) => state.loadTags);
  const createTag = useGitStore((state) => state.createTag);
  const deleteTag = useGitStore((state) => state.deleteTag);
  const loadAudit = useGitStore((state) => state.loadAudit);
  const restoreFile = useGitStore((state) => state.restoreFile);
  const revertCommit = useGitStore((state) => state.revertCommit);
  const commitExternal = useGitStore((state) => state.commitExternal);
  const discardExternal = useGitStore((state) => state.discardExternal);

  const [newBranch, setNewBranch] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [creating, setCreating] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [tagMessage, setTagMessage] = useState('');
  const [branchManageOpen, setBranchManageOpen] = useState(initialOpen?.branch === true);
  const [historyOpen, setHistoryOpen] = useState(initialOpen?.history === true);
  const [tagsOpen, setTagsOpen] = useState(initialOpen?.tags === true);
  const [auditOpen, setAuditOpen] = useState(initialOpen?.audit === true);
  /** Explicit history scope — it used to be implied by whether a file tab was open. */
  const [historyScope, setHistoryScope] = useState<'file' | 'all'>('file');
  /** One row menu at a time; the hand-off target now belongs to the row it applies to. */
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [handoffUserId, setHandoffUserId] = useState('');
  const menuRef = useRef<HTMLDivElement | null>(null);

  const canWrite = currentUser?.role === 'admin' || currentUser?.role === 'writer';
  const isAdmin = currentUser?.role === 'admin';
  const initialized = Boolean(status?.initialized);
  const headHash = status?.lastCommit?.hash ?? null;
  /** `lastCommit.hash` and `history[].hash` are both full hashes; fall back to prefix matching. */
  const isHeadCommit = (hash: string): boolean => {
    if (!headHash) return false;
    if (hash === headHash) return true;
    const shorter = hash.length <= headHash.length ? hash : headHash;
    return shorter.length >= 7 && (hash.startsWith(headHash) || headHash.startsWith(hash));
  };
  /** Restore / revert must not fire twice for the same file while a request is in flight. */
  const versionActionsDisabled = loading || (Boolean(activePath) && busyPath === activePath);
  const dirtyFiles = status?.dirtyFiles ?? [];
  const dirtySet = useMemo(() => new Set(dirtyFiles.map((file) => file.path)), [dirtyFiles]);
  const myLocks = useMemo(
    () => locks.filter((lock) => lock.userId === currentUser?.id),
    [locks, currentUser?.id],
  );
  /** Members who may receive a check-out: writers and admins, never the caller or viewers. */
  const handoffCandidates = useMemo(
    () =>
      (identity?.users ?? []).filter(
        (user) => user.id !== currentUser?.id && user.role !== 'viewer',
      ),
    [identity?.users, currentUser?.id],
  );
  /** Map buffers edited in memory but not saved yet — they are check-in candidates too. */
  const memoryDirtyMaps = useEditorStore((state) =>
    Object.entries(state.mapBuffers)
      .filter(([, buffer]) => buffer.xml !== buffer.baselineXml)
      .map(([mapPath]) => mapPath)
      .join('|'),
  );
  /**
   * Phase 13: what a check-in can commit is exactly the caller's draft overlay. Deletes and
   * renames have a draft row but no check-out lock, so they must still reach the dialog.
   */
  const eligiblePaths = useMemo(() => {
    const unsaved = new Set(memoryDirtyMaps.split('|').filter(Boolean));
    const paths = new Set<string>();
    for (const draft of userDrafts) paths.add(draft.filePath);
    for (const lock of myLocks) {
      if (dirtySet.has(lock.filePath) || unsaved.has(lock.filePath)) paths.add(lock.filePath);
    }
    return Array.from(paths);
  }, [userDrafts, myLocks, dirtySet, memoryDirtyMaps]);

  /** My drafts ∪ my locks ∪ unsaved map buffers, de-duplicated by path. */
  const myRows = useMemo<MyChangeRow[]>(() => {
    const unsaved = new Set(memoryDirtyMaps.split('|').filter(Boolean));
    const draftByPath = new Map(userDrafts.map((draft) => [draft.filePath, draft]));
    const lockByPath = new Map(myLocks.map((lock) => [lock.filePath, lock]));
    const paths = new Set<string>([...draftByPath.keys(), ...lockByPath.keys(), ...unsaved]);
    const rows: MyChangeRow[] = [];
    for (const path of paths) {
      const draft = draftByPath.get(path) ?? null;
      const lock = lockByPath.get(path) ?? null;
      rows.push({
        path,
        originalPath: draft?.originalPath ?? null,
        op: draft ? draft.op : 'checkedout',
        hasDraft: draft !== null,
        hasLock: lock !== null,
        unsaved: unsaved.has(path),
        updatedAt: draft?.updatedAt ?? lock?.updatedAt ?? null,
      });
    }
    rows.sort((left, right) => left.path.localeCompare(right.path));
    return rows;
  }, [userDrafts, myLocks, memoryDirtyMaps]);

  const changedRows = useMemo(
    () => myRows.filter((row) => row.hasDraft || row.unsaved),
    [myRows],
  );
  const cleanLockRows = useMemo(
    () => myRows.filter((row) => !row.hasDraft && !row.unsaved),
    [myRows],
  );

  /** Check-outs held by other members, grouped by person. */
  const otherLockGroups = useMemo<OtherLockGroup[]>(() => {
    const groups = new Map<string, OtherLockGroup>();
    for (const lock of locks) {
      if (lock.userId === currentUser?.id) continue;
      const existing = groups.get(lock.userId);
      if (existing) {
        existing.locks.push(lock);
        continue;
      }
      groups.set(lock.userId, {
        userId: lock.userId,
        userName: lock.userName,
        userColor: lock.userColor,
        locks: [lock],
      });
    }
    const list = Array.from(groups.values());
    for (const group of list) {
      group.locks.sort((left, right) => left.filePath.localeCompare(right.filePath));
    }
    list.sort((left, right) => left.userName.localeCompare(right.userName));
    return list;
  }, [locks, currentUser?.id]);

  const otherLockCount = locks.length - myLocks.length;

  const currentBranchInfo = branches.find((item) => item.name === branch) ?? null;
  const canDeleteBranch = canWrite && Boolean(branch) && !currentBranchInfo?.primary;
  const canMerge = canWrite && branches.length > 1;

  /** Without an open file the "current file" scope has nothing to show. */
  const effectiveHistoryScope = activePath ? historyScope : 'all';

  useEffect(() => {
    if (!initialized || !active) return;
    void loadHistory(effectiveHistoryScope === 'file' ? activePath : null);
  }, [initialized, active, activePath, effectiveHistoryScope, branch, loadHistory]);

  useEffect(() => {
    if (!initialized || !active) return;
    void loadTags();
  }, [initialized, active, branch, loadTags]);

  // P0: `/api/git/branches` is no longer fetched on every status refresh; the panel is the
  // only surface that needs the list, so load it when the panel becomes visible.
  useEffect(() => {
    if (!initialized || !active) return;
    void loadBranches();
  }, [initialized, active, branch, loadBranches]);

  // Transient row menu: an outside pointer or Escape closes it, so it can never cover the list.
  useEffect(() => {
    if (!menuPath) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuPath(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuPath(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuPath]);

  const toggleAudit = useCallback(() => {
    setAuditOpen((open) => {
      if (!open) void loadAudit({ limit: 50 });
      return !open;
    });
  }, [loadAudit]);

  const handleCreateBranch = async () => {
    const name = newBranch.trim();
    if (!name) return;
    setCreating(true);
    const created = await createBranch(name, baseBranch || null);
    if (created) {
      setNewBranch('');
      setBaseBranch('');
      await switchBranch(name);
    }
    setCreating(false);
  };

  const handleDeleteBranch = async () => {
    if (!branch) return;
    if (!window.confirm(t('git.deleteBranchConfirm', { branch }))) return;
    const deleted = await deleteBranch(branch, false);
    if (!deleted && window.confirm(t('git.deleteBranchForceConfirm', { branch }))) {
      await deleteBranch(branch, true);
    }
  };

  const handleCreateTag = async () => {
    const name = newTag.trim();
    if (!name) return;
    const created = await createTag({
      name,
      ...(tagMessage.trim() ? { message: tagMessage.trim() } : {}),
    });
    if (created) {
      setNewTag('');
      setTagMessage('');
    }
  };

  /**
   * `cancel` deletes the draft and rolls the file back to `HEAD` — irreversible, so it always
   * asks first (the lock rows used to fire it on a single click).
   */
  const confirmDiscard = (row: MyChangeRow): boolean =>
    window.confirm(
      row.hasDraft
        ? t('git.discardDraftConfirm', { path: row.path })
        : t('git.cancelCheckoutConfirm', { path: row.path }),
    );

  const openRowMenu = (path: string) => {
    setHandoffUserId('');
    setMenuPath((current) => (current === path ? null : path));
  };

  const renderRowMenu = (row: MyChangeRow) => {
    const canHandoff = canWrite && row.hasLock && handoffCandidates.length > 0;
    const busy = busyPath === row.path;
    return (
      <div className="relative" ref={menuPath === row.path ? menuRef : undefined}>
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuPath === row.path}
          disabled={busy}
          onClick={() => openRowMenu(row.path)}
          className="rounded border border-slate-200 bg-white p-0.5 text-slate-500 hover:text-slate-800 disabled:opacity-50"
          title={t('git.moreActions', { path: row.path })}
          aria-label={t('git.moreActions', { path: row.path })}
        >
          <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {menuPath === row.path ? (
          <div
            role="menu"
            aria-label={t('git.moreActions', { path: row.path })}
            className="absolute right-0 top-full z-50 mt-1 w-56 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              disabled={busy}
              onClick={() => {
                setMenuPath(null);
                if (confirmDiscard(row)) void cancel(row.path);
              }}
              className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
            >
              <Undo2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              {row.hasDraft ? t('git.discardDraft') : t('lock.cancelCheckout')}
            </button>

            {canHandoff ? (
              <div className="mt-1 border-t border-slate-100 pt-1">
                <label
                  className="flex items-center gap-1 px-1 text-[10px] text-slate-500"
                  htmlFor={`git-handoff-${row.path}`}
                >
                  <UserRoundPlus className="h-3 w-3 shrink-0" aria-hidden="true" />
                  {t('git.handoffTo')}
                </label>
                <select
                  id={`git-handoff-${row.path}`}
                  value={handoffUserId}
                  onChange={(event) => setHandoffUserId(event.target.value)}
                  aria-label={t('git.handoffTargetAria')}
                  className="mt-0.5 w-full rounded border border-slate-200 bg-white px-1 py-0.5 text-[11px] text-slate-700 outline-none focus:border-blue-400"
                >
                  <option value="">{t('git.handoffTargetNone')}</option>
                  {handoffCandidates.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.displayName}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy || !handoffUserId}
                  onClick={() => {
                    setMenuPath(null);
                    void handoff(row.path, handoffUserId);
                  }}
                  className="mt-1 w-full rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                >
                  {t('git.handoffConfirm')}
                </button>
              </div>
            ) : (
              <p className="mt-1 border-t border-slate-100 px-1 pt-1 text-[10px] leading-snug text-slate-500">
                {t('git.handoffNoCandidates')}
              </p>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const renderMyRow = (row: MyChangeRow) => {
    const busy = busyPath === row.path;
    const isActive = activePath === row.path;
    const diffAvailable = row.hasDraft || !row.unsaved;
    const label = row.originalPath ? `${row.originalPath} → ${row.path}` : row.path;
    return (
      <li
        key={row.path}
        className={`flex items-center gap-1 rounded px-1.5 py-1 ${
          isActive ? 'bg-blue-50/70' : 'hover:bg-slate-50'
        }`}
      >
        <button
          type="button"
          disabled={!diffAvailable || busy}
          onClick={() => onOpenDiff({ path: row.path, from: 'HEAD' })}
          className="min-w-0 flex-1 text-left disabled:cursor-default"
          title={
            diffAvailable
              ? t('git.viewDiffTooltip', { path: row.path })
              : t('git.diffUnavailableUnsaved')
          }
        >
          <span className="flex min-w-0 items-center gap-1">
            {row.hasLock ? (
              <Lock className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
            ) : null}
            <span className="min-w-0 truncate text-[11px] text-slate-700">{label}</span>
          </span>
          {row.originalPath ? (
            <span className="block truncate text-[10px] text-slate-400">
              {t('git.draftRenamedFrom', { path: row.originalPath })}
            </span>
          ) : null}
        </button>

        <span className="flex shrink-0 items-center gap-1">
          {row.hasDraft ? (
            <span className={`rounded px-1 text-[10px] ${draftOpTone[row.op as DraftView['op']]}`}>
              {t(draftOpKey(row.op as DraftView['op']))}
            </span>
          ) : null}
          {row.unsaved ? (
            <span className="rounded bg-amber-100 px-1 text-[10px] text-amber-800">
              {t('git.unsavedBadge')}
            </span>
          ) : null}
          {/* Releasing is rejected with 409 while a draft exists, so only offer it on clean locks. */}
          {!row.hasDraft && row.hasLock ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void release(row.path)}
              className="rounded border border-slate-200 bg-white p-0.5 text-slate-500 hover:text-slate-800 disabled:opacity-50"
              title={t('git.releaseTooltip')}
              aria-label={t('git.releaseAria', { path: row.path })}
            >
              <LockOpen className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
          {renderRowMenu(row)}
        </span>
      </li>
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden text-[11px]">
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-slate-50 px-2.5 py-1.5">
        <span className="text-[11px] font-semibold text-slate-700">{t('git.panelTitle')}</span>
        <div className="flex items-center gap-1">
          {canMerge && onOpenMerge ? (
            <button
              type="button"
              disabled={loading}
              onClick={onOpenMerge}
              className="inline-flex items-center justify-center rounded border border-slate-200 bg-white p-1 text-slate-500 hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50"
              title={t('git.mergeOpenTooltip')}
              aria-label={t('git.mergeOpen')}
            >
              <GitMerge className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            disabled={loading}
            onClick={() => void refreshAll()}
            className="inline-flex items-center justify-center rounded border border-slate-200 bg-white p-1 text-slate-500 hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50"
            title={t('git.refresh')}
            aria-label={t('git.refresh')}
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Phase 13: feedback is pinned outside the scrolling body. The Commit History section
          lives at the very bottom, so an error rendered inside the scroll area (or an
          `sr-only` success announcement) is invisible right when the user clicks. */}
      {error || notice ? (
        <div
          className="shrink-0 space-y-1 border-b border-slate-200 bg-white px-2 py-1.5"
          data-testid="git-panel-feedback"
        >
          {error ? (
            <div
              role="alert"
              className="flex items-start justify-between gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-[10px] leading-relaxed text-rose-700"
            >
              <span className="min-w-0 break-words">{error}</span>
              <button
                type="button"
                onClick={clearError}
                className="shrink-0 rounded p-0.5 text-rose-500 hover:bg-rose-100 hover:text-rose-800"
                title={t('git.dismissNotice')}
                aria-label={t('git.dismissNotice')}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {notice ? (
            <div
              role="status"
              className={`flex items-start justify-between gap-1 rounded-md border px-2 py-1.5 text-[10px] leading-relaxed ${
                notice.tone === 'info'
                  ? 'border-sky-200 bg-sky-50 text-sky-800'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800'
              }`}
            >
              <span className="min-w-0 break-words">{notice.message}</span>
              <button
                type="button"
                onClick={clearNotice}
                className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-white hover:text-slate-800"
                title={t('git.dismissNotice')}
                aria-label={t('git.dismissNotice')}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Branch context stays pinned: which baseline the whole panel describes is the one thing
          a reader must never have to scroll for. Switching reads only, so viewers keep it too. */}
      {initialized ? (
        <div className="shrink-0 border-b border-slate-200 px-2.5 py-1.5">
          <div className="flex items-center gap-1.5">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            <select
              value={branch ?? ''}
              disabled={loading || branches.length <= 1}
              onChange={(event) => void switchBranch(event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-400 disabled:bg-slate-50 disabled:text-slate-500"
              aria-label={t('git.switchBranchAria')}
            >
              {branches.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                  {item.primary ? t('git.primaryWorktree') : item.worktreePath ? ' · worktree' : ''}
                </option>
              ))}
            </select>
            {canWrite ? (
              <button
                type="button"
                data-testid="git-branch-toggle"
                aria-expanded={branchManageOpen}
                title={branchManageOpen ? t('git.sectionCollapse') : t('git.sectionExpand')}
                onClick={() => setBranchManageOpen((open) => !open)}
                className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-200 bg-white px-1 py-1 text-[10px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
              >
                {branchManageOpen ? (
                  <ChevronDown className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3 w-3" aria-hidden="true" />
                )}
                {t('git.branchManage')}
              </button>
            ) : null}
          </div>
          {status?.lastCommit ? (
            <p
              className="mt-1 truncate text-[10px] text-slate-500"
              title={status.lastCommit.message}
            >
              HEAD {status.lastCommit.shortHash} · {status.lastCommit.message}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto" data-testid="git-panel-scroll">
        {/* Phase 13: on-disk edits made outside the app would otherwise be invisible until a
            check-in stumbled over them. */}
        {initialized && canWrite && externalDirtyFiles.length > 0 ? (
          <div className="m-2 rounded-lg border border-amber-300 bg-amber-50 p-2">
            <p className="flex items-center gap-1 text-[11px] font-semibold text-amber-900">
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              {t('git.externalDirty', { count: externalDirtyFiles.length })}
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-amber-800">
              {t('git.externalDirtyHint')}
            </p>
            <ul className="mt-1 space-y-0.5">
              {externalDirtyFiles.slice(0, 20).map((file) => (
                <li key={file.path} className="truncate text-[10px] text-amber-900" title={file.path}>
                  {file.path}
                </li>
              ))}
            </ul>
            <div className="mt-1.5 flex items-center gap-1">
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  const message = window.prompt(
                    t('git.externalCommitPrompt', { count: externalDirtyFiles.length }),
                    t('git.externalCommit'),
                  );
                  if (message && message.trim()) void commitExternal(message.trim());
                }}
                className="rounded bg-amber-700 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-amber-800 disabled:opacity-50"
              >
                {t('git.externalCommit')}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  if (window.confirm(t('git.externalDiscardConfirm', { count: externalDirtyFiles.length }))) {
                    void discardExternal();
                  }
                }}
                className="rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
              >
                {t('git.externalDiscard')}
              </button>
            </div>
          </div>
        ) : null}

        {!initialized ? (
          <div className="m-2 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
            <p className="text-[11px] font-semibold text-amber-900">{t('git.notInitialized')}</p>
            <p className="mt-1 text-[10px] leading-relaxed text-amber-800">
              {t('git.initHint')}
            </p>
            {canWrite ? (
              <button
                type="button"
                disabled={loading}
                onClick={() => void initGit()}
                className="mt-2 inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-1 text-[10px] font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <GitBranch className="h-3 w-3" aria-hidden="true" />
                {t('git.init')}
              </button>
            ) : (
              <p className="mt-2 text-[10px] font-medium text-amber-800">{t('git.readonlyInit')}</p>
            )}
          </div>
        ) : (
          <>
            {canWrite && branchManageOpen ? (
              <section className="border-b border-slate-100 px-2.5 py-2" data-testid="git-branch-manage">
                <div className="space-y-1">
                  <input
                    value={newBranch}
                    onChange={(event) => setNewBranch(event.target.value)}
                    placeholder={t('git.newBranchPlaceholder')}
                    className="w-full rounded border border-slate-300 px-1.5 py-1 text-[11px] outline-none focus:border-blue-400"
                    aria-label={t('git.newBranchAria')}
                  />
                  <div className="flex items-center gap-1">
                    <select
                      value={baseBranch}
                      onChange={(event) => setBaseBranch(event.target.value)}
                      className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-1 py-1 text-[11px] text-slate-700 outline-none focus:border-blue-400"
                      aria-label={t('git.baseBranchAria')}
                    >
                      <option value="">{t('git.baseBranch')} · {branch ?? ''}</option>
                      {branches
                        .filter((item) => item.name !== branch)
                        .map((item) => (
                          <option key={item.name} value={item.name}>
                            {item.name}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={creating || !newBranch.trim()}
                      onClick={() => void handleCreateBranch()}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                      title={t('git.createBranchTooltip')}
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      {t('common.create')}
                    </button>
                  </div>
                  {canDeleteBranch ? (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void handleDeleteBranch()}
                      className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-1.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      title={t('git.deleteBranchTooltip')}
                      aria-label={t('git.deleteBranchAria', { branch: branch ?? '' })}
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      {t('git.deleteBranchAria', { branch: branch ?? '' })}
                    </button>
                  ) : null}
                </div>
              </section>
            ) : null}

            {/* ① My changes — the daily job: what did I change, show me the diff, check it in. */}
            <section className="px-2.5 py-2" data-testid="git-my-changes">
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-[11px] font-semibold text-slate-600">
                  {t('git.myChanges', { count: myRows.length })}
                </span>
                {eligiblePaths.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => onOpenCheckin(eligiblePaths)}
                    className="shrink-0 rounded bg-emerald-600 px-1.5 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-700"
                  >
                    {t('git.checkin', { count: eligiblePaths.length })}
                  </button>
                ) : null}
              </div>

              {myRows.length === 0 ? (
                <p className="mt-1 text-[10px] text-slate-500">{t('git.myChangesEmpty')}</p>
              ) : (
                <div className="mt-1 space-y-1.5">
                  {changedRows.length > 0 ? (
                    <div>
                      <p className="px-1 text-[10px] font-medium text-slate-500">
                        {t('git.changedGroup', { count: changedRows.length })}
                      </p>
                      <ul className="mt-0.5 space-y-0.5">
                        {changedRows.map((row) => renderMyRow(row))}
                      </ul>
                    </div>
                  ) : null}
                  {cleanLockRows.length > 0 ? (
                    <div>
                      <p className="px-1 text-[10px] font-medium text-slate-500">
                        {t('git.checkedOutCleanGroup', { count: cleanLockRows.length })}
                      </p>
                      <ul className="mt-0.5 space-y-0.5">
                        {cleanLockRows.map((row) => renderMyRow(row))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              )}
            </section>

            {/* ② Held by others — coordination only; my own locks already live in ①. */}
            <section className="border-t border-slate-100 px-2.5 py-2" data-testid="git-others-locks">
              <span className="block truncate text-[11px] font-semibold text-slate-600">
                {t('git.othersLocks', { count: otherLockCount })}
              </span>
              {otherLockGroups.length === 0 ? (
                <p className="mt-1 text-[10px] text-slate-500">{t('git.othersLocksEmpty')}</p>
              ) : (
                <div className="mt-1 space-y-1.5">
                  {otherLockGroups.map((group) => (
                    <div key={group.userId}>
                      <p className="flex items-center gap-1 px-1 text-[10px] font-medium text-slate-500">
                        <span
                          className="inline-block h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: group.userColor }}
                          aria-hidden="true"
                        />
                        {group.userName} · {group.locks.length}
                      </p>
                      <ul className="mt-0.5 space-y-0.5">
                        {group.locks.map((lock) => (
                          <li
                            key={lock.id}
                            className="flex items-center justify-between gap-1 rounded px-1.5 py-1 hover:bg-slate-50"
                          >
                            <span className="min-w-0">
                              <span
                                className="block truncate text-[11px] text-slate-700"
                                title={lock.filePath}
                              >
                                {lock.filePath}
                              </span>
                              <span className="flex items-center gap-1 text-[10px] text-slate-500">
                                {shortDate(lock.updatedAt)}
                                {lock.expired ? (
                                  <span className="rounded bg-amber-100 px-1 text-[10px] text-amber-800">
                                    {t('git.lockExpired')}
                                  </span>
                                ) : null}
                              </span>
                            </span>
                            {isAdmin ? (
                              <button
                                type="button"
                                disabled={busyPath === lock.filePath}
                                onClick={() => {
                                  const reason = window.prompt(
                                    t('git.forceUnlockPrompt', {
                                      path: lock.filePath,
                                      user: lock.userName,
                                    }),
                                    t('git.forceUnlockPromptTitle'),
                                  );
                                  if (reason !== null) void forceUnlock(lock.filePath, reason);
                                }}
                                className="shrink-0 rounded border border-rose-200 bg-white p-0.5 text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                title={t('git.forceUnlockTooltip')}
                                aria-label={t('git.forceUnlockAria', { path: lock.filePath })}
                              >
                                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* ③ History & recovery — collapsed: it is scoped to the open file and rarely needed. */}
            <AccordionSection
              title={t('git.historySection', { count: history.length })}
              open={historyOpen}
              onToggle={() => setHistoryOpen((open) => !open)}
              testId="git-history-toggle"
            >
              {activePath ? (
                <div className="mb-1.5 flex gap-1">
                  {(['file', 'all'] as const).map((scope) => (
                    <button
                      key={scope}
                      type="button"
                      aria-pressed={effectiveHistoryScope === scope}
                      onClick={() => setHistoryScope(scope)}
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                        effectiveHistoryScope === scope
                          ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      {t(scope === 'file' ? 'git.historyScopeFile' : 'git.historyScopeAll')}
                    </button>
                  ))}
                </div>
              ) : null}
              {history.length === 0 ? (
                <p className="text-[10px] text-slate-500">{t('git.noCommits')}</p>
              ) : (
                <ul className="space-y-1" data-testid="git-history-list">
                  {history.slice(0, 30).map((commit) => (
                    <li key={commit.hash} className="rounded border border-slate-100 p-1.5">
                      <p className="truncate text-[11px] font-medium text-slate-800" title={commit.message}>
                        {commit.message}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-500">
                        <GitCommitHorizontal className="h-3 w-3 shrink-0" aria-hidden="true" />
                        {commit.shortHash} · {commit.authorName} · {shortDate(commit.date)}
                        {isHeadCommit(commit.hash) ? (
                          <span className="rounded bg-emerald-100 px-1 py-0.5 text-[10px] font-semibold text-emerald-700">
                            {t('git.headBadge')}
                          </span>
                        ) : null}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {activePath ? (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenDiff({
                                path: activePath,
                                from: `${commit.hash}~1`,
                                to: commit.hash,
                              })
                            }
                            className="rounded border border-slate-200 px-1 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50"
                            title={t('git.compareCommitTooltip')}
                          >
                            {t('git.diff')}
                          </button>
                        ) : null}
                        {canWrite && activePath ? (
                          <button
                            type="button"
                            disabled={versionActionsDisabled}
                            onClick={() => {
                              if (
                                window.confirm(
                                  t('git.restoreConfirm', {
                                    path: activePath,
                                    revision: commit.shortHash,
                                  }),
                                )
                              ) {
                                void restoreFile({ path: activePath, revision: commit.hash });
                              }
                            }}
                            className="rounded border border-slate-200 px-1 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                            title={t('git.restoreFileTooltip')}
                          >
                            {t('git.restoreFile')}
                          </button>
                        ) : null}
                        {canWrite ? (
                          <button
                            type="button"
                            disabled={versionActionsDisabled}
                            onClick={() => {
                              if (window.confirm(t('git.revertConfirm', { hash: commit.shortHash }))) {
                                void revertCommit(commit.hash);
                              }
                            }}
                            className="rounded border border-slate-200 px-1 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                            title={t('git.revertCommitTooltip')}
                          >
                            {t('git.revertCommit')}
                          </button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </AccordionSection>

            {/* ④ Release tags — a publish-time action, so the form no longer sits on screen. */}
            <AccordionSection
              title={t('git.tagsSection', { count: tags.length })}
              open={tagsOpen}
              onToggle={() => setTagsOpen((open) => !open)}
              testId="git-tags-toggle"
            >
              {tags.length === 0 ? (
                <p className="text-[10px] text-slate-500">{t('git.noTags')}</p>
              ) : (
                <ul className="space-y-0.5" data-testid="git-tags-list">
                  {tags.slice(0, 40).map((tag) => (
                    <li
                      key={tag.name}
                      className="flex items-center justify-between gap-1 rounded px-1.5 py-1 hover:bg-slate-50"
                    >
                      <span className="min-w-0">
                        <span
                          className="block truncate text-[11px] font-medium text-slate-700"
                          title={tag.message || tag.name}
                        >
                          {tag.name}
                        </span>
                        <span className="block truncate text-[10px] text-slate-500">
                          {tag.shortHash} · {shortDate(tag.date)}
                        </span>
                      </span>
                      {canWrite ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm(t('git.tagDeleteConfirm', { tag: tag.name }))) {
                              void deleteTag(tag.name);
                            }
                          }}
                          className="shrink-0 rounded border border-slate-200 bg-white p-0.5 text-slate-500 hover:border-rose-200 hover:text-rose-600"
                          title={t('git.tagDeleteTooltip')}
                          aria-label={t('git.tagDeleteAria', { tag: tag.name })}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {canWrite ? (
                <div className="mt-1.5 space-y-1">
                  <input
                    value={newTag}
                    onChange={(event) => setNewTag(event.target.value)}
                    placeholder={t('git.tagPlaceholder')}
                    aria-label={t('git.tagPlaceholder')}
                    className="w-full rounded border border-slate-300 px-1.5 py-1 text-[11px] outline-none focus:border-blue-400"
                  />
                  <div className="flex items-center gap-1">
                    <input
                      value={tagMessage}
                      onChange={(event) => setTagMessage(event.target.value)}
                      placeholder={t('git.tagMessagePlaceholder')}
                      aria-label={t('git.tagMessagePlaceholder')}
                      className="min-w-0 flex-1 rounded border border-slate-300 px-1.5 py-1 text-[11px] outline-none focus:border-blue-400"
                    />
                    <button
                      type="button"
                      disabled={!newTag.trim()}
                      onClick={() => void handleCreateTag()}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-white disabled:opacity-40"
                      title={t('git.createTagTooltip')}
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      {t('common.create')}
                    </button>
                  </div>
                </div>
              ) : null}
            </AccordionSection>

            {/* ⑤ Version audit — compliance, not authoring. */}
            <AccordionSection
              title={t('git.audit')}
              open={auditOpen}
              onToggle={toggleAudit}
              testId="git-audit-toggle"
              right={
                auditOpen ? (
                  <button
                    type="button"
                    onClick={() => void loadAudit({ limit: 50 })}
                    className="shrink-0 rounded border border-slate-200 bg-white p-0.5 text-slate-500 hover:text-slate-800"
                    title={t('git.auditRefresh')}
                    aria-label={t('git.auditRefresh')}
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : null
              }
            >
              {auditLogs.length === 0 ? (
                <p className="text-[10px] text-slate-500">{t('git.auditEmpty')}</p>
              ) : (
                <ul className="space-y-0.5">
                  {auditLogs.slice(0, 60).map((log) => (
                    <li
                      key={log.id}
                      className="rounded border border-slate-100 px-1.5 py-1 text-[10px] text-slate-600"
                    >
                      <p className="flex items-center justify-between gap-1">
                        <span className="font-medium text-slate-700">{log.action}</span>
                        <span className="shrink-0 text-slate-400">{shortDate(log.createdAt)}</span>
                      </p>
                      <p className="truncate text-[10px] text-slate-500" title={log.targetPath ?? ''}>
                        {log.actorName}
                        {log.targetPath ? ` · ${log.targetPath}` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </AccordionSection>
          </>
        )}
      </div>

      <div className="shrink-0 truncate border-t border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] text-slate-500">
        {currentUser
          ? `${currentUser.displayName} · ${roleLabel(currentUser.role)}`
          : t('git.identityLoading')}
        {' · '}
        {t('git.localOnly')}
      </div>
    </div>
  );
}
