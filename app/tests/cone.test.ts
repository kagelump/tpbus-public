import { describe, it, expect } from 'vitest';
import { coneFeature, coneLengthM, metresPerPx, CONE_PX, CONE_HALF_DEG } from '../src/core/cone';

const POS: [number, number] = [121.5487, 25.0335];
const L = 100; // metres
const tip = (f: GeoJSON.Feature, i = 1): [number, number] => (f.geometry as GeoJSON.Polygon).coordinates[0]![i] as [number, number];
const ring = (f: GeoJSON.Feature) => (f.geometry as GeoJSON.Polygon).coordinates[0] as [number, number][];

describe('coneFeature', () => {
  it('points north at heading 0 and east at heading 90', () => {
    const north = coneFeature(POS, 0, L),
      east = coneFeature(POS, 90, L);
    const mid = (f: GeoJSON.Feature) => ring(f)[7]!; // ring[0] is the dot, then 13 arc points from +30° to -30°: index 7 is the heading itself
    expect(mid(north)[1]).toBeGreaterThan(POS[1]); // north of the dot
    expect(Math.abs(mid(north)[0] - POS[0])).toBeLessThan(1e-9);
    expect(mid(east)[0]).toBeGreaterThan(POS[0]); // east of the dot
    expect(Math.abs(mid(east)[1] - POS[1])).toBeLessThan(1e-9);
  });

  it('starts and ends at the dot, and spans the opening angle at the given length', () => {
    const f = coneFeature(POS, 45, L),
      r = ring(f);
    expect(r[0]).toEqual(POS);
    expect(r[r.length - 1]).toEqual(POS);
    // Every arc point is L metres from the dot (within projection error).
    const mLat = 111195,
      mLon = mLat * Math.cos((POS[1] * Math.PI) / 180);
    for (const [lon, lat] of r.slice(1, -1)) {
      const d = Math.hypot((lon - POS[0]) * mLon, (lat - POS[1]) * mLat);
      expect(d).toBeCloseTo(L, 0);
    }
    // The first arc point is CONE_HALF_DEG clockwise of the heading.
    const first = (Math.atan2((r[1]![0] - POS[0]) * mLon, (r[1]![1] - POS[1]) * mLat) * 180) / Math.PI;
    expect(((first - 45 + 540) % 360) - 180).toBeCloseTo(CONE_HALF_DEG, 3);
  });

  it('wraps: 0 and 360 give the same wedge, and a negative heading is read modulo 360', () => {
    expect(ring(coneFeature(POS, 0, L))).toEqual(ring(coneFeature(POS, 360, L)));
    const a = ring(coneFeature(POS, 350, L)),
      b = ring(coneFeature(POS, -10, L));
    a.forEach(([x, y], i) => {
      expect(x).toBeCloseTo(b[i]![0], 12);
      expect(y).toBeCloseTo(b[i]![1], 12);
    });
  });

  it('cardinal headings give the expected arc ends', () => {
    // Heading 180 points south. The first arc point is at 180 + 30 = 210° (clockwise), i.e. south-west: west of the dot and south of it.
    const south = coneFeature(POS, 180, L);
    expect(tip(south, 1)[1]).toBeLessThan(POS[1]);
    expect(tip(south, 1)[0]).toBeLessThan(POS[0]);
  });
});

describe('cone ring', () => {
  it('is counter-clockwise (positive signed area)', () => {
    const r = ring(coneFeature(POS, 30, L));
    let area = 0;
    for (let i = 0; i < r.length - 1; i++) area += r[i]![0] * r[i + 1]![1] - r[i + 1]![0] * r[i]![1];
    expect(area).toBeGreaterThan(0);
  });
});

describe('cone length', () => {
  it('is CONE_PX pixels on screen at any zoom', () => {
    for (const z of [11, 14, 15.5, 18]) expect(coneLengthM(25, z) / metresPerPx(25, z)).toBeCloseTo(CONE_PX, 6);
  });

  it('halves each time the zoom goes up one level (the ground length shrinks with the map)', () => {
    expect(coneLengthM(25, 15) / coneLengthM(25, 16)).toBeCloseTo(2, 6);
  });

  it('is longer at lower zoom, so the wedge stays visible when zoomed out', () => {
    expect(coneLengthM(25, 11)).toBeGreaterThan(coneLengthM(25, 15.5));
  });
});
