import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { ModEntry, ModProblem, Server } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { ModSearchBox } from './ModSearchBox';
import { ApplyModpack, FollowTemplate } from './ApplyModpack';
import { askConfirm } from './ConfirmHost';

export function ModsPanel({ server, onChanged }: { server: Server; onChanged: () => void }) {
  if (server.modpackMounted) return <SharedMods server={server} onChanged={onChanged} />;
  return <OwnMods server={server} onChanged={onChanged} />;
}

/** The server runs on its modpack's folder: shown here, changed on the modpack. */
function SharedMods({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const [mods, setMods] = useState<ModEntry[]>([]);
  const [problems, setProblems] = useState<ModProblem[]>([]);
  const [packName, setPackName] = useState('its modpack');
  const packId = server.appliedModpackId;

  useEffect(() => {
    void api.getMods(server.id).then((r) => setMods(r.mods)).catch((err) => toastError((err as Error).message));
    void api.getModProblems(server.id).then((r) => setProblems(r.problems)).catch(() => {});
    if (packId) void api.getModpack(packId).then((d) => setPackName(d.pack.name)).catch(() => {});
  }, [server.id, packId]);

  return (
    <div className="panel">
      <div className="spread" style={{ marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>Mods</h2>
        <div className="row">
          <a href={`/modpacks/${packId}`}><button className="primary">Open template</button></a>
        </div>
      </div>
      <div className="small muted" style={{ marginBottom: 10 }}>
        This server shares the mods of <strong>{packName}</strong>. Changes to the Server Template load at the next restart.
      </div>
      {problems.map((p, i) => (
        <div key={i} className="small mod-failed">{p.mod}: {p.detail}</div>
      ))}
      <table>
        <tbody>
          {mods.map((m) => (
            <tr key={m.name}>
              <td className="mono">{m.name}</td>
              <td style={{ width: 90 }} className="small muted">{m.enabled ? 'On' : 'Off'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ApplyModpack serverId={server.id} appliedModpackId={packId} onApplied={onChanged} />
    </div>
  );
}

function OwnMods({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const [mods, setMods] = useState<ModEntry[]>([]);
  const [problems, setProblems] = useState<ModProblem[]>([]);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.getMods(server.id);
      setMods(r.mods);
      setProblems((await api.getModProblems(server.id).catch(() => null))?.problems ?? []);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, [server.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const addByName = (name: string) => {
    if (!name || mods.some((m) => m.name === name)) return;
    setMods((m) => [...m, { name, enabled: true }]);
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await api.putMods(server.id, mods);
      setMods(r.mods);
      setProblems(r.problems ?? []);
      if (r.errors.length > 0) {
        toastError(`Some mods failed: ${r.errors.map((e) => `${e.name} (${e.error})`).join('; ')}`);
      } else {
        toastSuccess(
          r.downloaded.length > 0
            ? `Saved. Downloaded: ${r.downloaded.map((d) => `${d.name}@${d.version}`).join(', ')}`
            : 'Mod list saved',
        );
      }
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="panel">
      <div className="spread" style={{ marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>Mods</h2>
        <div className="row">
          <input
            ref={fileRef}
            type="file"
            accept=".zip"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const ok = await run(() => api.uploadMod(server.id, f), 'Mod uploaded');
              if (ok) await load();
            }}
          />
          <button onClick={() => fileRef.current?.click()} title="Upload a mod .zip">
            Upload .zip
          </button>
          <button
            onClick={async () => {
              const r = await api.updateMods(server.id).catch((err) => {
                toastError((err as Error).message);
                return null;
              });
              if (r) {
                setMods(r.mods);
                toastSuccess(
                  r.updated.length
                    ? `Updated: ${r.updated.map((u) => `${u.name}@${u.version}`).join(', ')}`
                    : 'Nothing to update',
                );
              }
            }}
            title="Re-download the latest release of every enabled mod"
          >
            Update all
          </button>
          <a href={api.exportModsUrl(server.id)}>
            <button title="Download a shareable manifest">Export</button>
          </a>
          <button
            className="danger"
            onClick={async () => {
              const yes = await askConfirm({ title: 'Remove all mods?', body: 'Only the base game is left.', confirmLabel: 'Remove all mods' });
              if (!yes) return;
              const r = await api.deleteAllMods(server.id).catch((err) => {
                toastError((err as Error).message);
                return null;
              });
              if (r) {
                setMods(r.mods);
                toastSuccess('All mods removed');
              }
            }}
          >
            Delete all
          </button>
          <button className="primary" disabled={saving} onClick={() => void run(save)}>
            {saving ? 'Applying…' : 'Save & download'}
          </button>
        </div>
      </div>

      {server.appliedModpackId && server.templateName && (
        <div className="pack-warning" style={{ marginBottom: 12 }}>
          <div className="small" style={{ flex: '1 1 320px' }}>
            This server isn&apos;t following <strong>{server.templateName}</strong>. It has its own copy of the mods
            from an earlier version, so the template&apos;s changes don&apos;t reach it. Following it again swaps
            these mods for the template&apos;s from the next start.
          </div>
          <FollowTemplate
            serverId={server.id}
            templateId={server.appliedModpackId}
            templateName={server.templateName}
            onApplied={() => {
              void load();
              onChanged();
            }}
          />
        </div>
      )}

      {problems.length > 0 && (
        <div
          className="small"
          style={{
            marginBottom: 12,
            padding: '10px 12px',
            borderRadius: 6,
            border: '1px solid var(--red)',
            background: 'rgba(229,83,60,0.10)',
          }}
        >
          <strong style={{ color: 'var(--red)' }}>
            This mod set won&apos;t load — the server will refuse to start:
          </strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {problems.map((p, i) => (
              <li key={`${p.mod}-${i}`}>
                <span className="mono">{p.mod}</span> — {p.detail}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!server.hasFactorioCredentials && (
        <div className="small muted" style={{ marginBottom: 10 }}>
          No global Factorio.com account set (Servers dashboard → Factorio.com account). You can still
          edit the list, but enabled mods can't be downloaded until it's provided. Restart the server
          to apply changes.
        </div>
      )}

      <table>
        <tbody>
          {mods.map((m, i) => (
            <tr key={m.name}>
              <td className="mono">
                {m.name}
                {m.name === 'base' && <span className="small muted"> (required)</span>}
              </td>
              <td style={{ width: 90 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={m.enabled}
                    disabled={m.name === 'base'}
                    onChange={(e) =>
                      setMods((cur) =>
                        cur.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)),
                      )
                    }
                  />
                  enabled
                </label>
              </td>
              <td style={{ width: 60 }}>
                {m.name !== 'base' && (
                  <button
                    className="danger ghost"
                    onClick={() => setMods((cur) => cur.filter((_, j) => j !== i))}
                  >
                    ✕
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ marginTop: 18, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
        <ModSearchBox onAdd={addByName} installed={mods.map((m) => m.name)} />
      </div>

      <div className="small muted" style={{ marginTop: 12 }}>
        Added mods still need <strong>Save &amp; download</strong> above, then take effect on the
        next server start/restart.
      </div>

      <ApplyModpack
        serverId={server.id}
        appliedModpackId={server.appliedModpackId}
        onApplied={() => {
          void load();
          onChanged();
        }}
      />
    </div>
  );
}
