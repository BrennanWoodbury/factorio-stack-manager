import { useState } from 'react';
import { api } from '../api';
import type { DraftSource, NewServerFlow } from '../types';
import { toastError } from '../ui';
import { IconUpload, IconWorld } from './icons';

const WAYS: { flow: NewServerFlow; source: DraftSource; title: string; blurb: string; Icon: (p: { size?: number }) => JSX.Element }[] = [
  {
    flow: 'quick',
    source: 'generate',
    title: 'Quick start',
    blurb: 'A new world from your default template and preset. Give it a name and create it.',
    Icon: IconWorld,
  },
  {
    flow: 'import',
    source: 'save',
    title: 'Bring a server from elsewhere',
    blurb: 'Upload a save from another host. Its mods become a new template, and the save becomes the world.',
    Icon: IconUpload,
  },
  {
    flow: 'custom',
    source: 'generate',
    title: 'Custom',
    blurb: 'Choose the template, the world (new, map string or a save) and the settings, step by step.',
    Icon: IconWorld,
  },
];

/** The template a new server starts with: the one asked for, the default, or a built-in. */
async function startingTemplate(asked: string | null): Promise<string | null> {
  const [{ modpacks }, defaults] = await Promise.all([api.listModpacks(), api.getGlobalDefaults().catch(() => null)]);
  const usable = modpacks.filter((t) => t.published !== false && !t.draftOf);
  const pick = (id: string | null | undefined) => (id && usable.some((t) => t.id === id) ? id : null);
  return pick(asked) ?? pick(defaults?.defaults.modpackId) ?? usable.find((t) => t.builtin)?.id ?? usable[0]?.id ?? null;
}

/** Make a new-server draft in a flow, with the asked-for or default template, and return its id. */
export async function startNewServer(flow: NewServerFlow, templateId: string | null, step?: string): Promise<string> {
  const way = WAYS.find((w) => w.flow === flow)!;
  const { draft } = await api.createDraft({ source: way.source });
  await api.updateDraft(draft.id, { flow, ...(step ? { step } : {}) });
  if (flow !== 'import') {
    const template = await startingTemplate(templateId);
    if (template) await api.setDraftTemplate(draft.id, template);
  }
  return draft.id;
}

/** How to start a new server. Each way makes a draft, which saves as you go. */
export function NewServerStart({ templateId, onStarted, onClose }: {
  /** A template to start with, such as from a template's group on the dashboard. */
  templateId: string | null;
  onStarted: (draftId: string) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const start = async (way: (typeof WAYS)[number]) => {
    setBusy(true);
    try {
      onStarted(await startNewServer(way.flow, templateId));
    } catch (err) {
      toastError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <>
      <button className="ghost" onClick={onClose} style={{ marginBottom: 14 }}>
        ← Back to Servers
      </button>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>New server</h2>
        <div className="small muted" style={{ marginBottom: 14 }}>How do you want to start?</div>
        <div className="new-server-ways">
          {WAYS.map((w) => (
            <button key={w.flow} className="ghost new-server-way" disabled={busy} onClick={() => void start(w)}>
              <span style={{ color: 'var(--accent)', display: 'flex' }}><w.Icon size={26} /></span>
              <strong>{w.title}</strong>
              <span className="small muted">{w.blurb}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
