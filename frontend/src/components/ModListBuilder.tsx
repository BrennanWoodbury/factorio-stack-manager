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
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** A sub-tab's text: its name, how many it holds, and how many unsaved changes it has, as "Mods (12, 2 unsaved)". */
const tabText = (name: string, count?: number, changes = 0) => {
  const parts = [...(count !== undefined ? [String(count)] : []), ...(changes > 0 ? [t('mod_list_builder.unsaved', { count: changes })] : [])];
  return parts.length > 0 ? `${name} (${parts.join(', ')})` : name;
};

const TITLES: Record<ModTab, string> = { get pack() { return t('mod_list_builder.mods'); }, get add() { return t('mod_list_builder.add_mods'); }, get builtin() { return t('mod_list_builder.built_in_mods'); }, get custom() { return t('mod_list_builder.custom_mods'); } };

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
    removed.has(name) ? t('mod_list_builder.queued_for_removal') : inPack.has(name) ? t('mod_list_builder.in_template') : t('mod_list_builder.queued');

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
      <section className="mod-pane" aria-label={t('mod_list_builder.in_this_template')}>
        <div className="mod-pane-head mod-pack-tools">
          <strong><Trans i18nKey="mod_list_builder.current_mods_2" values={{ length: kept.length }} /></strong>
          {downloads && downloads.total > 0 && (
            <span className={`small ${downloads.ready ? 'muted' : 'mod-waiting'}`}><Trans i18nKey="mod_list_builder.of_downloaded" values={{ done: downloads.done, total: downloads.total }} /></span>
          )}
          {downloads?.error && <span className="small mod-failed">{downloads.error}</span>}
          {downloads && (downloads.total > 0 || downloads.error) && !downloads.working && !downloads.ready && (
            <Button size="small" onClick={() => onDownload()}>
              {t('mod_list_builder.retry_downloads')}
            </Button>
          )}
          <input
            aria-label={t('mod_list_builder.filter_mods_in_this_template')}
            placeholder={t('mod_list_builder.filter')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {!readOnly && (
            <>
              <label className="mod-check">
                <input type="checkbox" checked={allChecked} disabled={shown.length === 0} onChange={toggleAll} />
                {t('mod_list_builder.select_all')}
              </label>
              <Button variant="danger" disabled={picked.length === 0} onClick={() => queueRemoval(picked)}><Trans i18nKey="mod_list_builder.queue_removal_3" values={{ length: picked.length }} /></Button>
            </>
          )}
        </div>
        <div className="mod-pane-list">
          {kept.length === 0 && (
            <div className="small muted">
              {mods.length === 0 ? t('mod_list_builder.no_mods_in_this_template') : t('mod_list_builder.every_mod_is_queued_for_removal')}
            </div>
          )}
          {kept.length > 0 && shown.length === 0 && <div className="small muted">{t('mod_list_builder.no_mods_match_the_filter')}</div>}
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
                    aria-label={t('mod_list_builder.select_name', { name: m.name })}
                    checked={checked.has(m.name)}
                    onChange={() =>
                      setChecked(checked.has(m.name) ? without(checked, [m.name]) : new Set([...checked, m.name]))
                    }
                  />
                )}
                after={
                  <>
                    {m.uploaded && <span className="small muted">{t('mod_list_builder.custom')}</span>}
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
                      {t('mod_list_builder.enabled')}
                    </label>
                    {!readOnly && (
                      <Button size="small" aria-label={t('mod_list_builder.queue_removal_of_name', { name: m.name })} title={t('mod_list_builder.queue_removal_2')} onClick={() => queueRemoval([m.name])} icon={<ArrowForward fontSize="inherit" />}>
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
        <section className="mod-pane" aria-label={t('mod_list_builder.queued_to_remove')}>
          <div className="mod-pane-head spread">
            <strong><Trans i18nKey="mod_list_builder.queued_to_remove_3" values={{ length: leaving.length }} /></strong>
            <Button variant="ghost" size="small" disabled={leaving.length === 0} onClick={() => onRemoved(new Set())}>
              {t('mod_list_builder.clear')}
            </Button>
          </div>
          <div className="mod-pane-list">
            {leaving.length === 0 && <div className="small muted">{t('mod_list_builder.mods_you_take_out_appear_here')}</div>}
            {leaving.map((m) => (
              <ModItem
                key={m.name}
                name={m.name}
                tag={factorioTag}
                version={states.get(m.name)?.version ?? m.version}
                size={states.get(m.name)?.size}
                included={states.get(m.name)?.state === 'included' || m.uploaded}
                before={
                  <Button aria-label={t('mod_list_builder.keep_name', { name: m.name })} title={t('mod_list_builder.keep')} onClick={() => onRemoved(without(removed, [m.name]))} icon={<ArrowBack fontSize="inherit" />}>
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
        <section className="mod-pane" aria-label={t('mod_list_builder.search_results')}>
          <div className="mod-pane-head">
            <strong>{t('mod_list_builder.find_mods')}</strong>
            <input
              aria-label={t('mod_list_builder.search_the_mod_portal')}
              placeholder={t('mod_list_builder.search_the_mod_portal_e_g')}
              value={search.query}
              onChange={(e) => search.setQuery(e.target.value)}
            />
          </div>
          <div className="mod-pane-list">
            {search.searching && <div className="small muted">{t('mod_list_builder.searching')}</div>}
            {!search.searching && search.query.trim().length < 2 && (
              <div className="small muted">{t('mod_list_builder.type_at_least_two_letters_to')}</div>
            )}
            {!search.searching && search.query.trim().length >= 2 && search.results.length === 0 && (
              <div className="small muted">{t('mod_list_builder.no_matching_mods')}</div>
            )}
            {search.query.trim().length >= 2 && search.match && !search.searching && (
              <div className="small muted row">
                {!search.match.checked ? (
                  <span>{t('mod_list_builder.cant_tell_which_mods_fit_this')}</span>
                ) : search.all ? (
                  <>
                    <span>{t('mod_list_builder.showing_all_mods')}</span>
                    <Button size="small" onClick={() => search.setAll(false)}><Trans i18nKey="mod_list_builder.only_factorio_2" values={{ series: search.match.series }} /></Button>
                  </>
                ) : (
                  search.match.hidden > 0 && (
                    <>
                      <span><Trans i18nKey="mod_list_builder.that_dont_work_with_factorio_hidden" values={{ hidden: search.match.hidden, series: search.match.series }} /></span>
                      <Button size="small" onClick={() => search.setAll(true)}>
                        {t('mod_list_builder.show_all')}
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
                        ? <span className="small mod-failed">{t('mod_list_builder.you_uploaded_a_mod_with_this')}</span>
                        : <span className="small muted">{status(r.name)}</span>
                    ) : (
                      <Button
                        variant="primary"
                        aria-label={t('mod_list_builder.queue_title', { title: r.title })}
                        disabled={search.resolving !== undefined}
                        onClick={() => void search.add(r.name)}
                      >
                        {search.resolving === r.name ? t('mod_list_builder.checking') : <ArrowForward fontSize="inherit" />}
                      </Button>
                    )
                  }
                >
                  <div className="small muted"><Trans i18nKey="mod_list_builder.by_downloads" values={{ owner: r.owner, value: formatCount(r.downloadsCount), value2: r.latestVersion ? t('mod_list_builder.v_latestversion', { latestVersion: r.latestVersion }) : '', value3: r.factorioVersion ? t('mod_list_builder.factorio_factorioversion', { factorioVersion: r.factorioVersion }) : '' }} /></div>
                  {r.compatible === false && (
                    <div className="small mod-failed"><Trans i18nKey="mod_list_builder.not_compatible_with_factorio_2" values={{ series: search.match?.series }} /></div>
                  )}
                </ModItem>
              );
            })}
          </div>
        </section>

        <section className="mod-pane" aria-label={t('mod_list_builder.queued_to_add')}>
          <div className="mod-pane-head spread">
            <strong><Trans i18nKey="mod_list_builder.queued_to_add_3" values={{ length: queued.length }} /></strong>
            <Button variant="ghost" size="small" disabled={queued.length === 0} onClick={() => onQueued([])}>
              {t('mod_list_builder.clear')}
            </Button>
          </div>
          <div className="mod-pane-list">
            {queued.length > 0 && <div className="small mod-waiting"><Trans i18nKey="mod_list_builder.not_downloaded_yet_the_draft_to" values={{ value: isNew ? t('mod_list_builder.create') : t('mod_list_builder.update'), value2: queued.length === 1 ? 'it' : 'them' }} /></div>}
            {queued.length === 0 && <div className="small muted"><Trans i18nKey="mod_list_builder.mods_you_pick_appear_here_they_2" values={{ value: isNew ? 'create' : 'update' }} /></div>}
            {queued.map((m) => (
              <ModItem
                key={m.name}
                name={m.name}
                title={m.title}
                tag={factorioTag}
                before={
                  <Button
                    aria-label={t('mod_list_builder.take_title_out_of_the_queue', { title: m.title })}
                    onClick={() => onQueued(queued.filter((q) => q.name !== m.name))} icon={<ArrowBack fontSize="inherit" />}>
                                      </Button>
                }
              >
                {m.neededBy && <div className="small muted"><Trans i18nKey="mod_list_builder.needed_by_2" values={{ neededBy: m.neededBy }} /></div>}
              </ModItem>
            ))}
          </div>
        </section>
      </div>
  );

  const description = onlyBuiltin
    ? "The official mods this built-in template uses. They can't change; clone it to add or change mods."
    : t('mod_list_builder.mods_for_this_template_servers_that');
  return (
    <div className="mod-list-builder">
      {!onlyBuiltin && (
        <TabBar
          sub
          label={t('mod_list_builder.mod_sections')}
          tabs={[
            ['pack', tabText(t('mods.tab'), kept.length, leaving.length + changed)],
            ...(!readOnly ? [['add', tabText(t('mod_list_builder.add_mods'), undefined, queued.length)] as const] : []),
            ['builtin', tabText(t('mods.builtin_tab'), builtinCount, builtinChanged)],
            ['custom', t('mod_list_builder.custom_mods')],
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
  get downloaded() { return t('mod_list_builder.downloaded_2'); },
  get downloading() { return t('mod_list_builder.downloading'); },
  get waiting() { return t('mod_list_builder.waiting'); },
  get missing() { return t('mod_list_builder.not_downloaded'); },
  get failed() { return t('mod_list_builder.failed'); },
  get canceled() { return t('mod_list_builder.not_downloaded'); },
  get included() { return t('mod_list_builder.comes_with_factorio'); },
  get disabled() { return t('mod_list_builder.off'); },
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
        {noRetry && status.state === 'downloaded' ? t('mod_list_builder.uploaded') : STATE_TEXT[status.state]}
        {status.error ? `: ${status.error}` : ''}
      </span>
      {!noRetry && (status.state === 'failed' || status.state === 'canceled') && (
        <Button size="small" aria-label={t(status.state === 'failed' ? 'mod_list_builder.retry_mod' : 'mod_list_builder.download_mod', { name: status.name })} onClick={onRetry}>
          {status.state === 'failed' ? t('mod_list_builder.retry') : t('mod_list_builder.download')}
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
