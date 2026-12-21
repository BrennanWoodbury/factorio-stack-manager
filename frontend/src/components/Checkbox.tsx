import type { ReactNode } from 'react';

/**
 * A checkbox with its label beside it, lined up the same everywhere. `onChange` gets the
 * new value. Give `aria-label` when the visible text alone doesn't say what it turns on,
 * as "Enabled" in a list of mods.
 */
export function Checkbox({ checked, onChange, label, disabled, title, className, small = false, ...aria }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
  className?: string;
  /** Smaller text, for toolbars. */
  small?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
}) {
  return (
    <label className={['checkbox', small && 'small', className].filter(Boolean).join(' ')} title={title}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} {...aria} />
      <span>{label}</span>
    </label>
  );
}
