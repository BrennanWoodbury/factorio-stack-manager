import { useMemo, useRef, useState, type ReactNode } from 'react';
import Download from '@mui/icons-material/Download';
import Undo from '@mui/icons-material/Undo';
import UploadFile from '@mui/icons-material/UploadFile';
import Public from '@mui/icons-material/Public';
import Save from '@mui/icons-material/Save';
import ExpandMore from '@mui/icons-material/ExpandMore';
import ChevronRight from '@mui/icons-material/ChevronRight';
import { api } from '../api';
import type { FileFacts, PointKind, PointRef, RestorePoint, RestorePointsView, SaveRun, SaveTree, Server, TreeAutosave } from '../types';
import { formatBytes, formatTime, playTime } from '../format';
import { run } from '../ui';
import { useLoad } from '../useLoad';
import { askConfirm, askText } from './ConfirmHost';
import { Button, ButtonLink } from './Button';
import { ErrorLine, Loading } from './Loading';
import { Modal } from './Modal';
import { Panel } from './Panel';

/** How often the tab reloads itself: as often as FSM checks a running server for new autosaves. */
export const AUTO_RELOAD_MS = 30_000;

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

const ORIGIN: Record<SaveTree['origin'], string> = {
  created: 'The server\'s own world',
  uploaded: 'Uploaded',
  'new-world': 'New world',
  imported: 'Started from a save',
};

/** One line of the trees table. */
type Row =
  | { type: 'tree'; key: string; depth: number; tree: SaveTree; current: boolean }
  | { type: 'run'; key: string; depth: number; run: SaveRun; current: boolean; onPath: boolean }
  | { type: 'autosave'; key: string; depth: number; autosave: TreeAutosave }
  | { type: 'point'; key: string; depth: number; point: RestorePoint };

const playedFor = (facts: Partial<FileFacts>) => (facts.ticks != null ? playTime(facts.ticks / 60) : '');

/**
 * A server's Saves: the world it plays, and every point it can go back to, as trees. A tree is a
 * world's history: its runs (each restore starts one), nested under the autosave they were
 * restored from, with the autosaves and restore points made in each. Uploads and new worlds are
 * trees of their own. Restoring anything keeps the world it replaces, and Undo puts it back.
 */
export function RestorePointsPanel({ server, running, onChanged }: { server: Server; running: boolean; onChanged: () => void }) {
  const { data, error, setData } = useLoad(() => api.restorePoints(server.id), [server.id, server.updatedAt, server.status], { every: AUTO_RELOAD_MS });
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  if (error && !data) return <ErrorLine message={error} />;
  if (!data) return <Loading />;
  const view = data;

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
    const yes = await askConfirm({
      title: `Restore ${what}?`,
      body: `${running ? 'The server stops, saving its world, then starts' : 'The server starts'} on ${what}. The world it plays now is kept as a Before restore point, and Undo puts it back.`,
      confirmLabel: 'Restore',
    });
    if (yes) await act(() => api.restorePoint(server.id, ref, { tree: view.currentTree, run: view.currentRun }), `Restored ${what}`);
  };

  const name = (title: string, initial: string, confirmLabel: string, body?: string) =>
    askText({ title, body, label: 'Name', initial, confirmLabel, validate: (v) => (v.trim() ? null : 'Give it a name.') });

  const saveNow = async () => {
    const n = await name('Save the world now', `saved-${new Date().toISOString().slice(0, 10)}`, 'Save', running ? 'Factorio saves the game as it is right now.' : undefined);
    if (n) await act(async () => { await api.captureSave(server.id, n.trim()); return api.restorePoints(server.id); }, `Saved as ${n.trim()}`);
  };

  const newWorld = async () => {
    const n = await name('Make a new world', 'new-world', 'Make and play it',
      `A fresh map from this server's map settings, in a tree of its own. ${running ? 'The server stops, then starts on it. ' : 'The server starts on it. '}The world it plays now is kept as a Before new world point.`);
    if (n) await act(() => api.newWorldTree(server.id, n.trim()), `Playing the new world ${n.trim()}`);
  };

  const undo = async () => {
    if (!view.undo) return;
    const yes = await askConfirm({ title: 'Undo the restore?', body: `Puts back the world it replaced (${view.undo.point}). Nothing has been played since the restore, so nothing is lost.`, confirmLabel: 'Undo' });
    if (yes) await act(() => api.undoRestore(server.id), 'Restore undone');
  };

  const note = async (what: string, initial: string, save: (n: string) => Promise<RestorePointsView>) => {
    const n = await askText({ title: `Note on ${what}`, label: 'Note', initial, confirmLabel: 'Save note' });
    if (n !== null) await act(() => save(n.trim()));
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
      body: `This deletes ${s.runs} run${s.runs === 1 ? '' : 's'}, ${s.autosaves} autosave${s.autosaves === 1 ? '' : 's'} and ${s.points.length} restore point${s.points.length === 1 ? '' : 's'}${s.points.length ? ` (${s.points.join(', ')})` : ''}, freeing ${formatBytes(s.bytes)}. It can't be undone.`,
      confirmLabel: 'Delete',
    });
    if (yes) await act(del, `Deleted ${what}`);
  };

  return (
    <>
      <CurrentWorldCard view={view} running={running} busy={busy} serverId={server.id} onSave={saveNow} onUndo={undo} />
      <Panel
        title="Restore points"
        titleId="restore-points-title"
        note={<>
          Each world is a tree: its runs nest under the autosave they were restored from. FSM keeps the newest {view.keep} autosaves of
          each tree, besides those a fork keeps; restore points stay until you delete them. Disk use: {formatBytes(view.diskBytes)}.
        </>}
        actions={<>
          <Button size="small" icon={<UploadFile fontSize="inherit" />} disabled={busy} onClick={() => setUploading(true)}>Upload</Button>
          <Button size="small" icon={<Public fontSize="inherit" />} disabled={busy} onClick={() => void newWorld()}>New world</Button>
        </>}
      >
        <TreesTable
          view={view}
          serverId={server.id}
          busy={busy}
          open={open}
          onToggle={(key, value) => setOpen({ ...open, [key]: value })}
          onRestore={(ref, what) => void restore(ref, what)}
          onKeep={async (a) => {
            const n = await name(`Keep autosave #${a.serial}`, `autosave-${a.serial}`, 'Keep it', 'Kept as a restore point, it never ages out.');
            if (n) await act(() => api.keepAutosave(server.id, a.serial, n.trim()), `Kept as ${n.trim()}`);
          }}
          onPointNote={(p) => void note(p.name, p.note, (n) => api.setPointNote(server.id, p.name, n))}
          onRunNote={(r) => void note('this run', r.note, (n) => api.setRunNote(server.id, r.id, n))}
          onTreeNote={(t) => void note(t.name, t.note, (n) => api.setTree(server.id, t.id, { note: n }))}
          onRenameTree={async (t) => {
            const n = await name('Rename the tree', t.name, 'Rename');
            if (n) await act(() => api.setTree(server.id, t.id, { name: n.trim() }));
          }}
          onDeletePoint={async (p) => {
            if (await askConfirm({ title: `Delete ${p.name}?`, body: 'The restore point is deleted for good.', confirmLabel: 'Delete' })) {
              await act(async () => { await api.deleteSave(server.id, p.name); return api.restorePoints(server.id); }, `Deleted ${p.name}`);
            }
          }}
          onDeleteBranch={(r) => void deleteWith('this branch', () => api.branchSummary(server.id, r.id), () => api.deleteBranch(server.id, r.id))}
          onDeleteTree={(t) => void deleteWith(t.name, () => api.treeSummary(server.id, t.id), () => api.deleteTree(server.id, t.id))}
        />
      </Panel>
      {uploading && (
        <UploadDialog
          running={running}
          onCancel={() => setUploading(false)}
          onUpload={async (file, n, switchTo) => {
            setUploading(false);
            await act(() => api.uploadPoint(server.id, file, n, switchTo), switchTo ? `Playing ${n}` : `Uploaded ${n} as a tree of its own`);
          }}
        />
      )}
    </>
  );
}

function CurrentWorldCard({ view, running, busy, serverId, onSave, onUndo }: {
  view: RestorePointsView; running: boolean; busy: boolean; serverId: string; onSave: () => void; onUndo: () => void;
}) {
  const w = view.world;
  const tree = view.trees.find((t) => t.id === view.currentTree);
  return (
    <Panel
      title="Current world"
      titleId="current-world-title"
      note={w ? [
        w.name,
        tree && `tree ${tree.name}`,
        w.modifiedAt && `saved ${formatTime(w.modifiedAt)}`,
        w.version && `Factorio ${w.version}`,
        playedFor(w) && `${playedFor(w)} played`,
        formatBytes(w.sizeBytes),
      ].filter(Boolean).join(' · ') : 'No world yet: the server makes one when it first starts.'}
      actions={<>
        {view.undo && <Button size="small" variant="primary" icon={<Undo fontSize="inherit" />} disabled={busy} onClick={onUndo}>Undo restore</Button>}
        <Button size="small" icon={<Save fontSize="inherit" />} disabled={busy || !w} onClick={onSave}>Save now</Button>
        {w && <ButtonLink size="small" variant="ghost" icon={<Download fontSize="inherit" />} href={api.downloadSaveUrl(serverId, w.name)}>Download</ButtonLink>}
      </>}
    >
      {running && <div className="small muted">Being played now. Autosaves show up below as Factorio makes them.</div>}
      {w && w.missingMods.length > 0 && <div className="small text-warn">Uses mods the template doesn't have on: {w.missingMods.join(', ')}.</div>}
    </Panel>
  );
}

/** The trees, flattened into indented rows; collapsed parts are left out. */
function useRows(view: RestorePointsView, open: Record<string, boolean>): Row[] {
  return useMemo(() => {
    const rows: Row[] = [];
    const serialRun = new Map(view.autosaves.map((a) => [a.serial, a.runId]));
    // The runs from the current one back to its tree's first, which start open.
    const path = new Set<number>();
    for (let r: number | undefined = view.currentRun; r !== undefined && !path.has(r);) {
      path.add(r);
      const source = view.runs.find((x) => x.id === r)?.sourceSerial;
      r = source != null ? serialRun.get(source) : undefined;
    }
    const isOpen = (key: string, byDefault: boolean) => open[key] ?? byDefault;

    const trees = [...view.trees].sort((a, b) => (a.id === view.currentTree ? -1 : b.id === view.currentTree ? 1 : b.id - a.id));
    for (const tree of trees) {
      const current = tree.id === view.currentTree;
      const treeKey = `tree-${tree.id}`;
      rows.push({ type: 'tree', key: treeKey, depth: 0, tree, current });
      if (!isOpen(treeKey, current)) continue;
      const runs = view.runs.filter((r) => r.treeId === tree.id);
      const inTree = new Set(runs.map((r) => r.id));
      // Points of the tree that no run made, such as the upload or new map it started from.
      for (const point of view.points.filter((p) => p.tree === tree.id && (p.run === null || !inTree.has(p.run)))) {
        rows.push({ type: 'point', key: `point-${point.name}`, depth: 1, point });
      }
      const childrenOf = (serial: number) => runs.filter((r) => r.sourceSerial === serial && serialRun.get(serial) !== r.id);
      const roots = runs.filter((r) => r.sourceSerial === null || !inTree.has(serialRun.get(r.sourceSerial) ?? -1));
      const addRun = (r: SaveRun, depth: number) => {
        const key = `run-${r.id}`;
        rows.push({ type: 'run', key, depth, run: r, current: r.id === view.currentRun, onPath: path.has(r.id) });
        if (!isOpen(key, path.has(r.id))) return;
        const items = [
          ...view.autosaves.filter((a) => a.runId === r.id).map((a) => ({ at: a.createdAt, row: { type: 'autosave' as const, key: `autosave-${a.serial}`, depth: depth + 1, autosave: a } })),
          ...view.points.filter((p) => p.run === r.id).map((p) => ({ at: p.at, row: { type: 'point' as const, key: `point-${p.name}`, depth: depth + 1, point: p } })),
        ].sort((a, b) => b.at.localeCompare(a.at));
        for (const item of items) {
          rows.push(item.row);
          if (item.row.type === 'autosave') for (const child of childrenOf(item.row.autosave.serial)) addRun(child, depth + 2);
        }
      };
      for (const root of roots.sort((a, b) => a.id - b.id)) addRun(root, 1);
    }
    return rows;
  }, [view, open]);
}

function TreesTable(props: {
  view: RestorePointsView;
  serverId: string;
  busy: boolean;
  open: Record<string, boolean>;
  onToggle: (key: string, open: boolean) => void;
  onRestore: (ref: PointRef, what: string) => void;
  onKeep: (a: TreeAutosave) => void;
  onPointNote: (p: RestorePoint) => void;
  onRunNote: (r: SaveRun) => void;
  onTreeNote: (t: SaveTree) => void;
  onRenameTree: (t: SaveTree) => void;
  onDeletePoint: (p: RestorePoint) => void;
  onDeleteBranch: (r: SaveRun) => void;
  onDeleteTree: (t: SaveTree) => void;
}) {
  const { view, serverId, busy } = props;
  const rows = useRows(view, props.open);
  const loose = view.points.filter((p) => p.tree === null);
  const toggle = (key: string, isOpen: boolean) => (
    <Button size="small" variant="ghost" iconOnly aria-label={isOpen ? 'Close' : 'Open'} aria-expanded={isOpen}
      icon={isOpen ? <ExpandMore fontSize="inherit" /> : <ChevronRight fontSize="inherit" />} onClick={() => props.onToggle(key, !isOpen)} />
  );
  const restoreButton = (ref: PointRef, what: string, facts: Partial<FileFacts>) => (
    <Button size="small" disabled={busy || !!facts.problem} title={facts.problem ?? (facts.missingMods?.length ? `Uses mods the template doesn't have on: ${facts.missingMods.join(', ')}` : undefined)}
      onClick={() => props.onRestore(ref, what)}>Restore</Button>
  );
  const facts = (f: Partial<FileFacts>) => <>
    <td className="small muted nowrap">{f.version ?? ''}</td>
    <td className="small muted nowrap">{playedFor(f)}</td>
    <td className="small muted nowrap">{f.sizeBytes ? formatBytes(f.sizeBytes) : ''}</td>
  </>;
  const pointRow = (p: RestorePoint, depth: number, key: string) => (
    <tr key={key}>
      <td style={{ paddingLeft: depth * 20 }}>
        <span className="badge">{KIND[p.kind] ?? p.kind}</span> {p.name}
        {p.note && <div className="small muted">{p.note}</div>}
        {p.problem && <div className="small text-warn">{p.problem}</div>}
      </td>
      <td className="small muted nowrap">{formatTime(p.at)}</td>
      {facts(p)}
      <td className="row gap-8 nowrap">
        {restoreButton({ save: p.name }, p.name, p)}
        <ButtonLink size="small" variant="ghost" href={api.downloadSaveUrl(serverId, p.name)}>Download</ButtonLink>
        <Button size="small" variant="ghost" disabled={busy} onClick={() => props.onPointNote(p)}>Note</Button>
        <Button size="small" variant="danger-ghost" disabled={busy} onClick={() => props.onDeletePoint(p)}>Delete</Button>
      </td>
    </tr>
  );

  const body: ReactNode[] = rows.map((row) => {
    const isOpen = props.open[row.key];
    if (row.type === 'tree') {
      const t = row.tree;
      const shown = isOpen ?? row.current;
      return (
        <tr key={row.key} className="tree-row">
          <td colSpan={5}>
            {toggle(row.key, shown)} <strong>{t.name}</strong>
            <span className="small muted"> · {ORIGIN[t.origin]} · {formatTime(t.createdAt)}{row.current ? ' · being played' : ''}</span>
            {t.note && <div className="small muted">{t.note}</div>}
          </td>
          <td className="row gap-8 nowrap">
            <Button size="small" variant="ghost" disabled={busy} onClick={() => props.onRenameTree(t)}>Rename</Button>
            <Button size="small" variant="ghost" disabled={busy} onClick={() => props.onTreeNote(t)}>Note</Button>
            {!row.current && <Button size="small" variant="danger-ghost" disabled={busy} onClick={() => props.onDeleteTree(t)}>Delete tree</Button>}
          </td>
        </tr>
      );
    }
    if (row.type === 'run') {
      const r = row.run;
      const shown = isOpen ?? row.onPath;
      return (
        <tr key={row.key} className="run-row">
          <td colSpan={5} style={{ paddingLeft: row.depth * 20 }}>
            {toggle(row.key, shown)} {r.sourceSerial === null ? r.source : `Restored from ${r.source}`}
            <span className="small muted"> · {formatTime(r.startedAt)}{row.current ? ' · being played' : ''}</span>
            {r.note && <div className="small muted">{r.note}</div>}
          </td>
          <td className="row gap-8 nowrap">
            <Button size="small" variant="ghost" disabled={busy} onClick={() => props.onRunNote(r)}>Note</Button>
            {!row.onPath && <Button size="small" variant="danger-ghost" disabled={busy} onClick={() => props.onDeleteBranch(r)}>Delete branch</Button>}
          </td>
        </tr>
      );
    }
    if (row.type === 'autosave') {
      const a = row.autosave;
      return (
        <tr key={row.key}>
          <td style={{ paddingLeft: row.depth * 20 }}>
            Autosave #{a.serial}
            {a.holds.length > 0 && <span className="small muted"> · kept by a fork</span>}
            {a.problem && <div className="small text-warn">{a.problem}</div>}
          </td>
          <td className="small muted nowrap">{formatTime(a.createdAt)}</td>
          {facts(a)}
          <td className="row gap-8 nowrap">
            {a.available ? <>
              {restoreButton({ serial: a.serial }, `autosave #${a.serial}`, a)}
              <Button size="small" variant="ghost" disabled={busy} onClick={() => props.onKeep(a)}>Keep</Button>
              <ButtonLink size="small" variant="ghost" href={api.downloadCheckpointUrl(serverId, a.serial)}>Download</ButtonLink>
            </> : <span className="small muted">Aged out</span>}
          </td>
        </tr>
      );
    }
    return pointRow(row.point, row.depth, row.key);
  });

  return (
    <>
      <table className="points-table" aria-label="Restore points">
        <thead>
          <tr><th>Point</th><th>When</th><th>Factorio</th><th>Played</th><th>Size</th><th /></tr>
        </thead>
        <tbody>{body}</tbody>
      </table>
      {(loose.length > 0 || view.backups.length > 0) && (
        <>
          <h3 className="mt-16">Not in a tree</h3>
          <div className="small muted mb-8">Saves added by hand and old backups. Restoring one starts a tree of its own.</div>
          <table className="points-table" aria-label="Saves not in a tree">
            <tbody>
              {loose.map((p) => pointRow(p, 0, `loose-${p.name}`))}
              {view.backups.map((b) => (
                <tr key={`backup-${b.name}`}>
                  <td><span className="badge">{b.kind === 'scheduled' ? 'Old scheduled backup' : 'Backup'}</span> {b.name}{b.problem && <div className="small text-warn">{b.problem}</div>}</td>
                  <td className="small muted nowrap">{formatTime(b.createdAt)}</td>
                  {facts(b)}
                  <td className="row gap-8 nowrap">
                    {restoreButton({ backup: b.name }, `backup ${b.name}`, b)}
                    <ButtonLink size="small" variant="ghost" href={api.downloadBackupUrl(serverId, b.name)}>Download</ButtonLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}

/** Upload a save: keep it as a tree of its own, or switch the server to it now. */
function UploadDialog({ running, onCancel, onUpload }: { running: boolean; onCancel: () => void; onUpload: (file: File, name: string, switchTo: boolean) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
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
        <Button variant="primary" disabled={!ready} onClick={() => file && onUpload(file, name.trim(), true)}>Switch to it now</Button>
      </>}
    >
      <div className="small muted mb-12">
        An upload is a tree of its own. Keep it to restore later, or switch to it now: {running ? 'the server stops, then starts on it' : 'the server starts on it'}, and the world it plays now is kept as a Before restore point.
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
    </Modal>
  );
}
