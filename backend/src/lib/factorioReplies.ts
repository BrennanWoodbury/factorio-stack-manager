/**
 * Parsers for what Factorio's console answers over RCON. Keep them here, next to each
 * other, so every caller reads a reply the same way.
 */

const UNIT: Record<string, number> = { day: 86_400, hour: 3_600, minute: 60, second: 1 };

/**
 * Seconds from Factorio's `/time` reply, such as "1 day, 3 hours, 5 minutes and 7 seconds". Null if it isn't one.
 * A new world waits at tick 0 until someone plays, and Factorio answers that with a blank line.
 */
export function parseFactorioTime(text: string): number | null {
  if (text.trim() === '') return 0;
  const parts = [...text.matchAll(/(\d+)\s*(day|hour|minute|second)s?/gi)];
  if (parts.length === 0) return null;
  return parts.reduce((sum, [, n, unit]) => sum + Number(n) * UNIT[unit.toLowerCase()], 0);
}

/**
 * The reply to `/players online` (or `/players online count`):
 *   "Online players (2):\n  alice (online)\n  bob (online)"
 * `declared` is the count in the header, if there was one.
 */
export function parsePlayers(text: string): { declared: number | null; names: string[] } {
  let declared: number | null = null;
  const names: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*Online players \((\d+)\):?\s*$/i.exec(line);
    if (header) {
      declared = Number.parseInt(header[1], 10);
      continue;
    }
    const name = line.trim().replace(/\s*\(online\)\s*$/i, '').trim();
    if (name) names.push(name);
  }
  return { declared, names };
}
