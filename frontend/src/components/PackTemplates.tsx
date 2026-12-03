import { useRef, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import { api } from '../api';
import type { MapGenTemplate } from '../types';
import { run, toastError } from '../ui';
import { ClonePresetDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';

/** The world-generation templates that belong to a modpack. */
export function PackTemplates({
  packId,
  templates,
  readOnly = false,
  onOpen,
  onOpenPreset,
  onChanged,
}: {
  packId: string;
  readOnly?: boolean;
  templates: MapGenTemplate[];
  onOpen: (templateId: string) => void;
  /** Open a preset that may be in another template, such as this one's draft. */
  onOpenPreset: (packId: string, presetId: string) => void;
  onChanged: () => void;
}) {
  // Custom first once there are any, so a fresh copy is in view.
  const [tab, setTab] = useState<'builtin' | 'custom'>(() => (templates.some((t) => !t.builtin) ? 'custom' : 'builtin'));
  const lists = { builtin: templates.filter((t) => t.builtin), custom: templates.filter((t) => !t.builtin) };
  const [cloning, setCloning] = useState<MapGenTemplate | null>(null);
  const [removing, setRemoving] = useState<MapGenTemplate | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const importFile = async (file: File) => {
    try {
      const manifest = JSON.parse(await file.text());
      if (await run(() => api.importMapGenTemplate(manifest, packId), 'Preset imported')) {
        setTab('custom');
        onChanged();
      }
    } catch {
      toastError('Not a valid template JSON file');
    }
  };

  return (
    <div className="panel">
      <div className="spread" style={{ marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>World Gen Presets ({templates.length})</h2>
          <div className="small muted" style={{ marginTop: 4 }}>
            World settings for this template. Its mods decide which planets and settings appear.
          </div>
        </div>
        <div className="row">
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
            Import JSON
          </button>}
          {!readOnly && <button className="primary" onClick={() => {
            setTab('custom');
            onOpen('new');
          }}>
            <AddIcon fontSize="inherit" /> New preset
          </button>}
        </div>
      </div>

      <nav className="tabs server-tabs" aria-label="Preset sections">
        {([['builtin', 'Built-in'], ['custom', 'Custom']] as const).map(([key, label]) => (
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

      {lists[tab].length === 0 && (
        <div className="small muted">
          {tab === 'custom' ? 'No custom presets yet. Clone a built-in preset or make a new one.' : 'No built-in presets here.'}
        </div>
      )}
      {lists[tab].map((t) => (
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
            <button className="small" onClick={() => setCloning(t)}>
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
          live={readOnly}
          onCancel={() => setCloning(null)}
          onCloned={(pack, preset) => {
            if (!readOnly) setTab('custom');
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
