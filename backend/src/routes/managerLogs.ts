import { Router, type Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { NotFoundError } from '../lib/errors.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import type { ManagerLogSettings } from '../services/managerLogSettings.js';
import type { ManagerLogStore } from '../services/managerLogStore.js';
import { msg, t } from '../lib/i18n.js';

type LogFiles = Pick<ManagerLogStore, 'error' | 'list' | 'setRetention' | 'follow' | 'openDownload'>;

async function streamTail(files: LogFiles, res: Response) {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'private, no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  // A snapshot can contain long records. Encode it in small frames, and stop
  // writing when the socket fills. A client that falls a full tail behind can
  // reconnect to a fresh snapshot without holding up the manager.
  let pending: string[] = [];
  let unsubscribe: (() => void) | undefined;
  const pump = () => {
    while (pending.length && !res.destroyed && !res.writableNeedDrain) {
      const frame = pending.splice(0, 16);
      res.write('event: lines\ndata: ' + JSON.stringify(frame) + '\n\n');
    }
  };
  res.on('drain', pump);
  const heartbeat = setInterval(() => {
    if (!res.writableNeedDrain) res.write(': heartbeat\n\n');
  }, 15_000);
  heartbeat.unref();
  res.once('close', () => {
    clearInterval(heartbeat);
    res.off('drain', pump);
    pending = [];
    unsubscribe?.();
  });
  try {
    unsubscribe = await files.follow(lines => {
      if (res.destroyed) return;
      if (pending.length && pending.length + lines.length > 500) {
        res.destroy();
        return;
      }
      pending = pending.concat(lines);
      // An empty file still sends a snapshot to clear history on reconnect.
      if (!lines.length) res.write('event: lines\ndata: []\n\n');
      pump();
    });
    if (res.destroyed) unsubscribe();
  } catch {
    res.destroy();
  }
}

export function managerLogsRouter(settings: ManagerLogSettings, files: LogFiles): Router {
  const r = Router();
  r.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  const state = async () => {
    const archives = await files.list();
    return { debug: settings.debug, retention: settings.retention, archives, error: files.error };
  };
  r.get('/', asyncHandler(async (_req, res) => res.json(await state())));
  r.put('/debug', asyncHandler(async (req, res) => {
    settings.setDebug(req.body);
    res.json(await state());
  }));
  r.put('/retention', asyncHandler(async (req, res) => {
    await files.setRetention(settings.setRetention(req.body));
    res.json(await state());
  }));
  r.get('/stream', asyncHandler(async (_req, res) => streamTail(files, res)));
  async function sendLog(res: Response, name: string, disposition: 'inline' | 'attachment') {
    const file = await files.openDownload(name);
    if (!file) throw new NotFoundError(msg('things.manager_log'));
    if (disposition === 'inline') {
      res.set('Content-Disposition', 'inline; filename="manager.log"');
      res.set('X-Content-Type-Options', 'nosniff');
    } else {
      res.attachment(name === 'active' ? 'manager.log' : name);
    }
    res.type(name === 'active' ? 'text/plain' : 'application/zip');
    res.set('Content-Length', String(file.bytes));
    if (res.req.method === 'HEAD') {
      file.stream.destroy();
      res.end();
      return;
    }
    try {
      await pipeline(file.stream, res);
    } catch {
      // A failed or cancelled transfer must terminate with an incomplete body.
      res.destroy();
    }
  }
  r.get('/active', asyncHandler((_req, res) => sendLog(res, 'active', 'inline')));
  r.get('/download/:name', asyncHandler((req, res) => sendLog(res, req.params.name, 'attachment')));
  return r;
}
