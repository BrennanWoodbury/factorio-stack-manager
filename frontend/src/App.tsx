import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useMatch,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { api } from './api';
import type { SystemStatus } from './types';
import { onDisplayPrefs, setDisplayPrefs } from './format';
import { Login } from './components/Login';
import { Dashboard } from './components/Dashboard';
import { CreateServerForm } from './components/CreateServerForm';
import { NewServerStart } from './components/NewServerStart';
import { ServerCounts } from './components/ServerCounts';
import { SystemChips } from './components/SystemChips';
import { WorldPage } from './components/WorldPage';
import { ServerDetail } from './components/ServerDetail';
import { TemplateDetail } from './components/TemplateDetail';
import { ModpacksView } from './components/ModpacksView';
import { ModSettingsPage } from './components/ModSettingsPage';
import { ModpackDetail } from './components/ModpackDetail';
import { GlobalConfigView, SettingsView } from './components/SettingsView';
import { TempContainersFlag } from './components/TempContainersFlag';
import { NotificationsCenter } from './components/NotificationsCenter';
import SettingsIcon from '@mui/icons-material/Settings';
import { BrandMark } from './components/BrandMark';
import { FeedbackButton } from './components/FeedbackButton';
import { Footer } from './components/Footer';
import { Toaster } from './ui';
import { ConfirmHost } from './components/ConfirmHost';
import { RestartWatcher } from './useRestarts';
import { Button } from './components/Button';
import { Loading } from './components/Loading';
import { CountBadge, updateCountTitle } from './components/CountBadge';
import { useLoad } from './useLoad';
import { useSystemStatus } from './useSystemStatus';
import { t } from './i18n';

/**
 * Loads how dates and times are shown and FSM's language (FSM Settings → Language and dates) before
 * the app first draws, so nothing typed is lost to them arriving late. Saving new ones there draws
 * the app again, so every time follows them.
 */
function DisplayPrefsShell({ children }: { children: ReactNode }) {
  // If they can't load, the browser's own formats are used.
  const { data, error } = useLoad(async () => {
    setDisplayPrefs((await api.displayPrefs()).prefs);
    return true;
  }, []);
  const loaded = data !== null || error !== null;
  const [version, setVersion] = useState(0);
  // Only once they're in: their first arrival mustn't draw the app again.
  useEffect(() => (loaded ? onDisplayPrefs(() => setVersion((v) => v + 1)) : undefined), [loaded]);
  if (!loaded) return <Loading />;
  return <Fragment key={version}>{children}</Fragment>;
}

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
    return <div className="login-wrap muted">{t('app.loading')}</div>;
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
      <DisplayPrefsShell>
        <Shell version={session.version} onLoggedOut={() => setSession({ authenticated: false })} />
      </DisplayPrefsShell>
    </BrowserRouter>
  );
}

function ServerDetailRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  if (!id) return <Navigate to="/servers" replace />;
  // Another server is another page: nothing from the last one stays, or arrives late.
  return <ServerDetail key={id} id={id} onBack={() => navigate('/servers')} />;
}

function WorldRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  if (!id) return <Navigate to="/servers" replace />;
  return <WorldPage key={id} id={id} onLeave={(to) => navigate(to === 'dashboard' ? '/servers' : `/servers/${id}`)} />;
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
      onBack={() => navigate('/servers/new')}
      onClose={() => navigate('/servers')}
      onCreated={(id) => navigate(`/servers/${id}`, { replace: true })}
    />
  );
}

const openPreset = (navigate: ReturnType<typeof useNavigate>) => (pack: string | null, preset: string) =>
  navigate(pack ? `/modpacks/${pack}/templates/${preset}` : `/presets/${preset}`);

function ModpacksRoute() {
  const navigate = useNavigate();
  return <ModpacksView onOpen={(id) => navigate(`/modpacks/${id}`)} onNew={() => navigate('/modpacks/new')} />;
}

/** A built-in World Gen Preset by itself, previewed with a template of your choice. Back returns to where it was opened. */
function PresetRoute() {
  const { presetId } = useParams();
  const navigate = useNavigate();
  if (!presetId || presetId === 'new') return <Navigate to="/modpacks" replace />;
  return (
    <TemplateDetail
      key={presetId}
      id={presetId}
      onOpenPreset={openPreset(navigate)}
      onBack={() => (window.history.length > 1 ? navigate(-1) : navigate('/modpacks'))}
    />
  );
}

/** A pack stays loaded behind its open template, so unsaved pack changes survive. */
function ModpackRoute() {
  const { id, templateId } = useParams();
  const settingsOpen = !!useMatch('/modpacks/:id/mod-settings');
  const covered = !!templateId || settingsOpen;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [dirty, setDirty] = useState(false);
  const [modsAdded, setModsAdded] = useState(0);
  if (!id) return <Navigate to="/modpacks" replace />;
  if (id === 'new' && covered) return <Navigate to="/modpacks/new" replace />;
  // Going between a template and its draft stays on the open tab.
  const open = searchParams.get('tab');
  const sameTab = open ? `?tab=${encodeURIComponent(open)}` : '';
  return (
    <>
      <div hidden={covered}>
        <ModpackDetail
          key={id}
          id={id === 'new' ? undefined : id}
          startOnTemplates={!!templateId}
          tab={settingsOpen ? 'mods' : searchParams.get('tab')}
          onTab={(next) => setSearchParams(next === 'general' ? {} : { tab: next })}
          refreshKey={covered ? 'template' : 'list'}
          modsKey={modsAdded}
          onDirty={setDirty}
          onOpenTemplatePage={(next) => navigate(`/modpacks/${next}${sameTab}`)}
          onBack={() => navigate('/modpacks')}
          onCreated={(made) => navigate(`/modpacks/${made}${sameTab}`, { replace: true })}
          onOpenPreset={(pack, preset) => navigate(pack ? `/modpacks/${pack}/templates/${preset}` : `/presets/${preset}`)}
          onOpenTemplate={(next) => navigate(`/modpacks/${id}/templates/${next}`)}
          onOpenModSettings={() => navigate(`/modpacks/${id}/mod-settings`)}
        />
      </div>
      {settingsOpen && (
        <ModSettingsPage
          key={id}
          id={id}
          unsavedMods={dirty}
          onBack={() => navigate(`/modpacks/${id}?tab=mods`)}
          onModsAdded={() => {
            setModsAdded((n) => n + 1);
            navigate(`/modpacks/${id}?tab=mods`);
          }}
          onOpenDraft={(draft) => navigate(`/modpacks/${draft}/mod-settings`)}
        />
      )}
      {templateId && (
        <TemplateDetail
          key={`${id}/${templateId}`}
          packId={id}
          id={templateId === 'new' ? undefined : templateId}
          unsavedPack={dirty}
          onOpenPreset={(pack, preset) => navigate(pack ? `/modpacks/${pack}/templates/${preset}` : `/presets/${preset}`)}
          onBack={() => navigate(`/modpacks/${id}?tab=templates`)}
        />
      )}
    </>
  );
}

const TABS = [
  { path: '/servers', get label() { return t('app.servers'); }, within: ['/servers'] },
  { path: '/modpacks', get label() { return t('app.server_templates'); }, within: ['/modpacks', '/presets'] },
  { path: '/config', get label() { return t('app.global_config'); }, within: ['/config'] },
];

/** The bar at the top of every page. It loads FSM's status once for everything in it, apart from the pages so they aren't drawn again with it. */
function TopBar({ version, onLoggedOut }: { version?: string; onLoggedOut: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const system = useSystemStatus();
  const updates = system?.templatesWaiting;

  return (
    <header className="app-header">
      <div className="row" style={{ alignItems: 'center', gap: 18 }}>
        <div className="brand" style={{ cursor: 'pointer' }} onClick={() => navigate('/servers')}>
          <BrandMark size={26} />
          <h1>{t('app.factorio_stack_manager')}</h1>
        </div>
        <SystemChips system={system} />
        <ServerCounts onOpen={() => navigate('/servers')} />
      </div>
      <div className="row items-center">
        {TABS.map((tab) => (
          <Button
            key={tab.path}
            className={tab.within.some((p) => location.pathname.startsWith(p)) ? 'primary' : 'ghost'}
            title={tab.path === '/modpacks' ? updateCountTitle(updates) : undefined}
            onClick={() => navigate(tab.path)}
          >
            {tab.label}
            {tab.path === '/modpacks' && <CountBadge count={updates} />}
          </Button>
        ))}
        <TempContainersFlag />
        <NotificationsCenter />
        <Button
          variant={location.pathname.startsWith('/settings') ? 'primary' : 'ghost'}
          iconOnly
          icon={<SettingsIcon fontSize="small" />}
          aria-label={t('app.fsm_settings')}
          title={t('app.fsm_settings')}
          onClick={() => navigate('/settings')}
        />
        <FeedbackButton version={version} />
        <Button
          variant="ghost"
          onClick={async () => {
            await api.logout();
            onLoggedOut();
          }}
        >
          {t('app.log_out')}
        </Button>
      </div>
    </header>
  );
}

function Shell({ version, onLoggedOut }: { version?: string; onLoggedOut: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <>
      <div className="app-shell">
        <TopBar version={version} onLoggedOut={onLoggedOut} />
        <div className={location.pathname.startsWith('/modpacks') || location.pathname.startsWith('/presets') || location.pathname.startsWith('/servers') || location.pathname.startsWith('/settings') || location.pathname.startsWith('/config') ? 'container wide' : 'container'}>
          <Routes>
            <Route path="/" element={<Navigate to="/servers" replace />} />
            <Route path="/servers" element={<Dashboard onOpen={(id, tab) => navigate(`/servers/${id}${tab ? `?tab=${tab}` : ''}`)} />} />
            <Route path="/servers/new" element={<NewServerRoute />} />
            <Route path="/servers/new/:draftId" element={<CreateServerRoute />} />
            <Route path="/servers/:id" element={<ServerDetailRoute />} />
            <Route path="/servers/:id/world" element={<WorldRoute />} />
            <Route path="/modpacks" element={<ModpacksRoute />} />
            <Route path="/modpacks/:id" element={<ModpackRoute />}>
              <Route path="templates/:templateId" />
              <Route path="mod-settings" />
            </Route>
            <Route path="/templates" element={<Navigate to="/modpacks" replace />} />
            <Route path="/presets" element={<Navigate to="/modpacks" replace />} />
            <Route path="/presets/:presetId" element={<PresetRoute />} />
            <Route path="/config" element={<GlobalConfigView />} />
            <Route path="/defaults" element={<Navigate to="/settings#settings/defaults" replace />} />
            <Route path="/settings" element={<SettingsView />} />
            <Route path="*" element={<Navigate to="/servers" replace />} />
          </Routes>
        </div>
        <Footer />
      </div>
      <Toaster />
      <RestartWatcher />
      <ConfirmHost />
    </>
  );
}
