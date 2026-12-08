import type { DnsService } from '../services/dnsService.js';
import { getLogger } from '../lib/logger.js';
import { Scheduled } from '../lib/schedule.js';
import { t } from '../lib/i18n.js';

const log = getLogger('ddns');

/**
 * Dynamic-DNS job. On an interval it asks an external "what's my IP" service for
 * the host's current public IP and, if it changed, updates the single shared
 * `host.<base>` A record. Every server's SRV record targets that name, so one
 * update follows the WAN IP for all servers at once.
 *
 * Interval and IP-check URL come from the DB-backed DNS settings, so `reschedule()`
 * (called after the settings change) restarts the job with current values and
 * starts/stops it as DNS is enabled/disabled.
 */
export class DdnsJob {
  private readonly every = new Scheduled('ddns', () => this.dns.settings().ddnsSchedule, () => this.runOnce(), { fallback: '*/5 * * * *' });
  private lastError?: string;
  private lastIp?: string;
  private lastCheck?: string;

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
    if (!this.dns.enabled) return;
    this.lastCheck = new Date().toISOString();
    try {
      const ip = await this.detectPublicIp();
      const changed = await this.dns.ensureHostARecord(ip);
      this.lastIp = ip;
      this.lastError = undefined;
      if (changed) log.info(`updated host A record → ${ip}`);
    } catch (err) {
      this.lastError = (err as Error).message;
      log.warn('check failed', { error: err });
    }
  }

  start(): void {
    if (!this.dns.enabled) {
      log.info('DNS not configured — DDNS job idle');
      return;
    }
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
