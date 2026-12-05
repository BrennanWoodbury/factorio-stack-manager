import { useEffect, useState } from 'react';
import { api } from './api';
import type { AdvancedSettings } from './types';

/** What FSM uses until its settings load, or if they can't. */
const DEFAULTS: AdvancedSettings = {
  updateCheckMinutes: 30,
  playTimeMinutes: 10,
  restartCountdownMinutes: 5,
  restartDelayMinutes: 15,
  testRunMinutes: 10,
  previewIdleMinutes: 10,
  previewsAtOnce: 3,
  modDownloadsAtOnce: 3,
  modDownloadAttempts: 3,
  unusedImageDays: 7,
};

let cached: Promise<AdvancedSettings> | null = null;

/** FSM's timings and limits, such as the restart countdown, for text that mentions them. */
export function useAdvanced(): AdvancedSettings {
  const [settings, setSettings] = useState(DEFAULTS);
  useEffect(() => {
    let stopped = false;
    cached ??= Promise.resolve().then(() => api.getAdvanced()).then((r) => r.settings, () => {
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

/** "5 minutes" or "1 minute". */
export const minutes = (n: number) => `${n} minute${n === 1 ? '' : 's'}`;
