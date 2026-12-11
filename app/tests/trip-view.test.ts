// features/trip model and view (Ryan's v2 active-trip design, 2026-12-11): only "now", badges and times, no sentences.
import { describe, expect, it } from 'vitest';
import type { BusRow } from '../src/core/trip/buses';
import type { TripState } from '../src/core/trip/trip';
import type { Itinerary } from '../src/core/planner/router';
import type { StaticIndex } from '../src/core/types';
import { distanceText, tripView } from '../src/features/trip/model';
import { tripPillHtml, tripSheetHtml } from '../src/features/trip/view';

const T = Date.UTC(2026, 11, 11, 11, 0); // 19:00 Taipei
const stop = (id: string, lat: number) => ({ kind: 'stop' as const, locationId: id, lat, lon: 121.5 });
const IT: Itinerary = {
  departAt: T,
  arriveAt: T + 20 * 60_000,
  transfers: 0,
  walkS: 0,
  waitS: 0,
  rideS: 0,
  legs: [
    { kind: 'walk', from: { kind: 'origin', lat: 25, lon: 121.5 }, to: stop('tpe:A', 25.001), straightM: 110, departAt: T, arriveAt: T },
    {
      kind: 'bus',
      routeId: 'tpe:R1',
      direction: 0,
      boarding: 2,
      alighting: 8,
      from: stop('tpe:A', 25.001),
      to: stop('tpe:B', 25.03),
      readyAt: T,
      departAt: T,
      arriveAt: T,
      wait: 'live',
    },
    {
      kind: 'walk',
      from: stop('tpe:B', 25.03),
      to: { kind: 'destination', lat: 25.031, lon: 121.5 },
      straightM: 120,
      departAt: T,
      arriveAt: T,
    },
  ],
};
const INDEX = {
  routes: {
    'tpe:R1': { id: 'tpe:R1', name: '信義幹線', departure: '', destination: '', operator: '' },
    'tpe:R2': { id: 'tpe:R2', name: '20', departure: '', destination: '', operator: '' },
  },
  locations: {
    'tpe:A': { id: 'tpe:A', name: '捷運台北101/世貿站', address: '', bearing: '', lat: 25.001, lon: 121.5 },
    'tpe:B': { id: 'tpe:B', name: '信義敦化路口', address: '', bearing: '', lat: 25.03, lon: 121.5 },
  },
} as unknown as Pick<StaticIndex, 'routes' | 'locations'>;
const base: TripState = {
  destination: { name: '士林夜市', lat: 25.031, lon: 121.5 },
  itinerary: IT,
  bus: 1,
  stage: 'wait',
  onBus: null,
  reached: null,
  nearBoard: false,
  atGetOff: false,
  atPole: false,
  slow: null,
  last: null,
  arrivedAt: null,
};
const ROWS: BusRow[] = [
  { routeId: 'tpe:R1', direction: 0, boarding: 2, alighting: 8, time: { kind: 'arriving' } },
  { routeId: 'tpe:R2', direction: 0, boarding: 0, alighting: 5, time: { kind: 'live', min: 6 } },
  { routeId: 'tpe:R2', direction: 1, boarding: 0, alighting: 5, time: { kind: 'every', min: 12 } },
  { routeId: 'tpe:R2', direction: 1, boarding: 0, alighting: 5, time: { kind: 'none' } },
];

describe('tripView', () => {
  it('waiting: the stop and up to three buses, the planned one in its colour', () => {
    const v = tripView(base, ROWS, INDEX, 'zh-Hant');
    expect(v.place).toBe('士林夜市');
    expect(v.arrive).toBe('~19:20');
    if (v.now.kind !== 'wait') throw new Error(v.now.kind);
    expect(v.now.place).toBe('捷運台北101/世貿站');
    expect(v.now.rows.map(r => [r.badge.label, r.badge.main, r.timeText])).toEqual([
      ['信義幹線', true, '進站'],
      ['20', false, '6 分'],
      ['20', false, '~12 分'],
    ]);
  });

  it('riding: stops left, get-off stop and the hint that a walk follows; no count before the bus is known', () => {
    const riding: TripState = {
      ...base,
      stage: 'ride',
      onBus: { routeId: 'tpe:R1', direction: 0, boarding: 2, alighting: 8, vehicle: null },
      reached: 6,
    };
    const v = tripView(riding, [], INDEX, 'en');
    if (v.now.kind !== 'ride') throw new Error(v.now.kind);
    expect([v.now.badge?.label, v.now.stops, v.now.getOff, v.now.next]).toEqual(['信義幹線', '2 stops', '信義敦化路口', { kind: 'walk' }]);
    const unknown = tripView(
      { ...riding, onBus: { routeId: null, direction: null, boarding: null, alighting: null, vehicle: null } },
      [],
      INDEX,
      'en',
    );
    if (unknown.now.kind !== 'ride') throw new Error(unknown.now.kind);
    expect([unknown.now.badge, unknown.now.stops, unknown.now.strip]).toEqual([null, null, []]);
  });

  it('get off: the title says so', () => {
    const v = tripView(
      { ...base, stage: 'getOff', onBus: { routeId: 'tpe:R1', direction: 0, boarding: 2, alighting: 8, vehicle: null }, reached: 7 },
      [],
      INDEX,
      'zh-Hant',
    );
    if (v.now.kind !== 'getOff') throw new Error(v.now.kind);
    expect(v.now.title).toBe('下一站下車');
    expect(v.now.strip.at(-1)).toBe('getOff');
  });

  it('distances are approximate', () => {
    expect([distanceText(87), distanceText(312), distanceText(980), distanceText(1234)]).toEqual(['~90 m', '~300 m', '~1.0 km', '~1.2 km']);
  });
});

describe('trip view HTML', () => {
  it('a live time carries the live mark; frequency is muted; no time is blank', () => {
    const html = tripSheetHtml(tripView(base, ROWS, INDEX, 'zh-Hant'), 'zh-Hant');
    expect(html.match(/tp-live/g)?.length).toBe(2);
    expect(html).toContain('is-muted');
    expect(html).not.toContain('第'); // no step counter
  });
  it('the pill names the place and offers End', () => {
    const html = tripPillHtml(tripView(base, ROWS, INDEX, 'en'), 'en');
    expect(html).toContain('士林夜市');
    expect(html).toContain('aria-label="End trip"');
  });
});
