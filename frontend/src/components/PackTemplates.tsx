import { useRef, useState } from 'react';
import { TabHead } from './ServerConfiguration';
import AddIcon from '@mui/icons-material/Add';
import { api } from '../api';
import type { MapGenTemplate } from '../types';
import { run, toastError } from '../ui';
import { ClonePresetDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';

/** The world-generation templates that belong to a modpack. */
export function PackTemplates({
  packId = null,
  templates,
  readOnly = false,
  onOpen,
  onOpenPreset,
  onChanged,
}: {
  /** null: the list every template can use, under Server Templates → World Gen Presets. */
  packId?: string | null;
  readOnly?: boolean;
  templates: MapGenTemplate[];
  onOpen: (templateId: string) => void;
  /** Open a preset that may be in another template, such as this one's draft. */
  onOpenPreset: (packId: string | null, presetId: string) => void;
  onChanged: () => void;
}) {
  const global = packId === null;
  const own = templates.filter((t) => t.modpackId === packId);
  const lists = { builtin: templates.filter((t) => t.builtin), global: templates.filter((t) => !t.builtin) };
  const [cloning, setCloning] = useState<MapGenTemplate | null>(null);
  const [removing, setRemoving] = useState<MapGenTemplate | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const importFile = async (file: File) => {
    try {
      const manifest = JSON.parse(await file.text());
      if (await run(() => api.importMapGenTemplate(manifest, packId ?? undefined), 'World Gen Preset imported')) {
        onChanged();
      }
    } catch {
      toastError('Not a valid World Gen Preset file');
    }
  };

  const fileInput = (
    <input
      ref={fileRef}
      type="file"
      accept=".json,application/json"
      style={{ display: 'none' }}
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) void importFile(f);
        e.target.value = '';
      }}
    />
  );
  const actions = (
    <>
      {!readOnly && <button className="ghost" onClick={() => fileRef.current?.click()}>
        Import
      </button>}
      {!readOnly && <button className="primary" onClick={() => onOpen('new')}>
        <AddIcon fontSize="inherit" /> New World Gen Preset
      </button>}
    </>
  );
  const description = global
    ? 'World settings every Server Template can use. Templates also have their own, with settings for their mods.'
    : "This template's own world settings, with its mods' planets and settings. Built-in and custom World Gen Presets are under Server Templates → World Gen Presets.";

  const rows = (shown: MapGenTemplate[], empty: string) => (
    <>
      {shown.length === 0 && <div className="small muted">{empty}</div>}
      {shown.map((t) => (
        <div key={t.id} className="spread" style={{ padding: '8px 0', borderTop: '1px solid var(--border)' }}>
          <div>
            <strong>{t.name}</strong>
            {t.seedLocked && <span className="small muted"> · seed {String(t.settings.seed)}</span>}
            {t.seedChanges && t.seedChanges.length > 0 && (
              <div className="small mod-waiting">Its world may be different now. Open it to see why.</div>
            )}
            {t.description && <div className="small muted">{t.description}</div>}
          </div>
          <div className="row">
            <button className="small" onClick={() => onOpen(t.id)}>
              {readOnly || t.builtin ? 'View' : 'Edit'}
            </button>
            <button className="ghost small" onClick={() => setCloning(t)}>
              Clone
            </button>
            <a href={api.exportMapGenTemplateUrl(t.id)}>
              <button className="ghost small">Export</button>
            </a>
            {!readOnly && !t.builtin && <button className="danger ghost small" onClick={() => setRemoving(t)}>
              Delete
            </button>}
          </div>
        </div>
      ))}
    </>
  );

  const dialogs = (
    <>
      {cloning && (
        <ClonePresetDialog
          id={cloning.id}
          name={cloning.name}
          from={cloning.modpackId}
          onCancel={() => setCloning(null)}
          onCloned={(pack, preset) => {
            onChanged();
            onOpenPreset(pack, preset);
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Delete "${removing.name}"?`}
          body="Servers already created from this World Gen Preset keep their settings."
          confirmLabel="Delete World Gen Preset"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const { id } = removing;
            setRemoving(null);
            void run(() => api.deleteMapGenTemplate(id), 'World Gen Preset deleted').then(onChanged);
          }}
        />
      )}
    </>
  );

  if (global) {
    return (
      <>
        {fileInput}
        <TabHead description={description} actions={actions} />
        <section className="panel" aria-label="Custom World Gen Presets">
          <h3 className="preset-list-title">Custom ({lists.global.length})</h3>
          {rows(lists.global, 'No custom World Gen Presets yet. Make one, or clone a built-in one.')}
        </section>
        <section className="panel" aria-label="Built-in World Gen Presets">
          <h3 className="preset-list-title">Built-in ({lists.builtin.length})</h3>
          {rows(lists.builtin, 'No built-in World Gen Presets.')}
        </section>
        {dialogs}
      </>
    );
  }
  return (
    <div className="panel">
      <div className="mod-header">
        <div className="mod-header-title">
          <h2>World Gen Presets</h2>
          <div className="small muted info-note">{description}</div>
        </div>
        <div className="mod-header-buttons">
          {fileInput}
          {actions}
        </div>
      </div>
      {rows(own, 'No World Gen Presets of its own yet. Make one, or clone a built-in or custom one into it from Server Templates → World Gen Presets.')}
      {dialogs}
    </div>
  );
}
