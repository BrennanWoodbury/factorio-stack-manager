import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Modpack } from '../types';
import { run } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';

/** A built-in template differs from how it came: it has presets, config or a draft. */
export const isCustomized = (t: Modpack): boolean => t.templateCount > 0 || !!t.draftId || !!t.hasConfig;

/** Put a built-in template back as it came. */
export function ResetTemplateDialog({ template, onCancel, onReset }: {
  template: Modpack;
  onCancel: () => void;
  onReset: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [servers, setServers] = useState<string[] | null>(null);
  useEffect(() => {
    let stopped = false;
    api.getModpack(template.id).then(
      (d) => !stopped && setServers(d.usedBy.filter((s) => s.mounted).map((s) => s.name)),
      () => !stopped && setServers([]),
    );
    return () => {
      stopped = true;
    };
  }, [template.id]);

  const n = template.templateCount;
  return (
    <ConfirmDialog
      title={`Reset "${template.name}"?`}
      body={[
        n > 0 && `Its ${n} World Gen Preset${n === 1 ? ' is' : 's are'} deleted.`,
        template.hasConfig && 'Its config goes back to the global defaults.',
        template.draftId && 'Its draft is discarded.',
        servers && servers.length > 0 && `${servers.join(', ')} get${servers.length === 1 ? 's' : ''} the change at the next start.`,
      ].filter(Boolean).join(' ')}
      confirmLabel={busy ? 'Resetting…' : 'Reset template'}
      confirmDisabled={busy || servers === null}
      onCancel={onCancel}
      onConfirm={async () => {
        if (busy) return;
        setBusy(true);
        if (await run(() => api.resetTemplate(template.id), 'Template reset')) onReset();
        else onCancel();
      }}
    />
  );
}
