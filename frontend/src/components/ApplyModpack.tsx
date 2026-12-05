import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Modpack, TemplateChange } from '../types';
import { toastError, toastSuccess } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { TemplateOptions } from './TemplateOptions';
import { Button, type ButtonVariant } from './Button';

/** Look at what moving a server to a template changes, then do it. */
function useTemplateMove(serverId: string, onApplied: () => void) {
  const [busy, setBusy] = useState(false);
  const [change, setChange] = useState<(TemplateChange & { templateId: string }) | null>(null);

  const work = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
    }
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
        toastError(`Changed, but ${r.errors.length} mod(s) failed to download: ${r.errors.map((e) => `${e.name}: ${e.error}`).join('; ')}`);
      } else toastSuccess(done);
      onApplied();
    });
  const dialog = (title: string, confirmLabel: string, done: string) =>
    change && (
      <ConfirmDialog
        title={change.blocked ? "This template can't be used" : title}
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
        {busy ? 'Checking…' : 'Follow this template again'}
      </Button>
      {dialog(
        `Follow ${change?.to ?? templateName} again?`,
        'Follow this template again',
        'This server follows its template again from the next start.',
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
  const title = appliedModpackId ? 'Change template' : 'Use a Server Template';

  return (
    <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      <strong>{title}</strong>
      <div className="small muted info-note">
        You see what changes first. Nothing changes until the next start, and a server can&apos;t go back to its own mods.
      </div>
      <div className="row mt-12">
        <select className="grow" aria-label={title} value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">Choose a Server Template…</option>
          <TemplateOptions templates={others} label={(p) => `${p.name} (${p.modCount} mod${p.modCount === 1 ? '' : 's'})`} />
        </select>
        <Button variant="primary" disabled={!selected || busy} onClick={() => void look(selected)}>
          {busy ? 'Checking…' : `${title}…`}
        </Button>
      </div>
      {dialog(`Use ${change?.to ?? ''}?`, title, 'Template changed. It is used from the next start.')}
    </div>
  );
}

function Changes({ change: c }: { change: TemplateChange }) {
  if (c.blocked) return <div className="mod-failed">{c.blocked}</div>;
  const nothing = !c.version && c.missing.length + c.settings.length + c.whitelistLost.length + c.adminsLost.length === 0;
  return (
    <div className="template-change">
      {c.opens && <div className="mod-failed"><strong>Anyone could join.</strong> The whitelist would be empty.</div>}
      {c.missing.length > 0 && (
        <div className="mod-failed">
          The world would lose what these mods added: {c.missing.join(', ')}. It is backed up first.
        </div>
      )}
      {c.version && <div>Factorio: {c.version.from} → {c.version.to}</div>}
      {c.whitelistLost.length > 0 && <div>Off the whitelist: {c.whitelistLost.join(', ')}</div>}
      {c.adminsLost.length > 0 && <div>No longer admins: {c.adminsLost.join(', ')}</div>}
      {c.settings.map((s) => <div key={s.what}>{s.what}: {s.from} → {s.to}</div>)}
      {nothing && <div>The mods come from the template. Nothing else changes.</div>}
      <div className="muted">Nothing changes until the next start.</div>
    </div>
  );
}
