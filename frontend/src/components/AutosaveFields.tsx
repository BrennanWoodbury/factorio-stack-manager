import { useEffect, useRef } from 'react';
import type { FactorioSettings } from '../useFactorioSettings';
import { HelpLabel } from './FieldHelp';

const fields = [
  ['autosave_interval', 'Autosave interval (min)'],
  ['autosave_slots', 'Autosave slots'],
] as const;

export function AutosaveFields({ settings, focusInterval }: { settings: FactorioSettings; focusInterval?: boolean }) {
  const interval = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusInterval && settings.loaded) interval.current?.focus();
  }, [focusInterval, settings.loaded]);

  const { autosaves, globalDefaults } = settings;
  return (
    <div className="row" style={{ marginTop: 12, gap: 14, flexWrap: 'wrap' }}>
      {fields.map(([key, label]) => {
        const value = autosaves.values[key];
        return (
          <div key={key}>
            <HelpLabel topic={label} htmlFor={key} />
            <input id={key} ref={key === 'autosave_interval' ? interval : undefined}
              type="number" min={1} required style={{ width: 120 }}
              value={typeof value === 'number' ? value : ''}
              onChange={e => autosaves.set(key, e.target.value === '' ? undefined : Number(e.target.value))} />
            {globalDefaults && <div className="small muted" style={{ marginTop: 4 }}>
              {!settings.isOverridden(autosaves, key) ? 'inherited' : (
                <button type="button" className="ghost small" onClick={() => autosaves.set(key, globalDefaults[key], true)}>
                  ↺ Reset to global default: {String(globalDefaults[key])}
                </button>
              )}
            </div>}
          </div>
        );
      })}
    </div>
  );
}
