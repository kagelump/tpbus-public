// Screen silhouette of an extruded building (a prism) as polygons, for masking overlays drawn above the map (chevrons, buses).
// A ground point is hidden exactly where any projected prism covers it: the camera ray reaches the ground only after passing
// everything above it. The union of base ring, top ring and one quad per wall is that silhouette, convex or not.

/** Projects (lon, lat, metres above ground) to screen px and a depth (larger is farther), writing [x, y, depth] into `out`; false if
 *  behind the camera. */
export type ProjectAlt = (lon: number, lat: number, metres: number, out: [number, number, number]) => boolean;

/** Signed area (shoelace) of a flat [x0, y0, x1, y1, ...] polygon. */
export function signedArea(xy: ArrayLike<number>): number {
  let a = 0;
  const n = xy.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    a += xy[i]! * xy[j + 1]! - xy[j]! * xy[i + 1]!;
  }
  return a / 2;
}

/** Reverse a flat polygon in place so its signed area is >= 0. Same winding everywhere makes a nonzero fill the union. */
export function windPositive(xy: number[]): number[] {
  if (signedArea(xy) >= 0) return xy;
  for (let i = 0, j = xy.length - 2; i < j; i += 2, j -= 2) {
    const x = xy[i]!,
      y = xy[i + 1]!;
    xy[i] = xy[j]!;
    xy[i + 1] = xy[j + 1]!;
    xy[j] = x;
    xy[j + 1] = y;
  }
  return xy;
}

/** One face of a projected prism: a flat [x, y, ...] polygon wound positive, its screen bounds, and the depth of its nearest corner. */
export interface Face {
  xy: number[];
  near: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const face = (xy: number[], near: number): Face => {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    const x = xy[i]!,
      y = xy[i + 1]!;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { xy, near, x0, y0, x1, y1 };
};

/**
 * Silhouette faces of one prism: the ring at `base`, the ring at `top`, and a quad per wall, each wound positive.
 * `ring` is the outer ring as [lon, lat] pairs (holes are ignored: a courtyard is masked as solid). Returns [] if any corner falls
 * behind the camera.
 *
 * For something on the ground every face occludes it. For something standing up (a bus), only faces nearer than it do: a building
 * behind a bus can overlap its roof on screen. `near` lets a caller keep just those (painter's order per face; a wall that runs
 * past an object can be misjudged at its ends).
 */
export function prismFaces(ring: readonly (readonly number[])[], base: number, top: number, project: ProjectAlt): Face[] {
  const n =
    ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1]
      ? ring.length - 1
      : ring.length;
  if (n < 3) return [];
  const lo: number[] = [],
    hi: number[] = [],
    dLo: number[] = [],
    dHi: number[] = [],
    p: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const [lon, lat] = ring[i]! as [number, number];
    if (!project(lon, lat, base, p)) return [];
    lo.push(p[0], p[1]);
    dLo.push(p[2]);
    if (!project(lon, lat, top, p)) return [];
    hi.push(p[0], p[1]);
    dHi.push(p[2]);
  }
  const out: Face[] = [face(windPositive(lo.slice()), Math.min(...dLo)), face(windPositive(hi.slice()), Math.min(...dHi))];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    out.push(
      face(
        windPositive([lo[2 * i]!, lo[2 * i + 1]!, lo[2 * j]!, lo[2 * j + 1]!, hi[2 * j]!, hi[2 * j + 1]!, hi[2 * i]!, hi[2 * i + 1]!]),
        Math.min(dLo[i]!, dLo[j]!, dHi[i]!, dHi[j]!),
      ),
    );
  }
  return out;
}
