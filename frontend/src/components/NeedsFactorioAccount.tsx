import { useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';
import { useLoad } from '../useLoad';
import { Banner } from './Banner';
import { Button } from './Button';
import { FactorioAccountDialog } from './FactorioAccountDialog';

/** What the account is missing for, on each page. */
const WHY = {
  get mods() { return t('needs_factorio_account.mods'); },
  get save() { return t('needs_factorio_account.save'); },
  get public() { return t('needs_factorio_account.public'); },
};

/**
 * A warning across the top of a page that needs the Factorio.com account, while there is none:
 * `why` says what for. Its button opens the account in a popup, so nothing on the page is lost,
 * unless `onSetUp` goes to it instead (FSM Settings); null is for its own tab, which needs no
 * button. The warning goes away by itself once an account
 * is saved. Not for the dashboard: servers run without one.
 */
export function NeedsFactorioAccount({ why = 'mods', onSetUp }: { why?: keyof typeof WHY; onSetUp?: (() => void) | null }) {
  const { data, reload } = useLoad(() => api.getFactorioAccount(), [], { every: 5000, onError: 'silent' });
  const [open, setOpen] = useState(false);
  if (!data || data.factorio.configured) return null;
  return (
    <>
      <Banner kind="warning" actions={onSetUp !== null && <Button onClick={onSetUp ?? (() => setOpen(true))}>{t('needs_factorio_account.set_up')}</Button>}>
        {WHY[why]}
      </Banner>
      {open && <FactorioAccountDialog onClose={() => setOpen(false)} onSaved={() => { setOpen(false); reload(); }} />}
    </>
  );
}
