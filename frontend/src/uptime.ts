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
