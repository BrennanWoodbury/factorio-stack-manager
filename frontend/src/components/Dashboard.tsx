import InfoOutlined from '@mui/icons-material/InfoOutlined';
import { minutes, useAdvanced } from '../useAdvanced';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import type { DraftDto, Modpack, PortCapacity, Server, ServerStatus, SystemStatus } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { StatusBadge } from './StatusBadge';
import { LifecycleControls } from './LifecycleControls';
import { WorldWarning } from './WorldWarning';
import { RestartAllButton, RestartStatus } from './RestartStatus';
import { ConfirmDialog } from './ConfirmDialog';
import { refreshRestarts } from '../useRestarts';
import { ServerFolder } from './ServerFolder';
import { CopyValue } from './CopyValue';
import { playTime, uptime } from '../uptime';
import { startNewServer } from './NewServerStart';

const SOURCE_LABEL: Record<string, string> = {
  generate: 'New world',
  import: 'Map string',
  save: 'From a save',
};

/** One template's servers and new-server drafts. `template` is null for servers without one. */
interface Group {
  key: string;
  template: Modpack | null;
  servers: Server[];
  drafts: DraftDto[];
}

/** Built-in templates first, then custom ones, each by name; servers without a template last. */
export function groupByTemplate(servers: Server[], drafts: DraftDto[], templates: Modpack[]): Group[] {
  const byId = new Map(templates.map((t) => [t.id, t]));
  const groups = new Map<string, Group>();
  const groupFor = (id: string | null | undefined): Group => {
    const template = (id && byId.get(id)) || null;
    const key = template?.id ?? '';
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, template, servers: [], drafts: [] }));
    return g;
  };
  for (const s of servers) groupFor(s.appliedModpackId).servers.push(s);
  for (const d of drafts) groupFor(d.templateId).drafts.push(d);
  const rank = (g: Group) => (g.template ? (g.template.builtin ? 0 : 1) : 2);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || (a.template?.name ?? '').localeCompare(b.template?.name ?? ''));
}

export function Dashboard({ onOpen }: { onOpen: (id: string) => void }) {
  const navigate = useNavigate();
  const [servers, setServers] = useState<Server[]>([]);
  const [statuses, setStatuses] = useState<Record<string, ServerStatus>>({});
  const [system, setSystem] = useState<SystemStatus | null>(null);
  const [drafts, setDrafts] = useState<DraftDto[]>([]);
  const [templates, setTemplates] = useState<Modpack[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    const [{ servers }, d, t] = await Promise.all([
      api.listServers(),
      api.listDrafts().catch(() => null),
      api.listModpacks().catch(() => null),
    ]);
    setServers(servers);
    if (d) setDrafts(d.drafts);
    if (t) setTemplates(t.modpacks.filter((p) => !p.draftOf));
    setLoaded(true);
    const results = await Promise.all(servers.map((s) => api.status(s.id).catch(() => null)));
    const map: Record<string, ServerStatus> = {};
    results.forEach((r, i) => {
      if (r) map[servers[i].id] = r;
    });
    setStatuses(map);
  }, []);

  useEffect(() => {
    void refresh();
    void api.systemStatus().then(setSystem).catch(() => {});
    const t = setInterval(() => void refresh(), 5000);
    const t2 = setInterval(() => void api.systemStatus().then(setSystem).catch(() => {}), 10000);
    return () => {
      clearInterval(t);
      clearInterval(t2);
    };
  }, [refresh]);

  const groups = groupByTemplate(servers, drafts, templates);
  return (
    <>
      <SystemPanel
        system={system}
        counts={{
          drafts: drafts.length,
        }}
      />

      <div className="spread" style={{ marginBottom: 14 }}>
        <h2 style={{ margin: 0 }}>Servers ({servers.length})</h2>
        <div className="row">
          <RestartAllButton />
          <StopAllButton servers={servers} statuses={statuses} onDone={() => void refresh()} />
          <button className="primary" onClick={() => navigate('/servers/new')}>
            + New server
          </button>
        </div>
      </div>

      {loaded && groups.length === 0 && (
        <div className="panel muted">No servers yet. Create one to get started.</div>
      )}

      {/* Two columns that stack on their own, so a long group doesn't push the next row down.
          Groups alternate left and right; on a narrow screen `order` keeps them in sequence. */}
      <div className="server-groups">
        {[0, 1].map((col) => (
        <div key={col} className="server-group-column">
        {groups.map((g, i) => i % 2 === col && (
          <TemplateGroup
            key={g.key}
            order={i}
            group={g}
            statuses={statuses}
            host={system?.dns.enabled && system.dns.hostRecord ? system.dns.hostRecord : null}
            onOpen={onOpen}
            onNew={(id) => {
              // A template's own New server goes straight to a custom server on that template.
              startNewServer('custom', id, 'world').then((draft) => navigate(`/servers/new/${draft}`), (err: Error) => toastError(err.message));
            }}
            onOpenTemplate={(id) => navigate(`/modpacks/${id}`)}
            onResume={(id) => navigate(`/servers/new/${id}`)}
            onChanged={() => void refresh()}
          />
        ))}
        </div>
        ))}
      </div>
    </>
  );
}

/** Stop every running server at once, after asking. */
function StopAllButton({ servers, statuses, onDone }: {
  servers: Server[];
  statuses: Record<string, ServerStatus>;
  onDone: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = servers.filter((s) => statuses[s.id]?.running ?? s.status === 'running');
  if (running.length === 0) return null;
  const players = running.reduce((n, s) => n + (statuses[s.id]?.players?.count ?? 0), 0);
  const stopAll = async () => {
    setAsking(false);
    setBusy(true);
    const results = await Promise.allSettled(running.map((s) => api.stop(s.id)));
    const failed = running.filter((_, i) => results[i].status === 'rejected');
    if (failed.length > 0) toastError(`Couldn't stop ${failed.map((s) => s.name).join(', ')}`);
    else toastSuccess(`Stopped ${running.length} server${running.length === 1 ? '' : 's'}`);
    setBusy(false);
    onDone();
  };
  return (
    <>
      <button className="tint-red" disabled={busy} onClick={() => setAsking(true)}>
        {busy ? 'Stopping…' : `Stop all (${running.length})`}
      </button>
      {asking && (
        <ConfirmDialog
          title={`Stop ${running.length} running server${running.length === 1 ? '' : 's'}?`}
          body={`${running.map((s) => s.name).join(', ')} stop now. ${players > 0 ? `${players} player${players === 1 ? ' is' : 's are'} online and will be disconnected.` : 'No players are online.'}`}
          confirmLabel="Stop all"
          onCancel={() => setAsking(false)}
          onConfirm={() => void stopAll()}
        />
      )}
    </>
  );
}

function TemplateGroup({ group, order, statuses, host, onOpen, onNew, onOpenTemplate, onResume, onChanged }: {
  group: Group;
  /** Its place among the groups, for one-column layouts. */
  order: number;
  host: string | null;
  statuses: Record<string, ServerStatus>;
  onOpen: (id: string) => void;
  onNew: (templateId: string) => void;
  onOpenTemplate: (id: string) => void;
  onResume: (draftId: string) => void;
  onChanged: () => void;
}) {
  const { template } = group;
  const running = group.servers.filter((s) => statuses[s.id]?.running ?? s.status === 'running');
  const [restarting, setRestarting] = useState(false);
  const countdownText = minutes(useAdvanced().restartCountdownMinutes);
  const restartAll = async (countdown: boolean) => {
    setRestarting(false);
    await run(async () => {
      for (const s of running) {
        if (countdown) await api.startRestartCountdown(s.id);
        else await api.restart(s.id);
      }
      await refreshRestarts().catch(() => {});
    }, countdown ? `Restarts in ${countdownText} started` : 'Restarted');
    onChanged();
  };
  return (
    <section className="server-group" style={{ order }} aria-label={template?.name ?? 'No template'}>
      <div className="server-group-head">
        <div>
          <h3>
            {template ? <Link to={`/modpacks/${template.id}`}>{template.name}</Link> : 'No template'}
          </h3>
          <div className="small muted">
            {template ? [template.builtin ? 'Built-in' : 'Custom', template.runsVersion && `Factorio ${template.runsVersion}`].filter(Boolean).join(' · ') : 'Servers that don\'t use a Server Template'}
          </div>
        </div>
        {template && (
          <div className="row">
            <button className="tint-accent small" onClick={() => onNew(template.id)}>New server</button>
            <button className="small" onClick={() => onOpenTemplate(template.id)}>Open template</button>
            <button
              className="tint-blue small"
              disabled={running.length === 0}
              title={running.length === 0 ? 'None of its servers are running' : undefined}
              onClick={() => setRestarting(true)}
            >
              Restart all
            </button>
          </div>
        )}
      </div>
      {group.servers.map((s) => (
        <ServerCard key={s.id} server={s} status={statuses[s.id]} inTemplate={!!template} host={host} onOpen={onOpen} onChanged={onChanged} />
      ))}
      {group.drafts.map((d) => (
        <DraftCard key={d.id} draft={d} onResume={onResume} onChanged={onChanged} />
      ))}
      {restarting && template && (
        <ConfirmDialog
          title={`Restart ${running.length} server${running.length === 1 ? '' : 's'} on ${template.name}?`}
          body={`Restart in ${countdownText} warns players in chat first, like an automatic restart. Restart now disconnects them right away.`}
          confirmLabel={`Restart in ${countdownText}`}
          danger={false}
          extra={<button onClick={() => void restartAll(false)}>Restart now</button>}
          onCancel={() => setRestarting(false)}
          onConfirm={() => void restartAll(true)}
        />
      )}
    </section>
  );
}

function ServerCard({ server: s, status: st, inTemplate, host, onOpen, onChanged }: {
  server: Server;
  /** DNS's host record, without a port. Without DNS, only the port shows. */
  host: string | null;
  inTemplate: boolean;
  status: ServerStatus | undefined;
  onOpen: (id: string) => void;
  onChanged: () => void;
}) {
  const status = st?.status ?? s.status;
  const running = st?.running ?? s.status === 'running';
  // A stopped server is one line: its name and Start. One that needs looking at keeps its card.
  if (status === 'stopped' && !running && !s.worldWarning) {
    return (
      <div className="server-card server-row server-collapsed" onClick={() => onOpen(s.id)}>
        <strong>{s.name}</strong>
        <span className="row" style={{ alignItems: 'center', gap: 10 }}>
          <StatusBadge status={status} />
          <LifecycleControls id={s.id} running={false} onChanged={onChanged} small />
        </span>
      </div>
    );
  }
  return (
    <div className="server-card server-row" onClick={() => onOpen(s.id)}>
      <div className="spread">
        <strong style={{ fontSize: 15 }}>{s.name}</strong>
        <span className="row" style={{ alignItems: 'center', gap: 10 }}>
          {running && st?.players && (
            <span className="small muted" title="Players online">
              👥 {st.players.count}
              {s.maxPlayers > 0 ? ` / ${s.maxPlayers}` : ''}
            </span>
          )}
          <StatusBadge status={status} />
        </span>
      </div>
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <div className="small muted server-addresses">
          {host && s.connectHost && <CopyValue label="Subdomain" value={s.connectHost} />}
          <span>Port: <span className="mono">{s.gamePort}</span></span>
          <ServerFolder folder={s.folder} short />
        </div>
        <div className="small muted server-times">
          {running && uptime(st?.startedAt) && <span title="Time since it started">Up {uptime(st?.startedAt)}</span>}
          {s.playTime && (
            <span title={`In-game time, read every 10 minutes while it runs. Last read ${new Date(s.playTime.at).toLocaleString()}.`}>
              Played {playTime(s.playTime.seconds)}
            </span>
          )}
        </div>
      </div>
      {/* A template's group already says which Factorio version it runs. */}
      {!inTemplate && <div className="small muted">Factorio {st?.factorioVersion ?? 'unavailable'}</div>}
      <WorldWarning server={s} onChanged={onChanged} />
      <RestartStatus id={s.id} onChanged={onChanged} />
      <div className="row server-row-actions">
        <LifecycleControls id={s.id} running={running} onChanged={onChanged} small />
      </div>
    </div>
  );
}

function DraftCard({ draft: d, onResume, onChanged }: {
  draft: DraftDto;
  onResume: (id: string) => void;
  onChanged: () => void;
}) {
  const [discarding, setDiscarding] = useState(false);
  const name = d.name || 'Unnamed new server';
  return (
    <div className="server-card server-row server-draft" onClick={() => onResume(d.id)}>
      <div className="spread">
        <strong style={{ fontSize: 15 }}>{name}</strong>
        <span className="badge draft">Draft</span>
      </div>
      <div className="small muted">Not created yet · {SOURCE_LABEL[d.source] ?? d.source}</div>
      <div className="row server-row-actions">
        <button className="tint-accent small" onClick={(e) => { e.stopPropagation(); onResume(d.id); }}>Resume</button>
        <button className="danger ghost small" onClick={(e) => { e.stopPropagation(); setDiscarding(true); }}>Discard</button>
      </div>
      {discarding && (
        <div onClick={(e) => e.stopPropagation()}>
          <ConfirmDialog
            title={`Discard "${name}"?`}
            body="This new server and what you set up for it are deleted."
            confirmLabel="Discard"
            onCancel={() => setDiscarding(false)}
            onConfirm={async () => {
              setDiscarding(false);
              try {
                await api.discardDraft(d.id);
                onChanged();
              } catch (err) {
                toastError((err as Error).message);
              }
            }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Ports unavailable out of the range. Counts what this manager allocated plus what
 * other containers hold, because both are equally unusable — a range that looks
 * empty while something else occupies it promises capacity that isn't there.
 */
function PortStat({ label, ports }: { label: string; ports: PortCapacity }) {
  const unavailable = ports.used + ports.external;
  return (
    <div
      className="stat"
      title={
        ports.external > 0
          ? `${ports.used} allocated by this manager, ${ports.external} in use by other containers`
          : undefined
      }
    >
      <div className="n">
        {unavailable}
        <span className="muted" style={{ fontSize: 14 }}>
          /{ports.total}
        </span>
      </div>
      <div className="l">
        {label}
        {ports.external > 0 && (
          <span className="muted"> · {ports.external} outside</span>
        )}
      </div>
    </div>
  );
}

/** New servers not created yet. Running, stopped and crash looping counts are in the header. */
interface Counts {
  drafts: number;
}

function CountStat({ n, label, color }: { n: number; label: string; color?: string }) {
  return (
    <div className="stat">
      <div className="n" style={{ color: n > 0 ? color : 'var(--muted)' }}>{n}</div>
      <div className="l">{label}</div>
    </div>
  );
}

function SystemPanel({ system, counts }: { system: SystemStatus | null; counts: Counts }) {
  return (
    <div className="panel system-bar">
      <div className="row" style={{ gap: 12 }}>
        {counts.drafts > 0 && <CountStat n={counts.drafts} label="Not created yet" color="var(--accent)" />}
        {system && <>
        <div className="stat">
          <div className="n" style={{ color: system.docker.ok ? 'var(--green)' : 'var(--red)' }}>
            {system.docker.ok ? 'OK' : 'DOWN'}
          </div>
          <div className="l">Docker</div>
        </div>
        <PortStat label="Game ports used" ports={system.ports.game} />
        <PortStat label="RCON ports used" ports={system.ports.rcon} />
        {system.dns.enabled && (
          <div className="stat">
            <div className="n" style={{ color: 'var(--green)' }}>ON</div>
            <div className="l">DNS automation</div>
          </div>
        )}
        {system.version && (
          <div className="stat">
            <div className="n mono" style={{ fontSize: 15 }}>
              {system.version}
            </div>
            <div className="l">
              Version{' '}
              <span className="version-help">
                <button type="button" aria-label="About this version" aria-describedby="manager-version-tip">
                  <InfoOutlined style={{ fontSize: 16, verticalAlign: 'middle' }} />
                </button>
                <span id="manager-version-tip" role="tooltip">
                  This is the version of Factorio Stack Manager currently running on your instance.
                </span>
              </span>
            </div>
            {system.update?.updateAvailable && (
              <a
                href={system.update.url}
                target="_blank"
                rel="noreferrer"
                className="small"
                style={{ display: 'block', marginTop: 4, color: 'var(--accent)' }}
                title={`A newer release, ${system.update.latestVersion}, is out`}
              >
                ↑ v{system.update.latestVersion} available
              </a>
            )}
          </div>
        )}
        {system.dns.enabled && (
          <div className="stat">
            <div className="n mono" style={{ fontSize: 15 }}>
              {system.ddns.lastIp ?? '—'}
            </div>
            <div className="l">Public IP {system.ddns.lastError ? '(error)' : ''}</div>
          </div>
        )}
        </>}
      </div>
      {system?.dns.enabled && (
        <div className="small muted" style={{ marginTop: 10 }}>
          SRV target: <span className="mono">{system.dns.hostRecord}</span> · base domain{' '}
          <span className="mono">{system.dns.baseDomain}</span>
          {system.ddns.lastError && (
            <span style={{ color: 'var(--red)' }}> · DDNS: {system.ddns.lastError}</span>
          )}
        </div>
      )}
      {system && !system.docker.ok && system.docker.error && (
        <div className="small" style={{ color: 'var(--red)', marginTop: 10 }}>
          Docker: {system.docker.error}
        </div>
      )}
    </div>
  );
}
