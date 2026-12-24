import fs from 'node:fs';
import { settingsProblem } from '../services/templateConfig.js';
import path from 'node:path';
import { config, getHostServersDir } from '../config.js';
import { writeBundle } from '../services/timelineBundle.js';
import { getPlayTime, playTimeFits } from '../jobs/playTime.js';
import { Router } from 'express';
import { pipeline } from 'node:stream/promises';
import multer from 'multer';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { toDto, toDraftDto, type DraftState, type ServerRow } from '../db/models.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { AppError, NotFoundError, ValidationError } from '../lib/errors.js';
import { sanitizeName } from '../services/serverFiles.js';
import { serverFiles } from '../services/serverFiles.js';
import { getFactorioAccount, factorioAccountConfigured } from '../services/factorioAccount.js';
import { getGlobalDefaults } from '../services/globalDefaults.js';
import { getLogger } from '../lib/logger.js';
import { serverEvents } from '../db/history.js';
import { mountTestRoutes } from './testRoutes.js';
import { importTemplateFromSave } from '../services/importFromSave.js';
import { nameSchema, descriptionSchema, onePlayerSchema, playerNameSchema, reasonSchema, saveNameSchema, parse } from '../lib/schemas.js';
import { msg, t } from '../lib/i18n.js';

const finalizeLog = getLogger('finalize');

const modEntrySchema = z.object({ name: z.string().min(1), enabled: z.boolean() });

/**
 * Game modes. The "+ mods" pair say which base a custom mod set sits on; a save
 * draft adopts one from its own header rather than enforcing a bundled set.
 */
const GAME_MODE_VALUES = z.enum([
  'vanilla',
  'space_age',
  'space_age_no_quality',
  'modded',
  'modded_vanilla',
  'modded_space_age',
]);

const createSchema = z.object({
  name: nameSchema,
  // Empty or left out: no subdomain, so no DNS record.
  subdomain: z.string().max(63).optional(),
  maxPlayers: z.number().int().min(0).max(500).optional(),
  description: descriptionSchema.optional(),
  saveName: saveNameSchema.optional(),
  generateNewSave: z.boolean().optional(),
  factorioTag: z.string().max(128).optional(),
  autoRestart: z.boolean().optional(),
  dnsEnabled: z.boolean().optional(),
  gameMode: GAME_MODE_VALUES.optional(),
  mods: z.array(modEntrySchema).optional(),
  // Initial map generation: raw settings, or a template id to copy settings from.
  mapGen: z.record(z.string(), z.unknown()).optional(),
  mapGenTemplateId: z.string().min(1).optional(),
  // The Server Template it uses; the default one when left out.
  templateId: z.string().min(1).optional(),
});

const updateSchema = z.object({
  name: nameSchema.optional(),
  // Empty removes the subdomain and its DNS record.
  subdomain: z.string().max(63).optional(),
  maxPlayers: z.number().int().min(0).max(500).optional(),
  description: descriptionSchema.optional(),
  saveName: z.never({ errorMap: () => ({ message: t('saves.errors.use_restore') }) }).optional(),
  generateNewSave: z.boolean().optional(),
  factorioTag: z.string().max(128).optional(),
  autoRestart: z.boolean().optional(),
  autoRestartTemplates: z.boolean().optional(),
  autoRestartUpdates: z.boolean().optional(),
  dnsEnabled: z.boolean().optional(),
  gameMode: GAME_MODE_VALUES.optional(),
  backupKeepManual: z.number().int().min(1).max(1000).optional(),
});

// A new-server wizard draft: created lazily when a mode is picked, then PATCHed as
// the user progresses. All fields optional except the source flow.
const draftCreateSchema = z.object({
  source: z.enum(['generate', 'import', 'save']),
  name: z.string().max(100).optional(),
  subdomain: z.string().max(63).optional(),
  maxPlayers: z.number().int().min(0).max(500).optional(),
  description: descriptionSchema.optional(),
  factorioTag: z.string().max(128).optional(),
  gameMode: GAME_MODE_VALUES.optional(),
  mapGen: z.record(z.string(), z.unknown()).optional(),
  mods: z.array(modEntrySchema).optional(),
});

const draftPatchSchema = z.object({
  step: z.string().max(50).optional(),
  flow: z.enum(['quick', 'import', 'custom']).optional(),
  source: z.enum(['generate', 'import', 'save']).optional(),
  name: z.string().max(100).optional(),
  subdomain: z.string().max(63).optional(),
  maxPlayers: z.number().int().min(0).max(500).optional(),
  description: descriptionSchema.optional(),
  factorioTag: z.string().max(128).optional(),
  gameMode: GAME_MODE_VALUES.optional(),
  mapGen: z.record(z.string(), z.unknown()).optional(),
  mapSettings: z.record(z.string(), z.unknown()).nullable().optional(),
  mods: z.array(modEntrySchema).optional(),
  exchangeString: z.string().max(200000).optional(),
  decodedString: z.string().max(200000).optional(),
  mapGenEdited: z.boolean().optional(),
  saveStaged: z.boolean().optional(),
  saveFileName: z.string().max(300).optional(),
  chosenTemplateId: z.string().min(1).max(100).nullable().optional(),
});


/** Draft response: the list-facing DTO plus the full resume state for the wizard. */
function draftBody(row: ServerRow): { draft: ReturnType<typeof toDraftDto>; state: DraftState } {
  let state: DraftState = { source: 'generate' };
  try {
    if (row.draft_state_json) state = JSON.parse(row.draft_state_json) as DraftState;
  } catch {
    /* corrupt state — fall back to a generate draft */
  }
  return { draft: toDraftDto(row), state };
}

export function serversRouter(ctx: AppContext): Router {
  const r = Router();
  const { manager, mods } = ctx;

  r.param('id', (_req, res, next, id: string) => {
    if (res.locals?.apiKey && manager.get(id).lifecycle !== 'active') throw new NotFoundError(msg('things.server'));
    next();
  });
  // Save files can be large; cap at 1 GiB and buffer in memory (single-host tool).
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 * 1024 } });
  // A timeline export can be many saves, so it goes to a file instead, with no cap.
  const bigUpload = multer({ dest: path.join(config.dataDir, 'tmp', 'uploads') });

  // The last play time read, unless the server's save has changed since.
  const currentPlayTime = (id: string) => {
    const time = getPlayTime(ctx.db, id);
    if (!time) return null;
    let world: { name: string; file: string } | null = null;
    try {
      world = manager.currentWorld(id);
    } catch {
      return null;
    }
    return playTimeFits(time, world) ? { seconds: time.seconds, at: time.at } : null;
  };

  // Who can find and join it. One server's damaged config doesn't fail the list.
  const accessOf = (id: string) => {
    try {
      return manager.access(id);
    } catch {
      return undefined;
    }
  };

  const dtoOf = (row: Parameters<typeof toDto>[0]) =>
    toDto(row, manager.connectHost(row), ctx.docker.imageFor(row), {
      // Credentials are a single global setting now; the same flag applies to every server.
      hasFactorioCredentials: factorioAccountConfigured(getFactorioAccount(ctx.db)),
      hasWorld: !!serverFiles.latestSaveName(row.id),
      templateName: row.applied_modpack_id ? (ctx.modpacksRepo.getById(row.applied_modpack_id)?.name ?? null) : null,
      folder: path.join(getHostServersDir(), row.id),
      playTime: currentPlayTime(row.id),
      playing: manager.playing(row.id),
      diskBytes: serverFiles.diskUsage(row.id),
      access: accessOf(row.id),
    });

  // ---- CRUD ----

  r.get(
    '/',
    asyncHandler(async (_req, res) => {
      res.json({ servers: manager.list().map(dtoOf) });
    }),
  );

  r.post(
    '/',
    asyncHandler(async (req, res) => {
      const { mapGenTemplateId, templateId, ...input } = parse(createSchema, req.body);
      const defaults = getGlobalDefaults(ctx.db);
      const template = ctx.modpacks.requirePublished(templateId ?? defaults.modpackId);
      // Map generation: an explicit preset/settings wins; otherwise the template's default
      // World Gen Preset (creation-time snapshot), or the built-in Default.
      if (mapGenTemplateId) Object.assign(input, ctx.mapGenTemplates.worldOf(mapGenTemplateId));
      else if (!input.mapGen) {
        const preset = template.default_preset_id ?? ctx.mapGenTemplates.list().find((t) => t.builtin && t.name === 'Default')?.id;
        try {
          if (preset) Object.assign(input, ctx.mapGenTemplates.worldOf(preset));
        } catch {
          /* the preset was deleted — the game's defaults apply */
        }
      }
      await ctx.packMods.ensure(template.id);
      const { id } = await manager.create(input);
      await ctx.modpacks.apply(template.id, id);
      const row = manager.get(id);
      res.status(201).json({ server: dtoOf(row) });
    }),
  );

  // ---- New-server wizard drafts (must precede '/:id' so '/draft' isn't captured) ----

  r.post(
    '/draft',
    asyncHandler(async (req, res) => {
      const input = parse(draftCreateSchema, req.body);
      res.status(201).json(draftBody(await manager.createDraft(input)));
    }),
  );

  r.get(
    '/draft',
    asyncHandler(async (_req, res) => {
      res.json({ drafts: manager.listDrafts().map(toDraftDto) });
    }),
  );

  r.get(
    '/draft/:id',
    asyncHandler(async (req, res) => {
      res.json(draftBody(manager.getDraft(req.params.id)));
    }),
  );

  r.patch(
    '/draft/:id',
    asyncHandler(async (req, res) => {
      const patch = parse(draftPatchSchema, req.body);
      res.json(draftBody(await manager.updateDraft(req.params.id, patch)));
    }),
  );

  r.delete(
    '/draft/:id',
    asyncHandler(async (req, res) => {
      const draft = manager.listDrafts().find((d) => d.id === req.params.id);
      const imported = draft && draftBody(draft).state.importTemplateId;
      ctx.newServerTests.clear(req.params.id);
      manager.discardDraft(req.params.id);
      // A template made from this draft's save goes with it, unless something uses it by now.
      if (imported) ctx.modpacks.deleteIfUnused(imported);
      res.status(204).end();
    }),
  );

  // Finalize = turn the draft into a real server, with the tested world if there is one.
  r.post(
    '/draft/:id/finalize',
    asyncHandler(async (req, res) => {
      const draft = manager.getDraft(req.params.id); // 404 unless a draft
      ctx.modpacks.requirePublished(draft.applied_modpack_id);
      const { start } = parse(z.object({ start: z.boolean().optional() }), req.body ?? {});
      // A passed test still counts if creating fails; any other ends here.
      if (!ctx.newServerTests.passed(req.params.id)) ctx.newServerTests.clear(req.params.id);
      const row = await manager.finalize(req.params.id);
      ctx.newServerTests.clear(row.id);
      ctx.modpacks.linkNew(row.id);
      let started = false;
      if (start) {
        try {
          await manager.start(row.id);
          started = true;
        } catch (err) {
          finalizeLog.warn(`auto-start failed for ${row.id}`, { error: err });
        }
      }
      res.status(201).json({ server: dtoOf(manager.get(row.id)), started });
    }),
  );

  // The same test as a template draft's, with the world this server will have.
  mountTestRoutes(r, '/draft/:id/test', ctx.newServerTests, (id) => !!manager.getDraft(id).applied_modpack_id);

  // The old Test & Create stream, replaced by the test routes above and finalize.
  r.get(
    '/draft/:id/test-create',
    asyncHandler(async () => {
      throw new AppError(t('servers.errors.test_create_gone'), 410, 'GONE');
    }),
  );

  // The Server Template a new server will use.
  r.put(
    '/draft/:id/template',
    asyncHandler(async (req, res) => {
      const draft = manager.getDraft(req.params.id);
      const { templateId } = parse(z.object({ templateId: z.string().min(1) }), req.body);
      await ctx.modpacks.useForDraft(templateId, draft.id);
      if (draft.applied_modpack_id !== templateId) manager.dropTestedWorld(draft.id);
      await manager.updateDraft(draft.id, { templateId, chosenTemplateId: null });
      res.json({ ...draftBody(manager.getDraft(draft.id)), missing: manager.draftMissingMods(draft.id) });
    }),
  );

  // Bring a server from elsewhere: a published template made from the uploaded save. Its mods
  // download in the background; any that can't be found are left out, and the draft is told.
  r.post(
    '/draft/:id/import',
    asyncHandler(async (req, res) => {
      const draft = manager.getDraft(req.params.id);
      if (!serverFiles.saveExists(draft.id, draft.save_name)) throw new ValidationError(t('saves.errors.upload_first'));
      const { name } = parse(z.object({ name: nameSchema }), req.body);
      const { templateId } = await importTemplateFromSave(
        { modpacks: ctx.modpacks, packs: ctx.modpacksRepo, packMods: ctx.packMods, updateDraft: (id, patch) => manager.updateDraft(id, patch), importOf: (id) => draftBody(manager.getDraft(id)).state.importTemplateId },
        draft.id,
        serverFiles.savePath(draft.id, draft.save_name),
        name,
      );
      res.status(202).json({ templateId });
    }),
  );

  r.post(
    '/draft/:id/save',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const draft = manager.getDraft(req.params.id); // 404 unless a draft
      if (!req.file) throw new ValidationError(t('errors.no_file'));
      const filename = (req.body?.name as string) || req.file.originalname || 'save.zip';
      const imported = draftBody(draft).state.importTemplateId;
      const staged = await manager.stageDraftSave(req.params.id, req.file.buffer, filename);
      // Another save starts the import over; the template made from the last one goes, unless something uses it by now.
      if (imported) ctx.modpacks.deleteIfUnused(imported);
      res.status(201).json(staged);
    }),
  );

  // Pull a save's map exchange string for a new server's world settings. The save isn't kept.
  r.post(
    '/draft/:id/exchange-from-save',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      manager.getDraft(req.params.id);
      if (!req.file) throw new ValidationError(t('errors.no_file'));
      res.json({ exchangeString: await manager.exchangeStringFromSave(req.params.id, req.file.buffer) });
    }),
  );

  r.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      res.json({ server: dtoOf(row) });
    }),
  );

  r.patch(
    '/:id',
    asyncHandler(async (req, res) => {
      const input = parse(updateSchema, req.body);
      const row = await manager.update(req.params.id, input);
      res.json({ server: dtoOf(row) });
    }),
  );

  r.delete(
    '/:id',
    asyncHandler(async (req, res) => {
      await manager.delete(req.params.id);
      res.status(204).end();
    }),
  );

  // ---- Lifecycle ----

  r.get('/:id/events', (req, res) => {
    manager.get(req.params.id);
    res.json({ events: serverEvents(ctx.db, req.params.id) });
  });

  r.get('/:id/template-change', asyncHandler(async (req, res) => {
    const { templateId } = parse(z.object({ templateId: z.string().min(1) }), req.query);
    res.json(await ctx.templateChange(req.params.id, templateId));
  }));

  r.delete('/:id/world-warning', (req, res) => {
    manager.dismissWorldWarning(req.params.id);
    res.status(204).end();
  });

  r.post(
    '/:id/start',
    asyncHandler(async (req, res) => {
      await manager.start(req.params.id);
      res.json({ ok: true });
    }),
  );

  r.post(
    '/:id/stop',
    asyncHandler(async (req, res) => {
      await manager.stop(req.params.id);
      res.json({ ok: true });
    }),
  );

  r.post(
    '/:id/restart',
    asyncHandler(async (req, res) => {
      await manager.restart(req.params.id);
      res.json({ ok: true });
    }),
  );

  r.get(
    '/:id/status',
    asyncHandler(async (req, res) => {
      res.json(await manager.status(req.params.id));
    }),
  );

  r.get(
    '/:id/logs',
    asyncHandler(async (req, res) => {
      manager.get(req.params.id); // 404 if unknown
      const tail = Math.min(Number(req.query.tail) || 200, 2000);
      const logs = await ctx.docker.logs(req.params.id, tail);
      res.json({ logs });
    }),
  );

  const sendContainerLogs = (disposition: 'inline' | 'attachment') =>
    asyncHandler(async (req, res) => {
      const { id } = manager.get(req.params.id);
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once('close', cancel);
      try {
        // Docker has no byte count for the demultiplexed text. HEAD checks
        // availability with zero lines, including for stopped containers.
        const logs = await ctx.docker.openLogDownload(id, controller.signal, req.method === 'HEAD' ? 0 : 'all');
        if (disposition === 'inline') {
          res.type('text/plain').set({
            'Content-Disposition': 'inline',
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          });
        } else {
          res.attachment(`factorio-${id}-logs.txt`).set('Cache-Control', 'no-store');
        }
        await pipeline(logs, res, { signal: controller.signal });
      } catch (error) {
        // A failed or cancelled transfer has already closed the response.
        if (!res.destroyed) throw error;
      } finally {
        res.off('close', cancel);
      }
    });
  r.get('/:id/logs/active', sendContainerLogs('inline'));
  r.get('/:id/logs/download', sendContainerLogs('attachment'));

  // Live container logs (SSE): scrollback then follow. Events: log | ended.
  r.get(
    '/:id/logs/stream',
    asyncHandler(async (req, res) => {
      manager.get(req.params.id); // 404 if unknown
      const tail = Math.min(Number(req.query.tail) || 1000, 5000);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const send = (event: string, data: unknown) =>
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
      let closed = false;
      let stop = () => {};
      req.on('close', () => {
        closed = true;
        stop();
        clearInterval(heartbeat);
        res.end();
      });
      try {
        stop = await ctx.docker.followLogs(req.params.id, {
          tail,
          onLine: (line) => !closed && send('log', { line }),
          onEnd: () => !closed && send('ended', {}),
        });
        if (closed) stop();
      } catch {
        send('log', { line: t('servers.no_logs_yet') });
        send('ended', {});
      }
    }),
  );

  // ---- Advanced server settings (full server-settings.json body) ----

  r.get(
    '/:id/settings',
    asyncHandler(async (req, res) => {
      res.json(manager.getSettings(req.params.id));
    }),
  );

  r.put(
    '/:id/settings',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ settings: z.record(z.string(), z.unknown()) }), req.body);
      const problem = settingsProblem(body.settings);
      if (problem) throw new ValidationError(problem);
      res.json(await manager.updateSettings(req.params.id, body.settings));
    }),
  );
  r.patch(
    '/:id/settings',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({
        settings: z.record(z.string(), z.unknown()),
        fields: z.array(z.string()),
      }), req.body);
      const problem = settingsProblem(body.settings, body.fields);
      if (problem) throw new ValidationError(problem);
      res.json(await manager.updateSettings(req.params.id, body.settings, body.fields));
    }),
  );

  // Reset one cascading setting back to inheriting the global default.
  r.post(
    '/:id/settings/reset',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ setting: z.string().min(1) }), req.body);
      res.json({ server: dtoOf(manager.resetSetting(req.params.id, body.setting)) });
    }),
  );

  // ---- Map generation (new-save settings) ----

  r.get(
    '/:id/mapgen',
    asyncHandler(async (req, res) => {
      res.json(manager.getMapGen(req.params.id));
    }),
  );

  r.put(
    '/:id/mapgen',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          mapGen: z.record(z.string(), z.unknown()),
          mapSettings: z.record(z.string(), z.unknown()).nullable().optional(),
        }),
        req.body,
      );
      res.json(await manager.updateMapGen(req.params.id, body));
    }),
  );

  // Decode a map exchange string into JSON (Factorio's own parser, one-shot).
  r.post(
    '/:id/mapgen/import',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ exchangeString: z.string().min(6).max(200000) }), req.body);
      res.json(await manager.importExchangeString(req.params.id, body.exchangeString));
    }),
  );

  // Default map-gen for the server's mods (dynamic control set for Modded servers).
  r.post(
    '/:id/mapgen/baseline',
    asyncHandler(async (req, res) => {
      res.json(await manager.mapGenBaseline(req.params.id));
    }),
  );

  // Encode the given (or saved) settings into a shareable exchange string (on-demand).
  r.post(
    '/:id/mapgen/export',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ mapGen: z.record(z.string(), z.unknown()).optional() }), req.body ?? {});
      res.json({ exchangeString: await manager.exportExchangeString(req.params.id, body.mapGen) });
    }),
  );

  // Previews are drawn with a template's mods now (POST /modpacks/:id/preview).
  r.post('/:id/mapgen/preview', () => {
    throw new AppError(t('worldgen.errors.server_preview_gone'), 410, 'GONE');
  });

  // ---- Players: who has joined, kicking and banning. Admins and the whitelist change through their own lists below. ----

  const reasoned = z.object({ name: onePlayerSchema, reason: reasonSchema });

  // ---- World page ----

  r.get('/:id/world', asyncHandler(async (req, res) => void res.json(ctx.worldMaps.view(req.params.id))));
  r.post('/:id/world/refresh', asyncHandler(async (req, res) => void res.json(ctx.worldMaps.refresh(req.params.id))));
  r.get('/:id/world/tiles/:name', asyncHandler(async (req, res) => {
    const file = ctx.worldMaps.tilePath(req.params.id, req.params.name);
    if (!file) throw new NotFoundError(msg('things.map_picture'));
    // Named by what it shows, so it never changes.
    res.set('Cache-Control', 'private, max-age=31536000, immutable').type('png').sendFile(file, { dotfiles: 'allow' });
  }));

  r.get('/:id/players', asyncHandler(async (req, res) => void res.json(await ctx.players.get(req.params.id))));

  r.post(
    '/:id/players/kick',
    asyncHandler(async (req, res) => {
      const { name, reason } = parse(reasoned, req.body);
      await ctx.players.kick(req.params.id, name, reason);
      res.status(204).end();
    }),
  );

  r.post(
    '/:id/players/ban',
    asyncHandler(async (req, res) => {
      const { name, reason } = parse(reasoned, req.body);
      await ctx.bans.ban(req.params.id, name, reason);
      res.status(204).end();
    }),
  );

  r.post(
    '/:id/players/unban',
    asyncHandler(async (req, res) => {
      const { name } = parse(z.object({ name: playerNameSchema.min(1) }), req.body);
      await ctx.bans.unban(req.params.id, name);
      res.status(204).end();
    }),
  );

  // ---- Per-server player whitelist ----

  r.get(
    '/:id/whitelist',
    asyncHandler(async (req, res) => {
      res.json({ whitelist: manager.getServerWhitelist(req.params.id), ...manager.listInheritance(req.params.id, 'whitelist') });
    }),
  );

  r.put(
    '/:id/whitelist',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ whitelist: z.array(playerNameSchema).optional(), inherit: z.boolean().optional() }).refine((b) => b.whitelist || b.inherit !== undefined, t('players.errors.whitelist_list')), req.body);
      const { names, live } = await manager.setServerWhitelist(req.params.id, body.whitelist, body.inherit);
      res.json({ whitelist: names, live });
    }),
  );

  // ---- Per-server admin list ----

  r.get(
    '/:id/adminlist',
    asyncHandler(async (req, res) => {
      res.json({ adminlist: manager.getServerAdminlist(req.params.id), ...manager.listInheritance(req.params.id, 'adminlist') });
    }),
  );

  r.put(
    '/:id/adminlist',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ adminlist: z.array(playerNameSchema).optional(), inherit: z.boolean().optional() }).refine((b) => b.adminlist || b.inherit !== undefined, t('players.errors.admin_list')), req.body);
      const { names, live } = await manager.setServerAdminlist(req.params.id, body.adminlist, body.inherit);
      res.json({ adminlist: names, live });
    }),
  );

  // ---- Per-server ban list: the bans made on this server, in FSM or in the game. ----

  /** Bans made in the game can have no reason; `setOwn` asks for one on any new ban. */
  const ownBans = z.array(z.object({ name: playerNameSchema.min(1), reason: reasonSchema.nullable() })).max(10_000);

  r.get(
    '/:id/banlist',
    asyncHandler(async (req, res) => {
      manager.get(req.params.id);
      const inherit = ctx.bans.inherits(req.params.id);
      const offered = ctx.bans.offered(req.params.id).map(({ name, reason }) => ({ name, reason }));
      res.json({ banlist: ctx.bans.own(req.params.id), inherit, inherited: inherit ? offered : [], ignored: inherit ? [] : offered });
    }),
  );

  r.put(
    '/:id/banlist',
    asyncHandler(async (req, res) => {
      const { banlist, was, inherit } = parse(
        z.object({ banlist: ownBans.optional(), was: ownBans.optional(), inherit: z.boolean().optional() })
          .refine((b) => b.banlist || b.inherit !== undefined, t('players.errors.ban_list')),
        req.body,
      );
      const before = new Set((was ?? ctx.bans.own(req.params.id)).map((b) => b.name.toLowerCase()));
      // A new name has to be one Factorio's command takes.
      for (const b of banlist ?? []) if (!before.has(b.name.toLowerCase())) parse(onePlayerSchema, b.name);
      res.json({ banlist: await ctx.bans.setOwn(req.params.id, banlist, was, inherit) });
    }),
  );

  // The older restore routes stay for API clients, done the new way (see POST /:id/restore).
  // `reason` becomes the new branch's note; their other fields (keepFork, preRestoreSaveName,
  // the review fields) no longer change anything: the world left is always kept, and forks follow
  // the timeline's rules.
  const legacyRestore = z.object({ reason: z.string().trim().max(1000).optional() }).passthrough();
  const legacyReason = (body: { reason?: string }) => body.reason || t('saves.restored_by_api');
  const historyId = z.number().int().positive().safe();
  const historyRouteId = (value: string) => parse(historyId, Number(value));

  r.get(
    '/:id/history',
    asyncHandler(async (req, res) => {
      res.json(manager.history(req.params.id));
    }),
  );

  r.get(
    '/:id/history/:serial/download',
    asyncHandler(async (req, res) => {
      const serial = historyRouteId(req.params.serial);
      res.download(manager.checkpointDownload(req.params.id, serial), `autosave-${serial}.zip`);
    }),
  );

  r.post(
    '/:id/history/:serial/restore',
    asyncHandler(async (req, res) => {
      const body = parse(legacyRestore, req.body ?? {});
      await manager.restorePoint(req.params.id, { serial: historyRouteId(req.params.serial) }, { reason: legacyReason(body) });
      res.json(manager.history(req.params.id));
    }),
  );

  // Holds were released one by one when restores asked about forks. Branches are deleted whole now.
  const holdsGone = asyncHandler(async () => {
    throw new AppError(t('saves.errors.holds_gone'), 410, 'GONE');
  });
  r.delete('/:id/history/:serial/holds/:runId', holdsGone);
  r.delete('/:id/history/runs/:runId/holds', holdsGone);

  // ---- Restore points ----

  r.get(
    '/:id/restore-points',
    asyncHandler(async (req, res) => {
      manager.fixSaveNamesIfIdle(req.params.id);
      res.json(manager.restorePointsView(req.params.id));
    }),
  );

  const pointRef = z.union([
    z.object({ serial: z.number().int().positive() }),
    z.object({ save: saveNameSchema }),
    // Old backups are saves now: answered with 410.
    z.object({ backup: saveNameSchema }),
  ]);

  // Restore any point: an autosave or a save. `expected` is the tree and run the Saves tab
  // showed as current, so a restore based on an old view is refused.
  r.post(
    '/:id/restore',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({
        point: pointRef,
        // Why: it becomes the new run's note, and History says it.
        reason: z.string().trim().min(1, t('saves.errors.say_why_restore')).max(1000),
        expected: z.object({ tree: z.number().int(), run: z.number().int() }).optional(),
      }), req.body);
      if ('backup' in body.point) throw new AppError(t('saves.errors.backups_gone'), 410, 'GONE');
      const result = await manager.restorePoint(req.params.id, body.point, { expected: body.expected, reason: body.reason });
      res.json({ ...result, view: manager.restorePointsView(req.params.id) });
    }),
  );

  r.post(
    '/:id/restore/undo',
    asyncHandler(async (req, res) => {
      const result = await manager.undoRestore(req.params.id);
      res.json({ ...result, view: manager.restorePointsView(req.params.id) });
    }),
  );

  // An upload becomes a restore point in a tree of its own; `switch` plays it straight away.
  r.post(
    '/:id/restore-points/upload',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      if (!req.file) throw new ValidationError(t('errors.no_file'));
      const rawName = (req.body?.name as string) || req.file.originalname;
      const switchTo = req.body?.switch === 'true';
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (switchTo && !reason) throw new ValidationError(t('saves.errors.say_why'));
      const result = await manager.uploadPoint(row.id, rawName, req.file.buffer, switchTo, reason);
      res.status(201).json({ ...result, view: manager.restorePointsView(row.id) });
    }),
  );

  r.post(
    '/:id/restore-points/new-world',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ name: nameSchema }), req.body);
      const result = await manager.newWorldTree(req.params.id, body.name);
      res.status(201).json({ ...result, view: manager.restorePointsView(req.params.id) });
    }),
  );

  // Pin an autosave so it never ages out, or unpin it.
  r.put(
    '/:id/history/:serial/pinned',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ pinned: z.boolean() }), req.body);
      manager.pinAutosave(req.params.id, Number(req.params.serial), body.pinned);
      res.json(manager.restorePointsView(req.params.id));
    }),
  );

  r.patch(
    '/:id/restore-points/:name',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ note: descriptionSchema.optional(), name: saveNameSchema.optional() }), req.body);
      let name = sanitizeName(req.params.name);
      if (body.note !== undefined) manager.setPointNote(req.params.id, name, body.note.trim());
      if (body.name !== undefined) name = manager.renameSave(req.params.id, name, body.name).name;
      res.json(manager.restorePointsView(req.params.id));
    }),
  );

  r.patch(
    '/:id/runs/:runId',
    asyncHandler(async (req, res) => {
      // An empty name puts back what it shows by default ("Start", "Restored from …").
      const body = parse(z.object({ note: descriptionSchema.optional(), name: z.string().max(100).optional() }), req.body);
      manager.setRun(req.params.id, Number(req.params.runId), body);
      res.json(manager.restorePointsView(req.params.id));
    }),
  );

  r.get(
    '/:id/runs/:runId/delete-summary',
    asyncHandler(async (req, res) => {
      res.json(manager.branchSummary(req.params.id, Number(req.params.runId)));
    }),
  );

  r.delete(
    '/:id/runs/:runId',
    asyncHandler(async (req, res) => {
      const summary = manager.deleteBranch(req.params.id, Number(req.params.runId));
      res.json({ summary, view: manager.restorePointsView(req.params.id) });
    }),
  );

  // Prune the current world to the branch being played: every other run, and the autosaves
  // and points each earlier run made after the point the next one went back to. `plan` is the
  // `prune.plan` the Saves tab showed; when the saves changed since, it answers 409.
  r.post(
    '/:id/keep-only-this-branch',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ plan: z.string().max(64).optional() }), req.body ?? {});
      const summary = await manager.keepOnlyThisBranch(req.params.id, body.plan);
      res.json({ summary, view: manager.restorePointsView(req.params.id) });
    }),
  );

  r.patch(
    '/:id/trees/:treeId',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ name: nameSchema.optional(), note: descriptionSchema.optional() }), req.body);
      manager.setTree(req.params.id, Number(req.params.treeId), body);
      res.json(manager.restorePointsView(req.params.id));
    }),
  );

  r.get(
    '/:id/trees/:treeId/delete-summary',
    asyncHandler(async (req, res) => {
      res.json(manager.treeSummary(req.params.id, Number(req.params.treeId)));
    }),
  );

  r.delete(
    '/:id/trees/:treeId',
    asyncHandler(async (req, res) => {
      const summary = manager.deleteTree(req.params.id, Number(req.params.treeId));
      res.json({ summary, view: manager.restorePointsView(req.params.id) });
    }),
  );

  // A timeline as one zip: its saves, its kept autosaves and a timeline.json describing them.
  r.get(
    '/:id/trees/:treeId/export',
    asyncHandler(async (req, res) => {
      const { filename, manifest, files } = await manager.timelineExport(req.params.id, Number(req.params.treeId));
      res.attachment(filename);
      res.type('application/zip');
      writeBundle(res, manifest, files);
    }),
  );

  // Add a timeline from an export, beside the others. The server keeps playing what it plays.
  r.post(
    '/:id/trees/import',
    bigUpload.single('file'),
    asyncHandler(async (req, res) => {
      if (!req.file) throw new ValidationError(t('errors.no_file'));
      try {
        const result = await manager.importTimeline(req.params.id, req.file.path);
        res.status(201).json({ ...result, view: manager.restorePointsView(req.params.id) });
      } finally {
        fs.rmSync(req.file.path, { force: true });
      }
    }),
  );

  // ---- Saves ----

  r.get(
    '/:id/saves',
    asyncHandler(async (req, res) => {
      manager.fixSaveNamesIfIdle(req.params.id);
      res.json(manager.listSaves(req.params.id));
    }),
  );

  r.post(
    '/:id/saves',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      if (!req.file) throw new ValidationError(t('errors.no_file'));
      const rawName = (req.body?.name as string) || req.file.originalname;
      // As POST /:id/restore-points/upload, kept for later: a timeline of its own.
      await manager.uploadPoint(row.id, rawName, req.file.buffer, false);
      res.status(201).json(manager.listSaves(row.id));
    }),
  );

  r.post(
    '/:id/saves/create',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ name: nameSchema }), req.body);
      const result = await manager.createSave(req.params.id, body.name);
      res.status(201).json({ ...result, ...manager.listSaves(req.params.id) });
    }),
  );

  // A fresh world from the server's map settings and seed; `start` starts the server on it.
  r.post(
    '/:id/saves/new-world',
    asyncHandler(async (req, res) => {
      // As POST /:id/restore-points/new-world: the server always plays it, as a timeline of its own.
      const body = parse(z.object({ name: nameSchema }).passthrough(), req.body);
      const result = await manager.newWorldTree(req.params.id, body.name);
      res.status(201).json({ ...result, ...manager.listSaves(req.params.id) });
    }),
  );

  r.post(
    '/:id/saves/capture',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ name: nameSchema }), req.body);
      const result = await manager.captureSave(req.params.id, body.name);
      res.status(201).json({ ...result, ...manager.listSaves(req.params.id) });
    }),
  );

  r.get(
    '/:id/saves/:name/download',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      const name = sanitizeName(req.params.name);
      const file = serverFiles.savePath(row.id, name);
      if (!fs.existsSync(file)) throw new NotFoundError(msg('things.save', { name }));
      // Streamed, so a large save isn't read into memory.
      res.download(file, `${name}.zip`, { headers: { 'Content-Type': 'application/zip' } });
    }),
  );

  r.post(
    '/:id/saves/:name/restore',
    asyncHandler(async (req, res) => {
      const name = sanitizeName(req.params.name);
      const body = parse(legacyRestore, req.body ?? {});
      await manager.restorePoint(req.params.id, { save: name }, { reason: legacyReason(body) });
      res.json({ server: dtoOf(manager.get(req.params.id)) });
    }),
  );

  r.delete(
    '/:id/saves/:name',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      const name = sanitizeName(req.params.name);
      manager.deleteSave(row.id, name);
      res.status(204).end();
    }),
  );

  // ---- Backups ----
  // Old backups are ordinary saves now, each a timeline of its own. Backing up is Save now;
  // the rest answer 410 and point to the saves routes.

  r.post(
    '/:id/backups',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ saveName: saveNameSchema.optional() }), req.body ?? {});
      const name = body.saveName ?? `saved-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`;
      const result = await manager.captureSave(req.params.id, name);
      res.status(201).json({ ...result, ...manager.listSaves(req.params.id) });
    }),
  );

  const backupsGone = asyncHandler(async () => {
    throw new AppError(t('saves.errors.backups_gone'), 410, 'GONE');
  });
  r.get('/:id/backups', backupsGone);
  r.get('/:id/backups/:name/download', backupsGone);
  r.post('/:id/backups/:name/restore', backupsGone);
  r.delete('/:id/backups/:name', backupsGone);

  // ---- Image updates ----
  // Servers update through their Server Template now; the old per-server routes answer 410.

  const imageUpdateGone = asyncHandler(async () => {
    throw new AppError(t('servers.errors.image_update_gone'), 410, 'GONE');
  });
  r.post('/:id/image-update/check', imageUpdateGone);
  r.post('/:id/image-update/apply', imageUpdateGone);
  r.get('/:id/image-update/schedule', imageUpdateGone);
  r.put('/:id/image-update/schedule', imageUpdateGone);

  // ---- Mods ----

  r.get(
    '/:id/mods',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      res.json({ mods: mods.getModList(row.id) });
    }),
  );

  /**
   * Same check `start` enforces. Never fails the request — an image that isn't
   * pulled yet can't be inspected, and that is not a reason to break the mods UI.
   */
  const modProblems = async (id: string) => {
    try {
      return await manager.modProblems(id);
    } catch {
      return [];
    }
  };

  r.get(
    '/:id/mods/problems',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      res.json({ problems: await modProblems(row.id) });
    }),
  );

  // A server's mods come from its Server Template, and are changed there.

  // ---- RCON ----

  r.post(
    '/:id/rcon',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      const body = parse(z.object({ command: z.string().min(1).max(2000) }), req.body);
      const response = await ctx.rcon.send(row, body.command);
      res.json({ response });
    }),
  );

  return r;
}

