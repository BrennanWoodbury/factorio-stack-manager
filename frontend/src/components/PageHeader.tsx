import type { ReactNode } from 'react';
import { Button } from './Button';
import { DocsLink } from './DocsLink';
import type { DocsPage } from '../website';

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

interface TabsProps<K extends string> {
  /** Names the tabs for screen readers, such as "Global Config sections". */
  label: string;
  /** [key, label] or [key, label, { disabled, title }]. Leave a tab out to hide it. */
  tabs: readonly (readonly [K, ReactNode] | readonly [K, ReactNode, TabOptions])[];
  current: K;
  onChange: (key: K) => void;
  /** The website's page about the open tab, linked at the end of the row. */
  docs?: DocsPage;
}

/** What both kinds of tabs do. It has no look of its own: each kind brings its own classes. */
function Tabs<K extends string>({ label, tabs, current, onChange, docs, barClass, tabClass }: TabsProps<K> & { barClass: string; tabClass: string }) {
  return (
    <nav className={barClass} aria-label={label}>
      {tabs.map(([key, text, options]) => (
        <Button
          key={key}
          type="button"
          className={`${tabClass} ${current === key ? 'active' : ''}`}
          aria-current={current === key ? 'page' : undefined}
          disabled={options?.disabled}
          title={options?.title}
          onClick={() => onChange(key)}
        >
          {text}
        </Button>
      ))}
      {docs && <DocsLink page={docs} />}
    </nav>
  );
}

/** A page's main tabs, under its title. For tabs inside one of those, or inside a step or panel, use `SubTabs`. */
export function TabBar<K extends string>(props: TabsProps<K>) {
  return <Tabs {...props} barClass="tabs" tabClass="tab" />;
}

/**
 * The smaller tabs inside a tab, for big, separate jobs done one at a time, such as a template's
 * Mods and Add Mods. Short or related lists are `PanelSection`s instead. Styled apart from `TabBar`, so either can change alone.
 */
export function SubTabs<K extends string>(props: TabsProps<K>) {
  return <Tabs {...props} barClass="sub-tabs" tabClass="sub-tab" />;
}
