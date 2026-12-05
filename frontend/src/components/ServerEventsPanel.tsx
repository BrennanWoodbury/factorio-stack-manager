import { useState } from 'react';
import { api } from '../api';
import type { ServerEvent } from '../types';
import { useRestarts } from '../useRestarts';
import { HistoryList, type HistoryEntry } from './HistoryList';
import { Panel } from './Panel';
import { useLoad } from '../useLoad';

type Group = 'all' | 'lifecycle' | 'changes' | 'saves' | 'restarts';

const GROUPS: Record<Exclude<Group, 'all'>, { label: string; kinds: ServerEvent['kind'][] }> = {
  lifecycle: { label: 'Starts, stops and updates', kinds: ['created', 'start', 'stop', 'restart', 'update', 'failed'] },
  changes: { label: 'Settings, mods and template', kinds: ['settings', 'mods', 'template'] },
  saves: { label: 'Saves, backups and restores', kinds: ['restore', 'save', 'backup'] },
  restarts: { label: 'Restart countdowns', kinds: ['countdown', 'delayed', 'canceled', 'warning'] },
};

const TONES: Partial<Record<ServerEvent['kind'], HistoryEntry['tone']>> = {
  created: 'good', start: 'good', stop: 'bad', failed: 'bad', restart: 'change', update: 'change', restore: 'change',
};

const LABELS: Record<ServerEvent['kind'], string> = {
  created: 'Created',
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
  update: 'Update',
  failed: 'Failed',
  settings: 'Settings',
  mods: 'Mods',
  template: 'Template',
  restore: 'Restore',
  save: 'Save',
  backup: 'Backup',
  countdown: 'Countdown',
  delayed: 'Delayed',
  canceled: 'Canceled',
  warning: 'Warning',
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
  const events: ServerEvent[] | null = data?.events ?? null;

  const shown: HistoryEntry[] | null = events && events
    .filter((e) => group === 'all' || GROUPS[group].kinds.includes(e.kind))
    .map((e) => ({ ...e, label: LABELS[e.kind] ?? e.kind, tone: TONES[e.kind], failed: e.kind === 'failed' }));

  return (
    <Panel
      title="History"
      titleId="server-history-title"
      note="What happened to this server, newest first: starts, stops, restarts, updates, changes to its settings, mods and template, saves and restores, and who did each."
    >
      <div className="row items-center gap-8 mb-12">
        <label htmlFor="server-history-show" className="m-0">Show</label>
        <select id="server-history-show" className="w-auto" value={group} onChange={(e) => setGroup(e.target.value as Group)}>
          <option value="all">Everything</option>
          {Object.entries(GROUPS).map(([key, g]) => <option key={key} value={key}>{g.label}</option>)}
        </select>
      </div>
      <HistoryList
        error={error}
        entries={shown}
        label="Server history entries"
        empty={events?.length === 0 ? 'Nothing has happened to this server yet.' : 'Nothing of this kind yet.'}
      />
    </Panel>
  );
}
