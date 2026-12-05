import type { ReactNode } from 'react';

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
