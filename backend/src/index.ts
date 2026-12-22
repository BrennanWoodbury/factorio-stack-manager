import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, getHostServersDir, setHostModpacksDir, setHostServersDir, WEB_PORT_FILE, webPort } from './config.js';
import { buildContext } from './context.js';
import { createApiApp } from './app.js';
import { SchemaTooNewError } from './db/migrations.js';
import { writeStartupFailure } from './services/managerLogStartupFailure.js';
import { kvGet, kvSet } from './db/index.js';
import { getFactorioAccount, setFactorioAccount } from './services/factorioAccount.js';
import { refreshInherited, seedDefaultTemplate } from './services/globalDefaults.js';
import { downloadDefaultImage } from './services/defaultImage.js';
import { ensureBuiltins } from './services/builtinTemplates.js';
import { defaultManagerLogRetention, ManagerLogSettings } from './services/managerLogSettings.js';
import { ManagerLogStore } from './services/managerLogStore.js';
import { errorHandler } from './middleware/errorHandler.js';
import { attachManagerLog, describeError, getLogger, setManagerDebug } from './lib/logger.js';
import { Scheduled } from './lib/schedule.js';

/** How often FSM looks for new autosaves on running servers: every 30 seconds. */
const HISTORY_SCAN = '*/30 * * * * *';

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

// A promise started without waiting for it (a job kicked off by a request) that fails is a bug
// to log, not a reason to stop managing every server. Errors thrown outright still stop FSM.
process.on('unhandledRejection', (reason) => {
  serverLog.error('unhandled rejection', { error: reason });
});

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

  // Templates belong to a modpack; give the ones from before that a home.
  try {
    if (kvGet(ctx.db, 'vanilla_modpack_seeded') !== '1') {
      ctx.mapGenTemplates.seedVanillaPack();
      kvSet(ctx.db, 'vanilla_modpack_seeded', '1');
    }
    ctx.mapGenTemplates.adoptOrphans();
    ensureBuiltins(ctx.modpacksRepo);
    seedDefaultTemplate(ctx.db);
    // A default may have changed with this version: servers that inherit it follow.
    refreshInherited(ctx.db);
    // The built-in presets live in one list every template can use; point defaults at it.
    ctx.db.transaction(() => {
      ctx.mapGenTemplates.ensureGlobals((from, to) => {
        ctx.db.prepare('UPDATE modpacks SET default_preset_id = ? WHERE default_preset_id = ?').run(to, from);
      });
    })();
  } catch (err) {
    startupLog.warn('map template adoption skipped', { error: err });
  }

  // When containerised, learn our own Docker identity before anything spawns a
  // server: it tells us the host path behind DATA_DIR (so sibling containers get
  // valid bind mounts without an identity mount or HOST_SERVERS_DIR), and lets us
  // join the Factorio network ourselves so RCON works on a plain bridge install.
  //
  // On the host's network (Unraid's Network Type: Host, compose's network_mode: host)
  // FSM dials RCON on the host's loopback and announces servers on the LAN.
  const hostNetwork = await ctx.docker.onHostNetwork();
  const port = webPort(config, hostNetwork);
  if (hostNetwork) {
    ctx.rcon.hostNetwork = true;
    startupLog.info('on host networking: RCON uses 127.0.0.1, servers are announced on the LAN');
  }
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
  ctx.autoUpdates.cleanUp();
  void downloadDefaultImage(ctx.db, ctx.modpacksRepo, ctx.docker);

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
  // Running servers only; autosave slots are reused far less often than this.
  const historyScan = new Scheduled('history capture', () => HISTORY_SCAN, () => ctx.manager.scanHistory(), { fallback: HISTORY_SCAN, runNow: false });
  historyScan.start();
  ctx.playTime.start();
  ctx.templateUpdates.start();
  ctx.bookmarks.start();
  ctx.updateCheck.start();
  ctx.telemetry.start();
  if (hostNetwork) ctx.lanAnnouncer.start();

  const app = createApiApp(ctx, { settings, store });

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

  const server = app.listen({ port, host: config.listenHost }, () => {
    serverLog.info(`listening on :${port}`);
    // The health check reads this, since an unset PORT means different ports on a bridge and on the host's network.
    try {
      fs.writeFileSync(WEB_PORT_FILE, String(port));
    } catch {
      /* not fatal: the health check falls back to PORT, then 8080 */
    }
    serverLog.info(`DNS ${ctx.dns.enabled ? 'enabled' : 'disabled'}, ` +
      `game ports ${config.gamePortRange.join('-')}, rcon ${config.rconPortRange.join('-')}`);
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    // On host networking nothing maps the port, so another program may already hold it.
    if (err.code === 'EADDRINUSE') {
      void fatal(new Error(`port ${port} is already in use by another program; set PORT to a free port`));
    } else void fatal(err);
  });

  // Resume servers that were running before the manager stopped. In the background
  // (may pull images / take a while) so the API is available immediately.
  let shuttingDown = false;
  void ctx.manager.reconcileStartupServers(config.resumeServersOnStartup)
    .catch(err => startupLog.error('startup recovery or resume failed', { error: err }))
    .finally(() => { if (!shuttingDown) ctx.restarts.start(); });

  const shutdown = async () => {
    if (shuttingDown) return; // ignore repeated signals while stopping
    shuttingDown = true;
    shutdownLog.info('shutting down');
    historyScan.stop();
    ctx.manager.stopHistoryScans();
    ctx.autoUpdates.stop();
    await ctx.previews.stopAll().catch(() => {});
    ctx.ddns.stop();
    ctx.playTime.stop();
    ctx.templateUpdates.stop();
    ctx.bookmarks.stop();
    ctx.restarts.stop();
    ctx.updateCheck.stop();
    ctx.telemetry.stop();
    ctx.lanAnnouncer.stop();
    if (config.stopServersOnShutdown) {
      try {
        const n = await ctx.manager.stopManagedOnShutdown(config.shutdownStopTimeoutSecs);
        shutdownLog.info(`stopped ${n} managed Factorio container(s)`);
      } catch (err) {
        shutdownLog.warn('stopping managed containers failed', { error: err });
      }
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
