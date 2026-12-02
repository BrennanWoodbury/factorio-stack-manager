import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { BackupInfo, SaveList, Server } from '../types';
import { run, toastError, toastSuccess } from '../ui';

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function BackupsPanel({ server, catalog, onChanged }: { server: Server; catalog: SaveList | null; onChanged: () => void }) {
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setBackups((await api.listBackups(server.id)).backups);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, [server.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const backupNow = async () => {
    setBusy(true);
    const ok = await run(async () => {
      const r = await api.backupNow(server.id);
      setBackups(r.backups);
    }, 'Backup created');
    setBusy(false);
    if (ok) void load();
  };

  const sourceLabel = (source: string) => {
    if (/^_autosave\d+$/.test(source)) return 'Autosave';
    if (!catalog || catalog.saves.some(save => save.name === source && save.working)) return 'Server save';
    return source;
  };

  return (
    <section className="panel saves-section" aria-labelledby="backups-title">
      <div className="spread">
        <div>
          <h2 id="backups-title">Backups</h2>
          <p className="small muted">{server.autoBackup
            ? `Automatic backups every ${server.backupIntervalMinutes} minutes.`
            : 'Automatic backups are off.'} Manual backups are kept separately.</p>
        </div>
        <div className="row checkpoint-actions">
          <Link className="small" to="?tab=settings&section=backups">Backup settings</Link>
          <button className="small" disabled={busy} onClick={() => void backupNow()}>
            {busy ? 'Backing up…' : 'Back up now'}
          </button>
        </div>
      </div>

      {backups.length === 0 ? (
        <div className="small muted" style={{ marginTop: 12 }}>
          No backups yet.
        </div>
      ) : (
        <div className="save-table-wrap"><table>
          <thead>
            <tr>
              <th>Type</th>
              <th>Save</th>
              <th>Size</th>
              <th>Created</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {backups.map((b) => (
              <tr key={b.name}>
                <td>
                  <span className={`badge ${b.kind === 'auto' ? 'running' : 'stopped'}`}>
                    <span className="dot" />
                    {b.kind === 'auto' ? 'Auto' : 'Manual'}
                  </span>
                </td>
                <td>{sourceLabel(b.source)}</td>
                <td>{fmtSize(b.sizeBytes)}</td>
                <td className="small muted">{new Date(b.createdAt).toLocaleString()}</td>
                <td>
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <a className="small" href={api.downloadBackupUrl(server.id, b.name)}>Download</a>
                    <button
                      className="small"
                      onClick={async () => {
                        if (
                          !confirm(
                            'Restore this backup for the next start? The server must be stopped. ' +
                            (/^_autosave\d+$/.test(b.source)
                              ? 'A working copy will be created from the backup.'
                              : `This replaces the contents of “${sourceLabel(b.source)}” with the backup.`),
                          )
                        )
                          return;
                        const ok = await run(
                          () => api.restoreBackup(server.id, b.name),
                          'Backup restored',
                        );
                        if (ok) {
                          toastSuccess('Start the server to load the restored save.');
                          onChanged();
                        }
                      }}
                    >
                      Restore from here
                    </button>
                    <button
                      className="danger small"
                      onClick={async () => {
                        if (!confirm(`Delete the ${b.kind} backup from ${new Date(b.createdAt).toLocaleString()}?`)) return;
                        await run(() => api.deleteBackup(server.id, b.name), 'Deleted');
                        await load();
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </section>
  );
}
