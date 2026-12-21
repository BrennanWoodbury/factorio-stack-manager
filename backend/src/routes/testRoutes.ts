import type { Request, Router } from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import type { BootTests } from '../services/draftTest.js';

/**
 * The four routes of a test server, the same for a template draft and a new server:
 * GET (the test, or null), POST (start), POST /approve (call a running
 * test good; answers once its result is kept), DELETE (stop).
 * `base` is the path up to the id, such as '/:id/test'. `has` says whether this id can
 * have a test at all; when it can't, GET answers null.
 */
export function mountTestRoutes(r: Router, base: string, tests: BootTests, has: (id: string) => boolean = () => true): void {
  const id = (req: Request) => String((req.params as Record<string, string>).id);
  r.get(base, (req, res) => void res.json({ test: has(id(req)) ? tests.get(id(req)) : null }));
  r.post(base, asyncHandler(async (req, res) => {
    await tests.start(id(req));
    res.status(202).json({ test: tests.get(id(req)) });
  }));
  r.post(`${base}/approve`, asyncHandler(async (req, res) => {
    await tests.approve(id(req));
    res.status(204).end();
  }));
  r.delete(base, (req, res) => {
    tests.stop(id(req));
    res.status(204).end();
  });
}
