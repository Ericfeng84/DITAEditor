import { baseKeymap } from 'prosemirror-commands';
import { redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import type { Command, Plugin } from 'prosemirror-state';
import {
  escapeInlineNode,
  escapeInlineNodeBackward,
  escapeInlineNodeForward,
  exitCodeblockToParagraph,
  handleDitaBackspace,
  handleDitaEnter,
  toggleInlineDitaElement,
} from './commands';
import { navigateTableCell } from './table-commands';

export interface DitaKeymapCallbacks {
  onOpenInsertMenu: () => void;
  onOpenXrefDialog: () => void;
  /** `Mod-f` / `Mod-h` in-document find. `replace` selects the replace row. */
  onOpenFind: (replace: boolean) => void;
}

/**
 * Build the DITA-aware ProseMirror keymap plugins.
 * Ordered so DITA structural semantics take priority over baseKeymap defaults.
 */
export function buildDitaKeymapPlugins(callbacks: DitaKeymapCallbacks): Plugin[] {
  const openInsert: Command = () => {
    callbacks.onOpenInsertMenu();
    return true;
  };

  const openXref: Command = () => {
    callbacks.onOpenXrefDialog();
    return true;
  };

  const openFind: Command = () => {
    callbacks.onOpenFind(false);
    return true;
  };

  const openFindReplace: Command = () => {
    callbacks.onOpenFind(true);
    return true;
  };

  const ditaKeys = keymap({
    'Mod-z': undo,
    'Mod-y': redo,
    'Shift-Mod-z': redo,
    'Mod-b': toggleInlineDitaElement('b'),
    'Mod-i': toggleInlineDitaElement('i'),
    'Mod-u': toggleInlineDitaElement('u'),
    'Mod-e': toggleInlineDitaElement('codeph'),
    'Mod-k': openXref,
    'Mod-/': openInsert,
    'Mod-f': openFind,
    'Mod-h': openFindReplace,
    Enter: handleDitaEnter,
    'Shift-Enter': exitCodeblockToParagraph,
    'Mod-Enter': exitCodeblockToParagraph,
    Backspace: handleDitaBackspace,
    ArrowRight: escapeInlineNodeForward,
    ArrowLeft: escapeInlineNodeBackward,
    Escape: escapeInlineNode,
    Tab: navigateTableCell(1),
    'Shift-Tab': navigateTableCell(-1),
  });

  return [ditaKeys, keymap(baseKeymap)];
}
