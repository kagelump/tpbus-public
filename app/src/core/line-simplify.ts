// Fewer points for a drawn line: Douglas-Peucker in metres, then coordinates rounded for the wire. Pure.

type LL = readonly [number, number];

/**
 * The line through as few of `points` as keep every dropped point within `tolM` metres of it (Douglas-Peucker, in an equirectangular
 * frame at the first point), with the ends always kept, rounded to 1e-6 degrees (about 0.1 m). A densely resampled curve (`SmoothPath`,
 * a point every 5 m) keeps its bends and loses its straight runs.
 */
export function simplifyLine(points: readonly LL[], tolM = 0.25): [number, number][] {
  const n = points.length;
  const round = (p: LL): [number, number] => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
  if (n <= 2) return points.map(round);
  const kx = 111_320 * Math.cos((points[0]![1] * Math.PI) / 180),
    ky = 111_320;
  const xs = points.map(p => p[0] * kx),
    ys = points.map(p => p[1] * ky);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop()!;
    const ax = xs[lo]!,
      ay = ys[lo]!,
      dx = xs[hi]! - ax,
      dy = ys[hi]! - ay,
      len2 = dx * dx + dy * dy;
    let worst = -1,
      at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const u = len2 > 0 ? Math.max(0, Math.min(1, ((xs[i]! - ax) * dx + (ys[i]! - ay) * dy) / len2)) : 0;
      const d = Math.hypot(xs[i]! - (ax + u * dx), ys[i]! - (ay + u * dy));
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolM) {
      keep[at] = 1;
      stack.push([lo, at], [at, hi]);
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(round(points[i]!));
  return out;
}
