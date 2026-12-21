import type { SystemStatus } from './types';

/** What to forward on the router. `address` is null when it isn't clear which is this computer's. */
export interface Forwarding {
  ports: string;
  address: string | null;
  /** The computer's own addresses, as FSM sees them; empty when it can't. */
  known: string[];
}

const isPrivate = (host: string) => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/.test(host);

/**
 * The game ports, and the local address to forward them to. With several addresses it's the one
 * FSM was opened at, if that is one of them. FSM on a Docker network can't see any, so a private
 * address it was opened at stands in. A wrong address is worse than none.
 */
export function forwarding(system: SystemStatus, openedAt: string): Forwarding {
  const [low, high] = system.ports.game.range;
  const known = system.lan?.addresses ?? [];
  const address = known.includes(openedAt) ? openedAt
    : known.length === 1 ? known[0]
      : known.length === 0 && !system.lan?.hostNetwork && isPrivate(openedAt) ? openedAt : null;
  return { ports: low === high ? String(low) : `${low}–${high}`, address, known };
}
