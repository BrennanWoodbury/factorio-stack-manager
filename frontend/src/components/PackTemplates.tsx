import { useRef, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import { api } from '../api';
import type { MapGenTemplate } from '../types';
import { run, toastError } from '../ui';
import { ClonePresetDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { TabBar } from './PageHeader';
import { PanelHead } from './Panel';
import { Button, ButtonLink } from './Button';

/**
 * A Server Template's World Gen Presets: its own, which are made with its mods' settings,
 * and the built-in ones to start from. One of them is the default for its new servers.
 */
export function PackTemplates({
  packId,
  templates,
  readOnly = false,
  defaultPresetId = null,
  onDefault,
  onOpen,
  onOpenPreset,
  onChanged,
}: {
  packId: string;
  readOnly?: boolean;
  /** Its own presets and the built-in ones. */
  templates: MapGenTemplate[];
  /** The preset its new servers start with; null for the built-in Default. */
  defaultPresetId?: string | null;
  onDefault?: (presetId: string | null) => void;
  onOpen: (templateId: string) => void;
  /** Open a preset that may be elsewhere, such as a built-in one or this template's draft. */
  onOpenPreset: (packId: string | null, presetId: string) => void;
  onChanged: () => void;
}) {
  const own = templates.filter((t) => t.modpackId === packId);
  const builtin = templates.filter((t) => t.builtin);
  const isDefault = (t: MapGenTemplate) => (defaultPresetId ? t.id === defaultPresetId : t.builtin && t.name === 'Default');
  // Its own first, once there are any, like Server Templates.
  const [picked, setPicked] = useState<'builtin' | 'custom' | null>(null);
  const tab = picked ?? (own.length > 0 ? 'custom' : 'builtin');
  const [cloning, setCloning] = useState<MapGenTemplate | null>(null);
  const [removing, setRemoving] = useState<MapGenTemplate | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const importFile = async (file: File) => {
    try {
      const manifest = JSON.parse(await file.text());
      if (await run(() => api.importMapGenTemplate(manifest, packId), 'World Gen Preset imported')) {
        setPicked('custom');
        onChanged();
      }
    } catch {
      toastError("That file isn't a World Gen Preset export.");
    }
  };

  const rows = (shown: MapGenTemplate[], empty: string) => (
    <>
      {shown.length === 0 && <div className="small muted">{empty}</div>}
      {shown.map((t) => (
        <div key={t.id} className="spread" style={{ padding: '8px 0', borderTop: '1px solid var(--border)' }}>
          <div>
            <strong>{t.name}</strong>
            {isDefault(t) && <span className="small preset-default"> · Default for new servers</span>}
            {t.seedLocked && <span className="small muted"> · seed {String(t.settings.seed)}</span>}
            {t.seedChanges && t.seedChanges.length > 0 && (
              <div className="small mod-waiting">Its world may be different now. Open it to see why.</div>
            )}
            {t.description && <div className="small muted">{t.description}</div>}
          </div>
          <div className="row">
            {!readOnly && onDefault && !isDefault(t) && (
              <Button variant="ghost" size="small" onClick={() => onDefault(t.builtin && t.name === 'Default' ? null : t.id)}>
                Make default
              </Button>
            )}
            <Button size="small" onClick={() => (t.builtin ? onOpenPreset(null, t.id) : onOpen(t.id))}>
              {readOnly || t.builtin ? 'View' : 'Edit'}
            </Button>
            <Button variant="ghost" size="small" onClick={() => setCloning(t)}>
              Clone
            </Button>
            <ButtonLink variant="ghost" size="small" href={api.exportMapGenTemplateUrl(t.id)}>Export</ButtonLink>
            {!readOnly && !t.builtin && <Button variant="danger-ghost" size="small" onClick={() => setRemoving(t)}>
              Delete
            </Button>}
          </div>
        </div>
      ))}
    </>
  );

  return (
    <>
      <TabBar
        sub
        label="World Gen Preset sections"
        tabs={[['builtin', `Built-in (${builtin.length})`], ['custom', `Custom (${own.length})`]] as const}
        current={tab}
        onChange={setPicked}
      />
      <section className="panel" aria-label={tab === 'custom' ? "This template's World Gen Presets" : 'Built-in World Gen Presets'}>
      <PanelHead
        title={tab === 'custom' ? 'World Gen Presets' : 'Built-in World Gen Presets'}
        note={tab === 'custom'
          ? "This template's own world settings, made with its mods' planets and settings. A new server starts with the default; you can pick another while making it."
          : "Factorio's own presets. Clone one into this template to change it, or make it the default."}
        actions={!readOnly && (
          <>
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
            <Button variant="ghost" onClick={() => fileRef.current?.click()}>
              Import
            </Button>
            <Button variant="primary" onClick={() => onOpen('new')} icon={<AddIcon fontSize="inherit" />}>
              New World Gen Preset
            </Button>
          </>
        )}
      />
        {tab === 'custom'
          ? rows(own, 'None of its own yet. Make one, or clone one from Built-in.')
          : rows(builtin, 'No built-in World Gen Presets.')}
      </section>

      {cloning && (
        <ClonePresetDialog
          id={cloning.id}
          name={cloning.name}
          into={packId}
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
          body={`Servers already created from this World Gen Preset keep their settings.${isDefault(removing) ? ' New servers start with the built-in Default instead.' : ''}`}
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
}
