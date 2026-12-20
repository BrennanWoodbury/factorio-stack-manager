import type { DnsService } from '../services/dnsService.js';
import { getLogger } from '../lib/logger.js';
import { Scheduled } from '../lib/schedule.js';
import { t } from '../lib/i18n.js';

const log = getLogger('ddns');

/**
 * Public IP and dynamic-DNS job. On a schedule it asks an external "what's my IP"
 * service for the host's current public IP, whether or not DNS is set up, so FSM can
 * show it. With DNS on, it also updates the single shared `host.<base>` A record when
 * the IP changed. Every server's SRV record targets that name, so one update follows
 * the WAN IP for all servers at once.
 *
 * Schedule and IP-check URL come from the DB-backed DNS settings, so `reschedule()`
 * (called after the settings change, including turning DNS on or off) restarts the job
 * with current values and checks right away.
 */
export class DdnsJob {
  private readonly every = new Scheduled('ddns', () => this.dns.settings().ddnsSchedule, () => this.runOnce(), { fallback: '*/5 * * * *' });
  private lastError?: string;
  private lastIp?: string;
  private lastCheck?: string;
  /** What the last run failed at, so a problem that lasts is logged once and not on every run. */
  private failing?: 'lookup' | 'record';

  constructor(private readonly dns: DnsService) {}

  private async detectPublicIp(): Promise<string> {
    const { ipCheckUrl } = this.dns.settings();
    const res = await fetch(ipCheckUrl, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(t('dns.errors.ip_http', { status: res.status }));
    const text = (await res.text()).trim();
    // Accept a bare IPv4 (api.ipify.org default response).
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) {
      throw new Error(t('dns.errors.ip_odd', { reply: text.slice(0, 64) }));
    }
    return text;
  }

  async runOnce(): Promise<void> {
    this.lastCheck = new Date().toISOString();
    let step: 'lookup' | 'record' = 'lookup';
    try {
      const ip = await this.detectPublicIp();
      this.lastIp = ip;
      step = 'record';
      // Does nothing while DNS is off.
      const changed = await this.dns.ensureHostARecord(ip);
      this.lastError = undefined;
      if (this.failing) log.info('check works again');
      this.failing = undefined;
      if (changed) log.info(`updated host A record → ${ip}`);
    } catch (err) {
      this.lastError = (err as Error).message;
      if (this.failing !== step) {
        log.warn(step === 'lookup' ? 'public IP check failed' : 'host A record update failed', { error: err });
      }
      this.failing = step;
    }
  }

  start(): void {
    if (this.every.started) return;
    // Once right away, then on the configured interval.
    this.every.start();
    log.info(`started (schedule ${this.dns.settings().ddnsSchedule})`);
  }

  stop(): void {
    this.every.stop();
  }

  /** Restart with current settings (call after DNS settings change). */
  reschedule(): void {
    this.stop();
    this.start();
  }

  status() {
    return {
      /** Whether DNS is set up and on. The IP is looked up either way, so `running` doesn't say that. */
      enabled: this.dns.enabled,
      running: this.every.started,
      lastIp: this.lastIp,
      lastCheck: this.lastCheck,
      lastError: this.lastError,
      intervalSeconds: this.dns.settings().ddnsIntervalSeconds,
      schedule: this.dns.settings().ddnsSchedule,
    };
  }
}
