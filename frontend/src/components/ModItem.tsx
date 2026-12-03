import { useRef, useState, type ReactNode } from 'react';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import Extension from '@mui/icons-material/Extension';
import type { ModDetails } from '../types';
import { useModDetails } from '../useModDetails';
import { fmtDownloads } from '../useModSearch';
import { fmtSize } from './PackDownloads';

/** One mod in any of the mod lists: picture, name, facts, and more when opened. */
export function ModItem({ name, title, tag, version = null, size, included = false, before, after, children }: {
  name: string;
  /** Known already, such as from a search. Otherwise it is looked up. */
  title?: string;
  /** The template's Factorio version, for what is compatible. */
  tag: string;
  version?: string | null;
  size?: number;
  /** Comes with Factorio, so the mod portal doesn't have it. */
  included?: boolean;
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
    <div ref={row} className="mod-item" data-mod={name}>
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
            {[version && `v${version}`, size !== undefined && fmtSize(size)].filter(Boolean).join(' · ')}
          </div>
          {children}
        </div>
        {after}
        {!included && (
          <button
            className="ghost small"
            aria-expanded={open}
            aria-label={`${open ? 'Hide' : 'Show'} details for ${label}`}
            onClick={() => setOpen(!open)}
          >
            {open ? <ExpandLess fontSize="inherit" /> : <ExpandMore fontSize="inherit" />}
          </button>
        )}
      </div>
      {open && (
        <div className="mod-details small">
          {details ? <Details d={details} size={size} /> : error ? <span className="mod-failed">{error}</span> : 'Loading…'}
        </div>
      )}
    </div>
  );
}

const KINDS: [kind: string, label: string][] = [
  ['required', 'Needs'], ['optional', 'Optional'], ['incompatible', "Doesn't work with"],
];

function Details({ d, size }: { d: ModDetails; size?: number }) {
  const [full, setFull] = useState(false);
  const text = plainText(d.description);
  return (
    <>
      {d.summary && <p>{d.summary}</p>}
      <dl>
        <dt>Author</dt><dd>{d.owner}</dd>
        <dt>Downloads</dt><dd>{fmtDownloads(d.downloadsCount)}</dd>
        <dt>Newest{d.series ? ` for Factorio ${d.series}` : ''}</dt>
        <dd>
          {d.newest
            ? `${d.newest.version}${d.newest.releasedAt ? ` (${new Date(d.newest.releasedAt).toLocaleDateString()})` : ''}`
            : <span className="mod-failed">None</span>}
        </dd>
        {size !== undefined && <><dt>File size</dt><dd>{fmtSize(size)}</dd></>}
        {KINDS.map(([kind, label]) => {
          const list = d.dependencies.filter((x) => x.kind === kind);
          return list.length > 0 && (
            <FragmentRow key={kind} label={label} text={list.map((x) => `${x.name}${x.constraint ? ` ${x.constraint}` : ''}`).join(', ')} />
          );
        })}
        {d.dependencies.length === 0 && <FragmentRow label="Needs" text="No other mods" />}
        <dt>Links</dt>
        <dd className="row">
          <Link url={d.portal} text="Mod portal" />
          {d.homepage && <Link url={d.homepage} text="Homepage" />}
          {d.source && <Link url={d.source} text="Source code" />}
        </dd>
      </dl>
      {d.dependenciesFor && <div className="muted">Dependencies are for version {d.dependenciesFor}.</div>}
      {text && (
        <button className="small" style={{ marginTop: 8 }} onClick={() => setFull(!full)}>
          {full ? 'Hide full description' : 'Show full description'}
        </button>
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
