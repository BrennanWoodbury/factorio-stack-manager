import { useEffect, useRef, useState, type ReactNode } from 'react';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import type { ServerConfig } from '../types';
import { FieldHelp, hasFieldHelp } from './FieldHelp';
import { NameRows } from './NameRows';

/** Whose config a page edits: the global defaults, a template's or a server's. */
export type ConfigScope = 'global' | 'template' | 'server';
export type ConfigSource = 'template' | 'global';

/** What a page falls back to for anything it doesn't set. */
export interface ConfigBase {
  config: ServerConfig;
  /** Where a value comes from: the server's template or the global defaults. */
  from: (key: string) => ConfigSource;
  /** Names the page's own lists add to. */
  names: { whitelist: string[]; adminlist: string[] };
}

interface Field {
  /** A key of `config`, or of `config.settings` when `game`. */
  key: string;
  label: string;
  game?: boolean;
  kind: 'bool' | 'number' | 'commands' | 'visibility' | 'password';
  min?: number;
  /** The pages that have it; all when left out. */
  scopes?: ConfigScope[];
}

/** `fsm` groups are what FSM does around the game; the rest go to Factorio. */
const GROUPS: { id: string; title: string; fields: Field[]; note?: string; fsm?: boolean }[] = [
  {
    id: 'players',
    title: 'Players',
    fields: [
      { key: 'maxPlayers', label: 'Max players (0 = unlimited)', kind: 'number', min: 0 },
      { key: 'game_password', label: 'Game password', game: true, kind: 'password' },
      { key: 'require_user_verification', label: 'Require factorio.com verification', game: true, kind: 'bool' },
      { key: 'afk_autokick_interval', label: 'AFK autokick (min, 0=off)', game: true, kind: 'number', min: 0 },
      { key: 'visibility', label: 'Visibility', game: true, kind: 'visibility' },
    ],
  },
  {
    id: 'gameplay',
    title: 'Gameplay',
    fields: [
      { key: 'allow_commands', label: 'Allow Lua commands', game: true, kind: 'commands' },
      { key: 'auto_pause', label: 'Auto-pause when empty', game: true, kind: 'bool' },
      { key: 'only_admins_can_pause_the_game', label: 'Only admins can pause', game: true, kind: 'bool' },
    ],
  },
  {
    id: 'autosaves',
    title: 'Autosaves',
    fields: [
      { key: 'autosave_interval', label: 'Autosave interval (min)', game: true, kind: 'number', min: 1 },
      { key: 'autosave_slots', label: 'Autosave slots', game: true, kind: 'number', min: 1 },
      { key: 'non_blocking_saving', label: 'Non-blocking saving', game: true, kind: 'bool' },
    ],
  },
  {
    id: 'backups',
    title: 'Backups',
    fsm: true,
    note: "A scheduled backup is skipped when the world hasn't changed since the last one: the server is stopped with the same save, or running with its in-game time standing still, as when it's paused with nobody on.",
    fields: [
      { key: 'autoBackup', label: 'Scheduled backups', kind: 'bool' },
      { key: 'backupIntervalMinutes', label: 'Backup every (minutes)', kind: 'number', min: 5 },
      { key: 'backupKeep', label: 'Scheduled backups to keep', kind: 'number', min: 1 },
    ],
  },
  {
    id: 'restarts',
    title: 'Restarts',
    fsm: true,
    note: 'An empty server restarts right away. If players are online, they get a countdown in chat first; its length is under FSM Settings → Advanced.',
    fields: [
      { key: 'autoRestart', label: 'Auto-restart on settings change', kind: 'bool', scopes: ['global', 'server'] },
      { key: 'autoRestartTemplates', label: 'Auto-restart for new template versions', kind: 'bool', scopes: ['global', 'server'] },
      { key: 'autoRestartUpdates', label: 'Auto-restart for game updates', kind: 'bool', scopes: ['global', 'server'] },
    ],
  },
];

const LISTS = [
  { key: 'whitelist', title: 'Player whitelist', add: 'Add user to whitelist' },
  { key: 'adminlist', title: 'Server admins', add: 'Add user to admin list' },
] as const;

const COMMANDS: Record<string, string> = { true: 'Anyone', false: 'Nobody', 'admins-only': 'Admins only' };

const INTRO: Record<ConfigScope, string> = {
  global: 'Every server starts from these. A Server Template or a server can set its own.',
  template: 'Settings for servers that use this template. A server can still set its own. Grey ones come from the global defaults.',
  server: "This server's settings. Grey ones come from its Server Template or the global defaults; change one to set it for this server only. Changes apply at the next start.",
};

const LIST_NOTE: Record<ConfigScope, (n: number) => string> = {
  global: (n) => (n === 0 ? 'Nobody yet.' : `${n} on every server.`),
  template: (n) => (n === 0 ? 'None from this template.' : `${n} from this template.`),
  server: (n) => (n === 0 ? 'None of its own.' : `${n} of its own.`),
};

type Visibility = { public?: boolean; lan?: boolean };

const fieldsFor = (scope: ConfigScope) =>
  GROUPS.map((g) => ({ ...g, fields: g.fields.filter((f) => !f.scopes || f.scopes.includes(scope)) })).filter((g) => g.fields.length > 0);

/** Numbers the server would refuse, so the config can't be saved with them. */
export function configProblem(config: ServerConfig): string | null {
  for (const f of GROUPS.flatMap((g) => g.fields)) {
    if (f.kind !== 'number') continue;
    const v = ((f.game ? config.settings : config) as Record<string, unknown> | undefined)?.[f.key];
    if (v !== undefined && !(Number.isInteger(v) && (v as number) >= f.min!)) return `${f.label} must be ${f.min} or more.`;
  }
  return null;
}

/** As it is saved: no blank names. */
export function tidyConfig<C extends ServerConfig>(config: C): C {
  const out = { ...config };
  for (const { key } of LISTS) {
    const names = (out[key] ?? []).map((n) => n.trim()).filter(Boolean);
    if (names.length > 0) out[key] = names;
    else delete out[key];
  }
  return out;
}

/** The same config, written the same way, so two can be compared. */
export function configKey(config: ServerConfig | null): string {
  if (!config) return '';
  const tidy = tidyConfig(config);
  const sorted = (o: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
  const { settings, ...rest } = tidy;
  return JSON.stringify({ ...sorted(rest), settings: sorted(settings ?? {}) });
}

/**
 * The config editor the global defaults, Server Templates and servers share: the same
 * groups and rows, each showing where an unset value comes from.
 */
/** Which of the editor's two parts a group is in. */
export function configPart(group: string): ConfigPart {
  return GROUPS.find((g) => g.id === group)?.fsm ? 'fsm' : 'factorio';
}
export type ConfigPart = 'factorio' | 'fsm';

export function ConfigEditor({ scope, config, base, readOnly = false, raw = false, focus, only, actions, onChange }: {
  scope: ConfigScope;
  config: ServerConfig | null;
  /** What unset values fall back to; none on the global page, which sets everything. */
  base: ConfigBase | null;
  readOnly?: boolean;
  /** Offer editing the game settings as JSON, for ones without a row. */
  raw?: boolean;
  /** A group to show first, such as `autosaves`. */
  focus?: string | null;
  /** Show only one part, as Global Config's tabs do. */
  only?: ConfigPart;
  /** Buttons for the header of the first panel shown, such as Save. */
  actions?: ReactNode;
  onChange: (config: ServerConfig) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const loaded = config != null && (scope === 'global' || base != null);
  useEffect(() => {
    if (!focus || !loaded) return;
    const group = root.current?.querySelector<HTMLElement>(`#config-group-${focus}`);
    group?.scrollIntoView?.({ block: 'start' });
    group?.querySelector<HTMLElement>('input, select')?.focus();
  }, [focus, loaded]);

  if (!config || !loaded) return <div className="panel muted">Loading…</div>;
  const problem = configProblem(config);

  const own = (f: Field) => ((f.game ? config.settings : config) as Record<string, unknown> | undefined)?.[f.key];
  const fallback = (f: Field) => (base ? ((f.game ? base.config.settings : base.config) as Record<string, unknown> | undefined)?.[f.key] : undefined);
  const set = (f: Field, value: unknown) => {
    const part: Record<string, unknown> = { ...(f.game ? config.settings : config) };
    if (value === undefined) delete part[f.key];
    else part[f.key] = value;
    if (!f.game) return onChange(part as ServerConfig);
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
    if (f.kind === 'password') {
      return <PasswordInput id={id} disabled={readOnly} value={typeof value === 'string' ? value : ''} onChange={(v) => set(f, v)} />;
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

  const sourceText = (f: Field) => (base?.from(f.key) === 'template' ? 'template' : 'global');

  const groups = (fsm: boolean) =>
    fieldsFor(scope).filter((g) => !!g.fsm === fsm).map((g) => (
        <section key={g.id} id={`config-group-${g.id}`} className="config-group" aria-label={g.title}>
          <strong>{g.title}</strong>
          {g.fields.map((f) => {
            const mine = own(f);
            const inherited = base != null && mine === undefined;
            return (
              <div key={f.key} className={`config-row ${inherited ? 'is-inherited' : ''}`}>
                <span className="help-label">
                  <label htmlFor={f.kind === 'visibility' ? undefined : `config-${f.key}`}>{f.label}</label>
                  {hasFieldHelp(f.label) && <FieldHelp topic={f.label} />}
                </span>
                <span>{control(f, inherited ? fallback(f) : mine)}</span>
                <span className="small muted">
                  {base && (inherited
                    ? sourceText(f) === 'template' ? 'From its template' : 'Global default'
                    : !readOnly && (
                      <button className="ghost small" aria-label={`Revert ${f.label}`} onClick={() => set(f, undefined)}>
                        Revert to {sourceText(f)} ({show(f, fallback(f))})
                      </button>
                    ))}
                </span>
              </div>
            );
          })}
          {g.note && <div className="small muted" style={{ marginTop: 4 }}>{g.note}</div>}
        </section>
      ));

  return (
    <div ref={root}>
      {only !== 'fsm' && <div className="panel">
        <PanelHead
          title="Factorio settings"
          note={<>{INTRO[scope]} These go to the game in <span className="mono">server-settings.json</span>.</>}
          actions={actions}
        />
        {problem && <div className="small mod-failed" role="alert">{problem}</div>}
        {groups(false)}
      {LISTS.map((l) => {
        const names = config[l.key] ?? [];
        const count = names.filter((n) => n.trim()).length;
        const added = base?.names[l.key] ?? [];
        return (
          <section key={l.key} id={`config-group-${l.key}`} className="config-group" aria-label={l.title}>
            <strong>{l.title}</strong>
            {base && (
              <div className="small muted info-note">
                {scope === 'template' ? 'Added to the global list' : "Added to its template's and the global lists"}
                {added.length > 0 ? `: ${added.join(', ')}` : ', which are empty'}.
              </div>
            )}
            <div className="config-names">
              <NameRows
                rows={names}
                disabled={readOnly}
                addLabel={l.add}
                note={LIST_NOTE[scope](count)}
                onChange={(rows) => onChange({ ...config, [l.key]: rows })}
              />
            </div>
          </section>
        );
      })}
      {raw && !readOnly && <RawSettings config={config} scope={scope} onChange={onChange} />}
      </div>}
      {only !== 'factorio' && <div className="panel">
        <PanelHead
          title="FSM settings"
          note="What FSM does around the game. Factorio never sees these."
          actions={only === 'fsm' ? actions : undefined}
        />
        {problem && only === 'fsm' && <div className="small mod-failed" role="alert">{problem}</div>}
        {groups(true)}
      </div>}
    </div>
  );
}

/** A password box with a button to show what's typed. */
export function PasswordInput({ id, value, disabled, onChange }: {
  id?: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [shown, setShown] = useState(false);
  return (
    <span className="password-input">
      <input id={id} type={shown ? 'text' : 'password'} autoComplete="new-password" disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" className="ghost small" aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown} onClick={() => setShown(!shown)}>
        {shown ? <VisibilityOff fontSize="inherit" /> : <Visibility fontSize="inherit" />}
      </button>
    </span>
  );
}

/** The game settings as JSON, for ones without a row. The password stays out of it. */
function RawSettings({ config, scope, onChange }: { config: ServerConfig; scope: ConfigScope; onChange: (config: ServerConfig) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { game_password: password, ...settings } = config.settings ?? {};
  const apply = () => {
    try {
      const parsed = JSON.parse(text!) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('Must be a JSON object');
      const next = { ...(parsed as Record<string, unknown>) };
      delete next.game_password;
      if (password !== undefined) next.game_password = password;
      const { settings: _old, ...rest } = config;
      onChange(Object.keys(next).length > 0 ? { ...rest, settings: next } : rest);
      setText(null);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <section className="config-group" aria-label="Game settings as JSON">
      <strong>Advanced</strong>
      {text === null ? (
        <div style={{ marginTop: 8 }}>
          <button className="ghost small" onClick={() => setText(JSON.stringify(settings, null, 2))}>
            Edit game settings as JSON…
          </button>
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          <div className="small muted info-note">
            {scope === 'server' ? "This server's own game settings. Anything left out is inherited." : 'The game settings every server starts from.'}{' '}
            Written to <span className="mono">server-settings.json</span>. The password isn&apos;t shown here.
          </div>
          <textarea className="mono json-editor" rows={Math.min(40, Math.max(20, text.split('\n').length + 2))} aria-label="Game settings JSON" value={text} onChange={(e) => setText(e.target.value)} />
          {error && <div className="small" style={{ color: 'var(--red)', marginTop: 4 }}>{error}</div>}
          <div className="row" style={{ marginTop: 8 }}>
            <button onClick={apply}>Apply to form</button>
            <button className="ghost" onClick={() => setText(null)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

function show(f: Field, value: unknown): string {
  if (f.kind === 'bool') return value === true ? 'on' : 'off';
  if (f.kind === 'password') return value ? '••••' : 'none';
  if (f.kind === 'commands') return COMMANDS[String(value)] ?? String(value);
  if (f.kind === 'visibility') {
    const v = { public: false, lan: true, ...(value as Visibility | undefined) };
    return [v.public && 'public', v.lan && 'LAN'].filter(Boolean).join(' and ') || 'hidden';
  }
  return String(value);
}

/** Says when there are unsaved changes, with buttons to undo or save them. Sits in a panel's header. */
export function SaveButtons({ dirty, saving, problem, onSave, onUndo }: {
  dirty: boolean;
  saving: boolean;
  problem?: string | null;
  onSave: () => void;
  onUndo: () => void;
}) {
  return (
    <div className="row save-buttons">
      <span className="small muted" role="status">{dirty ? 'Unsaved changes' : ''}</span>
      <button disabled={!dirty || saving} onClick={onUndo}>Undo unsaved changes</button>
      <button className="primary" disabled={!dirty || saving || !!problem} title={problem ?? (dirty ? undefined : 'Nothing has changed')} onClick={onSave}>
        {saving ? 'Saving…' : 'Save changes'}
      </button>
    </div>
  );
}

/** A panel's title and a line about it, with its buttons on the same row. */
export function PanelHead({ title, note, actions }: { title: ReactNode; note?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mod-header">
      <div className="mod-header-title">
        <h2>{title}</h2>
        {note && <div className="small muted info-note">{note}</div>}
      </div>
      {actions && <div className="mod-header-buttons">{actions}</div>}
    </div>
  );
}
