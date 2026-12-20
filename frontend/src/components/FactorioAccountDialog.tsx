import { Button } from './Button';
import { FactorioAccountFields, useFactorioAccountForm } from './FactorioAccountPanel';
import { Loading } from './Loading';
import { Modal } from './Modal';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** Adding the Factorio.com account without leaving the page that needs it. Stays open if it can't be saved. */
export function FactorioAccountDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const form = useFactorioAccountForm();
  const complete = !!form && form.username.trim() !== '' && (form.token.trim() !== '' || form.account.hasToken);
  const waiting = !complete || form.busy;
  return (
    <Modal
      title={t('factorio_account_panel.factorio_com_account')}
      size="medium"
      closeDisabled={form?.busy}
      onClose={onClose}
      actions={
        <>
          <Button variant="ghost" disabled={form?.busy} onClick={onClose}>{t('confirm_dialog.cancel')}</Button>
          <Button disabled={waiting} onClick={() => void form?.test()}>
            {form?.action === 'test' ? t('factorio_account_panel.testing') : t('factorio_account_panel.test')}
          </Button>
          <Button variant="primary" disabled={waiting} onClick={() => void form?.save().then((ok) => ok && onSaved())}>
            {form?.action === 'save' ? t('factorio_account_panel.saving') : t('factorio_account_panel.save')}
          </Button>
        </>
      }
    >
      {form ? <FactorioAccountFields form={form} /> : <Loading />}
      <div className="small muted mt-12"><Trans i18nKey="factorio_account_panel.change_later" components={{ c1: <strong /> }} /></div>
    </Modal>
  );
}
