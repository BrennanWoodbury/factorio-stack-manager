import { Button } from './Button';
import Close from '@mui/icons-material/Close';
import { t } from '../i18n';

/** The longest player name the server takes, as `playerNameSchema` on the backend. */
export const PLAYER_NAME_MAX = 100;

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
              placeholder={t('name_rows.factorio_username')}
              disabled={disabled}
              value={name}
              aria-invalid={name.trim().length > PLAYER_NAME_MAX || undefined}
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
                title={t('name_rows.remove')}
                aria-label={t('name_rows.remove_value1', { value1: shown[i] || 'this name' })}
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
