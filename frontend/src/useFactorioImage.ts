import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import type { FactorioImageInfo } from './types';
import { poll } from './usePoll';

/**
 * A Factorio version's image, downloaded if it isn't here: null until the first answer, then
 * followed every second until `known`. After a failed download, `error` says why and `retry`
 * starts it again. `tag` null does nothing.
 */
export function useFactorioImage(tag: string | null): { image: FactorioImageInfo | null; retry: () => void } {
  const [found, setFound] = useState<{ tag: string; round: number; image: FactorioImageInfo } | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!tag) return;
    let stopped = false;
    let busy = false;
    let asked = false;
    const check = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        const image = await api.factorioImageInfo(tag);
        // Also after FSM restarted part way through; not after a failure, which waits for `retry`.
        const start = !image.known && !image.download && (!asked || !image.error);
        if (start) {
          await api.downloadFactorioImage(tag);
          asked = true;
        }
        if (stopped) return;
        setFound({ tag, round, image: start ? { ...image, error: null } : image });
        if (image.known) end();
      } catch {
        /* try again next time */
      } finally {
        busy = false;
      }
    };
    const stop = poll(() => void check(), 1000);
    const end = () => {
      stopped = true;
      stop();
    };
    void check();
    return end;
  }, [tag, round]);

  const retry = useCallback(() => setRound((n) => n + 1), []);
  // An answer about another version, or from before a retry, says nothing about this one.
  return { image: found && found.tag === tag && found.round === round ? found.image : null, retry };
}
