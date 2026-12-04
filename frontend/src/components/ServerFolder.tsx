import { CopyValue } from './CopyValue';

/** Where a server's files are on the host. Short shows only its last two parts, such as servers/f0ce2f16. */
export function ServerFolder({ folder, short = false }: { folder?: string; short?: boolean }) {
  if (!folder) return null;
  return <CopyValue label="Folder" value={folder} shown={short ? folder.split(/[\\/]/).slice(-2).join('/') : undefined} />;
}
