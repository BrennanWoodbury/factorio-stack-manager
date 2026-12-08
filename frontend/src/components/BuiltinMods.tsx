import type { BuiltinMod, Modpack, ModpackMod, PackDownloads } from '../types';
import { builtinStates, builtinTitle } from '../builtinMods';
import { ModItem, ModList } from './ModItem';
import { Loading } from './Loading';
import { Checkbox } from './Checkbox';
import { t } from '../i18n';

/** Switches for the mods that come with Factorio. */
export function BuiltinMods({ all, baseGame, mods, downloads, readOnly, onToggle }: {
  /** Null while loading. */
  all: BuiltinMod[] | null;
  /** Whether Space Age is on. */
  baseGame: Modpack['baseGame'];
  mods: ModpackMod[];
  downloads: PackDownloads | null;
  readOnly: boolean;
  onToggle: (name: string, enabled: boolean) => void;
}) {
  if (!all) return <Loading small />;
  const on = builtinStates(all, baseGame, mods);
  const enabled = new Set(mods.filter((m) => m.enabled).map((m) => m.name));
  const neededBy = (name: string) => [
    ...all.filter((m) => on.get(m.name) && m.requires.includes(name)).map((m) => builtinTitle(m.name)),
    ...(downloads?.mods ?? []).filter((m) => enabled.has(m.name) && m.needs?.includes(name)).map((m) => m.name),
  ];
  return (
    <section className="mod-pane" aria-label={t('builtin_mods.built_in_mods')}>
      <ModList>
        {all.map((m) => {
          const isOn = !!on.get(m.name);
          const needs = neededBy(m.name);
          const why = m.name === 'base' ? t('builtin_mods.always_on') : needs.length > 0 ? t(isOn ? 'builtin_mods.needed_by' : 'builtin_mods.off_but_needed_by', { names: needs.join(', ') }) : '';
          return (
            <ModItem
              key={m.name}
              name={m.name}
              title={builtinTitle(m.name)}
              tag=""
              included
              after={m.name !== 'base' && (
                <Checkbox aria-label={`${builtinTitle(m.name)} enabled`} checked={isOn} disabled={readOnly} onChange={(on) => onToggle(m.name, on)} label={t('builtin_mods.enabled')} />
              )}
            >
              {why && <div className={`small ${!isOn && needs.length > 0 ? 'mod-failed' : 'muted'}`}>{why}</div>}
            </ModItem>
          );
        })}
      </ModList>
    </section>
  );
}
