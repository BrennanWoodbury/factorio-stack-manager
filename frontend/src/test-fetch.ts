import { vi } from 'vitest';

/**
 * Stub fetch for a test, but answer FSM's own status request (which the page header makes
 * on its own) with nothing, so it doesn't use up the test's own responses or calls.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function stubFetch(handler: (url: any, init?: any) => Promise<Response>): void {
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes('/system/status') ? Promise.resolve(Response.json(null)) : handler(input, init));
}
