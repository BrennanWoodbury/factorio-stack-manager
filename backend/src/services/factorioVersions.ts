import type { ModpackRow } from '../db/modpacksRepo.js';

/** Tags that point at newer releases over time. Anything else stays what it is. */
export const followsReleases = (tag: string): boolean => tag === 'stable' || tag === 'latest';

/** The exact version a template's servers run. */
export const runTag = (row: Pick<ModpackRow, 'factorio_tag' | 'resolved_tag'>): string =>
  (followsReleases(row.factorio_tag) && row.resolved_tag) || row.factorio_tag;

const KEEP_MS = 60 * 60_000;
let cached: { at: number; versions: string[] } | undefined;

/** Versions that can be chosen, newest first. Empty when they can't be looked up. */
export async function listFactorioVersions(image: string): Promise<string[]> {
  if (cached && Date.now() - cached.at < KEEP_MS) return cached.versions;
  const repo = image.replace(/:[^/:]*$/, '');
  // Only Docker Hub images can be listed this way.
  if (!/^[a-z0-9_-]+\/[a-z0-9._-]+$/i.test(repo)) return [];
  const found = new Set<string>();
  try {
    for (let page = 1; page <= 2; page++) {
      const res = await fetch(`https://hub.docker.com/v2/repositories/${repo}/tags?page_size=100&page=${page}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) break;
      const body = (await res.json()) as { results?: { name: string }[]; next?: string | null };
      for (const t of body.results ?? []) if (/^\d+\.\d+\.\d+$/.test(t.name)) found.add(t.name);
      if (!body.next) break;
    }
  } catch {
    /* offline: the page still offers Stable, Experimental and Custom */
  }
  const versions = [...found].sort((a, b) => {
    const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
  if (versions.length > 0) cached = { at: Date.now(), versions };
  return versions;
}
