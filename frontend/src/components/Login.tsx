import { useState } from 'react';
import { api } from '../api';
import { run } from '../ui';
import { Button } from './Button';
import { t } from '../i18n';

export function Login({ onLoggedIn }: { onLoggedIn: (version?: string) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await run(async () => {
      const { version } = await api.login(password);
      onLoggedIn(version);
    });
    setBusy(false);
  };

  return (
    <div className="login-wrap">
      <form className="panel login-box" onSubmit={submit}>
        <div style={{ textAlign: 'center', fontSize: 34 }}>🏭</div>
        <h2 style={{ textAlign: 'center' }}>{t('login.factorio_stack_manager')}</h2>
        <label>{t('login.admin_password')}</label>
        <input
          type="password"
          value={password}
          autoFocus
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button variant="primary" style={{ width: '100%', marginTop: 16 }} disabled={busy}>
          {busy ? t('login.signing_in') : t('login.sign_in')}
        </Button>
      </form>
    </div>
  );
}
