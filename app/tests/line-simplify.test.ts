import { describe, expect, it } from 'vitest';
import { simplifyLine } from '../src/core/line-simplify';

describe('simplifyLine', () => {
  const kx = 111_320 * Math.cos((25.03 * Math.PI) / 180);
  /** A point `e` metres east and `n` north of 121.5, 25.03. */
  const at = (e: number, n: number) => [121.5 + e / kx, 25.03 + n / 111_320] as const;

  it('keeps the ends of a straight run and the corners of a bend, rounded to 1e-6 degrees', () => {
    const straight = Array.from({ length: 200 }, (_, i) => at(i * 5, 0));
    expect(simplifyLine(straight)).toEqual([
      [121.5, 25.03],
      [Math.round(straight[199]![0] * 1e6) / 1e6, 25.03],
    ]);
    const bend = [...Array.from({ length: 50 }, (_, i) => at(i * 5, 0)), ...Array.from({ length: 50 }, (_, i) => at(245, (i + 1) * 5))];
    expect(simplifyLine(bend)).toHaveLength(3);
  });

  it('stays within the tolerance of every dropped point on a curve', () => {
    const arc = Array.from({ length: 300 }, (_, i) => {
      const a = (i / 299) * Math.PI;
      return at(400 * Math.cos(a), 400 * Math.sin(a));
    });
    const out = simplifyLine(arc, 0.25);
    expect(out.length).toBeLessThan(arc.length / 3);
    const xy = (p: readonly [number, number]) => [(p[0] - 121.5) * kx, (p[1] - 25.03) * 111_320] as const;
    for (const p of arc) {
      const [px, py] = xy(p);
      let best = Infinity;
      for (let i = 1; i < out.length; i++) {
        const [ax, ay] = xy(out[i - 1]!),
          [bx, by] = xy(out[i]!),
          dx = bx - ax,
          dy = by - ay,
          u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
        best = Math.min(best, Math.hypot(px - (ax + u * dx), py - (ay + u * dy)));
      }
      expect(best).toBeLessThan(0.25 + 0.15); // plus the 1e-6 degree rounding
    }
  });

  it('rounds a line of two points or fewer without dropping any', () => {
    expect(simplifyLine([[121.12345678, 25.98765432]])).toEqual([[121.123457, 25.987654]]);
  });
});
