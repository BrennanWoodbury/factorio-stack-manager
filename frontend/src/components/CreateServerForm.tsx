import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { DraftSource, DraftState, DraftTest, MapGenSettings } from '../types';
import { toastError, toastSuccess } from '../ui';
import { defaultWorld } from '../defaultPreset';
import { DraftTestPanel, type TestSource } from './DraftTestPanel';
import { ServerWorld } from './ServerWorld';
import { TemplateSelect } from './TemplateSelect';
import { DnsNamePreview } from './DnsNamePreview';
import { ConfirmDialog } from './ConfirmDialog';
import { IconTerminal, IconUpload, IconWorld } from './icons';

const MODES: {
  source: DraftSource;
  Icon: (props: { size?: number }) => JSX.Element;
  title: string;
  blurb: string;
}[] = [
  {
    source: 'generate',
    Icon: IconWorld,
    title: 'Generate new world',
    blurb: 'Pick a template and tune resources, water, and terrain. Preview before you commit.',
  },
  {
    source: 'import',
    Icon: IconTerminal,
    title: 'Import map string',
    blurb: 'Paste a Factorio map exchange string; we decode it and show exactly what it maps to.',
  },
  {
    source: 'save',
    Icon: IconUpload,
    title: 'Load from save',
    blurb: 'Upload an existing save file and start the server straight from it.',
  },
];

/**
 * New-server wizard. Picking a mode lazily creates a draft (a persisted, inactive
 * server row) that autosaves as you go and survives restarts; "Create" finalizes it
 * into a real server. Pass `resumeDraftId` to reopen an in-progress draft.
 */
export function CreateServerForm({
  onClose,
  onCreated,
  dnsEnabled,
  baseDomain,
  resumeDraftId,
  onOpenTemplate,
}: {
  onClose: () => void;
  onCreated: (id: string) => void;
  dnsEnabled: boolean;
  baseDomain: string | null;
  resumeDraftId?: string;
  /** Opens a template's page. */
  onOpenTemplate?: (id: string) => void;
}) {
  const [phase, setPhase] = useState<'mode' | 'config'>(resumeDraftId ? 'config' : 'mode');
  const [draftId, setDraftId] = useState<string | null>(resumeDraftId ?? null);
  const [source, setSource] = useState<DraftSource>('generate');

  const [name, setName] = useState('');
  const [subdomain, setSubdomain] = useState('');
  const [maxPlayers, setMaxPlayers] = useState(0);
  const [description, setDescription] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [choosing, setChoosing] = useState(false);
  /** What the uploaded save uses that the template doesn't have. */
  const [missing, setMissing] = useState<string[]>([]);
  const [mapGen, setMapGen] = useState<MapGenSettings | null>(null);
  const [mapSettings, setMapSettings] = useState<MapGenSettings | null>(null);
  const [mapGenEdited, setMapGenEdited] = useState(false);
  const [exchangeString, setExchangeString] = useState('');
  const [importDecoded, setImportDecoded] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [savedSaveName, setSavedSaveName] = useState<string | null>(null);
  // What the uploaded save's own header says it needs (read server-side, no boot).
  const [saveInfo, setSaveInfo] = useState<{
    gameVersion?: string;
    mods?: { name: string; version: string }[];
  } | null>(null);
  const [uploading, setUploading] = useState(false);

  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmChange, setConfirmChange] = useState(false);
  const [startAfter, setStartAfter] = useState(false);
  const [test, setTest] = useState<DraftTest | null>(null);
  /** Goes up when the draft is saved, to see whether its test still fits. */
  const [savedRound, setSavedRound] = useState(0);
  const finalized = useRef(false);

  // Whether the form holds anything worth warning about before discarding on "Change".
  // (Loading map-gen defaults by opening the drawer doesn't count — only real edits.)
  const isDirty =
    name.trim() !== '' ||
    subdomain.trim() !== '' ||
    description.trim() !== '' ||
    exchangeString.trim() !== '' ||
    maxPlayers !== 0 ||
    templateId !== '' ||
    mapGenEdited ||
    savedSaveName != null;

  // Resume an existing draft: hydrate the form from its saved state.
  useEffect(() => {
    if (!resumeDraftId) return;
    void (async () => {
      try {
        const { state } = await api.getDraft(resumeDraftId);
        setSource(state.source);
        setName(state.name ?? '');
        setSubdomain(state.subdomain ?? '');
        setMaxPlayers(state.maxPlayers ?? 0);
        setDescription(state.description ?? '');
        setTemplateId(state.templateId ?? '');
        if (state.mapGen) {
          setMapGen(state.mapGen);
          setMapGenEdited(true);
        }
        if (state.mapSettings) setMapSettings(state.mapSettings);
        if (state.exchangeString) setExchangeString(state.exchangeString);
        // An import draft with both a string and decoded settings resumes at stage 2.
        if (state.source === 'import' && state.exchangeString && state.mapGen) setImportDecoded(true);
        if (state.saveStaged && state.saveFileName) {
          setSavedSaveName(state.saveFileName);
          if (state.templateId) setMissing((await api.setDraftTemplate(resumeDraftId, state.templateId)).missing);
        }
        if (state.saveGameVersion || state.saveMods)
          setSaveInfo({ gameVersion: state.saveGameVersion, mods: state.saveMods });
      } catch (err) {
        toastError((err as Error).message);
      }
    })();
  }, [resumeDraftId]);

  const patch = useMemo<Partial<DraftState>>(
    () => ({
      name,
      subdomain,
      maxPlayers,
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
    [name, subdomain, maxPlayers, description, mapGen, mapSettings, exchangeString, importDecoded, source],
  );

  // Debounced autosave to the draft as fields change.
  useEffect(() => {
    if (!draftId || phase !== 'config' || finalized.current) return;
    const t = setTimeout(() => void api.updateDraft(draftId, patch).then(() => setSavedRound((n) => n + 1), () => {}), 600);
    return () => clearTimeout(t);
  }, [draftId, phase, patch]);

  const pickMode = async (src: DraftSource) => {
    setBusy(true);
    try {
      const { draft } = await api.createDraft({ source: src });
      setSource(src);
      setDraftId(draft.id);
      setPhase('config');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Import stage 1 -> 2: decode the exchange string into editable settings via the
  // draft's own binary, then persist them so preview / Test & Create use them.
  const decodeString = async () => {
    if (!draftId || !exchangeString.trim()) return;
    setDecoding(true);
    try {
      await api.updateDraft(draftId, { exchangeString });
      const r = await api.importExchangeString(draftId, exchangeString.trim());
      const decodedSettings = (r.mapSettings ?? null) as MapGenSettings | null;
      setMapGen(r.mapGen);
      setMapSettings(decodedSettings);
      setMapGenEdited(true);
      setImportDecoded(true);
      await api.updateDraft(draftId, {
        exchangeString,
        mapGen: r.mapGen,
        mapSettings: decodedSettings,
      });
      toastSuccess('Decoded — review and tweak below');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setDecoding(false);
    }
  };

  // Load-from-save: upload a .zip into the draft and make it the boot target.
  const uploadSave = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || !draftId) return;
    setUploading(true);
    try {
      const { saveName, gameVersion, mods } = await api.uploadDraftSave(draftId, f);
      setSavedSaveName(saveName);
      setSaveInfo(gameVersion || mods ? { gameVersion, mods } : null);
      if (templateId) setMissing((await api.setDraftTemplate(draftId, templateId)).missing);
      toastSuccess(`Uploaded “${saveName}”`);
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const discardIfDraft = async () => {
    if (draftId && !finalized.current) await api.discardDraft(draftId).catch(() => {});
  };

  // "Change" mode discards the current draft. Confirm first only if there's content
  // to lose; a pristine draft switches silently.
  const back = () => {
    if (isDirty) setConfirmChange(true);
    else void doBack();
  };
  const doBack = async () => {
    setConfirmChange(false);
    await discardIfDraft();
    setDraftId(null);
    setMapGen(null);
    setMapSettings(null);
    setExchangeString('');
    setImportDecoded(false);
    setSavedSaveName(null);
    setMapGenEdited(false);
    setTemplateId('');
    setMissing([]);
    setPhase('mode');
  };

  // Dismiss keeps the draft (resume later from "Continue new server").
  const close = () => onClose();

  // Explicit abandon — remove the draft.
  const discard = async () => {
    await discardIfDraft();
    onClose();
  };

  const create = async () => {
    if (!draftId) return;
    setCreating(true);
    try {
      await api.updateDraft(draftId, patch); // flush latest field values first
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

  const chooseTemplate = async (id: string) => {
    if (!draftId || !id) return;
    const before = templateId;
    setTemplateId(id);
    setChoosing(true);
    try {
      setMissing((await api.setDraftTemplate(draftId, id)).missing);
    } catch (err) {
      setTemplateId(before);
      toastError((err as Error).message);
    } finally {
      setChoosing(false);
    }
  };

  const makeTemplate = async () => {
    if (!draftId) return;
    setBusy(true);
    try {
      await api.updateDraft(draftId, patch);
      const { id } = await api.templateFromSave(draftId, savedSaveName ?? 'From save');
      toastSuccess('Template made. Test and publish it, then continue this server from the Servers page.');
      onOpenTemplate?.(id);
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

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

  // Generate is always ready; Import once decoded; Save once a file is uploaded.
  const finalizeReady =
    !!templateId &&
    !choosing &&
    (source === 'generate' || (source === 'import' && importDecoded) || (source === 'save' && !!savedSaveName));
  const canCreate = finalizeReady && name.trim().length > 0 && subdomain.trim().length > 0;

  const testing = test?.state === 'running';
  const tested = test?.state === 'passed' && test.current === true;

  return (
    <>
      <button className="ghost" onClick={close} style={{ marginBottom: 14 }}>
        ← Back to Servers
      </button>
      {phase === 'mode' ? (
          <div className="panel">
            <h2 style={{ marginTop: 0 }}>New server</h2>
            <div className="small muted" style={{ marginBottom: 14 }}>
              How do you want to start this world?
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {MODES.map((m) => (
                <button
                  key={m.source}
                  className="ghost"
                  disabled={busy}
                  onClick={() => void pickMode(m.source)}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 12,
                    textAlign: 'left',
                    padding: '14px 16px',
                    height: 'auto',
                  }}
                >
                  <span style={{ color: 'var(--accent)', display: 'flex', flex: '0 0 auto', marginTop: 1 }}>
                    <m.Icon size={22} />
                  </span>
                  <span>
                    <span style={{ fontWeight: 600, display: 'block' }}>{m.title}</span>
                    <span className="small muted">{m.blurb}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
          <div className="panel">
            <div className="spread" style={{ marginBottom: 4 }}>
              <h2 style={{ margin: 0 }}>
                {MODES.find((m) => m.source === source)?.title ?? 'New server'}
              </h2>
              <button className="ghost small" onClick={back}>
                ← Change
              </button>
            </div>

            <div className="new-server-fields">
              <div>
                <label htmlFor="new-name">Name *</label>
                <input id="new-name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
              </div>
              <div>
                <label htmlFor="new-subdomain">Subdomain *</label>
                <input
                  id="new-subdomain"
                  value={subdomain}
                  onChange={(e) => setSubdomain(e.target.value.toLowerCase())}
                  placeholder="factory1"
                  title="Lowercase letters, numbers and hyphens"
                  required
                />
                <DnsNamePreview subdomain={subdomain} baseDomain={baseDomain} enabled={dnsEnabled} />
              </div>
              <div>
                <TemplateSelect value={templateId} busy={choosing} onChange={(id) => id !== templateId && void chooseTemplate(id)} />
              </div>
              <div>
                <label htmlFor="new-players">Max players (0 = template or global default)</label>
                <input id="new-players" type="number" min={0} value={maxPlayers} onChange={(e) => setMaxPlayers(Number(e.target.value))} />
              </div>
              <div className="new-server-description">
                <label htmlFor="new-description">Description</label>
                <input id="new-description" maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
            </div>
          </div>

            {source === 'generate' && (
              <div className="panel">
                <h2>World settings</h2>
                {!templateId || choosing ? (
                  <div className="small muted">{choosing ? 'Getting the template ready…' : 'Choose a Server Template first.'}</div>
                ) : !mapGen ? (
                  <div className="small muted">Loading the default preset…</div>
                ) : (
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
                )}
              </div>
            )}

            {source === 'import' && (
              <div className="panel">
                <h2>World settings</h2>
                <label>Map exchange string</label>
                <textarea
                  className="mono"
                  rows={4}
                  value={exchangeString}
                  onChange={(e) => {
                    setExchangeString(e.target.value);
                    setImportDecoded(false); // editing invalidates the decoded stage
                  }}
                  placeholder=">>>eNpj..."
                />
                <div className="small muted" style={{ marginTop: 4 }}>
                  Paste a string from Factorio's map-generation screen.{' '}
                  <a
                    href="https://wiki.factorio.com/Map_exchange_string_format"
                    target="_blank"
                    rel="noreferrer"
                  >
                    What's a map exchange string?
                  </a>
                </div>
                <div className="row" style={{ marginTop: 8, alignItems: 'center', gap: 10 }}>
                  <button disabled={decoding || !exchangeString.trim()} onClick={() => void decodeString()}>
                    {decoding ? 'Decoding…' : importDecoded ? 'Re-decode' : 'Decode & preview'}
                  </button>
                  {importDecoded && (
                    <span className="small" style={{ color: 'var(--green)' }}>
                      Decoded ✓
                    </span>
                  )}
                </div>

                {importDecoded && mapGen && (
                  <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                    <div className="small muted" style={{ marginBottom: 10 }}>
                      These are the settings your string maps to. Preview them and change what you like.
                    </div>
                    {templateId && !choosing ? (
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
                      <div className="small muted">Choose a Server Template first.</div>
                    )}
                  </div>
                )}
              </div>
            )}

            {source === 'save' && (
              <div className="panel">
                <h2>World</h2>
                <label>Save file (.zip)</label>
                <input type="file" accept=".zip" disabled={uploading} onChange={(e) => void uploadSave(e)} />
                {uploading ? (
                  <div className="small muted" style={{ marginTop: 8 }}>
                    Uploading…
                  </div>
                ) : savedSaveName ? (
                  <>
                    <div className="small" style={{ marginTop: 8, color: 'var(--green)' }}>
                      Uploaded “{savedSaveName}” ✓
                    </div>
                    {missing.length > 0 && (
                      <div className="pack-warning" style={{ marginTop: 8 }} role="alert">
                        This world uses mods the template doesn&apos;t have: {missing.join(', ')}. They will be left out of
                        the world. It is backed up before its first start.
                      </div>
                    )}
                    <div style={{ marginTop: 8 }}>
                      <button className="small" disabled={busy} onClick={() => void makeTemplate()}>
                        Make a template from this save
                      </button>
                    </div>
                    {saveInfo && (
                      <div className="panel" style={{ marginTop: 8, padding: '10px 12px' }}>
                        <div className="small muted" style={{ marginBottom: 6 }}>
                          Read from the save
                          {saveInfo.gameVersion && <> · built with Factorio {saveInfo.gameVersion}</>}
                        </div>
                        {saveInfo.mods && saveInfo.mods.length > 0 ? (
                          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            {saveInfo.mods.map((m) => (
                              <span key={m.name} className="mod-chip mono">
                                {m.name} <span className="muted">{m.version}</span>
                              </span>
                            ))}
                          </div>
                        ) : (
                          <div className="small muted">No mods — this is a vanilla save.</div>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="small muted" style={{ marginTop: 8 }}>
                    Upload an existing Factorio save. Its mods come from the Server Template.
                  </div>
                )}
              </div>
            )}

            <div className="panel">
              <h2>Test and create</h2>
              {draftId && (
                <DraftTestPanel
                  key={draftId}
                  id={draftId}
                  source={testSource}
                  blocked={finalizeReady ? null : templateId ? 'Finish the steps above' : 'Choose a Server Template'}
                  reloadKey={`${templateId} ${savedRound} ${savedSaveName}`}
                  onTest={setTest}
                />
              )}
              <div className="new-server-actions">
                <label className="mod-check">
                  <input type="checkbox" checked={startAfter} onChange={(e) => setStartAfter(e.target.checked)} />
                  Start server after creating
                </label>
                <div className="row">
                  <button className="danger ghost" onClick={() => void discard()}>
                    Discard
                  </button>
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
                {!name.trim() || !subdomain.trim()
                  ? 'Add a name and subdomain before creating this server.'
                  : 'Saved as a draft. Close this page to finish later.'}
              </div>
            </div>
          </>
        )}
      {confirmChange && (
        <ConfirmDialog
          title="Discard this draft?"
          body="Switching flow deletes this draft and everything you've entered."
          confirmLabel="Discard & change"
          onConfirm={() => void doBack()}
          onCancel={() => setConfirmChange(false)}
        />
      )}
    </>
  );
}
