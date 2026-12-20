import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { api } from '../api';
import type { AdvancedLimits, AdvancedSettings, ScheduleKey, TelemetryLock, UnusedImage } from '../types';
import { scheduleProblem } from '../schedule';
import { SCHEDULE_PRESETS, ScheduleField, type SchedulePreset } from './ScheduleField';
import { formatBytes } from '../format';
import { toastError, toastSuccess, run } from '../ui';
import { SaveButtons } from './ConfigEditor';
import { Panel, PanelSection, SettingRow } from './Panel';
import { anyAcknowledged, clearAcknowledged } from '../acknowledged';
import { advancedChanged } from '../useAdvanced';
import { Button } from './Button';
import { Loading } from './Loading';
import { isImageRepo } from '../imageRepo';
import { t } from '../i18n';

/** How FSM finds the public IP. Stored with the DNS settings, whose API saves it, but used with or without DNS. */
const PUBLIC_IP = { ddnsSchedule: '*/5 * * * *', ipCheckUrl: 'https://api.ipify.org' };
type PublicIpKey = keyof typeof PUBLIC_IP;
const isPublicIp = (k: Key): k is PublicIpKey => k in PUBLIC_IP;

type Key = keyof AdvancedSettings | PublicIpKey;

/** The one setting kept as text: the Factorio image repository, and its default. */
const IMAGE_REPO = 'factorioImageRepo';
const DEFAULT_IMAGE_REPO = 'factoriotools/factorio';

/**
 * A row is a number box, a checkbox when `toggle` is set (saved as 1 for on, 0 for off),
 * a ScheduleField when `schedule` is set, a web address when `url` is, or a line of text when `text` is.
 */
const GROUPS: { id?: 'images'; title: string; note: string; rows: { key: Key; label: string; unit: string; about: ReactNode; toggle?: boolean; schedule?: boolean; presets?: SchedulePreset[]; url?: boolean; text?: boolean }[] }[] = [
  {
    get title() { return t('advanced_panel.schedules'); },
    get note() { return t('advanced_panel.when_fsms_background_jobs_run_in'); },
    rows: [
      {
        key: 'templateUpdateSchedule',
        get label() { return t('advanced_panel.check_templates_for_updates'); },
        unit: '',
        schedule: true,
        get about() { return t('advanced_panel.looks_for_new_factorio_releases_for'); },
      },
      {
        key: 'updateCheckSchedule',
        get label() { return t('advanced_panel.check_for_a_new_fsm_version'); },
        unit: '',
        schedule: true,
        get about() { return t('advanced_panel.looks_for_a_newer_version_of'); },
      },
      {
        key: 'playTimeSchedule',
        get label() { return t('advanced_panel.read_in_game_time'); },
        unit: '',
        schedule: true,
        get about() { return t('advanced_panel.asks_each_running_server_for_its'); },
      },
      {
        key: 'bookmarksSchedule',
        get label() { return t('advanced_panel.check_your_bookmarked_mods'); },
        unit: '',
        schedule: true,
        get about() { return t('advanced_panel.reads_the_mods_bookmarked_on_your'); },
      },
    ],
  },
  {
    get title() { return t('advanced_panel.public_ip'); },
    get note() { return t('advanced_panel.public_ip_note'); },
    rows: [
      {
        key: 'ddnsSchedule',
        get label() { return t('advanced_panel.check_your_public_ip'); },
        unit: '',
        schedule: true,
        presets: [{ get label() { return t('advanced_panel.every_minute'); }, cron: '* * * * *' }, ...SCHEDULE_PRESETS],
        get about() { return t('advanced_panel.check_your_public_ip_about'); },
      },
      {
        key: 'ipCheckUrl',
        get label() { return t('advanced_panel.address_to_ask'); },
        unit: '',
        url: true,
        get about() { return t('advanced_panel.address_to_ask_about'); },
      },
    ],
  },
  {
    get title() { return t('advanced_panel.restarts'); },
    get note() { return t('advanced_panel.how_automatic_restarts_and_restart_in'); },
    rows: [
      {
        key: 'restartCountdownMinutes',
        get label() { return t('advanced_panel.countdown_before_a_restart'); },
        unit: 'minutes',
        get about() { return t('advanced_panel.when_a_server_restarts_with_players'); },
      },
      {
        key: 'restartDelayMinutes',
        get label() { return t('advanced_panel.delay_restart_adds'); },
        unit: 'minutes',
        get about() { return t('advanced_panel.how_much_later_a_countdown_ends'); },
      },
    ],
  },
  {
    get title() { return t('advanced_panel.saves'); },
    get note() { return t('advanced_panel.the_autosaves_fsm_keeps_so_a'); },
    rows: [
      {
        key: 'autosavesKeptPerTree',
        get label() { return t('advanced_panel.autosaves_kept_for_each_world'); },
        unit: '',
        get about() { return t('advanced_panel.fsm_archives_every_autosave_factorio_makes'); },
      },
    ],
  },
  {
    get title() { return t('advanced_panel.tests_and_previews'); },
    get note() { return t('advanced_panel.throwaway_factorio_runs_that_check_a'); },
    rows: [
      {
        key: 'testRunMinutes',
        get label() { return t('advanced_panel.a_test_server_waits_for_you'); },
        unit: 'minutes',
        get about() { return t('advanced_panel.once_a_test_server_reaches_the'); },
      },
      {
        key: 'previewIdleMinutes',
        get label() { return t('advanced_panel.close_an_unused_preview_after'); },
        unit: 'minutes',
        get about() { return t('advanced_panel.while_you_make_world_previews_fsm'); },
      },
      {
        key: 'previewsAtOnce',
        get label() { return t('advanced_panel.previews_at_once'); },
        unit: '',
        get about() { return t('advanced_panel.how_many_world_previews_can_be'); },
      },
      {
        key: 'autoPreviews',
        get label() { return t('advanced_panel.refresh_world_previews_automatically'); },
        unit: '',
        toggle: true,
        get about() { return t('advanced_panel.world_previews_redraw_by_themselves_about'); },
      },
    ],
  },
  {
    get title() { return t('advanced_panel.downloads'); },
    get note() { return t('advanced_panel.mods_a_template_downloads_from_the'); },
    rows: [
      {
        key: 'modDownloadsAtOnce',
        get label() { return t('advanced_panel.mod_downloads_at_once'); },
        unit: '',
        get about() { return t('advanced_panel.how_many_mods_a_template_downloads'); },
      },
      {
        key: 'modDownloadAttempts',
        get label() { return t('advanced_panel.attempts_per_mod'); },
        unit: '',
        get about() { return t('advanced_panel.how_many_times_fsm_tries_a'); },
      },
    ],
  },
  {
    get title() { return t('advanced_panel.usage_statistics'); },
    get note() { return t('advanced_panel.usage_statistics_note'); },
    rows: [
      {
        key: 'telemetry',
        get label() { return t('advanced_panel.send_usage_statistics'); },
        unit: '',
        toggle: true,
        get about() {
          return <Trans i18nKey="advanced_panel.send_usage_statistics_about" components={{ c1: <a href="https://github.com/BrennanWoodbury/factorio-stack-manager/blob/main/README.md#anonymous-usage-statistics" target="_blank" rel="noreferrer" /> }} />;
        },
      },
    ],
  },
  {
    id: 'images',
    get title() { return t('advanced_panel.factorio_images'); },
    get note() { return t('advanced_panel.each_factorio_version_is_a_docker'); },
    rows: [
      {
        key: IMAGE_REPO,
        get label() { return t('advanced_panel.factorio_image_repository'); },
        unit: '',
        text: true,
        get about() { return t('advanced_panel.factorio_image_repository_about'); },
      },
    ],
  },
];

/** The Factorio images nothing uses now and the Docker volumes left behind, and a button to remove them all. */
function UnusedImages() {
  const [unused, setUnused] = useState<UnusedImage[] | null>(null);
  const [volumes, setVolumes] = useState(0);
  const [cleaning, setCleaning] = useState(false);
  const load = useCallback(async () => {
    await run(async () => {
      const r = await api.getUnusedImages();
      setUnused(r.unused);
      setVolumes(r.leftoverVolumes ?? 0);
    });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const cleanUp = async () => {
    setCleaning(true);
    await run(async () => {
      const r = await api.cleanUpImages();
      if (r.failed.length > 0) toastError(t('advanced_panel.couldnt_remove_value1', { value1: r.failed.map((f) => `${f.image} (${f.error})`).join(', ') }));
      if (r.removed > 0) toastSuccess(t('advanced_panel.removed_images', { count: r.removed, size: formatBytes(r.freedBytes) }));
      if (r.volumesRemoved > 0) toastSuccess(t('advanced_panel.removed_volumes', { count: r.volumesRemoved }));
    });
    setCleaning(false);
    void load();
  };

  if (!unused) return <div className="small muted">{t('advanced_panel.looking_for_unused_images')}</div>;
  const total = unused.reduce((sum, i) => sum + i.size, 0);
  return (
    <div className="advanced-images">
      <div className="advanced-images-head">
        <div>
          <strong>{t('advanced_panel.unused_now')}</strong>
          <div className="small muted">{unused.length === 0 ? t('advanced_panel.every_factorio_image_here_is_in') : t('advanced_panel.unused_images', { count: unused.length, size: formatBytes(total) })}</div>
          {volumes > 0 && <div className="small muted">{t('advanced_panel.leftover_volumes', { count: volumes })}</div>}
        </div>
        <Button disabled={(unused.length === 0 && volumes === 0) || cleaning} onClick={() => void cleanUp()}>
          {cleaning ? t('advanced_panel.cleaning_up') : unused.length === 0 ? t('advanced_panel.clean_up_old_images') : t('advanced_panel.clean_up_old_images_frees_value1', { value1: formatBytes(total) })}
        </Button>
      </div>
      {unused.length > 0 && (
        <ul className="advanced-images-list small">
          {unused.map((i) => (
            <li key={i.id}>
              <span>{i.tags.length > 0 ? i.tags.join(', ') : t('advanced_panel.factorio_value1_no_longer_named', { value1: i.version ?? '?' })}</span>
              <span className="muted">{formatBytes(i.size)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Brings back the notices closed with Got it. They're kept in the browser, so there's nothing to save. */
function Notices() {
  const [any, setAny] = useState(anyAcknowledged);
  return (
    <PanelSection
      title={t('advanced_panel.notices')}
      note={t('advanced_panel.notices_note')}
      actions={
        <Button
          disabled={!any}
          title={any ? undefined : t('advanced_panel.acknowledged_none')}
          onClick={() => {
            clearAcknowledged();
            setAny(anyAcknowledged());
            toastSuccess(t('advanced_panel.acknowledged_cleared'));
          }}
        >
          {t('advanced_panel.clear_acknowledged')}
        </Button>
      }
    />
  );
}

/** FSM's timings and limits, each with what it does and its default. */
export function AdvancedPanel() {
  const [saved, setSaved] = useState<Record<Key, string> | null>(null);
  const [form, setForm] = useState<Record<Key, string> | null>(null);
  const [limits, setLimits] = useState<AdvancedLimits | null>(null);
  const [scheduleDefaults, setScheduleDefaults] = useState<Record<ScheduleKey, string> | null>(null);
  const [telemetryLock, setTelemetryLock] = useState<TelemetryLock>(null);
  const [saving, setSaving] = useState(false);

  /** Take in what the server has now, leaving the other fields as they are. */
  const show = (s: Partial<Record<Key, string | number>>) => {
    const text = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, String(v)]));
    setSaved((was) => ({ ...was, ...text }) as Record<Key, string>);
    setForm((was) => ({ ...was, ...text }) as Record<Key, string>);
  };
  const load = useCallback(async () => {
    await run(async () => {
      const [r, { dns }] = await Promise.all([api.getAdvanced(), api.getDns()]);
      show({ ...r.settings, ddnsSchedule: dns.ddnsSchedule, ipCheckUrl: dns.ipCheckUrl });
      setLimits(r.limits);
      setScheduleDefaults(r.scheduleDefaults);
      setTelemetryLock(r.telemetryLock ?? null);
    });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!saved || !form || !limits || !scheduleDefaults) return <Loading panel />;

  const isSchedule = (k: Key): k is ScheduleKey => k in scheduleDefaults;
  const limitOf = (k: Key) => (isPublicIp(k) || isSchedule(k) || k === IMAGE_REPO ? undefined : limits[k]);
  const defaultOf = (k: Key) => (isPublicIp(k) ? PUBLIC_IP[k] : isSchedule(k) ? scheduleDefaults[k] : k === IMAGE_REPO ? DEFAULT_IMAGE_REPO : limits[k].default);
  const problemFor = (k: Key): string | null => {
    if (k === IMAGE_REPO) return isImageRepo(form[k].trim()) ? null : t('advanced_panel.factorio_image_repository_problem');
    if (k === 'ipCheckUrl') return /^https?:\/\/\S+$/.test(form[k].trim()) ? null : t('advanced_panel.address_to_ask_problem');
    if (k === 'ddnsSchedule' || isSchedule(k)) return scheduleProblem(form[k]);
    const v = Number(form[k]);
    const { min, max } = limits[k];
    return form[k].trim() !== '' && Number.isInteger(v) && v >= min && v <= max ? null : t('advanced_panel.from_min_to_max', { min, max });
  };
  const keys = GROUPS.flatMap((g) => g.rows.map((r) => r.key));
  const changed = keys.filter((k) => form[k] !== saved[k]);
  const problem = keys.map(problemFor).find(Boolean) ?? null;

  const save = async () => {
    setSaving(true);
    await run(async () => {
      const ip = changed.filter(isPublicIp);
      if (ip.length > 0) {
        const { dns } = await api.setDns(Object.fromEntries(ip.map((k) => [k, form[k].trim()])));
        show({ ddnsSchedule: dns.ddnsSchedule, ipCheckUrl: dns.ipCheckUrl });
      }
      const rest = changed.filter((k) => !isPublicIp(k));
      if (rest.length > 0) {
        show((await api.setAdvanced(Object.fromEntries(rest.map((k) => [k, isSchedule(k) || k === IMAGE_REPO ? form[k].trim() : Number(form[k])])))).settings);
        advancedChanged();
      }
      toastSuccess(t('advanced_panel.advanced_settings_saved'));
    });
    setSaving(false);
  };

  return (
    <Panel
      title={t('advanced_panel.title')}
      note={t('advanced_panel.title_note')}
      actions={<SaveButtons dirty={changed.length > 0} saving={saving} problem={problem} onSave={() => void save()} onUndo={() => setForm(saved)} />}
    >
      <Notices />
      {GROUPS.map((g) => (
        <PanelSection key={g.title} title={g.title} note={g.note}>
          {g.rows.map((row) => {
            const id = `advanced-${row.key}`;
            const def = defaultOf(row.key);
            const bad = problemFor(row.key);
            // TELEMETRY_ENABLED=false or a missing collector keeps usage statistics off, whatever is saved.
            const locked = row.key === 'telemetry' && telemetryLock ? t(telemetryLock === 'env' ? 'advanced_panel.telemetry_locked_env' : 'advanced_panel.telemetry_locked_collector') : null;
            return (
              <SettingRow
                key={row.key}
                label={row.label}
                htmlFor={id}
                about={row.about}
                side={locked ?? (bad && !row.schedule ? <span className="text-red">{bad}</span> : form[row.key] === String(def) ? t('advanced_panel.default') : (
                    <Button variant="ghost" size="small" aria-label={t('advanced_panel.revert_row_to', { label: row.label, value: row.toggle ? t(def ? 'common.on' : 'common.off') : def })} onClick={() => setForm({ ...form, [row.key]: String(def) })}>
                      {row.schedule ? t('advanced_panel.revert') : t('advanced_panel.revert_to', { value: row.toggle ? t(def ? 'common.on' : 'common.off') : def })}
                    </Button>
                  ))}
              >
                  {row.schedule ? (
                    <ScheduleField id={id} label={row.label} presets={row.presets} value={form[row.key]} onChange={(cron) => setForm({ ...form, [row.key]: cron })} />
                  ) : row.text ? (
                    <input id={id} type="text" className="mono" spellCheck={false} aria-invalid={bad ? true : undefined} value={form[row.key]} onChange={(e) => setForm({ ...form, [row.key]: e.target.value })} />
                  ) : row.url ? (
                    <input id={id} type="url" className="mono" aria-invalid={bad ? true : undefined} value={form[row.key]} onChange={(e) => setForm({ ...form, [row.key]: e.target.value })} />
                  ) : row.toggle ? (
                    <input
                      id={id}
                      type="checkbox"
                      checked={!locked && form[row.key] === '1'}
                      disabled={!!locked}
                      onChange={(e) => setForm({ ...form, [row.key]: e.target.checked ? '1' : '0' })}
                    />
                  ) : (
                  <input
                    id={id}
                    type="number"
                    min={limitOf(row.key)?.min}
                    max={limitOf(row.key)?.max}
                    aria-invalid={bad ? true : undefined}
                    value={form[row.key]}
                    onChange={(e) => setForm({ ...form, [row.key]: e.target.value })}
                  />
                  )}
                  {row.unit && <span className="small muted">{row.unit}</span>}
              </SettingRow>
            );
          })}
          {g.id === 'images' && <UnusedImages />}
        </PanelSection>
      ))}
    </Panel>
  );
}
