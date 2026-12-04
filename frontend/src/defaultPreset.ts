import { api } from './api';
import type { MapGenSettings } from './types';

/**
 * The world a new server on a template starts with: the default preset when it is global or
 * the template's own, else the template's one of the same name, else the global "Default".
 */
export async function defaultWorld(templateId: string): Promise<{ settings: MapGenSettings; mapSettings: MapGenSettings | null }> {
  const [{ templates }, defaults] = await Promise.all([api.listMapGenTemplates(), api.getGlobalDefaults().catch(() => null)]);
  const usable = templates.filter((t) => t.modpackId === null || t.modpackId === templateId);
  const wanted = templates.find((t) => t.id === defaults?.defaults.mapTemplateId);
  const preset =
    usable.find((t) => t.id === wanted?.id) ??
    usable.find((t) => t.modpackId === templateId && t.name === wanted?.name) ??
    usable.find((t) => t.modpackId === null && t.name === 'Default');
  if (!preset) return { settings: (await api.mapGenDefaults()).settings, mapSettings: null };
  const full = await api.getMapGenTemplate(preset.id);
  return { settings: full.settings, mapSettings: full.mapSettings ?? null };
}
