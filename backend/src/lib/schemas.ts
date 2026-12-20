import { z } from 'zod';
import { ValidationError } from './errors.js';
import { t } from './i18n.js';

/*
 * Field rules shared by every route, so a name or description has the same limits
 * wherever it's typed. Use these rather than writing z.string().max(...) again.
 */

/** A name people give something: a server, template, preset, save or API key. */
export const nameSchema = z.string().trim().min(1).max(100);

/** A free-text description. */
export const descriptionSchema = z.string().max(1000);

/** A notification's text. The browser cuts longer ones to this (NotificationsCenter). */
export const notificationSchema = z.string().trim().min(1).max(2000);

/** A Factorio player name, as in a whitelist or admin list. */
export const playerNameSchema = z.string().max(100);

/** A Factorio image's tag: stable, latest, or an exact version. */
export const factorioTagSchema = z.string().refine((v) => /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/.test(v), () => ({ message: t('templates.errors.bad_version') }));

/** A save's file name, without .zip. */
export const saveNameSchema = z.string().max(100);

/**
 * Check a request body against a schema. A bad one is a 400 naming each field and what's wrong
 * with it, or `message` when the route has a plainer way to say it.
 */
export function parse<T>(schema: z.ZodType<T>, body: unknown, message?: string): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ValidationError(message ?? result.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; '));
  }
  return result.data;
}
