// Pure camera fit: choose zoom + centre so every boarding side of a Place (plus arrow/label margins) is visible in the band
// above the sheet, under MapLibre's pinhole camera (camera distance D = 0.5·H/tan(fov/2) px; we set fov = FOV_DEG on the map).
export interface Viewport {
  w: number;
  h: number;
  top: number;
  bottom: number;
} // full size; padding.top / padding.bottom in px
export interface FitOptions {
  bearing: number;
  pitch: number;
  minZoom: number;
  maxZoom: number;
  fill: number;
  arrowM: number;
  minExtentM: number;
  marginX: number;
  marginTop: number;
  marginBottom: number;
  /** The map's vertical field of view (degrees): FOV_DEG on the app's map; another map may draw with another (MapLibre Native: 36.87°). */
  fov: number;
}
/** Prototype look (prototype/app/): its affine projection (x=2.35e+.90n, y=.44e-1.10n) implies bearing ≈ -21°, pitch ≈ 60° and almost no perspective. */
export const STOP_BEARING = -21,
  STOP_PITCH = 60,
  FOV_DEG = 25; // MapLibre's default fov is 36.87°; a narrower fov flattens perspective toward the prototype's isometric feel
/** The map's pitch for the `'tilted'` camera level (degrees): the same as the iOS renderer's (`tiltedPitchDeg`). */
export const TILTED_PITCH_DEG = 52;
export const FIT_DEFAULTS: FitOptions = {
  bearing: STOP_BEARING,
  pitch: STOP_PITCH,
  minZoom: 16.0,
  maxZoom: 18.5,
  fill: 0.66,
  arrowM: 36,
  minExtentM: 120,
  marginX: 44,
  marginTop: 34,
  marginBottom: 26,
  fov: FOV_DEG,
};
const RAD = Math.PI / 180,
  M_PER_DEG = 111195;
const mpp0 = (lat: number) => 78271.517 * Math.cos(lat * RAD); // metres per CSS px at zoom 0 (512 px tiles)

/** Ground metres (east, north) → bearing-rotated frame (x right, y away from camera). */
export const rotate = (e: number, n: number, bearing: number): [number, number] => {
  const t = bearing * RAD;
  return [e * Math.cos(t) - n * Math.sin(t), e * Math.sin(t) + n * Math.cos(t)];
};
export const unrotate = (x: number, y: number, bearing: number): [number, number] => {
  const t = bearing * RAD;
  return [x * Math.cos(t) + y * Math.sin(t), -x * Math.sin(t) + y * Math.cos(t)];
};
/** Screen offset (px, y down) from the padded centre of a ground offset (rotated metres) at a given scale (px/m). */
export function projectOffset(x: number, y: number, scale: number, pitch: number, H: number, fov = FOV_DEG): [number, number] {
  const D = (0.5 * H) / Math.tan((fov * RAD) / 2),
    p = pitch * RAD,
    px = x * scale,
    py = y * scale,
    den = D + py * Math.sin(p);
  return [(px * D) / den, (-py * Math.cos(p) * D) / den];
}
export interface FitResult {
  zoom: number;
  center: [number, number];
  fits: boolean;
  bearing: number;
  pitch: number;
}

export function fitStopCamera(points: [number, number][], vp: Viewport, o: Partial<FitOptions> = {}): FitResult {
  const opt = { ...FIT_DEFAULTS, ...o };
  if (!points.length) throw new Error('fitStopCamera: no points');
  const lat0 = points.reduce((s, p) => s + p[1], 0) / points.length,
    lon0 = points.reduce((s, p) => s + p[0], 0) / points.length;
  const mLon = M_PER_DEG * Math.cos(lat0 * RAD);
  // Local rotated metres for every point + arrow-sized halo + a minimum extent so a single side does not zoom to the maximum.
  const base = points.map(([lon, lat]) => rotate((lon - lon0) * mLon, (lat - lat0) * M_PER_DEG, opt.bearing));
  const pts: [number, number][] = [];
  const a = opt.arrowM,
    h = opt.minExtentM / 2;
  for (const [x, y] of base) {
    for (const [dx, dy] of [
      [a, 0],
      [-a, 0],
      [0, a],
      [0, -a],
    ] as const)
      pts.push([x + dx, y + dy]);
  }
  const cx0 = (Math.min(...base.map(b => b[0])) + Math.max(...base.map(b => b[0]))) / 2,
    cy0 = (Math.min(...base.map(b => b[1])) + Math.max(...base.map(b => b[1]))) / 2;
  for (const [dx, dy] of [
    [h, h],
    [-h, h],
    [h, -h],
    [-h, -h],
  ] as const)
    pts.push([cx0 + dx, cy0 + dy]);
  // `fill` = share of the (margin-reduced) band the intersection may occupy; <1 leaves breathing room like the prototype's wide surroundings, independent of screen size.
  const hv = vp.h - vp.top - vp.bottom,
    halfW = (vp.w / 2 - opt.marginX) * opt.fill,
    yMin = (-hv / 2 + opt.marginTop) * opt.fill,
    yMax = (hv / 2 - opt.marginBottom) * opt.fill;
  // These projection terms are constant throughout all four fit passes.
  const D = (0.5 * vp.h) / Math.tan((opt.fov * RAD) / 2),
    sinPitch = Math.sin(opt.pitch * RAD),
    cosPitch = Math.cos(opt.pitch * RAD),
    metresPerPixel0 = mpp0(lat0);
  const project = (x: number, y: number, scale: number): [number, number] => {
    const px = x * scale,
      py = y * scale,
      den = D + py * sinPitch;
    return [(px * D) / den, (-py * cosPitch * D) / den];
  };
  let cx = cx0,
    cy = cy0;
  const fitsAt = (z: number) => {
    const s = 2 ** z / metresPerPixel0;
    for (const [x, y] of pts) {
      const px = (x - cx) * s,
        py = (y - cy) * s,
        den = D + py * sinPitch;
      const sx = (px * D) / den,
        sy = (-py * cosPitch * D) / den;
      if (!(Math.abs(sx) <= halfW && sy >= yMin && sy <= yMax)) return false;
    }
    return true;
  };
  let z = opt.minZoom;
  for (let pass = 0; pass < 4; pass++) {
    let lo = opt.minZoom - 1.5,
      hi = opt.maxZoom;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (fitsAt(mid)) lo = mid;
      else hi = mid;
    }
    z = lo;
    const s = 2 ** z / metresPerPixel0;
    const proj = pts.map(([x, y]) => project(x - cx, y - cy, s)),
      mx = (Math.min(...proj.map(p => p[0])) + Math.max(...proj.map(p => p[0]))) / 2;
    const my = (Math.min(...proj.map(p => p[1])) + Math.max(...proj.map(p => p[1]))) / 2;
    // move the camera so the projected bounding box is centred in the band (approximate inverse, iterated)
    cx += mx / s;
    cy -= my / (s * cosPitch * 0.9);
  }
  const fits = z >= opt.minZoom - 1e-6;
  z = Math.min(opt.maxZoom, Math.max(opt.minZoom, z));
  const [e, n] = unrotate(cx, cy, opt.bearing);
  return { zoom: z, center: [lon0 + e / mLon, lat0 + n / M_PER_DEG], fits, bearing: opt.bearing, pitch: opt.pitch };
}
