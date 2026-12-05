import { Button } from './Button';
import Close from '@mui/icons-material/Close';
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
          <div key={i} className="row items-center">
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
              <Button
                variant="danger-ghost"
                iconOnly
                icon={<Close fontSize="small" />}
                title="Remove"
                aria-label={`Remove ${shown[i] || 'this name'}`}
                onClick={() => onChange(shown.filter((_, j) => j !== i))}
                style={{ flex: '0 0 auto' }}
              />
            )}
          </div>
        ))}
      </div>
      <div className="row mt-12 items-center">
        {!disabled && <Button onClick={add}>{addLabel}</Button>}
        <span className="small muted">{note}</span>
      </div>
    </>
  );
}
