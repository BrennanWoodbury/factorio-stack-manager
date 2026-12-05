import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { clearSessionCookie, issueToken, setSessionCookie } from '../middleware/auth.js';

/** Wrong passwords allowed from one address in a window before it has to wait. */
export const LOGIN_ATTEMPTS = 10;
const LOGIN_WINDOW_MS = 15 * 60_000;

/** Compare without the time taken saying how much of the password was right. */
function samePassword(given: string, expected: string): boolean {
  const digest = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Single-admin auth. A correct password (from ADMIN_PASSWORD) mints a signed session
 * cookie. After LOGIN_ATTEMPTS wrong passwords from one address, that address waits out
 * the rest of the window, so the password can't be guessed quickly.
 */
export function authRouter(ctx: AppContext): Router {
  const r = Router();
  const failures = new Map<string, { count: number; since: number }>();

  r.post(
    '/login',
    asyncHandler(async (req, res) => {
      const who = req.ip ?? 'unknown';
      const now = Date.now();
      let seen = failures.get(who);
      if (seen && now - seen.since > LOGIN_WINDOW_MS) {
        failures.delete(who);
        seen = undefined;
      }
      if (seen && seen.count >= LOGIN_ATTEMPTS) {
        const minutes = Math.ceil((seen.since + LOGIN_WINDOW_MS - now) / 60_000);
        res.status(429).json({ error: { code: 'TOO_MANY_ATTEMPTS', message: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` } });
        return;
      }
      const body = z.object({ password: z.string() }).safeParse(req.body);
      if (!body.success || !samePassword(body.data.password, ctx.config.adminPassword)) {
        failures.set(who, { count: (seen?.count ?? 0) + 1, since: seen?.since ?? now });
        res.status(401).json({ error: { code: 'BAD_CREDENTIALS', message: 'Incorrect password' } });
        return;
      }
      failures.delete(who);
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
