import { describe, expect, it } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import {
  DITA_SAMPLE_DOCUMENTS,
  isChildAllowed,
  pmDocToXml,
  validatePmStructure,
  xmlToPmDoc,
} from '@dita/core';
import { insertBlockDitaElementAtPos } from '../src/editor/visual/commands';
import {
  collectDitaDecorations,
  CONTAINER_QUICK_BLOCK_TAGS,
  createDitaDecorationsPlugin,
  DITA_DECORATIONS_KEY,
  type DitaDecorationsCallbacks,
} from '../src/editor/visual/decorations';

const noopCallbacks: DitaDecorationsCallbacks = {
  onSelectTagNode: () => {},
  onQuickInsertBlock: () => {},
  onOpenGapInsertMenu: () => {},
};

/* ------------------------------------------------------------------------------------------------
 * Test-local DOM doubles.
 *
 * These tests run in Vitest's Node environment (no jsdom), so clicking a real gap-inserter button
 * requires a hand-rolled `document.createElement`. The double only implements the DOM surface that
 * `createBlockGapInserterDom()` touches, which keeps the click path exercised end-to-end.
 * ---------------------------------------------------------------------------------------------- */

interface FakeDomEvent {
  type: string;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

class FakeDomElement {
  readonly tagName: string;
  className = '';
  contentEditable = '';
  title = '';
  type = '';
  textContent = '';
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  readonly children: FakeDomElement[] = [];
  private readonly listeners = new Map<string, Array<(ev: FakeDomEvent) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  appendChild(child: FakeDomElement): FakeDomElement {
    this.children.push(child);
    return child;
  }

  addEventListener(type: string, listener: (ev: FakeDomEvent) => void): void {
    const bucket = this.listeners.get(type) ?? [];
    bucket.push(listener);
    this.listeners.set(type, bucket);
  }

  /** Dispatches `type` and returns the event double so tests can assert default/stop state. */
  dispatch(type: string): FakeDomEvent {
    const ev: FakeDomEvent = {
      type,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
    };
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(ev);
    return ev;
  }

  findAll(predicate: (el: FakeDomElement) => boolean): FakeDomElement[] {
    const found: FakeDomElement[] = [];
    const walk = (el: FakeDomElement): void => {
      if (predicate(el)) found.push(el);
      for (const child of el.children) walk(child);
    };
    walk(this);
    return found;
  }
}

function withFakeDocument<T>(fn: () => T): T {
  const globals = globalThis as { document?: unknown };
  const previous = globals.document;
  globals.document = {
    createElement: (tag: string) => new FakeDomElement(tag),
    // Tag pills carry inline chevron SVGs, so the double also has to serve `createElementNS`.
    createElementNS: (_namespace: string, tag: string) => new FakeDomElement(tag),
  };
  try {
    return fn();
  } finally {
    if (previous === undefined) delete globals.document;
    else globals.document = previous;
  }
}

/**
 * Structural shape of the internal widget type stored on a `Decoration` (`Decoration.type` is
 * `@internal`, so it is reached through a narrow local interface instead of `any`).
 */
interface WidgetDecorationType {
  toDOM(view: unknown, getPos: () => number | undefined): unknown;
}

interface ParsedGapKey {
  key: string;
  kind: 'before' | 'after';
  pos: number;
  index: number;
  gapPos: number;
  containerTag: string;
}

const GAP_KEY_RE = /^gap-(before|after)-(\d+)-(\d+)-(\d+)-(.+)$/;

/** Every between-block `+` widget key, parsed into `gap-<kind>-<pos>-<i>-<gapPos>-<tag>-<sig>`. */
function parsedGapKeys(doc: PMNode): ParsedGapKey[] {
  return collectDitaDecorations(doc, 'none', null, noopCallbacks)
    .find()
    .map((d) => String(d.spec.key ?? ''))
    .filter((key) => key.startsWith('gap-'))
    .flatMap((key) => {
      const match = GAP_KEY_RE.exec(key);
      if (!match) return [];
      return [
        {
          key,
          kind: match[1] as 'before' | 'after',
          pos: Number(match[2]),
          index: Number(match[3]),
          gapPos: Number(match[4]),
          containerTag: match[5]!.split('-')[0]!,
        },
      ];
    });
}

function findNodes(doc: PMNode, typeName: string): { node: PMNode; pos: number }[] {
  const found: { node: PMNode; pos: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === typeName) found.push({ node, pos });
    return true;
  });
  return found;
}

function ditaTagOf(node: PMNode): string {
  return String((node.attrs as { tagName?: string }).tagName ?? node.type.name.replace(/^dita_/, ''));
}

function childTags(node: PMNode): string[] {
  const tags: string[] = [];
  node.forEach((child) => {
    tags.push(ditaTagOf(child));
  });
  return tags;
}

/** Ancestor tag chains of every node of `typeName`, nearest-last (root first). */
function ancestorChains(doc: PMNode, typeName: string): string[][] {
  return findNodes(doc, typeName).map(({ pos }) => {
    const $pos = doc.resolve(pos);
    const chain: string[] = [];
    for (let depth = 1; depth <= $pos.depth; depth += 1) chain.push(ditaTagOf($pos.node(depth)));
    return chain;
  });
}

describe('Oxygen-style Element Tag Decorations & Jupyter Between-Block Inserters', () => {
  it('ensures every configured quick-insert tag in CONTAINER_QUICK_BLOCK_TAGS is DITA 1.3 legal', () => {
    for (const [containerTag, quickTags] of Object.entries(CONTAINER_QUICK_BLOCK_TAGS)) {
      for (const childTag of quickTags) {
        expect(
          isChildAllowed(containerTag, childTag),
          `<${childTag}> must be legal inside <${containerTag}>`,
        ).toBe(true);
      }
    }
  });

  it('produces zero tag decorations in "none" mode while keeping between-block "+" inserters', () => {
    const taskSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-task')!;
    const { pmDoc } = xmlToPmDoc(taskSample.xml);

    const decoNone = collectDitaDecorations(pmDoc, 'none', null, noopCallbacks);
    const allNone = decoNone.find();
    const oxTagsNone = allNone.filter((d) => String(d.spec.key ?? '').startsWith('ox-'));
    const gapBarsNone = allNone.filter((d) => String(d.spec.key ?? '').startsWith('gap-'));

    expect(oxTagsNone).toHaveLength(0);
    expect(gapBarsNone.length).toBeGreaterThan(0);

    // Decorations must never alter serialized XML
    expect(pmDocToXml(pmDoc)).toBe(taskSample.xml);
  });

  it('produces paired open/close Oxygen chevron tags and profiling badges in "full" mode', () => {
    const taskSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-task')!;
    const { pmDoc } = xmlToPmDoc(taskSample.xml);

    const decoFull = collectDitaDecorations(pmDoc, 'full', null, noopCallbacks);
    const allFull = decoFull.find();
    const openTags = allFull.filter((d) => String(d.spec.key ?? '').startsWith('ox-open-'));
    const closeTags = allFull.filter((d) => String(d.spec.key ?? '').startsWith('ox-close-'));
    const profBadges = allFull.filter((d) => String(d.spec.key ?? '').startsWith('ox-prof-'));

    expect(openTags.length).toBeGreaterThan(10);
    expect(closeTags.length).toBe(openTags.length);
    // `<info audience="admin">` in sample-task triggers profiling highlight + badge
    expect(profBadges.length).toBeGreaterThanOrEqual(1);
  });

  it('never places tag or gap widgets directly inside HTML table/tbody/tr structure', () => {
    const refSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-reference')!;
    const { pmDoc } = xmlToPmDoc(refSample.xml);

    const deco = collectDitaDecorations(pmDoc, 'full', null, noopCallbacks);
    const keys = deco.find().map((d) => String(d.spec.key ?? ''));

    // Table rows / tgroup / thead / tbody should never get direct child tag decorations
    expect(keys.some((k) => k.includes('-row-') || k.includes('-tgroup-') || k.includes('-strow-'))).toBe(
      false,
    );
    // Cells (`entry` / `stentry`) and outer `table` / `simpletable` DO get tags
    expect(keys.some((k) => k.includes('-entry-'))).toBe(true);
    expect(keys.some((k) => k.includes('-table-'))).toBe(true);
  });

  it('switches tagDisplayMode live via plugin transaction meta without altering doc XML', () => {
    const conceptSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-concept')!;
    const { pmDoc } = xmlToPmDoc(conceptSample.xml);

    let state = EditorState.create({
      doc: pmDoc,
      plugins: [createDitaDecorationsPlugin('none', noopCallbacks)],
    });

    expect(DITA_DECORATIONS_KEY.getState(state)?.tagMode).toBe('none');
    state = state.apply(state.tr.setMeta(DITA_DECORATIONS_KEY, { tagMode: 'full' }));
    expect(DITA_DECORATIONS_KEY.getState(state)?.tagMode).toBe('full');
    expect(pmDocToXml(state.doc)).toBe(conceptSample.xml);
  });

  it('inserts a DITA block at the exact gap offset via insertBlockDitaElementAtPos()', () => {
    const conceptSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-concept')!;
    const { pmDoc } = xmlToPmDoc(conceptSample.xml);
    let state = EditorState.create({ doc: pmDoc });

    // Locate the exact gap immediately after the first `<p>` inside `<conbody>`
    let gapAfterFirstP = -1;
    state.doc.descendants((node, pos) => {
      if (gapAfterFirstP !== -1) return false;
      if (node.type.name === 'dita_p') {
        gapAfterFirstP = pos + node.nodeSize;
        return false;
      }
      return true;
    });
    expect(gapAfterFirstP).toBeGreaterThan(0);

    const ok = insertBlockDitaElementAtPos('note', gapAfterFirstP)(state, (tr) => {
      state = state.apply(tr);
    });
    expect(ok).toBe(true);

    // Type text inside the newly inserted `<note><p>`
    state = state.apply(state.tr.insertText('通过块间加号插入的提示框'));
    const outXml = pmDocToXml(state.doc);

    expect(outXml).toContain('<note type="note">\n      <p>通过块间加号插入的提示框</p>\n    </note>');
    // Ensure the new `<note>` appears BEFORE `<section id="sec_core_types">`
    expect(outXml.indexOf('通过块间加号插入的提示框')).toBeLessThan(
      outXml.indexOf('<section id="sec_core_types">'),
    );
  });
});

describe('Read-only documents suppress every authoring affordance', () => {
  const conceptSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-concept')!;

  /** Caret offset inside the first `<p>` so the gap-active highlight has something to attach to. */
  function caretInsideFirstParagraph(doc: PMNode): number {
    let caret = -1;
    doc.descendants((node, pos) => {
      if (caret !== -1) return false;
      if (node.type.name === 'dita_p') {
        caret = pos + 2;
        return false;
      }
      return true;
    });
    return caret;
  }

  function keysOf(deco: ReturnType<typeof collectDitaDecorations>): string[] {
    return deco.find().map((d) => String(d.spec.key ?? ''));
  }

  function hasGapActive(deco: ReturnType<typeof collectDitaDecorations>): boolean {
    // `prosemirror-view` stores node-decoration attributes on the internal decoration type, not on
    // `spec` (which is only the caller-supplied spec object).
    return deco.find().some((d) => {
      const attrs = (d as unknown as { type?: { attrs?: { class?: string } } }).type?.attrs;
      return attrs?.class === 'dita-gap-active';
    });
  }

  it('drops all between-block "+" widgets and the dita-gap-active highlight when readOnly', () => {
    const { pmDoc } = xmlToPmDoc(conceptSample.xml);
    const caret = caretInsideFirstParagraph(pmDoc);
    expect(caret).toBeGreaterThan(0);

    const editable = collectDitaDecorations(pmDoc, 'none', null, noopCallbacks, caret);
    expect(keysOf(editable).some((key) => key.startsWith('gap-'))).toBe(true);
    expect(hasGapActive(editable)).toBe(true);

    const readOnlyDeco = collectDitaDecorations(
      pmDoc,
      'none',
      null,
      noopCallbacks,
      caret,
      undefined,
      undefined,
      true,
    );
    const readOnlyKeys = keysOf(readOnlyDeco);
    expect(readOnlyKeys.some((key) => key.startsWith('gap-'))).toBe(false);
    expect(hasGapActive(readOnlyDeco)).toBe(false);
    // Read-only chrome (Oxygen tags, profiling badges, conref/DITAVAL overlays) must survive.
    const readOnlyFull = collectDitaDecorations(
      pmDoc,
      'full',
      null,
      noopCallbacks,
      null,
      undefined,
      undefined,
      true,
    );
    const fullKeys = keysOf(readOnlyFull);
    expect(fullKeys.some((key) => key.startsWith('ox-open-'))).toBe(true);
    expect(fullKeys.some((key) => key.startsWith('gap-'))).toBe(false);
  });

  it('toggles readOnly live via DITA_DECORATIONS_KEY meta without recreating the view', () => {
    const { pmDoc } = xmlToPmDoc(conceptSample.xml);
    let state = EditorState.create({
      doc: pmDoc,
      plugins: [createDitaDecorationsPlugin('none', noopCallbacks)],
    });

    const pluginState = () => DITA_DECORATIONS_KEY.getState(state);
    const gapCount = () =>
      (pluginState()?.decorations.find() ?? []).filter((d) =>
        String(d.spec.key ?? '').startsWith('gap-'),
      ).length;

    expect(pluginState()?.readOnly).toBe(false);
    expect(gapCount()).toBeGreaterThan(0);

    state = state.apply(state.tr.setMeta(DITA_DECORATIONS_KEY, { readOnly: true }));
    expect(pluginState()?.readOnly).toBe(true);
    expect(gapCount()).toBe(0);

    // Unrelated metas reuse the same plugin key and must not revive the inserters.
    state = state.apply(state.tr.setMeta(DITA_DECORATIONS_KEY, { tagMode: 'full' }));
    expect(pluginState()?.readOnly).toBe(true);
    expect(gapCount()).toBe(0);

    state = state.apply(
      state.tr.setMeta(DITA_DECORATIONS_KEY, { activeNodePos: null, locale: 'en' }),
    );
    expect(gapCount()).toBe(0);

    // Check-out regained: inserters come back for the same document.
    state = state.apply(state.tr.setMeta(DITA_DECORATIONS_KEY, { readOnly: false }));
    expect(pluginState()?.readOnly).toBe(false);
    expect(gapCount()).toBeGreaterThan(0);
    expect(pmDocToXml(state.doc)).toBe(conceptSample.xml);
  });

  it('respects the initial readOnly flag passed to createDitaDecorationsPlugin', () => {
    const { pmDoc } = xmlToPmDoc(conceptSample.xml);
    const state = EditorState.create({
      doc: pmDoc,
      plugins: [createDitaDecorationsPlugin('none', noopCallbacks, undefined, undefined, true)],
    });
    const pluginState = DITA_DECORATIONS_KEY.getState(state);
    expect(pluginState?.readOnly).toBe(true);
    expect(
      (pluginState?.decorations.find() ?? []).some((d) =>
        String(d.spec.key ?? '').startsWith('gap-'),
      ),
    ).toBe(false);
  });
});

describe('Gap inserter position freshness (no stale gapPos / getPos closures)', () => {
  it('keys between-block "+" widgets with pos+index+gapPos so a growing <cmd> invalidates them', () => {
    const taskSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-task')!;
    const { pmDoc } = xmlToPmDoc(taskSample.xml);

    let cmdPos = -1;
    let cmdEnd = -1;
    pmDoc.descendants((node, pos) => {
      if (cmdPos === -1 && node.type.name === 'dita_cmd') {
        cmdPos = pos;
        cmdEnd = pos + node.nodeSize;
        return false;
      }
      return true;
    });
    expect(cmdPos).toBeGreaterThan(0);

    const before = parsedGapKeys(pmDoc);
    const cmdGap = before.find(
      (k) => k.kind === 'after' && k.gapPos === cmdEnd && k.containerTag === 'step',
    );
    expect(cmdGap).toBeDefined();
    // The key must carry `gapPos` (format: gap-after-<pos>-<i>-<gapPos>-<tag>-<sig>)
    expect(cmdGap!.key.startsWith(`gap-after-${cmdGap!.pos}-${cmdGap!.index}-${cmdEnd}-step-`)).toBe(
      true,
    );

    // Grow text *inside* the <cmd> only: the <step> keeps its position and child index,
    // so a key without `gapPos` would leave ProseMirror reusing the stale widget DOM.
    let state = EditorState.create({ doc: pmDoc });
    state = state.apply(state.tr.insertText('XYZ', cmdPos + 2));

    const after = parsedGapKeys(state.doc);
    const cmdGapAfter = after.find(
      (k) =>
        k.kind === 'after' &&
        k.pos === cmdGap!.pos &&
        k.index === cmdGap!.index &&
        k.containerTag === 'step',
    );
    expect(cmdGapAfter).toBeDefined();
    expect(cmdGapAfter!.gapPos).toBe(cmdEnd + 3);
    expect(cmdGapAfter!.key).not.toBe(cmdGap!.key);
  });

  it('keys gap-before widgets with the live container offset so a growing paragraph invalidates them', () => {
    const conceptSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-concept')!;
    const { pmDoc } = xmlToPmDoc(conceptSample.xml);

    const before = parsedGapKeys(pmDoc);
    const ulGap = before.find((k) => k.kind === 'before' && k.containerTag === 'ul');
    expect(ulGap).toBeDefined();
    expect(ulGap!.gapPos).toBe(ulGap!.pos + 1);
    expect(
      ulGap!.key.startsWith(`gap-before-${ulGap!.pos}-${ulGap!.index}-${ulGap!.gapPos}-ul-`),
    ).toBe(true);

    const pPos = findNodes(pmDoc, 'dita_p')[0]!.pos;
    let state = EditorState.create({ doc: pmDoc });
    state = state.apply(state.tr.insertText('ABCDE', pPos + 1));

    const after = parsedGapKeys(state.doc);
    expect(after.map((k) => k.key)).not.toEqual(before.map((k) => k.key));
    const ulGapAfter = after.find(
      (k) => k.kind === 'before' && k.containerTag === 'ul' && k.index === ulGap!.index,
    );
    expect(ulGapAfter).toBeDefined();
    expect(ulGapAfter!.pos).toBe(ulGap!.pos + 5);
    expect(ulGapAfter!.gapPos).toBe(ulGap!.gapPos + 5);
    expect(ulGapAfter!.key).not.toBe(ulGap!.key);
  });

  it('clicks a gap-inserter button at the live getPos() offset, falling back to gapPos when detached', () => {
    const taskSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-task')!;
    const { pmDoc } = xmlToPmDoc(taskSample.xml);

    const cmdEnd = findNodes(pmDoc, 'dita_cmd')[0]!.pos + findNodes(pmDoc, 'dita_cmd')[0]!.node.nodeSize;

    const openedAt: number[] = [];
    const quickInsertedAt: Array<[string, number]> = [];
    const callbacks: DitaDecorationsCallbacks = {
      onSelectTagNode: () => {},
      onQuickInsertBlock: (tag, pos) => quickInsertedAt.push([tag, pos]),
      onOpenGapInsertMenu: (context) => openedAt.push(context.insertPos),
    };

    const cmdDeco = collectDitaDecorations(pmDoc, 'none', null, callbacks)
      .find()
      .find((d) => {
        const key = String(d.spec.key ?? '');
        return key.startsWith('gap-after-') && key.includes(`-${cmdEnd}-step-`);
      });
    expect(cmdDeco).toBeDefined();

    withFakeDocument(() => {
      // `Decoration.spec` exposes the user spec; the internal `type` holds the WidgetType.
      const widget = (cmdDeco as unknown as { type: WidgetDecorationType }).type;
      let livePos: number | undefined = cmdEnd;

      const dom = widget.toDOM({}, () => livePos) as unknown as FakeDomElement;
      expect(dom.dataset.insertPos).toBe(String(cmdEnd));

      const plus = dom.findAll((el) => el.className === 'dita-bi-plus')[0]!;
      const chips = dom.findAll((el) => el.className === 'dita-bi-chip');
      const more = dom.findAll((el) => el.className.includes('dita-bi-chip-more'))[0];
      expect(plus).toBeDefined();
      expect(chips.length).toBeGreaterThan(0);

      // The document grew after the widget DOM was built: getPos() now reports a later offset.
      livePos = cmdEnd + 42;
      plus.dispatch('click');
      expect(openedAt).toEqual([cmdEnd + 42]);

      chips[0]!.dispatch('click');
      expect(quickInsertedAt).toHaveLength(1);
      expect(quickInsertedAt[0]![1]).toBe(cmdEnd + 42);

      if (more) {
        more.dispatch('click');
        expect(openedAt).toEqual([cmdEnd + 42, cmdEnd + 42]);
      }

      // Detached widget (getPos() === undefined) must fall back to the initial gap offset.
      const detachedDom = widget.toDOM({}, () => undefined) as unknown as FakeDomElement;
      detachedDom.findAll((el) => el.className === 'dita-bi-plus')[0]!.dispatch('click');
      expect(openedAt[openedAt.length - 1]).toBe(cmdEnd);
    });
  });

  it('focuses the gap from the divider row (mousedown) instead of letting the click move the caret', () => {
    const taskSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-task')!;
    const { pmDoc } = xmlToPmDoc(taskSample.xml);

    const cmdNode = findNodes(pmDoc, 'dita_cmd')[0]!;
    const cmdEnd = cmdNode.pos + cmdNode.node.nodeSize;

    const focusedAt: number[] = [];
    const callbacks: DitaDecorationsCallbacks = {
      onSelectTagNode: () => {},
      onQuickInsertBlock: () => {},
      onOpenGapInsertMenu: () => {},
      onFocusGap: (pos) => focusedAt.push(pos),
    };

    const cmdDeco = collectDitaDecorations(pmDoc, 'none', null, callbacks)
      .find()
      .find((d) => {
        const key = String(d.spec.key ?? '');
        return key.startsWith('gap-after-') && key.includes(`-${cmdEnd}-step-`);
      });
    expect(cmdDeco).toBeDefined();

    withFakeDocument(() => {
      const widget = (cmdDeco as unknown as { type: WidgetDecorationType }).type;
      let livePos: number | undefined = cmdEnd;
      const dom = widget.toDOM({}, () => livePos) as unknown as FakeDomElement;

      // The row itself carries the handler: a real pointer press places the `GapCursor` *before*
      // ProseMirror can resolve the coordinates into the nearest text position.
      const press = dom.dispatch('mousedown');
      expect(focusedAt).toEqual([cmdEnd]);
      expect(press.defaultPrevented).toBe(true);
      expect(press.propagationStopped).toBe(true);

      // `prosemirror-view` only listens for `click`: swallow the divider click too, otherwise its
      // coordinate handler overrides the freshly placed `GapCursor` with a text selection.
      const click = dom.dispatch('click');
      expect(click.defaultPrevented).toBe(true);
      expect(click.propagationStopped).toBe(true);
      expect(focusedAt).toEqual([cmdEnd]);

      // The live `getPos()` resolver is re-read on every press, so a grown document still lands
      // at the same logical gap.
      livePos = cmdEnd + 7;
      dom.dispatch('mousedown');
      expect(focusedAt).toEqual([cmdEnd, cmdEnd + 7]);

      // The `+` button owns its own press (it opens the insert menu) and never focuses the gap.
      dom.findAll((el) => el.className === 'dita-bi-plus')[0]!.dispatch('mousedown');
      expect(focusedAt).toEqual([cmdEnd, cmdEnd + 7]);
    });
  });

  it('focuses the divider between two adjacent <p> siblings and swallows its click', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="c"><title>T</title><conbody><p>One</p><p>Two</p><section><title>S</title><p>In</p></section></conbody></concept>`;
    const { pmDoc } = xmlToPmDoc(xml);
    const conbody = findNodes(pmDoc, 'dita_conbody')[0]!;
    const pPositions = findNodes(pmDoc, 'dita_p');
    // `<p>One</p>` is the first conbody child; the gap before `<p>Two</p>` sits right after it.
    const betweenPs = pPositions[0]!.pos + pPositions[0]!.node.nodeSize;
    expect(findNodes(pmDoc, 'dita_conbody')[0]!.node.child(0).type.name).toBe('dita_p');
    expect(betweenPs).toBeGreaterThan(conbody.pos + 1);

    const focusedAt: number[] = [];
    const callbacks: DitaDecorationsCallbacks = {
      onSelectTagNode: () => {},
      onQuickInsertBlock: () => {},
      onOpenGapInsertMenu: () => {},
      onFocusGap: (pos) => focusedAt.push(pos),
    };

    const pGap = collectDitaDecorations(pmDoc, 'none', null, callbacks)
      .find()
      .find((d) => {
        const key = String(d.spec.key ?? '');
        return key.startsWith('gap-after-') && key.includes(`-${betweenPs}-conbody-`);
      });
    expect(pGap).toBeDefined();

    withFakeDocument(() => {
      const widget = (pGap as unknown as { type: WidgetDecorationType }).type;
      const dom = widget.toDOM({}, () => betweenPs) as unknown as FakeDomElement;

      const press = dom.dispatch('mousedown');
      expect(focusedAt).toEqual([betweenPs]);
      expect(press.defaultPrevented).toBe(true);
      expect(press.propagationStopped).toBe(true);

      const click = dom.dispatch('click');
      expect(click.defaultPrevented).toBe(true);
      expect(click.propagationStopped).toBe(true);
      // The click must not re-focus another gap or fall through to ProseMirror's handler.
      expect(focusedAt).toEqual([betweenPs]);
    });
  });

  it('renders the explicit gap "Paste" button right after "+" and only calls onPasteAtGap', () => {
    const taskSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-task')!;
    const { pmDoc } = xmlToPmDoc(taskSample.xml);
    const cmdNode = findNodes(pmDoc, 'dita_cmd')[0]!;
    const cmdEnd = cmdNode.pos + cmdNode.node.nodeSize;

    const pastedAt: number[] = [];
    const focusedAt: number[] = [];
    const openedAt: number[] = [];
    const quickInsertedAt: Array<[string, number]> = [];
    const callbacks: DitaDecorationsCallbacks = {
      onSelectTagNode: () => {},
      onQuickInsertBlock: (tag, pos) => quickInsertedAt.push([tag, pos]),
      onOpenGapInsertMenu: (context) => openedAt.push(context.insertPos),
      onFocusGap: (pos) => focusedAt.push(pos),
      onPasteAtGap: (pos) => pastedAt.push(pos),
    };

    const cmdDeco = collectDitaDecorations(pmDoc, 'none', null, callbacks)
      .find()
      .find((d) => {
        const key = String(d.spec.key ?? '');
        return key.startsWith('gap-after-') && key.includes(`-${cmdEnd}-step-`);
      });
    expect(cmdDeco).toBeDefined();

    withFakeDocument(() => {
      const widget = (cmdDeco as unknown as { type: WidgetDecorationType }).type;
      let livePos: number | undefined = cmdEnd;
      const dom = widget.toDOM({}, () => livePos) as unknown as FakeDomElement;

      const bar = dom.findAll((el) => el.className === 'dita-bi-bar')[0]!;
      const childClasses = bar.children.map((child) => child.className);
      const plusIndex = childClasses.indexOf('dita-bi-plus');
      const pasteIndex = childClasses.indexOf('dita-bi-paste');
      expect(plusIndex).toBeGreaterThanOrEqual(0);
      // The paste button sits *immediately* right of `+`, before the quick-insert chips.
      expect(pasteIndex).toBe(plusIndex + 1);

      const paste = dom.findAll((el) => el.dataset.testid === 'gap-paste-btn')[0]!;
      expect(paste).toBeDefined();
      expect(paste.className).toBe('dita-bi-paste');
      expect(paste.type).toBe('button');
      expect(paste.dataset.containerTag).toBeTruthy();
      expect(paste.title).toContain(`<${paste.dataset.containerTag}>`);
      const label = paste.findAll((el) => el.className === 'dita-bi-paste-label')[0]!;
      expect(['粘贴', 'Paste']).toContain(label.textContent);

      // Pressing must not focus the gap (that would move the caret before the async clipboard
      // read even starts) and must not open the insert menu.
      const press = paste.dispatch('mousedown');
      expect(press.defaultPrevented).toBe(true);
      expect(press.propagationStopped).toBe(true);
      expect(focusedAt).toEqual([]);
      expect(openedAt).toEqual([]);

      // The live `getPos()` resolver is re-read, exactly like `+` and the quick-insert chips.
      livePos = cmdEnd + 13;
      const click = paste.dispatch('click');
      expect(click.defaultPrevented).toBe(true);
      expect(click.propagationStopped).toBe(true);
      expect(pastedAt).toEqual([cmdEnd + 13]);
      expect(focusedAt).toEqual([]);
      expect(openedAt).toEqual([]);
      expect(quickInsertedAt).toEqual([]);

      // A detached widget falls back to the gap offset captured when the DOM was built.
      const detachedDom = widget.toDOM({}, () => undefined) as unknown as FakeDomElement;
      detachedDom
        .findAll((el) => el.dataset.testid === 'gap-paste-btn')[0]!
        .dispatch('click');
      expect(pastedAt).toEqual([cmdEnd + 13, cmdEnd]);
    });
  });
});

describe('Block insertion from a stale intra-textblock position never splits <cmd> / <p>', () => {
  it('re-anchors a <step> request inside <cmd> to a sibling step and keeps <cmd> intact', () => {
    const taskSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-task')!;
    const { pmDoc } = xmlToPmDoc(taskSample.xml);
    let state = EditorState.create({ doc: pmDoc });

    const cmd = findNodes(pmDoc, 'dita_cmd')[0]!;
    const cmdInsidePos = cmd.pos + 2;
    const cmdContentSize = cmd.node.content.size;
    const firstStepPos = findNodes(pmDoc, 'dita_step')[0]!.pos;
    expect(findNodes(pmDoc, 'dita_step')[0]!.node.childCount).toBe(3);

    // Reproduces `<step><cmd>...缺|字。</cmd></step>`: a stale gap offset inside a textblock.
    const ok = insertBlockDitaElementAtPos('step', cmdInsidePos)(state, (tr) => {
      state = state.apply(tr);
    });
    expect(ok).toBe(true);

    const cmds = findNodes(state.doc, 'dita_cmd');
    // The original <cmd> is untouched (never split) and the new <step> owns one empty <cmd>.
    expect(cmds[0]!.node.content.size).toBe(cmdContentSize);

    const steps = findNodes(state.doc, 'dita_step');
    expect(steps).toHaveLength(3);
    expect(steps[0]!.pos).toBe(firstStepPos);
    expect(childTags(steps[0]!.node)).toEqual(['cmd', 'info', 'substeps']);
    expect(childTags(steps[1]!.node)).toEqual(['cmd']);
    expect(steps[1]!.node.child(0).content.size).toBe(0);
    expect(childTags(findNodes(state.doc, 'dita_steps')[0]!.node)).toEqual(['step', 'step', 'step']);

    // No <step> may be nested inside another <step>, and no <step> may live inside <cmd>.
    for (const chain of ancestorChains(state.doc, 'dita_step')) {
      expect(chain).toEqual(['task', 'taskbody', 'steps']);
    }

    expect(validatePmStructure(state.doc)).toEqual([]);
    const outXml = pmDocToXml(state.doc);
    expect(outXml).toContain('<steps>');
    expect(outXml.match(/<step>\n/g)?.length).toBe(1);
  });

  it('re-anchors a <note> request inside <p> to a sibling block and keeps the paragraph whole', () => {
    const conceptSample = DITA_SAMPLE_DOCUMENTS.find((d) => d.id === 'sample-concept')!;
    const { pmDoc } = xmlToPmDoc(conceptSample.xml);
    let state = EditorState.create({ doc: pmDoc });

    const firstP = findNodes(pmDoc, 'dita_p')[0]!;
    const pContentSize = firstP.node.content.size;
    const pChildTags = childTags(firstP.node);
    const pCountBefore = findNodes(pmDoc, 'dita_p').length;

    const ok = insertBlockDitaElementAtPos('note', firstP.pos + 2)(state, (tr) => {
      state = state.apply(tr);
    });
    expect(ok).toBe(true);

    const paragraphs = findNodes(state.doc, 'dita_p');
    expect(paragraphs).toHaveLength(pCountBefore + 1);
    // The original <p> keeps every child (no split at the stale offset)
    expect(paragraphs[0]!.node.content.size).toBe(pContentSize);
    expect(childTags(paragraphs[0]!.node)).toEqual(pChildTags);

    const notes = findNodes(state.doc, 'dita_note');
    expect(notes).toHaveLength(2);
    // The new <note> is a direct sibling in <conbody>, right after the untouched <p>
    expect(notes[0]!.pos).toBeGreaterThan(firstP.pos + firstP.node.nodeSize - 1);
    expect(ancestorChains(state.doc, 'dita_note')[0]).toEqual(['concept', 'conbody']);

    expect(validatePmStructure(state.doc)).toEqual([]);
    const outXml = pmDocToXml(state.doc);
    expect(outXml).toContain(
      '<p>DITA（Darwin Information Typing Architecture）是一套基于 XML 的开放技术文档标准，核心强调<b>模块化</b>、<i>语义化</i>与<u>多渠道发布</u>。</p>',
    );
    expect(outXml.indexOf('<note type="note">')).toBeGreaterThan(
      outXml.indexOf('<u>多渠道发布</u>。</p>'),
    );
  });
});

/**
 * `<keyword>` / `<xref>` / `<ph>` are rendered by `DitaRefInlineNodeView`, which puts the resolved
 * keyref badge and the jump button *beside* `contentDOM`. Their Oxygen pills must therefore wrap
 * OUTSIDE that NodeView dom (`pos` / `pos + nodeSize`) so the resolved value stays inside the tags.
 */
describe('Outer-wrapped inline ref tags (keyword / xref / ph)', () => {
  const INLINE_REF_TYPES = ['dita_keyword', 'dita_xref', 'dita_ph'] as const;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="c"><title>T</title><conbody><p>A <keyword keyref="prod_name">Widget</keyword> B <xref href="x.dita" scope="local" format="dita">see also</xref> C <ph>inline</ph>.</p></conbody></concept>`;

  function tagWidgetsOf(
    set: ReturnType<typeof collectDitaDecorations>,
    direction: 'open' | 'close',
    pos: number,
    tagName: string,
  ) {
    return set.find().filter((d) => {
      const key = String(d.spec.key ?? '');
      return key.startsWith(`ox-${direction}-${pos}-${tagName}-`);
    });
  }

  it('places open/close pills at pos and pos + nodeSize, outside the NodeView dom', () => {
    const { pmDoc } = xmlToPmDoc(xml);
    const deco = collectDitaDecorations(pmDoc, 'full', null, noopCallbacks);
    const all = deco.find();

    for (const typeName of INLINE_REF_TYPES) {
      const found = findNodes(pmDoc, typeName);
      expect(found.length, `${typeName} must exist in the fixture`).toBe(1);
      const { node, pos } = found[0]!;
      const tagName = ditaTagOf(node);

      const open = tagWidgetsOf(deco, 'open', pos, tagName);
      const close = tagWidgetsOf(deco, 'close', pos, tagName);
      expect(open, `${tagName} opening pill`).toHaveLength(1);
      expect(close, `${tagName} closing pill`).toHaveLength(1);
      // Widget decorations are zero-width: `from === to === position`.
      expect(open[0]!.from).toBe(pos);
      expect(open[0]!.to).toBe(pos);
      expect(close[0]!.from).toBe(pos + node.nodeSize);
      expect(close[0]!.to).toBe(pos + node.nodeSize);

      // The old interior insertion points (`pos + 1`, `pos + nodeSize - 1`) must not host pills.
      const interior = all.filter((d) => {
        const key = String(d.spec.key ?? '');
        const isTagPill =
          (key.startsWith('ox-open-') || key.startsWith('ox-close-')) &&
          key.includes(`-${tagName}-`);
        return isTagPill && (d.from === pos + 1 || d.from === pos + node.nodeSize - 1);
      });
      expect(interior, `${tagName} pills must not sit inside contentDOM`).toHaveLength(0);
    }
  });

  it('marks both pills with data-ox-active="true" when the caret is inside the element', () => {
    const { pmDoc } = xmlToPmDoc(xml);

    for (const typeName of INLINE_REF_TYPES) {
      const { node, pos } = findNodes(pmDoc, typeName)[0]!;
      const tagName = ditaTagOf(node);
      // The caret sits on the first text character of the inline element.
      const caret = pos + 2;
      const activeDeco = collectDitaDecorations(pmDoc, 'full', null, noopCallbacks, caret);

      withFakeDocument(() => {
        for (const direction of ['open', 'close'] as const) {
          const widget = tagWidgetsOf(activeDeco, direction, pos, tagName)[0]!;
          const dom = (widget as unknown as { type: WidgetDecorationType }).type.toDOM(
            {},
            () => pos,
          ) as unknown as FakeDomElement;
          expect(dom.dataset.oxActive, `${tagName} ${direction}`).toBe('true');
        }
      });

      // No caret inside (selectionPos `null`) → the pills stay in their idle styling.
      const idleDeco = collectDitaDecorations(pmDoc, 'full', null, noopCallbacks);
      withFakeDocument(() => {
        const widget = tagWidgetsOf(idleDeco, 'open', pos, tagName)[0]!;
        const dom = (widget as unknown as { type: WidgetDecorationType }).type.toDOM(
          {},
          () => pos,
        ) as unknown as FakeDomElement;
        expect(dom.dataset.oxActive, `${tagName} idle open`).toBeUndefined();
      });
    }
  });
});
