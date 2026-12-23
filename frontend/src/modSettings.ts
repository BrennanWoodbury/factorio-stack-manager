import { t } from './i18n';
import type { ModSetting, SettingColor, SettingValue, SettingValues } from './types';

/** The same to Factorio, which keeps colors less exactly than FSM does. */
export function sameValue(a: SettingValue | undefined, b: SettingValue | undefined): boolean {
  if (typeof a === 'object' && typeof b === 'object') return (['r', 'g', 'b', 'a'] as const).every((k) => Math.abs(a[k] - b[k]) < 1e-4);
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
  return a === b;
}

export function sameValues(a: SettingValues, b: SettingValues): boolean {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((name) => sameValue(a[name], b[name]));
}

/** Why Factorio wouldn't take this value, or null. FSM checks the same when it saves (services/modSettings.ts). */
export function valueProblem(s: ModSetting, value: SettingValue): string | null {
  if (s.type === 'string' && !s.allowed && !s.blank && !String(value).trim()) return t('mod_settings.cant_be_empty');
  if (s.type === 'int' || s.type === 'double') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return t('mod_settings.enter_a_number');
    if (s.type === 'int' && !Number.isSafeInteger(value)) return t('mod_settings.enter_a_whole_number');
    if (s.min !== undefined && value < s.min) return t('mod_settings.at_least', { min: s.min });
    if (s.max !== undefined && value > s.max) return t('mod_settings.at_most', { max: s.max });
  }
  if (s.allowed && !s.allowed.includes(value as string | number)) return t('mod_settings.pick_one');
  return null;
}

/** The numbers it takes, in words, or null when any will do. */
export function rangeText(s: ModSetting): string | null {
  if (s.allowed || (s.min === undefined && s.max === undefined)) return null;
  if (s.max === undefined) return t('mod_settings.range_from', { min: s.min });
  if (s.min === undefined) return t('mod_settings.range_to', { max: s.max });
  return t('mod_settings.range', { min: s.min, max: s.max });
}

/** A value in words. */
export function valueText(value: SettingValue): string {
  if (typeof value === 'boolean') return t(value ? 'common.on' : 'common.off');
  if (typeof value === 'object') return value.a < 1 ? t('mod_settings.color_and_opacity', { color: toHex(value), opacity: Math.round(value.a * 100) }) : toHex(value);
  return value === '' ? t('mod_settings.empty') : String(value);
}

/** `#rrggbb`, for the browser's color picker. */
export function toHex(c: SettingColor): string {
  return `#${[c.r, c.g, c.b].map((n) => Math.round(Math.min(1, Math.max(0, n)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

export function fromHex(hex: string, a: number): SettingColor {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return { r, g, b, a };
}
