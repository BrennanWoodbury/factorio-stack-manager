import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Modpack } from '../types';
import { api } from '../api';
import { toastSuccess, run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { t } from '../i18n';

/** Copy a World Gen Preset into a Server Template: this one by default, or another. */
export function ClonePresetDialog({ id, name, into, onCancel, onCloned }: {
  id: string;
  name: string;
  /** The template the copy goes into unless another is picked; the first one when there is none. */
  into?: string | null;
  onCancel: () => void;
  onCloned: (packId: string | null, id: string) => void;
}) {
  const [templates, setTemplates] = useState<Modpack[]>([]);
  const [target, setTarget] = useState(into ?? '');
  useEffect(() => {
    void api.listModpacks().then((r) => {
      const mine = r.modpacks.filter((template) => !template.builtin);
      setTemplates(mine);
      setTarget((now) => now || mine[0]?.id || '');
    }, () => {});
  }, []);
  const where = templates.find((template) => template.id === target);
  return (
    <Dialog
      name={name}
      extra={
        <>
          <label htmlFor="clone-to">{t('clone_dialog.put_the_copy_in')}</label>
          <select id="clone-to" value={target} onChange={(e) => setTarget(e.target.value)}>
            {into && !templates.some((template) => template.id === into) && <option value={into}>{t('clone_dialog.this_template')}</option>}
            {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
          </select>
        </>
      }
      note={
        where?.published !== false && !where?.draftOf
            ? t('clone_dialog.it_goes_into_that_templates_draft')
            : t('clone_dialog.you_can_edit_the_copy')
      }
      onCancel={onCancel}
      onClone={async (wanted) => {
        const made = await api.cloneMapGenTemplate(id, wanted, target);
        toastSuccess(t('clone_dialog.world_gen_preset_cloned'));
        onCancel();
        onCloned(made.modpackId, made.id);
      }}
    />
  );
}

export function CloneDialog({ id, name, onCancel, onCloned }: {
  id: string;
  name: string;
  onCancel: () => void;
  onCloned: (id: string) => void;
}) {
  return (
    <Dialog
      name={name}
      note={t('clone_dialog.copies_the_mods_and_world_gen')}
      onCancel={onCancel}
      onClone={async (wanted) => {
        const made = await api.cloneTemplate(id, wanted);
        toastSuccess(t('clone_dialog.template_cloned'));
        onCancel();
        onCloned(made.pack.id);
      }}
    />
  );
}

function Dialog({ name, note, extra, onCancel, onClone }: {
  name: string;
  note: string;
  extra?: ReactNode;
  onCancel: () => void;
  onClone: (wanted: string) => Promise<void>;
}) {
  const [wanted, setWanted] = useState(`${name} copy`);
  const busy = useRef(false);
  const clone = async () => {
    if (busy.current || !wanted.trim()) return;
    busy.current = true;
    await run(async () => {
      await onClone(wanted.trim());
    });
    busy.current = false;
  };
  return (
    <ConfirmDialog
      title={t('clone_dialog.clone_name', { name })}
      danger={false}
      confirmLabel={t('clone_dialog.clone')}
      body={
        <>
          <label htmlFor="clone-name">{t('clone_dialog.name_of_the_copy')}</label>
          <input id="clone-name" maxLength={100} value={wanted} onChange={(e) => setWanted(e.target.value)} />
          {extra}
          <div className="small muted">{note}</div>
        </>
      }
      onCancel={onCancel}
      onConfirm={() => void clone()}
    />
  );
}
