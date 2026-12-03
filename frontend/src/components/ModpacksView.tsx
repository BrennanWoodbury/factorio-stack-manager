import { useCallback, useEffect, useRef, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import { api } from '../api';
import type { Modpack } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { CloneDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';

/** The shared modpack registry: list, create, import. */
export function ModpacksView({
  onOpen,
  onNew,
}: {
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const [packs, setPacks] = useState<Modpack[]>([]);
  const [cloning, setCloning] = useState<Modpack | null>(null);
  const [discarding, setDiscarding] = useState<Modpack | null>(null);
  const [removing, setRemoving] = useState<Modpack | null>(null);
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

  return (
    <>
      <div className="panel">
        <div className="spread">
          <div>
            <h2 style={{ margin: 0 }}>Server Templates</h2>
            <div className="small muted" style={{ marginTop: 4 }}>
              Each template holds a mod pack and the world gen presets made for it. Servers change only when you publish.
            </div>
          </div>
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
          <div className="row">
            <button className="ghost" onClick={() => fileRef.current?.click()}>
              Import…
            </button>
            <button className="primary" onClick={onNew}>
              <AddIcon fontSize="inherit" /> New template
            </button>
          </div>
        </div>
      </div>

      {packs.length === 0 && <div className="panel muted">No templates yet.</div>}

      {packs.map((p) => (
        <div key={p.id} className="template-group">
        <div className="server-card" onClick={() => onOpen(p.id)}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 15 }}>{p.name} <span className={`small ${p.published ? 'muted' : 'mod-waiting'}`}>{p.builtin ? 'Built-in' : p.published ? 'Live' : 'Not published'}{p.runsVersion ? ` · Factorio ${p.runsVersion}` : ''}</span>{p.held && <span className="small mod-waiting"> {p.runsVersion ? `Factorio ${p.held.version} on hold` : 'Mods need attention'}</span>}</div>
            <div className="small muted">
              {p.modCount} mod{p.modCount === 1 ? '' : 's'}
              {' · '}
              {p.templateCount} preset{p.templateCount === 1 ? '' : 's'}
              {p.description ? ` · ${p.description}` : ''}
            </div>
          </div>
          <div className="row" style={{ alignItems: 'center' }}>
            <button className="ghost small" onClick={(e) => { e.stopPropagation(); setCloning(p); }}>
              Clone
            </button>
            <a href={api.exportModpackUrl(p.id)} onClick={(e) => e.stopPropagation()}>
              <button className="ghost small">Export</button>
            </a>
            <button
              hidden={p.builtin}
              className="danger ghost small"
              onClick={(e) => {
                e.stopPropagation();
                setRemoving(p);
              }}
            >
              Delete
            </button>
          </div>
        </div>
        {p.draftId && (
          <div className="server-card template-draft" onClick={() => onOpen(p.draftId!)}>
            <div>
              <strong>Draft</strong> <span className="small muted">Not live yet</span>
            </div>
            <div className="row">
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
      {removing && (
        <ConfirmDialog
          title={`Delete "${removing.name}"?`}
          body={
            (removing.templateCount > 0
              ? `Its ${removing.templateCount} preset(s) will be deleted too. `
              : '') + 'Servers using it keep their current mods and worlds.'
          }
          confirmLabel="Delete template"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const { id } = removing;
            setRemoving(null);
            void run(() => api.deleteModpack(id), 'Template deleted').then(load);
          }}
        />
      )}
    </>
  );
}
