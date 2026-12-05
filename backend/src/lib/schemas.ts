import { z } from 'zod';

/*
 * Field rules shared by every route, so a name or description has the same limits
 * wherever it's typed. Use these rather than writing z.string().max(...) again.
 */

/** A name people give something: a server, template, preset, save or API key. */
export const nameSchema = z.string().trim().min(1).max(100);

/** A free-text description. */
export const descriptionSchema = z.string().max(1000);

/** A Factorio player name, as in a whitelist or admin list. */
export const playerNameSchema = z.string().max(100);

/** A save's file name, without .zip. */
export const saveNameSchema = z.string().max(100);
