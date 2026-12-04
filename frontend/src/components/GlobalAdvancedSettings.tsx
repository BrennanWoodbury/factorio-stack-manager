import { FieldHelp, HelpLabel } from './FieldHelp';
import { useRef, useState } from 'react';
import type { FactorioSettings } from '../useFactorioSettings';
import { run } from '../ui';

export function GlobalAdvancedSettings({ settings, onSaved, busy }: { settings: FactorioSettings; onSaved: () => void; busy: boolean }) {
  const rawOriginal = useRef<Record<string, unknown>>({});
  const [rawOpen, setRawOpen] = useState(false);
  const [rawText, setRawText] = useState('');
  const [rawError, setRawError] = useState<string | null>(null);
  const { values: s, set } = settings.advanced;
  const str = (k: string) => (typeof s[k] === 'string' ? (s[k] as string) : '');
  const visibility = (s.visibility ?? {}) as { public?: boolean; lan?: boolean };

  const openRaw = () => {
    rawOriginal.current = s;
    setRawText(JSON.stringify(s, null, 2));
    setRawError(null);
    setRawOpen(true);
  };

  const save = async () => {
    if (await run(() => settings.save(settings.advanced), 'Global advanced settings saved')) onSaved();
  };

  return (
    <div className="panel">
      <div className="spread">
        <h2 style={{ margin: 0 }}>Default advanced server settings</h2>
        <button className="primary" disabled={busy || settings.saving} onClick={() => void save()}>
          {settings.saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      <div className="small muted" style={{ marginTop: 4, marginBottom: 12 }}>
        Every server inherits these unless it overrides the field on its own Advanced settings.
        Running servers pick up these defaults on restart. After saving, you can choose whether to restart them now.
      </div>

      <div className="row" style={{ gap: 20, flexWrap: 'wrap' }}>
        <div className="help-label">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={visibility.public === true} onChange={(e) => set('visibility', { ...visibility, public: e.target.checked })} />
            List in public server browser
          </label>
          <FieldHelp topic="List in public server browser" />
        </div>
        <div className="help-label">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={visibility.lan !== false} onChange={(e) => set('visibility', { ...visibility, lan: e.target.checked })} />
            Advertise on LAN
          </label>
          <FieldHelp topic="Advertise on LAN" />
        </div>
        <div className="help-label">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={s.require_user_verification === true} onChange={(e) => set('require_user_verification', e.target.checked)} />
            Require factorio.com verification
          </label>
          <FieldHelp topic="Require factorio.com verification" />
        </div>
      </div>

      <div className="row" style={{ marginTop: 8, gap: 20, flexWrap: 'wrap' }}>
        <div>
          <HelpLabel topic="Allow Lua commands" htmlFor="allow-commands" />
          <select id="allow-commands" value={str('allow_commands') || 'admins-only'} onChange={(e) => set('allow_commands', e.target.value)}>
            <option value="true">true (anyone)</option>
            <option value="false">false (nobody)</option>
            <option value="admins-only">admins-only</option>
          </select>
        </div>
      </div>

      <div className="row" style={{ marginTop: 10, gap: 20, flexWrap: 'wrap' }}>
        <div className="help-label">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={s.auto_pause !== false} onChange={(e) => set('auto_pause', e.target.checked)} />
            Auto-pause when empty
          </label>
          <FieldHelp topic="Auto-pause when empty" />
        </div>
        <div className="help-label">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={s.non_blocking_saving !== false} onChange={(e) => set('non_blocking_saving', e.target.checked)} />
            Non-blocking saving
          </label>
          <FieldHelp topic="Non-blocking saving" />
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        {!rawOpen ? (
          <button className="ghost small" onClick={openRaw}>
            Edit as raw JSON…
          </button>
        ) : (
          <div>
            <textarea className="mono" rows={12} value={rawText} onChange={(e) => setRawText(e.target.value)} />
            {rawError && <div className="small" style={{ color: 'var(--red)', marginTop: 4 }}>{rawError}</div>}
            <div className="row" style={{ marginTop: 8 }}>
              <button
                onClick={() => {
                  try {
                    const p = JSON.parse(rawText);
                    if (typeof p !== 'object' || p === null || Array.isArray(p)) throw new Error('Must be a JSON object');
                    settings.advanced.applyRaw(rawOriginal.current, p);
                    setRawOpen(false);
                    setRawError(null);
                  } catch (err) {
                    setRawError((err as Error).message);
                  }
                }}
              >
                Apply to form
              </button>
              <button className="ghost" onClick={() => setRawOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
