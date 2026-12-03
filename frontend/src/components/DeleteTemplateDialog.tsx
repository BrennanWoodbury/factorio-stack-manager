import { useState } from 'react';
import { api } from '../api';
import type { Modpack } from '../types';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';

export function DeleteTemplateDialog({ template, onCancel, onDeleted }: {
  template: Modpack;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      title={`Delete "${template.name}"?`}
      body={
        (template.templateCount > 0 ? `Its ${template.templateCount} preset(s) will be deleted too. ` : '') +
        (template.draftId ? 'Its draft will be deleted too. ' : '') +
        'Servers using it keep their current mods and worlds.'
      }
      confirmLabel={busy ? 'Deleting…' : 'Delete template'}
      onCancel={onCancel}
      onConfirm={async () => {
        if (busy) return;
        setBusy(true);
        if (await run(() => api.deleteModpack(template.id), 'Template deleted')) onDeleted();
        else onCancel();
      }}
    />
  );
}
