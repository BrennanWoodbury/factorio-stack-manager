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
import type { FileFacts, PointKind, PointRef, RestorePoint, RestorePointsView, SaveRun, SaveTree, Server, TreeAutosave } from '../types';
import { formatBytes, formatTime, playTime } from '../format';
import { run, toastError, toastSuccess } from '../ui';
import { useLoad } from '../useLoad';
import { askConfirm, askText } from './ConfirmHost';
import { Button, ButtonLink } from './Button';
import { ErrorLine, Loading } from './Loading';
import { Modal } from './Modal';
import { Panel } from './Panel';
import { ChoiceCards } from './ChoiceCards';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** How often the tab reloads itself: as often as FSM checks a running server for new autosaves. */
export const AUTO_RELOAD_MS = 30_000;

/** Autosaves a branch shows before "N older autosaves". */
const RECENT_AUTOSAVES = 5;

/** What kind of save it is, in words. */
const kindName = (kind: PointKind): string => t(`saves.kind.${kind}`, { defaultValue: kind });

/**
 * The tag on a save in the list: Saved (someone made it), Automatic (FSM made it before something
 * risky), or Left off here (the world as it was when a restore or new world left this branch). The
 * finer kind is in its details.
 */
const tagFor = (kind: PointKind): string =>
  kind === 'before-restore' || kind === 'before-new-world' ? t('saves.tag.left_off')
    : kind === 'saved' || kind === 'uploaded' || kind === 'autosave-kept' || kind === 'added-by-hand' ? t('saves.tag.saved') : t('saves.tag.automatic');

/** How a timeline started, in words. */
const originOf = (origin: SaveTree['origin']): string => t(`saves.origin.${origin}`);

/** What the right pane shows: a branch, or the saves not in a timeline yet. */
type Selection = { type: 'run'; id: number } | { type: 'tree'; id: number } | { type: 'loose' };

/** A save whose details are open. */
type Item = { type: 'autosave'; autosave: TreeAutosave } | { type: 'point'; point: RestorePoint };

const playedFor = (facts: Partial<FileFacts>) => (facts.ticks != null ? playTime(facts.ticks / 60) : '');

/**
 * What a restore does to the branches, in words, by the same rules the server uses: a save from
 * the branch being played starts a branch after it, leaving that branch its later autosaves; one
 * from another branch of the timeline starts a branch from it; one in another timeline switches
 * to that timeline. Nothing is deleted either way.
 */
function restoreOutcome(view: RestorePointsView, ref: PointRef): string {
  const run = (id: number | null | undefined) => view.runs.find((r) => r.id === id);
  const tree = (id: number | null | undefined) => view.trees.find((timeline) => timeline.id === id);
  const playing = run(view.currentRun);
  const here = tree(view.currentTree);
  const leaving = playing ? `"${branchLabel(playing)}"` : t('saves.outcome.branch_being_played');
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
    return t('saves.outcome.switches', { target: target ? `"${target.name}"` : t('saves.outcome.its_timeline'), here: here ? `"${here.name}"` : t('saves.outcome.timeline_being_played') });
  }
  if (runId === view.currentRun && after != null) {
    const later = view.autosaves.filter((a) => a.runId === view.currentRun && a.available && a.serial > after!).length;
    return later
      ? t('saves.outcome.later_stay', { count: later, leaving })
      : t('saves.outcome.nothing_since');
  }
  return t('saves.outcome.other_branch', { leaving });
}

/** What a branch shows until it's named: where it started. */
const branchOrigin = (r: SaveRun) => (r.sourceSerial === null ? (r.source === 'Original run' ? t('saves.branch_start') : r.source) : t('saves.branch_restored_from', { source: r.source }));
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
    || (selected.type === 'tree' && view.trees.some((timeline) => timeline.id === selected.id))) ? selected : { type: 'run', id: view.currentRun };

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
      title: t('restore_points_panel.restore_what', { what }),
      body: <>
        <p className="m-0 mb-8">{restoreOutcome(view, ref)}</p>
        <p className="m-0 mb-8"><Trans i18nKey="restore_points_panel.the_world_it_plays_now_is_2" values={{ value: running ? t('restore_points_panel.the_server_stops_saving_its_world') : t('restore_points_panel.the_server_starts_on_it') }} /></p>
        <p className="m-0">{t('restore_points_panel.say_why_it_becomes_the_note')}</p>
      </>,
      label: t('restore_points_panel.why_go_back'),
      confirmLabel: t('restore_points_panel.restore'),
      validate: (v) => (v.trim() ? null : t('saves.say_why_restore')),
    });
    if (reason) await act(() => api.restorePoint(server.id, ref, reason.trim(), { tree: view.currentTree, run: view.currentRun }), t('saves.done.restored', { what }));
  };

  const name = (title: string, initial: string, confirmLabel: string, body?: string) =>
    askText({ title, body, label: t('restore_points_panel.name'), initial, confirmLabel, validate: (v) => (v.trim() ? null : t('common.give_it_a_name')) });

  const saveNow = async () => {
    const n = await name(t('saves.save_now.title'), `saved-${new Date().toISOString().slice(0, 10)}`, t('saves.save_now.confirm'), running ? t('saves.save_now.body') : undefined);
    if (n) await act(async () => { await api.captureSave(server.id, n.trim()); return api.restorePoints(server.id); }, t('saves.done.saved_as', { name: n.trim() }));
  };

  const newWorld = async () => {
    const n = await name(t('saves.new_world.title'), 'new-world', t('saves.new_world.confirm'), t(running ? 'saves.new_world.body_running' : 'saves.new_world.body_stopped'));
    if (n) await act(() => api.newWorldTree(server.id, n.trim()), t('saves.done.playing_new_world', { name: n.trim() }));
  };

  const undo = async () => {
    if (!view.undo) return;
    const yes = await askConfirm({ title: t('restore_points_panel.undo_the_restore'), body: t('restore_points_panel.puts_back_the_world_it_replaced', { point: view.undo.point }), confirmLabel: t('restore_points_panel.undo') });
    if (yes) await act(() => api.undoRestore(server.id), t('saves.done.undone'));
  };

  /**
   * Ask, listing what goes, and send back the plan that was listed. When the saves changed since
   * (another tab), the server deletes nothing and answers 409: ask again with what goes now.
   */
  const keepOnlyThisBranch = async (shown: RestorePointsView = view, changed?: string) => {
    const p = shown.prune;
    const yes = await askConfirm({
      title: t('restore_points_panel.keep_only_this_branch'),
      body: <>
        {changed && <p className="m-0 mb-8"><strong>{changed}</strong></p>}
        <DeleteList lead={t('restore_points_panel.first_the_world_is_saved_as', { value1: new Date().toISOString().slice(0, 10) })} summary={p}
          after={p.merges ? t('saves.prune.merges', { count: p.merges }) : undefined} />
      </>,
      confirmLabel: t('restore_points_panel.keep_only_this_branch_2'),
    });
    if (!yes) return;
    const stale: { view?: RestorePointsView; message?: string } = {};
    await act(async () => {
      try {
        const out = await api.keepOnlyThisBranch(server.id, p.plan);
        toastSuccess(t('saves.done.kept_only'));
        return out;
      } catch (err) {
        if ((err as { status?: number }).status !== 409) throw err;
        stale.message = (err as Error).message;
        stale.view = await api.restorePoints(server.id);
        return stale.view;
      }
    });
    if (!stale.view || !stale.message) return;
    const now = stale.view.prune;
    if (now.runs + now.autosaves + now.points.length + now.merges > 0) await keepOnlyThisBranch(stale.view, stale.message);
    else toastError(stale.message);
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
      title: t('restore_points_panel.delete_what', { what }),
      body: <DeleteList lead={t('restore_points_panel.this_deletes')} summary={s} />,
      confirmLabel: t('restore_points_panel.delete'),
    });
    if (yes) await act(del, t('saves.done.deleted', { what }));
  };

  return (
    <>
      <CurrentWorldCard view={view} running={running} busy={busy} serverId={server.id} onSave={saveNow} onUndo={undo} onPrune={() => keepOnlyThisBranch()} />
      <div className="saves-panes">
        <Panel
          title={t('restore_points_panel.branches')}
          titleId="branches-title"
          className="branches-pane"
          actions={<Button size="small" variant="primary" icon={<Add fontSize="inherit" />} disabled={busy} onClick={() => setAdding(true)}>{t('restore_points_panel.add_timeline')}</Button>}
        >
          <BranchList view={view} selected={shown} onSelect={setSelected} />
          <div className="small muted mt-12">
            <span className="disk-use" title={t('restore_points_panel.everything_this_server_keeps_its_world')}>
              <Storage fontSize="inherit" aria-hidden /> <span className="muted">{t('restore_points_panel.disk_use')}</span> <strong>{formatBytes(view.diskBytes)}</strong>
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
            void act(() => api.pinAutosave(server.id, a.serial, !a.pinned), t(a.pinned ? 'saves.done.unpinned' : 'saves.done.pinned', { serial: a.serial }));
          }}
          onRename={async (p) => {
            setItem(null);
            const n = await name(t('saves.rename.title', { name: p.name }), p.name, t('saves.rename.confirm'));
            if (n && n.trim() !== p.name) await act(() => api.updatePoint(server.id, p.name, { name: n.trim() }), t('saves.done.renamed', { name: n.trim() }));
          }}
          onNote={async (p) => {
            setItem(null);
            const n = await askText({ title: t('restore_points_panel.note_on_name', { name: p.name }), body: t('restore_points_panel.leave_it_empty_to_clear_it'), label: t('restore_points_panel.note'), initial: p.note, confirmLabel: t('restore_points_panel.save'), validate: () => null });
            if (n !== null && n.trim() !== p.note) await act(() => api.updatePoint(server.id, p.name, { note: n.trim() }));
          }}
          onDelete={async (p) => {
            setItem(null);
            if (await askConfirm({ title: t('restore_points_panel.delete_name', { name: p.name }), body: t('restore_points_panel.the_save_is_deleted_for_good'), confirmLabel: t('restore_points_panel.delete') })) {
              await act(async () => { await api.deleteSave(server.id, p.name); return api.restorePoints(server.id); }, t('saves.done.deleted', { what: p.name }));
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
            const timeline = view.trees.find((x) => x.id === (r ? r.treeId : shown.id))!;
            if (r && run && (run.name !== r.name || run.note !== r.note)) await act(() => api.setRun(server.id, r.id, run));
            if (tree.name !== timeline.name || tree.note !== timeline.note) await act(() => api.setTree(server.id, timeline.id, tree));
          }}
          onDeleteBranch={() => {
            if (shown.type !== 'run') return;
            setSettings(false);
            void deleteWith(t('saves.this_branch'), () => api.branchSummary(server.id, shown.id), () => api.deleteBranch(server.id, shown.id));
          }}
          onDeleteTimeline={(timeline) => {
            setSettings(false);
            void deleteWith(t('saves.the_timeline', { name: timeline.name }), () => api.treeSummary(server.id, timeline.id), () => api.deleteTree(server.id, timeline.id));
          }}
        />
      )}
      {adding && (
        <Modal title={t('restore_points_panel.add_a_timeline')} size="large" onClose={() => setAdding(false)} actions={<Button variant="ghost" onClick={() => setAdding(false)}>{t('restore_points_panel.cancel')}</Button>}>
          <ChoiceCards choices={[
            { key: 'upload', icon: <UploadFile fontSize="inherit" />, title: t('restore_points_panel.upload_a_save'), blurb: t('restore_points_panel.a_save_from_anywhere_keep_it'),
              onPick: () => { setAdding(false); setUploading(true); } },
            { key: 'new-world', icon: <Public fontSize="inherit" />, title: t('restore_points_panel.new_world'), blurb: t('restore_points_panel.a_fresh_map_from_this_servers'),
              onPick: () => { setAdding(false); void newWorld(); } },
            { key: 'import', icon: <Unarchive fontSize="inherit" />, title: t('restore_points_panel.import_a_timeline'), blurb: t('restore_points_panel.a_timeline_exported_from_fsm_with'),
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
            }, t('saves.done.imported'));
          }}
        />
      )}
      {uploading && (
        <UploadDialog
          running={running}
          onCancel={() => setUploading(false)}
          onUpload={async (file, n, switchTo, reason) => {
            setUploading(false);
            await act(() => api.uploadPoint(server.id, file, n, switchTo, reason), switchTo ? t('saves.done.playing', { name: n }) : t('saves.done.uploaded', { name: n }));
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
  const tree = view.trees.find((timeline) => timeline.id === view.currentTree);
  return (
    <Panel
      title={t('restore_points_panel.current_world')}
      titleId="current-world-title"
      note={w ? [
        w.name,
        tree && tree.name !== w.name && t('saves.facts.in_timeline', { name: tree.name }),
        w.modifiedAt && t('saves.facts.saved_at', { time: formatTime(w.modifiedAt) }),
        w.version && t('saves.facts.factorio', { version: w.version }),
        playedFor(w) && t('saves.facts.played', { time: playedFor(w) }),
        formatBytes(w.sizeBytes),
      ].filter(Boolean).join(' · ') : t('restore_points_panel.no_world_yet_the_server_makes')}
      actions={<>
        {/* One copper button at a time: Undo while it's offered, otherwise Save now. */}
        {view.undo && <Button size="small" variant="primary" icon={<Undo fontSize="inherit" />} disabled={busy} onClick={onUndo}>{t('restore_points_panel.undo_restore')}</Button>}
        <Button size="small" variant={view.undo ? 'ghost' : 'primary'} icon={<Save fontSize="inherit" />} disabled={busy || !w} onClick={onSave}>{t('restore_points_panel.save_now')}</Button>
        {w && <ButtonLink size="small" variant="ghost" icon={<Download fontSize="inherit" />} href={api.downloadSaveUrl(serverId, w.name)}>{t('restore_points_panel.download')}</ButtonLink>}
        {prunable && <Button size="small" variant="danger-ghost" disabled={busy} title={t('restore_points_panel.delete_every_other_branch_of_this')} onClick={onPrune}>{t('restore_points_panel.keep_only_this_branch_2')}</Button>}
      </>}
    >
      {running && <div className="small muted">{t('restore_points_panel.being_played_now_autosaves_show_up')}</div>}
      {w && w.missingMods.length > 0 && <div className="small text-warn"><Trans i18nKey="restore_points_panel.uses_mods_the_template_doesnt_have_2" values={{ value: w.missingMods.join(', ') }} /></div>}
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
  const loose = view.points.filter((p) => p.tree === null).length;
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
          {playing && <span className="badge running">{t('restore_points_panel.playing')}</span>}
          <ChevronRight className="branch-item-arrow" fontSize="inherit" aria-hidden />
        </Button>
      </li>,
      ...children.flatMap((c) => item(c, depth + 1)),
    ];
  };
  return (
    <nav aria-label={t('restore_points_panel.timelines_and_branches')} className="branch-list">
      {trees.map((timeline) => {
        const runs = view.runs.filter((r) => r.treeId === timeline.id);
        const roots = runs.filter((r) => { const p = parent.get(r.id); return p === null || p === undefined || !runs.some((x) => x.id === p); }).sort((a, b) => a.id - b.id);
        // An upload or new world kept for later has nothing played yet: the timeline itself is the one thing to open.
        if (roots.length === 0) {
          const isSelected = selected.type === 'tree' && selected.id === timeline.id;
          return (
            <section key={timeline.id} className="branch-timeline" aria-label={t('restore_points_panel.timeline_name', { name: timeline.name })}>
              <ul>
                <li>
                  <Button variant="ghost" className={`branch-item two-line${isSelected ? ' selected' : ''}`} aria-current={isSelected ? 'true' : undefined}
                    onClick={() => onSelect({ type: 'tree', id: timeline.id })}>
                    <span className="branch-item-label"><strong>{timeline.name}</strong><span className="small muted">{t('saves.list.not_played', { origin: originOf(timeline.origin) })}</span></span>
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
            <section key={timeline.id} className="branch-timeline" aria-label={t('restore_points_panel.timeline_name', { name: timeline.name })}>
              <ul>
                <li>
                  <Button variant="ghost" className={`branch-item two-line${isSelected ? ' selected' : ''}`} aria-current={isSelected ? 'true' : undefined}
                    onClick={() => onSelect({ type: 'run', id: only.id })}>
                    <span className="branch-item-label"><strong>{timeline.name}</strong><span className="small muted">{t('saves.list.since', { origin: originOf(timeline.origin), time: formatTime(only.startedAt) })}</span></span>
                    {only.id === view.currentRun && <span className="badge running">{t('restore_points_panel.playing')}</span>}
                    <ChevronRight className="branch-item-arrow" fontSize="inherit" aria-hidden />
                  </Button>
                </li>
              </ul>
            </section>
          );
        }
        const isSelected = selected.type === 'tree' && selected.id === timeline.id;
        return (
          <section key={timeline.id} className="branch-timeline" aria-label={t('restore_points_panel.timeline_name', { name: timeline.name })}>
            <ul>
              <li>
                <Button variant="ghost" className={`branch-item two-line${isSelected ? ' selected' : ''}`} aria-current={isSelected ? 'true' : undefined}
                  onClick={() => onSelect({ type: 'tree', id: timeline.id })}>
                  <span className="branch-item-label"><strong>{timeline.name}</strong><span className="small muted">{t('saves.list.branches', { origin: originOf(timeline.origin), count: runs.length })}</span></span>
                  <ChevronRight className="branch-item-arrow" fontSize="inherit" aria-hidden />
                </Button>
              </li>
              {roots.flatMap((r) => item(r, 1))}
            </ul>
          </section>
        );
      })}
      {loose > 0 && (
        <section className="branch-timeline" aria-label={t('restore_points_panel.not_in_a_timeline_yet')}>
          <ul>
            <li>
              <Button variant="ghost" className={`branch-item${selected.type === 'loose' ? ' selected' : ''}`} onClick={() => onSelect({ type: 'loose' })}>
                <span className="branch-item-label"><Trans i18nKey="restore_points_panel.not_in_a_timeline_yet_2" values={{ loose }} components={{ c1: <span className="small muted" /> }} /></span>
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
      <Panel title={t('restore_points_panel.not_in_a_timeline_yet')} titleId="branch-title" className="branch-pane" note={t('restore_points_panel.saves_added_by_hand')}>
        <ul className="save-list" aria-label={t('restore_points_panel.saves')}>
          {loose.map((p) => <SaveRow key={p.name} title={p.name} kind={tagFor(p.kind)} at={p.at} facts={p} onOpen={() => onOpen({ type: 'point', point: p })} />)}
        </ul>
      </Panel>
    );
  }
  if (selected.type === 'tree') {
    const timeline = view.trees.find((x) => x.id === selected.id)!;
    const runs = view.runs.filter((r) => r.treeId === timeline.id).sort((a, b) => a.id - b.id);
    // The saves it started from (an upload, a new map), and any not made in one of its branches.
    const points = view.points.filter((p) => p.tree === timeline.id && (p.run === null || !runs.some((r) => r.id === p.run)));
    const note = runs.length ? [originOf(timeline.origin), t('saves.facts.since', { time: formatTime(timeline.createdAt) }), timeline.note] : [originOf(timeline.origin), t('saves.facts.not_played'), timeline.note];
    return (
      <Panel title={timeline.name} titleId="branch-title" className="branch-pane" note={note.filter(Boolean).join(' · ')}
        actions={<>
          <ExportTimeline view={view} serverId={serverId} treeId={timeline.id} running={running} />
          <Button size="small" variant="ghost" icon={<Settings fontSize="inherit" />} disabled={busy} onClick={onSettings}>{t('restore_points_panel.timeline_settings')}</Button>
        </>}>
        {runs.length > 0 && (
          <>
            <h3 className="m-0 mb-8">{t('restore_points_panel.branches')}</h3>
            <ul className="save-list mb-16" aria-label={t('restore_points_panel.branches')}>
              {runs.map((r) => (
                <li key={r.id}>
                  <Button variant="ghost" className="save-row" onClick={() => onSelect({ type: 'run', id: r.id })}>
                    <span className="save-row-name">{branchLabel(r)} {r.id === view.currentRun && <span className="badge running">{t('restore_points_panel.playing')}</span>}</span>
                    <span className="save-row-extra small muted">{r.note}</span>
                    <span className="small muted nowrap">{formatTime(r.startedAt)}</span>
                    <span />
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        {points.length > 0 && <h3 className="m-0 mb-8">{t('restore_points_panel.saves')}</h3>}
        <ul className="save-list" aria-label={t('restore_points_panel.saves')}>
          {points.map((p) => <SaveRow key={p.name} title={p.name} kind={tagFor(p.kind)} at={p.at} facts={p} extra={p.note || undefined} onOpen={() => onOpen({ type: 'point', point: p })} />)}
        </ul>
      </Panel>
    );
  }
  const r = view.runs.find((x) => x.id === selected.id)!;
  const tree = view.trees.find((timeline) => timeline.id === r.treeId);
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
      <SaveRow key={`a${a.serial}`} title={t('restore_points_panel.autosave_serial', { serial: a.serial })} pinned={a.pinned} at={a.createdAt} facts={a}
        extra={branchesFrom(a.serial).map((c) => t('saves.branch_starts_here', { name: branchLabel(c) })).join(' · ') || undefined}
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
        ? [originOf(tree.origin), t('saves.facts.since', { time: formatTime(r.startedAt) }), playing && t('saves.facts.being_played'), tree.note]
        : [r.name && branchOrigin(r), tree && t('saves.facts.in_timeline', { name: tree.name }), t('saves.facts.started', { time: formatTime(r.startedAt) }), playing && t('saves.facts.being_played'), r.note]
      ).filter(Boolean).join(' · ')}
      actions={<>
        {alone && <ExportTimeline view={view} serverId={serverId} treeId={r.treeId} running={running} />}
        <Button size="small" variant="ghost" icon={<Settings fontSize="inherit" />} disabled={busy} onClick={onSettings}>{alone ? t('restore_points_panel.timeline_settings') : t('restore_points_panel.branch_settings')}</Button>
      </>}
    >
      {items.length === 0 ? (
        <div className="small muted">
          {playing ? t('saves.no_autosaves_yet') : t('restore_points_panel.nothing_kept_from_this_branch')}
        </div>
      ) : (
        <ul className="save-list" aria-label={t('restore_points_panel.saves')}>{items.map((i) => i.node)}</ul>
      )}
      <AgingNote view={view} treeId={r.treeId} />
      {(hidden > 0 || all) && autosaves.length > RECENT_AUTOSAVES && (
        <Button size="small" variant="ghost" className="mt-8" onClick={() => setShowAll(all ? null : r.id)}>
          {all ? t('restore_points_panel.show_only_the_newest_autosaves') : t('saves.show_older', { count: hidden })}
        </Button>
      )}
    </Panel>
  );
}

/**
 * When this timeline's autosaves start ageing out. Each timeline keeps its newest `keep`; pinned
 * ones, those of branches you left (kept by the branch you went to) and the one each branch
 * starts from don't count and stay.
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
        ? t('restore_points_panel.this_timeline_keeps_its_newest_keep', { keep: view.keep, length: counted.length })
        : t('restore_points_panel.this_timeline_keeps_its_newest_keep_2', { keep: view.keep, serial: oldest.serial })}
    </div>
  );
}

/** Marks a pinned autosave; the tooltip says what that means. */
function PinIcon() {
  return (
    <span className="inline-icon pin-mark" title={t('restore_points_panel.pinned_it_never_ages_out')}>
      <PushPin fontSize="inherit" aria-label={t('restore_points_panel.pinned')} />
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
  const facts: Partial<FileFacts> = item.type === 'autosave' ? item.autosave : item.point;
  const title = item.type === 'autosave' ? t('saves.autosave_title', { serial: item.autosave.serial }) : item.point.name;
  const ref: PointRef = item.type === 'autosave' ? { serial: item.autosave.serial } : { save: item.point.name };
  const what = item.type === 'autosave' ? t('saves.label.autosave', { serial: item.autosave.serial }) : item.point.name;
  const download = item.type === 'autosave' ? api.downloadCheckpointUrl(serverId, item.autosave.serial) : api.downloadSaveUrl(serverId, item.point.name);
  const at = item.type === 'autosave' ? item.autosave.createdAt : item.point.at;
  const branch = item.type === 'autosave' ? view.runs.find((r) => r.id === item.autosave.runId) : item.type === 'point' && item.point.run !== null ? view.runs.find((r) => r.id === item.point.run) : undefined;
  const rows: [string, ReactNode][] = [
    [t('saves.details.type'), item.type === 'autosave' ? <>{t('restore_points_panel.autosave')}{item.autosave.pinned && <PinIcon />}</> : kindName(item.point.kind)],
    [t('saves.details.when'), formatTime(at)],
    ...(branch ? [[t('saves.details.branch'), branchLabel(branch)] as [string, ReactNode]] : []),
    [t('saves.details.factorio'), facts.version ?? t('common.unknown')],
    [t('saves.details.played'), playedFor(facts) || t('common.unknown')],
    [t('saves.details.size'), facts.sizeBytes ? formatBytes(facts.sizeBytes) : t('common.unknown')],
    ...(item.type === 'point' ? [[t('saves.details.note'), item.point.note || <span className="muted">{t('restore_points_panel.none')}</span>] as [string, ReactNode]] : []),
  ];
  return (
    <Modal
      title={title}
      size="medium"
      onClose={onClose}
      actions={<>
        {item.type === 'point' && <Button variant="danger-ghost" disabled={busy} className="mr-auto" onClick={() => onDelete(item.point)}>{t('restore_points_panel.delete')}</Button>}
        <Button variant="ghost" onClick={onClose}>{t('restore_points_panel.close')}</Button>
        <ButtonLink variant="ghost" icon={<Download fontSize="inherit" />} href={download}>{t('restore_points_panel.download')}</ButtonLink>
        {item.type === 'autosave' && <Button disabled={busy} title={item.autosave.pinned ? t('restore_points_panel.let_it_age_out_like_other') : t('restore_points_panel.keep_it_it_never_ages_out')}
          icon={<PushPin fontSize="inherit" />} onClick={() => onPin(item.autosave)}>{item.autosave.pinned ? t('restore_points_panel.unpin') : t('restore_points_panel.pin')}</Button>}
        <Button variant="primary" disabled={busy || !!facts.problem} title={facts.problem ?? undefined} onClick={() => onRestore(ref, what)}>{t('restore_points_panel.restore_2')}</Button>
      </>}
    >
      {facts.problem && <div className="small text-warn mb-12" role="alert"><Trans i18nKey="restore_points_panel.cant_be_restored_here_2" values={{ problem: facts.problem }} /></div>}
      {!!facts.missingMods?.length && <div className="small text-warn mb-12"><Trans i18nKey="restore_points_panel.restoring_it_starts_the_server_without_2" values={{ value: facts.missingMods.join(', ') }} /></div>}
      <table className="details-table">
        <tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody>
      </table>
      {item.type === 'point' && (
        <div className="row gap-8 mt-12">
          <Button size="small" disabled={busy} onClick={() => onRename(item.point)}>{t('restore_points_panel.rename')}</Button>
          <Button size="small" disabled={busy} onClick={() => onNote(item.point)}>{item.point.note ? t('restore_points_panel.change_note') : t('restore_points_panel.add_a_note')}</Button>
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
  onDeleteBranch: () => void; onDeleteTimeline: (timeline: SaveTree) => void;
}) {
  const r = runId === null ? undefined : view.runs.find((x) => x.id === runId);
  const timeline = view.trees.find((x) => x.id === treeId)!;
  const [runName, setRunName] = useState(r?.name ?? '');
  const [runNote, setRunNote] = useState(r?.note ?? '');
  const [treeName, setTreeName] = useState(timeline.name);
  const [treeNote, setTreeNote] = useState(timeline.note);
  // A branch the one being played came from can't go: it holds the way back to now.
  const parent = parents(view);
  let onPath = !r;
  for (let x: number | null | undefined = view.currentRun; r && x != null; x = parent.get(x)) if (x === r.id) { onPath = true; break; }
  const deletable = timeline.id !== view.currentTree;
  return (
    <Modal
      title={r ? t('restore_points_panel.branch_settings') : t('restore_points_panel.timeline_settings')}
      size="medium"
      onClose={onClose}
      actions={<>
        <Button variant="ghost" onClick={onClose}>{t('restore_points_panel.cancel')}</Button>
        <Button variant="primary" disabled={busy || !treeName.trim()} onClick={() => onSave(r ? { name: runName.trim(), note: runNote.trim() } : null, { name: treeName.trim(), note: treeNote.trim() })}>{t('restore_points_panel.save')}</Button>
      </>}
    >
      {r && <>
        <label htmlFor="branch-name">{t('restore_points_panel.branch_name')}</label>
        <input id="branch-name" value={runName} maxLength={100} placeholder={branchOrigin(r)} onChange={(e) => setRunName(e.target.value)} />
        <div className="small muted mt-4">{t('saves.empty_name_shows', { origin: branchOrigin(r) })}</div>
        <label htmlFor="branch-note" className="mt-12">{t('restore_points_panel.branch_note')}</label>
        <input id="branch-note" value={runNote} maxLength={1000} onChange={(e) => setRunNote(e.target.value)} />
      </>}
      <label htmlFor="timeline-name" className={r ? 'mt-16' : undefined}>{t('restore_points_panel.timeline_name_2')}</label>
      <input id="timeline-name" value={treeName} maxLength={100} onChange={(e) => setTreeName(e.target.value)} />
      <label htmlFor="timeline-note" className="mt-12">{t('restore_points_panel.timeline_note')}</label>
      <input id="timeline-note" value={treeNote} maxLength={1000} onChange={(e) => setTreeNote(e.target.value)} />
      <div className="row gap-8 items-center mt-16">
        <ExportTimeline view={view} serverId={serverId} treeId={timeline.id} running={running} variant="default" />
        <span className="small muted">{t('restore_points_panel.one_zip_of_its_saves_and')}</span>
      </div>
      {(!onPath || deletable) && (
        <div className="danger-zone-inline mt-16">
          {!onPath && <Button size="small" variant="danger-ghost" disabled={busy} onClick={onDeleteBranch}>{t('restore_points_panel.delete_this_branch')}</Button>}
          {deletable && <Button size="small" variant="danger-ghost" disabled={busy} onClick={() => onDeleteTimeline(timeline)}><Trans i18nKey="restore_points_panel.delete_the_timeline_2" values={{ name: timeline.name }} /></Button>}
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
    ? <ButtonLink size="small" variant={variant} icon={<Download fontSize="inherit" />} href={api.exportTimelineUrl(serverId, treeId)}>{t('restore_points_panel.export_timeline')}</ButtonLink>
    : <Button size="small" variant={variant} icon={<Download fontSize="inherit" />} disabled title={t('restore_points_panel.nothing_to_export_yet_it_gets')}>{t('restore_points_panel.export_timeline')}</Button>;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : one.endsWith('ch') ? 'es' : 's'}`;

/** What a delete removes, one kind per line, then the space it frees. */
function DeleteList({ lead, summary, after }: { lead: string; summary: { runs: number; autosaves: number; points: string[]; bytes: number }; after?: string }) {
  return (
    <>
      <p className="m-0">{lead}</p>
      {summary.runs + summary.autosaves + summary.points.length === 0 ? <p className="m-0 mb-8 muted">{t('restore_points_panel.nothing')}</p> : <ul className="delete-list">
        {summary.runs > 0 && <li>{plural(summary.runs, 'branch')}</li>}
        {summary.autosaves > 0 && <li>{plural(summary.autosaves, 'autosave')}</li>}
        {summary.points.length > 0 && <li>{plural(summary.points.length, 'save')}: {summary.points.join(', ')}</li>}
      </ul>}
      {after && <p className="m-0 mb-8">{after}</p>}
      <p className="m-0"><Trans i18nKey="restore_points_panel.freed_other_timelines_arent_affected_this_2" values={{ value: formatBytes(summary.bytes) }} /></p>
    </>
  );
}

/** Import a timeline exported from FSM, here or on another install. */
function ImportDialog({ onCancel, onImport }: { onCancel: () => void; onImport: (file: File) => void }) {
  const [file, setFile] = useState<File | null>(null);
  return (
    <Modal
      title={t('restore_points_panel.import_a_timeline')}
      size="medium"
      onClose={onCancel}
      actions={<>
        <Button variant="ghost" onClick={onCancel}>{t('restore_points_panel.cancel')}</Button>
        <Button variant="primary" disabled={!file} onClick={() => file && onImport(file)}>{t('restore_points_panel.import')}</Button>
      </>}
    >
      <ul className="small muted mb-12">
        <li>{t('restore_points_panel.a_timeline_exported_from_fsm_on')}</li>
        <li>{t('restore_points_panel.its_branches_saves_and_autosaves_come')}</li>
        <li>{t('restore_points_panel.its_added_beside_the_others_the')}</li>
      </ul>
      <label htmlFor="import-timeline-file">{t('restore_points_panel.timeline_export_zip')}</label>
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
      title={t('restore_points_panel.upload_a_save')}
      size="medium"
      onClose={onCancel}
      actions={<>
        <Button variant="ghost" onClick={onCancel}>{t('restore_points_panel.cancel')}</Button>
        <Button disabled={!ready} onClick={() => file && onUpload(file, name.trim(), false)}>{t('restore_points_panel.keep_it')}</Button>
        <Button variant="primary" disabled={!ready || !reason.trim()} title={ready && !reason.trim() ? t('restore_points_panel.say_why_you_are_switching_to') : undefined}
          onClick={() => file && onUpload(file, name.trim(), true, reason.trim())}>{t('restore_points_panel.switch_to_it_now')}</Button>
      </>}
    >
      <div className="small muted mb-12"><Trans i18nKey="restore_points_panel.an_upload_is_a_timeline_of_2" values={{ value: running ? t('restore_points_panel.the_server_stops_then_starts_on') : t('restore_points_panel.the_server_starts_on_it_2') }} /></div>
      <label htmlFor="upload-point-file">{t('restore_points_panel.save_file_zip')}</label>
      <input
        id="upload-point-file"
        ref={input}
        type="file"
        accept=".zip,application/zip"
        aria-label={t('restore_points_panel.upload_save_zip')}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          setFile(f);
          if (f && !name) setName(f.name.replace(/\.zip$/i, ''));
        }}
      />
      <label htmlFor="upload-point-name" className="mt-12">{t('restore_points_panel.name')}</label>
      <input id="upload-point-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      <label htmlFor="upload-point-reason" className="mt-12">{t('restore_points_panel.why_switch_to_it_needed_to')}</label>
      <input id="upload-point-reason" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  );
}
