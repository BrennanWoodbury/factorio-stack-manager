import { t } from '../i18n';

/**
 * How many things wait for you, as a small copper number on a button or tab: templates with a
 * draft or updates, new notifications. Nothing at zero, "99+" above 99. Put it straight inside
 * the button; in the top bar it then sits on the button's corner. Screen readers skip the number,
 * so say the count in the button's `title` or `aria-label`.
 */
export function CountBadge({ count = 0 }: { count?: number }) {
  if (count <= 0) return null;
  return <span className="count-badge" aria-hidden="true">{count > 99 ? '99+' : count}</span>;
}

/** The `title` of a button counting templates: its tooltip, and what a screen reader says after its name. */
export function updateCountTitle(count = 0): string | undefined {
  return count > 0 ? t('update_count.waiting', { count }) : undefined;
}
