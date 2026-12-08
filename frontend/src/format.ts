/**
 * Every number, size, date and duration shown to people goes through here, so they read
 * the same everywhere. Add a new format here rather than writing it inline.
 */
import { setLanguage, t } from './i18n';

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

/**
 * How dates and times are shown, and FSM's language (FSM Settings → Language and dates). Set once
 * the app loads them; until then, and with 'auto', the browser decides.
 */
export interface DisplayPrefs {
  clock: 'auto' | '12' | '24';
  /** iso: 2026-12-07; dmy: 07/12/2026; mdy: 12/07/2026; long: Dec 7, 2026. */
  date: 'auto' | 'iso' | 'dmy' | 'mdy' | 'long';
  /** Times in the last day as "10 min ago". */
  relative: boolean;
  /** The language every message is in: a code from LANGUAGES in i18n.ts, or 'auto' for the browser's. */
  language: string;
}

export const DISPLAY_DEFAULTS: DisplayPrefs = { clock: 'auto', date: 'auto', relative: true, language: 'auto' };
let prefs: DisplayPrefs = DISPLAY_DEFAULTS;
const listeners = new Set<() => void>();

/** Use these preferences from now on; whatever shows times draws again. */
export function setDisplayPrefs(next: Omit<DisplayPrefs, 'language'> & { language?: string }): void {
  prefs = { ...DISPLAY_DEFAULTS, ...next };
  setLanguage(prefs.language);
  for (const listener of listeners) listener();
}

/** The preferences in use. */
export function currentPrefs(): DisplayPrefs {
  return prefs;
}

/** Use these preferences without telling anyone, for a preview drawn right after. */
export function previewPrefs(next: DisplayPrefs): void {
  prefs = next;
}

/** Be told when the preferences change. Gives the way to stop. */
export function onDisplayPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const pad = (n: number) => String(n).padStart(2, '0');

function datePart(d: Date): string {
  const [y, m, day] = [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())];
  switch (prefs.date) {
    case 'iso': return `${y}-${m}-${day}`;
    case 'dmy': return `${day}/${m}/${y}`;
    case 'mdy': return `${m}/${day}/${y}`;
    case 'long': return d.toLocaleDateString(undefined, { dateStyle: 'medium' });
    default: return d.toLocaleDateString();
  }
}

function clockPart(d: Date, seconds: boolean): string {
  if (prefs.clock === 'auto') return d.toLocaleTimeString(undefined, seconds ? undefined : { timeStyle: 'short' });
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: prefs.clock === '12' });
}

/** "just now", "10 min ago", "3 h ago", for the last day when that's turned on; otherwise null. */
function relativePart(d: Date): string | null {
  if (!prefs.relative) return null;
  const ago = Date.now() - d.getTime();
  if (ago < 0 || ago >= 24 * 3_600_000) return null;
  if (ago < 60_000) return 'just now';
  if (ago < 3_600_000) return `${Math.floor(ago / 60_000)} min ago`;
  return `${Math.floor(ago / 3_600_000)} h ago`;
}

/** A moment, with seconds: as the browser writes it, or as FSM Settings says. */
export function formatTime(at: string | number | Date): string {
  const d = new Date(at);
  const recent = relativePart(d);
  if (recent) return recent;
  if (prefs.clock === 'auto' && prefs.date === 'auto') return d.toLocaleString();
  return `${datePart(d)}, ${clockPart(d, true)}`;
}

/** A moment in a table, shorter: "Dec 7, 2026, 6:39 PM", or as FSM Settings says. */
export function formatShortTime(at: string | number | Date): string {
  const d = new Date(at);
  const recent = relativePart(d);
  if (recent) return recent;
  if (prefs.clock === 'auto' && prefs.date === 'auto') return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `${datePart(d)}, ${clockPart(d, false)}`;
}

/** The time of day, without the date. */
export function formatClock(at: string | number | Date): string {
  return clockPart(new Date(at), true);
}

/** A big count, short: "950", "12k", "1.3M". */
export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(n);
}

/** A day, without the time. */
export function formatDate(at: string | number | Date): string {
  return datePart(new Date(at));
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
  const started = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(started)) return null;
  const m = Math.max(0, Math.floor((now - started) / 60_000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

/** In-game time to the nearest 15 minutes, such as "2d 3h 15m", "4h 30m" or "under 15m". */
export function playTime(seconds: number): string {
  const quarters = Math.round(seconds / 900);
  if (quarters === 0) return t('format.under_15m');
  const m = quarters * 15;
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return [d > 0 && `${d}d`, (d > 0 || h > 0) && `${h}h`, `${m % 60}m`].filter(Boolean).join(' ');
}
