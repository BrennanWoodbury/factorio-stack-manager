import { expect, test } from 'vitest';
import { fitAll, keepInside, MAX_ZOOM, pan, placed, tileAt, zoomAt, type MapTile } from './mapView';

const size = { width: 800, height: 600 };
const bounds = { left: -512, top: -512, right: 512, bottom: 512 };
const tiles: MapTile[] = [-1, 0].flatMap((x) => [-1, 0].map((y) => ({ x, y, file: `${x}${y}` })));

test('zooming keeps the place under the pointer where it is', () => {
  let view = { x: 10, y: -20, zoom: 1 };
  const before = tileAt(view, size, 700, 50);
  for (const factor of [1.5, 3, 0.2]) {
    view = zoomAt(view, size, factor, 700, 50);
    const now = tileAt(view, size, 700, 50);
    expect(now.x).toBeCloseTo(before.x);
    expect(now.y).toBeCloseTo(before.y);
  }
});

test('zoom stops at both ends, and all the way out is everything in the middle', () => {
  expect(zoomAt({ x: 0, y: 0, zoom: 1 }, size, 1e6, 0, 0).zoom).toBe(MAX_ZOOM);
  const all = fitAll(bounds, size);
  expect(all).toEqual({ x: 0, y: 0, zoom: (600 / 1024) * 0.96 });
  expect(keepInside(zoomAt({ x: 300, y: 300, zoom: 1 }, size, 1e-6, 50, 50), bounds, size)).toEqual(all);
  expect(placed(tiles, all, size)).toHaveLength(4);
});

test('dragging moves the map with the pointer, and stops at its edges', () => {
  expect(pan({ x: 0, y: 0, zoom: 2 }, 100, -50)).toEqual({ x: -50, y: 25, zoom: 2 });
  const edge = keepInside(pan({ x: 0, y: 0, zoom: 2 }, -99999, 0), bounds, size);
  expect(edge.x + size.width / 2 / edge.zoom).toBeCloseTo(512 / 0.96);
  expect(keepInside({ x: 90, y: 0, zoom: 0.6 }, bounds, size).x, 'its width fits, so it stays in the middle').toBe(0);
});

test('only pictures in view are shown, without gaps between them', () => {
  const shown = placed(tiles, { x: 100.3, y: 33.7, zoom: 0.77 }, size);
  const [a, b] = [shown.find((s) => s.x === -1 && s.y === 0)!, shown.find((s) => s.x === 0 && s.y === 0)!];
  expect(a.left + a.width).toBe(b.left);
  expect(placed(tiles, { x: 400, y: 400, zoom: 8 }, size).map((s) => s.file)).toEqual(['00']);
});
