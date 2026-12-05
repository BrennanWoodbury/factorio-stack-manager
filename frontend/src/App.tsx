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
import { NewServerStart } from './components/NewServerStart';
import { ServerCounts } from './components/ServerCounts';
import { ServerDetail } from './components/ServerDetail';
import { TemplateDetail } from './components/TemplateDetail';
import { ModpacksView } from './components/ModpacksView';
import { ModpackDetail } from './components/ModpackDetail';
import { GlobalConfigView, SettingsView } from './components/SettingsView';
import { TempContainersFlag } from './components/TempContainersFlag';
import { NotificationsCenter } from './components/NotificationsCenter';
import { BrandMark } from './components/BrandMark';
import { Footer } from './components/Footer';
import { Toaster } from './ui';
import { ConfirmHost } from './components/ConfirmHost';
import { RestartWatcher } from './useRestarts';
import { PresetsView } from './components/PresetsView';
import { ServerConfiguration, SERVER_CONFIGURATION_TABS } from './components/ServerConfiguration';
import { NewServersPanel } from './components/NewServersPanel';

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

function NewServerRoute() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const resume = searchParams.get('draft');
  if (resume) return <Navigate to={`/servers/new/${resume}`} replace />;
  return (
    <NewServerStart
      templateId={searchParams.get('template')}
      onStarted={(id) => navigate(`/servers/new/${id}`)}
      onClose={() => navigate('/servers')}
    />
  );
}

function CreateServerRoute() {
  const navigate = useNavigate();
  const { draftId } = useParams();
  const [system, setSystem] = useState<SystemStatus | null>(null);

  useEffect(() => {
    void api.systemStatus().then(setSystem).catch(() => {});
  }, []);

  if (!draftId) return <Navigate to="/servers/new" replace />;
  return (
    <CreateServerForm
      key={draftId}
      draftId={draftId}
      dnsEnabled={system?.dns.enabled ?? false}
      baseDomain={system?.dns.baseDomain ?? null}
      onOpenTemplate={(id) => navigate(`/modpacks/${id}`)}
      onOpenDraft={(id) => navigate(`/servers/new/${id}`)}
      onClose={() => navigate('/servers')}
      onCreated={(id) => navigate(`/servers/${id}`)}
    />
  );
}

const openPreset = (navigate: ReturnType<typeof useNavigate>) => (pack: string | null, preset: string) =>
  navigate(pack ? `/modpacks/${pack}/templates/${preset}` : `/presets/${preset}`);

/** Server Templates, with the World Gen Presets every template can use in a tab of their own (`#presets`). */
function ModpacksRoute() {
  const navigate = useNavigate();
  const { hash } = useLocation();
  return (
    <ModpacksView
      onOpen={(id) => navigate(`/modpacks/${id}`)}
      onNew={() => navigate('/modpacks/new')}
      presets={<PresetsView onOpen={(id) => navigate(`/presets/${id}`)} onOpenPreset={openPreset(navigate)} />}
      presetsOpen={hash === '#presets'}
      onPresetsOpen={(open) => navigate(open ? '/modpacks#presets' : '/modpacks', { replace: true })}
    />
  );
}

/** One World Gen Preset that every template can use. The list is under Server Templates. */
function PresetRoute() {
  const { presetId } = useParams();
  const navigate = useNavigate();
  if (!presetId) return <Navigate to="/modpacks#presets" replace />;
  return (
    <TemplateDetail
      key={presetId}
      id={presetId === 'new' ? undefined : presetId}
      onOpenPreset={openPreset(navigate)}
      onBack={() => navigate('/modpacks#presets')}
    />
  );
}

/** A pack stays loaded behind its open template, so unsaved pack changes survive. */
function ModpackRoute() {
  const { id, templateId } = useParams();
  const navigate = useNavigate();
  const [dirty, setDirty] = useState(false);
  if (!id) return <Navigate to="/modpacks" replace />;
  if (id === 'new' && templateId) return <Navigate to="/modpacks/new" replace />;
  return (
    <>
      <div hidden={!!templateId}>
        <ModpackDetail
          key={id}
          id={id === 'new' ? undefined : id}
          startOnTemplates={!!templateId}
          refreshKey={templateId ? 'template' : 'list'}
          onDirty={setDirty}
          onOpenTemplatePage={(next) => navigate(`/modpacks/${next}`)}
          onBack={() => navigate('/modpacks')}
          onCreated={(made) => navigate(`/modpacks/${made}`, { replace: true })}
          onOpenPreset={(pack, preset) => navigate(pack ? `/modpacks/${pack}/templates/${preset}` : `/presets/${preset}`)}
          onOpenTemplate={(next) => navigate(`/modpacks/${id}/templates/${next}`)}
        />
      </div>
      {templateId && (
        <TemplateDetail
          key={`${id}/${templateId}`}
          packId={id}
          id={templateId === 'new' ? undefined : templateId}
          unsavedPack={dirty}
          onOpenPreset={(pack, preset) => navigate(pack ? `/modpacks/${pack}/templates/${preset}` : `/presets/${preset}`)}
          onBack={() => navigate(`/modpacks/${id}`)}
        />
      )}
    </>
  );
}

const TABS = [
  { path: '/servers', label: 'Servers', within: ['/servers'] },
  { path: '/modpacks', label: 'Server Configuration', within: [...SERVER_CONFIGURATION_TABS.map(([path]) => path), '/presets'] },
  { path: '/settings', label: 'FSM Settings', within: ['/settings'] },
];

function Shell({ version, onLoggedOut }: { version?: string; onLoggedOut: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <>
      <div className="app-shell">
        <header className="app-header">
          <div className="row" style={{ alignItems: 'center', gap: 18 }}>
            <div className="brand" style={{ cursor: 'pointer' }} onClick={() => navigate('/servers')}>
              <BrandMark size={26} />
              <h1>Factorio Stack Manager</h1>
            </div>
            <ServerCounts onOpen={() => navigate('/servers')} />
          </div>
          <div className="row" style={{ alignItems: 'center' }}>
            {TABS.map((t) => (
              <button
                key={t.path}
                className={t.within.some((p) => location.pathname.startsWith(p)) ? 'primary' : 'ghost'}
                onClick={() => navigate(t.path)}
              >
                {t.label}
              </button>
            ))}
            <TempContainersFlag />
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
        <div className={location.pathname.startsWith('/modpacks') || location.pathname.startsWith('/presets') || location.pathname.startsWith('/servers') || location.pathname.startsWith('/settings') || location.pathname.startsWith('/config') || location.pathname.startsWith('/defaults') ? 'container wide' : 'container'}>
          <Routes>
            <Route path="/" element={<Navigate to="/servers" replace />} />
            <Route path="/servers" element={<Dashboard onOpen={(id) => navigate(`/servers/${id}`)} />} />
            <Route path="/servers/new" element={<NewServerRoute />} />
            <Route path="/servers/new/:draftId" element={<CreateServerRoute />} />
            <Route path="/servers/:id" element={<ServerDetailRoute />} />
            <Route path="/modpacks" element={<ServerConfiguration current="/modpacks"><ModpacksRoute /></ServerConfiguration>} />
            <Route path="/modpacks/:id" element={<ModpackRoute />}>
              <Route path="templates/:templateId" />
            </Route>
            <Route path="/templates" element={<Navigate to="/modpacks" replace />} />
            <Route path="/presets" element={<Navigate to="/modpacks#presets" replace />} />
            <Route path="/presets/:presetId" element={<PresetRoute />} />
            <Route path="/config" element={<ServerConfiguration current="/config"><GlobalConfigView /></ServerConfiguration>} />
            <Route path="/defaults" element={<ServerConfiguration current="/defaults"><NewServersPanel /></ServerConfiguration>} />
            <Route path="/settings" element={<SettingsView />} />
            <Route path="*" element={<Navigate to="/servers" replace />} />
          </Routes>
        </div>
        <Footer version={version} />
      </div>
      <Toaster />
      <RestartWatcher />
      <ConfirmHost />
    </>
  );
}
