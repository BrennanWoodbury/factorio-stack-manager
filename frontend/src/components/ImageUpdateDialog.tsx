import { useEffect, useId, useRef } from 'react';
import type { ImageUpdateCheck } from '../types';

export function ImageUpdateDialog({ check, busy, onClose, onApply }: {
  check: ImageUpdateCheck;
  busy: boolean;
  onClose: () => void;
  onApply: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const firstStart = check.currentId === null && !check.available;
  const heading = firstStart ? 'Image ready for first start'
    : check.available ? 'Server image update available' : 'Server image is up to date';
  const showIds = check.available && check.currentVersion === check.targetVersion;
  return (
    <dialog ref={dialogRef} className="image-update-dialog" aria-labelledby={title}
      onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
      <h2 id={title}>{heading}</h2>
      <p className="small muted mono">{check.image}</p>
      <dl>
        <dt>Current image</dt>
        <dd className="mono">{check.currentVersion ?? check.currentId ?? (firstStart ? 'No container yet' : 'Container missing')}
          {showIds && check.currentVersion && <div className="small muted">{check.currentId}</div>}
        </dd>
        {(firstStart || check.available) && <>
          <dt>{firstStart ? 'Image for first start' : 'Available image'}</dt>
          <dd className="mono">{check.targetVersion ?? check.targetId}
            {showIds && check.targetVersion && <div className="small muted">{check.targetId}</div>}
          </dd>
        </>}
      </dl>
      {check.available && <p>{check.running
        ? 'The server will restart to apply the update.'
        : 'The server will stay stopped and use the updated image on its next start.'}</p>}
      <div className="row history-actions">
        <button autoFocus disabled={busy} onClick={onClose}>{check.available ? 'Cancel' : 'Close'}</button>
        {check.available && <button className="primary" disabled={busy} onClick={onApply}>
          {busy ? 'Applying…' : 'Apply update'}
        </button>}
      </div>
    </dialog>
  );
}
