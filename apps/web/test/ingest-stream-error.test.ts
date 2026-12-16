import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribeIngestStream } from '../src/services/ingest-api.js';

/**
 * The API reports a failed job as `error` (terminal for the client reader) immediately followed
 * by `status: failed`. Stopping at `error` must resolve promptly and cancel the reader, and the
 * dropped trailing status frame must not leave the subscription hanging.
 */

function sseFrame(event: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

describe('subscribeIngestStream terminal error flow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stops on the error event and cancels the body without reading the trailing status frame', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(sseFrame({ type: 'error', message: 'AI model is not configured' }));
        controller.enqueue(sseFrame({ type: 'status', status: 'failed', progress: null }));
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })),
    );

    const onError = vi.fn();
    const onStatus = vi.fn();
    const onDone = vi.fn();
    await subscribeIngestStream('job-1', { onError, onStatus, onDone });
    await Promise.resolve();

    expect(onError).toHaveBeenCalledExactlyOnceWith('AI model is not configured');
    expect(onStatus).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(cancelled).toBe(true);
  });
});
