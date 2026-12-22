import { Button } from './Button';
import Close from '@mui/icons-material/Close';
import { t } from '../i18n';

/** The longest player name the server takes, as `playerNameSchema` on the backend. */
export const PLAYER_NAME_MAX = 100;
/** The longest reason for a kick or ban, as `reasonSchema` on the backend. */
export const REASON_MAX = 200;

/** One word, as Factorio's commands need: `onePlayerSchema` on the backend. */
export const validName = (name: string) => /^\S{1,100}$/.test(name);

export interface NameRow {
  name: string;
  /** Why they're banned; null for a ban made in the game without one. */
  reason?: string | null;
}

/** Factorio usernames, one per row, with at least one row to type into. `reasons` adds a reason to each. */
export function NameRows({ rows, onChange, addLabel, note, reasons = false, disabled = false }: {
  rows: NameRow[];
  onChange: (rows: NameRow[]) => void;
  addLabel: string;
  note: string;
  reasons?: boolean;
  disabled?: boolean;
}) {
  const blank: NameRow = reasons ? { name: '', reason: '' } : { name: '' };
  const shown = rows.length > 0 ? rows : [blank];
  const add = () => onChange([...shown, blank]);
  const set = (i: number, change: Partial<NameRow>) => onChange(shown.map((x, j) => (j === i ? { ...x, ...change } : x)));
  const onEnter = (e: { key: string }) => {
    if (e.key === 'Enter') add();
  };
  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {shown.map(({ name, reason }, i) => (
          <div key={i} className="row items-center">
            <input
              className="grow mono"
              placeholder={t('name_rows.factorio_username')}
              aria-label={reasons ? t('name_rows.factorio_username') : undefined}
              disabled={disabled}
              value={name}
              aria-invalid={name.trim().length > PLAYER_NAME_MAX || undefined}
              onChange={(e) => set(i, { name: e.target.value })}
              onKeyDown={onEnter}
            />
            {reasons && (
              <input
                className="grow"
                placeholder={reason === null ? t('players.no_reason') : t('players.reason')}
                aria-label={name.trim() ? t('name_rows.reason_for', { name: name.trim() }) : t('players.reason')}
                disabled={disabled}
                value={reason ?? ''}
                aria-invalid={(reason ?? '').trim().length > REASON_MAX || undefined}
                onChange={(e) => set(i, { reason: e.target.value })}
                onKeyDown={onEnter}
              />
            )}
            {!disabled && (
              <Button
                variant="danger-ghost"
                iconOnly
                icon={<Close fontSize="small" />}
                title={t('name_rows.remove')}
                aria-label={t('name_rows.remove_value1', { value1: name || 'this name' })}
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
