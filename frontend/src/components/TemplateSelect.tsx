import { useEffect } from 'react';
import { usePublishedTemplates } from '../publishedTemplates';
import { toastError } from '../ui';
import { TemplateOptions } from './TemplateOptions';
import { t } from '../i18n';

/** Which published Server Template a new server uses. Starts on the default one. */
export function TemplateSelect({ value, busy, onChange }: {
  value: string;
  busy: boolean;
  onChange: (id: string) => void;
}) {
  const published = usePublishedTemplates((err) => toastError(err.message));
  const templates = published?.templates ?? null;
  const standard = published?.defaultId ?? null;

  const chosen = templates?.find((template) => template.id === value);
  const preset = templates?.find((template) => template.id === standard);
  useEffect(() => {
    if (!value && preset) onChange(preset.id);
  }, [preset?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <label htmlFor="server-template">{t('template_select.server_template')}</label>
      <select
        id="server-template"
        value={chosen ? value : ''}
        disabled={busy || !templates}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="" disabled>{t('template_select.choose_a_server_template')}</option>
        {templates && <TemplateOptions templates={templates} />}
      </select>
      <div className="small muted info-note">
        {busy
          ? t('template_select.getting_its_mods')
          : chosen
            ? [
                chosen.runsVersion && t('template_select.factorio_runsversion', { runsVersion: chosen.runsVersion }),
                `${chosen.modCount} mod${chosen.modCount === 1 ? '' : 's'}`,
                chosen.description,
              ].filter(Boolean).join(' · ')
            : t('template_select.it_decides_the_mods_factorio_version')}
      </div>
    </>
  );
}
