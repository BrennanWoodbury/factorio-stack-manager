/** Factorio usernames, one per row, with at least one row to type into. */
export function NameRows({ rows, onChange, addLabel, note, disabled = false }: {
  rows: string[];
  onChange: (rows: string[]) => void;
  addLabel: string;
  note: string;
  disabled?: boolean;
}) {
  const shown = rows.length > 0 ? rows : [''];
  const add = () => onChange([...shown, '']);
  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {shown.map((name, i) => (
          <div key={i} className="row" style={{ alignItems: 'center' }}>
            <input
              className="grow mono"
              placeholder="Factorio username"
              disabled={disabled}
              value={name}
              onChange={(e) => onChange(shown.map((x, j) => (j === i ? e.target.value : x)))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') add();
              }}
            />
            {!disabled && (
              <button
                className="danger ghost"
                title="Remove"
                onClick={() => onChange(shown.filter((_, j) => j !== i))}
                style={{ flex: '0 0 auto' }}
              >
                ✕
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="row" style={{ marginTop: 10, alignItems: 'center' }}>
        {!disabled && <button onClick={add}>{addLabel}</button>}
        <span className="small muted">{note}</span>
      </div>
    </>
  );
}
