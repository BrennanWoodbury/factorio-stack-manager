import express from 'express';
import cookieParser from 'cookie-parser';
import type { AppContext } from './context.js';
import { authRouter } from './routes/auth.js';
import { apiKeysRouter } from './routes/apiKeys.js';
import { serversRouter } from './routes/servers.js';
import { modsRouter } from './routes/mods.js';
import { modpacksRouter } from './routes/modpacks.js';
import { mapGenTemplatesRouter } from './routes/mapGenTemplates.js';
import { globalRouter } from './routes/global.js';
import { managerLogsRouter } from './routes/managerLogs.js';
import { systemRouter } from './routes/system.js';
import { restartsRouter } from './routes/restarts.js';
import { requireAuth } from './middleware/auth.js';
import { ApiKeys } from './services/apiKeys.js';
import type { ManagerLogSettings } from './services/managerLogSettings.js';
import type { ManagerLogStore } from './services/managerLogStore.js';
import { speakFor, t } from './lib/i18n.js';

/**
 * The API as an Express app: every route under /api, behind login. The server (index.ts)
 * adds the built frontend and the error handler; tests use it as it is.
 */
export function createApiApp(ctx: AppContext, logs: { settings: ManagerLogSettings; store: ManagerLogStore }): express.Express {
  const app = express();
  // No CORS: the page is always served from the same origin (by this server, or Vite's proxy in
  // development), so no other site gets to read answers sent with the session cookie.
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  // With Browser default, each answer is in the language its browser asks for.
  app.use((req, _res, next) => speakFor(req.headers['accept-language'], next));

  // Unauthenticated auth endpoints.
  app.use('/api/auth', authRouter(ctx));
  const apiKeys = new ApiKeys(ctx.db);
  app.use('/api', requireAuth(ctx.config, apiKeys));
  app.use('/api/system/api-keys', apiKeysRouter(apiKeys));
  app.use('/api/servers', serversRouter(ctx));
  app.use('/api/restarts', restartsRouter(ctx));
  app.use('/api/mods', modsRouter(ctx));
  app.use('/api/modpacks', modpacksRouter(ctx));
  app.use('/api/mapgen-templates', mapGenTemplatesRouter(ctx));
  app.use('/api/global', globalRouter(ctx));
  app.use('/api/system/manager-logs', managerLogsRouter(logs.settings, logs.store));
  app.use('/api/system', systemRouter(ctx));
  // Anything else under /api is a mistake; say so in JSON like every other answer.
  app.use('/api', (req, res) => void res.status(404).json({ error: { code: 'NOT_FOUND', message: t('errors.no_route', { method: req.method, url: req.originalUrl }) } }));
  return app;
}
