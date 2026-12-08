import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ServerRow } from '../db/models.js';
import { RconError } from '../lib/errors.js';
import type { RconService } from './rconService.js';
import { serverFiles } from './serverFiles.js';
import { openSave } from './saveFile.js';
import { t } from '../lib/i18n.js';

/** Factorio writes its central directory last, so a save is finished once its zip is whole. */
export function isCompleteZip(file: string): boolean {
  return openSave(file).complete;
}

export async function withLiveSave<T>(row: ServerRow, rcon: RconService, consume: (file: string) => T): Promise<T> {
  const saves = serverFiles.savesDir(row.id);
  const dir = fs.mkdtempSync(path.join(saves, 'fsm-capture-'));
  try {
    // Factorio enumerates the directory before writing, even when the manager owns it.
    fs.chmodSync(dir, 0o777);
    const name = path.basename(dir) + '/world';
    const file = path.join(dir, 'world.zip');
    const response = await rcon.send(row, '/save ' + name);
    if (response.trim() && !response.includes(name)) {
      throw new RconError(t('saves.errors.declined', { reply: response.trim() }));
    }
    const deadline = Date.now() + 180_000;
    while (!isCompleteZip(file)) {
      if (Date.now() >= deadline) throw new RconError(t('saves.errors.save_timeout'));
      await delay(200);
    }
    return consume(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
