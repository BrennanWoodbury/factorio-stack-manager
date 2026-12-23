import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import Add from '@mui/icons-material/Add';
import FitScreen from '@mui/icons-material/FitScreen';
import Fullscreen from '@mui/icons-material/Fullscreen';
import FullscreenExit from '@mui/icons-material/FullscreenExit';
import Home from '@mui/icons-material/Home';
import Remove from '@mui/icons-material/Remove';
import { fitAll, keepInside, pan, placed, tileAt, zoomAt, type MapView, type Size } from '../mapView';
import type { PlanetMap } from '../types';
import { t } from '../i18n';
import { Button } from './Button';

const STEP = 1.5;

/**
 * One planet's map, to drag and zoom: a grid of pictures, one pixel per game tile. `view` is
 * where it looks; null starts at spawn. A new map takes the old one's place without moving it.
 */
export function WorldMap({ planet, label, pictureUrl, view: saved, onView }: {
  planet: PlanetMap;
  label: string;
  pictureUrl: (file: string) => string;
  view: MapView | null;
  onView: (view: MapView) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [full, setFull] = useState(false);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const tiles = useMemo(() => planet.tiles.map(([x, y, file]) => ({ x, y, file })), [planet]);
  const { bounds } = planet;
  const spawn: MapView = { ...planet.spawn, zoom: 2 };
  // Kept inside here too: the box changes size, such as for full screen.
  const view = size.width > 0 ? keepInside(saved ?? spawn, bounds, size) : spawn;

  // Several moves can arrive before the next draw, so each starts from the last one.
  const latest = useRef(view);
  latest.current = view;
  const change = (next: (v: MapView) => MapView) => {
    latest.current = keepInside(next(latest.current), bounds, size);
    onView(latest.current);
  };
  const zoomBy = (factor: number, x = size.width / 2, y = size.height / 2) =>
    change((v) => zoomAt(v, size, factor, x, y));

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  const place = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // React listens for the wheel passively, which can't stop the page from scrolling too.
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    e.preventDefault();
    const { x, y } = place(e);
    // Lines or pages, in some browsers, instead of pixels.
    const amount = e.deltaY * (e.deltaMode === 0 ? 1 : 33);
    zoomBy(Math.exp(-Math.max(-200, Math.min(200, amount)) / 400), x, y);
  };
  useEffect(() => {
    const el = box.current!;
    const on = (e: WheelEvent) => wheel.current(e);
    el.addEventListener('wheel', on, { passive: false });
    return () => el.removeEventListener('wheel', on);
  }, []);

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    fingers.current.set(e.pointerId, place(e));
  };
  const move = (e: PointerEvent) => {
    const now = place(e);
    if (e.pointerType === 'mouse') setPointer(now);
    const before = fingers.current.get(e.pointerId);
    if (!before) return;
    const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
    fingers.current.set(e.pointerId, now);
    if (!other) {
      change((v) => pan(v, now.x - before.x, now.y - before.y));
      return;
    }
    // Two fingers: zoom by how far apart they are, around the middle, and move with it.
    const apart = (p: { x: number; y: number }) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
    const middle = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 };
    change((v) => pan(
      zoomAt(v, size, apart(now) / apart(before), middle.x, middle.y),
      (now.x - before.x) / 2, (now.y - before.y) / 2,
    ));
  };
  const up = (e: PointerEvent) => void fingers.current.delete(e.pointerId);

  const key = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    const moves: Record<string, [number, number]> = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] };
    if (moves[e.key]) change((v) => pan(v, ...moves[e.key]));
    else if (e.key === '+' || e.key === '=') zoomBy(STEP);
    else if (e.key === '-') zoomBy(1 / STEP);
    else return;
    e.preventDefault();
  };

  const at = pointer && tileAt(view, size, pointer.x, pointer.y);
  const control = (name: string, icon: ReactNode, onClick: () => void) => (
    <span className="world-map-control">
      <Button icon={icon} iconOnly aria-label={name} onClick={onClick} />
      {/* Its own label: a browser's tooltip is slow, and a pop-up elsewhere on the page is hidden in full screen. */}
      <span className="world-map-tip small" aria-hidden>{name}</span>
    </span>
  );
  return (
    <div
      ref={box}
      className="world-map"
      role="group"
      aria-label={t('world.map_label', { planet: label })}
      tabIndex={0}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={() => setPointer(null)}
      onKeyDown={key}
    >
      {size.width > 0 && placed(tiles, view, size).map(({ x, y, file, ...where }) => (
        // Keyed by place, so a changed picture replaces the old one without a gap.
        <img key={`${x},${y}`} src={pictureUrl(file)} alt="" draggable={false} style={{ ...where, imageRendering: view.zoom >= 1 ? 'pixelated' : 'auto' }} />
      ))}
      {at && <span className="world-map-at mono small">{t('world.position', { x: Math.floor(at.x), y: Math.floor(at.y) })}</span>}
      {/* A press on a button isn't the start of a drag. */}
      <div className="world-map-controls" onPointerDown={(e) => e.stopPropagation()}>
        {control(t('world.zoom_in'), <Add fontSize="inherit" />, () => zoomBy(STEP))}
        {control(t('world.zoom_out'), <Remove fontSize="inherit" />, () => zoomBy(1 / STEP))}
        {control(t('world.to_spawn'), <Home fontSize="inherit" />, () => change(() => spawn))}
        {control(t('world.show_all'), <FitScreen fontSize="inherit" />, () => change(() => fitAll(bounds, size)))}
        {document.fullscreenEnabled && control(
          full ? t('world.leave_full_screen') : t('world.full_screen'),
          full ? <FullscreenExit fontSize="inherit" /> : <Fullscreen fontSize="inherit" />,
          () => void (full ? document.exitFullscreen() : box.current!.requestFullscreen()).catch(() => {}),
        )}
      </div>
    </div>
  );
}
