import { useState, type ReactNode } from 'react';
import UpdateIcon from '@mui/icons-material/Update';
import { api } from '../api';
import { toastError } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './Button';

type Update = { name: string; from: string; to: string };

/** Newer mod releases, to pick from. Picked ones become unsaved changes. */
export function ModUpdates({ id, disabled, prompt, onPick, children }: {
  id: string;
  disabled: boolean;
  /** A live template: ask to put what is found in a new draft, or in the open one. */
  prompt?: 'create' | 'resume';
  onPick: (updates: Update[]) => void;
  /** Shown in the same row as the button. */
  children?: ReactNode;
}) {
  const [found, setFound] = useState<{ updates: Update[]; unchecked: string[]; notDownloaded: string[] } | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const check = async () => {
    setBusy(true);
    try {
      const r = await api.modUpdates(id);
      setFound(r);
      setPicked(new Set(r.updates.map((u) => u.name)));
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (name: string) => {
    const next = new Set(picked);
    if (!next.delete(name)) next.add(name);
    setPicked(next);
  };

  const pick = () => {
    onPick((found?.updates ?? []).filter((u) => picked.has(u.name)));
    setFound(null);
  };
  const list = found?.updates.map((u) => (
    <label key={u.name} className="mod-check" style={{ margin: '6px 0' }}>
      <input type="checkbox" checked={picked.has(u.name)} onChange={() => toggle(u.name)} />
      <span className="mono">{u.name}</span> <span className="small muted">{u.from} → {u.to}</span>
    </label>
  ));

  return (
    <>
      <div className="mod-header-buttons">
        <Button className="mod-update-check" disabled={busy || disabled} onClick={() => void check()} icon={<UpdateIcon fontSize="inherit" />}>
          {busy ? 'Checking…' : 'Check for mod updates'}
        </Button>
        {children}
      </div>
      {disabled && <div className="small muted mod-update-note">Update the draft first.</div>}
      {found?.updates.length === 0 && <div className="small muted mod-update-note">{
        found.unchecked.length > 0
          ? "No updates found, but some mods couldn't be checked."
          : found.notDownloaded.length > 0 ? 'No updates found.' : 'All mods are up to date.'
      }</div>}
      {found && found.unchecked.length > 0 && <div className="small mod-failed mod-update-note">Couldn&apos;t check: {found.unchecked.join(', ')}</div>}
      {found && found.notDownloaded.length > 0 && (
        <div className="small muted mod-update-note">Not downloaded yet, so not checked: {found.notDownloaded.join(', ')}</div>
      )}
      {prompt && found && found.updates.length > 0 && (
        <ConfirmDialog
          title={`${found.updates.length} mod update${found.updates.length === 1 ? '' : 's'} found`}
          danger={false}
          confirmLabel={prompt === 'resume' ? 'Add to the draft' : 'Create draft'}
          cancelLabel="Not now"
          body={
            <>
              {list}
              <div>
                {prompt === 'resume'
                  ? "The picked updates go into this template's open draft."
                  : 'A draft is made with the picked updates. Servers change only after you publish it.'}
              </div>
            </>
          }
          onCancel={() => setFound(null)}
          onConfirm={() => picked.size > 0 && pick()}
        />
      )}
      {!prompt && found && found.updates.length > 0 && (
        <div className="mod-update-list">
          {list}
          <Button
            variant="primary"
            disabled={picked.size === 0}
            onClick={pick}
          >
            Update {picked.size} mod{picked.size === 1 ? '' : 's'}
          </Button>
        </div>
      )}
    </>
  );
}
