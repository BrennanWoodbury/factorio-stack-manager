import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<string>();

/** Run a request's work as someone, so what it changes is recorded as theirs. */
export function actAs<T>(who: string, fn: () => T): T {
  return store.run(who, fn);
}

/** Who is doing what runs now: the admin, an API key, or FSM itself when nobody asked. */
export function currentActor(): string {
  return store.getStore() ?? 'FSM';
}
