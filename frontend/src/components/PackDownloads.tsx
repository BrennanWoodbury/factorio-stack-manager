import { useEffect, useRef, useState } from 'react';
import History from '@mui/icons-material/History';
import { api } from '../api';
import type { DownloadRecord, PackDownloads, PackModStatus } from '../types';

/** Why this pack's previews can't be trusted yet, or null when every mod is in place. */
export function downloadNotice(d: PackDownloads | null): string | null {
  if (!d || d.ready) return null;
  if (d.working) return d.total > 0 ? `Downloading mods: ${d.done} of ${d.total} ready.` : 'Preparing mods…';
  const failed = d.mods.filter((m) => m.state === 'failed').map((m) => m.name);
  if (failed.length > 0) return `Couldn't download: ${failed.join(', ')}.`;
  if (d.error) return `Couldn't prepare this template: ${d.error}`;
  return `${d.total - d.done} of ${d.total} mods are not downloaded yet.`;
}

/** Says previews may be wrong, and stays until every mod is saved and downloaded. */
export function PreviewWarning({
  unsaved,
  downloads,
  onRetry,
}: {
  unsaved: boolean;
  downloads: PackDownloads | null;
  onRetry: () => void;
}) {
  const notice = downloadNotice(downloads);
  if (!unsaved && !notice) return null;
  return (
    <div className="pack-warning" role="alert">
      <div>
        {unsaved && <div>You have unsaved changes. Previews use the saved version, so they may not match.</div>}
        {notice && <div>{notice} Previews wait until every mod is ready.</div>}
      </div>
      {downloads && !downloads.ready && !downloads.working && (
        <button className="small" onClick={onRetry}>
          {downloads.mods.some((m) => m.state === 'failed') || downloads.error ? 'Retry' : 'Download'}
        </button>
      )}
    </div>
  );
}

export function fmtSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
}

function fmtLeft(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s left`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s left`;
}

/** One mod's download: how far, how fast, how long, and whether it is stuck. */
export function ModProgress({ status, onCancel }: { status: PackModStatus; onCancel: () => void }) {
  const p = status.state === 'downloading' ? status.progress : undefined;
  const parts: string[] = [];
  if (!p) parts.push(status.state === 'waiting' ? 'Waiting…' : 'Starting…');
  else {
    parts.push(p.total ? `${fmtSize(p.received)} of ${fmtSize(p.total)}` : fmtSize(p.received));
    if (p.stalled) parts.push('Stalled: no data coming in');
    else if (p.bytesPerSecond > 0) {
      parts.push(`${fmtSize(p.bytesPerSecond)}/s`);
      if (p.total) parts.push(fmtLeft((p.total - p.received) / p.bytesPerSecond));
    }
    if (p.attempt > 1) parts.push(`try ${p.attempt} of 3`);
  }
  return (
    <span className={`mod-progress small${p?.stalled ? ' mod-failed' : ''}`}>
      {p && <progress aria-label={`${status.name} download`} max={p.total ?? undefined} value={p.total ? p.received : undefined} />}
      <span>{parts.join(' · ')}</span>
      <button className="small" aria-label={`Cancel ${status.name}`} onClick={onCancel}>
        Cancel
      </button>
    </span>
  );
}

const RESULT = { done: 'Downloaded', failed: 'Failed', canceled: 'Canceled' };

/** A button that shows what this template downloaded lately, and what went wrong. */
export function DownloadHistory({ packId, working }: { packId: string; working: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ghost icon-text" onClick={() => setOpen(true)}>
        <History fontSize="inherit" /> Download history
      </button>
      {open && <HistoryDialog packId={packId} working={working} onClose={() => setOpen(false)} />}
    </>
  );
}

function HistoryDialog({ packId, working, onClose }: { packId: string; working: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<DownloadRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    api.packDownloadHistory(packId).then(
      (r) => {
        if (stopped) return;
        setRows(r.history);
        setError(null);
      },
      (err: Error) => !stopped && setError(err.message),
    );
    return () => {
      stopped = true;
    };
  }, [packId, working]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="history-backdrop" onClick={onClose}>
      <div className="panel history-dialog" role="dialog" aria-modal="true" aria-label="Download history" onClick={(e) => e.stopPropagation()}>
        <div className="spread">
          <h2 style={{ margin: 0 }}>Download history</h2>
          <button autoFocus onClick={onClose}>Close</button>
        </div>
        <div className="mod-pane-list">
          {error && <div className="small mod-failed">{error}</div>}
          {!rows && !error && <div className="small muted">Loading…</div>}
      {rows?.length === 0 && <div className="small muted">Nothing downloaded yet.</div>}
      {rows?.map((r, i) => (
        <div key={i} className="mod-row small">
          <span className="mono mod-name">
            {r.mod} {r.version ?? ''}
          </span>
          <span className={r.result === 'failed' ? 'mod-failed' : 'muted'}>
            {RESULT[r.result]}
            {r.error ? `: ${r.error}` : ''}
            {r.attempts > 1 ? ` (${r.attempts} tries)` : ''}
          </span>
          <span className="muted">
            {fmtSize(r.bytes)} in {Math.max(1, Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000))}s
          </span>
          <span className="muted">{new Date(r.startedAt).toLocaleString()}</span>
        </div>
      ))}
        </div>
      </div>
    </div>
  );
}
