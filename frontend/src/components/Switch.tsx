import { t } from '../i18n';

/**
 * A setting that is on or off, with a small slider right of its name. For one that changes what
 * the page shows below it; a plain option is a Checkbox.
 */
export function Switch({ label, checked, onChange, disabled, title }: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Why it's disabled. */
  title?: string;
}) {
  return (
    <label className="switch" title={title}>
      <span>{label}</span>
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="small muted" aria-hidden>{checked ? t('switch.on') : t('switch.off')}</span>
    </label>
  );
}
