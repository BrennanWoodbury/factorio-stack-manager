import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, type InstalledMod } from './modCompat.js';

const versionTriple = /^\d+\.\d+\.\d+$/;

export class LocalModLibrary {
  // A save may require dozens of mods. Read each manifest once per file revision.
  private manifests = new Map<string, { stamp: string; info?: InstalledMod }>();

  constructor(private readonly readManifest: (file: string) => InstalledMod | undefined) {}

  find(dir: string, name: string, version?: string, series?: string): { file: string; info: InstalledMod } | undefined {
    if (!fs.existsSync(dir) || (version && !versionTriple.test(version))) return undefined;
    const manifests: typeof this.manifests = new Map();
    let best: { file: string; info: InstalledMod } | undefined;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.zip')) continue;
      const file = path.join(dir, entry.name);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      const stamp = `${stat.ino}:${stat.ctimeMs}:${stat.size}`;
      let cached = this.manifests.get(file);
      if (!cached || cached.stamp !== stamp) {
        cached = { stamp };
        try {
          cached.info = this.readManifest(file);
        } catch { /* Ignore unreadable or incomplete archives. */ }
      }
      manifests.set(file, cached);
      const info = cached.info;
      if (!info || info.name !== name || !versionTriple.test(info.version)) continue;
      if (series && info.factorioVersion && info.factorioVersion !== series) continue;
      if (version && compareVersions(info.version, version) !== 0) continue;
      if (!best || compareVersions(info.version, best.info.version) > 0) best = { file, info };
    }
    this.manifests = manifests;
    return best;
  }
}
