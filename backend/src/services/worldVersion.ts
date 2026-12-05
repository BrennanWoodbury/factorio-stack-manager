import { compareVersions } from './modCompat.js';
import { readSaveHeader } from './saveInspect.js';

/*
 * Factorio won't open a world saved by a newer version than the one running, not even a
 * newer patch release. Every server start checks its world against the version it's about
 * to run (ServerManager.startFromOlderWorld), and starts from the newest save it can open
 * when the world is too new. Restores are checked the same way.
 */

const EXACT = /^\d+\.\d+\.\d+$/;

/** The Factorio version that last saved a world, or null when its header can't be read. */
export function savedIn(file: string): string | null {
  try {
    const version = readSaveHeader(file).gameVersion;
    return version && EXACT.test(version) ? version : null;
  } catch {
    return null;
  }
}

/** A world saved in `saved` can't be opened by Factorio `runs`. Unknown versions are let through. */
export function tooNew(saved: string | null, runs: string | null): saved is string {
  return !!saved && !!runs && EXACT.test(runs) && compareVersions(saved, runs) > 0;
}

/** One of a server's older saves: a library save, a backup, or an archived autosave. */
export interface SaveOption {
  file: string;
  /** How it's named to people, such as `save "before-rails"` or `autosave #12`. */
  label: string;
  /** When it was written, in ms. */
  at: number;
  /** The archived autosave it is, for Restore history. */
  serial: number | null;
}

/** The most recent save Factorio `runs` can open, with the version that saved it. */
export function newestFitting(options: SaveOption[], runs: string): (SaveOption & { version: string }) | null {
  for (const option of [...options].sort((a, b) => b.at - a.at)) {
    const version = savedIn(option.file);
    if (version && !tooNew(version, runs)) return { ...option, version };
  }
  return null;
}
