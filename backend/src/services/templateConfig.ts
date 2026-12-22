import { z } from 'zod';
import { banListSchema, playerNameSchema } from '../lib/schemas.js';

const name = playerNameSchema.trim().min(1);

/** Game settings a template can set. Names and ports belong to each server. */
const gameSettings = z
  .object({
    game_password: z.string().max(255),
    visibility: z.object({ public: z.boolean(), lan: z.boolean() }).strict(),
    require_user_verification: z.boolean(),
    allow_commands: z.enum(['true', 'false', 'admins-only']),
    // 0 turns Factorio's autosaves off.
    autosave_interval: z.number().int().min(0).max(10080),
    autosave_slots: z.number().int().min(1).max(1000),
    afk_autokick_interval: z.number().int().min(0).max(10080),
    auto_pause: z.boolean(),
    only_admins_can_pause_the_game: z.boolean(),
    non_blocking_saving: z.boolean(),
  })
  .partial()
  .strict();

/**
 * Global and per-server game settings: the fields FSM knows are checked as they are for a
 * template (a wrong type stops Factorio reading the file), and any other server-settings.json
 * field passes through, for the JSON editor. Visibility may set just one of its two switches.
 */
export const serverSettingsSchema = gameSettings
  .extend({
    visibility: z.object({ public: z.boolean(), lan: z.boolean() }).partial().strict(),
  })
  .partial()
  .passthrough();

/** Why the settings can't be saved, as one line. */
export function settingsProblem(settings: Record<string, unknown>, fields?: string[]): string | null {
  const checked = fields ? Object.fromEntries(Object.entries(settings).filter(([k]) => fields.includes(k))) : settings;
  const r = serverSettingsSchema.safeParse(checked);
  return r.success ? null : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}

/** What a template sets. Anything left out comes from the global defaults. */
export const templateConfigSchema = z
  .object({
    settings: gameSettings,
    maxPlayers: z.number().int().min(0).max(500),
    // FSM's own: when its servers restart by themselves.
    autoRestart: z.boolean(),
    autoRestartTemplates: z.boolean(),
    autoRestartUpdates: z.boolean(),
    whitelist: z.array(name).max(1000),
    adminlist: z.array(name).max(1000),
    // Stored in a column of its own (`bans_json`), never in config_json.
    banlist: banListSchema,
  })
  .partial()
  .strict();

/** Settings templates no longer have: scheduled backups were removed. Older templates and exports drop them. */
const REMOVED = ['autoBackup', 'backupIntervalMinutes', 'backupKeep'];

/** A stored or imported config without the settings templates no longer have. */
export function withoutRemoved(config: unknown): unknown {
  return config && typeof config === 'object' && !Array.isArray(config)
    ? Object.fromEntries(Object.entries(config).filter(([k]) => !REMOVED.includes(k)))
    : config;
}

export type TemplateConfig = z.infer<typeof templateConfigSchema>;

export function parseConfig(json: string | null | undefined): TemplateConfig {
  if (!json) return {};
  try {
    const r = templateConfigSchema.safeParse(withoutRemoved(JSON.parse(json)));
    return r.success ? r.data : {};
  } catch {
    return {};
  }
}

/** Stored without its bans, which have their own column, without empty parts and in a fixed order, so equal ones compare equal. */
export function storeConfig(config: TemplateConfig): string | null {
  const c: Record<string, unknown> = {};
  for (const key of Object.keys(config).sort() as (keyof TemplateConfig)[]) {
    if (key === 'banlist') continue;
    let value: unknown = config[key];
    if (key === 'whitelist' || key === 'adminlist') {
      value = [...new Set(config[key])];
      if ((value as string[]).length === 0) continue;
    }
    if (key === 'settings') {
      const entries = Object.entries(config.settings ?? {}).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b));
      if (entries.length === 0) continue;
      value = Object.fromEntries(entries);
    }
    if (value !== undefined) c[key] = value;
  }
  return Object.keys(c).length > 0 ? JSON.stringify(c) : null;
}

/** A server's template settings as of its last start, if it follows a template. */
export function serverConfig(row: { template_config_json?: string | null }): TemplateConfig {
  return parseConfig(row.template_config_json);
}
