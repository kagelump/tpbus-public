import { describe, it, expect } from 'vitest';
import { coneBands, CONE_STEPS, CONE_ALPHA } from '../src/core/cone';

const POS: [number, number] = [121.5487, 25.0335];
const mLat = 111195,
  mLon = mLat * Math.cos((POS[1] * Math.PI) / 180);
const dist = ([lon, lat]: [number, number]) => Math.hypot((lon - POS[0]) * mLon, (lat - POS[1]) * mLat);
const ring = (f: GeoJSON.Feature) => (f.geometry as GeoJSON.Polygon).coordinates[0] as [number, number][];

describe('coneBands (faded cone)', () => {
  const L = 90;
  const bands = coneBands(POS, 20, L);

  it('makes one sector per step, each covering its own radius range from the dot to the tip', () => {
    expect(bands).toHaveLength(CONE_STEPS);
    bands.forEach((f, i) => {
      const d = ring(f).map(dist);
      expect(Math.max(...d)).toBeCloseTo((L * (i + 1)) / CONE_STEPS, 0);
      expect(Math.min(...d.slice(0, -1))).toBeGreaterThanOrEqual((L * i) / CONE_STEPS - 0.5);
    });
  });

  it('gives opacity that falls from near the dot to the tip, all within (0, CONE_ALPHA]', () => {
    const a = bands.map(f => f.properties!.a as number);
    for (let i = 1; i < a.length; i++) expect(a[i]!).toBeLessThan(a[i - 1]!);
    expect(a[0]!).toBeLessThanOrEqual(CONE_ALPHA);
    expect(a[a.length - 1]!).toBeGreaterThan(0);
  });

  it('rings are closed and counter-clockwise', () => {
    for (const f of bands) {
      const r = ring(f);
      expect(r[0]).toEqual(r[r.length - 1]);
      let area = 0;
      for (let i = 0; i < r.length - 1; i++) area += r[i]![0] * r[i + 1]![1] - r[i + 1]![0] * r[i]![1];
      expect(area).toBeGreaterThan(0);
    }
  });
});
