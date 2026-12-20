import { useState } from 'react';
import type { DependencyResolution, ResolvedDependency } from '../types';
import { Modal } from './Modal';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/**
 * Approve/cancel gate for adding a mod that pulls in other mods.
 *
 * Required dependencies are listed but not selectable — the mod cannot load
 * without them, so opting out would only produce a server that fails to start.
 * Optional ones are checkboxes, pre-ticked for `+` dependencies because that is
 * what the game itself does. Nothing is added unless the user confirms.
 */
export function ModDependencyDialog({
  resolution,
  onConfirm,
  onCancel,
}: {
  resolution: DependencyResolution;
  /** Every mod name to add, the requested one first. */
  onConfirm: (names: string[]) => void;
  onCancel: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(resolution.optional.filter((d) => d.defaultEnabled).map((d) => d.name)),
  );

  const toggle = (name: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const names = [
    resolution.name,
    ...resolution.required.map((d) => d.name),
    ...resolution.optional.filter((d) => picked.has(d.name)).map((d) => d.name),
  ];
  const conflicts = resolution.incompatible.filter((d) => d.installed);

  return (
    <Modal
      title={t('mod_dependency_dialog.add_title', { title: resolution.title })}
      size="medium"
      onClose={onCancel}
      actions={
        <>
          <Button variant="ghost" onClick={onCancel}>
            {t('mod_dependency_dialog.cancel')}
          </Button>
          <Button variant="primary" onClick={() => onConfirm(names)} autoFocus><Trans i18nKey="mod_dependency_dialog.add_mod" values={{ length: names.length, value: names.length === 1 ? '' : 's' }} /></Button>
        </>
      }
    >

        {resolution.required.length > 0 && (
          <Section
            title={t('mod_dependency_dialog.requires', { count: resolution.required.length })}
            hint={t('mod_dependency_dialog.added_together_the_mod_wont_load')}
          >
            {resolution.required.map((d) => (
              <DepRow key={d.name} dep={d} showVia={d.via !== resolution.name} />
            ))}
          </Section>
        )}

        {resolution.optional.length > 0 && (
          <Section title={t('mod_dependency_dialog.optional')} hint={t('mod_dependency_dialog.tick_any_you_also_want')}>
            {resolution.optional.map((d) => (
              <label
                key={d.name}
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start', margin: 0 }}
              >
                <input
                  type="checkbox"
                  style={{ width: 'auto', marginTop: 3 }}
                  checked={picked.has(d.name)}
                  onChange={() => toggle(d.name)}
                />
                <DepRow dep={d} showVia={false} />
              </label>
            ))}
          </Section>
        )}

        {conflicts.length > 0 && (
          <Section title={t('mod_dependency_dialog.conflicts_with_mods_you_already_have')} tone="danger">
            {conflicts.map((d) => (
              <div key={d.name} className="small"><Trans i18nKey="mod_dependency_dialog.cannot_be_enabled_at_the_same_2" values={{ title: d.title, name: d.name }} components={{ c1: <strong />, c2: <span className="mono muted" /> }} /></div>
            ))}
          </Section>
        )}

        {/* Overhaul mods list dozens of these (Space Exploration: 50). None are
            installed, so name a few and count the rest rather than filling the
            dialog with mods the user has never heard of. */}
        {resolution.incompatible.length > conflicts.length && (
          <div className="small muted mb-12"><Trans i18nKey="mod_dependency_dialog.also_incompatible_with_2" values={{ value: summarise(resolution.incompatible.filter((d) => !d.installed)) }} /></div>
        )}

        {resolution.missing.length > 0 && (
          <Section title={t('mod_dependency_dialog.not_found_on_the_mod_portal')} tone="danger">
            <div className="small"><Trans i18nKey="mod_dependency_dialog.add_these_yourself_if_the_mod_2" values={{ value: resolution.missing.join(', ') }} /></div>
          </Section>
        )}

        {resolution.truncated && (
          <div className="small muted mb-12">
            {t('mod_dependency_dialog.this_mod_has_an_unusually_deep')}
          </div>
        )}

        {resolution.satisfied.length > 0 && (
          <div className="small muted mb-12"><Trans i18nKey="mod_dependency_dialog.already_covered_2" values={{ value: resolution.satisfied.join(', ') }} /></div>
        )}
    </Modal>
  );
}

/** "a, b, c and 47 others" — a long list of names that are only informational. */
function summarise(deps: ResolvedDependency[], shown = 4): string {
  const names = deps.map((d) => d.name);
  if (names.length <= shown + 1) return names.join(', ');
  const rest = names.length - shown;
  return t('mod_dependency_dialog.value1_and_rest_others', { value1: names.slice(0, shown).join(', '), rest });
}

function Section({
  title,
  hint,
  tone,
  children,
}: {
  title: string;
  hint?: string;
  tone?: 'danger';
  children: React.ReactNode;
}) {
  return (
    <div className="mb-16">
      <div className="small" style={{ color: tone === 'danger' ? 'var(--red)' : undefined }}>
        <strong>{title}</strong>
      </div>
      {hint && (
        <div className="small muted mb-8">
          {hint}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
        {children}
      </div>
    </div>
  );
}

function DepRow({ dep, showVia }: { dep: ResolvedDependency; showVia: boolean }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div className="small">
        <strong>{dep.title}</strong> <span className="mono muted">{dep.name}</span>
        {dep.constraint && <span className="small muted"> {dep.constraint}</span>}
      </div>
      {showVia && <div className="small muted"><Trans i18nKey="mod_dependency_dialog.needed_by_2" values={{ via: dep.via }} /></div>}
      {dep.summary && (
        <div className="small muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {dep.summary}
        </div>
      )}
    </div>
  );
}
