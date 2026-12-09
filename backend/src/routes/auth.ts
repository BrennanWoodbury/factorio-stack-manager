import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { clearSessionCookie, issueToken, setSessionCookie } from '../middleware/auth.js';
import { LoginAttempts } from '../services/loginAttempts.js';

export function authRouter(ctx: AppContext): Router {
  const r = Router();
  const failures = new LoginAttempts();
  const digest = (password: string) => createHash('sha256').update(password).digest();
  const passwordHash = digest(ctx.config.adminPassword);

  r.post(
    '/login',
    asyncHandler(async (req, res) => {
      const peer = req.socket.remoteAddress ?? 'local';
      const now = Date.now();
      const retry = failures.retryAfter(peer, now);
      if (retry > 0) {
        res.set('Retry-After', String(retry)).status(429).json({
          error: { code: 'LOGIN_THROTTLED', message: `Too many login attempts. Try again in ${retry} seconds.` },
        });
        return;
      }
      const body = z.object({ password: z.string() }).safeParse(req.body);
      if (!body.success || !timingSafeEqual(digest(body.data.password), passwordHash)) {
        failures.failed(peer, now);
        res.status(401).json({ error: { code: 'BAD_CREDENTIALS', message: 'Incorrect password' } });
        return;
      }
      failures.succeeded(peer);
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
