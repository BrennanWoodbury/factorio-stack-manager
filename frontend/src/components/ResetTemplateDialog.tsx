import { useState } from 'react';
import { api } from '../api';
import type { Modpack } from '../types';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { useLoad } from '../useLoad';
import { t } from '../i18n';

/** A built-in template differs from how it came: it has presets, config, another default preset or a draft. */
export const isCustomized = (template: Modpack): boolean =>
  template.templateCount > 0 || !!template.draftId || !!template.hasConfig || !!template.customDefaultPreset;

/** Put a built-in template back as it came. */
export function ResetTemplateDialog({ template, onCancel, onReset }: {
  template: Modpack;
  onCancel: () => void;
  onReset: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { data: detail, error } = useLoad(() => api.getModpack(template.id), [template.id], { onError: 'keep' });
  const servers: string[] | null = detail ? detail.usedBy.filter((s) => s.mounted).map((s) => s.name) : error ? [] : null;

  const n = template.templateCount;
  return (
    <ConfirmDialog
      title={t('reset_template_dialog.reset_name', { name: template.name })}
      body={[
        n > 0 && t('reset_template_dialog.presets_deleted', { count: n }),
        template.hasConfig && t('reset_template_dialog.its_config_goes_back_to_the'),
        template.customDefaultPreset && t('reset_template_dialog.default_preset_goes_back'),
        template.draftId && t('reset_template_dialog.its_draft_is_discarded'),
        servers && servers.length > 0 && t('reset_template_dialog.servers_get_it', { count: servers.length, names: servers.join(', ') }),
      ].filter(Boolean).join(' ')}
      confirmLabel={busy ? t('reset_template_dialog.resetting') : t('reset_template_dialog.reset_template')}
      confirmDisabled={busy || servers === null}
      onCancel={onCancel}
      onConfirm={async () => {
        if (busy) return;
        setBusy(true);
        if (await run(() => api.resetTemplate(template.id), t('reset_template_dialog.template_reset'))) onReset();
        else onCancel();
      }}
    />
  );
}
