import { settingsProblem } from '../services/templateConfig.js';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { ValidationError } from '../lib/errors.js';
import { dnsSettingsDto, getDnsSettings } from '../services/dnsSettings.js';
import { advanced, advancedLimits, IMAGE_REPO, imageRepo, SCHEDULE_DEFAULTS, setAdvanced } from '../services/advancedSettings.js';
import { factorioAccountDto, getFactorioAccount, setFactorioAccount, testFactorioAccount } from '../services/factorioAccount.js';
import { banListSchema, playerNameSchema, parse } from '../lib/schemas.js';
import { displayPrefs, displayPrefsSchema, setDisplayPrefs } from '../services/displayPrefs.js';
import { LANGUAGES, t } from '../lib/i18n.js';
import {
  getGlobalDefaults,
  globalDefaultsDto,
  setGlobalDefaults,
  getGlobalAdvancedSettings,
  setGlobalAdvancedSettings,
} from '../services/globalDefaults.js';


/** Global settings that apply across all servers (whitelist + DNS/Cloudflare). */
export function globalRouter(ctx: AppContext): Router {
  const r = Router();

  // ---- How dates and times are shown, for everyone ----

  r.get('/display', (_req, res) => {
    res.json({ prefs: displayPrefs(ctx.db), languages: LANGUAGES });
  });

  r.put('/display', (req, res) => {
    res.json({ prefs: setDisplayPrefs(ctx.db, parse(displayPrefsSchema, req.body)), languages: LANGUAGES });
  });

  // ---- DNS / Cloudflare (all configured here, nothing in env) ----

  r.get(
    '/dns',
    asyncHandler(async (_req, res) => {
      res.json({
        dns: dnsSettingsDto(getDnsSettings(ctx.db)),
        reconciliation: ctx.dns.reconciliationStatus(),
      });
    }),
  );

  r.put(
    '/dns',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          // The on/off switch, independent of the credentials below: turning DNS
          // off must not require clearing settings the user would have to retype.
          enabled: z.boolean().optional(),
          baseDomain: z.string().max(253).optional(),
          cloudflareZoneId: z.string().max(64).optional(),
          // Only sent when the admin (re)enters it. '' explicitly clears it.
          cloudflareToken: z.string().max(200).optional(),
          ddnsIntervalSeconds: z.number().int().min(30).max(86400).optional(),
          ddnsSchedule: z.string().max(100).optional(),
          ipCheckUrl: z.string().url().max(300).optional(),
          expectedRevision: z.number().int().nonnegative().optional(),
        }),
        req.body,
      );
      const { expectedRevision, ...patch } = body;
      const activated = await ctx.dns.activateSettings(patch, expectedRevision);
      // Apply interval / enabled-state changes to the running DDNS job immediately.
      ctx.ddns.reschedule();
      res.json({
        dns: dnsSettingsDto(activated.settings),
        reconciliation: activated.reconciliation,
      });
    }),
  );

  r.post(
    '/dns/test',
    asyncHandler(async (req, res) => {
      const candidate = parse(
        z.object({
          baseDomain: z.string().max(253).optional(),
          cloudflareZoneId: z.string().max(64).optional(),
          cloudflareToken: z.string().max(200).optional(),
          ipCheckUrl: z.string().url().max(300).optional(),
        }),
        req.body,
      );
      res.json(await ctx.dns.testConnection(candidate));
    }),
  );

  r.post(
    '/dns/reconcile',
    asyncHandler(async (_req, res) => {
      res.json({ reconciliation: await ctx.dns.reconcile() });
    }),
  );

  // ---- Global server defaults (cascading, per-server overridable) ----

  const defaultsDto = () => {
    const g = getGlobalDefaults(ctx.db);
    const modpackName = g.modpackId
      ? (ctx.modpacks.list().find((m) => m.id === g.modpackId)?.name ?? null)
      : null;
    return globalDefaultsDto(ctx.db, { modpackName });
  };

  // ---- Advanced: FSM's timings and limits ----

  // ---- Factorio images ----

  r.get(
    '/images',
    asyncHandler(async (_req, res) => {
      const [unused, leftoverVolumes] = await Promise.all([ctx.images.unused(), ctx.images.volumesLeft()]);
      res.json({ unused, leftoverVolumes });
    }),
  );

  r.post(
    '/images/clean-up',
    asyncHandler(async (_req, res) => {
      res.json(await ctx.images.cleanUp());
    }),
  );

  r.get('/advanced', (_req, res) => void res.json({ settings: advanced(ctx.db), limits: advancedLimits(), scheduleDefaults: SCHEDULE_DEFAULTS, telemetryLock: ctx.telemetry.lock() }));

  r.put('/advanced', (req, res) => {
    const patch = parse(z.record(z.string(), z.unknown()), req.body);
    const lock = ctx.telemetry.lock();
    // TELEMETRY_ENABLED=false or a missing collector keeps usage statistics off, whatever is saved.
    if (patch.telemetry === 1 && lock) throw new ValidationError(t(lock === 'env' ? 'settings.errors.telemetry_env' : 'settings.errors.telemetry_collector'));
    const repoWas = imageRepo(ctx.db);
    const settings = setAdvanced(ctx.db, patch);
    // The waits already under way start over with the new intervals.
    ctx.templateUpdates.reschedule();
    ctx.updateCheck.reschedule();
    ctx.playTime.reschedule();
    ctx.bookmarks.reschedule();
    // Running servers now start from another image: an update, restarted as their switches say.
    if (settings[IMAGE_REPO] !== repoWas) void ctx.restarts.check();
    res.json({ settings, limits: advancedLimits(), scheduleDefaults: SCHEDULE_DEFAULTS, telemetryLock: lock });
  });

  r.get('/defaults', asyncHandler(async (_req, res) => res.json({ defaults: defaultsDto() })));

  // Global advanced server-settings defaults (server-settings.json fields).
  r.get(
    '/advanced-settings',
    asyncHandler(async (_req, res) => res.json({ settings: getGlobalAdvancedSettings(ctx.db) })),
  );
  r.put(
    '/advanced-settings',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ settings: z.record(z.string(), z.unknown()) }), req.body);
      const problem = settingsProblem(body.settings);
      if (problem) throw new ValidationError(problem);
      setGlobalAdvancedSettings(ctx.db, body.settings);
      res.json({ settings: getGlobalAdvancedSettings(ctx.db) });
    }),
  );
  r.patch(
    '/advanced-settings',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({
        settings: z.record(z.string(), z.unknown()),
        fields: z.array(z.string()),
      }), req.body);
      const problem = settingsProblem(body.settings, body.fields);
      if (problem) throw new ValidationError(problem);
      setGlobalAdvancedSettings(ctx.db, body.settings, body.fields);
      res.json({ settings: getGlobalAdvancedSettings(ctx.db) });
    }),
  );

  r.put(
    '/defaults',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          maxPlayers: z.number().int().min(0).max(500).optional(),
          autoRestart: z.boolean().optional(),
          autoRestartTemplates: z.boolean().optional(),
          autoRestartUpdates: z.boolean().optional(),
          backupKeepManual: z.number().int().min(1).max(1000).optional(),
          modpackId: z.string().nullable().optional(),
        }),
        req.body,
      );
      if (body.modpackId) ctx.modpacks.requirePublished(body.modpackId);
      setGlobalDefaults(ctx.db, body);
      res.json({ defaults: defaultsDto() });
    }),
  );

  // ---- Global Factorio.com account (one account for every server) ----

  r.get(
    '/factorio',
    asyncHandler(async (_req, res) => {
      res.json({ factorio: factorioAccountDto(getFactorioAccount(ctx.db)) });
    }),
  );

  r.put(
    '/factorio',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          username: z.string().max(100).optional(),
          // Only sent when the admin (re)enters it. '' explicitly clears it.
          token: z.string().max(200).optional(),
        }),
        req.body,
      );
      setFactorioAccount(ctx.db, body);
      // A new account has other bookmarks.
      void ctx.bookmarks.run();
      res.json({ factorio: factorioAccountDto(getFactorioAccount(ctx.db)) });
    }),
  );

  r.post(
    '/factorio/test',
    asyncHandler(async (req, res) => {
      const candidate = parse(
        z.object({ username: z.string().max(100), token: z.string().max(200).optional() }),
        req.body,
      );
      res.json(await testFactorioAccount(ctx.db, candidate));
    }),
  );

  r.get(
    '/whitelist',
    asyncHandler(async (_req, res) => {
      res.json({ whitelist: ctx.manager.getGlobalWhitelist() });
    }),
  );

  r.put(
    '/whitelist',
    asyncHandler(async (req, res) => {
      const { whitelist } = parse(z.object({ whitelist: z.array(playerNameSchema) }), req.body, t('players.errors.whitelist_list'));
      res.json({ whitelist: await ctx.manager.setGlobalWhitelist(whitelist) });
    }),
  );

  r.get(
    '/adminlist',
    asyncHandler(async (_req, res) => {
      res.json({ adminlist: ctx.manager.getGlobalAdminlist() });
    }),
  );

  r.put(
    '/adminlist',
    asyncHandler(async (req, res) => {
      const { adminlist } = parse(z.object({ adminlist: z.array(playerNameSchema) }), req.body, t('players.errors.admin_list'));
      res.json({ adminlist: await ctx.manager.setGlobalAdminlist(adminlist) });
    }),
  );

  r.get('/banlist', (_req, res) => {
    res.json({ banlist: ctx.bans.global() });
  });

  /** `waiting`: servers that couldn't be told yet, which get it on a later try or at their next start. */
  r.put(
    '/banlist',
    asyncHandler(async (req, res) => {
      const { banlist } = parse(z.object({ banlist: banListSchema }), req.body);
      res.json(await ctx.bans.setGlobal(banlist));
    }),
  );

  return r;
}
