import { useEffect, useRef, type DependencyList } from 'react';

/**
 * Call `tick` every `ms` until the returned stop is called. While the browser tab is hidden
 * it waits, and it catches up as soon as the tab is shown again or the window gets focus.
 * useLoad's `every` and usePoll both use this.
 */
export function poll(tick: () => void, ms: number): () => void {
  const timer = setInterval(() => {
    if (!document.hidden) tick();
  }, ms);
  const shown = () => {
    if (!document.hidden) tick();
  };
  document.addEventListener('visibilitychange', shown);
  window.addEventListener('focus', shown);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', shown);
    window.removeEventListener('focus', shown);
  };
}

/**
 * Run `fn` when the component mounts or `deps` change (unless `now` is false), then every
 * `ms` while the tab is visible. `ms` null doesn't poll. For loads that fill several pieces
 * of state; a single value is simpler with useLoad's `every`.
 */
export function usePoll(fn: () => unknown, ms: number | null, deps: DependencyList, { now = true }: { now?: boolean } = {}): void {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (now) void latest.current();
    if (ms === null) return;
    return poll(() => void latest.current(), ms);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, ms, now]);
}
