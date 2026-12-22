import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { listFactorioVersions } from '../services/factorioVersions.js';
import { imageRepo } from '../services/advancedSettings.js';
import { gameModeIssue } from '../services/imageProfile.js';
import { addNotification, NOTIFICATION_KINDS, notifications } from '../db/history.js';
import { factorioTagSchema, notificationSchema, parse } from '../lib/schemas.js';
import { nextRun, scheduleProblem } from '../lib/schedule.js';

/** Game modes whose availability depends on the Factorio version. */
const CHECKED_MODES = ['vanilla', 'space_age', 'space_age_no_quality', 'modded'];

const newNotificationSchema = z.object({ kind: z.enum(NOTIFICATION_KINDS), message: notificationSchema });

/** System-wide health/introspection for the dashboard header. */
export function systemRouter(ctx: AppContext): Router {
  const r = Router();

  r.get('/factorio-versions', asyncHandler(async (_req, res) => {
    res.json({ versions: await listFactorioVersions(imageRepo(ctx.db)) });
  }));

  r.get('/builtin-mods', asyncHandler(async (req, res) => {
    res.json(await ctx.packMods.builtinMods(String(req.query.tag || 'stable')));
  }));

  // When a schedule runs next, by the server's clock (the browser's may differ), or why it can't be used.
  r.get('/next-run', (req, res) => {
    const cron = String(req.query.cron ?? '');
    const problem = scheduleProblem(cron);
    res.json({ next: problem ? null : nextRun(cron)?.toISOString() ?? null, problem });
  });

  // Notification History. The browser adds each notification it shows; restarts are added by addRestartEvent.
  r.get('/notifications', (_req, res) => void res.json({ notifications: notifications(ctx.db) }));
  r.post('/notifications', (req, res) => {
    const { kind, message } = parse(newNotificationSchema, req.body);
    addNotification(ctx.db, kind, message);
    res.status(204).end();
  });

  r.get(
    '/status',
    asyncHandler(async (_req, res) => {
      let dockerOk = true;
      let dockerError: string | undefined;
      try {
        await ctx.docker.ping();
      } catch (err) {
        dockerOk = false;
        dockerError = (err as Error).message;
      }

      // Published ports of every running container, so capacity reflects what the
      // host actually has left. Already best-effort internally (an empty set on a
      // Docker hiccup), and this endpoint is polled every 10s — a local socket
      // call at that rate is not worth caching.
      const hostPorts = dockerOk ? await ctx.docker.hostPortsInUse() : undefined;
      // Only shown, so it never fails the status.
      const imageTag = dockerOk ? await ctx.docker.imageTag().catch(() => null) : null;

      res.json({
        version: ctx.config.appVersion,
        imageTag,
        update: ctx.updateCheck.status(),
        telemetry: ctx.telemetry.status(),
        docker: { ok: dockerOk, error: dockerError },
        dns: {
          enabled: ctx.dns.enabled,
          baseDomain: ctx.dns.settings().baseDomain || null,
          hostRecord: ctx.dns.settings().hostRecordName || null,
        },
        ddns: ctx.ddns.status(),
        lan: ctx.lanAnnouncer.status(),
        templateUpdatesWaiting: ctx.modpacks.updatesWaitingCount(),
        ports: {
          game: {
            range: ctx.config.gamePortRange,
            ...ctx.allocator.capacity('game', hostPorts),
          },
          rcon: {
            range: ctx.config.rconPortRange,
            ...ctx.allocator.capacity('rcon', hostPorts),
          },
        },
      });
    }),
  );

  // Short-lived containers (previews, tests, new saves). Never game servers.
  r.get('/temp-containers', (_req, res) => void res.json({ containers: ctx.docker.temp.list() }));
  r.post(
    '/temp-containers/stop-idle',
    asyncHandler(async (_req, res) => res.json({ stopped: await ctx.docker.temp.stopIdle() })),
  );
  r.post(
    '/temp-containers/:id/stop',
    asyncHandler(async (req, res) => {
      await ctx.docker.temp.stop(req.params.id);
      res.status(204).end();
    }),
  );

  /**
   * What a Factorio image supports: its version, the mods it bundles, and why a
   * game mode is unavailable on it (2.0's space-age hard-requires quality, so
   * "without Quality" can't load there).
   *
   * Best-effort by design — it never pulls, because a dropdown must not block on a
   * ~600 MB download. `known: false` means "not fetched yet, don't claim anything";
   * start and Test & Create do the authoritative check with the image in hand. Then
   * `download` says how far its download is, and `error` why the last one failed.
   */
  r.get(
    '/factorio-image',
    asyncHandler(async (req, res) => {
      const tag = String(req.query.tag ?? '').trim();
      const image = ctx.docker.imageFor({ factorio_tag: tag });
      let profile = null;
      try {
        profile = await ctx.manager.imageProfiles.peekImage(image);
      } catch {
        /* treat any failure as "unknown" — this is only a hint */
      }
      if (!profile) {
        res.json({ known: false, image, ...ctx.docker.imageDownload(image) });
        return;
      }
      res.json({
        known: true,
        image,
        gameVersion: profile.gameVersion,
        bundledMods: [...profile.mods.keys()].sort(),
        modeIssues: Object.fromEntries(
          CHECKED_MODES.map((m) => [m, gameModeIssue(m, profile)]).filter(([, issue]) => issue),
        ),
      });
    }),
  );

  /** Download a Factorio image if it isn't here. Answers right away; GET follows it. */
  r.post('/factorio-image/download', (req, res) => {
    const { tag } = parse(z.object({ tag: factorioTagSchema }), req.body);
    const image = ctx.docker.imageFor({ factorio_tag: tag });
    void ctx.docker.downloadImage(image).catch(() => {}); // kept, and answered by GET
    res.status(202).json({ image });
  });

  return r;
}
