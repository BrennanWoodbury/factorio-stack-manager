import { useCallback, useEffect, useState } from 'react';
import { ResultMessage, type ResultMessageValue } from './ResultMessage';
import { api } from '../api';
import type { FactorioAccount } from '../types';
import { run, toastError } from '../ui';
import { askConfirm } from './ConfirmHost';
import { Button } from './Button';

/**
 * The single global Factorio.com account (username + token) applied to every
 * server — used to download mods from the mod portal and for the game's public
 * server listing. Stored in the app's database; there are no per-server credentials.
 */
export function FactorioAccountPanel() {
  const [account, setAccount] = useState<FactorioAccount | null>(null);
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [action, setAction] = useState<'test' | 'save' | 'clear' | null>(null);
  const [testResult, setTestResult] = useState<ResultMessageValue | null>(null);
  const busy = action !== null;

  const load = useCallback(async () => {
    try {
      const { factorio } = await api.getFactorioAccount();
      setAccount(factorio);
      setUsername(factorio.username);
      setToken('');
    } catch (err) {
      toastError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!account) return null;

  const candidate = token.trim() ? { username, token: token.trim() } : { username };

  const test = async () => {
    setAction('test');
    setTestResult(null);
    try {
      const result = await api.testFactorioAccount(candidate);
      setTestResult({
        ok: result.ok,
        message: result.ok ? 'Factorio.com accepted the credentials.' : result.error,
      });
    } catch {
      setTestResult({ ok: false, message: 'Couldn’t complete the credential test. Try again.' });
    } finally {
      setAction(null);
    }
  };

  const save = async () => {
    setAction('save');
    setTestResult(null);
    await run(async () => {
      const r = await api.setFactorioAccount(candidate);
      setAccount(r.factorio);
      setToken('');
    }, 'Factorio.com account saved');
    await load();
    setAction(null);
  };

  const clearToken = async () => {
    const yes = await askConfirm({
      title: 'Remove the Factorio.com token?', body: 'Mods can’t be downloaded until it’s set again.', confirmLabel: 'Remove token',
    });
    if (!yes) return;
    setAction('clear');
    setTestResult(null);
    await run(() => api.setFactorioAccount({ token: '' }), 'Token cleared');
    await load();
    setAction(null);
  };

  return (
    <div className="panel">
      <div className="spread mb-8">
        <h2 className="m-0">
          Factorio.com account{' '}
          <span
            className={`badge ${account.configured ? 'running' : 'stopped'}`}
            style={{ marginLeft: 6 }}
          >
            <span className="dot" />
            {account.configured ? 'Set' : 'Not set'}
          </span>
        </h2>
        <div className="row">
          <Button disabled={busy} onClick={() => void test()}>
            {action === 'test' ? 'Testing…' : 'Test'}
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {action === 'save' ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
      <div className="small muted mb-12">
        One account for every server — used to download mods from the mod portal and for the public
        server listing. Your username and token are on your{' '}
        <a href="https://factorio.com/profile" target="_blank" rel="noreferrer">factorio.com profile</a>{' '}
        (sign in to see them). Stored in the app's database.
      </div>

      <div className="row">
        <div className="grow">
          <label htmlFor="factorio-username">Username</label>
          <input id="factorio-username" disabled={busy} value={username} onChange={(e) => {
            setUsername(e.target.value);
            setTestResult(null);
          }} />
        </div>
        <div className="grow">
          <label htmlFor="factorio-token">Token {account.hasToken ? '(set — blank keeps it)' : '(not set)'}</label>
          <input
            id="factorio-token"
            disabled={busy}
            autoComplete="new-password"
            type="password"
            placeholder={account.hasToken ? '••••••••' : 'Factorio.com token'}
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              setTestResult(null);
            }}
          />
        </div>
      </div>

      <ResultMessage result={testResult} />

      {account.hasToken && (
        <div className="row mt-12">
          <Button variant="danger-ghost" disabled={busy} onClick={() => void clearToken()}>
            Clear token
          </Button>
        </div>
      )}
    </div>
  );
}
