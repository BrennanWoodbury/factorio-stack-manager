import type { PackDownloads } from '../types';
import { ModItem } from './ModItem';
import { inDownloads, ModState } from './ModListBuilder';

const SHOWN = ['downloading', 'failed', 'canceled', 'waiting'];

/** Mods being downloaded, and any that didn't make it. Nothing when all is in place. */
export function DownloadsPanel({ downloads, uploaded, tag, onDownload, onCancel }: {
  downloads: PackDownloads | null;
  /** Mods that don't download. */
  uploaded: ReadonlySet<string>;
  tag: string;
  onDownload: (update?: boolean, mod?: string) => void;
  onCancel: (mod: string) => void;
}) {
  const mods = (downloads?.mods ?? [])
    .filter((m) => inDownloads(m) && !uploaded.has(m.name))
    .sort((a, b) => SHOWN.indexOf(a.state) - SHOWN.indexOf(b.state));
  if (!downloads || mods.length === 0) return null;
  return (
    <section className="panel" aria-label="Downloads">
      <div className="spread">
        <h2>Downloads</h2>
        <span className="small muted">
          {downloads.done} of {downloads.total} mods ready
        </span>
      </div>
      <div className="mod-pane-list downloads-list">
        {mods.map((m) => (
          <ModItem
            key={m.name}
            name={m.name}
            tag={tag}
            version={m.version}
            after={<ModState status={m} onRetry={() => onDownload(false, m.name)} onCancel={() => onCancel(m.name)} />}
          />
        ))}
      </div>
    </section>
  );
}
