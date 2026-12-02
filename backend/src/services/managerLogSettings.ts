import { z } from 'zod';
import { kvGet, kvSet, type DB } from '../db/index.js';
import { ValidationError } from '../lib/errors.js';

const whole = z.number().int().safe();
const retentionSchema = z.object({
  days: whole.positive(), maxMB: whole.positive(), archives: whole.nonnegative(),
}).strict();
const storedDebugSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('off'), expiresAt: z.null() }),
  z.object({ mode: z.literal('on'), expiresAt: z.null() }),
  z.object({ mode: z.literal('timed'), expiresAt: whole.positive() }),
]);
const unitMs = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
const debugInput = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('off') }).strict(),
  z.object({ mode: z.literal('on') }).strict(),
  z.object({ mode: z.literal('timed'), duration: whole.positive(), unit: z.enum(['minutes', 'hours', 'days']) }).strict(),
]);

export type ManagerLogRetention = z.infer<typeof retentionSchema>;
type DebugState = z.infer<typeof storedDebugSchema>;
export const defaultManagerLogRetention: ManagerLogRetention = { days: 7, maxMB: 10, archives: 3 };
const off: DebugState = { mode: 'off', expiresAt: null };
const debugKey = 'manager_logging_debug';
const retentionKey = 'manager_logging_retention';

function readSetting<T>(db: DB, key: string, schema: z.ZodType<T>, fallback: T): T {
  const raw = kvGet(db, key);
  if (!raw) return fallback;
  try { return schema.parse(JSON.parse(raw)); } catch { return fallback; }
}

export class ManagerLogSettings {
  private timer?: NodeJS.Timeout;
  private debugState: DebugState;
  private retentionState: ManagerLogRetention;

  constructor(private readonly db: DB, private readonly applyDebug: (enabled: boolean, timedSessionActive?: () => boolean) => void) {
    this.retentionState = readSetting(db, retentionKey, retentionSchema, defaultManagerLogRetention);
    this.debugState = readSetting(db, debugKey, storedDebugSchema, off);
    this.apply();
  }

  get debug() {
    if (this.debugState.mode === 'timed' && Date.now() >= this.debugState.expiresAt) this.apply();
    return this.debugState;
  }
  get retention() { return this.retentionState; }

  setDebug(input: unknown): void {
    const parsed = debugInput.safeParse(input);
    if (!parsed.success) throw new ValidationError('Choose a debug mode and enter a positive whole duration for timed logging.');
    const choice = parsed.data;
    let next: DebugState;
    if (choice.mode === 'timed') {
      const expiresAt = Date.now() + choice.duration * unitMs[choice.unit];
      if (!Number.isFinite(new Date(expiresAt).getTime())) throw new ValidationError('The debug deadline is outside the supported date range.');
      next = { mode: choice.mode, expiresAt };
    } else {
      next = { mode: choice.mode, expiresAt: null };
    }
    kvSet(this.db, debugKey, JSON.stringify(next));
    this.debugState = next;
    this.apply();
  }

  setRetention(input: unknown): ManagerLogRetention {
    const parsed = retentionSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError('Use positive whole days and MB, and a whole archive count of zero or more.');
    kvSet(this.db, retentionKey, JSON.stringify(parsed.data));
    this.retentionState = parsed.data;
    return this.retentionState;
  }

  private apply(): void {
    clearTimeout(this.timer);
    if (this.debugState.mode === 'timed') {
      const remaining = this.debugState.expiresAt - Date.now();
      if (remaining <= 0) {
        // The persisted deadline also resolves to Off if the manager was down at expiry.
        this.debugState = off;
      } else {
        // Node timers accept signed 32-bit delays. Long sessions recheck the same deadline.
        this.timer = setTimeout(() => this.apply(), Math.min(remaining, 2_147_483_647));
        this.timer.unref();
      }
    }
    // A suspended host or adjusted wall clock can pass the deadline before
    // Node dispatches the timer. The retained transport checks on debug writes.
    const timedSessionActive = this.debugState.mode === 'timed' ? () => this.debug.mode === 'timed' : undefined;
    this.applyDebug(this.debugState.mode !== 'off', timedSessionActive);
  }

  close(): void { clearTimeout(this.timer); }
}
