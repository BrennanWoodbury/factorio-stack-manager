import HowToReg from '@mui/icons-material/HowToReg';
import Lock from '@mui/icons-material/Lock';
import Public from '@mui/icons-material/Public';
import type { Server } from '../types';
import { t } from '../i18n';

/** After a server's name: whether it's public, has a password and is whitelisted. Only what's on shows. */
export function ServerAccessIcons({ server: s }: { server: Server }) {
  const whitelisted = s.whitelistCount ?? 0;
  const icons = [
    s.public && { Icon: Public, label: t('server_summary.public'), hint: t('server_summary.public_hint') },
    s.hasPassword && { Icon: Lock, label: t('server_summary.password'), hint: t('server_summary.password_hint') },
    whitelisted > 0 && { Icon: HowToReg, label: t('server_summary.whitelisted'), hint: t('server_summary.whitelisted_hint', { count: whitelisted }) },
  ].filter((icon) => !!icon);
  if (icons.length === 0) return null;
  return (
    <span className="server-access">
      {icons.map(({ Icon, label, hint }) => (
        <span key={label} className="small muted inline-icon" role="img" aria-label={label} title={hint}>
          <Icon fontSize="inherit" aria-hidden />
        </span>
      ))}
    </span>
  );
}
