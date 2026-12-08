// Lane chevrons in the stop view: where they sit along each lane, how they fade, how big they are, and the lane samples the screen
// overlay interpolates. Pure: the overlay (backends/gl-js/chevron-overlay.ts) projects and draws, and allocates nothing per march frame.
import { metresToPx } from './theme';

export type LaneKind = 'in' | 'out';

/**
 * Chevron slots along one lane: writes (s metres from the stop, fade 0..1) pairs into `out` and returns how many.
 * 'out' lanes march away from the stop and 'in' lanes towards it (buses travel to the stop), so the same phase moves them opposite ways
 * along their polylines. Unselected lanes stand still, offset by half a spacing. Fade: along travel over `fadeLen`, and eased in and out
 * at both ends of the lane so a chevron never pops in or out as it marches.
 */
export function chevronSlots(
  len: number,
  spacing: number,
  phase: number,
  kind: LaneKind,
  sel: boolean,
  fadeLen: number,
  out: Float32Array,
): number {
  const D = Math.max(1, spacing),
    ph = sel ? ((phase % D) + D) % D : 0,
    start = (kind === 'out' ? ph : (D - ph) % D) + (sel ? 0 : D * 0.5);
  let n = 0;
  for (let s = start; s <= len - 2 && 2 * n + 1 < out.length; s += D) {
    const f = Math.max(0, 1 - s / fadeLen) ** 0.8,
      ease = Math.min(1, s / D, (len - s) / D);
    out[2 * n] = s;
    out[2 * n + 1] = f * ease;
    n++;
  }
  return n;
}

/** The chevron icon's size in CSS px of its own 32 px box: the zoom ramp the old symbol layer used (`icon-size`), times the tuned scale. */
export function chevronScale(zoom: number, chevSize: number): number {
  const z = Math.min(19, Math.max(15, zoom)),
    s = z <= 17 ? 0.35 + ((z - 15) / 2) * 0.2 : 0.55 + ((z - 17) / 2) * 0.55;
  return s * chevSize;
}

/**
 * One chevron's shape in metres at a zoom, from the icon the symbol layer drew (a 64 px canvas at pixel ratio 2: tip 6 px ahead of the
 * centre, wings 5 px behind and 9 px to either side, a 5.5 px white casing under a 3.5 px coloured stroke). The icon was pitched onto the
 * map, so its CSS px are map-plane px at the current zoom.
 */
export function chevronMetres(zoom: number, chevSize: number) {
  const m = chevronScale(zoom, chevSize) / metresToPx(1, zoom);
  return { tip: 6 * m, back: 5 * m, half: 9 * m, casing: 5.5 * m, stroke: 3.5 * m };
}

/** Opacity multiplier by zoom: the old layer ramped from `low` at zoom 15 to full at 19. */
export function zoomStrength(zoom: number, low: number): number {
  const t = Math.min(1, Math.max(0, (zoom - 15) / 4));
  return low + (1 - low) * t;
}

/** March speed: the tuned px/s on screen at this zoom, as metres per second along the lane. */
export function marchMetresPerSecond(pxPerS: number, zoom: number): number {
  return pxPerS / metresToPx(1, zoom);
}

const M_PER_DEG = 111195;

/** A lane resampled every `step` metres: positions and the unit-metre left normal (in degrees) at each sample. */
export interface LaneSamples {
  step: number;
  len: number;
  count: number;
  lon: Float64Array;
  lat: Float64Array;
  nLon: Float64Array;
  nLat: Float64Array;
}

/** Resample a [lon, lat] polyline (with cumulative metres `cum`) every `step` metres, ends included. */
export function densifyLane(coords: [number, number][], cum: number[], step: number): LaneSamples {
  const len = cum[cum.length - 1] ?? 0,
    count = Math.max(2, Math.ceil(len / step) + 1),
    lon = new Float64Array(count),
    lat = new Float64Array(count),
    nLon = new Float64Array(count),
    nLat = new Float64Array(count);
  let seg = 1;
  for (let i = 0; i < count; i++) {
    const s = Math.min(len, i * step);
    while (seg < cum.length - 1 && cum[seg]! < s) seg++;
    const a = coords[seg - 1]!,
      b = coords[seg]!,
      d = cum[seg]! - cum[seg - 1]!,
      t = d > 0 ? (s - cum[seg - 1]!) / d : 0;
    lon[i] = a[0] + (b[0] - a[0]) * t;
    lat[i] = a[1] + (b[1] - a[1]) * t;
    // Segment direction in metres, turned left: (-dy, dx).
    const k = Math.cos((a[1] * Math.PI) / 180),
      dx = (b[0] - a[0]) * k * M_PER_DEG,
      dy = (b[1] - a[1]) * M_PER_DEG,
      l = Math.hypot(dx, dy) || 1;
    nLon[i] = -dy / l / (k * M_PER_DEG);
    nLat[i] = dx / l / M_PER_DEG;
  }
  return { step, len, count, lon, lat, nLon, nLat };
}

/**
 * Linear interpolation, at `s` metres along a lane, of a value stored per sample of `lane` (a projected screen coordinate); NaN outside
 * the lane. Samples sit every `step` metres except the last, which sits at the lane's end.
 */
export function sampleAt(xs: Float32Array, lane: Pick<LaneSamples, 'step' | 'len' | 'count'>, s: number): number {
  if (!(s >= 0 && s <= lane.len)) return NaN;
  const i = Math.min(Math.floor(s / lane.step), lane.count - 2),
    s0 = i * lane.step,
    s1 = Math.min(lane.len, (i + 1) * lane.step),
    t = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
  return xs[i]! + (xs[i + 1]! - xs[i]!) * t;
}
