import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus2,
  FileText,
  FileUp,
  Filter,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Link2,
  Lock,
  MessageSquareText,
  Network,
  Pencil,
  Search,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import type { WorkspaceFileNode, WorkspaceMapSummary } from '../services/workspace-api';
import type { FileLock } from '../services/git-api';
import { describeLock } from '../services/lock-helpers';
import { useI18n } from '../i18n/index.js';

export interface FileExplorerPanelProps {
  files: WorkspaceFileNode[];
  activeTabPath: string | null;
  activeRootMapPath: string | null;
  /** Manual / workspace name shown next to the panel title so the session stays identifiable. */
  projectName?: string | null;
  maps: WorkspaceMapSummary[];
  topicTitles: Record<string, string>;
  onOpenFile: (path: string) => void;
  onActivateMap: (path: string) => void;
  onSelectRootMap: (mapPath: string) => void;
  onNewTopic: () => void;
  onNewMap: () => void;
  /** Phase 25 Stage 4 — create a `.ditaval` profiling filter (omitted in read-only embeds). */
  onNewDitaval?: () => void;
  /** Phase 14 — import a document and materialize DITA topics (hidden for viewers / offline). */
  onImportFromDocument?: () => void;
  onCreateFolder: (dirPath: string) => void;
  onRenameFile: (fromPath: string, toPath: string) => void;
  onDeleteFile: (path: string) => void;
  /** Phase 10: topic path → assignment badge (assignee initials + status). */
  assignmentBadges?: Record<string, AssignmentBadge>;
  /**
   * Phase 24: open SME review threads per file. A subtle count keeps review work discoverable
   * without turning the file tree into another dashboard.
   */
  reviewBadges?: Record<string, { open: number; mentionedMe: number }>;
  /** Phase 10: opens the delegate dialog for this topic (admin/writer, api mode only). */
  onDelegateTopic?: (path: string) => void;
  /** Phase 23: Where-Used drawer for this file (omitted in read-only embeds). */
  onShowWhereUsed?: (path: string) => void;
  /** Phase 23: safe file rename with preview + reference updates (admin/writer only). */
  onSafeRenameFile?: (path: string) => void;
  /**
   * Phase 17 — who holds a check-out, so the Files tab can flag `.ditamap` / `.dita` entries that
   * are held by somebody else before the author clicks them. Omitted in the offline demo.
   */
  locks?: readonly FileLock[];
  currentUserId?: string | null;
}

export interface AssignmentBadge {
  initials: string;
  displayName: string;
  status: 'pending' | 'in_progress' | 'done' | 'cancelled';
  overdue: boolean;
  mine: boolean;
}

const BADGE_TONE: Record<AssignmentBadge['status'], string> = {
  pending: 'bg-amber-100 text-amber-700 ring-amber-200',
  in_progress: 'bg-blue-100 text-blue-700 ring-blue-200',
  done: 'bg-emerald-100 text-emerald-700 ring-emerald-200',
  cancelled: 'bg-slate-100 text-slate-500 ring-slate-200',
};

function filterTreeNodes(nodes: WorkspaceFileNode[], query: string): WorkspaceFileNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;

  const out: WorkspaceFileNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'directory') {
      const filteredChildren = node.children ? filterTreeNodes(node.children, q) : [];
      if (filteredChildren.length > 0 || node.name.toLowerCase().includes(q)) {
        out.push({ ...node, children: filteredChildren });
      }
    } else if (
      node.name.toLowerCase().includes(q) ||
      node.path.toLowerCase().includes(q)
    ) {
      out.push(node);
    }
  }
  return out;
}

function FileIcon({ kind }: { kind: WorkspaceFileNode['kind'] }) {
  switch (kind) {
    case 'ditamap':
      return <Network className="h-3.5 w-3.5 shrink-0 text-sky-600" aria-hidden="true" />;
    case 'topic':
      return <FileText className="h-3.5 w-3.5 shrink-0 text-blue-600" aria-hidden="true" />;
    case 'ditaval':
      return <Filter className="h-3.5 w-3.5 shrink-0 text-teal-600" aria-hidden="true" />;
    case 'image':
      return <ImageIcon className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />;
    default:
      return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />;
  }
}

export function FileExplorerPanel({
  files,
  activeTabPath,
  activeRootMapPath,
  projectName = null,
  maps,
  topicTitles,
  onOpenFile,
  onActivateMap,
  onSelectRootMap,
  onNewTopic,
  onNewMap,
  onNewDitaval,
  onImportFromDocument,
  onCreateFolder,
  onRenameFile,
  onDeleteFile,
  assignmentBadges,
  reviewBadges,
  onDelegateTopic,
  onShowWhereUsed,
  onSafeRenameFile,
  locks,
  currentUserId = null,
}: FileExplorerPanelProps) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const visibleNodes = useMemo(() => filterTreeNodes(files, search), [files, search]);

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => ({ ...prev, [dirPath]: !prev[dirPath] }));
  };

  const handleCreateFolderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    onCreateFolder(newFolderName.trim());
    setNewFolderName('');
    setNewFolderOpen(false);
  };

  const commitRename = (fromPath: string) => {
    const trimmed = renameValue.trim();
    setRenamingPath(null);
    if (!trimmed || trimmed === fromPath) return;
    onRenameFile(fromPath, trimmed);
  };

  const renderNode = (node: WorkspaceFileNode, depth: number) => {
    const padLeft = 8 + depth * 14;

    if (node.kind === 'directory') {
      const isExpanded = search.trim() ? true : !collapsedDirs[node.path];
      return (
        <div key={node.path}>
          <button
            type="button"
            onClick={() => toggleDir(node.path)}
            data-testid="file-dir"
            data-dir-path={node.path}
            style={{ paddingLeft: `${padLeft}px` }}
            className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {isExpanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            )}
            {isExpanded ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
            )}
            <span className="truncate">{node.name}</span>
          </button>
          {isExpanded && node.children ? (
            <div>{node.children.map((child) => renderNode(child, depth + 1))}</div>
          ) : null}
        </div>
      );
    }

    const isActive = activeTabPath === node.path;
    const isRootMap = activeRootMapPath === node.path;
    const isMap = node.kind === 'ditamap';
    const titleHint = topicTitles[node.path];
    // Only lockable documents get a badge: folders and images are never checked out. A `.ditaval`
    // is an authored document, so it takes part in the Phase 13 check-out / draft overlay exactly
    // like a topic (Phase 25 Stage 4).
    const lockable = isMap || node.kind === 'topic' || node.kind === 'ditaval';
    const lock = lockable ? (locks?.find((item) => item.filePath === node.path) ?? null) : null;
    const lockOwnedByMe = lock !== null && lock.userId === currentUserId;

    if (renamingPath === node.path) {
      return (
        <form
          key={node.path}
          onSubmit={(e) => {
            e.preventDefault();
            commitRename(node.path);
          }}
          style={{ paddingLeft: `${padLeft + 14}px` }}
          className="px-2 py-1"
        >
          <input
            type="text"
            autoFocus
            data-testid="file-rename-input"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={() => commitRename(node.path)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setRenamingPath(null);
            }}
            className="w-full rounded border border-blue-400 bg-white px-1.5 py-0.5 font-mono text-[11px] focus:outline-none"
          />
        </form>
      );
    }

    return (
      <div
        key={node.path}
        data-testid="file-row"
        data-file-path={node.path}
        data-file-kind={node.kind}
        style={{ paddingLeft: `${padLeft + 14}px` }}
        // Phase 25 Stage 4 — a file row can be dropped into a `<reltable>` cell.
        draggable={node.kind !== 'image'}
        onDragStart={(ev) => {
          ev.dataTransfer.setData('application/x-dita-file-path', node.path);
          ev.dataTransfer.setData('text/plain', node.path);
          ev.dataTransfer.effectAllowed = 'copy';
        }}
        className={`group flex items-center gap-1.5 rounded px-2 py-1 text-xs ${
          isActive
            ? 'bg-blue-50 text-blue-800 font-medium'
            : 'text-slate-700 hover:bg-slate-100'
        }`}
      >
        <button
          type="button"
          onClick={() => onOpenFile(node.path)}
          title={titleHint ? `${node.path} — ${titleHint}` : node.path}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <FileIcon kind={node.kind} />
          <span className="truncate">{node.name}</span>
        </button>

        {isRootMap ? (
          <span className="shrink-0 rounded bg-sky-100 px-1 py-0.5 font-mono text-[9px] font-semibold text-sky-700">
            ROOT
          </span>
        ) : isMap ? (
          <button
            type="button"
            onClick={() => onActivateMap(node.path)}
            title={t('files.setRootTooltip')}
            className="hidden shrink-0 rounded border border-sky-200 bg-sky-50 px-1 py-0.5 text-[9px] font-medium text-sky-700 hover:bg-sky-100 group-hover:inline-block"
          >
            {t('files.setRoot')}
          </button>
        ) : null}

        {lock ? (
          <span
            data-testid="file-lock-badge"
            data-lock-owner={lockOwnedByMe ? 'me' : 'other'}
            title={describeLock(lock, currentUserId)}
            aria-label={describeLock(lock, currentUserId)}
            className={`inline-flex shrink-0 items-center rounded px-0.5 ${
              lockOwnedByMe ? 'text-emerald-600' : 'text-rose-500'
            }`}
          >
            <Lock className="h-3 w-3" aria-hidden="true" />
          </span>
        ) : null}

        {reviewBadges?.[node.path] ? (
          <span
            data-testid="file-review-badge"
            data-review-mentioned-me={reviewBadges[node.path]?.mentionedMe ? 'true' : 'false'}
            title={`${t('review.tree.openComments', {
              count: reviewBadges[node.path]?.open ?? 0,
            })}${
              (reviewBadges[node.path]?.mentionedMe ?? 0) > 0 ? ` · ${t('review.tree.mentionsMe')}` : ''
            }`}
            className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-[9px] font-semibold ring-1 ${
              (reviewBadges[node.path]?.mentionedMe ?? 0) > 0
                ? 'bg-amber-50 text-amber-700 ring-amber-200'
                : 'bg-slate-100 text-slate-600 ring-slate-200'
            }`}
          >
            <MessageSquareText className="h-2.5 w-2.5" aria-hidden="true" />
            {reviewBadges[node.path]?.open ?? 0}
          </span>
        ) : null}

        {assignmentBadges?.[node.path] ? (
          <span
            title={t('assignments.badgeTooltip', {
              name: assignmentBadges[node.path]?.displayName ?? '',
              status: t(`assignments.status.${assignmentBadges[node.path]?.status ?? 'pending'}`),
            })}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1 py-px text-[9px] font-semibold ring-1 ${
              BADGE_TONE[assignmentBadges[node.path]?.status ?? 'pending']
            }`}
          >
            {assignmentBadges[node.path]?.initials}
            {assignmentBadges[node.path]?.overdue ? (
              <span className="h-1.5 w-1.5 rounded-full bg-rose-500" aria-hidden="true" />
            ) : null}
          </span>
        ) : null}

        <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
          {onDelegateTopic && node.name.endsWith('.dita') ? (
            <button
              type="button"
              onClick={() => onDelegateTopic(node.path)}
              aria-label={t('assignments.menuDelegate')}
              title={t('assignments.badgeDelegateHint')}
              className="rounded p-0.5 text-slate-400 hover:bg-blue-100 hover:text-blue-700"
            >
              <Users className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
          {onShowWhereUsed ? (
            <button
              type="button"
              onClick={() => onShowWhereUsed(node.path)}
              aria-label={t('sr.entry.whereUsedAria', { name: node.name })}
              title={t('sr.entry.whereUsed')}
              data-testid="file-row-where-used"
              className="rounded p-0.5 text-slate-400 hover:bg-blue-100 hover:text-blue-700"
            >
              <Link2 className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
          {onSafeRenameFile ? (
            <button
              type="button"
              onClick={() => onSafeRenameFile(node.path)}
              aria-label={t('sr.entry.safeRenameFile')}
              title={t('sr.entry.safeRenameFile')}
              data-testid="file-row-safe-rename"
              className="rounded p-0.5 text-slate-400 hover:bg-emerald-100 hover:text-emerald-700"
            >
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setRenamingPath(node.path);
              setRenameValue(node.path);
            }}
            aria-label={t('files.renameAria', { name: node.name })}
            title={t('files.renameTooltip')}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
          >
            <Pencil className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onDeleteFile(node.path)}
            aria-label={t('files.deleteAria', { name: node.name })}
            title={t('files.deleteTooltip')}
            className="rounded p-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-600"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col bg-white">
      {/* Workspace & Root Map Toolbar */}
      <div className="border-b border-slate-100 px-2.5 py-2">
        <div className="flex min-w-0 items-center justify-between gap-1">
          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            {t('files.title')}
          </span>
          {projectName ? (
            <span
              className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-slate-500"
              title={projectName}
            >
              {projectName}
            </span>
          ) : (
            <span className="min-w-0 flex-1" />
          )}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={onNewTopic}
              title={t('files.newTopicTooltip')}
              aria-label={t('files.newTopicAria')}
              className="dita-mini-btn shrink-0 p-1"
            >
              <FilePlus2 className="h-3 w-3 text-blue-600" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onNewMap}
              title={t('files.newMapTooltip')}
              aria-label={t('files.newMapAria')}
              className="dita-mini-btn shrink-0 p-1"
            >
              <Network className="h-3 w-3 text-sky-600" aria-hidden="true" />
            </button>
            {onNewDitaval ? (
              <button
                type="button"
                onClick={onNewDitaval}
                title={t('files.newDitavalTooltip')}
                aria-label={t('files.newDitavalAria')}
                data-testid="files-new-ditaval"
                className="dita-mini-btn shrink-0 p-1"
              >
                <Filter className="h-3 w-3 text-teal-600" aria-hidden="true" />
              </button>
            ) : null}
            {onImportFromDocument ? (
              <button
                type="button"
                onClick={onImportFromDocument}
                title={`${t('ingest.entry.filesTooltip')} · ${t('ingest.entry.shortcutHint')}`}
                aria-label={t('ingest.entry.filesAria')}
                className="dita-mini-btn shrink-0 p-1"
              >
                <FileUp className="h-3 w-3 text-violet-600" aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setNewFolderOpen((v) => !v)}
              title={t('files.newFolderTooltip')}
              aria-label={t('files.newFolderAria')}
              className="dita-mini-btn shrink-0 p-1"
            >
              <FolderPlus className="h-3 w-3 text-amber-600" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Active Root Map Selector */}
        <div className="mt-1 flex min-w-0 items-center gap-1">
          <Network className="h-3 w-3 shrink-0 text-sky-600" aria-hidden="true" />
          <label htmlFor="file-root-map-select" className="sr-only">
            {t('files.switchRoot')}
          </label>
          <select
            id="file-root-map-select"
            value={activeRootMapPath ?? ''}
            onChange={(e) => {
              if (e.target.value) onSelectRootMap(e.target.value);
            }}
            disabled={maps.length === 0}
            className="min-w-0 flex-1 truncate rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 focus:border-blue-500 focus:outline-none disabled:opacity-50"
            title={t('files.selectRootTooltip')}
          >
            {maps.length === 0 ? (
              <option value="">{t('files.noMaps')}</option>
            ) : (
              maps.map((m) => (
                <option key={m.path} value={m.path}>
                  [Map] {m.path} — {m.title}
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {/* Inline mkdir input */}
      {newFolderOpen ? (
        <form
          onSubmit={handleCreateFolderSubmit}
          className="flex items-center gap-1 border-b border-slate-100 bg-slate-50 px-2.5 py-1.5"
        >
          <input
            type="text"
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder={t('files.folderPlaceholder')}
            className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] focus:border-blue-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded bg-blue-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-blue-700"
          >
            {t('common.create')}
          </button>
        </form>
      ) : null}

      {/* Search */}
      <div className="border-b border-slate-100 px-2.5 py-1.5">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2 h-3 w-3 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('files.filterPlaceholder')}
            aria-label={t('files.filterAria')}
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-1 pr-2 pl-6 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {/* Tree */}
      <div className="dita-scroller min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
        {visibleNodes.length === 0 ? (
          <p className="p-4 text-center text-xs text-slate-400">{t('files.noMatch')}</p>
        ) : (
          visibleNodes.map((n) => renderNode(n, 0))
        )}
      </div>
    </div>
  );
}
