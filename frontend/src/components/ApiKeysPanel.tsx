import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { copyText } from '../clipboard';
import type { ApiKey } from '../types';
import { run } from '../ui';
import { askConfirm } from './ConfirmHost';
import { Button } from './Button';
import { formatTime } from '../format';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

const accessLabels = { get read() { return t('api_keys_panel.read_only'); }, get write() { return t('api_keys_panel.read_and_write'); } };

export function ApiKeysPanel() {
  const [keys, setKeys] = useState<ApiKey[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState('');
  const [access, setAccess] = useState<ApiKey['access']>('read');
  const [created, setCreated] = useState<{ key: ApiKey; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    setError('');
    api.listApiKeys().then(
      ({ keys }) => { if (current) setKeys(keys); },
      (err: Error) => { if (current) setError(err.message); },
    );
    return () => { current = false; };
  }, [attempt]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy || !keys) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.createApiKey(name.trim(), access);
      setKeys([result.key, ...keys]);
      setCreated(result);
      setName('');
      setAccess('read');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(key: ApiKey) {
    if (!keys || busy) return;
    const yes = await askConfirm({
      title: t('api_keys_panel.revoke_name', { name: key.name }), body: t('api_keys_panel.clients_using_this_key_will_lose'), confirmLabel: t('api_keys_panel.revoke_key'),
    });
    if (!yes) return;
    setBusy(true);
    setError('');
    try {
      await api.revokeApiKey(key.id);
      setKeys(keys.filter((item) => item.id !== key.id));
      if (created?.key.id === key.id) setCreated(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="api-keys-heading">
      <h2 id="api-keys-heading">{t('api_keys_panel.api_keys')}</h2>
      <p className="small muted">{t('api_keys_panel.keys_grant_api_access_across_all')}</p>
      {error && <p role="alert">{error}</p>}
      {keys === null ? (
        error
          ? <Button onClick={() => setAttempt(attempt + 1)}>{t('api_keys_panel.retry')}</Button>
          : <p role="status">{t('api_keys_panel.loading_keys')}</p>
      ) : (
        <>
          {created ? (
            <div>
              <label htmlFor="created-api-key"><Trans i18nKey="api_keys_panel.api_key_for_2" values={{ name: created.key.name }} /></label>
              <p id="api-key-hint" className="small muted">{t('api_keys_panel.copy_this_key_now_the_secret')}</p>
              <input id="created-api-key" className="mono" aria-describedby="api-key-hint"
                readOnly autoFocus value={created.token} onFocus={(event) => event.target.select()} />
              <div className="row mt-8">
                <Button onClick={() => void run(() => copyText(created.token), t('api_keys_panel.key_copied'))}>{t('api_keys_panel.copy_key')}</Button>
                <Button onClick={() => setCreated(null)}>{t('api_keys_panel.done')}</Button>
              </div>
            </div>
          ) : (
            <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={create}>
              <div className="grow">
                <label htmlFor="api-key-name">{t('api_keys_panel.key_name')}</label>
                <input id="api-key-name" required maxLength={100} value={name}
                  disabled={busy} onChange={(event) => setName(event.target.value)} />
              </div>
              <div>
                <label htmlFor="api-key-access">{t('api_keys_panel.access')}</label>
                <select id="api-key-access" aria-describedby="api-key-permissions" value={access} disabled={busy}
                  onChange={(event) => setAccess(event.target.value as ApiKey['access'])}>
                  <option value="read">{accessLabels.read}</option>
                  <option value="write">{accessLabels.write}</option>
                </select>
              </div>
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>{t('api_keys_panel.create_key')}</Button>
              <p id="api-key-permissions" className="small muted" style={{ flexBasis: '100%', margin: 0 }}><Trans i18nKey="api_keys_panel.this_key_can_list_servers_check_2" values={{ value: access === 'write' && t('api_keys_panel.it_can_also_start_stop_and') }} /></p>
            </form>
          )}

          <h3>{t('api_keys_panel.active_keys')}</h3>
          {keys.length === 0 ? <p className="small muted">{t('api_keys_panel.no_api_keys')}</p> : (
            <div style={{ overflowX: 'auto' }}>
              <table aria-label={t('api_keys_panel.active_api_keys')}>
                <thead>
                  <tr><th>{t('api_keys_panel.name')}</th><th>{t('api_keys_panel.access')}</th><th>{t('api_keys_panel.created')}</th><th aria-label={t('api_keys_panel.actions')} /></tr>
                </thead>
                <tbody>
                  {keys.map((key) => (
                    <tr key={key.id}>
                      <td style={{ overflowWrap: 'anywhere' }}>{key.name}</td>
                      <td>{accessLabels[key.access]}</td>
                      <td><time dateTime={key.createdAt}>{formatTime(key.createdAt)}</time></td>
                      <td>
                        <Button variant="danger-ghost" size="small" disabled={busy} aria-label={t('api_keys_panel.revoke_name_2', { name: key.name })}
                          onClick={() => void revoke(key)}>{t('api_keys_panel.revoke')}</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
