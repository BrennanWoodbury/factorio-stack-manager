import { minutes, useAdvanced } from '../useAdvanced';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import type { DraftDto, Modpack, Server, ServerStatus } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { StatusBadge } from './StatusBadge';
import { LifecycleControls } from './LifecycleControls';
import { WorldWarning } from './WorldWarning';
import { RestartAllButton, RestartStatus } from './RestartStatus';
import { ConfirmDialog } from './ConfirmDialog';
import { refreshRestarts } from '../useRestarts';
import { ServerFolder } from './ServerFolder';
import { CopyValue } from './CopyValue';
import { formatBytes, playTime, uptime, formatTime } from '../format';
import { startNewServer } from './NewServerStart';
import { Button } from './Button';
import AddIcon from '@mui/icons-material/Add';
import Group from '@mui/icons-material/Group';
import { useSystemStatus } from '../useSystemStatus';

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
  const system = useSystemStatus();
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
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const groups = groupByTemplate(servers, drafts, templates);
  return (
    <>

      <div className="spread mb-16">
        <h2 className="m-0">Servers ({servers.length})</h2>
        <div className="row">
          <RestartAllButton />
          <StopAllButton servers={servers} statuses={statuses} onDone={() => void refresh()} />
          <Button variant="primary" icon={<AddIcon fontSize="inherit" />} onClick={() => navigate('/servers/new')}>
            New server
          </Button>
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
      <Button variant="tint-red" disabled={busy} onClick={() => setAsking(true)}>
        {busy ? 'Stopping…' : `Stop all (${running.length})`}
      </Button>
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
            {template?.name ?? 'No template'}
          </h3>
          <div className="small muted">
            {template ? [template.builtin ? 'Built-in' : 'Custom', template.runsVersion && `Factorio ${template.runsVersion}`].filter(Boolean).join(' · ') : 'Servers that don\'t use a Server Template'}
          </div>
        </div>
        {template && (
          <div className="row">
            <Button variant="tint-accent" size="small" onClick={() => onNew(template.id)}>New server</Button>
            <Button size="small" onClick={() => onOpenTemplate(template.id)}>Open template</Button>
            <Button
              variant="tint-blue" size="small"
              disabled={running.length === 0}
              title={running.length === 0 ? 'None of its servers are running' : undefined}
              onClick={() => setRestarting(true)}
            >
              Restart all
            </Button>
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
          extra={<Button onClick={() => void restartAll(false)}>Restart now</Button>}
          onCancel={() => setRestarting(false)}
          onConfirm={() => void restartAll(true)}
        />
      )}
    </section>
  );
}

/** Kept forks, so they aren't forgotten: opens the server's Forks tab. */
function ForkChip({ server }: { server: Server }) {
  const navigate = useNavigate();
  const forks = server.forks;
  if (!forks || forks.count === 0) return null;
  return (
    <Button
      size="small"
      variant="ghost"
      className="badge fork-chip"
      title={`${formatBytes(forks.bytes)} of autosaves kept by forks. Open them to release what you don't need.`}
      onClick={(e) => {
        e.stopPropagation();
        navigate(`/servers/${server.id}?tab=saves&section=forks`);
      }}
    >
      {forks.count === 1 ? '1 fork' : `${forks.count} forks`}
    </Button>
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
        <span className="row items-center gap-12">
          <ForkChip server={s} />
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
        <span className="row items-center gap-12">
          {running && st?.players && (
            <span className="small muted inline-icon" title="Players online">
              <Group fontSize="inherit" aria-hidden /> {st.players.count}
              {s.maxPlayers > 0 ? ` / ${s.maxPlayers}` : ''}
            </span>
          )}
          <ForkChip server={s} />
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
            <span title={`In-game time, read every 10 minutes while it runs. Last read ${formatTime(s.playTime.at)}.`}>
              Played {playTime(s.playTime.seconds)}
            </span>
          )}
          {s.diskBytes != null && (
            <span title="Space this server's own files take: its saves, autosaves and backups. Its template's mods aren't counted.">
              Disk {formatBytes(s.diskBytes)}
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
        <Button variant="tint-accent" size="small" onClick={(e) => { e.stopPropagation(); onResume(d.id); }}>Resume</Button>
        <Button variant="danger-ghost" size="small" onClick={(e) => { e.stopPropagation(); setDiscarding(true); }}>Discard</Button>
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

