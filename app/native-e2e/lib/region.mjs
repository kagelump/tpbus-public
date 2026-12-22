// A scheduled region for the replay test build (flow `regional-stops`): the public repo ships none, so the runner lays this one into the
// web bundle before it is copied into the native project, where scripts/build-region-stops.mjs makes the map's catalog of it as for a
// real one. As many stops as the largest real region (Taichung, about 8,000), so the times the app logs mean something.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Where the flow's rider stands: central Taichung. */
export const TAICHUNG = [24.162, 120.6483];
export const REGION_STOP = { zh: '臺中測試站', en: 'Taichung Test Stop' };
/**
 * Where the tapped stop is from the rider (metres east, north): as far as map-tap's stop is from its rider, so both flows tap the same
 * point of the screen.
 */
const TAP_OFFSET = [36, -426];
const BBOX = [120.5, 24.05, 120.8, 24.28];
const M_PER_DEG = 111_320;

/** `{ manifest, bundle }`: the region manifest and the one region's bundle (`intercity/1`, src/core/intercity.ts). Always the same. */
export function testRegion() {
  const kx = M_PER_DEG * Math.cos((TAICHUNG[0] * Math.PI) / 180);
  const at = [TAICHUNG[0] + TAP_OFFSET[1] / M_PER_DEG, TAICHUNG[1] + TAP_OFFSET[0] / kx];
  const metres = (lat, lon) => Math.hypot((lat - at[0]) * M_PER_DEG, (lon - at[1]) * kx);
  const locations = {};
  const add = (name, nameEn, lat, lon) => {
    const id = `txg:L${Object.keys(locations).length + 1}`;
    locations[id] = { id, name, nameEn, address: '', lat: +lat.toFixed(6), lon: +lon.toFixed(6), bearing: 'N' };
    return id;
  };
  // The stop to tap has a kerb every 35 m in a square 140 m wide, so the tap need not land on a point.
  const tapped = [];
  for (let y = -2; y <= 2; y++)
    for (let x = -2; x <= 2; x++) tapped.push(add(REGION_STOP.zh, REGION_STOP.en, at[0] + (y * 35) / M_PER_DEG, at[1] + (x * 35) / kx));
  // The rest: a stop with two kerbs at each point of a grid over the region.
  const others = [];
  const [COLS, ROWS] = [64, 62];
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      const lat = BBOX[1] + ((r + 0.5) / ROWS) * (BBOX[3] - BBOX[1]),
        lon = BBOX[0] + ((c + 0.5) / COLS) * (BBOX[2] - BBOX[0]);
      if (metres(lat, lon) < 300) continue;
      const n = r * COLS + c + 1;
      others.push([add(`測試${n}站`, `Test ${n}`, lat, lon), add(`測試${n}站`, `Test ${n}`, lat + 0.0002, lon + 0.0002)]);
    }
  const routes = {},
    sequences = {};
  const route = (n, stops) => {
    const id = `txg:R${n}`;
    routes[id] = { id, name: String(n), nameEn: String(n), departure: '起站', destination: '終站', operator: '' };
    sequences[`${id}:0`] = stops.map((locationId, seq) => ({
      routeId: id,
      stopId: `${id}.${seq}`,
      direction: 0,
      seq,
      locationId,
      name: locations[locationId].name,
    }));
  };
  // Each route is a loop, so its last stop is boarded at as well.
  route(1, [...tapped, tapped[0]]);
  for (let i = 0; i < others.length; i += 40)
    for (const side of [0, 1]) {
      const stops = others.slice(i, i + 40).map(pair => pair[side]);
      route(2 + (i / 40) * 2 + side, [...stops, stops[0]]);
    }
  const bundle = {
    format: 'intercity/1',
    region: 'txg',
    builtAt: '2026-12-01T00:00:00Z',
    timetableUpdatedAt: null,
    locations,
    routes,
    sequences,
    live: {},
    timetable: {},
  };
  const manifest = {
    format: 'sched-regions/1',
    regions: [{ id: 'txg', name: '臺中市', nameEn: 'Taichung', bbox: BBOX, file: 'geo/sched/txg.json.gz', sources: ['txg'] }],
  };
  return { manifest, bundle };
}

/** Lays the region into the web bundle at `dist`, in place of any regions it has. */
export function layTestRegion(dist) {
  const { manifest, bundle } = testRegion();
  mkdirSync(join(dist, 'geo/sched'), { recursive: true });
  writeFileSync(join(dist, 'geo/sched/regions.json'), JSON.stringify(manifest));
  writeFileSync(join(dist, 'geo/sched/txg.json.gz'), gzipSync(JSON.stringify(bundle)));
}
