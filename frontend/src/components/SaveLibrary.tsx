import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { BackupInfo, SaveList, Server } from '../types';
import { manualSaveNameError, manualSaveNames, normalizeSaveName, saveTimestamp } from '../manualSaveName';
import { SaveRestoreDialog } from './CheckpointDialog';
import { run, toastSuccess } from '../ui';
import { askConfirm, askText } from './ConfirmHost';

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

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
      type: backup.kind === 'auto' ? 'Scheduled backup' : 'Manual save',
      date: backup.createdAt,
      bytes: backup.sizeBytes,
    });
  }
  return entries.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

export function SaveLibrary({ server, catalog, backups, stopped, running, onChanged, showRawSlots, focusSaveName }: {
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

  const restore = async (entry: LibraryEntry, preRestoreSaveName?: string) => {
    setBusy(true);
    try {
      if (entry.archive) await api.restoreBackup(server.id, entry.name, preRestoreSaveName);
      else await api.restoreSave(server.id, entry.name, preRestoreSaveName);
      toastSuccess(`Restored “${entry.label}”.`);
      setChoice(null);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const remove = async (entry: LibraryEntry) => {
    const date = new Date(entry.date).toLocaleString();
    const yes = await askConfirm({ title: `Delete “${entry.label}”?`, body: `This ${entry.type.toLowerCase()} is from ${date}.`, confirmLabel: entry.archive ? 'Delete backup' : 'Delete save' });
    if (!yes) return;
    const ok = await run(() => entry.archive
      ? api.deleteBackup(server.id, entry.name)
      : api.deleteSave(server.id, entry.name), 'Deleted');
    if (ok) onChanged();
  };

  return (
    <section className="panel save-library" aria-labelledby="save-library-title">
      <div className="spread" style={{ marginBottom: 12 }}>
        <div>
          <h2 id="save-library-title">Save library</h2>
          <p className="muted small">
            Copies of the world you can download, restore or delete.{' '}
            {server.autoBackup
              ? `FSM backs it up every ${server.backupIntervalMinutes} minutes and keeps the newest ${server.backupKeep}.`
              : 'Scheduled backups are off.'}
            {' '}Manual saves and uploads stay until you delete them.{' '}
            <Link to="?tab=config&section=backups">Backup settings</Link>
          </p>
        </div>
        <div className="row">
          <button className="primary" disabled={busy} onClick={() => void capture()}>Back up now</button>
          <input ref={fileRef} type="file" aria-label="Upload save ZIP" accept=".zip" hidden
            onChange={event => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
              event.target.value = '';
            }} />
          <button disabled={busy} onClick={() => fileRef.current?.click()}>Upload .zip</button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {entries.length === 0 ? <p className="small muted">Nothing here yet. Back up now saves the world as it is, and scheduled backups show up here too.</p> : (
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
                  <td className="small muted"><time dateTime={entry.date} title={new Date(entry.date).toLocaleString()}>{new Date(entry.date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></td>
                  <td>{fmtSize(entry.bytes)}</td>
                  <td>
                    <div className="row checkpoint-actions">
                      <a className="button-link small" href={entry.archive
                        ? api.downloadBackupUrl(server.id, entry.name)
                        : api.downloadSaveUrl(server.id, entry.name)}>Download</a>
                      <button className="small" disabled={busy} onClick={() => setChoice(entry)}>Restore</button>
                      <button className="danger small" disabled={busy} onClick={() => void remove(entry)}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {choice && <SaveRestoreDialog title={`Restore ${choice.type.toLowerCase()} “${choice.label}”?`} confirm="Restore"
        description={<p>{`Saved ${new Date(choice.date).toLocaleString()}. `}{stopped ? 'This starts the server with that world.'
          : 'This restarts the server with that world.'}</p>}
        {...{ busy, running, saveNames }} onCancel={() => setChoice(null)} onConfirm={name => restore(choice, name)} />}
    </section>
  );
}
