import { describe, expect, it } from 'vitest';
import { RouteShape } from '../src/core/geometry/route-shape';

/** The projection as it was written before it stopped allocating a candidate per segment: one candidate per segment, then the minima. */
function projectReference(sh: RouteShape, lat: number, lon: number, sLo = 0, sHi = Infinity) {
  const px = sh.frame.x(lon),
    py = sh.frame.y(lat),
    per: { s: number; lateralM: number; dx: number; dy: number; segHeading: number; signedLateral: number }[] = [];
  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
  const segAt = (s: number) => {
    let lo = 0,
      hi = sh.n - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sh.cum[mid]! <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const len = sh.cum[sh.n - 1]!,
    i0 = segAt(clamp(sLo, 0, len)),
    i1 = Number.isFinite(sHi) ? Math.min(sh.n - 2, segAt(clamp(sHi, 0, len)) + 1) : sh.n - 2;
  for (let i = i0; i <= i1; i++) {
    const a = sh.vertex(i),
      b = sh.vertex(i + 1),
      dx = b.x - a.x,
      dy = b.y - a.y,
      l2 = dx * dx + dy * dy,
      seg = Math.sqrt(l2),
      u = l2 > 0 ? clamp(((px - a.x) * dx + (py - a.y) * dy) / l2, 0, 1) : 0,
      qx = a.x + dx * u,
      qy = a.y + dy * u,
      d = Math.hypot(px - qx, py - qy),
      cross = dx * (py - a.y) - dy * (px - a.x);
    per.push({
      s: sh.cum[i]! + u * seg,
      lateralM: d,
      dx: px - qx,
      dy: py - qy,
      segHeading: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360,
      signedLateral: seg > 0 ? (cross > 0 ? d : -d) : d,
    });
  }
  return per.filter((c, i) => (!per[i - 1] || c.lateralM < per[i - 1]!.lateralM) && (!per[i + 1] || c.lateralM <= per[i + 1]!.lateralM));
}

describe('RouteShape.project', () => {
  // a route that loops back past its own start, with a repeated vertex (zero-length segment)
  const pts = [
    [25.03, 121.5],
    [25.035, 121.5],
    [25.035, 121.505],
    [25.035, 121.505],
    [25.031, 121.505],
    [25.031, 121.499],
    [25.04, 121.499],
  ].map(([lat, lon]) => ({ lat: lat!, lon: lon! }));
  const sh = new RouteShape('t:R1:0', pts, [0, 6]);

  it('finds one candidate per pass of the path, as the per-segment version did', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) as number;
    for (let k = 0; k < 500; k++) {
      const lat = 25.028 + rnd() * 0.014,
        lon = 121.497 + rnd() * 0.01,
        sLo = k % 3 ? 0 : rnd() * 800,
        sHi = k % 5 ? Infinity : sLo + rnd() * 1500;
      expect(sh.project(lat, lon, sLo, sHi)).toEqual(projectReference(sh, lat, lon, sLo, sHi));
    }
  });
  it('gives a loop two candidates near where it crosses itself', () => {
    const c = sh.project(25.0332, 121.4995);
    expect(c.length).toBeGreaterThanOrEqual(2);
    expect(c.map(x => x.s)).toEqual([...c.map(x => x.s)].sort((a, b) => a - b));
  });
});
