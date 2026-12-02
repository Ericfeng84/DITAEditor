// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ManualFormDialog } from '../src/workbench/ManualFormDialog.js';

/**
 * BUG-10: `ManualFormDialog.handleSubmit` used to call `dialogRef.current?.close('ok')`
 * synchronously, so the native `close` event invoked `onClose()` and closed the dialog before
 * `POST /api/manuals` resolved. `busy`/`error` were dead code and the in-flight request could be
 * aborted. The dialog now stays open until its parent flips `open` to false after success.
 */

// jsdom lacks the native dialog imperative API; emulate the parts the component relies on.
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

afterAll(() => {
  // Leave the prototype patched: other suites (and jsdom) are equally unable to use showModal.
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Mirrors `WorkbenchHubPage.handleCreate`: owns the async request, keeps the dialog open on
 * failure, and closes it (via `open`) only after success.
 */
function Harness({ create }: { create: () => Promise<boolean> }) {
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    setBusy(true);
    const ok = await create();
    setBusy(false);
    if (ok) {
      setOpen(false);
    } else {
      setError('could not create the manual');
    }
  };

  return (
    <ManualFormDialog
      open={open}
      mode="create"
      manual={null}
      busy={busy}
      error={error}
      onClose={() => setOpen(false)}
      onCreate={() => {
        void handleCreate();
      }}
      onUpdate={() => {}}
    />
  );
}

function dialogElement(): HTMLDialogElement {
  return screen.getByTestId('manual-form-dialog') as HTMLDialogElement;
}

describe('BUG-10 ManualFormDialog waits for the async create', () => {
  afterEach(cleanup);

  it('stays open with disabled controls while onCreate is in flight, then closes on success', async () => {
    const pending = deferred<boolean>();
    let calls = 0;
    render(
      <Harness
        create={() => {
          calls += 1;
          return pending.promise;
        }}
      />,
    );

    expect(dialogElement().hasAttribute('open')).toBe(true);
    fireEvent.change(screen.getByTestId('manual-form-name'), { target: { value: 'Guide' } });

    fireEvent.click(screen.getByTestId('manual-form-submit'));
    await waitFor(() => expect(calls).toBe(1));

    // Still open, busy, and the close controls are disabled.
    expect(dialogElement().hasAttribute('open')).toBe(true);
    expect((screen.getByTestId('manual-form-submit') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('manual-form-cancel') as HTMLButtonElement).disabled).toBe(true);

    // A second click while busy must not fire a duplicate request.
    fireEvent.click(screen.getByTestId('manual-form-submit'));
    expect(calls).toBe(1);

    // Escape (cancel) is prevented mid-request.
    const cancelEvent = new Event('cancel', { cancelable: true });
    dialogElement().dispatchEvent(cancelEvent);
    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(dialogElement().hasAttribute('open')).toBe(true);

    await act(async () => {
      pending.resolve(true);
    });

    await waitFor(() => expect(dialogElement().hasAttribute('open')).toBe(false));
  });

  it('stays open and shows the error when creation fails', async () => {
    render(<Harness create={async () => false} />);

    fireEvent.change(screen.getByTestId('manual-form-name'), { target: { value: 'Guide' } });
    fireEvent.click(screen.getByTestId('manual-form-submit'));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('could not create the manual'),
    );
    expect(dialogElement().hasAttribute('open')).toBe(true);
    expect((screen.getByTestId('manual-form-submit') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('manual-form-cancel') as HTMLButtonElement).disabled).toBe(false);
  });
});
