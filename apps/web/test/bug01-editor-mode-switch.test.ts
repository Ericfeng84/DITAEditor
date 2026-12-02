import { afterEach, describe, expect, it } from 'vitest';
import { useEditorStore } from '../src/store/editor-store/index.js';
import type { OpenEditorTab } from '../src/store/editor-store/types.js';

/**
 * BUG-01: `Split → Visual` used to skip the well-formedness guard because the old condition
 * only checked `active.mode === 'source'`. Malformed source edits were therefore silently
 * discarded (the visual editor re-parsed `active.xml` and dropped the broken tail).
 *
 * These tests pin the guard for every transition that leaves a source-editing mode for a
 * visual-bearing one: `source → visual`, `source → split` and `split → visual`.
 */

const VALID_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="bug01"><title>Bug 01</title><body><p>Still well formed.</p></body></topic>`;

const MALFORMED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<topic id="bug01"><title>Bug 01</title><body><p>Missing close tags`;

const TAB: OpenEditorTab = {
  path: 'topics/bug01.dita',
  fileName: 'bug01.dita',
  title: 'Bug 01',
  kind: 'topic',
  docType: 'topic',
  baselineXml: MALFORMED_XML,
  xml: MALFORMED_XML,
  mode: 'split',
  xmlError: null,
  switchBlockedReason: null,
  visualReloadToken: 0,
};

function seed(xml: string, mode: OpenEditorTab['mode'] = 'split') {
  useEditorStore.setState({
    openTabs: [{ ...TAB, xml, baselineXml: xml, mode }],
    activeTabPath: TAB.path,
    statusMessage: '',
  });
}

/** Simulates the user fixing the source in the split editor without scheduling overlays. */
function fixSource(xml: string) {
  const tab = useEditorStore.getState().openTabs[0]!;
  useEditorStore.setState({
    openTabs: [{ ...tab, xml, xmlError: null, switchBlockedReason: null }],
  });
}

describe('BUG-01 split → visual well-formedness guard', () => {
  afterEach(() => {
    useEditorStore.setState({ openTabs: [], activeTabPath: null, statusMessage: '' });
  });

  it('blocks split → visual on malformed XML and keeps the source buffer intact', () => {
    seed(MALFORMED_XML);

    const switched = useEditorStore.getState().setMode('visual');

    expect(switched).toBe(false);
    const tab = useEditorStore.getState().openTabs[0]!;
    expect(tab.mode).toBe('split');
    expect(tab.xml).toBe(MALFORMED_XML);
    expect(tab.xmlError).not.toBeNull();
    expect(tab.xmlError?.message?.length).toBeGreaterThan(0);
    expect(tab.switchBlockedReason).toBeTruthy();
    expect(useEditorStore.getState().statusMessage).toBeTruthy();
  });

  it('succeeds once the XML is fixed, clearing the error and reloading the visual editor', () => {
    seed(MALFORMED_XML);
    expect(useEditorStore.getState().setMode('visual')).toBe(false);
    const tokenAfterBlock = useEditorStore.getState().openTabs[0]!.visualReloadToken;

    fixSource(VALID_XML);

    expect(useEditorStore.getState().setMode('visual')).toBe(true);
    const tab = useEditorStore.getState().openTabs[0]!;
    expect(tab.mode).toBe('visual');
    expect(tab.xml).toBe(VALID_XML);
    expect(tab.xmlError).toBeNull();
    expect(tab.switchBlockedReason).toBeNull();
    expect(tab.visualReloadToken).toBe(tokenAfterBlock + 1);
  });

  it('still blocks source → split and source → visual on malformed XML', () => {
    seed(MALFORMED_XML, 'source');

    expect(useEditorStore.getState().setMode('split')).toBe(false);
    expect(useEditorStore.getState().openTabs[0]!.mode).toBe('source');
    expect(useEditorStore.getState().openTabs[0]!.xmlError).not.toBeNull();

    expect(useEditorStore.getState().setMode('visual')).toBe(false);
    expect(useEditorStore.getState().openTabs[0]!.mode).toBe('source');
  });
});
