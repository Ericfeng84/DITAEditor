// @vitest-environment jsdom
import React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../src/components/DiffViewer.js', () => ({
  DiffViewer: ({ oldText, newText }: { oldText: string; newText: string }) => (
    <div data-testid="diff-viewer-mock">{`${oldText}\u0000${newText}`}</div>
  ),
}));

import { useLocaleStore } from '../src/i18n/locale.js';
import { t as translate } from '../src/i18n/index.js';
import {
  WorkspaceSearchPanel,
  INITIAL_SEARCH_FORM,
  composeWorkspaceSearchQuery,
} from '../src/components/WorkspaceSearchPanel.js';
import { WhereUsedDrawer } from '../src/components/WhereUsedDrawer.js';
import { SafeRefactorDialog } from '../src/components/SafeRefactorDialog.js';
import { DeleteImpactDialog } from '../src/components/DeleteImpactDialog.js';
import { LeftSidebar } from '../src/components/LeftSidebar.js';
import { MapTreePanel } from '../src/map-tree/MapTreePanel.js';
import type { WorkspaceSearchResult, WhereUsedResult } from '@dita/core';
import {
  createMemoryWorkspaceIndex,
  runMemoryHealth,
  type RefactorAffectedFile,
  type RefactorPreviewResult,
  type ReplacePreviewResponse,
} from '../src/services/search-refactor-api.js';
import {
  makeRefactorPathRemapper,
  refactorExpectedHashes,
  refactorReloadPaths,
  whereUsedSafeRenameRequest,
} from '../src/services/refactor-sync.js';

const t = (key: string, params?: Record<string, string | number>) =>
  translate(key as never, params as never);

beforeAll(() => {
  // jsdom has no CSS.supports-driven focusgroup; the component falls back to a roving tabindex.
  if (!('focusGroup' in HTMLElement.prototype)) {
    // no-op: the fallback path is what we exercise
  }
});

beforeEach(() => {
  cleanup();
  useLocaleStore.setState({ locale: 'en' });
  vi.clearAllMocks();
});

const topicXml = '<topic id="t1"><title>T</title><body><p>hello</p></body></topic>';
const otherXml = '<topic id="t2"><title>O</title><body><xref href="t1.dita"/></body></topic>';

function searchResult(): WorkspaceSearchResult {
  return {
    mode: 'plain',
    totalMatches: 2,
    totalFiles: 2,
    truncated: false,
    durationMs: 12,
    warnings: [],
    files: [
      {
        filePath: 'topics/t1.dita',
        fileKind: 'topic',
        title: 'T',
        rootTag: 'topic',
        matches: [
          {
            id: 'm1',
            filePath: 'topics/t1.dita',
            line: 3,
            column: 4,
            startOffset: 40,
            endOffset: 45,
            matchedText: 'hello',
            lineText: '<p>hello</p>',
            matchStartInLine: 3,
            matchEndInLine: 8,
            elementPath: [0, 0, 0],
            replaceable: true,
          },
        ],
      },
      {
        filePath: 'topics/t2.dita',
        fileKind: 'topic',
        rootTag: 'topic',
        matches: [
          {
            id: 'm2',
            filePath: 'topics/t2.dita',
            line: 2,
            column: 5,
            startOffset: 20,
            endOffset: 25,
            matchedText: 'hello',
            lineText: '<title>hello</title>',
            matchStartInLine: 7,
            matchEndInLine: 12,
            replaceable: true,
          },
        ],
      },
    ],
  };
}

function whereUsedResult(): WhereUsedResult {
  return {
    target: { kind: 'file', filePath: 'topics/t1.dita' },
    rootMapPath: 'main.ditamap',
    totalCount: 2,
    directCount: 1,
    indirectCount: 1,
    references: [
      {
        id: 'e1',
        kind: 'xref',
        sourceFilePath: 'topics/t2.dita',
        sourceTagName: 'xref',
        attrName: 'href',
        rawValue: 't1.dita',
        line: 2,
        column: 5,
        elementPath: [0, 0],
        contextSnippet: '<xref href="t1.dita"/>',
        targetFilePath: 'topics/t1.dita',
      },
      {
        id: 'e2',
        kind: 'keyref',
        sourceFilePath: 'maps/sub.ditamap',
        sourceTagName: 'topicref',
        attrName: 'keyref',
        rawValue: 'k1',
        line: 7,
        column: 3,
        elementPath: [0],
        contextSnippet: '<topicref keyref="k1"/>',
        targetFilePath: 'topics/t1.dita',
        targetKeyName: 'k1',
        viaKey: 'k1',
      },
    ],
  };
}

function affectedFile(overrides: Partial<RefactorAffectedFile> = {}): RefactorAffectedFile {
  return {
    filePath: 'topics/t1.dita',
    role: 'primary',
    isBinary: false,
    beforeXml: topicXml,
    afterXml: topicXml.replace('T', 'U'),
    edits: [],
    editCount: 1,
    baseHash: 'abc',
    wellFormed: true,
    lockStatus: 'owned',
    ...overrides,
  };
}

function refactorPreview(overrides: Partial<RefactorPreviewResult> = {}): RefactorPreviewResult {
  return {
    kind: 'rename-file',
    canApply: true,
    blockingErrors: [],
    warnings: [],
    notes: [],
    preservedIndirectCount: 1,
    lockConflicts: [],
    affectedFiles: [affectedFile()],
    ...overrides,
  };
}

function replacePreview(overrides: Partial<ReplacePreviewResponse> = {}): ReplacePreviewResponse {
  return {
    mode: 'plain',
    replacement: 'hi',
    totalReplacements: 2,
    wellFormed: true,
    canApply: true,
    warnings: [],
    files: [
      {
        filePath: 'topics/t1.dita',
        beforeXml: topicXml,
        afterXml: topicXml.replace('hello', 'hi'),
        matchCount: 1,
        replacedMatchIds: ['m1'],
        baseHash: 'h1',
        wellFormed: true,
        lockStatus: 'owned',
      },
      {
        filePath: 'topics/t2.dita',
        beforeXml: otherXml,
        afterXml: otherXml,
        matchCount: 1,
        replacedMatchIds: ['m2'],
        baseHash: 'h2',
        wellFormed: false,
        xmlError: 'unclosed tag',
        lockStatus: 'locked-by-other',
        lockedBy: { userId: 'u2', userName: 'Bob' },
      },
    ],
    lockConflicts: [{ filePath: 'topics/t2.dita', userId: 'u2', userName: 'Bob' }],
    ...overrides,
  };
}

describe('WorkspaceSearchPanel', () => {
  it('renders explicit modes and grouped controls instead of the old toolbar', () => {
    render(
      <WorkspaceSearchPanel
        canWrite
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    expect(screen.getByTestId('workspace-search-panel').getAttribute('data-view')).toBe('search');
    const modeGroup = screen.getByRole('radiogroup', { name: t('sr.modeAria') });
    expect(within(modeGroup).getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByTestId('sr-mode-plain').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('sr-mode-regex').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('sr-mode-xpath').getAttribute('aria-checked')).toBe('false');
    // Element/attribute search remains an API capability, not a fourth UI mode.
    expect(screen.queryByTestId('sr-mode-element-attr')).toBeNull();
    expect(screen.queryByTestId('sr-mode-select')).toBeNull();
    expect(screen.queryByTestId('sr-element-filter')).toBeNull();
    expect(screen.getByTestId('sr-scope-select')).toBeTruthy();
    expect(screen.getByText(t('sr.group.mode'))).toBeTruthy();
    expect(screen.getByText(t('sr.group.scope'))).toBeTruthy();
    expect(screen.getByText(t('sr.group.match'))).toBeTruthy();
    for (const testId of [
      'sr-toggle-case-sensitive',
      'sr-toggle-whole-word',
      'sr-toggle-text-only',
      'sr-filters-toggle',
      'sr-scope-select',
      'sr-mode-plain',
      'sr-mode-regex',
      'sr-mode-xpath',
    ]) {
      expect(screen.getByTestId(testId)).toBeTruthy();
    }
    expect(screen.getByTestId('sr-toggle-case-sensitive').textContent).toContain(
      t('sr.toggle.caseSensitive'),
    );
    expect(screen.getByTestId('sr-toggle-case-sensitive').getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.queryByTestId('sr-xpath-examples')).toBeNull();
  });

  it('switches modes explicitly and makes XPath a read-only query language', () => {
    const onSearch = vi.fn();
    render(
      <WorkspaceSearchPanel
        canWrite
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={onSearch}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    fireEvent.change(screen.getByTestId('sr-query-input'), { target: { value: 'hello.*' } });
    fireEvent.click(screen.getByTestId('sr-mode-regex'));
    expect(screen.getByTestId('sr-mode-regex').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('sr-run'));
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onSearch.mock.calls[0]?.[0].mode).toBe('regex');

    fireEvent.click(screen.getByTestId('sr-mode-xpath'));
    expect(screen.getByTestId('sr-mode-xpath').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('sr-xpath-examples')).toBeTruthy();
    expect(screen.getByTestId('sr-xpath-example-0')).toBeTruthy();
    expect(screen.getByText(t('sr.group.examples'))).toBeTruthy();
    for (const testId of [
      'sr-toggle-case-sensitive',
      'sr-toggle-whole-word',
      'sr-toggle-text-only',
    ]) {
      expect(screen.queryByTestId(testId)).toBeNull();
    }
    // Scope and filters stay put while the match row becomes the example row.
    expect(screen.getByTestId('sr-scope-select')).toBeTruthy();
    expect(screen.getByTestId('sr-filters-toggle')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sr-run'));
    expect(onSearch).toHaveBeenCalledTimes(2);
    expect(onSearch.mock.calls[1]?.[0].mode).toBe('xpath');

    // A quick example fills the query and keeps focus in the box for immediate editing.
    fireEvent.change(screen.getByTestId('sr-xpath-examples'), {
      target: { value: "//note[@type='warning']" },
    });
    const queryInput = screen.getByTestId('sr-query-input') as HTMLInputElement;
    expect(queryInput.value).toBe("//note[@type='warning']");
    expect(document.activeElement).toBe(queryInput);

    fireEvent.click(screen.getByTestId('sr-mode-plain'));
    expect(screen.getByTestId('sr-mode-plain').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('sr-toggle-case-sensitive')).toBeTruthy();
    expect(screen.queryByTestId('sr-xpath-examples')).toBeNull();
  });

  it('keeps scope visible and sends only the context that scope needs', () => {
    const onSearch = vi.fn();
    render(
      <WorkspaceSearchPanel
        canWrite
        currentFilePath="topics/t1.dita"
        rootMapPath="maps/root.ditamap"
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={onSearch}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    const scope = screen.getByTestId('sr-scope-select') as HTMLSelectElement;
    fireEvent.change(screen.getByTestId('sr-query-input'), { target: { value: 'hello' } });
    expect(scope.value).toBe('workspace');
    fireEvent.click(screen.getByTestId('sr-run'));
    expect(onSearch.mock.calls[0]?.[0]).toMatchObject({ scope: 'workspace' });
    expect('currentFilePath' in onSearch.mock.calls[0]![0]).toBe(false);
    expect('rootMapPath' in onSearch.mock.calls[0]![0]).toBe(false);

    fireEvent.change(scope, { target: { value: 'current-file' } });
    fireEvent.click(screen.getByTestId('sr-run'));
    expect(onSearch.mock.calls[1]?.[0]).toMatchObject({
      scope: 'current-file',
      currentFilePath: 'topics/t1.dita',
    });
    expect('rootMapPath' in onSearch.mock.calls[1]![0]).toBe(false);

    fireEvent.change(scope, { target: { value: 'active-map-closure' } });
    fireEvent.click(screen.getByTestId('sr-run'));
    expect(onSearch.mock.calls[2]?.[0]).toMatchObject({
      scope: 'active-map-closure',
      rootMapPath: 'maps/root.ditamap',
    });
    expect('currentFilePath' in onSearch.mock.calls[2]![0]).toBe(false);
  });

  it('disables scopes that have no current file or root map', () => {
    render(
      <WorkspaceSearchPanel
        canWrite
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    expect(
      (screen.getByRole('option', { name: t('sr.scope.currentFile') }) as HTMLOptionElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('option', { name: t('sr.scope.activeMapClosure') }) as HTMLOptionElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('option', { name: t('sr.scope.workspace') }) as HTMLOptionElement).disabled,
    ).toBe(false);
  });

  it('shows active filters as removable chips and keeps the count in sync', () => {
    render(
      <WorkspaceSearchPanel
        canWrite
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('sr-filters-toggle'));
    const panel = screen.getByTestId('sr-filters-panel');
    fireEvent.click(within(panel).getByRole('button', { name: t('sr.fileKind.topic') }));
    fireEvent.click(within(panel).getByRole('button', { name: t('sr.topicType.task') }));
    fireEvent.change(screen.getByTestId('sr-filter-path-glob'), {
      target: { value: 'topics/**' },
    });
    expect(screen.getByTestId('sr-filter-chip-file-kinds')).toBeTruthy();
    expect(screen.getByTestId('sr-filter-chip-topic-types')).toBeTruthy();
    expect(screen.getByTestId('sr-filter-chip-path')).toBeTruthy();
    expect(screen.getByTestId('sr-filters-toggle').textContent).toContain('3');

    fireEvent.click(
      within(screen.getByTestId('sr-filter-chip-file-kinds')).getByRole('button'),
    );
    expect(screen.queryByTestId('sr-filter-chip-file-kinds')).toBeNull();
    expect(screen.getByTestId('sr-filters-toggle').textContent).toContain('2');

    fireEvent.click(screen.getByTestId('sr-filters-reset'));
    expect(screen.queryByTestId('sr-active-filters')).toBeNull();
  });

  it('marks results stale and blocks replace preview until the query is re-run', () => {
    const onPreviewReplace = vi.fn();
    render(
      <WorkspaceSearchPanel
        canWrite
        initialReplaceOpen
        result={searchResult()}
        lastExecutedQuery={{ mode: 'plain', query: 'hello', scope: 'workspace' }}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={onPreviewReplace}
      />,
    );
    expect(screen.getByTestId('sr-results-stale')).toBeTruthy();
    expect(screen.getByTestId('sr-replace-preview').hasAttribute('disabled')).toBe(true);

    fireEvent.change(screen.getByTestId('sr-query-input'), { target: { value: 'hello' } });
    expect(screen.queryByTestId('sr-results-stale')).toBeNull();
    expect(screen.getByTestId('sr-replace-preview').hasAttribute('disabled')).toBe(false);

    fireEvent.change(screen.getByTestId('sr-replace-input'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByTestId('sr-replace-preview'));
    expect(onPreviewReplace).toHaveBeenCalledTimes(1);
    // The preview must describe the results on screen, not a half-edited form.
    expect(onPreviewReplace.mock.calls[0]?.[0].query).toBe('hello');
  });

  it('adapts the query placeholder to scope and mode', () => {
    render(
      <WorkspaceSearchPanel
        canWrite
        currentFilePath="topics/t1.dita"
        rootMapPath="maps/root.ditamap"
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    const input = screen.getByTestId('sr-query-input') as HTMLInputElement;
    const scope = screen.getByTestId('sr-scope-select') as HTMLSelectElement;
    expect(input.placeholder).toBe(t('sr.queryPlaceholder.workspace'));
    fireEvent.change(scope, { target: { value: 'current-file' } });
    expect(input.placeholder).toBe(t('sr.queryPlaceholder.currentFile'));
    fireEvent.change(scope, { target: { value: 'active-map-closure' } });
    expect(input.placeholder).toBe(t('sr.queryPlaceholder.activeMap'));
    fireEvent.click(screen.getByTestId('sr-mode-xpath'));
    expect(input.placeholder).toBe(t('sr.queryPlaceholderXpath'));
  });

  it('can be driven by a controlled form so the host can preserve it across tool switches', () => {
    const onFormChange = vi.fn();
    const form = { ...INITIAL_SEARCH_FORM, mode: 'regex' as const };
    render(
      <WorkspaceSearchPanel
        canWrite
        form={form}
        onFormChange={onFormChange}
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    expect(screen.getByTestId('sr-mode-regex').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('sr-mode-plain'));
    expect(onFormChange).toHaveBeenCalledTimes(1);
    const updater = onFormChange.mock.calls[0]?.[0] as (prev: typeof form) => typeof form;
    expect(updater(form).mode).toBe('plain');
  });

  it('previews a replace only after IME composition has settled', () => {
    const onPreviewReplace = vi.fn();
    render(
      <WorkspaceSearchPanel
        canWrite
        initialReplaceOpen
        result={searchResult()}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={onPreviewReplace}
      />,
    );
    const replaceInput = screen.getByTestId('sr-replace-input');
    fireEvent.change(replaceInput, { target: { value: 'hi' } });
    // Confirming an IME candidate fires Enter while the composition is still open.
    fireEvent.keyDown(replaceInput, { key: 'Enter', keyCode: 229, isComposing: true });
    expect(onPreviewReplace).not.toHaveBeenCalled();
    fireEvent.keyDown(replaceInput, { key: 'Enter' });
    expect(onPreviewReplace).toHaveBeenCalledTimes(1);
    expect(onPreviewReplace.mock.calls[0]?.[1]).toBe('hi');
    expect(onPreviewReplace.mock.calls[0]?.[0].mode).toBe('plain');
  });

  it('groups matches per file and jumps to the clicked match', () => {
    const onOpenMatch = vi.fn();
    render(
      <WorkspaceSearchPanel
        canWrite
        result={searchResult()}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={onOpenMatch}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    expect(screen.getAllByTestId('sr-result-file')).toHaveLength(2);
    const firstMatch = screen.getAllByTestId('sr-result-match')[0]!;
    fireEvent.click(firstMatch);
    expect(onOpenMatch).toHaveBeenCalledTimes(1);
    expect(onOpenMatch.mock.calls[0]?.[0].filePath).toBe('topics/t1.dita');
  });

  it('keeps the replace row hidden for viewers and exposes it for writers', () => {
    const { rerender } = render(
      <WorkspaceSearchPanel
        canWrite={false}
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    expect(screen.queryByTestId('sr-replace-toggle')).toBeNull();
    rerender(
      <WorkspaceSearchPanel
        canWrite
        initialReplaceOpen
        result={searchResult()}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
      />,
    );
    expect(screen.getByTestId('sr-replace-toggle')).toBeTruthy();
    expect(screen.getByTestId('sr-replace-input')).toBeTruthy();
    expect(screen.getByTestId('sr-replace-preview')).toBeTruthy();
  });

  it('fetches health only when the Health tab is clicked', () => {
    const onRequestHealth = vi.fn();
    render(
      <WorkspaceSearchPanel
        canWrite
        result={null}
        searching={false}
        health={null}
        healthLoading={false}
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={onRequestHealth}
        onPreviewReplace={() => {}}
      />,
    );
    expect(onRequestHealth).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('sr-tab-health'));
    expect(onRequestHealth).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('sr-health')).toBeTruthy();
  });

  it('renders health metric cards and opens the where-used drawer from a reused target', () => {
    const onShowTargetReferences = vi.fn();
    render(
      <WorkspaceSearchPanel
        canWrite
        result={null}
        searching={false}
        health={{
          rootMapPath: 'main.ditamap',
          stats: {
            totalTopics: 4,
            totalMaps: 2,
            totalDitavals: 0,
            totalAssets: 1,
            totalReferences: 6,
            orphanTopicCount: 1,
            unmountedTopicCount: 1,
            unusedImageCount: 1,
          },
          orphanTopics: [{ filePath: 'topics/orphan.dita', rootTag: 'topic' }],
          unmountedTopics: [
            { filePath: 'topics/loose.dita', rootTag: 'topic', incomingRefCount: 2 },
          ],
          unusedImages: [{ filePath: 'images/unused.png' }],
          mostReusedTargets: [
            { kind: 'file', label: 'topics/t1.dita', filePath: 'topics/t1.dita', referenceCount: 3 },
          ],
        }}
        healthLoading={false}
        initialView="health"
        onSearch={() => {}}
        onOpenMatch={() => {}}
        onRequestHealth={() => {}}
        onPreviewReplace={() => {}}
        onShowTargetReferences={onShowTargetReferences}
      />,
    );
    expect(screen.getByTestId('sr-health')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sr-health-reused-item-0'));
    expect(onShowTargetReferences).toHaveBeenCalledTimes(1);
  });

  it('composes queries from the form state', () => {
    expect(composeWorkspaceSearchQuery(INITIAL_SEARCH_FORM)).toMatchObject({
      mode: 'plain',
      query: '',
      caseSensitive: false,
      wholeWord: false,
      textOnly: false,
    });
  });
});

describe('WhereUsedDrawer', () => {
  it('shows direct and indirect counts with viaKey labels and jumps on click', () => {
    const onJump = vi.fn();
    render(
      <WhereUsedDrawer
        open
        targetLabel="topics/t1.dita"
        target={{ kind: 'file', filePath: 'topics/t1.dita' }}
        result={whereUsedResult()}
        loading={false}
        error={null}
        canRename
        onClose={() => {}}
        onJump={onJump}
        onSafeRename={() => {}}
      />,
    );
    const drawer = screen.getByTestId('where-used-drawer');
    expect(drawer.getAttribute('role')).toBe('dialog');
    expect(within(drawer).getByText(t('sr.whereUsed.directLabel'))).toBeTruthy();
    expect(screen.getAllByTestId('where-used-row')).toHaveLength(2);
    expect(within(drawer).getByText(/k1/)).toBeTruthy();
    fireEvent.click(screen.getAllByTestId('where-used-row')[1]!);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump.mock.calls[0]?.[0].sourceFilePath).toBe('maps/sub.ditamap');
  });

  it('triggers safe rename only when writable and closes on Escape', () => {
    const onSafeRename = vi.fn();
    const onClose = vi.fn();
    render(
      <WhereUsedDrawer
        open
        targetLabel="topics/t1.dita"
        target={{ kind: 'file', filePath: 'topics/t1.dita' }}
        result={whereUsedResult()}
        loading={false}
        error={null}
        canRename
        onClose={onClose}
        onJump={() => {}}
        onSafeRename={onSafeRename}
      />,
    );
    fireEvent.click(screen.getByTestId('where-used-safe-rename'));
    expect(onSafeRename).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('filters references by kind', () => {
    render(
      <WhereUsedDrawer
        open
        targetLabel="topics/t1.dita"
        target={{ kind: 'file', filePath: 'topics/t1.dita' }}
        result={whereUsedResult()}
        loading={false}
        error={null}
        canRename={false}
        onClose={() => {}}
        onJump={() => {}}
      />,
    );
    expect(screen.getAllByTestId('where-used-row')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('where-used-filter-xref'));
    expect(screen.getAllByTestId('where-used-row')).toHaveLength(1);
  });
});

describe('SafeRefactorDialog', () => {
  const dirtyTab = { path: 'topics/t1.dita', fileName: 't1.dita' };

  it('blocks apply while a foreign lock exists and renders the diff preview', () => {
    render(
      <SafeRefactorDialog
        open
        mode="refactor"
        kind="rename-file"
        value="topics/t9.dita"
        onChangeValue={() => {}}
        preview={refactorPreview({
          canApply: false,
          lockConflicts: [{ filePath: 'topics/t1.dita', userId: 'u2', userName: 'Bob' }],
          affectedFiles: [
            affectedFile({
              lockStatus: 'locked-by-other',
              lockedBy: { userId: 'u2', userName: 'Bob' },
            }),
          ],
        })}
        previewing={false}
        canWrite
        onRefreshPreview={() => {}}
        onApplyRefactor={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('sr-lock-banner')).toBeTruthy();
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('diff-viewer-mock')).toBeTruthy();
  });

  it('applies a clean refactor and shows the indirect-preservation note', () => {
    const onApplyRefactor = vi.fn();
    render(
      <SafeRefactorDialog
        open
        mode="refactor"
        kind="rename-file"
        value="topics/t9.dita"
        onChangeValue={() => {}}
        preview={refactorPreview()}
        previewing={false}
        canWrite
        onRefreshPreview={() => {}}
        onApplyRefactor={onApplyRefactor}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(t('sr.refactor.preservedIndirect', { count: 1 }))).toBeTruthy();
    fireEvent.click(screen.getByTestId('sr-apply'));
    expect(onApplyRefactor).toHaveBeenCalledTimes(1);
  });

  it('blocks batch replace behind the dirty-tabs guard until the tabs are saved', () => {
    const onSaveDirtyTabs = vi.fn();
    render(
      <SafeRefactorDialog
        open
        mode="batch-replace"
        replacePreview={replacePreview()}
        previewing={false}
        canWrite
        dirtyTabs={[dirtyTab]}
        onSaveDirtyTabs={onSaveDirtyTabs}
        onRefreshPreview={() => {}}
        onApplyReplace={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('sr-dirty-tabs')).toBeTruthy();
    expect(within(screen.getByTestId('sr-dirty-tabs')).getByText('t1.dita')).toBeTruthy();
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('sr-save-dirty'));
    expect(onSaveDirtyTabs).toHaveBeenCalledTimes(1);
  });

  it('toggles the skip-locked option and excludes malformed files from the batch', () => {
    const onApplyReplace = vi.fn();
    render(
      <SafeRefactorDialog
        open
        mode="batch-replace"
        replacePreview={replacePreview()}
        previewing={false}
        canWrite
        onRefreshPreview={() => {}}
        onApplyReplace={onApplyReplace}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('sr-malformed-banner')).toBeTruthy();
    const checkboxes = screen.getAllByTestId('sr-file-checkbox') as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    // Malformed files start unchecked and cannot be checked, so the foreign lock on t2 is not
    // part of the selection and does not block apply by itself.
    expect(checkboxes[1]?.disabled).toBe(true);
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByTestId('sr-skip-locked'));
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByTestId('sr-apply'));
    expect(onApplyReplace).toHaveBeenCalledTimes(1);
    const [files, options] = onApplyReplace.mock.calls[0] as [
      { filePath: string }[],
      { skipLockedByOthers: boolean },
    ];
    expect(files.map((f) => f.filePath)).toEqual(['topics/t1.dita']);
    expect(options.skipLockedByOthers).toBe(true);
  });

  it('surfaces blocking errors instead of enabling apply', () => {
    render(
      <SafeRefactorDialog
        open
        mode="refactor"
        kind="rename-key"
        value="new_key"
        onChangeValue={() => {}}
        preview={refactorPreview({
          kind: 'rename-key',
          canApply: false,
          blockingErrors: ['refactor.invalidKey'],
        })}
        previewing={false}
        canWrite
        onRefreshPreview={() => {}}
        onApplyRefactor={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('sr-blocked-banner')).toBeTruthy();
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(true);
  });
});

describe('DeleteImpactDialog', () => {
  it('lists the impacted references and requires an explicit confirmation', () => {
    const onConfirm = vi.fn();
    const onViewAll = vi.fn();
    const result = whereUsedResult();
    render(
      <DeleteImpactDialog
        open
        targetLabel="topics/t1.dita"
        references={result.references}
        totalCount={12}
        loading={false}
        onConfirm={onConfirm}
        onCancel={() => {}}
        onViewAll={onViewAll}
      />,
    );
    const dialog = screen.getByTestId('delete-impact-dialog');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(screen.getAllByTestId('delete-impact-reference')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('delete-impact-view-all'));
    expect(onViewAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('delete-impact-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('WorkspaceSearchPanel embedded in the Map panel', () => {
  const embeddedProps = {
    canWrite: true,
    result: null,
    searching: false,
    health: null,
    healthLoading: false,
    onSearch: () => {},
    onOpenMatch: () => {},
    onPreviewReplace: () => {},
  };

  /** The Map panel's own props, reduced to what the switch and the tool slot render. */
  const mapPanelProps: React.ComponentProps<typeof MapTreePanel> = {
    rootMapPath: 'maps/product.ditamap',
    mapBuffers: {},
    fileSet: new Set<string>(),
    topicTitles: {},
    ditavals: [],
    activeDitavalPath: null,
    activeDitaval: null,
    onSelectDitaval: () => {},
    onChangeDitavalDisplayMode: () => {},
    selectedMapNode: null,
    onSelectMapNode: () => {},
    onMoveNodes: () => {},
    onOpenTopicOrMap: () => {},
    onJumpToSource: () => {},
    onOpenCreateAndMount: () => {},
    onOpenMountExisting: () => {},
    onInsertStructure: () => {},
    onDeleteNode: () => {},
    onCreateMissingTarget: () => {},
    onUndoMap: () => {},
    onRedoMap: () => {},
    viewMode: 'tree',
    onChangeViewMode: () => {},
    keyCount: 2,
  };

  it('fills the Map panel body with the tool slot below the one shared switch row', () => {
    const html = renderToStaticMarkup(
      <MapTreePanel
        {...mapPanelProps}
        activeToolView="health"
        onChangeToolView={() => {}}
        toolPanelSlot={<WorkspaceSearchPanel {...embeddedProps} activeView="health" hideViewTabs />}
      />,
    );
    expect(html).toContain('data-testid="map-tool-view"');
    expect(html).toContain('data-tool="health"');
    expect(html).toContain('data-testid="workspace-search-panel"');
    expect(html).toContain('data-view="health"');
    // Exactly one segmented switch: Tree / Keys / Search / Health live in the same row.
    expect(html.match(/role="tablist"/g)).toHaveLength(1);
    expect(html).toContain('data-testid="map-tab-tree"');
    expect(html).toContain('data-testid="map-tab-keys"');
    // The host switch already names the tool, so the panel must not repeat a "Search" / "Health"
    // header label above its body.
    expect(html).not.toContain('data-testid="sr-tab-search"');
    expect(html).not.toContain('data-testid="sr-tab-health"');
  });

  it('drops the duplicate view tab strip when hideViewTabs is set', () => {
    render(<WorkspaceSearchPanel {...embeddedProps} activeView="search" hideViewTabs />);
    // The Map panel owns the Search / Health toggle, so the panel must not render a second one.
    expect(screen.queryByTestId('sr-tab-search')).toBeNull();
    expect(screen.queryByTestId('sr-tab-health')).toBeNull();
    // Nor a second visible label for the active view.
    expect(screen.queryByRole('heading', { name: t('sr.title') })).toBeNull();
    expect(screen.getByTestId('workspace-search-panel').getAttribute('data-view')).toBe('search');
  });

  it('follows the controlled activeView and requests the care report for health', () => {
    const onRequestHealth = vi.fn();
    const { rerender } = render(
      <WorkspaceSearchPanel
        {...embeddedProps}
        activeView="search"
        hideViewTabs
        onRequestHealth={onRequestHealth}
      />,
    );
    expect(onRequestHealth).not.toHaveBeenCalled();
    rerender(
      <WorkspaceSearchPanel
        {...embeddedProps}
        activeView="health"
        hideViewTabs
        onRequestHealth={onRequestHealth}
      />,
    );
    expect(onRequestHealth).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('sr-health')).toBeTruthy();
  });
});

describe('LeftSidebar 4-tab rail', () => {
  it('keeps search out of the rail and switches between the four content tabs', () => {
    const onChangeTab = vi.fn();
    const { container } = render(
      <LeftSidebar
        activeTab="files"
        onChangeTab={onChangeTab}
        onCollapse={() => {}}
        workspaceName="demo"
        workspaceMode="memory"
        onOpenWorkspaceDialog={() => {}}
        mapTreeSlot={<div>map-slot</div>}
        fileExplorerSlot={<div>files-slot</div>}
        gitSlot={<div>git-slot</div>}
      />,
    );
    // Phase 23 revision: search and the care report are Map-panel tools, not sidebar tabs.
    expect(screen.queryByTestId('sidebar-tab-search')).toBeNull();
    expect(container.querySelectorAll('[role="tabpanel"]')).toHaveLength(4);
    const mapTab = screen.getByRole('tab', { name: t('sidebar.tab.map') });
    fireEvent.click(mapTab);
    expect(onChangeTab).toHaveBeenCalledWith('map');
    const tablist = container.querySelector('.dita-sidebar-tablist');
    expect(tablist?.className).toContain('grid-cols-[0.9fr_1.2fr_0.75fr_1.15fr]');
    expect(tablist?.querySelectorAll('[role="tab"]')).toHaveLength(4);
  });
});

/**
 * Review finding #3: batch replace used to block on *any* foreign lock even after the user
 * unchecked the locked file, and (inverted) could enable apply with only locked files selected
 * once `skipLocked` was ticked.
 */
function lockedCleanPreview(): ReplacePreviewResponse {
  return replacePreview({
    files: [
      {
        filePath: 'topics/t1.dita',
        beforeXml: topicXml,
        afterXml: topicXml.replace('hello', 'hi'),
        matchCount: 1,
        replacedMatchIds: ['m1'],
        baseHash: 'h1',
        wellFormed: true,
        lockStatus: 'owned',
      },
      {
        filePath: 'topics/t2.dita',
        beforeXml: otherXml,
        afterXml: otherXml,
        matchCount: 1,
        replacedMatchIds: ['m2'],
        baseHash: 'h2',
        wellFormed: true,
        lockStatus: 'locked-by-other',
        lockedBy: { userId: 'u2', userName: 'Bob' },
      },
    ],
    lockConflicts: [{ filePath: 'topics/t2.dita', userId: 'u2', userName: 'Bob' }],
  });
}

describe('SafeRefactorDialog batch-replace lock selection', () => {
  it('unblocks apply as soon as the foreign-locked file is unchecked', () => {
    const onApplyReplace = vi.fn();
    render(
      <SafeRefactorDialog
        open
        mode="batch-replace"
        replacePreview={lockedCleanPreview()}
        previewing={false}
        canWrite
        onRefreshPreview={() => {}}
        onApplyReplace={onApplyReplace}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(true);
    const checkboxes = screen.getAllByTestId('sr-file-checkbox') as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    // Deselecting the locked file is an explicit, safe choice - no `skipLocked` needed.
    fireEvent.click(checkboxes[1]!);
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByTestId('sr-apply'));
    const [files, options] = onApplyReplace.mock.calls[0] as [
      { filePath: string }[],
      { skipLockedByOthers: boolean },
    ];
    expect(files.map((file) => file.filePath)).toEqual(['topics/t1.dita']);
    expect(options.skipLockedByOthers).toBe(false);
  });

  it('keeps apply disabled when only foreign-locked files are selected, even with skipLocked', () => {
    const onApplyReplace = vi.fn();
    render(
      <SafeRefactorDialog
        open
        mode="batch-replace"
        replacePreview={lockedCleanPreview()}
        previewing={false}
        canWrite
        onRefreshPreview={() => {}}
        onApplyReplace={onApplyReplace}
        onClose={() => {}}
      />,
    );
    const checkboxes = screen.getAllByTestId('sr-file-checkbox') as HTMLInputElement[];
    fireEvent.click(checkboxes[0]!);
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('sr-skip-locked'));
    // Nothing applicable is selected: skipping locks cannot conjure a writable file.
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('sr-apply'));
    expect(onApplyReplace).not.toHaveBeenCalled();
  });
});

describe('Phase 23 post-apply sync rules', () => {
  const renamed = { fromPath: 'concepts/a.dita', toPath: 'guides/a.dita', isBinary: false };

  it('maps applied paths forward and reloads the rename target', () => {
    expect(makeRefactorPathRemapper(renamed)('concepts/a.dita')).toBe('guides/a.dita');
    expect(
      refactorReloadPaths({
        appliedPaths: ['concepts/a.dita', 'maps/root.ditamap'],
        renamed,
      }),
    ).toEqual(['guides/a.dita', 'maps/root.ditamap']);
    // Without a rename nothing is rewritten and nothing extra is added.
    expect(refactorReloadPaths({ appliedPaths: ['maps/root.ditamap'] })).toEqual(['maps/root.ditamap']);
    // A binary rename has no XML to reload, but stale paths still map forward.
    expect(
      refactorReloadPaths({
        appliedPaths: ['images/a.svg', 'concepts/b.dita'],
        renamed: { fromPath: 'images/a.svg', toPath: 'images/moved-a.svg', isBinary: true },
      }),
    ).toEqual(['images/moved-a.svg', 'concepts/b.dita']);
  });

  it('never sends an optimistic hash for binary or hashless files', () => {
    expect(
      refactorExpectedHashes([
        { filePath: 'images/a.svg', baseHash: '', isBinary: true },
        { filePath: 'concepts/a.dita', baseHash: 'h1', isBinary: false },
        { filePath: 'concepts/b.dita', baseHash: '', isBinary: false },
      ]),
    ).toEqual({ 'concepts/a.dita': 'h1' });
  });

  it('maps every where-used target onto a rename request, including topic-level ids', () => {
    expect(whereUsedSafeRenameRequest({ kind: 'file', filePath: 'concepts/a.dita' }, 'root.ditamap'))
      .toEqual({
        request: {
          kind: 'rename-file',
          fromPath: 'concepts/a.dita',
          toPath: 'concepts/a.dita',
          rootMapPath: 'root.ditamap',
        },
        label: 'concepts/a.dita',
      });
    expect(
      whereUsedSafeRenameRequest(
        { kind: 'key', key: 'product_name', keyscope: 'scope-a' },
        null,
      ).request,
    ).toEqual({
      kind: 'rename-key',
      oldKey: 'product_name',
      newKey: 'product_name',
      keyscope: 'scope-a',
      rootMapPath: null,
    });
    // No element id at all: the reference targets the topic root.
    expect(
      whereUsedSafeRenameRequest(
        { kind: 'element', filePath: 'concepts/a.dita', topicId: 'topic_a' },
        null,
      ),
    ).toEqual({
      request: {
        kind: 'rename-id',
        filePath: 'concepts/a.dita',
        oldId: 'topic_a',
        newId: 'topic_a',
        targetKind: 'topic',
        rootMapPath: null,
      },
      label: 'concepts/a.dita#topic_a',
    });
    // An element id equal to the topic id is the same case.
    expect(
      whereUsedSafeRenameRequest(
        { kind: 'element', filePath: 'concepts/a.dita', topicId: 'topic_a', elementId: 'topic_a' },
        null,
      ).request,
    ).toMatchObject({ targetKind: 'topic', oldId: 'topic_a' });
    // A real element still renames as an element and carries its owning topic.
    expect(
      whereUsedSafeRenameRequest(
        { kind: 'element', filePath: 'concepts/a.dita', topicId: 'topic_a', elementId: 'sla' },
        null,
      ).request,
    ).toEqual({
      kind: 'rename-id',
      filePath: 'concepts/a.dita',
      oldId: 'sla',
      newId: 'sla',
      targetKind: 'element',
      topicId: 'topic_a',
      rootMapPath: null,
    });
  });

  it('counts draft-only binary assets as unused in memory health', () => {
    const index = createMemoryWorkspaceIndex({
      'maps/root.ditamap':
        '<?xml version="1.0" encoding="UTF-8"?><map id="root"><title>R</title><topicref href="../topics/t1.dita"/></map>',
      'topics/t1.dita':
        '<?xml version="1.0" encoding="UTF-8"?><topic id="t1"><title>T</title><body><p>x</p></body></topic>',
    });
    expect(runMemoryHealth(index, 'maps/root.ditamap').unusedImages).toEqual([]);
    // Images uploaded into the draft overlay are not in the XML index: pass them explicitly.
    expect(
      runMemoryHealth(index, 'maps/root.ditamap', ['images/draft-only.png']).unusedImages,
    ).toEqual([{ filePath: 'images/draft-only.png' }]);
  });
});

describe('Phase 23 keyboard focus and refactor dialog entry state', () => {
  it('moves focus into the query input when the global shortcut bumps focusToken', async () => {
    const props = {
      canWrite: true,
      result: null,
      searching: false,
      health: null,
      healthLoading: false,
      onSearch: () => {},
      onOpenMatch: () => {},
      onRequestHealth: () => {},
      onPreviewReplace: () => {},
    } as const;
    const { rerender } = render(<WorkspaceSearchPanel {...props} focusToken={0} />);
    const input = screen.getByTestId('sr-query-input');
    expect(document.activeElement).not.toBe(input);

    rerender(<WorkspaceSearchPanel {...props} focusToken={1} />);
    // The sidebar reveals its panel in a parent effect, so the panel retries on the next macrotask.
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it('opens a safe refactor with no preview and no diff until the author asks for one', () => {
    const onRefresh = vi.fn();
    render(
      <SafeRefactorDialog
        open
        mode="refactor"
        kind="rename-file"
        value="topics/t1.dita"
        preview={null}
        previewing={false}
        previewError={null}
        canWrite
        onChangeValue={() => {}}
        onRefreshPreview={onRefresh}
        onApplyRefactor={() => {}}
        onClose={() => {}}
      />,
    );
    // Previewing the unchanged path would only ever report "paths are identical", so the dialog
    // starts empty and the refresh button is what produces the first diff.
    expect(screen.queryByTestId('diff-viewer-mock')).toBeNull();
    expect(screen.getByTestId('sr-apply').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('sr-refresh-preview'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
