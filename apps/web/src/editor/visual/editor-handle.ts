import type { RefObject } from 'react';
import type { Command, EditorState } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { undo, redo } from 'prosemirror-history';
import type { EditorView } from 'prosemirror-view';
import { xmlToPmDoc, getPmNodeTagName, type RawAttrs } from '@dita/core';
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

function announce(
  deps: Pick<VisualEditorHandleDeps, 'onAnnounceRef'>,
  key: MessageKey,
  vars?: Record<string, string>,
): void {
  deps.onAnnounceRef.current?.(translate(getCurrentLocale(), key, vars));
}

/** Resolve an element-index path (from the document root) to a ProseMirror position. */
function resolveElementPath(doc: PMNode, elementPath: number[]): number | null {
  if (elementPath.length === 0) return null;
  let basePos = -1;
  let node: PMNode = doc;
  for (const wanted of elementPath) {
    if (!Number.isInteger(wanted) || wanted < 0) return null;
    let elementIndex = 0;
    let offset = 0;
    let found = false;
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      if (elementIndex === wanted) {
        basePos += 1 + offset;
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
  return basePos;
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
  };
}
