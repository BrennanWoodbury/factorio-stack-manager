import { useCallback, useEffect, useState } from 'react';
import { copyText } from '../clipboard';
import { api } from '../api';
import type { MapGenSettings, Server } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { ServerWorld } from './ServerWorld';
import { ServerMapGenEditor } from './ServerMapGenEditor';
import { GameModeSelect } from './GameModeSelect';
import { Collapsible } from './Collapsible';
import { useFactorioImage } from '../useFactorioImage';
import { Button } from './Button';
import { Loading } from './Loading';
import { PanelHead } from './Panel';

export function MapGenPanel({ server }: { server: Server }) {
  const [mapGen, setMapGen] = useState<MapGenSettings | null>(null);
  const [mode, setMode] = useState(server.gameMode);
  // Which game modes this server's Factorio version can actually run (hint only).
  const imageInfo = useFactorioImage(server.factorioTag);
  // Version-correct map-settings, only present after an exchange-string import.
  const [mapSettings, setMapSettings] = useState<MapGenSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [importStr, setImportStr] = useState('');
  const [importing, setImporting] = useState(false);
  const [exported, setExported] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState('');
  const [advancedErr, setAdvancedErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.getMapGen(server.id);
      setMapGen(r.mapGen);
      setMapSettings(r.mapSettings ?? null);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, [server.id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!mapGen) return <Loading />;

  const changeMode = async (m: string) => {
    setMode(m);
    await run(() => api.updateServer(server.id, { gameMode: m }), 'Game mode saved (applies on next start)');
  };

  const detectResources = async () => {
    setBusy(true);
    try {
      const r = await api.mapGenBaseline(server.id);
      setMapGen(r.mapGen);
      toastSuccess('Detected — sliders populated from this server’s mods');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    const ok = await run(
      () => api.setMapGen(server.id, { mapGen, mapSettings }),
      'Map generation settings saved',
    );
    setBusy(false);
    if (ok) await load();
  };

  const doImport = async () => {
    if (!importStr.trim()) return;
    setImporting(true);
    try {
      const r = await api.importExchangeString(server.id, importStr.trim());
      setMapGen(r.mapGen);
      setMapSettings(r.mapSettings ?? null);
      setImportStr('');
      toastSuccess('Imported — review the sliders, then Save');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const doExport = async () => {
    setExported(null);
    setBusy(true);
    try {
      const r = await api.exportExchangeString(server.id, mapGen);
      setExported(r.exchangeString);
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openAdvanced = (open: boolean) => {
    if (open) {
      setAdvanced(JSON.stringify(mapGen, null, 2));
      setAdvancedErr(null);
    }
  };
  const applyAdvanced = () => {
    try {
      const parsed = JSON.parse(advanced);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('Must be a JSON object');
      }
      setMapGen(parsed as MapGenSettings);
      setAdvancedErr(null);
      toastSuccess('Applied to the editor — Save to persist');
    } catch (err) {
      setAdvancedErr((err as Error).message);
    }
  };

  return (
    <div className="panel">
      <PanelHead
        title="Map generation"
        note={
          <>
            These are used when this server&apos;s world is made, at its first start. After that they can&apos;t be changed.
            {mapSettings && ' Enemy, pollution and research settings from a World Gen Preset or map string will be used too.'}
          </>
        }
        actions={
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        }
      />

      {/* Import / export exchange strings */}
      <Collapsible
        title="Import / export a map exchange string"
        hint="Paste a string to load its settings, or export the current ones to share"
        style={{ marginBottom: 14 }}
      >
        <div className="small muted mb-8">
          Paste a <span className="mono">&gt;&gt;&gt;…&lt;&lt;&lt;</span> string from Factorio's map
          generator (needs the same Factorio version and mods as this server). It populates the
          sliders below and attaches its map settings.
        </div>
        <textarea
          rows={3}
          placeholder=">>>…<<<"
          className="mono"
          value={importStr}
          onChange={(e) => setImportStr(e.target.value)}
        />
        <div className="row mt-8">
          <Button disabled={importing || !importStr.trim()} onClick={() => void doImport()}>
            {importing ? 'Importing…' : 'Import string'}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void doExport()}>
            Export current as string
          </Button>
        </div>
        {exported && (
          <div className="exchange-export">
            <code className="mono">{exported}</code>
            <Button size="small" onClick={() => void run(() => copyText(exported), 'Exchange string copied')}>
              Copy exchange string
            </Button>
          </div>
        )}
      </Collapsible>

      {server.modpackMounted && server.appliedModpackId ? (
        <ServerWorld
          templateId={server.appliedModpackId}
          value={mapGen}
          mapSettings={mapSettings}
          onChange={setMapGen}
          onSeed={(seed) => setMapGen((g) => g && { ...g, seed })}
          onMapSettings={setMapSettings}
        />
      ) : (
        <>
          <div className="mb-12">
            <GameModeSelect value={mode} onChange={(m) => void changeMode(m)} modeIssues={imageInfo?.modeIssues} />
            {mode === 'modded' && (
              <div className="row mt-8 items-center gap-12">
                <Button disabled={busy} onClick={() => void detectResources()}>
                  {busy ? 'Detecting…' : 'Detect resources from mods'}
                </Button>
                <span className="small muted">
                  Runs this server's mods once to load their resource controls into the sliders.
                </span>
              </div>
            )}
          </div>
          <ServerMapGenEditor mapSettings={mapSettings} onMapSettings={setMapSettings} serverId={server.id} value={mapGen} onChange={setMapGen} mode={mode} />
        </>
      )}

      {/* Advanced raw-JSON escape hatch */}
      <Collapsible
        title="Advanced — raw map-gen-settings JSON"
        hint="Escape hatch for anything the sliders don't cover"
        onOpenChange={openAdvanced}
        style={{ marginTop: 12 }}
      >
        <div className="small muted mb-8">
          Applying updates the editor; Save persists it.
        </div>
        <textarea
          rows={12}
          className="mono"
          value={advanced}
          onChange={(e) => setAdvanced(e.target.value)}
          style={{ fontSize: 12 }}
        />
        {advancedErr && (
          <div className="small text-red mt-4">
            {advancedErr}
          </div>
        )}
        <div className="row mt-8">
          <Button onClick={applyAdvanced}>Apply JSON to editor</Button>
        </div>
      </Collapsible>
    </div>
  );
}
