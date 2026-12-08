import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DraftTest, PackDownloads, TemplateEvent } from '../types';
import { toastSuccess, run } from '../ui';
import { DraftTestPanel } from './DraftTestPanel';
import { HistoryList, type HistoryEntry } from './HistoryList';
import { Panel } from './Panel';
import { Button } from './Button';
import { useLoad } from '../useLoad';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** Testing and publishing a draft. Discarding it is in the template's top bar. */
export function DraftBar({ id, draftOf, builtin = false, unsaved, downloads, servers, reloadKey, onPublished, onMissing, hasMod, onAddMod }: {
  id: string;
  draftOf: string | null;
  /** A built-in template, whose mods never change. */
  builtin?: boolean;
  unsaved: boolean;
  downloads: PackDownloads | null;
  /** Servers using the live version. */
  servers: string[];
  /** Changing this reads the changes again. */
  reloadKey: unknown;
  onPublished: (liveId: string) => void;
  /** The test found mods that have to be added. */
  onMissing: () => void;
  hasMod: (name: string) => boolean;
  onAddMod: (name: string) => Promise<void>;
}) {
  const [test, setTest] = useState<DraftTest | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** What was typed; until then the suggestion is used. */
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const revision = downloads?.revision;
  const { data: summary } = useLoad(() => api.draftChanges(id), [id, reloadKey, revision], { onError: 'silent' });


  // Once per test, so it doesn't fight with switching back.
  const missingIn = test?.current && test.problems.some((p) => p.missing) ? test.startedAt : null;
  const tellMissing = useRef(onMissing);
  tellMissing.current = onMissing;
  useEffect(() => {
    if (missingIn) tellMissing.current();
  }, [missingIn]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    await run(async () => {
      await work();
    });
    setBusy(false);
  };

  const note = typed ?? summary?.suggestedNote ?? '';
  const blocked = unsaved
    ? t('draft_bar.update_the_draft_first')
    : !downloads
      ? t('draft_bar.checking_mods')
      : !downloads.ready
        ? t('draft_bar.done_of_total_mods_are_ready', { done: downloads.done, total: downloads.total })
        : draftOf && summary && !summary.changed
          ? t('draft_bar.nothing_has_changed_yet')
          : summary?.needsTest !== false && (test?.state !== 'passed' || !test.current)
            ? test?.state === 'running' ? t('draft_bar.waiting_for_the_mod_test_click') : draftOf ? t('draft_bar.test_the_mods_first_the_mods') : t('draft_bar.test_the_mods_first_a_new')
            : !note.trim()
              ? t('draft_bar.write_a_note_about_what_changed')
              : null;

  return (
    <section className="panel draft-bar" aria-label={t('draft_bar.draft')}>
      <div className="draft-summary">
        <strong>{draftOf ? t('draft_bar.draft') : t('draft_bar.not_published_yet')}</strong>
        <div className="small muted info-note">
          {draftOf ? t('draft_bar.servers_keep_using_the_live_version') : t('draft_bar.servers_can_use_this_after_you')}
        </div>
      </div>
      {summary?.needsTest === false ? (
        <section className="draft-test" aria-label={t('draft_bar.mod_test')}>
          <strong>{t('draft_bar.no_test_needed')}</strong>
          <div className="small muted info-note mb-8">
            {builtin
              ? t('draft_bar.a_built_in_templates_mods_and')
              : t('draft_bar.only_world_gen_presets_or_config')}
          </div>
        </section>
      ) : <DraftTestPanel
        id={id}
        revision={revision}
        reloadKey={reloadKey}
        onTest={setTest}
        hasMod={hasMod}
        onAddMod={onAddMod}
        blocked={unsaved ? t('draft_bar.update_first') : !downloads?.ready
          ? downloads && downloads.total > 0 ? t('draft_bar.waiting_count', { done: downloads.done, total: downloads.total }) : t('draft_bar.waiting')
          : null}
      />}
      <div className="draft-publish">
        {summary?.warning && <div className="small mod-failed">{summary.warning}</div>}
        {failed && <div className="small mod-failed pre-wrap" role="alert">{failed}</div>}
        {servers.length > 0 && <div className="small"><Trans i18nKey="draft_bar.publishing_affects_2" values={{ value: servers.join(', ') }} /></div>}
        <textarea aria-label={t('draft_bar.publish_note')} placeholder={t('draft_bar.what_changed_required')} required rows={2} maxLength={4000} value={note} onChange={(e) => setTyped(e.target.value)} />
        <div className="draft-actions">
          <Button
            variant="primary"
            disabled={busy || !!blocked}
            onClick={() =>
              void act(async () => {
                setFailed(null);
                const r = await api.publishTemplate(id, note).catch((err: Error) => {
                  setFailed(err.message);
                  throw new Error(t('draft_bar.not_published'));
                });
                toastSuccess(t('draft_bar.published'));
                onPublished(r.id);
              })
            }
          >
            {busy ? t('draft_bar.publishing') : t('draft_bar.publish')}
          </Button>
        </div>
        <div className="small muted draft-blocked">{blocked}</div>
      </div>
    </section>
  );
}

/** The tag for a template history line: who made the version, and how. */
function templateTag(e: TemplateEvent): Pick<HistoryEntry, 'label' | 'tone'> {
  if (e.by === 'FSM') return { label: t('draft_bar.update'), tone: 'change' };
  // Resets written before entries had a kind say so in English.
  if (e.kind === 'reset' || e.note.startsWith('Reset to the built-in version')) return { label: t('draft_bar.reset'), tone: 'change' };
  return { label: t('draft_bar.published'), tone: 'good' };
}

/** What each published version changed, in the publisher's words. Laid out like a server's History. */
export function TemplateHistory({ id }: { id: string }) {
  const { data, error } = useLoad(() => api.templateHistory(id), [id]);
  const events: TemplateEvent[] | null = data?.events ?? null;
  return (
    <Panel
      title={t('draft_bar.history')}
      titleId="template-history-title"
      note={t('draft_bar.each_published_version_of_this_template')}
    >
      <HistoryList
        error={error}
        entries={events && events.map((e) => ({
          id: e.id,
          at: e.at,
          ...templateTag(e),
          message: e.note || t('draft_bar.no_note'),
          by: e.by || t('common.unknown_who'),
        }))}
        label={t('draft_bar.published_versions')}
        empty={t('draft_bar.nothing_published_yet')}
      />
    </Panel>
  );
}
