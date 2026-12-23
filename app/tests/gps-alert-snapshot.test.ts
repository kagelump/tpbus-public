// How far out the GPS alert may go: never where the bus could still be on its way to the stop before.
import { describe, expect, it } from 'vitest';
import { buildProximityRideSnapshot, type RideRouteSnapshot } from '../src/core/ride-reminder';
import { Frame } from '../src/core/geometry/frame';
import type { RouteDetail } from '../src/core/route-detail';

const frame = new Frame(25, 121.5);
/** Stops at metres east and north of the get-off stop, which is the last. */
const within = (stops: ([number, number] | null)[], road?: [number, number][], vertices: number[] = []) => {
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
    variants: [],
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
  return 'snapshot' in result ? result.snapshot.alertWithinM : result.reason;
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
