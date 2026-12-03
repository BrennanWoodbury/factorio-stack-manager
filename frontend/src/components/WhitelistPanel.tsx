import { useCallback, useEffect, useState } from 'react';
import { run, toastError } from '../ui';
import { NameRows } from './NameRows';

/**
 * Reusable Factorio user-list editor: one text input per username, a button to add
 * another entry, and a per-row remove. Used for whitelist and admin-list settings;
 * the parent supplies the labels and load/save calls.
 */
export function WhitelistPanel({
  title,
  description,
  load,
  loadInherited,
  save,
  addLabel = 'Add user to whitelist',
  saveLabel = 'Save whitelist',
  hint,
}: {
  title: string;
  description?: string;
  load: () => Promise<string[]>;
  /** Names from the global list and the server's template. */
  loadInherited?: () => Promise<string[]>;
  save: (names: string[]) => Promise<string[]>;
  addLabel?: string;
  saveLabel?: string;
  /** Footer text given the current count; defaults to whitelist wording. */
  hint?: (count: number) => string;
}) {
  // Keep at least one (empty) row so there's always something to type into.
  const [rows, setRows] = useState<string[]>(['']);
  const [inherited, setInherited] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const hydrate = useCallback(async () => {
    try {
      const names = await load();
      setRows(names.length > 0 ? names : ['']);
      if (loadInherited) setInherited(await loadInherited());
    } catch (err) {
      toastError((err as Error).message);
    }
    // load identity is stable enough for our use (defined inline by parent)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const onSave = async () => {
    setSaving(true);
    const cleaned = rows.map((s) => s.trim()).filter(Boolean);
    await run(async () => {
      const saved = await save(cleaned);
      setRows(saved.length > 0 ? saved : ['']);
    }, `${title} saved`);
    setSaving(false);
  };

  const count = rows.map((s) => s.trim()).filter(Boolean).length;

  return (
    <div className="panel">
      <div className="spread" style={{ marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>{title}</h2>
        <button className="primary" disabled={saving} onClick={() => void onSave()}>
          {saving ? 'Saving…' : saveLabel}
        </button>
      </div>
      {description && (
        <div className="small muted" style={{ marginBottom: 12 }}>
          {description}
        </div>
      )}

      <NameRows
        rows={rows}
        onChange={setRows}
        addLabel={addLabel}
        note={hint
          ? hint(count)
          : count > 0
            ? `${count} player${count === 1 ? '' : 's'} whitelisted.`
            : inherited.length > 0
              ? 'Only the inherited players may join.'
              : 'Empty = whitelist off (everyone may join).'}
      />
      {inherited.length > 0 && <div className="small muted info-note">Inherited: {inherited.join(', ')}</div>}
    </div>
  );
}
