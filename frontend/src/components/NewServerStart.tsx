import { useState } from 'react';
import { api } from '../api';
import type { DraftSource, NewServerFlow } from '../types';
import { toastError } from '../ui';
import { loadPublishedTemplates, startingTemplate } from '../publishedTemplates';
import { IconUpload, IconWorld } from './icons';
import { BackButton } from './Button';
import { Panel } from './Panel';
import { ChoiceCards } from './ChoiceCards';
import { t } from '../i18n';

const WAYS: { flow: NewServerFlow; source: DraftSource; title: string; blurb: string; Icon: (p: { size?: number }) => JSX.Element }[] = [
  {
    flow: 'quick',
    source: 'generate',
    get title() { return t('new_server_start.quick_start'); },
    get blurb() { return t('new_server_start.a_new_world_from_your_default'); },
    Icon: IconWorld,
  },
  {
    flow: 'import',
    source: 'save',
    get title() { return t('new_server_start.bring_a_save'); },
    get blurb() { return t('new_server_start.upload_a_save_from_another_host'); },
    Icon: IconUpload,
  },
  {
    flow: 'custom',
    source: 'generate',
    get title() { return t('new_server_start.custom'); },
    get blurb() { return t('new_server_start.choose_the_template_the_world_new'); },
    Icon: IconWorld,
  },
];

/** Make a new-server draft in a flow, with the asked-for or default template, and return its id. */
export async function startNewServer(flow: NewServerFlow, templateId: string | null, step?: string): Promise<string> {
  const way = WAYS.find((w) => w.flow === flow)!;
  const { draft } = await api.createDraft({ source: way.source });
  await api.updateDraft(draft.id, { flow, ...(step ? { step } : {}) });
  if (flow !== 'import') {
    const template = startingTemplate(await loadPublishedTemplates(), templateId);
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
      <BackButton className="mb-16" onClick={onClose}>{t('new_server_start.back_to_servers')}</BackButton>
      <Panel title={t('new_server_start.new_server')} note={t('new_server_start.how_do_you_want_to_start')}>
        <ChoiceCards
          disabled={busy}
          choices={WAYS.map((w) => ({ key: w.flow, icon: <w.Icon size={26} />, title: w.title, blurb: w.blurb, onPick: () => void start(w) }))}
        />
      </Panel>
    </>
  );
}
