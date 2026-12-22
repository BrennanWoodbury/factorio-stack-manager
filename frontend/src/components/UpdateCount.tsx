import { t } from '../i18n';

/**
 * How many templates have a draft or updates that wait for you, as a small copper number on a button or tab;
 * nothing at zero. Give the button `updateCountTitle(count)` as its `title`: that is the tooltip,
 * and what a screen reader says after the button's name.
 */
export function UpdateCount({ count = 0 }: { count?: number }) {
  if (count === 0) return null;
  return <span className="update-count" aria-hidden="true">{count}</span>;
}

export function updateCountTitle(count = 0): string | undefined {
  return count > 0 ? t('update_count.waiting', { count }) : undefined;
}
