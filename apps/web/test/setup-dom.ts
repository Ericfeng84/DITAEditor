/**
 * jsdom shims for the browser APIs the assistant-ui primitives touch.
 *
 * `@assistant-ui/react`'s `ThreadPrimitive.Viewport` measures itself with a `ResizeObserver` and
 * auto-scrolls with `Element.scrollTo` / `scrollIntoView`; jsdom ships none of them, so without
 * these stubs every jsdom render of the AI panel throws `ReferenceError: ResizeObserver is not
 * defined`. They are inert no-ops — no test asserts on layout.
 */

const globalWithDom = globalThis as typeof globalThis & {
  ResizeObserver?: unknown;
  IntersectionObserver?: unknown;
};

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class NoopIntersectionObserver {
  root = null;
  rootMargin = '';
  thresholds: number[] = [];
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}

if (typeof globalWithDom.ResizeObserver === 'undefined') {
  globalWithDom.ResizeObserver = NoopResizeObserver;
}

if (typeof globalWithDom.IntersectionObserver === 'undefined') {
  globalWithDom.IntersectionObserver = NoopIntersectionObserver;
}

if (typeof Element !== 'undefined') {
  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = () => undefined;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }
}

// jsdom implements `Element.getClientRects` but not `Range.getClientRects`, so any ProseMirror
// `scrollToSelection` into a *text* position throws `target.getClientRects is not a function` once
// the view is focused. Production browsers implement both; keep the unit-test surface honest.
if (typeof Range !== 'undefined') {
  const zeroRect = {
    x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0,
    toJSON: () => ({}),
  } as DOMRect;
  if (typeof Range.prototype.getClientRects !== 'function') {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Range.prototype.getBoundingClientRect = () => zeroRect;
  }
}
