import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import ErrorOutline from '@mui/icons-material/ErrorOutlineOutlined';
import Extension from '@mui/icons-material/Extension';
import { api, type ApiError } from '../api';
import { fromHex, rangeText, sameValue, sameValues, toHex, valueProblem, valueText } from '../modSettings';
import type { ModSetting, SettingValue, SettingValues, TemplateModSettings } from '../types';
import { run } from '../ui';
import { useLoad } from '../useLoad';
import { useModDetails } from '../useModDetails';
import { usePackDownloads } from '../usePackDownloads';
import { Banner } from './Banner';
import { BackButton, Button } from './Button';
import { SaveButtons } from './ConfigEditor';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorLine, Loading } from './Loading';
import { DocsLink } from './DocsLink';
import { downloadNotice } from './PackDownloads';
import { Panel, SettingRow } from './Panel';
import { PageHeader } from './PageHeader';
import { PreviewStarting } from './PreviewStarting';
import { isLive, TemplateState } from './TemplateState';
import { t } from '../i18n';

const sectionId = (mod: string) => `mod-settings-${mod}`;

/**
 * The startup settings of a template's mods, on a page of their own: a panel per mod, and a list
 * of the mods beside them that goes to each. The mods say which settings they have, so FSM shows
 * the right control, default and limits for each. Changed in a draft, like the rest of a template.
 */
export function ModSettingsPage({ id, unsavedMods = false, onBack, onModsAdded, onOpenDraft }: {
  id: string;
  /** The template's page has mod changes that aren't saved, so their settings aren't here yet. */
  unsavedMods?: boolean;
  onBack: () => void;
  /** Missing mods were added and are downloading: go to the template's mods, which show it. */
  onModsAdded: () => void;
  /** Go to this page in the template's draft. */
  onOpenDraft: (id: string) => void;
}) {
  const { data, error: packError } = useLoad(() => api.getModpack(id), [id]);
  const pack = data?.pack;
  const { downloads, download } = usePackDownloads(id);
  const ready = downloads?.ready ?? false;
  const [saved, setSaved] = useState<TemplateModSettings | null>(null);
  const [values, setValues] = useState<SettingValues>({});
  const [unused, setUnused] = useState<SettingValues>({});
  const [error, setError] = useState<{ message: string; mods: boolean; missing: string[] } | null>(null);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const show = useCallback((next: TemplateModSettings) => {
    setSaved(next);
    setValues(next.values);
    setUnused(next.unused);
  }, []);

  // The mods define them, so they're read once the mods are here.
  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    setError(null);
    try {
      const next = await api.modSettings(id);
      if (mine === latest.current) show(next);
    } catch (err) {
      if (mine === latest.current) {
        const { message, code, details } = err as Partial<ApiError> & Error;
        setError({ message, mods: code === 'VALIDATION', missing: (details?.missingMods as string[] | undefined) ?? [] });
      }
    }
  }, [id, show]);
  useEffect(() => {
    if (ready) void load();
    return () => void latest.current++;
  }, [ready, load]);

  if (!pack) return packError ? <ErrorLine message={packError} /> : <Loading />;

  const locked = isLive(pack);
  const settings = saved?.settings ?? [];
  const mods = [...new Set(settings.map((s) => s.mod))].map((name) => ({ name, settings: settings.filter((s) => s.mod === name) }));
  const problems = new Map(settings.flatMap((s): [string, string][] => {
    const value = values[s.name];
    const problem = value === undefined ? null : valueProblem(s, value);
    return problem ? [[s.name, problem]] : [];
  }));
  const dirty = !locked && !!saved && !(sameValues(values, saved.values) && sameValues(unused, saved.unused));
  const set = (s: ModSetting, value: SettingValue | undefined) => setValues(({ [s.name]: _old, ...rest }) =>
    (value === undefined || sameValue(value, s.default) ? rest : { ...rest, [s.name]: value }));

  const save = async () => {
    setSaving(true);
    await run(async () => show(await api.setModSettings(id, { ...unused, ...values })), t('mod_settings.saved'));
    setSaving(false);
  };
  const editInDraft = () => run(async () => onOpenDraft((await api.openDraft(id)).pack.id));
  // Unsaved mod changes may have them already, and the mods of a live or built-in template aren't changed here.
  const missing = locked || pack.builtin || unsavedMods ? [] : error?.missing ?? [];
  const addMissing = async () => {
    setAdding(true);
    await run(async () => {
      const { mods: have } = await api.getModpack(id);
      const names = new Set(missing);
      // What they need comes too. If that can't be looked up now, this page names it next time.
      for (const name of missing) {
        const { required } = await api.resolveModDependencies(name, [...have.map((m) => m.name), ...names]).catch(() => ({ required: [] }));
        for (const d of required) names.add(d.name);
      }
      const listed = new Set(have.map((m) => m.name));
      await api.setModpackMods(id, [
        ...have.map((m) => (names.has(m.name) ? { ...m, enabled: true } : m)),
        ...[...names].filter((n) => !listed.has(n)).map((name) => ({ name, enabled: true, version: null })),
      ]);
      onModsAdded();
    });
    setAdding(false);
  };
  const notice = downloadNotice(downloads);

  return (
    <>
      <div className="save-bar">
        <BackButton onClick={() => (dirty ? setLeaving(true) : onBack())}>{t('mod_settings.back_to', { name: pack.name })}</BackButton>
        <TemplateState pack={pack} />
        <span className="grow" />
        {locked ? (
          <Button variant="primary" onClick={() => void editInDraft()}>
            {pack.draftId ? t('template_detail.edit_in_the_draft') : t('template_detail.edit_in_a_draft')}
          </Button>
        ) : settings.length + Object.keys(saved?.unused ?? {}).length > 0 && (
          <SaveButtons
            dirty={dirty}
            saving={saving}
            problem={problems.size > 0 ? t('mod_settings.fix_first', { count: problems.size }) : null}
            onSave={() => void save()}
            onUndo={() => show(saved!)}
          />
        )}
      </div>

      <PageHeader title={t('mod_settings.title', { name: pack.name })} description={t('mod_settings.about')} actions={<DocsLink page="modSettings" />} />

      {unsavedMods && <Banner kind="warning">{t('mod_settings.unsaved_mods')}</Banner>}
      {notice && (
        <Banner kind="warning" actions={!downloads!.working && <Button size="small" onClick={() => void download()}>{t('pack_downloads.retry')}</Button>}>
          {notice}
        </Banner>
      )}

      {error && (
        <Banner
          kind="error"
          title={error.mods ? t('mod_settings.mods_failed') : t('mod_settings.couldnt_read')}
          // Trying again can't help until the mods change, and coming back here does that anyway.
          actions={!error.mods ? <Button size="small" onClick={() => void load()}>{t('template_detail.try_again')}</Button>
            : missing.length > 0 && (
              <Button size="small" variant="primary" disabled={adding} onClick={() => void addMissing()}>
                {adding ? t('mod_settings.adding') : t('mod_settings.add_missing', { count: missing.length })}
              </Button>
            )}
        >
          {error.mods && <div>{t('mod_settings.fix_mods')}</div>}
          <div className="pre-wrap">{error.message}</div>
        </Banner>
      )}
      {!saved && !error && (
        <div className="panel muted">
          {downloads && !ready ? t('mod_settings.waiting_for_mods') : t('mod_settings.reading')}
          {ready && <PreviewStarting factorio={downloads?.factorio} />}
        </div>
      )}
      {saved && mods.length === 0 && <div className="panel muted">{t('mod_settings.none')}</div>}

      {mods.length > 0 && (
        <div className="mod-settings">
          <nav className="mod-settings-nav" aria-label={t('mod_settings.mods')}>
            {mods.map((m) => (
              <ModLink
                key={m.name}
                name={m.name}
                tag={pack.factorioTag}
                changed={m.settings.filter((s) => values[s.name] !== undefined).length}
                wrong={m.settings.some((s) => problems.has(s.name))}
              />
            ))}
          </nav>
          <fieldset className="plain" disabled={locked || saving}>
            {mods.map((m) => (
              <ModPanel key={m.name} name={m.name} tag={pack.factorioTag}>
                {m.settings.map((s) => {
                  const value = values[s.name];
                  const problem = problems.get(s.name);
                  return (
                    <SettingRow
                      key={s.name}
                      label={s.label}
                      htmlFor={`setting-${s.name}`}
                      about={(s.description || rangeText(s) || problem) && (
                        <>
                          {s.description && <div className="pre-wrap">{s.description}</div>}
                          {rangeText(s)}
                          {problem && (
                            <div id={`problem-${s.name}`} className="mod-failed" role="alert">
                              {problem}{' '}
                              {/* Saved before the mod changed what it takes. */}
                              {sameValue(value, saved!.values[s.name]) && t('mod_settings.default_used')}
                            </div>
                          )}
                        </>
                      )}
                      side={value === undefined ? t('mod_settings.default') : locked ? t('mod_settings.default_is', { value: valueText(s.default) }) : (
                        <Button variant="ghost" size="small" aria-label={t('config_editor.revert_label', { label: s.label })} onClick={() => set(s, undefined)}>
                          {t('mod_settings.revert_to', { value: valueText(s.default) })}
                        </Button>
                      )}
                    >
                      <Control s={s} value={value ?? s.default} problem={problem ? `problem-${s.name}` : undefined} onChange={(v) => set(s, v)} />
                    </SettingRow>
                  );
                })}
              </ModPanel>
            ))}
          </fieldset>
        </div>
      )}

      {Object.keys(unused).length > 0 && (
        <Panel title={t('mod_settings.unused')} note={t('mod_settings.unused_about')}>
          {Object.entries(unused).map(([name, value]) => (
            <SettingRow
              key={name}
              label={name}
              side={!locked && (
                <Button variant="danger-ghost" size="small" aria-label={t('mod_settings.remove_label', { name })} onClick={() => setUnused(({ [name]: _gone, ...rest }) => rest)}>
                  {t('mod_settings.remove')}
                </Button>
              )}
            >
              <span className="mod-settings-text">{valueText(value)}</span>
            </SettingRow>
          ))}
        </Panel>
      )}

      {leaving && (
        <ConfirmDialog
          title={t('template_detail.leave_without_saving')}
          body={t('mod_settings.leave_body')}
          confirmLabel={t('template_detail.leave')}
          onCancel={() => setLeaving(false)}
          onConfirm={onBack}
        />
      )}
    </>
  );
}

/** The mod's own title, from the mod portal, or its name until that is known. */
function useModTitle(name: string, tag: string) {
  const row = useRef<HTMLDivElement>(null);
  const { details } = useModDetails(row, { name, tag, version: null, open: false, skip: false });
  return { row, title: details?.title || name, thumbnail: details?.thumbnail };
}

/** A mod in the list beside the panels. Goes to its panel without adding a step to the browser's Back. */
function ModLink({ name, tag, changed, wrong }: { name: string; tag: string; changed: number; wrong: boolean }) {
  const { row, title } = useModTitle(name, tag);
  return (
    <div ref={row}>
      <a
        href={`#${sectionId(name)}`}
        onClick={(e) => {
          e.preventDefault();
          const panel = document.getElementById(sectionId(name));
          panel?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
          panel?.focus({ preventScroll: true });
        }}
      >
        <span className="mod-settings-nav-title" title={title}>{title}</span>
        {wrong && <ErrorOutline fontSize="inherit" className="text-red" titleAccess={t('mod_settings.needs_fixing')} />}
        {changed > 0 && <span className="small muted">{t('mod_settings.changed', { count: changed })}</span>}
      </a>
    </div>
  );
}

function ModPanel({ name, tag, children }: { name: string; tag: string; children: ReactNode }) {
  const { row, title, thumbnail } = useModTitle(name, tag);
  const [broken, setBroken] = useState(false);
  return (
    <div ref={row} id={sectionId(name)} className="mod-settings-mod" tabIndex={-1} role="group" aria-label={title}>
      <Panel
        title={(
          <span className="row items-center gap-12">
            <span className="mod-thumb">
              {thumbnail && !broken
                ? <img src={thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
                : <Extension fontSize="small" />}
            </span>
            {title}
          </span>
        )}
      >
        {children}
      </Panel>
    </div>
  );
}

/** The control that fits a setting: a checkbox, a list of what it allows, a number, text or a color. */
function Control({ s, value, problem, onChange }: {
  s: ModSetting;
  value: SettingValue;
  /** The id of the line saying what's wrong. */
  problem?: string;
  onChange: (value: SettingValue) => void;
}) {
  const field = { id: `setting-${s.name}`, 'aria-invalid': !!problem, 'aria-describedby': problem };
  if (s.type === 'bool') return <input {...field} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  if (s.allowed) {
    const at = s.allowed.indexOf(value as string | number);
    return (
      <select {...field} value={at} onChange={(e) => onChange(s.allowed![Number(e.target.value)])}>
        {at < 0 && <option value={-1} disabled>{t('mod_settings.no_longer_there', { value: valueText(value) })}</option>}
        {s.allowed.map((v, i) => <option key={String(v)} value={i}>{valueText(v)}</option>)}
      </select>
    );
  }
  if (s.type === 'int' || s.type === 'double') {
    return (
      <input {...field} type="number" step={s.type === 'int' ? 1 : 'any'} min={s.min} max={s.max}
        value={typeof value === 'number' && !Number.isNaN(value) ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))} />
    );
  }
  if (typeof value === 'object') {
    return (
      <>
        <input {...field} type="color" value={toHex(value)} onChange={(e) => onChange(fromHex(e.target.value, value.a))} />
        <label className="small muted m-0 row items-center gap-8">
          <input type="number" min={0} max={100} aria-label={t('mod_settings.opacity_of', { label: s.label })} value={Math.round(value.a * 100)}
            onChange={(e) => onChange({ ...value, a: Math.min(100, Math.max(0, Number(e.target.value))) / 100 })} />
          {t('mod_settings.opacity')}
        </label>
      </>
    );
  }
  return <input {...field} type="text" value={String(value)} onChange={(e) => onChange(e.target.value)} />;
}
