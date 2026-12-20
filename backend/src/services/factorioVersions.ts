import type { ModpackRow } from '../db/modpacksRepo.js';
import { dockerHubRepo } from './imageRepo.js';

/** Tags that point at newer releases over time. Anything else stays what it is. */
export const followsReleases = (tag: string): boolean => tag === 'stable' || tag === 'latest';

/** The exact version a template's servers run. */
export const runTag = (row: Pick<ModpackRow, 'factorio_tag' | 'resolved_tag'>): string =>
  (followsReleases(row.factorio_tag) && row.resolved_tag) || row.factorio_tag;

const KEEP_MS = 60 * 60_000;
const cached = new Map<string, { at: number; versions: string[] }>();

/** Versions of an image repository that can be chosen, newest first. Empty when they can't be looked up. */
export async function listFactorioVersions(imageRepo: string): Promise<string[]> {
  const was = cached.get(imageRepo);
  if (was && Date.now() - was.at < KEEP_MS) return was.versions;
  // Only Docker Hub images can be listed this way.
  const repo = dockerHubRepo(imageRepo);
  if (!repo) return [];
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
  if (versions.length > 0) cached.set(imageRepo, { at: Date.now(), versions });
  return versions;
}
