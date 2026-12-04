// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { xmlToPmDoc } from '@dita/core';
import { createReviewPlugin, refreshReviewDecorations } from '../src/editor/visual/track-changes-plugin.js';
import { createDitaNodeViews } from '../src/editor/visual/node-views.js';
import { resetReviewStore, useReviewStore } from '../src/store/review-store.js';

/**
 * Phase 24 Stage 3 — a real ProseMirror view over jsdom, so the review decoration plugin and the
 * `xml_pi_*` node views are exercised exactly as the workbench mounts them (a pure node unit test
 * cannot see the rendered revision chrome).
 */

const REVIEWED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="intro"><title>Intro</title><body><p><?oxy_insert_start author="Ann" timestamp="20260415T093000+0800" id="rev-1"?>New sentence. <?oxy_insert_end?><?oxy_delete author="Bo" timestamp="20260415T093500+0800" id="rev-2" content="Old sentence."?>Hello world</p></body></topic>`;

let view: EditorView | null = null;
let host: HTMLElement;

function mount(): EditorView {
  const doc = xmlToPmDoc(REVIEWED_XML).pmDoc;
  view = new EditorView(host, {
    state: EditorState.create({
      doc,
      plugins: [
        createReviewPlugin({
          getAuthor: () => 'Ann',
          getTrackChangesEnabled: () => useReviewStore.getState().trackChangesEnabled,
          getDisplayMode: () => useReviewStore.getState().displayMode,
          isReadOnly: () => false,
          getThreads: () => [],
          getActiveItemId: () => useReviewStore.getState().activeItemId,
        }),
      ],
    }),
    nodeViews: createDitaNodeViews({}),
    dispatchTransaction(tr) {
      const next = this.state.apply(tr);
      this.updateState(next);
    },
  });
  return view;
}

describe('Phase 24 review node views & decorations', () => {
  beforeEach(() => {
    resetReviewStore();
    useReviewStore.setState({ displayMode: 'all', trackChangesEnabled: false, activeItemId: null });
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    view?.destroy();
    view = null;
  });

  it('renders collapsed markers for insert pairs and a strikethrough chip for deletions', () => {
    mount();
    const markers = host.querySelectorAll('.dita-oxy-marker');
    expect(markers.length).toBeGreaterThanOrEqual(2);
    // Markers are zero-width chrome: they must not leak the PI text into the reading view.
    expect(host.textContent).not.toContain('oxy_insert_start');

    const chip = host.querySelector('.dita-oxy-delete') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toBe('Old sentence.');
    expect(chip.getAttribute('data-oxy-id')).toBe('rev-2');
    expect(chip.getAttribute('data-oxy-preview')).toBe('Old sentence.');
    // Clicking the chip must be able to open the Accept/Reject popover.
    expect(chip.getAttribute('data-oxy-author')).toBe('Bo');
    expect(chip.getAttribute('data-oxy-timestamp')).toBe('20260415T093500+0800');
  });

  it('hides deletions in `final` and shows them as plain text in `original`', () => {
    mount();
    useReviewStore.setState({ displayMode: 'final' });
    let chip = host.querySelector('.dita-oxy-delete') as HTMLElement | null;
    expect(chip?.style.display).toBe('none');

    useReviewStore.setState({ displayMode: 'original' });
    chip = host.querySelector('.dita-oxy-delete-original') as HTMLElement | null;
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toBe('Old sentence.');
    expect(host.querySelectorAll('.dita-oxy-delete')).toHaveLength(0);
  });

  it('decorates pending insertions and refreshes without rebuilding the view', () => {
    mount();
    const decorated = host.querySelectorAll('.dita-oxy-insert');
    expect(decorated.length).toBeGreaterThanOrEqual(1);

    useReviewStore.setState({ activeItemId: 'rev-1' });
    view!.dispatch(refreshReviewDecorations(view!.state));
    // Active-item highlighting never breaks the document; the decoration set is simply refreshed.
    expect(host.textContent).toContain('New sentence.');
  });

  it('routes typing through an oxy_insert pair while Track Changes is on', () => {
    mount();
    useReviewStore.setState({ trackChangesEnabled: true });
    const handled = view!.someProp('handleTextInput', (handler) =>
      handler(view!, 1, 1, 'Inserted '),
    );
    expect(handled).toBe(true);
    expect(view!.state.doc.textContent).toContain('Inserted');
    expect(host.querySelectorAll('.dita-oxy-marker').length).toBeGreaterThanOrEqual(4);
  });
});
