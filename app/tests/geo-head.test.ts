import { describe, it, expect } from 'vitest';
import { lineHead, distM } from '../src/core/geo';

const len = (c: [number, number][]) => c.slice(1).reduce((s, b, i) => s + distM(c[i]![1], c[i]![0], b[1], b[0]), 0);
describe('lineHead', () => {
  const line: [number, number][] = [
    [121.5, 25.04],
    [121.501, 25.04],
    [121.501, 25.041],
  ]; // ~101 m east, then ~111 m north
  it('cuts mid-segment at the requested length', () => {
    const h = lineHead(line, 150);
    expect(h).toHaveLength(3);
    expect(len(h)).toBeCloseTo(150, 0);
    expect(h[2]![0]).toBe(121.501);
  });
  it('cuts inside the first segment', () => {
    const h = lineHead(line, 30);
    expect(h).toHaveLength(2);
    expect(len(h)).toBeCloseTo(30, 0);
  });
  it('returns the whole line when it is shorter', () => {
    expect(lineHead(line, 1000)).toEqual(line);
  });
  it('handles empty and single-point lines', () => {
    expect(lineHead([], 10)).toEqual([]);
    expect(lineHead([[1, 2]], 10)).toEqual([[1, 2]]);
  });
});
import { cumLen, pointAlong } from '../src/core/geo';
describe('pointAlong', () => {
  const line: [number, number][] = [
      [121.5, 25.04],
      [121.501, 25.04],
      [121.501, 25.041],
    ],
    cum = cumLen(line);
  it('measures the polyline', () => {
    expect(cum).toHaveLength(3);
    expect(cum[2]).toBeCloseTo(cum[1]! + 111.2, 0);
  });
  it('finds the point and segment bearing', () => {
    const a = pointAlong(line, cum, 50)!;
    expect(a.deg).toBeCloseTo(90, 3);
    expect(a.p[1]).toBe(25.04);
    const b = pointAlong(line, cum, cum[1]! + 10)!;
    expect(b.deg).toBeCloseTo(0, 3);
    expect(b.p[0]).toBe(121.501);
  });
  it('is null outside the line', () => {
    expect(pointAlong(line, cum, -1)).toBeNull();
    expect(pointAlong(line, cum, cum[2]! + 1)).toBeNull();
  });
});
