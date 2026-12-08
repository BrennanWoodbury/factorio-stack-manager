import { useEffect, useState } from 'react';
import { t } from '../i18n';

/** Why the first preview is slow. Waits a second, so nothing flashes when it is quick. */
export function PreviewStarting() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  if (!show) return null;
  return (
    <div className="small muted preview-starting" role="status">
      {t('preview_starting.starting_a_temporary_factorio_container_with')}
    </div>
  );
}
