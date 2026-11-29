/**
 * Tag display mode vocabulary shared by every DITA surface.
 *
 * Adaptive tag chrome (Phase 16 UX): read-only DITA surfaces default to `none` — a reviewer reading
 * a page should see the document, not the markup — while editable surfaces default to `tags` so the
 * chevron handles and element boundaries stay discoverable. Both preferences are persisted
 * separately, so checking a file out never changes the reading view (and vice versa).
 *
 * This module is intentionally dependency-free so the editor store, the visual editor and any other
 * surface can share one source of truth without pulling in React or ProseMirror.
 */

export type TagDisplayMode = 'none' | 'tags' | 'full';

export const TAG_DISPLAY_MODE_STORAGE_KEYS: { readonly readOnly: string; readonly edit: string } = {
  readOnly: 'ditaeditor.tagDisplayMode.readOnly',
  edit: 'ditaeditor.tagDisplayMode.edit',
};

export function isTagDisplayMode(value: unknown): value is TagDisplayMode {
  return value === 'none' || value === 'tags' || value === 'full';
}

/** localStorage is unavailable in tests/private modes — never let hydration break the boot. */
export function readTagDisplayMode(storageKey: string, fallback: TagDisplayMode): TagDisplayMode {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(storageKey);
    return isTagDisplayMode(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function persistTagDisplayMode(storageKey: string, mode: TagDisplayMode): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(storageKey, mode);
  } catch {
    /* private mode / quota — the in-memory value still applies for this session */
  }
}
