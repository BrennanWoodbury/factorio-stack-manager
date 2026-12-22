import { useState } from 'react';
import { api } from '../api';
import { formatTime } from '../format';
import { toastError, toastSuccess, run } from '../ui';
import { useLoad } from '../useLoad';
import { Button } from './Button';
import { Panel } from './Panel';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/**
 * The Bookmarked Mods template: where its mods come from, how the last look at the
 * account's bookmarks went, and a button to look now.
 */
export function BookmarksPanel({ id, paused = false, onChecked }: {
  id: string;
  /** The template ignores mod updates, which also stops the bookmarks check. */
  paused?: boolean;
  /** A check finished, which may have flagged the template or cleared its flag. */
  onChecked: () => void;
}) {
  const { data, reload } = useLoad(() => api.bookmarksCheck(id), [id], { onError: 'silent' });
  const [checking, setChecking] = useState(false);
  const check = data?.check ?? null;

  const checkNow = async () => {
    setChecking(true);
    await run(async () => {
      const { check: now } = await api.checkBookmarks(id);
      reload();
      if (!now) toastError(t('bookmarks_panel.bookmarks_arent_checked_while_the_template'));
      else if (now.error) toastError(now.error);
      else if (now.changes) toastSuccess(t('bookmarks_panel.your_bookmarks_differ'));
      else toastSuccess(t('bookmarks_panel.the_template_already_has_every_bookmarked'));
      onChecked();
    });
    setChecking(false);
  };

  return (
    <Panel
      title={t('bookmarks_panel.bookmarked_mods')}
      titleId="bookmarks-title"
      note={
        <>
          {t('bookmarks_panel.its_mods_are_the_ones_you')}{' '}
          <a href="https://mods.factorio.com" target="_blank" rel="noreferrer">{t('bookmarks_panel.factorio_mod_portal')}</a>{t('bookmarks_panel.and_the_mods_they_need_when')}
        </>
      }
      actions={
        <Button size="small" disabled={checking || paused} title={paused ? t('bookmarks_panel.ignore_mod_updates_is_on') : undefined} onClick={() => void checkNow()}>
          {checking ? t('bookmarks_panel.checking') : t('bookmarks_panel.check_bookmarks_now')}
        </Button>
      }
    >
      <div className="small muted" role="status">
        {paused && <div className="text-warn">{t('bookmarks_panel.paused_ignore_mod_updates_is_on')}</div>}
        {!check
          ? t('bookmarks_panel.not_checked_yet')
          : check.error
            ? <span className="text-red"><Trans i18nKey="bookmarks_panel.last_check_2" values={{ value: formatTime(check.checkedAt), error: check.error }} /></span>
            : t('bookmarks_panel.last_checked', { time: formatTime(check.checkedAt), count: check.bookmarks })}
        {check && check.skipped.length > 0 && (
          <div><Trans i18nKey="bookmarks_panel.left_out_2" values={{ value: check.skipped.map((s) => `${s.name} (${s.reason})`).join(', ') }} /></div>
        )}
        {check && check.unchecked.length > 0 && (
          <div><Trans i18nKey="bookmarks_panel.the_mod_portal_didnt_answer_for_2" values={{ value: check.unchecked.join(', ') }} /></div>
        )}
      </div>
    </Panel>
  );
}
