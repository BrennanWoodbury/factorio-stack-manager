import { useRef, useState } from 'react';
import UploadFile from '@mui/icons-material/UploadFile';
import { api } from '../api';
import { builtinTitle } from '../builtinMods';
import type { SaveMods } from '../types';
import { run } from '../ui';
import type { PickedMod } from '../useModSearch';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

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
    await run(async () => {
      setFound(await api.modsFromSave(file, tag));
    });
    setBusy(false);
  };

  const fresh = found?.found.filter((m) => !hasMod(m.name)) ?? [];
  const absent = (names: string[]) => names.filter((n) => !hasMod(n));
  const line = (label: string, names: string[], bad = true) =>
    names.length > 0 && <div className={bad ? 'mod-failed' : 'muted'} style={{ marginTop: 8 }}>{label}: {names.join(', ')}</div>;
  const all = found ? [...found.found.map((m) => m.name), ...found.missing, ...found.incompatible, ...found.unchecked] : [];

  return (
    <>
      <Button disabled={busy} onClick={() => input.current?.click()} icon={<UploadFile fontSize="inherit" />}>
        {busy ? t('save_mods_button.reading_save') : t('save_mods_button.add_mods_from_save_file')}
      </Button>
      <input ref={input} type="file" accept=".zip" hidden aria-label={t('save_mods_button.save_file')} onChange={(e) => void read(e.target)} />
      {found && (
        <ConfirmDialog
          title={t('save_mods_button.mods_in_this_save')}
          danger={false}
          body={
            <div className="small">
              <div>
                {fresh.length > 0
                  ? t('save_mods_button.length_to_add_value2', { length: fresh.length, value2: fresh.map((m) => m.title).join(', ') })
                  : all.length === 0 ? t('save_mods_button.this_save_uses_no_mods') : t('save_mods_button.there_is_nothing_to_add')}
              </div>
              {line(t('save_mods_button.not_on_portal'), absent(found.missing))}
              {line(t('save_mods_button.no_version', { version: found.series ?? tag }), absent(found.incompatible))}
              {line(t('save_mods_button.unchecked'), absent(found.unchecked))}
              {line(t('save_mods_button.turn_on_builtin'), found.builtin.filter((n) => !builtinOn(n)).map(builtinTitle))}
              {line(t('save_mods_button.already_in'), all.filter(hasMod), false)}
              <div className="muted mt-8"><Trans i18nKey="save_mods_button.the_save_is_from_factorio_the" values={{ gameVersion: found.gameVersion }} /></div>
            </div>
          }
          confirmLabel={fresh.length > 0 ? t('save_mods_button.add_mods', { count: fresh.length }) : t('common.ok')}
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
