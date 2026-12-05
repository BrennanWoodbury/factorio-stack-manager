import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { TabBar } from './PageHeader';
import { TabHead } from './ServerConfiguration';
import AddIcon from '@mui/icons-material/Add';
import { api } from '../api';
import type { Modpack } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { CloneDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { DeleteTemplateDialog } from './DeleteTemplateDialog';
import { isCustomized, ResetTemplateDialog } from './ResetTemplateDialog';

/** The shared modpack registry: list, create, import. */
export function ModpacksView({
  onOpen,
  onNew,
  presets,
  presetsOpen = false,
  onPresetsOpen,
}: {
  onOpen: (id: string) => void;
  onNew: () => void;
  /** The World Gen Presets every template can use, shown in a tab of their own. */
  presets?: ReactNode;
  presetsOpen?: boolean;
  onPresetsOpen?: (open: boolean) => void;
}) {
  const [packs, setPacks] = useState<Modpack[]>([]);
  const [cloning, setCloning] = useState<Modpack | null>(null);
  const [discarding, setDiscarding] = useState<Modpack | null>(null);
  const [removing, setRemoving] = useState<Modpack | null>(null);
  const [resetting, setResetting] = useState<Modpack | null>(null);
  const [tab, setTab] = useState<'builtin' | 'custom' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.listModpacks();
      setPacks(r.modpacks);
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const importFile = async (file: File) => {
    try {
      const manifest = JSON.parse(await file.text());
      const r = await api.importModpack(manifest);
      toastSuccess(`Imported "${r.pack.name}"`);
      await load();
      onOpen(r.pack.id);
    } catch (err) {
      toastError(`Import failed: ${(err as Error).message}`);
    }
  };

  const lists = { custom: packs.filter((p) => !p.builtin), builtin: packs.filter((p) => p.builtin) };
  // Your own first, once there are any.
  const active = tab ?? (lists.custom.length > 0 ? 'custom' : 'builtin');
  const tabs = (
    <TabBar
      sub
      label="Server Template sections"
      tabs={[
        ['builtin', `Built-in (${lists.builtin.length})`],
        ['custom', `Custom (${lists.custom.length})`],
        ...(presets ? [['presets', 'World Gen Presets'] as const] : []),
      ] as const}
      current={presetsOpen && presets ? 'presets' : active}
      onChange={(k) => {
        if (k === 'presets') return onPresetsOpen?.(true);
        setTab(k);
        onPresetsOpen?.(false);
      }}
    />
  );
  if (presetsOpen && presets) {
    return (
      <>
        {tabs}
        {presets}
      </>
    );
  }

  return (
    <>
      {tabs}
      <input
        ref={fileRef}
        type="file"
        accept=".json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importFile(f);
        }}
      />
      <TabHead
        description="Each template holds mods, World Gen Presets and settings. Servers change only when you publish."
        actions={<>
          <button className="ghost" onClick={() => fileRef.current?.click()}>
            Import
          </button>
          <button className="primary" onClick={onNew}>
            <AddIcon fontSize="inherit" /> New template
          </button>
        </>}
      />

      {lists[active].length === 0 && (
        <div className="panel muted">
          {active === 'custom' ? 'No custom templates yet. Make a new one or clone a built-in one.' : 'No built-in templates.'}
        </div>
      )}

      {lists[active].map((p) => (
        <div key={p.id} className="template-group">
        <div className="server-card" onClick={() => onOpen(p.id)}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 15 }}>{p.name} <span className={`small ${p.published ? 'muted' : 'mod-waiting'}`}>{p.builtin ? 'Built-in' : p.published ? 'Live' : 'Not published'}{p.runsVersion ? ` · Factorio ${p.runsVersion}` : ''}</span>{p.held && <span className="small mod-waiting"> {p.runsVersion ? `Factorio ${p.held.version} on hold` : 'Mods need attention'}</span>}{p.modUpdates && p.modUpdates.updates.length > 0 && <span className="small mod-updates-badge"> {p.modUpdates.updates.length} mod update{p.modUpdates.updates.length === 1 ? '' : 's'}</span>}</div>
            <div className="small muted">
              {p.modCount} mod{p.modCount === 1 ? '' : 's'}
              {' · '}
              {p.templateCount} preset{p.templateCount === 1 ? '' : 's'}
              {p.description ? ` · ${p.description}` : ''}
            </div>
          </div>
          <div className="row template-buttons">
            <button className="small" onClick={(e) => { e.stopPropagation(); onOpen(p.id); }}>
              {p.published ? 'View' : 'Edit'}
            </button>
            <button className="ghost small" onClick={(e) => { e.stopPropagation(); setCloning(p); }}>
              Clone
            </button>
            <a href={api.exportModpackUrl(p.id)} onClick={(e) => e.stopPropagation()}>
              <button className="ghost small">Export</button>
            </a>
            {p.builtin ? (
              <button
                className="danger ghost small"
                disabled={!isCustomized(p)}
                title={isCustomized(p) ? undefined : 'It is already as it came'}
                onClick={(e) => {
                  e.stopPropagation();
                  setResetting(p);
                }}
              >
                Reset
              </button>
            ) : (
              <button
                className="danger ghost small"
                onClick={(e) => {
                  e.stopPropagation();
                  setRemoving(p);
                }}
              >
                Delete
              </button>
            )}
          </div>
        </div>
        {p.draftId && (
          <div className="server-card template-draft" onClick={() => onOpen(p.draftId!)}>
            <div>
              <strong>Draft</strong>
              <div className="small muted info-note">Not live yet</div>
            </div>
            <div className="row template-buttons">
              <button className="small" onClick={(e) => { e.stopPropagation(); onOpen(p.draftId!); }}>
                Resume
              </button>
              <button className="danger ghost small" onClick={(e) => { e.stopPropagation(); setDiscarding(p); }}>
                Discard
              </button>
            </div>
          </div>
        )}
        </div>
      ))}

      {cloning && <CloneDialog id={cloning.id} name={cloning.name} onCancel={() => setCloning(null)} onCloned={onOpen} />}
      {discarding && (
        <ConfirmDialog
          title={`Discard the draft of "${discarding.name}"?`}
          body="Its downloads stop and all of its changes are deleted. The live version stays as it is."
          confirmLabel="Discard draft"
          onCancel={() => setDiscarding(null)}
          onConfirm={() => {
            const { id } = discarding;
            setDiscarding(null);
            void run(() => api.discardTemplateDraft(id), 'Draft discarded').then(load);
          }}
        />
      )}
      {resetting && (
        <ResetTemplateDialog
          template={resetting}
          onCancel={() => setResetting(null)}
          onReset={() => {
            setResetting(null);
            void load();
          }}
        />
      )}
      {removing && (
        <DeleteTemplateDialog
          template={removing}
          onCancel={() => setRemoving(null)}
          onDeleted={() => {
            setRemoving(null);
            void load();
          }}
        />
      )}
    </>
  );
}
