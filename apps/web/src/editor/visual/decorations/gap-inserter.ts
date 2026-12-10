/* Between-block `+` gap inserter widget DOM builder. */

import { getElementSpec, getElementLabel, type UiLocale } from '@dita/core';
import { translate } from '../../../i18n/index.js';
import { DitaDecorationsCallbacks, SVG_NS } from './types.js';

/**
 * Clipboard glyph for the "Paste here" button.
 *
 * Built through `createElementNS` only when the environment provides it: the Vitest gap-inserter
 * suite drives this DOM builder with a hand-rolled `document` double that only exposes
 * `createElement`, so the icon must degrade to no icon instead of throwing.
 */
function createClipboardIcon(): Element | null {
  if (typeof document === 'undefined' || typeof document.createElementNS !== 'function') {
    return null;
  }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'dita-bi-paste-icon');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const board = document.createElementNS(SVG_NS, 'rect');
  board.setAttribute('x', '3.2');
  board.setAttribute('y', '3.4');
  board.setAttribute('width', '9.6');
  board.setAttribute('height', '11');
  board.setAttribute('rx', '1.8');
  svg.appendChild(board);

  const clip = document.createElementNS(SVG_NS, 'path');
  clip.setAttribute('d', 'M6.1 3.4V2.6a1 1 0 0 1 1-1h1.8a1 1 0 0 1 1 1v.8');
  svg.appendChild(clip);

  const lines = document.createElementNS(SVG_NS, 'path');
  lines.setAttribute('d', 'M6 7.2h4M6 10.2h4');
  svg.appendChild(lines);

  return svg;
}
/**
 * `true` when a pointer event started on the `+` button, a quick-insert chip or any other native
 * control inside the row. Guarded by `typeof Element` so the behaviour stays testable in a Node
 * DOM double, and so a non-element target can never throw.
 */
function isNativeControlTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return target.closest('button, a, input, select') !== null;
}

export function createBlockGapInserterDom(
  containerTag: string,
  containerDepth: number,
  /** Initial gap offset, or a live resolver (widget `getPos`) re-read at click time. */
  getInsertPos: number | (() => number),
  quickTags: readonly string[],
  hasMoreLegalElements: boolean,
  callbacks: DitaDecorationsCallbacks,
  locale: UiLocale,
): HTMLElement {
  const resolveInsertPos = (): number =>
    typeof getInsertPos === 'function' ? getInsertPos() : getInsertPos;
  const row = document.createElement('div');
  row.className = 'dita-block-inserter';
  row.contentEditable = 'false';
  row.dataset.containerTag = containerTag;
  row.dataset.insertPos = String(resolveInsertPos());
  row.setAttribute('role', 'presentation');

  /**
   * Clicking the divider line / empty row (but never the `+` button or a chip, which stop
   * propagation on their own click) puts a `GapCursor` at this gap: the caret then sits *outside*
   * the neighbouring tags, which is what Smart Paste and plain typing need.
   *
   * This runs on `mousedown`, not `click`: ProseMirror's own `mousedown` handler would otherwise
   * resolve the coordinates into the nearest text position first, and the resulting decoration
   * redraw replaces this widget before the `click` event can reach it.
   */
  const focusGapFromDivider = (ev: MouseEvent) => {
    if (!callbacks.onFocusGap) return;
    if (isNativeControlTarget(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();
    callbacks.onFocusGap(resolveInsertPos());
  };
  row.addEventListener('mousedown', focusGapFromDivider);

  /**
   * The `mousedown` handler already placed the `GapCursor`, but `prosemirror-view` still receives
   * the matching `click` (it listens on the editor DOM, not on this widget) and would resolve the
   * pointer coordinates into the nearest text position — the very "caret jumps inside the next
   * tag" bug. Swallow that click on the divider row; the `+` bar and chips own their own clicks.
   */
  const swallowDividerClick = (ev: MouseEvent) => {
    if (isNativeControlTarget(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();
  };
  row.addEventListener('click', swallowDividerClick);

  const line = document.createElement('div');
  line.className = 'dita-bi-line';
  line.setAttribute('aria-hidden', 'true');
  row.appendChild(line);

  const bar = document.createElement('div');
  bar.className = 'dita-bi-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', translate(locale, 'decor.insertBlockAria', { tag: containerTag }));

  // Primary `+` button opens full context-aware DITA insert menu for this container
  const plusBtn = document.createElement('button');
  plusBtn.type = 'button';
  plusBtn.className = 'dita-bi-plus';
  plusBtn.textContent = '+';
  plusBtn.title = translate(locale, 'decor.insertBlockHint', { tag: containerTag });
  plusBtn.setAttribute('aria-label', translate(locale, 'decor.insertElementAria', { tag: containerTag }));
  plusBtn.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
  plusBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    callbacks.onOpenGapInsertMenu({
      containerTag,
      containerDepth,
      insertPos: resolveInsertPos(),
      anchorEl: plusBtn,
    });
  });
  bar.appendChild(plusBtn);

  /*
   * "Paste here": the explicit counterpart of clicking the divider and pressing `Cmd/Ctrl+V`. It
   * reads the real system clipboard through the Async Clipboard API and Smart-Pastes at this exact
   * gap, falling back to a silent `GapCursor` + hint when the browser denies the read.
   */
  const pasteBtn = document.createElement('button');
  pasteBtn.type = 'button';
  pasteBtn.className = 'dita-bi-paste';
  pasteBtn.dataset.testid = 'gap-paste-btn';
  pasteBtn.dataset.containerTag = containerTag;
  pasteBtn.title = translate(locale, 'decor.pasteHereTitle', { tag: containerTag });
  pasteBtn.setAttribute('aria-label', translate(locale, 'decor.pasteHereTitle', { tag: containerTag }));

  const pasteIcon = createClipboardIcon();
  if (pasteIcon) pasteBtn.appendChild(pasteIcon);

  const pasteLabel = document.createElement('span');
  pasteLabel.className = 'dita-bi-paste-label';
  pasteLabel.textContent = translate(locale, 'decor.pasteHere');
  pasteBtn.appendChild(pasteLabel);

  pasteBtn.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
  pasteBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    callbacks.onPasteAtGap?.(resolveInsertPos());
  });
  bar.appendChild(pasteBtn);

  // Quick-insert chips (Jupyter "+ Code / + Markdown" adapted for DITA 1.3!)
  const quickList = document.createElement('div');
  quickList.className = 'dita-bi-chips';

  for (const tag of quickTags) {
    const spec = getElementSpec(tag);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'dita-bi-chip';
    chip.title = spec
      ? translate(locale, 'decor.insertQuickTagLabeled', { tag, label: getElementLabel(spec, locale) })
      : translate(locale, 'decor.insertQuickTag', { tag });

    const plusMark = document.createElement('span');
    plusMark.className = 'dita-bi-chip-plus';
    plusMark.textContent = '+';
    chip.appendChild(plusMark);

    const text = document.createElement('span');
    text.textContent = spec ? getElementLabel(spec, locale) : tag;
    chip.appendChild(text);

    const tagCode = document.createElement('code');
    tagCode.className = 'dita-bi-chip-tag';
    tagCode.textContent = `<${tag}>`;
    chip.appendChild(tagCode);

    chip.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    chip.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      callbacks.onQuickInsertBlock(tag, resolveInsertPos());
    });
    quickList.appendChild(chip);
  }

  if (hasMoreLegalElements) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'dita-bi-chip dita-bi-chip-more';
    moreBtn.textContent = translate(locale, 'decor.more');
    moreBtn.title = translate(locale, 'decor.moreTitle', { tag: containerTag });
    moreBtn.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    moreBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      callbacks.onOpenGapInsertMenu({
        containerTag,
        containerDepth,
        insertPos: resolveInsertPos(),
        anchorEl: moreBtn,
      });
    });
    quickList.appendChild(moreBtn);
  }

  bar.appendChild(quickList);
  row.appendChild(bar);

  return row;
}

/**
 * Pure helper to compute all Oxygen tag decorations + Jupyter between-block `+` inserters for a document.
 * Exported so it can be thoroughly verified in Vitest without needing a full browser.
 */
