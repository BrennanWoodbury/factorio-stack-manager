import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, getHostServersDir, setHostModpacksDir, setHostServersDir } from './config.js';
import { buildContext } from './context.js';
import { SchemaTooNewError } from './db/migrations.js';
import { writeStartupFailure } from './services/managerLogStartupFailure.js';
import { kvGet, kvSet } from './db/index.js';
import { getFactorioAccount, setFactorioAccount } from './services/factorioAccount.js';
import { authRouter } from './routes/auth.js';
import { ApiKeys } from './services/apiKeys.js';
import { apiKeysRouter } from './routes/apiKeys.js';
import { serversRouter } from './routes/servers.js';
import { modsRouter } from './routes/mods.js';
import { modpacksRouter } from './routes/modpacks.js';
import { ensureBuiltins } from './services/builtinTemplates.js';
import { mapGenTemplatesRouter } from './routes/mapGenTemplates.js';
import { globalRouter } from './routes/global.js';
import { managerLogsRouter } from './routes/managerLogs.js';
import { defaultManagerLogRetention, ManagerLogSettings } from './services/managerLogSettings.js';
import { ManagerLogStore } from './services/managerLogStore.js';
import { systemRouter } from './routes/system.js';
import { requireAuth } from './middleware/auth.js';
import { errorHandler } from './middleware/errorHandler.js';
import { attachManagerLog, describeError, getLogger, setManagerDebug } from './lib/logger.js';
import { restartsRouter } from './routes/restarts.js';

const startupLog = getLogger('startup');
const serverLog = getLogger('server');
const shutdownLog = getLogger('shutdown');

const logDir = path.join(config.dataDir, 'logs');
let closeManagerLog: (() => Promise<void>) | undefined;

async function fatal(err: unknown) {
  serverLog.error('fatal', { error: err });
  let timeout: NodeJS.Timeout | undefined;
  try {
    if (closeManagerLog) {
      await closeManagerLog();
    } else {
      // The DB could not provide retention. Preserve one failure without
      // opening or pruning any managed files, even across repeated attempts.
      const detail = err instanceof SchemaTooNewError
        ? `database schema v${err.found} requires v${err.floor}, build supports v${err.supported}` : describeError(err);
      await Promise.race([
        writeStartupFailure(logDir, config.appVersion, detail),
        new Promise<void>(resolve => { timeout = setTimeout(resolve, 1000); }),
      ]);
    }
  } catch (error) {
    serverLog.warn('could not flush manager diagnostics', { error });
  } finally {
    clearTimeout(timeout);
    process.exit(1);
  }
}

async function main() {
  // Buffer the version marker and DB migration messages before SQLite can
  // supply the saved policy. The store opens files only after start().
  const store = new ManagerLogStore(logDir, defaultManagerLogRetention);
  const detach = attachManagerLog((line, level) => store.append(line, level));
  startupLog.info(`Factorio Stack Manager ${config.appVersion} starting`);
  const ctx = buildContext(config);
  const settings = new ManagerLogSettings(ctx.db, setManagerDebug);
  closeManagerLog = async () => {
    settings.close();
    detach();
    await store.close();
  };
  // Log requests serialize behind initialization. A slow log volume must
  // not delay the dashboard, server recovery or background jobs.
  void store.start(settings.retention).catch(error => {
    startupLog.warn('manager log initialization failed', { error });
  });

  // FTM_DATA_DIR is the pre-rebrand name for FSM_DATA_DIR; still honored (compose
  // resolves it into DATA_DIR either way), but every renamed variable in this
  // project keeps working with a startup warning, not silently.
  if (process.env.FTM_DATA_DIR && !process.env.FSM_DATA_DIR) {
    startupLog.warn(
      'FTM_DATA_DIR is the old name for FSM_DATA_DIR; still honored, but please rename it in your .env',
    );
  }

  // Seed the built-in "Space Age" modpack once. The kv guard means a user who
  // deletes it won't have it recreated on the next restart.
  if (kvGet(ctx.db, 'default_modpacks_seeded') !== '1') {
    try {
      ctx.modpacks.seedSpaceAge();
    } catch (err) {
      startupLog.warn('modpack seed skipped', { error: err });
    }
    kvSet(ctx.db, 'default_modpacks_seeded', '1');
  }

  // One-time: migrate any existing per-server Factorio.com credentials to the new
  // single global account, so upgrades keep working without re-entering them.
  if (kvGet(ctx.db, 'factorio_account_migrated') !== '1') {
    try {
      const acct = getFactorioAccount(ctx.db);
      if (!acct.username && !acct.token) {
        const row = ctx.db
          .prepare<{ u: string; t: string }>(
            "SELECT factorio_username AS u, factorio_token AS t FROM servers WHERE factorio_username <> '' AND factorio_token <> '' LIMIT 1",
          )
          .get();
        if (row?.u && row?.t) {
          setFactorioAccount(ctx.db, { username: row.u, token: row.t });
          startupLog.info('migrated a per-server Factorio.com account to the global setting');
        }
      }
    } catch (err) {
      startupLog.warn('factorio account migration skipped', { error: err });
    }
    kvSet(ctx.db, 'factorio_account_migrated', '1');
  }

  // Seed the built-in map-generation templates once (same delete-safe kv guard).
  if (kvGet(ctx.db, 'default_map_templates_seeded') !== '1') {
    try {
      ctx.mapGenTemplates.seedDefaults();
    } catch (err) {
      startupLog.warn('map template seed skipped', { error: err });
    }
    kvSet(ctx.db, 'default_map_templates_seeded', '1');
  }

  // Templates belong to a modpack; give the ones from before that a home.
  try {
    if (kvGet(ctx.db, 'vanilla_modpack_seeded') !== '1') {
      ctx.mapGenTemplates.seedVanillaPack();
      kvSet(ctx.db, 'vanilla_modpack_seeded', '1');
    }
    ctx.mapGenTemplates.adoptOrphans();
    ensureBuiltins(ctx.modpacksRepo, ctx.mapGenTemplates, ctx.drafts);
    if (kvGet(ctx.db, 'game_presets_added') !== '1') {
      ctx.db.transaction(() => {
        ctx.mapGenTemplates.addGamePresetsEverywhere();
        kvSet(ctx.db, 'game_presets_added', '1');
      })();
    }
    if (kvGet(ctx.db, 'premade_presets_locked') !== '1') {
      ctx.db.transaction(() => {
        ctx.mapGenTemplates.lockPremade();
        kvSet(ctx.db, 'premade_presets_locked', '1');
      })();
    }
  } catch (err) {
    startupLog.warn('map template adoption skipped', { error: err });
  }

  // When containerised, learn our own Docker identity before anything spawns a
  // server: it tells us the host path behind DATA_DIR (so sibling containers get
  // valid bind mounts without an identity mount or HOST_SERVERS_DIR), and lets us
  // join the Factorio network ourselves so RCON works on a plain bridge install.
  await ctx.docker
    .ensureNetwork()
    .then(() => ctx.docker.ensureSelfOnNetwork())
    .catch((err) => startupLog.warn('network setup', { error: err }));

  if (!config.hostServersDirExplicit) {
    const hostData = await ctx.docker.resolveHostPath(config.dataDir).catch(() => null);
    if (hostData) {
      setHostServersDir(path.join(hostData, 'servers'));
      startupLog.info(`host data dir resolved to ${hostData}`);
    }
  }
  // The modpack folder has its own mapping: HOST_SERVERS_DIR only covers servers.
  const hostDataDir = await ctx.docker.resolveHostPath(config.dataDir).catch(() => null);
  if (hostDataDir) setHostModpacksDir(path.join(hostDataDir, 'ModPacks'));
  startupLog.info(`Factorio containers bind-mount from ${getHostServersDir()}`);
  await ctx.docker
    .removeLeftoverTemp()
    .then((n) => n > 0 && startupLog.info(`removed ${n} leftover temporary container(s)`))
    .catch((err) => startupLog.warn('temporary container cleanup skipped', { error: err }));
  ctx.packWorldGen.cleanScratch();

  // One-time: repoint everything at the new DNS host label the rebrand introduced,
  // before the ordinary reconcile/DDNS loop starts touching the same records.
  try {
    await ctx.dns.migrateHostLabelRename();
  } catch (err) {
    startupLog.warn('DNS host-label migration failed', { error: err });
  }

  if (ctx.dns.enabled) {
    void ctx.dns
      .reconcile()
      .then((result) => {
        if (!result.ok) startupLog.warn('DNS reconciliation completed with errors');
      })
      .catch((err) => startupLog.warn('DNS reconciliation failed', { error: err }))
      .finally(() => ctx.ddns.start());
  } else ctx.ddns.start();
  const historyTimer = setInterval(() => {
    void ctx.manager.scanHistory().catch(err => serverLog.warn('history capture failed', { error: err }));
  }, 10_000);
  ctx.backups.start();
  ctx.draftPrune.start();
  ctx.templateUpdates.start();
  ctx.updateCheck.start();
  ctx.telemetry.start();

  const app = express();
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  // Unauthenticated auth endpoints.
  app.use('/api/auth', authRouter(ctx));
  const apiKeys = new ApiKeys(ctx.db);
  app.use('/api', requireAuth(config, apiKeys));
  app.use('/api/system/api-keys', apiKeysRouter(apiKeys));
  app.use('/api/servers', serversRouter(ctx));
  app.use('/api/restarts', restartsRouter(ctx));
  app.use('/api/mods', modsRouter(ctx));
  app.use('/api/modpacks', modpacksRouter(ctx));
  app.use('/api/mapgen-templates', mapGenTemplatesRouter(ctx));
  app.use('/api/global', globalRouter(ctx));
  app.use('/api/system/manager-logs', managerLogsRouter(settings, store));
  app.use('/api/system', systemRouter(ctx));

  // Serve the built SPA if present (single-container deployment).
  const here = path.dirname(fileURLToPath(import.meta.url));
  const spaDir = path.resolve(here, '../../frontend/dist');
  if (fs.existsSync(spaDir)) {
    app.use(express.static(spaDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(spaDir, 'index.html'));
    });
  }

  app.use(errorHandler);

  const server = app.listen({ port: config.port, host: config.listenHost }, () => {
    serverLog.info(`listening on :${config.port}`);
    serverLog.info(`DNS ${ctx.dns.enabled ? 'enabled' : 'disabled'}, ` +
      `game ports ${config.gamePortRange.join('-')}, rcon ${config.rconPortRange.join('-')}`);
  });

  server.on('error', fatal);

  // Resume servers that were running before the manager stopped. In the background
  // (may pull images / take a while) so the API is available immediately.
  let shuttingDown = false;
  void ctx.manager.reconcileStartupServers(config.resumeServersOnStartup)
    .catch(err => startupLog.error('startup recovery or resume failed', { error: err }))
    .finally(() => { if (!shuttingDown) { ctx.serverUpdates.start(); ctx.restarts.start(); } });

  const shutdown = async () => {
    if (shuttingDown) return; // ignore repeated signals while stopping
    shuttingDown = true;
    shutdownLog.info('shutting down');
    clearInterval(historyTimer);
    ctx.manager.stopHistoryScans();
    await ctx.previews.stopAll().catch(() => {});
    ctx.ddns.stop();
    ctx.backups.stop();
    ctx.draftPrune.stop();
    ctx.templateUpdates.stop();
    ctx.restarts.stop();
    const updatesDrained = ctx.serverUpdates.stop();
    ctx.updateCheck.stop();
    ctx.telemetry.stop();
    if (config.stopServersOnShutdown) {
      try {
        const n = await ctx.manager.stopManagedOnShutdown(config.shutdownStopTimeoutSecs);
        shutdownLog.info(`stopped ${n} managed Factorio container(s)`);
      } catch (err) {
        shutdownLog.warn('stopping managed containers failed', { error: err });
      }
    }
    // Start the stop sweep promptly even if a registry or RCON request is slow.
    // Allow an update already switching containers to record its recovery state.
    let drainTimer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([updatesDrained, new Promise<void>(resolve => {
        drainTimer = setTimeout(() => {
          shutdownLog.warn('Image update still pending at shutdown');
          resolve();
        }, config.stopServersOnShutdown ? 5_000 : 60_000);
      })]);
    } finally {
      clearTimeout(drainTimer);
    }
    await ctx.manager.captureHistory();
    await ctx.rcon.disconnectAll();
    server.close();
    await closeManagerLog?.();
    ctx.db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => { void shutdown().catch(fatal); });
  process.on('SIGINT', () => { void shutdown().catch(fatal); });
}

void main().catch(fatal);
