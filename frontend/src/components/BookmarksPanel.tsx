import { useState } from 'react';
import { api } from '../api';
import { formatTime } from '../format';
import { toastError, toastSuccess } from '../ui';
import { useLoad } from '../useLoad';
import { Button } from './Button';
import { Panel } from './Panel';

/**
 * The Bookmarked Mods template: where its mods come from, how the last look at the
 * account's bookmarks went, and a button to look now.
 */
export function BookmarksPanel({ id, paused = false, onDraft }: {
  id: string;
  /** The template ignores mod updates, which also stops the bookmarks check. */
  paused?: boolean;
  /** A check made or changed the draft. */
  onDraft: () => void;
}) {
  const { data, reload } = useLoad(() => api.bookmarksCheck(id), [id], { onError: 'silent' });
  const [checking, setChecking] = useState(false);
  const check = data?.check ?? null;

  const checkNow = async () => {
    setChecking(true);
    try {
      const { check: now } = await api.checkBookmarks(id);
      reload();
      if (!now) toastError('Bookmarks aren\'t checked while the template ignores mod updates.');
      else if (now.error) toastError(now.error);
      else if (now?.draft) {
        toastSuccess('Your bookmarks changed, so the draft has them now. Test it, then publish.');
        onDraft();
      } else toastSuccess('The template already has every bookmarked mod.');
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <Panel
      title="Bookmarked mods"
      titleId="bookmarks-title"
      note={
        <>
          Its mods are the ones you bookmarked on the{' '}
          <a href="https://mods.factorio.com" target="_blank" rel="noreferrer">Factorio mod portal</a>, and the mods they need. When your bookmarks
          change, they go into a draft for you to test and publish. The check runs on the schedule in FSM Settings,
          Advanced. To choose mods yourself, clone it.
        </>
      }
      actions={
        <Button size="small" disabled={checking || paused} title={paused ? 'Ignore mod updates is on' : undefined} onClick={() => void checkNow()}>
          {checking ? 'Checking…' : 'Check bookmarks now'}
        </Button>
      }
    >
      <div className="small muted" role="status">
        {paused && <div className="text-warn">Paused: Ignore mod updates is on, so your bookmarks aren&apos;t checked and new ones aren&apos;t added. Turn it off in a draft to resume.</div>}
        {!check
          ? 'Not checked yet.'
          : check.error
            ? <span className="text-red">Last check {formatTime(check.checkedAt)}: {check.error}</span>
            : `Last checked ${formatTime(check.checkedAt)}: ${check.bookmarks} bookmarked ${check.bookmarks === 1 ? 'mod' : 'mods'}.`}
        {check && check.skipped.length > 0 && (
          <div>Left out: {check.skipped.map((s) => `${s.name} (${s.reason})`).join(', ')}</div>
        )}
        {check && check.unchecked.length > 0 && (
          <div>The mod portal didn&apos;t answer for {check.unchecked.join(', ')}, so nothing was removed. The next check tries again.</div>
        )}
      </div>
    </Panel>
  );
}
