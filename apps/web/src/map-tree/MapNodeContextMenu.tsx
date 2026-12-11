import { useCallback, useEffect, useRef } from 'react';
import {
  canMapNodeAcceptChild,
  getAllowedMapChildTags,
  getInsertableMapChildTags,
  isMapEmptyElement,
  type DitaMapKind,
} from '@dita/core';
import {
  BookOpen,
  Code2,
  FilePlus2,
  FileUp,
  FolderPlus,
  Layers,
  Link2,
  Lock,
  LockKeyhole,
  LockOpen,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { CompositeMapTreeNode } from './map-tree-utils';
import type { FileLock } from '../services/git-api';
import type { IdentityRole } from '../services/identity-api';
import { resolveFileEditability } from '../services/lock-helpers';
import { useI18n } from '../i18n/index.js';
import { INSERTABLE_MAP_CHILD_TAGS, localizedMapTagLabel } from './map-tag-labels';

export interface MapNodeMenuTarget {
  node: CompositeMapTreeNode;
  x: number;
  y: number;
  openedByKeyboard: boolean;
  restoreEl: HTMLElement | null;
}

export interface MapNodeContextMenuProps {
  target: MapNodeMenuTarget | null;
  onClose: () => void;
  onOpenTarget: (node: CompositeMapTreeNode) => void;
  onViewSource: (node: CompositeMapTreeNode) => void;
  onCreateChildTopic: (node: CompositeMapTreeNode) => void;
  onMountExisting: (node: CompositeMapTreeNode) => void;
  /** Omitted when the caller may not write (viewer / offline demo). */
  onImportTopics?: (node: CompositeMapTreeNode) => void;
  onInsertStructure: (node: CompositeMapTreeNode, tagName: string) => void;
  /**
   * Phase 25 Stage 3 — root map kind, so the "Add child" list follows the OASIS content model of a
   * `<bookmap>` instead of the flat `<map>` one. Defaults to `'map'`.
   */
  mapKind?: DitaMapKind;
  /** The map that actually owns the targeted node (`<map>` vs `<bookmap>`), overriding `mapKind`. */
  ownerMapKind?: DitaMapKind;
  /**
   * XML of the map that owns the targeted node. When supplied, child-insertion items are filtered by
   * `getInsertableMapChildTags()`, so cardinality (`frontmatter?`, `backmatter?`) and the exclusive
   * `(appendices | appendix*)` slot are enforced in the menu as well.
   */
  ownerMapXml?: string;
  onInspectNode: (node: CompositeMapTreeNode) => void;
  onRemoveNode: (node: CompositeMapTreeNode) => void;
  /** Phase 23: Where-Used for the node's resolved local file (omitted for read-only hosts). */
  onShowWhereUsed?: (filePath: string) => void;
  /** Phase 23: safe file rename with preview + reference updates (admin/writer only). */
  onSafeRenameFile?: (filePath: string) => void;
  /**
   * Phase 17 — a `mapref` is a file of its own, so a sub-map can be checked out / checked in from
   * the tree without first making it the root map. Omitted (offline demo, read-only hosts) leaves
   * the menu untouched.
   */
  locks?: readonly FileLock[];
  currentUserId?: string | null;
  /** Needed for `canForceUnlock`: the helper only grants it to an admin. */
  currentUserRole?: IdentityRole | null;
  dirtyPaths?: ReadonlySet<string>;
  lockBusy?: boolean;
  onCheckoutSubmap?: (mapPath: string) => void;
  onCheckinSubmap?: (mapPath: string) => void;
  onCancelSubmapCheckout?: (mapPath: string) => void;
  onReleaseSubmapLock?: (mapPath: string) => void;
  onForceUnlockSubmap?: (mapPath: string) => void;
}

/**
 * Accessible context menu for Map Tree nodes following `modern-web-guidance` `menu`:
 * - Zero-size `position: fixed` anchor placeholder placed immediately before `[popover="auto"]`
 * - Opened via `showPopover({ source })` so CSS Anchor Positioning (`position-area`) works natively,
 *   with `@supports not (position-area: block-end)` viewport-clamped fallback coordinates
 * - Nested `<div focusgroup="menu nomemory">` with `<hr>` native separators
 * - `role="menu"` / `role="menuitem"` & arrow-key roving fallback ONLY when native `focusgroup` is missing
 */
export function MapNodeContextMenu({
  target,
  onClose,
  onOpenTarget,
  onViewSource,
  onCreateChildTopic,
  onMountExisting,
  onImportTopics,
  onInsertStructure,
  mapKind = 'map',
  ownerMapKind,
  ownerMapXml,
  onInspectNode,
  onRemoveNode,
  onShowWhereUsed,
  onSafeRenameFile,
  locks,
  currentUserId = null,
  currentUserRole = null,
  dirtyPaths,
  lockBusy = false,
  onCheckoutSubmap,
  onCheckinSubmap,
  onCancelSubmapCheckout,
  onReleaseSubmapLock,
  onForceUnlockSubmap,
}: MapNodeContextMenuProps) {
  const { t } = useI18n();
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const targetRef = useRef<MapNodeMenuTarget | null>(target);
  targetRef.current = target;

  const getEnabledMenuItems = useCallback(() => {
    const menu = menuRef.current;
    if (!menu) return [];
    return Array.from(menu.querySelectorAll<HTMLButtonElement>('button')).filter(
      (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true',
    );
  }, []);

  const hideMenuAndRestore = useCallback(
    (fromPointer: boolean) => {
      const pop = popoverRef.current;
      const restore = targetRef.current?.restoreEl;
      try {
        if (pop && typeof pop.hidePopover === 'function' && pop.matches(':popover-open')) {
          pop.hidePopover();
        }
      } catch {
        // fallback below
      }
      if (restore && typeof restore.focus === 'function') {
        try {
          restore.focus({ focusVisible: !fromPointer } as FocusOptions);
        } catch {
          restore.focus();
        }
      }
      onClose();
    },
    [onClose],
  );

  // Position fallback when CSS Anchor Positioning (`position-area`) is unsupported
  const applyFallbackViewportPosition = useCallback((x: number, y: number) => {
    const pop = popoverRef.current;
    if (!pop) return;
    if (typeof CSS !== 'undefined' && CSS.supports?.('position-area', 'block-end')) {
      pop.style.left = '';
      pop.style.top = '';
      return;
    }
    const rect = pop.getBoundingClientRect();
    const width = rect.width || 224;
    const height = rect.height || 260;
    const left = Math.max(8, Math.min(x, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - height - 8));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }, []);

  // Open or close the native popover whenever `target` changes
  useEffect(() => {
    const anchor = anchorRef.current;
    const pop = popoverRef.current;
    if (!anchor || !pop) return;

    if (!target) {
      try {
        if (typeof pop.hidePopover === 'function' && pop.matches(':popover-open')) {
          pop.hidePopover();
        }
      } catch {
        // ignore
      }
      return;
    }

    anchor.style.left = `${target.x}px`;
    anchor.style.top = `${target.y}px`;

    try {
      const showPopoverWithSource = pop.showPopover as
        | ((options?: { source?: HTMLElement }) => void)
        | undefined;
      if (typeof showPopoverWithSource === 'function') {
        if (!pop.matches(':popover-open')) {
          showPopoverWithSource.call(pop, { source: anchor });
        }
        applyFallbackViewportPosition(target.x, target.y);
      }
    } catch {
      applyFallbackViewportPosition(target.x, target.y);
    }

    if (target.openedByKeyboard) {
      requestAnimationFrame(() => {
        getEnabledMenuItems()[0]?.focus();
      });
    }
  }, [target, applyFallbackViewportPosition, getEnabledMenuItems]);

  // Listen to native popover `toggle` light-dismiss / Escape close
  useEffect(() => {
    const pop = popoverRef.current;
    if (!pop) return;

    const handleToggle = (ev: Event) => {
      const toggleEv = ev as ToggleEvent;
      if (toggleEv.newState === 'closed' && targetRef.current) {
        onClose();
      } else if (toggleEv.newState === 'open' && targetRef.current) {
        applyFallbackViewportPosition(targetRef.current.x, targetRef.current.y);
      }
    };

    pop.addEventListener('toggle', handleToggle);
    return () => pop.removeEventListener('toggle', handleToggle);
  }, [onClose, applyFallbackViewportPosition]);

  // Fallback keyboard navigation + ARIA menu roles strictly when native `focusgroup` is absent
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;

    const hasFocusGroup = 'focusGroup' in HTMLElement.prototype;
    if (!hasFocusGroup) {
      menu.setAttribute('role', 'menu');
      menu.querySelectorAll('button:not([role])').forEach((btn) => {
        btn.setAttribute('role', 'menuitem');
      });
    }

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        hideMenuAndRestore(false);
        return;
      }
      if (ev.key === 'Tab') {
        hideMenuAndRestore(false);
        return;
      }

      if (hasFocusGroup) return;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return;

      const items = getEnabledMenuItems();
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      let next = 0;
      if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = items.length - 1;
      else if (ev.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
      else if (ev.key === 'ArrowUp') {
        next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      items[next]?.focus({ preventScroll: true });
    };

    menu.addEventListener('keydown', handleKeyDown, true);
    return () => menu.removeEventListener('keydown', handleKeyDown, true);
  }, [target, getEnabledMenuItems, hideMenuAndRestore]);

  const handlePointerMoveItem = (ev: React.PointerEvent<HTMLButtonElement>) => {
    try {
      ev.currentTarget.focus({ focusVisible: false } as FocusOptions);
    } catch {
      ev.currentTarget.focus();
    }
  };

  const runAction = (
    ev: React.MouseEvent<HTMLButtonElement>,
    action: (node: CompositeMapTreeNode) => void,
  ) => {
    const current = target?.node;
    const fromPointer = ev.detail !== 0;
    hideMenuAndRestore(fromPointer);
    if (current) {
      action(current);
    }
  };

  const node = target?.node ?? null;
  // The node's own map decides the content model — a `<topicref>` inside a `<bookmap>` child map
  // must not be judged by a `<map>` root.
  const nodeMapKind = ownerMapKind ?? mapKind;
  const nodeIsEmpty = node ? isMapEmptyElement(node.tagName) : false;
  // Phase 25 Stage 3 — context-aware "Add child" list. A parent without a modelled content model
  // yields no guidance, so the legacy topichead / topicgroup buttons stay in place for it.
  const allowedChildTags = node ? getAllowedMapChildTags(node.tagName, nodeMapKind) : [];
  const insertableCandidates = allowedChildTags.filter((tag) => INSERTABLE_MAP_CHILD_TAGS.has(tag));
  const addChildTags = !node || nodeIsEmpty
    ? []
    : ownerMapXml && !node.isSubmapRef
      ? getInsertableMapChildTags(
          ownerMapXml,
          node.elementPath,
          insertableCandidates.length > 0 ? insertableCandidates : undefined,
        )
      : insertableCandidates;
  const hasChildGuidance = allowedChildTags.length > 0;
  // `<booklists>`, `<appendices>` and every OASIS `EMPTY` tag (`<toc>`, `<indexlist>`, …) accept no
  // `<topicref>`, so the three mount entries are disabled instead of writing invalid XML.
  const canMountTopics =
    node !== null &&
    !nodeIsEmpty &&
    (node.isSubmapRef || canMapNodeAcceptChild(node.tagName, 'topicref', nodeMapKind));
  const canNestChildren =
    node !== null &&
    !nodeIsEmpty &&
    (node.isSubmapRef ||
      ['topicref', 'topichead', 'topicgroup'].includes(node.tagName) ||
      addChildTags.length > 0);

  // Sub-map lock section: only for a `mapref` that actually resolves to a map, and only when the
  // host supplied lock plumbing (API mode).
  const submapPath = node?.isSubmapRef && node.resolvedTargetPath ? node.resolvedTargetPath : null;
  const submapEditability =
    submapPath && locks
      ? resolveFileEditability({
          role: currentUserRole,
          userId: currentUserId,
          filePath: submapPath,
          locks,
        })
      : null;
  const submapDirty = Boolean(submapPath && (dirtyPaths?.has(submapPath) ?? false));
  const submapLockedBy = submapEditability?.lock?.userName ?? submapEditability?.lock?.userId ?? '';
  const showSubmapLock =
    submapPath !== null &&
    submapEditability !== null &&
    (onCheckoutSubmap !== undefined ||
      onCheckinSubmap !== undefined ||
      onCancelSubmapCheckout !== undefined ||
      onReleaseSubmapLock !== undefined ||
      onForceUnlockSubmap !== undefined);
  const submapTarget = (action: ((mapPath: string) => void) | undefined) => (n: CompositeMapTreeNode) => {
    if (n.resolvedTargetPath) action?.(n.resolvedTargetPath);
  };

  return (
    <>
      <div
        ref={anchorRef}
        aria-hidden="true"
        className="dita-ctx-anchor"
      />
      <div
        ref={popoverRef}
        {...({ popover: 'auto' } as Record<string, string>)}
        className="dita-ctx-popover"
      >
        <div
          ref={menuRef}
          {...({ focusgroup: 'menu nomemory' } as Record<string, string>)}
          aria-label={t('mapMenu.aria')}
          className="dita-ctx-menu"
        >
          <button
            type="button"
            disabled={!node?.resolvedTargetPath}
            onPointerMove={handlePointerMoveItem}
            onClick={(ev) => runAction(ev, onOpenTarget)}
          >
            <BookOpen className="dita-ctx-icon text-blue-600" aria-hidden="true" />
            <span>{node?.isSubmapRef ? t('mapMenu.openSubmap') : t('mapMenu.openTopic')}</span>
          </button>
          <button
            type="button"
            onPointerMove={handlePointerMoveItem}
            onClick={(ev) => runAction(ev, onViewSource)}
          >
            <Code2 className="dita-ctx-icon text-sky-600" aria-hidden="true" />
            <span>{t('mapMenu.locate')}</span>
          </button>
          {onShowWhereUsed || onSafeRenameFile ? (
            <>
              <hr />
              {onShowWhereUsed ? (
                <button
                  type="button"
                  disabled={!node?.resolvedTargetPath}
                  data-testid="map-menu-where-used"
                  onPointerMove={handlePointerMoveItem}
                  onClick={(ev) => runAction(ev, submapTarget(onShowWhereUsed))}
                >
                  <Link2 className="dita-ctx-icon text-indigo-600" aria-hidden="true" />
                  <span>{t('sr.mapMenu.viewReferences')}</span>
                </button>
              ) : null}
              {onSafeRenameFile ? (
                <button
                  type="button"
                  disabled={!node?.resolvedTargetPath}
                  data-testid="map-menu-safe-rename"
                  onPointerMove={handlePointerMoveItem}
                  onClick={(ev) => runAction(ev, submapTarget(onSafeRenameFile))}
                >
                  <ShieldCheck className="dita-ctx-icon text-emerald-600" aria-hidden="true" />
                  <span>{t('sr.mapMenu.safeRename')}</span>
                </button>
              ) : null}
            </>
          ) : null}

          <hr />

          <button
            type="button"
            data-testid="map-menu-create-child"
            disabled={!canMountTopics}
            onPointerMove={handlePointerMoveItem}
            onClick={(ev) => runAction(ev, onCreateChildTopic)}
          >
            <FilePlus2 className="dita-ctx-icon text-emerald-600" aria-hidden="true" />
            <span>{t('mapMenu.createChild')}</span>
          </button>
          <button
            type="button"
            data-testid="map-menu-mount-existing"
            disabled={!canMountTopics}
            onPointerMove={handlePointerMoveItem}
            onClick={(ev) => runAction(ev, onMountExisting)}
          >
            <Link2 className="dita-ctx-icon text-blue-600" aria-hidden="true" />
            <span>{t('mapMenu.mountExisting')}</span>
          </button>
          {onImportTopics ? (
            <button
              type="button"
              data-testid="map-menu-import-topics"
              disabled={!canMountTopics}
              onPointerMove={handlePointerMoveItem}
              onClick={(ev) => runAction(ev, onImportTopics)}
            >
              <FileUp className="dita-ctx-icon text-violet-600" aria-hidden="true" />
              <span>{t('ingest.entry.mapMenu')}</span>
            </button>
          ) : null}

          <hr />

          {hasChildGuidance ? (
            addChildTags.map((tag) => (
              <button
                key={tag}
                type="button"
                data-testid={`map-menu-add-${tag}`}
                onPointerMove={handlePointerMoveItem}
                onClick={(ev) => runAction(ev, (n) => onInsertStructure(n, tag))}
              >
                <FolderPlus className="dita-ctx-icon text-slate-600" aria-hidden="true" />
                <span>
                  {t('mapMenu.addChildTag', { tag: localizedMapTagLabel(t, tag) })}
                </span>
              </button>
            ))
          ) : (
            <>
              <button
                type="button"
                disabled={!canNestChildren}
                onPointerMove={handlePointerMoveItem}
                onClick={(ev) => runAction(ev, (n) => onInsertStructure(n, 'topichead'))}
              >
                <FolderPlus className="dita-ctx-icon text-slate-600" aria-hidden="true" />
                <span>{t('mapMenu.insertGroup')}</span>
              </button>
              <button
                type="button"
                disabled={!canNestChildren}
                onPointerMove={handlePointerMoveItem}
                onClick={(ev) => runAction(ev, (n) => onInsertStructure(n, 'topicgroup'))}
              >
                <Layers className="dita-ctx-icon text-slate-600" aria-hidden="true" />
                <span>{t('mapMenu.insertTopicgroup')}</span>
              </button>
            </>
          )}

          <hr />

          <button
            type="button"
            onPointerMove={handlePointerMoveItem}
            onClick={(ev) => runAction(ev, onInspectNode)}
          >
            <SlidersHorizontal className="dita-ctx-icon text-slate-600" aria-hidden="true" />
            <span>{t('mapMenu.editAttrs')}</span>
          </button>
          <button
            type="button"
            className="text-rose-600"
            onPointerMove={handlePointerMoveItem}
            onClick={(ev) => runAction(ev, onRemoveNode)}
          >
            <Trash2 className="dita-ctx-icon text-rose-500" aria-hidden="true" />
            <span>{t('mapMenu.remove')}</span>
          </button>

          {/* Phase 17 — the `mapref` target is its own file: lock verbs live here so a sub-map can
              be checked in from the tree it appears in, without promote-to-root first. */}
          {showSubmapLock && submapEditability ? (
            <>
              <hr />
              {submapEditability.state === 'unlocked' ? (
                <button
                  type="button"
                  disabled={lockBusy || !onCheckoutSubmap}
                  onPointerMove={handlePointerMoveItem}
                  onClick={(ev) => runAction(ev, submapTarget(onCheckoutSubmap))}
                >
                  <LockOpen className="dita-ctx-icon text-blue-600" aria-hidden="true" />
                  <span>{t('mapTree.submapCheckout')}</span>
                </button>
              ) : null}

              {submapEditability.state === 'owned' ? (
                <>
                  <button
                    type="button"
                    disabled={lockBusy || !submapDirty || !onCheckinSubmap}
                    title={submapDirty ? t('lock.checkinTitle') : t('mapTree.submapCheckinDisabled')}
                    onPointerMove={handlePointerMoveItem}
                    onClick={(ev) => runAction(ev, submapTarget(onCheckinSubmap))}
                  >
                    <LockKeyhole className="dita-ctx-icon text-emerald-600" aria-hidden="true" />
                    <span>{t('mapTree.submapCheckin')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={lockBusy || !onCancelSubmapCheckout}
                    onPointerMove={handlePointerMoveItem}
                    onClick={(ev) => runAction(ev, submapTarget(onCancelSubmapCheckout))}
                  >
                    <Undo2 className="dita-ctx-icon text-slate-600" aria-hidden="true" />
                    <span>{t('mapTree.submapCancelCheckout')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={lockBusy || !onReleaseSubmapLock}
                    onPointerMove={handlePointerMoveItem}
                    onClick={(ev) => runAction(ev, submapTarget(onReleaseSubmapLock))}
                  >
                    <LockOpen className="dita-ctx-icon text-slate-600" aria-hidden="true" />
                    <span>{t('mapTree.submapRelease')}</span>
                  </button>
                </>
              ) : null}

              {submapEditability.state === 'locked-by-other' ? (
                <>
                  <p
                    data-testid="map-menu-lock-holder"
                    className="px-2 py-1 text-[11px] font-medium text-rose-700"
                  >
                    <Lock className="mr-1 inline h-3 w-3 align-[-2px]" aria-hidden="true" />
                    {t('mapTree.submapLockedBy', { user: submapLockedBy })}
                  </p>
                  {submapEditability.canForceUnlock ? (
                    <button
                      type="button"
                      className="text-rose-600"
                      disabled={lockBusy || !onForceUnlockSubmap}
                      onPointerMove={handlePointerMoveItem}
                      onClick={(ev) => runAction(ev, submapTarget(onForceUnlockSubmap))}
                    >
                      <Lock className="dita-ctx-icon text-rose-500" aria-hidden="true" />
                      <span>{t('mapTree.submapForceUnlock')}</span>
                    </button>
                  ) : null}
                </>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}
