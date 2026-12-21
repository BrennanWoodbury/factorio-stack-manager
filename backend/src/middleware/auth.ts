import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { AppConfig } from '../config.js';
import { actAs } from '../lib/actor.js';
import { getLogger } from '../lib/logger.js';
import type { ApiKeyAccess, ApiKeys } from '../services/apiKeys.js';
import { t } from '../lib/i18n.js';

const audit = getLogger('api-keys');
const COOKIE_NAME = 'ftm_session';

export function issueToken(config: AppConfig): string {
  return jwt.sign({ role: 'admin' }, config.jwtSecret, { expiresIn: '7d' });
}

export const cookieName = COOKIE_NAME;

/** Set the session cookie on a successful login. */
export function setSessionCookie(res: Response, token: string): void {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    // secure is not forced: this app is typically reached over LAN/plain HTTP.
    // Put it behind TLS in production and set FORCE_SECURE_COOKIE if desired.
    secure: process.env.FORCE_SECURE_COOKIE === 'true',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(COOKIE_NAME);
}

// Server IDs are the first eight hex characters of a UUID. This also keeps
// wizard routes such as /servers/draft outside the server-detail permission.
const serverPath = /^\/servers\/[0-9a-f]{8}(\/.*)?$/;
const serverReads = new Set(['', '/status', '/logs', '/logs/active', '/logs/download', '/logs/stream']);
const serverActions = new Set(['/start', '/stop', '/restart']);
const editableFields = new Set(['name', 'description', 'maxPlayers', 'autoRestart']);

function keyCanAccess(req: Request, path: string, access: ApiKeyAccess): boolean {
  const server = serverPath.exec(path);
  const operation = server?.[1] ?? '';
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (req.method === 'HEAD' && path.endsWith('/stream')) return false;
    if (server) return serverReads.has(operation);
    return path === '/servers' || /^\/system\/manager-logs(?:\/(?:active|stream|download\/[^/]+))?$/.test(path);
  }
  if (access !== 'write') return false;
  if (!server) return req.method === 'PUT' && path === '/system/manager-logs/debug';
  if (req.method === 'POST') return serverActions.has(operation);
  // This PATCH also supports backup pruning, DNS and image changes for humans.
  // Reject mixed requests before applying any fields.
  return req.method === 'PATCH' && operation === '' && req.body !== null &&
    typeof req.body === 'object' && !Array.isArray(req.body) &&
    Object.keys(req.body).every(field => editableFields.has(field));
}

/** Mounted at /api. An explicit bearer credential takes precedence over the browser cookie. */
export function requireAuth(config: AppConfig, keys?: Pick<ApiKeys, 'authenticate' | 'onRevoke'>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const authorization = req.get('authorization');
    if (authorization && /^Bearer(?:\s|$)/i.test(authorization)) {
      const bearer = /^Bearer[ \t]+(\S+)$/i.exec(authorization);
      const key = bearer && keys?.authenticate(bearer[1]);
      if (!key || !keys) {
        res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: t('errors.bad_api_key') } });
        return;
      }
      const path = req.path.replace(/\/$/, '');
      if (!keyCanAccess(req, path, key.access)) {
        res.status(403).json({ error: { code: 'FORBIDDEN', message: t('errors.api_key_forbidden') } });
        return;
      }
      res.locals.apiKey = key;
      res.set('Cache-Control', 'private, no-store');
      if (path.endsWith('/stream')) {
        const unsubscribe = keys.onRevoke(key.id, () => res.destroy());
        res.once('close', unsubscribe);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        // A disconnected client can still trigger a change. Record admission before dispatch.
        audit.info(`Key ${JSON.stringify(key.name)} (${key.id}) requested ${req.method} ${path}`);
      }
      actAs(`API key "${key.name}"`, next);
      return;
    }
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Login required' } });
      return;
    }
    try {
      jwt.verify(token, config.jwtSecret);
    } catch {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Invalid session' } });
      return;
    }
    // The session cookie also goes along with a form another page on this host submits (another
    // port is the same site). Browsers say where a request came from; a change has to come from
    // FSM's own page. Reads are safe, and scripts use API keys.
    const from = req.get('sec-fetch-site');
    if (req.method !== 'GET' && req.method !== 'HEAD' && (from === 'cross-site' || from === 'same-site')) {
      res.status(403).json({ error: { code: 'FORBIDDEN', message: t('errors.same_origin') } });
      return;
    }
    actAs('Admin', next);
  };
}
