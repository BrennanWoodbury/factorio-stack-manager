/** The part of a planet a map shows: the game tile in its middle, and how many pixels wide a tile is. */
export interface MapView { x: number; y: number; zoom: number }
export interface Size { width: number; height: number }
/** The revealed land's edges, in game tiles. */
export interface Bounds { left: number; top: number; right: number; bottom: number }
export interface MapTile { x: number; y: number; file: string }

/** Game tiles along each side of one picture. Matches TILE_PIXELS in the backend's worldMap.ts. */
export const TILE = 512;
export const MAX_ZOOM = 16;

/** The game tile under a point of the map. */
export function tileAt(view: MapView, size: Size, px: number, py: number): { x: number; y: number } {
  return { x: view.x + (px - size.width / 2) / view.zoom, y: view.y + (py - size.height / 2) / view.zoom };
}

const middle = (b: Bounds) => ({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 });
/** Share of the map's box the revealed land fills when all of it shows. */
const FILL = 0.96;

/** Everything revealed, in the middle, with a little room around it. As far out as a map zooms. */
export function fitAll(bounds: Bounds, size: Size): MapView {
  const zoom = Math.min(size.width / (bounds.right - bounds.left), size.height / (bounds.bottom - bounds.top)) * FILL;
  return { ...middle(bounds), zoom: Math.min(zoom || 1, MAX_ZOOM) };
}

/** Zoom by `factor`, keeping the game tile under (px, py) where it is. */
export function zoomAt(view: MapView, size: Size, factor: number, px: number, py: number): MapView {
  const zoom = Math.min(MAX_ZOOM, view.zoom * factor);
  const under = tileAt(view, size, px, py);
  return { zoom, x: under.x - (px - size.width / 2) / zoom, y: under.y - (py - size.height / 2) / zoom };
}

/** Move by pixels. */
export function pan(view: MapView, dx: number, dy: number): MapView {
  return { ...view, x: view.x - dx / view.zoom, y: view.y - dy / view.zoom };
}

/** Not further out than everything revealed, and not past its edges: a side that fits whole stays in the middle. */
export function keepInside(view: MapView, bounds: Bounds, size: Size): MapView {
  const zoom = Math.max(fitAll(bounds, size).zoom, view.zoom);
  const mid = middle(bounds);
  const within = (v: number, center: number, land: number, box: number) => {
    const room = Math.max(0, land / FILL - box / zoom) / 2;
    return Math.min(center + room, Math.max(center - room, v));
  };
  return {
    zoom,
    x: within(view.x, mid.x, bounds.right - bounds.left, size.width),
    y: within(view.y, mid.y, bounds.bottom - bounds.top, size.height),
  };
}

/** The pictures in view and where each goes. Edges land on whole pixels, so no gaps show between them. */
export function placed(tiles: MapTile[], view: MapView, size: Size): (MapTile & { left: number; top: number; width: number; height: number })[] {
  const px = (x: number) => Math.round((x - view.x) * view.zoom + size.width / 2);
  const py = (y: number) => Math.round((y - view.y) * view.zoom + size.height / 2);
  return tiles.flatMap((t) => {
    const [left, top, right, bottom] = [px(t.x * TILE), py(t.y * TILE), px((t.x + 1) * TILE), py((t.y + 1) * TILE)];
    if (right <= 0 || bottom <= 0 || left >= size.width || top >= size.height) return [];
    return [{ ...t, left, top, width: right - left, height: bottom - top }];
  });
}
