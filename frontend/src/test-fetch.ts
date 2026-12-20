import { vi } from 'vitest';

/**
 * Stub fetch for a test, but answer the requests FSM Settings makes on every tab (FSM's status
 * and the Factorio.com account) with nothing, so they don't use up the test's own responses or calls.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function stubFetch(handler: (url: any, init?: any) => Promise<Response>): void {
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    /\/system\/status|\/global\/factorio$/.test(String(input)) ? Promise.resolve(Response.json(null)) : handler(input, init));
}
