import { lastBookmarksCheck } from '../jobs/bookmarks.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getGlobalAdvancedSettings, getGlobalDefaults } from '../services/globalDefaults.js';
import { templateConfigSchema, withoutRemoved } from '../services/templateConfig.js';
import { settingValuesSchema } from '../services/modSettings.js';
import { MAX_NOTE } from '../services/templateDrafts.js';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { mountTestRoutes } from './testRoutes.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { nameSchema, descriptionSchema, factorioTagSchema, parse } from '../lib/schemas.js';
import { msg, t } from '../lib/i18n.js';

const modSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
  version: z.string().nullable().optional(),
});

const baseFields = {
  baseGame: z.enum(['vanilla', 'space_age']).optional(),
  // Also becomes part of a directory name, so it must stay a plain image tag.
  factorioTag: factorioTagSchema.optional(),
};


export function modpacksRouter(ctx: AppContext): Router {
  /** A template with its World Gen Presets: its own, then the built-in ones every template has. */
  const withPresets = (id: string) => ({
    ...modpacks.get(id),
    templates: [...ctx.mapGenTemplates.listFor(id), ...ctx.mapGenTemplates.list().filter((t) => t.builtin)],
  });
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 * 1024 } });
  const { modpacks, packMods } = ctx;
  /** Saving a pack starts its downloads; the page follows them through /downloads. */
  const download = (id: string, opts: { update?: boolean; retry?: boolean; mod?: string } = {}) => void packMods.sync(id, opts).catch(() => {});

  // Whoever opens or changes a draft FSM is updating by itself takes it over.
  r.use('/:id', (req, _res, next) => {
    if (ctx.modpacksRepo.getById(req.params.id)?.auto_draft) ctx.drafts.takeOver(req.params.id);
    next();
  });

  r.get('/', asyncHandler(async (_req, res) => res.json({ modpacks: modpacks.list() })));

  // ---- Settings a template's servers inherit ----

  r.get('/:id/config', (req, res) => {
    res.json({
      config: ctx.drafts.config(req.params.id),
      globals: {
        ...getGlobalDefaults(ctx.db), settings: getGlobalAdvancedSettings(ctx.db),
        whitelist: ctx.manager.getGlobalWhitelist(), adminlist: ctx.manager.getGlobalAdminlist(), banlist: ctx.bans.global(),
      },
    });
  });
  r.put('/:id/config', (req, res) => {
    const config = parse(templateConfigSchema, withoutRemoved(parse(z.object({ config: z.unknown() }), req.body).config));
    res.json({ config: ctx.drafts.setConfig(req.params.id, config) });
  });

  // ---- The startup settings its mods offer, and the values the template sets ----

  r.get('/:id/mod-settings', asyncHandler(async (req, res) => void res.json(await ctx.modSettings.get(req.params.id))));
  // `values` is every one that isn't at its default; what is left out goes back to it.
  r.put('/:id/mod-settings', asyncHandler(async (req, res) => {
    const { values } = parse(z.object({ values: settingValuesSchema }), req.body);
    // Factorio loads the mods differently now, so a passed test no longer counts.
    if (await ctx.modSettings.set(req.params.id, values)) ctx.draftTests.clear(req.params.id);
    res.json(await ctx.modSettings.get(req.params.id));
  }));

  // ---- Uploaded mods, and mods listed by a save ----

  r.post('/save-mods', upload.single('file'), asyncHandler(async (req, res) => {
    if (!req.file) throw new ValidationError(t('errors.no_file'));
    const { tag } = parse(z.object({ tag: baseFields.factorioTag }), req.query);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsm-save-'));
    try {
      const file = path.join(dir, 'save.zip');
      fs.writeFileSync(file, req.file.buffer);
      res.json(await packMods.modsFromSave(tag ?? 'stable', file));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));

  r.post('/:id/mods/upload', upload.single('file'), asyncHandler(async (req, res) => {
    ctx.drafts.requireEditable(req.params.id);
    ctx.drafts.requireUnlocked(req.params.id);
    if (!req.file) throw new ValidationError(t('errors.no_file'));
    const { replace } = parse(z.object({ replace: z.string().optional() }), req.query);
    const result = packMods.upload(req.params.id, req.file.buffer, replace);
    ctx.draftTests.clear(req.params.id);
    download(req.params.id);
    res.status(201).json(result);
  }));

  r.get('/:id/mods/:name/file', (req, res) => {
    res.download(packMods.uploadedFile(req.params.id, req.params.name));
  });

  // ---- Drafts: a live template only changes when its draft is published ----

  r.post('/:id/draft', (req, res) => {
    const draft = ctx.drafts.open(req.params.id);
    res.status(201).json(withPresets(draft.id));
  });

  r.get('/:id/draft/changes', (req, res) => void res.json(ctx.drafts.summary(req.params.id)));

  mountTestRoutes(r, '/:id/test', ctx.draftTests);

  r.get('/:id/mod-updates', asyncHandler(async (req, res) => res.json(await packMods.modUpdates(req.params.id))));

  // A draft with what is flagged on this template (newer mods, changed bookmarks), ready to test
  // and publish. `addToOpenDraft` adds what an open draft lacks; otherwise there can't be one yet.
  r.post('/:id/mod-updates/draft', (req, res) => {
    const { addToOpenDraft } = parse(z.object({ addToOpenDraft: z.boolean().optional() }), req.body ?? {});
    const { draftLacks } = modpacks.get(req.params.id).pack;
    const draft = ctx.drafts.takeFlagged(req.params.id, addToOpenDraft);
    if (draftLacks.length > 0) ctx.draftTests.clear(draft.id);
    download(draft.id);
    res.status(201).json(withPresets(draft.id));
  });

  // The Bookmarked Mods template: how its last look at the bookmarks went, and a look now.
  const followsBookmarks = (id: string) => {
    if (!modpacks.get(id).pack.followsBookmarks) throw new NotFoundError(msg('things.bookmarks_template'));
  };
  r.get('/:id/bookmarks', (req, res) => {
    followsBookmarks(req.params.id);
    res.json({ check: lastBookmarksCheck(ctx.db) });
  });
  r.post('/:id/bookmarks/check', asyncHandler(async (req, res) => {
    followsBookmarks(req.params.id);
    res.json({ check: await ctx.bookmarks.run() });
  }));

  r.delete('/:id/draft', (req, res) => {
    ctx.drafts.discard(req.params.id);
    res.status(204).end();
  });

  r.post(
    '/:id/publish',
    asyncHandler(async (req, res) => {
      const { note } = parse(z.object({ note: z.string().trim().min(1, t('templates.errors.needs_note')).max(MAX_NOTE) }), req.body ?? {});
      res.json(await ctx.drafts.publish(req.params.id, note));
    }),
  );

  r.post('/:id/reset', (req, res) => {
    ctx.drafts.reset(req.params.id);
    res.json(modpacks.get(req.params.id));
  });

  r.post('/:id/clone', (req, res) => {
    const { name } = parse(z.object({ name: nameSchema }), req.body);
    res.status(201).json(modpacks.get(ctx.drafts.clone(req.params.id, name).id));
  });

  r.get('/:id/history', (req, res) => {
    modpacks.get(req.params.id);
    res.json({ events: ctx.drafts.events.list(req.params.id) });
  });

  r.post(
    '/',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          name: nameSchema,
          description: descriptionSchema.optional(),
          mods: z.array(modSchema).optional(),
          ignoreModUpdates: z.boolean().optional(),
          automatedUpdates: z.boolean().optional(),
          ...baseFields,
        }),
        req.body,
      );
      const pack = modpacks.create(body, false, false);
      if (body.mods) modpacks.setMods(pack.id, body.mods.map((m) => ({ ...m, version: m.version ?? null })));
      download(pack.id);
      res.status(201).json(modpacks.get(pack.id));
    }),
  );

  r.post(
    '/from-server',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({ serverId: z.string().min(1), name: nameSchema }),
        req.body,
      );
      const pack = modpacks.createFromServer(body.serverId, body.name);
      download(pack.id);
      res.status(201).json(modpacks.get(pack.id));
    }),
  );

  r.post(
    '/import',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ manifest: z.record(z.string(), z.unknown()) }), req.body);
      parse(z.object(baseFields), body.manifest);
      const { templates } = parse(
        z.object({
          templates: z
            .array(z.object({
              name: nameSchema,
              description: descriptionSchema.optional(),
              settings: z.record(z.string(), z.unknown()),
              mapSettings: z.record(z.string(), z.unknown()).nullable().optional(),
              seedLocked: z.boolean().optional(),
            }))
            .optional(),
        }),
        body.manifest,
      );
      // Older files don't say which preset is the default; a damaged entry is ignored like an unknown one.
      const defaultPreset = z.object({ name: z.string(), builtin: z.boolean() }).safeParse(body.manifest.defaultPreset).data;
      parse(
        z.object({ mods: z.array(z.object({ name: z.string().min(1) })) }),
        body.manifest,
        t('templates.errors.not_export'),
      );
      // All of it or none of it: a failure part-way leaves no half-made template.
      const dto = ctx.db.transaction(() => {
        const made = modpacks.importManifest(body.manifest as never);
        // Older files carry the factory presets, which are global now.
        const ownIds = new Map<string, string>();
        for (const p of templates ?? []) if (!ctx.mapGenTemplates.isPremade(p)) ownIds.set(p.name, ctx.mapGenTemplates.importManifest(p, made.id).id);
        // The default goes by name, as ids differ between installs. An unknown one leaves the built-in Default.
        if (defaultPreset) {
          const builtin = ctx.mapGenTemplates.list().find((p) => p.builtin && p.name === defaultPreset.name)?.id;
          const id = defaultPreset.builtin ? builtin : (ownIds.get(defaultPreset.name) ?? builtin);
          if (id) ctx.modpacksRepo.update(made.id, { default_preset_id: id });
        }
        return made;
      })();
      download(dto.id);
      res.status(201).json(modpacks.get(dto.id));
    }),
  );

  r.get(
    '/:id',
    asyncHandler(async (req, res) =>
      res.json(withPresets(req.params.id)),
    ),
  );

  r.get('/:id/downloads', asyncHandler(async (req, res) => res.json(await packMods.status(req.params.id))));

  // Fetch whatever isn't there yet; `update` also takes newer releases of unpinned mods.
  r.post(
    '/:id/downloads',
    asyncHandler(async (req, res) => {
      const { update, mod } = parse(z.object({ update: z.boolean().optional(), mod: z.string().optional() }), req.body ?? {});
      modpacks.get(req.params.id);
      if (update) ctx.drafts.requireEditable(req.params.id);
      download(req.params.id, { update, mod, retry: true });
      res.status(202).json(await packMods.status(req.params.id));
    }),
  );

  r.get('/:id/downloads/history', (req, res) => void res.json({ history: packMods.downloadHistory(req.params.id) }));

  r.post('/:id/downloads/:mod/cancel', (req, res) => {
    packMods.cancel(req.params.id, req.params.mod);
    res.status(204).end();
  });

  // A template page is open: its preview container may wait for more work.
  const viewer = z.object({ viewer: z.string().min(1).max(64) });
  r.post(
    '/:id/preview-session',
    asyncHandler(async (req, res) => {
      modpacks.get(req.params.id);
      ctx.previews.open(req.params.id, parse(viewer, req.body).viewer);
      res.status(204).end();
    }),
  );
  r.post(
    '/:id/preview-session/close',
    asyncHandler(async (req, res) => {
      ctx.previews.close(req.params.id, parse(viewer, req.body).viewer);
      res.status(204).end();
    }),
  );

  // Planets and map sliders this pack's mods define, as reported by Factorio.
  r.get(
    '/:id/worldgen',
    asyncHandler(async (req, res) => res.json(await ctx.packWorldGen.schema(req.params.id))),
  );

  // Preview unsaved template settings with this pack's mods. No server involved.
  r.post(
    '/:id/preview',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          settings: z.record(z.string(), z.unknown()),
          planet: z.string().regex(/^[a-z0-9_][a-z0-9_-]{0,99}$/i).optional(),
          seed: z.number().int().min(0).max(4294967295).optional(),
          size: z.number().int().min(256).max(4096).optional(),
        }),
        req.body,
      );
      // The page gives up on a preview when a newer one replaces it.
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      let result;
      try {
        result = await ctx.packWorldGen.preview(req.params.id, { ...body, signal: gone.signal });
      } catch (err) {
        if (gone.signal.aborted) return;
        throw err;
      }
      const { png, revision } = result;
      res.setHeader('X-Pack-Revision', revision);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      res.send(png);
    }),
  );

  r.patch(
    '/:id',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          name: nameSchema.optional(),
          description: descriptionSchema.optional(),
          factorioVersion: z.string().max(20).optional(),
          ignoreModUpdates: z.boolean().optional(),
          automatedUpdates: z.boolean().optional(),
          defaultPresetId: z.string().nullable().optional(),
          ...baseFields,
        }),
        req.body,
      );
      ctx.drafts.requireEditable(req.params.id);
      const before = modpacks.get(req.params.id).pack;
      const locked = (['name', 'baseGame', 'factorioTag'] as const).some((k) => body[k] !== undefined && body[k] !== before[k]);
      if (locked) ctx.drafts.requireUnlocked(req.params.id);
      // A test checked the mods with this Factorio and base game (see PackModsService.revision);
      // the name, description and the rest change nothing it checked.
      const retest = (['baseGame', 'factorioTag'] as const).some((k) => body[k] !== undefined && body[k] !== before[k]);
      if (retest) ctx.draftTests.clear(req.params.id);
      const pack = modpacks.update(req.params.id, body);
      if (pack.factorioTag !== before.factorioTag || pack.baseGame !== before.baseGame) download(pack.id);
      res.json({ pack });
    }),
  );

  r.delete(
    '/:id',
    asyncHandler(async (req, res) => {
      const draftId = modpacks.get(req.params.id).pack.draftId;
      ctx.draftTests.stop(draftId ?? req.params.id);
      modpacks.delete(req.params.id);
      ctx.drafts.events.forget(req.params.id);
      ctx.packWorldGen.forget(req.params.id);
      res.status(204).end();
    }),
  );

  r.put(
    '/:id/mods',
    asyncHandler(async (req, res) => {
      ctx.drafts.requireEditable(req.params.id);
      ctx.drafts.requireUnlocked(req.params.id);
      const body = parse(z.object({ mods: z.array(modSchema) }), req.body);
      ctx.draftTests.clear(req.params.id);
      const mods = modpacks.setMods(
        req.params.id,
        body.mods.map((m) => ({ name: m.name, enabled: m.enabled, version: m.version ?? null })),
      );
      download(req.params.id);
      res.json({ mods });
    }),
  );

  r.post(
    '/:id/apply',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ serverId: z.string().min(1) }), req.body);
      if (ctx.manager.get(body.serverId).lifecycle === 'active') {
        const { blocked } = await ctx.templateChange(body.serverId, req.params.id);
        if (blocked) throw new ConflictError(blocked);
      }
      const was = ctx.manager.get(body.serverId);
      const result = await modpacks.apply(req.params.id, body.serverId);
      const name = ctx.modpacksRepo.getById(req.params.id)?.name ?? '';
      ctx.manager.event(body.serverId, 'template', msg(was.applied_modpack_id === req.params.id ? 'history.follows_again' : 'history.template_changed', { name }));
      await ctx.manager.maybeAutoRestart(body.serverId, true);
      res.json(result);
    }),
  );

  r.post(
    '/:id/apply-all',
    asyncHandler(async (req, res) => {
      const ownCopy = new Set(ctx.repo.listByModpack(req.params.id).filter((x) => x.modpack_mounted !== 1).map((x) => x.id));
      const results = await modpacks.applyToAllUsing(req.params.id);
      const name = ctx.modpacksRepo.getById(req.params.id)?.name ?? '';
      for (const rslt of results) {
        if (ownCopy.has(rslt.serverId)) ctx.manager.event(rslt.serverId, 'template', msg('history.follows_again', { name }));
        await ctx.manager.maybeAutoRestart(rslt.serverId, true);
      }
      res.json({ results });
    }),
  );

  r.get(
    '/:id/export',
    asyncHandler(async (req, res) => {
      const { defaultPresetId } = modpacks.get(req.params.id).pack;
      const preset = withPresets(req.params.id).templates.find((p) => p.id === defaultPresetId);
      const manifest = {
        ...modpacks.exportManifest(req.params.id),
        templates: ctx.mapGenTemplates
          .listFor(req.params.id)
          .map(({ name, description, settings, mapSettings, seedLocked }) => ({ name, description, settings, mapSettings, seedLocked })),
        // By name: ids differ between installs.
        ...(preset ? { defaultPreset: { name: preset.name, builtin: preset.builtin } } : {}),
      };
      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${manifest.name.replace(/[^a-z0-9_-]+/gi, '_')}.modpack.json"`,
      );
      res.send(JSON.stringify(manifest, null, 2));
    }),
  );

  return r;
}
