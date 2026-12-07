import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DraftTest, PackDownloads, TemplateEvent } from '../types';
import { toastError, toastSuccess } from '../ui';
import { DraftTestPanel } from './DraftTestPanel';
import { HistoryList, type HistoryEntry } from './HistoryList';
import { Panel } from './Panel';
import { Button } from './Button';
import { useLoad } from '../useLoad';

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
    try {
      await work();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const note = typed ?? summary?.suggestedNote ?? '';
  const blocked = unsaved
    ? 'Update the draft first.'
    : !downloads
      ? 'Checking mods…'
      : !downloads.ready
        ? `${downloads.done} of ${downloads.total} mods are ready.`
        : draftOf && summary && !summary.changed
          ? 'Nothing has changed yet.'
          : summary?.needsTest !== false && (test?.state !== 'passed' || !test.current)
            ? test?.state === 'running' ? 'Waiting for the mod test. Click Looks good when it is.' : draftOf ? 'Test the mods first. The mods, their settings or the Factorio version changed, so a passed test is needed.' : 'Test the mods first. A new template needs a passed test.'
            : !note.trim()
              ? 'Write a note about what changed.'
              : null;

  return (
    <section className="panel draft-bar" aria-label="Draft">
      <div className="draft-summary">
        <strong>{draftOf ? 'Draft' : 'Not published yet'}</strong>
        <div className="small muted info-note">
          {draftOf ? 'Servers keep using the live version until you publish.' : 'Servers can use this after you publish it.'}
        </div>
      </div>
      {summary?.needsTest === false ? (
        <section className="draft-test" aria-label="Mod test">
          <strong>No test needed</strong>
          <div className="small muted info-note mb-8">
            {builtin
              ? "A built-in template's mods and Factorio version never change, so its drafts never need a test."
              : 'Only World Gen Presets or config differ from the live version, and they don\'t change what Factorio loads. Change a mod, its settings or the Factorio version and a test is needed again.'}
          </div>
        </section>
      ) : <DraftTestPanel
        id={id}
        revision={revision}
        reloadKey={reloadKey}
        onTest={setTest}
        hasMod={hasMod}
        onAddMod={onAddMod}
        blocked={unsaved ? 'Update the draft first.' : !downloads?.ready
          ? downloads && downloads.total > 0 ? `Waiting for mods to download: ${downloads.done} of ${downloads.total} ready.` : 'Waiting for mods to download.'
          : null}
      />}
      <div className="draft-publish">
        {summary?.warning && <div className="small mod-failed">{summary.warning}</div>}
        {failed && <div className="small mod-failed pre-wrap" role="alert">{failed}</div>}
        {servers.length > 0 && <div className="small">Publishing affects: {servers.join(', ')}</div>}
        <textarea aria-label="Publish note" placeholder="What changed? (required)" required rows={2} maxLength={4000} value={note} onChange={(e) => setTyped(e.target.value)} />
        <div className="draft-actions">
          <Button
            variant="primary"
            disabled={busy || !!blocked}
            onClick={() =>
              void act(async () => {
                setFailed(null);
                const r = await api.publishTemplate(id, note).catch((err: Error) => {
                  setFailed(err.message);
                  throw new Error('Not published');
                });
                toastSuccess('Published');
                onPublished(r.id);
              })
            }
          >
            {busy ? 'Publishing…' : 'Publish'}
          </Button>
        </div>
        <div className="small muted draft-blocked">{blocked}</div>
      </div>
    </section>
  );
}

/** The tag for a template history line: who made the version, and how. */
function templateTag(e: TemplateEvent): Pick<HistoryEntry, 'label' | 'tone'> {
  if (e.by === 'FSM') return { label: 'Update', tone: 'change' };
  if (e.note.startsWith('Reset to the built-in version')) return { label: 'Reset', tone: 'change' };
  return { label: 'Published', tone: 'good' };
}

/** What each published version changed, in the publisher's words. Laid out like a server's History. */
export function TemplateHistory({ id }: { id: string }) {
  const { data, error } = useLoad(() => api.templateHistory(id), [id]);
  const events: TemplateEvent[] | null = data?.events ?? null;
  return (
    <Panel
      title="History"
      titleId="template-history-title"
      note="Each published version of this template, newest first: its note, any update FSM made to it, and who did each."
    >
      <HistoryList
        error={error}
        entries={events && events.map((e) => ({
          id: e.id,
          at: e.at,
          ...templateTag(e),
          message: e.note || 'No note',
          by: e.by || 'Unknown',
        }))}
        label="Published versions"
        empty="Nothing published yet."
      />
    </Panel>
  );
}
