import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { BackupInfo, SaveList, Server } from '../types';
import { run, toastSuccess } from '../ui';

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
      type: save.origin === 'manual' ? 'Manual save' : save.origin === 'uploaded' ? 'Uploaded save' : 'Saved file',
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

export function SaveLibrary({ server, catalog, backups, stopped, onChanged, showRawSlots }: {
  server: Server;
  catalog: SaveList;
  backups: BackupInfo[];
  stopped: boolean;
  onChanged: () => void;
  showRawSlots: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const entries = entriesFor(server, catalog, backups, showRawSlots);
  const isNext = (entry: LibraryEntry) => !entry.archive && !server.generateNewSave && entry.name === catalog.selected;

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
        const question = exists ? `Replace “${name}” with this upload?` : `Upload “${name}”?`;
        const impact = loadsNext ? ' The next start will load the uploaded file.' : '';
        if (!confirm(question + impact)) return;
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
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const input = prompt('Name this manual save', `world-${stamp}`);
    if (input === null) return;
    const name = input.trim().replace(/\.zip$/i, '').trim();
    if (!name || /^_autosave\d+$/.test(name)) {
      setError('Choose a name for the manual save. Factorio reserves _autosave slots.');
      return;
    }
    if (catalog.saves.some(save => save.name === name)) {
      setError(`“${name}” already exists. Choose a distinct name for this manual save.`);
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

  const restore = async (entry: LibraryEntry) => {
    const question = entry.archive
      ? `Load the ${entry.type.toLowerCase()} of “${entry.label}” from ${new Date(entry.date).toLocaleString()} on next start? The server will use a separate working copy.`
      : `Restore “${entry.label}” now? This restarts the server and discards unsaved progress.`;
    if (!confirm(question)) return;
    const ok = await run(
      () => entry.archive ? api.restoreBackup(server.id, entry.name) : api.restoreSave(server.id, entry.name),
      entry.archive ? 'Backup restored. Start the server to load the working copy.' : `Restored “${entry.label}”.`,
    );
    if (ok) onChanged();
  };

  const remove = async (entry: LibraryEntry) => {
    const date = new Date(entry.date).toLocaleString();
    if (!confirm(`Delete the ${entry.type.toLowerCase()} “${entry.label}” from ${date}?`)) return;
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
            Manual saves and uploads stay until you delete them.{' '}
            {server.autoBackup
              ? `Scheduled every ${server.backupIntervalMinutes} minutes. Newest ${server.backupKeep} kept.`
              : 'Scheduled backups are off.'}
            {' '}<Link to="?tab=settings&section=backups">Backup settings</Link>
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
      {entries.length === 0 ? <p className="small muted">No saves in the library yet.</p> : (
        <div className="save-table-wrap">
          <table aria-labelledby="save-library-title">
            <thead>
              <tr><th>Name</th><th>Type</th><th>Date</th><th>Size</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {entries.map(entry => (
                <tr key={`${entry.archive ? 'backup' : 'save'}:${entry.name}`}>
                  <td>
                    <strong>{entry.label}</strong>
                    {isNext(entry) && <span className="badge running" style={{ marginLeft: 8 }}>Loads on next start</span>}
                  </td>
                  <td>{entry.type}</td>
                  <td className="small muted"><time dateTime={entry.date}>{new Date(entry.date).toLocaleString()}</time></td>
                  <td>{fmtSize(entry.bytes)}</td>
                  <td>
                    <div className="row checkpoint-actions">
                      <a className="small" href={entry.archive
                        ? api.downloadBackupUrl(server.id, entry.name)
                        : api.downloadSaveUrl(server.id, entry.name)}>Download</a>
                      <button className="small" disabled={entry.archive && !stopped}
                        title={entry.archive ? 'Stop the server to restore a working copy for the next start' : 'Restore now and restart the server'}
                        onClick={() => void restore(entry)}>{entry.archive ? 'Load next' : 'Restore'}</button>
                      {!entry.archive && !isNext(entry) && <button className="small"
                        onClick={async () => {
                          const ok = await run(() => api.selectSave(server.id, entry.name), 'Queued for next start');
                          if (ok) onChanged();
                        }}>Load next</button>}
                      <button className="danger small" onClick={() => void remove(entry)}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
