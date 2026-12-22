import { useState } from 'react';
import { api } from '../api';
import type { ServerEvent } from '../types';
import { useRestarts } from '../useRestarts';
import { HistoryList, type HistoryEntry } from './HistoryList';
import { Panel } from './Panel';
import { useLoad } from '../useLoad';
import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';
import { t } from '../i18n';

/** Mentions of autosaves ("autosave #12") and of saves that still exist, as links to them on the Saves tab. */
function linkSaves(message: string, saves: string[]): ReactNode {
  const names = saves.filter(Boolean).sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(autosave #\\d+${names.length ? `|\\b(?:${names.join('|')})\\b` : ''})`, 'gi');
  const parts = message.split(pattern);
  if (parts.length === 1) return message;
  return parts.map((part, i) => {
    if (i % 2 === 0) return part;
    const serial = /^autosave #(\d+)$/i.exec(part)?.[1];
    const open = serial ? `autosave:${serial}` : `save:${saves.find((n) => n.toLowerCase() === part.toLowerCase()) ?? part}`;
    return <Link key={i} to={`?tab=saves&open=${encodeURIComponent(open)}`}>{part}</Link>;
  });
}

type Group = 'all' | 'lifecycle' | 'changes' | 'players' | 'saves' | 'restarts';

const GROUPS: Record<Exclude<Group, 'all'>, { label: string; kinds: ServerEvent['kind'][] }> = {
  lifecycle: { get label() { return t('server_events_panel.starts_stops_and_updates'); }, kinds: ['created', 'start', 'stop', 'restart', 'update', 'failed'] },
  changes: { get label() { return t('server_events_panel.settings_mods_and_template'); }, kinds: ['settings', 'mods', 'template'] },
  players: { get label() { return t('server_events_panel.kicks_bans_admins_and_whitelist'); }, kinds: ['players'] },
  saves: { get label() { return t('server_events_panel.saves_backups_and_restores'); }, kinds: ['restore', 'save', 'backup'] },
  restarts: { get label() { return t('server_events_panel.restart_countdowns'); }, kinds: ['countdown', 'delayed', 'canceled', 'warning'] },
};

const TONES: Partial<Record<ServerEvent['kind'], HistoryEntry['tone']>> = {
  created: 'good', start: 'good', stop: 'bad', failed: 'bad', restart: 'change', update: 'change', restore: 'change',
};

const LABELS: Record<ServerEvent['kind'], string> = {
  get created() { return t('server_events_panel.created'); },
  get start() { return t('server_events_panel.start'); },
  get stop() { return t('server_events_panel.stop'); },
  get restart() { return t('server_events_panel.restart'); },
  get update() { return t('server_events_panel.update'); },
  get failed() { return t('server_events_panel.failed'); },
  get settings() { return t('server_events_panel.settings'); },
  get mods() { return t('server_events_panel.mods'); },
  get template() { return t('server_events_panel.template'); },
  get players() { return t('server_events_panel.players'); },
  get restore() { return t('server_events_panel.restore'); },
  get save() { return t('server_events_panel.save'); },
  get backup() { return t('server_events_panel.backup'); },
  get countdown() { return t('server_events_panel.countdown'); },
  get delayed() { return t('server_events_panel.delayed'); },
  get canceled() { return t('server_events_panel.canceled'); },
  get warning() { return t('server_events_panel.warning'); },
};

/** Everything that happened to a server, newest first, and who did it. */
export function ServerEventsPanel({ id, refresh }: {
  id: string;
  /** Changes when the server does, so new entries show. */
  refresh?: string;
}) {
  const [group, setGroup] = useState<Group>('all');
  const restart = useRestarts()[id]?.state;

  const { data, error } = useLoad(() => api.serverEvents(id), [id, refresh, restart]);
  const points = useLoad(() => api.restorePoints(id), [id, refresh], { onError: 'silent' }).data;
  const saveNames = points?.points.map((p) => p.name) ?? [];
  const events: ServerEvent[] | null = data?.events ?? null;

  const shown: HistoryEntry[] | null = events && events
    .filter((e) => group === 'all' || GROUPS[group].kinds.includes(e.kind))
    .map((e) => ({
      ...e, label: LABELS[e.kind] ?? e.kind, tone: TONES[e.kind], failed: e.kind === 'failed',
      message: e.kind === 'restore' || e.kind === 'save' ? linkSaves(e.message, saveNames) : e.message,
    }));

  return (
    <Panel
      title={t('server_events_panel.history')}
      titleId="server-history-title"
      note={t('server_events_panel.what_happened_to_this_server_newest')}
      actions={
        <select className="w-auto" aria-label={t('server_events_panel.show')} value={group} onChange={(e) => setGroup(e.target.value as Group)}>
          <option value="all">{t('server_events_panel.everything')}</option>
          {Object.entries(GROUPS).map(([key, g]) => <option key={key} value={key}>{g.label}</option>)}
        </select>
      }
    >
      <HistoryList
        error={error}
        entries={shown}
        label={t('server_events_panel.server_history_entries')}
        empty={events?.length === 0 ? t('server_events_panel.nothing_has_happened_to_this_server') : t('server_events_panel.nothing_of_this_kind_yet')}
      />
    </Panel>
  );
}
