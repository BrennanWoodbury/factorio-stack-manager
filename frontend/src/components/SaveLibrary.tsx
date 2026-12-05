import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { BackupInfo, SaveList, Server, ServerHistory } from '../types';
import { manualSaveNameError, manualSaveNames, normalizeSaveName, saveTimestamp } from '../manualSaveName';
import { ForkChoice, forkSince, SaveRestoreDialog } from './CheckpointDialog';
import { run, toastSuccess } from '../ui';
import { askConfirm, askText } from './ConfirmHost';
import { Button, ButtonLink } from './Button';
import { formatBytes, formatTime } from '../format';
import { PanelHead } from './Panel';
import { NewWorldDialog } from './NewWorldDialog';

interface LibraryEntry {
  archive: boolean;
  name: string;
  label: string;
  type: string;
  date: string;
  bytes: number;
}

function entriesFor(server: Server, catalog: SaveList, backups: BackupInfo[], showRawSlots: boolean): LibraryEntry[] {
  const entries = catalog.saves
    .filter(save => !save.working && (showRawSlots || !/^_autosave\d+$/.test(save.name)))
    .map(save => ({
      archive: false,
      name: save.name,
      label: save.name,
      type: save.origin === 'manual' ? 'Manual save' : save.origin === 'uploaded' ? 'Uploaded save' : 'World file',
      date: save.modifiedAt,
      bytes: save.sizeBytes,
    }));
  for (const backup of backups) {
    const internal = /^_autosave\d+$/.test(backup.source) || catalog.saves.some(s => s.working && s.name === backup.source);
    entries.push({
      archive: true,
      name: backup.name,
      label: internal ? server.name : backup.source,
      type: backup.kind === 'auto' ? 'Old scheduled backup' : 'Manual save',
      date: backup.createdAt,
      bytes: backup.sizeBytes,
    });
  }
  return entries.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

export function SaveLibrary({ server, catalog, backups, history, stopped, running, onChanged, showRawSlots, focusSaveName }: {
  /** For how many autosaves a restore would leave behind. */
  history: ServerHistory | null;
  focusSaveName?: string;
  server: Server;
  catalog: SaveList;
  backups: BackupInfo[];
  stopped: boolean;
  running: boolean;
  onChanged: () => void;
  showRawSlots: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState<LibraryEntry | null>(null);
  const saveNames = manualSaveNames(catalog, server.saveName);
  const fileRef = useRef<HTMLInputElement>(null);
  const linkedRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (focusSaveName) linkedRow.current?.focus();
  }, [focusSaveName]);
  const entries = entriesFor(server, catalog, backups, showRawSlots);

  const upload = async (file: File) => {
    setError('');
    // The route normalizes the supplied name, then savePath normalizes it again.
    const stripZip = (name: string) => name.trim().replace(/\.zip$/i, '');
    const name = stripZip(stripZip(file.name));
    if (/^_autosave\d+$/.test(name)) {
      setError('Rename this ZIP before uploading. Factorio reserves this name for an autosave slot.');
      return;
    }
    setBusy(true);
    try {
      const latest = await api.listSaves(server.id);
      const loadsNext = latest.selected === name && !server.generateNewSave;
      const exists = latest.saves.some(save => save.name === name);
      if (loadsNext || exists) {
        const yes = await askConfirm({
          title: exists ? `Replace “${name}” with this upload?` : `Upload “${name}”?`,
          body: loadsNext ? 'The next start will load the uploaded file.' : undefined,
          confirmLabel: exists ? 'Replace save' : 'Upload save',
        });
        if (!yes) return;
      }
      await api.uploadSave(server.id, file, file.name);
      toastSuccess('Save uploaded');
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const capture = async () => {
    const input = await askText({
      title: 'Save the world now',
      label: 'Name of the manual save',
      initial: `world-${saveTimestamp()}`,
      confirmLabel: 'Save',
      validate: (v) => manualSaveNameError(normalizeSaveName(v), saveNames),
    });
    if (input === null) return;
    const name = normalizeSaveName(input);
    const invalid = manualSaveNameError(name, saveNames);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError('');
    setBusy(true);
    try {
      const captured = await api.captureSave(server.id, name);
      toastSuccess(`Manual save “${captured.name}” added to the library.`);
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const [keepFork, setKeepFork] = useState(true);
  const [newWorld, setNewWorld] = useState(false);
  const restore = async (entry: LibraryEntry, preRestoreSaveName?: string) => {
    setBusy(true);
    try {
      if (entry.archive) await api.restoreBackup(server.id, entry.name, preRestoreSaveName, keepFork);
      else await api.restoreSave(server.id, entry.name, preRestoreSaveName, keepFork);
      toastSuccess(`Restored “${entry.label}”.`);
      setChoice(null);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const remove = async (entry: LibraryEntry) => {
    const date = formatTime(entry.date);
    const yes = await askConfirm({ title: `Delete “${entry.label}”?`, body: `This ${entry.type.toLowerCase()} is from ${date}.`, confirmLabel: entry.archive ? 'Delete backup' : 'Delete save' });
    if (!yes) return;
    const ok = await run(() => entry.archive
      ? api.deleteBackup(server.id, entry.name)
      : api.deleteSave(server.id, entry.name), 'Deleted');
    if (ok) onChanged();
  };

  return (
    <section className="panel save-library" aria-labelledby="save-library-title">
      <PanelHead
        title="Manual saves"
        titleId="save-library-title"
        note="Worlds kept on purpose: Save now, uploads, new worlds, and the copies FSM makes before a Factorio version change. Download, restore or delete them; they stay until you delete them. To go back to a recent point in play, use Autosaves; to return to a branch you left by restoring, use Forks."
        actions={
          <>
            <Button variant="primary" disabled={busy} onClick={() => void capture()}>Save now</Button>
            <input ref={fileRef} type="file" aria-label="Upload save ZIP" accept=".zip" hidden
              onChange={event => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
                event.target.value = '';
              }} />
            <Button disabled={busy} onClick={() => fileRef.current?.click()}>Upload .zip</Button>
            <Button disabled={busy} onClick={() => setNewWorld(true)}>New world…</Button>
          </>
        }
      />
      {error && <p role="alert">{error}</p>}
      {entries.length === 0 ? <p className="small muted">Nothing here yet. Save now saves the world as it is.</p> : (
        <div className="save-table-wrap">
          <table aria-labelledby="save-library-title">
            <thead>
              <tr><th>Name</th><th>Type</th><th>Date</th><th>Size</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {entries.map(entry => (
                <tr key={`${entry.archive ? 'backup' : 'save'}:${entry.name}`}
                  ref={!entry.archive && entry.name === focusSaveName ? linkedRow : undefined}
                  tabIndex={!entry.archive && entry.name === focusSaveName ? -1 : undefined}>
                  <td><strong>{entry.label}</strong></td>
                  <td>{entry.type}</td>
                  <td className="small muted"><time dateTime={entry.date} title={formatTime(entry.date)}>{new Date(entry.date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></td>
                  <td>{formatBytes(entry.bytes)}</td>
                  <td>
                    <div className="row checkpoint-actions">
                      <ButtonLink size="small" href={entry.archive
                        ? api.downloadBackupUrl(server.id, entry.name)
                        : api.downloadSaveUrl(server.id, entry.name)}>Download</ButtonLink>
                      <Button size="small" disabled={busy} onClick={() => { setKeepFork(true); setChoice(entry); }}>Restore</Button>
                      <Button variant="danger" size="small" disabled={busy} onClick={() => void remove(entry)}>Delete</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {choice && <SaveRestoreDialog title={`Restore ${choice.type.toLowerCase()} “${choice.label}”?`} confirm="Restore"
        description={<p>{`Saved ${formatTime(choice.date)}. `}{stopped ? 'This starts the server with that world.'
          : 'This restarts the server with that world.'}</p>}
        {...{ busy, running, saveNames }} onCancel={() => setChoice(null)} onConfirm={name => restore(choice, name)}>
        <ForkChoice count={history ? forkSince(history, Date.parse(choice.date)).length : 0} keep={keepFork} busy={busy} onChange={setKeepFork} />
      </SaveRestoreDialog>}
      {newWorld && <NewWorldDialog server={server} history={history} saveNames={saveNames} running={running}
        onClose={() => setNewWorld(false)} onDone={() => { setNewWorld(false); onChanged(); }} />}
    </section>
  );
}
