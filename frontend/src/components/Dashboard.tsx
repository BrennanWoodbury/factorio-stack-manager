import { minutes, useAdvanced } from '../useAdvanced';
import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import type { DraftDto, Modpack, Server, ServerStatus, SystemStatus } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { PortForwardingBanner } from './PortForwardingBanner';
import { UpdateBanner } from './UpdateBanner';
import { ServerSummary } from './ServerSummary';
import { RestartAllButton } from './RestartStatus';
import { ConfirmDialog } from './ConfirmDialog';
import { refreshRestarts } from '../useRestarts';
import { startNewServer } from './NewServerStart';
import { Button } from './Button';
import AddIcon from '@mui/icons-material/Add';
import { useSystemStatus } from '../useSystemStatus';
import { usePoll } from '../usePoll';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

const SOURCE_LABEL: Record<string, string> = {
  get generate() { return t('dashboard.new_world'); },
  get import() { return t('dashboard.map_string'); },
  get save() { return t('dashboard.from_a_save'); },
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
  const byId = new Map(templates.map((template) => [template.id, template]));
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

export function Dashboard({ onOpen }: { onOpen: (id: string, tab?: string) => void }) {
  const navigate = useNavigate();
  const [servers, setServers] = useState<Server[]>([]);
  const [statuses, setStatuses] = useState<Record<string, ServerStatus>>({});
  const system = useSystemStatus();
  const [drafts, setDrafts] = useState<DraftDto[]>([]);
  const [templates, setTemplates] = useState<Modpack[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    const [{ servers }, d, packs] = await Promise.all([
      api.listServers(),
      api.listDrafts().catch(() => null),
      api.listModpacks().catch(() => null),
    ]);
    setServers(servers);
    if (d) setDrafts(d.drafts);
    if (packs) setTemplates(packs.modpacks.filter((p) => !p.draftOf));
    setLoaded(true);
    const results = await Promise.all(servers.map((s) => api.status(s.id).catch(() => null)));
    const map: Record<string, ServerStatus> = {};
    results.forEach((r, i) => {
      if (r) map[servers[i].id] = r;
    });
    setStatuses(map);
  }, []);

  usePoll(refresh, 5000, [refresh]);

  const groups = groupByTemplate(servers, drafts, templates);
  return (
    <>
      {system && servers.length > 0 && <PortForwardingBanner system={system} />}
      {system && <UpdateBanner system={system} />}
      <div className="spread mb-16">
        <h2 className="m-0"><Trans i18nKey="dashboard.servers_2" values={{ length: servers.length }} /></h2>
        <div className="row">
          <RestartAllButton />
          <StopAllButton servers={servers} statuses={statuses} onDone={() => void refresh()} />
          <Button variant="primary" icon={<AddIcon fontSize="inherit" />} onClick={() => navigate('/servers/new')}>
            {t('dashboard.new_server')}
          </Button>
        </div>
      </div>

      {loaded && groups.length === 0 && (
        <div className="panel muted">{t('dashboard.no_servers_yet_create_one_to')}</div>
      )}

      {/* Two columns that stack on their own, so a long group doesn't push the next row down.
          Groups alternate left and right; on a narrow screen `order` keeps them in sequence.
          A lone group takes the whole width and puts its servers two across instead. */}
      <div className={groups.length === 1 ? 'server-groups single' : 'server-groups'}>
        {(groups.length === 1 ? [0] : [0, 1]).map((col) => (
        <div key={col} className="server-group-column">
        {groups.map((g, i) => i % 2 === col && (
          <TemplateGroup
            key={g.key}
            order={i}
            group={g}
            statuses={statuses}
            system={system}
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
    if (failed.length > 0) toastError(t('dashboard.couldnt_stop_value1', { value1: failed.map((s) => s.name).join(', ') }));
    else toastSuccess(t('dashboard.stopped_servers', { count: running.length }));
    setBusy(false);
    onDone();
  };
  return (
    <>
      <Button variant="tint-red" disabled={busy} onClick={() => setAsking(true)}>
        {busy ? t('dashboard.stopping') : t('dashboard.stop_all_length', { length: running.length })}
      </Button>
      {asking && (
        <ConfirmDialog
          title={t('dashboard.stop_running', { count: running.length })}
          body={t('dashboard.stop_now', { names: running.map((s) => s.name).join(', '), players: players > 0 ? t('dashboard.players_disconnected', { count: players }) : t('dashboard.no_players') })}
          confirmLabel={t('dashboard.stop_all')}
          onCancel={() => setAsking(false)}
          onConfirm={() => void stopAll()}
        />
      )}
    </>
  );
}

function TemplateGroup({ group, order, statuses, system, onOpen, onNew, onOpenTemplate, onResume, onChanged }: {
  group: Group;
  /** Its place among the groups, for one-column layouts. */
  order: number;
  system: SystemStatus | null;
  statuses: Record<string, ServerStatus>;
  onOpen: (id: string, tab?: string) => void;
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
    }, countdown ? t('dashboard.restarts_in_countdowntext_started', { countdownText }) : t('dashboard.restarted'));
    onChanged();
  };
  return (
    <section className="server-group" style={{ order }} aria-label={template?.name ?? t('dashboard.no_template')}>
      <div className="server-group-head">
        <div>
          <h3>
            {template?.name ?? t('dashboard.no_template')}
          </h3>
          <div className="small muted">
            {template ? [template.builtin ? t('dashboard.built_in') : t('dashboard.custom'), template.runsVersion && t('dashboard.factorio_runsversion', { runsVersion: template.runsVersion })].filter(Boolean).join(' · ') : t('dashboard.servers_that_dont_use_a_server')}
          </div>
        </div>
        {template && (
          <div className="row">
            <Button variant="tint-accent" size="small" onClick={() => onNew(template.id)}>{t('dashboard.new_server')}</Button>
            <Button size="small" onClick={() => onOpenTemplate(template.id)}>{t('dashboard.open_template')}</Button>
            <Button
              variant="tint-blue" size="small"
              disabled={running.length === 0}
              title={running.length === 0 ? t('dashboard.none_of_its_servers_are_running') : undefined}
              onClick={() => setRestarting(true)}
            >
              {t('dashboard.restart_all')}
            </Button>
          </div>
        )}
      </div>
      <div className="server-group-cards">
        {group.servers.map((s) => (
          <ServerSummary key={s.id} server={s} status={statuses[s.id]} inTemplate={!!template} system={system} onOpen={onOpen} onPlayers={() => onOpen(s.id, 'players')} onChanged={onChanged} />
        ))}
        {group.drafts.map((d) => (
          <DraftCard key={d.id} draft={d} onResume={onResume} onChanged={onChanged} />
        ))}
      </div>
      {restarting && template && (
        <ConfirmDialog
          title={t('dashboard.restart_on_template', { count: running.length, template: template.name })}
          body={t('dashboard.restart_in_countdowntext_warns_players_in', { countdownText })}
          confirmLabel={t('dashboard.restart_in_countdowntext', { countdownText })}
          danger={false}
          extra={<Button onClick={() => void restartAll(false)}>{t('dashboard.restart_now')}</Button>}
          onCancel={() => setRestarting(false)}
          onConfirm={() => void restartAll(true)}
        />
      )}
    </section>
  );
}

function DraftCard({ draft: d, onResume, onChanged }: {
  draft: DraftDto;
  onResume: (id: string) => void;
  onChanged: () => void;
}) {
  const [discarding, setDiscarding] = useState(false);
  const name = d.name || t('dashboard.unnamed_new_server');
  return (
    <div className="server-card server-row server-draft" onClick={() => onResume(d.id)}>
      <div className="spread">
        <strong style={{ fontSize: 15 }}>{name}</strong>
        <span className="badge draft">{t('dashboard.draft')}</span>
      </div>
      <div className="small muted"><Trans i18nKey="dashboard.not_created_yet_2" values={{ source: SOURCE_LABEL[d.source] ?? d.source }} /></div>
      <div className="row server-row-actions">
        <Button variant="tint-accent" size="small" onClick={(e) => { e.stopPropagation(); onResume(d.id); }}>{t('dashboard.resume')}</Button>
        <Button variant="danger-ghost" size="small" onClick={(e) => { e.stopPropagation(); setDiscarding(true); }}>{t('dashboard.discard')}</Button>
      </div>
      {discarding && (
        <div onClick={(e) => e.stopPropagation()}>
          <ConfirmDialog
            title={t('dashboard.discard_name', { name })}
            body={t(d.importTemplateId ? 'dashboard.this_new_server_its_template_deleted' : 'dashboard.this_new_server_and_what_you')}
            confirmLabel={t('dashboard.discard')}
            onCancel={() => setDiscarding(false)}
            onConfirm={async () => {
              setDiscarding(false);
              await run(async () => {
                await api.discardDraft(d.id);
                onChanged();
              });
            }}
          />
        </div>
      )}
    </div>
  );
}

