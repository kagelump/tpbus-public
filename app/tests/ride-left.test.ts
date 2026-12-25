// core/ride-left: after the get-off alert, when the rider is clearly past or away from the stop.
import { describe, expect, it } from 'vitest';
import { Frame } from '../src/core/geometry/frame';
import type { RideRouteSnapshot, RideStatus } from '../src/core/ride-reminder';
import { RideLeftWatch } from '../src/core/ride-left';

const T = 1_700_000_000_000;
const frame = new Frame(25, 121);
type Xy = [number, number];

/** Stops 0 and 1 at the ends of a road, the get-off stop the last. */
function route(road: Xy[], mode?: RideRouteSnapshot['mode']): RideRouteSnapshot {
  return {
    version: 1,
    routeId: 'tpe:R',
    routeName: 'R',
    direction: 0,
    directionName: 'B',
    coordinates: road.map(([x, y]) => [frame.lon(x), frame.lat(y)] as const),
    stops: [
      { occurrence: 0, stopId: 'a', name: 'A', vertex: 0 },
      { occurrence: 1, stopId: 'b', name: 'B', vertex: road.length - 1 },
    ],
    ...(mode ? { mode } : {}),
  } as RideRouteSnapshot;
}
const status = (over: Partial<RideStatus> = {}) =>
  ({ sessionId: 's', state: 'alerted', destinationOccurrence: 1, alertDistanceM: 480, ...over }) as RideStatus;

/** The second at which it says left, or null. Fixes every 5 s from `from` seconds after the alert. */
function run(
  road: Xy[],
  at: Xy[],
  {
    from = 0,
    accuracy = 10,
    mode,
    over,
  }: { from?: number; accuracy?: number; mode?: RideRouteSnapshot['mode']; over?: Partial<RideStatus> } = {},
) {
  const watch = new RideLeftWatch(status(over), route(road, mode), T);
  for (const [i, [x, y]] of at.entries()) {
    const now = T + (from + i * 5) * 1000;
    if (watch.fix({ lon: frame.lon(x), lat: frame.lat(y), at: now, accuracy }, now)) return from + i * 5;
  }
  return null;
}
const line = (a: number, b: number, step: number): Xy[] =>
  Array.from({ length: Math.floor(Math.abs(b - a) / step) + 1 }, (_, i) => [a + Math.sign(b - a) * i * step, 0]);
const still = (at: Xy, n = 100): Xy[] => Array.from({ length: n }, () => at);
const ROAD: Xy[] = [
  [0, 0],
  [500, 0],
];

describe('RideLeftWatch', () => {
  it('says nothing on the way to the stop, nor while the rider waits at it', () => {
    expect(run(ROAD, line(20, 500, 20))).toBeNull();
    expect(run(ROAD, [...line(20, 500, 20), ...still([520, 30])])).toBeNull();
  });
  it('sees the rider ride on past the stop, or walk away from it', () => {
    expect(run(ROAD, line(20, 1000, 40))).not.toBeNull();
    expect(run(ROAD, [...line(20, 500, 20), ...Array.from({ length: 60 }, (_, i): Xy => [500, i * 6])])).not.toBeNull();
  });
  it('sees a rider who opens the app in another part of the city', () => {
    expect(run(ROAD, still([5000, 3000]), { from: 480 })).toBe(490);
  });
  it('sees a rider who opens the app past the stop once the bus is long due, but not one held up on the road there', () => {
    expect(run(ROAD, still([780, 0]), { from: 120 })).toBeNull(); // near: only the time limit closes the card
    expect(run(ROAD, still([900, 900]), { from: 120, over: { alertDistanceM: 2000 } })).toBe(305 + 10);
    expect(run(ROAD, still([900, 900]), { from: 120, over: { alertDistanceM: 2000, alertSeconds: 240 } })).toBe(485 + 10);
    expect(run(ROAD, still([200, 40], 300), { from: 120 })).toBeNull();
  });
  it('never on a poor fix, a single jump, or a fix without an accuracy', () => {
    expect(run(ROAD, still([5000, 0]), { accuracy: 80 })).toBeNull();
    expect(run(ROAD, [...line(20, 200, 20), [5000, 0], [5000, 0], ...line(200, 500, 20)])).toBeNull();
    const watch = new RideLeftWatch(status(), route(ROAD), T);
    for (let i = 0; i < 9; i++) expect(watch.fix({ lon: 121.2, lat: 25, at: T + i * 5000 }, T + i * 5000)).toBe(false);
  });
  it('does not take a road that comes by the stop before it ends there for leaving it', () => {
    const loop: Xy[] = [
      [0, 0],
      [500, 40],
      [1200, 40],
      [1200, 400],
      [500, 400],
      [500, 0],
    ];
    const ride: Xy[] = [...line(20, 1200, 30).map(([x]): Xy => [x, 40]), ...line(1200, 500, 30).map(([x]): Xy => [x, 400])];
    expect(run(loop, ride, { over: { alertDistanceM: 2900 } })).toBeNull();
  });
  it('allows for the road being longer than the straight lines of a stop order', () => {
    expect(run(ROAD, still([-300, 200]), { mode: 'stop-sequence', from: 600, over: { alertDistanceM: undefined } })).toBeNull();
    expect(run(ROAD, still([-1100, 0]), { mode: 'stop-sequence', over: { alertDistanceM: undefined } })).toBe(10);
  });
  it('sees a U-turn past the stop on one long straight stretch, and allows for one where the road is unknown', () => {
    const uTurn: Xy[] = [
      [0, 0],
      [880, 0],
      [880, 15],
      [500, 15],
    ];
    const ride: Xy[] = [...line(20, 880, 40), ...line(870, 750, 40).map(([x]): Xy => [x, 15])];
    expect(run(uTurn, ride, { over: { alertDistanceM: 1240 } })).toBeNull();
    for (const mode of ['stop-sequence', 'road-gaps'] as const)
      expect(run([uTurn[0]!, uTurn[3]!], ride, { mode, over: { alertDistanceM: undefined } })).toBeNull();
  });
  it('tells a rider carried past the stop from one who walks away', () => {
    for (const [step, riding] of [
      [40, true],
      [7, false],
    ] as const) {
      const watch = new RideLeftWatch(status(), route(ROAD), T);
      const gone = line(500, 1400, step).some(([x], i) =>
        watch.fix({ lon: frame.lon(x), lat: 25, at: T + i * 5000, accuracy: 10 }, T + i * 5000),
      );
      expect([gone, watch.riding]).toEqual([true, riding]);
    }
  });
  it('works for a location alert, which has one point', () => {
    const place = { ...route(ROAD, 'proximity'), coordinates: [[frame.lon(500), 25]] as const } as unknown as RideRouteSnapshot;
    const watch = new RideLeftWatch(status({ alertDistanceM: undefined }), place, T);
    const at = (x: number, s: number) => watch.fix({ lon: frame.lon(x), lat: 25, at: T + s * 1000, accuracy: 10 }, T + s * 1000);
    expect([at(400, 0), at(490, 5), at(1120, 10), at(1160, 15), at(1200, 20)]).toEqual([false, false, false, false, true]);
  });
  it('allows a GPS alert that came far out the way it still had to go', () => {
    const place = {
      ...route(ROAD, 'proximity'),
      coordinates: [[frame.lon(500), 25]] as const,
      alertWithinM: 400,
    } as unknown as RideRouteSnapshot;
    const far = (r: RideRouteSnapshot) => {
      const watch = new RideLeftWatch(status({ alertDistanceM: undefined }), r, T);
      return [1140, 1150, 1160].map((x, i) => watch.fix({ lon: frame.lon(x), lat: 25, at: T + i * 5000, accuracy: 10 }, T + i * 5000));
    };
    expect(far(place)).toEqual([false, false, false]);
    expect(far({ ...place, alertWithinM: undefined } as RideRouteSnapshot)).toEqual([false, false, true]);
  });
});
