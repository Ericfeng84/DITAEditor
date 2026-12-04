// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BookmapMetadataCard } from '../src/map-tree/BookmapMetadataCard';
import { NewMapDialog } from '../src/components/NewMapDialog';
import { ManualFormDialog } from '../src/workbench/ManualFormDialog';
import { translate } from '../src/i18n/index.js';

/**
 * Phase 25 Stage 3 — `<bookmap>` first-class authoring in the workbench.
 *
 * Two surfaces are covered:
 * - `BookmapMetadataCard` edits `<booktitle>` / `<bookmeta>` leaves and must nudge (never write)
 *   when the map is not checked out.
 * - `NewMapDialog` offers a Map / Bookmap choice and only then reveals the Bookmap subtitle field.
 */

// jsdom has no native `<dialog>` imperative API; emulate the parts `NewMapDialog` relies on.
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

describe('BookmapMetadataCard', () => {
  it('renders every booktitle / bookmeta field with the current values', () => {
    render(
      <BookmapMetadataCard
        metadata={{
          mainbooktitle: '产品手册',
          booktitlealt: 'Subtitle',
          booklibrary: 'Library',
          author: 'Ada',
          publisher: 'ACME',
          edition: '2',
          booknumber: 'BN-1',
          isbn: '978-0',
          copyrightHolder: 'ACME Inc.',
          copyrightFirstYear: '2020',
          copyrightLastYear: '2026',
        }}
        onChange={() => {}}
      />,
    );

    expect(screen.getByTestId('bookmap-metadata-card')).toBeTruthy();
    const mainTitle = screen.getByTestId('bookmap-field-mainbooktitle') as HTMLInputElement;
    expect(mainTitle.value).toBe('产品手册');
    expect((screen.getByTestId('bookmap-field-isbn') as HTMLInputElement).value).toBe('978-0');
    expect((screen.getByTestId('bookmap-field-copyrightLastYear') as HTMLInputElement).value).toBe(
      '2026',
    );
    // The hint explains what the fields drive (Phase 15 PDF cover / header typography).
    expect(screen.getByText(translate('zh-CN', 'bookmap.card.hint'))).toBeTruthy();
  });

  it('commits only the touched leaf on blur', () => {
    const onChange = vi.fn();
    render(<BookmapMetadataCard metadata={{ mainbooktitle: 'A' }} onChange={onChange} />);

    const input = screen.getByTestId('bookmap-field-publisher') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ACME' } });
    // Nothing is written while typing — the patch must stay a single minimal-diff edit.
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ publisher: 'ACME' });
  });

  it('never writes while read-only and nudges instead', () => {
    const onChange = vi.fn();
    const onReadOnlyEditAttempt = vi.fn();
    render(
      <BookmapMetadataCard
        metadata={{ mainbooktitle: 'A' }}
        readOnly
        onChange={onChange}
        onReadOnlyEditAttempt={onReadOnlyEditAttempt}
      />,
    );

    const input = screen.getByTestId('bookmap-field-mainbooktitle') as HTMLInputElement;
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute('aria-readonly')).toBe('true');

    fireEvent.change(input, { target: { value: 'B' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();

    // jsdom's `fireEvent` has no `beforeInput` helper; dispatch the native event directly.
    input.dispatchEvent(new Event('beforeinput', { bubbles: true, cancelable: true }));
    expect(onReadOnlyEditAttempt).toHaveBeenCalled();
    expect(screen.getByTestId('bookmap-readonly-hint')).toBeTruthy();
  });
});

describe('NewMapDialog bookmap selection', () => {
  it('defaults to a plain <map> and reveals the subtitle field only for <bookmap>', () => {
    const onCreate = vi.fn();
    render(<NewMapDialog open onClose={() => {}} onCreate={onCreate} />);

    expect(screen.queryByTestId('new-map-subtitle')).toBeNull();
    expect(screen.getByTestId('new-map-kind-map').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('new-map-kind-bookmap').getAttribute('aria-checked')).toBe('false');

    fireEvent.click(screen.getByTestId('new-map-kind-bookmap'));
    expect(screen.getByTestId('new-map-kind-bookmap').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('new-map-subtitle')).toBeTruthy();
  });

  it('creates a bookmap with the subtitle and keeps the .ditamap default filename', () => {
    const onCreate = vi.fn();
    render(<NewMapDialog open onClose={() => {}} onCreate={onCreate} />);

    fireEvent.click(screen.getByTestId('new-map-kind-bookmap'));
    fireEvent.change(screen.getByTestId('new-map-subtitle'), { target: { value: '第二版' } });
    fireEvent.change(screen.getByLabelText(translate('zh-CN', 'newMap.titleLabel')), {
      target: { value: '产品手册' },
    });
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);

    expect(onCreate).toHaveBeenCalledTimes(1);
    const options = onCreate.mock.calls[0]?.[0] as {
      kind: string;
      fileName: string;
      title: string;
      subtitle?: string;
    };
    expect(options.kind).toBe('bookmap');
    expect(options.subtitle).toBe('第二版');
    expect(options.title).toBe('产品手册');
    expect(options.fileName.endsWith('.ditamap')).toBe(true);
  });

  it('omits the subtitle for a plain map', () => {
    const onCreate = vi.fn();
    render(<NewMapDialog open onClose={() => {}} onCreate={onCreate} />);

    fireEvent.change(screen.getByLabelText(translate('zh-CN', 'newMap.titleLabel')), {
      target: { value: 'Root' },
    });
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);

    const options = onCreate.mock.calls[0]?.[0] as { kind: string; subtitle?: string };
    expect(options.kind).toBe('map');
    expect(options.subtitle).toBeUndefined();
  });
});

describe('ManualFormDialog root map kind', () => {
  it('defaults to a plain <map> starter and forwards <bookmap> when selected', () => {
    const onCreate = vi.fn();
    const { rerender } = render(
      <ManualFormDialog
        open
        mode="create"
        manual={null}
        busy={false}
        error={null}
        onClose={() => {}}
        onCreate={onCreate}
        onUpdate={() => {}}
      />,
    );

    const mapRadio = screen.getByTestId('manual-root-map-kind-map') as HTMLInputElement;
    const bookmapRadio = screen.getByTestId('manual-root-map-kind-bookmap') as HTMLInputElement;
    expect(mapRadio.checked).toBe(true);
    expect(bookmapRadio.checked).toBe(false);

    fireEvent.click(bookmapRadio);
    fireEvent.change(screen.getByLabelText(translate('zh-CN', 'workbench.formName')), {
      target: { value: '产品手册' },
    });
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({
      mode: 'create',
      name: '产品手册',
      scaffold: 'starter',
      rootMapKind: 'bookmap',
    });

    // Re-opening the dialog resets back to the plain `<map>` default.
    onCreate.mockClear();
    rerender(
      <ManualFormDialog
        open={false}
        mode="create"
        manual={null}
        busy={false}
        error={null}
        onClose={() => {}}
        onCreate={onCreate}
        onUpdate={() => {}}
      />,
    );
    rerender(
      <ManualFormDialog
        open
        mode="create"
        manual={null}
        busy={false}
        error={null}
        onClose={() => {}}
        onCreate={onCreate}
        onUpdate={() => {}}
      />,
    );
    expect((screen.getByTestId('manual-root-map-kind-map') as HTMLInputElement).checked).toBe(true);
  });
});
