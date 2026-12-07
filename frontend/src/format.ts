/**
 * Every number, size, date and duration shown to people goes through here, so they read
 * the same everywhere. Add a new format here rather than writing it inline.
 */

/** A byte count, such as "420 MB" or "1.5 GB" (powers of 1000, as disks and downloads count). */
export function formatBytes(bytes: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  let index = 0;
  while (bytes >= 1000 && index < units.length - 1) {
    bytes /= 1000;
    index++;
  }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: index === 0 || bytes >= 10 ? 0 : 1 })} ${units[index]}`;
}

/** A moment, as the browser writes dates and times. */
export function formatTime(at: string | number | Date): string {
  return new Date(at).toLocaleString();
}

/** A moment in a table, shorter: "Dec 7, 2026, 6:39 PM". */
export function formatShortTime(at: string | number | Date): string {
  return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The time of day, without the date. */
export function formatClock(at: string | number | Date): string {
  return new Date(at).toLocaleTimeString();
}

/** A big count, short: "950", "12k", "1.3M". */
export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(n);
}

/** A day, without the time. */
export function formatDate(at: string | number | Date): string {
  return new Date(at).toLocaleDateString();
}

/** A length of time, roughly: "12 sec", "5 min", "2h 5m", "3d 4h". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m % 60}m`;
}

/** "5 minutes" or "1 minute", for a setting in whole minutes. */
export const minutes = (n: number) => `${n} minute${n === 1 ? '' : 's'}`;

/** How long since a start, such as "3d 4h", "2h 5m" or "12m". */
export function uptime(startedAt: string | undefined | null, now = Date.now()): string | null {
  const t = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(t)) return null;
  const m = Math.max(0, Math.floor((now - t) / 60_000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

/** In-game time to the nearest 15 minutes, such as "2d 3h 15m", "4h 30m" or "under 15m". */
export function playTime(seconds: number): string {
  const quarters = Math.round(seconds / 900);
  if (quarters === 0) return 'under 15m';
  const m = quarters * 15;
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return [d > 0 && `${d}d`, (d > 0 || h > 0) && `${h}h`, `${m % 60}m`].filter(Boolean).join(' ');
}
