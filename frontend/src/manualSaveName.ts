import type { SaveList } from './types';

export const saveTimestamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
export const normalizeSaveName = (input: string) => input.trim().replace(/\.zip$/i, '');

export function manualSaveNames(catalog: SaveList | null, bootName: string): Set<string> {
  const names = new Set(catalog?.saves.map(file => file.name));
  names.add(normalizeSaveName(bootName));
  if (catalog?.selected) names.add(catalog.selected);
  return names;
}

export function manualSaveNameError(name: string, names: Set<string>): string {
  if (!name) return 'Enter a save name.';
  if (name.length > 100) return 'Use at most 100 characters for the save name.';
  if (!/^[A-Za-z0-9 _.-]+$/.test(name) || name.includes('..')) {
    return 'Use letters, numbers, spaces, dots, dashes, or underscores. Consecutive dots are reserved.';
  }
  if (name === '.' || name !== normalizeSaveName(name)) {
    return 'Choose a save name with at most one .zip extension and no trailing spaces.';
  }
  if (/^_autosave\d+$/.test(name)) return 'Choose a different name. Factorio reserves its numbered autosave slots.';
  if (names.has(name)) return `“${name}” already exists or is reserved for startup. Choose a different name.`;
  return '';
}

export function suggestedPreRestoreName(names: Set<string>): string {
  const base = 'pre-restore-' + saveTimestamp();
  let name = base;
  for (let suffix = 1; names.has(name); suffix++) name = `${base}-${suffix}`;
  return name;
}
