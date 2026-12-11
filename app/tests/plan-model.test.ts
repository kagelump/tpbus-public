// features/plan/model: the planner sheet's option rows and map lines, from a hand-built plan.
import { describe, expect, it } from 'vitest';
import { optionLines, optionRow } from '../src/features/plan/model';
import type { BusLeg, Itinerary, WalkLeg } from '../src/core/planner/router';
import type { EncodedPattern } from '../src/core/geometry/roadshapes';
import { hashIds } from '../src/core/geometry/roadshapes';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const T0 = Date.UTC(2026, 11, 9, 2, 0); // 10:00 in Taipei
const loc = (id: string, lon: number): StopLocation => ({
  id,
  name: `${id}站`,
  nameEn: `${id} Stop`,
  address: '',
  bearing: '',
  lat: 25,
  lon,
});
const LOCS = { A: loc('A', 121.5), B: loc('B', 121.51), C: loc('C', 121.52) };
const visit = (locationId: string, i: number): RouteVisit => ({
  routeId: 'tpe:R1',
  direction: 0,
  stopId: `s${i}`,
  seq: i,
  locationId,
  name: '',
});
const INDEX: Pick<StaticIndex, 'routes' | 'locations' | 'sequences'> = {
  routes: { 'tpe:R1': { id: 'tpe:R1', name: '信義幹線', nameEn: 'Xinyi Main Line', departure: '', destination: '', operator: '' } },
  locations: LOCS,
  sequences: { 'tpe:R1:0': [visit('A', 0), visit('B', 1), visit('C', 2)] },
};
const end = (l: StopLocation) => ({ kind: 'stop' as const, locationId: l.id, lat: l.lat, lon: l.lon });
const walk = (from: WalkLeg['from'], to: WalkLeg['to'], a: number, b: number): WalkLeg => ({
  kind: 'walk',
  from,
  to,
  straightM: 200,
  departAt: T0 + a * 60_000,
  arriveAt: T0 + b * 60_000,
});
function trip(wait: BusLeg['wait']): Itinerary {
  const bus: BusLeg = {
    kind: 'bus',
    routeId: 'tpe:R1',
    direction: 0,
    boarding: 0,
    alighting: 2,
    from: end(LOCS.A),
    to: end(LOCS.C),
    readyAt: T0 + 4 * 60_000,
    departAt: T0 + 6 * 60_000,
    arriveAt: T0 + 20 * 60_000,
    wait,
    ...(wait === 'headway' ? { maxWaitS: 600 } : {}),
  };
  return {
    departAt: T0,
    arriveAt: T0 + 24 * 60_000,
    legs: [
      walk({ kind: 'origin', lat: 25, lon: 121.499 }, end(LOCS.A), 0, 4),
      bus,
      walk(end(LOCS.C), { kind: 'destination', lat: 25, lon: 121.521 }, 20, 24),
    ],
    transfers: 0,
    walkS: 480,
    waitS: 120,
    rideS: 840,
  };
}

describe('optionRow', () => {
  it('says what the rider does, in Chinese by default, with the live bus as a countdown', () => {
    expect(optionRow(trip('live'), INDEX, 'zh-Hant')).toEqual({
      key: 'w|tpe:R1:0:0-2|w',
      minutes: 24,
      durationText: '約 24 分',
      arriveText: '10:24 到',
      chips: [{ label: '信義幹線', colorIndex: 0 }],
      detailText: '步行 8 分',
      firstBusText: 'A站 · 公車 6 分後到站',
      firstBusLive: true,
    });
  });
  it('never shows a headway wait as a countdown, and uses source English in English', () => {
    const row = optionRow(trip('headway'), INDEX, 'en');
    expect(row.firstBusText).toBe('A Stop · up to 10 min wait');
    expect(row.firstBusLive).toBe(false);
    expect(row.chips[0]!.label).toBe('Xinyi Main Line');
    expect(optionRow(trip('unknown'), INDEX, 'zh-Hant').firstBusText).toBe('A站 · 班距未公布');
  });
});

describe('optionLines', () => {
  it('draws a bus leg along its road shape between its stops, and walks as straight lines', () => {
    // Shape points: A, a bend, B, C (1e-5 degree deltas); stops at vertices 0, 2, 3.
    const shape: EncodedPattern = {
      h: hashIds(['A', 'B', 'C']),
      p: [12150000, 2500000, 500, 10, 500, -10, 1000, 0],
      s: [0, 2, 1],
    };
    const lines = optionLines(trip('live'), INDEX, k => (k === 'tpe:R1:0' ? shape : undefined));
    expect(lines.map(l => [l.kind, l.colorIndex, l.points.length])).toEqual([
      ['planLeg', 4, 2],
      ['planLeg', 0, 4],
      ['planLeg', 4, 2],
    ]);
    expect(lines[1]!.points[1]).toEqual([121.505, 25.0001]);
  });
  it('falls back to stop to stop when no shape matches the route', () => {
    const lines = optionLines(trip('live'), INDEX, () => ({ h: 1, p: [0, 0, 1, 1], s: [0, 1, 0] }));
    expect(lines[1]!.points).toEqual([
      [121.5, 25],
      [121.51, 25],
      [121.52, 25],
    ]);
  });
});
