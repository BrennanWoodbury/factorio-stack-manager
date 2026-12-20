import { t } from '../lib/i18n.js';

/**
 * The Factorio image repository FSM runs servers from (FSM Settings → Advanced), such as
 * `factoriotools/factorio`. A server's image is this repository with its version as the tag.
 * The frontend's `imageRepo.ts` checks the same format to show a problem as it's typed.
 */

/** The Factorio image repository until another is chosen. */
export const DEFAULT_IMAGE_REPO = 'factoriotools/factorio';

/** An image name without its tag. A registry port (host:5000/...) isn't a tag: the tag's colon comes after the last slash. */
export function repoOf(image: string): string {
  const name = image.trim().replace(/@.*$/, '');
  const lastColon = name.lastIndexOf(':');
  return lastColon > name.lastIndexOf('/') ? name.slice(0, lastColon) : name;
}

const PART = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const HOST = '(?:[a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)*(?::\\d+)?)';
const REPO = new RegExp(`^(?:${HOST}/)?${PART}(?:/${PART})*$`);

/** Why a repository can't be used, or null: `user/name`, `name` or `registry:port/path/name`, without a tag. */
export function imageRepoProblem(repo: string): string | null {
  return REPO.test(repo) ? null : t('settings.errors.image_repo');
}

/** The repository's name on Docker Hub (`library/name` for a bare name), or null when it lives in another registry, whose versions can't be listed. */
export function dockerHubRepo(repo: string): string | null {
  const parts = repo.split('/');
  const host = parts.length > 1 && /[.:]|^localhost$/.test(parts[0]) ? parts[0] : null;
  if (host && host !== 'docker.io') return null;
  const path = host ? parts.slice(1) : parts;
  if (path.length === 1) return `library/${path[0]}`;
  return path.length === 2 ? path.join('/') : null;
}
