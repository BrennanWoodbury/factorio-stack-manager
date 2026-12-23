import { useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import Refresh from '@mui/icons-material/Refresh';
import { api } from '../api';
import { formatTime } from '../format';
import type { MapView } from '../mapView';
import { useLoad } from '../useLoad';
import { toastError } from '../ui';
import { t } from '../i18n';
import { BackButton, Button } from './Button';
import { Banner } from './Banner';
import { ErrorLine, Loading } from './Loading';
import { prettify } from './MapGenEditor';
import { DocsLink } from './DocsLink';
import { PageHeader } from './PageHeader';
import { WorldMap } from './WorldMap';

/**
 * A look inside a server's world: the map of each planet, as of its last save. While this page is
 * open FSM draws the map again after each autosave; Refresh has the server save a copy now.
 */
export function WorldPage({ id, onLeave }: { id: string; onLeave: (to: 'dashboard' | 'server') => void }) {
  const [searchParams, setSearchParams] = useSearchParams();
  // Set by the World button on the dashboard, so Back returns there.
  const { state } = useLocation();
  const fromDashboard = !!(state as { fromDashboard?: boolean } | null)?.fromDashboard;
  const server = useLoad(() => api.getServer(id), [id]);
  const [drawing, setDrawing] = useState(false);
  const world = useLoad(async () => {
    const view = await api.world(id);
    setDrawing(view.drawing);
    return view;
  }, [id], { every: drawing ? 1000 : 10_000 });
  // Where each planet's map was left, for switching back and forth.
  const [views, setViews] = useState<Record<string, MapView>>({});

  const name = server.data?.server.name;
  const { map, error, noWorld } = world.data ?? {};
  const planets = map?.planets ?? [];
  const planet = planets.find((p) => p.name === searchParams.get('planet')) ?? planets[0];

  const refresh = async () => {
    try {
      const view = await api.refreshWorld(id);
      world.setData(view);
      setDrawing(view.drawing);
    } catch (err) {
      toastError((err as Error).message);
    }
  };

  return (
    <>
      <div className="row gap-8 mb-16">
        <BackButton onClick={() => onLeave(fromDashboard ? 'dashboard' : 'server')}>
          {fromDashboard ? t('server_detail.back_to_servers') : name ? t('world.back_to', { name }) : t('button.back')}
        </BackButton>
        {fromDashboard && name && <Button variant="ghost" onClick={() => onLeave('server')}>{t('world.go_to', { name })}</Button>}
      </div>
      <PageHeader
        title={name ? t('world.title', { name }) : t('world.world')}
        description={map && t('world.as_of', { time: formatTime(map.at) })}
        actions={
          <>
            <Button icon={<Refresh fontSize="inherit" />} disabled={drawing || !world.data || noWorld} onClick={() => void refresh()} title={t('world.refresh_hint')}>
              {drawing ? t('world.drawing') : t('world.refresh')}
            </Button>
            <DocsLink page="worldMap" />
          </>
        }
      />
      {error && <Banner kind="warning" className="mb-12" title={t(map ? 'world.not_updated' : 'world.no_map')}>{error}</Banner>}
      {world.error && <ErrorLine message={world.error} />}
      {!world.data && !world.error && <Loading />}
      {planets.length > 0 && (
        <nav className="planet-slider mb-12" aria-label={t('world.planets')}>
          {planets.map((p) => (
            <Button
              key={p.name}
              variant="ghost"
              className={p === planet ? 'active' : undefined}
              aria-current={p === planet ? 'page' : undefined}
              onClick={() => setSearchParams({ planet: p.name }, { replace: true, state })}
            >
              {prettify(p.name)}
            </Button>
          ))}
        </nav>
      )}
      {planet && (
        <WorldMap
          key={planet.name}
          planet={planet}
          label={prettify(planet.name)}
          pictureUrl={(file) => api.worldPictureUrl(id, file)}
          view={views[planet.name] ?? null}
          onView={(view) => setViews((all) => ({ ...all, [planet.name]: view }))}
        />
      )}
      {world.data && !planet && !error && (
        <div className="panel muted">
          {noWorld ? t('world.no_world') : drawing ? t('world.first_drawing') : t('world.nothing_revealed')}
        </div>
      )}
    </>
  );
}
