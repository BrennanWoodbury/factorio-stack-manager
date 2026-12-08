import { CopyValue } from './CopyValue';
import { t } from '../i18n';

/** Where a server's files are on the host. Short shows only its last two parts, such as servers/f0ce2f16. */
export function ServerFolder({ folder, short = false }: { folder?: string; short?: boolean }) {
  if (!folder) return null;
  return <CopyValue label={t('server_folder.folder')} value={folder} shown={short ? folder.split(/[\\/]/).slice(-2).join('/') : undefined} />;
}
