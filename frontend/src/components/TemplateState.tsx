import EditIcon from '@mui/icons-material/Edit';
import LockIcon from '@mui/icons-material/Lock';
import type { Modpack } from '../types';
import { t } from '../i18n';

/** Live versions are view-only; everything else can be edited. */
export const isLive = (pack?: Modpack | null): boolean => !!pack?.published && !pack.draftOf;

/** Says, wherever a template is open, whether this is the live version or a draft. */
export function TemplateState({ pack }: { pack?: Modpack | null }) {
  if (!pack) return null;
  const live = isLive(pack);
  return (
    <span className={`template-state ${live ? 'is-live' : 'is-draft'}`}>
      {live ? <LockIcon fontSize="inherit" /> : <EditIcon fontSize="inherit" />}
      {live ? t('template_state.live_view_only') : pack.draftOf ? t('template_state.draft_editing') : t('template_state.not_published_editing')}
    </span>
  );
}
