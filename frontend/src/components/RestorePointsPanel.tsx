import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import Download from '@mui/icons-material/Download';
import Undo from '@mui/icons-material/Undo';
import UploadFile from '@mui/icons-material/UploadFile';
import Unarchive from '@mui/icons-material/Unarchive';
import Add from '@mui/icons-material/Add';
import Public from '@mui/icons-material/Public';
import Save from '@mui/icons-material/Save';
import Storage from '@mui/icons-material/Storage';
import Settings from '@mui/icons-material/Settings';
import PushPin from '@mui/icons-material/PushPin';
import ChevronRight from '@mui/icons-material/ChevronRight';
import { api } from '../api';
import type { FileFacts, OldBackup, PointKind, PointRef, RestorePoint, RestorePointsView, SaveRun, SaveTree, Server, TreeAutosave } from '../types';
import { formatBytes, formatTime, playTime } from '../format';
import { run } from '../ui';
import { useLoad } from '../useLoad';
import { askConfirm, askText } from './ConfirmHost';
import { Button, ButtonLink } from './Button';
import { ErrorLine, Loading } from './Loading';
import { Modal } from './Modal';
import { Panel } from './Panel';
import { ChoiceCards } from './ChoiceCards';

/** How often the tab reloads itself: as often as FSM checks a running server for new autosaves. */
export const AUTO_RELOAD_MS = 30_000;

/** Autosaves a branch shows before "N older autosaves". */
const RECENT_AUTOSAVES = 5;

const KIND: Record<PointKind, string> = {
  saved: 'Saved',
  uploaded: 'Uploaded',
  starting: 'Starting world',
  'before-restore': 'Before restore',
  'before-new-world': 'Before new world',
  'before-update': 'Before update',
  'too-new': 'Too new to load',
  'missing-mods': 'Before mods were lost',
  backup: 'Backup',
  'old-scheduled': 'Old scheduled backup',
  'autosave-kept': 'Kept autosave',
  'added-by-hand': 'Added by hand',
};

/**
 * The tag on a save in the list: Saved (someone made it), Automatic (FSM made it before something
 * risky), or Left off here (the world as it was when a restore or new world left this branch). The
 * finer kind is in its details.
 */
const tagFor = (kind: PointKind): string =>
  kind === 'before-restore' || kind === 'before-new-world' ? 'Left off here'
    : kind === 'saved' || kind === 'uploaded' || kind === 'autosave-kept' || kind === 'added-by-hand' ? 'Saved' : 'Automatic';

const ORIGIN: Record<SaveTree['origin'], string> = {
  created: 'Made with the server',
  uploaded: 'Uploaded',
  'new-world': 'New world',
  imported: 'Added from a file',
};

/** What the right pane shows: a branch, or the saves not in a timeline yet. */
type Selection = { type: 'run'; id: number } | { type: 'tree'; id: number } | { type: 'loose' };

/** A save whose details are open. */
type Item = { type: 'autosave'; autosave: TreeAutosave } | { type: 'point'; point: RestorePoint } | { type: 'backup'; backup: OldBackup };

const playedFor = (facts: Partial<FileFacts>) => (facts.ticks != null ? playTime(facts.ticks / 60) : '');

/**
 * What a restore does to the branches, in words, by the same rules the server uses: a save from
 * the branch being played starts a branch after it, leaving that branch its later autosaves; one
 * from another branch of the timeline starts a branch from it; one in another timeline switches
 * to that timeline. Nothing is deleted either way.
 */
function restoreOutcome(view: RestorePointsView, ref: PointRef): string {
  const run = (id: number | null | undefined) => view.runs.find((r) => r.id === id);
  const tree = (id: number | null | undefined) => view.trees.find((t) => t.id === id);
  const playing = run(view.currentRun);
  const here = tree(view.currentTree);
  const leaving = playing ? `"${branchLabel(playing)}"` : 'the branch being played';
  let treeId: number | null | undefined;
  let runId: number | null | undefined;
  let after: number | null | undefined;
  if ('serial' in ref) {
    const a = view.autosaves.find((x) => x.serial === ref.serial);
    runId = a?.runId;
    treeId = run(runId)?.treeId;
    after = ref.serial;
  } else if ('save' in ref) {
    const p = view.points.find((x) => x.name === ref.save);
    treeId = p?.tree;
    runId = p?.run;
    after = p?.after;
  } else {
    treeId = view.currentTree;
  }
  if (treeId != null && treeId !== view.currentTree) {
    const target = tree(treeId);
    return `Switches to the timeline ${target ? `"${target.name}"` : 'it belongs to'}. ${here ? `"${here.name}"` : 'The timeline being played'} stays as it is, and you can come back to it.`;
  }
  if (runId === view.currentRun && after != null) {
    const later = view.autosaves.filter((a) => a.runId === view.currentRun && a.available && a.serial > after!).length;
    return later
      ? `Starts a new branch from it. The ${later} autosave${later === 1 ? '' : 's'} after it stay with ${leaving}.`
      : `Starts a new branch from it. Nothing has been autosaved since, so nothing stays behind.`;
  }
  return `Starts a new branch from it. ${leaving[0].toUpperCase()}${leaving.slice(1)} stays as it is, with all its autosaves.`;
}

/** What a branch shows until it's named: where it started. */
const branchOrigin = (r: SaveRun) => (r.sourceSerial === null ? (r.source === 'Original run' ? 'Start' : r.source) : `Restored from ${r.source}`);
const branchLabel = (r: SaveRun) => r.name || branchOrigin(r);

/**
 * A server's Saves: the world it plays, and everything it can go back to. On the left, each
 * timeline (the server's own world, each upload, each new world) and its branches (each restore
 * starts one); on the right, the saves of the branch picked there. Rows have no buttons: a save's
 * details, and what can be done with it, open when it's clicked.
 */
export function RestorePointsPanel({ server, running, onChanged }: { server: Server; running: boolean; onChanged: () => void }) {
  const { data, error, setData } = useLoad(() => api.restorePoints(server.id), [server.id, server.updatedAt, server.status], { every: AUTO_RELOAD_MS });
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  // The branch the right pane shows (the one being played until another is picked), the save whose details
  // are open, and whether the branch's settings are.
  const [selected, setSelected] = useState<Selection | null>(null);
  const [item, setItem] = useState<Item | null>(null);
  const [settings, setSettings] = useState(false);
  // A link from History (`?open=autosave:12` or `?open=save:name`) opens that save, in its branch.
  const [params, setParams] = useSearchParams();
  const wanted = params.get('open');
  useEffect(() => {
    if (!wanted || !data) return;
    const [type, value] = [wanted.slice(0, wanted.indexOf(':')), wanted.slice(wanted.indexOf(':') + 1)];
    if (type === 'autosave') {
      const a = data.autosaves.find((x) => x.serial === Number(value));
      if (a) {
        setSelected({ type: 'run', id: a.runId });
        if (a.available) setItem({ type: 'autosave', autosave: a });
      }
    } else if (type === 'save') {
      const p = data.points.find((x) => x.name === value);
      if (p) {
        setSelected(p.run !== null ? { type: 'run', id: p.run } : p.tree !== null ? { type: 'tree', id: p.tree } : { type: 'loose' });
        setItem({ type: 'point', point: p });
      }
    }
    const next = new URLSearchParams(params);
    next.delete('open');
    setParams(next, { replace: true });
  }, [wanted, data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error && !data) return <ErrorLine message={error} />;
  if (!data) return <Loading />;
  const view = data;
  const shown: Selection = selected && (selected.type === 'loose'
    || (selected.type === 'run' && view.runs.some((r) => r.id === selected.id))
    || (selected.type === 'tree' && view.trees.some((t) => t.id === selected.id))) ? selected : { type: 'run', id: view.currentRun };

  /** Run a change, show what came back, and tell the page. */
  const act = async (fn: () => Promise<RestorePointsView | { view: RestorePointsView }>, done?: string) => {
    setBusy(true);
    await run(async () => {
      const out = await fn();
      setData('view' in out ? out.view : out);
    }, done);
    setBusy(false);
    onChanged();
  };

  const restore = async (ref: PointRef, what: string) => {
    const reason = await askText({
      title: `Restore ${what}?`,
      body: <>
        <p className="m-0 mb-8">{restoreOutcome(view, ref)}</p>
        <p className="m-0 mb-8">
          {running ? 'The server stops, saving its world, then starts on it. ' : 'The server starts on it. '}
          The world it plays now is kept as "Left off here", and Undo puts it back.
        </p>
        <p className="m-0">Say why: it becomes the note on the new branch, and History records it.</p>
      </>,
      label: 'Why go back?',
      confirmLabel: 'Restore',
      validate: (v) => (v.trim() ? null : 'Say why you are restoring.'),
    });
    if (reason) await act(() => api.restorePoint(server.id, ref, reason.trim(), { tree: view.currentTree, run: view.currentRun }), `Restored ${what}`);
  };

  const name = (title: string, initial: string, confirmLabel: string, body?: string) =>
    askText({ title, body, label: 'Name', initial, confirmLabel, validate: (v) => (v.trim() ? null : 'Give it a name.') });

  const saveNow = async () => {
    const n = await name('Save the world now', `saved-${new Date().toISOString().slice(0, 10)}`, 'Save', running ? 'Factorio saves the game as it is right now.' : undefined);
    if (n) await act(async () => { await api.captureSave(server.id, n.trim()); return api.restorePoints(server.id); }, `Saved as ${n.trim()}`);
  };

  const newWorld = async () => {
    const n = await name('Make a new world', 'new-world', 'Make and play it',
      `A fresh map from this server's map settings, as a timeline of its own. ${running ? 'The server stops, then starts on it. ' : 'The server starts on it. '}The world it plays now is kept as a Before new world point.`);
    if (n) await act(() => api.newWorldTree(server.id, n.trim()), `Playing the new world ${n.trim()}`);
  };

  const undo = async () => {
    if (!view.undo) return;
    const yes = await askConfirm({ title: 'Undo the restore?', body: `Puts back the world it replaced (${view.undo.point}). Nothing has been played since the restore, so nothing is lost.`, confirmLabel: 'Undo' });
    if (yes) await act(() => api.undoRestore(server.id), 'Restore undone');
  };

  const keepOnlyThisBranch = async () => {
    const p = view.prune;
    const yes = await askConfirm({
      title: 'Keep only this branch?',
      body: <DeleteList lead={`First the world is saved as it is now (kept-${new Date().toISOString().slice(0, 10)}), in this branch. Then everything in this timeline that isn't on the path to it is deleted:`} summary={p}
        after={p.merges ? `${p.merges === 1 ? 'The earlier branch on the path merges' : `The ${p.merges} earlier branches on the path merge`} into this one, so the timeline has one branch.` : undefined} />,
      confirmLabel: 'Keep only this branch',
    });
    if (yes) await act(() => api.keepOnlyThisBranch(server.id), 'Kept only this branch');
  };

  const deleteWith = async (what: string, summary: () => Promise<{ runs: number; autosaves: number; points: string[]; bytes: number }>, del: () => Promise<{ view: RestorePointsView }>) => {
    let s;
    try {
      s = await summary();
    } catch (err) {
      await run(() => Promise.reject(err));
      return;
    }
    const yes = await askConfirm({
      title: `Delete ${what}?`,
      body: <DeleteList lead="This deletes:" summary={s} />,
      confirmLabel: 'Delete',
    });
    if (yes) await act(del, `Deleted ${what}`);
  };

  return (
    <>
      <CurrentWorldCard view={view} running={running} busy={busy} serverId={server.id} onSave={saveNow} onUndo={undo} onPrune={keepOnlyThisBranch} />
      <div className="saves-panes">
        <Panel
          title="Branches"
          titleId="branches-title"
          className="branches-pane"
          actions={<Button size="small" variant="primary" icon={<Add fontSize="inherit" />} disabled={busy} onClick={() => setAdding(true)}>Add timeline</Button>}
        >
          <BranchList view={view} selected={shown} onSelect={setSelected} />
          <div className="small muted mt-12">
            <span className="disk-use" title="Everything this server keeps: its world, saves and autosaves.">
              <Storage fontSize="inherit" aria-hidden /> <span className="muted">Disk use</span> <strong>{formatBytes(view.diskBytes)}</strong>
            </span>
          </div>
        </Panel>
        <BranchView
          view={view}
          selected={shown}
          serverId={server.id}
          running={running}
          busy={busy}
          onOpen={setItem}
          onSettings={() => setSettings(true)}
          onSelect={setSelected}
        />
      </div>
      {item && (
        <ItemDialog
          item={item}
          view={view}
          serverId={server.id}
          busy={busy}
          onClose={() => setItem(null)}
          onRestore={(ref, what) => { setItem(null); void restore(ref, what); }}
          onPin={(a) => {
            setItem(null);
            void act(() => api.pinAutosave(server.id, a.serial, !a.pinned), a.pinned ? `Unpinned autosave #${a.serial}` : `Pinned autosave #${a.serial}: it won't age out`);
          }}
          onRename={async (p) => {
            setItem(null);
            const n = await name(`Rename ${p.name}`, p.name, 'Rename');
            if (n && n.trim() !== p.name) await act(() => api.updatePoint(server.id, p.name, { name: n.trim() }), `Renamed to ${n.trim()}`);
          }}
          onNote={async (p) => {
            setItem(null);
            const n = await askText({ title: `Note on ${p.name}`, body: 'Leave it empty to clear it.', label: 'Note', initial: p.note, confirmLabel: 'Save', validate: () => null });
            if (n !== null && n.trim() !== p.note) await act(() => api.updatePoint(server.id, p.name, { note: n.trim() }));
          }}
          onDelete={async (p) => {
            setItem(null);
            if (await askConfirm({ title: `Delete ${p.name}?`, body: 'The save is deleted for good.', confirmLabel: 'Delete' })) {
              await act(async () => { await api.deleteSave(server.id, p.name); return api.restorePoints(server.id); }, `Deleted ${p.name}`);
            }
          }}
        />
      )}
      {settings && shown.type !== 'loose' && (
        <BranchDialog
          view={view}
          serverId={server.id}
          running={running}
          runId={shown.type === 'run' && view.runs.filter((x) => x.treeId === view.runs.find((y) => y.id === shown.id)!.treeId).length > 1 ? shown.id : null}
          treeId={shown.type === 'run' ? view.runs.find((x) => x.id === shown.id)!.treeId : shown.id}
          busy={busy}
          onClose={() => setSettings(false)}
          onSave={async (run, tree) => {
            setSettings(false);
            const r = shown.type === 'run' ? view.runs.find((x) => x.id === shown.id) : undefined;
            const t = view.trees.find((x) => x.id === (r ? r.treeId : shown.id))!;
            if (r && run && (run.name !== r.name || run.note !== r.note)) await act(() => api.setRun(server.id, r.id, run));
            if (tree.name !== t.name || tree.note !== t.note) await act(() => api.setTree(server.id, t.id, tree));
          }}
          onDeleteBranch={() => {
            if (shown.type !== 'run') return;
            setSettings(false);
            void deleteWith('this branch', () => api.branchSummary(server.id, shown.id), () => api.deleteBranch(server.id, shown.id));
          }}
          onDeleteTimeline={(t) => {
            setSettings(false);
            void deleteWith(`the timeline ${t.name}`, () => api.treeSummary(server.id, t.id), () => api.deleteTree(server.id, t.id));
          }}
        />
      )}
      {adding && (
        <Modal title="Add a timeline" size="large" onClose={() => setAdding(false)} actions={<Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>}>
          <ChoiceCards choices={[
            { key: 'upload', icon: <UploadFile fontSize="inherit" />, title: 'Upload a save', blurb: 'A save from anywhere. Keep it to play later, or play it now.',
              onPick: () => { setAdding(false); setUploading(true); } },
            { key: 'new-world', icon: <Public fontSize="inherit" />, title: 'New world', blurb: "A fresh map from this server's map settings. The server plays it straight away.",
              onPick: () => { setAdding(false); void newWorld(); } },
            { key: 'import', icon: <Unarchive fontSize="inherit" />, title: 'Import a timeline', blurb: 'A timeline exported from FSM, with its branches, saves and autosaves.',
              onPick: () => { setAdding(false); setImporting(true); } },
          ]} />
        </Modal>
      )}
      {importing && (
        <ImportDialog
          onCancel={() => setImporting(false)}
          onImport={async (file) => {
            setImporting(false);
            await act(async () => {
              const out = await api.importTimeline(server.id, file);
              setSelected({ type: 'tree', id: out.tree });
              return out;
            }, 'Imported the timeline');
          }}
        />
      )}
      {uploading && (
        <UploadDialog
          running={running}
          onCancel={() => setUploading(false)}
          onUpload={async (file, n, switchTo, reason) => {
            setUploading(false);
            await act(() => api.uploadPoint(server.id, file, n, switchTo, reason), switchTo ? `Playing ${n}` : `Uploaded ${n} as a timeline of its own`);
          }}
        />
      )}
    </>
  );
}

function CurrentWorldCard({ view, running, busy, serverId, onSave, onUndo, onPrune }: {
  view: RestorePointsView; running: boolean; busy: boolean; serverId: string; onSave: () => void; onUndo: () => void; onPrune: () => void;
}) {
  // Only on a branch: when the world being played has other runs, or a future it went back from.
  const prunable = view.prune.runs + view.prune.autosaves + view.prune.points.length + view.prune.merges > 0;
  const w = view.world;
  const tree = view.trees.find((t) => t.id === view.currentTree);
  return (
    <Panel
      title="Current world"
      titleId="current-world-title"
      note={w ? [
        w.name,
        tree && tree.name !== w.name && `in ${tree.name}`,
        w.modifiedAt && `saved ${formatTime(w.modifiedAt)}`,
        w.version && `Factorio ${w.version}`,
        playedFor(w) && `${playedFor(w)} played`,
        formatBytes(w.sizeBytes),
      ].filter(Boolean).join(' · ') : 'No world yet: the server makes one when it first starts.'}
      actions={<>
        {/* One copper button at a time: Undo while it's offered, otherwise Save now. */}
        {view.undo && <Button size="small" variant="primary" icon={<Undo fontSize="inherit" />} disabled={busy} onClick={onUndo}>Undo restore</Button>}
        <Button size="small" variant={view.undo ? 'ghost' : 'primary'} icon={<Save fontSize="inherit" />} disabled={busy || !w} onClick={onSave}>Save now</Button>
        {w && <ButtonLink size="small" variant="ghost" icon={<Download fontSize="inherit" />} href={api.downloadSaveUrl(serverId, w.name)}>Download</ButtonLink>}
        {prunable && <Button size="small" variant="danger-ghost" disabled={busy} title="Delete every other branch of this timeline, keeping just the path to now." onClick={onPrune}>Keep only this branch</Button>}
      </>}
    >
      {running && <div className="small muted">Being played now. Autosaves show up below as Factorio makes them.</div>}
      {w && w.missingMods.length > 0 && <div className="small text-warn">Uses mods the template doesn't have on: {w.missingMods.join(', ')}.</div>}
    </Panel>
  );
}


/** The parent branch of each branch: the branch of the autosave it was restored from. */
function parents(view: RestorePointsView): Map<number, number | null> {
  const runOf = new Map(view.autosaves.map((a) => [a.serial, a.runId]));
  return new Map(view.runs.map((r) => [r.id, r.sourceSerial === null ? null : runOf.get(r.sourceSerial) ?? null]));
}

/** The timelines, each with its branches nested under the branch they came from. */
function BranchList({ view, selected, onSelect }: { view: RestorePointsView; selected: Selection; onSelect: (s: Selection) => void }) {
  const parent = parents(view);
  const trees = [...view.trees].sort((a, b) => (a.id === view.currentTree ? -1 : b.id === view.currentTree ? 1 : b.id - a.id));
  const loose = view.points.filter((p) => p.tree === null).length + view.backups.length;
  const item = (r: SaveRun, depth: number): ReactNode[] => {
    const isSelected = selected.type === 'run' && selected.id === r.id;
    const playing = r.id === view.currentRun;
    const children = view.runs.filter((c) => c.treeId === r.treeId && parent.get(c.id) === r.id && c.id !== r.id).sort((a, b) => a.id - b.id);
    return [
      <li key={r.id}>
        <Button
          variant="ghost"
          className={`branch-item${isSelected ? ' selected' : ''}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          aria-current={isSelected ? 'true' : undefined}
          onClick={() => onSelect({ type: 'run', id: r.id })}
        >
          <span className="branch-item-label">{branchLabel(r)}</span>
          {playing && <span className="badge running">Playing</span>}
          <ChevronRight className="branch-item-arrow" fontSize="inherit" aria-hidden />
        </Button>
      </li>,
      ...children.flatMap((c) => item(c, depth + 1)),
    ];
  };
  return (
    <nav aria-label="Timelines and branches" className="branch-list">
      {trees.map((t) => {
        const runs = view.runs.filter((r) => r.treeId === t.id);
        const roots = runs.filter((r) => { const p = parent.get(r.id); return p === null || p === undefined || !runs.some((x) => x.id === p); }).sort((a, b) => a.id - b.id);
        // An upload or new world kept for later has nothing played yet: the timeline itself is the one thing to open.
        if (roots.length === 0) {
          const isSelected = selected.type === 'tree' && selected.id === t.id;
          return (
            <section key={t.id} className="branch-timeline" aria-label={`Timeline ${t.name}`}>
              <ul>
                <li>
                  <Button variant="ghost" className={`branch-item two-line${isSelected ? ' selected' : ''}`} aria-current={isSelected ? 'true' : undefined}
                    onClick={() => onSelect({ type: 'tree', id: t.id })}>
                    <span className="branch-item-label"><strong>{t.name}</strong><span className="small muted">{ORIGIN[t.origin]} · not played yet</span></span>
                    <ChevronRight className="branch-item-arrow" fontSize="inherit" aria-hidden />
                  </Button>
                </li>
              </ul>
            </section>
          );
        }
        // One branch: the timeline is the branch, so it shows as one entry.
        if (runs.length === 1) {
          const only = runs[0];
          const isSelected = selected.type === 'run' && selected.id === only.id;
          return (
            <section key={t.id} className="branch-timeline" aria-label={`Timeline ${t.name}`}>
              <ul>
                <li>
                  <Button variant="ghost" className={`branch-item two-line${isSelected ? ' selected' : ''}`} aria-current={isSelected ? 'true' : undefined}
                    onClick={() => onSelect({ type: 'run', id: only.id })}>
                    <span className="branch-item-label"><strong>{t.name}</strong><span className="small muted">{ORIGIN[t.origin]} · since {formatTime(only.startedAt)}</span></span>
                    {only.id === view.currentRun && <span className="badge running">Playing</span>}
                    <ChevronRight className="branch-item-arrow" fontSize="inherit" aria-hidden />
                  </Button>
                </li>
              </ul>
            </section>
          );
        }
        const isSelected = selected.type === 'tree' && selected.id === t.id;
        return (
          <section key={t.id} className="branch-timeline" aria-label={`Timeline ${t.name}`}>
            <ul>
              <li>
                <Button variant="ghost" className={`branch-item two-line${isSelected ? ' selected' : ''}`} aria-current={isSelected ? 'true' : undefined}
                  onClick={() => onSelect({ type: 'tree', id: t.id })}>
                  <span className="branch-item-label"><strong>{t.name}</strong><span className="small muted">{ORIGIN[t.origin]} · {runs.length} branches</span></span>
                  <ChevronRight className="branch-item-arrow" fontSize="inherit" aria-hidden />
                </Button>
              </li>
              {roots.flatMap((r) => item(r, 1))}
            </ul>
          </section>
        );
      })}
      {loose > 0 && (
        <section className="branch-timeline" aria-label="Not in a timeline yet">
          <ul>
            <li>
              <Button variant="ghost" className={`branch-item${selected.type === 'loose' ? ' selected' : ''}`} onClick={() => onSelect({ type: 'loose' })}>
                <span className="branch-item-label">Not in a timeline yet <span className="small muted">({loose})</span></span>
                <ChevronRight className="branch-item-arrow" fontSize="inherit" aria-hidden />
              </Button>
            </li>
          </ul>
        </section>
      )}
    </nav>
  );
}

/** The saves of the picked branch, newest first, each a row that opens its details. */
function BranchView({ view, serverId, running, selected, busy, onOpen, onSettings, onSelect }: {
  view: RestorePointsView; serverId: string; running: boolean; selected: Selection; busy: boolean; onOpen: (item: Item) => void; onSettings: () => void; onSelect: (s: Selection) => void;
}) {
  const [showAll, setShowAll] = useState<number | null>(null);
  if (selected.type === 'loose') {
    const loose = view.points.filter((p) => p.tree === null);
    return (
      <Panel title="Not in a timeline yet" titleId="branch-title" className="branch-pane" note="Saves added by hand and old backups. Restoring one starts a timeline of its own.">
        <ul className="save-list" aria-label="Saves">
          {loose.map((p) => <SaveRow key={p.name} title={p.name} kind={tagFor(p.kind)} at={p.at} facts={p} onOpen={() => onOpen({ type: 'point', point: p })} />)}
          {view.backups.map((b) => <SaveRow key={b.name} title={b.name} kind={b.kind === 'scheduled' ? 'Old scheduled backup' : 'Backup'} at={b.createdAt} facts={b} onOpen={() => onOpen({ type: 'backup', backup: b })} />)}
        </ul>
      </Panel>
    );
  }
  if (selected.type === 'tree') {
    const t = view.trees.find((x) => x.id === selected.id)!;
    const runs = view.runs.filter((r) => r.treeId === t.id).sort((a, b) => a.id - b.id);
    // The saves it started from (an upload, a new map), and any not made in one of its branches.
    const points = view.points.filter((p) => p.tree === t.id && (p.run === null || !runs.some((r) => r.id === p.run)));
    const note = runs.length ? [ORIGIN[t.origin], `since ${formatTime(t.createdAt)}`, t.note] : [ORIGIN[t.origin], 'not played yet. Restore its save to play it', t.note];
    return (
      <Panel title={t.name} titleId="branch-title" className="branch-pane" note={note.filter(Boolean).join(' · ')}
        actions={<>
          <ExportTimeline view={view} serverId={serverId} treeId={t.id} running={running} />
          <Button size="small" variant="ghost" icon={<Settings fontSize="inherit" />} disabled={busy} onClick={onSettings}>Timeline settings</Button>
        </>}>
        {runs.length > 0 && (
          <>
            <h3 className="m-0 mb-8">Branches</h3>
            <ul className="save-list mb-16" aria-label="Branches">
              {runs.map((r) => (
                <li key={r.id}>
                  <Button variant="ghost" className="save-row" onClick={() => onSelect({ type: 'run', id: r.id })}>
                    <span className="save-row-name">{branchLabel(r)} {r.id === view.currentRun && <span className="badge running">Playing</span>}</span>
                    <span className="save-row-extra small muted">{r.note}</span>
                    <span className="small muted nowrap">{formatTime(r.startedAt)}</span>
                    <span />
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        {points.length > 0 && <h3 className="m-0 mb-8">Saves</h3>}
        <ul className="save-list" aria-label="Saves">
          {points.map((p) => <SaveRow key={p.name} title={p.name} kind={tagFor(p.kind)} at={p.at} facts={p} extra={p.note || undefined} onOpen={() => onOpen({ type: 'point', point: p })} />)}
        </ul>
      </Panel>
    );
  }
  const r = view.runs.find((x) => x.id === selected.id)!;
  const tree = view.trees.find((t) => t.id === r.treeId);
  const children = view.runs.filter((c) => c.sourceSerial !== null && c.id !== r.id);
  const branchesFrom = (serial: number) => children.filter((c) => c.sourceSerial === serial);
  const autosaves = view.autosaves.filter((a) => a.runId === r.id && a.available);
  const all = showAll === r.id;
  const shownAutosaves = all ? autosaves : autosaves.filter((a, i) => i < RECENT_AUTOSAVES || a.pinned || branchesFrom(a.serial).length > 0);
  const hidden = autosaves.length - shownAutosaves.length;
  // The first branch of a timeline also shows the saves the timeline started from (an upload, a new map).
  const first = r.sourceSerial === null && view.runs.filter((x) => x.treeId === r.treeId).every((x) => x.id >= r.id);
  const points = view.points.filter((p) => p.run === r.id || (first && p.tree === r.treeId && (p.run === null || !view.runs.some((x) => x.id === p.run))));
  const items = [
    ...shownAutosaves.map((a) => ({ at: a.createdAt, node: (
      <SaveRow key={`a${a.serial}`} title={`Autosave #${a.serial}`} pinned={a.pinned} at={a.createdAt} facts={a}
        extra={branchesFrom(a.serial).map((c) => `branch ${branchLabel(c)} starts here`).join(' · ') || undefined}
        onOpen={() => onOpen({ type: 'autosave', autosave: a })} />
    ) })),
    ...points.map((p) => ({ at: p.at, node: (
      <SaveRow key={`p${p.name}`} title={p.name} kind={tagFor(p.kind)} at={p.at} facts={p} extra={p.note || undefined}
        onOpen={() => onOpen({ type: 'point', point: p })} />
    ) })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const playing = r.id === view.currentRun;
  const alone = view.runs.filter((x) => x.treeId === r.treeId).length === 1;
  return (
    <Panel
      title={alone && tree ? tree.name : branchLabel(r)}
      titleId="branch-title"
      className="branch-pane"
      note={(alone && tree
        ? [ORIGIN[tree.origin], `since ${formatTime(r.startedAt)}`, playing && 'being played', tree.note]
        : [r.name && branchOrigin(r), tree && `in ${tree.name}`, `started ${formatTime(r.startedAt)}`, playing && 'being played', r.note]
      ).filter(Boolean).join(' · ')}
      actions={<>
        {alone && <ExportTimeline view={view} serverId={serverId} treeId={r.treeId} running={running} />}
        <Button size="small" variant="ghost" icon={<Settings fontSize="inherit" />} disabled={busy} onClick={onSettings}>{alone ? 'Timeline settings' : 'Branch settings'}</Button>
      </>}
    >
      {items.length === 0 ? (
        <div className="small muted">
          {playing ? 'No autosaves yet. Factorio makes one every few minutes while the game runs; Save now keeps the world as it is.' : 'Nothing kept from this branch.'}
        </div>
      ) : (
        <ul className="save-list" aria-label="Saves">{items.map((i) => i.node)}</ul>
      )}
      <AgingNote view={view} treeId={r.treeId} />
      {(hidden > 0 || all) && autosaves.length > RECENT_AUTOSAVES && (
        <Button size="small" variant="ghost" className="mt-8" onClick={() => setShowAll(all ? null : r.id)}>
          {all ? 'Show only the newest autosaves' : `Show ${hidden} older autosave${hidden === 1 ? '' : 's'}`}
        </Button>
      )}
    </Panel>
  );
}

/**
 * When this timeline's autosaves start ageing out. Each timeline keeps its newest `keep`; pinned
 * ones and those of branches you left (kept by the branch you went to) don't count and stay.
 */
function AgingNote({ view, treeId }: { view: RestorePointsView; treeId: number }) {
  const runs = new Set(view.runs.filter((r) => r.treeId === treeId).map((r) => r.id));
  const counted = view.autosaves.filter((a) => a.available && runs.has(a.runId) && !a.pinned && !a.holds.length).sort((a, b) => b.serial - a.serial);
  if (!counted.length) return null;
  const room = view.keep - counted.length;
  const oldest = counted[counted.length - 1];
  return (
    <div className="small muted mt-12">
      {room > 0
        ? `This timeline keeps its newest ${view.keep} autosaves; it has ${counted.length}, so none age out yet.`
        : `This timeline keeps its newest ${view.keep} autosaves. The oldest, #${oldest.serial}, goes at the next autosave: pin it to keep it.`}
    </div>
  );
}

/** Marks a pinned autosave; the tooltip says what that means. */
function PinIcon() {
  return (
    <span className="inline-icon pin-mark" title="Pinned: it never ages out">
      <PushPin fontSize="inherit" aria-label="Pinned" />
    </span>
  );
}

/** One save in the list: what it is, when, and how far in. Clicking opens its details. */
function SaveRow({ title, kind, pinned, at, facts, extra, onOpen }: {
  title: string; kind?: string; pinned?: boolean; at: string; facts: Partial<FileFacts>; extra?: string; onOpen: () => void;
}) {
  return (
    <li>
      <Button variant="ghost" className={`save-row${facts.problem ? ' unusable' : ''}`} onClick={onOpen}>
        <span className="save-row-name">
          {kind && <span className="badge">{kind}</span>} {title}
          {pinned && <PinIcon />}
        </span>
        <span className="save-row-extra small muted">{extra}</span>
        <span className="small muted nowrap">{formatTime(at)}</span>
        <span className="small muted nowrap save-row-played">{playedFor(facts)}</span>
      </Button>
    </li>
  );
}

/** A save's details and what can be done with it. Delete stands apart, on the left. */
function ItemDialog({ item, view, serverId, busy, onClose, onRestore, onPin, onRename, onNote, onDelete }: {
  item: Item; view: RestorePointsView; serverId: string; busy: boolean; onClose: () => void;
  onRestore: (ref: PointRef, what: string) => void; onPin: (a: TreeAutosave) => void;
  onRename: (p: RestorePoint) => void; onNote: (p: RestorePoint) => void; onDelete: (p: RestorePoint) => void;
}) {
  const facts: Partial<FileFacts> = item.type === 'autosave' ? item.autosave : item.type === 'point' ? item.point : item.backup;
  const title = item.type === 'autosave' ? `Autosave #${item.autosave.serial}` : item.type === 'point' ? item.point.name : item.backup.name;
  const ref: PointRef = item.type === 'autosave' ? { serial: item.autosave.serial } : item.type === 'point' ? { save: item.point.name } : { backup: item.backup.name };
  const what = item.type === 'autosave' ? `autosave #${item.autosave.serial}` : item.type === 'point' ? item.point.name : `backup ${item.backup.name}`;
  const download = item.type === 'autosave' ? api.downloadCheckpointUrl(serverId, item.autosave.serial)
    : item.type === 'point' ? api.downloadSaveUrl(serverId, item.point.name) : api.downloadBackupUrl(serverId, item.backup.name);
  const at = item.type === 'autosave' ? item.autosave.createdAt : item.type === 'point' ? item.point.at : item.backup.createdAt;
  const branch = item.type === 'autosave' ? view.runs.find((r) => r.id === item.autosave.runId) : item.type === 'point' && item.point.run !== null ? view.runs.find((r) => r.id === item.point.run) : undefined;
  const rows: [string, ReactNode][] = [
    ['Save type', item.type === 'autosave' ? <>Autosave{item.autosave.pinned && <PinIcon />}</> : item.type === 'point' ? KIND[item.point.kind] ?? item.point.kind : 'Old backup'],
    ['When', formatTime(at)],
    ...(branch ? [['Branch', branchLabel(branch)] as [string, ReactNode]] : []),
    ['Factorio', facts.version ?? 'unknown'],
    ['Played', playedFor(facts) || 'unknown'],
    ['Size', facts.sizeBytes ? formatBytes(facts.sizeBytes) : 'unknown'],
    ...(item.type === 'point' ? [['Note', item.point.note || <span className="muted">none</span>] as [string, ReactNode]] : []),
  ];
  return (
    <Modal
      title={title}
      size="medium"
      onClose={onClose}
      actions={<>
        {item.type === 'point' && <Button variant="danger-ghost" disabled={busy} className="mr-auto" onClick={() => onDelete(item.point)}>Delete</Button>}
        <Button variant="ghost" onClick={onClose}>Close</Button>
        <ButtonLink variant="ghost" icon={<Download fontSize="inherit" />} href={download}>Download</ButtonLink>
        {item.type === 'autosave' && <Button disabled={busy} title={item.autosave.pinned ? 'Let it age out like other autosaves' : 'Keep it: it never ages out'}
          icon={<PushPin fontSize="inherit" />} onClick={() => onPin(item.autosave)}>{item.autosave.pinned ? 'Unpin' : 'Pin'}</Button>}
        <Button variant="primary" disabled={busy || !!facts.problem} title={facts.problem ?? undefined} onClick={() => onRestore(ref, what)}>Restore…</Button>
      </>}
    >
      {facts.problem && <div className="small text-warn mb-12" role="alert">Can't be restored here: {facts.problem}</div>}
      {!!facts.missingMods?.length && <div className="small text-warn mb-12">Restoring it starts the server without mods this save uses, so they're dropped from the world: {facts.missingMods.join(', ')}.</div>}
      <table className="details-table">
        <tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody>
      </table>
      {item.type === 'point' && (
        <div className="row gap-8 mt-12">
          <Button size="small" disabled={busy} onClick={() => onRename(item.point)}>Rename</Button>
          <Button size="small" disabled={busy} onClick={() => onNote(item.point)}>{item.point.note ? 'Change note' : 'Add a note'}</Button>
        </div>
      )}
    </Modal>
  );
}

/**
 * A branch's name and note, its timeline's, and deleting them. Without a branch (a timeline not
 * played yet), just the timeline's.
 */
function BranchDialog({ view, serverId, running, runId, treeId, busy, onClose, onSave, onDeleteBranch, onDeleteTimeline }: {
  view: RestorePointsView; serverId: string; running: boolean; runId: number | null; treeId: number; busy: boolean; onClose: () => void;
  onSave: (run: { name: string; note: string } | null, tree: { name: string; note: string }) => void;
  onDeleteBranch: () => void; onDeleteTimeline: (t: SaveTree) => void;
}) {
  const r = runId === null ? undefined : view.runs.find((x) => x.id === runId);
  const t = view.trees.find((x) => x.id === treeId)!;
  const [runName, setRunName] = useState(r?.name ?? '');
  const [runNote, setRunNote] = useState(r?.note ?? '');
  const [treeName, setTreeName] = useState(t.name);
  const [treeNote, setTreeNote] = useState(t.note);
  // A branch the one being played came from can't go: it holds the way back to now.
  const parent = parents(view);
  let onPath = !r;
  for (let x: number | null | undefined = view.currentRun; r && x != null; x = parent.get(x)) if (x === r.id) { onPath = true; break; }
  const deletable = t.id !== view.currentTree;
  return (
    <Modal
      title={r ? 'Branch settings' : 'Timeline settings'}
      size="medium"
      onClose={onClose}
      actions={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !treeName.trim()} onClick={() => onSave(r ? { name: runName.trim(), note: runNote.trim() } : null, { name: treeName.trim(), note: treeNote.trim() })}>Save</Button>
      </>}
    >
      {r && <>
        <label htmlFor="branch-name">Branch name</label>
        <input id="branch-name" value={runName} maxLength={100} placeholder={branchOrigin(r)} onChange={(e) => setRunName(e.target.value)} />
        <div className="small muted mt-4">Empty shows where it started: {branchOrigin(r)}.</div>
        <label htmlFor="branch-note" className="mt-12">Branch note</label>
        <input id="branch-note" value={runNote} maxLength={1000} onChange={(e) => setRunNote(e.target.value)} />
      </>}
      <label htmlFor="timeline-name" className={r ? 'mt-16' : undefined}>Timeline name</label>
      <input id="timeline-name" value={treeName} maxLength={100} onChange={(e) => setTreeName(e.target.value)} />
      <label htmlFor="timeline-note" className="mt-12">Timeline note</label>
      <input id="timeline-note" value={treeNote} maxLength={1000} onChange={(e) => setTreeNote(e.target.value)} />
      <div className="row gap-8 items-center mt-16">
        <ExportTimeline view={view} serverId={serverId} treeId={t.id} running={running} variant="default" />
        <span className="small muted">One zip of its saves and autosaves, to import on another server.</span>
      </div>
      {(!onPath || deletable) && (
        <div className="danger-zone-inline mt-16">
          {!onPath && <Button size="small" variant="danger-ghost" disabled={busy} onClick={onDeleteBranch}>Delete this branch…</Button>}
          {deletable && <Button size="small" variant="danger-ghost" disabled={busy} onClick={() => onDeleteTimeline(t)}>Delete the timeline {t.name}…</Button>}
        </div>
      )}
    </Modal>
  );
}

/**
 * Download a timeline as one zip. An export needs a file in it: a save, a kept autosave, or the
 * world, which goes in while the server is stopped; until then the button is off and says why.
 */
function ExportTimeline({ view, serverId, treeId, running, variant = 'ghost' }: {
  view: RestorePointsView; serverId: string; treeId: number; running: boolean; variant?: 'ghost' | 'default';
}) {
  const runs = new Set(view.runs.filter((x) => x.treeId === treeId).map((x) => x.id));
  const exportable = view.points.some((p) => p.tree === treeId) || view.autosaves.some((a) => a.available && runs.has(a.runId))
    || (treeId === view.currentTree && !running && !!view.world);
  return exportable
    ? <ButtonLink size="small" variant={variant} icon={<Download fontSize="inherit" />} href={api.exportTimelineUrl(serverId, treeId)}>Export timeline</ButtonLink>
    : <Button size="small" variant={variant} icon={<Download fontSize="inherit" />} disabled title="Nothing to export yet: it gets a save at its first autosave.">Export timeline</Button>;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : one.endsWith('ch') ? 'es' : 's'}`;

/** What a delete removes, one kind per line, then the space it frees. */
function DeleteList({ lead, summary, after }: { lead: string; summary: { runs: number; autosaves: number; points: string[]; bytes: number }; after?: string }) {
  return (
    <>
      <p className="m-0">{lead}</p>
      {summary.runs + summary.autosaves + summary.points.length === 0 ? <p className="m-0 mb-8 muted">Nothing.</p> : <ul className="delete-list">
        {summary.runs > 0 && <li>{plural(summary.runs, 'branch')}</li>}
        {summary.autosaves > 0 && <li>{plural(summary.autosaves, 'autosave')}</li>}
        {summary.points.length > 0 && <li>{plural(summary.points.length, 'restore point')}: {summary.points.join(', ')}</li>}
      </ul>}
      {after && <p className="m-0 mb-8">{after}</p>}
      <p className="m-0">{formatBytes(summary.bytes)} freed. Other timelines aren't affected. This can't be undone.</p>
    </>
  );
}

/** Import a timeline exported from FSM, here or on another install. */
function ImportDialog({ onCancel, onImport }: { onCancel: () => void; onImport: (file: File) => void }) {
  const [file, setFile] = useState<File | null>(null);
  return (
    <Modal
      title="Import a timeline"
      size="medium"
      onClose={onCancel}
      actions={<>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={!file} onClick={() => file && onImport(file)}>Import</Button>
      </>}
    >
      <ul className="small muted mb-12">
        <li>A timeline exported from FSM, on this server or another.</li>
        <li>Its branches, saves and autosaves come with it, with their names, notes and pins.</li>
        <li>It's added beside the others. The server keeps playing what it plays now.</li>
      </ul>
      <label htmlFor="import-timeline-file">Timeline export (.zip)</label>
      <input
        id="import-timeline-file"
        type="file"
        accept=".zip,application/zip"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
    </Modal>
  );
}

/** Upload a save: keep it as a timeline of its own, or switch the server to it now. */
function UploadDialog({ running, onCancel, onUpload }: { running: boolean; onCancel: () => void; onUpload: (file: File, name: string, switchTo: boolean, reason?: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const ready = !!file && !!name.trim();
  return (
    <Modal
      title="Upload a save"
      size="medium"
      onClose={onCancel}
      actions={<>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button disabled={!ready} onClick={() => file && onUpload(file, name.trim(), false)}>Keep it</Button>
        <Button variant="primary" disabled={!ready || !reason.trim()} title={ready && !reason.trim() ? 'Say why you are switching to it first.' : undefined}
          onClick={() => file && onUpload(file, name.trim(), true, reason.trim())}>Switch to it now</Button>
      </>}
    >
      <div className="small muted mb-12">
        An upload is a timeline of its own. Keep it to restore later, or switch to it now: {running ? 'the server stops, then starts on it' : 'the server starts on it'}, and the world it plays now is kept as a Before restore point.
      </div>
      <label htmlFor="upload-point-file">Save file (.zip)</label>
      <input
        id="upload-point-file"
        ref={input}
        type="file"
        accept=".zip,application/zip"
        aria-label="Upload save ZIP"
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          setFile(f);
          if (f && !name) setName(f.name.replace(/\.zip$/i, ''));
        }}
      />
      <label htmlFor="upload-point-name" className="mt-12">Name</label>
      <input id="upload-point-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      <label htmlFor="upload-point-reason" className="mt-12">Why switch to it? (needed to switch now)</label>
      <input id="upload-point-reason" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  );
}
