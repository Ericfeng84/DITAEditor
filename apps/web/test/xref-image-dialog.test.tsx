import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useLocaleStore } from '../src/i18n/locale.js';
import { translate } from '../src/i18n/index.js';
import {
  XrefImageDialog,
  resolveImageDialogState,
  type ImageDialogValue,
} from '../src/components/XrefImageDialog';

// Vitest runs in the Node environment (no jsdom), so these are static-render invariants only.
// zustand v5 resolves useSyncExternalStore's *server* snapshot from `getInitialState()`, which
// is fixed at module load (Node reports navigator.language = en-US), while the global setup
// file pins `getState()` to zh-CN. The rendered markup therefore uses the store's *initial*
// locale — asserted below via `getInitialState()` — and never `getState()`. Interactive
// behaviors (effect prefill, submit dispatch) are covered by the pure
// `resolveImageDialogState` unit tests and Phase 2's `updateImageNode` command tests; they
// cannot execute without a DOM.

const EDIT_VALUE: ImageDialogValue = {
  href: '../images/a.png',
  keyref: 'prod_img',
  alt: 'Old alt',
  placement: 'break',
};

function renderDialog(props: Partial<Parameters<typeof XrefImageDialog>[0]> = {}): string {
  return renderToStaticMarkup(
    <XrefImageDialog
      mode="image"
      onClose={() => {}}
      onConfirmXref={() => {}}
      onConfirmImage={() => {}}
      {...props}
    />,
  );
}

function renderLocale(): 'zh-CN' | 'en' {
  return useLocaleStore.getInitialState().locale;
}

/** JSX escapes `<`/`>` in translated strings (`<image>` → `&lt;image&gt;`). */
function esc(value: string): string {
  return value.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

describe('resolveImageDialogState (structured image dialog value)', () => {
  it('edit mode prefills every field from the target image untouched', () => {
    expect(resolveImageDialogState(EDIT_VALUE, '../images/default.svg', '默认替代文本')).toEqual(
      EDIT_VALUE,
    );
  });

  it('insert mode keeps the workspace default href/alt and an empty keyref', () => {
    expect(resolveImageDialogState(null, '../images/default.svg', '默认替代文本')).toEqual({
      href: '../images/default.svg',
      keyref: '',
      alt: '默认替代文本',
      placement: 'break',
    });
  });
});

describe('XrefImageDialog static render invariants (Node env: effects never run)', () => {
  it('edit mode uses the edit title / submit labels and disables the placement select', () => {
    const locale = renderLocale();
    const html = renderDialog({ initialImage: EDIT_VALUE });
    expect(html).toContain(esc(translate(locale, 'xref.dialogTitleImageEdit')));
    expect(html).toContain(translate(locale, 'xref.updateImage'));
    expect(html).toMatch(/id="img-placement"[^>]*\sdisabled(?==)/);
  });

  it('insert mode keeps the insert title / labels and an enabled placement select', () => {
    const locale = renderLocale();
    const html = renderDialog();
    expect(html).toContain(esc(translate(locale, 'xref.dialogTitleImage')));
    expect(html).toContain(translate(locale, 'xref.confirm'));
    expect(html).not.toMatch(/id="img-placement"[^>]*\sdisabled(?==)/);
  });

  it('xref mode is untouched by the edit affordances', () => {
    const locale = renderLocale();
    const html = renderToStaticMarkup(
      <XrefImageDialog
        mode="xref"
        onClose={() => {}}
        onConfirmXref={() => {}}
        onConfirmImage={() => {}}
      />,
    );
    expect(html).toContain(esc(translate(locale, 'xref.dialogTitleXref')));
    expect(html).toContain(translate(locale, 'xref.confirm'));
    expect(html).not.toContain(esc(translate(locale, 'xref.dialogTitleImageEdit')));
  });
});
