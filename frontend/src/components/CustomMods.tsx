import { useRef, useState } from 'react';
import { api } from '../api';
import { isBuiltin } from '../builtinMods';
import type { ModpackMod, PackDownloads } from '../types';
import { toastError, toastSuccess } from '../ui';
import { ModItem } from './ModItem';
import { Button } from './Button';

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
    try {
      if (done > 0) {
        await onUploaded();
        toastSuccess(`${done} mod${done === 1 ? '' : 's'} uploaded`);
      }
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mod-pane" aria-label="Custom mods">
      <div className="mod-pane-head">
        <div className="custom-head">
          <div>
            <strong>Custom mods ({own.length})</strong>
            <div className="small muted info-note">
              <div>Only for mods that aren&apos;t published. If a mod is in the mod portal, use Add Mods instead.</div>
              <div>Players need the same file to join, so give it to them with Download.</div>
              <div>Mods run code on your server. Only upload files you trust.</div>
            </div>
          </div>
          {!readOnly && (
            <div>
              <Button variant="primary" disabled={busy || !!blocked} onClick={() => add.current?.click()}>
                {busy ? 'Uploading…' : 'Upload mods'}
              </Button>
              <input ref={add} type="file" accept=".zip" multiple hidden aria-label="Mod files" onChange={(e) => void send(e.target)} />
              <input ref={swap} type="file" accept=".zip" hidden aria-label="Replacement file" onChange={(e) => void send(e.target, replacing)} />
            </div>
          )}
        </div>
        {!readOnly && blocked && <div className="small muted info-note">{blocked}</div>}
        {errors.map((e) => <div key={e} className="small mod-failed info-note" role="alert">{e}</div>)}
      </div>
      <div className="mod-pane-list">
        {own.length === 0 && <div className="small muted">No custom mods.</div>}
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
                  {state?.state === 'failed'
                    ? <span className="small mod-failed">{state.error}</span>
                    : <Button size="small" aria-label={`Download ${m.name}`} onClick={() => window.location.assign(api.uploadedModUrl(id!, m.name))}>Download</Button>}
                  {!readOnly && (
                    <Button
                      size="small"
                      aria-label={`Replace the file of ${m.name}`}
                      disabled={busy || !!blocked}
                      onClick={() => {
                        setReplacing(m.name);
                        swap.current?.click();
                      }}
                    >
                      Replace file
                    </Button>
                  )}
                </>
              }
            >
              {needs.map((n) => (
                <div key={n} className="small mod-failed">
                  Needs {n}{' '}
                  {!readOnly && <Button size="small" onClick={() => onAddMod(n)}>Add {n}</Button>}
                </div>
              ))}
            </ModItem>
          );
        })}
      </div>
    </section>
  );
}
