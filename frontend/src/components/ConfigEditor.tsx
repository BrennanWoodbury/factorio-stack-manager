import { useEffect, useRef, useState, type ReactNode } from 'react';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import type { Ban, PlayerListKey, ServerConfig } from '../types';
import { NameRows, PLAYER_NAME_MAX, REASON_MAX, validName, type NameRow } from './NameRows';
import { Button } from './Button';
import { Loading } from './Loading';
import { PanelHead, PanelSection, SettingRow } from './Panel';
import { Checkbox } from './Checkbox';
import { HelpTip } from './FieldHelp';
import { Switch } from './Switch';
import { t } from '../i18n';
import { api } from '../api';
import { useLoad } from '../useLoad';
import { DocsText } from './DocsLink';
import { Trans } from 'react-i18next';

/** Whose config a page edits: the global defaults, a template's or a server's. */
export type ConfigScope = 'global' | 'template' | 'server';
export type ConfigSource = 'template' | 'global';

/** What a page falls back to for anything it doesn't set. */
export interface ConfigBase {
  config: ServerConfig;
  /** Where a value comes from: the server's template or the global defaults. */
  from: (key: string) => ConfigSource;
  /** Names the page's own lists add to. */
  names: { whitelist: string[]; adminlist: string[]; banlist: Ban[] };
}

interface Field {
  /** A key of `config`, or of `config.settings` when `game`. */
  key: string;
  label: string;
  /** What it does, shown under its name. */
  about: string;
  game?: boolean;
  kind: 'bool' | 'number' | 'commands' | 'visibility' | 'password';
  min?: number;
  /** The pages that have it; all when left out. */
  scopes?: ConfigScope[];
}

/** Restarts are FSM's own; the rest go to Factorio. */
const GROUPS: { id: string; title: string; fields: Field[]; note?: string }[] = [
  {
    id: 'players',
    get title() { return t('config_editor.players'); },
    fields: [
      { key: 'maxPlayers', get label() { return t('config_editor.max_players_0_unlimited'); }, get about() { return t('config_editor.about.max_players'); }, kind: 'number', min: 0 },
      { key: 'game_password', get label() { return t('config_editor.game_password'); }, get about() { return t('config_editor.about.game_password'); }, game: true, kind: 'password' },
      { key: 'require_user_verification', get label() { return t('config_editor.require_factorio_com_verification'); }, get about() { return t('config_editor.about.require_user_verification'); }, game: true, kind: 'bool' },
      { key: 'afk_autokick_interval', get label() { return t('config_editor.afk_autokick_min_0_off'); }, get about() { return t('config_editor.about.afk_autokick'); }, game: true, kind: 'number', min: 0 },
      { key: 'visibility', get label() { return t('config_editor.visibility'); }, get about() { return t('config_editor.about.visibility'); }, game: true, kind: 'visibility' },
    ],
  },
  {
    id: 'gameplay',
    get title() { return t('config_editor.gameplay'); },
    fields: [
      { key: 'allow_commands', get label() { return t('config_editor.allow_lua_commands'); }, get about() { return t('config_editor.about.allow_commands'); }, game: true, kind: 'commands' },
      { key: 'auto_pause', get label() { return t('config_editor.auto_pause_when_empty'); }, get about() { return t('config_editor.about.auto_pause'); }, game: true, kind: 'bool' },
      { key: 'only_admins_can_pause_the_game', get label() { return t('config_editor.only_admins_can_pause'); }, get about() { return t('config_editor.about.only_admins_can_pause'); }, game: true, kind: 'bool' },
    ],
  },
  {
    id: 'autosaves',
    get title() { return t('config_editor.autosaves'); },
    fields: [
      { key: 'autosave_interval', get label() { return t('config_editor.autosave_interval_min_0_off'); }, get about() { return t('config_editor.about.autosave_interval'); }, game: true, kind: 'number', min: 0 },
      { key: 'autosave_slots', get label() { return t('config_editor.autosave_slots'); }, get about() { return t('config_editor.about.autosave_slots'); }, game: true, kind: 'number', min: 1 },
      { key: 'non_blocking_saving', get label() { return t('config_editor.non_blocking_saving'); }, get about() { return t('config_editor.about.non_blocking_saving'); }, game: true, kind: 'bool' },
    ],
  },
  {
    id: 'restarts',
    get title() { return t('config_editor.restarts'); },
    get note() { return t('config_editor.restarts_note'); },
    fields: [
      { key: 'autoRestart', get label() { return t('config_editor.auto_restart_on_settings_change'); }, get about() { return t('config_editor.about.auto_restart'); }, kind: 'bool' },
      { key: 'autoRestartTemplates', get label() { return t('config_editor.auto_restart_for_new_template_versions'); }, get about() { return t('config_editor.about.auto_restart_templates'); }, kind: 'bool' },
      { key: 'autoRestartUpdates', get label() { return t('config_editor.auto_restart_for_game_updates'); }, get about() { return t('config_editor.about.auto_restart_updates'); }, kind: 'bool' },
    ],
  },
];

const LISTS = [
  { key: 'whitelist', get title() { return t('config_editor.player_whitelist'); }, get note() { return t('config_editor.whitelist_note'); }, get add() { return t('config_editor.add_user_to_whitelist'); } },
  { key: 'adminlist', get title() { return t('config_editor.server_admins'); }, get note() { return t('config_editor.adminlist_note'); }, get add() { return t('config_editor.add_user_to_admin_list'); } },
] as const;

/** Who the bans on a page apply to. */
const BANS_NOTE: Record<ConfigScope, string> = {
  get global() { return t('config_editor.bans_global'); },
  get template() { return t('config_editor.bans_template'); },
  get server() { return t('config_editor.bans_server'); },
};

const COMMANDS: Record<string, string> = { get true() { return t('config_editor.anyone'); }, get false() { return t('config_editor.nobody'); }, get 'admins-only'() { return t('config_editor.admins_only'); } };

const INTRO: Record<ConfigScope, string> = {
  get global() { return t('config_editor.every_server_starts_from_these_a'); },
  get template() { return t('config_editor.settings_for_servers_that_use_this'); },
  get server() { return t('config_editor.this_servers_settings_grey_ones_come'); },
};

const LIST_NOTE: Record<ConfigScope, (n: number) => string> = {
  global: (n) => (n === 0 ? t('config_editor.nobody_yet') : t('config_editor.n_on_every_server', { n })),
  template: (n) => (n === 0 ? t('config_editor.none_from_this_template') : t('config_editor.n_from_this_template', { n })),
  server: (n) => (n === 0 ? t('config_editor.none_of_its_own') : t('config_editor.n_of_its_own', { n })),
};

type Visibility = { public?: boolean; lan?: boolean };

const fieldsFor = (scope: ConfigScope) =>
  GROUPS.map((g) => ({ ...g, fields: g.fields.filter((f) => !f.scopes || f.scopes.includes(scope)) })).filter((g) => g.fields.length > 0);

/** Values the server would refuse, so the config can't be saved with them. */
export function configProblem(config: ServerConfig): string | null {
  for (const f of GROUPS.flatMap((g) => g.fields)) {
    if (f.kind !== 'number') continue;
    const v = ((f.game ? config.settings : config) as Record<string, unknown> | undefined)?.[f.key];
    if (v !== undefined && !(Number.isInteger(v) && (v as number) >= f.min!)) return t('config_editor.label_must_be_min_or_more', { label: f.label, min: f.min });
  }
  for (const l of LISTS) {
    if ((config[l.key] ?? []).some((n) => n.trim().length > PLAYER_NAME_MAX)) return t('config_editor.name_too_long', { list: l.title, max: PLAYER_NAME_MAX });
  }
  const banned = tidyBans(config.banlist);
  for (const [i, { name, reason }] of banned.entries()) {
    if (name && !validName(name)) return t('config_editor.ban_one_name', { name });
    if (!name) return t('config_editor.ban_needs_name');
    if (reason === '') return t('config_editor.ban_needs_reason', { name });
    if (reason && reason.length > REASON_MAX) return t('config_editor.ban_reason_long', { name, count: REASON_MAX });
    if (banned.findIndex((b) => b.name.toLowerCase() === name.toLowerCase()) !== i) return t('config_editor.ban_twice', { name });
  }
  return null;
}

/** Bans without the empty rows. */
const tidyBans = (bans: Ban[] = []): Ban[] =>
  bans.map((b) => ({ name: b.name.trim(), reason: b.reason === null ? null : b.reason.trim() })).filter((b) => b.name || b.reason);

/** As it is saved: no blank names. */
export function tidyConfig<C extends ServerConfig>(config: C): C {
  const out = { ...config };
  for (const { key } of LISTS) {
    const names = (out[key] ?? []).map((n) => n.trim()).filter(Boolean);
    if (names.length > 0) out[key] = names;
    else delete out[key];
  }
  const bans = tidyBans(out.banlist);
  if (bans.length > 0) out.banlist = bans;
  else delete out.banlist;
  const off = (['whitelist', 'adminlist', 'banlist'] as const).filter((key) => out.inherit?.[key] === false);
  if (off.length > 0) out.inherit = Object.fromEntries(off.map((key) => [key, false]));
  else delete out.inherit;
  return out;
}

/**
 * The game settings that differ between two versions, set or taken out. Saving only these
 * keeps what another tab saved in the meantime.
 */
export function changedFields(was: Record<string, unknown> = {}, now: Record<string, unknown> = {}): string[] {
  return [...new Set([...Object.keys(was), ...Object.keys(now)])]
    .filter((k) => JSON.stringify(was[k]) !== JSON.stringify(now[k]));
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
 * Whether servers with LAN ticked reach Browse LAN games: FSM announces them there only
 * when it runs on the host's network.
 */
function LanDiscoveryNote() {
  const { data } = useLoad(() => api.systemStatus(), [], { onError: 'silent' });
  const lan = data?.lan;
  if (!lan) return null;
  const note = lan.hostNetwork ? t('config_editor.lan_discovery_on') : <Trans i18nKey="config_editor.lan_needs_host_network" components={{ c1: <DocsText page="hostNetworking" /> }} />;
  return <span className="small muted lan-note">{note}</span>;
}

/**
 * The config editor the global defaults, Server Templates and servers share: one panel with the
 * same sections and rows, each showing where an unset value comes from.
 */
export function ConfigEditor({ scope, config, base, readOnly = false, raw = false, focus, actions, onChange }: {
  scope: ConfigScope;
  config: ServerConfig | null;
  /** What unset values fall back to; none on the global page, which sets everything. */
  base: ConfigBase | null;
  readOnly?: boolean;
  /** Offer editing the game settings as JSON, for ones without a row. */
  raw?: boolean;
  /** A group to show first, such as `autosaves`. */
  focus?: string | null;
  /** Buttons beside the title, such as Save. */
  actions?: ReactNode;
  onChange: (config: ServerConfig) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const loaded = config != null && (scope === 'global' || base != null);
  useEffect(() => {
    if (!focus || !loaded) return;
    // Found by id, not a selector: the group comes from the address, so it can be anything.
    const el = root.current?.ownerDocument.getElementById(`config-group-${focus}`);
    const group = el && root.current?.contains(el) ? el : null;
    group?.scrollIntoView?.({ block: 'start' });
    group?.querySelector<HTMLElement>('input, select')?.focus();
  }, [focus, loaded]);

  if (!config || !loaded) return <Loading panel />;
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
        <Checkbox disabled={readOnly} checked={v.public} onChange={(on) => set(f, { public: on, lan: v.lan })} label={t('config_editor.public_server_list')} />
        <Checkbox disabled={readOnly} checked={v.lan} onChange={(on) => set(f, { public: v.public, lan: on })} label={t('config_editor.lan')} />
        <LanDiscoveryNote />
      </span>
    );
  };

  const sourceText = (f: Field) => (base?.from(f.key) === 'template' ? 'template' : 'global');

  const groups = (shown: (id: string) => boolean) =>
    fieldsFor(scope).filter((g) => shown(g.id)).map((g) => (
        <PanelSection key={g.id} id={`config-group-${g.id}`} title={g.title} note={g.note}>
          {g.fields.map((f) => {
            const mine = own(f);
            const inherited = base != null && mine === undefined;
            return (
              <SettingRow
                key={f.key}
                label={f.label}
                htmlFor={f.kind === 'visibility' ? undefined : `config-${f.key}`}
                about={f.about}
                inherited={inherited}
                side={base && (inherited
                  ? sourceText(f) === 'template' ? t('config_editor.from_its_template') : t('config_editor.global_default')
                  : !readOnly && (
                    <Button variant="ghost" size="small" aria-label={t('config_editor.revert_label', { label: f.label })} onClick={() => set(f, undefined)}><Trans i18nKey="config_editor.revert_to_2" values={{ value: sourceText(f), value2: show(f, fallback(f)) }} /></Button>
                  ))}
              >
                {control(f, inherited ? fallback(f) : mine)}
              </SettingRow>
            );
          })}
        </PanelSection>
      ));

  /** The whitelist, the admins or the bans: names that add to the ones the page inherits. */
  const nameList = (l: { key: PlayerListKey; title: string; note: string; add: string }, rows: NameRow[], added: string[] = [], change: (rows: NameRow[]) => Partial<ServerConfig>, reasons = false) => {
    const inherits = config.inherit?.[l.key] !== false;
    return (
    <PanelSection
      key={l.key}
      id={`config-group-${l.key}`}
      title={l.title}
      note={l.note}
      actions={scope === 'server' ? (
        <div className="row gap-8 items-center">
          <Switch
            label={t('config_editor.inherit')}
            checked={inherits}
            disabled={readOnly}
            onChange={(on) => onChange({ ...config, inherit: { ...config.inherit, [l.key]: on ? undefined : false } })}
          />
          <HelpTip name={t('config_editor.inherit')} text={t(`config_editor.inherit_${l.key}`)} />
        </div>
      ) : undefined}
    >
      {base && !inherits && (
        <div className="small muted info-note">
          {added.length > 0 ? t('config_editor.not_inherited_names', { names: added.join(', ') }) : t('config_editor.not_inherited')}
          {l.key === 'whitelist' && !rows.some((r) => r.name.trim()) && <> <strong className="text-warn">{t('config_editor.whitelist_open')}</strong></>}
        </div>
      )}
      {base && inherits && (
        <div className="small muted info-note">
          {scope === 'template' ? t('config_editor.added_to_the_global_list') : t('config_editor.added_to_its_templates_and_the')}
          {added.length > 0 ? `: ${added.join(', ')}` : t('config_editor.which_are_empty')}.
        </div>
      )}
      <div className={reasons ? 'config-names with-reasons' : 'config-names'}>
        <NameRows
          rows={rows}
          reasons={reasons}
          disabled={readOnly}
          addLabel={l.add}
          note={LIST_NOTE[scope](rows.filter((r) => r.name.trim()).length)}
          onChange={(next) => onChange({ ...config, ...change(next) })}
        />
      </div>
    </PanelSection>
    );
  };

  return (
    <div ref={root}>
      <div className="panel">
        <PanelHead
          title={t('config_editor.settings')}
          note={<>{INTRO[scope]} <Trans i18nKey="config_editor.where_they_go" components={{ c1: <span className="mono" /> }} /></>}
          actions={actions}
        />
        {problem && <div className="small mod-failed" role="alert">{problem}</div>}
        {groups((id) => id !== 'restarts')}
        {LISTS.map((l) => nameList(l, (config[l.key] ?? []).map((name) => ({ name })), base?.names[l.key], (rows) => ({ [l.key]: rows.map((r) => r.name) })))}
        {nameList(
          { key: 'banlist', title: t('config_editor.ban_list'), note: `${BANS_NOTE[scope]} ${t('config_editor.bans_note')}`, add: t('config_editor.add_ban') },
          config.banlist ?? [], base?.names.banlist.map((b) => b.name), (rows) => ({ banlist: rows.map((r) => ({ name: r.name, reason: r.reason ?? null })) }), true,
        )}
      {/* FSM's own, so after everything that goes to Factorio. */}
      {groups((id) => id === 'restarts')}
      {raw && !readOnly && <RawSettings config={config} scope={scope} onChange={onChange} />}
      </div>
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
      <Button type="button" variant="ghost" size="small" aria-label={shown ? t('config_editor.hide_password') : t('config_editor.show_password')} aria-pressed={shown} onClick={() => setShown(!shown)}>
        {shown ? <VisibilityOff fontSize="inherit" /> : <Visibility fontSize="inherit" />}
      </Button>
    </span>
  );
}

/** The game settings as JSON, for ones without a row. The password stays out of it. */
function RawSettings({ config, scope, onChange }: { config: ServerConfig; scope: ConfigScope; onChange: (config: ServerConfig) => void }) {
  const [text, setText] = useState<string | null>(null);
  // The settings as the JSON opened, so applying it changes only what was edited there.
  const [opened, setOpened] = useState<Record<string, unknown>>({});
  const [error, setError] = useState<string | null>(null);
  const { game_password: _password, ...settings } = config.settings ?? {};
  const open = () => {
    setOpened(settings);
    setText(JSON.stringify(settings, null, 2));
  };
  const apply = () => {
    try {
      const parsed = JSON.parse(text!) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(t('config_editor.must_be_a_json_object'));
      const edited = { ...(parsed as Record<string, unknown>) };
      delete edited.game_password;
      // Over the form as it is now, so a change made in the form since the JSON opened stays.
      const next = { ...config.settings };
      for (const key of changedFields(opened, edited)) {
        if (key in edited) next[key] = edited[key];
        else delete next[key];
      }
      const { settings: _old, ...rest } = config;
      onChange(Object.keys(next).length > 0 ? { ...rest, settings: next } : rest);
      setText(null);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <PanelSection title={t('config_editor.advanced')}>
      {text === null ? (
        <div className="mt-8">
          <Button variant="ghost" size="small" onClick={open}>
            {t('config_editor.edit_game_settings_as_json')}
          </Button>
        </div>
      ) : (
        <div className="mt-8">
          <div className="small muted info-note"><Trans i18nKey="config_editor.written_to_server_settings_json_the" values={{ value: scope === 'server' ? t('config_editor.this_servers_own_game_settings_anything') : t('config_editor.the_game_settings_every_server_starts') }} components={{ c1: <span className="mono" /> }} /></div>
          <textarea className="mono json-editor" rows={Math.min(40, Math.max(20, text.split('\n').length + 2))} aria-label={t('config_editor.game_settings_json')} value={text} onChange={(e) => setText(e.target.value)} />
          {error && <div className="small text-red mt-4">{error}</div>}
          <div className="row mt-8">
            <Button onClick={apply}>{t('config_editor.apply_to_form')}</Button>
            <Button variant="ghost" onClick={() => setText(null)}>{t('config_editor.cancel')}</Button>
          </div>
        </div>
      )}
    </PanelSection>
  );
}

function show(f: Field, value: unknown): string {
  if (f.kind === 'bool') return t(value === true ? 'common.on' : 'common.off');
  if (f.kind === 'password') return value ? '••••' : t('config_editor.none');
  if (f.kind === 'commands') return COMMANDS[String(value)] ?? String(value);
  if (f.kind === 'visibility') {
    const v = { public: false, lan: true, ...(value as Visibility | undefined) };
    if (v.public && v.lan) return t('config_editor.public_and_lan');
    if (v.public) return t('config_editor.public');
    if (v.lan) return t('config_editor.lan');
    return t('config_editor.hidden');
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
      <span className="small muted" role="status">{dirty ? t('config_editor.unsaved_changes') : ''}</span>
      <Button disabled={!dirty || saving} onClick={onUndo}>{t('config_editor.undo_unsaved_changes')}</Button>
      <Button variant="primary" disabled={!dirty || saving || !!problem} title={problem ?? (dirty ? undefined : t('config_editor.nothing_has_changed'))} onClick={onSave}>
        {saving ? t('config_editor.saving') : t('config_editor.save_changes')}
      </Button>
    </div>
  );
}

