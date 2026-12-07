// Associate OSM bus-platform lines with boarding locations. Geometry is never moved or invented; unmatched locations get nothing.
export interface RawPlatform {
  id: number;
  tags: Record<string, string>;
  geometry: [number, number][];
} // [lon, lat]
export interface LocPoint {
  id: string;
  lon: number;
  lat: number;
  bearing: string;
}
/** `closed` = an area platform (first == last point): drawn as a plain polygon fill, never as a thick ring. */
export interface PlatformFeature {
  id: number | string;
  kind?: 'island' | 'brt';
  coords: [number, number][];
  locs: string[];
  closed?: true;
  shelter?: true;
  name?: string;
}
// Thresholds follow the evidence (sample: p50 2.1 m, p95 7.6 m). Candidates in the 12–25 m band are COUNTED (report) but not drawn.
export const MAX_DIST_M = 12,
  BAND_MAX_M = 25,
  AXIS_TOL_DEG = 35,
  UNKNOWN_BEARING_MAX_M = 6,
  MIN_LEN_M = 3,
  MAX_LEN_M = 80; // index cells are 60 m: only vertices are indexed, which is valid while MAX_LEN_M <= 80 (test below)
const RAD = Math.PI / 180,
  BEAR: Record<string, number> = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
type XY = [number, number];
export const project =
  (lat0: number, lon0: number) =>
  ([lon, lat]: [number, number]): XY => [(lon - lon0) * 111195 * Math.cos(lat0 * RAD), (lat - lat0) * 111195];
export function distToSegment(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    L = dx * dx + dy * dy,
    t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
export const axisDeg = (a: XY, b: XY) => (Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD + 360) % 180;
export const axisDiff = (a: number, b: number) => {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
};
/** Defence in depth (the extractor filters too): bus platforms only, nothing indoor/underground/rail-ish. */
const isBus = (t: Record<string, string>) =>
  (t.highway === 'platform' || (t.public_transport === 'platform' && t.bus === 'yes')) &&
  !t.railway &&
  t.indoor !== 'yes' &&
  !(Number(t.layer) < 0) &&
  !(Number(t.level) < 0) &&
  !t.level &&
  !['light_rail', 'subway', 'train', 'tram', 'monorail'].some(m => t[m] === 'yes');
const closedRing = (g: [number, number][]) => g.length >= 4 && g[0]![0] === g[g.length - 1]![0] && g[0]![1] === g[g.length - 1]![1];
const length = (m: XY[]) => m.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - m[i]![0], p[1] - m[i]![1]), 0);

export function associatePlatforms(ways: RawPlatform[], locs: LocPoint[], lat0 = 25.04, lon0 = 121.55) {
  const m = project(lat0, lon0);
  const usable = ways
    .filter(w => isBus(w.tags) && w.geometry.length >= 2)
    .map(w => {
      const pm = w.geometry.map(m);
      let best: [XY, XY] = [pm[0]!, pm[1]!],
        bl = -1;
      for (let i = 1; i < pm.length; i++) {
        const l = Math.hypot(pm[i]![0] - pm[i - 1]![0], pm[i]![1] - pm[i - 1]![1]);
        if (l > bl) {
          bl = l;
          best = [pm[i - 1]!, pm[i]!];
        }
      }
      return { w, pm, len: length(pm), axis: axisDeg(best[0], best[1]) };
    })
    .filter(p => p.len >= MIN_LEN_M && p.len <= MAX_LEN_M);
  const cell = new Map<string, Set<number>>(),
    key = (x: number, y: number) => `${Math.floor(x / 60)},${Math.floor(y / 60)}`;
  usable.forEach((p, i) => {
    for (const q of p.pm) {
      const k = key(q[0], q[1]);
      (cell.get(k) ?? cell.set(k, new Set()).get(k)!).add(i);
    }
  });
  const out = new Map<number, PlatformFeature>(),
    dists: number[] = [];
  const rej = { far: 0, angle: 0, unknownBearing: 0, band12to25: 0 };
  for (const l of locs) {
    const p = m([l.lon, l.lat]),
      cx = Math.floor(p[0] / 60),
      cy = Math.floor(p[1] / 60),
      cands = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const i of cell.get(`${cx + dx},${cy + dy}`) ?? []) cands.add(i);
    let best: { i: number; d: number } | null = null;
    const b = BEAR[l.bearing];
    for (const i of cands) {
      const pl = usable[i]!;
      let d = Infinity;
      for (let k = 1; k < pl.pm.length; k++) d = Math.min(d, distToSegment(p, pl.pm[k - 1]!, pl.pm[k]!));
      if (d > MAX_DIST_M) {
        if (d <= BAND_MAX_M) rej.band12to25++;
        else rej.far++;
        continue;
      }
      if (b === undefined && d > UNKNOWN_BEARING_MAX_M) {
        rej.unknownBearing++;
        continue;
      }
      if (b !== undefined && axisDiff(pl.axis, b % 180) > AXIS_TOL_DEG) {
        rej.angle++;
        continue;
      }
      if (!best || d < best.d) best = { i, d };
    }
    if (best) {
      dists.push(best.d);
      const pl = usable[best.i]!,
        w = pl.w;
      const e = out.get(w.id) ?? {
        id: w.id,
        coords: w.geometry.map(c => [+c[0].toFixed(7), +c[1].toFixed(7)] as [number, number]),
        locs: [],
        ...(closedRing(w.geometry) ? { closed: true as const } : {}),
        ...(w.tags.shelter === 'yes' ? { shelter: true as const } : {}),
        ...(w.tags.name ? { name: w.tags.name } : {}),
      };
      e.locs.push(l.id);
      out.set(w.id, e);
    }
  }
  dists.sort((a, b) => a - b);
  return {
    features: [...out.values()],
    usable: usable.length,
    matchedLocations: dists.length,
    distP50: dists[Math.floor(dists.length / 2)] ?? null,
    distP95: dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.95))] ?? null,
    rejected: rej,
  };
}

/** Mapped traffic-island areas (OSM area:highway=traffic_island) near boarding points: any vertex within `maxM` of a location. Geometry untouched. */
export function associateIslands(
  areas: { id: number | string; geometry: [number, number][] }[],
  locs: LocPoint[],
  maxM = 40,
  lat0 = 25.04,
  lon0 = 121.55,
): PlatformFeature[] {
  const m = project(lat0, lon0),
    pts = locs.map(l => ({ id: l.id, p: m([l.lon, l.lat]) })),
    out: PlatformFeature[] = [];
  for (const a of areas) {
    if (a.geometry.length < 4) continue;
    const ring = a.geometry.map(m),
      near: string[] = [];
    for (const l of pts) {
      let d = Infinity;
      for (let k = 1; k < ring.length; k++) d = Math.min(d, distToSegment(l.p, ring[k - 1]!, ring[k]!));
      if (d <= maxM) near.push(l.id);
    }
    if (near.length)
      out.push({
        id: a.id,
        kind: 'island',
        closed: true,
        coords: a.geometry.map(c => [+c[0].toFixed(7), +c[1].toFixed(7)] as [number, number]),
        locs: near,
      });
  }
  return out;
}
