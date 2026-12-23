import fs from 'node:fs';
import type { ModpackRow, ModpacksRepo } from '../db/modpacksRepo.js';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import { msg, t } from '../lib/i18n.js';
import { parseSettings, readStartupSettings, sameValue, settingsFile, storeSettings, valueProblem, type ModSetting, type SettingValue, type SettingValues } from './modSettings.js';
import type { PackModsService } from './packMods.js';
import type { PackWorldGenService } from './packWorldGen.js';
import { serverFiles } from './serverFiles.js';
import type { TemplateDraftService } from './templateDrafts.js';

export interface TemplateModSettings {
  /** What the template's mods offer, in Factorio's order. */
  settings: ModSetting[];
  /** The ones set to something other than their default. */
  values: SettingValues;
  /** Values for settings none of its mods has now, such as of a mod taken out. Factorio ignores them. */
  unused: SettingValues;
}

/**
 * A template's mod startup settings. FSM keeps only the values that differ from the mods' defaults
 * (`mod_settings_json`), and writes Factorio's file from them (PackModsService.writeSettings).
 * Until a template's settings are first saved here, its file is as it was and decides.
 */
export class TemplateModSettingsService {
  constructor(
    private readonly packs: ModpacksRepo,
    private readonly packMods: PackModsService,
    private readonly drafts: TemplateDraftService,
    private readonly worldGen: Pick<PackWorldGenService, 'modSettings'>,
  ) {}

  async get(id: string): Promise<TemplateModSettings> {
    this.row(id);
    const all = await this.worldGen.modSettings(id);
    const known = new Map(all.map((s) => [s.name, s]));
    const own = this.changed(this.row(id), known);
    const pick = (want: (s: ModSetting | undefined) => boolean) => Object.fromEntries(Object.entries(own).filter(([name]) => want(known.get(name))));
    return { settings: all.filter((s) => !s.hidden), values: pick((s) => !!s && !s.hidden), unused: pick((s) => !s) };
  }

  /** Save a draft's values: all that differ from their default. True when what Factorio loads changed. */
  async set(id: string, values: SettingValues): Promise<boolean> {
    this.drafts.requireEditable(id);
    const all = await this.worldGen.modSettings(id);
    this.drafts.requireEditable(id); // published while that ran
    const known = new Map(all.map((s) => [s.name, s]));
    const row = this.row(id);
    const before = this.changed(row, known);
    const problems: string[] = [];
    const next: SettingValues = {};
    for (const [name, value] of Object.entries(values)) {
      const s = known.get(name);
      // Only ones it has already can be kept for a mod that isn't there.
      const problem = s && !s.hidden ? valueProblem(s, value) : sameValue(before[name], value) ? null : t('mod_settings.errors.unknown');
      if (problem) problems.push(s ? t('mod_settings.errors.line', { mod: s.mod, name: s.label, problem }) : t('mod_settings.errors.line_unknown', { name, problem }));
      else if (!s || !sameValue(value, s.default)) next[name] = value;
    }
    if (problems.length > 0) throw new ValidationError(problems.join('\n'));
    // Not on the page, so nobody took them out.
    for (const [name, value] of Object.entries(before)) if (known.get(name)?.hidden) next[name] = value;
    if (same(before, next)) return false;

    // Back to what the live version has: the very same, so publishing needs no test for it.
    const live = row.draft_of ? this.row(row.draft_of) : null;
    if (live && same(this.changed(live, known), next)) {
      this.packs.update(id, { mod_settings_json: live.mod_settings_json ?? null });
      if (live.mod_settings_json == null) this.copyFile(live.id, id);
    } else {
      this.packs.update(id, { mod_settings_json: storeSettings(next) });
    }
    this.packMods.writeSettings(id);
    return true;
  }

  private changed(row: ModpackRow, known: Map<string, ModSetting>): SettingValues {
    const isDefault = (name: string, value: SettingValue) => {
      const s = known.get(name);
      return !!s && sameValue(value, s.default);
    };
    return Object.fromEntries(Object.entries(templateSettings(row)).filter(([name, v]) => !isDefault(name, v)));
  }

  private copyFile(from: string, to: string): void {
    const [source, dest] = [from, to].map((id) => settingsFile(serverFiles.modsDir(this.packMods.storageId(id))));
    if (fs.existsSync(source)) fs.copyFileSync(source, dest);
    else fs.rmSync(dest, { force: true });
  }

  private row(id: string): ModpackRow {
    const row = this.packs.getById(id);
    if (!row) throw new NotFoundError(msg('things.template'));
    return row;
  }
}

/** A template's startup settings: the ones saved in FSM, or those in its file while none were. */
export function templateSettings(row: Pick<ModpackRow, 'id' | 'mod_settings_json'>): SettingValues {
  return parseSettings(row.mod_settings_json) ?? readStartupSettings(serverFiles.modsDir(`pack-${row.id}`));
}

function same(a: SettingValues, b: SettingValues): boolean {
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...names].every((n) => sameValue(a[n], b[n]));
}
