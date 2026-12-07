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
    <TabBar sub label="Mod sections" current={tab} onChange={setTab} tabs={[
      ['mods', `Mods (${portal.length})`],
      ['builtin', `Built-in Mods (${builtin.filter((m) => m.enabled).length})`],
    ]} />
    <div className="panel">
      <PanelHead
        title={tab === 'builtin' ? 'Built-in Mods' : 'Mods'}
        note={<>
          {tab === 'builtin'
            ? 'The official mods that ship with Factorio, such as Space Age and Quality, on or off for this server. They are never downloaded.'
            : 'Mods from the Factorio mod portal, or uploaded to the template, with the version this server loads.'}{' '}
          {server.modpackMounted && template
            ? <>Set by <strong>{template.name}</strong>: change them in the template, and they load at this server&apos;s next start.</>
            : template
              ? <>This server has its own copy from an earlier version of <strong>{template.name}</strong>. Use <strong>Follow this template again</strong> on General to use the template&apos;s.</>
              : <>This server has no Server Template. Choose one on General to set its mods.</>}
        </>}
        actions={template && <ButtonLink variant="primary" href={`/modpacks/${template.id}`}>Open template</ButtonLink>}
      />
      {problems.length > 0 && (
        <div className="small mod-failed mb-12" role="alert">
          <strong>This mod set won&apos;t load, so the server will refuse to start:</strong>
          <ul className="m-0">
            {problems.map((p, i) => <li key={`${p.mod}-${i}`}><span className="mono">{p.mod}</span>: {p.detail}</li>)}
          </ul>
        </div>
      )}
      {mods.error ? <ErrorLine message={mods.error} /> : !list ? <Loading /> : tab === 'builtin' ? (
        <ModList label="Built-in mods" empty="Only the base game.">
          {builtin.map((m) => (
            <ModItem key={m.name} name={m.name} title={builtinTitle(m.name)} tag={tag} version={m.version ?? null} included
              after={<span className="small muted">{m.enabled ? 'On' : 'Off'}</span>} />
          ))}
        </ModList>
      ) : (
        <ModList label="Mods" empty="No mods from the mod portal.">
          {portal.map((m) => (
            <ModItem key={m.name} name={m.name} tag={tag} version={m.version ?? null}
              after={<span className="small muted">{m.enabled ? 'On' : 'Off'}</span>} />
          ))}
        </ModList>
      )}
    </div>
    </>
  );
}
