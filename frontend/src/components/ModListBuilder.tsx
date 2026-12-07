import { useState, type MutableRefObject, type ReactNode } from 'react';
import { isBuiltin } from '../builtinMods';
import ArrowBack from '@mui/icons-material/ArrowBack';
import ArrowForward from '@mui/icons-material/ArrowForward';
import type { ModpackMod, PackDownloads, PackModStatus } from '../types';
import { ModItem } from './ModItem';
import { ModProgress } from './PackDownloads';
import { useModSearch, type PickedMod } from '../useModSearch';
import { formatCount } from '../format';
import { ModDependencyDialog } from './ModDependencyDialog';
import { TabBar } from './PageHeader';
import { PanelHead } from './Panel';
import { Button } from './Button';

/** A sub-tab's text: its name, how many it holds, and how many changes are waiting, as "Mods (12, 2 updates)". */
const tabText = (name: string, count?: number, changes = 0) => {
  const parts = [...(count !== undefined ? [String(count)] : []), ...(changes > 0 ? [`${changes} update${changes === 1 ? '' : 's'}`] : [])];
  return parts.length > 0 ? `${name} (${parts.join(', ')})` : name;
};

const TITLES: Record<ModTab, string> = { pack: 'Mods', add: 'Add Mods', builtin: 'Built-in Mods', custom: 'Custom Mods' };

export type ModTab = 'pack' | 'add' | 'builtin' | 'custom';

/**
 * Edits a template's mods as one draft. Two builders, each on its own tab with its queue on the right:
 * the saved mods and what to remove, and the mod portal and what to add.
 * The parent owns the draft and saves it; nothing here changes the stored pack.
 */
export function ModListBuilder({
  mods: allMods,
  queued,
  removed,
  onToggle,
  onQueued,
  onRemoved,
  factorioTag,
  downloads,
  onDownload,
  onCancelDownload,
  actions,
  readOnly = false,
  onlyBuiltin = false,
  tab,
  onTab,
  addRef,
  changed,
  builtin,
  builtinChanged,
  builtinCount,
  custom,
  isNew = false,
}: {
  /** Buttons for the top right. */
  actions?: ReactNode;
  /** Mods already in the pack, with any unsaved enabled toggles. */
  mods: ModpackMod[];
  queued: PickedMod[];
  removed: ReadonlySet<string>;
  onToggle: (name: string, enabled: boolean) => void;
  onQueued: (queued: PickedMod[]) => void;
  onRemoved: (removed: ReadonlySet<string>) => void;
  factorioTag: string;
  downloads: PackDownloads | null;
  onDownload: (update?: boolean, mod?: string) => void;
  onCancelDownload: (mod: string) => void;
  /** The live version: look, but change it in a draft. */
  readOnly?: boolean;
  /** Which part is showing; null picks one. */
  /** Kept mods with unsaved changes. */
  changed: number;
  /** A built-in template: only its official mods, which never change. */
  onlyBuiltin?: boolean;
  /** The built-in mods tab, which shows for live templates too. */
  builtin: ReactNode;
  builtinChanged: number;
  /** There is no draft yet. */
  isNew?: boolean;
  /** The uploaded mods tab. */
  custom: ReactNode;
  tab: ModTab | null;
  onTab: (tab: ModTab) => void;
  /** How many built-in mods are on, for the Built-in Mods tab. */
  builtinCount?: number;
  /** Filled with a way to queue a mod, and what it needs, from outside. */
  addRef?: MutableRefObject<((name: string) => Promise<void>) | null>;
}) {
  const [filter, setFilter] = useState('');
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());

  const mods = allMods.filter((m) => !isBuiltin(m.name));
  const kept = mods.filter((m) => !removed.has(m.name));
  const uploaded = new Set(mods.filter((m) => m.uploaded).map((m) => m.name));
  const inPack = new Set(mods.map((m) => m.name));
  const installed = [...kept.map((m) => m.name), ...queued.map((m) => m.name)];

  const search = useModSearch(installed, (picked) => {
    const have = new Set(installed);
    // A needed mod that was queued for removal simply stays in the pack.
    const restored = picked.filter((m) => removed.has(m.name));
    if (restored.length > 0) onRemoved(without(removed, restored.map((m) => m.name)));
    onQueued([...queued, ...picked.filter((m) => !have.has(m.name) && !inPack.has(m.name))]);
  }, factorioTag);
  if (addRef) addRef.current = search.add;
  const active: ModTab = onlyBuiltin ? 'builtin' : readOnly && tab === 'add' ? 'pack' : (tab ?? (mods.length === 0 && !readOnly ? 'add' : 'pack'));
  const states = new Map(downloads?.mods.map((m) => [m.name, m]));

  const status = (name: string) =>
    removed.has(name) ? 'Queued for removal' : inPack.has(name) ? 'In template' : 'Queued';

  const needle = filter.trim().toLowerCase();
  const shown = kept.filter((m) => m.name.toLowerCase().includes(needle));
  const picked = kept.filter((m) => checked.has(m.name)).map((m) => m.name);
  const allChecked = shown.length > 0 && shown.every((m) => checked.has(m.name));

  const toggleAll = () =>
    setChecked(
      allChecked
        ? without(checked, shown.map((m) => m.name))
        : new Set([...checked, ...shown.map((m) => m.name)]),
    );

  const queueRemoval = (names: string[]) => {
    onRemoved(new Set([...removed, ...names]));
    setChecked(without(checked, names));
  };
  const leaving = mods.filter((m) => removed.has(m.name));

  const packSection = (
    <div className={readOnly ? undefined : 'mod-builder'}>
      <section className="mod-pane" aria-label="In this template">
        <div className="mod-pane-head mod-pack-tools">
          <strong>Current mods ({kept.length})</strong>
          {downloads && downloads.total > 0 && (
            <span className={`small ${downloads.ready ? 'muted' : 'mod-waiting'}`}>
              {downloads.done} of {downloads.total} downloaded
            </span>
          )}
          {downloads?.error && <span className="small mod-failed">{downloads.error}</span>}
          {downloads && (downloads.total > 0 || downloads.error) && !downloads.working && !downloads.ready && (
            <Button size="small" onClick={() => onDownload()}>
              Retry downloads
            </Button>
          )}
          <input
            aria-label="Filter mods in this template"
            placeholder="Filter…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {!readOnly && (
            <>
              <label className="mod-check">
                <input type="checkbox" checked={allChecked} disabled={shown.length === 0} onChange={toggleAll} />
                Select all
              </label>
              <Button variant="danger" disabled={picked.length === 0} onClick={() => queueRemoval(picked)}>
                Queue removal ({picked.length})
              </Button>
            </>
          )}
        </div>
        <div className="mod-pane-list">
          {kept.length === 0 && (
            <div className="small muted">
              {mods.length === 0 ? 'No mods in this template.' : 'Every mod is queued for removal.'}
            </div>
          )}
          {kept.length > 0 && shown.length === 0 && <div className="small muted">No mods match the filter.</div>}
          {shown.map((m) => {
            const state = states.get(m.name);
            return (
              <ModItem
                key={m.name}
                name={m.name}
                tag={factorioTag}
                version={state?.version ?? m.version}
                size={state?.size}
                included={state?.state === 'included' || m.uploaded}
                before={!readOnly && (
                  <input
                    type="checkbox"
                    className="mod-pick"
                    aria-label={`Select ${m.name}`}
                    checked={checked.has(m.name)}
                    onChange={() =>
                      setChecked(checked.has(m.name) ? without(checked, [m.name]) : new Set([...checked, m.name]))
                    }
                  />
                )}
                after={
                  <>
                    {m.uploaded && <span className="small muted">Custom</span>}
                    {state && inDownloads(state) && !m.uploaded ? (
                      <span className={`small mod-state mod-${state.state}`}>{STATE_TEXT[state.state]}</span>
                    ) : (
                      <ModState
                        status={state}
                        noRetry={m.uploaded}
                        onRetry={() => onDownload(false, m.name)}
                        onCancel={() => onCancelDownload(m.name)}
                      />
                    )}
                    <label className="mod-check">
                      <input
                        type="checkbox"
                        aria-label={`${m.name} enabled`}
                        checked={m.enabled}
                        disabled={readOnly}
                        onChange={(e) => onToggle(m.name, e.target.checked)}
                      />
                      Enabled
                    </label>
                    {!readOnly && (
                      <Button size="small" aria-label={`Queue removal of ${m.name}`} title="Queue removal" onClick={() => queueRemoval([m.name])} icon={<ArrowForward fontSize="inherit" />}>
                                              </Button>
                    )}
                  </>
                }
              />
            );
          })}
        </div>
      </section>

      {!readOnly && (
        <section className="mod-pane" aria-label="Queued to remove">
          <div className="mod-pane-head spread">
            <strong>Queued to remove ({leaving.length})</strong>
            <Button variant="ghost" size="small" disabled={leaving.length === 0} onClick={() => onRemoved(new Set())}>
              Clear
            </Button>
          </div>
          <div className="mod-pane-list">
            {leaving.length === 0 && <div className="small muted">Mods you take out appear here until you update the draft.</div>}
            {leaving.map((m) => (
              <ModItem
                key={m.name}
                name={m.name}
                tag={factorioTag}
                version={states.get(m.name)?.version ?? m.version}
                size={states.get(m.name)?.size}
                included={states.get(m.name)?.state === 'included' || m.uploaded}
                before={
                  <Button aria-label={`Keep ${m.name}`} title="Keep" onClick={() => onRemoved(without(removed, [m.name]))} icon={<ArrowBack fontSize="inherit" />}>
                                      </Button>
                }
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );

  const addSection = (
    <div className="mod-builder">
        <section className="mod-pane" aria-label="Search results">
          <div className="mod-pane-head">
            <strong>Find mods</strong>
            <input
              aria-label="Search the mod portal"
              placeholder="Search the mod portal, e.g. trains, bob, logistics…"
              value={search.query}
              onChange={(e) => search.setQuery(e.target.value)}
            />
          </div>
          <div className="mod-pane-list">
            {search.searching && <div className="small muted">Searching…</div>}
            {!search.searching && search.query.trim().length < 2 && (
              <div className="small muted">Type at least two letters to search.</div>
            )}
            {!search.searching && search.query.trim().length >= 2 && search.results.length === 0 && (
              <div className="small muted">No matching mods.</div>
            )}
            {search.query.trim().length >= 2 && search.match && !search.searching && (
              <div className="small muted row">
                {!search.match.checked ? (
                  <span>Can&apos;t tell which mods fit this Factorio version yet, so all are shown.</span>
                ) : search.all ? (
                  <>
                    <span>Showing all mods.</span>
                    <Button size="small" onClick={() => search.setAll(false)}>
                      Only Factorio {search.match.series}
                    </Button>
                  </>
                ) : (
                  search.match.hidden > 0 && (
                    <>
                      <span>
                        {search.match.hidden} that don&apos;t work with Factorio {search.match.series} hidden.
                      </span>
                      <Button size="small" onClick={() => search.setAll(true)}>
                        Show all
                      </Button>
                    </>
                  )
                )}
              </div>
            )}
            {search.results.map((r) => {
              const taken = inPack.has(r.name) || queued.some((m) => m.name === r.name);
              return (
                <ModItem
                  key={r.name}
                  name={r.name}
                  title={r.title}
                  tag={factorioTag}
                  after={
                    taken ? (
                      uploaded.has(r.name)
                        ? <span className="small mod-failed">You uploaded a mod with this name. Remove it to use this one.</span>
                        : <span className="small muted">{status(r.name)}</span>
                    ) : (
                      <Button
                        variant="primary"
                        aria-label={`Queue ${r.title}`}
                        disabled={search.resolving !== undefined}
                        onClick={() => void search.add(r.name)}
                      >
                        {search.resolving === r.name ? 'Checking…' : <ArrowForward fontSize="inherit" />}
                      </Button>
                    )
                  }
                >
                  <div className="small muted">
                    by {r.owner} · {formatCount(r.downloadsCount)} downloads
                    {r.latestVersion ? ` · v${r.latestVersion}` : ''}
                    {r.factorioVersion ? ` · Factorio ${r.factorioVersion}` : ''}
                  </div>
                  {r.compatible === false && (
                    <div className="small mod-failed">Not compatible with Factorio {search.match?.series}</div>
                  )}
                </ModItem>
              );
            })}
          </div>
        </section>

        <section className="mod-pane" aria-label="Queued to add">
          <div className="mod-pane-head spread">
            <strong>Queued to add ({queued.length})</strong>
            <Button variant="ghost" size="small" disabled={queued.length === 0} onClick={() => onQueued([])}>
              Clear
            </Button>
          </div>
          <div className="mod-pane-list">
            {queued.length > 0 && <div className="small mod-waiting">Not downloaded yet. {isNew ? 'Create' : 'Update'} the draft to download {queued.length === 1 ? 'it' : 'them'}.</div>}
            {queued.length === 0 && <div className="small muted">Mods you pick appear here. They download when you {isNew ? 'create' : 'update'} the draft.</div>}
            {queued.map((m) => (
              <ModItem
                key={m.name}
                name={m.name}
                title={m.title}
                tag={factorioTag}
                before={
                  <Button
                    aria-label={`Take ${m.title} out of the queue`}
                    onClick={() => onQueued(queued.filter((q) => q.name !== m.name))} icon={<ArrowBack fontSize="inherit" />}>
                                      </Button>
                }
              >
                {m.neededBy && <div className="small muted">needed by {m.neededBy}</div>}
              </ModItem>
            ))}
          </div>
        </section>
      </div>
  );

  const description = onlyBuiltin
    ? "The official mods this built-in template uses. They can't change; clone it to add or change mods."
    : 'Mods for this template. Servers that use it get these mods.';
  return (
    <div className="mod-list-builder">
      {!onlyBuiltin && (
        <TabBar
          sub
          label="Mod sections"
          tabs={[
            ['pack', tabText('Mods', kept.length, leaving.length + changed)],
            ...(!readOnly ? [['add', tabText('Add Mods', undefined, queued.length)] as const] : []),
            ['builtin', tabText('Built-in Mods', builtinCount, builtinChanged)],
            ['custom', 'Custom Mods'],
          ] as const}
          current={active}
          onChange={onTab}
        />
      )}
      <div className="panel">
        <PanelHead title={TITLES[active]} note={description} actions={actions} />
        <div hidden={active !== 'builtin'}>{builtin}</div>
        <div hidden={active !== 'custom'}>{custom}</div>
        <div hidden={active !== 'pack'}>{packSection}</div>
        {!readOnly && <div hidden={active !== 'add'}>{addSection}</div>}
      </div>

      {search.pending && (
        <ModDependencyDialog resolution={search.pending} onCancel={search.cancel} onConfirm={search.confirm} />
      )}
    </div>
  );
}

/** Shown with its progress and buttons in the Downloads section. */
export const inDownloads = (m: PackModStatus): boolean =>
  ['downloading', 'waiting', 'failed', 'canceled'].includes(m.state);

const STATE_TEXT: Record<PackModStatus['state'], string> = {
  downloaded: 'Downloaded',
  downloading: 'Downloading…',
  waiting: 'Waiting…',
  missing: 'Not downloaded',
  failed: 'Failed',
  canceled: 'Not downloaded',
  included: 'Comes with Factorio',
  disabled: 'Off',
};

export function ModState({ status, noRetry = false, onRetry, onCancel }: {
  status?: PackModStatus;
  /** Downloading can't fix it. */
  noRetry?: boolean;
  onRetry: () => void;
  onCancel: () => void;
}) {
  if (!status) return null;
  if (status.state === 'downloading' || status.state === 'waiting') return <ModProgress status={status} onCancel={onCancel} />;
  return (
    <>
      <span className={`small mod-state mod-${status.state}`}>
        {noRetry && status.state === 'downloaded' ? 'Uploaded' : STATE_TEXT[status.state]}
        {status.error ? `: ${status.error}` : ''}
      </span>
      {!noRetry && (status.state === 'failed' || status.state === 'canceled') && (
        <Button size="small" aria-label={`${status.state === 'failed' ? 'Retry' : 'Download'} ${status.name}`} onClick={onRetry}>
          {status.state === 'failed' ? 'Retry' : 'Download'}
        </Button>
      )}
    </>
  );
}

function without(set: ReadonlySet<string>, names: string[]): Set<string> {
  const next = new Set(set);
  for (const n of names) next.delete(n);
  return next;
}
