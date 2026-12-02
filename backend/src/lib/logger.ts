import { fileURLToPath } from 'node:url';
import { constants } from 'node:os';
import winston, { type Logger } from 'winston';
import Transport from 'winston-transport';
import { AppError } from './errors.js';

const sourceDir = fileURLToPath(new URL('../', import.meta.url));

/** Only return locations in FSM source, without function arguments, messages or external paths. */
function sourceLocation(err: Error): string | undefined {
  const stack = err.stack ?? '';
  // An Error's message itself can contain arbitrary newlines and apparent frames.
  const frames = stack.slice(stack.indexOf(err.message) + err.message.length).split('\n');
  for (const frame of frames) {
    const i = frame.indexOf(sourceDir);
    if (i < 0 || !frame.trimStart().startsWith('at ')) continue;
    const location = frame.slice(i + sourceDir.length).match(/^([a-zA-Z0-9_/-]+\.[jt]s:\d+:\d+)\)?$/);
    if (location) return location[1];
  }
}

export function describeError(err: unknown): string {
  const errorClass = [TypeError, SyntaxError, RangeError, ReferenceError].find(type => err instanceof type);
  const details = [errorClass?.name ?? 'Error'];
  if (err instanceof AppError) details.push(err.code);
  else if (typeof err === 'object' && err !== null) {
    if ('code' in err && typeof err.code === 'string' && Object.hasOwn(constants.errno, err.code)) details.push(err.code);
    if ('code' in err && err.code === 'ERR_SQLITE_ERROR') {
      details.push('ERR_SQLITE_ERROR');
      if ('errcode' in err && typeof err.errcode === 'number' && Number.isSafeInteger(err.errcode)) details.push(String(err.errcode));
    }
    if ('statusCode' in err && typeof err.statusCode === 'number' && Number.isInteger(err.statusCode)
      && err.statusCode >= 100 && err.statusCode <= 599) details.push(`HTTP ${err.statusCode}`);
  }
  const location = err instanceof Error && sourceLocation(err);
  if (location) details.push('at ' + location);
  return details.join(' ');
}

const lineFormat = (retained: boolean) => winston.format.printf(({ level, message, timestamp, label, error }) => {
  let text = String(message);
  if (error !== undefined) {
    if (retained) text += ': ' + describeError(error);
    else if (error instanceof Error && level === 'error') text += ': ' + (error.stack ?? error.message);
    else text += ': ' + (error instanceof Error ? error.message : String(error));
  }
  if (retained) {
    text = text.replace(/https?:\/\/\S+/gi, '[URL]').replace(/[\r\n]/g, c => c === '\r' ? '\\r' : '\\n');
  }
  return `${timestamp} ${level}: ${label ? `[${label}] ` : ''}${text}`;
});

const root = winston.createLogger({
  level: 'info',
  format: winston.format.timestamp(),
  transports: [new winston.transports.Console({
    // Settings change the inherited file level. The console has its own threshold.
    level: process.env.LOG_LEVEL || 'info',
    stderrLevels: ['error', 'warn'],
    format: lineFormat(false),
  })],
});

export function getLogger(label: string): Logger {
  return root.child({ label });
}

let timedSessionActive: (() => boolean) | undefined;

export function setManagerDebug(enabled: boolean, checkSession?: () => boolean): void {
  timedSessionActive = checkSession;
  root.level = enabled ? 'debug' : 'info';
}

/** The store owns buffering. Hand off a formatted line and release Winston immediately. */
export function attachManagerLog(append: (line: string, level: string) => void): () => void {
  const transport = new Transport({
    format: winston.format.combine(
      winston.format(info => {
        if (info.consoleOnly || (info.level === 'debug' && timedSessionActive?.() === false)) return false;
        return info;
      })(),
      lineFormat(true),
    ),
    log(info, next) {
      append(info[Symbol.for('message')], info.level);
      next();
    },
  });
  root.add(transport);
  return () => { root.remove(transport); };
}

/** Record a manager-controlled stage, with no inspection of its inputs or result. */
export async function logStage<T>(log: Logger, serverId: string, stage: string, action: () => Promise<T>): Promise<T> {
  if (!log.isDebugEnabled()) return action();
  const start = performance.now();
  log.debug(`${serverId}: ${stage} started`);
  try {
    const result = await action();
    log.debug(`${serverId}: ${stage} completed in ${Math.round(performance.now() - start)} ms`);
    return result;
  } catch (err) {
    if (log.isDebugEnabled()) {
      log.debug(`${serverId}: ${stage} failed after ${Math.round(performance.now() - start)} ms (${describeError(err)})`);
    }
    throw err;
  }
}
