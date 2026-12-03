import type { ReactNode } from 'react';
import type { TemplateConfig } from '../types';
import { FieldHelp, hasFieldHelp } from './FieldHelp';
import { NameRows } from './NameRows';

interface Field {
  /** A key of `config`, or of `config.settings` when `game`. */
  key: string;
  label: string;
  game?: boolean;
  kind: 'bool' | 'number' | 'commands' | 'visibility';
  min?: number;
}

const GROUPS: { title: string; fields: Field[] }[] = [
  {
    title: 'Players',
    fields: [
      { key: 'maxPlayers', label: 'Max players (0 = unlimited)', kind: 'number', min: 0 },
      { key: 'require_user_verification', label: 'Require factorio.com verification', game: true, kind: 'bool' },
      { key: 'afk_autokick_interval', label: 'AFK autokick (min, 0=off)', game: true, kind: 'number', min: 0 },
      { key: 'visibility', label: 'Visibility', game: true, kind: 'visibility' },
    ],
  },
  {
    title: 'Gameplay',
    fields: [
      { key: 'allow_commands', label: 'Allow Lua commands', game: true, kind: 'commands' },
      { key: 'auto_pause', label: 'Auto-pause when empty', game: true, kind: 'bool' },
      { key: 'only_admins_can_pause_the_game', label: 'Only admins can pause', game: true, kind: 'bool' },
    ],
  },
  {
    title: 'Autosaves',
    fields: [
      { key: 'autosave_interval', label: 'Autosave interval (min)', game: true, kind: 'number', min: 1 },
      { key: 'autosave_slots', label: 'Autosave slots', game: true, kind: 'number', min: 1 },
      { key: 'non_blocking_saving', label: 'Non-blocking saving', game: true, kind: 'bool' },
    ],
  },
  {
    title: 'Backups',
    fields: [
      { key: 'autoBackup', label: 'Scheduled backups', kind: 'bool' },
      { key: 'backupIntervalMinutes', label: 'Backup every (minutes)', kind: 'number', min: 5 },
      { key: 'backupKeep', label: 'Scheduled backups to keep', kind: 'number', min: 1 },
    ],
  },
];

const LISTS = [
  { key: 'whitelist', title: 'Player whitelist', add: 'Add user to whitelist', empty: 'No players from this template.' },
  { key: 'adminlist', title: 'Server admins', add: 'Add user to admin list', empty: 'No admins from this template.' },
] as const;

const COMMANDS: Record<string, string> = { true: 'Anyone', false: 'Nobody', 'admins-only': 'Admins only' };

type Visibility = { public?: boolean; lan?: boolean };

/** Numbers the server would refuse, so the draft can't be updated with them. */
export function configProblem(config: TemplateConfig): string | null {
  for (const f of GROUPS.flatMap((g) => g.fields)) {
    if (f.kind !== 'number') continue;
    const v = ((f.game ? config.settings : config) as Record<string, unknown> | undefined)?.[f.key];
    if (v !== undefined && !(Number.isInteger(v) && (v as number) >= f.min!)) return `${f.label} must be ${f.min} or more.`;
  }
  return null;
}

/** Settings every server on this template gets, unless the server sets its own. */
export function TemplateConfigTab({ config, globals, readOnly, onChange }: {
  config: TemplateConfig | null;
  globals: Required<TemplateConfig> | null;
  readOnly: boolean;
  onChange: (config: TemplateConfig) => void;
}) {
  if (!config || !globals) return <div className="panel muted">Loading…</div>;
  const problem = configProblem(config);

  const own = (f: Field) => ((f.game ? config.settings : config) as Record<string, unknown> | undefined)?.[f.key];
  const global = (f: Field) => ((f.game ? globals.settings : globals) as Record<string, unknown>)[f.key];
  const set = (f: Field, value: unknown) => {
    const part: Record<string, unknown> = { ...(f.game ? config.settings : config) };
    if (value === undefined) delete part[f.key];
    else part[f.key] = value;
    if (!f.game) return onChange(part as TemplateConfig);
    const { settings: _old, ...rest } = config;
    onChange(Object.keys(part).length > 0 ? { ...rest, settings: part } : rest);
  };

  const control = (f: Field, value: unknown): ReactNode => {
    const id = `config-${f.key}`;
    if (f.kind === 'bool') {
      return <input id={id} type="checkbox" disabled={readOnly} checked={value === true} onChange={(e) => set(f, e.target.checked)} />;
    }
    if (f.kind === 'number') {
      return (
        <input id={id} type="number" min={f.min} disabled={readOnly} value={typeof value === 'number' && !Number.isNaN(value) ? value : ''}
          onChange={(e) => set(f, e.target.value === '' ? Number.NaN : Number(e.target.value))} />
      );
    }
    if (f.kind === 'commands') {
      return (
        <select id={id} disabled={readOnly} value={String(value ?? 'admins-only')} onChange={(e) => set(f, e.target.value)}>
          {Object.entries(COMMANDS).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
        </select>
      );
    }
    const v = { public: false, lan: true, ...(value as Visibility | undefined) };
    return (
      <span className="config-checks">
        <label><input type="checkbox" disabled={readOnly} checked={v.public} onChange={(e) => set(f, { public: e.target.checked, lan: v.lan })} /> Public server list</label>
        <label><input type="checkbox" disabled={readOnly} checked={v.lan} onChange={(e) => set(f, { public: v.public, lan: e.target.checked })} /> LAN</label>
      </span>
    );
  };

  return (
    <div className="panel">
      <div className="mod-header">
        <div className="mod-header-title">
          <h2>Config</h2>
          <div className="small muted info-note">
            Settings for servers that use this template. A server can still set its own. Grey ones come from the global defaults.
          </div>
        </div>
      </div>
      {problem && <div className="small mod-failed" role="alert">{problem}</div>}
      {GROUPS.map((g) => (
        <section key={g.title} className="config-group" aria-label={g.title}>
          <strong>{g.title}</strong>
          {g.fields.map((f) => {
            const mine = own(f);
            const inherited = mine === undefined;
            return (
              <div key={f.key} className={`config-row ${inherited ? 'is-inherited' : ''}`}>
                <span className="help-label">
                  <label htmlFor={f.kind === 'visibility' ? undefined : `config-${f.key}`}>{f.label}</label>
                  {hasFieldHelp(f.label) && <FieldHelp topic={f.label} />}
                </span>
                <span>{control(f, inherited ? global(f) : mine)}</span>
                <span className="small muted">
                  {inherited ? 'Global default' : !readOnly && (
                    <button className="ghost small" aria-label={`Revert ${f.label}`} onClick={() => set(f, undefined)}>
                      Revert to global ({show(f, global(f))})
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </section>
      ))}
      {LISTS.map((l) => {
        const names = config[l.key] ?? [];
        const count = names.filter((n) => n.trim()).length;
        return (
          <section key={l.key} className="config-group" aria-label={l.title}>
            <strong>{l.title}</strong>
            <div className="small muted info-note">
              Added to the global list{globals[l.key].length > 0 ? `: ${globals[l.key].join(', ')}` : ', which is empty'}.
            </div>
            <div className="config-names">
              <NameRows
                rows={names}
                disabled={readOnly}
                addLabel={l.add}
                note={count === 0 ? l.empty : `${count} from this template.`}
                onChange={(rows) => onChange({ ...config, [l.key]: rows })}
              />
            </div>
          </section>
        );
      })}
    </div>
  );
}

function show(f: Field, value: unknown): string {
  if (f.kind === 'bool') return value === true ? 'on' : 'off';
  if (f.kind === 'commands') return COMMANDS[String(value)] ?? String(value);
  if (f.kind === 'visibility') {
    const v = { public: false, lan: true, ...(value as Visibility | undefined) };
    return [v.public && 'public', v.lan && 'LAN'].filter(Boolean).join(' and ') || 'hidden';
  }
  return String(value);
}

/** As it is saved: no blank names. */
export function tidyConfig(config: TemplateConfig): TemplateConfig {
  const out = { ...config };
  for (const { key } of LISTS) {
    const names = (out[key] ?? []).map((n) => n.trim()).filter(Boolean);
    if (names.length > 0) out[key] = names;
    else delete out[key];
  }
  return out;
}
