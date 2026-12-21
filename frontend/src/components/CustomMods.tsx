import { useRef, useState } from 'react';
import { api } from '../api';
import { isBuiltin } from '../builtinMods';
import type { ModpackMod, PackDownloads } from '../types';
import { toastSuccess, run } from '../ui';
import { ModItem } from './ModItem';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** Mods uploaded as files, for ones the mod portal doesn't have. */
export function CustomMods({ id, mods, downloads, tag, readOnly, blocked, hasMod, onAddMod, onUploaded }: {
  id?: string;
  mods: ModpackMod[];
  downloads: PackDownloads | null;
  tag: string;
  readOnly: boolean;
  /** Why nothing can be uploaded now. */
  blocked: string | null;
  hasMod: (name: string) => boolean;
  onAddMod: (name: string) => void;
  onUploaded: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const add = useRef<HTMLInputElement>(null);
  const swap = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState('');
  const own = mods.filter((m) => m.uploaded);
  const states = new Map(downloads?.mods.map((m) => [m.name, m]));

  const send = async (input: HTMLInputElement, replace?: string) => {
    const files = [...(input.files ?? [])];
    input.value = ''; // so the same file can be picked again
    if (!id || files.length === 0) return;
    setBusy(true);
    const failed: string[] = [];
    let done = 0;
    for (const file of files) {
      try {
        await api.uploadTemplateMod(id, file, replace);
        done++;
      } catch (err) {
        failed.push(`${file.name}: ${(err as Error).message}`);
      }
    }
    setErrors(failed);
    await run(async () => {
      if (done > 0) {
        await onUploaded();
        toastSuccess(`${done} mod${done === 1 ? '' : 's'} uploaded`);
      }
    });
    setBusy(false);
  };

  return (
    <section className="mod-pane" aria-label={t('custom_mods.custom_mods')}>
      <div className="mod-pane-head">
        <div className="custom-head">
          <div>
            <strong><Trans i18nKey="custom_mods.custom_mods_3" values={{ length: own.length }} /></strong>
            <div className="small muted info-note">
              <div>{t('custom_mods.only_for_mods_that_arent_published')}</div>
              <div>{t('custom_mods.players_need_the_same_file_to')}</div>
              <div>{t('custom_mods.mods_run_code_on_your_server')}</div>
            </div>
          </div>
          {!readOnly && (
            <div>
              <Button variant="primary" disabled={busy || !!blocked} onClick={() => add.current?.click()}>
                {busy ? t('custom_mods.uploading') : t('custom_mods.upload_mods')}
              </Button>
              <input ref={add} type="file" accept=".zip" multiple hidden aria-label={t('custom_mods.mod_files')} onChange={(e) => void send(e.target)} />
              <input ref={swap} type="file" accept=".zip" hidden aria-label={t('custom_mods.replacement_file')} onChange={(e) => void send(e.target, replacing)} />
            </div>
          )}
        </div>
        {!readOnly && blocked && <div className="small muted info-note">{blocked}</div>}
        {errors.map((e) => <div key={e} className="small mod-failed info-note" role="alert">{e}</div>)}
      </div>
      <div className="mod-pane-list">
        {own.length === 0 && <div className="small muted">{t('custom_mods.no_custom_mods')}</div>}
        {own.map((m) => {
          const state = states.get(m.name);
          const needs = (state?.needs ?? []).filter((n) => !isBuiltin(n) && !hasMod(n));
          return (
            <ModItem
              key={m.name}
              name={m.name}
              tag={tag}
              version={state?.version}
              size={state?.size}
              included
              after={
                <>
                  {state && !state.file && (
                    <span className="small mod-failed">{readOnly ? t('custom_mods.file_missing') : t('custom_mods.file_missing_replace')}</span>
                  )}
                  {state?.file && (
                    <Button size="small" variant="ghost" aria-label={t('custom_mods.download_name', { name: m.name })} onClick={() => window.location.assign(api.uploadedModUrl(id!, m.name))}>{t('custom_mods.download')}</Button>
                  )}
                  {!readOnly && (
                    <Button
                      size="small"
                      aria-label={t('custom_mods.replace_the_file_of_name', { name: m.name })}
                      disabled={busy || !!blocked}
                      onClick={() => {
                        setReplacing(m.name);
                        swap.current?.click();
                      }}
                    >
                      {t('custom_mods.replace_file')}
                    </Button>
                  )}
                </>
              }
            >
              {needs.map((n) => (
                <div key={n} className="small mod-failed">
                  {t('custom_mods.needs')} {n}{' '}
                  {!readOnly && <Button size="small" onClick={() => onAddMod(n)}><Trans i18nKey="custom_mods.add_2" values={{ n }} /></Button>}
                </div>
              ))}
            </ModItem>
          );
        })}
      </div>
    </section>
  );
}
