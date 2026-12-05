import { useEffect, useState } from 'react';
import { api } from '../api';
import type { ServerEvent } from '../types';
import { toastError } from '../ui';
import { useRestarts } from '../useRestarts';
import { TabHead } from './PageHeader';

type Group = 'all' | 'lifecycle' | 'changes' | 'saves' | 'restarts';

const GROUPS: Record<Exclude<Group, 'all'>, { label: string; kinds: ServerEvent['kind'][] }> = {
  lifecycle: { label: 'Starts, stops and updates', kinds: ['created', 'start', 'stop', 'restart', 'update', 'failed'] },
  changes: { label: 'Settings, mods and template', kinds: ['settings', 'mods', 'template'] },
  saves: { label: 'Saves, backups and restores', kinds: ['restore', 'save', 'backup'] },
  restarts: { label: 'Restart countdowns', kinds: ['countdown', 'delayed', 'canceled', 'warning'] },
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
  const [events, setEvents] = useState<ServerEvent[] | null>(null);
  const [group, setGroup] = useState<Group>('all');
  const restart = useRestarts()[id]?.state;

  useEffect(() => {
    let stopped = false;
    api.serverEvents(id).then(
      (r) => !stopped && setEvents(r.events),
      (err: Error) => !stopped && toastError(err.message),
    );
    return () => {
      stopped = true;
    };
  }, [id, refresh, restart]);

  const shown = (events ?? []).filter((e) => group === 'all' || GROUPS[group].kinds.includes(e.kind));

  return (
    <>
      <TabHead
        description="What happened to this server, newest first: starts, stops, restarts, updates, changes to its settings, mods and template, saves, backups and restores, and who did each."
        actions={
          <select aria-label="Show" value={group} onChange={(e) => setGroup(e.target.value as Group)} style={{ width: 'auto' }}>
            <option value="all">Everything</option>
            {Object.entries(GROUPS).map(([key, g]) => <option key={key} value={key}>{g.label}</option>)}
          </select>
        }
      />
      <section className="panel" aria-label="Server history">
        {events === null ? (
          <div className="muted">Loading…</div>
        ) : shown.length === 0 ? (
          <div className="small muted">{events.length === 0 ? 'Nothing has happened to this server yet.' : 'Nothing of this kind yet.'}</div>
        ) : (
          <table className="server-events">
            <tbody>
              {shown.map((e) => (
                <tr key={e.id}>
                  <td className="small muted nowrap">{new Date(e.at).toLocaleString()}</td>
                  <td className="nowrap"><span className={`event-kind event-${e.kind}`}>{LABELS[e.kind] ?? e.kind}</span></td>
                  <td className={e.kind === 'failed' ? 'mod-failed' : undefined}>{e.message}</td>
                  <td className="small muted nowrap">{e.by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
