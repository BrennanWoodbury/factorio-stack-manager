import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import DataObject from '@mui/icons-material/DataObject';
import Public from '@mui/icons-material/Public';
import { api } from '../api';
import type { DraftSource, DraftState, MapGenSettings, Modpack, ModpackMod, NewServerFlow, PackDownloads, Server } from '../types';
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
import { Banner } from './Banner';
import { ChoiceCards } from './ChoiceCards';
import { ModItem, ModList } from './ModItem';
import { ErrorLine, Loading } from './Loading';
import { Checkbox } from './Checkbox';
import { OkMark } from './OkMark';
import { usePoll } from '../usePoll';
import { useLoad } from '../useLoad';
import { useFactorioImage } from '../useFactorioImage';
import { FactorioDownload } from './FactorioDownload';
import { NeedsFactorioAccount } from './NeedsFactorioAccount';
import { Panel, PanelSection } from './Panel';
import { PageHeader } from './PageHeader';
import { DocsLink } from './DocsLink';
import type { DocsPage } from '../website';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** The server's limits on a name and a subdomain (nameSchema and the draft's subdomain). */
const NAME_MAX = 100;
const SUBDOMAIN_MAX = 63;

type Step = 'template' | 'world' | 'details' | 'create' | 'upload' | 'review' | 'mods';

const STEPS: Record<NewServerFlow, Step[]> = {
  quick: ['create'],
  custom: ['template', 'world', 'details', 'create'],
  import: ['upload', 'review', 'mods', 'create'],
};
const STEP_DOCS: Record<Step, DocsPage> = {
  template: 'serverTemplates', world: 'maps', details: 'creatingServers', create: 'creatingServers',
  upload: 'bringASave', review: 'bringASave', mods: 'bringASave',
};
const STEP_LABEL: Record<Step, string> = {
  get template() { return t('create_server_form.template'); },
  get world() { return t('create_server_form.world'); },
  get details() { return t('create_server_form.details_and_settings'); },
  get create() { return t('create_server_form.test_and_create'); },
  get upload() { return t('create_server_form.save'); },
  get review() { return t('create_server_form.world'); },
  get mods() { return t('create_server_form.mods'); },
};
const FLOW_TITLE: Record<NewServerFlow, string> = {
  get quick() { return t('create_server_form.quick_start'); },
  get import() { return t('create_server_form.bring_a_save'); },
  get custom() { return t('create_server_form.new_server'); },
};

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
  /** Opens the server it became: also when the draft was created earlier and its page is opened again. */
  onCreated: (id: string) => void;
  dnsEnabled: boolean;
  baseDomain: string | null;
  /** Opens a template's page. */
  onOpenTemplate?: (id: string) => void;
  /** Opens another new-server draft. */
  onOpenDraft?: (id: string) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  /** Why the draft couldn't be opened: it's gone, or the request failed. */
  const [openProblem, setOpenProblem] = useState<string | null>(null);
  const [flow, setFlow] = useState<NewServerFlow>('custom');
  const [step, setStep] = useState<Step>('create');
  const [source, setSource] = useState<DraftSource>('generate');

  const [name, setName] = useState('');
  const [subdomain, setSubdomain] = useState('');
  const [description, setDescription] = useState('');
  const [templateId, setTemplateId] = useState('');
  const published = usePublishedTemplates();
  /** Setting the draft up with its template. */
  const [choosing, setChoosing] = useState(false);
  /** The template the draft is set up with, and the one picked to set up next. */
  const [applied, setApplied] = useState('');
  const [pending, setPending] = useState<string | null>(null);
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
  const [discarding, setDiscarding] = useState(false);
  const [leavingSave, setLeavingSave] = useState<DraftSource | null>(null);
  const [startAfter, setStartAfter] = useState(true);
  /** Goes up when the draft is saved, to see whether its test still fits. */
  const [savedRound, setSavedRound] = useState(0);
  const finalized = useRef(false);

  const hydrate = (state: DraftState) => {
    setImported({ importTemplateId: state.importTemplateId, importDone: state.importDone, importMissing: state.importMissing, importError: state.importError });
    if (state.templateId) {
      setTemplateId(state.templateId);
      setApplied(state.templateId);
    }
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
        if (state.mapGen) setMapGen(state.mapGen);
        // Drafts from before mapGenEdited was kept count any world as changed by hand.
        setMapGenEdited(state.mapGenEdited ?? !!state.mapGen);
        if (state.mapSettings) setMapSettings(state.mapSettings);
        if (state.exchangeString) setExchangeString(state.exchangeString);
        if (state.source === 'import' && state.exchangeString && state.mapGen && state.decodedString === state.exchangeString) setImportDecoded(true);
        if (state.saveStaged && state.saveFileName) {
          setSavedSaveName(state.saveFileName);
          setTemplateName((n) => n || state.saveFileName!.replace(/\.zip$/i, ''));
        }
        if (state.saveGameVersion || state.saveMods) setSaveInfo({ gameVersion: state.saveGameVersion, scenario: state.saveScenario, mods: state.saveMods });
        hydrate(state);
        if (state.chosenTemplateId && state.chosenTemplateId !== state.templateId) {
          setTemplateId(state.chosenTemplateId);
          setPending(state.chosenTemplateId);
        }
        setLoaded(true);
      } catch (err) {
        if ((err as { status?: number }).status !== 404) {
          if (!stopped) setOpenProblem((err as Error).message);
          return;
        }
        // Creating keeps the draft's id, so a server by that id is the one it became.
        const made = await api.getServer(draftId).then(({ server }) => server).catch(() => null);
        if (stopped) return;
        if (made) onCreated(made.id);
        else setOpenProblem(t('create_server_form.draft_gone'));
      }
    })();
    return () => {
      stopped = true;
    };
  }, [draftId]);

  // Checked here with the server's limits, so a field that's too long is flagged as it's typed
  // and stays out of the saves until it's fixed, while the other fields still save.
  const nameProblem = name.length > NAME_MAX ? t('create_server_form.too_long', { max: NAME_MAX }) : null;
  const subdomainProblem = subdomain.length > SUBDOMAIN_MAX ? t('create_server_form.too_long', { max: SUBDOMAIN_MAX }) : null;
  const patch = useMemo<Partial<DraftState>>(
    () => ({
      ...(nameProblem ? {} : { name }),
      ...(subdomainProblem ? {} : { subdomain }),
      description,
      mapGenEdited,
      ...(source === 'generate' && mapGen ? { mapGen, mapSettings } : {}),
      ...(source === 'import'
        ? {
            exchangeString,
            ...(importDecoded && mapGen ? { mapGen } : {}),
            ...(importDecoded && mapSettings ? { mapSettings } : {}),
          }
        : {}),
    }),
    [name, subdomain, description, mapGenEdited, mapGen, mapSettings, exchangeString, importDecoded, source, nameProblem, subdomainProblem],
  );

  /** The last save's problem, until a save works. */
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  /** Changes not sent yet. */
  const unsaved = useRef<Partial<DraftState> | null>(null);
  const toasted = useRef<string | null>(null);
  const flush = useRef(() => {});
  flush.current = () => {
    const changes = unsaved.current;
    unsaved.current = null;
    if (!changes || finalized.current) return;
    void api.updateDraft(draftId, changes).then(
      () => {
        toasted.current = null;
        setSaveProblem(null);
        setSavedRound((n) => n + 1);
      },
      (err: Error) => {
        // Once per problem, not on every key typed.
        if (toasted.current !== err.message) toastError(t('create_server_form.not_saved', { message: err.message }));
        toasted.current = err.message;
        setSaveProblem(err.message);
      },
    );
  };

  // Save as fields change, and straight away when leaving the page.
  useEffect(() => {
    if (!loaded || finalized.current) return;
    unsaved.current = patch;
    const timer = setTimeout(() => flush.current(), 600);
    return () => clearTimeout(timer);
  }, [draftId, loaded, patch]);
  useEffect(() => () => flush.current(), []);

  const goTo = (next: Step) => {
    flush.current();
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
    if (flow !== 'custom' || !templateId || pending) return;
    void api.packWorldGen(templateId).catch(() => {});
  }, [flow, templateId, pending]);

  // The draft as a server, for its settings.
  const loadDraftServer = () => api.getServer(draftId).then((r) => setDraftServer(r.server), (err: Error) => toastError(err.message));
  useEffect(() => {
    if (step === 'details') void loadDraftServer();
  }, [step, applied]); // eslint-disable-line react-hooks/exhaustive-deps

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
      await api.updateDraft(draftId, { exchangeString: text, decodedString: text, mapGen: r.mapGen, mapSettings: decodedSettings });
      toastSuccess(t('create_server_form.decoded_review_and_change_it_below'));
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
      toastSuccess(t('create_server_form.pulled_the_map_exchange_string_from', { name: f.name }));
      await decodeString(text);
    });
    setPulling(false);
  };

  const uploadSave = async (f: File) => {
    setUploading(true);
    await run(async () => {
      const { saveName, gameVersion, mods } = await api.uploadDraftSave(draftId, f);
      const named = (s: string | null) => (s ?? '').replace(/\.zip$/i, '');
      // Another save starts the import over: the server dropped the template made from the last one.
      if (imported.importTemplateId) {
        if (applied === imported.importTemplateId) {
          setApplied('');
          setTemplateId('');
        }
        setImported({});
        setDownloads(null);
      }
      setTemplateName((n) => (!n || n === named(savedSaveName) ? named(saveName) : n));
      setSavedSaveName(saveName);
      setSaveInfo(gameVersion || mods ? { gameVersion, mods } : null);
      toastSuccess(t('create_server_form.uploaded_savename', { saveName }));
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

  // Setting up a template needs its Factorio version here, so a pick waits for that download,
  // and can change while it does. The draft keeps the pick, so a reload carries on.
  const templateOf = (id: string) => published?.templates.find((template) => template.id === id);
  const next = pending ? templateOf(pending) : undefined;
  const nextTag = next ? next.runsVersion || next.factorioTag || 'stable' : null;
  const { image, retry } = useFactorioImage(nextTag);
  const chooseTemplate = (id: string) => {
    if (!id) return;
    setTemplateId(id);
    setPending(id === applied ? null : id);
    void api.updateDraft(draftId, { chosenTemplateId: id === applied ? null : id }).catch(() => {});
  };
  useEffect(() => {
    // One that isn't published any more has no version to wait for; setting it up says so.
    if (!pending || !published || (nextTag && !image?.known)) return;
    setChoosing(true);
    api.setDraftTemplate(draftId, pending)
      .then(
        () => setApplied(pending),
        (err: Error) => {
          setTemplateId(applied);
          toastError(err.message);
          void api.updateDraft(draftId, { chosenTemplateId: null }).catch(() => {});
        },
      )
      .finally(() => {
        setPending(null);
        setChoosing(false);
      });
  }, [draftId, pending, published, nextTag, image?.known]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Its Factorio version is downloading, or couldn't be. */
  const waiting = !!pending && !!image && !image.known;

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
    finalized.current = true;
    // A template made from its save goes with it.
    await api.discardDraft(draftId).catch(() => {});
    onClose();
  };

  const create = async () => {
    await run(async () => {
      await api.updateDraft(draftId, patch); // the latest field values first
      const { server } = await api.finalizeDraft(draftId, startAfter);
      finalized.current = true;
      toastSuccess(t('create_server_form.created_name', { name: server.name }));
      onCreated(server.id);
    });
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
  const pickWorld = (picked: 'generate' | 'import') => {
    if (picked === shownWorldTab) return;
    setWorldTab(picked);
    if (picked === source) return;
    if (source === 'save' && savedSaveName) setLeavingSave(picked);
    else void switchSource(picked);
  };
  const worldReady = source === 'generate' ? !!mapGen : source === 'import' ? importDecoded : !!savedSaveName;
  const importReady = flow !== 'import' || (!!imported.importDone && !imported.importError);
  const finalizeReady = !!templateId && !pending && worldReady && importReady;
  const cantTest = finalizeReady ? null
    : waiting ? t('create_server_form.after_factorio_downloads')
      : pending ? t('create_server_form.getting_the_template_ready')
        : t('create_server_form.finish_steps_first');
  const cantCreate = cantTest ?? (nameProblem ?? subdomainProblem ?? (name.trim() ? null : t('create_server_form.add_a_name_before_creating_this')));

  const steps = STEPS[flow];
  const at = steps.indexOf(step);
  const ready: Record<Step, boolean> = {
    template: !!templateId && !choosing,
    world: worldReady,
    details: name.trim().length > 0 && !nameProblem && !subdomainProblem,
    create: true,
    upload: !!savedSaveName && !uploading,
    review: templateName.trim().length > 0 && !importing,
    mods: importReady,
  };
  // A step can be opened once every step before it is done.
  const reachable = (i: number) => steps.slice(0, i).every((s) => ready[s]);

  if (openProblem) {
    return (
      <>
        <div className="save-bar">
          <BackButton onClick={onClose}>{t('create_server_form.back_to_servers')}</BackButton>
        </div>
        <ErrorLine message={openProblem} />
        {onBack && <Button className="mt-12" onClick={onBack}>{t('create_server_form.start_a_new_server')}</Button>}
      </>
    );
  }
  if (!loaded) return <Loading />;

  const nameFields = (
    <div className="new-server-fields">
      <div>
        <label htmlFor="new-name">{t('create_server_form.name')}</label>
        <input id="new-name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus aria-invalid={nameProblem ? true : undefined} />
        <ErrorLine message={nameProblem} />
      </div>
      {dnsEnabled && (
        <div>
          <label htmlFor="new-subdomain">{t('create_server_form.subdomain')}</label>
          <input
            id="new-subdomain"
            value={subdomain}
            onChange={(e) => setSubdomain(e.target.value.toLowerCase())}
            placeholder="factory1"
            title={t('create_server_form.lowercase_letters_numbers_and_hyphens_leave')}
            aria-invalid={subdomainProblem ? true : undefined}
          />
          <ErrorLine message={subdomainProblem} />
          <DnsNamePreview subdomain={subdomain} baseDomain={baseDomain} enabled={dnsEnabled} />
        </div>
      )}
      <div className="new-server-description">
        <label htmlFor="new-description">{t('create_server_form.description')}</label>
        <input id="new-description" maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
    </div>
  );

  const worldEditor = mapGen && templateId && !pending ? (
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
    <div className="small muted">{waiting ? t('create_server_form.world_after_factorio_downloads') : pending ? t('create_server_form.getting_the_template_ready') : t('create_server_form.loading_the_default_world_gen_preset')}</div>
  );

  const saveUpload = (
    <>
      <SaveFileInput
        id="new-save"
        busy={uploading}
        onFile={(f) => void uploadSave(f)}
        status={uploading ? t('create_server_form.uploading') : savedSaveName ? <span className="text-green"><OkMark ok /> {t('create_server_form.uploaded')}{savedSaveName}"</span> : t('create_server_form.a_factorio_save_from_your_old')}
      />
    </>
  );

  const stepBody: Record<Step, JSX.Element> = {
    template: (
      <Panel title={t('create_server_form.template')}>
        <div className="small muted info-note mb-12">{t('create_server_form.it_decides_the_mods_the_factorio')}</div>
        <TemplatePicker value={templateId} busy={choosing} onChange={chooseTemplate} />
        {templateId && (
          <TemplateMods
            key={templateId}
            name={templateOf(templateId)?.name}
            tag={templateOf(templateId)?.factorioTag}
            mods={templateMods?.id === templateId && !choosing ? templateMods.mods : null}
            baseGame={templateMods?.id === templateId ? templateMods.baseGame : null}
            ready={!pending}
          />
        )}
      </Panel>
    ),
    world: (
      <Panel title={t('create_server_form.world')}>
        <ChoiceCards
          current={shownWorldTab}
          choices={[
            { key: 'generate', icon: <Public fontSize="inherit" />, title: t('create_server_form.new_world'), blurb: t('create_server_form.new_world_blurb'), onPick: () => pickWorld('generate') },
            { key: 'import', icon: <DataObject fontSize="inherit" />, title: t('create_server_form.map_string'), blurb: t('create_server_form.map_string_blurb'), onPick: () => pickWorld('import') },
          ]}
        />
        {shownWorldTab === 'generate' && worldEditor}
        {shownWorldTab === 'import' && (
          <>
            <label htmlFor="new-exchange">{t('create_server_form.map_exchange_string')}</label>
            <textarea
              id="new-exchange"
              className="mono"
              rows={4}
              value={exchangeString}
              onChange={(e) => {
                setExchangeString(e.target.value);
                setImportDecoded(false);
              }}
              placeholder={t('create_server_form.enpj')}
            />
            <div className="row mt-8 items-center gap-12">
              <Button disabled={decoding || !!pending || !exchangeString.trim()} onClick={() => void decodeString()}>
                {decoding ? t('create_server_form.decoding') : importDecoded ? t('create_server_form.decode_again') : t('create_server_form.decode_and_preview')}
              </Button>
              {importDecoded && <span className="small text-green"><OkMark ok /> {t('create_server_form.decoded')}</span>}
            </div>
            <section className="new-server-from-save" aria-labelledby="new-from-save">
              <h3 id="new-from-save">{t('create_server_form.from_a_save')}</h3>
              <div className="small muted info-note mb-12">
                {t('create_server_form.reads_a_saves_map_exchange_string')}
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
                  {t('create_server_form.bring_a_save_instead')}
                </Button>
              )}
              <SaveFileInput
                id="new-settings-save"
                busy={pulling || !!pending}
                onFile={(f) => void pullFromSave(f)}
                status={pulling ? t('create_server_form.pulling_the_map_exchange_string') : t('create_server_form.it_loads_a_copy_for_a')}
              />
            </section>
            {importDecoded && <div className="mt-16">{worldEditor}</div>}
          </>
        )}
      </Panel>
    ),
    details: (
      <>
        <Panel title={t('create_server_form.details')}>
          {nameFields}
        </Panel>
        {draftServer && !pending && (
          <ServerConfigTab key={draftServer.id} server={draftServer} autoSave onChanged={() => void loadDraftServer()} />
        )}
      </>
    ),
    upload: (
      <Panel title={t('create_server_form.save')}>
        {saveUpload}
      </Panel>
    ),
    review: (
      <Panel title={t('create_server_form.world')}>
        <dl className="new-server-review">
          <dt>{t('create_server_form.save')}</dt>
          <dd>{savedSaveName}</dd>
          {saveInfo?.scenario && (<><dt>{t('create_server_form.scenario')}</dt><dd>{saveInfo.scenario}</dd></>)}
          <dt>{t('create_server_form.last_saved_in')}</dt>
          <dd>{saveInfo?.gameVersion ? t('create_server_form.factorio_gameversion', { gameVersion: saveInfo.gameVersion }) : t('create_server_form.unknown')}</dd>
          <dt>{t('create_server_form.mods_it_uses')}</dt>
          <dd>{saveInfo?.mods ? t('create_server_form.length_besides_the_games_own', { length: saveInfo.mods.filter((m) => !isBuiltin(m.name)).length }) : t('create_server_form.unknown')}</dd>
        </dl>
        <label htmlFor="new-template-name">{t('create_server_form.name_of_the_new_template')}</label>
        <input
          id="new-template-name"
          value={templateName}
          disabled={!!imported.importTemplateId}
          onChange={(e) => setTemplateName(e.target.value)}
        />
        <div className="small muted info-note">
          {imported.importTemplateId
            ? t('create_server_form.the_template_is_made')
            : t('create_server_form.a_new_server_template_is_made')}
        </div>
      </Panel>
    ),
    mods: (
      <Panel title={t('create_server_form.mods')}>
        {imported.importError ? (
          <Banner kind="error"><Trans i18nKey="create_server_form.the_template_couldnt_be_set_up_2" values={{ importError: imported.importError }} /></Banner>
        ) : (
          <>
            <div className="small muted info-note mb-12">
              {imported.importDone ? t('create_server_form.downloads_finished') : t('create_server_form.downloading_this_saves_mods_from_the')}
            </div>
            {downloads && (
              <ModList label={t('create_server_form.this_saves_mods')}>
                {downloads.mods.filter((m) => m.state !== 'included' && m.state !== 'disabled').map((m) => (
                  <ModItem
                    key={m.name}
                    name={m.name}
                    tag="stable"
                    version={m.version ?? null}
                    after={
                      <span className={`small ${m.state === 'downloaded' ? 'test-passed' : m.state === 'failed' || m.state === 'missing' ? 'mod-failed' : 'muted'}`}>
                        {m.state === 'downloaded' ? t('create_server_form.downloaded') : m.state === 'failed' || m.state === 'missing' ? t('create_server_form.not_found') : t('create_server_form.downloading')}
                      </span>
                    }
                  />
                ))}
                {(imported.importMissing ?? []).filter((n) => !downloads.mods.some((m) => m.name === n)).map((n) => (
                  <ModItem key={n} name={n} tag="stable" after={<span className="small mod-failed">{t('create_server_form.not_found')}</span>} />
                ))}
              </ModList>
            )}
            {downloads && downloads.mods.every((m) => m.state === 'included' || m.state === 'disabled') && (imported.importMissing ?? []).length === 0 && imported.importDone && (
              <div className="small muted">{t('create_server_form.this_save_uses_no_mods_beyond')}</div>
            )}
            {imported.importDone && (imported.importMissing ?? []).length > 0 && (
              <Banner kind="warning" className="mt-12"><Trans i18nKey="create_server_form.mod_couldnt_be_found_on_the" values={{ length: imported.importMissing!.length, value: imported.importMissing!.length === 1 ? '' : 's', value2: imported.importMissing!.join(', '), value3: imported.importMissing!.length === 1 ? 'it' : 'them' }} /></Banner>
            )}
          </>
        )}
      </Panel>
    ),
    create: (
      <>
        {flow !== 'custom' && (
          <Panel title={flow === 'quick' ? t('create_server_form.your_server') : t('create_server_form.details')}>
            {nameFields}
            {flow === 'quick' && (
              <div className="new-server-fields mt-8">
                <div>
                  <TemplateSelect value={templateId} busy={choosing} onChange={(id) => id !== templateId && chooseTemplate(id)} />
                </div>
                <div>
                  <label>{t('create_server_form.world')}</label>
                  <div className="small muted info-note">{t('create_server_form.a_new_world_with_the_default')}</div>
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
                {t('create_server_form.customize_every_step_instead')}
              </Button>
            )}
          </Panel>
        )}
        <Panel title={t('create_server_form.test_and_create')}>
          <DraftTestPanel
            key={draftId}
            id={draftId}
            source={testSource}
            blocked={cantTest}
            reloadKey={`${applied} ${savedRound} ${savedSaveName}`}
            finish={{ label: t('create_server_form.create_server'), anyway: t('create_server_form.create_anyway'), busy: t('create_server_form.creating'), blocked: cantCreate, run: create }}
            skip={t('create_server_form.create_without_testing')}
            option={<Checkbox checked={startAfter} onChange={setStartAfter} label={t('create_server_form.start_server_after_creating')} />}
          />
          {saveProblem
            ? <div className="small mod-failed info-note new-server-note" role="alert">{t('create_server_form.not_saved', { message: saveProblem })}</div>
            : <div className="small muted info-note new-server-note">{t('create_server_form.saved_as_you_go_close_this')}</div>}
        </Panel>
      </>
    ),
  };

  const summary: [string, string][] = [
    [t('create_server_form.template'), flow === 'import' ? (templateOf(templateId)?.name ?? (templateName || '—')) : (templateOf(templateId)?.name ?? '—')],
    [t('create_server_form.world'), source === 'save' ? (savedSaveName ?? t('create_server_form.a_save_not_uploaded_yet')) : source === 'import' ? (importDecoded ? t('create_server_form.from_a_map_string') : t('create_server_form.map_string_not_decoded_yet')) : mapGenEdited ? t('create_server_form.new_world_your_settings') : t('create_server_form.new_world_default_world_gen_preset')],
    [t('create_server_form.name_2'), name.trim() || '—'],
    ...(dnsEnabled ? [[t('create_server_form.subdomain'), subdomain.trim() || 'none']] as [string, string][] : []),
  ];

  // Until its mods are here, unless the save is known to have none.
  const mayNeedAccount = flow === 'import' && !imported.importDone && (!saveInfo?.mods || saveInfo.mods.some((m) => !isBuiltin(m.name)));

  return (
    <>
      {mayNeedAccount && <NeedsFactorioAccount why="save" />}
      <div className="save-bar">
        <BackButton onClick={() => { flush.current(); (onBack ?? onClose)(); }}>{onBack ? t('create_server_form.back_to_the_start') : t('create_server_form.back_to_servers')}</BackButton>
        <span className="grow" />
        <Button variant="danger-ghost" onClick={() => setDiscarding(true)}>{t('create_server_form.discard')}</Button>
      </div>
      <PageHeader title={FLOW_TITLE[flow]} actions={<DocsLink page={STEP_DOCS[step]} />} />

      {steps.length > 1 && (
        <nav className="new-server-steps" aria-label={t('create_server_form.steps')}>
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

      {waiting && nextTag && <FactorioDownload tag={nextTag} download={image.download} error={image.error} onRetry={retry} />}
      {importRunning && downloads?.factorio?.download && <FactorioDownload {...downloads.factorio} />}

      <div className={steps.length > 1 ? 'new-server-layout' : undefined}>
        <div>
          {stepBody[step]}
          {steps.length > 1 && (
            <div className="row new-server-nav">
              {at > 0 && <Button onClick={() => goTo(steps[at - 1])}>{t('create_server_form.back')}</Button>}
              <span className="grow" />
              {step === 'review' ? (
                <Button variant="primary" disabled={!ready.review} onClick={() => void startImport()}>
                  {importing ? t('create_server_form.making_the_template') : imported.importTemplateId ? t('create_server_form.next') : t('create_server_form.make_the_template_and_get_its')}
                </Button>
              ) : at < steps.length - 1 ? (
                <Button variant="primary" disabled={!ready[step]} onClick={() => goTo(steps[at + 1])}>{t('create_server_form.next')}</Button>
              ) : null}
            </div>
          )}
        </div>
        {steps.length > 1 && (
          <aside className="panel new-server-summary" aria-label={t('create_server_form.summary')}>
            <h2>{t('create_server_form.summary')}</h2>
            <dl className="new-server-review">
              {summary.map(([k, v]) => (<Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>))}
            </dl>
          </aside>
        )}
      </div>

      {discarding && (
        <ConfirmDialog
          title={t('create_server_form.discard_this_new_server')}
          body={t('create_server_form.everything_you_set_up_for_it') + (flow === 'import' && imported.importTemplateId ? t('create_server_form.the_template_made_from_its_save') : '')}
          confirmLabel={t('create_server_form.discard')}
          onCancel={() => setDiscarding(false)}
          onConfirm={() => void discard()}
        />
      )}
      {leavingSave && (
        <ConfirmDialog
          title={t('create_server_form.remove_the_uploaded_save')}
          body={t('create_server_form.the_world_will_come_from_the')}
          confirmLabel={t('create_server_form.remove_it')}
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
function TemplateMods({ name, tag, mods, baseGame, ready }: {
  name?: string; tag?: string; mods: ModpackMod[] | null; baseGame: Modpack['baseGame'] | null;
  /** Its Factorio version is here, so its built-in mods can be read rather than guessed. */
  ready: boolean;
}) {
  const version = tag || 'stable';
  const game = useLoad(() => api.builtinMods(version), [version, ready], { onError: 'silent' }).data;
  const builtins = game?.mods ?? null;
  const shown = mods?.filter((m) => m.enabled && !isBuiltin(m.name)).sort((a, b) => a.name.localeCompare(b.name));
  const states = builtins && mods && baseGame ? builtinStates(builtins, baseGame, mods) : null;
  const builtinList = builtins?.filter((m) => m.name !== 'base') ?? [];
  const on = states ? builtinList.filter((m) => states.get(m.name)).length : null;
  return (
    <section className="new-server-template-mods" aria-labelledby="new-template-mods">
      <h3 id="new-template-mods">{name ? t('create_server_form.mods_in_name', { name }) : t('create_server_form.mods')}</h3>
      <PanelSection title={on !== null ? t('mods.builtin_tab_count', { count: on }) : t('mods.builtin_tab')}>
        {!states ? (
          <div className="small muted">{t('create_server_form.loading_the_built_in_mods')}</div>
        ) : (
          <ModList label={t('create_server_form.built_in_mods_in_value1', { value1: name ?? 'the template' })}>
            {builtinList.map((m) => (
              <ModItem key={m.name} name={m.name} title={builtinTitle(m.name)} tag={version} version={game?.gameVersion ?? null} included
                after={<span className="small muted">{states.get(m.name) ? t('create_server_form.on') : t('create_server_form.off')}</span>} />
            ))}
          </ModList>
        )}
      </PanelSection>
      <PanelSection title={shown ? t('mods.tab_count', { count: shown.length }) : t('mods.tab')}>
        {!shown ? (
          <div className="small muted">{t('create_server_form.loading_its_mods')}</div>
        ) : shown.length === 0 ? (
          <div className="small muted">{t('create_server_form.no_mods_from_the_mod_portal')}</div>
        ) : (
          <ModList label={t('create_server_form.mods_in_value1', { value1: name ?? 'the template' })}>
            {shown.map((m) => (
              <ModItem key={m.name} name={m.name} tag={version} version={m.version} />
            ))}
          </ModList>
        )}
      </PanelSection>
    </section>
  );
}
