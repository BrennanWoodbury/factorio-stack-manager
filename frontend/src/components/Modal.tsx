import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * The one popup every dialog in the app is built on: a dimmed backdrop, a panel, a title,
 * the content, and a row of buttons. Escape and a click on the backdrop close it, unless
 * `closeDisabled` (while something is working). For a yes/no question use ConfirmDialog or
 * askConfirm/askText (ConfirmHost); build anything bigger on this.
 *
 * Focus stays inside while it's open: it starts on the dialog (or a field with autoFocus),
 * Tab and Shift+Tab wrap around at the ends, and closing puts focus back where it was.
 */
/** What Tab can stop on. */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  // What had focus before the dialog opened, read before any autoFocus inside it takes over.
  const [opener] = useState(() => document.activeElement);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = dialog.current;
    if (box && !box.contains(document.activeElement)) box.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);
  const trapTab = (e: ReactKeyboardEvent) => {
    const box = dialog.current;
    if (e.key !== 'Tab' || !box) return;
    const stops = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = stops[0];
    const last = stops[stops.length - 1];
    const at = document.activeElement;
    if (!first) e.preventDefault();
    else if (e.shiftKey && (at === first || at === box)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  };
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
        <div ref={dialog} tabIndex={-1} onKeyDown={trapTab} role="dialog" aria-modal="true" aria-label={label}>{children}</div>
      ) : (
        <div
          ref={dialog}
          tabIndex={-1}
          onKeyDown={trapTab}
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
