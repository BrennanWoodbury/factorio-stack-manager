import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Modpack } from '../types';
import { toastError } from '../ui';
import { TemplateOptions } from './TemplateOptions';

/** Which published Server Template a new server uses. Starts on the default one. */
export function TemplateSelect({ value, busy, onChange }: {
  value: string;
  busy: boolean;
  onChange: (id: string) => void;
}) {
  const [templates, setTemplates] = useState<Modpack[] | null>(null);
  const [standard, setStandard] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    Promise.all([api.listModpacks(), api.getGlobalDefaults().catch(() => null)]).then(
      ([list, defaults]) => {
        if (stopped) return;
        setTemplates(list.modpacks.filter((t) => t.published !== false));
        setStandard(defaults?.defaults.modpackId ?? null);
      },
      (err: Error) => !stopped && toastError(err.message),
    );
    return () => {
      stopped = true;
    };
  }, []);

  const chosen = templates?.find((t) => t.id === value);
  const preset = templates?.find((t) => t.id === standard);
  useEffect(() => {
    if (!value && preset) onChange(preset.id);
  }, [preset?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <label htmlFor="server-template">Server Template *</label>
      <select
        id="server-template"
        value={chosen ? value : ''}
        disabled={busy || !templates}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="" disabled>Choose a Server Template…</option>
        {templates && <TemplateOptions templates={templates} />}
      </select>
      <div className="small muted info-note">
        {busy
          ? 'Getting its mods…'
          : chosen
            ? [
                chosen.runsVersion && `Factorio ${chosen.runsVersion}`,
                `${chosen.modCount} mod${chosen.modCount === 1 ? '' : 's'}`,
                chosen.description,
              ].filter(Boolean).join(' · ')
            : 'It decides the mods, Factorio version and settings.'}
      </div>
    </>
  );
}
