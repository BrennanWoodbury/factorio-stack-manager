import { api } from '../api';
import type { Server } from '../types';
import { run } from '../ui';
import { Button } from './Button';

/** The last start left out mods the world uses, or started from an older save. */
export function WorldWarning({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const w = server.worldWarning;
  if (!w) return null;
  const older = w.olderWorld;
  return (
    <div className="restart-status" role="status" onClick={(e) => e.stopPropagation()}>
      <div>
        {older && (
          <>
            <strong>Started from an older save</strong>
            <div className="small restart-reason">
              Factorio {older.runs} can&apos;t open the world saved in {older.saved}, so it started from {older.started}.
              {'\n'}The newer world is kept as backup &quot;{older.kept}&quot;.
            </div>
          </>
        )}
        {w.missing.length > 0 && (
          <>
            <strong>World started without some mods</strong>
            <div className="small restart-reason" title={w.missing.join(', ')}>
              Missing: {w.missing.join(', ')}
              {w.backup ? `\nBackup: ${w.backup}` : ''}
            </div>
          </>
        )}
      </div>
      <div className="row">
        <Button size="small" onClick={() => void run(() => api.dismissWorldWarning(server.id)).then(onChanged)}>Dismiss</Button>
      </div>
    </div>
  );
}
