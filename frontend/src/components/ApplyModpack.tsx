import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Modpack } from '../types';
import { toastError, toastSuccess } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';

/**
 * Apply a Server Template to a server or to a new-server wizard draft — both are
 * server rows as far as the API is concerned, so this takes an id rather than a
 * whole Server, which a draft doesn't have.
 */
export function ApplyModpack({
  serverId,
  appliedModpackId,
  shared = false,
  onApplied,
}: {
  serverId: string;
  /** Shown as "currently applied" when known; a draft doesn't track it. */
  appliedModpackId?: string | null;
  /** A real server shares the pack's folder; a draft gets a copy. */
  shared?: boolean;
  onApplied: () => void;
}) {
  const [packs, setPacks] = useState<Modpack[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmMissing, setConfirmMissing] = useState<string[] | null>(null);

  useEffect(() => {
    void api
      .listModpacks()
      .then((r) => setPacks(r.modpacks.filter((p) => p.published !== false)))
      .catch(() => {});
  }, []);

  const applied = packs.find((p) => p.id === appliedModpackId);

  /**
   * Ask before applying when mods would have to be fetched. Applying writes the
   * mod list and only then downloads, so a failure part-way leaves a server whose
   * list names mods it doesn't have — worth a question rather than a surprise.
   */
  const start = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const { missing } = await api.planModpack(selected, serverId);
      if (missing.length > 0) {
        setConfirmMissing(missing);
        return;
      }
      await apply();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    setBusy(true);
    try {
      const r = await api.applyModpack(selected, serverId);
      if (r.errors.length > 0) {
        // The reason, not just the count: "applied with errors" over a list of
        // names is what left a broken mod set with nothing to act on.
        toastError(
          `Applied, but ${r.errors.length} mod(s) failed to download — ` +
            r.errors.map((e) => `${e.name}: ${e.error}`).join('; '),
        );
      } else {
        toastSuccess(`Applied Server Template (${r.downloaded.length} mods downloaded)`);
      }
      onApplied();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (packs.length === 0) return null;

  return (
    <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      <div className="spread">
        <div>
          <strong>Apply a Server Template</strong>
          {applied && (
            <span className="small muted" style={{ marginLeft: 8 }}>
              currently applied: <span className="badge running">{applied.name}</span>
            </span>
          )}
        </div>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <select className="grow" value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">Choose a Server Template…</option>
          {packs.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.modCount} mods)
            </option>
          ))}
        </select>
        <button className="primary" disabled={!selected || busy} onClick={() => void start()}>
          {busy ? 'Applying…' : 'Apply & download'}
        </button>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        {shared
          ? "The server will share this template's mods and its base game, from the next start. Its current mod list is no longer used."
          : "Applying replaces the mod list with the template's, then downloads the mods. Takes effect on next start."}
      </div>

      {confirmMissing && (
        <ConfirmDialog
          title="Download missing mods?"
          danger={false}
          confirmLabel="Download & apply"
          body={
            <>
              {confirmMissing.length} mod(s) in this template aren&apos;t downloaded yet:{' '}
              <span className="mono">{confirmMissing.join(', ')}</span>. They&apos;ll be fetched
              from the mod portal now.
            </>
          }
          onCancel={() => {
            setConfirmMissing(null);
            toastError(
              `Server Template not applied. ${confirmMissing.length} mod(s) still need downloading.`,
            );
          }}
          onConfirm={() => {
            setConfirmMissing(null);
            void apply();
          }}
        />
      )}
    </div>
  );
}
