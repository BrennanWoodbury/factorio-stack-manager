import { kvGet, kvSet, type DB } from '../db/index.js';

/**
 * The single Factorio.com account (username + token) used by every server — for
 * downloading mods from the mod portal and for the game's public-server listing.
 * Persisted in the DB (kv) and edited from the dashboard; there are no per-server
 * credentials. The same username/token is valid for both uses.
 */
export interface FactorioAccount {
  username: string;
  token: string;
}

const K = { username: 'factorio_account_username', token: 'factorio_account_token' } as const;

export function getFactorioAccount(db: DB): FactorioAccount {
  return { username: kvGet(db, K.username) ?? '', token: kvGet(db, K.token) ?? '' };
}

export function setFactorioAccount(db: DB, patch: { username?: string; token?: string }): void {
  if (patch.username !== undefined) kvSet(db, K.username, patch.username.trim());
  if (patch.token !== undefined) kvSet(db, K.token, patch.token.trim());
}

/** Both fields present — required to download mods / list publicly. */
export function factorioAccountConfigured(a: FactorioAccount): boolean {
  return a.username !== '' && a.token !== '';
}

/** UI-facing view: the token is never returned, only whether it's set. */
export function factorioAccountDto(a: FactorioAccount) {
  return {
    username: a.username,
    hasToken: a.token !== '',
    configured: factorioAccountConfigured(a),
  };
}

export async function testFactorioAccount(
  db: DB,
  candidate: { username: string; token?: string },
  fetchImpl = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const username = candidate.username.trim();
  if (!username) return { ok: false, error: 'Enter a Factorio.com username.' };
  const token = candidate.token?.trim() || getFactorioAccount(db).token;
  if (!token) return { ok: false, error: 'Enter a Factorio.com token.' };
  const result = await fetchBookmarks({ username, token }, fetchImpl);
  return result.ok ? { ok: true } : result;
}

/** The names of the mods the account has bookmarked on the mod portal. */
export async function fetchBookmarks(
  account: FactorioAccount,
  fetchImpl = fetch,
): Promise<{ ok: true; bookmarks: string[] } | { ok: false; error: string }> {
  const url = new URL('https://mods.factorio.com/api/bookmarks');
  url.searchParams.set('username', account.username);
  url.searchParams.set('token', account.token);

  // The request URL contains the token. Only return locally defined messages.
  const unexpected = { ok: false, error: 'Unexpected response from the Factorio mod portal.' } as const;
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000), redirect: 'manual' });
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        return { ok: false, error: 'Factorio.com rejected the username or token.' };
      }
      if (response.status === 429) return { ok: false, error: 'Too many portal requests. Try again later.' };
      if (response.status >= 500) return { ok: false, error: 'The Factorio mod portal is unavailable. Try again later.' };
      return unexpected;
    }
    const bookmarks: unknown = await response.json();
    return Array.isArray(bookmarks) && bookmarks.every(name => typeof name === 'string')
      ? { ok: true, bookmarks }
      : unexpected;
  } catch (err) {
    if (err instanceof SyntaxError) return unexpected;
    return { ok: false, error: "Couldn't reach the Factorio mod portal. Try again later." };
  }
}
