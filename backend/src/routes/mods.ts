import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { ValidationError } from '../lib/errors.js';

/**
 * Global mod-portal endpoints not tied to a specific server. Catalog search and
 * dependency resolution — both public metadata, so neither needs mod-portal
 * credentials (only downloading does).
 */
export function modsRouter(ctx: AppContext): Router {
  const r = Router();

  r.get(
    '/search',
    asyncHandler(async (req, res) => {
      const q = String(req.query.q ?? '');
      const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 50);
      const tag = typeof req.query.tag === 'string' ? req.query.tag : '';
      if (!tag) {
        res.json({ results: await ctx.mods.search(q, limit) });
        return;
      }
      const series = await ctx.packMods.seriesOf(tag);
      res.json({ series, ...(await ctx.mods.searchFor(q, { limit, series, all: req.query.all === '1' })) });
    }),
  );

  // POST rather than GET: `installed` is the caller's whole mod list, which on an
  // overhaul server is far too long to sit in a query string.
  r.post(
    '/dependencies',
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({
          name: z.string().min(1).max(200),
          installed: z.array(z.string().max(200)).max(1000).optional(),
        })
        .safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError(
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      }
      res.json(await ctx.mods.resolveDependencies(parsed.data.name, parsed.data.installed ?? []));
    }),
  );

  r.get(
    '/:name/details',
    asyncHandler(async (req, res) => {
      const tag = typeof req.query.tag === 'string' ? req.query.tag : '';
      const version = typeof req.query.version === 'string' ? req.query.version : undefined;
      const series = tag ? await ctx.packMods.seriesOf(tag) : null;
      res.json(await ctx.mods.details(req.params.name, { series, version }));
    }),
  );

  return r;
}
