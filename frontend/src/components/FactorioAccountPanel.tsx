import { useCallback, useEffect, useState } from 'react';
import { ResultMessage, type ResultMessageValue } from './ResultMessage';
import { api } from '../api';
import type { FactorioAccount } from '../types';
import { run } from '../ui';
import { askConfirm } from './ConfirmHost';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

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
    await run(async () => {
      const { factorio } = await api.getFactorioAccount();
      setAccount(factorio);
      setUsername(factorio.username);
      setToken('');
    });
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
        message: result.ok ? t('factorio_account_panel.factorio_com_accepted_the_credentials') : result.error,
      });
    } catch {
      setTestResult({ ok: false, message: t('factorio_account_panel.couldnt_complete_the_credential_test_try') });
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
    }, t('factorio_account_panel.factorio_com_account_saved'));
    await load();
    setAction(null);
  };

  const clearToken = async () => {
    const yes = await askConfirm({
      title: t('factorio_account_panel.remove_the_factorio_com_token'), body: t('factorio_account_panel.mods_cant_be_downloaded_until_its'), confirmLabel: t('factorio_account_panel.remove_token'),
    });
    if (!yes) return;
    setAction('clear');
    setTestResult(null);
    await run(() => api.setFactorioAccount({ token: '' }), t('factorio_account_panel.token_cleared'));
    await load();
    setAction(null);
  };

  return (
    <div className="panel">
      <div className="spread mb-8">
        <h2 className="m-0">
          {t('factorio_account_panel.factorio_com_account')}{' '}
          <span
            className={`badge ${account.configured ? 'running' : 'stopped'}`}
            style={{ marginLeft: 6 }}
          >
            <span className="dot" />
            {account.configured ? t('factorio_account_panel.set') : t('factorio_account_panel.not_set')}
          </span>
        </h2>
        <div className="row">
          <Button disabled={busy} onClick={() => void test()}>
            {action === 'test' ? t('factorio_account_panel.testing') : t('factorio_account_panel.test')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {action === 'save' ? t('factorio_account_panel.saving') : t('factorio_account_panel.save')}
          </Button>
        </div>
      </div>
      <div className="small muted mb-12"><Trans i18nKey="factorio_account_panel.one_account_for_every_server_used_2" components={{ c1: <a href="https://factorio.com/profile" target="_blank" rel="noreferrer" /> }} /></div>

      <div className="row">
        <div className="grow">
          <label htmlFor="factorio-username">{t('factorio_account_panel.username')}</label>
          <input id="factorio-username" disabled={busy} value={username} onChange={(e) => {
            setUsername(e.target.value);
            setTestResult(null);
          }} />
        </div>
        <div className="grow">
          <label htmlFor="factorio-token"><Trans i18nKey="factorio_account_panel.token_2" values={{ value: account.hasToken ? t('factorio_account_panel.set_blank_keeps_it') : t('factorio_account_panel.not_set_2') }} /></label>
          <input
            id="factorio-token"
            disabled={busy}
            autoComplete="new-password"
            type="password"
            placeholder={account.hasToken ? '••••••••' : t('factorio_account_panel.factorio_com_token')}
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
            {t('factorio_account_panel.clear_token')}
          </Button>
        </div>
      )}
    </div>
  );
}
