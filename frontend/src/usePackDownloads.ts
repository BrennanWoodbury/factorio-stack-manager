import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import type { PackDownloads } from './types';
import { toastError } from './ui';

/** A pack's download status: checked every second while working or its Factorio version isn't here, otherwise now and then. */
export function usePackDownloads(packId?: string) {
  const [downloads, setDownloads] = useState<PackDownloads | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!packId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      let next: PackDownloads | null = null;
      try {
        next = await api.packDownloads(packId);
      } catch {
        /* try again below */
      }
      if (stopped) return;
      if (next) setDownloads(next);
      timer = setTimeout(() => void check(), next?.working || next?.factorio ? 1000 : 10_000);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [packId, round]);

  const refresh = useCallback(() => setRound((n) => n + 1), []);
  const download = useCallback(
    async (update = false, mod?: string) => {
      if (!packId) return;
      try {
        setDownloads(await api.startPackDownloads(packId, update, mod));
        refresh();
      } catch (err) {
        toastError((err as Error).message);
      }
    },
    [packId, refresh],
  );
  const cancel = useCallback(
    async (mod: string) => {
      if (!packId) return;
      try {
        await api.cancelPackDownload(packId, mod);
        refresh();
      } catch (err) {
        toastError((err as Error).message);
      }
    },
    [packId, refresh],
  );
  return { downloads, refresh, download, cancel };
}
