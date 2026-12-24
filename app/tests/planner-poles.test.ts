// core/planner/poles: a stop chosen as a trip's end is every pole of its name, on either side of the road.
import { describe, expect, it } from 'vitest';
import { stopPoles, tripEnd } from '../src/core/planner/poles';
import { buildTransitNetwork } from '../src/core/planner/network';
import { plan, type PlanEnd } from '../src/core/planner/router';
import { startTrip, tripFix, type TripState } from '../src/core/trip/trip';
import type { RouteVisit, StaticIndex, StopLocation } from '../src/core/types';

const at = (x: number, y = 0) => ({ lat: 25 + y / 111_195, lon: 121.5 + x / 100_775 });
const T0 = Date.UTC(2026, 11, 9, 2, 0); // Wednesday 10:00 in Taipei

/** 去 runs east past 新村 to 院's near pole and on; 回 runs back by its far one. */
const STOPS: Record<string, [name: string, x: number, y: number, en?: string]> = {
  home: ['家', 0, 0],
  village: ['新村', 3000, 0],
  east: ['院', 3400, 0, 'Institute'],
  west: ['院', 3400, 150, 'Institute'],
  bay: ['院（第1月台）', 3420, 60],
  other: ['院', 6000, 0],
  end: ['末', 3900, 0],
};
const locations: Record<string, StopLocation> = {};
for (const [id, [name, x, y, nameEn]] of Object.entries(STOPS))
  locations[`tpe:${id}`] = { id: `tpe:${id}`, name, ...(nameEn ? { nameEn } : {}), address: '', bearing: '', ...at(x, y) };
const seq = (routeId: string, ids: string[]): RouteVisit[] =>
  ids.map((s, i) => ({ routeId, direction: 0, stopId: `${routeId}:${i}`, seq: i, locationId: `tpe:${s}`, name: STOPS[s]![0] }));
const route = (id: string) => ({
  id,
  name: id,
  departure: '',
  destination: '',
  operator: '',
  service: { 0: { first: '05:30', last: '23:00', peakHeadway: '0808', offPeakHeadway: '0808', note: null } },
});
const INDEX: StaticIndex = {
  version: 1,
  builtAt: 0,
  sourceUpdatedAt: '',
  locations,
  routes: { 'tpe:Go': route('tpe:Go'), 'tpe:Back': route('tpe:Back') },
  sequences: { 'tpe:Go:0': seq('tpe:Go', ['home', 'village', 'east', 'end']), 'tpe:Back:0': seq('tpe:Back', ['west', 'village', 'home']) },
  visitsByLocation: {},
  stats: { visits: 0, droppedVisits: 0, syntheticLocations: 0 },
};
const NET = buildTransitNetwork(INDEX);
/** 院 as the picker gives it: the place, whose point is the far pole's here. */
const STOP = { kind: 'stop', name: '院', locationId: 'place:tpe:west', ...at(3400, 150) };
const end = (e: typeof STOP): PlanEnd => ({ lat: e.lat, lon: e.lon, ...tripEnd(INDEX, e) });
const HOME: PlanEnd = at(0, -100);
const ids = (e: Parameters<typeof stopPoles>[1]) => stopPoles(INDEX, e).map(p => p.id);

describe('a stop chosen by name', () => {
  it('is every pole of its name close by, a platform of it too, and no namesake across town', () => {
    expect(ids(STOP)).toEqual(['tpe:east', 'tpe:west', 'tpe:bay']);
    // An id the feeds have since dropped: by its name, in either language.
    expect(ids({ ...STOP, locationId: 'place:tpe:gone' })).toEqual(['tpe:east', 'tpe:west', 'tpe:bay']);
    expect(ids({ ...STOP, name: 'Institute', locationId: 'place:tpe:gone' })).toEqual(['tpe:east', 'tpe:west']);
    expect(ids({ ...STOP, kind: 'pin' })).toEqual([]);
    expect(ids({ kind: 'you' })).toEqual([]);
  });

  it('is reached where the bus stops, with no walk to its other side', () => {
    const to = end(STOP);
    const best = plan(NET, { from: HOME, to, departAt: T0 }).itineraries[0]!;
    expect(best.legs.map(l => l.kind)).toEqual(['walk', 'bus']);
    expect(best.legs.at(-1)).toMatchObject({ to: { locationId: 'tpe:east' } });
    // A point there is walked to.
    const point = plan(NET, { from: HOME, to: at(3400, 150), departAt: T0 }).itineraries[0]!;
    expect(point.legs.at(-1)!.kind).toBe('walk');
  });

  it('is left from the pole of the bus, with no walk', () => {
    const from = end({ ...STOP, locationId: 'place:tpe:east', ...at(3400, 0) });
    const best = plan(NET, { from, to: HOME, departAt: T0 }).itineraries[0]!;
    expect(best.legs[0]).toMatchObject({ kind: 'bus', from: { locationId: 'tpe:west' }, readyAt: T0 });
  });

  it('ends the started trip once the rider is off the bus at it, on either side', () => {
    const to = end(STOP);
    const it0 = plan(NET, { from: HOME, to, departAt: T0 }).itineraries[0]!;
    const bus = it0.legs[1]!;
    if (bus.kind !== 'bus') throw new Error('a bus');
    const riding: TripState = {
      ...startTrip({ name: '院', ...to }, it0, null),
      stage: 'getOff',
      onBus: { routeId: bus.routeId, direction: 0, boarding: bus.boarding, alighting: bus.alighting, vehicle: null },
      reached: 1,
    };
    // Carried past it to the next stop, 500 m on, and walking there: guided back, not told they have arrived.
    let past = riding;
    for (let i = 0; i <= 12; i++) past = tripFix(past, { ...at(3300 + i * 50), at: T0 + i * 5000, accuracy: 10 }, NET);
    for (let i = 1; i <= 40; i++) past = tripFix(past, { ...at(3900 + i * 4), at: T0 + 60_000 + i * 5000, accuracy: 10 }, NET);
    expect(past.stage).toBe('finalWalk');
    let s = riding;
    // Pulls in at the pole, then a slow walk along the pavement, 150 m from the stop's point.
    for (let i = 0; i <= 14; i++) s = tripFix(s, { ...at(3400 + i * 4), at: T0 + i * 5000, accuracy: 10 }, NET);
    expect(s.stage).toBe('arrived');
    // Off a little past the pole and briskly on their way: more than 80 m off by the time the walk shows they are off.
    let on = riding;
    for (let i = 0; i <= 3; i++) on = tripFix(on, { ...at(3250 + i * 60), at: T0 + i * 5000, accuracy: 10 }, NET);
    for (let i = 1; i <= 14; i++) on = tripFix(on, { ...at(3430 + i * 7), at: T0 + 15_000 + i * 5000, accuracy: 10 }, NET);
    expect(on.stage).toBe('arrived');
  });
});
