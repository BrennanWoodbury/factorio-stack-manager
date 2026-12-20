import { useState, type ReactNode } from 'react';
import { acknowledge, acknowledged, type About } from '../acknowledged';
import { Banner } from './Banner';
import { Button } from './Button';
import { t } from '../i18n';

/**
 * An info Banner to read once: Got it hides it in this browser. `about` is what it says that can
 * change. It's remembered with the acknowledgement, and the notice comes back when it no longer
 * matches. Where a plain comparison is too strict, `stillFits` decides. FSM Settings → Advanced
 * brings every notice back. For something that needs fixing, use a warning Banner, which stays.
 */
export function Notice({ id, about = {}, stillFits, title, className, children }: {
  /** Never changes and is unique to this notice, such as 'port-forwarding'. */
  id: string;
  about?: About;
  stillFits?: (acknowledged: About) => boolean;
  title?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const now = JSON.stringify(about);
  // Also here, so it closes where the browser keeps nothing.
  const [closed, setClosed] = useState<string | null>(null);
  const seen = acknowledged(id);
  if (closed === now || (seen && (stillFits ? stillFits(seen) : JSON.stringify(seen) === now))) return null;
  return (
    <Banner
      kind="info"
      className={className}
      title={title}
      actions={<Button size="small" onClick={() => { acknowledge(id, about); setClosed(now); }}>{t('notice.got_it')}</Button>}
    >
      {children}
    </Banner>
  );
}
