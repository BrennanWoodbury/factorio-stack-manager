import { useState } from 'react';
import { api } from '../api';
import type { Server } from '../types';
import { builtinTitle, isBuiltin } from '../builtinMods';
import { useLoad } from '../useLoad';
import { ButtonLink } from './Button';
import { ErrorLine, Loading } from './Loading';
import { ModItem, ModList } from './ModItem';
import { PanelHead } from './Panel';
import { TabBar } from './PageHeader';
import { t } from '../i18n';

type ModsTab = 'builtin' | 'mods';

/**
 * A server's mods, read only: they come from its Server Template. Built-in are the official
 * mods that ship with Factorio; Mods are the ones from the mod portal or uploaded. A server
 * still on its own copy from an earlier version, or with no template, is pointed at General
 * to follow one.
 */
export function ModsPanel({ server }: { server: Server; onChanged?: () => void }) {
  const [tab, setTab] = useState<ModsTab>('mods');
  const mods = useLoad(() => api.getMods(server.id), [server.id, server.updatedAt]);
  const problems = useLoad(() => api.getModProblems(server.id), [server.id, server.updatedAt], { onError: 'silent' }).data?.problems ?? [];
  const list = mods.data?.mods ?? null;
  const builtin = list?.filter((m) => isBuiltin(m.name)) ?? [];
  const portal = list?.filter((m) => !isBuiltin(m.name)) ?? [];
  const template = server.appliedModpackId && server.templateName ? { id: server.appliedModpackId, name: server.templateName } : null;
  const tag = server.factorioTag || 'stable';

  return (
    <>
    <TabBar sub label={t('mods_panel.mod_sections')} current={tab} onChange={setTab} tabs={[
      ['mods', t('mods.tab_count', { count: portal.length })],
      ['builtin', t('mods.builtin_tab_count', { count: builtin.filter((m) => m.enabled).length })],
    ]} />
    <div className="panel">
      <PanelHead
        title={tab === 'builtin' ? t('mods_panel.built_in_mods') : t('mods_panel.mods')}
        note={<>
          {tab === 'builtin'
            ? t('mods_panel.the_official_mods_that_ship_with')
            : t('mods_panel.mods_from_the_factorio_mod_portal')}{' '}
          {server.modpackMounted && template
            ? <>{t('mods_panel.set_by')} <strong>{template.name}</strong>{t('mods_panel.change_them_in_the_template_and')}</>
            : template
              ? <>{t('mods_panel.this_server_has_its_own_copy')} <strong>{template.name}</strong>{t('mods_panel.use')} <strong>{t('mods_panel.follow_this_template_again')}</strong> {t('mods_panel.on_general_to_use_the_templates')}</>
              : <>{t('mods_panel.this_server_has_no_server_template')}</>}
        </>}
        actions={template && <ButtonLink variant="primary" href={`/modpacks/${template.id}`}>{t('mods_panel.open_template')}</ButtonLink>}
      />
      {problems.length > 0 && (
        <div className="small mod-failed mb-12" role="alert">
          <strong>{t('mods_panel.this_mod_set_wont_load_so')}</strong>
          <ul className="m-0">
            {problems.map((p, i) => <li key={`${p.mod}-${i}`}><span className="mono">{p.mod}</span>: {p.detail}</li>)}
          </ul>
        </div>
      )}
      {mods.error ? <ErrorLine message={mods.error} /> : !list ? <Loading /> : tab === 'builtin' ? (
        <ModList label={t('mods_panel.built_in_mods_2')} empty={t('mods_panel.only_the_base_game')}>
          {builtin.map((m) => (
            <ModItem key={m.name} name={m.name} title={builtinTitle(m.name)} tag={tag} version={m.version ?? null} included
              after={<span className="small muted">{m.enabled ? t('mods_panel.on') : t('mods_panel.off')}</span>} />
          ))}
        </ModList>
      ) : (
        <ModList label={t('mods_panel.mods')} empty={t('mods_panel.no_mods_from_the_mod_portal')}>
          {portal.map((m) => (
            <ModItem key={m.name} name={m.name} tag={tag} version={m.version ?? null}
              after={<span className="small muted">{m.enabled ? t('mods_panel.on') : t('mods_panel.off')}</span>} />
          ))}
        </ModList>
      )}
    </div>
    </>
  );
}
