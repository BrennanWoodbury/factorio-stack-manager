import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DraftSummary, DraftTest, PackDownloads, TemplateEvent } from '../types';
import { toastError, toastSuccess } from '../ui';
import { DraftTestPanel } from './DraftTestPanel';
import { ConfirmDialog } from './ConfirmDialog';

/** Testing, publishing and discarding a draft. */
export function DraftBar({ id, draftOf, unsaved, downloads, servers, reloadKey, onPublished, onDiscarded, onMissing, hasMod, onAddMod }: {
  id: string;
  draftOf: string | null;
  unsaved: boolean;
  downloads: PackDownloads | null;
  /** Servers using the live version. */
  servers: string[];
  /** Changing this reads the changes again. */
  reloadKey: unknown;
  onPublished: (liveId: string) => void;
  onDiscarded: () => void;
  /** The test found mods that have to be added. */
  onMissing: () => void;
  hasMod: (name: string) => boolean;
  onAddMod: (name: string) => Promise<void>;
}) {
  const [summary, setSummary] = useState<DraftSummary | null>(null);
  const [test, setTest] = useState<DraftTest | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** What was typed; until then the suggestion is used. */
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const revision = downloads?.revision;

  useEffect(() => {
    let stopped = false;
    api.draftChanges(id).then((r) => {
      if (stopped) return;
      setSummary(r);
      setFailed(null);
    }).catch(() => {});
    return () => {
      stopped = true;
    };
  }, [id, reloadKey, revision]);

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
          : test?.state !== 'passed' || !test.current
            ? test?.state === 'running' ? 'Waiting for the mod test. Click Looks good when it is.' : 'Test the mods first. The test has to pass.'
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
      <DraftTestPanel
        id={id}
        revision={revision}
        reloadKey={reloadKey}
        onTest={setTest}
        hasMod={hasMod}
        onAddMod={onAddMod}
        blocked={unsaved ? 'Update the draft first.' : !downloads?.ready ? 'Wait for every mod to download.' : null}
      />
      <div className="draft-publish">
        {summary?.warning && <div className="small mod-failed">{summary.warning}</div>}
        {failed && <div className="small mod-failed" style={{ whiteSpace: 'pre-wrap' }} role="alert">{failed}</div>}
        {servers.length > 0 && <div className="small">Publishing affects: {servers.join(', ')}</div>}
        <textarea aria-label="Publish note" placeholder="What changed? (required)" required rows={2} maxLength={4000} value={note} onChange={(e) => setTyped(e.target.value)} />
        <div className="draft-actions">
          <button
            className="primary"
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
          </button>
          {draftOf && (
            <button className="danger ghost" disabled={busy} onClick={() => setDiscarding(true)}>
              Discard draft
            </button>
          )}
        </div>
        <div className="small muted draft-blocked">{blocked}</div>
      </div>
      {discarding && draftOf && (
        <ConfirmDialog
          title="Discard this draft?"
          body="Its downloads stop and all of its changes are deleted. The live version stays as it is."
          confirmLabel="Discard draft"
          onCancel={() => setDiscarding(false)}
          onConfirm={() => {
            setDiscarding(false);
            void act(async () => {
              await api.discardTemplateDraft(draftOf);
              toastSuccess('Draft discarded');
              onDiscarded();
            });
          }}
        />
      )}
    </section>
  );
}

/** What each published version changed, in the publisher's words. */
export function TemplateHistory({ id }: { id: string }) {
  const [events, setEvents] = useState<TemplateEvent[] | null>(null);
  useEffect(() => {
    let stopped = false;
    api
      .templateHistory(id)
      .then((r) => !stopped && setEvents(r.events))
      .catch((err: Error) => toastError(err.message));
    return () => {
      stopped = true;
    };
  }, [id]);
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>History</h2>
      {events?.length === 0 && <div className="small muted">Nothing published yet.</div>}
      {events?.map((e) => (
        <div key={e.id} style={{ padding: '8px 0', borderTop: '1px solid var(--border)' }}>
          <div className="small muted">{new Date(e.at).toLocaleString()}</div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{e.note || 'No note'}</div>
        </div>
      ))}
    </div>
  );
}
