import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Modpack } from '../types';
import { api } from '../api';
import { toastError, toastSuccess } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';

export function ClonePresetDialog({ id, name, from, onCancel, onCloned }: {
  id: string;
  name: string;
  /** Where the preset is: a template, or null for the global list. */
  from: string | null;
  onCancel: () => void;
  onCloned: (packId: string | null, id: string) => void;
}) {
  const [templates, setTemplates] = useState<Modpack[]>([]);
  const [target, setTarget] = useState(from ?? '');
  useEffect(() => {
    void api.listModpacks().then((r) => setTemplates(r.modpacks), () => {});
  }, []);
  const where = templates.find((t) => t.id === target);
  return (
    <Dialog
      name={name}
      extra={
        <>
          <label htmlFor="clone-to">Put the copy in</label>
          <select id="clone-to" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Custom World Gen Presets (every template)</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </>
      }
      note={
        !target
          ? 'Every template can use it. Settings only its mods have are left at their defaults elsewhere.'
          : where?.published !== false && !where?.draftOf
            ? "It goes into that template's draft, where you can edit it."
            : 'You can edit the copy.'
      }
      onCancel={onCancel}
      onClone={async (wanted) => {
        const made = await api.cloneMapGenTemplate(id, wanted, target || null);
        toastSuccess('World Gen Preset cloned');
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
      note="Copies the mods and World Gen Presets. No server uses the copy until you publish it."
      onCancel={onCancel}
      onClone={async (wanted) => {
        const made = await api.cloneTemplate(id, wanted);
        toastSuccess('Template cloned');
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
    try {
      await onClone(wanted.trim());
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      busy.current = false;
    }
  };
  return (
    <ConfirmDialog
      title={`Clone "${name}"`}
      danger={false}
      confirmLabel="Clone"
      body={
        <>
          <label htmlFor="clone-name">Name of the copy</label>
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
