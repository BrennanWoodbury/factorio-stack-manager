import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react';
import ArrowBack from '@mui/icons-material/ArrowBack';
import { t } from '../i18n';

/**
 * How a button looks. Pick by what it does:
 *   primary       the main action of a page or dialog (one per place)
 *   default       an ordinary action
 *   ghost         a quiet action: Cancel, Close, Back, secondary row actions
 *   danger        something destructive, as the confirm in a dialog
 *   danger-ghost  a destructive row action, as Delete in a list
 *   tint-*        a colored server control: green start, red stop, blue update, accent restart
 */
export type ButtonVariant =
  | 'default' | 'primary' | 'ghost' | 'danger' | 'danger-ghost'
  | 'tint-green' | 'tint-red' | 'tint-blue' | 'tint-accent';

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  default: '',
  primary: 'primary',
  ghost: 'ghost',
  danger: 'danger',
  'danger-ghost': 'danger ghost',
  'tint-green': 'tint-green',
  'tint-red': 'tint-red',
  'tint-blue': 'tint-blue',
  'tint-accent': 'tint-accent',
};

interface Look {
  variant?: ButtonVariant;
  /** small: in rows, tables and panel headers. */
  size?: 'normal' | 'small';
  /** An MUI icon shown before the text, lined up with it. */
  icon?: ReactNode;
  /** Only the icon shows; give an aria-label. */
  iconOnly?: boolean;
}

/** The classes a Button with this look has. For the rare element that only needs to look like one. */
export function buttonClass({ variant = 'default', size = 'normal', icon, iconOnly }: Look, extra?: string): string {
  return [VARIANT_CLASS[variant], size === 'small' && 'small', icon != null && !iconOnly && 'icon-text', iconOnly && 'icon-only', extra]
    .filter(Boolean)
    .join(' ');
}

/**
 * Every button in the app. Use `variant` and `size` for how it looks rather than a
 * className; className is only for layout extras. Other props go to the <button>.
 */
export function Button({ variant, size, icon, iconOnly, className, children, ...rest }: Look & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={buttonClass({ variant, size, icon, iconOnly }, className) || undefined} {...rest}>
      {icon}
      {!iconOnly && children}
    </button>
  );
}

/** A link that looks like a Button: downloads, exports, and going to another page. */
export function ButtonLink({ variant, size, icon, className, children, ...rest }: Look & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a className={buttonClass({ variant, size, icon }, `button-link ${className ?? ''}`.trim())} {...rest}>
      {icon}
      {children}
    </a>
  );
}

/** "← Back to …": the way back out of a page or step. `children` is where it goes back to. */
export function BackButton({ children = t('button.back'), ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { children?: ReactNode }) {
  return (
    <Button variant="ghost" icon={<ArrowBack fontSize="inherit" />} {...rest}>
      {children}
    </Button>
  );
}
