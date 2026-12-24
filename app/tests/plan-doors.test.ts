// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { PlanEndpoint, PlanPoint } from '../src/core/navigation';
import type { Place } from '../src/core/types';
import type { Here } from '../src/features/plan/controller';
import { isHere, PlanDoors, type PlanDoorsDeps } from '../src/features/plan/doors';

// The two poles are about 100 m apart; 0.001° of latitude is 111 m.
const STOP = {
  id: 'tpe:L1',
  name: '信義敦化路口',
  nameEn: 'Xinyi & Dunhua Intersection',
  lat: 25.033,
  lon: 121.549,
  locations: [
    { id: 'a', lat: 25.0325, lon: 121.549 },
    { id: 'b', lat: 25.0335, lon: 121.549 },
  ],
} as unknown as Place;
const at = (lat: number): Here => ({ kind: 'fresh', lat, lon: 121.549 });
const END = { kind: 'stop', name: '信義敦化路口', lat: 25.033, lon: 121.549, locationId: 'tpe:L1' };
const YOU = { kind: 'you' };
const STATION: PlanPoint = { kind: 'place', name: '大安站', lat: 25.0333, lon: 121.5435, station: 'BR09' };

function setup(over: Partial<PlanDoorsDeps> = {}) {
  const log: unknown[] = [];
  const button = document.createElement('button');
  const d: PlanDoorsDeps = {
    lang: () => 'zh-Hant',
    here: () => ({ kind: 'none', denied: false }),
    stop: () => null,
    station: () => null,
    pin: () => null,
    placeOf: id => (id === STOP.id ? STOP : undefined),
    closeTransient: () => log.push('close'),
    open: (to: PlanEndpoint, from: PlanEndpoint) => log.push({ to, from }),
    openFrom: (from: PlanEndpoint) => log.push({ from, pick: 'to' }),
    button,
    stationButton: () => null,
    ...over,
  };
  return { doors: new PlanDoors(d), log, button };
}

describe('the ways into the planner', () => {
  it('measures from the nearest boarding side, and never guesses without a location', () => {
    expect(isHere(STOP.locations, at(25.0335 + 0.0035))).toBe(true); // 390 m from b
    expect(isHere(STOP.locations, at(25.0335 + 0.0037))).toBe(false); // 411 m
    expect(isHere(STOP.locations, { kind: 'locating' })).toBe(false);
  });
  it('plans to the open stop from far away or with no location, with its options at once', () => {
    for (const here of [at(25.05), { kind: 'none', denied: true } as const]) {
      const { doors, log, button } = setup({ stop: () => STOP, here: () => here });
      expect(button.textContent).toBe('到這裡的路線');
      doors.plan();
      expect(log).toEqual(['close', { to: END, from: YOU }]);
    }
  });
  it('plans from the stop the rider is at, and asks where to', () => {
    const { doors, log, button } = setup({ stop: () => STOP, here: () => at(25.034) });
    expect(button.textContent).toBe('從這裡出發');
    doors.plan();
    expect(log).toEqual(['close', { from: END, pick: 'to' }]);
  });
  it('takes an open station or pin over the stop under it, read before anything closes', () => {
    let station: PlanPoint | null = STATION;
    const { doors, log } = setup({ stop: () => STOP, station: () => station, closeTransient: () => (station = null) });
    doors.plan();
    expect(log).toEqual([{ to: STATION, from: YOU }]);
  });
  it('follows the same rule on a station card, and its button says which', () => {
    let here = at(25.05);
    const go = document.createElement('button');
    const { doors, log } = setup({ station: () => STATION, stationButton: () => go, here: () => here });
    expect(go.textContent).toBe('到這裡的路線');
    doors.station(STATION);
    here = { kind: 'fresh', lat: 25.0335, lon: 121.5437 };
    doors.paint();
    expect(go.textContent).toBe('從這裡出發');
    doors.station(STATION);
    expect(log).toEqual(['close', { to: STATION, from: YOU }, 'close', { from: STATION, pick: 'to' }]);
  });
  it('asks where to from the rider when nothing is open', () => {
    const { doors, log } = setup();
    doors.plan();
    expect(log).toEqual(['close', { from: YOU, pick: 'to' }]);
  });
  it('says the other end once the rider reaches the stop, in the language in use', () => {
    let here = at(25.05);
    let lang: 'en' | 'zh-Hant' = 'en';
    const { doors, button } = setup({ stop: () => STOP, here: () => here, lang: () => lang });
    expect(button.textContent).toBe('Routes to here');
    here = at(25.034);
    doors.paint();
    expect(button.textContent).toBe('Plan from here');
    lang = 'zh-Hant';
    doors.paint();
    expect(button.title).toBe('從這裡出發');
  });
  it('plans to a stop or station found in search from far away, and from it when the rider is there; search stays under the planner', () => {
    let here = at(25.05);
    const { doors, log } = setup({ here: () => here });
    expect(doors.stopRowLabel('tpe:L1')).toBe('到這裡的路線');
    doors.stopRow('tpe:L1');
    doors.stopRow('gone');
    doors.row(STATION);
    expect(log.splice(0)).toEqual([
      { to: END, from: YOU },
      { to: STATION, from: YOU },
    ]);
    here = at(25.0335 + 0.0035); // 390 m from one side, more from the stop's middle
    expect(doors.stopRowLabel('tpe:L1')).toBe('從這裡出發');
    doors.stopRow('tpe:L1');
    here = { kind: 'fresh', lat: 25.0335, lon: 121.5437 };
    doors.row(STATION);
    expect(log).toEqual([
      { from: END, pick: 'to' },
      { from: STATION, pick: 'to' },
    ]);
  });
});
