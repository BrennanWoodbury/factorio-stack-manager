import { t } from '../i18n';
/** "Loading…", the same everywhere. `panel` when it stands in for a whole panel. */
export function Loading({ text = t('loading.loading'), panel = false, small = false }: { text?: string; panel?: boolean; small?: boolean }) {
  return <div className={[panel && 'panel', small && 'small', 'muted'].filter(Boolean).join(' ')}>{text}</div>;
}

/** Why something couldn't be loaded or done, in red. */
export function ErrorLine({ message }: { message: string | null | undefined }) {
  return message ? <div className="small mod-failed" role="alert">{message}</div> : null;
}
