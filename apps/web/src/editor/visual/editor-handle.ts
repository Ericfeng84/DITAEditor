import type { RefObject } from 'react';
import type { Command, EditorState, Transaction } from 'prosemirror-state';
import { TextSelection } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { undo, redo } from 'prosemirror-history';
import type { EditorView } from 'prosemirror-view';
import { xmlToPmDoc, getPmNodeTagName, extractReviewAnchorFromPmSelection, resolveReviewAnchorInPmDoc, type RawAttrs, type ReviewAnchor } from '@dita/core';
import { getCurrentLocale, translate } from '../../i18n/index.js';
import type { OutlineDropPlacement } from '../outline/outline-dnd.js';
import {
  deleteDitaNodeAtPos,
  insertBlockDitaElement,
  insertBlockDitaElementAtPos,
  insertReuseElementAtPos,
  insertReuseReferenceAtPos,
  moveDitaNodeByOutline,
  moveDitaNodeSibling,
  replaceBlockWithReuseAtPos,
  selectNodeAtPos,
  toggleInlineDitaElement,
  updateImageNode,
  updateNodeRawAttr,
  type ImageUpdatePayload,
  type ReuseAttrName,
} from './commands';
import { DITA_DECORATIONS_KEY } from './decorations';
import { closeVisualFind, openVisualFind } from './find-plugin.js';
import type { ConrefDragPayload } from './conref-drag.js';
import { findLegalAncestorDepthForBlock, isInlineTagAllowedAtSelection } from './selection-info';
import {
  acceptAllReviewChanges,
  buildOxyCommentTransaction,
  buildTrackedEdit,
  removeInsertPairWithContent,
  removeReviewPiById,
  rejectAllReviewChanges,
  restoreDeleteContent,
  scanReviewPis,
} from './track-changes-plugin.js';
import { useReviewStore } from '../../store/review-store.js';
import { useGitStore } from '../../store/git-store.js';
import {
  addTableColumn,
  addTableRow,
  deleteTableColumn,
  deleteTableRow,
  mergeCalsCellDown,
  mergeCalsCellRight,
  splitCalsCell,
} from './table-commands';

export type TableAction =
  | 'addRowBefore'
  | 'addRowAfter'
  | 'deleteRow'
  | 'addColBefore'
  | 'addColAfter'
  | 'deleteCol'
  | 'mergeRight'
  | 'mergeDown'
  | 'splitCell';

export interface VisualEditorHandle {
  runCommand: (cmd: Command) => boolean;
  undo: () => void;
  redo: () => void;
  toggleInline: (tag: string, attrs?: RawAttrs, defaultText?: string) => boolean;
  insertBlock: (tag: string, containerDepth?: number, attrs?: RawAttrs) => boolean;
  insertBlockAtPos: (tag: string, insertPos: number, attrs?: RawAttrs) => boolean;
  /**
   * Insert a conref/conkeyref element at viewport coordinates (reuse-panel pointer-drop fallback).
   * Returns false when the point is not over the canvas or no container accepts the element.
   */
  insertReuseAtPoint: (
    clientX: number,
    clientY: number,
    payload: ConrefDragPayload,
  ) => boolean;
  /**
   * Insert an empty `conref` / `conkeyref` element at an explicit document offset — the `/` insert
   * menu and the reusable-snippet dialog both target a pinned position instead of the live cursor.
   * Returns false when no container at that offset accepts the element.
   */
  insertReuseAtPos: (
    tagName: string,
    insertPos: number,
    attrName: ReuseAttrName,
    value: string,
  ) => boolean;
  /**
   * Replace one block with an empty reuse reference in a single transaction (one undo restores the
   * original block). Profiling attributes survive; `@id` and the opposite reuse attribute do not.
   */
  replaceBlockWithReuse: (blockPos: number, attrName: ReuseAttrName, value: string) => boolean;
  updateAttr: (nodePos: number, attrName: string, value: string | null) => void;
  /**
   * Update an `<image>`'s `href` / `keyref` / `<alt>` in one transaction (image-edit dialog
   * confirm). Never touches `@placement`; keeps the pinned breadcrumb so the AttributesPanel
   * edit button does not clear the pinned image.
   */
  updateImage: (nodePos: number, payload: ImageUpdatePayload) => boolean;
  deleteNode: (nodePos: number) => void;
  moveNode: (nodePos: number, direction: 'up' | 'down') => void;
  /** Select + scroll a node into view (document outline click), with a short highlight flash. */
  locateNode: (nodePos: number) => void;
  /**
   * Open the in-document find bar (`Mod-f` / `Mod-h`). `replace` also reveals the replace row and
   * `query` pre-fills the field (the visual editor pre-fills the current single-line selection).
   */
  openFind: (options?: { replace?: boolean; query?: string }) => void;
  /** Close the find bar and hand the keyboard back to the document. */
  closeFind: () => void;
  /**
   * Select + scroll the element addressed by `elementPath` (indices of *element* children starting
   * at the document root, so `[0, 1]` is the second element child of the topic). Returns false when
   * the path no longer resolves — the Search / Where-Used jump contract of Phase 23 Stage 3B.
   */
  locateByElementPath: (elementPath: number[]) => boolean;
  /** Move a node from the document outline. Returns false when DITA 1.3 forbids the drop. */
  moveOutlineNode: (
    sourcePos: number,
    targetPos: number,
    placement: OutlineDropPlacement,
  ) => boolean;
  selectNode: (nodePos: number, pinInspector?: boolean) => void;
  runTableAction: (action: TableAction) => boolean;
  openInsertMenuAtElement: (anchorEl: HTMLElement) => void;
  getCurrentPmState: () => EditorState | null;
  /** Replace the whole document in one undoable transaction (AI proposal apply). */
  replaceDocumentXml: (nextXml: string) => boolean;
  canInsertBlock: (tag: string) => boolean;
  canInsertInline: (tag: string) => boolean;
  /** Select + flash a resolved review range (sidebar card click in the visual editor). */
  locateReviewRange: (from: number, to: number) => boolean;
  /**
   * Locate a SME thread by its full anchor: re-resolves the quote against the live document so a
   * sidebar click never has to fall back to XML Source mode. Returns false when orphaned.
   */
  locateReviewAnchor: (anchor: ReviewAnchor) => boolean;
  /** Locate an Oxygen review PI (tracked change pair or XML comment pair) by its id. */
  locateReviewPiById: (id: string) => boolean;
  /** Accept one tracked change: insertions keep their text, deletions disappear. */
  acceptTrackedChangeById: (id: string) => boolean;
  /** Reject one tracked change: insertions disappear, deletions come back. */
  rejectTrackedChangeById: (id: string) => boolean;
  acceptAllTrackedChangesInDoc: () => boolean;
  rejectAllTrackedChangesInDoc: () => boolean;
  /**
   * Apply an SME suggested replacement. Tracks the change when Track Changes is on, replaces
   * directly otherwise; always exactly one undoable transaction.
   */
  applyReviewSuggestion: (anchor: ReviewAnchor, suggestedText: string) => boolean;
  /** Wrap `[from, to)` in an Oxygen `<?oxy_comment_start?>` / `<?oxy_comment_end?>` pair. */
  insertXmlOxyComment: (from: number, to: number, comment: string) => boolean;
  /**
   * Anchor + quote for the current selection (comment composer from the bubble toolbar).
   *
   * `fallbackToBlock` lets the Review tab's "Comment current block" create a thread from a
   * collapsed caret: the enclosing text block becomes the quote instead of refusing the action.
   */
  captureCurrentSelectionAnchor: (options?: {
    fallbackToBlock?: boolean;
  }) => { anchor: ReviewAnchor; selectedText: string } | null;
}

/** Everything the imperative editor handle needs from the owning component's closure. */
export interface VisualEditorHandleDeps {
  viewRef: RefObject<EditorView | null>;
  pinnedPosRef: RefObject<number | null>;
  slashPosRef: RefObject<number | null>;
  onAnnounceRef: RefObject<((msg: string) => void) | undefined>;
  emitSnapshot: (state: EditorState) => void;
  setGapInsertContext: (value: null) => void;
  setInsertMenuAnchor: (anchor: { top: number; left: number }) => void;
  setInsertIsSlash: (value: boolean) => void;
  setInsertMenuOpen: (value: boolean) => void;
}

/**
 * Quote the text block holding the caret. Used by "Comment current block" so a reviewer can
 * annotate a paragraph without selecting it first.
 */
function captureBlockAnchorAt(state: EditorState): {
  anchor: ReviewAnchor;
  selectedText: string;
} | null {
  const $from = state.selection.$from;
  let depth = $from.depth;
  while (depth > 0 && !$from.node(depth).isTextblock) depth -= 1;
  if (depth === 0) return null;
  const block = $from.node(depth);
  const start = $from.before(depth) + 1;
  const end = start + block.content.size;
  const selectedText = block.textBetween(0, block.content.size, ' ');
  return {
    anchor: extractReviewAnchorFromPmSelection(state.doc, start, Math.max(end, start)),
    selectedText,
  };
}

const TABLE_ACTIONS: Record<TableAction, Command> = {
  addRowBefore: addTableRow('before'),
  addRowAfter: addTableRow('after'),
  deleteRow: deleteTableRow,
  addColBefore: addTableColumn('before'),
  addColAfter: addTableColumn('after'),
  deleteCol: deleteTableColumn,
  mergeRight: mergeCalsCellRight,
  mergeDown: mergeCalsCellDown,
  splitCell: splitCalsCell,
};

type MessageKey = Parameters<typeof translate>[1];

/** Short highlight + smooth centering on the block that owns a review range (sidebar jump). */
function flashReviewRange(view: EditorView, pos: number): void {
  let dom: Node | null = null;
  try {
    dom = view.domAtPos(pos).node;
  } catch {
    dom = null;
  }
  const el =
    dom instanceof HTMLElement ? dom : dom && 'parentElement' in dom ? dom.parentElement : null;
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('dita-review-locate-flash');
  window.setTimeout(() => el.classList.remove('dita-review-locate-flash'), 900);
}

/** Best DOM element for a ProseMirror position, used by the review locators. */
function domElementAtPos(view: EditorView, pos: number): HTMLElement | null {
  let dom: Node | null = null;
  try {
    dom = view.domAtPos(pos).node;
  } catch {
    return null;
  }
  const el =
    dom instanceof HTMLElement ? dom : dom && 'parentElement' in dom ? dom.parentElement : null;
  return el ?? null;
}

function announce(
  deps: Pick<VisualEditorHandleDeps, 'onAnnounceRef'>,
  key: MessageKey,
  vars?: Record<string, string>,
): void {
  deps.onAnnounceRef.current?.(translate(getCurrentLocale(), key, vars));
}

/**
 * Resolve an element-index path to a ProseMirror position.
 *
 * The path convention is `@dita/core`'s `resolvePmElementPath()`: indices of *element* children
 * starting **inside** the root DITA element (depth 1), so `[0]` is `<title>`, not `<concept>`.
 * The walk therefore starts at `doc.firstChild`; starting at `doc` shifted every index by one and
 * made every XML-derived path dangle.
 */
function resolveElementPath(doc: PMNode, elementPath: number[]): number | null {
  const root = doc.firstChild;
  if (!root || root.isText) return null;
  if (elementPath.length === 0) return null;

  let nodeStart = 0;
  let node: PMNode = root;
  for (const wanted of elementPath) {
    if (!Number.isInteger(wanted) || wanted < 0) return null;
    let elementIndex = 0;
    let offset = 0;
    let found = false;
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (elementIndex === wanted) {
        nodeStart += 1 + offset;
        node = child;
        found = true;
        break;
      }
      // Text nodes (block-level whitespace wrappers) are not addressable DITA elements.
      if (!child.isText) elementIndex += 1;
      offset += child.nodeSize;
    }
    if (!found) return null;
  }
  return nodeStart;
}

/** Build the imperative handle exposed through `ref` by `<VisualEditor>`. */
export function createVisualEditorHandle(deps: VisualEditorHandleDeps): VisualEditorHandle {
  const { viewRef, pinnedPosRef, slashPosRef, emitSnapshot } = deps;

  const applyCommand = (cmd: Command, announceKey?: MessageKey, vars?: Record<string, string>) => {
    const view = viewRef.current;
    if (!view) return false;
    const ok = cmd(view.state, view.dispatch, view);
    if (ok) {
      view.focus();
      if (announceKey) announce(deps, announceKey, vars);
    }
    return ok;
  };

  /** Select a node, pin the inspector breadcrumb and flash-scroll it (`locateNode` contract). */
  const selectAndFlash = (nodePos: number) => {
    const view = viewRef.current;
    if (!view) return;
    pinnedPosRef.current = nodePos;
    selectNodeAtPos(nodePos)(view.state, (tr) => {
      tr.setMeta('keepPinnedCrumb', true);
      tr.setMeta(DITA_DECORATIONS_KEY, { activeNodePos: nodePos });
      view.dispatch(tr);
    });
    view.focus();
    emitSnapshot(view.state);

    const dom = view.nodeDOM(nodePos);
    if (!(dom instanceof HTMLElement)) return;
    dom.scrollIntoView({ behavior: 'smooth', block: 'center' });
    dom.classList.add('dita-outline-locate-flash');
    window.setTimeout(() => {
      dom.classList.remove('dita-outline-locate-flash');
    }, 900);
  };

  return {
    runCommand(cmd) {
      const view = viewRef.current;
      if (!view) return false;
      const ok = cmd(view.state, view.dispatch, view);
      if (ok) view.focus();
      return ok;
    },
    undo() {
      const view = viewRef.current;
      if (!view) return;
      if (undo(view.state, view.dispatch)) {
        view.focus();
        announce(deps, 'visual.announce.undo');
      }
    },
    redo() {
      const view = viewRef.current;
      if (!view) return;
      if (redo(view.state, view.dispatch)) {
        view.focus();
        announce(deps, 'visual.announce.redo');
      }
    },
    toggleInline(tag, attrs = [], defaultText) {
      return applyCommand(
        toggleInlineDitaElement(tag, attrs, defaultText),
        'visual.announce.inlineApplied',
        { tag },
      );
    },
    insertBlock(tag, containerDepth, attrs = []) {
      return applyCommand(
        insertBlockDitaElement(tag, containerDepth, attrs),
        'visual.announce.blockInserted',
        { tag },
      );
    },
    insertBlockAtPos(tag, insertPos, attrs = []) {
      return applyCommand(
        insertBlockDitaElementAtPos(tag, insertPos, attrs),
        'visual.announce.blockInserted',
        { tag },
      );
    },
    insertReuseAtPoint(clientX, clientY, payload) {
      const view = viewRef.current;
      if (!view) return false;
      const coords = view.posAtCoords({ left: clientX, top: clientY });
      if (!coords) return false;
      const attrs: RawAttrs = [
        { name: payload.attrName, value: payload.value, namespaceURI: null },
      ];
      const ok = insertReuseElementAtPos(payload.tagName, coords.pos, attrs)(
        view.state,
        view.dispatch,
        view,
      );
      if (ok) view.focus();
      announce(
        deps,
        ok ? 'visual.announce.conrefDropped' : 'visual.announce.conrefDropBlocked',
        { tag: payload.tagName },
      );
      return ok;
    },
    insertReuseAtPos(tagName, insertPos, attrName, value) {
      const ok = applyCommand(insertReuseReferenceAtPos(tagName, insertPos, attrName, value));
      announce(
        deps,
        ok ? 'visual.announce.reuseReferenceInserted' : 'visual.announce.reuseReferenceBlocked',
        { tag: tagName },
      );
      return ok;
    },
    replaceBlockWithReuse(blockPos, attrName, value) {
      const view = viewRef.current;
      if (!view) return false;
      const node = view.state.doc.nodeAt(blockPos);
      const tagName = node ? (getPmNodeTagName(node) ?? '') : '';
      const ok = applyCommand(replaceBlockWithReuseAtPos(blockPos, attrName, value));
      if (ok) {
        pinnedPosRef.current = null;
        announce(deps, 'visual.announce.reuseBlockReplaced', { tag: tagName });
      } else {
        announce(deps, 'visual.announce.reuseReplaceBlocked');
      }
      return ok;
    },
    updateAttr(nodePos, attrName, value) {
      const view = viewRef.current;
      if (!view) return;
      const keepPinned = pinnedPosRef.current;
      const ok = updateNodeRawAttr(nodePos, attrName, value)(view.state, (tr) => {
        tr.setMeta('keepPinnedCrumb', true);
        view.dispatch(tr);
      });
      if (ok && keepPinned !== null) {
        pinnedPosRef.current = keepPinned;
        emitSnapshot(view.state);
      }
    },
    updateImage(nodePos, payload) {
      const view = viewRef.current;
      if (!view) return false;
      const keepPinned = pinnedPosRef.current;
      const ok = updateImageNode(nodePos, payload)(view.state, (tr) => {
        tr.setMeta('keepPinnedCrumb', true);
        view.dispatch(tr);
      });
      if (ok) {
        if (keepPinned !== null) pinnedPosRef.current = keepPinned;
        view.focus();
        emitSnapshot(view.state);
      }
      return ok;
    },
    deleteNode(nodePos) {
      const view = viewRef.current;
      if (!view) return;
      pinnedPosRef.current = null;
      applyCommand(deleteDitaNodeAtPos(nodePos), 'visual.announce.deletedElement');
    },
    moveNode(nodePos, direction) {
      const view = viewRef.current;
      if (!view) return;
      pinnedPosRef.current = null;
      applyCommand(
        moveDitaNodeSibling(nodePos, direction),
        direction === 'up' ? 'visual.announce.movedUp' : 'visual.announce.movedDown',
      );
    },
    selectNode(nodePos, pinInspector = true) {
      const view = viewRef.current;
      if (!view) return;
      pinnedPosRef.current = pinInspector ? nodePos : null;
      selectNodeAtPos(nodePos)(view.state, (tr) => {
        tr.setMeta('keepPinnedCrumb', pinInspector);
        tr.setMeta(DITA_DECORATIONS_KEY, { activeNodePos: nodePos });
        view.dispatch(tr);
      });
      view.focus();
      emitSnapshot(view.state);
    },
    locateNode(nodePos) {
      const view = viewRef.current;
      if (!view) return;
      if (!view.state.doc.nodeAt(nodePos)) return;
      selectAndFlash(nodePos);
    },
    openFind(options = {}) {
      const view = viewRef.current;
      if (!view) return;
      openVisualFind(view, options);
    },
    closeFind() {
      const view = viewRef.current;
      if (!view) return;
      closeVisualFind(view);
      view.focus();
    },
    locateByElementPath(elementPath) {
      const view = viewRef.current;
      if (!view) return false;
      const nodePos = resolveElementPath(view.state.doc, elementPath);
      if (nodePos === null || !view.state.doc.nodeAt(nodePos)) return false;
      selectAndFlash(nodePos);
      return true;
    },
    moveOutlineNode(sourcePos, targetPos, placement) {
      const view = viewRef.current;
      if (!view) return false;
      const node = view.state.doc.nodeAt(sourcePos);
      const tag = node ? (getPmNodeTagName(node) ?? '') : '';
      const ok = moveDitaNodeByOutline(sourcePos, targetPos, placement)(
        view.state,
        view.dispatch,
        view,
      );
      if (ok) {
        view.focus();
        emitSnapshot(view.state);
        announce(deps, 'visual.announce.movedBlock', { tag });
      }
      return ok;
    },
    runTableAction(action) {
      const view = viewRef.current;
      if (!view) return false;
      const ok = TABLE_ACTIONS[action](view.state, view.dispatch);
      if (ok) {
        view.focus();
        announce(deps, 'visual.announce.tableUpdated');
      } else {
        announce(deps, 'visual.announce.tableBlocked');
      }
      return ok;
    },
    openInsertMenuAtElement(anchorEl) {
      slashPosRef.current = null;
      deps.setGapInsertContext(null);
      const rect = anchorEl.getBoundingClientRect();
      deps.setInsertMenuAnchor({ top: rect.bottom + 6, left: rect.left });
      deps.setInsertIsSlash(false);
      deps.setInsertMenuOpen(true);
    },
    getCurrentPmState() {
      return viewRef.current?.state ?? null;
    },
    replaceDocumentXml(nextXml) {
      const view = viewRef.current;
      if (!view) return false;
      try {
        const { pmDoc } = xmlToPmDoc(nextXml);
        const tr = view.state.tr;
        tr.replaceWith(0, view.state.doc.content.size, pmDoc.content);
        for (const [key, value] of Object.entries(pmDoc.attrs)) {
          tr.setDocAttribute(key, value);
        }
        view.dispatch(tr);
        view.focus();
        return true;
      } catch {
        return false;
      }
    },
    canInsertBlock(tag) {
      const view = viewRef.current;
      if (!view) return false;
      return findLegalAncestorDepthForBlock(view.state, tag) !== null;
    },
    canInsertInline(tag) {
      const view = viewRef.current;
      if (!view) return false;
      return isInlineTagAllowedAtSelection(view.state, tag);
    },
    locateReviewRange(from, to) {
      const view = viewRef.current;
      if (!view) return false;
      const size = view.state.doc.content.size;
      const safeFrom = Math.max(0, Math.min(from, size));
      const safeTo = Math.max(safeFrom, Math.min(to, size));
      const tr = view.state.tr
        .setSelection(TextSelection.create(view.state.doc, safeFrom, safeTo))
        .scrollIntoView();
      view.dispatch(tr);
      flashReviewRange(view, safeFrom);
      return true;
    },
    locateReviewAnchor(anchor) {
      const view = viewRef.current;
      if (!view) return false;
      const resolved = resolveReviewAnchorInPmDoc(view.state.doc, anchor);
      if (!resolved.matched || resolved.pmFrom === undefined || resolved.pmTo === undefined) {
        return false;
      }
      const from = resolved.pmFrom;
      const to = resolved.pmTo;
      const size = view.state.doc.content.size;
      const safeFrom = Math.max(0, Math.min(from, size));
      const safeTo = Math.max(safeFrom, Math.min(to, size));
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, safeFrom, safeTo))
          .scrollIntoView(),
      );
      const el = domElementAtPos(view, safeFrom);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('dita-review-locate-flash');
        window.setTimeout(() => el.classList.remove('dita-review-locate-flash'), 1200);
      }
      return true;
    },
    locateReviewPiById(id) {
      const view = viewRef.current;
      if (!view) return false;
      const { insertPairs, commentPairs, deletes } = scanReviewPis(view.state.doc);
      const idPos =
        insertPairs.find((pair) => pair.id === id)?.startPos ??
        commentPairs.find((pair) => pair.id === id)?.startPos ??
        deletes.find((entry) => entry.id === id)?.pos;
      if (idPos === undefined) return false;
      const el = domElementAtPos(view, idPos);
      if (!el) return false;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('dita-review-locate-flash');
      window.setTimeout(() => el.classList.remove('dita-review-locate-flash'), 1200);
      return true;
    },
    acceptTrackedChangeById(id) {
      const view = viewRef.current;
      if (!view) return false;
      const tr = removeReviewPiById(view.state, id);
      if (!tr) return false;
      pinnedPosRef.current = null;
      view.dispatch(tr);
      emitSnapshot(view.state);
      return true;
    },
    rejectTrackedChangeById(id) {
      const view = viewRef.current;
      if (!view) return false;
      const isInsert = scanReviewPis(view.state.doc).insertPairs.some((pair) => pair.id === id);
      const tr = isInsert
        ? removeInsertPairWithContent(view.state, id)
        : restoreDeleteContent(view.state, id);
      if (!tr) return false;
      pinnedPosRef.current = null;
      view.dispatch(tr);
      emitSnapshot(view.state);
      return true;
    },
    acceptAllTrackedChangesInDoc() {
      const view = viewRef.current;
      if (!view) return false;
      const tr = acceptAllReviewChanges(view.state);
      if (!tr) return false;
      pinnedPosRef.current = null;
      view.dispatch(tr);
      emitSnapshot(view.state);
      return true;
    },
    rejectAllTrackedChangesInDoc() {
      const view = viewRef.current;
      if (!view) return false;
      const tr = rejectAllReviewChanges(view.state);
      if (!tr) return false;
      pinnedPosRef.current = null;
      view.dispatch(tr);
      emitSnapshot(view.state);
      return true;
    },
    applyReviewSuggestion(anchor, suggestedText) {
      const view = viewRef.current;
      if (!view) return false;
      const state = view.state;
      const resolved = resolveReviewAnchorInPmDoc(state.doc, anchor);
      if (!resolved.matched || resolved.pmFrom === undefined || resolved.pmTo === undefined) {
        return false;
      }
      const author = useGitStore.getState().currentUser?.displayName ?? '';
      const review = useReviewStore.getState();
      const tracking = review.trackChangesEnabled && review.displayMode === 'all';
      let tr: Transaction | null;
      if (tracking) {
        tr = buildTrackedEdit(state, resolved.pmFrom, resolved.pmTo, suggestedText, { author });
      } else {
        try {
          tr = state.tr.insertText(suggestedText, resolved.pmFrom, resolved.pmTo);
        } catch {
          tr = null;
        }
      }
      if (!tr) return false;
      view.dispatch(tr);
      view.focus();
      emitSnapshot(view.state);
      return true;
    },
    insertXmlOxyComment(from, to, comment) {
      const view = viewRef.current;
      if (!view) return false;
      const author = useGitStore.getState().currentUser?.displayName ?? '';
      const tr = buildOxyCommentTransaction(view.state, from, to, comment, author);
      if (!tr) return false;
      view.dispatch(tr);
      emitSnapshot(view.state);
      return true;
    },
    captureCurrentSelectionAnchor(options) {
      const view = viewRef.current;
      if (!view) return null;
      const { from, to } = view.state.selection;
      if (to <= from) {
        if (!options?.fallbackToBlock) return null;
        return captureBlockAnchorAt(view.state);
      }
      const selectedText = view.state.doc.textBetween(from, to, ' ');
      if (!selectedText.trim()) return null;
      return {
        anchor: extractReviewAnchorFromPmSelection(view.state.doc, from, to),
        selectedText,
      };
    },
  };
}
