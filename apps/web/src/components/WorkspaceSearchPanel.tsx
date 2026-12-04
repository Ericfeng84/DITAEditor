import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  AlertTriangle,
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  FileSearch,
  FileText,
  Filter,
  Loader2,
  RefreshCw,
  Replace,
  Search,
  Wand2,
  WholeWord,
  X,
} from 'lucide-react';
import type {
  WorkspaceHealthReport,
  WorkspaceHealthTargetSummary,
  WorkspaceSearchFileGroup,
  WorkspaceSearchMatch,
  WorkspaceSearchQuery,
  WorkspaceSearchResult,
  WorkspaceSearchScope,
} from '@dita/core';
import { useI18n } from '../i18n/index.js';
import type { MessageKey } from '../i18n/index.js';

export type WorkspaceSearchPanelView = 'search' | 'health';
/** The three engines the panel exposes. `element-attr` stays an API capability, not a UI mode. */
export type SearchUiMode = 'plain' | 'regex' | 'xpath';
type FileKind = 'topic' | 'ditamap' | 'ditaval';
type TopicType = 'concept' | 'task' | 'reference' | 'troubleshooting' | 'glossentry' | 'topic';

const MODES: readonly { mode: SearchUiMode; labelKey: MessageKey; hintKey: MessageKey }[] = [
  { mode: 'plain', labelKey: 'sr.mode.plain', hintKey: 'sr.mode.plainHint' },
  { mode: 'regex', labelKey: 'sr.mode.regex', hintKey: 'sr.mode.regexHint' },
  { mode: 'xpath', labelKey: 'sr.mode.xpath', hintKey: 'sr.mode.xpathHint' },
];

const SCOPES: readonly {
  scope: WorkspaceSearchScope;
  labelKey: MessageKey;
  unavailableHintKey?: MessageKey;
}[] = [
  { scope: 'workspace', labelKey: 'sr.scope.workspace' },
  {
    scope: 'active-map-closure',
    labelKey: 'sr.scope.activeMapClosure',
    unavailableHintKey: 'sr.scope.activeMapUnavailable',
  },
  {
    scope: 'current-file',
    labelKey: 'sr.scope.currentFile',
    unavailableHintKey: 'sr.scope.currentFileUnavailable',
  },
];

const XPATH_EXAMPLES = ["//note[@type='warning']", '//*[@conref or @conkeyref]', '//image[not(alt)]'] as const;

const FILE_KINDS: readonly FileKind[] = ['topic', 'ditamap', 'ditaval'];
const TOPIC_TYPES: readonly TopicType[] = [
  'concept',
  'task',
  'reference',
  'troubleshooting',
  'glossentry',
  'topic',
];

export interface SearchFormState {
  mode: SearchUiMode;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  textOnly: boolean;
  scope: WorkspaceSearchScope;
  fileKinds: FileKind[];
  topicTypes: TopicType[];
  pathGlob: string;
}

export const INITIAL_SEARCH_FORM: SearchFormState = {
  mode: 'plain',
  query: '',
  caseSensitive: false,
  wholeWord: false,
  textOnly: false,
  scope: 'workspace',
  fileKinds: [],
  topicTypes: [],
  pathGlob: '',
};

/**
 * Compose the wire query from the panel form. Pure so the shell can recompose the same query when
 * it re-runs a replace preview without re-reading the panel's internal state.
 *
 * Only the context a scope actually uses is attached: otherwise every active-file switch would
 * look like a query change and falsely mark fresh results as stale.
 */
export function composeWorkspaceSearchQuery(
  form: SearchFormState,
  context: { currentFilePath?: string | null; rootMapPath?: string | null } = {},
): WorkspaceSearchQuery {
  const query: WorkspaceSearchQuery = {
    mode: form.mode,
    query: form.query,
    caseSensitive: form.caseSensitive,
    wholeWord: form.wholeWord,
    textOnly: form.textOnly,
    scope: form.scope,
  };
  if (form.fileKinds.length > 0) query.fileKinds = [...form.fileKinds].sort();
  if (form.topicTypes.length > 0) query.topicTypes = [...form.topicTypes].sort();
  if (form.pathGlob.trim()) query.pathGlob = form.pathGlob.trim();
  if (form.scope === 'current-file' && context.currentFilePath) {
    query.currentFilePath = context.currentFilePath;
  }
  if (form.scope === 'active-map-closure' && context.rootMapPath) {
    query.rootMapPath = context.rootMapPath;
  }
  return query;
}

function normalizedSearchQuery(query: WorkspaceSearchQuery) {
  const scope = query.scope ?? 'workspace';
  return {
    mode: query.mode,
    query: query.query ?? '',
    caseSensitive: query.caseSensitive ?? false,
    wholeWord: query.wholeWord ?? false,
    textOnly: query.textOnly ?? false,
    scope,
    fileKinds: [...(query.fileKinds ?? [])].sort().join('\u0000'),
    topicTypes: [...(query.topicTypes ?? [])].sort().join('\u0000'),
    pathGlob: query.pathGlob?.trim() ?? '',
    currentFilePath: scope === 'current-file' ? (query.currentFilePath ?? '') : '',
    rootMapPath: scope === 'active-map-closure' ? (query.rootMapPath ?? '') : '',
  };
}

/** Compare two wire queries the way the panel composes them (sets, not array order). */
export function areWorkspaceSearchQueriesEqual(
  left: WorkspaceSearchQuery,
  right: WorkspaceSearchQuery,
): boolean {
  return JSON.stringify(normalizedSearchQuery(left)) === JSON.stringify(normalizedSearchQuery(right));
}

/** True when the form no longer describes the query behind the visible results. */
export function isWorkspaceSearchStale(
  form: SearchFormState,
  context: { currentFilePath?: string | null; rootMapPath?: string | null },
  lastExecutedQuery: WorkspaceSearchQuery | null,
): boolean {
  if (!lastExecutedQuery) return false;
  return !areWorkspaceSearchQueriesEqual(
    composeWorkspaceSearchQuery(form, context),
    lastExecutedQuery,
  );
}

export interface WorkspaceSearchPanelProps {
  /** `writer`/`admin`: the replace row is available. */
  canWrite: boolean;
  /** Initial sub-tab; the shell can force `health` without remounting. */
  initialView?: WorkspaceSearchPanelView;
  /**
   * Controlled sub-tab. When the host renders its own search / health switcher (the Map panel tool
   * bar), it drives the visible tab from outside instead of the internal tab strip.
   */
  activeView?: WorkspaceSearchPanelView;
  /** Hides the header `Search | Health` strip because the host already offers that switch. */
  hideViewTabs?: boolean;
  /** Cmd/Ctrl+Shift+H opens the panel with the replace row already expanded. */
  initialReplaceOpen?: boolean;
  /** Increment to move focus into the query input (global shortcut). */
  focusToken?: number;
  currentFilePath?: string | null;
  rootMapPath?: string | null;
  /** Controlled form; omit to let the panel own it (tests and standalone previews). */
  form?: SearchFormState;
  onFormChange?: Dispatch<SetStateAction<SearchFormState>>;
  /** The query that produced `result`; enables the stale-results guard when supplied. */
  lastExecutedQuery?: WorkspaceSearchQuery | null;
  result: WorkspaceSearchResult | null;
  resultError: string | null;
  searching: boolean;
  health: WorkspaceHealthReport | null;
  healthError: string | null;
  healthLoading: boolean;
  onSearch: (query: WorkspaceSearchQuery) => void;
  onOpenMatch: (match: WorkspaceSearchMatch, group: WorkspaceSearchFileGroup) => void;
  onRequestHealth: () => void;
  onPreviewReplace: (query: WorkspaceSearchQuery, replacement: string) => void;
  onShowTargetReferences: (summary: WorkspaceHealthTargetSummary) => void;
  onOpenHealthFile: (filePath: string) => void;
}

/**
 * Left-sidebar Phase 23 search panel: workspace search (text / regex / XPath) plus an on-demand
 * workspace health report. The health tab is never fetched on first paint.
 *
 * The query surface is deliberately layered: mode (which engine), scope (which files), match
 * (which hits) and filters (which file kinds). They must not share one toolbar row again.
 */
export function WorkspaceSearchPanel({
  canWrite,
  initialView = 'search',
  activeView,
  hideViewTabs = false,
  initialReplaceOpen = false,
  focusToken = 0,
  currentFilePath = null,
  rootMapPath = null,
  form: formProp,
  onFormChange,
  lastExecutedQuery = null,
  result,
  resultError,
  searching,
  health,
  healthError,
  healthLoading,
  onSearch,
  onOpenMatch,
  onRequestHealth,
  onPreviewReplace,
  onShowTargetReferences,
  onOpenHealthFile,
}: WorkspaceSearchPanelProps) {
  const { t } = useI18n();
  const [internalView, setInternalView] = useState<WorkspaceSearchPanelView>(initialView);
  /**
   * The host may own the sub-tab (`activeView`) so its own switcher and this panel never disagree;
   * every internal `setView` call then only feeds the uncontrolled fallback.
   */
  const view = activeView ?? internalView;
  const setView = setInternalView;
  /**
   * The form may live in the host so switching back to the map tree does not wipe the query while
   * the old results are still on screen. The internal copy keeps isolated tests/previews working.
   */
  const [internalForm, setInternalForm] = useState<SearchFormState>(INITIAL_SEARCH_FORM);
  const form = formProp ?? internalForm;
  const setForm = onFormChange ?? setInternalForm;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(initialReplaceOpen);
  const [replacement, setReplacement] = useState('');
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set<string>());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const replacePanelId = useId();
  const filtersPanelId = useId();

  useEffect(() => {
    setInternalView(initialView);
  }, [initialView]);

  // A controlled host switches to `health` without touching this panel's tab strip, so the report
  // request has to follow `activeView` as well. `onRequestHealth` is kept in a ref because the
  // shell passes a fresh closure each render and re-requesting on identity churn would loop.
  const onRequestHealthRef = useRef(onRequestHealth);
  useEffect(() => {
    onRequestHealthRef.current = onRequestHealth;
  });
  useEffect(() => {
    if (activeView === 'health') onRequestHealthRef.current();
  }, [activeView]);

  useEffect(() => {
    if (initialReplaceOpen) setReplaceOpen(true);
  }, [initialReplaceOpen]);

  useEffect(() => {
    if (focusToken === 0) return;
    setView('search');
    // The sidebar reveals its panel with `hidden="until-found"` in a *parent* effect, which React
    // runs after this one, so focusing synchronously would land on a still-hidden input. Retry on
    // the next macrotask until the browser actually accepts the focus.
    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const focusInput = (attempt: number): void => {
      if (cancelled) return;
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
      if (document.activeElement !== input && attempt < 5) {
        timers.push(setTimeout(() => focusInput(attempt + 1), 40));
      }
    };
    timers.push(setTimeout(() => focusInput(0), 0));
    return () => {
      cancelled = true;
      for (const timer of timers) clearTimeout(timer);
    };
  }, [focusToken]);

  /**
   * A file/map can disappear while its scope is selected (closing a tab, switching a root map).
   * Falling back to the workspace is the only scope that is always searchable.
   */
  useEffect(() => {
    if (form.scope === 'current-file' && !currentFilePath) {
      setForm((prev) => (prev.scope === 'current-file' ? { ...prev, scope: 'workspace' } : prev));
    } else if (form.scope === 'active-map-closure' && !rootMapPath) {
      setForm((prev) =>
        prev.scope === 'active-map-closure' ? { ...prev, scope: 'workspace' } : prev,
      );
    }
  }, [form.scope, currentFilePath, rootMapPath, setForm]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (form.fileKinds.length > 0) count += 1;
    if (form.topicTypes.length > 0) count += 1;
    if (form.pathGlob.trim()) count += 1;
    return count;
  }, [form.fileKinds, form.topicTypes, form.pathGlob]);

  const isStale = useMemo(
    () => isWorkspaceSearchStale(form, { currentFilePath, rootMapPath }, lastExecutedQuery),
    [form, currentFilePath, rootMapPath, lastExecutedQuery],
  );

  const patchForm = useCallback(
    (patch: Partial<SearchFormState>) => {
      setForm((prev) => ({ ...prev, ...patch }));
    },
    [setForm],
  );

  const runSearch = useCallback(() => {
    setView('search');
    onSearch(composeWorkspaceSearchQuery(form, { currentFilePath, rootMapPath }));
  }, [form, currentFilePath, rootMapPath, onSearch]);

  const toggleValue = <T extends string>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

  const xpathReadOnly = form.mode === 'xpath';
  const canPreviewReplace =
    canWrite && !xpathReadOnly && result !== null && result.totalMatches > 0 && !isStale;
  const previewQuery = useMemo(
    () => lastExecutedQuery ?? composeWorkspaceSearchQuery(form, { currentFilePath, rootMapPath }),
    [lastExecutedQuery, form, currentFilePath, rootMapPath],
  );

  const requestPreviewReplace = useCallback(() => {
    if (!canPreviewReplace) return;
    onPreviewReplace(previewQuery, replacement);
  }, [canPreviewReplace, onPreviewReplace, previewQuery, replacement]);

  const clearFilters = useCallback(() => {
    setForm((prev) => ({ ...prev, fileKinds: [], topicTypes: [], pathGlob: '' }));
  }, [setForm]);

  const isScopeUnavailable = useCallback(
    (scope: WorkspaceSearchScope): boolean =>
      (scope === 'current-file' && !currentFilePath) ||
      (scope === 'active-map-closure' && !rootMapPath),
    [currentFilePath, rootMapPath],
  );

  const scopeLabelKey: MessageKey =
    form.scope === 'current-file'
      ? 'sr.scope.currentFile'
      : form.scope === 'active-map-closure'
        ? 'sr.scope.activeMapClosure'
        : 'sr.scope.workspace';

  const placeholderKey: MessageKey = xpathReadOnly
    ? 'sr.queryPlaceholderXpath'
    : form.scope === 'current-file'
      ? 'sr.queryPlaceholder.currentFile'
      : form.scope === 'active-map-closure'
        ? 'sr.queryPlaceholder.activeMap'
        : 'sr.queryPlaceholder.workspace';

  const executedCriteria = useMemo(() => {
    if (!lastExecutedQuery) return null;
    const mode = MODES.find((option) => option.mode === lastExecutedQuery.mode);
    const scope = SCOPES.find(
      (option) => option.scope === (lastExecutedQuery.scope ?? 'workspace'),
    );
    return {
      query: lastExecutedQuery.query.trim(),
      mode: t(mode?.labelKey ?? 'sr.mode.plain'),
      scope: t(scope?.labelKey ?? 'sr.scope.workspace'),
    };
  }, [lastExecutedQuery, t]);

  const criteriaText = executedCriteria
    ? executedCriteria.query
      ? t('sr.results.criteria', executedCriteria)
      : t('sr.results.criteriaNoQuery', {
          mode: executedCriteria.mode,
          scope: executedCriteria.scope,
        })
    : null;

  const onModeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = MODES.findIndex((option) => option.mode === form.mode);
    let next = index < 0 ? 0 : index;
    if (event.key === 'ArrowLeft') next = (index - 1 + MODES.length) % MODES.length;
    else if (event.key === 'ArrowRight') next = (index + 1) % MODES.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = MODES.length - 1;
    const mode = MODES[next]?.mode;
    if (!mode) return;
    patchForm({ mode });
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };

  const filterButton = (
    <button
      type="button"
      onClick={() => setFiltersOpen((prev) => !prev)}
      aria-expanded={filtersOpen}
      aria-controls={filtersPanelId}
      data-testid="sr-filters-toggle"
      title={
        activeFilterCount > 0
          ? t('sr.filters.activeCount', { count: activeFilterCount })
          : t('sr.filters.toggle')
      }
      className={`inline-flex h-6 shrink-0 items-center gap-0.5 rounded border px-1.5 text-[10.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 ${
        filtersOpen || activeFilterCount > 0
          ? 'border-blue-300 bg-blue-50 text-blue-700'
          : 'border-slate-200 text-slate-600 hover:bg-slate-50'
      }`}
    >
      <Filter className="h-3 w-3" aria-hidden="true" />
      <span>{t('sr.filters.toggle')}</span>
      {activeFilterCount > 0 ? (
        <span className="rounded-full bg-blue-600 px-1 font-mono text-[8.5px] leading-3 text-white">
          {activeFilterCount}
        </span>
      ) : null}
    </button>
  );

  return (
    <section
      className="flex h-full min-h-0 flex-col bg-white"
      aria-label={t('sr.title')}
      data-testid="workspace-search-panel"
      data-view={view}
    >
      {/*
        The panel never repeats a view label that the surrounding sidebar already shows. Embedded in
        the Map panel (`hideViewTabs`) the host's own switch names the active tool, and a local
        "Search" header would also be wrong while the health view is active. Standalone, the tab
        strip alone names the two views — no second title above it.
      */}
      {hideViewTabs ? null : (
        <div className="shrink-0 border-b border-slate-200 px-2.5 py-2">
          <div
            className="grid grid-cols-2 gap-0.5 rounded-md bg-slate-100 p-0.5"
            role="tablist"
            aria-label={t('sr.tabAria')}
          >
            {(['search', 'health'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={view === value}
                data-testid={`sr-tab-${value}`}
                onClick={() => {
                  setView(value);
                  if (value === 'health') onRequestHealth();
                }}
                className={`rounded px-1 py-1 text-[10.5px] font-semibold transition-colors ${
                  view === value ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {t(value === 'search' ? 'sr.tab.search' : 'sr.tab.health')}
              </button>
            ))}
          </div>
        </div>
      )}

      {view === 'search' ? (
        <>
          <search className="shrink-0 border-b border-slate-200 px-2.5 py-2">
            <form
              className="space-y-2"
              onSubmit={(ev) => {
                ev.preventDefault();
                runSearch();
              }}
            >
              <div className="flex items-center gap-1">
                <div className="relative min-w-0 flex-1">
                  <input
                    ref={inputRef}
                    type="text"
                    aria-label={t('sr.queryAria')}
                    data-testid="sr-query-input"
                    value={form.query}
                    placeholder={t(placeholderKey)}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    enterKeyHint="search"
                    onChange={(ev) => patchForm({ query: ev.target.value })}
                    className="h-7 w-full min-w-0 rounded-md border border-slate-200 pl-1.5 pr-6 font-mono text-[11px] text-slate-800 placeholder:text-slate-400 focus-visible:border-blue-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                  />
                  {form.query ? (
                    <button
                      type="button"
                      data-testid="sr-clear-query"
                      aria-label={t('sr.clear')}
                      title={t('sr.clear')}
                      onClick={() => {
                        patchForm({ query: '' });
                        inputRef.current?.focus();
                      }}
                      className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                {canWrite ? (
                  <button
                    type="button"
                    data-testid="sr-replace-toggle"
                    aria-expanded={replaceOpen}
                    aria-controls={replacePanelId}
                    title={t('sr.replace.toggle')}
                    aria-label={t('sr.replace.toggle')}
                    onClick={() => setReplaceOpen((prev) => !prev)}
                    className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 ${
                      replaceOpen
                        ? 'border-blue-300 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-700'
                    }`}
                  >
                    <Replace className="h-3 w-3" aria-hidden="true" />
                    <span>{t('sr.replace.toggle')}</span>
                  </button>
                ) : null}
                <SearchSubmitButton searching={searching} label={t('sr.search')} />
              </div>

              {canWrite && replaceOpen ? (
                <div id={replacePanelId} className="space-y-1">
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      aria-label={t('sr.replace.placeholder')}
                      data-testid="sr-replace-input"
                      value={replacement}
                      placeholder={t('sr.replace.placeholder')}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={(ev) => setReplacement(ev.target.value)}
                      onKeyDown={(ev) => {
                        if (ev.key !== 'Enter') return;
                        // IME candidates confirm with Enter/keyCode 229; never replace mid-commit.
                        const native = ev.nativeEvent;
                        if (native.isComposing || native.keyCode === 229) return;
                        ev.preventDefault();
                        requestPreviewReplace();
                      }}
                      className="h-7 min-w-0 flex-1 rounded-md border border-blue-200 bg-white pl-1.5 pr-1.5 font-mono text-[10.5px] text-slate-800 placeholder:text-slate-400 focus-visible:border-blue-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    />
                    <button
                      type="button"
                      data-testid="sr-replace-preview"
                      disabled={!canPreviewReplace}
                      title={t('sr.replace.preview')}
                      aria-label={t('sr.replace.preview')}
                      onClick={requestPreviewReplace}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-blue-300 bg-white px-1.5 text-[10.5px] font-semibold text-blue-700 transition-colors hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 disabled:opacity-40"
                    >
                      <Wand2 className="h-3 w-3" aria-hidden="true" />
                      <span>{t('sr.replace.previewShort')}</span>
                    </button>
                  </div>
                  {xpathReadOnly ? (
                    <p className="text-[9.5px] leading-snug text-amber-700">
                      {t('sr.replace.xpathReadOnly')}
                    </p>
                  ) : isStale ? (
                    <p className="text-[9.5px] leading-snug text-amber-700">{t('sr.results.stale')}</p>
                  ) : null}
                </div>
              ) : null}

              <div className="grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-x-3 gap-y-1.5 @max-[360px]:grid-cols-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="w-7 shrink-0 text-[9.5px] font-medium text-slate-400">
                    {t('sr.group.mode')}
                  </span>
                  <div
                    role="radiogroup"
                    aria-label={t('sr.modeAria')}
                    onKeyDown={onModeKeyDown}
                    className="flex min-w-0 flex-1 items-center gap-0.5 rounded-md border border-slate-200 bg-slate-100/90 p-0.5"
                  >
                    {MODES.map((option) => {
                      const active = form.mode === option.mode;
                      return (
                        <button
                          key={option.mode}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          data-testid={`sr-mode-${option.mode}`}
                          title={t(option.hintKey)}
                          onClick={() => patchForm({ mode: option.mode })}
                          className={`min-w-0 flex-1 truncate rounded px-1 py-0.5 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 ${
                            active
                              ? 'bg-white text-blue-800 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {t(option.labelKey)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="w-7 shrink-0 text-[9.5px] font-medium text-slate-400">
                    {t('sr.group.scope')}
                  </span>
                  <select
                    data-testid="sr-scope-select"
                    aria-label={t('sr.group.scope')}
                    value={form.scope}
                    onChange={(ev) =>
                      patchForm({ scope: ev.target.value as WorkspaceSearchScope })
                    }
                    className="h-6 min-w-0 flex-1 rounded border border-slate-200 bg-white px-1 text-[10.5px] text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                  >
                    {SCOPES.map((option) => {
                      const unavailable = isScopeUnavailable(option.scope);
                      return (
                        <option
                          key={option.scope}
                          value={option.scope}
                          disabled={unavailable}
                          title={
                            unavailable && option.unavailableHintKey
                              ? t(option.unavailableHintKey)
                              : undefined
                          }
                        >
                          {t(option.labelKey)}
                        </option>
                      );
                    })}
                  </select>
                  {filterButton}
                </div>

                {xpathReadOnly ? (
                  <div className="col-span-full flex min-w-0 items-center gap-1.5">
                    <span className="w-7 shrink-0 text-[9.5px] font-medium text-slate-400">
                      {t('sr.group.examples')}
                    </span>
                    <select
                      aria-label={t('sr.xpathExamplesAria')}
                      data-testid="sr-xpath-examples"
                      value=""
                      onChange={(ev) => {
                        const example = ev.target.value;
                        if (!example) return;
                        patchForm({ query: example });
                        inputRef.current?.focus();
                      }}
                      className="h-6 min-w-0 flex-1 rounded border border-slate-200 bg-white px-1 font-mono text-[9.5px] text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    >
                      <option value="">{t('sr.xpathExample.placeholder')}</option>
                      {XPATH_EXAMPLES.map((example, index) => (
                        <option
                          key={example}
                          value={example}
                          data-testid={`sr-xpath-example-${index}`}
                        >
                          {example}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="col-span-full flex min-w-0 items-center gap-1.5">
                    <span className="w-7 shrink-0 text-[9.5px] font-medium text-slate-400">
                      {t('sr.group.match')}
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                      <TogglePill
                        active={form.caseSensitive}
                        label={t('sr.toggle.caseSensitive')}
                        hint={t('sr.toggle.caseSensitiveHint')}
                        testId="sr-toggle-case-sensitive"
                        icon={<CaseSensitive className="h-3 w-3" aria-hidden="true" />}
                        onClick={() => patchForm({ caseSensitive: !form.caseSensitive })}
                      />
                      <TogglePill
                        active={form.wholeWord}
                        label={t('sr.toggle.wholeWord')}
                        hint={t('sr.toggle.wholeWordHint')}
                        testId="sr-toggle-whole-word"
                        icon={<WholeWord className="h-3 w-3" aria-hidden="true" />}
                        onClick={() => patchForm({ wholeWord: !form.wholeWord })}
                      />
                      <TogglePill
                        active={form.textOnly}
                        label={t('sr.toggle.textOnly')}
                        hint={t('sr.toggle.textOnlyHint')}
                        testId="sr-toggle-text-only"
                        icon={<FileText className="h-3 w-3" aria-hidden="true" />}
                        onClick={() => patchForm({ textOnly: !form.textOnly })}
                      />
                    </div>
                  </div>
                )}
              </div>

              {activeFilterCount > 0 ? (
                <div
                  className="flex flex-nowrap items-center gap-1 overflow-x-auto pb-0.5"
                  data-testid="sr-active-filters"
                >
                  {form.fileKinds.length > 0 ? (
                    <FilterChip
                      testId="sr-filter-chip-file-kinds"
                      label={t('sr.filter.chip.fileKinds', {
                        value: form.fileKinds
                          .map((kind) => t(`sr.fileKind.${kind}` as MessageKey))
                          .join(', '),
                      })}
                      removeLabel={t('sr.filter.removeChip', { label: t('sr.filter.fileKinds') })}
                      onRemove={() => patchForm({ fileKinds: [] })}
                    />
                  ) : null}
                  {form.topicTypes.length > 0 ? (
                    <FilterChip
                      testId="sr-filter-chip-topic-types"
                      label={t('sr.filter.chip.topicTypes', {
                        value: form.topicTypes
                          .map((topicType) => t(`sr.topicType.${topicType}` as MessageKey))
                          .join(', '),
                      })}
                      removeLabel={t('sr.filter.removeChip', { label: t('sr.filter.topicTypes') })}
                      onRemove={() => patchForm({ topicTypes: [] })}
                    />
                  ) : null}
                  {form.pathGlob.trim() ? (
                    <FilterChip
                      testId="sr-filter-chip-path"
                      label={t('sr.filter.chip.path', { value: form.pathGlob.trim() })}
                      removeLabel={t('sr.filter.removeChip', { label: t('sr.filter.pathGlob') })}
                      onRemove={() => patchForm({ pathGlob: '' })}
                    />
                  ) : null}
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="shrink-0 whitespace-nowrap text-[9.5px] font-semibold text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                  >
                    {t('sr.filter.clear')}
                  </button>
                </div>
              ) : null}

              {filtersOpen ? (
                <div
                  id={filtersPanelId}
                  className="space-y-2 rounded-md border border-slate-200 bg-slate-50/70 p-2"
                  data-testid="sr-filters-panel"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[9.5px] font-semibold tracking-wide text-slate-400">
                      {t('sr.filters.title')}
                    </span>
                    <button
                      type="button"
                      data-testid="sr-filters-reset"
                      onClick={clearFilters}
                      className="text-[9.5px] font-semibold text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    >
                      {t('sr.filters.reset')}
                    </button>
                  </div>
                  <FilterGroup label={t('sr.filter.fileKinds')}>
                    {FILE_KINDS.map((kind) => (
                      <TogglePill
                        key={kind}
                        active={form.fileKinds.includes(kind)}
                        label={t(`sr.fileKind.${kind}` as MessageKey)}
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            fileKinds: toggleValue(prev.fileKinds, kind),
                          }))
                        }
                      />
                    ))}
                  </FilterGroup>
                  <FilterGroup label={t('sr.filter.topicTypes')}>
                    {TOPIC_TYPES.map((topicType) => (
                      <TogglePill
                        key={topicType}
                        active={form.topicTypes.includes(topicType)}
                        label={t(`sr.topicType.${topicType}` as MessageKey)}
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            topicTypes: toggleValue(prev.topicTypes, topicType),
                          }))
                        }
                      />
                    ))}
                  </FilterGroup>
                  <div className="space-y-0.5">
                    <span className="block text-[9px] font-semibold tracking-wide text-slate-400">
                      {t('sr.filter.pathGlob')}
                    </span>
                    <input
                      type="text"
                      aria-label={t('sr.filter.pathGlob')}
                      data-testid="sr-filter-path-glob"
                      placeholder={t('sr.filter.globPlaceholder')}
                      value={form.pathGlob}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="search"
                      onChange={(ev) => patchForm({ pathGlob: ev.target.value })}
                      className="h-6 w-full rounded border border-slate-200 bg-white px-1 font-mono text-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    />
                  </div>
                </div>
              ) : null}
            </form>
          </search>

          <div className="min-h-0 flex-1 overflow-auto" data-testid="sr-results">
            {searching ? (
              <p
                role="status"
                aria-live="polite"
                className="flex items-center gap-1.5 px-2.5 py-3 text-[11px] text-slate-500"
              >
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                {t('sr.searching')}
              </p>
            ) : resultError ? (
              <p role="alert" className="flex items-start gap-1 px-2.5 py-3 text-[11px] text-rose-700">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                {resultError}
              </p>
            ) : !result ? (
              <p className="flex flex-col items-center gap-1 px-2.5 py-6 text-center text-[10.5px] text-slate-400">
                <FileSearch className="h-5 w-5 text-slate-300" aria-hidden="true" />
                {t(xpathReadOnly ? 'sr.results.idleXpath' : 'sr.results.idleScoped', {
                  scope: t(scopeLabelKey),
                })}
              </p>
            ) : (
              <div>
                {isStale ? (
                  <div
                    data-testid="sr-results-stale"
                    className="flex items-start gap-1 border-b border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[9.5px] leading-snug text-amber-800"
                  >
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1">{t('sr.results.stale')}</span>
                    <button
                      type="button"
                      onClick={runSearch}
                      className="shrink-0 font-semibold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    >
                      {t('sr.results.rerun')}
                    </button>
                  </div>
                ) : null}
                <div
                  className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 px-2.5 py-1"
                  data-testid="sr-results-summary"
                >
                  <div className="flex items-center gap-1">
                    <p
                      className="min-w-0 flex-1 truncate text-[9.5px] font-semibold text-slate-600"
                      title={criteriaText ?? undefined}
                    >
                      {criteriaText ??
                        t('sr.results.summaryTime', {
                          files: result.totalFiles,
                          matches: result.totalMatches,
                          duration: result.durationMs,
                        })}
                    </p>
                    <button
                      type="button"
                      data-testid="sr-results-rerun"
                      onClick={runSearch}
                      title={t('sr.results.rerun')}
                      aria-label={t('sr.results.rerun')}
                      className="shrink-0 rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                  {criteriaText ? (
                    <p role="status" aria-live="polite" className="text-[9px] text-slate-400">
                      {t('sr.results.summaryTime', {
                        files: result.totalFiles,
                        matches: result.totalMatches,
                        duration: result.durationMs,
                      })}
                    </p>
                  ) : null}
                </div>
                {result.truncated ? (
                  <p className="border-b border-amber-200 bg-amber-50 px-2.5 py-1 text-[9.5px] text-amber-800">
                    {t('sr.results.truncated', { count: result.totalMatches })}
                  </p>
                ) : null}
                {result.files.length === 0 ? (
                  <p className="px-2.5 py-3 text-[11px] text-slate-400">{t('sr.results.empty')}</p>
                ) : (
                  <ul>
                    {result.files.map((group) => {
                    const isCollapsed = collapsed.has(group.filePath);
                    return (
                      <li key={group.filePath} data-testid="sr-result-file" data-file-path={group.filePath}>
                        <button
                          type="button"
                          aria-expanded={!isCollapsed}
                          title={t('sr.results.toggleFile', { path: group.filePath })}
                          onClick={() =>
                            setCollapsed((prev) => {
                              const next = new Set(prev);
                              if (next.has(group.filePath)) next.delete(group.filePath);
                              else next.add(group.filePath);
                              return next;
                            })
                          }
                          className="flex w-full items-center gap-1 border-b border-slate-100 bg-slate-50/60 px-2.5 py-1 text-left hover:bg-slate-100"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="h-2.5 w-2.5 shrink-0 text-slate-400" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-2.5 w-2.5 shrink-0 text-slate-400" aria-hidden="true" />
                          )}
                          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-700">
                            {group.filePath}
                          </span>
                          <span className="shrink-0 rounded bg-slate-200 px-1 font-mono text-[8.5px] text-slate-600">
                            {group.matches.length}
                          </span>
                        </button>
                        {isCollapsed ? null : (
                          <ul>
                            {group.matches.map((match) => (
                              <li key={match.id}>
                                <button
                                  type="button"
                                  data-testid="sr-result-match"
                                  data-file-path={match.filePath}
                                  data-line={match.line}
                                  aria-label={t('sr.results.matchAria', {
                                    path: match.filePath,
                                    line: match.line,
                                  })}
                                  onClick={() => onOpenMatch(match, group)}
                                  className="flex w-full flex-col gap-0.5 border-b border-slate-50 px-2.5 py-1 text-left hover:bg-blue-50/60"
                                >
                                  <span className="flex items-center gap-1">
                                    <span className="shrink-0 font-mono text-[9px] text-slate-400">
                                      L{match.line}
                                    </span>
                                    {match.tagName ? (
                                      <span className="shrink-0 rounded bg-slate-100 px-1 font-mono text-[8.5px] text-slate-600">
                                        {match.attrName
                                          ? t('sr.results.attrMatch', {
                                              tag: match.tagName,
                                              attr: match.attrName,
                                            })
                                          : `<${match.tagName}>`}
                                      </span>
                                    ) : null}
                                    {!match.replaceable ? (
                                      <span className="shrink-0 rounded bg-amber-100 px-1 text-[8.5px] text-amber-800">
                                        {t('sr.results.xpathReadOnly')}
                                      </span>
                                    ) : null}
                                  </span>
                                  <span className="line-clamp-2 break-all font-mono text-[9.5px] leading-snug text-slate-600">
                                    {match.lineText.trim()}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                  </ul>
                )}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto" data-testid="sr-health">
          <div className="flex items-center gap-1 border-b border-slate-200 px-2.5 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-slate-600">
              {health?.rootMapPath ?? t('sr.tab.health')}
            </span>
            <button
              type="button"
              onClick={onRequestHealth}
              disabled={healthLoading}
              title={t('sr.health.refresh')}
              aria-label={t('sr.health.refresh')}
              data-testid="sr-health-refresh"
              className="shrink-0 rounded border border-slate-200 p-1 text-slate-500 hover:bg-slate-50 disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3 w-3 ${healthLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
          {healthLoading ? (
            <p className="flex items-center gap-1.5 px-2.5 py-3 text-[11px] text-slate-500">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              {t('sr.health.loading')}
            </p>
          ) : healthError ? (
            <p role="alert" className="px-2.5 py-3 text-[11px] text-rose-700">
              {t('sr.health.error', { message: healthError })}
            </p>
          ) : !health ? (
            <p className="px-2.5 py-3 text-[10.5px] leading-snug text-slate-400">{t('sr.health.idle')}</p>
          ) : (
            <div className="space-y-1.5 p-2.5">
              <div className="grid grid-cols-2 gap-1">
                <HealthMetric label={t('sr.health.metric.topics')} value={health.stats.totalTopics} />
                <HealthMetric label={t('sr.health.metric.maps')} value={health.stats.totalMaps} />
                <HealthMetric label={t('sr.health.metric.assets')} value={health.stats.totalAssets} />
                <HealthMetric
                  label={t('sr.health.metric.references')}
                  value={health.stats.totalReferences}
                />
                <HealthMetric label={t('sr.health.metric.orphans')} value={health.stats.orphanTopicCount} tone="warn" />
                <HealthMetric
                  label={t('sr.health.metric.unmounted')}
                  value={health.stats.unmountedTopicCount}
                  tone="warn"
                />
              </div>

              <HealthSection
                title={t('sr.health.section.orphanTopics')}
                count={health.orphanTopics.length}
                testId="sr-health-orphan"
              >
                {health.orphanTopics.map((entry) => (
                  <li key={entry.filePath}>
                    <button
                      type="button"
                      onClick={() => onOpenHealthFile(entry.filePath)}
                      title={t('sr.health.openFile', { path: entry.filePath })}
                      className="w-full truncate px-1 py-0.5 text-left font-mono text-[10px] text-slate-600 hover:bg-slate-50 hover:text-blue-700"
                    >
                      {entry.filePath}
                    </button>
                  </li>
                ))}
              </HealthSection>

              <HealthSection
                title={t('sr.health.section.unmountedTopics')}
                count={health.unmountedTopics.length}
                testId="sr-health-unmounted"
              >
                {health.unmountedTopics.map((entry) => (
                  <li key={entry.filePath} className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onOpenHealthFile(entry.filePath)}
                      className="min-w-0 flex-1 truncate px-1 py-0.5 text-left font-mono text-[10px] text-slate-600 hover:bg-slate-50 hover:text-blue-700"
                    >
                      {entry.filePath}
                    </button>
                    <span className="shrink-0 rounded-full bg-slate-100 px-1 font-mono text-[8.5px] text-slate-500">
                      {t('sr.health.reusedCount', { count: entry.incomingRefCount })}
                    </span>
                  </li>
                ))}
              </HealthSection>

              <HealthSection
                title={t('sr.health.section.unusedImages')}
                count={health.unusedImages.length}
                testId="sr-health-unused-images"
              >
                {health.unusedImages.map((entry) => (
                  <li key={entry.filePath}>
                    <button
                      type="button"
                      onClick={() => onOpenHealthFile(entry.filePath)}
                      className="w-full truncate px-1 py-0.5 text-left font-mono text-[10px] text-slate-600 hover:bg-slate-50 hover:text-blue-700"
                    >
                      {entry.filePath}
                    </button>
                  </li>
                ))}
              </HealthSection>

              <HealthSection
                title={t('sr.health.section.mostReusedTargets')}
                count={health.mostReusedTargets.length}
                testId="sr-health-reused"
              >
                {health.mostReusedTargets.map((summary, index) => (
                  <li key={`${summary.kind}:${summary.label}`}>
                    <button
                      type="button"
                      onClick={() => onShowTargetReferences(summary)}
                      title={t('sr.health.viewReferences')}
                      data-testid={`sr-health-reused-item-${index}`}
                      className="flex w-full items-center gap-1 px-1 py-0.5 text-left hover:bg-slate-50"
                    >
                      <span className="shrink-0 rounded bg-slate-100 px-1 font-mono text-[8.5px] text-slate-500">
                        {summary.kind}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-700">
                        {summary.label}
                      </span>
                      <span className="shrink-0 rounded-full bg-blue-50 px-1 font-mono text-[8.5px] font-semibold text-blue-700">
                        {summary.referenceCount}
                      </span>
                    </button>
                  </li>
                ))}
              </HealthSection>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function TogglePill({
  active,
  label,
  hint,
  ariaLabel,
  testId,
  icon,
  onClick,
}: {
  active: boolean;
  label: string;
  hint?: string;
  ariaLabel?: string;
  testId?: string;
  icon?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={ariaLabel}
      title={hint ?? label}
      data-testid={testId}
      onClick={onClick}
      className={`inline-flex h-6 min-w-0 items-center gap-1 rounded border px-1.5 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 ${
        active
          ? 'border-blue-300 bg-blue-50 text-blue-800'
          : 'border-slate-200 text-slate-600 hover:bg-slate-50'
      }`}
    >
      {icon ? <span className="shrink-0">{icon}</span> : null}
      <span className="truncate">{label}</span>
    </button>
  );
}

function FilterChip({
  label,
  removeLabel,
  testId,
  onRemove,
}: {
  label: string;
  removeLabel: string;
  testId: string;
  onRemove: () => void;
}) {
  return (
    <span
      data-testid={testId}
      title={label}
      className="inline-flex max-w-[220px] shrink-0 items-center gap-0.5 rounded-full border border-slate-200 bg-slate-50 py-0.5 pl-1.5 pr-0.5 text-[9.5px] text-slate-600"
    >
      <span className="min-w-0 truncate">{label}</span>
      <button
        type="button"
        aria-label={removeLabel}
        title={removeLabel}
        onClick={onRemove}
        className="shrink-0 rounded-full p-0.5 text-slate-400 transition-colors hover:bg-slate-200 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
      >
        <X className="h-2.5 w-2.5" aria-hidden="true" />
      </button>
    </span>
  );
}

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <span className="block text-[9px] font-semibold tracking-wide text-slate-400">
        {label}
      </span>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

/** The single primary submit control; Enter in the search box submits the same form. */
function SearchSubmitButton({ searching, label }: { searching: boolean; label: string }) {
  return (
    <button
      type="submit"
      data-testid="sr-run"
      title={label}
      aria-label={label}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-blue-600 text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
    >
      {searching ? (
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
      ) : (
        <Search className="h-3 w-3" aria-hidden="true" />
      )}
    </button>
  );
}

function HealthMetric({ label, value, tone }: { label: string; value: number; tone?: 'warn' }) {
  return (
    <div className="min-w-0 rounded-md border border-slate-200 bg-white px-1.5 py-1">
      <div className="truncate text-[9px] text-slate-400" title={label}>
        {label}
      </div>
      <div
        className={`font-mono text-[14px] font-semibold ${
          tone === 'warn' && value > 0 ? 'text-amber-600' : 'text-slate-800'
        }`}
      >
        {value}
      </div>
    </div>
  );
}

function HealthSection({
  title,
  count,
  testId,
  children,
}: {
  title: string;
  count: number;
  testId: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(count > 0);
  useEffect(() => {
    setOpen(count > 0);
  }, [count]);
  return (
    <div className="rounded-md border border-slate-200" data-testid={testId}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center gap-1 px-1.5 py-1 text-left"
      >
        {open ? (
          <ChevronDown className="h-2.5 w-2.5 shrink-0 text-slate-400" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-2.5 w-2.5 shrink-0 text-slate-400" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-slate-700">{title}</span>
        <span className="shrink-0 rounded-full bg-slate-100 px-1 font-mono text-[8.5px] text-slate-500">
          {count}
        </span>
      </button>
      {open && count > 0 ? <ul className="border-t border-slate-100 pb-1">{children}</ul> : null}
    </div>
  );
}
