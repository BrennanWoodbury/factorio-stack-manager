import { useId, useRef } from 'react';
import { api } from '../api';
import { useLoad } from '../useLoad';
import { PanelSection } from './Panel';
import { SuggestField } from './SuggestField';
import { Switch } from './Switch';
import { t } from '../i18n';

const CHANNELS = [
  { tag: 'stable', get label() { return t('template_version.stable'); }, get about() { return t('template_version.stable_about'); } },
  { tag: 'latest', get label() { return t('template_version.experimental'); }, get about() { return t('template_version.experimental_about'); } },
];
const channel = (tag: string) => CHANNELS.find((c) => c.tag === tag);

/** A version in words, saying whether it updates. */
export const versionText = (tag: string): string => {
  const follows = channel(tag);
  return follows ? t('template_version.with_automatic_updates', { name: follows.label }) : t('template_version.static', { version: tag });
};

/**
 * A template's Factorio version: one that follows Stable or Experimental, or one that stays.
 * Turning automatic updates off starts from `current`, the version it runs now.
 */
export function TemplateVersion({ value, current, onChange }: { value: string; current?: string | null; onChange: (tag: string) => void }) {
  const versions = useLoad(() => api.factorioVersions(), [], { onError: 'silent' }).data?.versions ?? [];
  const id = useId();
  const follows = !!channel(value);
  // Turning it off and on keeps what was picked on each side.
  const last = useRef<{ channel: string; version?: string }>({ channel: 'stable' });
  if (follows) last.current.channel = value;
  else last.current.version = value;
  const start = last.current.version ?? current ?? versions[0];

  return (
    <PanelSection className="mt-16" title={t('template_version.factorio_version')}>
      <div className="mt-8">
        <Switch
          label={t('template_version.automatic_updates')}
          checked={follows}
          disabled={follows && !start}
          title={start ? undefined : t('template_version.cant_look_up_versions')}
          onChange={(on) => onChange(on ? last.current.channel : start)}
        />
      </div>
      {follows ? (
        <div className="mt-12" role="radiogroup" aria-label={t('template_version.releases_to_follow')}>
          {CHANNELS.map((c) => (
            <label key={c.tag} className="checkbox mt-8">
              <input type="radio" name={`${id}-channel`} checked={value === c.tag} onChange={() => onChange(c.tag)} />
              <span>{c.label} <span className="small muted">{c.about}</span></span>
            </label>
          ))}
        </div>
      ) : (
        <>
          <label htmlFor={`${id}-version`}>{t('template_version.version')}</label>
          <SuggestField id={`${id}-version`} value={value} options={versions} placeholder={t('template_version.for_example')} onPick={onChange} />
          <div className="small muted mt-4">
            {versions.length > 0 && !versions.includes(value) ? t('template_version.not_listed') : t('template_version.static_about')}
          </div>
        </>
      )}
    </PanelSection>
  );
}
