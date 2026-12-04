import path from 'node:path';
import { getHostServersDir } from '../config.js';
import { getPlayTime, playTimeFits } from '../jobs/playTime.js';
import { Router } from 'express';
import { pipeline } from 'node:stream/promises';
import multer from 'multer';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { toDto, toDraftDto, type DraftState, type ServerRow } from '../db/models.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import { sanitizeName } from '../services/serverFiles.js';
import { serverFiles } from '../services/serverFiles.js';
import { getFactorioAccount, factorioAccountConfigured } from '../services/factorioAccount.js';
import { getGlobalDefaults } from '../services/globalDefaults.js';
import { getLogger } from '../lib/logger.js';
import { hasSubdomain } from '../services/dnsSettings.js';
import { readSaveHeader } from '../services/saveInspect.js';
import { compareVersions } from '../services/modCompat.js';

const createLog = getLogger('create');
const finalizeLog = getLogger('finalize');
const log = getLogger('draft');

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
  name: z.string().min(1).max(100),
  // Empty or left out: no subdomain, so no DNS record.
  subdomain: z.string().max(63).optional(),
  maxPlayers: z.number().int().min(0).max(500).optional(),
  description: z.string().max(1000).optional(),
  saveName: z.string().max(100).optional(),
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
  name: z.string().min(1).max(100).optional(),
  // Empty removes the subdomain and its DNS record.
  subdomain: z.string().max(63).optional(),
  maxPlayers: z.number().int().min(0).max(500).optional(),
  description: z.string().max(1000).optional(),
  saveName: z.never({ invalid_type_error: 'Use the save restore endpoint to change worlds.' }).optional(),
  generateNewSave: z.boolean().optional(),
  factorioTag: z.string().max(128).optional(),
  autoRestart: z.boolean().optional(),
  autoRestartTemplates: z.boolean().optional(),
  autoRestartUpdates: z.boolean().optional(),
  dnsEnabled: z.boolean().optional(),
  gameMode: GAME_MODE_VALUES.optional(),
  autoBackup: z.boolean().optional(),
  backupIntervalMinutes: z.number().int().min(5).max(10080).optional(),
  backupKeep: z.number().int().min(1).max(1000).optional(),
  backupKeepManual: z.number().int().min(1).max(1000).optional(),
});

// A new-server wizard draft: created lazily when a mode is picked, then PATCHed as
// the user progresses. All fields optional except the source flow.
const draftCreateSchema = z.object({
  source: z.enum(['generate', 'import', 'save']),
  name: z.string().max(100).optional(),
  subdomain: z.string().max(63).optional(),
  maxPlayers: z.number().int().min(0).max(500).optional(),
  description: z.string().max(1000).optional(),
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
  description: z.string().max(1000).optional(),
  factorioTag: z.string().max(128).optional(),
  gameMode: GAME_MODE_VALUES.optional(),
  mapGen: z.record(z.string(), z.unknown()).optional(),
  mapSettings: z.record(z.string(), z.unknown()).nullable().optional(),
  mods: z.array(modEntrySchema).optional(),
  exchangeString: z.string().max(200000).optional(),
  saveStaged: z.boolean().optional(),
  saveFileName: z.string().max(300).optional(),
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ValidationError(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  return result.data;
}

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
    if (res.locals?.apiKey && manager.get(id).lifecycle !== 'active') throw new NotFoundError('Server');
    next();
  });
  // Save files can be large; cap at 1 GiB and buffer in memory (single-host tool).
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 * 1024 } });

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

  const dtoOf = (row: Parameters<typeof toDto>[0]) =>
    toDto(row, manager.connectHost(row), ctx.docker.imageFor(row), {
      // Credentials are a single global setting now; the same flag applies to every server.
      hasFactorioCredentials: factorioAccountConfigured(getFactorioAccount(ctx.db)),
      hasWorld: !!serverFiles.latestSaveName(row.id),
      templateName: row.applied_modpack_id ? (ctx.modpacksRepo.getById(row.applied_modpack_id)?.name ?? null) : null,
      folder: path.join(getHostServersDir(), row.id),
      playTime: currentPlayTime(row.id),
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
      // Map generation: an explicit template/settings wins; otherwise fall back to the
      // global default map template (creation-time snapshot).
      if (mapGenTemplateId) Object.assign(input, ctx.mapGenTemplates.worldOf(mapGenTemplateId));
      else if (!input.mapGen && defaults.mapTemplateId) {
        try {
          Object.assign(input, ctx.mapGenTemplates.worldOf(defaults.mapTemplateId));
        } catch {
          /* template was deleted — ignore */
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
      ctx.newServerTests.clear(req.params.id);
      manager.discardDraft(req.params.id);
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
      ctx.newServerTests.clear(req.params.id);
      const row = await manager.finalize(req.params.id);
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
  r.get('/draft/:id/test', (req, res) => {
    const { applied_modpack_id } = manager.getDraft(req.params.id);
    res.json({ test: applied_modpack_id ? ctx.newServerTests.get(req.params.id) : null });
  });
  r.post('/draft/:id/test', asyncHandler(async (req, res) => {
    await ctx.newServerTests.start(req.params.id);
    res.status(202).json({ test: ctx.newServerTests.get(req.params.id) });
  }));
  r.post('/draft/:id/test/approve', (req, res) => {
    ctx.newServerTests.approve(req.params.id);
    res.status(204).end();
  });
  r.delete('/draft/:id/test', (req, res) => {
    ctx.newServerTests.stop(req.params.id);
    res.status(204).end();
  });

  // The Server Template a new server will use.
  r.put(
    '/draft/:id/template',
    asyncHandler(async (req, res) => {
      const draft = manager.getDraft(req.params.id);
      const { templateId } = parse(z.object({ templateId: z.string().min(1) }), req.body);
      await ctx.modpacks.useForDraft(templateId, draft.id);
      if (draft.applied_modpack_id !== templateId) manager.dropTestedWorld(draft.id);
      await manager.updateDraft(draft.id, { templateId });
      res.json({ ...draftBody(manager.getDraft(draft.id)), missing: manager.draftMissingMods(draft.id) });
    }),
  );

  // Bring a server from elsewhere: a published template made from the uploaded save. Its mods
  // download in the background; any that can't be found are left out, and the draft is told.
  r.post(
    '/draft/:id/import',
    asyncHandler(async (req, res) => {
      const draft = manager.getDraft(req.params.id);
      if (!serverFiles.saveExists(draft.id, draft.save_name)) throw new ValidationError('Upload a save first.');
      const { name } = parse(z.object({ name: z.string().trim().min(1).max(100) }), req.body);
      const savePath = serverFiles.savePath(draft.id, draft.save_name);
      // Stable, unless the save is newer than Stable can open.
      const stable = ctx.modpacksRepo.getBuiltin('base-stable')?.resolved_tag ?? null;
      let saved: string | null = null;
      try {
        saved = readSaveHeader(savePath).gameVersion;
      } catch {
        /* createFromSave says what's wrong with it */
      }
      const tag = saved && stable && compareVersions(saved, stable) > 0 ? 'latest' : 'stable';
      const pack = ctx.modpacks.createFromSave(savePath, name, tag);
      ctx.modpacksRepo.update(pack.id, { published: 1 });
      await manager.updateDraft(draft.id, { importTemplateId: pack.id, importDone: false, importMissing: [], importError: undefined });
      void (async () => {
        try {
          await ctx.packMods.sync(pack.id).catch(() => {});
          const status = await ctx.packMods.status(pack.id);
          const missing = status.mods.filter((m) => ['failed', 'missing', 'canceled'].includes(m.state)).map((m) => m.name);
          if (missing.length > 0) {
            const gone = new Set(missing);
            ctx.modpacksRepo.replaceMods(pack.id, ctx.modpacksRepo.listMods(pack.id)
              .filter((m) => !gone.has(m.name))
              .map((m) => ({ name: m.name, enabled: m.enabled === 1, version: m.version })));
          }
          await ctx.modpacks.useForDraft(pack.id, draft.id);
          await manager.updateDraft(draft.id, { templateId: pack.id, importDone: true, importMissing: missing });
        } catch (err) {
          log.warn(`import for draft ${draft.id} failed`, { error: err });
          await manager.updateDraft(draft.id, { importDone: true, importError: (err as Error).message }).catch(() => {});
        }
      })();
      res.status(202).json({ templateId: pack.id });
    }),
  );

  // A new template with the mods of the save uploaded into a draft.
  r.post(
    '/draft/:id/template-from-save',
    asyncHandler(async (req, res) => {
      const draft = manager.getDraft(req.params.id);
      if (!serverFiles.saveExists(draft.id, draft.save_name)) throw new ValidationError('Upload a save first.');
      const { name } = parse(z.object({ name: z.string().min(1).max(100) }), req.body);
      const pack = ctx.modpacks.createFromSave(serverFiles.savePath(draft.id, draft.save_name), name);
      void ctx.packMods.sync(pack.id).catch(() => {});
      res.status(201).json({ id: pack.id });
    }),
  );

  // Upload a save into a Load-from-save draft; makes it the boot target.
  r.post(
    '/draft/:id/save',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      manager.getDraft(req.params.id); // 404 unless a draft
      if (!req.file) throw new ValidationError('Expected a multipart file field named "file"');
      const filename = (req.body?.name as string) || req.file.originalname || 'save.zip';
      res.status(201).json(await manager.stageDraftSave(req.params.id, req.file.buffer, filename));
    }),
  );

  // Pull a save's map exchange string for a new server's world settings. The save isn't kept.
  r.post(
    '/draft/:id/exchange-from-save',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      manager.getDraft(req.params.id);
      if (!req.file) throw new ValidationError('Expected a multipart file field named "file"');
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

  r.post(
    '/:id/image-update/check',
    asyncHandler(async (req, res) => {
      res.json(await manager.checkImageUpdate(req.params.id));
    }),
  );

  r.post(
    '/:id/image-update/apply',
    asyncHandler(async (req, res) => {
      const { targetId } = parse(z.object({ targetId: z.string().regex(/^sha256:[0-9a-f]{64}$/) }), req.body);
      await manager.applyImageUpdate(req.params.id, targetId);
      res.json({ ok: true });
    }),
  );

  r.get(
    '/:id/image-update/schedule',
    asyncHandler(async (req, res) => {
      res.json(ctx.serverUpdates.get(req.params.id));
    }),
  );

  r.put(
    '/:id/image-update/schedule',
    asyncHandler(async (req, res) => {
      const schedule = parse(z.object({
        enabled: z.boolean(),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        timeZone: z.string().min(1).max(100),
        players: z.enum(['wait', 'skip']),
      }), req.body);
      res.json(ctx.serverUpdates.configure(req.params.id, schedule));
    }),
  );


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
        send('log', { line: "(no container logs yet — this server hasn't run)" });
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
      res.json(await manager.updateSettings(req.params.id, body.settings));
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

  // Render a map preview PNG (current editor settings, or the server's saved ones).
  r.post(
    '/:id/mapgen/preview',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          mapGen: z.record(z.string(), z.unknown()).optional(),
          planet: z.string().max(40).optional(),
          seed: z.number().int().optional(),
          size: z.number().int().min(256).max(2048).optional(),
        }),
        req.body ?? {},
      );
      const png = await manager.previewMap(req.params.id, body);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      res.send(png);
    }),
  );

  // ---- Per-server player whitelist ----

  r.get(
    '/:id/whitelist',
    asyncHandler(async (req, res) => {
      res.json({ whitelist: manager.getServerWhitelist(req.params.id), inherited: manager.inheritedNames(req.params.id, 'whitelist') });
    }),
  );

  r.put(
    '/:id/whitelist',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ whitelist: z.array(z.string().max(100)) }), req.body);
      res.json({ whitelist: await manager.setServerWhitelist(req.params.id, body.whitelist) });
    }),
  );

  // ---- Per-server admin list ----

  r.get(
    '/:id/adminlist',
    asyncHandler(async (req, res) => {
      res.json({ adminlist: manager.getServerAdminlist(req.params.id), inherited: manager.inheritedNames(req.params.id, 'adminlist') });
    }),
  );

  r.put(
    '/:id/adminlist',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ adminlist: z.array(z.string().max(100)) }), req.body);
      res.json({ adminlist: await manager.setServerAdminlist(req.params.id, body.adminlist) });
    }),
  );

  const restoreOptions = z.object({ preRestoreSaveName: z.string().optional() });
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
      const { preRestoreSaveName, ...selection } = parse(restoreOptions.extend({
        retain: z.array(historyId),
        expectedRunId: historyId,
        expectedLatest: historyId.nullable(),
        expectedKeep: z.number().int().nonnegative().safe().optional(),
        expectedEndpointHolds: z.array(z.object({ serial: historyId, holds: z.array(historyId) })).optional(),
      }), req.body);
      res.json(await manager.restoreCheckpoint(req.params.id, historyRouteId(req.params.serial), selection, preRestoreSaveName));
    }),
  );

  r.delete(
    '/:id/history/:serial/holds/:runId',
    asyncHandler(async (req, res) => {
      const review = parse(z.object({
        expectedHolds: z.array(historyId),
        expectedLatest: historyId.nullable(),
        expectedKeep: z.number().int().nonnegative().safe(),
      }), req.body);
      res.json(manager.releaseHistoryHold(req.params.id, historyRouteId(req.params.serial), historyRouteId(req.params.runId), review));
    }),
  );

  // ---- Saves ----

  r.get(
    '/:id/saves',
    asyncHandler(async (req, res) => {
      res.json(manager.listSaves(req.params.id));
    }),
  );

  r.post(
    '/:id/saves',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      if (!req.file) throw new ValidationError('Expected a multipart file field named "file"');
      const rawName = (req.body?.name as string) || req.file.originalname;
      manager.uploadSave(row.id, rawName, req.file.buffer);
      res.status(201).json(manager.listSaves(row.id));
    }),
  );

  r.post(
    '/:id/saves/create',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ name: z.string().min(1).max(100) }), req.body);
      const result = await manager.createSave(req.params.id, body.name);
      res.status(201).json({ ...result, ...manager.listSaves(req.params.id) });
    }),
  );

  r.post(
    '/:id/saves/capture',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ name: z.string().min(1).max(100) }), req.body);
      const result = await manager.captureSave(req.params.id, body.name);
      res.status(201).json({ ...result, ...manager.listSaves(req.params.id) });
    }),
  );

  r.get(
    '/:id/saves/:name/download',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      const name = sanitizeName(req.params.name);
      const buf = serverFiles.readSave(row.id, name);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.zip"`);
      res.send(buf);
    }),
  );

  r.post(
    '/:id/saves/:name/restore',
    asyncHandler(async (req, res) => {
      const name = sanitizeName(req.params.name);
      const body = parse(restoreOptions, req.body ?? {});
      const row = await manager.restoreFromSave(req.params.id, name, body.preRestoreSaveName);
      res.json({ server: dtoOf(row) });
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

  r.get(
    '/:id/backups',
    asyncHandler(async (req, res) => {
      res.json({ backups: manager.listBackups(req.params.id) });
    }),
  );

  r.post(
    '/:id/backups',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ saveName: z.string().max(100).optional() }), req.body ?? {});
      const result = await manager.backupNow(req.params.id, body.saveName);
      res.status(201).json({ ...result, backups: manager.listBackups(req.params.id) });
    }),
  );

  r.get(
    '/:id/backups/:name/download',
    asyncHandler(async (req, res) => {
      manager.get(req.params.id);
      const name = sanitizeName(req.params.name);
      const buf = serverFiles.readBackup(req.params.id, name);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.zip"`);
      res.send(buf);
    }),
  );

  r.post(
    '/:id/backups/:name/restore',
    asyncHandler(async (req, res) => {
      const body = parse(restoreOptions.extend({
        startNow: z.literal(true, { errorMap: () => ({ message: 'Backup restores start the server immediately.' }) }).optional(),
      }), req.body ?? {});
      const source = await manager.restoreBackup(req.params.id, sanitizeName(req.params.name), body.preRestoreSaveName);
      res.json({ restoredTo: source });
    }),
  );

  r.delete(
    '/:id/backups/:name',
    asyncHandler(async (req, res) => {
      manager.deleteBackup(req.params.id, sanitizeName(req.params.name));
      res.status(204).end();
    }),
  );

  // ---- Mods ----

  r.get(
    '/:id/mods',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      res.json({ mods: mods.getModList(row.id) });
    }),
  );

  /** A shared modpack folder is only changed on the modpack itself. */
  const ownMods = (row: { modpack_mounted?: number }) => {
    if (row.modpack_mounted === 1) {
      throw new ValidationError('This server uses a Server Template. Change its mods on the template’s page.');
    }
  };

  r.put(
    '/:id/mods',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      ownMods(row);
      const body = parse(z.object({ mods: z.array(modEntrySchema) }), req.body);
      const result = await mods.applyModList(row, body.mods);
      await manager.maybeAutoRestart(row.id, true);
      // Reported here rather than only at start: this is where the user is standing
      // when they create the problem, and start() refuses on the same list.
      res.json({ mods: mods.getModList(row.id), ...result, problems: await modProblems(row.id) });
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

  r.post(
    '/:id/mods/upload',
    upload.single('file'),
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      ownMods(row);
      if (!req.file) throw new ValidationError('Expected a multipart file field named "file"');
      const result = mods.uploadModZip(row.id, req.file.buffer);
      await manager.maybeAutoRestart(row.id, true);
      res.status(201).json({ ...result, mods: mods.getModList(row.id) });
    }),
  );

  r.post(
    '/:id/mods/deleteAll',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      ownMods(row);
      mods.deleteAllMods(row.id);
      await manager.maybeAutoRestart(row.id, true);
      res.json({ mods: mods.getModList(row.id) });
    }),
  );

  r.post(
    '/:id/mods/update',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      ownMods(row);
      const result = await mods.updateAll(row);
      await manager.maybeAutoRestart(row.id, true);
      res.json({ mods: mods.getModList(row.id), ...result });
    }),
  );

  r.get(
    '/:id/mods/export',
    asyncHandler(async (req, res) => {
      const row = manager.get(req.params.id);
      const manifest = mods.exportManifest(row.id);
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${hasSubdomain(row.subdomain) ? row.subdomain : row.id}-mods.json"`);
      res.send(JSON.stringify(manifest, null, 2));
    }),
  );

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
