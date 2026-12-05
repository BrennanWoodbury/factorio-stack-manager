import type { ReactNode } from 'react';
import { Button } from './Button';

/** A page's big title, an optional line about it, and its buttons on the right. */
export function PageHeader({ title, description, actions }: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div className="page-head-title">
        <h1 className="page-title">{title}</h1>
        {description && <div className="small muted page-head-description">{description}</div>}
      </div>
      {actions && <div className="row page-head-actions">{actions}</div>}
    </div>
  );
}

/** A tab's line about itself and its buttons, under the page's tabs. */
export function TabHead({ description, actions }: { description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head tab-head">
      <div className="page-head-title">{description && <div className="small muted page-head-description">{description}</div>}</div>
      {actions && <div className="row page-head-actions">{actions}</div>}
    </div>
  );
}

/** Turns a tab off, with the reason as its tooltip. */
export interface TabOptions {
  disabled?: boolean;
  title?: string;
}

/**
 * Every row of tabs in the app: a page's tabs under its title, and (with `sub`) the
 * smaller tabs inside a tab, such as Factorio settings / FSM settings. Leave a tab out of
 * `tabs` to hide it.
 */
export function TabBar<K extends string>({ label, tabs, current, sub = false, onChange }: {
  /** Names the tabs for screen readers, such as "Global Config sections". */
  label: string;
  /** Tabs inside another tab, drawn smaller. */
  sub?: boolean;
  /** [key, label] or [key, label, { disabled, title }]. */
  tabs: readonly (readonly [K, ReactNode] | readonly [K, ReactNode, TabOptions])[];
  current: K;
  onChange: (key: K) => void;
}) {
  return (
    <nav className={`tabs server-tabs${sub ? ' sub-tabs' : ''}`} aria-label={label}>
      {tabs.map(([key, text, options]) => (
        <Button
          key={key}
          type="button"
          className={`tab ${current === key ? 'active' : ''}`}
          aria-current={current === key ? 'page' : undefined}
          disabled={options?.disabled}
          title={options?.title}
          onClick={() => onChange(key)}
        >
          {text}
        </Button>
      ))}
    </nav>
  );
}
