import { Router } from 'express';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';

export function restartsRouter(ctx: AppContext): Router {
  const r = Router();
  const { restarts } = ctx;

  r.get('/', (req, res) => {
    const after = Number(req.query.after);
    const serverId = typeof req.query.server === 'string' ? req.query.server : undefined;
    res.json({ pending: restarts.pending(), events: restarts.events({ after: Number.isSafeInteger(after) ? after : 0, serverId }) });
  });
  r.post('/all', (_req, res) => void res.status(202).json({ count: restarts.restartAll() }));
  r.post('/:id/now', asyncHandler(async (req, res) => {
    await restarts.restartNow(req.params.id);
    res.status(204).end();
  }));
  r.post('/:id/countdown', asyncHandler(async (req, res) => {
    await restarts.startCountdown(req.params.id);
    res.status(204).end();
  }));
  r.post('/:id/delay', asyncHandler(async (req, res) => {
    await restarts.delay(req.params.id);
    res.status(204).end();
  }));
  r.post('/:id/cancel', asyncHandler(async (req, res) => {
    await restarts.cancel(req.params.id);
    res.status(204).end();
  }));
  return r;
}
