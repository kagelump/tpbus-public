import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  encodePattern,
  decodePattern,
  hashIds,
  staleOverlayKeys,
  RoadShapeProvider,
  type RoadBundle,
} from '../src/core/geometry/roadshapes';
import type { StaticIndex } from '../src/core/types';

const idx = (ids: string[]): Pick<StaticIndex, 'locations' | 'sequences'> => ({
  locations: Object.fromEntries(ids.map((id, i) => [id, { id, name: id, address: '', lat: 25 + i * 0.003, lon: 121.5, bearing: 'N' }])),
  sequences: {
    'tpe:R1:0': ids.map((id, i) => ({ routeId: 'tpe:R1', stopId: `S${i}`, direction: 0 as const, seq: i + 1, locationId: id, name: id })),
  },
});
const pts: [number, number][] = [
  [121.5, 25],
  [121.50123, 25.00111],
  [121.5, 25.003],
  [121.49876, 25.00588],
  [121.5, 25.006],
];

describe('route shape bundle', () => {
  it('round-trips coordinates to about a metre and keeps stop vertices', () => {
    const e = encodePattern(pts, [0, 2, 4], ['a', 'b', 'c']),
      d = decodePattern(e);
    expect(d.pts).toHaveLength(5);
    expect(d.stopIdx).toEqual([0, 2, 4]);
    d.pts.forEach((p, i) => {
      expect(Math.abs(p.lon - pts[i]![0])).toBeLessThan(1e-5);
      expect(Math.abs(p.lat - pts[i]![1])).toBeLessThan(1e-5);
    });
  });
  it('hashes the stop list, so any change to it is noticed', () => {
    expect(hashIds(['a', 'b', 'c'])).toBe(hashIds(['a', 'b', 'c']));
    expect(hashIds(['a', 'b', 'c'])).not.toBe(hashIds(['a', 'c', 'b']));
    expect(hashIds(['ab', 'c'])).not.toBe(hashIds(['a', 'bc']));
  });
  const bundle = (ids: string[]): RoadBundle => ({ v: 1, patterns: { 'tpe:R1:0': encodePattern(pts, [0, 2, 4], ids) } });
  it('serves the road shape when the stop list still matches, with the stops where the bundle put them', () => {
    const ids = ['a', 'b', 'c'],
      p = new RoadShapeProvider(idx(ids), bundle(ids)),
      s = p.get('tpe:R1:0')!;
    expect(s.quality).toBe('road');
    expect(s.stopS).toHaveLength(3);
    expect(p.coverage()).toEqual({ roadPatterns: 1, patterns: 1 });
  });
  it('still serves it when only the city a shared stop is listed under changed, either way', () => {
    const built = ['ntpc:L1', 'tpe:L2', 'ntpc:L3'];
    for (const live of [
      ['tpe:L1', 'tpe:L2', 'ntpc:L3'],
      ['ntpc:L1', 'ntpc:L2', 'ntpc:L3'],
    ])
      expect(new RoadShapeProvider(idx(live), bundle(built)).get('tpe:R1:0')!.quality).toBe('road');
    // Another stop, another order, and another city's stop of the same number are still changes.
    for (const live of [
      ['tpe:L1', 'tpe:L2', 'ntpc:L4'],
      ['tpe:L2', 'tpe:L1', 'ntpc:L3'],
      ['kl:L1', 'tpe:L2', 'ntpc:L3'],
    ])
      expect(new RoadShapeProvider(idx(live), bundle(built)).get('tpe:R1:0')!.quality).toBe('stops');
    // A bundle from before this hash behaves as it did.
    const old = bundle(built);
    delete old.patterns['tpe:R1:0']!.u;
    expect(new RoadShapeProvider(idx(built), old).get('tpe:R1:0')!.quality).toBe('road');
    expect(new RoadShapeProvider(idx(['tpe:L1', 'tpe:L2', 'ntpc:L3']), old).get('tpe:R1:0')!.quality).toBe('stops');
  });
  it('falls back to the stop-to-stop shape when the live stop list changed (new stop, reordered, renamed id)', () => {
    for (const live of [
      ['a', 'b', 'c', 'd'],
      ['a', 'c', 'b'],
      ['a', 'b', 'z'],
    ]) {
      const p = new RoadShapeProvider(idx(live), bundle(['a', 'b', 'c'])),
        s = p.get('tpe:R1:0')!;
      expect(s.quality).toBe('stops');
      expect(p.coverage().roadPatterns).toBe(0);
    }
  });
  it('has no road shape for a pattern the bundle never saw, and still serves a stops shape', () => {
    const p = new RoadShapeProvider(idx(['a', 'b', 'c']), { v: 1, patterns: {} });
    expect(p.get('tpe:R1:0')!.quality).toBe('stops');
  });
});

describe('the shipped bundle (public/geo/route-shapes.json)', () => {
  const b: RoadBundle = JSON.parse(readFileSync('public/geo/route-shapes.json', 'utf8'));
  it('has a shape for every Taipei pattern, mostly routed on roads', () => {
    const e = Object.values(b.patterns);
    expect(e.length).toBeGreaterThan(800);
    const routed = e.reduce((s, x) => s + (x.q?.[0] ?? 0), 0),
      pairs = e.reduce((s, x) => s + (x.q?.[1] ?? 0), 0);
    expect(routed / pairs).toBeGreaterThan(0.95);
  });
  it('keeps southbound Dunhua on the central bus road even before the GPS overlay arrives', () => {
    const { pts } = decodePattern(b.patterns['tpe:R810:1']!);
    // Cross-section south of Minquan: the central road is at 121.549274; the outer road is 26 m west.
    const lat = 25.0585;
    const crosses = pts.flatMap((to, i) => {
      const from = pts[i - 1];
      if (!from || !(from.lat > lat && to.lat <= lat)) return [];
      return [from.lon + ((lat - from.lat) / (to.lat - from.lat)) * (to.lon - from.lon)];
    });
    expect(crosses.some(lon => Math.abs(lon - 121.549274) < 0.00006)).toBe(true);
  });
  it('is small enough to ship (under 1.5 MB uncompressed)', () => {
    expect(readFileSync('public/geo/route-shapes.json').length).toBeLessThan(1_500_000);
  });
});

describe('staleOverlayKeys', () => {
  const e = (h: number, p: number[], s = [0, 1]) => ({ h, p, s });
  const b = (patterns: RoadBundle['patterns']): RoadBundle => ({ v: 1, patterns });
  it('flags overlay patterns whose base geometry changed, left the base, or no longer match the stop hash', () => {
    const oldBase = b({ same: e(1, [1, 2]), moved: e(2, [1, 2]), gone: e(3, [1, 2]), rehashed: e(4, [1, 2]) });
    const newBase = b({ same: e(1, [1, 2]), moved: e(2, [1, 9]), rehashed: e(5, [1, 2]), other: e(6, [7]) });
    const overlay = b({ same: e(1, [5, 5]), moved: e(2, [5, 5]), gone: e(3, [5, 5]), rehashed: e(4, [5, 5]) });
    expect(staleOverlayKeys(oldBase, newBase, overlay).sort()).toEqual(['gone', 'moved', 'rehashed']);
  });
  it('keeps everything when nothing changed, and tolerates no overlay', () => {
    const base = b({ a: e(1, [1, 2]) });
    expect(staleOverlayKeys(base, base, b({ a: e(1, [3, 3]) }))).toEqual([]);
    expect(staleOverlayKeys(base, base, null)).toEqual([]);
  });
});
