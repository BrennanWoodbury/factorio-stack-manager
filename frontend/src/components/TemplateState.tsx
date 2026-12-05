import EditIcon from '@mui/icons-material/Edit';
import LockIcon from '@mui/icons-material/Lock';
import type { Modpack } from '../types';

/** Live versions are view-only; everything else can be edited. */
export const isLive = (pack?: Modpack | null): boolean => !!pack?.published && !pack.draftOf;

/** Says, wherever a template is open, whether this is the live version or a draft. */
export function TemplateState({ pack }: { pack?: Modpack | null }) {
  if (!pack) return null;
  const live = isLive(pack);
  return (
    <span className={`template-state ${live ? 'is-live' : 'is-draft'}`}>
      {live ? <LockIcon fontSize="inherit" /> : <EditIcon fontSize="inherit" />}
      {live ? 'Live: view only' : pack.draftOf ? 'Draft: editing' : 'Not published: editing'}
    </span>
  );
}
