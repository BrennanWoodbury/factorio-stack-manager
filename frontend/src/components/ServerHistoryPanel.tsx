import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import type { BackupInfo, Checkpoint, HistoryRun, SaveList, Server, ServerHistory } from '../types';
import { manualSaveNames } from '../manualSaveName';
import { toastError, toastSuccess } from '../ui';
import { CurrentWorld } from './CurrentWorld';
import { SaveLibrary } from './SaveLibrary';
import { Collapsible } from './Collapsible';
import { localDate, ReleaseDialog, RestoreDialog } from './CheckpointDialog';

function CheckpointActions({ serverId, checkpoint, onRestore }: {
  serverId: string;
  checkpoint: Checkpoint;
  onRestore: (checkpoint: Checkpoint) => void;
}) {
  if (!checkpoint.available) return <span className="small muted">ZIP expired</span>;
  return <div className="row checkpoint-actions">
    <a className="button-link small" aria-label={`Download #${checkpoint.serial}`}
      href={api.downloadCheckpointUrl(serverId, checkpoint.serial)}>Download</a>
    <button className="small" aria-label={`Restore #${checkpoint.serial}`}
      onClick={() => onRestore(checkpoint)}>Restore</button>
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
      <button className="small" onClick={() => setLimit(limit + 30)}>Show more autosaves</button>}
  </>;
}

function RunDetails({ serverId, run, current, checkpoints, retained, onRestore }: {
  serverId: string;
  retained: Checkpoint[];
  run: HistoryRun;
  current: boolean;
  checkpoints: Checkpoint[];
  onRestore: (checkpoint: Checkpoint) => void;
}) {
  const newest = checkpoints[0]?.serial;
  const oldest = checkpoints[checkpoints.length - 1]?.serial;
  const produced = newest === oldest ? `#${newest}` : `#${oldest}–#${newest}`;
  const source = run.sourceSerial == null ? (run.source === 'Original run' ? 'Original world' : run.source) : `Restored autosave #${run.sourceSerial}`;
  const [expanded, setExpanded] = useState(current);
  return (
    <Collapsible defaultOpen={current} onOpenChange={setExpanded}
      title={<>{source} {current && <span className="badge current-run">Current run</span>}</>}
      hint={<>Started {localDate(run.startedAt)}{run.previousSerial == null ? '' : ` · left behind #${run.previousSerial}`} · {newest == null ? 'no autosaves yet' : `autosaves ${produced}`}</>}>
      {expanded && <>
        {run.source !== 'Original run' && <p className="small">
          Kept by this restore: {retained.length ? retained.map(c => '#' + c.serial).join(', ') : 'none'}
        </p>}
        {run.preRestoreSave && <p className="small">Saved before the restore: {run.preRestoreSave.available
          ? <Link to={`?tab=saves&restoreRun=${run.id}`}>{run.preRestoreSave.name}</Link>
          : <span className="muted">{run.preRestoreSave.name} (deleted)</span>}</p>}
        {checkpoints.length > 0 && <CheckpointList serverId={serverId} checkpoints={checkpoints} onRestore={onRestore} />}
      </>}
    </Collapsible>
  );
}

type Choice = { review: ServerHistory; checkpoint: Checkpoint; releaseRunId?: number };

export function ServerHistoryPanel({ server, openHistory = false, stopped, running, onChanged }: {
  server: Server;
  /** Open the restore history, as an old History tab link does. */
  openHistory?: boolean;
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
  const [searchParams] = useSearchParams();
  // `section` opens the restore history at its runs or its kept autosaves.
  const section = searchParams.get('section');
  const linkedHistory = openHistory || section === 'history' || section === 'runs' || section === 'retained';
  const [historyOpen, setHistoryOpen] = useState(linkedHistory);
  useEffect(() => {
    if (linkedHistory) setHistoryOpen(true);
  }, [linkedHistory, section]);
  // Following a link, or going back, leaves a restore that wasn't confirmed.
  useEffect(() => () => setChoice(null), [section]);
  const timelineHeading = useRef<HTMLHeadingElement>(null);
  const retainedHeading = useRef<HTMLHeadingElement>(null);
  const loaded = history !== null;
  useEffect(() => {
    if (!historyOpen || !loaded || !linkedHistory) return;
    const target = section === 'retained' ? retainedHeading.current : timelineHeading.current;
    target?.scrollIntoView?.({ block: 'start' });
    target?.focus();
  }, [historyOpen, loaded, linkedHistory, section]);
  const linkedRun = searchParams.get('restoreRun');
  const linkedSave = linkedRun && history?.runs.find(run => String(run.id) === linkedRun)?.preRestoreSave;
  const load = useCallback(async () => {
    const request = ++version.current;
    setLoading(true);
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

  const refresh = <button className="small" disabled={loading || busy} onClick={() => void load()}>
    {loading ? 'Refreshing…' : 'Refresh'}
  </button>;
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

  const restores = history ? history.runs.length - 1 : 0;
  return <>
    {catalogError && <p role="alert">Could not load save files. {catalogError}</p>}
    {history && catalog && !error && !catalogError && <CurrentWorld history={history} catalog={catalog} server={server} stopped={stopped} />}
    <section className="panel saves-section" aria-labelledby="autosaves-title">
      <div className="spread">
        <div>
          <h2 id="autosaves-title">Autosaves</h2>
          <p className="muted small">
            Factorio saves the game on its own while it runs. FSM keeps a copy of the newest{history ? ` ${history.keep}` : ''},
            so you can roll the world back to any of them. (See <Link to="?tab=config&section=autosaves">Autosaves in Config</Link>.)
          </p>
        </div>
        <div className="row checkpoint-actions">
          {refresh}
        </div>
      </div>
      {loadStatus}
      {history && (available.length
        ? <CheckpointList serverId={server.id} checkpoints={available} onRestore={restore} />
        : <p className="muted small">
          No autosaves yet. Factorio only autosaves while the game is running, so with Auto-pause when empty on,
          a server nobody is playing on makes none.
        </p>)}
      {held.length > 0 && <Link className="small retained-link" to="?tab=saves&section=retained">
        {`${held.length} older autosave${held.length === 1 ? ' is' : 's are'} kept from earlier restores`}
      </Link>}
    </section>
    {backupError && <p role="alert">Could not load backups. {backupError}</p>}
    {linkedSave && !loading && !linkedSave.available && <p role="status">The pre-restore save “{linkedSave.name}” has been deleted.</p>}
    {catalog && <SaveLibrary server={server} catalog={catalog} backups={backups} stopped={stopped} running={running}
      focusSaveName={linkedSave && !loading && linkedSave.available ? linkedSave.name : undefined}
      showRawSlots={!!history && !error && history.checkpoints.length === 0}
      onChanged={() => { onChanged(); void load(); }} />}
    <section className="restore-history" id="restore-history" aria-label="Restore history">
      <Collapsible key={String(historyOpen)} defaultOpen={historyOpen} onOpenChange={setHistoryOpen}
        title="Restore history"
        hint={history
          ? `${restores === 0 ? 'No restores yet' : `${restores} restore${restores === 1 ? '' : 's'}`} · ${held.length} kept autosave${held.length === 1 ? '' : 's'}`
          : undefined}>
        {historyOpen && <>
          <p className="small muted">
            Restoring an autosave starts the world again from that point. FSM keeps the autosaves from where you left
            off, so you can go back if the restore was a mistake. Release them once you don&apos;t need them.
          </p>
          <section aria-labelledby="retained-heading">
            <h3 id="retained-heading" ref={retainedHeading} tabIndex={-1}>Retained saves</h3>
            {loadStatus}
            {history && (held.length === 0
              ? <p className="muted small">None. Autosaves are only kept like this after a restore.</p>
              : <ul className="history-list">
                {held.map(c => {
                  const open = managed === c.serial;
                  const owners = history.runs.filter(r => c.holds.includes(r.id));
                  return (
                    <li key={c.serial}>
                      <div>
                        <strong>Autosave #{c.serial}</strong>
                        <div className="small muted">{owners.length === 1
                          ? `Kept by the restore on ${localDate(owners[0].startedAt)}`
                          : `Kept by ${owners.length} restores`}</div>
                      </div>
                      <div className="row checkpoint-actions">
                        <CheckpointActions serverId={server.id} checkpoint={c} onRestore={restore} />
                        <button className="small" aria-expanded={open} aria-label={`Manage #${c.serial}`}
                          onClick={() => setManaged(open ? null : c.serial)}>{open ? 'Close' : 'Manage'}</button>
                      </div>
                      {open && <ul className="history-holds">
                        {owners.map(run => <li key={run.id}>
                          <span>{localDate(run.startedAt)} · {run.sourceSerial == null ? run.source : `Restored #${run.sourceSerial}`} · Run {run.id}</span>
                          <button className="small" disabled={loading}
                            aria-label={`Release #${c.serial} hold for run ${run.id}`}
                            onClick={() => setChoice({ checkpoint: c, releaseRunId: run.id, review: history })}>
                            Release from this restore
                          </button>
                        </li>)}
                      </ul>}
                    </li>
                  );
                })}
              </ul>)}
          </section>
          {history && <section aria-labelledby="runs-heading" style={{ marginTop: 16 }}>
            <h3 id="runs-heading" ref={timelineHeading} tabIndex={-1}>Run history</h3>
            <p className="small muted">Each run is the world played from one starting point: the original world, a restore or a loaded save. Newest first.</p>
            <div className="history-runs">
              {history.runs.map((run, index) => <RunDetails key={run.id} serverId={server.id} run={run} current={index === 0}
                retained={held.filter(c => c.holds.includes(run.id))}
                checkpoints={byRun.get(run.id) ?? []} onRestore={restore} />)}
            </div>
          </section>}
        </>}
      </Collapsible>
    </section>
    {choice && (choice.releaseRunId != null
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
