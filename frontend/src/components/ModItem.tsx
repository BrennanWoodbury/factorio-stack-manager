import { useRef, useState, type ReactNode } from 'react';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import Extension from '@mui/icons-material/Extension';
import type { ModDetails } from '../types';
import { useModDetails } from '../useModDetails';
import { formatCount, formatBytes, formatDate } from '../format';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/**
 * Any list of mods: a scrolling column of ModItem rows, with a line for when it's empty.
 * Use ModItem for every row so each mod shows its picture, name, version and details the
 * same way everywhere.
 */
export function ModList({ label, empty, children }: { label?: string; empty?: string; children?: ReactNode }) {
  const rows = Array.isArray(children) ? children.flat().filter(Boolean) : children ? [children] : [];
  return (
    <div className="mod-pane-list" aria-label={label} role={label ? 'list' : undefined}>
      {rows.length === 0 && empty ? <div className="small muted">{empty}</div> : children}
    </div>
  );
}

/** One mod in any of the mod lists: picture, name, facts, and more when opened. */
export function ModItem({ name, title, tag, version = null, size, included = false, removed = false, before, after, children }: {
  name: string;
  /** Known already, such as from a search. Otherwise it is looked up. */
  title?: string;
  /** The template's Factorio version, for what is compatible. */
  tag: string;
  version?: string | null;
  size?: number;
  /** Comes with Factorio, so the mod portal doesn't have it. */
  included?: boolean;
  /** Being taken out: crossed out, until the change is saved. */
  removed?: boolean;
  /** Controls left of the picture. */
  before?: ReactNode;
  /** Controls on the right. */
  after?: ReactNode;
  children?: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const { details, error } = useModDetails(row, { name, tag, version, open, skip: included });
  const label = (title !== name && title) || details?.title || name;

  return (
    <div ref={row} className={`mod-item${removed ? ' is-removed' : ''}`} data-mod={name}>
      <div className="mod-row">
        {before}
        <span className="mod-thumb">
          {details?.thumbnail && !broken ? (
            <img src={details.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
          ) : (
            <Extension fontSize="small" />
          )}
        </span>
        <div>
          <strong>{label}</strong>
          {label !== name && <div className="small mono muted">{name}</div>}
          <div className="small muted">
            {[version && `v${version}`, size !== undefined && formatBytes(size)].filter(Boolean).join(' · ')}
          </div>
          {children}
        </div>
        {after}
        {!included && (
          <Button
            variant="ghost" size="small"
            aria-expanded={open}
            aria-label={t(open ? 'mod_item.hide_details' : 'mod_item.show_details', { label })}
            onClick={() => setOpen(!open)}
          >
            {open ? <ExpandLess fontSize="inherit" /> : <ExpandMore fontSize="inherit" />}
          </Button>
        )}
      </div>
      {open && (
        <div className="mod-details small">
          {details ? <Details d={details} size={size} /> : error ? <span className="mod-failed">{error}</span> : t('mod_item.loading')}
        </div>
      )}
    </div>
  );
}

const KINDS: [kind: string, labelKey: string][] = [
  ['required', 'mod_item.needs'], ['optional', 'mod_item.optional'], ['incompatible', 'mod_item.doesnt_work_with'],
];

function Details({ d, size }: { d: ModDetails; size?: number }) {
  const [full, setFull] = useState(false);
  const text = plainText(d.description);
  return (
    <>
      {d.summary && <p>{d.summary}</p>}
      <dl>
        <dt>{t('mod_item.author')}</dt><dd>{d.owner}</dd>
        <dt>{t('mod_item.downloads')}</dt><dd>{formatCount(d.downloadsCount)}</dd>
        <dt><Trans i18nKey="mod_item.newest_2" values={{ value: d.series ? t('mod_item.for_factorio_series', { series: d.series }) : '' }} /></dt>
        <dd>
          {d.newest
            ? `${d.newest.version}${d.newest.releasedAt ? ` (${formatDate(d.newest.releasedAt)})` : ''}`
            : <span className="mod-failed">{t('mod_item.none')}</span>}
        </dd>
        {size !== undefined && <><dt>{t('mod_item.file_size')}</dt><dd>{formatBytes(size)}</dd></>}
        {KINDS.map(([kind, label]) => {
          const list = d.dependencies.filter((x) => x.kind === kind);
          return list.length > 0 && (
            <FragmentRow key={kind} label={t(label)} text={list.map((x) => `${x.name}${x.constraint ? ` ${x.constraint}` : ''}`).join(', ')} />
          );
        })}
        {d.dependencies.length === 0 && <FragmentRow label={t('mod_item.needs')} text={t('mod_item.no_other_mods')} />}
        <dt>{t('mod_item.links')}</dt>
        <dd className="row">
          <Link url={d.portal} text={t('mod_item.mod_portal')} />
          {d.homepage && <Link url={d.homepage} text={t('mod_item.homepage')} />}
          {d.source && <Link url={d.source} text={t('mod_item.source_code')} />}
        </dd>
      </dl>
      {d.dependenciesFor && <div className="muted"><Trans i18nKey="mod_item.dependencies_are_for_version_2" values={{ dependenciesFor: d.dependenciesFor }} /></div>}
      {text && (
        <Button className="mt-8" size="small" onClick={() => setFull(!full)}>
          {full ? t('mod_item.hide_full_description') : t('mod_item.show_full_description')}
        </Button>
      )}
      {full && <div className="mod-description">{text}</div>}
    </>
  );
}

function FragmentRow({ label, text }: { label: string; text: string }) {
  return <><dt>{label}</dt><dd>{text}</dd></>;
}

function Link({ url, text }: { url: string; text: string }) {
  return <a href={url} target="_blank" rel="noopener noreferrer">{text}</a>;
}

/** Descriptions are Markdown from strangers: shown as text, without pictures or formatting marks. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\r/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_m, label: string, url: string) => (label.trim() ? `${label} (${url})` : ''))
    .replace(/<[^>]+>/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
