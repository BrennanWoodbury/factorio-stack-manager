import { useState } from 'react';
import History from '@mui/icons-material/History';
import { api } from '../api';
import type { DownloadRecord, PackDownloads, PackModStatus } from '../types';
import { HistoryList } from './HistoryList';
import { Modal } from './Modal';
import { Button } from './Button';
import { useLoad } from '../useLoad';
import { formatBytes } from '../format';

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
        <Button size="small" onClick={onRetry}>
          {downloads.mods.some((m) => m.state === 'failed') || downloads.error ? 'Retry' : 'Download'}
        </Button>
      )}
    </div>
  );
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
    parts.push(p.total ? `${formatBytes(p.received)} of ${formatBytes(p.total)}` : formatBytes(p.received));
    if (p.stalled) parts.push('Stalled: no data coming in');
    else if (p.bytesPerSecond > 0) {
      parts.push(`${formatBytes(p.bytesPerSecond)}/s`);
      if (p.total) parts.push(fmtLeft((p.total - p.received) / p.bytesPerSecond));
    }
    if (p.attempt > 1) parts.push(`try ${p.attempt} of 3`);
  }
  return (
    <span className={`mod-progress small${p?.stalled ? ' mod-failed' : ''}`}>
      {p && <progress aria-label={`${status.name} download`} max={p.total ?? undefined} value={p.total ? p.received : undefined} />}
      <span>{parts.join(' · ')}</span>
      <Button size="small" aria-label={`Cancel ${status.name}`} onClick={onCancel}>
        Cancel
      </Button>
    </span>
  );
}

const RESULT = { done: 'Downloaded', failed: 'Failed', canceled: 'Canceled' };

/** A button that shows what this template downloaded lately, and what went wrong. */
export function DownloadHistory({ packId, working }: { packId: string; working: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)} icon={<History fontSize="inherit" />}>
        Download history
      </Button>
      {open && <HistoryDialog packId={packId} working={working} onClose={() => setOpen(false)} />}
    </>
  );
}

function HistoryDialog({ packId, working, onClose }: { packId: string; working: boolean; onClose: () => void }) {
  const { data, error } = useLoad(() => api.packDownloadHistory(packId), [packId, working]);
  const rows: DownloadRecord[] | null = data?.history ?? null;
  return (
    <Modal title="Download history" size="large" onClose={onClose} headerActions={<Button autoFocus onClick={onClose}>Close</Button>}>
        <HistoryList
          error={error}
          label="Downloads"
          empty="Nothing downloaded yet."
          entries={rows && rows.map((r, i) => ({
            id: i,
            at: r.startedAt,
            label: RESULT[r.result],
            tone: r.result === 'failed' ? 'bad' : r.result === 'done' ? 'good' : 'plain',
            message: (
              <>
                <span className="mono">{r.mod} {r.version ?? ''}</span>
                <span className="muted">
                  {' '}· {formatBytes(r.bytes)} in {Math.max(1, Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000))}s
                  {r.attempts > 1 ? ` · ${r.attempts} tries` : ''}
                </span>
                {r.error && <div className="mod-failed">{r.error}</div>}
              </>
            ),
          }))}
        />
    </Modal>
  );
}
