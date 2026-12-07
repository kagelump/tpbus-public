import { describe, it, expect } from 'vitest';
import { associatePlatforms, associateIslands, axisDiff, distToSegment, type RawPlatform, type LocPoint } from '../src/core/islands';
const C: [number, number] = [121.55, 25.04],
  mLon = 111195 * Math.cos((25.04 * Math.PI) / 180);
const at = (e: number, n: number): [number, number] => [C[0] + e / mLon, C[1] + n / 111195];
const plat = (
  id: number,
  a: [number, number],
  b: [number, number],
  tags: Record<string, string> = { highway: 'platform' },
): RawPlatform => ({ id, tags, geometry: [a, b] });
const loc = (id: string, e: number, n: number, bearing: string): LocPoint => ({ id, lon: at(e, n)[0], lat: at(e, n)[1], bearing });
describe('associatePlatforms', () => {
  it('matches a parallel platform within 25 m, keeps geometry untouched', () => {
    const p = plat(1, at(-10, 4), at(10, 4)),
      r = associatePlatforms([p], [loc('a', 0, 0, 'E')]);
    expect(r.features).toHaveLength(1);
    expect(r.features[0]!.locs).toEqual(['a']);
    expect(r.features[0]!.closed).toBeUndefined();
    expect(r.features[0]!.coords[0]![0]).toBeCloseTo(p.geometry[0]![0], 6);
    expect(r.distP50).toBeCloseTo(4, 0);
  });
  it('rejects far, perpendicular and (with unknown bearing) mid-distance platforms; short/long and railway/level ones are ignored', () => {
    const ways = [
      plat(1, at(-10, 40), at(10, 40)),
      plat(2, at(5, -10), at(5, 10)),
      plat(3, at(-1, 15), at(1, 15)),
      plat(4, at(-10, 2), at(-9.5, 2)),
      plat(5, at(-10, 2), at(10, 2), { highway: 'platform', railway: 'platform' }),
      plat(6, at(-10, 2), at(10, 2), { highway: 'platform', level: '-2' }),
    ];
    expect(associatePlatforms(ways, [loc('a', 0, 0, 'E')]).features).toHaveLength(0);
    expect(associatePlatforms([plat(7, at(-10, 9), at(10, 9))], [loc('b', 0, 0, '')]).features).toHaveLength(0); // unknown bearing needs <=6 m
    expect(associatePlatforms([plat(7, at(-10, 5), at(10, 5))], [loc('b', 0, 0, '')]).features).toHaveLength(1);
  });
  it('non-bus and indoor platforms are rejected even if close and parallel', () => {
    const ways = [
      plat(1, at(-10, 3), at(10, 3), { public_transport: 'platform' }),
      plat(2, at(-10, 3), at(10, 3), { highway: 'platform', layer: '-2' }),
      plat(3, at(-10, 3), at(10, 3), { highway: 'platform', train: 'yes' }),
      plat(4, at(-10, 3), at(10, 3), { public_transport: 'platform', bus: 'yes' }),
    ];
    const r = associatePlatforms(ways, [loc('a', 0, 0, 'E')]);
    expect(r.features.map(f => f.id)).toEqual([4]);
  });
  it('the 12–25 m band is counted but not drawn; thresholds are tight', () => {
    const r = associatePlatforms([plat(1, at(-10, 18), at(10, 18))], [loc('a', 0, 0, 'E')]);
    expect(r.features).toHaveLength(0);
    expect(r.rejected.band12to25).toBe(1);
    expect(associatePlatforms([plat(1, at(-10, 11), at(10, 11))], [loc('a', 0, 0, 'E')]).features).toHaveLength(1);
  });
  it('closed (area) platforms are flagged so they are drawn as polygons, not rings', () => {
    const ring: RawPlatform = {
      id: 9,
      tags: { highway: 'platform', area: 'yes' },
      geometry: [at(-3, 2), at(3, 2), at(3, 5), at(-3, 5), at(-3, 2)],
    };
    const r = associatePlatforms([ring], [loc('a', 0, 0, 'E')]);
    expect(r.features[0]!.closed).toBe(true);
  });
  it('a 80 m platform is found from a point near its middle (vertex-only index is still valid at the length cap)', () => {
    const r = associatePlatforms([plat(1, at(-39, 3), at(39, 3))], [loc('a', 0, 0, 'E')]);
    expect(r.features).toHaveLength(1);
  });
  it('traffic-island areas near a boarding point are kept untouched; far ones dropped', () => {
    const a = { id: 'w1', geometry: [at(3, 4), at(8, 4), at(8, 9), at(3, 9), at(3, 4)] as [number, number][] },
      far = { id: 'w2', geometry: [at(300, 4), at(305, 4), at(305, 9), at(300, 9), at(300, 4)] as [number, number][] };
    const r = associateIslands([a, far], [loc('a', 0, 0, 'E')]);
    expect(r).toHaveLength(1);
    expect(r[0]!.kind).toBe('island');
    expect(r[0]!.closed).toBe(true);
    expect(r[0]!.locs).toEqual(['a']);
  });
  it('two boarding points can share one platform; the nearest of several wins; axis maths is mod 180', () => {
    const r = associatePlatforms(
      [plat(1, at(-20, 3), at(20, 3)), plat(2, at(-20, 12), at(20, 12))],
      [loc('a', -5, 0, 'W'), loc('b', 5, 0, 'E')],
    );
    expect(r.features).toHaveLength(1);
    expect(r.features[0]!.locs.sort()).toEqual(['a', 'b']);
    expect(axisDiff(0, 180)).toBe(0);
    expect(axisDiff(10, 170)).toBe(20);
    expect(distToSegment([0, 5], [-5, 0], [5, 0])).toBe(5);
  });
});
