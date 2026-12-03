import { useRef, useState } from 'react';
import { api } from '../api';
import { toastError, toastSuccess } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';

export function ClonePresetDialog({ id, name, live, onCancel, onCloned }: {
  id: string;
  name: string;
  /** The preset is in a live template, so the copy goes into the draft. */
  live: boolean;
  onCancel: () => void;
  onCloned: (packId: string, id: string) => void;
}) {
  return (
    <Dialog
      name={name}
      note={live ? "The copy goes into this template's draft, where you can edit it." : 'You can edit the copy.'}
      onCancel={onCancel}
      onClone={async (wanted) => {
        const made = await api.cloneMapGenTemplate(id, wanted);
        toastSuccess('Preset cloned');
        onCancel();
        if (made.modpackId) onCloned(made.modpackId, made.id);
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
      note="Copies the mods and presets. No server uses the copy until you publish it."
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

function Dialog({ name, note, onCancel, onClone }: {
  name: string;
  note: string;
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
          <div className="small muted">{note}</div>
        </>
      }
      onCancel={onCancel}
      onConfirm={() => void clone()}
    />
  );
}
