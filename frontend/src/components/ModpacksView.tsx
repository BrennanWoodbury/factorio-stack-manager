import { LinkedText } from './LinkedText';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader, TabBar } from './PageHeader';
import AddIcon from '@mui/icons-material/Add';
import { api } from '../api';
import type { Modpack } from '../types';
import { run, toastError, toastSuccess } from '../ui';
import { CloneDialog } from './CloneDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { DeleteTemplateDialog } from './DeleteTemplateDialog';
import { isCustomized, ResetTemplateDialog } from './ResetTemplateDialog';
import { Button } from './Button';
import { UpdateCount, updateCountTitle } from './UpdateCount';
import { NeedsFactorioAccount } from './NeedsFactorioAccount';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

/** The shared modpack registry: list, create, import. */
export function ModpacksView({
  onOpen,
  onNew,
}: {
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const [packs, setPacks] = useState<Modpack[]>([]);
  const [cloning, setCloning] = useState<Modpack | null>(null);
  const [discarding, setDiscarding] = useState<Modpack | null>(null);
  const [removing, setRemoving] = useState<Modpack | null>(null);
  const [resetting, setResetting] = useState<Modpack | null>(null);
  const [tab, setTab] = useState<'builtin' | 'custom' | null>(null);
  const [opening, setOpening] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    await run(async () => {
      const r = await api.listModpacks();
      setPacks(r.modpacks);
    });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Starts a draft and opens it. A template that has one shows Resume on the draft's own row instead. */
  const edit = async (id: string) => {
    setOpening(true);
    await run(async () => onOpen((await api.openDraft(id)).pack.id));
    setOpening(false);
  };

  const importFile = async (file: File) => {
    try {
      const manifest = JSON.parse(await file.text());
      const r = await api.importModpack(manifest);
      toastSuccess(t('modpacks_view.imported_name', { name: r.pack.name }));
      await load();
      onOpen(r.pack.id);
    } catch (err) {
      toastError(t('modpacks_view.import_failed_message', { message: (err as Error).message }));
    }
  };

  const lists = { custom: packs.filter((p) => !p.builtin), builtin: packs.filter((p) => p.builtin) };
  // Your own first, once there are any.
  const active = tab ?? (lists.custom.length > 0 ? 'custom' : 'builtin');
  const waiting = (list: Modpack[]) => list.filter((p) => p.waiting).length;
  const tabs = (
    <TabBar
      label={t('modpacks_view.server_template_sections')}
      tabs={[
        ['builtin', <>{t('lists.builtin_count', { count: lists.builtin.length })}<UpdateCount count={waiting(lists.builtin)} /></>, { title: updateCountTitle(waiting(lists.builtin)) }],
        ['custom', <>{t('lists.custom_count', { count: lists.custom.length })}<UpdateCount count={waiting(lists.custom)} /></>, { title: updateCountTitle(waiting(lists.custom)) }],
      ] as const}
      current={active}
      docs="serverTemplates"
      onChange={setTab}
    />
  );
  return (
    <>
      <NeedsFactorioAccount />
      <input
        ref={fileRef}
        type="file"
        accept=".json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importFile(f);
        }}
      />
      <PageHeader
        title={t('modpacks_view.server_templates')}
        description={t('modpacks_view.each_template_holds_mods_world_gen')}
        actions={<>
          <Button variant="ghost" onClick={() => fileRef.current?.click()}>
            {t('modpacks_view.import')}
          </Button>
          <Button variant="primary" onClick={onNew} icon={<AddIcon fontSize="inherit" />}>
            {t('modpacks_view.new_template')}
          </Button>
        </>}
      />
      {tabs}

      {lists[active].length === 0 && (
        <div className="panel muted">
          {active === 'custom' ? t('modpacks_view.no_custom_templates_yet_make_a') : t('modpacks_view.no_built_in_templates')}
        </div>
      )}

      {lists[active].map((p) => (
        <div key={p.id} className="template-group">
        <div className="server-card" onClick={() => onOpen(p.id)}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 15 }}><span role="link" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(p.id); }}>{p.name}</span> <span className={`small ${p.published ? 'muted' : 'mod-waiting'}`}>{p.builtin ? t('modpacks_view.built_in') : p.published ? t('modpacks_view.live') : t('modpacks_view.not_published')}{p.runsVersion ? t('modpacks_view.factorio_runsversion', { runsVersion: p.runsVersion }) : ''}</span>{p.held && <span className="small mod-waiting"> {p.runsVersion ? t('modpacks_view.factorio_version_on_hold', { version: p.held.version }) : t('modpacks_view.mods_need_attention')}</span>}{p.modUpdates && p.modUpdates.updates.length > 0 && <span className="small mod-updates-badge"><Trans i18nKey="modpacks_view.mod_update_2" values={{ length: p.modUpdates.updates.length, value: p.modUpdates.updates.length === 1 ? '' : 's' }} /></span>}{p.bookmarkChanges && <span className="small mod-updates-badge"> {t('modpacks_view.bookmarks_changed')}</span>}</div>
            <div className="small muted">
              {p.modCount} {t('modpacks_view.mod')}{p.modCount === 1 ? '' : 's'}
              {' · '}
              {p.templateCount} {t('modpacks_view.preset')}{p.templateCount === 1 ? '' : 's'}
              {p.description && <> · <LinkedText text={p.description} /></>}
            </div>
          </div>
          <div className="row template-buttons">
            {!p.draftId && (
              <Button
                size="small"
                disabled={opening}
                title={p.published ? t('modpacks_view.starts_a_draft') : undefined}
                onClick={(e) => { e.stopPropagation(); void (p.published ? edit(p.id) : onOpen(p.id)); }}
              >
                {t('modpacks_view.edit')}
              </Button>
            )}
            <Button variant="ghost" size="small" onClick={(e) => { e.stopPropagation(); setCloning(p); }}>
              {t('modpacks_view.clone')}
            </Button>
            <a href={api.exportModpackUrl(p.id)} onClick={(e) => e.stopPropagation()}>
              <Button variant="ghost" size="small">{t('modpacks_view.export')}</Button>
            </a>
            {p.builtin ? (
              <Button
                variant="danger-ghost" size="small"
                disabled={!isCustomized(p)}
                title={isCustomized(p) ? undefined : t('modpacks_view.it_is_already_as_it_came')}
                onClick={(e) => {
                  e.stopPropagation();
                  setResetting(p);
                }}
              >
                {t('modpacks_view.reset')}
              </Button>
            ) : (
              <Button
                variant="danger-ghost" size="small"
                onClick={(e) => {
                  e.stopPropagation();
                  setRemoving(p);
                }}
              >
                {t('modpacks_view.delete')}
              </Button>
            )}
          </div>
        </div>
        {p.draftId && (
          <div className="server-card template-draft" onClick={() => onOpen(p.draftId!)}>
            <div>
              <strong>{t('modpacks_view.draft')}</strong>
              <div className="small muted info-note">{p.autoUpdate?.state === 'testing' ? t('modpacks_view.fsm_is_testing') : t('modpacks_view.not_live_yet')}</div>
            </div>
            <div className="row template-buttons">
              <Button size="small" onClick={(e) => { e.stopPropagation(); onOpen(p.draftId!); }}>
                {t('modpacks_view.resume')}
              </Button>
              <Button variant="danger-ghost" size="small" onClick={(e) => { e.stopPropagation(); setDiscarding(p); }}>
                {t('modpacks_view.discard')}
              </Button>
            </div>
          </div>
        )}
        </div>
      ))}

      {cloning && <CloneDialog id={cloning.id} name={cloning.name} onCancel={() => setCloning(null)} onCloned={onOpen} />}
      {discarding && (
        <ConfirmDialog
          title={t('modpacks_view.discard_the_draft_of_name', { name: discarding.name })}
          body={t('modpacks_view.its_downloads_stop_and_all_of')}
          confirmLabel={t('modpacks_view.discard_draft')}
          onCancel={() => setDiscarding(null)}
          onConfirm={() => {
            const { id } = discarding;
            setDiscarding(null);
            void run(() => api.discardTemplateDraft(id), t('modpacks_view.draft_discarded')).then(load);
          }}
        />
      )}
      {resetting && (
        <ResetTemplateDialog
          template={resetting}
          onCancel={() => setResetting(null)}
          onReset={() => {
            setResetting(null);
            void load();
          }}
        />
      )}
      {removing && (
        <DeleteTemplateDialog
          template={removing}
          onCancel={() => setRemoving(null)}
          onDeleted={() => {
            setRemoving(null);
            void load();
          }}
        />
      )}
    </>
  );
}
