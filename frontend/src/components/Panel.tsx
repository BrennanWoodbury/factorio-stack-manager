import type { ReactNode } from 'react';
import { HelpTip } from './FieldHelp';

/**
 * A panel's header row: its title, an optional note under it, and buttons on the right.
 * Every panel with a title uses this (directly, or through Panel), so they line up the same.
 */
export function PanelHead({ title, titleId, note, actions }: {
  title: ReactNode;
  /** For aria-labelledby on the panel. */
  titleId?: string;
  note?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mod-header">
      <div className="mod-header-title">
        <h2 id={titleId}>{title}</h2>
        {note && <div className="small muted info-note">{note}</div>}
      </div>
      {actions && <div className="mod-header-buttons">{actions}</div>}
    </div>
  );
}

/**
 * A boxed section of a page. With a title it gets a PanelHead; `label` names it for screen
 * readers when there's no title. For the description and buttons above a tab's panel, see
 * TabHead.
 */
export function Panel({ title, titleId, note, actions, label, className, children }: {
  title?: ReactNode;
  titleId?: string;
  note?: ReactNode;
  actions?: ReactNode;
  label?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section
      className={`panel${className ? ` ${className}` : ''}`}
      aria-label={label}
      aria-labelledby={!label && titleId ? titleId : undefined}
    >
      {title && <PanelHead title={title} titleId={titleId} note={note} actions={actions} />}
      {children}
    </section>
  );
}

/** A part of a panel under its own heading, set off by a line. What it covers goes in `note`, behind a help icon. */
export function PanelSection({ id, title, note, actions, className, children }: {
  id?: string;
  title: string;
  note?: string;
  /** Buttons right of the heading. */
  actions?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const heading = <div className="help-label"><strong>{title}</strong>{note && <HelpTip name={title} text={note} />}</div>;
  return (
    <section id={id} className={`panel-section${className ? ` ${className}` : ''}`} aria-label={title}>
      {actions ? <div className="spread">{heading}{actions}</div> : heading}
      {children}
    </section>
  );
}

/**
 * One setting: its name with what it does under it, its control, and `side`, such as a button
 * back to the default. All three line up on the control's own line, whatever is under them.
 */
export function SettingRow({ label, htmlFor, about, side, inherited = false, children }: {
  label: string;
  /** The control's id. Left out for a group of controls with their own labels. */
  htmlFor?: string;
  about?: ReactNode;
  side?: ReactNode;
  /** Its value comes from somewhere else, so it is faded until it's set here. */
  inherited?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`setting-row${inherited ? ' is-inherited' : ''}`}>
      <div className="setting-label">
        <label htmlFor={htmlFor}>{label}</label>
        {about && <div className="small muted">{about}</div>}
      </div>
      <div className="setting-control">{children}</div>
      <div className="small muted setting-side">{side}</div>
    </div>
  );
}
