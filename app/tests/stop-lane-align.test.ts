import { describe, expect, it } from 'vitest';
import { laneShift, shiftLine, shiftVector, translate } from '../scripts/stop-lane-align.mjs';

const KX = 111320 * Math.cos((25.04 * Math.PI) / 180);
// an east-bound line `y` metres north of a reference, from x0 to x1 metres
const line = (y: number, x0 = 0, x1 = 80): [number, number][] =>
  Array.from({ length: 9 }, (_, i) => [121.5 + (x0 + ((x1 - x0) * i) / 8) / KX, 25.04 + y / 111320]);
const lat = (p: [number, number]) => (p[1] - 25.04) * 111320;

describe('stop lane alignment to the route line', () => {
  it('moves the band only as far as needed to hold the route line inside it', () => {
    const lane = line(0);
    // routes 3 m left: already inside the 12.5 m band, so the stop view keeps its kerb-side band
    expect(laneShift(lane, [line(2.9), line(3.1)])).toBe(0);
    // routes on the next carriageway, 16 m left: the band comes over until the line is 1.5 m inside its edge
    const off = laneShift(lane, [line(15.8), line(16.2), line(16)]);
    expect(off).toBeCloseTo(16 - (12.5 / 2 - 1.5), 0);
    expect(lat(shiftLine(lane, off)[4]!)).toBeCloseTo(off, 0);
    // a narrow second-pass lane (w = 5 m) moves for a smaller offset
    expect(laneShift(lane, [line(3)], 5)).toBeCloseTo(3 - (5 / 2 - 1.5), 0);
  });

  it('leaves the lane alone when routes disagree, sit on another road, or barely differ', () => {
    const lane = line(0);
    expect(laneShift(lane, [line(9), line(20)])).toBe(0); // routes 11 m apart: no single band position fits
    expect(laneShift(lane, [line(45)])).toBe(0); // another road
    expect(laneShift(lane, [line(0.5)])).toBe(0); // already on it
    expect(laneShift(lane, [line(5.4)])).toBe(0); // inside the band: a shift under a metre is not worth it
    expect(laneShift(lane, [])).toBe(0);
    // a route crossing the lane at right angles is not alongside it
    const across: [number, number][] = Array.from({ length: 9 }, (_, i) => [121.5 + 40 / KX, 25.04 + (-20 + 5 * i) / 111320]);
    expect(laneShift(lane, [across])).toBe(0);
  });

  it('moves a bent band rigidly, and undoes exactly', () => {
    // east from the stop, then a right-angle turn north after 30 m
    const bent: [number, number][] = [
      [121.5, 25.04],
      [121.5 + 30 / KX, 25.04],
      [121.5 + 30 / KX, 25.04 + 30 / 111320],
      [121.5 + 30 / KX, 25.04 + 60 / 111320],
    ];
    const moved = shiftLine(bent, 20);
    // every vertex moved by the same 20 m northwards (left of east): segment directions and lengths unchanged, no fold
    for (let i = 0; i < bent.length; i++) {
      expect(lat(moved[i]!) - lat(bent[i]!)).toBeCloseTo(20, 1);
      expect((moved[i]![0] - bent[i]![0]) * KX).toBeCloseTo(0, 1);
    }
    const back = shiftLine(moved, -20);
    for (let i = 0; i < bent.length; i++) {
      expect((back[i]![0] - bent[i]![0]) * KX).toBeCloseTo(0, 2);
      expect(lat(back[i]!) - lat(bent[i]!)).toBeCloseTo(0, 2);
    }
  });

  it('undoes exactly from stored, rounded coordinates even when the first segment is short', () => {
    // a 2 m first segment: rounding the shifted coordinates to 1e-5 degrees tilts its direction, so recomputing the normal on
    // undo would miss; the stored vector does not
    const c: [number, number][] = [
      [121.5, 25.04],
      [121.5 + 2 / KX, 25.04 + 0.4 / 111320],
      [121.5 + 40 / KX, 25.04 + 30 / 111320],
    ].map(([x, y]) => [+x!.toFixed(5), +y!.toFixed(5)]) as [number, number][];
    const d = shiftVector(c, 25);
    const r5 = (p: [number, number]) => [+p[0].toFixed(5), +p[1].toFixed(5)];
    const moved = translate(c, d).map(r5) as [number, number][];
    expect(translate(moved, [-d[0], -d[1]]).map(r5)).toEqual(c);
  });
});
