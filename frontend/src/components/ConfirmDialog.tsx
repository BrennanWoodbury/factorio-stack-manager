import type { ReactNode } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { t } from '../i18n';

/**
 * A question with Cancel and a confirm button, on Modal. The confirm is styled danger by
 * default since these gates guard destructive actions. For a one-off question from code,
 * askConfirm (ConfirmHost) shows this without any state of your own.
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel = t('confirm_dialog.confirm'),
  cancelLabel = t('confirm_dialog.cancel'),
  danger = true,
  confirmDisabled = false,
  extra,
  onConfirm,
  onCancel,
}: {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  confirmDisabled?: boolean;
  /** A third choice, between cancel and confirm. */
  extra?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      title={title}
      size={extra ? 'medium' : 'small'}
      onClose={onCancel}
      actions={
        <>
          <Button variant="ghost" onClick={onCancel}>
            {cancelLabel}
          </Button>
          {extra}
          <Button variant={danger ? 'danger' : 'primary'} disabled={confirmDisabled} onClick={onConfirm} autoFocus>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {body != null && <div className="small muted">{body}</div>}
    </Modal>
  );
}
