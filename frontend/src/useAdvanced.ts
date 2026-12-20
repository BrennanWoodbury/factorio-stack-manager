import { useEffect, useState } from 'react';
import { api } from './api';
import type { AdvancedSettings } from './types';

/** `autoPreviews` is null until the settings load, or if they can't: its default depends on the machine FSM runs on. */
type Advanced = Omit<AdvancedSettings, 'autoPreviews'> & { autoPreviews: number | null };

/** What FSM uses until its settings load, or if they can't. */
const DEFAULTS: Advanced = {
  updateCheckSchedule: '*/30 * * * *',
  templateUpdateSchedule: '*/30 * * * *',
  playTimeSchedule: '*/10 * * * *',
  bookmarksSchedule: '15 * * * *',
  restartCountdownMinutes: 5,
  restartDelayMinutes: 15,
  testRunMinutes: 10,
  previewIdleMinutes: 10,
  previewsAtOnce: 3,
  autoPreviews: null,
  modDownloadsAtOnce: 3,
  modDownloadAttempts: 3,
  autosavesKeptPerTree: 48,
  telemetry: 1,
  factorioImageRepo: 'factoriotools/factorio',
};

let cached: Promise<Advanced> | null = null;

/** FSM's timings and limits, such as the restart countdown, for text that mentions them. */
export function useAdvanced(): Advanced {
  const [settings, setSettings] = useState<Advanced>(DEFAULTS);
  useEffect(() => {
    let stopped = false;
    cached ??= Promise.resolve().then(() => api.getAdvanced()).then((r): Advanced => r.settings, () => {
      cached = null;
      return DEFAULTS;
    });
    void cached.then((s) => !stopped && setSettings(s));
    return () => {
      stopped = true;
    };
  }, []);
  return settings;
}

/** Forget the cached settings, after they change. */
export function advancedChanged(): void {
  cached = null;
}

export { minutes } from './format';
