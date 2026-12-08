import { useState } from 'react';
import { useLoad } from '../useLoad';
import Flag from '@mui/icons-material/Flag';
import { api } from '../api';
import type { TempContainer } from '../types';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';
import { Button } from './Button';
import { formatDuration } from '../format';
import { t } from '../i18n';
import { Trans } from 'react-i18next';


/** Shown only while short-lived containers are running; opens a list to stop them. */
export function TempContainersFlag() {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<TempContainer | null>(null);
  // Checked often while the list is open; a failed check waits for the next one.
  const { data, reload: load } = useLoad(() => api.tempContainers(), [], { every: open ? 1500 : 4000, onError: 'silent' });
  const items: TempContainer[] = data?.containers ?? [];

  const stop = (c: TempContainer) => void run(() => api.stopTempContainer(c.id), t('temp_containers_flag.stopped')).then(load);

  if (items.length === 0 && !open) return null;
  return (
    <>
      <Button variant="ghost" className="temp-flag" title={t('temp_containers_flag.temporary_containers')} onClick={() => setOpen(true)} icon={<Flag fontSize="inherit" />}><Trans i18nKey="temp_containers_flag.running_2" values={{ length: items.length }} /></Button>
      {open && (
        <Modal
          title={t('temp_containers_flag.temporary_containers')}
          size="medium"
          onClose={() => setOpen(false)}
          headerActions={
            <>
              <Button
                size="small"
                disabled={!items.some((c) => c.idle)}
                onClick={() => void run(() => api.stopIdleTempContainers(), t('temp_containers_flag.stopped_idle_containers')).then(load)}
              >
                {t('temp_containers_flag.stop_all_idle')}
              </Button>
              <Button variant="ghost" size="small" onClick={() => setOpen(false)}>{t('temp_containers_flag.close')}</Button>
            </>
          }
        >
            <div className="small muted mb-12">
              {t('temp_containers_flag.short_lived_helpers_for_previews_tests')}
            </div>
            {items.length === 0 && <div className="muted">{t('temp_containers_flag.nothing_is_running')}</div>}
            {items.map((c) => (
              <div key={c.id} className="mod-row mt-8">
                <div>
                  <strong>{c.what}</strong>
                  <div className="small muted">{c.why}</div>
                  <div className="small muted"><Trans i18nKey="temp_containers_flag.running_for_2" values={{ value: formatDuration(Date.now() - Date.parse(c.startedAt)), value2: c.stopsAt && t('temp_containers_flag.stops_by_itself_in_value1', { value1: formatDuration(Date.parse(c.stopsAt) - Date.now()) }) }} /></div>
                </div>
                <Button variant="danger" size="small" aria-label={t('temp_containers_flag.stop_what', { what: c.what })} onClick={() => (c.idle ? stop(c) : setAsking(c))}>
                  {t('temp_containers_flag.stop')}
                </Button>
              </div>
            ))}
        </Modal>
      )}
      {asking && (
        <ConfirmDialog
          title={t('temp_containers_flag.stop_what_2', { what: asking.what })}
          body={t('temp_containers_flag.it_is_still_working_value1', { value1: asking.loses ?? 'Whatever is waiting for it will have to try again.' })}
          confirmLabel={t('temp_containers_flag.stop_it')}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            stop(asking);
            setAsking(null);
          }}
        />
      )}
    </>
  );
}
