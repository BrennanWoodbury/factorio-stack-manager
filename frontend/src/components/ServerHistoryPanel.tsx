import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import type { BackupInfo, Checkpoint, SaveList, Server, ServerHistory } from '../types';
import { manualSaveNames } from '../manualSaveName';
import { toastError, toastSuccess } from '../ui';
import { CurrentWorld } from './CurrentWorld';
import { SaveLibrary } from './SaveLibrary';
import { localDate, ReleaseDialog, ReleaseForkDialog, RestoreDialog } from './CheckpointDialog';
import { Button, ButtonLink } from './Button';
import { PanelHead } from './Panel';
import { TabBar } from './PageHeader';

type SavesTab = 'autosaves' | 'manual' | 'forks';
/** The sub-tab a `section` link opens. Links from before the sub-tabs open Forks. */
const SECTION_TAB: Record<string, SavesTab> = { autosaves: 'autosaves', manual: 'manual', forks: 'forks', history: 'forks', runs: 'forks', retained: 'forks' };

function CheckpointActions({ serverId, checkpoint, onRestore }: {
  serverId: string;
  checkpoint: Checkpoint;
  onRestore: (checkpoint: Checkpoint) => void;
}) {
  if (!checkpoint.available) return <span className="small muted">ZIP expired</span>;
  return <div className="row checkpoint-actions">
    <ButtonLink size="small" aria-label={`Download #${checkpoint.serial}`}
      href={api.downloadCheckpointUrl(serverId, checkpoint.serial)}>Download</ButtonLink>
    <Button size="small" aria-label={`Restore #${checkpoint.serial}`}
      onClick={() => onRestore(checkpoint)}>Restore</Button>
  </div>;
}

function CheckpointList({ serverId, checkpoints, onRestore }: {
  serverId: string;
  checkpoints: Checkpoint[];
  onRestore: (checkpoint: Checkpoint) => void;
}) {
  const [limit, setLimit] = useState(30);
  return <>
    <ul className="history-list">
      {checkpoints.slice(0, limit).map(c => (
        <li key={c.serial}>
          <div><strong>Autosave #{c.serial}</strong> <time className="muted small" dateTime={c.createdAt}>{localDate(c.createdAt)}</time></div>
          <CheckpointActions serverId={serverId} checkpoint={c} onRestore={onRestore} />
        </li>
      ))}
    </ul>
    {checkpoints.length > limit &&
      <Button size="small" onClick={() => setLimit(limit + 30)}>Show more autosaves</Button>}
  </>;
}

type Choice = { review: ServerHistory; checkpoint: Checkpoint; releaseRunId?: number } | { review: ServerHistory; forkRunId: number };

/** How often the Saves tab reloads itself: as often as FSM checks a running server for new autosaves. */
export const AUTO_RELOAD_MS = 30_000;

export function ServerHistoryPanel({ server, stopped, running, onChanged }: {
  server: Server;
  stopped: boolean;
  running: boolean;
  onChanged: () => void;
}) {
  const [history, setHistory] = useState<ServerHistory | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [catalog, setCatalog] = useState<SaveList | null>(null);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [backupError, setBackupError] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [managed, setManaged] = useState<number | null>(null);
  const version = useRef(0);
  const [searchParams, setSearchParams] = useSearchParams();
  // `section` picks the sub-tab: autosaves, manual (saves) or forks.
  const section = searchParams.get('section');
  const tab: SavesTab = (section && SECTION_TAB[section]) || 'autosaves';
  const setTab = (next: SavesTab) => {
    const params = new URLSearchParams(searchParams);
    params.set('section', next);
    setSearchParams(params);
  };
  // Following a link, or going back, leaves a restore that wasn't confirmed.
  useEffect(() => () => setChoice(null), [section]);
  /** `quiet` reloads in the background, without showing it's loading. */
  const load = useCallback(async (quiet = false) => {
    const request = ++version.current;
    if (!quiet) setLoading(true);
    const [timeline, files, archives] = await Promise.allSettled([
      api.getHistory(server.id),
      api.listSaves(server.id),
      api.listBackups(server.id),
    ]);
    if (version.current !== request) return;
    if (timeline.status === 'fulfilled') {
      setHistory(timeline.value);
      setError('');
    } else setError((timeline.reason as Error).message);
    if (files.status === 'fulfilled') {
      setCatalog(files.value);
      setCatalogError('');
    } else setCatalogError((files.reason as Error).message);
    if (archives.status === 'fulfilled') {
      setBackups(archives.value?.backups ?? []);
      setBackupError('');
    } else setBackupError((archives.reason as Error).message);
    setLoading(false);
  }, [server.id]);

  useEffect(() => {
    void load();
    return () => { version.current++; };
  }, [load, server.updatedAt, server.status]);

  // Keep up with FSM, which picks up a running server's new autosaves every 30 seconds,
  // and with saves made elsewhere. Not while hidden, or while something here is under way.
  const quietReload = useRef(() => {});
  quietReload.current = () => {
    if (!document.hidden && !busy && !choice) void load(true);
  };
  useEffect(() => {
    const timer = setInterval(() => quietReload.current(), AUTO_RELOAD_MS);
    return () => clearInterval(timer);
  }, []);

  const restore = (checkpoint: Checkpoint) => history && setChoice({ checkpoint, review: history });
  const cancel = () => setChoice(null);
  const apply = async (mutation: () => Promise<ServerHistory>, success: string, restored = false) => {
    if (busy) return;
    setBusy(true);
    version.current++;
    setLoading(false);
    try {
      const updated = await mutation();
      toastSuccess(success);
      setHistory(updated);
      setError('');
      cancel();
      if (restored) { onChanged(); await load(); }
    } catch (err) {
      if (restored) {
        onChanged();
        void load();
        throw err;
      }
      toastError((err as Error).message);
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        cancel();
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const available = history?.checkpoints.filter(c => c.available) ?? [];
  const held = history?.checkpoints.filter(c => c.holds.length > 0) ?? [];
  const byRun = new Map<number, Checkpoint[]>();
  for (const c of history?.checkpoints ?? []) {
    const group = byRun.get(c.runId);
    if (group) group.push(c);
    else byRun.set(c.runId, [c]);
  }
  const loadStatus = error
    ? <p role="alert">Could not load save history. {error}</p>
    : !history && <p role="status">Loading save history…</p>;

  // A fork is one restore's kept autosaves: the branch it left.
  const forks = history ? history.runs.filter(run => held.some(c => c.holds.includes(run.id))) : [];
  return <>
    {catalogError && <p role="alert">Could not load save files. {catalogError}</p>}
    {history && catalog && !error && !catalogError && <CurrentWorld history={history} catalog={catalog} server={server} stopped={stopped} />}
    <TabBar sub label="Saves sections" current={tab} onChange={setTab} tabs={[
      ['autosaves', 'Autosaves'],
      ['manual', 'Manual saves'],
      ['forks', forks.length > 0 ? `Forks (${forks.length})` : 'Forks'],
    ]} />
    {tab === 'autosaves' && <section className="panel saves-section" aria-labelledby="autosaves-title">
      <PanelHead
        title="Autosaves"
        titleId="autosaves-title"
        note={<>
          Factorio saves the game on its own while it runs. FSM keeps a copy of the newest{history ? ` ${history.keep}` : ''},
          so you can roll the world back to any of them. (See <Link to="?tab=config&section=autosaves">Autosaves in Config</Link>.)
        </>}
      />
      {loadStatus}
      {history && (available.length
        ? <CheckpointList serverId={server.id} checkpoints={available} onRestore={restore} />
        : <p className="muted small">
          No autosaves yet. Factorio only autosaves while the game is running, so with Auto-pause when empty on,
          a server nobody is playing on makes none.
        </p>)}
      {forks.length > 0 && <Link className="small retained-link" to="?tab=saves&section=forks">
        {`${forks.length} fork${forks.length === 1 ? ' is' : 's are'} kept from earlier restores`}
      </Link>}
    </section>}
    {tab === 'manual' && <>
    {backupError && <p role="alert">Could not load backups. {backupError}</p>}
    {catalog && <SaveLibrary server={server} catalog={catalog} backups={backups} history={history} stopped={stopped} running={running}
      showRawSlots={!!history && !error && history.checkpoints.length === 0}
      onChanged={() => { onChanged(); void load(); }} />}
    </>}
    {tab === 'forks' && <section className="panel saves-section" aria-labelledby="forks-title">
      <PanelHead
        title="Forks"
        titleId="forks-title"
        note="Restoring starts the world again from an earlier point. The autosaves you leave behind are kept here as a fork, so you can go back to them, until you release it. Releasing a fork deletes the autosaves nothing else keeps."
      />
      {loadStatus}
      {history && (forks.length === 0
        ? <p className="muted small">No forks. Each restore keeps the autosaves it leaves behind here, unless you choose not to.</p>
        : <ul className="history-list fork-list">
          {forks.map(run => {
            const kept = held.filter(c => c.holds.includes(run.id));
            const open = managed === run.id;
            return (
              <li key={run.id}>
                <div>
                  <strong>Left {localDate(run.startedAt)}</strong>
                  <div className="small muted">
                    {run.sourceSerial == null ? `When ${run.source.toLowerCase().startsWith('new world') ? 'a new world was started' : `${run.source} was restored`}` : `When autosave #${run.sourceSerial} was restored`}
                    {` · ${kept.length} autosave${kept.length === 1 ? '' : 's'} (${kept.map(c => '#' + c.serial).join(', ')})`}
                  </div>
                </div>
                <div className="row checkpoint-actions">
                  <Button size="small" aria-expanded={open} aria-label={`Open the fork left ${localDate(run.startedAt)}`}
                    onClick={() => setManaged(open ? null : run.id)}>{open ? 'Close' : 'Open'}</Button>
                  <Button size="small" variant="danger" disabled={loading}
                    onClick={() => setChoice({ forkRunId: run.id, review: history })}>Release fork</Button>
                </div>
                {open && <ul className="history-holds">
                  {kept.map(c => <li key={c.serial}>
                    <span>Autosave #{c.serial} · {localDate(c.createdAt)}{c.holds.length > 1 ? ' · also in another fork' : ''}</span>
                    <div className="row checkpoint-actions">
                      <CheckpointActions serverId={server.id} checkpoint={c} onRestore={restore} />
                      <Button size="small" disabled={loading} aria-label={`Release #${c.serial} hold for run ${run.id}`}
                        onClick={() => setChoice({ checkpoint: c, releaseRunId: run.id, review: history })}>Release</Button>
                    </div>
                  </li>)}
                </ul>}
              </li>
            );
          })}
        </ul>)}
    </section>}
    {choice && 'forkRunId' in choice && <ReleaseForkDialog history={choice.review} runId={choice.forkRunId} busy={busy} onCancel={cancel}
      onConfirm={() => void apply(() => {
        const held = choice.review.checkpoints.filter(c => c.holds.includes(choice.forkRunId)).map(c => c.serial);
        return api.releaseFork(server.id, choice.forkRunId, {
          expectedHolds: held, expectedLatest: choice.review.checkpoints[0]?.serial ?? null, expectedKeep: choice.review.keep,
        });
      }, 'Fork released')} />}
    {choice && !('forkRunId' in choice) && (choice.releaseRunId != null
      ? <ReleaseDialog history={choice.review} checkpoint={choice.checkpoint} runId={choice.releaseRunId}
          busy={busy} onCancel={cancel} onConfirm={() => void apply(
            () => api.releaseHold(server.id, choice.checkpoint.serial, choice.releaseRunId!, {
              expectedHolds: choice.checkpoint.holds, expectedLatest: choice.review.checkpoints[0]?.serial ?? null,
              expectedKeep: choice.review.keep,
            }), `Released hold on #${choice.checkpoint.serial} for run ${choice.releaseRunId}`,
          )} />
      : <RestoreDialog history={choice.review} checkpoint={choice.checkpoint}
          running={running} saveNames={manualSaveNames(catalog, server.saveName)}
          busy={busy} onCancel={cancel} onConfirm={selection => apply(
            () => api.restoreCheckpoint(server.id, choice.checkpoint.serial, selection),
            `Restored autosave #${choice.checkpoint.serial}`, true,
          )} />)}
  </>;
}
