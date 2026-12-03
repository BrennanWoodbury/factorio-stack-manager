import type { BuiltinMod, Modpack, ModpackMod, PackDownloads } from '../types';
import { builtinStates, builtinTitle } from '../builtinMods';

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
  if (!all) return <div className="small muted">Loading…</div>;
  const on = builtinStates(all, baseGame, mods);
  const enabled = new Set(mods.filter((m) => m.enabled).map((m) => m.name));
  const neededBy = (name: string) => [
    ...all.filter((m) => on.get(m.name) && m.requires.includes(name)).map((m) => builtinTitle(m.name)),
    ...(downloads?.mods ?? []).filter((m) => enabled.has(m.name) && m.needs?.includes(name)).map((m) => m.name),
  ];
  return (
    <section className="mod-pane" aria-label="Built-in mods">
      <div className="mod-pane-list">
        {all.map((m) => {
          const isOn = !!on.get(m.name);
          const needs = neededBy(m.name);
          const why = m.name === 'base' ? 'Always on' : needs.length > 0 ? `${isOn ? 'Needed by' : 'Off, but needed by'} ${needs.join(', ')}` : '';
          return (
            <div key={m.name} className="mod-item">
              <div className="mod-row">
                <div>
                  <strong>{builtinTitle(m.name)}</strong>
                  {why && <div className={`small ${!isOn && needs.length > 0 ? 'mod-failed' : 'muted'}`}>{why}</div>}
                </div>
                {m.name !== 'base' && <label className="mod-check">
                  <input
                    type="checkbox"
                    aria-label={`${builtinTitle(m.name)} enabled`}
                    checked={isOn}
                    disabled={readOnly}
                    onChange={(e) => onToggle(m.name, e.target.checked)}
                  />
                  Enabled
                </label>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
