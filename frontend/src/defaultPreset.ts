import { api } from './api';
import type { MapGenSettings } from './types';

/**
 * The world a new server on a template starts with: the default preset when it belongs to
 * the template, else the template's one of the same name, else its "Default".
 */
export async function defaultWorld(templateId: string): Promise<{ settings: MapGenSettings; mapSettings: MapGenSettings | null }> {
  const [{ templates }, defaults] = await Promise.all([api.listMapGenTemplates(), api.getGlobalDefaults().catch(() => null)]);
  const wanted = templates.find((t) => t.id === defaults?.defaults.mapTemplateId);
  const own = templates.filter((t) => t.modpackId === templateId);
  const preset = own.find((t) => t.id === wanted?.id) ?? own.find((t) => t.name === wanted?.name) ?? own.find((t) => t.name === 'Default');
  if (!preset) return { settings: (await api.mapGenDefaults()).settings, mapSettings: null };
  const full = await api.getMapGenTemplate(preset.id);
  return { settings: full.settings, mapSettings: full.mapSettings ?? null };
}
