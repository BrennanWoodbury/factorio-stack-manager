import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { clearSessionCookie, issueToken, setSessionCookie } from '../middleware/auth.js';

/** Compare without the time taken saying how much of the password was right. */
function samePassword(given: string, expected: string): boolean {
  const digest = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Single-admin auth. A correct password (from ADMIN_PASSWORD) mints a signed session
 * cookie. FSM runs on a home network, never exposed publicly, so wrong passwords aren't limited.
 */
export function authRouter(ctx: AppContext): Router {
  const r = Router();

  r.post(
    '/login',
    asyncHandler(async (req, res) => {
      const body = z.object({ password: z.string() }).safeParse(req.body);
      if (!body.success || !samePassword(body.data.password, ctx.config.adminPassword)) {
        res.status(401).json({ error: { code: 'BAD_CREDENTIALS', message: 'Incorrect password' } });
        return;
      }
      setSessionCookie(res, issueToken(ctx.config));
      res.json({ ok: true, version: ctx.config.appVersion });
    }),
  );

  r.post(
    '/logout',
    asyncHandler(async (_req, res) => {
      clearSessionCookie(res);
      res.json({ ok: true });
    }),
  );

  // Whether the current cookie is valid (used by the SPA on load).
  r.get(
    '/me',
    asyncHandler(async (req, res) => {
      const token = req.cookies?.ftm_session;
      if (!token) {
        res.status(401).json({ authenticated: false });
        return;
      }
      try {
        const jwt = (await import('jsonwebtoken')).default;
        jwt.verify(token, ctx.config.jwtSecret);
        res.json({ authenticated: true, version: ctx.config.appVersion });
      } catch {
        res.status(401).json({ authenticated: false });
      }
    }),
  );

  return r;
}
