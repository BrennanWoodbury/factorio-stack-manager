import { useState } from 'react';
import { api } from '../api';
import type { Server, ServerHistory } from '../types';
import { manualSaveNameError, normalizeSaveName, saveTimestamp } from '../manualSaveName';
import { useLoad } from '../useLoad';
import { toastSuccess } from '../ui';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { ForkChoice } from './CheckpointDialog';
import { Modal } from './Modal';

/**
 * Make a fresh world from the server's map settings and seed, as if it had never been played,
 * and optionally start the server on it. Everything is asked here, before anything happens.
 */
export function NewWorldDialog({ server, history, saveNames, running, onClose, onDone }: {
  server: Server;
  history: ServerHistory | null;
  saveNames: Set<string>;
  running: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(`new-world-${saveTimestamp()}`);
  const [start, setStart] = useState(true);
  const [keepFork, setKeepFork] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seed = useLoad(() => api.getMapGen(server.id), [server.id], { onError: 'silent' }).data?.mapGen.seed;
  const clean = normalizeSaveName(name);
  const invalid = manualSaveNameError(clean, saveNames);
  // The new world shares nothing with the old one: the whole current run is left behind.
  const current = history?.runs[0];
  const left = current ? history!.checkpoints.filter((c) => c.available && c.runId === current.id).length : 0;

  const make = async () => {
    setBusy(true);
    setError('');
    try {
      const made = await api.newWorld(server.id, clean, start, keepFork);
      toastSuccess(start ? `Started on the new world “${made.name}”.` : `New world “${made.name}” added to the library.`);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Make a new world"
      size="medium"
      closeDisabled={busy}
      onClose={onClose}
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || running || !!invalid} onClick={() => void make()}>
            {busy ? 'Making the world…' : start ? 'Make it and start' : 'Make it'}
          </Button>
        </>
      }
    >
      <p>
        A fresh world from this server&apos;s map settings,{' '}
        {typeof seed === 'number' ? <>seed <span className="mono">{seed}</span></> : 'with a new random seed'}, made with Factorio{' '}
        {server.factorioTag || 'stable'} and its template&apos;s mods, as if it had never been played. Your current world stays
        in Manual saves.
      </p>
      {running && <p role="alert" className="text-warn">Stop the server first: a new world is made while it is stopped.</p>}
      <label htmlFor="new-world-name">Name</label>
      <input id="new-world-name" value={name} disabled={busy} aria-invalid={invalid ? true : undefined} onChange={(e) => setName(e.target.value)} />
      {invalid && <div className="small text-red" role="alert">{invalid}</div>}
      <Checkbox className="mt-12" checked={start} disabled={busy} onChange={setStart} label="Start the server on it" />
      {start && <div className="mt-8"><ForkChoice count={left} keep={keepFork} busy={busy} onChange={setKeepFork} /></div>}
      {error && <p role="alert" className="text-red">{error}</p>}
    </Modal>
  );
}
