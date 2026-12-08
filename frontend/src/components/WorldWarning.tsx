import { api } from '../api';
import type { Server } from '../types';
import { run } from '../ui';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** The last start left out mods the world uses, or started from an older save. */
export function WorldWarning({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const w = server.worldWarning;
  if (!w) return null;
  const older = w.olderWorld;
  return (
    <div className="restart-status" role="status" onClick={(e) => e.stopPropagation()}>
      <div>
        {older && (
          <>
            <strong>{t('world_warning.started_from_an_older_save')}</strong>
            <div className="small restart-reason"><Trans i18nKey="world_warning.factorio_cant_open_the_world_saved" values={{ runs: older.runs, saved: older.saved, started: older.started, kept: older.kept }} /></div>
          </>
        )}
        {w.missing.length > 0 && (
          <>
            <strong>{t('world_warning.world_started_without_some_mods')}</strong>
            <div className="small restart-reason" title={w.missing.join(', ')}><Trans i18nKey="world_warning.missing_2" values={{ value: w.missing.join(', '), value2: w.backup ? t('world_warning.backup_backup', { backup: w.backup }) : '' }} /></div>
          </>
        )}
      </div>
      <div className="row">
        <Button size="small" onClick={() => void run(() => api.dismissWorldWarning(server.id)).then(onChanged)}>{t('world_warning.dismiss')}</Button>
      </div>
    </div>
  );
}
