// Synthetic scheduled-layer data: a Taipei index, the boot bundle (`kl`) and two small regions, `aaa` and `bbb`, that share one kerb
// (`aaa:L1`, which a `bbb:` route uses through a copied record) and both carry the same island coach `thb:R9`.
import type { IntercityBundle } from '../../src/core/intercity';
import type { SchedRegion } from '../../src/core/sched-regions';
import type { RouteVisit, StaticIndex, StopLocation } from '../../src/core/types';

const loc = (id: string, lat: number, lon: number): StopLocation => ({ id, name: id, address: '', lat, lon, bearing: '' });
const seq = (routeId: string, locs: string[], direction: 0 | 1 = 0): RouteVisit[] =>
  locs.map((locationId, i) => ({ routeId, stopId: `${routeId}S${i}`, direction, seq: i, locationId, name: locationId }));
const route = (id: string) => ({ id, name: id.split(':R')[1]!, departure: '甲', destination: '乙', operator: '' });

export const cityIndex = (): StaticIndex => ({
  version: 1,
  sources: ['tpe', 'ntpc'],
  builtAt: 1,
  sourceUpdatedAt: 'x',
  locations: { 'tpe:L1': loc('tpe:L1', 25.04, 121.56) },
  routes: { 'tpe:R1': route('tpe:R1') },
  visitsByLocation: { 'tpe:L1': seq('tpe:R1', ['tpe:L1']) },
  stats: { visits: 1, droppedVisits: 0, syntheticLocations: 0 },
  sequences: { 'tpe:R1:0': seq('tpe:R1', ['tpe:L1']) },
});

const bundle = (o: Partial<IntercityBundle>): IntercityBundle => ({
  format: 'intercity/1',
  builtAt: '2026-12-10T00:00:00Z',
  timetableUpdatedAt: null,
  locations: {},
  routes: {},
  sequences: {},
  live: {},
  timetable: {},
  ...o,
});

/** The coach both regions carry, stopping at a kerb of each before it ends its trip at `thb:L9` (no bundle has that kerb). */
const thb = {
  routes: { 'thb:R9': route('thb:R9') },
  sequences: { 'thb:R9:0': seq('thb:R9', ['aaa:L1', 'bbb:L1', 'thb:L9']) },
  timetable: { 'thb:R9:0': { trips: [{ days: 127, at: [600, 660], sub: '9' }], headways: [], noService: [] } },
};

export const klBundle = (): IntercityBundle =>
  bundle({
    locations: { 'tpe:L1': loc('tpe:L1', 25.04, 121.56), 'kl:L2': loc('kl:L2', 25.13, 121.74) },
    routes: { 'kl:R1813': route('kl:R1813') },
    sequences: { 'kl:R1813:0': seq('kl:R1813', ['tpe:L1', 'kl:L2']) },
    live: { 'kl:R1813:0': [{ path: 100, subRoute: '181301', seq: [0, 1] }] },
  });

export const aaaBundle = (): IntercityBundle =>
  bundle({
    region: 'aaa',
    locations: { 'aaa:L1': loc('aaa:L1', 23.5, 120.5), 'aaa:L2': loc('aaa:L2', 23.6, 120.6), 'bbb:L1': loc('bbb:L1', 24.5, 121.0) },
    routes: { 'aaa:R1': route('aaa:R1'), ...thb.routes },
    sequences: { 'aaa:R1:0': seq('aaa:R1', ['aaa:L1', 'aaa:L2']), ...thb.sequences },
    timetable: { 'aaa:R1:0': { trips: [], headways: [], noService: [] }, ...thb.timetable },
  });

export const bbbBundle = (): IntercityBundle =>
  bundle({
    region: 'bbb',
    builtAt: '2026-12-11T00:00:00Z',
    // `aaa:L1` is aaa's kerb: bbb carries a copy of its record.
    locations: { 'bbb:L1': loc('bbb:L1', 24.5, 121.0), 'aaa:L1': loc('aaa:L1', 23.5, 120.5) },
    routes: { 'bbb:R1': route('bbb:R1'), ...thb.routes },
    sequences: { 'bbb:R1:0': seq('bbb:R1', ['bbb:L1', 'aaa:L1', 'bbb:L9']), ...thb.sequences },
    timetable: thb.timetable,
  });

export const manifestRows = (): SchedRegion[] => [
  { id: 'aaa', name: '甲縣', nameEn: 'Aaa', bbox: [120, 23, 121, 24], file: 'sched/aaa.json.gz', sources: ['aaa', 'thb'] },
  { id: 'bbb', name: '乙縣', nameEn: 'Bbb', bbox: [120.8, 24.2, 121.5, 25], file: 'sched/bbb.json.gz', sources: ['bbb', 'thb'] },
];
/** `thb` is in both regions: which carries a coach or one of its stops is in `shared`. */
export const manifest = () => ({
  format: 'sched-regions/1',
  regions: manifestRows(),
  shared: { thb: { R9: ['bbb', 'aaa'], T77: ['aaa'], L5: ['zzz'] } },
});
