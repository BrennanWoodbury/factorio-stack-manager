import type { DB } from '../db/index.js';
import type { ModpacksRepo } from '../db/modpacksRepo.js';
import { getLogger } from '../lib/logger.js';
import type { DockerService } from './dockerService.js';
import { runTag } from './factorioVersions.js';
import { defaultTemplateId } from './globalDefaults.js';

const log = getLogger('image');

/**
 * Download the default template's Factorio image if it isn't here, so the first new server
 * doesn't wait for it. Runs in the background at startup: a failure is only logged, since
 * whatever needs the image downloads it then.
 */
export async function downloadDefaultImage(db: DB, packs: ModpacksRepo, docker: DockerService): Promise<void> {
  try {
    const id = defaultTemplateId(db);
    const template = id ? packs.getById(id) : undefined;
    if (!template) return;
    const image = docker.imageFor({ factorio_tag: runTag(template) });
    if (await docker.downloadImage(image)) log.info(`${image} downloaded for new servers`);
  } catch (err) {
    log.warn('could not download the default template\'s Factorio image', { error: err });
  }
}
