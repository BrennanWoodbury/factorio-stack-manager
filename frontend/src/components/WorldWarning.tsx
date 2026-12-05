import { api } from '../api';
import type { Server } from '../types';
import { run } from '../ui';
import { Button } from './Button';

/** The last start left out mods the world uses. */
export function WorldWarning({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const w = server.worldWarning;
  if (!w) return null;
  return (
    <div className="restart-status" role="status" onClick={(e) => e.stopPropagation()}>
      <div>
        <strong>World started without some mods</strong>
        <div className="small restart-reason" title={w.missing.join(', ')}>
          Missing: {w.missing.join(', ')}
          {w.backup ? `\nBackup: ${w.backup}` : ''}
        </div>
      </div>
      <div className="row">
        <Button size="small" onClick={() => void run(() => api.dismissWorldWarning(server.id)).then(onChanged)}>Dismiss</Button>
      </div>
    </div>
  );
}
