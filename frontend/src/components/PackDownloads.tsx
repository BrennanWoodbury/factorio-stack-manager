import { useState } from 'react';
import History from '@mui/icons-material/History';
import { api } from '../api';
import type { DownloadRecord, PackDownloads, PackModStatus } from '../types';
import { HistoryList } from './HistoryList';
import { Modal } from './Modal';
import { Button } from './Button';
import { Banner } from './Banner';
import { useLoad } from '../useLoad';
import { formatBytes } from '../format';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** Why this pack's previews can't be trusted yet, or null when every mod is in place. */
export function downloadNotice(d: PackDownloads | null): string | null {
  if (!d || d.ready) return null;
  if (d.working) return d.total > 0 ? t('pack_downloads.downloading_mods_done_of_total_ready', { done: d.done, total: d.total }) : t('pack_downloads.preparing_mods');
  const failed = d.mods.filter((m) => m.state === 'failed').map((m) => m.name);
  if (failed.length > 0) return t('pack_downloads.couldnt_download_value1', { value1: failed.join(', ') });
  if (d.error) return t('pack_downloads.couldnt_prepare_this_template_error', { error: d.error });
  return t('pack_downloads.value1_of_total_mods_are_not', { value1: d.total - d.done, total: d.total });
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
    <Banner
      kind="warning"
      actions={downloads && !downloads.ready && !downloads.working && (
        <Button size="small" onClick={onRetry}>
          {downloads.mods.some((m) => m.state === 'failed') || downloads.error ? t('pack_downloads.retry') : t('pack_downloads.download')}
        </Button>
      )}
    >
      {unsaved && <div>{t('pack_downloads.you_have_unsaved_changes_previews_use')}</div>}
      {notice && <div><Trans i18nKey="pack_downloads.previews_wait_until_every_mod_is_2" values={{ notice }} /></div>}
    </Banner>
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
  if (!p) parts.push(status.state === 'waiting' ? t('pack_downloads.waiting') : t('pack_downloads.starting'));
  else {
    parts.push(p.total ? `${formatBytes(p.received)} of ${formatBytes(p.total)}` : formatBytes(p.received));
    if (p.stalled) parts.push(t('pack_downloads.stalled'));
    else if (p.bytesPerSecond > 0) {
      parts.push(`${formatBytes(p.bytesPerSecond)}/s`);
      if (p.total) parts.push(fmtLeft((p.total - p.received) / p.bytesPerSecond));
    }
    if (p.attempt > 1) parts.push(t('pack_downloads.attempt', { attempt: p.attempt, of: 3 }));
  }
  return (
    <span className={`mod-progress small${p?.stalled ? ' mod-failed' : ''}`}>
      {p && <progress aria-label={`${status.name} download`} max={p.total ?? undefined} value={p.total ? p.received : undefined} />}
      <span>{parts.join(' · ')}</span>
      <Button size="small" aria-label={t('pack_downloads.cancel_name', { name: status.name })} onClick={onCancel}>
        {t('pack_downloads.cancel')}
      </Button>
    </span>
  );
}

const RESULT = { get done() { return t('pack_downloads.downloaded'); }, get failed() { return t('pack_downloads.failed'); }, get canceled() { return t('pack_downloads.canceled'); } };

/** A button that shows what this template downloaded lately, and what went wrong. */
export function DownloadHistory({ packId, working }: { packId: string; working: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)} icon={<History fontSize="inherit" />}>
        {t('pack_downloads.download_history')}
      </Button>
      {open && <HistoryDialog packId={packId} working={working} onClose={() => setOpen(false)} />}
    </>
  );
}

function HistoryDialog({ packId, working, onClose }: { packId: string; working: boolean; onClose: () => void }) {
  const { data, error } = useLoad(() => api.packDownloadHistory(packId), [packId, working]);
  const rows: DownloadRecord[] | null = data?.history ?? null;
  return (
    <Modal title={t('pack_downloads.download_history')} size="large" onClose={onClose} headerActions={<Button autoFocus onClick={onClose}>{t('pack_downloads.close')}</Button>}>
        <HistoryList
          error={error}
          label={t('pack_downloads.downloads')}
          empty={t('pack_downloads.nothing_downloaded_yet')}
          entries={rows && rows.map((r, i) => ({
            id: i,
            at: r.startedAt,
            label: RESULT[r.result],
            tone: r.result === 'failed' ? 'bad' : r.result === 'done' ? 'good' : 'plain',
            message: (
              <>
                <span className="mono">{r.mod} {r.version ?? ''}</span>
                <span className="muted"><Trans i18nKey="pack_downloads.in_s" values={{ value: formatBytes(r.bytes), value2: Math.max(1, Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000)), value3: r.attempts > 1 ? t('pack_downloads.attempts_tries', { attempts: r.attempts }) : '' }} /></span>
                {r.error && <div className="mod-failed">{r.error}</div>}
              </>
            ),
          }))}
        />
    </Modal>
  );
}
