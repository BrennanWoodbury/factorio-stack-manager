import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import {
  clearHistory,
  getHistory,
  subscribeHistory,
  subscribeToasts,
  type Notice,
} from '../ui';
import { Button, buttonClass } from './Button';
import { formatClock } from '../format';
import type { ReactNode } from 'react';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutlined';
import ErrorOutline from '@mui/icons-material/ErrorOutlineOutlined';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import NotificationsNone from '@mui/icons-material/NotificationsNone';
import { t } from '../i18n';

const kindIcon: Record<Notice['kind'], ReactNode> = {
  error: <ErrorOutline fontSize="small" className="text-red" />,
  success: <CheckCircleOutline fontSize="small" className="text-green" />,
  info: <InfoOutlined fontSize="small" className="muted" />,
};

/** The longest text the backend takes (notificationSchema). */
const MAX_MESSAGE = 2000;

/** Keep a notice in Notification History. If that fails it's dropped: a notification about it would only fail too. */
async function keep(n: Notice): Promise<void> {
  if (n.saved) return;
  try {
    await api.addNotification(n.kind, n.message.length > MAX_MESSAGE ? `${n.message.slice(0, MAX_MESSAGE - 1)}…` : n.message);
  } catch {
    /* still under the bell */
  }
}

/**
 * Header bell that lists every notification since the page loaded or the list was
 * cleared (the same ones shown as toasts, including inline errors), with an unread
 * count for those that arrived since the panel was last opened. Each one is also
 * kept in FSM Settings → Notification History. The bell is only there when signed in, so nothing
 * is sent from the login page.
 */
export function NotificationsCenter() {
  const [items, setItems] = useState<Notice[]>(getHistory());
  const [open, setOpen] = useState(false);
  const [lastSeen, setLastSeen] = useState(Date.now());

  useEffect(() => subscribeHistory((h) => setItems([...h])), []);
  useEffect(() => subscribeToasts((n) => void keep(n)), []);

  const unread = items.filter((n) => n.time > lastSeen).length;

  // Whatever was on screen while the panel was open has been seen.
  const close = () => {
    setLastSeen(Date.now());
    setOpen(false);
  };
  const toggle = () => {
    if (open) return close();
    setLastSeen(Date.now());
    setOpen(true);
  };

  return (
    <div style={{ position: 'relative' }}>
      <Button
        variant="ghost"
        iconOnly
        onClick={toggle}
        title={t('notifications_center.notifications')}
        aria-label={unread > 0 ? t('notifications_center.notifications_unread_new', { unread }) : t('notifications_center.notifications')}
        icon={
          <>
            <NotificationsNone fontSize="small" />
            {unread > 0 && <span className="notif-badge">{unread > 99 ? '99+' : unread}</span>}
          </>
        }
      />

      {open && (
        <>
          <div className="notif-backdrop" onClick={close} />
          <div className="notif-panel">
            <div className="spread" style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)' }}>
              <strong>{t('notifications_center.notifications')}</strong>
              <div className="row">
                <Button variant="ghost" size="small" onClick={() => clearHistory()} disabled={items.length === 0}>
                  {t('notifications_center.clear')}
                </Button>
                <Button variant="ghost" size="small" onClick={close}>
                  {t('notifications_center.close')}
                </Button>
              </div>
            </div>
            <div className="notif-list">
              {items.length === 0 && (
                <div className="muted small" style={{ padding: 16, textAlign: 'center' }}>
                  {t('notifications_center.no_notifications_yet')}
                </div>
              )}
              {items.map((n) => (
                <div key={n.id} className={`notif-item ${n.kind}`}>
                  <span className="notif-icon">{kindIcon[n.kind]}</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="notif-msg">{n.message}</div>
                    <div className="small muted">{formatClock(n.time)}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="row" style={{ padding: '8px 12px', borderTop: '1px solid var(--border)', justifyContent: 'center' }}>
              <Link to="/settings#settings/history" onClick={close} className={buttonClass({ variant: 'ghost', size: 'small' }, 'button-link')}>
                {t('notifications_center.see_more')}
              </Link>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
