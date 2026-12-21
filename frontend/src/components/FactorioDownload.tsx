import type { ImageDownload } from '../types';
import { formatBytes } from '../format';
import { t } from '../i18n';
import { Button } from './Button';
import { Banner } from './Banner';

function factorioName(tag: string): string {
  if (tag === 'stable') return t('factorio_download.stable');
  if (tag === 'latest') return t('factorio_download.experimental');
  return t('factorio_download.version', { version: tag });
}

/** A Factorio version being downloaded, with how far it is, or why that failed and a way to try again. */
export function FactorioDownload({ tag, download, error, onRetry }: {
  tag: string;
  download?: ImageDownload | null;
  error?: string | null;
  onRetry?: () => void;
}) {
  if (error && !download) {
    return (
      <Banner kind="error" actions={onRetry && <Button size="small" onClick={onRetry}>{t('factorio_download.try_again')}</Button>}>
        {error}
      </Banner>
    );
  }
  const factorio = factorioName(tag);
  const unpacking = download?.state === 'unpacking';
  const { received = 0, total = null, percent = 0 } = download ?? {};
  return (
    <div className="factorio-download">
      <div role="status">
        {unpacking
          ? t('factorio_download.unpacking', { factorio })
          : total
            ? t('factorio_download.downloading_size', { factorio, size: formatBytes(total) })
            : t('factorio_download.downloading', { factorio })}
      </div>
      {/* Without a value the bar only shows that something is happening. */}
      <progress aria-label={t('factorio_download.progress', { factorio })} max={100} value={unpacking || received === 0 ? undefined : percent} />
      {!unpacking && received > 0 && (
        <div className="small muted">{t('factorio_download.so_far', { percent, received: formatBytes(received) })}</div>
      )}
    </div>
  );
}
