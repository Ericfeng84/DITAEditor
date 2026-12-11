import {
  checkXmlWellFormed,
  classifyDitaFileKind,
  extractDitaDocumentTitleFromDocument,
  parseDitaval,
  tryParseDitaMap,
  type ParsedDitaval,
  type XmlParseError,
  type TaskContentModelSetting,
} from '@dita/core';
import { setTaskContentModelSetting } from '../../../editor/structure-options';
import { mapRefTargetsChanged } from '../../../map-tree/map-closure';
import { t } from '../../../i18n/index.js';
import {
  extractMapTitleFromTryParse,
  extractTitleSafe,
  updateMemoryIndexFile,
  cancelOverlayRefresh,
} from '../internals.js';
import type { EditorWorkbenchState, StoreGet, StoreSet, TagDisplayMode } from '../types.js';
import {
  TAG_DISPLAY_MODE_STORAGE_KEYS,
  persistTagDisplayMode,
} from '../../../editor/visual/tag-display-mode.js';
import type { StoreRuntime } from '../runtime.js';

/**
 * Phase 25 Stage 4 — keep the active DITAVAL preview live.
 *
 * The Map panel projects the tree through `activeDitaval`; when the author edits the `.ditaval`
 * tab (visual rule editor *or* XML source) the preview must follow immediately, without a reload
 * or a server round-trip. A malformed buffer keeps the previously parsed rules instead of blanking
 * the preview, and a file that is not the active preview is never touched.
 */
function nextActiveDitaval(
  state: Pick<EditorWorkbenchState, 'activeDitavalPath'>,
  filePath: string,
  xml: string,
): { activeDitaval?: ParsedDitaval } {
  if (state.activeDitavalPath !== filePath) return {};
  try {
    return { activeDitaval: parseDitaval(xml) };
  } catch {
    return {};
  }
}

/** Workbench state slice: see `EditorWorkbenchState` in `../types.ts`. */
export function createEditorSyncSlice(
  set: StoreSet,
  get: StoreGet,
  runtime: StoreRuntime,
) {
  return {
    setMode(nextMode) {
      const state = get();
      const active = state.openTabs.find((t) => t.path === state.activeTabPath);
      if (!active) return false;
      if (nextMode === active.mode) return true;

      // Guard every transition that leaves a source-editing mode for a visual-bearing one.
      // `nextMode === active.mode` already returned above, so this covers source -> visual,
      // source -> split and split -> visual (BUG-01: split -> visual used to skip the check and
      // silently discarded malformed source edits).
      if (
        (nextMode === 'visual' || nextMode === 'split') &&
        (active.mode === 'source' || active.mode === 'split')
      ) {
        const check = checkXmlWellFormed(active.xml, { position: false });
        if (!check.ok) {
          set({
            openTabs: state.openTabs.map((tab) =>
              tab.path === active.path
                ? {
                    ...tab,
                    xmlError: check.error,
                    switchBlockedReason: t('status.xmlErrorSwitchBlocked', {
                      line: check.error.line,
                      column: check.error.column,
                      message: check.error.message,
                    }),
                  }
                : tab,
            ),
            statusMessage: t('status.xmlInvalidBlocked'),
          });
          return false;
        }
        set({
          openTabs: state.openTabs.map((t) =>
            t.path === active.path
              ? {
                  ...t,
                  mode: nextMode,
                  xmlError: null,
                  switchBlockedReason: null,
                  visualReloadToken: t.visualReloadToken + 1,
                }
              : t,
          ),
          statusMessage: nextMode === 'visual' ? t('status.modeVisual') : t('status.modeSplit'),
        });
        return true;
      }

      set({
        openTabs: state.openTabs.map((t) =>
          t.path === active.path
            ? { ...t, mode: nextMode, switchBlockedReason: null }
            : t,
        ),
        statusMessage:
          nextMode === 'source'
            ? t('status.modeSource')
            : nextMode === 'split'
              ? t('status.modeSplit')
              : t('status.modeVisual'),
      });
      return true;
    },

    updateXmlFromVisual(xml, title) {
      const state = get();
      const activePath = state.activeTabPath;
      if (!activePath) return;

      const titleFallback = activePath.split('/').pop() ?? activePath;
      // The visual editor derives the title from its ProseMirror doc (passing `null` when the
      // document has no title); only callers omitting `title` (`undefined`) fall back to XML parse.
      const nextTitle =
        title === undefined ? extractTitleSafe(xml, titleFallback) : (title ?? titleFallback);

      set((s) => ({
        openTabs: s.openTabs.map((t) =>
          t.path === activePath
            ? {
                ...t,
                xml,
                title: nextTitle,
                xmlError: null,
                switchBlockedReason: null,
              }
            : t,
        ),
        topicTitles:
          classifyDitaFileKind(activePath) === 'topic'
            ? { ...s.topicTitles, [activePath]: nextTitle }
            : s.topicTitles,
        ...nextActiveDitaval(s, activePath, xml),
      }));

      runtime.scheduleOverlayRefresh(activePath, xml);
    },

    updateXmlFromSource(xml) {
      const state = get();
      const activePath = state.activeTabPath;
      if (!activePath) return;

      const active = state.openTabs.find((t) => t.path === activePath);
      const fallback = active?.fileName ?? activePath;
      const isMap = active?.kind === 'ditamap';

      // P3: maps go through one `tryParseDitaMap` that also produces the buffer's parsed
      // cache; topics keep the plain well-formedness check.
      const mapRes = isMap ? tryParseDitaMap(xml) : null;
      const topicCheck = isMap ? null : checkXmlWellFormed(xml, { position: false });
      const checkOk = mapRes ? mapRes.ok : topicCheck!.ok;
      const xmlError: XmlParseError | null = mapRes
        ? (mapRes.ok ? null : mapRes.error)
        : (topicCheck!.ok ? null : topicCheck!.error);
      // `ParsedDitaMap.title` collapses a missing `<title>` to the 'Untitled Map' sentinel;
      // the editor tab keeps the pre-PIII fallback chain (fileName, then previous title).
      const nextTitle = mapRes
        ? extractMapTitleFromTryParse(mapRes, fallback)
        : topicCheck!.ok
          ? (extractDitaDocumentTitleFromDocument(topicCheck!.parsed.document) ?? fallback)
          : (active?.title ?? fallback);

      set((s) => ({
        openTabs: s.openTabs.map((t) =>
          t.path === activePath
            ? {
                ...t,
                xml,
                title: nextTitle,
                xmlError: checkOk ? null : xmlError,
                switchBlockedReason: checkOk ? null : t.switchBlockedReason,
                visualReloadToken:
                  checkOk && t.mode === 'split'
                    ? t.visualReloadToken + 1
                    : t.visualReloadToken,
              }
            : t,
        ),
        topicTitles:
          checkOk && active?.kind === 'topic'
            ? { ...s.topicTitles, [activePath]: nextTitle }
            : s.topicTitles,
        ...nextActiveDitaval(s, activePath, xml),
        mapBuffers:
          isMap && s.mapBuffers[activePath]
            ? {
                ...s.mapBuffers,
                [activePath]: {
                  ...s.mapBuffers[activePath]!,
                  xml,
                  xmlError: checkOk ? null : xmlError,
                  parsed: mapRes?.ok ? mapRes.parsed : undefined,
                },
              }
            : s.mapBuffers,
      }));

      if (isMap && get().activeRootMapPath) {
        // P3: only a changed `<mapref>` target set re-walks the closure, debounced 250ms —
        // ordinary `topicref`/navtitle keystrokes no longer rebuild the whole tree.
        const prevParsed = state.mapBuffers[activePath]?.parsed;
        if (mapRefTargetsChanged(activePath, prevParsed, mapRes?.ok ? mapRes.parsed : undefined)) {
          runtime.scheduleMapTreeReload(get().activeRootMapPath!, 250);
        }
      }

      if (state.workspaceMode === 'memory') {
        // Maps and DITAVALs drive the keyspace, the Problems panel and the bookmap repair offer, so
        // the semantics/diagnostics refresh must also run for a mid-keystroke malformed buffer —
        // otherwise an XML syntax error typed into a `.ditamap` never surfaces reactively.
        if (isMap || active?.kind === 'ditaval') {
          runtime.scheduleSemanticsRefresh();
        } else if (active?.kind === 'topic') {
          runtime.scheduleOverlayRefresh(activePath, xml);
        }
      } else if (active?.kind === 'topic') {
        runtime.scheduleOverlayRefresh(activePath, xml);
      }
    },

    applyAiPatchedXml(filePath, xml, options) {
      const state = get();
      const tab = state.openTabs.find((t) => t.path === filePath);
      if (!tab) return false;

      const check = checkXmlWellFormed(xml, { position: false });
      const nextTitle = check.ok
        ? (extractDitaDocumentTitleFromDocument(check.parsed.document) ?? tab.fileName)
        : tab.title;
      // P3: AI-patched map XML re-syncs the buffer's parsed cache with its own single parse.
      const aiMapRes = state.mapBuffers[filePath] ? tryParseDitaMap(xml) : null;
      set((s) => ({
        openTabs: s.openTabs.map((t) =>
          t.path === filePath
            ? {
                ...t,
                xml,
                title: nextTitle,
                xmlError: check.ok ? null : check.error,
                switchBlockedReason: check.ok ? null : t.switchBlockedReason,
                visualReloadToken:
                  check.ok &&
                  !options?.skipVisualReload &&
                  s.activeTabPath === filePath &&
                  t.mode === 'visual'
                    ? t.visualReloadToken + 1
                    : t.visualReloadToken,
              }
            : t,
        ),
        topicTitles:
          check.ok && tab.kind === 'topic'
            ? { ...s.topicTitles, [filePath]: nextTitle }
            : s.topicTitles,
        ...nextActiveDitaval(s, filePath, xml),
        mapBuffers:
          s.mapBuffers[filePath]
            ? {
                ...s.mapBuffers,
                [filePath]: {
                  ...s.mapBuffers[filePath]!,
                  xml,
                  xmlError: aiMapRes ? (aiMapRes.ok ? null : aiMapRes.error) : (check.ok ? null : check.error),
                  parsed: aiMapRes?.ok ? aiMapRes.parsed : undefined,
                },
              }
            : s.mapBuffers,
      }));

      cancelOverlayRefresh(filePath);
      if (state.workspaceMode === 'memory') {
        updateMemoryIndexFile(filePath, xml);
      }
      if (tab.kind === 'topic') {
        if (state.workspaceMode === 'memory' || state.activeTabPath !== filePath) {
          void get().refreshDocumentOverlay(filePath, xml);
        } else {
          runtime.scheduleOverlayRefresh(filePath, xml);
        }
      }
      return true;
    },

    setTagDisplayMode(tagDisplayMode, scope, options) {
      // Read-only review surfaces (e.g. the bilingual review page) pass `silent` so a toggle never
      // overwrites the editor status bar with a message the user did not trigger there.
      const labelMap: Record<TagDisplayMode, string> | null = options?.silent
        ? null
        : {
            none: t('status.tags.none'),
            tags: t('status.tags.tags'),
            full: t('status.tags.full'),
          };
      if (scope === 'readOnly' || scope === undefined) {
        persistTagDisplayMode(TAG_DISPLAY_MODE_STORAGE_KEYS.readOnly, tagDisplayMode);
      }
      if (scope === 'edit' || scope === undefined) {
        persistTagDisplayMode(TAG_DISPLAY_MODE_STORAGE_KEYS.edit, tagDisplayMode);
      }
      // Legacy callers (and the read-only confirmation chip) read `tagDisplayMode` directly, so it
      // mirrors whichever slot was just written; with no scope both slots move together.
      set({
        tagDisplayMode,
        ...(scope === 'readOnly'
          ? { readOnlyTagDisplayMode: tagDisplayMode }
          : scope === 'edit'
            ? { editTagDisplayMode: tagDisplayMode }
            : { readOnlyTagDisplayMode: tagDisplayMode, editTagDisplayMode: tagDisplayMode }),
        ...(labelMap ? { statusMessage: labelMap[tagDisplayMode] } : {}),
      });
    },

    setTaskModelSetting(taskModelSetting) {
      // Mirror into the React-free helper so commands, block transforms, the Source linter and
      // XML autocomplete switch variant immediately (same pattern as the locale helpers).
      setTaskContentModelSetting(taskModelSetting);
      const labelMap: Record<TaskContentModelSetting, string> = {
        auto: t('status.taskModel.auto'),
        strict: t('status.taskModel.strict'),
        general: t('status.taskModel.general'),
      };
      set({ taskModelSetting, statusMessage: labelMap[taskModelSetting] });
    },


  } satisfies Partial<EditorWorkbenchState>;
}
