import { api } from './api';
import type { MapGenSettings } from './types';

/**
 * The world a new server on a template starts with: the template's default World Gen Preset,
 * else the built-in "Default", else the game's defaults.
 */
export async function defaultWorld(templateId: string): Promise<{ settings: MapGenSettings; mapSettings: MapGenSettings | null }> {
  const [{ templates }, detail] = await Promise.all([api.listMapGenTemplates(), api.getModpack(templateId).catch(() => null)]);
  const wanted = detail?.pack?.defaultPresetId;
  const preset =
    templates.find((preset) => preset.id === wanted && (preset.builtin || preset.modpackId === templateId)) ??
    templates.find((preset) => preset.builtin && preset.name === 'Default');
  if (!preset) return { settings: (await api.mapGenDefaults()).settings, mapSettings: null };
  const full = await api.getMapGenTemplate(preset.id);
  return { settings: full.settings, mapSettings: full.mapSettings ?? null };
}
