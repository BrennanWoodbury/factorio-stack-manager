import { useEffect, useState } from 'react';

/** Why the first preview is slow. Waits a second, so nothing flashes when it is quick. */
export function PreviewStarting() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  if (!show) return null;
  return (
    <div className="small muted preview-starting" role="status">
      Starting a temporary Factorio container with this template&apos;s mods. This takes a moment the first time, then
      previews are quicker.
    </div>
  );
}
