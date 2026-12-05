import { useRef, useState } from 'react';
import UploadFile from '@mui/icons-material/UploadFile';
import { api } from '../api';
import { builtinTitle } from '../builtinMods';
import type { SaveMods } from '../types';
import { toastError } from '../ui';
import type { PickedMod } from '../useModSearch';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './Button';

/** Reads a save's mod list and queues what the mod portal has. */
export function SaveModsButton({ tag, hasMod, builtinOn, onAdd }: {
  tag: string;
  hasMod: (name: string) => boolean;
  builtinOn: (name: string) => boolean;
  onAdd: (mods: PickedMod[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<SaveMods | null>(null);

  const read = async (el: HTMLInputElement) => {
    const file = el.files?.[0];
    el.value = '';
    if (!file) return;
    setBusy(true);
    try {
      setFound(await api.modsFromSave(file, tag));
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const fresh = found?.found.filter((m) => !hasMod(m.name)) ?? [];
  const absent = (names: string[]) => names.filter((n) => !hasMod(n));
  const line = (label: string, names: string[], bad = true) =>
    names.length > 0 && <div className={bad ? 'mod-failed' : 'muted'} style={{ marginTop: 8 }}>{label}: {names.join(', ')}</div>;
  const all = found ? [...found.found.map((m) => m.name), ...found.missing, ...found.incompatible, ...found.unchecked] : [];

  return (
    <>
      <Button disabled={busy} onClick={() => input.current?.click()} icon={<UploadFile fontSize="inherit" />}>
        {busy ? 'Reading save…' : 'Add mods from save file'}
      </Button>
      <input ref={input} type="file" accept=".zip" hidden aria-label="Save file" onChange={(e) => void read(e.target)} />
      {found && (
        <ConfirmDialog
          title="Mods in this save"
          danger={false}
          body={
            <div className="small">
              <div>
                {fresh.length > 0
                  ? `${fresh.length} to add: ${fresh.map((m) => m.title).join(', ')}`
                  : all.length === 0 ? 'This save uses no mods.' : 'There is nothing to add.'}
              </div>
              {line('Not in the mod portal, so not added', absent(found.missing))}
              {line(`No version for Factorio ${found.series ?? tag}, so not added`, absent(found.incompatible))}
              {line("Couldn't check, so not added", absent(found.unchecked))}
              {line('Turn these on in Built-in Mods', found.builtin.filter((n) => !builtinOn(n)).map(builtinTitle))}
              {line('Already in this template', all.filter(hasMod), false)}
              <div className="muted mt-8">
                The save is from Factorio {found.gameVersion}. The newest mod versions that fit this template are used.
              </div>
            </div>
          }
          confirmLabel={fresh.length > 0 ? `Add ${fresh.length} mod${fresh.length === 1 ? '' : 's'}` : 'OK'}
          onCancel={() => setFound(null)}
          onConfirm={() => {
            if (fresh.length > 0) onAdd(fresh);
            setFound(null);
          }}
        />
      )}
    </>
  );
}
