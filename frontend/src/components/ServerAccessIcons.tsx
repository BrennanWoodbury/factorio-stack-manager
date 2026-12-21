import HowToReg from '@mui/icons-material/HowToReg';
import Lock from '@mui/icons-material/Lock';
import MeetingRoom from '@mui/icons-material/MeetingRoom';
import Public from '@mui/icons-material/Public';
import type { Server } from '../types';
import { t } from '../i18n';

/**
 * After a server's name: whether it's public, has a password and is whitelisted. Public and password
 * show only when they're on. The whitelist always shows one way or the other, as a server anyone can
 * join is easy to miss. When FSM couldn't read who can join, nothing shows.
 */
export function ServerAccessIcons({ server: s }: { server: Server }) {
  const whitelisted = s.whitelistCount;
  const icons = [
    s.public && { Icon: Public, label: t('server_summary.public'), hint: t('server_summary.public_hint') },
    s.hasPassword && { Icon: Lock, label: t('server_summary.password'), hint: t('server_summary.password_hint') },
    !!whitelisted && { Icon: HowToReg, label: t('server_summary.whitelisted'), hint: t('server_summary.whitelisted_hint', { count: whitelisted }) },
    whitelisted === 0 && {
      Icon: MeetingRoom,
      label: t('server_summary.not_whitelisted'),
      hint: s.hasPassword ? t('server_summary.not_whitelisted_password_hint') : t('server_summary.not_whitelisted_hint'),
      tone: 'text-warn',
    },
  ].filter((icon) => !!icon);
  if (icons.length === 0) return null;
  return (
    <span className="server-access">
      {icons.map(({ Icon, label, hint, tone = 'muted' }) => (
        <span key={label} className={`small ${tone} inline-icon`} role="img" aria-label={label} title={hint}>
          <Icon fontSize="inherit" aria-hidden />
        </span>
      ))}
    </span>
  );
}
