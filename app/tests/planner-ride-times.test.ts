// core/planner/ride-times: the measured ride-time pack (shape × bucket ratio per route direction, citywide fallback, measured headways).
import { describe, expect, it } from 'vitest';
import { buildTransitNetwork } from '../src/core/planner/network';
import {
  mergeRideTimes,
  parseRideTimes,
  RATIO_SCALE,
  RIDE_BANDS,
  RIDE_BUCKETS,
  rideBucket,
  timedNetwork,
  type RideTimesFile,
} from '../src/core/planner/ride-times';
import { headwayWait } from '../src/core/planner/timing';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const locations: Record<string, StopLocation> = {};
const route = (r: string, xs: number[]): RouteVisit[] =>
  xs.map((x, i) => {
    const id = `tpe:L${r}${i}`;
    locations[id] = { id, name: id, address: '', bearing: '', lat: 25, lon: 121.5 + x / 100_900 };
    return { routeId: `tpe:R${r}`, direction: 0, stopId: `tpe:S${r}${i}`, seq: i, locationId: id, name: id };
  });
const INDEX = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations,
  routes: {
    'tpe:R1': { id: 'tpe:R1', name: '1', departure: '', destination: '', operator: '', headway: '1010' },
    'tpe:R2': { id: 'tpe:R2', name: '2', departure: '', destination: '', operator: '' },
  },
  sequences: { 'tpe:R1:0': route('1', [0, 1000, 2000]), 'tpe:R2:0': route('2', [0, 1000, 2000]) },
  visitsByLocation: {},
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
} as unknown as StaticIndex;
const NET = buildTransitNetwork(INDEX);
const b64 = (a: number[]) => Buffer.from(Uint8Array.from(a)).toString('hex');
const taipei = (iso: string) => Date.parse(`${iso}+08:00`);
const WED_10 = taipei('2026-12-16T10:00');
const SAT_08 = taipei('2026-12-19T08:00');

function file(): RideTimesFile {
  const ratios = new Array(RIDE_BUCKETS).fill(0);
  ratios[2] = 0.5 * RATIO_SCALE; // weekday 09–16: twice as fast as estimated
  const headways = new Array(RIDE_BUCKETS).fill(0);
  headways[2] = 40;
  return {
    v: 1,
    bands: RIDE_BANDS.map(([a, b]) => [a, b]),
    global: new Array(RIDE_BUCKETS).fill(1.5 * RATIO_SCALE),
    // Route 1: its second hop twice the first's ratio.
    p: { 'tpe:R1:0': [3, b64([RATIO_SCALE, 2 * RATIO_SCALE]), b64(ratios), b64(headways)] },
  };
}

describe('ride-times pack', () => {
  it('buckets times by weekday or weekend and hour band', () => {
    expect(rideBucket(WED_10)).toBe(2);
    expect(rideBucket(taipei('2026-12-16T07:30'))).toBe(1);
    expect(rideBucket(taipei('2026-12-16T23:30'))).toBe(5);
    expect(rideBucket(SAT_08)).toBe(RIDE_BANDS.length + 1);
  });
  it('rejects another version or other bands, and skips rows that do not fit', () => {
    expect(parseRideTimes({ ...file(), v: 2 })).toBeNull();
    expect(parseRideTimes({ ...file(), bands: [[0, 24]] })).toBeNull();
    const bad = file();
    bad.p['tpe:R2:0'] = [3, b64([1]), b64([]), b64([])];
    expect([...parseRideTimes(bad)!.routes.keys()]).toEqual(['tpe:R1:0']);
  });
  it('times a known route by its shape and bucket ratio, others by the citywide ratio', () => {
    const rt = parseRideTimes(file())!;
    const timed = timedNetwork(NET, rt, rideBucket(WED_10));
    const [r1, r2] = NET.patterns;
    const [t1, t2] = timed.patterns;
    const hop = (p: typeof r1, i: number) => p!.at[i + 1]! - p!.at[i]!;
    expect(hop(t1, 0)).toBeCloseTo(hop(r1, 0) * 0.5);
    expect(hop(t1, 1)).toBeCloseTo(hop(r1, 1) * 1.0);
    expect(hop(t2, 0)).toBeCloseTo(hop(r2, 0) * 1.5);
    // A bucket the route has no ratio for: the citywide one, the shape still applies.
    const sat = timedNetwork(NET, rt, rideBucket(SAT_08)).patterns[0]!;
    expect(sat.at[2]! - sat.at[1]!).toBeCloseTo(hop(r1, 1) * 2 * 1.5);
    expect(NET.patterns[0]!.at).toEqual(r1!.at); // the network itself is untouched
  });
  it('plans a route with no published headway by its measured one', () => {
    const timed = timedNetwork(NET, parseRideTimes(file())!, rideBucket(WED_10));
    const none = { ...timed.patterns[0]!, service: null, legacyHeadway: null };
    expect(headwayWait(none, 0, WED_10)).toEqual({ waitS: 30 * 60, maxS: 40 * 60, guess: true, source: 'unknown' });
    // Published headways win; no measurement: the hourly guess.
    expect(headwayWait(timed.patterns[0]!, 0, WED_10)?.source).toBe('headway');
    expect(headwayWait(timed.patterns[1]!, 0, WED_10)).toEqual({ waitS: 45 * 60, maxS: 60 * 60, guess: true, source: 'unknown' });
  });
});

describe('mergeRideTimes', () => {
  it('joins the cities’ files, either of which may be missing', () => {
    const a = parseRideTimes(file())!;
    const other = file();
    other.p = { 'ntpc:R9:0': other.p['tpe:R1:0']! };
    const b = parseRideTimes(other)!;
    expect([...mergeRideTimes([a, b])!.routes.keys()]).toEqual(['tpe:R1:0', 'ntpc:R9:0']);
    expect(mergeRideTimes([null, b])!.routes.size).toBe(1);
    expect(mergeRideTimes([null, null])).toBeNull();
  });
});
