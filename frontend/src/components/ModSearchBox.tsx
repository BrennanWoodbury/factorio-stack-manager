import { fmtDownloads, useModSearch } from '../useModSearch';
import { ModDependencyDialog } from './ModDependencyDialog';

/**
 * Debounced Factorio Mod Portal search box with a results list. Reused by the
 * per-server Mods tab and the new-server wizard.
 *
 * Add resolves the mod's dependencies first. When it needs nothing the user
 * doesn't already have, it is added straight away; otherwise a dialog lists what
 * would come with it and `onAdd` fires once per mod only after approval.
 */
export function ModSearchBox({
  onAdd,
  installed,
}: {
  onAdd: (name: string) => void;
  /** Names already in the caller's list — drives "Added" and dependency pruning. */
  installed: string[];
}) {
  // One call per mod: the callers own their own list state, and each already
  // ignores names it holds.
  const { query, setQuery, results, searching, resolving, add, pending, confirm, cancel } = useModSearch(
    installed,
    (mods) => mods.forEach((m) => onAdd(m.name)),
  );
  const isAdded = (name: string) => installed.includes(name);

  return (
    <div>
      <label style={{ marginTop: 0 }}>Search the mod portal</label>
      <input
        placeholder="e.g. space exploration, bob, logistics…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {searching && <div className="small muted" style={{ marginTop: 8 }}>Searching…</div>}

      {results.length > 0 && (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {results.map((r) => {
            const added = isAdded(r.name);
            return (
              <div
                key={r.name}
                className="spread"
                style={{
                  alignItems: 'flex-start',
                  background: 'var(--panel-2)',
                  borderRadius: 6,
                  padding: '10px 12px',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div>
                    <strong>{r.title}</strong> <span className="small muted">by {r.owner}</span>
                  </div>
                  <div className="small mono muted">{r.name}</div>
                  {r.summary && (
                    <div
                      className="small muted"
                      style={{
                        marginTop: 4,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                      }}
                    >
                      {r.summary}
                    </div>
                  )}
                  <div className="small muted" style={{ marginTop: 4 }}>
                    ⬇ {fmtDownloads(r.downloadsCount)}
                    {r.latestVersion ? ` · v${r.latestVersion}` : ''}
                    {r.factorioVersion ? ` · Factorio ${r.factorioVersion}` : ''}
                  </div>
                </div>
                <button disabled={added || resolving !== undefined} onClick={() => void add(r.name)}>
                  {added ? 'Added' : resolving === r.name ? 'Checking…' : 'Add'}
                </button>
              </div>
            );
          })}
        </div>
      )}
      {query.trim().length >= 2 && !searching && results.length === 0 && (
        <div className="small muted" style={{ marginTop: 8 }}>
          No matching mods.
        </div>
      )}

      {pending && (
        <ModDependencyDialog resolution={pending} onCancel={cancel} onConfirm={confirm} />
      )}
    </div>
  );
}
