import { useId, useState, type ReactNode } from 'react';
import AdminPanelSettings from '@mui/icons-material/AdminPanelSettings';
import Block from '@mui/icons-material/Block';
import Circle from '@mui/icons-material/Circle';
import HowToReg from '@mui/icons-material/HowToReg';
import PersonAdd from '@mui/icons-material/PersonAdd';
import RadioButtonUnchecked from '@mui/icons-material/RadioButtonUnchecked';
import { api } from '../api';
import type { NameSource, PlayerEntry, Server, ServerPlayers } from '../types';
import { formatShortTime, formatTime } from '../format';
import { t } from '../i18n';
import { run, toast, toastSuccess } from '../ui';
import { useLoad } from '../useLoad';
import { Banner } from './Banner';
import { Button, type ButtonVariant } from './Button';
import { askConfirm, askText } from './ConfirmHost';
import { ErrorLine, Loading } from './Loading';
import { Modal } from './Modal';
import { REASON_MAX, validName } from './NameRows';
import { Panel, PanelSection } from './Panel';

/** A long list starts with this many names. */
const FIRST = 10;
/** Fewer than this aren't worth a button: the list shows them. */
const WORTH_HIDING = 3;

type List = 'admin' | 'whitelist' | 'ban';
type Action = 'kick' | 'ban' | 'unban' | 'admin' | 'unadmin' | 'whitelist' | 'unwhitelist';

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Online first, then whoever was online last; the rest stay in name order. */
const onlineFirst = (a: PlayerEntry, b: PlayerEntry) =>
  Number(b.online) - Number(a.online) || (a.online ? 0 : (b.lastOnline ?? '').localeCompare(a.lastOnline ?? ''));

/** Where an inherited name comes from, why it can't be removed on this server, and where to change it. */
function inheritedWhy(list: List, source: NameSource | null, name: string): string | null {
  if (!source || source.from === 'server') return null;
  return source.from === 'global' ? t(`players.${list}_from_global`, { name }) : source.from === 'template' ? t(`players.${list}_from_template`, { name, template: source.template }) : null;
}

const banWhy = (p: PlayerEntry) => inheritedWhy('ban', p.banned?.source ?? null, p.name);

/** Why someone is banned, and where the ban comes from when it isn't this server's own. */
const banDetail = ({ reason, source }: NonNullable<PlayerEntry['banned']>) =>
  source.from === 'server' ? (reason ?? t('players.no_reason')) : t('players.ban_from', { reason: reason ?? t('players.no_reason'), source: sourceName(source) });

const sourceName = (source: NameSource) =>
  source.from === 'global' ? t('players.from_global') : source.from === 'template' ? t('players.from_template', { template: source.template }) : t('players.from_server');

/**
 * A server's Players tab: everyone who has joined its world, with who is online first, and its
 * admins, whitelist and bans. Someone banned is under Banned instead of with the players, and
 * stays on the admin list and whitelist. A row in any of them opens the same dialog, with what can be done to that
 * player. Admins and the whitelist are the same lists Config edits.
 */
export function PlayersPanel({ server, running, onChanged }: { server: Server; running: boolean; onChanged: () => void }) {
  const id = server.id;
  const { data, error, reload } = useLoad(() => api.players(id), [id, running], { every: running ? 5000 : undefined });
  const [open, setOpen] = useState<string | null>(null);

  if (!data) return error ? <ErrorLine message={error} /> : <Loading />;
  const { players } = data;
  const player = open === null ? null : (players.find((p) => sameName(p.name, open)) ?? null);

  const act = async (action: Action, p: Pick<PlayerEntry, 'name'> & Partial<PlayerEntry>) => {
    setOpen(null);
    const done = await perform(action, p, server, data);
    // Back to the player when the question was cancelled, but not to a name that was only typed.
    if (done === null) return setOpen(players.some((x) => sameName(x.name, p.name)) ? p.name : null);
    reload();
    if (done) onChanged();
  };

  const add = async (action: 'admin' | 'whitelist' | 'ban') => {
    const already = (name: string) => {
      const p = players.find((x) => sameName(x.name, name));
      return !!p && !!(action === 'admin' ? p.admin : action === 'whitelist' ? p.whitelisted : p.banned);
    };
    const name = await askText({
      title: t(`players.add_${action}`),
      label: t('name_rows.factorio_username'),
      confirmLabel: t('players.continue'),
      validate: (v) => (!validName(v.trim()) ? t('players.one_name') : already(v.trim()) ? t(`players.already_${action}`, { name: v.trim() }) : null),
    });
    if (name === null) return;
    await act(action, players.find((p) => sameName(p.name, name.trim())) ?? { name: name.trim() });
  };

  const here = players.filter((p) => p.joined && !p.banned).sort(onlineFirst);
  const admins = players.filter((p) => p.admin);
  const whitelist = players.filter((p) => p.whitelisted);
  const banned = players.filter((p) => p.banned);
  const addButton = (action: 'admin' | 'whitelist' | 'ban') => (
    <Button size="small" icon={<PersonAdd fontSize="small" />} aria-label={t(`players.add_${action}`)} onClick={() => void add(action)}>{t('players.add_player')}</Button>
  );
  const rows = (label: string, list: PlayerEntry[], empty: string, extra: (p: PlayerEntry) => ReactNode, why?: (p: PlayerEntry) => string | null) =>
    list.length === 0 ? <div className="small muted mt-8">{empty}</div> : (
      <PlayerList label={label} list={list} row={(p) => <PlayerRow key={p.name} player={p} extra={extra(p)} why={why?.(p) ?? null} onOpen={() => setOpen(p.name)} />} />
    );
  const unknown = data.at === null;

  return (
    <Panel title={t('players.title')} titleId="players-title" note={t('players.note')}>
      {data.error && <Banner kind="warning">{t('players.read_failed', { error: data.error })}</Banner>}
      {!data.running && data.at && <div className="small muted mb-12">{t('players.stopped_list', { when: formatTime(data.at) })}</div>}

      <PanelSection title={unknown ? t('players.title') : t('players.joined', { count: here.length })} note={t('players.joined_note')}>
        {rows(t('players.title'), here, unknown ? t('players.unknown') : t('players.nobody_joined'), (p) => <LastOnline player={p} />)}
      </PanelSection>
      <PanelSection title={t('players.admins', { count: admins.length })} actions={addButton('admin')}>
        {rows(t('players.admins', { count: admins.length }), admins, t('players.no_admins'), (p) => sourceName(p.admin!), (p) => inheritedWhy('admin', p.admin, p.name))}
      </PanelSection>
      <PanelSection title={t('players.whitelist', { count: whitelist.length })} actions={addButton('whitelist')}>
        {rows(t('players.whitelist', { count: whitelist.length }), whitelist, data.hasPassword ? t('server_summary.not_whitelisted_password_hint') : t('server_summary.not_whitelisted_hint'),
          (p) => sourceName(p.whitelisted!), (p) => inheritedWhy('whitelist', p.whitelisted, p.name))}
      </PanelSection>
      <PanelSection title={t('players.banned', { count: banned.length })} actions={addButton('ban')}>
        {rows(t('players.banned', { count: banned.length }), banned, t('players.nobody_banned'), (p) => banDetail(p.banned!), (p) => banWhy(p))}
      </PanelSection>

      {player && <PlayerDialog player={player} data={data} onAct={(action) => void act(action, player)} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

/** A list's first names and everyone online, with a button under it for the rest. */
function PlayerList({ label, list, row }: { label: string; list: PlayerEntry[]; row: (p: PlayerEntry) => ReactNode }) {
  const id = useId();
  const [all, setAll] = useState(false);
  const first = list.filter((p, i) => i < FIRST || p.online);
  const long = list.length - first.length >= WORTH_HIDING;
  return (
    <>
      <ul id={id} className="save-list mt-8" aria-label={label}>{(long && !all ? first : list).map(row)}</ul>
      {long && (
        <Button size="small" variant="ghost" className="mt-8" aria-expanded={all} aria-controls={id} onClick={() => setAll(!all)}>
          {all ? t('players.show_fewer') : t('players.show_all', { count: list.length })}
        </Button>
      )}
    </>
  );
}

function Online({ online }: { online: boolean }) {
  const label = online ? t('players.online') : t('players.offline');
  const Icon = online ? Circle : RadioButtonUnchecked;
  return <span className={`inline-icon ${online ? 'text-green' : 'muted'}`} role="img" aria-label={label} title={label}><Icon style={{ fontSize: 12 }} aria-hidden /></span>;
}

function LastOnline({ player: p }: { player: PlayerEntry }) {
  if (p.online) return <>{t('players.online')}</>;
  if (p.lastOnline) return <span title={t('players.last_online_hint')}>{t('players.last_online', { when: formatShortTime(p.lastOnline) })}</span>;
  return <span title={t('players.not_seen_hint')}>{t('players.not_seen')}</span>;
}

/** One line: online or not, the name, what they are, and what this list adds, with `why` as its tooltip. The whole row opens the player. */
function PlayerRow({ player: p, extra, why, onOpen }: { player: PlayerEntry; extra: ReactNode; why: string | null; onOpen: () => void }) {
  const marks = [
    p.admin && { Icon: AdminPanelSettings, label: t('players.is_admin'), tone: 'muted' },
    p.whitelisted && { Icon: HowToReg, label: t('server_summary.whitelisted'), tone: 'muted' },
    p.banned && { Icon: Block, label: t('players.is_banned'), tone: 'text-red' },
  ].filter((m) => !!m);
  return (
    <li className="player-item">
      <Button variant="ghost" className="save-row player-row" aria-description={why ?? undefined} onClick={onOpen}>
        <span className="save-row-name inline-icon">
          <Online online={p.online} />
          <strong className="save-row-extra" title={p.name}>{p.name}</strong>
          {marks.map(({ Icon, label, tone }) => (
            <span key={label} className={`inline-icon ${tone}`} role="img" aria-label={label} title={label}><Icon style={{ fontSize: 16 }} aria-hidden /></span>
          ))}
        </span>
        <span className="save-row-extra small muted" title={why ?? (typeof extra === 'string' ? extra : undefined)}>{extra}</span>
      </Button>
    </li>
  );
}

function PlayerDialog({ player: p, data, onAct, onClose }: { player: PlayerEntry; data: ServerPlayers; onAct: (action: Action) => void; onClose: () => void }) {
  const adminWhy = inheritedWhy('admin', p.admin, p.name);
  const whitelistWhy = inheritedWhy('whitelist', p.whitelisted, p.name);
  const unbanWhy = banWhy(p);
  const status = p.online || p.joined ? <LastOnline player={p} /> : data.at === null ? t('players.unknown') : t('players.never_joined');
  const facts: [string, ReactNode][] = [
    [t('players.status'), <span className="inline-icon"><Online online={p.online} /> {status}</span>],
    [t('players.admin'), p.admin ? t('players.yes_from', { source: sourceName(p.admin) }) : t('players.no')],
    [t('players.on_whitelist'), p.whitelisted ? t('players.yes_from', { source: sourceName(p.whitelisted) }) : t('players.no')],
    ...(p.banned ? [[t('players.is_banned'), banDetail(p.banned)] as [string, ReactNode]] : []),
    ...(p.banned?.waiting ? [['', t('players.ban_waiting')] as [string, ReactNode]] : []),
  ];
  return (
    <Modal title={p.name} size="medium" onClose={onClose} actions={
      <>
        <span className="row items-center gap-8 mr-auto">
          <ActionButton variant="danger-ghost" label={t('players.kick')} why={p.online ? null : t('players.kick_needs_online')} onClick={() => onAct('kick')} />
          {p.banned
            ? <ActionButton label={t('players.unban')} why={unbanWhy} onClick={() => onAct('unban')} />
            : <ActionButton variant="danger-ghost" label={t('players.ban')} onClick={() => onAct('ban')} />}
        </span>
        {p.admin
          ? <ActionButton label={t('players.remove_admin')} why={adminWhy} onClick={() => onAct('unadmin')} />
          : <ActionButton label={t('players.make_admin')} onClick={() => onAct('admin')} />}
        {p.whitelisted
          ? <ActionButton label={t('players.remove_whitelist')} why={whitelistWhy} onClick={() => onAct('unwhitelist')} />
          : <ActionButton label={t('players.add_to_whitelist')} onClick={() => onAct('whitelist')} />}
        <Button variant="ghost" onClick={onClose}>{t('players.close')}</Button>
      </>
    }>
      <table className="details-table"><tbody>{facts.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
    </Modal>
  );
}

/**
 * An action, or why it can't be done: off, with the reason as a tooltip. The tooltip is on the
 * element around the button, as some browsers show none for a button that is off.
 */
function ActionButton({ label, why = null, variant, onClick }: { label: string; why?: string | null; variant?: ButtonVariant; onClick: () => void }) {
  return (
    <span className="inline-icon" title={why ?? undefined}>
      <Button variant={variant} disabled={!!why} aria-description={why ?? undefined} onClick={onClick}>{label}</Button>
    </span>
  );
}

const Lines = ({ lines }: { lines: (ReactNode | false | null)[] }) => <>{lines.filter(Boolean).map((line, i) => <p key={i} className={i === 0 ? 'm-0' : 'mt-8 mb-0'}>{line}</p>)}</>;

/**
 * Ask, then do it. True when something changed, false when it failed, null when it was cancelled.
 * What each question says follows the same rules the server applies.
 */
async function perform(action: Action, p: Pick<PlayerEntry, 'name'> & Partial<PlayerEntry>, server: Server, data: ServerPlayers): Promise<boolean | null> {
  const name = p.name;
  const values = { name, server: server.name };
  const only = <strong>{t('players.only_this_server', values)}</strong>;

  if (action === 'kick' || action === 'ban') {
    const reason = await askText({
      title: t(`players.${action}_title`, values),
      body: action === 'kick'
        ? <Lines lines={[t('players.kick_body', values)]} />
        : <Lines lines={[t('players.ban_body', values), p.online && t('players.ban_online'), (p.admin || p.whitelisted) && t('players.ban_keeps_lists', { name }), only]} />,
      label: t('players.reason'),
      confirmLabel: t(`players.${action}`),
      danger: true,
      validate: (v) => (!v.trim() ? t('players.reason_needed') : v.trim().length > REASON_MAX ? t('players.reason_long', { count: REASON_MAX }) : null),
    });
    if (reason === null) return null;
    return run(() => (action === 'kick' ? api.kickPlayer : api.banPlayer)(server.id, name, reason.trim()), t(`players.${action}_done`, values));
  }

  const lines: (ReactNode | false)[] = [];
  let danger = false;
  if (action === 'unban') {
    lines.push(t('players.unban_body', values), data.whitelistCount > 0 && !p.whitelisted && t('players.unban_whitelist'), only);
  } else if (action === 'admin' || action === 'unadmin') {
    lines.push(t(action === 'admin' ? 'players.admin_body' : 'players.unadmin_body', values), only, !data.running && t('players.at_next_start'));
  } else if (action === 'whitelist') {
    const others = data.players.filter((x) => x.joined && !x.banned && !sameName(x.name, name)).length;
    lines.push(
      data.whitelistCount === 0
        ? <strong className="text-warn">{t(data.hasPassword ? 'players.whitelist_starts_password' : 'players.whitelist_starts', values)}</strong>
        : t('players.whitelist_body', values),
      data.whitelistCount === 0 && others > 0 && t('players.whitelist_others', { count: others }),
      only,
      !data.running && t('players.at_next_start'),
    );
  } else {
    danger = true;
    lines.push(
      data.whitelistCount === 1
        ? <strong className="text-warn">{t(data.hasPassword ? 'players.whitelist_ends_password' : 'players.whitelist_ends', values)}</strong>
        : t('players.unwhitelist_body', values),
      only,
      !data.running && t('players.at_next_start'),
    );
  }
  if (action === 'unadmin') danger = true;
  const yes = await askConfirm({ title: t(`players.${action}_title`, values), body: <Lines lines={lines} />, confirmLabel: t(`players.${action}_confirm`), danger });
  if (!yes) return null;
  if (action === 'unban') return run(() => api.unbanPlayer(server.id, name), t('players.unban_done', values));

  // The same stored list Config edits, read again so a change made there meanwhile stays.
  let live: boolean | null = null;
  const on = action === 'admin' || action === 'whitelist';
  const next = (names: string[]) => [...names.filter((n) => !sameName(n, name)), ...(on ? [name] : [])];
  const ok = await run(async () => {
    live = action === 'admin' || action === 'unadmin'
      ? (await api.setAdminlist(server.id, next((await api.getAdminlist(server.id)).adminlist))).live
      : (await api.setWhitelist(server.id, next((await api.getWhitelist(server.id)).whitelist))).live;
  });
  if (!ok) return false;
  if (live === false) toast(t('players.saved_for_restart'), 'info');
  else toastSuccess(t(`players.${action}_done`, values));
  return true;
}
