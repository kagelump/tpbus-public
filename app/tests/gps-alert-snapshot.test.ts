// How far out the GPS alert may go: never where the bus could still be on its way to the stop before.
import { describe, expect, it } from 'vitest';
import { buildProximityRideSnapshot, type RideRouteSnapshot } from '../src/core/ride-reminder';
import { Frame } from '../src/core/geometry/frame';
import type { RouteDetail } from '../src/core/route-detail';

const frame = new Frame(25, 121.5);
/** Stops at metres east and north of the get-off stop, which is the last. */
const snapshot = (stops: ([number, number] | null)[], road?: [number, number][], vertices: number[] = [], variants: string[] = []) => {
  const list = [...stops, [0, 0] as [number, number]].map((at, occurrence) => ({
    occurrence,
    seq: occurrence,
    stopId: `tpe:${occurrence}`,
    name: `S${occurrence}`,
    location: at && { lat: frame.lat(at[1]), lon: frame.lon(at[0]) },
  }));
  const detail = {
    routeId: 'tpe:1',
    name: '1',
    variants,
    variantsEn: [],
    directions: [{ stops: list }, { stops: [] }],
  } as unknown as RouteDetail;
  const shape =
    road &&
    ({
      coordinates: road.map(([x, y]) => [frame.lon(x), frame.lat(y)]),
      stops: vertices.map((vertex, occurrence) => ({ occurrence, vertex })),
    } as unknown as RideRouteSnapshot);
  const result = buildProximityRideSnapshot(detail, 0, stops.length, shape);
  return 'snapshot' in result ? result.snapshot : result.reason;
};
const within = (...args: Parameters<typeof snapshot>) => {
  const result = snapshot(...args);
  return typeof result === 'string' ? result : result.alertWithinM;
};
const ready = (...args: Parameters<typeof snapshot>) => {
  const result = snapshot(...args);
  return typeof result === 'string' ? result : result.getReadyWithinM;
};

describe('how far out the GPS alert may go', () => {
  it('is 400 m at most, and 30 m short of the stop before', () => {
    expect(
      within([
        [-2000, 0],
        [-900, 0],
      ]),
    ).toBe(400);
    expect(
      within([
        [-900, 0],
        [-300, 0],
      ]),
    ).toBe(270);
    expect(
      within([
        [-900, 0],
        [-158, 0],
      ]),
    ).toBe(128);
    expect(
      within([
        [-900, 0],
        [-40, 0],
      ]),
    ).toBe(20);
  });
  it('is 130 m where the stop before has no known place', () => {
    expect(within([[-900, 0], null])).toBe(130);
  });
  it('is short of any earlier pass, by the stops or by the road', () => {
    expect(
      within([
        [-250, 800],
        [-250, -800],
        [-900, -800],
      ]),
    ).toBe(220);
    expect(
      within(
        [
          [-900, 800],
          [-900, -800],
          [-600, -800],
        ],
        [
          [-900, 800],
          [-200, 0],
          [-900, -800],
          [-600, -800],
          [0, 0],
        ],
        [0, 2, 3, 4],
      ),
    ).toBe(170);
    expect(
      within(
        [
          [-900, 800],
          [-900, -800],
          [-600, -800],
        ],
        [
          [-900, 800],
          [-100, 0],
          [-900, -800],
          [-600, -800],
          [0, 0],
        ],
        [0, 2, 3, 4],
      ),
    ).toBe('early-pass');
  });
});

describe('how far out "get ready" may come', () => {
  it('is 600 m, however near the stop before', () => {
    expect(
      ready([
        [-2000, 0],
        [-900, 0],
      ]),
    ).toBe(600);
    expect(
      ready([
        [-900, 0],
        [-40, 0],
      ]),
    ).toBe(600);
    expect(ready([[-200, 0]])).toBe(600);
  });
  it('is short of an earlier pass, and there is none where that is within 330 m', () => {
    expect(
      ready([
        [-450, 800],
        [-450, -800],
        [-900, -800],
      ]),
    ).toBe(420);
    expect(
      ready([
        [-250, 800],
        [-250, -800],
        [-900, -800],
      ]),
    ).toBeUndefined();
    const stops: [number, number][] = [
      [-900, 800],
      [-900, -800],
      [-600, -800],
    ];
    const road = (x: number): [number, number][] => [
      [-900, 800],
      [x, 0],
      [-900, -800],
      [-600, -800],
      [0, 0],
    ];
    expect(ready(stops, road(-500), [0, 2, 3, 4])).toBe(470);
    expect(ready(stops, road(-200), [0, 2, 3, 4])).toBeUndefined();
  });
  it('is not cut by a small bend on the way in, but by a turn away', () => {
    expect(
      ready([
        [-900, 0],
        [-400, 0],
        [-430, 60],
        [-200, 0],
      ]),
    ).toBe(600);
    expect(
      ready([
        [-900, 0],
        [-350, 0],
        [-500, 300],
        [-200, 0],
      ]),
    ).toBe(320);
  });
  it('is not known where the stop before has no place', () => {
    expect(ready([[-900, 0], null])).toBeUndefined();
  });
  it('is cut where the road goes around the stop, however steady the distance', () => {
    const arc = (radius: number, degrees: number) =>
      Array.from({ length: degrees / 10 + 1 }, (_, i): [number, number] => {
        const angle = ((180 + degrees - i * 10) * Math.PI) / 180;
        return [radius * Math.cos(angle), radius * Math.sin(angle)];
      });
    const around = (radius: number, degrees: number) => {
      const stops = arc(radius, degrees);
      return ready(stops, [...stops, [0, 0]], [...stops.keys(), stops.length]);
    };
    expect(around(430, 270)).toBe(400);
    expect(around(280, 180)).toBeUndefined();
  });
  it('needs the road, or a sure order of stops that all have a place', () => {
    const stops: [number, number][] = [
      [-1000, 0],
      [-400, 0],
    ];
    expect(ready(stops, undefined, [], ['a', 'b'])).toBeUndefined();
    expect(ready(stops, [...stops, [0, 0]], [0, 1, 2], ['a', 'b'])).toBe(600);
    expect(ready([[-1500, 0], null, [-900, 0]])).toBeUndefined();
  });
});
