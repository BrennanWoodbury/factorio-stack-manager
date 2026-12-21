import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { MapGenSettings, Modpack, PackWorldGen } from '../types';
import { toastError, toastSuccess, run } from '../ui';
import { ClonePresetDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { MapGenEditor, prettify, sameSettings, type Planet } from './MapGenEditor';
import { isLive, TemplateState } from './TemplateState';
import { PackPreviews } from './PackPreviews';
import { PreviewStarting } from './PreviewStarting';
import { PreviewWarning } from './PackDownloads';
import { usePackDownloads } from '../usePackDownloads';
import { Button, BackButton } from './Button';
import { Banner } from './Banner';
import { Loading } from './Loading';
import { PanelHead } from './Panel';
import { DocsLink } from './DocsLink';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

interface Form {
  name: string;
  description: string;
  settings: MapGenSettings;
  mapSettings: MapGenSettings | null;
  seedLocked: boolean;
}

/** An unlocked seed only steers the preview; it is never saved, so it isn't a change. */
const comparable = (f: Form) => (f.seedLocked ? f : { ...f, settings: { ...f.settings, seed: undefined } });

export const newViewer = () => Math.random().toString(36).slice(2);

export const toPlanets = (world: PackWorldGen): Planet[] =>
  world.planets.map((p) => ({
    key: p.key,
    label: prettify(p.key),
    controls: p.controls.map((c) => ({ key: c.key, label: prettify(c.key), richness: c.richness })),
  }));

/** Create (no id) or edit one of a modpack's world-generation templates. */
export function TemplateDetail({ packId: own = null, id, onBack, onOpenPreset, unsavedPack = false }: {
  /** null: a global preset, previewed with a template of your choice. */
  packId?: string | null;
  id?: string;
  onBack: () => void;
  /** Go to another preset's page, such as this one in the draft. */
  onOpenPreset?: (packId: string | null, presetId: string) => void;
  /** The pack has unsaved changes that previews don't show. */
  unsavedPack?: boolean;
}) {
  const [previewWith, setPreviewWith] = useState<string | null>(own);
  const [templates, setTemplates] = useState<Modpack[]>([]);
  useEffect(() => {
    if (own) return;
    void api.listModpacks().then((r) => {
      const usable = r.modpacks.filter((template) => template.published !== false);
      setTemplates(usable);
      setPreviewWith((p) => p ?? (usable.find((template) => template.name === 'Space Age (Stable)') ?? usable[0])?.id ?? null);
    }, (err: Error) => toastError(err.message));
  }, [own]);
  const packId = previewWith ?? '';
  const { downloads, download } = usePackDownloads(previewWith ?? undefined);
  const ready = downloads?.ready ?? false;
  const revision = downloads?.revision ?? '';
  const [changes, setChanges] = useState<string[]>([]);
  const [pack, setPack] = useState<Modpack | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [saved, setSaved] = useState<Form | null>(null);
  const [planets, setPlanets] = useState<Planet[] | null>(null);
  const [worldError, setWorldError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [builtin, setBuiltin] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [detail, initial] = await Promise.all([
          own ? api.getModpack(own) : Promise.resolve(null),
          id
            ? api.getMapGenTemplate(id)
            : api.mapGenDefaults().then(({ settings }) => ({ name: '', description: '', settings, mapSettings: null, seedLocked: false, seedChanges: [] })),
        ]);
        if (cancelled) return;
        const loaded = {
          name: initial.name,
          description: initial.description,
          settings: initial.settings,
          mapSettings: initial.mapSettings ?? null,
          seedLocked: initial.seedLocked ?? false,
        };
        setChanges(initial.seedChanges ?? []);
        setBuiltin('builtin' in initial && initial.builtin === true);
        setPack(detail?.pack ?? null);
        setForm(loaded);
        setSaved(loaded);
      } catch (err) {
        if (!cancelled) toastError((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [own, id]);

  const loadWorld = useCallback(async () => {
    if (!packId) return;
    setPlanets(null);
    setWorldError(null);
    try {
      setPlanets(toPlanets(await api.packWorldGen(packId)));
    } catch (err) {
      setWorldError((err as Error).message);
    }
  }, [packId]);

  // Planets come from the mods, so read them once the mods are here and again if they change.
  useEffect(() => {
    if (ready) void loadWorld();
  }, [loadWorld, ready, revision]);

  // Keeps the preview container waiting while this page is open.
  useEffect(() => {
    if (!packId) return;
    const viewer = newViewer();
    void api.openPreviewSession(packId, viewer).catch(() => {});
    const close = () => api.closePreviewSession(packId, viewer);
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
    };
  }, [packId]);

  if (!form || !saved || (own && !pack)) return <Loading />;

  const set = (patch: Partial<Form>) => setForm((f) => f && { ...f, ...patch });
  const live = isLive(pack);
  const locked = live || builtin;
  const editInDraft = async () => {
    try {
      const draft = await api.openDraft(packId);
      const same = draft.templates.find((preset) => !preset.builtin && preset.name === saved.name);
      if (same) onOpenPreset?.(draft.pack.id, same.id);
      else toastError(t('template_detail.this_world_gen_preset_was_renamed'));
    } catch (err) {
      toastError((err as Error).message);
    }
  };
  const dirty = !locked && !sameSettings(comparable(form), comparable(saved));

  const seedOk = !form.seedLocked || typeof form.settings.seed === 'number';

  const save = async (acceptChanges = false) => {
    setSaving(true);
    await run(async () => {
      const { seedLocked: lockSeed, ...rest } = form;
      const body = { ...rest, name: form.name.trim(), lockSeed };
      if (id) await api.updateMapGenTemplate(id, { ...body, acceptChanges });
      else await api.createMapGenTemplate({ ...body, modpackId: own ?? undefined });
      toastSuccess(t('template_detail.world_gen_preset_saved'));
      onBack();
    });
    setSaving(false);
  };

  return (
    <>
      <div className="save-bar">
        <BackButton onClick={() => (dirty ? setLeaving(true) : onBack())}><Trans i18nKey="template_detail.back_to_2" values={{ value: pack?.name ?? t('template_detail.world_gen_presets') }} /></BackButton>
        <TemplateState pack={pack} />
        <span className="grow" />
        {id && (
          <Button
            className={builtin ? 'primary' : undefined}
            disabled={dirty}
            title={dirty ? t('template_detail.save_the_world_gen_preset_first') : undefined}
            onClick={() => setCloning(true)}
          >
            {t('template_detail.clone')}
          </Button>
        )}
        {builtin ? null : live && pack ? (
          <Button variant="primary" onClick={() => void editInDraft()}>
            {pack.draftId ? t('template_detail.edit_in_the_draft') : t('template_detail.edit_in_a_draft')}
          </Button>
        ) : (
          <Button variant="primary" disabled={saving || !form.name.trim() || !seedOk} onClick={() => void save()}>
            {saving ? t('template_detail.saving') : t('template_detail.save_world_gen_preset')}
          </Button>
        )}
      </div>

      {id && saved?.name && <h1 className="page-title">{saved.name}</h1>}

      <div className="panel">
        <PanelHead title={id ? t('template_detail.details') : t('template_detail.new_world_gen_preset')} actions={<DocsLink page="worldGenPresets" />} />
        {builtin && <div className="small muted info-note">{t('template_detail.built_in_world_gen_preset_to')}</div>}
        {!own && !builtin && <div className="small muted info-note">{t('template_detail.a_custom_world_gen_preset_every')}</div>}
        <fieldset className="plain template-fields" disabled={locked}>
          <div>
            <label htmlFor="template-name">{t('template_detail.name')}</label>
            <input id="template-name" maxLength={100} value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div>
            <label htmlFor="template-description">{t('template_detail.description')}</label>
            <input
              id="template-description"
              maxLength={1000}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </div>
        </fieldset>
        {form.seedLocked && changes.length > 0 && (
          <Banner
            kind="warning"
            className="mt-12"
            actions={!locked && <Button size="small" disabled={saving || !seedOk} onClick={() => void save(true)}>
              {t('template_detail.save_and_accept_the_new_world')}
            </Button>}
          >
            <Trans i18nKey="template_detail.since_this_seed_was_set_these_2" values={{ value: changes.join('; ') }} />
          </Banner>
        )}
      </div>

      <PreviewWarning unsaved={unsavedPack} downloads={downloads} onRetry={() => void download()} />

      <div className="panel">
        <PanelHead
          title={t('template_detail.world_settings')}
          actions={!own && (
            <span className="row small items-center gap-8">
              <label className="m-0" htmlFor="preview-with">{t('template_detail.preview_with')}</label>
              <select className="w-auto" id="preview-with" value={packId} onChange={(e) => setPreviewWith(e.target.value)}>
                {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
            </span>
          )}
        />
        {worldError ? (
          <>
            <div className="small text-red pre-wrap mb-12">
              {worldError}
            </div>
            <Button onClick={() => void loadWorld()}>{t('template_detail.try_again')}</Button>
          </>
        ) : !planets ? (
          <div className="muted">
            {downloads && !ready ? t('template_detail.waiting_for_mods_to_download') : t('template_detail.loading_planets_and_settings')}
            {ready && <PreviewStarting factorio={downloads?.factorio} />}
          </div>
        ) : (
          <div className="mapgen-layout template-layout">
            <aside className="mapgen-preview">
              <PackPreviews
                packId={packId}
                readOnly={locked}
                planets={planets}
                settings={form.settings}
                ready={ready}
                revision={revision}
                seedLocked={form.seedLocked}
                onSeed={(seed) => setForm((f) => f && { ...f, settings: { ...f.settings, seed } })}
                onSeedLocked={(seedLocked) => set({ seedLocked })}
              />
            </aside>
            <fieldset className="plain" disabled={locked}>
            <MapGenEditor
              value={form.settings}
              planets={planets}
              showTemplates={false}
              onChange={(settings) => set({ settings })}
              editMapSettings
              mapSettings={form.mapSettings}
              onMapSettings={(mapSettings) => set({ mapSettings })}
            />
            </fieldset>
          </div>
        )}
      </div>

      {cloning && id && (
        <ClonePresetDialog
          id={id}
          name={saved.name}
          into={own ?? (previewWith || null)}
          onCancel={() => setCloning(false)}
          onCloned={(p, preset) => onOpenPreset?.(p, preset)}
        />
      )}
      {leaving && (
        <ConfirmDialog
          title={t('template_detail.leave_without_saving')}
          body={t('template_detail.your_changes_to_this_world_gen')}
          confirmLabel={t('template_detail.leave')}
          onCancel={() => setLeaving(false)}
          onConfirm={onBack}
        />
      )}
    </>
  );
}
