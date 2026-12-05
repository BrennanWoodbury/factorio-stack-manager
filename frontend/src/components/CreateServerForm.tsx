import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { DraftSource, DraftState, DraftTest, MapGenSettings, ModpackMod, NewServerFlow, PackDownloads, Server } from '../types';
import { toastError, toastSuccess } from '../ui';
import { defaultWorld } from '../defaultPreset';
import { isBuiltin } from '../builtinMods';
import { DraftTestPanel, type TestSource } from './DraftTestPanel';
import { ServerWorld } from './ServerWorld';
import { TemplateSelect } from './TemplateSelect';
import { TemplatePicker } from './TemplatePicker';
import { DnsNamePreview } from './DnsNamePreview';
import { ConfirmDialog } from './ConfirmDialog';
import { ServerConfigTab } from './ServerConfigTab';
import { SaveFileInput } from './SaveFileInput';
import { usePublishedTemplates } from '../publishedTemplates';
import { startNewServer } from './NewServerStart';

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
  useEffect(() => {
    if (!imported.importTemplateId || (!importRunning && step !== 'mods')) return;
    let stopped = false;
    const poll = async () => {
      try {
        const [{ state }, d] = await Promise.all([api.getDraft(draftId), api.packDownloads(imported.importTemplateId!)]);
        if (stopped) return;
        hydrate(state);
        setDownloads(d);
      } catch {
        /* try again next time */
      }
    };
    void poll();
    const t = importRunning ? setInterval(() => void poll(), 2000) : undefined;
    return () => {
      stopped = true;
      if (t) clearInterval(t);
    };
  }, [draftId, imported.importTemplateId, importRunning, step]);

  // The chosen template's mods, to show on the template step.
  const [templateMods, setTemplateMods] = useState<{ id: string; mods: ModpackMod[] } | null>(null);
  useEffect(() => {
    if (step !== 'template' || !templateId || choosing) return;
    let stopped = false;
    api.getModpack(templateId).then(
      (d) => !stopped && setTemplateMods({ id: templateId, mods: d.mods }),
      () => !stopped && setTemplateMods(null),
    );
    return () => {
      stopped = true;
    };
  }, [step, templateId, choosing]);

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
    try {
      const { exchangeString: text } = await api.exchangeFromSave(draftId, f);
      if (source !== 'import') await switchSource('import');
      setExchangeString(text);
      setWorldTab('import');
      toastSuccess(`Pulled the map exchange string from “${f.name}”`);
      await decodeString(text);
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setPulling(false);
    }
  };

  const uploadSave = async (f: File) => {
    setUploading(true);
    try {
      const { saveName, gameVersion, mods } = await api.uploadDraftSave(draftId, f);
      setSavedSaveName(saveName);
      setTemplateName((n) => n || saveName.replace(/\.zip$/i, ''));
      setSaveInfo(gameVersion || mods ? { gameVersion, mods } : null);
      toastSuccess(`Uploaded “${saveName}”`);
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const switchSource = async (next: DraftSource) => {
    setLeavingSave(null);
    try {
      await api.updateDraft(draftId, { source: next });
      setSource(next);
      if (next !== 'save') {
        setSavedSaveName(null);
        setSaveInfo(null);
      }
      if (next === 'import') setImportDecoded(false);
      setMapGenEdited(false);
      setMapGen(null);
    } catch (err) {
      toastError((err as Error).message);
    }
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
    try {
      await api.updateDraft(draftId, patch); // the latest field values first
      const { server } = await api.finalizeDraft(draftId, startAfter);
      finalized.current = true;
      toastSuccess(`Created "${server.name}"`);
      onCreated(server.id);
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const latestPatch = useRef(patch);
  latestPatch.current = patch;
  const testSource = useMemo<TestSource>(
    () => ({
      get: (id) => api.newServerTest(id),
      start: async (id) => {
        await api.updateDraft(id, latestPatch.current); // what is on screen is what gets tested
        return api.startNewServerTest(id);
      },
      approve: (id) => api.approveNewServerTest(id),
      stop: (id) => api.stopNewServerTest(id),
      label: 'Server test',
      button: 'Test server',
      notes: [
        "Starts a temporary server with this world and the template's mods.",
        'Check the log for any problems, then click Looks good.',
        ...(source === 'save' ? [] : ['The tested world becomes the world of your new server.']),
      ],
      changed: 'Something changed after this test. Run it again.',
    }),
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

  if (!loaded) return <div className="muted">Loading…</div>;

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
        status={uploading ? 'Uploading…' : savedSaveName ? <span style={{ color: 'var(--green)' }}>Uploaded “{savedSaveName}” ✓</span> : 'A Factorio save from your old server or your own computer.'}
      />
    </>
  );

  const stepBody: Record<Step, JSX.Element> = {
    template: (
      <div className="panel">
        <h2>Template</h2>
        <div className="small muted info-note" style={{ marginBottom: 12 }}>It decides the mods, the Factorio version and the starting settings.</div>
        <TemplatePicker value={templateId} busy={choosing} onChange={(id) => void chooseTemplate(id)} />
        {templateId && <TemplateMods name={templateOf(templateId)?.name} mods={templateMods?.id === templateId && !choosing ? templateMods.mods : null} />}
      </div>
    ),
    world: (
      <div className="panel">
        <h2>World</h2>
        <nav className="tabs server-tabs" aria-label="Where the world settings come from">
          {(['generate', 'import'] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={`tab ${shownWorldTab === t ? 'active' : ''}`}
              aria-current={shownWorldTab === t ? 'page' : undefined}
              onClick={() => {
                if (t === shownWorldTab) return;
                setWorldTab(t);
                if (t === source) return;
                if (source === 'save' && savedSaveName) setLeavingSave(t);
                else void switchSource(t);
              }}
            >
              {SOURCE_LABEL[t]}
            </button>
          ))}
        </nav>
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
            <div className="row" style={{ marginTop: 8, alignItems: 'center', gap: 10 }}>
              <button disabled={decoding || !exchangeString.trim()} onClick={() => void decodeString()}>
                {decoding ? 'Decoding…' : importDecoded ? 'Decode again' : 'Decode and preview'}
              </button>
              {importDecoded && <span className="small" style={{ color: 'var(--green)' }}>Decoded ✓</span>}
            </div>
            <section className="new-server-from-save" aria-labelledby="new-from-save">
              <h3 id="new-from-save">From a save</h3>
              <div className="small muted info-note" style={{ marginBottom: 10 }}>
                Reads a save&apos;s map exchange string into the box above, so this server starts a new world with that
                save&apos;s settings and seed. The save itself isn&apos;t used or kept. To use the save and its mods, start a
                new draft with the Bring a save option.
              </div>
              {onOpenDraft && (
                <button
                  className="small"
                  style={{ marginBottom: 12 }}
                  disabled={pulling}
                  onClick={() => {
                    // This draft stays on the dashboard to come back to.
                    startNewServer('import', null).then(onOpenDraft, (err: Error) => toastError(err.message));
                  }}
                >
                  Bring a save instead
                </button>
              )}
              <SaveFileInput
                id="new-settings-save"
                busy={pulling}
                onFile={(f) => void pullFromSave(f)}
                status={pulling ? 'Pulling the map exchange string…' : 'It loads a copy for a moment with this template\'s mods.'}
              />
            </section>
            {importDecoded && <div style={{ marginTop: 14 }}>{worldEditor}</div>}
          </>
        )}
      </div>
    ),
    details: (
      <>
        <div className="panel">
          <h2>Details</h2>
          {nameFields}
        </div>
        {draftServer && (
          <ServerConfigTab key={draftServer.id} server={draftServer} autoSave onChanged={() => void loadDraftServer()} />
        )}
      </>
    ),
    upload: (
      <div className="panel">
        <h2>Save</h2>
        {saveUpload}
      </div>
    ),
    review: (
      <div className="panel">
        <h2>World</h2>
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
      </div>
    ),
    mods: (
      <div className="panel">
        <h2>Mods</h2>
        {imported.importError ? (
          <div className="pack-warning" role="alert">The template couldn&apos;t be set up: {imported.importError}</div>
        ) : (
          <>
            <div className="small muted info-note" style={{ marginBottom: 10 }}>
              {imported.importDone ? 'Downloads finished.' : 'Downloading this save\'s mods from the mod portal…'}
            </div>
            {downloads && (
              <ul className="new-server-mods">
                {downloads.mods.filter((m) => m.state !== 'included' && m.state !== 'disabled').map((m) => (
                  <li key={m.name}>
                    <span className="mono">{m.name}</span>
                    <span className={`small ${m.state === 'downloaded' ? 'test-passed' : m.state === 'failed' || m.state === 'missing' ? 'mod-failed' : 'muted'}`}>
                      {m.state === 'downloaded' ? `${m.version} ✓` : m.state === 'failed' || m.state === 'missing' ? 'not found' : 'downloading…'}
                    </span>
                  </li>
                ))}
                {(imported.importMissing ?? []).filter((n) => !downloads.mods.some((m) => m.name === n)).map((n) => (
                  <li key={n}><span className="mono">{n}</span><span className="small mod-failed">not found</span></li>
                ))}
              </ul>
            )}
            {downloads && downloads.mods.every((m) => m.state === 'included' || m.state === 'disabled') && (imported.importMissing ?? []).length === 0 && imported.importDone && (
              <div className="small muted">This save uses no mods beyond the game&apos;s own.</div>
            )}
            {imported.importDone && (imported.importMissing ?? []).length > 0 && (
              <div className="pack-warning" style={{ marginTop: 10 }} role="alert">
                {imported.importMissing!.length} mod{imported.importMissing!.length === 1 ? '' : 's'} couldn&apos;t be found on the mod
                portal: {imported.importMissing!.join(', ')}. The server may not load this save without {imported.importMissing!.length === 1 ? 'it' : 'them'}.
              </div>
            )}
          </>
        )}
      </div>
    ),
    create: (
      <>
        {flow !== 'custom' && (
          <div className="panel">
            <h2>{flow === 'quick' ? 'Your server' : 'Details'}</h2>
            {nameFields}
            {flow === 'quick' && (
              <div className="new-server-fields" style={{ marginTop: 8 }}>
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
              <button
                className="ghost small"
                style={{ marginTop: 10 }}
                onClick={() => {
                  setFlow('custom');
                  setStep('template');
                  void api.updateDraft(draftId, { flow: 'custom', step: 'template' }).catch(() => {});
                }}
              >
                Customize every step instead
              </button>
            )}
          </div>
        )}
        <div className="panel">
          <h2>Test and create</h2>
          <DraftTestPanel
            key={draftId}
            id={draftId}
            source={testSource}
            blocked={finalizeReady ? null : 'Finish the steps before this one first.'}
            reloadKey={`${templateId} ${savedRound} ${savedSaveName}`}
            onTest={setTest}
          />
          <div className="new-server-actions">
            <label className="mod-check">
              <input type="checkbox" checked={startAfter} onChange={(e) => setStartAfter(e.target.checked)} />
              Start server after creating
            </label>
            <div className="row">
              {!tested && (
                <button className="ghost" disabled={creating || testing || !canCreate} onClick={() => void create()}>
                  Create without testing
                </button>
              )}
              <button className="primary" disabled={creating || !tested || !canCreate} onClick={() => void create()}>
                {creating ? 'Creating…' : 'Create server'}
              </button>
            </div>
          </div>
          <div className="small muted info-note new-server-note">
            {!name.trim() ? 'Add a name before creating this server.' : 'Saved as you go. Close this page to finish later.'}
          </div>
        </div>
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
        <button className="ghost" onClick={onBack ?? onClose}>{onBack ? '← Back' : '← Back to Servers'}</button>
        <span className="grow" />
        <button className="danger ghost" onClick={() => setDiscarding(true)}>Discard</button>
      </div>
      <h1 className="page-title">{FLOW_TITLE[flow]}</h1>

      {steps.length > 1 && (
        <nav className="new-server-steps" aria-label="Steps">
          {steps.map((s, i) => (
            <button
              key={s}
              type="button"
              className={`new-server-step ${s === step ? 'active' : ''} ${i < at ? 'done' : ''}`}
              aria-current={s === step ? 'step' : undefined}
              disabled={!reachable(i) || (flow === 'import' && i > steps.indexOf('review') && !imported.importTemplateId)}
              onClick={() => goTo(s)}
            >
              <span className="new-server-step-n">{i + 1}</span> {STEP_LABEL[s]}
            </button>
          ))}
        </nav>
      )}

      <div className={steps.length > 1 ? 'new-server-layout' : undefined}>
        <div>
          {stepBody[step]}
          {steps.length > 1 && (
            <div className="row new-server-nav">
              {at > 0 && <button onClick={() => goTo(steps[at - 1])}>Back</button>}
              <span className="grow" />
              {step === 'review' ? (
                <button className="primary" disabled={!ready.review} onClick={() => void startImport()}>
                  {importing ? 'Making the template…' : imported.importTemplateId ? 'Next' : 'Make the template and get its mods'}
                </button>
              ) : at < steps.length - 1 ? (
                <button className="primary" disabled={!ready[step]} onClick={() => goTo(steps[at + 1])}>Next</button>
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
function TemplateMods({ name, mods }: { name?: string; mods: ModpackMod[] | null }) {
  const shown = mods?.filter((m) => m.enabled && !isBuiltin(m.name)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section className="new-server-template-mods" aria-labelledby="new-template-mods">
      <h3 id="new-template-mods">{name ? `Mods in ${name}` : 'Mods'}</h3>
      {!shown ? (
        <div className="small muted">Loading its mods…</div>
      ) : shown.length === 0 ? (
        <div className="small muted">Only the game&apos;s own mods.</div>
      ) : (
        <ul className="new-server-mods">
          {shown.map((m) => (
            <li key={m.name}>
              <span className="mono">{m.name}</span>
              <span className="small muted">{m.version ?? 'latest'}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
