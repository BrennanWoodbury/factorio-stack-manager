import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { MapGenSettings, Modpack, PackWorldGen } from '../types';
import { toastError, toastSuccess } from '../ui';
import { ClonePresetDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { MapGenEditor, prettify, sameSettings, type Planet } from './MapGenEditor';
import { isLive, TemplateState } from './TemplateState';
import { PackPreviews } from './PackPreviews';
import { PreviewStarting } from './PreviewStarting';
import { PreviewWarning } from './PackDownloads';
import { usePackDownloads } from '../usePackDownloads';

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
      const usable = r.modpacks.filter((t) => t.published !== false);
      setTemplates(usable);
      setPreviewWith((p) => p ?? (usable.find((t) => t.name === 'Space Age (Stable)') ?? usable[0])?.id ?? null);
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

  if (!form || !saved || (own && !pack)) return <div className="muted">Loading…</div>;

  const set = (patch: Partial<Form>) => setForm((f) => f && { ...f, ...patch });
  const live = isLive(pack);
  const locked = live || builtin;
  const editInDraft = async () => {
    try {
      const draft = await api.openDraft(packId);
      const same = draft.templates.find((t) => !t.builtin && t.name === saved.name);
      if (same) onOpenPreset?.(draft.pack.id, same.id);
      else toastError('This World Gen Preset was renamed or removed in the draft. Open the draft to find it.');
    } catch (err) {
      toastError((err as Error).message);
    }
  };
  const dirty = !locked && !sameSettings(comparable(form), comparable(saved));

  const seedOk = !form.seedLocked || typeof form.settings.seed === 'number';

  const save = async (acceptChanges = false) => {
    setSaving(true);
    try {
      const { seedLocked: lockSeed, ...rest } = form;
      const body = { ...rest, name: form.name.trim(), lockSeed };
      if (id) await api.updateMapGenTemplate(id, { ...body, acceptChanges });
      else await api.createMapGenTemplate({ ...body, modpackId: own ?? undefined });
      toastSuccess('World Gen Preset saved');
      onBack();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="save-bar">
        <button className="ghost" onClick={() => (dirty ? setLeaving(true) : onBack())}>
          ← Back to {pack?.name ?? 'World Gen Presets'}
        </button>
        <TemplateState pack={pack} />
        <span className="grow" />
        {id && (
          <button
            className={builtin ? 'primary' : undefined}
            disabled={dirty}
            title={dirty ? 'Save the World Gen Preset first' : undefined}
            onClick={() => setCloning(true)}
          >
            Clone
          </button>
        )}
        {builtin ? null : live && pack ? (
          <button className="primary" onClick={() => void editInDraft()}>
            {pack.draftId ? 'Edit in the draft' : 'Edit in a draft'}
          </button>
        ) : (
          <button className="primary" disabled={saving || !form.name.trim() || !seedOk} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save World Gen Preset'}
          </button>
        )}
      </div>

      {id && saved?.name && <h1 className="page-title">{saved.name}</h1>}

      <div className="panel">
        <div className="spread">
          <h2 style={{ margin: 0 }}>{id ? 'Details' : 'New World Gen Preset'}</h2>
        </div>
        {builtin && <div className="small muted info-note">Built-in World Gen Preset. To change it, clone it and edit the copy.</div>}
        {!own && !builtin && <div className="small muted info-note">A custom World Gen Preset. Every Server Template can use it, and changes are saved straight away, with no draft.</div>}
        <fieldset className="plain template-fields" disabled={locked}>
          <div>
            <label htmlFor="template-name">Name *</label>
            <input id="template-name" maxLength={100} value={form.name} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div>
            <label htmlFor="template-description">Description</label>
            <input
              id="template-description"
              maxLength={1000}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </div>
        </fieldset>
        {form.seedLocked && changes.length > 0 && (
          <div className="pack-warning" style={{ marginTop: 12 }}>
            <div>
              Since this seed was set, these changed: {changes.join('; ')}. The same seed may make a different world now.
            </div>
            {!locked && <button className="small" disabled={saving || !seedOk} onClick={() => void save(true)}>
              Save and accept the new world
            </button>}
          </div>
        )}
      </div>

      <PreviewWarning unsaved={unsavedPack} downloads={downloads} onRetry={() => void download()} />

      <div className="panel">
        <div className="spread">
          <h2>World settings</h2>
          {!own && (
            <span className="row small" style={{ alignItems: 'center', gap: 8 }}>
              <label htmlFor="preview-with" style={{ margin: 0 }}>Preview with</label>
              <select id="preview-with" value={packId} onChange={(e) => setPreviewWith(e.target.value)} style={{ width: 'auto' }}>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </span>
          )}
        </div>
        {worldError ? (
          <>
            <div className="small" style={{ color: 'var(--red)', whiteSpace: 'pre-wrap', marginBottom: 10 }}>
              {worldError}
            </div>
            <button onClick={() => void loadWorld()}>Try again</button>
          </>
        ) : !planets ? (
          <div className="muted">
            {downloads && !ready ? 'Waiting for mods to download…' : 'Loading planets and settings…'}
            {ready && <PreviewStarting />}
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
          title="Leave without saving?"
          body="Your changes to this World Gen Preset will be lost."
          confirmLabel="Leave"
          onCancel={() => setLeaving(false)}
          onConfirm={onBack}
        />
      )}
    </>
  );
}
