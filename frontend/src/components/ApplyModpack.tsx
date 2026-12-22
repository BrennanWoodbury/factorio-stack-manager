import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Modpack, TemplateChange } from '../types';
import { toastError, toastSuccess, run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { TemplateOptions } from './TemplateOptions';
import { Button, type ButtonVariant } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** Look at what moving a server to a template changes, then do it. */
function useTemplateMove(serverId: string, onApplied: () => void) {
  const [busy, setBusy] = useState(false);
  const [change, setChange] = useState<(TemplateChange & { templateId: string }) | null>(null);

  const work = async (fn: () => Promise<void>) => {
    setBusy(true);
    await run(async () => {
      await fn();
    });
    setBusy(false);
  };
  const look = (templateId: string) =>
    work(async () => setChange({ ...(await api.templateChange(serverId, templateId)), templateId }));
  const apply = (done: string) =>
    work(async () => {
      if (!change) return;
      const { templateId } = change;
      setChange(null);
      const r = await api.applyModpack(templateId, serverId);
      if (r.errors.length > 0) {
        toastError(t('apply_modpack.some_failed', { count: r.errors.length, errors: r.errors.map((e) => `${e.name}: ${e.error}`).join('; ') }));
      } else toastSuccess(done);
      onApplied();
    });
  const dialog = (title: string, confirmLabel: string, done: string) =>
    change && (
      <ConfirmDialog
        title={change.blocked ? t('apply_modpack.this_template_cant_be_used') : title}
        danger={change.opens || change.missing.length > 0}
        confirmLabel={change.blocked ? 'OK' : confirmLabel}
        body={<Changes change={change} />}
        onCancel={() => setChange(null)}
        onConfirm={() => (change.blocked ? setChange(null) : void apply(done))}
      />
    );
  return { busy, change, look, dialog };
}

/**
 * A server that kept its own copy of its template's mods from an earlier version, and so
 * doesn't get the template's changes: link it back to the template's shared mods.
 */
export function FollowTemplate({ serverId, templateId, templateName, onApplied, variant = 'default' }: {
  serverId: string;
  templateId: string;
  templateName: string;
  onApplied: () => void;
  variant?: ButtonVariant;
}) {
  const { busy, change, look, dialog } = useTemplateMove(serverId, onApplied);
  return (
    <>
      <Button variant={variant} size="small" disabled={busy} onClick={() => void look(templateId)}>
        {busy ? t('apply_modpack.checking') : t('apply_modpack.follow_this_template_again')}
      </Button>
      {dialog(
        t('apply_modpack.follow_again_title', { name: change?.to ?? templateName }),
        t('apply_modpack.follow_this_template_again'),
        t('apply_modpack.follow_again_done'),
      )}
    </>
  );
}

/** Give a server a Server Template, or another one, after showing what that changes. */
export function ApplyModpack({ serverId, appliedModpackId, onApplied }: {
  serverId: string;
  /** The template it uses now, if any. */
  appliedModpackId?: string | null;
  onApplied: () => void;
}) {
  const [packs, setPacks] = useState<Modpack[]>([]);
  const [selected, setSelected] = useState('');
  const { busy, change, look, dialog } = useTemplateMove(serverId, () => {
    setSelected('');
    onApplied();
  });

  useEffect(() => {
    void api
      .listModpacks()
      .then((r) => setPacks(r.modpacks.filter((p) => p.published !== false)))
      .catch(() => {});
  }, []);

  const others = packs.filter((p) => p.id !== appliedModpackId);
  if (others.length === 0) return null;
  const title = appliedModpackId ? t('apply_modpack.change_template') : t('apply_modpack.use_a_server_template');

  return (
    <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      <strong>{title}</strong>
      <div className="small muted info-note">
        {t('apply_modpack.you_see_what_changes_first_nothing')}
      </div>
      <div className="row mt-12">
        <select className="grow" aria-label={title} value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">{t('apply_modpack.choose_a_server_template')}</option>
          <TemplateOptions templates={others} label={(p) => t('apply_modpack.template_mods', { name: p.name, count: p.modCount })} />
        </select>
        <Button variant="primary" disabled={!selected || busy} onClick={() => void look(selected)}>
          {busy ? t('apply_modpack.checking') : `${title}…`}
        </Button>
      </div>
      {dialog(t('apply_modpack.use_title', { name: change?.to ?? '' }), title, t('apply_modpack.template_changed'))}
    </div>
  );
}

function Changes({ change: c }: { change: TemplateChange }) {
  if (c.blocked) return <div className="mod-failed">{c.blocked}</div>;
  const nothing = !c.version && c.missing.length + c.settings.length + c.whitelistLost.length + c.adminsLost.length + c.bansLost.length === 0;
  return (
    <div className="template-change">
      {c.opens && <div className="mod-failed"><Trans i18nKey="apply_modpack.anyone_could_join_the_whitelist_would" components={{ c1: <strong /> }} /></div>}
      {c.missing.length > 0 && (
        <div className="mod-failed"><Trans i18nKey="apply_modpack.the_world_would_lose_what_these_2" values={{ value: c.missing.join(', ') }} /></div>
      )}
      {c.version && <div><Trans i18nKey="apply_modpack.factorio_2" values={{ from: c.version.from, to: c.version.to }} /></div>}
      {c.whitelistLost.length > 0 && <div><Trans i18nKey="apply_modpack.off_the_whitelist_2" values={{ value: c.whitelistLost.join(', ') }} /></div>}
      {c.adminsLost.length > 0 && <div><Trans i18nKey="apply_modpack.no_longer_admins_2" values={{ value: c.adminsLost.join(', ') }} /></div>}
      {c.bansLost.length > 0 && <div>{t('apply_modpack.no_longer_banned', { value: c.bansLost.join(', ') })}</div>}
      {c.settings.map((s) => <div key={s.what}>{s.what}: {s.from} → {s.to}</div>)}
      {nothing && <div>{t('apply_modpack.the_mods_come_from_the_template')}</div>}
      <div className="muted">{t('apply_modpack.nothing_changes_until_the_next_start')}</div>
    </div>
  );
}
