import type { DB } from '../db/index.js';
import { kvGet, kvSet } from '../db/index.js';
import type { DnsRecordRow, ServerRow } from '../db/models.js';
import { CloudflareClient, type CloudflareRecord, type SrvData } from '../lib/cloudflare.js';
import { CloudflareError, DnsSettingsConflictError } from '../lib/errors.js';
import { getLogger } from '../lib/logger.js';
import { scheduleFromSeconds } from '../lib/schedule.js';

const log = getLogger('dns');
import {
  dnsEnabled,
  serverDnsEnabled,
  deriveHostRecordName,
  deriveLegacyHostRecordName,
  getDnsSettings,
  setDnsSettings,
  dnsSwitch,
  setStoredHostRecordName,
  storedHostRecordName,
  type DnsSettings,
  type DnsSettingsPatch,
} from './dnsSettings.js';
import { t } from '../lib/i18n.js';

const KV_HOST_A_RECORD_ID = 'host_a_record_id';
const KV_LAST_PUBLIC_IP = 'last_public_ip';
const KV_DNS_HOST_LABEL_MIGRATED = 'dns_host_label_migrated';

export interface DnsReconcileRecordResult {
  type: 'A' | 'SRV';
  name: string;
  serverId?: string;
  ok: boolean;
  action?: 'created' | 'updated';
  error?: string;
}

export interface DnsReconcileResult {
  ok: boolean;
  lastRun: string;
  publicIp?: string;
  records: DnsReconcileRecordResult[];
}

interface InternalRecordResult extends DnsReconcileRecordResult {
  recordId?: string;
  content?: string;
  created?: boolean;
}

interface InternalReconcileResult {
  result: DnsReconcileResult;
  records: InternalRecordResult[];
}

/**
 * Owns all Cloudflare DNS state for the app:
 *  - one SRV record per server: `_factorio._udp.<subdomain>.<base>` → host:port
 *  - one shared A record `host.<base>` that every SRV target points at, kept in
 *    sync with the current public IP by the DDNS job.
 *
 * All settings live in the DB (edited from the dashboard) and are read on each
 * call, so config changes take effect without a restart. When DNS isn't fully
 * configured, every method is a safe no-op so the app runs fine with players
 * connecting by IP:port.
 */
export class DnsService {
  private lastReconciliation?: DnsReconcileResult;
  private activationTail: Promise<void> = Promise.resolve();

  constructor(private readonly db: DB) {}

  /** Current settings snapshot. */
  settings(): DnsSettings {
    return getDnsSettings(this.db);
  }

  get enabled(): boolean {
    return dnsEnabled(this.settings());
  }

  /** A Cloudflare client from current settings, or undefined when DNS is off. */
  private cf(s: DnsSettings = this.settings()): CloudflareClient | undefined {
    if (!dnsEnabled(s)) return undefined;
    return new CloudflareClient(s.cloudflareToken, s.cloudflareZoneId);
  }

  /** The hostname players connect to for a given server. */
  connectHost(subdomain: string): string | undefined {
    const { baseDomain } = this.settings();
    if (!baseDomain) return undefined;
    return `${subdomain}.${baseDomain}`;
  }

  private srvData(s: DnsSettings, subdomain: string, port: number): SrvData {
    return {
      service: '_factorio',
      proto: '_udp',
      name: `${subdomain}.${s.baseDomain}`,
      priority: 0,
      weight: 0,
      port,
      target: s.hostRecordName,
    };
  }

  private fullSrvName(s: DnsSettings, subdomain: string): string {
    return `_factorio._udp.${subdomain}.${s.baseDomain}`;
  }

  private candidateSettings(candidate: DnsSettingsPatch = {}): DnsSettings {
    const current = this.settings();
    const baseDomain =
      candidate.baseDomain === undefined
        ? current.baseDomain
        : candidate.baseDomain.trim().toLowerCase().replace(/\.$/, '');
    const settings = {
      revision: current.revision,
      baseDomain,
      hostRecordName: deriveHostRecordName(baseDomain),
      cloudflareZoneId:
        candidate.cloudflareZoneId === undefined
          ? current.cloudflareZoneId
          : candidate.cloudflareZoneId.trim(),
      cloudflareZoneName: current.cloudflareZoneName,
      cloudflareToken:
        candidate.cloudflareToken === undefined
          ? current.cloudflareToken
          : candidate.cloudflareToken.trim(),
      ddnsIntervalSeconds: candidate.ddnsIntervalSeconds ?? current.ddnsIntervalSeconds,
      ddnsSchedule: candidate.ddnsSchedule ?? (candidate.ddnsIntervalSeconds !== undefined ? scheduleFromSeconds(candidate.ddnsIntervalSeconds) : current.ddnsSchedule),
      ipCheckUrl:
        candidate.ipCheckUrl === undefined ? current.ipCheckUrl : candidate.ipCheckUrl.trim(),
    };
    return { ...settings, enabled: candidate.enabled ?? dnsSwitch(this.db, settings) };
  }

  private async detectPublicIp(url: string): Promise<string> {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(t('dns.errors.ip_http', { status: response.status }));
    const publicIp = (await response.text()).trim();
    const octets = publicIp.split('.');
    if (
      octets.length !== 4 ||
      octets.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)
    ) {
      throw new Error(t('dns.errors.ip_odd', { reply: publicIp.slice(0, 64) }));
    }
    return publicIp;
  }

  private srvRowFor(serverId: string): DnsRecordRow | undefined {
    return this.db
      .prepare<DnsRecordRow>(
        "SELECT * FROM dns_records WHERE server_id = ? AND type = 'SRV' ORDER BY id DESC LIMIT 1",
      )
      .get(serverId);
  }

  /** Create the SRV record for a newly-created server. */
  async createServerSrv(server: ServerRow): Promise<void> {
    const s = this.settings();
    const cf = this.cf(s);
    if (!cf || !serverDnsEnabled(server)) return;
    const name = this.fullSrvName(s, server.subdomain);
    const data = this.srvData(s, server.subdomain, server.game_port);
    // A record left at this name, such as from a server deleted while DNS was off, is taken over.
    const made = await tryCreate(() => cf.createSrv(name, data), () => cf.findRecords('SRV', name));
    const record = 'created' in made ? made.created : await cf.updateSrv(made[0].id, name, data);
    this.db
      .prepare(
        `INSERT INTO dns_records (server_id, type, name, cloudflare_record_id, content)
         VALUES (?, 'SRV', ?, ?, ?)`,
      )
      .run(
        server.id,
        this.fullSrvName(s, server.subdomain),
        record.id,
        `${s.hostRecordName}:${server.game_port}`,
      );
  }

  /**
   * Make Cloudflare match a server's current intent: after a subdomain rename or
   * port change, and after the server's own DNS toggle flips either way. A server
   * opted out of DNS has its record removed rather than updated; one opted back in
   * gets a fresh record, since none is tracked.
   */
  async updateServerSrv(server: ServerRow): Promise<void> {
    const s = this.settings();
    const cf = this.cf(s);
    if (!cf) return;
    if (!serverDnsEnabled(server)) return this.deleteServerSrv(server.id);
    const existing = this.srvRowFor(server.id);
    const data = this.srvData(s, server.subdomain, server.game_port);
    if (existing?.cloudflare_record_id) {
      await cf.updateSrv(
        existing.cloudflare_record_id,
        this.fullSrvName(s, server.subdomain),
        data,
      );
      this.db
        .prepare('UPDATE dns_records SET name = ?, content = ? WHERE id = ?')
        .run(
          this.fullSrvName(s, server.subdomain),
          `${s.hostRecordName}:${server.game_port}`,
          existing.id,
        );
    } else {
      await this.createServerSrv(server);
    }
  }

  /** Remove a server's SRV record from Cloudflare and our bookkeeping. */
  async deleteServerSrv(serverId: string): Promise<void> {
    const cf = this.cf();
    const rows = this.db
      .prepare<DnsRecordRow>("SELECT * FROM dns_records WHERE server_id = ? AND type = 'SRV'")
      .all(serverId);
    for (const row of rows) {
      if (cf && row.cloudflare_record_id) {
        // Best-effort: if the record was already removed at Cloudflare, ignore.
        try {
          await cf.deleteRecord(row.cloudflare_record_id);
        } catch (err) {
          log.warn(`failed to delete SRV ${row.name}`, { error: err });
        }
      }
      this.db.prepare('DELETE FROM dns_records WHERE id = ?').run(row.id);
    }
  }

  /**
   * Ensure the shared host A record matches `ip`. Creates it if missing, updates
   * it if changed, no-ops if already correct. Returns whether a change was made.
   */
  async ensureHostARecord(ip: string): Promise<boolean> {
    const s = this.settings();
    const cf = this.cf(s);
    if (!cf) return false;
    const lastIp = kvGet(this.db, KV_LAST_PUBLIC_IP);
    let recordId = kvGet(this.db, KV_HOST_A_RECORD_ID);

    // Reconcile our cached record id against Cloudflare if we don't have one.
    if (!recordId) {
      const found = await cf.findRecords('A', s.hostRecordName);
      if (found.length > 0) {
        recordId = found[0].id;
        kvSet(this.db, KV_HOST_A_RECORD_ID, recordId);
        if (found[0].content === ip) {
          kvSet(this.db, KV_LAST_PUBLIC_IP, ip);
          return false;
        }
      }
    } else if (lastIp === ip) {
      return false; // fast path: nothing changed since last check
    }

    if (recordId) {
      await cf.updateA(recordId, s.hostRecordName, ip);
    } else {
      const created = await cf.createA(s.hostRecordName, ip);
      kvSet(this.db, KV_HOST_A_RECORD_ID, created.id);
    }
    kvSet(this.db, KV_LAST_PUBLIC_IP, ip);
    return true;
  }

  /**
   * One-time migration for the "Factorio Stack Manager" rebrand: DNS_HOST_LABEL
   * changed, which changes the real Cloudflare hostname every SRV record targets.
   * Idempotent and safe to call on every boot — the kv guard makes it a no-op once
   * done, and it's a no-op for any install where DNS was never configured.
   *
   * Deliberately a self-contained routine rather than relying on reconcile()'s
   * existing topology-diff logic: that path only cleans up the old A record for
   * installs that already have KV_HOST_A_RECORD_ID cached, and has no CNAME step.
   * Order matters and mirrors the requirement this migration exists to satisfy:
   * the new A record must be confirmed before any SRV is repointed at it (so a
   * player's client never resolves a target with nothing behind it yet), and the
   * old record is only touched last, best-effort, and never recreated afterward.
   */
  async migrateHostLabelRename(): Promise<void> {
    if (kvGet(this.db, KV_DNS_HOST_LABEL_MIGRATED) === '1') return;

    const s = this.settings();
    const cf = this.cf(s);
    if (!cf) {
      // DNS off/unconfigured: nothing to migrate. Left unmarked so that turning
      // DNS on later still runs the migration once, against real settings.
      return;
    }

    const oldName = deriveLegacyHostRecordName(s.baseDomain);
    const newName = s.hostRecordName;
    if (!oldName || !newName || oldName === newName) {
      kvSet(this.db, KV_DNS_HOST_LABEL_MIGRATED, '1');
      return;
    }

    let newARecordId: string;
    let ip: string;
    try {
      ip = kvGet(this.db, KV_LAST_PUBLIC_IP) ?? (await this.detectPublicIp(s.ipCheckUrl));
      const found = await cf.findRecords('A', newName);
      if (found.length > 0) {
        newARecordId = found[0].id;
        await cf.updateA(newARecordId, newName, ip);
      } else {
        const created = await cf.createA(newName, ip);
        newARecordId = created.id;
      }
    } catch (err) {
      log.warn('host-label migration deferred, will retry next start', { error: err });
      return; // marker stays unset
    }

    const servers = this.db
      .prepare<ServerRow>("SELECT * FROM servers WHERE lifecycle = 'active' ORDER BY created_at ASC")
      .all();
    let allServersOk = true;
    for (const server of servers) {
      const row = this.srvRowFor(server.id);
      if (!row?.cloudflare_record_id) continue; // untracked — an ordinary sync creates it correctly
      try {
        const name = this.fullSrvName(s, server.subdomain);
        await cf.updateSrv(row.cloudflare_record_id, name, this.srvData(s, server.subdomain, server.game_port));
        this.db
          .prepare('UPDATE dns_records SET content = ? WHERE id = ?')
          .run(`${newName}:${server.game_port}`, row.id);
      } catch (err) {
        allServersOk = false;
        log.warn(
          `host-label migration: failed to repoint SRV for server ${server.id}`, { error: err },
        );
      }
    }

    if (!allServersOk) {
      // Not every SRV is repointed yet. Leave the marker unset so the next start
      // retries — the A-record steps above are safely idempotent to redo, and
      // servers that already succeeded just get a harmless redundant update.
      log.warn('host-label migration deferred, will retry next start: some SRV records were not repointed');
      return;
    }

    kvSet(this.db, KV_HOST_A_RECORD_ID, newARecordId);
    kvSet(this.db, KV_LAST_PUBLIC_IP, ip);
    setStoredHostRecordName(this.db, newName);
    kvSet(this.db, KV_DNS_HOST_LABEL_MIGRATED, '1');

    // Best-effort courtesy, never gates completion above: leave a redirect behind
    // at the old name (or nothing, if it's already gone) so nothing that cached
    // the old hostname goes straight to NXDOMAIN. Never recreates the old name.
    try {
      const oldRecords = await cf.findRecordsByName(oldName);
      const oldA = oldRecords.find((r) => r.type.toUpperCase() === 'A');
      if (oldA) {
        await cf.deleteRecord(oldA.id);
        await cf.createCname(oldName, newName);
      }
    } catch (err) {
      log.warn(
        `host-label migration: could not redirect old host record ${oldName}`, { error: err },
      );
    }
  }

  /**
   * Validate an unsaved candidate configuration without persisting it or changing
   * DNS. Omitted values fall back to the stored settings, which lets an admin test
   * edits without re-entering the masked token.
   */
  async testConnection(
    candidate: DnsSettingsPatch = {},
  ): Promise<{ ok: boolean; zoneName?: string; publicIp?: string; error?: string }> {
    const s = this.candidateSettings(candidate);

    if (!s.cloudflareToken || !s.cloudflareZoneId || !s.baseDomain || !s.hostRecordName) {
      return {
        ok: false,
        error: t('dns.errors.required'),
      };
    }
    try {
      const cf = new CloudflareClient(s.cloudflareToken, s.cloudflareZoneId);
      const zone = await cf.getZone();
      const zoneName = zone.name.trim().toLowerCase().replace(/\.$/, '');
      const belongsToZone = (name: string) => name === zoneName || name.endsWith(`.${zoneName}`);
      if (!belongsToZone(s.baseDomain)) {
        return {
          ok: false,
          zoneName,
          error: t('dns.errors.domain_zone', { zone: zoneName }),
        };
      }
      if (!belongsToZone(s.hostRecordName)) {
        return {
          ok: false,
          zoneName,
          error: t('dns.errors.host_zone', { zone: zoneName }),
        };
      }

      // A read proves that the token is scoped to DNS in this zone without making
      // the test itself mutate customer records. Query every type so an existing
      // CNAME is reported here instead of failing later during activation.
      const hostRecords = await cf.findRecordsByName(s.hostRecordName);
      if (hostRecords.some((record) => record.type.toUpperCase() === 'CNAME')) {
        return {
          ok: false,
          zoneName,
          error: t('dns.errors.cname', { name: s.hostRecordName }),
        };
      }

      const publicIp = await this.detectPublicIp(s.ipCheckUrl).catch((err: Error) => {
        throw new Error(t('dns.errors.public_ip', { error: err.message }));
      });
      return { ok: true, zoneName, publicIp };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  reconciliationStatus(): DnsReconcileResult | undefined {
    return this.lastReconciliation;
  }

  private async executeReconciliation(
    s: DnsSettings,
    knownPublicIp?: string,
    forceCreate = false,
  ): Promise<InternalReconcileResult> {
    const records: InternalRecordResult[] = [];
    const lastRun = new Date().toISOString();
    if (!dnsEnabled(s)) {
      return { result: { ok: false, lastRun, records }, records };
    }

    const cf = new CloudflareClient(s.cloudflareToken, s.cloudflareZoneId);
    let publicIp: string | undefined = knownPublicIp;
    try {
      publicIp ??= await this.detectPublicIp(s.ipCheckUrl);
      // Fresh records when the setup changed, unless Cloudflare already has one by this name.
      const found = forceCreate
        ? await tryCreate(() => cf.createA(s.hostRecordName, publicIp!), () => cf.findRecords('A', s.hostRecordName))
        : await cf.findRecords('A', s.hostRecordName);
      if ('created' in found) {
        records.push({
          type: 'A',
          name: s.hostRecordName,
          ok: true,
          action: 'created',
          recordId: found.created.id,
          content: publicIp,
          created: true,
        });
      } else if (found.length > 0) {
        await cf.updateA(found[0].id, s.hostRecordName, publicIp);
        records.push({
          type: 'A',
          name: s.hostRecordName,
          ok: true,
          action: 'updated',
          recordId: found[0].id,
          content: publicIp,
        });
      } else {
        const created = await cf.createA(s.hostRecordName, publicIp);
        records.push({
          type: 'A',
          name: s.hostRecordName,
          ok: true,
          action: 'created',
          recordId: created.id,
          content: publicIp,
          created: true,
        });
      }
    } catch (err) {
      records.push({
        type: 'A',
        name: s.hostRecordName,
        ok: false,
        error: (err as Error).message,
      });
    }

    const servers = this.db
      .prepare<ServerRow>("SELECT * FROM servers WHERE lifecycle = 'active' ORDER BY created_at ASC")
      .all();
    // Servers opted out of DNS, or without a subdomain, get no record.
    for (const server of servers.filter((x) => serverDnsEnabled(x))) {
      const name = this.fullSrvName(s, server.subdomain);
      const content = `${s.hostRecordName}:${server.game_port}`;
      try {
        const found = forceCreate
          ? await tryCreate(() => cf.createSrv(name, this.srvData(s, server.subdomain, server.game_port)), () => cf.findRecords('SRV', name))
          : await cf.findRecords('SRV', name);
        if ('created' in found) {
          records.push({
            type: 'SRV',
            name,
            serverId: server.id,
            ok: true,
            action: 'created',
            recordId: found.created.id,
            content,
            created: true,
          });
        } else if (found.length > 0) {
          await cf.updateSrv(found[0].id, name, this.srvData(s, server.subdomain, server.game_port));
          records.push({
            type: 'SRV',
            name,
            serverId: server.id,
            ok: true,
            action: 'updated',
            recordId: found[0].id,
            content,
          });
        } else {
          const created = await cf.createSrv(
            name,
            this.srvData(s, server.subdomain, server.game_port),
          );
          records.push({
            type: 'SRV',
            name,
            serverId: server.id,
            ok: true,
            action: 'created',
            recordId: created.id,
            content,
            created: true,
          });
        }
      } catch (err) {
        records.push({
          type: 'SRV',
          name,
          serverId: server.id,
          ok: false,
          error: (err as Error).message,
        });
      }
    }

    const result: DnsReconcileResult = {
      ok: records.every((record) => record.ok),
      lastRun,
      publicIp,
      records: records.map(
        ({ recordId: _recordId, content: _content, created: _created, ...record }) => record,
      ),
    };
    return { result, records };
  }

  private commitBookkeeping(run: InternalReconcileResult): void {
    this.db.transaction(() => {
      const host = run.records.find((record) => record.type === 'A' && record.ok);
      if (host?.recordId && host.content) {
        kvSet(this.db, KV_HOST_A_RECORD_ID, host.recordId);
        kvSet(this.db, KV_LAST_PUBLIC_IP, host.content);
      }
      for (const record of run.records) {
        if (record.type !== 'SRV' || !record.ok || !record.serverId || !record.recordId) continue;
        this.db
          .prepare("DELETE FROM dns_records WHERE server_id = ? AND type = 'SRV'")
          .run(record.serverId);
        this.db
          .prepare(
            `INSERT INTO dns_records (server_id, type, name, cloudflare_record_id, content)
             VALUES (?, 'SRV', ?, ?, ?)`,
          )
          .run(record.serverId, record.name, record.recordId, record.content ?? '');
      }
    })();
  }

  private async deleteCreatedRecords(s: DnsSettings, run: InternalReconcileResult): Promise<void> {
    const cf = new CloudflareClient(s.cloudflareToken, s.cloudflareZoneId);
    for (const record of run.records) {
      if (!record.created || !record.recordId) continue;
      try {
        await cf.deleteRecord(record.recordId);
      } catch (err) {
        log.warn(`failed to roll back ${record.name}`, { error: err });
      }
    }
  }

  private async deleteStaleTrackedRecords(
    oldSettings: DnsSettings,
    oldARecordId: string | undefined,
    oldSrvRows: DnsRecordRow[],
    run: InternalReconcileResult,
  ): Promise<void> {
    if (!oldSettings.cloudflareToken || !oldSettings.cloudflareZoneId) return;
    const host = run.records.find((record) => record.type === 'A' && record.ok);
    const stale: string[] = [];
    if (oldARecordId && host?.recordId && oldARecordId !== host.recordId) stale.push(oldARecordId);
    for (const row of oldSrvRows) {
      const replacement = run.records.find(
        (record) => record.type === 'SRV' && record.ok && record.serverId === row.server_id,
      );
      if (
        row.cloudflare_record_id &&
        replacement?.recordId &&
        row.cloudflare_record_id !== replacement.recordId
      ) {
        stale.push(row.cloudflare_record_id);
      }
    }
    const cf = new CloudflareClient(oldSettings.cloudflareToken, oldSettings.cloudflareZoneId);
    for (const recordId of new Set(stale)) {
      try {
        await cf.deleteRecord(recordId);
      } catch (err) {
        log.warn(`failed to delete stale record ${recordId}`, { error: err });
      }
    }
  }

  /**
   * Save and activate a candidate only after every desired DNS record succeeds.
   * Activations are serialized because Cloudflare validation/reconciliation yields
   * while it performs network I/O. Without this gate, a later-finishing request can
   * persist the settings snapshot it took before another admin's save completed.
   */
  async activateSettings(
    patch: DnsSettingsPatch,
    expectedRevision?: number,
  ): Promise<{ settings: DnsSettings; reconciliation?: DnsReconcileResult }> {
    const previous = this.activationTail;
    let release!: () => void;
    this.activationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.activateSettingsExclusive(patch, expectedRevision);
    } finally {
      release();
    }
  }

  private async activateSettingsExclusive(
    patch: DnsSettingsPatch,
    expectedRevision?: number,
  ): Promise<{ settings: DnsSettings; reconciliation?: DnsReconcileResult }> {
    const current = this.settings();
    if (expectedRevision !== undefined && expectedRevision !== current.revision) {
      throw new DnsSettingsConflictError();
    }
    const candidate = this.candidateSettings(patch);
    if (!dnsEnabled(candidate)) {
      setDnsSettings(this.db, patch);
      this.lastReconciliation = undefined;
      return { settings: this.settings() };
    }

    const tested = await this.testConnection(patch);
    if (!tested.ok) throw new CloudflareError(tested.error ?? t('dns.errors.test_failed'));

    const oldARecordId = kvGet(this.db, KV_HOST_A_RECORD_ID);
    const oldSrvRows = this.db
      .prepare<DnsRecordRow>("SELECT * FROM dns_records WHERE type = 'SRV'")
      .all();
    // Stage distinct records when the namespace/zone changes. If a later record
    // fails, those new records can be deleted without having mutated the working
    // configuration that is still stored in the database.
    const topologyChanged =
      !dnsEnabled(current) ||
      current.cloudflareZoneId !== candidate.cloudflareZoneId ||
      current.baseDomain !== candidate.baseDomain ||
      current.hostRecordName !== candidate.hostRecordName ||
      storedHostRecordName(this.db) !== candidate.hostRecordName;
    const run = await this.executeReconciliation(candidate, tested.publicIp, topologyChanged);
    this.lastReconciliation = run.result;
    if (!run.result.ok) {
      await this.deleteCreatedRecords(candidate, run);
      const failures = run.result.records
        .filter((record) => !record.ok)
        .map((record) => `${record.name}: ${record.error}`)
        .join('; ');
      throw new CloudflareError(t('dns.errors.activation', { failures }));
    }

    setDnsSettings(this.db, {
      ...patch,
      cloudflareZoneName: tested.zoneName ?? '',
    });
    this.commitBookkeeping(run);
    await this.deleteStaleTrackedRecords(current, oldARecordId, oldSrvRows, run);
    return { settings: this.settings(), reconciliation: run.result };
  }

  /** Re-discover and repair every desired record using the stored settings. */
  async reconcile(): Promise<DnsReconcileResult> {
    const settings = this.settings();
    const oldARecordId = kvGet(this.db, KV_HOST_A_RECORD_ID);
    const oldSrvRows = this.db
      .prepare<DnsRecordRow>("SELECT * FROM dns_records WHERE type = 'SRV'")
      .all();
    const run = await this.executeReconciliation(settings);
    // A topology migration may create the new A record before one of the SRV
    // updates fails. Preserve the old bookkeeping and records until the entire
    // desired topology succeeds; the next run rediscovers successful records by
    // name and can finish the swap without stranding an instance.
    if (run.result.ok) {
      this.commitBookkeeping(run);
      await this.deleteStaleTrackedRecords(settings, oldARecordId, oldSrvRows, run);
    }
    this.lastReconciliation = run.result;
    return run.result;
  }
}

/** Cloudflare's answer when a record by that name and type is already there. */
export function isRecordExistsError(err: unknown): boolean {
  return err instanceof CloudflareError && /\b8105[378]\b/.test(err.message);
}

/**
 * Create a record, or when Cloudflare already has one by that name, find it instead so
 * the caller updates it. Records left behind, such as after DNS was turned off, are
 * taken over rather than failing the whole setup.
 */
async function tryCreate<R>(
  create: () => Promise<R>,
  find: () => Promise<CloudflareRecord[]>,
): Promise<{ created: R } | CloudflareRecord[]> {
  try {
    return { created: await create() };
  } catch (err) {
    if (!isRecordExistsError(err)) throw err;
    const found = await find();
    if (found.length === 0) throw err;
    return found;
  }
}
