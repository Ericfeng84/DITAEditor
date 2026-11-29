/**
 * Zero-dependency concurrency primitives for the AI translation pipeline.
 *
 * Both helpers are abort-aware: a waiter that is still queued when its `AbortSignal` fires is
 * removed from the queue *and* rejects immediately, so a cancelled translation never waits for a
 * slow LLM call to finish before it can unwind. Neither helper keeps a timer or a background
 * task alive, which keeps `stop()` paths deterministic.
 */

interface Waiter {
  resolve: (release: Release) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
}

/** Idempotent "give the slot back" callback handed to the holder. */
export type Release = () => void;

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 1;
  return Math.max(1, Math.trunc(limit));
}

/**
 * Counting semaphore with FIFO fairness.
 *
 * `limit` is the number of concurrent holders; `active`/`pending` are exposed for tests and
 * diagnostics. A released slot is handed straight to the oldest waiter instead of being
 * incremented back into `available`, so a burst of waiters can never over-admit.
 */
export class AsyncSemaphore {
  private readonly capacity: number;
  private available: number;
  private readonly waiters: Waiter[] = [];

  constructor(limit: number) {
    this.capacity = normalizeLimit(limit);
    this.available = this.capacity;
  }

  get limit(): number {
    return this.capacity;
  }

  /** Slots currently held. */
  get active(): number {
    return this.capacity - this.available;
  }

  /** Callers waiting for a slot. */
  get pending(): number {
    return this.waiters.length;
  }

  async acquire(signal?: AbortSignal): Promise<Release> {
    if (signal?.aborted) throw abortReason(signal);
    if (this.available > 0) {
      this.available -= 1;
      return this.createRelease();
    }
    return new Promise<Release>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        cleanup: () => {
          signal?.removeEventListener('abort', onAbort);
        },
      };
      const onAbort = (): void => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        waiter.cleanup();
        reject(abortReason(signal as AbortSignal));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  /** Acquires a slot for the duration of `task` and always releases it. */
  async run<T>(task: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await task();
    } finally {
      release();
    }
  }

  private createRelease(): Release {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next.cleanup();
        next.resolve(this.createRelease());
        return;
      }
      this.available += 1;
    };
  }
}

/**
 * Maps `items` through `worker` with at most `concurrency` tasks in flight, returning results in
 * input order (never completion order).
 *
 * The first rejection stops further dispatch, lets the in-flight tasks settle, and then rethrows;
 * an aborted `signal` behaves the same way with the abort reason. Callers that want per-item error
 * isolation must catch inside `worker`.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R> | R,
  signal?: AbortSignal,
): Promise<R[]> {
  const total = items.length;
  if (total === 0) return [];
  const workers = Math.min(normalizeLimit(concurrency), total);
  const work = items.map((item, index) => ({ item, index }));
  const results = new Array<R>(total);
  let cursor = 0;
  // Held in an object so TypeScript keeps the mutable type instead of narrowing it to `null`
  // across the worker closures.
  const state: { failure: { error: unknown } | null } = { failure: null };

  const runner = async (): Promise<void> => {
    for (;;) {
      if (state.failure) return;
      if (signal?.aborted) {
        state.failure = { error: abortReason(signal) };
        return;
      }
      const next = work[cursor];
      if (!next) return;
      cursor += 1;
      try {
        results[next.index] = await worker(next.item, next.index);
      } catch (error) {
        state.failure ??= { error };
      }
    }
  };

  await Promise.all(Array.from({ length: workers }, () => runner()));
  if (state.failure) throw state.failure.error;
  return results;
}
