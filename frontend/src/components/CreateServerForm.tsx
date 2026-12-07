import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { DraftSource, DraftState, DraftTest, MapGenSettings, Modpack, ModpackMod, NewServerFlow, PackDownloads, Server } from '../types';
import { toastError, toastSuccess, run } from '../ui';
import { defaultWorld } from '../defaultPreset';
import { builtinStates, builtinTitle, isBuiltin } from '../builtinMods';
import { DraftTestPanel, newServerTest } from './DraftTestPanel';
import { ServerWorld } from './ServerWorld';
import { TemplateSelect } from './TemplateSelect';
import { TemplatePicker } from './TemplatePicker';
import { DnsNamePreview } from './DnsNamePreview';
import { ConfirmDialog } from './ConfirmDialog';
import { ServerConfigTab } from './ServerConfigTab';
import { SaveFileInput } from './SaveFileInput';
import { usePublishedTemplates } from '../publishedTemplates';
import { startNewServer } from './NewServerStart';
import { Button, BackButton } from './Button';
import { TabBar } from './PageHeader';
import { ModItem, ModList } from './ModItem';
import { Loading } from './Loading';
import { Checkbox } from './Checkbox';
import { OkMark } from './OkMark';
import { usePoll } from '../usePoll';
import { useLoad } from '../useLoad';
import { Panel } from './Panel';

type Step = 'template' | 'world' | 'details' | 'create' | 'upload' | 'review' | 'mods';

const STEPS: Record<NewServerFlow, Step[]> = {
  quick: ['create'],
  custom: ['template', 'world', 'details', 'create'],
  import: ['upload', 'review', 'mods', 'create'],
};
const STEP_LABEL: Record<Step, string> = {
  template: 'Template',
  world: 'World',
  details: 'Details and settings',
  create: 'Test and create',
  upload: 'Save',
  review: 'World',
  mods: 'Mods',
};
const FLOW_TITLE: Record<NewServerFlow, string> = {
  quick: 'Quick start',
  import: 'Bring a save',
  custom: 'New server',
};
const SOURCE_LABEL: Record<DraftSource, string> = { generate: 'New world', import: 'Map string', save: 'A save' };

/**
 * Making a new server, from a draft that saves as you go and survives restarts. The flow it was
 * started with decides the steps: a quick start is one page, an import and a custom server are a
 * few steps each. Create turns the draft into a real server.
 */
export function CreateServerForm({
  draftId,
  onClose,
  onBack,
  onCreated,
  dnsEnabled,
  baseDomain,
  onOpenDraft,
}: {
  draftId: string;
  onClose: () => void;
  /** Back to the first screen, with the ways to start. */
  onBack?: () => void;
  onCreated: (id: string) => void;
  dnsEnabled: boolean;
  baseDomain: string | null;
  /** Opens a template's page. */
  onOpenTemplate?: (id: string) => void;
  /** Opens another new-server draft. */
  onOpenDraft?: (id: string) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [flow, setFlow] = useState<NewServerFlow>('custom');
  const [step, setStep] = useState<Step>('create');
  const [source, setSource] = useState<DraftSource>('generate');

  const [name, setName] = useState('');
  const [subdomain, setSubdomain] = useState('');
  const [description, setDescription] = useState('');
  const [templateId, setTemplateId] = useState('');
  const published = usePublishedTemplates();
  const [choosing, setChoosing] = useState(false);
  const [mapGen, setMapGen] = useState<MapGenSettings | null>(null);
  const [mapSettings, setMapSettings] = useState<MapGenSettings | null>(null);
  const [mapGenEdited, setMapGenEdited] = useState(false);
  const [exchangeString, setExchangeString] = useState('');
  const [importDecoded, setImportDecoded] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [savedSaveName, setSavedSaveName] = useState<string | null>(null);
  const [saveInfo, setSaveInfo] = useState<{ gameVersion?: string; scenario?: string; mods?: { name: string; version: string }[] } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [worldTab, setWorldTab] = useState<DraftSource | null>(null);

  // Bringing a server from elsewhere.
  const [templateName, setTemplateName] = useState('');
  const [imported, setImported] = useState<Pick<DraftState, 'importTemplateId' | 'importDone' | 'importMissing' | 'importError'>>({});
  const [importing, setImporting] = useState(false);
  const [downloads, setDownloads] = useState<PackDownloads | null>(null);

  const [draftServer, setDraftServer] = useState<Server | null>(null);
  const [creating, setCreating] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [leavingSave, setLeavingSave] = useState<DraftSource | null>(null);
  const [startAfter, setStartAfter] = useState(false);
  const [test, setTest] = useState<DraftTest | null>(null);
  /** Goes up when the draft is saved, to see whether its test still fits. */
  const [savedRound, setSavedRound] = useState(0);
  const finalized = useRef(false);

  const hydrate = (state: DraftState) => {
    setImported({ importTemplateId: state.importTemplateId, importDone: state.importDone, importMissing: state.importMissing, importError: state.importError });
    if (state.templateId) setTemplateId(state.templateId);
  };

  useEffect(() => {
    let stopped = false;
    void (async () => {
      try {
        const { state } = await api.getDraft(draftId);
        if (stopped) return;
        const f = state.flow ?? 'custom';
        setFlow(f);
        setStep(STEPS[f].includes(state.step as Step) ? (state.step as Step) : STEPS[f][0]);
        setSource(state.source);
        setName(state.name ?? '');
        setSubdomain(state.subdomain ?? '');
        setDescription(state.description ?? '');
        if (state.mapGen) {
          setMapGen(state.mapGen);
          setMapGenEdited(true);
        }
        if (state.mapSettings) setMapSettings(state.mapSettings);
        if (state.exchangeString) setExchangeString(state.exchangeString);
        if (state.source === 'import' && state.exchangeString && state.mapGen) setImportDecoded(true);
        if (state.saveStaged && state.saveFileName) {
          setSavedSaveName(state.saveFileName);
          setTemplateName((n) => n || state.saveFileName!.replace(/\.zip$/i, ''));
        }
        if (state.saveGameVersion || state.saveMods) setSaveInfo({ gameVersion: state.saveGameVersion, scenario: state.saveScenario, mods: state.saveMods });
        hydrate(state);
        setLoaded(true);
      } catch (err) {
        toastError((err as Error).message);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [draftId]);

  const patch = useMemo<Partial<DraftState>>(
    () => ({
      name,
      subdomain,
      description,
      ...(source === 'generate' && mapGen ? { mapGen, mapSettings } : {}),
      ...(source === 'import'
        ? {
            exchangeString,
            ...(importDecoded && mapGen ? { mapGen } : {}),
            ...(importDecoded && mapSettings ? { mapSettings } : {}),
          }
        : {}),
    }),
    [name, subdomain, description, mapGen, mapSettings, exchangeString, importDecoded, source],
  );

  // Save as fields change.
  useEffect(() => {
    if (!loaded || finalized.current) return;
    const t = setTimeout(() => void api.updateDraft(draftId, patch).then(() => setSavedRound((n) => n + 1), () => {}), 600);
    return () => clearTimeout(t);
  }, [draftId, loaded, patch]);

  const goTo = (next: Step) => {
    setStep(next);
    void api.updateDraft(draftId, { step: next }).catch(() => {});
  };

  // The import's downloads, until they end.
  const importRunning = flow === 'import' && !!imported.importTemplateId && !imported.importDone;
  const watchImport = !!imported.importTemplateId && (importRunning || step === 'mods');
  usePoll(async () => {
    if (!watchImport) return;
    try {
      const [{ state }, d] = await Promise.all([api.getDraft(draftId), api.packDownloads(imported.importTemplateId!)]);
      hydrate(state);
      setDownloads(d);
    } catch {
      /* try again next time */
    }
  }, importRunning ? 2000 : null, [draftId, imported.importTemplateId, watchImport]);

  // The chosen template's mods, to show on the template step.
  const templateMods = useLoad(
    () => (step === 'template' && templateId && !choosing
      ? api.getModpack(templateId).then((d) => ({ id: templateId, mods: d.mods, baseGame: d.pack.baseGame }))
      : Promise.resolve(null)),
    [step, templateId, choosing],
    { onError: 'silent' },
  ).data;

  // Start the template's preview container as soon as it's chosen, so the world step's first
  // preview is quick. Reading its world settings starts it; it closes like any unused preview.
  useEffect(() => {
    if (flow !== 'custom' || !templateId || choosing) return;
    void api.packWorldGen(templateId).catch(() => {});
  }, [flow, templateId, choosing]);

  // The draft as a server, for its settings.
  const loadDraftServer = () => api.getServer(draftId).then((r) => setDraftServer(r.server), (err: Error) => toastError(err.message));
  useEffect(() => {
    if (step === 'details') void loadDraftServer();
  }, [step, templateId]); // eslint-disable-line react-hooks/exhaustive-deps

  const decodeString = async (text = exchangeString) => {
    if (!text.trim()) return;
    setDecoding(true);
    try {
      await api.updateDraft(draftId, { exchangeString: text });
      const r = await api.importExchangeString(draftId, text.trim());
      const decodedSettings = (r.mapSettings ?? null) as MapGenSettings | null;
      setMapGen(r.mapGen);
      setMapSettings(decodedSettings);
      setMapGenEdited(true);
      setImportDecoded(true);
      await api.updateDraft(draftId, { exchangeString: text, mapGen: r.mapGen, mapSettings: decodedSettings });
      toastSuccess('Decoded. Review and change it below.');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setDecoding(false);
    }
  };

  // From a save: pull its map exchange string, then it's a map-string world. The save isn't kept.
  const pullFromSave = async (f: File) => {
    setPulling(true);
    await run(async () => {
      const { exchangeString: text } = await api.exchangeFromSave(draftId, f);
      if (source !== 'import') await switchSource('import');
      setExchangeString(text);
      setWorldTab('import');
      toastSuccess(`Pulled the map exchange string from “${f.name}”`);
      await decodeString(text);
    });
    setPulling(false);
  };

  const uploadSave = async (f: File) => {
    setUploading(true);
    await run(async () => {
      const { saveName, gameVersion, mods } = await api.uploadDraftSave(draftId, f);
      setSavedSaveName(saveName);
      setTemplateName((n) => n || saveName.replace(/\.zip$/i, ''));
      setSaveInfo(gameVersion || mods ? { gameVersion, mods } : null);
      toastSuccess(`Uploaded “${saveName}”`);
    });
    setUploading(false);
  };

  const switchSource = async (next: DraftSource) => {
    setLeavingSave(null);
    await run(async () => {
      await api.updateDraft(draftId, { source: next });
      setSource(next);
      if (next !== 'save') {
        setSavedSaveName(null);
        setSaveInfo(null);
      }
      if (next === 'import') setImportDecoded(false);
      setMapGenEdited(false);
      setMapGen(null);
    });
  };

  const chooseTemplate = async (id: string) => {
    if (!id) return;
    const before = templateId;
    setTemplateId(id);
    setChoosing(true);
    try {
      await api.setDraftTemplate(draftId, id);
    } catch (err) {
      setTemplateId(before);
      toastError((err as Error).message);
    } finally {
      setChoosing(false);
    }
  };

  const startImport = async () => {
    if (imported.importTemplateId) return goTo('mods');
    setImporting(true);
    try {
      await api.updateDraft(draftId, patch);
      const { templateId: made } = await api.importDraft(draftId, templateName.trim());
      setImported({ importTemplateId: made, importDone: false, importMissing: [] });
      goTo('mods');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const discard = async () => {
    setDiscarding(false);
    await api.discardDraft(draftId).catch(() => {});
    // A template made only for this import goes with it.
    if (flow === 'import' && imported.importTemplateId) await api.deleteModpack(imported.importTemplateId).catch(() => {});
    onClose();
  };

  const create = async () => {
    setCreating(true);
    await run(async () => {
      await api.updateDraft(draftId, patch); // the latest field values first
      const { server } = await api.finalizeDraft(draftId, startAfter);
      finalized.current = true;
      toastSuccess(`Created "${server.name}"`);
      onCreated(server.id);
    });
    setCreating(false);
  };

  const latestPatch = useRef(patch);
  latestPatch.current = patch;
  const testSource = useMemo(
    () => newServerTest((id) => api.updateDraft(id, latestPatch.current), source !== 'save'),
    [source],
  );

  // The default preset, until something is changed by hand.
  useEffect(() => {
    if (!templateId || source !== 'generate' || mapGenEdited) return;
    let stopped = false;
    defaultWorld(templateId).then(
      (w) => {
        if (stopped) return;
        setMapGen(w.settings);
        setMapSettings(w.mapSettings);
      },
      (err: Error) => !stopped && toastError(err.message),
    );
    return () => {
      stopped = true;
    };
  }, [templateId, source, mapGenEdited]);

  // A draft made when a save could be the world shows the Map string tab, where a save's string is read.
  const shownWorldTab: 'generate' | 'import' = worldTab === 'generate' || worldTab === 'import' ? worldTab : source === 'save' ? 'import' : source;
  const worldReady = source === 'generate' ? !!mapGen : source === 'import' ? importDecoded : !!savedSaveName;
  const importReady = flow !== 'import' || (!!imported.importDone && !imported.importError);
  const finalizeReady = !!templateId && !choosing && worldReady && importReady;
  const canCreate = finalizeReady && name.trim().length > 0;
  const testing = test?.state === 'running';
  const tested = test?.state === 'passed' && test.current === true;

  const steps = STEPS[flow];
  const at = steps.indexOf(step);
  const ready: Record<Step, boolean> = {
    template: !!templateId && !choosing,
    world: worldReady,
    details: name.trim().length > 0,
    create: true,
    upload: !!savedSaveName && !uploading,
    review: templateName.trim().length > 0 && !importing,
    mods: importReady,
  };
  // A step can be opened once every step before it is done.
  const reachable = (i: number) => steps.slice(0, i).every((s) => ready[s]);
  const templateOf = (id: string) => published?.templates.find((t) => t.id === id);

  if (!loaded) return <Loading />;

  const nameFields = (
    <div className="new-server-fields">
      <div>
        <label htmlFor="new-name">Name *</label>
        <input id="new-name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
      </div>
      {dnsEnabled && (
        <div>
          <label htmlFor="new-subdomain">Subdomain</label>
          <input
            id="new-subdomain"
            value={subdomain}
            onChange={(e) => setSubdomain(e.target.value.toLowerCase())}
            placeholder="factory1"
            title="Lowercase letters, numbers and hyphens. Leave empty for no DNS record."
          />
          <DnsNamePreview subdomain={subdomain} baseDomain={baseDomain} enabled={dnsEnabled} />
        </div>
      )}
      <div className="new-server-description">
        <label htmlFor="new-description">Description</label>
        <input id="new-description" maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
    </div>
  );

  const worldEditor = mapGen && templateId && !choosing ? (
    <ServerWorld
      templateId={templateId}
      value={mapGen}
      mapSettings={mapSettings}
      onChange={(v) => {
        setMapGen(v);
        setMapGenEdited(true);
      }}
      onSeed={(seed) => setMapGen((g) => g && { ...g, seed })}
      onMapSettings={(v) => {
        setMapSettings(v);
        setMapGenEdited(true);
      }}
    />
  ) : (
    <div className="small muted">{choosing ? 'Getting the template ready…' : 'Loading the default World Gen Preset…'}</div>
  );

  const saveUpload = (
    <>
      <SaveFileInput
        id="new-save"
        busy={uploading}
        onFile={(f) => void uploadSave(f)}
        status={uploading ? 'Uploading…' : savedSaveName ? <span className="text-green"><OkMark ok /> Uploaded “{savedSaveName}”</span> : 'A Factorio save from your old server or your own computer.'}
      />
    </>
  );

  const stepBody: Record<Step, JSX.Element> = {
    template: (
      <Panel title="Template">
        <div className="small muted info-note mb-12">It decides the mods, the Factorio version and the starting settings.</div>
        <TemplatePicker value={templateId} busy={choosing} onChange={(id) => void chooseTemplate(id)} />
        {templateId && (
          <TemplateMods
            key={templateId}
            name={templateOf(templateId)?.name}
            tag={templateOf(templateId)?.factorioTag}
            mods={templateMods?.id === templateId && !choosing ? templateMods.mods : null}
            baseGame={templateMods?.id === templateId ? templateMods.baseGame : null}
          />
        )}
      </Panel>
    ),
    world: (
      <Panel title="World">
        <TabBar
          label="Where the world settings come from"
          current={shownWorldTab}
          tabs={(['generate', 'import'] as const).map((t) => [t, SOURCE_LABEL[t]] as const)}
          onChange={(t) => {
            if (t === shownWorldTab) return;
            setWorldTab(t);
            if (t === source) return;
            if (source === 'save' && savedSaveName) setLeavingSave(t);
            else void switchSource(t);
          }}
        />
        {shownWorldTab === 'generate' && worldEditor}
        {shownWorldTab === 'import' && (
          <>
            <label htmlFor="new-exchange">Map exchange string</label>
            <textarea
              id="new-exchange"
              className="mono"
              rows={4}
              value={exchangeString}
              onChange={(e) => {
                setExchangeString(e.target.value);
                setImportDecoded(false);
              }}
              placeholder=">>>eNpj..."
            />
            <div className="row mt-8 items-center gap-12">
              <Button disabled={decoding || !exchangeString.trim()} onClick={() => void decodeString()}>
                {decoding ? 'Decoding…' : importDecoded ? 'Decode again' : 'Decode and preview'}
              </Button>
              {importDecoded && <span className="small text-green"><OkMark ok /> Decoded</span>}
            </div>
            <section className="new-server-from-save" aria-labelledby="new-from-save">
              <h3 id="new-from-save">From a save</h3>
              <div className="small muted info-note mb-12">
                Reads a save&apos;s map exchange string into the box above, so this server starts a new world with that
                save&apos;s settings and seed. The save itself isn&apos;t used or kept. To use the save and its mods, start a
                new draft with the Bring a save option.
              </div>
              {onOpenDraft && (
                <Button className="mb-12"
                  size="small"
                 
                  disabled={pulling}
                  onClick={() => {
                    // This draft stays on the dashboard to come back to.
                    startNewServer('import', null).then(onOpenDraft, (err: Error) => toastError(err.message));
                  }}
                >
                  Bring a save instead
                </Button>
              )}
              <SaveFileInput
                id="new-settings-save"
                busy={pulling}
                onFile={(f) => void pullFromSave(f)}
                status={pulling ? 'Pulling the map exchange string…' : 'It loads a copy for a moment with this template\'s mods.'}
              />
            </section>
            {importDecoded && <div className="mt-16">{worldEditor}</div>}
          </>
        )}
      </Panel>
    ),
    details: (
      <>
        <Panel title="Details">
          {nameFields}
        </Panel>
        {draftServer && (
          <ServerConfigTab key={draftServer.id} server={draftServer} autoSave onChanged={() => void loadDraftServer()} />
        )}
      </>
    ),
    upload: (
      <Panel title="Save">
        {saveUpload}
      </Panel>
    ),
    review: (
      <Panel title="World">
        <dl className="new-server-review">
          <dt>Save</dt>
          <dd>{savedSaveName}</dd>
          {saveInfo?.scenario && (<><dt>Scenario</dt><dd>{saveInfo.scenario}</dd></>)}
          <dt>Last saved in</dt>
          <dd>{saveInfo?.gameVersion ? `Factorio ${saveInfo.gameVersion}` : 'Unknown'}</dd>
          <dt>Mods it uses</dt>
          <dd>{saveInfo?.mods ? `${saveInfo.mods.filter((m) => !isBuiltin(m.name)).length} besides the game's own` : 'Unknown'}</dd>
        </dl>
        <label htmlFor="new-template-name">Name of the new template *</label>
        <input
          id="new-template-name"
          value={templateName}
          disabled={!!imported.importTemplateId}
          onChange={(e) => setTemplateName(e.target.value)}
        />
        <div className="small muted info-note">
          {imported.importTemplateId
            ? 'The template is made.'
            : 'A new Server Template is made from this save, on Stable unless the save is newer than Stable. Its mods download next.'}
        </div>
      </Panel>
    ),
    mods: (
      <Panel title="Mods">
        {imported.importError ? (
          <div className="pack-warning" role="alert">The template couldn&apos;t be set up: {imported.importError}</div>
        ) : (
          <>
            <div className="small muted info-note mb-12">
              {imported.importDone ? 'Downloads finished.' : 'Downloading this save\'s mods from the mod portal…'}
            </div>
            {downloads && (
              <ModList label="This save's mods">
                {downloads.mods.filter((m) => m.state !== 'included' && m.state !== 'disabled').map((m) => (
                  <ModItem
                    key={m.name}
                    name={m.name}
                    tag="stable"
                    version={m.version ?? null}
                    after={
                      <span className={`small ${m.state === 'downloaded' ? 'test-passed' : m.state === 'failed' || m.state === 'missing' ? 'mod-failed' : 'muted'}`}>
                        {m.state === 'downloaded' ? 'Downloaded' : m.state === 'failed' || m.state === 'missing' ? 'not found' : 'downloading…'}
                      </span>
                    }
                  />
                ))}
                {(imported.importMissing ?? []).filter((n) => !downloads.mods.some((m) => m.name === n)).map((n) => (
                  <ModItem key={n} name={n} tag="stable" after={<span className="small mod-failed">not found</span>} />
                ))}
              </ModList>
            )}
            {downloads && downloads.mods.every((m) => m.state === 'included' || m.state === 'disabled') && (imported.importMissing ?? []).length === 0 && imported.importDone && (
              <div className="small muted">This save uses no mods beyond the game&apos;s own.</div>
            )}
            {imported.importDone && (imported.importMissing ?? []).length > 0 && (
              <div className="pack-warning mt-12" role="alert">
                {imported.importMissing!.length} mod{imported.importMissing!.length === 1 ? '' : 's'} couldn&apos;t be found on the mod
                portal: {imported.importMissing!.join(', ')}. The server may not load this save without {imported.importMissing!.length === 1 ? 'it' : 'them'}.
              </div>
            )}
          </>
        )}
      </Panel>
    ),
    create: (
      <>
        {flow !== 'custom' && (
          <Panel title={flow === 'quick' ? 'Your server' : 'Details'}>
            {nameFields}
            {flow === 'quick' && (
              <div className="new-server-fields mt-8">
                <div>
                  <TemplateSelect value={templateId} busy={choosing} onChange={(id) => id !== templateId && void chooseTemplate(id)} />
                </div>
                <div>
                  <label>World</label>
                  <div className="small muted info-note">A new world with the default World Gen Preset.</div>
                </div>
              </div>
            )}
            {flow === 'quick' && (
              <Button className="mt-12"
                variant="ghost" size="small"
               
                onClick={() => {
                  setFlow('custom');
                  setStep('template');
                  void api.updateDraft(draftId, { flow: 'custom', step: 'template' }).catch(() => {});
                }}
              >
                Customize every step instead
              </Button>
            )}
          </Panel>
        )}
        <Panel title="Test and create">
          <DraftTestPanel
            key={draftId}
            id={draftId}
            source={testSource}
            blocked={finalizeReady ? null : 'Finish the steps before this one first.'}
            reloadKey={`${templateId} ${savedRound} ${savedSaveName}`}
            onTest={setTest}
          />
          <div className="new-server-actions">
            <Checkbox checked={startAfter} onChange={setStartAfter} label="Start server after creating" />
            <div className="row">
              {!tested && (
                <Button variant="ghost" disabled={creating || testing || !canCreate} onClick={() => void create()}>
                  Create without testing
                </Button>
              )}
              <Button variant="primary" disabled={creating || !tested || !canCreate} onClick={() => void create()}>
                {creating ? 'Creating…' : 'Create server'}
              </Button>
            </div>
          </div>
          <div className="small muted info-note new-server-note">
            {!name.trim() ? 'Add a name before creating this server.' : 'Saved as you go. Close this page to finish later.'}
          </div>
        </Panel>
      </>
    ),
  };

  const summary: [string, string][] = [
    ['Template', flow === 'import' ? (templateOf(templateId)?.name ?? (templateName || '—')) : (templateOf(templateId)?.name ?? '—')],
    ['World', source === 'save' ? (savedSaveName ?? 'A save, not uploaded yet') : source === 'import' ? (importDecoded ? 'From a map string' : 'Map string, not decoded yet') : mapGenEdited ? 'New world, your settings' : 'New world, default World Gen Preset'],
    ['Name', name.trim() || '—'],
    ...(dnsEnabled ? [['Subdomain', subdomain.trim() || 'none']] as [string, string][] : []),
  ];

  return (
    <>
      <div className="save-bar">
        <BackButton onClick={onBack ?? onClose}>{onBack ? 'Back to the start' : 'Back to Servers'}</BackButton>
        <span className="grow" />
        <Button variant="danger-ghost" onClick={() => setDiscarding(true)}>Discard</Button>
      </div>
      <h1 className="page-title">{FLOW_TITLE[flow]}</h1>

      {steps.length > 1 && (
        <nav className="new-server-steps" aria-label="Steps">
          {steps.map((s, i) => (
            <Button
              key={s}
              type="button"
              className={`new-server-step ${s === step ? 'active' : ''} ${i < at ? 'done' : ''}`}
              aria-current={s === step ? 'step' : undefined}
              disabled={!reachable(i) || (flow === 'import' && i > steps.indexOf('review') && !imported.importTemplateId)}
              onClick={() => goTo(s)}
            >
              <span className="new-server-step-n">{i + 1}</span> {STEP_LABEL[s]}
            </Button>
          ))}
        </nav>
      )}

      <div className={steps.length > 1 ? 'new-server-layout' : undefined}>
        <div>
          {stepBody[step]}
          {steps.length > 1 && (
            <div className="row new-server-nav">
              {at > 0 && <Button onClick={() => goTo(steps[at - 1])}>Back</Button>}
              <span className="grow" />
              {step === 'review' ? (
                <Button variant="primary" disabled={!ready.review} onClick={() => void startImport()}>
                  {importing ? 'Making the template…' : imported.importTemplateId ? 'Next' : 'Make the template and get its mods'}
                </Button>
              ) : at < steps.length - 1 ? (
                <Button variant="primary" disabled={!ready[step]} onClick={() => goTo(steps[at + 1])}>Next</Button>
              ) : null}
            </div>
          )}
        </div>
        {steps.length > 1 && (
          <aside className="panel new-server-summary" aria-label="Summary">
            <h2>Summary</h2>
            <dl className="new-server-review">
              {summary.map(([k, v]) => (<Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>))}
            </dl>
          </aside>
        )}
      </div>

      {discarding && (
        <ConfirmDialog
          title="Discard this new server?"
          body={'Everything you set up for it is deleted.' + (flow === 'import' && imported.importTemplateId ? ' The template made from its save is deleted too.' : '')}
          confirmLabel="Discard"
          onCancel={() => setDiscarding(false)}
          onConfirm={() => void discard()}
        />
      )}
      {leavingSave && (
        <ConfirmDialog
          title="Remove the uploaded save?"
          body="The world will come from the new choice instead, and the uploaded save is deleted."
          confirmLabel="Remove it"
          onCancel={() => setLeavingSave(null)}
          onConfirm={() => void switchSource(leavingSave)}
        />
      )}
    </>
  );
}

/** A template's mods, with their versions, so it's clear what a server on it gets. */
/**
 * A template's mods, to review before making a server with it: those from the mod portal (the
 * default tab), and the game's own built-in mods, each on or off, as the template's page shows them.
 */
function TemplateMods({ name, tag, mods, baseGame }: { name?: string; tag?: string; mods: ModpackMod[] | null; baseGame: Modpack['baseGame'] | null }) {
  const version = tag || 'stable';
  const game = useLoad(() => api.builtinMods(version), [version], { onError: 'silent' }).data;
  const builtins = game?.mods ?? null;
  const shown = mods?.filter((m) => m.enabled && !isBuiltin(m.name)).sort((a, b) => a.name.localeCompare(b.name));
  const states = builtins && mods && baseGame ? builtinStates(builtins, baseGame, mods) : null;
  const builtinList = builtins?.filter((m) => m.name !== 'base') ?? [];
  const on = states ? builtinList.filter((m) => states.get(m.name)).length : null;
  const [picked, setPicked] = useState<'mods' | 'builtin' | null>(null);
  // Mods from the portal first, unless the template has none.
  const tab = picked ?? (shown && shown.length === 0 ? 'builtin' : 'mods');
  return (
    <section className="new-server-template-mods" aria-labelledby="new-template-mods">
      <h3 id="new-template-mods">{name ? `Mods in ${name}` : 'Mods'}</h3>
      <TabBar
        sub
        label="Template mod sections"
        current={tab}
        onChange={setPicked}
        tabs={[
          ['mods', shown ? `Mods (${shown.length})` : 'Mods'],
          ['builtin', on !== null ? `Built-in Mods (${on})` : 'Built-in Mods'],
        ]}
      />
      {tab === 'mods' ? (
        !shown ? (
          <div className="small muted">Loading its mods…</div>
        ) : shown.length === 0 ? (
          <div className="small muted">No mods from the mod portal: only the game&apos;s own (see Built-in Mods).</div>
        ) : (
          <ModList label={`Mods in ${name ?? 'the template'}`}>
            {shown.map((m) => (
              <ModItem key={m.name} name={m.name} tag={version} version={m.version} />
            ))}
          </ModList>
        )
      ) : !states ? (
        <div className="small muted">Loading the built-in mods…</div>
      ) : (
        <ModList label={`Built-in mods in ${name ?? 'the template'}`}>
          {builtinList.map((m) => (
            <ModItem key={m.name} name={m.name} title={builtinTitle(m.name)} tag={version} version={game?.gameVersion ?? null} included
              after={<span className="small muted">{states.get(m.name) ? 'On' : 'Off'}</span>} />
          ))}
        </ModList>
      )}
    </section>
  );
}
