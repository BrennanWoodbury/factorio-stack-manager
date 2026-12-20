import os from 'node:os';
import crypto from 'node:crypto';
import type { AppConfig } from '../config.js';
import type { DB } from '../db/index.js';
import { kvGet, kvSet } from '../db/index.js';
import type { ServersRepo } from '../db/serversRepo.js';
import type { ModpackRow } from '../db/modpacksRepo.js';
import type { NetworkKind } from '../services/dockerService.js';
import { advanced } from '../services/advancedSettings.js';
import { getLogger } from '../lib/logger.js';
import { Scheduled } from '../lib/schedule.js';

const log = getLogger('telemetry');

/** Local hour (0-23) the nightly re-ping fires at. Offset from the update-check
 * job's 3am so the two don't wake the process at the exact same instant. */
const NIGHTLY_HOUR = 4;

const KV_INSTANCE_ID = 'telemetry_instance_id';

/**
 * A random id generated once per install and persisted in the `kv` table —
 * never derived from IP, MAC, hostname or anything else identifying. This is
 * the only thing that makes a distinct-installs count possible at all: it's
 * sent as a custom event prop because Aptabase's own server-computed identity
 * (IP+UA hashed, rotated every 24h) is intentionally too short-lived for that.
 */
export function getOrCreateInstanceId(db: DB): string {
  const existing = kvGet(db, KV_INSTANCE_ID);
  if (existing) return existing;
  const id = crypto.randomUUID();
  kvSet(db, KV_INSTANCE_ID, id);
  return id;
}

/** Why the ping can't be turned on: TELEMETRY_ENABLED=false, or no collector set. Null when the saved switch decides. */
export type TelemetryLock = 'env' | 'collector' | null;

export function telemetryLock(config: Pick<AppConfig, 'telemetryEnabled' | 'aptabaseHost' | 'aptabaseAppKey'>): TelemetryLock {
  if (!config.telemetryEnabled) return 'env';
  if (!config.aptabaseHost || !config.aptabaseAppKey) return 'collector';
  return null;
}

/** `unraid` when the host's kernel is Unraid's, else `other`. Nothing else about the host is sent. */
export function hostKind(release: string = os.release()): 'unraid' | 'other' {
  return /unraid/i.test(release) ? 'unraid' : 'other';
}

/** How a template's Factorio version is set: following Stable, following Experimental, or a fixed version. */
export function templateVersionKind(tag: string): 'stable' | 'experimental' | 'pinned' {
  return tag === 'stable' ? 'stable' : tag === 'latest' ? 'experimental' : 'pinned';
}

/** Counts and kinds gathered for one ping. Nothing here names a server, domain, player, save or mod. */
export interface PingFacts {
  serverCount: number;
  serversRunning: number;
  serverDrafts: number;
  templatesCustom: number;
  templatesStable: number;
  templatesExperimental: number;
  templatesPinned: number;
  dnsEnabled: boolean;
  network: NetworkKind;
  host: 'unraid' | 'other';
  arch: string;
}

export interface AptabaseEventBody {
  timestamp: string;
  sessionId: string;
  eventName: string;
  systemProps: {
    osName: string;
    osVersion: string;
    appVersion: string;
    sdkVersion: string;
  };
  props: {
    instance_id: string;
    server_count: number;
    servers_running: number;
    server_drafts: number;
    templates_custom: number;
    templates_stable: number;
    templates_experimental: number;
    templates_pinned: number;
    /** Aptabase keeps a boolean prop as the text "true" or "false". */
    dns_enabled: boolean;
    network: NetworkKind;
    host: 'unraid' | 'other';
    arch: string;
  };
}

/**
 * Builds the single ping event. Kept pure/exported so the payload shape is
 * unit-testable without a network call — see EventBody validation rules in
 * aptabase/aptabase (EventBody.cs): sessionId just needs to be <=36 chars (a
 * UUID qualifies), sdkVersion is required, string props are visible in
 * plaintext in ClickHouse's string_props column so nothing sensitive belongs here.
 * Props may be strings, numbers or booleans (stored as "true"/"false").
 */
export function buildPingEvent(config: AppConfig, instanceId: string, facts: PingFacts): AptabaseEventBody {
  return {
    timestamp: new Date().toISOString(),
    sessionId: crypto.randomUUID(),
    eventName: 'heartbeat',
    systemProps: {
      osName: process.platform,
      osVersion: os.release(),
      appVersion: config.appVersion,
      sdkVersion: 'fsm-telemetry/1',
    },
    props: {
      instance_id: instanceId,
      server_count: facts.serverCount,
      servers_running: facts.serversRunning,
      server_drafts: facts.serverDrafts,
      templates_custom: facts.templatesCustom,
      templates_stable: facts.templatesStable,
      templates_experimental: facts.templatesExperimental,
      templates_pinned: facts.templatesPinned,
      dns_enabled: facts.dnsEnabled,
      network: facts.network,
      host: facts.host,
      arch: facts.arch,
    },
  };
}

/** What the job reads besides the servers, so tests can give it plain answers. */
export interface TelemetrySources {
  /** Server Templates, drafts left out (ModpacksRepo.list). */
  templates: () => Pick<ModpackRow, 'builtin' | 'published' | 'factorio_tag'>[];
  /** FSM's own container's network (DockerService.networkKind); never throws. */
  network: () => Promise<NetworkKind>;
  /** The DNS switch: on and configured. */
  dnsEnabled: () => boolean;
}

/**
 * Telemetry ping job: sends one anonymous "heartbeat" event on startup and
 * again every night at {@link NIGHTLY_HOUR} local time, to a self-hosted
 * Aptabase instance. Purely additive to the dashboard — never blocks startup,
 * never throws. Off for good when TELEMETRY_ENABLED=false or either of
 * APTABASE_HOST / APTABASE_APP_KEY is empty (so an unconfigured install never
 * fires requests at a placeholder URL). Otherwise the saved switch on FSM
 * Settings → Advanced decides, read before each send, so turning it off stops
 * the next ping and turning it on waits for the nightly one.
 */
export class TelemetryJob {
  private readonly every = new Scheduled('telemetry', () => `0 ${NIGHTLY_HOUR} * * *`, () => this.runOnce(), { fallback: `0 ${NIGHTLY_HOUR} * * *` });
  private lastSent?: string;
  private lastError?: string;

  constructor(
    private readonly config: AppConfig,
    private readonly db: DB,
    private readonly repo: Pick<ServersRepo, 'list' | 'listDrafts'>,
    private readonly sources: TelemetrySources,
  ) {}

  /** Why the switch can't be turned on, if it can't. */
  lock(): TelemetryLock {
    return telemetryLock(this.config);
  }

  /** Whether a ping would be sent now: nothing locks it and the saved switch is on. */
  enabled(): boolean {
    return this.lock() === null && advanced(this.db).telemetry === 1;
  }

  async facts(): Promise<PingFacts> {
    const servers = this.repo.list();
    const templates = this.sources.templates();
    const published = templates.filter((p) => p.published === 1);
    const kinds = published.map((p) => templateVersionKind(p.factorio_tag));
    return {
      serverCount: servers.length,
      // The status FSM keeps for each server, so no Docker call is needed.
      serversRunning: servers.filter((s) => s.status === 'running').length,
      serverDrafts: this.repo.listDrafts().length,
      templatesCustom: templates.filter((p) => !p.builtin).length,
      templatesStable: kinds.filter((k) => k === 'stable').length,
      templatesExperimental: kinds.filter((k) => k === 'experimental').length,
      templatesPinned: kinds.filter((k) => k === 'pinned').length,
      dnsEnabled: this.sources.dnsEnabled(),
      network: await this.sources.network().catch((): NetworkKind => 'unknown'),
      host: hostKind(),
      arch: process.arch,
    };
  }

  async runOnce(): Promise<void> {
    if (!this.enabled()) return;
    try {
      const event = buildPingEvent(this.config, getOrCreateInstanceId(this.db), await this.facts());
      const res = await fetch(`${this.config.aptabaseHost}/api/v0/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'App-Key': this.config.aptabaseAppKey },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`collector returned HTTP ${res.status}`);
      this.lastSent = new Date().toISOString();
      this.lastError = undefined;
    } catch (err) {
      this.lastError = (err as Error).message;
      log.warn('ping failed', { error: err });
    }
  }

  start(): void {
    const lock = this.lock();
    if (lock === 'env') {
      log.info('disabled (TELEMETRY_ENABLED=false)');
      return;
    }
    if (lock === 'collector') {
      log.info('disabled (APTABASE_HOST / APTABASE_APP_KEY not configured)');
      return;
    }
    if (this.every.started) return;
    this.every.start();
    log.info(`started (nightly at ${NIGHTLY_HOUR}:00 local time${this.enabled() ? '' : ', turned off in FSM Settings → Advanced'})`);
  }

  stop(): void {
    this.every.stop();
  }

  status() {
    return {
      enabled: this.enabled(),
      lock: this.lock(),
      // Read-only here (a GET /api/system/status must not have side effects) —
      // unset until the first ping actually runs and creates it.
      instanceId: kvGet(this.db, KV_INSTANCE_ID),
      lastSent: this.lastSent,
      lastError: this.lastError,
    };
  }
}
