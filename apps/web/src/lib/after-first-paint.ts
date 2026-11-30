/**
 * P0 startup orchestration: run non-critical bookkeeping after the browser has painted.
 *
 * Boot must spend its first network round-trips on `/api/workspace` and the Map closure.
 * Identity, assignments and translation links are still needed, just not before the first
 * screen. `requestIdleCallback` yields to paint and the timeout keeps the work from being
 * starved on a busy main thread; the returned cancel function lets a StrictMode remount
 * (mount → cleanup → mount) enqueue it exactly once.
 */
export function afterFirstPaint(task: () => void): () => void {
  if (typeof window === 'undefined') {
    const id = setTimeout(task, 0);
    return () => clearTimeout(id);
  }

  const idleWindow = window as Window & {
    requestIdleCallback?: (
      callback: () => void,
      options?: { timeout: number },
    ) => number;
    cancelIdleCallback?: (handle: number) => void;
  };

  if (typeof idleWindow.requestIdleCallback === 'function') {
    const handle = idleWindow.requestIdleCallback(() => task(), { timeout: 500 });
    return () => idleWindow.cancelIdleCallback?.(handle);
  }

  const id = window.setTimeout(task, 0);
  return () => window.clearTimeout(id);
}
