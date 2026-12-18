import { useCallback, useEffect, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { api } from './api';
import type { SystemStatus } from './types';
import { Login } from './components/Login';
import { Dashboard } from './components/Dashboard';
import { CreateServerForm } from './components/CreateServerForm';
import { ServerDetail } from './components/ServerDetail';
import { SettingsView } from './components/SettingsView';
import { NotificationsCenter } from './components/NotificationsCenter';
import { BrandMark } from './components/BrandMark';
import { Footer } from './components/Footer';
import { Toaster } from './ui';

export function App() {
  const [session, setSession] = useState<{ authenticated: boolean; version?: string } | null>(null);

  const checkAuth = useCallback(async () => {
    try {
      setSession(await api.me());
    } catch {
      setSession({ authenticated: false });
    }
  }, []);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  if (session === null) {
    return <div className="login-wrap muted">Loading…</div>;
  }
  if (!session.authenticated) {
    return (
      <>
        <Login onLoggedIn={(version) => setSession({ authenticated: true, version })} />
        <Toaster />
      </>
    );
  }

  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Shell version={session.version} onLoggedOut={() => setSession({ authenticated: false })} />
    </BrowserRouter>
  );
}

function ServerDetailRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  if (!id) return <Navigate to="/servers" replace />;
  return <ServerDetail id={id} onBack={() => navigate('/servers')} />;
}

function CreateServerRoute() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const draftId = searchParams.get('draft') ?? undefined;
  const [system, setSystem] = useState<SystemStatus | null>(null);

  useEffect(() => {
    void api.systemStatus().then(setSystem).catch(() => {});
  }, []);

  return (
    <CreateServerForm
      dnsEnabled={system?.dns.enabled ?? false}
      baseDomain={system?.dns.baseDomain ?? null}
      defaultFactorioImageRepository={system?.defaultFactorioImageRepository}
      resumeDraftId={draftId}
      onClose={() => navigate('/servers')}
      onCreated={(id) => navigate(`/servers/${id}`)}
    />
  );
}

function Shell({ version, onLoggedOut }: { version?: string; onLoggedOut: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const activeTab = location.pathname.startsWith('/servers') ? 'servers' : 'settings';

  return (
    <>
      <div className="app-shell">
        <header className="app-header">
          <div className="brand" style={{ cursor: 'pointer' }} onClick={() => navigate('/servers')}>
            <BrandMark size={26} />
            <h1>Factorio Stack Manager</h1>
          </div>
          <div className="row" style={{ alignItems: 'center' }}>
            <button className={activeTab === 'servers' ? 'primary' : 'ghost'} onClick={() => navigate('/servers')}>
              Servers
            </button>
            <button className={activeTab === 'settings' ? 'primary' : 'ghost'} onClick={() => navigate('/settings')}>
              Settings
            </button>
            <NotificationsCenter />
            <button
              className="ghost"
              onClick={async () => {
                await api.logout();
                onLoggedOut();
              }}
            >
              Log out
            </button>
          </div>
        </header>
        <div className="container">
          <Routes>
            <Route path="/" element={<Navigate to="/servers" replace />} />
            <Route path="/servers" element={<Dashboard onOpen={(id) => navigate(`/servers/${id}`)} />} />
            <Route path="/servers/new" element={<CreateServerRoute />} />
            <Route path="/servers/:id" element={<ServerDetailRoute />} />
            <Route path="/modpacks" element={<Navigate to="/settings#settings/modpacks" replace />} />
            <Route path="/modpacks/:id" element={<SettingsView />} />
            <Route path="/templates" element={<Navigate to="/settings#settings/world-generation-templates" replace />} />
            <Route path="/settings" element={<SettingsView />} />
            <Route path="*" element={<Navigate to="/servers" replace />} />
          </Routes>
        </div>
        <Footer version={version} />
      </div>
      <Toaster />
    </>
  );
}
