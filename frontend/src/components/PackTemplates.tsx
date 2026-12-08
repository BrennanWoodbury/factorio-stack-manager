import { useRef, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import { api } from '../api';
import type { MapGenTemplate } from '../types';
import { run, toastError } from '../ui';
import { ClonePresetDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { TabBar } from './PageHeader';
import { PanelHead } from './Panel';
import { Button, ButtonLink } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/**
 * A Server Template's World Gen Presets: its own, which are made with its mods' settings,
 * and the built-in ones to start from. One of them is the default for its new servers.
 */
export function PackTemplates({
  packId,
  templates,
  readOnly = false,
  defaultPresetId = null,
  onDefault,
  onOpen,
  onOpenPreset,
  onChanged,
}: {
  packId: string;
  readOnly?: boolean;
  /** Its own presets and the built-in ones. */
  templates: MapGenTemplate[];
  /** The preset its new servers start with; null for the built-in Default. */
  defaultPresetId?: string | null;
  onDefault?: (presetId: string | null) => void;
  onOpen: (templateId: string) => void;
  /** Open a preset that may be elsewhere, such as a built-in one or this template's draft. */
  onOpenPreset: (packId: string | null, presetId: string) => void;
  onChanged: () => void;
}) {
  const own = templates.filter((preset) => preset.modpackId === packId);
  const builtin = templates.filter((preset) => preset.builtin);
  const isDefault = (preset: MapGenTemplate) => (defaultPresetId ? preset.id === defaultPresetId : preset.builtin && preset.name === 'Default');
  // Its own first, once there are any, like Server Templates.
  const [picked, setPicked] = useState<'builtin' | 'custom' | null>(null);
  const tab = picked ?? (own.length > 0 ? 'custom' : 'builtin');
  const [cloning, setCloning] = useState<MapGenTemplate | null>(null);
  const [removing, setRemoving] = useState<MapGenTemplate | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const importFile = async (file: File) => {
    try {
      const manifest = JSON.parse(await file.text());
      if (await run(() => api.importMapGenTemplate(manifest, packId), t('pack_templates.world_gen_preset_imported'))) {
        setPicked('custom');
        onChanged();
      }
    } catch {
      toastError(t('pack_templates.that_file_isnt_a_world_gen'));
    }
  };

  const rows = (shown: MapGenTemplate[], empty: string) => (
    <>
      {shown.length === 0 && <div className="small muted">{empty}</div>}
      {shown.map((preset) => (
        <div key={preset.id} className="spread" style={{ padding: '8px 0', borderTop: '1px solid var(--border)' }}>
          <div>
            <strong>{preset.name}</strong>
            {isDefault(preset) && <span className="small preset-default"> {t('pack_templates.default_for_new_servers')}</span>}
            {preset.seedLocked && <span className="small muted"><Trans i18nKey="pack_templates.seed_2" values={{ value: String(preset.settings.seed) }} /></span>}
            {preset.seedChanges && preset.seedChanges.length > 0 && (
              <div className="small mod-waiting">{t('pack_templates.its_world_may_be_different_now')}</div>
            )}
            {preset.description && <div className="small muted">{preset.description}</div>}
          </div>
          <div className="row">
            {!readOnly && onDefault && !isDefault(preset) && (
              <Button variant="ghost" size="small" onClick={() => onDefault(preset.builtin && preset.name === 'Default' ? null : preset.id)}>
                {t('pack_templates.make_default')}
              </Button>
            )}
            <Button size="small" onClick={() => (preset.builtin ? onOpenPreset(null, preset.id) : onOpen(preset.id))}>
              {readOnly || preset.builtin ? t('pack_templates.view') : t('pack_templates.edit')}
            </Button>
            <Button variant="ghost" size="small" onClick={() => setCloning(preset)}>
              {t('pack_templates.clone')}
            </Button>
            <ButtonLink variant="ghost" size="small" href={api.exportMapGenTemplateUrl(preset.id)}>{t('pack_templates.export')}</ButtonLink>
            {!readOnly && !preset.builtin && <Button variant="danger-ghost" size="small" onClick={() => setRemoving(preset)}>
              {t('pack_templates.delete')}
            </Button>}
          </div>
        </div>
      ))}
    </>
  );

  return (
    <>
      <TabBar
        sub
        label={t('pack_templates.world_gen_preset_sections')}
        tabs={[['builtin', t('lists.builtin_count', { count: builtin.length })], ['custom', t('lists.custom_count', { count: own.length })]] as const}
        current={tab}
        onChange={setPicked}
      />
      <section className="panel" aria-label={tab === 'custom' ? t('pack_templates.this_templates_world_gen_presets') : t('pack_templates.built_in_world_gen_presets')}>
      <PanelHead
        title={tab === 'custom' ? t('pack_templates.world_gen_presets') : t('pack_templates.built_in_world_gen_presets')}
        note={tab === 'custom'
          ? "This template's own world settings, made with its mods' planets and settings. A new server starts with the default; you can pick another while making it."
          : t('pack_templates.factorios_own_presets_clone_one_into')}
        actions={!readOnly && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importFile(f);
                e.target.value = '';
              }}
            />
            <Button variant="ghost" onClick={() => fileRef.current?.click()}>
              {t('pack_templates.import')}
            </Button>
            <Button variant="primary" onClick={() => onOpen('new')} icon={<AddIcon fontSize="inherit" />}>
              {t('pack_templates.new_world_gen_preset')}
            </Button>
          </>
        )}
      />
        {tab === 'custom'
          ? rows(own, t('pack_templates.none_own'))
          : rows(builtin, t('pack_templates.none_builtin'))}
      </section>

      {cloning && (
        <ClonePresetDialog
          id={cloning.id}
          name={cloning.name}
          into={packId}
          onCancel={() => setCloning(null)}
          onCloned={(pack, preset) => {
            onChanged();
            onOpenPreset(pack, preset);
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={t('pack_templates.delete_name', { name: removing.name })}
          body={t(isDefault(removing) ? 'pack_templates.delete_body_default' : 'pack_templates.delete_body')}
          confirmLabel={t('pack_templates.delete_world_gen_preset')}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const { id } = removing;
            setRemoving(null);
            void run(() => api.deleteMapGenTemplate(id), t('pack_templates.world_gen_preset_deleted')).then(onChanged);
          }}
        />
      )}
    </>
  );
}
