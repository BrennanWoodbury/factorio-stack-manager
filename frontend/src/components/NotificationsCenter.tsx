import { useEffect, useState } from 'react';
import {
  clearHistory,
  getHistory,
  subscribeHistory,
  type Notice,
} from '../ui';
import { Button } from './Button';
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

/**
 * Header bell that opens a persistent log of every notification (the same ones
 * shown as toasts, including inline errors). Shows an unread count for notices
 * that arrived since the panel was last opened.
 */
export function NotificationsCenter() {
  const [items, setItems] = useState<Notice[]>(getHistory());
  const [open, setOpen] = useState(false);
  const [lastSeen, setLastSeen] = useState(Date.now());

  useEffect(() => subscribeHistory((h) => setItems([...h])), []);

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
          </div>
        </>
      )}
    </div>
  );
}
