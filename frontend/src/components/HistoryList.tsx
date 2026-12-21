import type { ReactNode } from 'react';
import { Loading } from './Loading';
import { formatTime } from '../format';

/** One line of any history FSM shows. */
export interface HistoryEntry {
  id: string | number;
  /** ISO time. */
  at: string;
  /** A short tag, such as "Restart". */
  label?: string;
  /** Picks the tag's color: good (green), bad (red), change (orange), or plain. */
  tone?: 'good' | 'bad' | 'change' | 'plain';
  message: ReactNode;
  /** Who did it: Admin, an API key, or FSM. */
  by?: string;
  /** Shown in red, as when something failed. */
  failed?: boolean;
}

/**
 * The list every history uses: a server's History tab, a template's History, and the
 * download history. Newest first is up to the caller. `entries` null means still loading.
 */
export function HistoryList({ entries, empty, label, error }: {
  entries: HistoryEntry[] | null;
  /** What to say when there's nothing. */
  empty: string;
  /** Names the list for screen readers. */
  label: string;
  error?: string | null;
}) {
  if (error) return <div className="small mod-failed">{error}</div>;
  if (entries === null) return <Loading />;
  if (entries.length === 0) return <div className="small muted">{empty}</div>;
  return (
    <table className="history-table" aria-label={label}>
      <tbody>
        {entries.map((e) => (
          <tr key={e.id}>
            <td className="small muted nowrap">{formatTime(e.at)}</td>
            {e.label !== undefined && (
              <td className="nowrap"><span className={`event-kind tone-${e.tone ?? 'plain'}`}>{e.label}</span></td>
            )}
            <td className={e.failed ? 'mod-failed' : undefined} style={{ whiteSpace: 'pre-wrap' }}>{e.message}</td>
            {e.by !== undefined && <td className="small muted nowrap">{e.by}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
