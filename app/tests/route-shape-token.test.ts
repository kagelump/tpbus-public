import { describe, expect, it } from 'vitest';
import { decodePattern, RoadShapeProvider, routeShapeToken } from '../src/core/geometry/roadshapes';
import { RouteShape } from '../src/core/geometry/route-shape';
import { routeMapFeatures } from '../src/core/route-map';
import { hashIds } from '../src/core/geometry/roadshapes';

describe('routeShapeToken', () => {
  it('matches the Swift token (RouteShapeStoreTests) and changes with the geometry, not only the stops', () => {
    expect(routeShapeToken({ h: 7, p: [12150000, 2503000, 10, -5, 20, 3, -2147483000, 5], s: [0, 1, 2] })).toBe('e0630a6c');
    expect(routeShapeToken({ h: 7, p: [12150000, 2503000, 10, -5, 20, 4, -2147483000, 5], s: [0, 1, 2] })).toBe('1fc3a1c7');
  });
});

describe('RouteShape.roadShape and its metres', () => {
  // The same fixture as RouteShapeStoreTests.testBuildsABusPathMeasuredAsThePageMeasuresIt: Swift must measure the same metres.
  const enc = {
    h: 3510965193,
    p: [
      12146597, 2508913, -11, 4, -59, 70, -102, -61, -79, -42, -36, -19, 31, -56, -108, -58, 66, -128, 73, -103, -87, -60, -93, -66, -44,
      45, -24, 26, -33, 46, -75, 126, -19, 37, -48, 96, -3, 58, -1, 129, 1, 14, 7, 36, 49, 103, 49, 125, 16, 21, 75, 67, 108, -106, 42, -34,
      28, -19, 54, -28, 45, -18, 24, -7, 84, -124, 59, -70, 76, -90, 51, -56, 71, -89, 68, -93, 20, -33, 111, -138,
    ],
    s: [0, 39],
  };
  it('measures a road shape as the Swift RouteShapeStore does, and names it by key and token', () => {
    const d = decodePattern(enc);
    const shape = new RouteShape('tpe:R10443:0', d.pts, d.stopIdx, 'road');
    expect(routeShapeToken(enc)).toBe('f75bcb7d');
    expect(shape.cum[1]).toBeCloseTo(11.950411757410398, 6);
    expect(shape.cum[20]).toBeCloseTo(1798.4126822782923, 6);
    expect(shape.cum[39]).toBeCloseTo(3581.8687730072634, 6);
  });
  it('is set by RoadShapeProvider for a bundle shape and not for the stop-to-stop fallback', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `l${i}`);
    const locations = Object.fromEntries(ids.map((id, i) => [id, { id, lat: 25.089 + i * 1e-4, lon: 121.466 + i * 1e-4 }]));
    const seq = ids.map(locationId => ({ locationId }));
    const bundle = { v: 1, patterns: { 'tpe:R10443:0': { ...enc, h: hashIds(ids), s: [0, ...Array(39).fill(1)] } } };
    const provider = new RoadShapeProvider(
      { locations, sequences: { 'tpe:R10443:0': seq, 'tpe:R2:0': seq.slice(0, 3) } } as never,
      bundle as never,
    );
    const road = provider.get('tpe:R10443:0')!;
    expect(road.roadShape).toEqual({ key: 'tpe:R10443:0', token: routeShapeToken(bundle.patterns['tpe:R10443:0']) });
    expect(provider.get('tpe:R2:0')?.roadShape).toBeUndefined();
  });
});

describe('route line shape references', () => {
  const loc = (id: string, lon: number, lat: number) => ({ id, name: id, address: '', lat, lon, bearing: 'E' });
  const locations = { a: loc('a', 121.5, 25.03), b: loc('b', 121.5005, 25.0302), c: loc('c', 121.501, 25.0304) };
  const sequence = ['a', 'b', 'c'].map(id => ({ locationId: id, stopId: id, name: id }));
  // Three stops on a five-vertex road: stops at vertices 0, 2 and 4.
  const roadPattern = { h: hashIds(['a', 'b', 'c']), p: [12150000, 2503000, 25, 10, 25, 10, 25, 10, 25, 10], s: [0, 2, 2] };

  it("names the pattern, its token and each stretch's vertex range on road stretches only", () => {
    const f = routeMapFeatures({ sequence, locations, direction: 0, roadPattern, roadPatternKey: 'tpe:R1:0' } as never);
    const props = f.line.features.map(x => x.properties);
    expect(props.map(p => [p?.shapeKey, p?.shapeToken, p?.shapeFrom, p?.shapeTo])).toEqual([
      ['tpe:R1:0', routeShapeToken(roadPattern), 0, 2],
      ['tpe:R1:0', routeShapeToken(roadPattern), 2, 4],
    ]);
    expect(f.line.features[0]!.geometry.coordinates).toHaveLength(3);
    // Without a key (or a road shape) the stretch carries its points only.
    const bare = routeMapFeatures({ sequence, locations, direction: 0, roadPattern } as never);
    expect(bare.line.features.every(x => x.properties?.shapeKey === undefined)).toBe(true);
  });
});
