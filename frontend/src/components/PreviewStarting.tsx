import { useEffect, useState } from 'react';
import type { PackDownloads } from '../types';
import { t } from '../i18n';
import { FactorioDownload } from './FactorioDownload';

/** Why the first preview is slow. Waits a second, so nothing flashes when it is quick. `factorio` is the template's Factorio version, while it isn't here. */
export function PreviewStarting({ factorio }: { factorio?: PackDownloads['factorio'] }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  if (!show) return null;
  if (factorio?.download) return <FactorioDownload {...factorio} />;
  return (
    <div className="small muted preview-starting" role="status">
      {t('preview_starting.starting_a_temporary_factorio_container_with')}
    </div>
  );
}
