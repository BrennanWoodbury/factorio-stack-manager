import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * The one popup every dialog in the app is built on: a dimmed backdrop, a panel, a title,
 * the content, and a row of buttons. Escape and a click on the backdrop close it, unless
 * `closeDisabled` (while something is working). For a yes/no question use ConfirmDialog or
 * askConfirm/askText (ConfirmHost); build anything bigger on this.
 */
export function Modal({
  title,
  label,
  size = 'small',
  bare = false,
  headerActions,
  actions,
  closeDisabled = false,
  onClose,
  children,
}: {
  /** Shown at the top, and names the dialog for screen readers. */
  title?: ReactNode;
  /** Names the dialog when there's no title. */
  label?: string;
  /** small: a question (400px); medium: a form or list (560px); large: a table (900px). */
  size?: 'small' | 'medium' | 'large';
  /** No panel or title: the children fill the dimmed screen, as an enlarged picture. */
  bare?: boolean;
  /** Buttons beside the title, such as Close. */
  headerActions?: ReactNode;
  /** Buttons along the bottom, right-aligned; the main one last. */
  actions?: ReactNode;
  closeDisabled?: boolean;
  onClose: () => void;
  children?: ReactNode;
}) {
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  const locked = useRef(closeDisabled);
  locked.current = closeDisabled;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !locked.current) close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const dismiss = () => !closeDisabled && onClose();

  return createPortal(
    <div className={`modal-backdrop${bare ? ' modal-bare' : ''}`} onClick={dismiss}>
      {bare ? (
        <div role="dialog" aria-modal="true" aria-label={label}>{children}</div>
      ) : (
        <div
          className={`panel modal modal-${size}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
          aria-label={title ? undefined : label}
          onClick={(e) => e.stopPropagation()}
        >
          {(title || headerActions) && (
            <div className="modal-head">
              {title && <h3 id={titleId}>{title}</h3>}
              {headerActions && <div className="row">{headerActions}</div>}
            </div>
          )}
          <div className="modal-body">{children}</div>
          {actions && <div className="row modal-actions">{actions}</div>}
        </div>
      )}
    </div>,
    document.body,
  );
}
