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
