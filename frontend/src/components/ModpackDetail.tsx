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
import { ConfigEditor, configProblem, tidyConfig, type ConfigPart } from './ConfigEditor';
import { CloneDialog } from './CloneDialog';
import { DraftBar, TemplateHistory } from './DraftBar';
import { PackTemplates } from './PackTemplates';
import { DownloadHistory, PreviewWarning } from './PackDownloads';
import { usePackDownloads } from '../usePackDownloads';
import { ConfirmDialog } from './ConfirmDialog';
import { Button, ButtonLink, BackButton } from './Button';
import { TabBar } from './PageHeader';
import { useLoad } from '../useLoad';
import { Loading } from './Loading';
import { Checkbox } from './Checkbox';

/** Create (no id) or edit a shared modpack: name, description, mod list, re-apply to servers, export. */
export type TemplateTab = 'mods' | 'templates' | 'config' | 'history';

export function ModpackDetail({
  id,
  onBack,
  onCreated,
  onOpenTemplate,
  onOpenPreset,
  onDirty,
  onOpenTemplatePage,
  startOnTemplates = false,
  tab: askedTab,
  onTab,
  refreshKey,
}: {
  id?: string;
  onBack: () => void;
  onCreated: (id: string) => void;
  onOpenTemplate: (templateId: string) => void;
  /** Open a preset of another template, such as this one's draft. */
  onOpenPreset?: (packId: string | null, presetId: string) => void;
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
}) {
  const [ownTab, setOwnTab] = useState<TemplateTab>(startOnTemplates ? 'templates' : 'mods');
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
  const [configTab, setConfigTab] = useState<ConfigPart>('factorio');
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
    setMods(d?.mods ?? []);
    setQueued([]);
    setRemoved(new Set());
    setTagPicker((n) => n + 1);
  }, []);

  const builtins = useLoad(() => api.builtinMods(factorioTag), [factorioTag], { onError: 'toast' }).data?.mods ?? null;

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const d = await api.getModpack(id);
      setDetail(d);
      show(d);
      const c = await api.templateConfig(id);
      setSavedConfig(c);
      setConfig(c.config);
      const live = d.pack.draftOf ? (await api.getModpack(d.pack.draftOf)).usedBy : d.usedBy;
      setLiveServers(live.filter((s) => s.mounted).map((s) => s.name));
    } catch (err) {
      toastError((err as Error).message);
    }
  }, [id, show]);

  useEffect(() => {
    void load();
  }, [load]);

  // Templates can change while the pack has unsaved edits, so leave those alone.
  const reloadTemplates = useCallback(async () => {
    if (!id) return;
    try {
      const { templates } = await api.getModpack(id);
      setDetail((d) => d && { ...d, templates });
    } catch (err) {
      toastError((err as Error).message);
    }
  }, [id]);

  const firstKey = useRef(refreshKey);
  useEffect(() => {
    if (firstKey.current === refreshKey) return;
    firstKey.current = refreshKey;
    void reloadTemplates();
  }, [refreshKey, reloadTemplates]);

  const configDirty = !!config && !!savedConfig && sameConfig(config) !== sameConfig(savedConfig.config);
  const dirty =
    configDirty ||
    name !== (detail?.pack.name ?? '') ||
    description !== (detail?.pack.description ?? '') ||
    baseGame !== (detail?.pack.baseGame ?? 'space_age') ||
    factorioTag !== (detail?.pack.factorioTag ?? 'stable') ||
    ignoreModUpdates !== !!detail?.pack.ignoreModUpdates ||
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
  // Its mods come from the account's bookmarks, through drafts the bookmarks check makes.
  const bookmarks = !!detail?.pack.followsBookmarks;
  // A tab the address names but this template doesn't have opens Mods.
  const tabs: TemplateTab[] = ['mods', ...(id ? ['templates', 'config'] as const : []), ...(id && !detail?.pack.draftOf ? ['history'] as const : [])];
  const tab: TemplateTab = (tabs as (string | null | undefined)[]).includes(requestedTab) ? requestedTab as TemplateTab : 'mods';
  const shownTab = tab;
  const openDraft = async () => {
    if (!id) return;
    try {
      onOpenTemplatePage?.((await api.openDraft(id)).pack.id);
    } catch (err) {
      toastError((err as Error).message);
    }
  };

  const updateInDraft = async (names: string[]) => {
    if (!id) return;
    let draftId: string | null = null;
    try {
      const draft = await api.openDraft(id);
      draftId = draft.pack.id;
      // An open draft may already have some of these, so look at what it needs.
      const found = await api.modUpdates(draftId);
      const to = new Map(found.updates.filter((u) => names.includes(u.name)).map((u) => [u.name, u.to]));
      const missed = found.unchecked.filter((n) => names.includes(n));
      if (to.size > 0) {
        await api.setModpackMods(draftId, draft.mods.map((m) => ({ ...m, version: to.get(m.name) ?? m.version })));
        toastSuccess(`${to.size} mod${to.size === 1 ? '' : 's'} updated in the draft`);
      } else if (missed.length === 0) toastSuccess('The draft already has these updates');
      if (missed.length > 0) toastError(`Couldn't update: ${missed.join(', ')}`);
    } catch (err) {
      toastError((err as Error).message);
    }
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
  const saveText =
    (id ? 'Update draft' : 'Create draft') + (modChanges > 0 ? ` (${modChanges} mod change${modChanges === 1 ? '' : 's'})` : '');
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
    try {
      const trimmed = name.trim();
      const newVersion = !!detail && (factorioTag !== detail.pack.factorioTag || baseGame !== detail.pack.baseGame);
      if (id) {
        // Only what changed: saving mods or the version clears the mod test.
        const p = detail!.pack;
        if (trimmed !== p.name || description !== p.description || baseGame !== p.baseGame || factorioTag !== p.factorioTag) {
          await api.updateModpack(id, { name: trimmed, description, baseGame, factorioTag });
        }
        if (ignoreModUpdates !== !!p.ignoreModUpdates) await api.updateModpack(id, { ignoreModUpdates });
        if (!builtin && (modChanges > 0 || JSON.stringify(finalMods) !== JSON.stringify(detail!.mods))) await api.setModpackMods(id, finalMods);
        if (configDirty) await api.setTemplateConfig(id, tidyConfig(config!));
        await load();
        refresh();
        setModTab('pack');
      } else {
        const made = await api.createModpack({ name: trimmed, description, baseGame, factorioTag, ignoreModUpdates, mods: finalMods });
        onCreated(made.pack.id);
      }
      toastSuccess(id ? 'Draft updated' : 'Draft created');
      if (id && newVersion) toast('The mods are downloading again in the releases that fit this Factorio version. The mod test opens once they are all here.');
      afterSave.current?.();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const reapplyAll = async () => {
    if (!id) return;
    try {
      const r = await api.applyModpackToAll(id);
      const errs = r.results.flatMap((x) => x.errors);
      if (errs.length) toastError(`Re-applied with some errors (${errs.length})`);
      else toastSuccess(`${r.results.length} server(s) now share this template's mods`);
      await load();
    } catch (err) {
      toastError((err as Error).message);
    }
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
  const modActions = id && detail ? (
    builtin ? (
      history
    ) : (
      <ModUpdates
        id={id}
        key={live ? 'live' : 'draft'}
        disabled={!live && dirty}
        prompt={live ? (detail.pack.draftId ? 'resume' : 'create') : undefined}
        onPick={(updates) => {
          if (live) return void updateInDraft(updates.map((u) => u.name));
          const to = new Map(updates.map((u) => [u.name, u.to]));
          setMods(mods.map((m) => ({ ...m, version: to.get(m.name) ?? m.version })));
        }}
      >
        {saveMods}
        {history}
      </ModUpdates>
    )
  ) : saveMods;

  return (
    <>
      <div className="save-bar">
        <BackButton onClick={() => (dirty ? setLeaving(true) : onBack())}>Back to Server Templates</BackButton>
        <TemplateState pack={detail?.pack} />
        <span className="grow small muted" role="status">
          {queued.length > 0 || removed.size > 0
            ? `${queued.length} to add, ${removed.size} to remove`
            : dirty
              ? 'Unsaved changes'
              : ''}
        </span>
        {id && detail && !builtin && !detail.pack.draftOf && (
          <Button variant="danger-ghost" onClick={() => setDeleting(true)}>
            Delete
          </Button>
        )}
        {id && detail && builtin && live && (
          <Button
            variant="danger-ghost"
            disabled={!customized}
            title={customized ? undefined : 'It is already as it came'}
            onClick={() => setResetting(true)}
          >
            Reset
          </Button>
        )}
        {id && (
          <ButtonLink variant="ghost" href={api.exportModpackUrl(id)}>Export</ButtonLink>
        )}
        {id && (
          <Button variant="ghost" disabled={dirty} onClick={() => setCloning(true)}>
            Clone
          </Button>
        )}
        {live ? (
          <Button variant="primary" onClick={() => void openDraft()}>
            {detail?.pack.draftId ? 'Resume draft' : 'Edit in a draft'}
          </Button>
        ) : (
          <>
            {detail?.pack.draftOf && (
              <Button variant="danger-ghost" disabled={saving} onClick={() => setDiscarding(true)}>
                Discard draft
              </Button>
            )}
            <Button disabled={!dirty || saving} onClick={() => {
                show(detail);
                setConfig(savedConfig?.config ?? null);
              }}>
              Undo unsaved changes
            </Button>
            <Button
              variant="primary"
              disabled={saving || !name.trim() || (!!id && !dirty) || (!!config && configProblem(config) !== null)}
              title={id && !dirty ? 'Nothing has changed' : undefined}
              onClick={() => startSave()}
            >
              {saving ? 'Updating…' : saveText}
            </Button>
          </>
        )}
      </div>

      {id && detail && <h1 className="page-title">{detail.pack.name}</h1>}

      {id && detail && !live && (
        <DraftBar
          id={id}
          draftOf={detail.pack.draftOf ?? null}
          builtin={builtin && !bookmarks}
          unsaved={dirty}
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
      {id && bookmarks && <BookmarksPanel id={id} paused={live && !!detail?.pack.ignoreModUpdates} onDraft={() => void load()} />}
      {builtin && !bookmarks && (
        <div className="panel">
          <strong>Built-in template</strong>
          <div className="small muted info-note">You can change its presets and config{live ? ' in a draft' : ''}. To change its name, mods or version, clone it. Reset puts it back as it came.</div>
        </div>
      )}
      {detail?.pack.held && (
        <div className="pack-warning">
          <div className="pre-wrap">
            {detail.pack.runsVersion
              ? `The update to Factorio ${detail.pack.held.version} is on hold because of this template's mods:`
              : `These mods don't load in Factorio ${detail.pack.held.version}:`}
            {'\n'}{detail.pack.held.reason}
          </div>
        </div>
      )}
      {live && (!builtin || bookmarks) && detail?.pack.modUpdates && detail.pack.modUpdates.updates.length > 0 && (
        <ModUpdatesFlag
          updates={detail.pack.modUpdates.updates}
          draftExists={!!detail.pack.draftId}
          onMake={async () => {
            if (!id) return;
            try {
              const draft = await api.openModUpdateDraft(id);
              toastSuccess('Update draft made. Test it, then publish.');
              onOpenTemplatePage?.(draft.pack.id);
            } catch (err) {
              toastError((err as Error).message);
            }
          }}
        />
      )}
      {live && !builtin && (
        <div className="panel">
          <strong>Live version</strong>
          <div className="small muted info-note">To change it, edit it in a draft. Servers don&apos;t change until you publish.</div>
        </div>
      )}

      <div className="panel">
        <h2>{id ? 'Details' : 'New Server Template'}</h2>
        <fieldset className="plain" disabled={live}>
        <div className="pack-fields">
          <div>
            <label htmlFor="modpack-name">Name *</label>
            <input id="modpack-name" disabled={builtin} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="pack-description">
            <label htmlFor="modpack-description">Description</label>
            <input
              id="modpack-description"
              disabled={builtin}
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <fieldset className="plain" disabled={builtin}>
            <TemplateVersion key={tagPicker} value={factorioTag} onChange={setFactorioTag} />
            {detail?.pack.runsVersion && <div className="small muted">Servers run {detail.pack.runsVersion}</div>}
          </fieldset>
        </div>
        {(!builtin || bookmarks) && <IgnoreModUpdates ignore={ignoreModUpdates} bookmarks={bookmarks} onChange={setIgnoreModUpdates} />}
        </fieldset>
        {sharing.length > 0 && (
          <div className="small muted mt-16">
            Used by {sharing.map((s) => s.name).join(', ')}. They load published changes at their next start.
          </div>
        )}
        {copies.length > 0 && (
          <div className="small muted mt-16">
            {copies.map((s) => s.name).join(', ')} {copies.length === 1 ? "isn't" : "aren't"} following it: {copies.length === 1 ? 'it has its' : 'they have their'} own
            copy of the mods from an earlier version.{' '}
            <Button variant="ghost" size="small" disabled={dirty} onClick={() => void reapplyAll()}>
              {copies.length === 1 ? 'Make it follow this template again' : 'Make them follow this template again'}
            </Button>
          </div>
        )}
      </div>

      <TabBar
        label="Template sections"
        current={shownTab}
        onChange={(t) => (t === 'templates' && tab === 'mods' && worldDirty ? setAskTemplates(true) : setTab(t))}
        tabs={[
          ['mods', 'Mods'],
          ['templates', 'World Gen Presets', { disabled: !id, title: id ? undefined : 'Create the draft first' }],
          ['config', 'Config', { disabled: !id, title: id ? undefined : 'Create the draft first' }],
          ...(id && !detail?.pack.draftOf ? [['history', 'History'] as const] : []),
        ]}
      />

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
              blocked={!id ? 'Create the draft first.' : dirty ? 'Update the draft first.' : null}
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
        <>
          <TabBar
            sub
            label="Config sections"
            tabs={[['factorio', 'Factorio settings'], ['fsm', 'FSM settings']] as const}
            current={configTab}
            onChange={setConfigTab}
          />
          <ConfigEditor
            scope="template"
            config={config}
            base={savedConfig && { config: savedConfig.globals, from: () => 'global', names: savedConfig.globals }}
            readOnly={live}
            only={configTab}
            onChange={setConfig}
          />
        </>
      )}
      {shownTab === 'history' && id && <TemplateHistory key={detail?.pack.updatedAt} id={id} />}
      {turnOff && (
        <ConfirmDialog
          title={`Turn off ${builtinTitle(turnOff.name)}?`}
          body={`These need it and will be turned off too: ${turnOff.also.map(builtinTitle).join(', ')}.`}
          confirmLabel={`Turn off ${turnOff.also.length + 1} mods`}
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
            onDefault={(presetId) => void run(() => api.updateModpack(id, { defaultPresetId: presetId }), 'Default World Gen Preset set').then(() => load())}
            onOpen={onOpenTemplate}
            onOpenPreset={(pack, preset) => (pack === id ? onOpenTemplate(preset) : onOpenPreset?.(pack, preset))}
            onChanged={() => void reloadTemplates()}
          />
        </>
      )}

      {askTemplates && (
        <ConfirmDialog
          title="You have unsaved mod changes"
          body="Mods can change how worlds look. Previews use the mods from the last update, so they may not match your changes."
          confirmLabel="Update draft and continue"
          danger={false}
          extra={
            <Button
              onClick={() => {
                setAskTemplates(false);
                setTab('templates');
              }}
            >
              Continue without updating
            </Button>
          }
          cancelLabel="Stay here"
          onCancel={() => setAskTemplates(false)}
          onConfirm={() => {
            setAskTemplates(false);
            startSave(() => setTab('templates'));
          }}
        />
      )}

      {problems && (
        <ConfirmDialog
          title={problems.broken.length > 0 ? 'Other mods need these' : "Couldn't check every mod"}
          body={
            <>
              {problems.broken.map((b) => (
                <div key={b.mod}>
                  <strong>{b.mod}</strong> needs {b.needs.join(', ')}
                </div>
              ))}
              {problems.unchecked.length > 0 && (
                <div>Couldn&apos;t check what these need: {problems.unchecked.join(', ')}.</div>
              )}
            </>
          }
          confirmLabel={id ? 'Update anyway' : 'Create anyway'}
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
          title="Discard this draft?"
          body={'Its downloads stop and all of its changes are deleted' + (dirty ? ', including the ones not saved yet' : '') + '. The live version stays as it is.'}
          confirmLabel="Discard draft"
          onCancel={() => setDiscarding(false)}
          onConfirm={async () => {
            const live = detail.pack.draftOf!;
            setDiscarding(false);
            try {
              await api.discardTemplateDraft(live);
              toastSuccess('Draft discarded');
              onOpenTemplatePage?.(live);
            } catch (err) {
              toastError((err as Error).message);
            }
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
          title="Leave and lose your changes?"
          body={id ? 'The draft stays as it was when you last updated it.' : 'The template is not created.'}
          confirmLabel="Leave"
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

/** Newer mod releases the update job found, and a button to take them in a draft. */
function ModUpdatesFlag({ updates, draftExists, onMake }: {
  updates: { name: string; from: string; to: string }[];
  draftExists: boolean;
  onMake: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="panel mod-updates-flag" role="region" aria-label="Mod updates">
      <div className="spread">
        <div>
          <strong>{updates.length} mod update{updates.length === 1 ? '' : 's'} available</strong>
          <div className="small muted">
            {updates.map((u) => `${u.name} ${u.from} → ${u.to}`).join(', ')}
          </div>
        </div>
        <span title={draftExists ? 'A current draft already exists' : undefined}>
          <Button
            variant="primary"
            disabled={draftExists || busy}
            onClick={async () => {
              setBusy(true);
              await onMake();
              setBusy(false);
            }}
          >
            {busy ? 'Making the draft…' : 'Make an update draft'}
          </Button>
        </span>
      </div>
    </div>
  );
}

/** Whether the update job flags newer mod releases for this template. Part of the template, so it's changed in a draft. */
function IgnoreModUpdates({ ignore, bookmarks, onChange }: { ignore: boolean; bookmarks: boolean; onChange: (ignore: boolean) => void }) {
  return (
    <div className="mt-16">
      <Checkbox checked={ignore} onChange={onChange} label="Ignore mod updates" />
      <div className="small muted mt-4">
        {bookmarks
          ? 'Stops newer mod releases from being flagged for this template, and stops your bookmarks being checked, so new ones aren\'t added.'
          : 'Stops newer mod releases from being flagged for this template. To also stop Factorio updates, pick an exact version instead of Stable or Experimental.'}
      </div>
    </div>
  );
}
