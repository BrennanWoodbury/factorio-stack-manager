import { useRef, useState } from 'react';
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
  /** null: the global list on the Presets page. */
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
  const [picked, setTab] = useState<'builtin' | 'global' | null>(null);
  const lists = { builtin: templates.filter((t) => t.builtin), global: templates.filter((t) => !t.builtin) };
  // Opens on your own presets when there are any, like Server Templates.
  const tab = picked ?? (lists.global.length > 0 ? 'global' : 'builtin');
  const shown = global ? lists[tab] : own;
  const [cloning, setCloning] = useState<MapGenTemplate | null>(null);
  const [removing, setRemoving] = useState<MapGenTemplate | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const importFile = async (file: File) => {
    try {
      const manifest = JSON.parse(await file.text());
      if (await run(() => api.importMapGenTemplate(manifest, packId ?? undefined), 'Preset imported')) {
        setTab('global');
        onChanged();
      }
    } catch {
      toastError('Not a valid preset file');
    }
  };

  return (
    <div className="panel">
      <div className="mod-header">
        <div className="mod-header-title">
          <h2>{global ? 'Presets' : 'World Gen Presets'}</h2>
          <div className="small muted info-note">
            {global
              ? 'World settings every Server Template can use. Templates also have their own, with settings for their mods.'
              : "This template's own world settings, with its mods' planets and settings. Built-in and custom presets are on the Presets page."}
          </div>
        </div>
        <div className="mod-header-buttons">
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
          {!readOnly && <button className="ghost" onClick={() => fileRef.current?.click()}>
            Import
          </button>}
          {!readOnly && <button className="primary" onClick={() => {
            setTab('global');
            onOpen('new');
          }}>
            <AddIcon fontSize="inherit" /> New preset
          </button>}
        </div>
      </div>

      {global && (
        <nav className="tabs server-tabs" aria-label="Preset sections">
          {([['builtin', 'Built-in'], ['global', 'Custom']] as const).map(([key, label]) => (
            <button
              key={key}
              className={`tab ${tab === key ? 'active' : ''}`}
              aria-current={tab === key ? 'page' : undefined}
              onClick={() => setTab(key)}
            >
              {label} ({lists[key].length})
            </button>
          ))}
        </nav>
      )}

      {shown.length === 0 && (
        <div className="small muted">
          {!global
            ? 'No presets of its own yet. Make one, or clone a built-in or custom preset into it from the Presets page.'
            : tab === 'global' ? 'No custom presets yet. Make one, or clone a built-in one.' : 'No built-in presets.'}
        </div>
      )}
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

      {cloning && (
        <ClonePresetDialog
          id={cloning.id}
          name={cloning.name}
          from={cloning.modpackId}
          onCancel={() => setCloning(null)}
          onCloned={(pack, preset) => {
            if (pack === null) setTab('global');
            onChanged();
            onOpenPreset(pack, preset);
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Delete "${removing.name}"?`}
          body="Servers already created from this preset keep their settings."
          confirmLabel="Delete preset"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const { id } = removing;
            setRemoving(null);
            void run(() => api.deleteMapGenTemplate(id), 'Preset deleted').then(onChanged);
          }}
        />
      )}
    </div>
  );
}
