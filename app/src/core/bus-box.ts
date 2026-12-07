// A bus as a few stacked boxes for the canvas overlay, and their projection to screen faces. Pure: the projector is passed in.
// The shape is the old fill-extrusion bus (removed in 2904afa): dark skirt, coloured body, livery stripe, window band, windscreen and
// a roof unit, 12 m x 2.55 m.
import type { ProjectAlt } from './prism';

export type BusPaint = 'body' | 'skirt' | 'stripe' | 'glass' | 'roof';
/** One box in the bus's own frame: forward f0..f1 and half-width hw (metres), from base b to top h (metres above the road). */
export interface BusPart {
  f0: number;
  f1: number;
  hw: number;
  b: number;
  h: number;
  paint: BusPaint;
}
export const BUS_LEN_M = 12,
  BUS_WIDTH_M = 2.55,
  BUS_HEIGHT_M = 3.45;

/** The parts, bottom to top and inner to outer, so drawing them in order paints each over what it sits on. `s` scales everything.
 *  Cached (a frame asks for the same scale for every bus that has faded in); treat the result as read-only. */
const partsCache = new Map<string, BusPart[]>();
export function busParts(s: number, stripe: boolean): BusPart[] {
  const key = `${s}|${stripe}`;
  let parts = partsCache.get(key);
  if (!parts) {
    if (partsCache.size > 64) partsCache.clear();
    parts = makeParts(s, stripe);
    partsCache.set(key, parts);
  }
  return parts;
}
function makeParts(s: number, stripe: boolean): BusPart[] {
  const L = (BUS_LEN_M * s) / 2,
    W = (BUS_WIDTH_M * s) / 2;
  return [
    { f0: -L + 0.8 * s, f1: L - 0.8 * s, hw: W - 0.1 * s, b: 0.3 * s, h: 1 * s, paint: 'skirt' },
    { f0: -L, f1: L, hw: W, b: 1 * s, h: 3.2 * s, paint: 'body' },
    ...(stripe ? [{ f0: -L + 0.2 * s, f1: L - 0.2 * s, hw: W + 0.03 * s, b: 1.2 * s, h: 1.7 * s, paint: 'stripe' as const }] : []),
    { f0: -L + 0.4 * s, f1: L - 0.3 * s, hw: W + 0.04 * s, b: 1.75 * s, h: 2.65 * s, paint: 'glass' },
    { f0: L - 0.55 * s, f1: L + 0.03 * s, hw: W + 0.04 * s, b: 1.3 * s, h: 2.9 * s, paint: 'glass' },
    { f0: -L + 1.2 * s, f1: 0.2 * s, hw: W * 0.55, b: 3.2 * s, h: 3.45 * s, paint: 'roof' },
  ];
}

const M_PER_DEG = 111195;
/** The part's footprint as lon/lat corners, counter-clockwise seen from above: rear-right, front-right, front-left, rear-left. */
export function partCorners(lon: number, lat: number, headingDeg: number, p: BusPart): [number, number][] {
  const a = (headingDeg * Math.PI) / 180,
    fx = Math.sin(a), // forward, east and north components
    fy = Math.cos(a),
    rx = Math.cos(a), // right
    ry = -Math.sin(a),
    kx = 1 / (M_PER_DEG * Math.cos((lat * Math.PI) / 180)),
    ky = 1 / M_PER_DEG,
    c = (f: number, w: number): [number, number] => [lon + (fx * f + rx * w) * kx, lat + (fy * f + ry * w) * ky];
  return [c(p.f0, p.hw), c(p.f1, p.hw), c(p.f1, -p.hw), c(p.f0, -p.hw)];
}

/** A visible face on screen: flat [x, y, ...] polygon and a brightness factor (1 = unshaded). */
export interface BusFace {
  xy: number[];
  shade: number;
  paint: BusPaint;
}

const area = (xy: number[]) => {
  let a = 0;
  for (let i = 0; i < xy.length; i += 2) {
    const j = (i + 2) % xy.length;
    a += xy[i]! * xy[j + 1]! - xy[j]! * xy[i + 1]!;
  }
  return a;
};

/**
 * The faces of one part a camera can see: its roof, and the sides that face the camera. With the footprint counter-clockwise seen
 * from above, a side quad (bottom a, bottom b, top b, top a) seen from outside winds the same way as the roof seen from above, so a
 * side is visible exactly when its screen winding matches the roof's. Sides are shaded by how much they face a light from the
 * north-west; the roof is brightest. Null if a corner is behind the camera.
 */
export function partFaces(
  corners: [number, number][],
  p: BusPart,
  headingDeg: number,
  project: ProjectAlt,
  mapBearingDeg = 0,
): BusFace[] | null {
  const lo: number[] = [],
    hi: number[] = [],
    pt: [number, number, number] = [0, 0, 0];
  for (const [lon, lat] of corners) {
    if (!project(lon, lat, p.b, pt)) return null;
    lo.push(pt[0], pt[1]);
    if (!project(lon, lat, p.h, pt)) return null;
    hi.push(pt[0], pt[1]);
  }
  const roofSign = Math.sign(area(hi)),
    out: BusFace[] = [];
  // Outward normal of side i (corner i -> i+1), as a compass bearing: right side, front, left side, rear.
  const normal = [90, 0, -90, 180];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4,
      quad = [lo[2 * i]!, lo[2 * i + 1]!, lo[2 * j]!, lo[2 * j + 1]!, hi[2 * j]!, hi[2 * j + 1]!, hi[2 * i]!, hi[2 * i + 1]!];
    if (Math.sign(area(quad)) !== roofSign || roofSign === 0) continue;
    // Light from the screen's upper left, so shading stays readable whichever way the map is turned.
    const toLight = ((headingDeg + normal[i]! - (mapBearingDeg - 45)) * Math.PI) / 180;
    out.push({ xy: quad, shade: 0.72 + 0.2 * Math.cos(toLight), paint: p.paint });
  }
  out.push({ xy: hi, shade: 1.08, paint: p.paint });
  return out;
}

/** `hex` (#rrggbb) scaled by `f`, clamped; cached, since a frame asks for the same few colours many times. */
/** The grey a bus box falls back to for a malformed colour; tests/tokens.test.ts pins it to TOKENS.bus.staleGreyHex. */
export const BUS_BOX_FALLBACK_HEX = '#8d939b';
const shadeCache = new Map<string, string>();
export function shadeHex(hex: string, f: number): string {
  const q = Math.round(f * 50) / 50,
    key = hex + q;
  let s = shadeCache.get(key);
  if (s === undefined) {
    const n = parseInt(/^#[0-9a-f]{6}$/i.test(hex) ? hex.slice(1) : BUS_BOX_FALLBACK_HEX.slice(1), 16),
      ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * q))),
      r = ch((n >> 16) & 255),
      g = ch((n >> 8) & 255),
      b = ch(n & 255);
    s = `rgb(${r},${g},${b})`;
    if (shadeCache.size > 512) shadeCache.clear();
    shadeCache.set(key, s);
  }
  return s;
}

/**
 * A flat bus (the low-power ride, docs/low-power-ride-design.md): its footprint on the road, `s` times life size, as four ground corners
 * (rear, front, front, rear, as `partCorners` orders them), and the front `frontM` metres of it, which is drawn as
 * the windscreen so the direction of travel reads at a glance. Projected, it lies on the road at any pitch.
 */
export function busFootprint(
  lon: number,
  lat: number,
  headingDeg: number,
  s: number,
  frontM = 2,
): { body: [number, number][]; front: [number, number][] } {
  const L = (BUS_LEN_M * s) / 2,
    hw = (BUS_WIDTH_M * s) / 2,
    part = (f0: number, f1: number, w: number): BusPart => ({ f0, f1, hw: w, b: 0, h: 0, paint: 'body' });
  return {
    body: partCorners(lon, lat, headingDeg, part(-L, L, hw)),
    front: partCorners(lon, lat, headingDeg, part(L - frontM * s, L - 0.4 * s, hw * 0.75)),
  };
}
