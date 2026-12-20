import { useState } from 'react';
import { api } from '../api';
import type { Notification } from '../types';
import { HistoryList, type HistoryEntry } from './HistoryList';
import { Panel } from './Panel';
import { useLoad } from '../useLoad';
import { t } from '../i18n';

type Kind = Notification['kind'];

const KINDS: Record<Kind, { label: string; filter: string; tone: HistoryEntry['tone'] }> = {
  success: { get label() { return t('fsm_history_panel.done'); }, get filter() { return t('fsm_history_panel.done'); }, tone: 'good' },
  error: { get label() { return t('fsm_history_panel.error'); }, get filter() { return t('fsm_history_panel.errors'); }, tone: 'bad' },
  info: { get label() { return t('fsm_history_panel.info'); }, get filter() { return t('fsm_history_panel.info'); }, tone: 'plain' },
};

/** Notification History: every notification that showed up under the bell, cleared there or not. */
export function FsmHistoryPanel() {
  const [show, setShow] = useState<Kind | 'all'>('all');
  const { data, error } = useLoad(() => api.notifications(), [], { every: 5000 });
  const all = data?.notifications ?? null;
  const shown: HistoryEntry[] | null = all && all
    .filter((n) => show === 'all' || n.kind === show)
    .map((n) => ({ ...n, label: KINDS[n.kind].label, tone: KINDS[n.kind].tone, failed: n.kind === 'error' }));

  return (
    <Panel
      title={t('fsm_history_panel.history')}
      titleId="fsm-history-title"
      note={t('fsm_history_panel.note')}
      actions={
        <select className="w-auto" aria-label={t('fsm_history_panel.show')} value={show} onChange={(e) => setShow(e.target.value as Kind | 'all')}>
          <option value="all">{t('fsm_history_panel.everything')}</option>
          {Object.entries(KINDS).map(([key, k]) => <option key={key} value={key}>{k.filter}</option>)}
        </select>
      }
    >
      <HistoryList
        error={error}
        entries={shown}
        label={t('fsm_history_panel.entries')}
        empty={all?.length === 0 ? t('fsm_history_panel.empty') : t('fsm_history_panel.empty_kind')}
      />
    </Panel>
  );
}
