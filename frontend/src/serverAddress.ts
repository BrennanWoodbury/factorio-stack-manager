import type { Server, SystemStatus } from './types';

/**
 * What players connect to: the server's DNS name, or the public IP with the game port when it has
 * none (DNS is off, or off for this server). Both are null until FSM's status loads, and while the
 * public IP isn't known.
 */
export function serverAddress(server: Server, system: SystemStatus | null): { dnsName: string | null; ipPort: string | null } {
  const dnsName = (system?.dns?.enabled && server.connectHost) || null;
  const ip = system?.ddns?.lastIp;
  return { dnsName, ipPort: !dnsName && ip ? `${ip}:${server.gamePort}` : null };
}
