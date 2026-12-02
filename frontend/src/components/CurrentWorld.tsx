import type { SaveList, Server, ServerHistory } from '../types';
import { localDate } from './CheckpointDialog';
import { IconWorld } from './icons';

export function CurrentWorld({ history, catalog, server }: { history: ServerHistory; catalog: SaveList; server: Server }) {
  const run = history.runs[0];
  const latest = history.checkpoints.find(c => c.runId === run?.id);
  // A freshly restored run can start at an older checkpoint than the highest serial.
  const serial = latest?.serial ?? run?.sourceSerial;
  const selected = catalog.saves.find(save => save.name === catalog.selected);
  const named = selected && !selected.working && !/^_autosave\d+$/.test(selected.name);
  const sameFile = named && !history.pendingSource && !server.generateNewSave;
  const fileIsSource = sameFile && (run?.source === 'Original run' || run?.source === `Save ${selected.name}`);
  const source = run?.source === 'Original run' ? 'Original world' : run?.source;
  let current = fileIsSource ? selected.name : source ?? 'Server world';
  if (serial != null) current = `Autosave #${serial}`;
  else if (!catalog.saves.length && run?.source === 'Original run') current = 'No saved world yet';
  const checkpoint = latest ?? history.checkpoints.find(c => c.serial === run?.sourceSerial);
  const savedAt = checkpoint?.createdAt ?? (fileIsSource ? selected.modifiedAt : undefined);
  let nextStart: string;
  if (server.generateNewSave) nextStart = 'A new world will be generated on next start.';
  else if (history.pendingSource) nextStart = `Queued for next start · ${history.pendingSource}`;
  else if (serial != null && catalog.selectedCheckpointSerial === serial) nextStart = 'Resumes on next start.';
  else if (catalog.selectedCheckpointSerial != null) nextStart = `Next start loads Autosave #${catalog.selectedCheckpointSerial}.`;
  else if (selected) nextStart = named ? `Next start loads ${selected.name}.` : 'Next start loads the configured server save.';
  else nextStart = catalog.saves.length ? 'Next start falls back to the newest save on disk.' : 'No saved world is available to load.';

  return <section className="panel current-world" aria-labelledby="current-world-title">
    <div className="current-world-icon"><IconWorld size={28} /></div>
    <div>
      <h2 id="current-world-title">Current world</h2>
      <div className="world-name">{current}</div>
      <p>{nextStart}</p>
    </div>
    {savedAt && <div className="world-time small muted">{latest ? 'Latest autosave' : 'Saved'}<br /><time dateTime={savedAt}>{localDate(savedAt)}</time></div>}
  </section>;
}
