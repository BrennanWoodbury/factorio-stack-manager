import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Modpack, ModpackDetail as Detail, ModpackMod, TemplateConfig, TemplateConfigResult } from '../types';
import type { PickedMod } from '../useModSearch';
import { checkRemovals, type RemovalProblems } from '../modRemovalCheck';
import { builtinChanges, builtinStates, builtinTitle, dependents, isBuiltin, setBuiltin } from '../builtinMods';
import { BookmarksPanel } from './BookmarksPanel';
import { BuiltinMods } from './BuiltinMods';
import { CustomMods } from './CustomMods';
import { SaveModsButton } from './SaveModsButton';
import { DownloadsPanel } from './DownloadsPanel';
import { ModListBuilder, type ModTab } from './ModListBuilder';
import { run, toast, toastError, toastSuccess } from '../ui';
import { ModUpdates } from './ModUpdates';
import { isLive, TemplateState } from './TemplateState';
import { TemplateVersion } from './TemplateVersion';
import { DeleteTemplateDialog } from './DeleteTemplateDialog';
import { isCustomized, ResetTemplateDialog } from './ResetTemplateDialog';
import { ConfigEditor, configProblem, tidyConfig } from './ConfigEditor';
import { CloneDialog } from './CloneDialog';
import { DraftBar, TemplateHistory } from './DraftBar';
import { PackTemplates } from './PackTemplates';
import { DownloadHistory, PreviewWarning } from './PackDownloads';
import { usePackDownloads } from '../usePackDownloads';
import { ConfirmDialog } from './ConfirmDialog';
import { Button, ButtonLink, BackButton } from './Button';
import { Banner } from './Banner';
import Tune from '@mui/icons-material/Tune';
import { TabBar } from './PageHeader';
import { useLoad } from '../useLoad';
import { usePoll } from '../usePoll';
import { Loading } from './Loading';
import { NeedsFactorioAccount } from './NeedsFactorioAccount';
import { Checkbox } from './Checkbox';
import { Panel } from './Panel';
import { t } from '../i18n';
import type { DocsPage } from '../website';
import { Trans } from 'react-i18next';

/** Create (no id) or edit a shared modpack: name, description, mod list, re-apply to servers, export. */
export type TemplateTab = 'general' | 'mods' | 'templates' | 'config' | 'history';
const TAB_DOCS: Record<TemplateTab, DocsPage> = {
  general: 'serverTemplates', mods: 'mods', templates: 'worldGenPresets', config: 'serverSettings', history: 'templateHistory',
};

export function ModpackDetail({
  id,
  onBack,
  onCreated,
  onOpenTemplate,
  onOpenPreset,
  onOpenModSettings,
  onDirty,
  onOpenTemplatePage,
  startOnTemplates = false,
  tab: askedTab,
  onTab,
  refreshKey,
  modsKey,
}: {
  id?: string;
  onBack: () => void;
  onCreated: (id: string) => void;
  onOpenTemplate: (templateId: string) => void;
  /** Open a preset of another template, such as this one's draft. */
  onOpenPreset?: (packId: string | null, presetId: string) => void;
  /** Open the page with its mods' startup settings. */
  onOpenModSettings?: () => void;
  /** Told when the pack has unsaved changes. */
  onDirty?: (dirty: boolean) => void;
  /** Go to another template's page, such as this one's draft. */
  onOpenTemplatePage?: (id: string) => void;
  startOnTemplates?: boolean;
  /** The open tab, when the page keeps it in its address. Without onTab the page keeps its own. */
  tab?: string | null;
  onTab?: (tab: TemplateTab) => void;
  /** Changing this reloads the template list, keeping unsaved changes. */
  refreshKey?: string;
  /** Changing this reloads the mods, which were saved from elsewhere and are downloading. */
  modsKey?: number;
}) {
  const [ownTab, setOwnTab] = useState<string | null | undefined>(startOnTemplates ? 'templates' : askedTab);
  const requestedTab = onTab ? (startOnTemplates ? 'templates' : askedTab) : ownTab;
  const setTab = onTab ?? setOwnTab;
  const [modTab, setModTab] = useState<ModTab | null>(null);
  const addMod = useRef<((name: string) => Promise<void>) | null>(null);
  const [turnOff, setTurnOff] = useState<{ name: string; also: string[] } | null>(null);
  const [askTemplates, setAskTemplates] = useState(false);
  // Where to go once the save that is under way succeeds.
  const afterSave = useRef<(() => void) | null>(null);
  const { downloads, refresh, download, cancel } = usePackDownloads(id);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [baseGame, setBaseGame] = useState<Modpack['baseGame']>('space_age');
  const [factorioTag, setFactorioTag] = useState('stable');
  const [ignoreModUpdates, setIgnoreModUpdates] = useState(false);
  const [automatedUpdates, setAutomatedUpdates] = useState(false);
  // The Config tab's part, as on Global Config and a server's page.
  const [mods, setMods] = useState<ModpackMod[]>([]);
  const [queued, setQueued] = useState<PickedMod[]>([]);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  // Remounts the version picker, which keeps its own state, when the form is reset.
  const [tagPicker, setTagPicker] = useState(0);
  const [problems, setProblems] = useState<RemovalProblems | null>(null);
  const [saving, setSaving] = useState(false);

  const [cloning, setCloning] = useState(false);
  const [liveServers, setLiveServers] = useState<string[]>([]);
  const [config, setConfig] = useState<TemplateConfig | null>(null);
  const [savedConfig, setSavedConfig] = useState<TemplateConfigResult | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [resetting, setResetting] = useState(false);

  const show = useCallback((d: Detail | null) => {
    setName(d?.pack.name ?? '');
    setDescription(d?.pack.description ?? '');
    setBaseGame(d?.pack.baseGame ?? 'space_age');
    setFactorioTag(d?.pack.factorioTag ?? 'stable');
    setIgnoreModUpdates(!!d?.pack.ignoreModUpdates);
    setAutomatedUpdates(!!d?.pack.automatedUpdates);
    setMods(d?.mods ?? []);
    setQueued([]);
    setRemoved(new Set());
    setTagPicker((n) => n + 1);
  }, []);

  const shipped = useLoad(() => api.builtinMods(factorioTag), [factorioTag], { onError: 'toast' }).data;
  const builtins = shipped?.mods ?? null;

  const load = useCallback(async () => {
    if (!id) return;
    await run(async () => {
      const d = await api.getModpack(id);
      setDetail(d);
      show(d);
      const c = await api.templateConfig(id);
      setSavedConfig(c);
      setConfig(c.config);
      const live = d.pack.draftOf ? (await api.getModpack(d.pack.draftOf)).usedBy : d.usedBy;
      setLiveServers(live.filter((s) => s.mounted).map((s) => s.name));
    });
  }, [id, show]);

  useEffect(() => {
    void load();
  }, [load]);

  // FSM is publishing an automated update, which a live page has no unsaved changes to lose to.
  const auto = isLive(detail?.pack) ? detail?.pack.autoUpdate?.state : undefined;
  usePoll(load, auto === 'testing' || auto === 'waiting' ? 5000 : null, [load], { now: false });

  // Templates can change while the pack has unsaved edits, so leave those alone.
  const reloadTemplates = useCallback(async () => {
    if (!id) return;
    await run(async () => {
      const { templates } = await api.getModpack(id);
      setDetail((d) => d && { ...d, templates });
    });
  }, [id]);

  const firstKey = useRef(refreshKey);
  useEffect(() => {
    if (firstKey.current === refreshKey) return;
    firstKey.current = refreshKey;
    void reloadTemplates();
  }, [refreshKey, reloadTemplates]);

  const firstMods = useRef(modsKey);
  useEffect(() => {
    if (!id || firstMods.current === modsKey) return;
    firstMods.current = modsKey;
    void run(async () => {
      const d = await api.getModpack(id);
      setDetail(d);
      setMods(d.mods);
      setModTab('pack');
      refresh();
    });
  }, [id, modsKey, refresh]);

  const configDirty = !!config && !!savedConfig && sameConfig(config) !== sameConfig(savedConfig.config);
  const dirty =
    configDirty ||
    name !== (detail?.pack.name ?? '') ||
    description !== (detail?.pack.description ?? '') ||
    baseGame !== (detail?.pack.baseGame ?? 'space_age') ||
    factorioTag !== (detail?.pack.factorioTag ?? 'stable') ||
    ignoreModUpdates !== !!detail?.pack.ignoreModUpdates ||
    automatedUpdates !== !!detail?.pack.automatedUpdates ||
    queued.length > 0 ||
    removed.size > 0 ||
    JSON.stringify(mods) !== JSON.stringify(detail?.mods ?? []);
  // What previews depend on; the name and description don't change a world.
  const worldDirty =
    baseGame !== (detail?.pack.baseGame ?? 'space_age') ||
    factorioTag !== (detail?.pack.factorioTag ?? 'stable') ||
    queued.length > 0 ||
    removed.size > 0 ||
    JSON.stringify(mods) !== JSON.stringify(detail?.mods ?? []);
  useEffect(() => onDirty?.(worldDirty), [worldDirty, onDirty]);

  if (id && !detail) return <Loading />;

  const live = isLive(detail?.pack);
  // Built-in templates keep their name, mods and version.
  const builtin = !!detail?.pack.builtin;
  // Its mods come from the account's bookmarks, through drafts made from its flag.
  const bookmarks = !!detail?.pack.followsBookmarks;
  // Without a tab in the address, or with one this template doesn't have, the first one opens.
  const tabs: TemplateTab[] = ['general', 'mods', ...(id ? ['templates', 'config'] as const : []), ...(id && !detail?.pack.draftOf ? ['history'] as const : [])];
  const tab: TemplateTab = (tabs as (string | null | undefined)[]).includes(requestedTab) ? requestedTab as TemplateTab : 'general';
  const shownTab = tab;
  const openDraft = async () => {
    if (!id) return;
    await run(async () => {
      onOpenTemplatePage?.((await api.openDraft(id)).pack.id);
    });
  };

  const updateInDraft = async (names: string[]) => {
    if (!id) return;
    let draftId: string | null = null;
    await run(async () => {
      const draft = await api.openDraft(id);
      draftId = draft.pack.id;
      // An open draft may already have some of these, so look at what it needs.
      const found = await api.modUpdates(draftId);
      const to = new Map(found.updates.filter((u) => names.includes(u.name)).map((u) => [u.name, u.to]));
      const missed = found.unchecked.filter((n) => names.includes(n));
      if (to.size > 0) {
        await api.setModpackMods(draftId, draft.mods.map((m) => ({ ...m, version: to.get(m.name) ?? m.version })));
        toastSuccess(t('modpack_detail.mods_updated', { count: to.size }));
      } else if (missed.length === 0) toastSuccess(t('modpack_detail.the_draft_already_has_these_updates'));
      if (missed.length > 0) toastError(t('modpack_detail.couldnt_update_value1', { value1: missed.join(', ') }));
    });
    if (draftId) onOpenTemplatePage?.(draftId);
  };

  const kept = mods.filter((m) => !removed.has(m.name));
  const finalMods: ModpackMod[] = [...kept, ...queued.map((m) => ({ name: m.name, enabled: true, version: null }))];
  const changedList = kept.filter((m) => JSON.stringify(m) !== JSON.stringify(detail?.mods.find((x) => x.name === m.name)));
  const builtinChanged = builtinChanges(builtins, baseGame, mods, detail?.pack.baseGame ?? 'space_age', detail?.mods ?? []);
  const changedMods = changedList.filter((m) => !isBuiltin(m.name)).length;
  const modChanges = queued.length + removed.size + changedMods + builtinChanged;
  const needs = new Map<string, string[]>([
    ...(downloads?.mods ?? []).map((m): [string, string[]] => [m.name, m.needs ?? []]),
    ...(builtins ?? []).map((m): [string, string[]] => [m.name, m.requires]),
  ]);
  const switchMods = (names: string[], enabled: boolean) => {
    const next = mods.map((m) => (names.includes(m.name) && !isBuiltin(m.name) ? { ...m, enabled } : m));
    const own = names.filter(isBuiltin);
    if (own.length === 0 || !builtins) return setMods(next);
    const r = setBuiltin(builtins, baseGame, next, detail?.mods ?? [], own.map((n) => [n, enabled]));
    setMods(r.mods);
    setBaseGame(r.baseGame);
  };
  const toggle = (name: string, enabled: boolean) => {
    const on = [
      ...kept.filter((m) => m.enabled && !isBuiltin(m.name)).map((m) => m.name),
      ...(builtins ? [...builtinStates(builtins, baseGame, mods)].filter(([, v]) => v).map(([n]) => n) : []),
    ];
    const also = enabled ? [] : dependents(name, on, needs);
    if (also.length > 0) setTurnOff({ name, also });
    else switchMods([name], enabled);
  };
  const saveText = saving ? t('modpack_detail.saving') : id ? t('modpack_detail.save_draft') : t('modpack_detail.create_draft');
  /** Why it can't be saved as it is. */
  const saveBlocked = !name.trim() ? t('modpack_detail.name_it_first') : config ? configProblem(config) : null;
  const sharing = (detail?.usedBy ?? []).filter((s) => s.mounted);
  const customized = !!detail && isCustomized(detail.pack);
  const copies = (detail?.usedBy ?? []).filter((s) => !s.mounted);

  // Ask before saving a pack whose remaining mods need something being removed.
  const trySave = async () => {
    setSaving(true);
    const found = await checkRemovals(finalMods.filter((m) => !isBuiltin(m.name) && !m.uploaded), removed);
    // The mod portal doesn't know uploaded mods; their files say what they need.
    for (const m of kept.filter((k) => k.uploaded && k.enabled)) {
      const lost = (needs.get(m.name) ?? []).filter((n) => removed.has(n));
      if (lost.length > 0) found.broken.push({ mod: m.name, needs: lost });
    }
    setSaving(false);
    if (found.broken.length > 0 || found.unchecked.length > 0) setProblems(found);
    else await save();
  };

  const startSave = (then: (() => void) | null = null) => {
    afterSave.current = then;
    void trySave();
  };

  const save = async () => {
    setSaving(true);
    await run(async () => {
      const trimmed = name.trim();
      const newVersion = !!detail && (factorioTag !== detail.pack.factorioTag || baseGame !== detail.pack.baseGame);
      if (id) {
        // Only what changed: saving mods or the version clears the mod test.
        const p = detail!.pack;
        if (trimmed !== p.name || description !== p.description || baseGame !== p.baseGame || factorioTag !== p.factorioTag) {
          await api.updateModpack(id, { name: trimmed, description, baseGame, factorioTag });
        }
        if (ignoreModUpdates !== !!p.ignoreModUpdates) await api.updateModpack(id, { ignoreModUpdates });
        if (automatedUpdates !== !!p.automatedUpdates) await api.updateModpack(id, { automatedUpdates });
        if (!builtin && (modChanges > 0 || JSON.stringify(finalMods) !== JSON.stringify(detail!.mods))) await api.setModpackMods(id, finalMods);
        if (configDirty) await api.setTemplateConfig(id, tidyConfig(config!));
        await load();
        refresh();
        setModTab('pack');
      } else {
        const made = await api.createModpack({ name: trimmed, description, baseGame, factorioTag, ignoreModUpdates, automatedUpdates, mods: finalMods });
        onCreated(made.pack.id);
      }
      toastSuccess(id ? t('modpack_detail.draft_saved') : t('modpack_detail.draft_created'));
      if (id && newVersion) toast(t('modpack_detail.redownloading'));
      afterSave.current?.();
    });
    setSaving(false);
  };

  const reapplyAll = async () => {
    if (!id) return;
    await run(async () => {
      const r = await api.applyModpackToAll(id);
      const errs = r.results.flatMap((x) => x.errors);
      if (errs.length) toastError(t('modpack_detail.re_applied_with_some_errors_length', { length: errs.length }));
      else toastSuccess(t('modpack_detail.servers_share', { count: r.results.length }));
      await load();
    });
  };

  const history = id && <DownloadHistory packId={id} working={!!downloads?.working} />;

  const saveMods = !live && !builtin && (
    <SaveModsButton
      tag={factorioTag}
      hasMod={(n) => finalMods.some((m) => m.name === n)}
      builtinOn={(n) => !builtins || !!builtinStates(builtins, baseGame, mods).get(n)}
      onAdd={(picked) => {
        const back = picked.filter((p) => removed.has(p.name)).map((p) => p.name);
        setRemoved(new Set([...removed].filter((n) => !back.includes(n))));
        setQueued([...queued, ...picked.filter((p) => !mods.some((m) => m.name === p.name))]);
        setModTab('add');
      }}
    />
  );
  // A mod that's missing was interrupted and has no button of its own; a canceled one has Download.
  const retry = downloads && !downloads.working && !downloads.ready
    && (downloads.error || downloads.mods.some((m) => m.state === 'failed' || m.state === 'missing')) && (
    <Button variant="primary" onClick={() => void download()}>{t('mod_list_builder.retry_downloads')}</Button>
  );
  const settingsButton = <Button icon={<Tune fontSize="inherit" />} onClick={onOpenModSettings}>{t('mod_settings.button')}</Button>;
  const modActions = id && detail ? (
    builtin ? (
      <div className="mod-header-buttons">{retry}{bookmarks && settingsButton}{history}</div>
    ) : (
      <ModUpdates
        id={id}
        key={live ? 'live' : 'draft'}
        mods={finalMods.map((m) => m.name)}
        disabled={!live && dirty}
        prompt={live ? (detail.pack.draftId ? 'resume' : 'create') : undefined}
        onPick={(updates) => {
          if (live) return void updateInDraft(updates.map((u) => u.name));
          const to = new Map(updates.map((u) => [u.name, u.to]));
          setMods(mods.map((m) => ({ ...m, version: to.get(m.name) ?? m.version })));
        }}
        before={retry}
      >
        {saveMods}
        {settingsButton}
        {history}
      </ModUpdates>
    )
  ) : saveMods;

  return (
    <>
      {/* Being edited, with mods to download: a plain built-in's never change. */}
      {(!id || detail) && !live && (!builtin || bookmarks) && <NeedsFactorioAccount />}
      <div className="save-bar">
        <BackButton onClick={() => (dirty ? setLeaving(true) : onBack())}>{t('modpack_detail.back_to_server_templates')}</BackButton>
        <TemplateState pack={detail?.pack} />
        <span className="grow small muted" role="status">
          {queued.length > 0 || removed.size > 0
            ? t('modpack_detail.length_to_add_size_to_remove', { length: queued.length, size: removed.size })
            : dirty
              ? t('modpack_detail.unsaved_changes')
              : ''}
        </span>
        {id && detail && !builtin && !detail.pack.draftOf && (
          <Button variant="danger-ghost" onClick={() => setDeleting(true)}>
            {t('modpack_detail.delete')}
          </Button>
        )}
        {id && detail && builtin && live && (
          <Button
            variant="danger-ghost"
            disabled={!customized}
            title={customized ? undefined : t('modpack_detail.it_is_already_as_it_came')}
            onClick={() => setResetting(true)}
          >
            {t('modpack_detail.reset')}
          </Button>
        )}
        {id && (
          <ButtonLink variant="ghost" href={api.exportModpackUrl(id)}>{t('modpack_detail.export')}</ButtonLink>
        )}
        {id && (
          <Button variant="ghost" disabled={dirty} onClick={() => setCloning(true)}>
            {t('modpack_detail.clone')}
          </Button>
        )}
        {live ? (
          <Button variant="primary" onClick={() => void openDraft()}>
            {detail?.pack.draftId ? t('modpack_detail.resume_draft') : t('modpack_detail.edit_in_a_draft')}
          </Button>
        ) : (
          <>
            {detail?.pack.draftOf && (
              <Button variant="danger-ghost" disabled={saving} onClick={() => setDiscarding(true)}>
                {t('modpack_detail.discard_draft')}
              </Button>
            )}
            {(!id || dirty) && (
              <>
                <Button disabled={!dirty || saving} onClick={() => {
                    show(detail);
                    setConfig(savedConfig?.config ?? null);
                  }}>
                  {t('modpack_detail.undo_unsaved_changes')}
                </Button>
                {/* A draft's main button is in its publishing section; this one is in reach from anywhere on the page. */}
                <Button
                  variant={id ? 'default' : 'primary'}
                  disabled={saving || saveBlocked !== null}
                  title={saveBlocked ?? undefined}
                  onClick={() => startSave()}
                >
                  {saveText}
                </Button>
              </>
            )}
          </>
        )}
      </div>

      {id && detail && <h1 className="page-title">{detail.pack.name}</h1>}

      {id && detail && !live && (
        <DraftBar
          id={id}
          draftOf={detail.pack.draftOf ?? null}
          builtin={builtin && !bookmarks}
          save={dirty ? { label: saveText, busy: saving, blocked: saveBlocked, run: () => startSave() } : null}
          version={factorioTag}
          downloads={downloads}
          servers={liveServers}
          reloadKey={detail}
          onPublished={(liveId) => (liveId === id ? void load().then(refresh) : onOpenTemplatePage?.(liveId))}
          onMissing={() => setModTab('add')}
          hasMod={(n) => finalMods.some((m) => m.name === n)}
          onAddMod={async (n) => {
            setTab('mods');
            setModTab('add');
            await addMod.current?.(n);
          }}
        />
      )}
      {id && bookmarks && <BookmarksPanel id={id} paused={live && !!detail?.pack.ignoreModUpdates} onChecked={() => { if (live) void load(); }} />}
      {detail?.pack.held && (
        <Banner
          kind="warning"
          title={detail.pack.runsVersion
            ? t('modpack_detail.the_update_to_factorio_version_is', { version: detail.pack.held.version })
            : t('modpack_detail.these_mods_dont_load_in_factorio', { version: detail.pack.held.version })}
        >
          <div className="pre-wrap">{detail.pack.held.reason}</div>
        </Banner>
      )}
      {builtin && !bookmarks && (
        <Banner kind="info" title={t('modpack_detail.built_in_template')}>
          <div><Trans i18nKey="modpack_detail.you_can_change_its_presets_and_2" values={{ value: live ? t('modpack_detail.in_a_draft') : '' }} /></div>
        </Banner>
      )}
      {live && (!builtin || bookmarks) && detail && (
        <UpdatesFlag
          pack={detail.pack}
          onOpen={() => detail.pack.draftId && onOpenTemplatePage?.(detail.pack.draftId)}
          onMake={async () => {
            if (!id) return;
            await run(async () => {
              const adding = !!detail.pack.draftId;
              const draft = await api.openModUpdateDraft(id, adding);
              toastSuccess(adding ? t('modpack_detail.added_to_the_draft') : t('modpack_detail.update_draft_made_test_it_then'));
              onOpenTemplatePage?.(draft.pack.id);
            });
          }}
        />
      )}
      <TabBar
        label={t('modpack_detail.template_sections')}
        current={shownTab}
        docs={TAB_DOCS[shownTab]}
        onChange={(next) => (next === 'templates' && (tab === 'general' || tab === 'mods') && worldDirty ? setAskTemplates(true) : setTab(next))}
        tabs={[
          ['general', t('server_detail.general')],
          ['mods', t('mods.tab')],
          ['templates', t('modpack_detail.presets_tab'), { disabled: !id, title: id ? undefined : t('modpack_detail.create_the_draft_first') }],
          ['config', t('modpack_detail.config_tab'), { disabled: !id, title: id ? undefined : t('modpack_detail.create_the_draft_first') }],
          ...(id && !detail?.pack.draftOf ? [['history', t('modpack_detail.history_tab')] as const] : []),
        ]}
      />

      <div hidden={shownTab !== 'general'}>
        <Panel title={id ? t('server_general_tab.server_template') : t('modpack_detail.new_server_template')}>
          <fieldset className="plain" disabled={live}>
            <label htmlFor="modpack-name">{t('modpack_detail.name')}</label>
            <input id="modpack-name" disabled={builtin} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />

            <label htmlFor="modpack-description">{t('modpack_detail.description')}</label>
            <textarea
              id="modpack-description"
              rows={2}
              disabled={builtin}
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            {(!builtin || bookmarks) && <IgnoreModUpdates ignore={ignoreModUpdates} bookmarks={bookmarks} onChange={setIgnoreModUpdates} />}
            {(!builtin || bookmarks) && <AutomatedUpdates on={automatedUpdates} ignoring={ignoreModUpdates} bookmarks={bookmarks} onChange={setAutomatedUpdates} />}
          </fieldset>
          {sharing.length > 0 && (
            <div className="small muted mt-16"><Trans i18nKey="modpack_detail.used_by_they_load_published_changes" values={{ value: sharing.map((s) => s.name).join(', ') }} /></div>
          )}
          {copies.length > 0 && (
            <div className="small muted mt-16">
              {copies.map((s) => s.name).join(', ')} {copies.length === 1 ? t('modpack_detail.isnt') : t('modpack_detail.arent')} {t('modpack_detail.following_it')} {copies.length === 1 ? t('modpack_detail.it_has_its') : 'they have their'} {t('modpack_detail.own_copy_of_the_mods_from')}{' '}
              <Button variant="ghost" size="small" disabled={dirty} onClick={() => void reapplyAll()}>
                {copies.length === 1 ? t('modpack_detail.make_it_follow_this_template_again') : t('modpack_detail.make_them_follow_this_template_again')}
              </Button>
            </div>
          )}
          <fieldset className="plain" disabled={live || builtin}>
            <TemplateVersion
              key={tagPicker}
              value={factorioTag}
              current={(factorioTag === detail?.pack.factorioTag ? detail.pack.runsVersion : null) ?? shipped?.gameVersion}
              onChange={setFactorioTag}
            />
            {detail?.pack.runsVersion && <div className="small muted mt-4"><Trans i18nKey="modpack_detail.servers_run_2" values={{ runsVersion: detail.pack.runsVersion }} /></div>}
          </fieldset>
        </Panel>
      </div>

      {shownTab === 'mods' && id && (
        <DownloadsPanel
          downloads={downloads}
          uploaded={new Set(mods.filter((m) => m.uploaded).map((m) => m.name))}
          tag={factorioTag}
          onDownload={(update, mod) => void download(update, mod)}
          onCancel={(mod) => void cancel(mod)}
        />
      )}
      <div hidden={shownTab !== 'mods'}>
        <ModListBuilder
          actions={modActions}
          isNew={!id}
          readOnly={live || builtin}
          onlyBuiltin={builtin && !bookmarks}
          tab={modTab}
          changed={changedMods}
          builtinChanged={builtinChanged}
          builtinCount={builtins ? [...builtinStates(builtins, baseGame, mods).values()].filter(Boolean).length : undefined}
          builtin={
            <BuiltinMods
              all={builtins}
              baseGame={baseGame}
              mods={mods}
              downloads={downloads}
              readOnly={live || builtin}
              onToggle={toggle}
            />
          }
          custom={
            <CustomMods
              id={id}
              mods={kept}
              downloads={downloads}
              tag={factorioTag}
              readOnly={live || builtin}
              blocked={!id ? t('modpack_detail.create_the_draft_first') : dirty ? t('draft_bar.save_first') : null}
              hasMod={(n) => finalMods.some((m) => m.name === n)}
              onAddMod={(n) => {
                setModTab('add');
                void addMod.current?.(n);
              }}
              onUploaded={async () => {
                await load();
                refresh();
              }}
            />
          }
          onTab={setModTab}
          addRef={addMod}
          mods={mods}
          queued={queued}
          removed={removed}
          onToggle={toggle}
          onQueued={setQueued}
          onRemoved={setRemoved}
          factorioTag={factorioTag}
          downloads={downloads}
          onDownload={(update, mod) => void download(update, mod)}
          onCancelDownload={(mod) => void cancel(mod)}
        />
      </div>

      {shownTab === 'config' && id && (
        <ConfigEditor
          scope="template"
          config={config}
          base={savedConfig && { config: savedConfig.globals, from: () => 'global', names: savedConfig.globals }}
          readOnly={live}
          onChange={setConfig}
        />
      )}
      {shownTab === 'history' && id && <TemplateHistory key={detail?.pack.updatedAt} id={id} />}
      {turnOff && (
        <ConfirmDialog
          title={t('modpack_detail.turn_off_value1', { value1: builtinTitle(turnOff.name) })}
          body={t('modpack_detail.these_need_it_and_will_be', { value1: turnOff.also.map(builtinTitle).join(', ') })}
          confirmLabel={t('modpack_detail.turn_off_value1_mods', { value1: turnOff.also.length + 1 })}
          onCancel={() => setTurnOff(null)}
          onConfirm={() => {
            switchMods([turnOff.name, ...turnOff.also], false);
            setTurnOff(null);
          }}
        />
      )}
      {cloning && id && <CloneDialog id={id} name={name} onCancel={() => setCloning(false)} onCloned={(c) => onOpenTemplatePage?.(c)} />}

      {shownTab === 'templates' && id && detail && (
        <>
          <PreviewWarning unsaved={worldDirty} downloads={downloads} onRetry={() => void download()} />
          <PackTemplates
            packId={id}
            readOnly={live}
            templates={detail.templates}
            defaultPresetId={detail.pack.defaultPresetId ?? null}
            // Only the default changes, so unsaved edits elsewhere on the page stay.
            onDefault={(presetId) =>
              void run(async () => {
                const saved = (await api.updateModpack(id, { defaultPresetId: presetId }))?.pack;
                setDetail((d) => d && { ...d, pack: { ...d.pack, ...saved, defaultPresetId: presetId } });
              }, t('modpack_detail.default_world_gen_preset_set'))
            }
            onOpen={onOpenTemplate}
            // Built-in presets open over this page too, so its unsaved edits are there on Back.
            onOpenPreset={(pack, preset) => (pack === id || pack === null ? onOpenTemplate(preset) : onOpenPreset?.(pack, preset))}
            onChanged={() => void reloadTemplates()}
          />
        </>
      )}

      {askTemplates && (
        <ConfirmDialog
          title={t('modpack_detail.you_have_unsaved_mod_changes')}
          body={t('modpack_detail.mods_can_change_how_worlds_look')}
          confirmLabel={t('modpack_detail.save_draft_and_continue')}
          danger={false}
          extra={
            <Button
              onClick={() => {
                setAskTemplates(false);
                setTab('templates');
              }}
            >
              {t('modpack_detail.continue_without_saving')}
            </Button>
          }
          cancelLabel={t('modpack_detail.stay_here')}
          onCancel={() => setAskTemplates(false)}
          onConfirm={() => {
            setAskTemplates(false);
            startSave(() => setTab('templates'));
          }}
        />
      )}

      {problems && (
        <ConfirmDialog
          title={problems.broken.length > 0 ? t('modpack_detail.other_mods_need_these') : t('modpack_detail.couldnt_check_every_mod')}
          body={
            <>
              {problems.broken.map((b) => (
                <div key={b.mod}><Trans i18nKey="modpack_detail.needs_2" values={{ mod: b.mod, value: b.needs.join(', ') }} components={{ c1: <strong /> }} /></div>
              ))}
              {problems.unchecked.length > 0 && (
                <div><Trans i18nKey="modpack_detail.couldnt_check_what_these_need_2" values={{ value: problems.unchecked.join(', ') }} /></div>
              )}
            </>
          }
          confirmLabel={id ? t('modpack_detail.update_anyway') : t('modpack_detail.create_anyway')}
          onCancel={() => setProblems(null)}
          onConfirm={() => {
            setProblems(null);
            void save();
          }}
        />
      )}

      {resetting && detail && (
        <ResetTemplateDialog
          template={detail.pack}
          onCancel={() => setResetting(false)}
          onReset={() => {
            setResetting(false);
            void load();
          }}
        />
      )}
      {discarding && detail?.pack.draftOf && (
        <ConfirmDialog
          title={t('modpack_detail.discard_this_draft')}
          body={t('modpack_detail.its_downloads_stop_and_all_of') + (dirty ? t('modpack_detail.including_the_ones_not_saved_yet') : '') + t('modpack_detail.the_live_version_stays_as_it')}
          confirmLabel={t('modpack_detail.discard_draft')}
          onCancel={() => setDiscarding(false)}
          onConfirm={async () => {
            const live = detail.pack.draftOf!;
            setDiscarding(false);
            await run(async () => {
              await api.discardTemplateDraft(live);
              toastSuccess(t('modpack_detail.draft_discarded'));
              onOpenTemplatePage?.(live);
            });
          }}
        />
      )}
      {deleting && id && detail && (
        <DeleteTemplateDialog
          template={detail.pack}
          onCancel={() => setDeleting(false)}
          onDeleted={onBack}
        />
      )}
      {leaving && (
        <ConfirmDialog
          title={t('modpack_detail.leave_and_lose_your_changes')}
          body={id ? t('modpack_detail.the_draft_stays_as_it_was') : t('modpack_detail.the_template_is_not_created')}
          confirmLabel={t('modpack_detail.leave')}
          onCancel={() => setLeaving(false)}
          onConfirm={onBack}
        />
      )}
    </>
  );
}

/** Blank names and the order things were set in don't count as changes. */
function sameConfig(config: TemplateConfig): string {
  const c = tidyConfig(config) as Record<string, unknown>;
  const sorted = (o: Record<string, unknown>) => Object.entries(o).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(sorted({ ...c, settings: sorted((c.settings ?? {}) as Record<string, unknown>) }));
}

/** What the checks found for a live template (newer mods, changed bookmarks), and a button to take it in a draft. */
function UpdatesFlag({ pack, onMake, onOpen }: {
  pack: Modpack;
  /** Start a draft with the changes, or add what the open one lacks. */
  onMake: () => Promise<void>;
  onOpen: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const updates = pack.modUpdates?.updates ?? [];
  const { added = [], removed = [] } = pack.bookmarkChanges ?? {};
  if (updates.length + added.length + removed.length === 0) return null;
  const auto = pack.autoUpdate;
  // FSM is working on the open draft itself. Opening it takes it over.
  const testing = auto?.state === 'testing';
  const lacks = testing ? [] : pack.draftLacks ?? [];
  const list = (names: string[]) => names.join(', ');
  const make = async () => {
    setBusy(true);
    await onMake();
    setBusy(false);
  };
  return (
    <div className="panel mod-updates-flag" role="region" aria-label={t('modpack_detail.mod_updates')}>
      <div className="spread">
        <div>
          {added.length + removed.length > 0 && (
            <div>
              <strong>{t('modpack_detail.your_bookmarks_changed')}</strong>
              {added.length > 0 && <div className="small muted">{t('modpack_detail.bookmarks_to_add', { names: list(added) })}</div>}
              {removed.length > 0 && <div className="small muted">{t('modpack_detail.bookmarks_to_remove', { names: list(removed) })}</div>}
            </div>
          )}
          {updates.length > 0 && (
            <div>
              <strong>{t('modpack_detail.mod_updates_available', { count: updates.length })}</strong>
              <div className="small muted">{list(updates.map((u) => `${u.name} ${u.from} → ${u.to}`))}</div>
            </div>
          )}
          {auto?.state === 'failed' && (
            <div className="small mt-4">
              {auto.retries ? t('modpack_detail.automated_update_unfinished') : t('modpack_detail.automated_update_failed')}
              <div className="pre-wrap muted">{auto.reason}</div>
            </div>
          )}
          {auto?.state === 'waiting' && <div className="small mt-4">{t('modpack_detail.automated_update_waiting')}</div>}
          {auto?.state === 'testing' && <div className="small mt-4">{t('modpack_detail.automated_update_testing')}</div>}
          {pack.draftId && !testing && (
            <div className="small mt-4">
              {lacks.length > 0 ? t('modpack_detail.the_draft_lacks', { names: list(lacks) }) : t('modpack_detail.the_draft_has_all_of_it')}
            </div>
          )}
        </div>
        <div className="row">
          {pack.draftId && <Button variant={lacks.length > 0 || testing ? 'default' : 'primary'} onClick={onOpen}>{t('modpack_detail.open_the_draft')}</Button>}
          {(!pack.draftId || lacks.length > 0) && (
            <Button variant="primary" disabled={busy} onClick={() => void make()}>
              {pack.draftId
                ? busy ? t('modpack_detail.adding_to_the_draft') : t('mod_updates.add_to_the_draft')
                : busy ? t('modpack_detail.making_the_draft') : t('modpack_detail.make_an_update_draft')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Whether FSM tests and publishes updates by itself. Part of the template, so it's changed in a draft. */
function AutomatedUpdates({ on, ignoring, bookmarks, onChange }: { on: boolean; ignoring: boolean; bookmarks: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="mt-16">
      <Checkbox checked={on} disabled={ignoring} title={ignoring ? t('modpack_detail.automated_updates_ignored') : undefined} onChange={onChange} label={t('modpack_detail.allow_automated_updates')} />
      <div className="small muted mt-4">
        {bookmarks ? t('modpack_detail.automated_updates_bookmarks') : t('modpack_detail.automated_updates_about')} {t('modpack_detail.automated_updates_limits')}
      </div>
    </div>
  );
}

/** Whether the update job flags newer mod releases for this template. Part of the template, so it's changed in a draft. */
function IgnoreModUpdates({ ignore, bookmarks, onChange }: { ignore: boolean; bookmarks: boolean; onChange: (ignore: boolean) => void }) {
  return (
    <div className="mt-16">
      <Checkbox checked={ignore} onChange={onChange} label={t('modpack_detail.ignore_mod_updates')} />
      <div className="small muted mt-4">
        {bookmarks
          ? t('modpack_detail.stops_newer_mod_releases_from_being')
          : t('modpack_detail.stops_newer_mod_releases_from_being_2')}
      </div>
    </div>
  );
}
