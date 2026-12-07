import { describe, expect, it } from 'vitest';
import { PolylinePath, RouteAnchor } from '../src/core/route-anchor';

const line = (...pts: [number, number][]) => new RouteAnchor(new PolylinePath(pts.map(([x, y]) => ({ x, y }))));

describe('PolylinePath', () => {
  it('walks the polyline by arc length, clamped to its ends', () => {
    const p = new PolylinePath([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
    ]);
    expect(p.length).toBe(150);
    expect(p.pointAt(50)).toEqual({ x: 50, y: 0 });
    expect(p.pointAt(125)).toEqual({ x: 100, y: 25 });
    expect(p.pointAt(-5)).toEqual({ x: 0, y: 0 });
    expect(p.pointAt(999)).toEqual({ x: 100, y: 50 });
  });
});

describe('RouteAnchor', () => {
  it('finds the pass of a straight route and its distance along it', () => {
    const a = line([0, 0], [200, 0]);
    const [pass, ...rest] = a.passesNear({ x: 80, y: 12 }, 30);
    expect(rest).toEqual([]);
    expect(pass!.s).toBeCloseTo(80);
    expect(pass!.d).toBeCloseTo(12);
    expect(a.passesNear({ x: 80, y: 40 }, 30)).toEqual([]);
  });

  it('keeps both passes of a route that crosses the same point twice', () => {
    // east through the origin, round a block, then south through it again
    const a = line([-100, 0], [100, 0], [100, 200], [0, 200], [0, -100]);
    const passes = a.passesNear({ x: 0, y: 0 }, 20);
    expect(passes).toHaveLength(2);
    expect(passes[0]!.s).toBeCloseTo(100);
    expect(passes[1]!.s).toBeCloseTo(200 + 200 + 100 + 200, 0);
  });

  it('reads headings from the route itself, null where the chord falls off its end', () => {
    const a = line([0, 0], [100, 0], [100, 100]);
    expect(a.heading(10, 40)).toBeCloseTo(90); // east
    expect(a.heading(110, 140)).toBeCloseTo(0); // north after the left turn
    expect(a.heading(197, 230)).toBeNull(); // only 3 m of route left
  });

  it('stands a roadside point to the right of travel, following a turn', () => {
    const a = line([0, 0], [100, 0], [100, 100]);
    const east = a.roadside(50, 8);
    expect(east.heading).toBeCloseTo(90);
    expect(east.x).toBeCloseTo(50);
    expect(east.y).toBeCloseTo(-8); // right of eastbound travel is south
    const north = a.roadside(150, 8);
    expect(north.heading).toBeCloseTo(0);
    expect(north.x).toBeCloseTo(108); // right of northbound travel is east
    expect(north.y).toBeCloseTo(50);
    expect(a.roadside(50, -8).y).toBeCloseTo(8); // negative: the left side
  });

  it('finds the same passes through its grid as a scan of the whole route', () => {
    // a winding route that comes back near itself; every 5 m segment checked by brute force
    const pts: [number, number][] = Array.from({ length: 400 }, (_, i) => [i * 6 + 40 * Math.sin(i / 9), 300 * Math.sin(i / 37)]),
      a = line(...pts),
      seg = a.path as PolylinePath;
    for (let qx = -50; qx < 2500; qx += 37)
      for (let qy = -320; qy < 320; qy += 41) {
        const q = { x: qx, y: qy },
          brute: number[] = [];
        let best: { s: number; d: number } | null = null;
        for (let s0 = 0; s0 < seg.length; s0 += 5) {
          const p0 = seg.pointAt(s0),
            p1 = seg.pointAt(Math.min(seg.length, s0 + 5)),
            ux = p1.x - p0.x,
            uy = p1.y - p0.y,
            L2 = ux * ux + uy * uy,
            f = L2 ? Math.max(0, Math.min(1, ((q.x - p0.x) * ux + (q.y - p0.y) * uy) / L2)) : 0,
            d = Math.hypot(q.x - p0.x - f * ux, q.y - p0.y - f * uy);
          if (d <= 30) {
            if (!best || d < best.d) best = { s: s0 + (Math.min(seg.length, s0 + 5) - s0) * f, d };
          } else if (best) {
            brute.push(best.s);
            best = null;
          }
        }
        if (best) brute.push(best.s);
        const got = a.passesNear(q, 30).map(x => x.s);
        expect(got.length).toBe(brute.length);
        got.forEach((g, i) => expect(g).toBeCloseTo(brute[i]!, 6));
      }
  });
});
