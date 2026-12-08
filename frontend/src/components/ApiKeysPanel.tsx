import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { copyText } from '../clipboard';
import type { ApiKey } from '../types';
import { run } from '../ui';
import { askConfirm } from './ConfirmHost';
import { Button } from './Button';
import { formatTime } from '../format';

const accessLabels = { read: 'Read only', write: 'Read and write' };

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
      title: `Revoke "${key.name}"?`, body: 'Clients using this key will lose access immediately.', confirmLabel: 'Revoke key',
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
      <h2 id="api-keys-heading">API keys</h2>
      <p className="small muted">Keys grant API access across all servers in this manager.</p>
      {error && <p role="alert">{error}</p>}
      {keys === null ? (
        error
          ? <Button onClick={() => setAttempt(attempt + 1)}>Retry</Button>
          : <p role="status">Loading keys…</p>
      ) : (
        <>
          {created ? (
            <div>
              <label htmlFor="created-api-key">API key for {created.key.name}</label>
              <p id="api-key-hint" className="small muted">Copy this key now. The secret is shown only once.</p>
              <input id="created-api-key" className="mono" aria-describedby="api-key-hint"
                readOnly autoFocus value={created.token} onFocus={(event) => event.target.select()} />
              <div className="row mt-8">
                <Button onClick={() => void run(() => copyText(created.token), 'Key copied')}>Copy key</Button>
                <Button onClick={() => setCreated(null)}>Done</Button>
              </div>
            </div>
          ) : (
            <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={create}>
              <div className="grow">
                <label htmlFor="api-key-name">Key name</label>
                <input id="api-key-name" required maxLength={100} value={name}
                  disabled={busy} onChange={(event) => setName(event.target.value)} />
              </div>
              <div>
                <label htmlFor="api-key-access">Access</label>
                <select id="api-key-access" aria-describedby="api-key-permissions" value={access} disabled={busy}
                  onChange={(event) => setAccess(event.target.value as ApiKey['access'])}>
                  <option value="read">{accessLabels.read}</option>
                  <option value="write">{accessLabels.write}</option>
                </select>
              </div>
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Create key</Button>
              <p id="api-key-permissions" className="small muted" style={{ flexBasis: '100%', margin: 0 }}>
                This key can list servers, check their status, and read logs.
                {access === 'write' && " It can also start, stop, and restart servers, change debug capture, and edit each server's name, description, player limit, and auto-restart setting."}
              </p>
            </form>
          )}

          <h3>Active keys</h3>
          {keys.length === 0 ? <p className="small muted">No API keys.</p> : (
            <div style={{ overflowX: 'auto' }}>
              <table aria-label="Active API keys">
                <thead>
                  <tr><th>Name</th><th>Access</th><th>Created</th><th aria-label="Actions" /></tr>
                </thead>
                <tbody>
                  {keys.map((key) => (
                    <tr key={key.id}>
                      <td style={{ overflowWrap: 'anywhere' }}>{key.name}</td>
                      <td>{accessLabels[key.access]}</td>
                      <td><time dateTime={key.createdAt}>{formatTime(key.createdAt)}</time></td>
                      <td>
                        <Button variant="danger-ghost" size="small" disabled={busy} aria-label={`Revoke ${key.name}`}
                          onClick={() => void revoke(key)}>Revoke</Button>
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
