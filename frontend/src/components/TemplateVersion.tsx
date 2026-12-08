import { useState } from 'react';
import { api } from '../api';
import { useLoad } from '../useLoad';
import { t } from '../i18n';

/** A template's Factorio version: one that follows releases, or one that stays. */
export function TemplateVersion({ value, onChange }: { value: string; onChange: (tag: string) => void }) {
  const versions = useLoad(() => api.factorioVersions(), [], { onError: 'silent' }).data?.versions ?? [];
  const [custom, setCustom] = useState(false);
  const listed = value === 'stable' || value === 'latest' || versions.includes(value);
  return (
    <>
      <label htmlFor="template-version">{t('template_version.factorio_version')}</label>
      <select
        id="template-version"
        value={custom ? 'custom' : value}
        onChange={(e) => {
          setCustom(e.target.value === 'custom');
          if (e.target.value !== 'custom') onChange(e.target.value);
        }}
      >
        <option value="stable">{t('template_version.stable_updates_itself')}</option>
        <option value="latest">{t('template_version.experimental_updates_itself')}</option>
        {!listed && <option value={value}>{value}</option>}
        {versions.map((v) => (
          <option key={v} value={v}>{v}</option>
        ))}
        <option value="custom">{t('template_version.custom')}</option>
      </select>
      {custom && (
        <input aria-label={t('template_version.custom_factorio_version')} className="mono mt-8" placeholder={t('template_version.for_example_2_0_55')}
          defaultValue={value === 'stable' || value === 'latest' ? '' : value}
          onBlur={(e) => e.target.value.trim() && onChange(e.target.value.trim())} />
      )}
    </>
  );
}
