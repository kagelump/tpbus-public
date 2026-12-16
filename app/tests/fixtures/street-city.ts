// A tiny two-city street world for the bundle-builder tests (scripts/*-build.mjs): one east-west primary road with Taipei stops along it, one
// north-south road with New Taipei stops along it, a zebra crossing, and one route per city running both ways. Positions are metres from
// (121.55 E, 25.04 N), the origin the street rules project around.
import type { RawRoad } from '../../src/core/street';

const M = 1 / 111195;
export const ll = (x: number, y: number): [number, number] => [121.55 + (x * M) / Math.cos((25.04 * Math.PI) / 180), 25.04 + y * M];

const road = (id: number, pts: [number, number][], tags: Record<string, string>): RawRoad => ({
  id,
  tags,
  geometry: pts.map(([x, y]) => ll(x, y)),
});

/** data/street-raw.json's shape. */
export const streetRaw = () => ({
  bbox: 'test',
  crossings: [{ id: 'n1', tags: { highway: 'crossing', crossing: 'zebra' }, geometry: [ll(200, 0)] }],
  roads: [
    road(
      1,
      [
        [-200, 0],
        [1400, 0],
      ],
      { highway: 'primary', lanes: '4' },
    ),
    road(
      2,
      [
        [2000, -600],
        [2000, 900],
      ],
      { highway: 'secondary' },
    ),
  ],
  serviceRoads: [],
  terminalRoads: [] as RawRoad[],
  sidewalks: [],
});

type Loc = { id: string; name: string; address: string; lat: number; lon: number; bearing: string };
const loc = (id: string, x: number, y: number, bearing: string): Loc => {
  const [lon, lat] = ll(x, y);
  return { id, name: id, address: '', lat, lon, bearing };
};

/**
 * The seed index slice the street builders read: locations, visitsByLocation and sequences. Taipei route tpe:R1 runs east along road 1
 * (direction 0) and back (direction 1); New Taipei route ntpc:N1 runs north along road 2.
 */
export function twoCityIndex() {
  const tpe = [0, 300, 600, 900, 1200].map((x, i) => loc(`tpe:${i}`, x, 6, 'E'));
  const ntpc = [-400, -100, 200, 500, 800].map((y, i) => loc(`ntpc:${i}`, 2006, y, 'N'));
  const sequences: Record<string, { seq: number; locationId: string }[]> = {
    'tpe:R1:0': tpe.map((l, i) => ({ seq: i + 1, locationId: l.id })),
    'tpe:R1:1': [...tpe].reverse().map((l, i) => ({ seq: i + 1, locationId: l.id })),
    'ntpc:N1:0': ntpc.map((l, i) => ({ seq: i + 1, locationId: l.id })),
  };
  const visitsByLocation: Record<string, { routeId: string; direction: number; seq: number }[]> = {};
  for (const [key, seq] of Object.entries(sequences)) {
    const [ns, r, d] = key.split(':');
    for (const v of seq) (visitsByLocation[v.locationId] ??= []).push({ routeId: `${ns}:${r}`, direction: +d!, seq: v.seq });
  }
  return {
    sources: ['tpe', 'ntpc'],
    locations: Object.fromEntries([...tpe, ...ntpc].map(l => [l.id, l])),
    visitsByLocation,
    sequences,
  };
}
