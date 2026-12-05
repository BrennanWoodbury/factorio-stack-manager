import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { Modpack, ModpackDetail } from '../types';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';

/** Delete a template, but only once no server runs on it. */
export function DeleteTemplateDialog({ template, onCancel, onDeleted }: {
  template: Modpack;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<ModpackDetail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    api.getModpack(template.id).then(
      (d) => !stopped && setDetail(d),
      (err: Error) => !stopped && setFailed(err.message),
    );
    return () => {
      stopped = true;
    };
  }, [template.id]);

  const running = detail?.usedBy.filter((s) => s.mounted) ?? [];
  const copies = detail?.usedBy.filter((s) => !s.mounted) ?? [];
  const drafts = detail?.newServerDrafts ?? 0;
  const blocked = !detail || running.length > 0;
  const names = (list: { name: string }[]) => list.map((s) => s.name).join(', ');

  return (
    <ConfirmDialog
      title={`Delete "${template.name}"?`}
      body={
        failed ? failed : !detail ? 'Checking which servers use it…' : running.length > 0 ? (
          <>
            <div>These servers run on it. Move each one to another template on its Mods tab first:</div>
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              {running.map((s) => (
                <li key={s.id}><Link to={`/servers/${s.id}?tab=mods`} onClick={onCancel}>{s.name}</Link></li>
              ))}
            </ul>
          </>
        ) : (
          [
            template.templateCount > 0 && `Its ${template.templateCount} World Gen Preset(s) will be deleted too.`,
            template.draftId && 'Its draft will be deleted too.',
            copies.length > 0 && `${names(copies)} ${copies.length === 1 ? 'has its' : 'have their'} own copy of the mods from an earlier version and keep${copies.length === 1 ? 's' : ''} it.`,
            drafts > 0 && `${drafts} new server${drafts === 1 ? '' : 's'} still being set up will need another template.`,
          ].filter(Boolean).join(' ') || 'No servers use it.'
        )
      }
      confirmLabel={busy ? 'Deleting…' : 'Delete template'}
      confirmDisabled={blocked || busy}
      onCancel={onCancel}
      onConfirm={async () => {
        if (busy || blocked) return;
        setBusy(true);
        if (await run(() => api.deleteModpack(template.id), 'Template deleted')) onDeleted();
        else onCancel();
      }}
    />
  );
}
