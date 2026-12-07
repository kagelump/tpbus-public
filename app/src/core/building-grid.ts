// Ground-plane maths for the building occluders (ui/occluders.ts): a grid of 50 m cells indexing building footprints, and the cheap
// test for which buildings stand between a point and the camera. Pure: no map, no projection.

export const CELL_M = 50;
export const M_PER_DEG = 111195;

/** Grid key of a cell (gx, gy are cell indices east and north). */
export const cellKey = (gx: number, gy: number) => gx * 100003 + gy;

/** Cell indices of a point; `kx` is metres per degree of longitude at the index's latitude. */
export function cellOf(lon: number, lat: number, kx: number): [number, number] {
  return [Math.floor((lon * kx) / CELL_M), Math.floor((lat * M_PER_DEG) / CELL_M)];
}

/** A footprint ring's centre (lon, lat), radius (m) around it, and the range of cells its outline touches. */
export interface Footprint {
  cx: number;
  cy: number;
  r: number;
  gx0: number;
  gy0: number;
  gx1: number;
  gy1: number;
}
export function footprint(ring: readonly (readonly number[])[], kx: number): Footprint {
  let gx0 = Infinity,
    gy0 = Infinity,
    gx1 = -Infinity,
    gy1 = -Infinity,
    sx = 0,
    sy = 0;
  for (const [lon, lat] of ring) {
    const [gx, gy] = cellOf(lon!, lat!, kx);
    if (gx < gx0) gx0 = gx;
    if (gx > gx1) gx1 = gx;
    if (gy < gy0) gy0 = gy;
    if (gy > gy1) gy1 = gy;
    sx += lon!;
    sy += lat!;
  }
  const cx = sx / ring.length,
    cy = sy / ring.length;
  let r = 0;
  for (const [lon, lat] of ring) r = Math.max(r, Math.hypot((lon! - cx) * kx, (lat! - cy) * M_PER_DEG));
  return { cx, cy, r, gx0, gy0, gx1, gy1 };
}

/** Keys of the cells within `reachM` of cell (gx, gy): the square of cells that a circle of that radius can reach. */
export function cellsAround(gx: number, gy: number, reachM: number): number[] {
  const r = Math.ceil(reachM / CELL_M),
    out: number[] = [];
  for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) out.push(cellKey(gx + dx, gy + dy));
  return out;
}

/**
 * Whether a footprint can stand between a point and the camera: the camera looks along the map bearing, so it is behind every point;
 * a building counts when it reaches past the point towards the camera and comes within its own radius plus `padM` of the sight line.
 */
export function standsInFront(f: Footprint, lon: number, lat: number, bearingDeg: number, padM: number, kx: number): boolean {
  const a = (bearingDeg * Math.PI) / 180,
    tx = -Math.sin(a), // towards the camera, east and north
    ty = -Math.cos(a),
    dx = (f.cx - lon) * kx,
    dy = (f.cy - lat) * M_PER_DEG,
    along = dx * tx + dy * ty,
    across = Math.abs(dx * ty - dy * tx);
  return along > -f.r && across < f.r + padM;
}

export interface LonLatBox {
  west: number;
  south: number;
  east: number;
  north: number;
}
/** Whether `outer` contains `inner`: a view inside the area seen at the last index needs no new one (tiles back from the cache fire no event). */
export function boxContains(outer: LonLatBox | null, inner: LonLatBox): boolean {
  return !!outer && inner.west >= outer.west && inner.east <= outer.east && inner.south >= outer.south && inner.north <= outer.north;
}
