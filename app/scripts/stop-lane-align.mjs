// Offline: centre each stop's lane band (data/lanes.json, drawn by the stop view) on the route lines that serve the stop.
// The lanes come from the OSM road graph with a stylised kerb-side offset (core/street.ts); the route lines come from
// build-route-shapes + the learned overlay, which choose the carriageway and lane from GPS and lane tags. Without this the band
// and the line can sit on different carriageways (12 % of kerbside stops in the 2026-12-02 Taipei build).
// Helpers; the build step is scripts/align-stop-lanes.mjs (npx vite-node scripts/align-stop-lanes.mjs, after build-route-shapes and
// observatory/obs/route_geometry.py).
const LAT0 = 25.04;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180),
  KY = 111320;
export const ALIGN = {
  sampleM: 5, // route samples along the first `lookM` metres from the stop
  lookM: 40,
  minShiftM: 1, // smaller shifts are left alone
  washM: 12.5, // the stop view's default band width (ui/tune.ts washWidth); second-pass lanes carry their own `w`
  insideM: 1.5, // the line ends up at least this far inside the band's edge
  maxShiftM: 30, // a route farther than this from the lane is on another road, not another lane
  maxSpreadM: 6, // routes serving the stop must agree on where the line is
  minSamples: 4,
  parallelCos: 0.8,
};

const toXY = ([lon, lat]) => [(lon - 121.5) * KX, (lat - LAT0) * KY];
const toLL = ([x, y]) => [x / KX + 121.5, y / KY + LAT0];

/** Signed lateral offset (metres, left of the lane's direction) of point p from polyline c (XY), or null if p is not alongside it. */
function lateral(c, p, dir) {
  let best = null;
  for (let i = 1; i < c.length; i++) {
    const [ax, ay] = c[i - 1],
      [bx, by] = c[i],
      dx = bx - ax,
      dy = by - ay,
      len = Math.hypot(dx, dy);
    if (!len) continue;
    const ux = dx / len,
      uy = dy / len;
    const t = (p[0] - ax) * ux + (p[1] - ay) * uy;
    if (t < -2 || t > len + 2) continue;
    if (dir && Math.abs(dir[0] * ux + dir[1] * uy) < ALIGN.parallelCos) continue;
    const off = ux * (p[1] - ay) - uy * (p[0] - ax); // > 0: left of travel
    if (!best || Math.abs(off) < Math.abs(best)) best = off;
  }
  return best;
}

/** Route samples every sampleM along the first lookM metres of a line (XY) that starts at the stop, with their direction. */
function samples(line) {
  const out = [];
  let walked = 0;
  for (let i = 1; i < line.length && walked < ALIGN.lookM; i++) {
    const [ax, ay] = line[i - 1],
      [bx, by] = line[i],
      len = Math.hypot(bx - ax, by - ay);
    if (!len) continue;
    for (let s = 0; s < len && walked + s <= ALIGN.lookM; s += ALIGN.sampleM)
      out.push({ p: [ax + ((bx - ax) * s) / len, ay + ((by - ay) * s) / len], dir: [(bx - ax) / len, (by - ay) / len] });
    walked += len;
  }
  return out;
}

const median = v => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

/**
 * Shift for one lane: just enough to bring the median lateral offset of the route lines (each [lon, lat][] starting at the stop,
 * oriented like the lane) inside the band, or 0 when they are too few, disagree, already inside, or sit on another road.
 */
export function laneShift(coords, routeLines, widthM = ALIGN.washM) {
  const c = coords.map(toXY);
  const perRoute = [];
  for (const line of routeLines) {
    const offs = samples(line.map(toXY))
      .map(s => lateral(c, s.p, s.dir))
      .filter(v => v !== null);
    if (offs.length >= ALIGN.minSamples) perRoute.push(median(offs));
  }
  if (!perRoute.length) return 0;
  const m = median(perRoute);
  if (Math.max(...perRoute) - Math.min(...perRoute) > ALIGN.maxSpreadM) return 0;
  if (Math.abs(m) > ALIGN.maxShiftM) return 0;
  // Move the band only as far as needed to hold the line inside it: the stop view keeps its kerb-side look where the line already
  // falls inside, and a band on another carriageway is brought over to the line.
  const reach = Math.max(0, widthM / 2 - ALIGN.insideM),
    shift = Math.sign(m) * Math.max(0, Math.abs(m) - reach);
  return Math.abs(shift) < ALIGN.minShiftM ? 0 : shift;
}

/** The sideways direction (unit vector, metres east/north) left of a band's travel at the stop, from its first non-trivial segment. */
function leftNormal(c) {
  for (let i = 1; i < c.length; i++) {
    const dx = c[i][0] - c[0][0],
      dy = c[i][1] - c[0][1],
      len = Math.hypot(dx, dy);
    if (len > 0.01) return [-dy / len, dx / len];
  }
  return [0, 0];
}

/** The translation (metres east, north; rounded to the centimetre) that moves a band `off` metres left of its travel at the stop. */
export function shiftVector(coords, off) {
  const [nx, ny] = leftNormal(coords.map(toXY));
  return [Math.round(nx * off * 100) / 100, Math.round(ny * off * 100) / 100];
}

/**
 * Translate a band rigidly by `d` = [east, north] metres. Every vertex moves by the same vector, so a band that bends after the
 * stop cannot fold, and translate(translate(c, d), [-d[0], -d[1]]) returns c exactly (the runner undoes an earlier alignment so).
 */
export function translate(coords, d) {
  return coords.map(p => {
    const [x, y] = toXY(p);
    return toLL([x + d[0], y + d[1]]);
  });
}

/** Move a band `off` metres sideways (left of its travel at the stop) as one rigid translation. */
export function shiftLine(coords, off) {
  return translate(coords, shiftVector(coords, off));
}
