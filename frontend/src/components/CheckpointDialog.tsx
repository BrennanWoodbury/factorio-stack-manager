import { useState, type ReactNode } from 'react';
import { ApiError } from '../api';
import { toastError } from '../ui';
import { manualSaveNameError, normalizeSaveName, suggestedPreRestoreName } from '../manualSaveName';
import type { Checkpoint, CheckpointRestore, ServerHistory } from '../types';
import { Modal } from './Modal';
import { Button } from './Button';
import { formatTime } from '../format';

export const localDate = (date: string) => formatTime(date);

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
  return (
    <Modal
      title={title}
      size="medium"
      closeDisabled={busy}
      onClose={onCancel}
      actions={
        <>
          <Button autoFocus disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button variant="danger" disabled={busy || confirmDisabled} onClick={onConfirm}>{busy ? 'Working…' : confirm}</Button>
        </>
      }
    >
      <div className="checkpoint-dialog">{children}</div>
    </Modal>
  );
}

/** The autosaves of the current run newer than `after` (ms): what a restore leaves behind. */
export function forkSince(history: ServerHistory, after: number): Checkpoint[] {
  const current = history.runs[0];
  return current ? history.checkpoints.filter(c => c.available && c.runId === current.id && Date.parse(c.createdAt) > after) : [];
}

/**
 * Every restore asks the same question: keep the autosaves it leaves behind as a fork until
 * they're released, or let them age out.
 */
export function ForkChoice({ count, keep, busy, onChange }: { count: number; keep: boolean; busy: boolean; onChange: (keep: boolean) => void }) {
  if (count === 0) return <p className="small muted">No autosaves were made after this point, so there is no fork to keep.</p>;
  const many = count === 1 ? '1 autosave' : `${count} autosaves`;
  return (
    <fieldset disabled={busy}>
      <legend>Keep the autosaves from where you left off? {many} from this run are newer than the point you are restoring.</legend>
      <label><input type="radio" name="fork" checked={keep} onChange={() => onChange(true)} />Keep them as a fork until I release them</label>
      <label><input type="radio" name="fork" checked={!keep} onChange={() => onChange(false)} />Don&apos;t keep them (they age out like other autosaves)</label>
    </fieldset>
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

/** Release every autosave one restore keeps, saying what is deleted now and what stays. */
export function ReleaseForkDialog({ history, runId, busy, onCancel, onConfirm }: {
  history: ServerHistory;
  runId: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const held = history.checkpoints.filter(c => c.holds.includes(runId));
  const deleted = held.filter(c => expiry(history, c, runId).deletesZip);
  const stay = held.length - deleted.length;
  const many = (n: number) => `${n} autosave${n === 1 ? '' : 's'}`;
  return (
    <Dialog title={`Release this fork (${many(held.length)})?`} confirm={deleted.length ? `Release and delete ${many(deleted.length)}` : 'Release fork'}
      {...{ busy, onCancel, onConfirm }}>
      <p>{deleted.length > 0
        ? `${many(deleted.length)} (${deleted.map(c => '#' + c.serial).join(', ')}) will be deleted now.`
        : 'Nothing is deleted now.'}</p>
      {stay > 0 && <p className="small muted">
        {`${many(stay)} stay${stay === 1 ? 's' : ''}: still kept by another fork, or among the newest ${history.keep} autosaves, which age out as usual.`}
      </p>}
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
  const [keep, setKeep] = useState(true);
  const retain = keep ? candidates.map(c => c.serial) : [];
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
      <ForkChoice count={candidates.length} keep={keep} busy={busy} onChange={setKeep} />
      {from != null && !availableEndpoints.includes(from) && <p className="small muted">The ZIP for #{from} has expired.</p>}
    </SaveRestoreDialog>
  );
}
