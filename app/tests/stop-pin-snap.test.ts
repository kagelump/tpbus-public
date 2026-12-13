import { describe, expect, it } from 'vitest';
import { planPinFixes } from '../scripts/stop-pin-snap.mjs';
import { encodePattern } from '../src/core/geometry/roadshapes';

// A metre grid around the snap's own origin: x east, y north.
const KX = 111195 * Math.cos((25.04 * Math.PI) / 180),
  KY = 111195;
const ll = (x: number, y: number): [number, number] => [121.55 + x / KX, 25.04 + y / KY];
const xy = ([lon, lat]: [number, number]) => [(lon - 121.55) * KX, (lat - 25.04) * KY];
const line = (y: number): [number, number][] => [ll(-400, y), ll(400, y)];

/** An east-west two-way road (4 lanes, 13 m) on y = 0 with sidewalks at y = ±9, one eastbound route serving stops at x = -150, 0, 150. */
function world(pinY: [number, number, number], roadTags: Record<string, string> = {}) {
  const ids = ['tpe:L1', 'tpe:L2', 'tpe:L3'],
    xs = [-150, 0, 150];
  const locations = Object.fromEntries(
    ids.map((id, i) => {
      const [lon, lat] = ll(xs[i]!, pinY[i]!);
      return [id, { id, name: `stop ${i}`, address: '', lon, lat, bearing: 'E' }];
    }),
  );
  const seq = ids.map((locationId, i) => ({ routeId: 'tpe:R1', stopId: `tpe:S${i}`, direction: 0, seq: i, locationId, name: '' }));
  const pts = [-300, -150, 0, 150, 300].map(x => ll(x, -3));
  return {
    roads: [{ id: 1, tags: { highway: 'tertiary', lanes: '4', ...roadTags }, geometry: line(0) }],
    sidewalks: [
      { id: 2, tags: { footway: 'sidewalk' }, geometry: line(9) },
      { id: 3, tags: { footway: 'sidewalk' }, geometry: line(-9) },
    ],
    index: { locations, sequences: { 'tpe:R1:0': seq } },
    platformLocs: new Set<string>(),
    shapes: { 'tpe:R1:0': encodePattern(pts, [1, 2, 3], ids) },
  };
}

describe('stop pin snap', () => {
  it('moves a pin on the wrong half of a two-way road sideways onto the kerb its buses stop at', () => {
    const { fixes, why } = planPinFixes(world([-8, 3, -8]));
    expect(fixes.map(f => f.id)).toEqual(['tpe:L2']);
    const [x, y] = xy(fixes[0]!.to);
    expect(x).toBeCloseTo(0, 0); // same place along the road
    expect(y).toBeCloseTo(-9, 0); // the right-hand (south) sidewalk of eastbound travel
    expect(fixes[0]!.from).toEqual(ll(0, 3));
    expect(fixes[0]!.wrongSide).toBe(true);
    expect(why.onKerb).toBe(2);
  });
  it('moves a right-side pin that stands in the carriageway out to the sidewalk', () => {
    const { fixes } = planPinFixes(world([-4, -8, -8]));
    expect(fixes.map(f => f.id)).toEqual(['tpe:L1']);
    expect(xy(fixes[0]!.to)[1]).toBeCloseTo(-9, 0);
    expect(fixes[0]!.wrongSide).toBe(false);
  });
  it('leaves a run of left-of-centre pins alone: a median corridor, not three mistakes', () => {
    const { fixes, why } = planPinFixes(world([4, 4, 4]));
    expect(fixes).toEqual([]);
    expect(why.medianCorridor).toBe(3);
  });
  it('never moves a stop with a platform or island, or on a road with a bus lane', () => {
    const w = world([-8, 3, -8]);
    w.platformLocs.add('tpe:L2');
    expect(planPinFixes(w).fixes).toEqual([]);
    expect(planPinFixes(world([-8, 3, -8], { 'lanes:bus': '1' })).fixes).toEqual([]);
  });
  it('needs the compass bearing to agree with the route line', () => {
    const w = world([-8, 3, -8]);
    w.index.locations['tpe:L2']!.bearing = 'W';
    expect(planPinFixes(w).fixes).toEqual([]);
  });
});
