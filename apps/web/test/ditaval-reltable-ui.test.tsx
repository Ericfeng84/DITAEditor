// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DitavalVisualEditor } from '../src/components/DitavalVisualEditor';
import { NewDitavalDialog } from '../src/components/NewDitavalDialog';
import { FileExplorerPanel } from '../src/components/FileExplorerPanel';
import { ReltableEditorPane } from '../src/map-tree/ReltableEditorPane';
import type { FileLock } from '../src/services/git-api';
import type { WorkspaceFileNode } from '../src/services/workspace-api';
import { translate } from '../src/i18n/index.js';

/**
 * Phase 25 Stage 4 — `.ditaval` dual-mode visual editor + `<reltable>` visual matrix editor.
 *
 * The assertions deliberately go through the rendered controls and the emitted XML rather than
 * internal state: the contract is that one click produces exactly one lossless buffer replacement
 * (or, when the document is not checked out, a nudge and no write at all).
 */

const DITAVAL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE val PUBLIC "-//OASIS//DTD DITA DITAVAL//EN" "ditaval.dtd">
<val>
  <!-- internal build only -->
  <prop att="audience" val="admin" action="include"/>
  <prop att="otherprops" val="internal" action="exclude"/>
  <revprop val="2.4" action="flag" changebar="style:solid"/>
</val>
`;

const MAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map>
  <title>Root</title>
  <topicref href="../concepts/intro.dita"/>
</map>
`;

const MAP_WITH_RELTABLE = `<?xml version="1.0" encoding="UTF-8"?>
<map>
  <title>Root</title>
  <reltable>
    <relheader>
      <relcolspec type="concept"/>
      <relcolspec type="task"/>
      <relcolspec type="reference"/>
    </relheader>
    <relrow>
      <relcell/>
      <relcell/>
      <relcell/>
    </relrow>
  </reltable>
</map>
`;

const t = (key: Parameters<typeof translate>[1]) => translate('zh-CN', key);

// jsdom has no native `<dialog>` imperative API; emulate the parts `NewDitavalDialog` relies on.
beforeAll(() => {
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  if (typeof proto.showModal !== 'function') {
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    proto.close = function (this: HTMLDialogElement, value?: string) {
      if (!this.hasAttribute('open')) return;
      this.returnValue = value ?? '';
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
    Object.defineProperty(proto, 'open', {
      configurable: true,
      get(this: HTMLDialogElement) {
        return this.hasAttribute('open');
      },
    });
  }
});

afterEach(() => {
  cleanup();
});

describe('DitavalVisualEditor', () => {
  it('adds a <prop> rule through one lossless buffer replacement', () => {
    const onChangeXml = vi.fn();
    render(
      <DitavalVisualEditor
        filePath="ditaval/filter.ditaval"
        xml={DITAVAL_XML}
        onChangeXml={onChangeXml}
        onOpenSourceMode={vi.fn()}
        isActivePreview={false}
        onSetActivePreview={vi.fn()}
        profilingCatalog={{ audience: ['admin', 'guest'] }}
      />,
    );

    fireEvent.click(screen.getByTestId('ditaval-add-prop-rule'));

    expect(onChangeXml).toHaveBeenCalledTimes(1);
    const next = onChangeXml.mock.calls[0]?.[0] as string;
    // Lossless: the declaration, DOCTYPE and the authored comment all survive.
    expect(next).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(next).toContain('<!DOCTYPE val PUBLIC "-//OASIS//DTD DITA DITAVAL//EN" "ditaval.dtd">');
    expect(next).toContain('<!-- internal build only -->');
    expect(next).toContain('<prop att="audience" action="exclude"/>');
    // The untouched rules keep their original order and attributes.
    expect(next).toContain('<prop att="audience" val="admin" action="include"/>');
    expect(next).toContain('<revprop val="2.4" action="flag" changebar="style:solid"/>');
  });

  it('adds a <revprop> rule from its own button', () => {
    const onChangeXml = vi.fn();
    render(
      <DitavalVisualEditor
        filePath="ditaval/filter.ditaval"
        xml={DITAVAL_XML}
        onChangeXml={onChangeXml}
        onOpenSourceMode={vi.fn()}
        isActivePreview={false}
        onSetActivePreview={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('ditaval-add-revprop-rule'));
    const next = onChangeXml.mock.calls[0]?.[0] as string;
    expect(next).toContain('<revprop action="flag"/>');
  });

  it('switches the global default action', () => {
    const onChangeXml = vi.fn();
    render(
      <DitavalVisualEditor
        filePath="ditaval/filter.ditaval"
        xml={DITAVAL_XML}
        onChangeXml={onChangeXml}
        onOpenSourceMode={vi.fn()}
        isActivePreview={false}
        onSetActivePreview={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('ditaval-default-exclude'));
    const next = onChangeXml.mock.calls[0]?.[0] as string;
    expect(next).toContain('<prop action="exclude"/>');
  });

  it('never writes while read-only and nudges instead', () => {
    const onChangeXml = vi.fn();
    const onReadOnlyEditAttempt = vi.fn();
    render(
      <DitavalVisualEditor
        filePath="ditaval/filter.ditaval"
        xml={DITAVAL_XML}
        readOnly
        onReadOnlyEditAttempt={onReadOnlyEditAttempt}
        onChangeXml={onChangeXml}
        onOpenSourceMode={vi.fn()}
        isActivePreview={false}
        onSetActivePreview={vi.fn()}
      />,
    );

    expect(screen.getByTestId('ditaval-readonly-banner')).toBeTruthy();
    fireEvent.click(screen.getByTestId('ditaval-add-prop-rule'));
    fireEvent.click(screen.getByTestId('ditaval-default-exclude'));

    expect(onChangeXml).not.toHaveBeenCalled();
    expect(onReadOnlyEditAttempt).toHaveBeenCalledTimes(2);
  });

  it('renders unset colour swatches as an empty state instead of solid black', () => {
    render(
      <DitavalVisualEditor
        filePath="ditaval/filter.ditaval"
        xml={DITAVAL_XML}
        onChangeXml={vi.fn()}
        onOpenSourceMode={vi.fn()}
        isActivePreview={false}
        onSetActivePreview={vi.fn()}
      />,
    );

    fireEvent.click(screen.getAllByTestId('ditaval-rule-flags')[0]!);
    // The colour field renders a transparent native picker plus a hex text input, both labelled.
    const picker = screen.getAllByLabelText(t('ditaval.flag.color'))[0] as HTMLInputElement;
    const swatch = picker.closest('[data-testid="ditaval-color-swatch"]') as HTMLElement;
    // An unset `<prop>` colour must not paint `#000000`.
    expect(swatch.getAttribute('data-color-set')).toBe('false');
    expect(swatch.getAttribute('style')).toBeNull();
    expect(swatch.className).toContain('border-dashed');
    // The native picker stays a transparent overlay on top of the visible swatch.
    expect(picker.className).toContain('opacity-0');
    expect(picker.value).toBe('#000000');
    // The expanded Flag styling drawer sits on its own bordered sub-panel.
    const drawer = swatch.closest('.border-t') as HTMLElement | null;
    expect(drawer?.className).toContain('border-slate-200');
    expect(drawer?.className).toContain('bg-slate-50/80');
  });

  it('paints the real colour once a flagged colour is authored', () => {
    render(
      <DitavalVisualEditor
        filePath="ditaval/filter.ditaval"
        xml={DITAVAL_XML.replace(
          '<prop att="audience" val="admin" action="include"/>',
          '<prop att="audience" val="admin" action="flag" color="#cc0000"/>',
        )}
        onChangeXml={vi.fn()}
        onOpenSourceMode={vi.fn()}
        isActivePreview={false}
        onSetActivePreview={vi.fn()}
      />,
    );

    fireEvent.click(screen.getAllByTestId('ditaval-rule-flags')[0]!);
    const picker = screen.getAllByLabelText(t('ditaval.flag.color'))[0] as HTMLInputElement;
    const swatch = picker.closest('[data-testid="ditaval-color-swatch"]') as HTMLElement;
    expect(swatch.getAttribute('data-color-set')).toBe('true');
    expect(swatch.getAttribute('style')).toContain('background-color');
    expect(picker.value).toBe('#cc0000');
  });

  it('keeps the expanded Flag drawer on the same rule when <style-conflict> appears', () => {
    function StatefulEditor() {
      const [xml, setXml] = useState(DITAVAL_XML);
      return (
        <DitavalVisualEditor
          filePath="ditaval/filter.ditaval"
          xml={xml}
          onChangeXml={setXml}
          onOpenSourceMode={vi.fn()}
          isActivePreview={false}
          onSetActivePreview={vi.fn()}
        />
      );
    }

    render(<StatefulEditor />);
    const flagButtons = () => screen.getAllByTestId('ditaval-rule-flags');
    fireEvent.click(flagButtons()[2]!);
    expect(flagButtons()[2]?.getAttribute('aria-expanded')).toBe('true');
    expect(flagButtons()[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByTestId('ditaval-startFlag-imageref')).toHaveLength(1);

    // Authoring a global `<style-conflict>` for the first time inserts it as the first child of
    // `<val>`, shifting every `<prop>`'s `elementIndex` by one: the drawer must not jump rows.
    const fgFields = screen.getAllByLabelText(t('ditaval.conflict.fg')) as HTMLInputElement[];
    fireEvent.change(fgFields[1]!, { target: { value: '#cc0000' } });

    expect(screen.getByTestId('ditaval-conflict-clear')).toBeTruthy();
    expect(flagButtons()).toHaveLength(3);
    expect(flagButtons()[2]?.getAttribute('aria-expanded')).toBe('true');
    expect(flagButtons()[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByTestId('ditaval-startFlag-imageref')).toHaveLength(1);
  });

  it('falls back to XML source when the buffer is malformed', () => {
    const onOpenSourceMode = vi.fn();
    render(
      <DitavalVisualEditor
        filePath="ditaval/filter.ditaval"
        xml={'<val><prop att="audience"></val>'}
        onChangeXml={vi.fn()}
        onOpenSourceMode={onOpenSourceMode}
        isActivePreview={false}
        onSetActivePreview={vi.fn()}
      />,
    );

    expect(screen.getByText(t('ditaval.parseErrorTitle'))).toBeTruthy();
    fireEvent.click(screen.getByTestId('ditaval-fix-in-source'));
    expect(onOpenSourceMode).toHaveBeenCalledTimes(1);
  });

  it('exposes the active-preview affordance', () => {
    const onSetActivePreview = vi.fn();
    render(
      <DitavalVisualEditor
        filePath="ditaval/filter.ditaval"
        xml={DITAVAL_XML}
        onChangeXml={vi.fn()}
        onOpenSourceMode={vi.fn()}
        isActivePreview
        onSetActivePreview={onSetActivePreview}
      />,
    );

    expect(screen.getByTestId('ditaval-active-badge')).toBeTruthy();
    fireEvent.click(screen.getByTestId('ditaval-set-active-preview'));
    expect(onSetActivePreview).toHaveBeenCalledTimes(1);
  });
});

describe('NewDitavalDialog', () => {
  it('submits the file name, folder, description and starter flag', () => {
    const onCreate = vi.fn();
    render(<NewDitavalDialog open onClose={vi.fn()} onCreate={onCreate} />);

    fireEvent.change(screen.getByTestId('new-ditaval-file'), {
      target: { value: 'release.ditaval' },
    });
    fireEvent.change(screen.getByTestId('new-ditaval-desc'), {
      target: { value: 'Release filter' },
    });
    fireEvent.click(screen.getByTestId('new-ditaval-submit'));

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0]).toEqual({
      fileName: 'release.ditaval',
      targetDir: 'ditaval',
      description: 'Release filter',
      starterRules: true,
    });
  });

  it('can opt out of the starter rules', () => {
    const onCreate = vi.fn();
    render(<NewDitavalDialog open onClose={vi.fn()} onCreate={onCreate} />);

    fireEvent.click(screen.getByTestId('new-ditaval-starter'));
    fireEvent.click(screen.getByTestId('new-ditaval-submit'));

    expect((onCreate.mock.calls[0]?.[0] as { starterRules: boolean }).starterRules).toBe(false);
  });
});

describe('ReltableEditorPane', () => {
  it('creates a classic 3-column table with a matching row', () => {
    const onUpdateMapXml = vi.fn();
    render(
      <ReltableEditorPane
        mapPath="maps/root.ditamap"
        xml={MAP_XML}
        onUpdateMapXml={onUpdateMapXml}
        topicFiles={['concepts/intro.dita']}
      />,
    );

    fireEvent.click(screen.getByTestId('reltable-create-classic'));

    expect(onUpdateMapXml).toHaveBeenCalledTimes(1);
    const next = onUpdateMapXml.mock.calls[0]?.[0] as string;
    expect(next).toContain('<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">');
    expect(next).toContain('<topicref href="../concepts/intro.dita"/>');
    expect(next).toContain('<relcolspec type="concept"/>');
    expect(next).toContain('<relcolspec type="task"/>');
    expect(next).toContain('<relcolspec type="reference"/>');
    expect(next.match(/<relcell\/>/g)?.length).toBe(3);
  });

  it('adds a topic entry through the searchable cell picker', () => {
    const onUpdateMapXml = vi.fn();
    render(
      <ReltableEditorPane
        mapPath="maps/root.ditamap"
        xml={MAP_WITH_RELTABLE}
        onUpdateMapXml={onUpdateMapXml}
        topicFiles={['concepts/intro.dita', 'tasks/install.dita']}
        topicTitles={{ 'concepts/intro.dita': 'Introduction' }}
        topicTypes={{ 'concepts/intro.dita': 'concept', 'tasks/install.dita': 'task' }}
      />,
    );

    fireEvent.click(screen.getAllByTestId('reltable-cell-add')[0] as HTMLElement);
    expect(screen.getByTestId('reltable-cell-picker')).toBeTruthy();
    fireEvent.click(screen.getAllByTestId('reltable-picker-option')[0] as HTMLElement);

    expect(onUpdateMapXml).toHaveBeenCalledTimes(1);
    const next = onUpdateMapXml.mock.calls[0]?.[0] as string;
    // The first column is `concept`, so the concept topic is offered (and picked) first.
    expect(next).toContain('<topicref href="../concepts/intro.dita"/>');
  });

  it('accepts a dropped map-tree topic payload and computes the relative href', () => {
    const onUpdateMapXml = vi.fn();
    render(
      <ReltableEditorPane
        mapPath="maps/root.ditamap"
        xml={MAP_WITH_RELTABLE}
        onUpdateMapXml={onUpdateMapXml}
        topicFiles={[]}
      />,
    );

    const cell = screen.getAllByTestId('reltable-cell')[0] as HTMLElement;
    const dataTransfer = {
      getData: (type: string) =>
        type === 'application/x-dita-map-topic'
          ? JSON.stringify({ path: 'tasks/install.dita' })
          : '',
      dropEffect: 'copy',
    };
    fireEvent.dragOver(cell, { dataTransfer });
    fireEvent.drop(cell, { dataTransfer });

    expect(onUpdateMapXml).toHaveBeenCalledTimes(1);
    expect(onUpdateMapXml.mock.calls[0]?.[0] as string).toContain(
      '<topicref href="../tasks/install.dita"/>',
    );
  });

  it('never writes while read-only and nudges instead', () => {
    const onUpdateMapXml = vi.fn();
    const onReadOnlyEditAttempt = vi.fn();
    render(
      <ReltableEditorPane
        mapPath="maps/root.ditamap"
        xml={MAP_XML}
        readOnly
        onReadOnlyEditAttempt={onReadOnlyEditAttempt}
        onUpdateMapXml={onUpdateMapXml}
        topicFiles={[]}
      />,
    );

    fireEvent.click(screen.getByTestId('reltable-create-classic'));
    expect(onUpdateMapXml).not.toHaveBeenCalled();
    expect(onReadOnlyEditAttempt).toHaveBeenCalledTimes(1);
  });
});

describe('FileExplorerPanel .ditaval check-out support', () => {
  const lock = (filePath: string): FileLock => ({
    id: `lock-${filePath}`,
    projectId: 'p1',
    branch: 'main',
    filePath,
    userId: 'u2',
    userName: 'Ada',
    userColor: '#ff0000',
    userRole: 'writer',
    lockedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    expired: false,
  });

  const files: WorkspaceFileNode[] = [
    { name: 'filter.ditaval', path: 'ditaval/filter.ditaval', kind: 'ditaval' },
    { name: 'intro.dita', path: 'concepts/intro.dita', kind: 'topic' },
  ];

  it('renders a lock badge for a .ditaval held by somebody else', () => {
    render(
      <FileExplorerPanel
        files={files}
        activeTabPath={null}
        activeRootMapPath={null}
        maps={[]}
        topicTitles={{}}
        onOpenFile={vi.fn()}
        onActivateMap={vi.fn()}
        onSelectRootMap={vi.fn()}
        onNewTopic={vi.fn()}
        onNewMap={vi.fn()}
        onCreateFolder={vi.fn()}
        onRenameFile={vi.fn()}
        onDeleteFile={vi.fn()}
        locks={[lock('ditaval/filter.ditaval')]}
        currentUserId="u1"
      />,
    );

    const badge = screen.getByTestId('file-lock-badge');
    expect(badge.getAttribute('data-lock-owner')).toBe('other');
  });

  it('offers a "New .ditaval" action and publishes a drag payload on rows', () => {
    const onNewDitaval = vi.fn();
    render(
      <FileExplorerPanel
        files={files}
        activeTabPath={null}
        activeRootMapPath={null}
        maps={[]}
        topicTitles={{}}
        onOpenFile={vi.fn()}
        onActivateMap={vi.fn()}
        onSelectRootMap={vi.fn()}
        onNewTopic={vi.fn()}
        onNewMap={vi.fn()}
        onNewDitaval={onNewDitaval}
        onCreateFolder={vi.fn()}
        onRenameFile={vi.fn()}
        onDeleteFile={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('files-new-ditaval'));
    expect(onNewDitaval).toHaveBeenCalledTimes(1);

    const row = screen
      .getAllByTestId('file-row')
      .find((node) => node.getAttribute('data-file-path') === 'ditaval/filter.ditaval');
    expect(row?.getAttribute('draggable')).toBe('true');
  });
});
