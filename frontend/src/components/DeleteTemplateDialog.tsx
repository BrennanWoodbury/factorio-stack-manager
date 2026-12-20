import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { Modpack, ModpackDetail } from '../types';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { useLoad } from '../useLoad';
import { t } from '../i18n';

/** Delete a template, but only once no server runs on it. */
export function DeleteTemplateDialog({ template, onCancel, onDeleted }: {
  template: Modpack;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { data: detail, error: failed } = useLoad<ModpackDetail>(() => api.getModpack(template.id), [template.id]);

  const running = detail?.usedBy.filter((s) => s.mounted) ?? [];
  const copies = detail?.usedBy.filter((s) => !s.mounted) ?? [];
  const drafts = detail?.newServerDrafts ?? 0;
  const blocked = !detail || running.length > 0;
  const names = (list: { name: string }[]) => list.map((s) => s.name).join(', ');

  return (
    <ConfirmDialog
      title={t('delete_template_dialog.delete_name', { name: template.name })}
      body={
        failed ? failed : !detail ? t('delete_template_dialog.checking_which_servers_use_it') : running.length > 0 ? (
          <>
            <div>{t('delete_template_dialog.these_servers_run_on_it_move')}</div>
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              {running.map((s) => (
                <li key={s.id}><Link to={`/servers/${s.id}?tab=mods`} onClick={onCancel}>{s.name}</Link></li>
              ))}
            </ul>
          </>
        ) : (
          [
            template.templateCount > 0 && t('delete_template_dialog.its_templatecount_world_gen_preset_s', { templateCount: template.templateCount }),
            template.draftId && t('delete_template_dialog.its_draft_will_be_deleted_too'),
            copies.length > 0 && t('delete_template_dialog.own_copies', { count: copies.length, names: names(copies) }),
            drafts > 0 && t('delete_template_dialog.drafts', { count: drafts }),
          ].filter(Boolean).join(' ') || t('delete_template_dialog.no_servers_use_it')
        )
      }
      confirmLabel={busy ? t('delete_template_dialog.deleting') : t('delete_template_dialog.delete_template')}
      confirmDisabled={blocked || busy}
      onCancel={onCancel}
      onConfirm={async () => {
        if (busy || blocked) return;
        setBusy(true);
        if (await run(() => api.deleteModpack(template.id), t('delete_template_dialog.template_deleted'))) onDeleted();
        else onCancel();
      }}
    />
  );
}
