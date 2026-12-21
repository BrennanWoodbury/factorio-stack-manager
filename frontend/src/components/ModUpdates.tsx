import { useState, type ReactNode } from 'react';
import UpdateIcon from '@mui/icons-material/Update';
import { api } from '../api';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './Button';
import { OkMark } from './OkMark';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

type Update = { name: string; from: string; to: string };

/** Newer mod releases, to pick from. Picked ones become unsaved changes. */
export function ModUpdates({ id, mods, disabled, prompt, onPick, before, children }: {
  id: string;
  /** The template's mods now. A check's results only show for these, so a mod removed since doesn't linger. */
  mods: readonly string[];
  disabled: boolean;
  /** A live template: ask to put what is found in a new draft, or in the open one. */
  prompt?: 'create' | 'resume';
  onPick: (updates: Update[]) => void;
  /** In the same row, left of the button, so it doesn't move the others as it comes and goes. */
  before?: ReactNode;
  /** In the same row, after the button. */
  children?: ReactNode;
}) {
  const [checked, setChecked] = useState<{ updates: Update[]; unchecked: string[]; notDownloaded: string[] } | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const inPack = (name: string) => mods.includes(name);
  const found = checked && {
    updates: checked.updates.filter((u) => inPack(u.name)),
    unchecked: checked.unchecked.filter(inPack),
    notDownloaded: checked.notDownloaded.filter(inPack),
  };
  const chosen = found?.updates.filter((u) => picked.has(u.name)) ?? [];

  const check = async () => {
    setBusy(true);
    await run(async () => {
      const r = await api.modUpdates(id);
      setChecked(r);
      setPicked(new Set(r.updates.map((u) => u.name)));
    });
    setBusy(false);
  };
  const toggle = (name: string) => {
    const next = new Set(picked);
    if (!next.delete(name)) next.add(name);
    setPicked(next);
  };

  const pick = () => {
    onPick(chosen);
    setChecked(null);
  };
  const list = found?.updates.map((u) => (
    <label key={u.name} className="mod-check" style={{ margin: '6px 0' }}>
      <input type="checkbox" checked={picked.has(u.name)} onChange={() => toggle(u.name)} />
      <span className="mono">{u.name}</span> <span className="small muted">{u.from} → {u.to}</span>
    </label>
  ));

  // Nothing to update and everything checked: a tick in the button says so, with nothing added below it.
  const upToDate = !busy && found?.updates.length === 0 && found.unchecked.length === 0 && found.notDownloaded.length === 0;

  return (
    <>
      <div className="mod-header-buttons">
        {before}
        <Button
          className="mod-update-check"
          disabled={busy || disabled}
          onClick={() => void check()}
          icon={upToDate ? <OkMark ok /> : <UpdateIcon fontSize="inherit" />}
          title={upToDate ? t('mod_updates.all_mods_are_up_to_date') : undefined}
        >
          {busy ? t('mod_updates.checking') : t('mod_updates.check_for_mod_updates')}
        </Button>
        {children}
      </div>
      {disabled && <div className="small muted mod-update-note">{t('mod_updates.save_the_draft_first')}</div>}
      {found?.updates.length === 0 && !upToDate && <div className="small muted mod-update-note">{
        found.unchecked.length > 0 ? t('mod_updates.no_updates_found_but_some_mods') : t('mod_updates.no_updates_found')
      }</div>}
      {found && found.unchecked.length > 0 && <div className="small mod-failed mod-update-note"><Trans i18nKey="mod_updates.couldnt_check_2" values={{ value: found.unchecked.join(', ') }} /></div>}
      {found && found.notDownloaded.length > 0 && (
        <div className="small muted mod-update-note"><Trans i18nKey="mod_updates.not_downloaded_yet_so_not_checked_2" values={{ value: found.notDownloaded.join(', ') }} /></div>
      )}
      {prompt && found && found.updates.length > 0 && (
        <ConfirmDialog
          title={`${found.updates.length} mod update${found.updates.length === 1 ? '' : 's'} found`}
          danger={false}
          confirmLabel={prompt === 'resume' ? t('mod_updates.add_to_the_draft') : t('mod_updates.create_draft')}
          cancelLabel={t('mod_updates.not_now')}
          body={
            <>
              {list}
              <div>
                {prompt === 'resume'
                  ? t('mod_updates.the_picked_updates_go_into_this')
                  : t('mod_updates.a_draft_is_made_with_the')}
              </div>
            </>
          }
          onCancel={() => setChecked(null)}
          onConfirm={() => chosen.length > 0 && pick()}
        />
      )}
      {!prompt && found && found.updates.length > 0 && (
        <div className="mod-update-list">
          {list}
          <Button
            variant="primary"
            disabled={chosen.length === 0}
            onClick={pick}
          ><Trans i18nKey="mod_updates.update_mod" values={{ size: chosen.length, value: chosen.length === 1 ? '' : 's' }} /></Button>
        </div>
      )}
    </>
  );
}
