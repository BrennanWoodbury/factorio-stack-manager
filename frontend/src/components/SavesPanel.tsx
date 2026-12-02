import { useRef, useState } from 'react';
import { api } from '../api';
import type { SaveList, Server } from '../types';
import { run, toastSuccess } from '../ui';

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function SavesPanel({ server, catalog, onChanged, showRawSlots }: {
  server: Server;
  catalog: SaveList;
  onChanged: () => void;
  showRawSlots: boolean;
}) {
  const { selected, saves } = catalog;
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    setUploadError('');
    // The route normalizes the supplied name, then savePath normalizes it again.
    const stripZip = (name: string) => name.trim().replace(/\.zip$/i, '');
    const name = stripZip(stripZip(file.name));
    if (/^_autosave\d+$/.test(name)) {
      setUploadError('Rename this ZIP before uploading. Factorio reserves this name for an autosave slot.');
      return;
    }
    setUploading(true);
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
      setUploadError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const visible = saves.filter(save => !save.working && (showRawSlots || !/^_autosave\d+$/.test(save.name)));
  return (
    <section className="panel save-library" aria-labelledby="save-library-title">
      <div className="spread" style={{ marginBottom: 12 }}>
        <div>
          <h2 id="save-library-title">Uploaded &amp; manual saves</h2>
          <p className="muted small">Add a world here, then choose when to load it.</p>
        </div>
        <div className="row">
          <input
            ref={fileRef}
            type="file"
            aria-label="Upload save ZIP"
            accept=".zip"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f);
              e.target.value = '';
            }}
          />
          <button
            disabled={uploading}
            title="Generate a fresh map (server must be stopped)"
            onClick={async () => {
              const name = prompt('New save name (server must be stopped):', 'my-save');
              if (!name) return;
              const ok = await run(() => api.createSave(server.id, name), 'Save created');
              if (ok) onChanged();
            }}
          >
            + New save
          </button>
          <button disabled={uploading} onClick={() => fileRef.current?.click()}>
            {uploading ? 'Uploading…' : 'Upload .zip'}
          </button>
        </div>
      </div>

      {uploadError && <p role="alert">{uploadError}</p>}
      {visible.length === 0 && <p className="small muted">No uploaded or manual saves yet.</p>}

      {visible.length > 0 && (
        <div className="save-table-wrap"><table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Size</th>
              <th>Modified</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((s) => (
              <tr key={s.name}>
                <td className="mono">
                  <strong>{s.name}</strong>
                  {s.origin && <span className="file-origin muted small">{s.origin === 'uploaded' ? 'Uploaded' : 'Manual'}</span>}
                  {s.name === selected && !server.generateNewSave && (
                    <span className="badge running" style={{ marginLeft: 8 }}>
                      Loads on next start
                    </span>
                  )}
                </td>
                <td>{fmtSize(s.sizeBytes)}</td>
                <td className="small muted">{new Date(s.modifiedAt).toLocaleString()}</td>
                <td>
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <button
                      className="small"
                      title="Load this save now (restarts the server)"
                      onClick={async () => {
                        if (
                          !confirm(
                            `Restore the server onto "${s.name}"? This (re)starts the server and loads that save — any unsaved progress in the current game is lost.`,
                          )
                        )
                          return;
                        const ok = await run(
                          () => api.restoreSave(server.id, s.name),
                          `Restored — loading "${s.name}"`,
                        );
                        if (ok) onChanged();
                      }}
                    >
                      Restore
                    </button>
                    {s.name !== selected && (
                      <button
                        className="small"
                        title="Select for the next start (no restart)"
                        onClick={async () => {
                          const ok = await run(() => api.selectSave(server.id, s.name), 'Save selected');
                          if (ok) onChanged();
                        }}
                      >
                        Load next
                      </button>
                    )}
                    <a className="small" href={api.downloadSaveUrl(server.id, s.name)}>Download</a>
                    <button
                      className="danger small"
                      onClick={async () => {
                        if (!confirm(`Delete save "${s.name}"?`)) return;
                        const ok = await run(() => api.deleteSave(server.id, s.name), 'Deleted');
                        if (ok) onChanged();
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
