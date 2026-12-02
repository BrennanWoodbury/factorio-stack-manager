import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../api';
import { toastError } from '../ui';
import { manualSaveNameError, normalizeSaveName, suggestedPreRestoreName } from '../manualSaveName';
import type { Checkpoint, CheckpointRestore, ServerHistory } from '../types';

export const localDate = (date: string) => new Date(date).toLocaleString();

function restoreName(history: ServerHistory, id: number) {
  const run = history.runs.find(r => r.id === id)!;
  return `restore on ${localDate(run.startedAt)} (run ${run.id})`;
}

function expiry(history: ServerHistory, checkpoint: Checkpoint, releasing?: number) {
  if (!checkpoint.available) return { text: 'ZIP expired.', deletesZip: false };
  const others = checkpoint.holds.filter(id => id !== releasing);
  if (others.length) return {
    text: `Still retained by the ${others.map(id => restoreName(history, id)).join(' and the ')}.`,
    deletesZip: false,
  };
  const remaining = history.keep - (history.checkpoints[0].serial - checkpoint.serial);
  if (remaining <= 0) return {
    text: `Outside the newest ${history.keep}. The ZIP will be deleted immediately. Its history entry will remain.`,
    deletesZip: true,
  };
  return {
    text: `The ZIP expires after ${remaining} more autosave${remaining === 1 ? '' : 's'}, when #${checkpoint.serial + history.keep} is created.`,
    deletesZip: false,
  };
}

function Dialog({ title, busy, onCancel, onConfirm, confirm, confirmDisabled, children }: {
  title: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  confirm: string;
  confirmDisabled?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="checkpoint-dialog" aria-labelledby="checkpoint-dialog-title"
      onCancel={e => { e.preventDefault(); if (!busy) onCancel(); }}>
      <h2 id="checkpoint-dialog-title">{title}</h2>
      {children}
      <div className="row history-actions">
        <button autoFocus disabled={busy} onClick={onCancel}>Cancel</button>
        <button className="danger" disabled={busy || confirmDisabled} onClick={onConfirm}>{busy ? 'Working…' : confirm}</button>
      </div>
    </dialog>
  );
}

interface SaveBeforeRestoreProps {
  running: boolean;
  saveNames: Set<string>;
}

export function SaveRestoreDialog({ running, saveNames, title, confirm, description, busy, onCancel, onConfirm, children }: SaveBeforeRestoreProps & {
  title: string;
  confirm: string;
  description: ReactNode;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (preRestoreSaveName?: string) => Promise<void>;
  children?: ReactNode;
}) {
  const [capture, setCapture] = useState(false);
  const [input, setInput] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [error, setError] = useState('');
  const captureUnavailable = capture && !running;
  const name = capture ? normalizeSaveName(input) : undefined;
  const invalid = name === undefined ? '' : fieldError || manualSaveNameError(name, saveNames);

  const submit = async () => {
    setError('');
    try {
      await onConfirm(name);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PRE_RESTORE_SAVE_NAME') {
        setFieldError(err.message);
      } else if (err instanceof ApiError && (err.code === 'HISTORY_CHANGED' || err.code === 'RESTORE_PENDING' || err.status === 404)) {
        toastError(err.message);
        onCancel();
      } else {
        setError((err as Error).message);
      }
    }
  };

  return <Dialog {...{ title, confirm, onCancel, busy }} onConfirm={submit} confirmDisabled={captureUnavailable || !!invalid}>
    {description}
    {running && !capture && <p>Unsaved progress in the current world will be lost.</p>}
    {captureUnavailable && <p role="alert">The server is no longer running. Cancel and review the restore again.</p>}
    {running && <div className="pre-restore-save">
      <label><input type="checkbox" checked={capture} disabled={busy} aria-describedby="capture-help"
        onChange={e => {
          const checked = e.target.checked;
          setCapture(checked);
          setError('');
          if (checked && !input) setInput(suggestedPreRestoreName(saveNames));
        }} />Save before restore</label>
      <p id="capture-help" className="small muted">Save the current world to the Save library before restoring. This copy stays until you delete it.</p>
      {capture && <>
        <label htmlFor="capture-name">Save name</label>
        <input id="capture-name" autoComplete="off" data-bwignore="true" value={input} disabled={busy} aria-invalid={!!invalid}
          aria-describedby={invalid ? 'capture-name-error' : undefined}
          onChange={e => { setInput(e.target.value); setFieldError(''); setError(''); }} />
        {invalid && <p id="capture-name-error" className="small" role="alert">{invalid}</p>}
      </>}
    </div>}
    {children}
    {error && <p role="alert">{error}</p>}
  </Dialog>;
}

interface DialogProps {
  history: ServerHistory;
  checkpoint: Checkpoint;
  busy: boolean;
  onCancel: () => void;
}

export function ReleaseDialog({ history, checkpoint, runId, busy, onCancel, onConfirm }: DialogProps & {
  runId: number;
  onConfirm: () => void;
}) {
  const impact = expiry(history, checkpoint, runId);
  return (
    <Dialog title={`Release autosave #${checkpoint.serial}?`} confirm={impact.deletesZip ? 'Release and delete ZIP' : 'Release hold'} {...{ busy, onCancel, onConfirm }}>
      <p>Release the hold from the {restoreName(history, runId)}?</p>
      <p>{impact.text}</p>
    </Dialog>
  );
}

export function RestoreDialog({ history, checkpoint, busy, onCancel, onConfirm, running, saveNames }: DialogProps & SaveBeforeRestoreProps & {
  onConfirm: (selection: CheckpointRestore) => Promise<void>;
}) {
  const current = history.runs[0];
  const from = history.checkpoints.find(c => c.runId === current.id)?.serial ?? current.sourceSerial;
  const endpoints = history.checkpoints.filter(c => c.serial === from || c.serial === checkpoint.serial);
  const availableEndpoints = endpoints.filter(c => c.available).map(c => c.serial);
  const candidates = history.checkpoints.filter(c => c.available && (
    availableEndpoints.includes(c.serial) || (c.runId === current.id && c.serial > checkpoint.serial)
  ));
  const [mode, setMode] = useState<'endpoints' | 'all' | 'custom' | 'normal'>('endpoints');
  const [custom, setCustom] = useState(availableEndpoints);
  const retain = { endpoints: availableEndpoints, all: candidates.map(c => c.serial), custom, normal: [] }[mode];
  const options = [
    ['endpoints', `Retain endpoints (${availableEndpoints.map(n => '#' + n).join(', ')})`],
    ['all', `Retain all relevant saves (${candidates.length})`],
    ['custom', 'Choose a custom subset'],
    ['normal', 'Use normal retention'],
  ] as const;
  return (
    <SaveRestoreDialog title={`Restore autosave #${checkpoint.serial}?`} confirm={`Restore #${checkpoint.serial}`}
      {...{ busy, onCancel, running, saveNames }} onConfirm={preRestoreSaveName => onConfirm({
        preRestoreSaveName,
        retain, expectedRunId: current.id, expectedLatest: history.checkpoints[0]?.serial ?? null,
        expectedKeep: history.keep, expectedEndpointHolds: endpoints.map(({ serial, holds }) => ({ serial, holds })),
      })} description={<>
        <p>{running ? `This restarts the server from #${checkpoint.serial} and begins a new run.`
          : `This starts a new run from #${checkpoint.serial}.`}</p>
        <p>Leaving {from == null ? current.source : `autosave #${from}`} · Restoring #{checkpoint.serial}</p>
      </>}>
      <fieldset disabled={busy}>
        <legend>Which autosaves should this restore retain?</legend>
        {options.map(([value, label]) => (
          <label key={value}><input type="radio" name="retention" checked={mode === value}
            onChange={() => setMode(value)} />{label}</label>
        ))}
      </fieldset>
      {mode === 'custom' && (
        <fieldset disabled={busy}>
          <legend>Autosaves to retain</legend>
          {candidates.map(c => (
            <label key={c.serial}><input type="checkbox" checked={custom.includes(c.serial)}
              onChange={e => setCustom(e.target.checked ? [...custom, c.serial] : custom.filter(n => n !== c.serial))}
            />#{c.serial} · {localDate(c.createdAt)}</label>
          ))}
        </fieldset>
      )}
      {mode === 'all' && <p className="small">Available endpoints and later saves from this run · {candidates.map(c => '#' + c.serial).join(', ')}</p>}
      {mode !== 'normal' && <p className="small muted">Retained ZIPs stay available until you release them in History.</p>}
      {mode === 'normal' && (
        <div aria-live="polite">
          <p>Normal retention keeps the newest {history.keep} autosaves.</p>
          {endpoints.map(c => <p key={c.serial}>#{c.serial} — {expiry(history, c).text}</p>)}
        </div>
      )}
      {from != null && !availableEndpoints.includes(from) && <p className="small muted">The ZIP for #{from} has expired.</p>}
    </SaveRestoreDialog>
  );
}
