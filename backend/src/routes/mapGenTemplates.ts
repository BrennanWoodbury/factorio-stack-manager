import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { ValidationError } from '../lib/errors.js';

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new ValidationError(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

const settingsSchema = z.record(z.string(), z.unknown());

export function mapGenTemplatesRouter(ctx: AppContext): Router {
  const r = Router();
  const { mapGenTemplates: templates } = ctx;
  // "stable" moves; a locked seed has to know the exact version behind it.
  const learn = async (packId?: string | null) => {
    if (packId) await ctx.packMods.learnVersion(packId).catch(() => {});
  };

  const editable = (id: string) => {
    const pack = templates.get(id).modpackId;
    if (pack) ctx.drafts.requireEditable(pack);
  };

  r.get('/', asyncHandler(async (_req, res) => res.json({ templates: templates.list() })));

  // The built-in default map-gen settings (for a blank editor in the create wizard).
  r.get('/defaults', asyncHandler(async (_req, res) => res.json({ settings: templates.defaults() })));

  r.post(
    '/',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          name: z.string().min(1).max(100),
          description: z.string().max(1000).optional(),
          settings: settingsSchema,
          mapSettings: settingsSchema.nullable().optional(),
          // Left out: the global list.
          modpackId: z.string().min(1).optional(),
          lockSeed: z.boolean().optional(),
        }),
        req.body,
      );
      if (body.modpackId) ctx.drafts.requireEditable(body.modpackId);
      await learn(body.modpackId);
      res.status(201).json(templates.create(body));
    }),
  );

  r.post(
    '/from-server',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({ serverId: z.string().min(1), name: z.string().min(1).max(100) }),
        req.body,
      );
      res.status(201).json(templates.createFromServer(body.serverId, body.name, (id) => ctx.drafts.open(id).id));
    }),
  );

  r.post(
    '/import',
    asyncHandler(async (req, res) => {
      const body = parse(z.object({ manifest: z.record(z.string(), z.unknown()), modpackId: z.string().min(1).optional() }), req.body);
      if (body.modpackId) ctx.drafts.requireEditable(body.modpackId);
      res.status(201).json(templates.importManifest(body.manifest as never, body.modpackId));
    }),
  );

  r.get('/:id', asyncHandler(async (req, res) => {
    await learn(templates.get(req.params.id).modpackId);
    res.json(templates.get(req.params.id));
  }));

  r.patch(
    '/:id',
    asyncHandler(async (req, res) => {
      const body = parse(
        z.object({
          name: z.string().min(1).max(100).optional(),
          description: z.string().max(1000).optional(),
          settings: settingsSchema.optional(),
          mapSettings: settingsSchema.nullable().optional(),
          lockSeed: z.boolean().optional(),
          acceptChanges: z.boolean().optional(),
        }),
        req.body,
      );
      editable(req.params.id);
      await learn(templates.get(req.params.id).modpackId);
      res.json(templates.update(req.params.id, body));
    }),
  );

  // Into the global list (null), or a template. A live template can't change, so the copy goes into its draft.
  r.post(
    '/:id/clone',
    asyncHandler(async (req, res) => {
      const { name, modpackId } = parse(z.object({ name: z.string().min(1).max(100), modpackId: z.string().min(1).nullable().optional() }), req.body);
      const target = modpackId === undefined ? templates.get(req.params.id).modpackId : modpackId;
      res.status(201).json(templates.clone(req.params.id, name, target && ctx.drafts.open(target).id));
    }),
  );

  r.delete(
    '/:id',
    asyncHandler(async (req, res) => {
      editable(req.params.id);
      templates.delete(req.params.id);
      res.status(204).end();
    }),
  );

  r.get(
    '/:id/export',
    asyncHandler(async (req, res) => {
      const manifest = templates.exportManifest(req.params.id);
      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${manifest.name.replace(/[^a-z0-9_-]+/gi, '_')}.mapgen.json"`,
      );
      res.send(JSON.stringify(manifest, null, 2));
    }),
  );

  return r;
}
