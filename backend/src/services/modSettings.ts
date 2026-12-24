import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { t } from '../lib/i18n.js';

/*
 * Mods' startup settings: Factorio's own file for them (mod-settings.dat, a binary property tree),
 * and the rules a value must fit. Factorio puts a value it doesn't accept back to the default
 * without a word, so FSM checks them before writing the file.
 */

export type Color = { r: number; g: number; b: number; a: number };
export type SettingValue = boolean | number | string | Color;
export type SettingValues = Record<string, SettingValue>;

/** One startup setting, as Factorio reports it with the mods loaded. */
export interface ModSetting {
  name: string;
  mod: string;
  type: 'bool' | 'int' | 'double' | 'string' | 'color';
  default: SettingValue;
  min?: number;
  max?: number;
  allowed?: (string | number)[];
  /** Text that may be left empty. */
  blank?: boolean;
  /** Not in Factorio's own menu, so not on FSM's page either. */
  hidden?: boolean;
  label: string;
  description: string;
}

const colorSchema = z.object({ r: z.number(), g: z.number(), b: z.number(), a: z.number() });
export const settingValuesSchema = z.record(z.string().min(1).max(200), z.union([z.boolean(), z.number(), z.string().max(10_000), colorSchema]));

/** Stored values, or null when FSM hasn't been given any and the template's file says. */
export function parseSettings(json: string | null | undefined): SettingValues | null {
  if (!json) return null;
  try {
    return settingValuesSchema.safeParse(JSON.parse(json)).data ?? null;
  } catch {
    return null;
  }
}

/** Written the same way whatever order they were set in, so two can be compared. */
export function storeSettings(values: SettingValues): string {
  return JSON.stringify(Object.fromEntries(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [k, typeof v === 'object' ? { r: v.r, g: v.g, b: v.b, a: v.a } : v])));
}

/** The same to Factorio, which keeps colors less exactly than FSM does. */
export function sameValue(a: SettingValue | undefined, b: SettingValue | undefined): boolean {
  if (typeof a === 'object' && typeof b === 'object') return (['r', 'g', 'b', 'a'] as const).every((k) => Math.abs(a[k] - b[k]) < 1e-4);
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
  return a === b;
}

/** Why Factorio wouldn't take this value, or null. The page checks the same as you type (modSettings.ts there). */
export function valueProblem(s: ModSetting, value: unknown): string | null {
  if (s.type === 'bool') return typeof value === 'boolean' ? null : t('mod_settings.errors.bool');
  if (s.type === 'color') {
    const c = colorSchema.safeParse(value).data;
    return c && Object.values(c).every((n) => n >= 0 && n <= 1) ? null : t('mod_settings.errors.color');
  }
  if (s.type === 'string') {
    if (typeof value !== 'string') return t('mod_settings.errors.text');
    if (!s.allowed && !s.blank && !value.trim()) return t('mod_settings.errors.empty');
  } else {
    if (typeof value !== 'number' || !Number.isFinite(value)) return t('mod_settings.errors.number');
    // Past what a double holds exactly, Factorio doesn't start at all.
    if (s.type === 'int' && !Number.isSafeInteger(value)) return t('mod_settings.errors.whole');
    if (s.min !== undefined && value < s.min) return t('mod_settings.errors.min', { min: s.min });
    if (s.max !== undefined && value > s.max) return t('mod_settings.errors.max', { max: s.max });
  }
  if (s.allowed && !s.allowed.includes(value)) return t('mod_settings.errors.allowed', { values: s.allowed.join(', ') });
  return null;
}

/** A value in words, for the list of what a draft changes. */
export function valueText(v: SettingValue | undefined): string | null {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? t('common.on') : t('common.off');
  if (typeof v !== 'object') return String(v);
  const hex = [v.r, v.g, v.b].map((n) => Math.round(n * 255).toString(16).padStart(2, '0')).join('');
  return `#${hex}${v.a < 1 ? ` (${Math.round(v.a * 100)}%)` : ''}`;
}

/* ------------------------------------------------------------------ *
 * The property tree: https://wiki.factorio.com/Property_tree
 * ------------------------------------------------------------------ */

type Node =
  | { type: 0 }
  | { type: 1; value: boolean }
  | { type: 2; value: number }
  | { type: 3; value: string }
  | { type: 4 | 5; items: [string, Node][] }
  | { type: 6 | 7; value: bigint };

/** The bytes stop before the tree does. */
export class TreeTruncatedError extends Error {}

/** Read a property tree at `at`. Throws when the bytes aren't one. */
export function readTree(buf: Buffer, at: number): { node: Node; end: number } {
  let p = at;
  const take = (n: number) => {
    if (p + n > buf.length) throw new TreeTruncatedError('property tree ends early');
    p += n;
    return p - n;
  };
  const text = (): string => {
    const none = buf[take(1)];
    if (none > 1) throw new Error('not a property tree');
    if (none) return '';
    const short = buf[take(1)];
    const length = short === 255 ? buf.readUInt32LE(take(4)) : short;
    const start = take(length);
    return buf.toString('utf8', start, p);
  };
  const tree = (depth: number): Node => {
    if (depth > 32) throw new Error('property tree is nested too deep');
    const type = buf[take(1)];
    take(1); // Factorio's own flag; it means nothing in a file
    if (type === 0) return { type };
    if (type === 1) return { type, value: buf[take(1)] !== 0 };
    if (type === 2) return { type, value: buf.readDoubleLE(take(8)) };
    if (type === 3) return { type, value: text() };
    if (type === 4 || type === 5) {
      const count = buf.readUInt32LE(take(4));
      const items: [string, Node][] = [];
      for (let i = 0; i < count; i++) items.push([text(), tree(depth + 1)]);
      return { type, items };
    }
    if (type === 6) return { type, value: buf.readBigInt64LE(take(8)) };
    if (type === 7) return { type, value: buf.readBigUInt64LE(take(8)) };
    throw new Error('not a property tree');
  };
  const node = tree(0);
  return { node, end: p };
}

function writeTree(node: Node): Buffer {
  const out: Buffer[] = [];
  const number = (size: number, write: (b: Buffer) => void) => {
    const b = Buffer.alloc(size);
    write(b);
    out.push(b);
  };
  const text = (s: string, key: boolean) => {
    // Factorio writes an empty name as "none" and an empty value as a length of 0.
    if (!s && key) return void out.push(Buffer.from([1]));
    const b = Buffer.from(s, 'utf8');
    out.push(Buffer.from(b.length < 255 ? [0, b.length] : [0, 255]));
    if (b.length >= 255) number(4, (x) => x.writeUInt32LE(b.length));
    out.push(b);
  };
  const tree = (n: Node) => {
    out.push(Buffer.from([n.type, 0]));
    if (n.type === 1) out.push(Buffer.from([n.value ? 1 : 0]));
    else if (n.type === 2) number(8, (b) => b.writeDoubleLE(n.value));
    else if (n.type === 3) text(n.value, false);
    else if (n.type === 4 || n.type === 5) {
      number(4, (b) => b.writeUInt32LE(n.items.length));
      for (const [key, item] of n.items) {
        text(key, true);
        tree(item);
      }
    } else if (n.type === 6) number(8, (b) => b.writeBigInt64LE(n.value));
    else if (n.type === 7) number(8, (b) => b.writeBigUInt64LE(n.value));
  };
  tree(node);
  return Buffer.concat(out);
}

const child = (node: Node, name: string): Node | undefined =>
  node.type === 5 || node.type === 4 ? node.items.find(([k]) => k === name)?.[1] : undefined;

function toValue(node: Node | undefined): SettingValue | undefined {
  if (!node || node.type === 0) return undefined;
  if (node.type === 6 || node.type === 7) return Number(node.value);
  if (node.type === 1 || node.type === 2 || node.type === 3) return node.value;
  const part = (k: string) => toValue(child(node, k));
  return colorSchema.safeParse({ r: part('r'), g: part('g'), b: part('b'), a: part('a') ?? 1 }).data;
}

/** `{ name: { value } }`, as the file and saves hold settings. */
export function settingsIn(node: Node | undefined): SettingValues {
  if (node?.type !== 5) return {};
  return Object.fromEntries(node.items.flatMap(([name, item]) => {
    const value = toValue(child(item, 'value'));
    return value === undefined ? [] : [[name, value]];
  }));
}

function toNode(value: SettingValue): Node {
  if (typeof value === 'boolean') return { type: 1, value };
  if (typeof value === 'number') return { type: 2, value };
  if (typeof value === 'string') return { type: 3, value };
  return { type: 5, items: (['r', 'g', 'b', 'a'] as const).map((k) => [k, { type: 2, value: value[k] }]) };
}

const SECTIONS = ['startup', 'runtime-global', 'runtime-per-user'];

export const settingsFile = (modsDir: string) => path.join(modsDir, 'mod-settings.dat');

/** After the file's four version numbers and a flag. */
function readFileTree(file: string): Node | null {
  try {
    const data = fs.readFileSync(file);
    const { node, end } = readTree(data, 9);
    return end === data.length && node.type === 5 ? node : null;
  } catch {
    return null; // none, or damaged: Factorio uses the defaults too
  }
}

/** The startup settings in a mods folder's file. */
export function readStartupSettings(modsDir: string): SettingValues {
  const tree = readFileTree(settingsFile(modsDir));
  return tree ? settingsIn(child(tree, 'startup')) : {};
}

/**
 * Put these startup settings in a mods folder's file, leaving its other settings alone. What isn't
 * named gets its default from Factorio, which adds it to the file. `series` ("2.1") is the Factorio
 * that will read it: one older than the file says ignores the whole file.
 */
export function writeStartupSettings(modsDir: string, values: SettingValues, series: string): void {
  const file = settingsFile(modsDir);
  const old = readFileTree(file);
  const startup: Node = { type: 5, items: Object.entries(values).map(([name, v]) => [name, { type: 5, items: [['value', toNode(v)]] }]) };
  const root: Node = { type: 5, items: SECTIONS.map((s) => [s, s === 'startup' ? startup : ((old && child(old, s)) ?? { type: 5, items: [] })]) };
  const head = Buffer.alloc(9);
  const [major, minor] = series.split('.').map(Number);
  head.writeUInt16LE(major || 0, 0);
  head.writeUInt16LE(minor || 0, 2);
  const data = Buffer.concat([head, writeTree(root)]);
  if (fs.existsSync(file) && fs.readFileSync(file).equals(data)) return;
  // Whole or not at all: a server may be starting from this folder.
  fs.writeFileSync(`${file}.part`, data);
  fs.renameSync(`${file}.part`, file);
}
