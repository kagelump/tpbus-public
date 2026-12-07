import type { Camera } from './scene';

export const RIDE = {
  zoom: 17.5,
  /** The range a pinch can take the ride to: out to a neighbourhood overview, in to the street. */
  minZoom: 14,
  maxZoom: 19,

  flightMs: 900,
  look: { holdMs: 2500, returnMs: 450 },
};

/** Signed shortest turn from `a` to `b`, in degrees [-180, 180). */
export function turn(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}
const norm = (d: number) => ((d % 360) + 360) % 360;

/** A camera step smaller than this many screen pixels (or `minTurnDeg`) is not applied: the map would repaint for nothing visible. */
export const RIDE_MIN_STEP = { px: 0.35, turnDeg: 0.05 };

/**
 * Whether `next` is worth applying over the last applied camera. A bus at 5 m/s moves about 6 px a second at the ride zoom, so applying
 * every display frame repainted the whole pitched map for a tenth of a pixel; this lets the step rate follow the bus's screen speed.
 */
export function rideCameraMoved(last: Camera | null, next: Camera, min: { px: number; turnDeg: number } = RIDE_MIN_STEP): boolean {
  if (!last) return true;
  if (last.zoom !== next.zoom || last.pitch !== next.pitch) return true;
  if (Math.abs(turn(last.bearing, next.bearing)) >= min.turnDeg) return true;
  const lat = (next.center[1] * Math.PI) / 180,
    dx = (next.center[0] - last.center[0]) * 111320 * Math.cos(lat),
    dy = (next.center[1] - last.center[1]) * 110540,
    metresPerPx = (156543.03392 * Math.cos(lat)) / 2 ** next.zoom;
  return Math.hypot(dx, dy) / metresPerPx >= min.px;
}

/** A camera `k` (0..1, already eased) of the way from `a` to `b`, turning the short way round. */
export function blendCamera(a: Camera, b: Camera, k: number): Camera {
  const t = Math.max(0, Math.min(1, k));
  return {
    center: [a.center[0] + (b.center[0] - a.center[0]) * t, a.center[1] + (b.center[1] - a.center[1]) * t],
    zoom: a.zoom + (b.zoom - a.zoom) * t,
    pitch: a.pitch + (b.pitch - a.pitch) * t,
    bearing: norm(a.bearing + turn(a.bearing, b.bearing) * t),
  };
}

/** A flight's easing (the entry flight by default): fast out of where it starts, settling onto the bus. */
export const flightEase = (elapsedMs: number, ms = RIDE.flightMs) => {
  const k = Math.max(0, Math.min(1, elapsedMs / ms));
  return 1 - (1 - k) ** 3;
};

/** The ride's zoom offset for a map zoom, clamped to the ride's zoom range. */
export const rideZoomOffset = (zoom: number) => Math.max(RIDE.minZoom, Math.min(RIDE.maxZoom, zoom)) - RIDE.zoom;
/** Whether the user has zoomed the ride away from its own zoom: it stays there until the follow button takes the ride back to it. */
export const rideZoomed = (zoomOffset: number) => Math.abs(zoomOffset) >= 0.05;

/** What `SmoothPath` needs from a route shape: its length and a point at a distance along it, in a local metre frame. */
export interface PathSource {
  readonly length: number;
  pointAt(s: number): { x: number; y: number };
}

/**
 * A route shape smoothed for the follow view: sampled every `stepM` and averaged over `windowM` along the route, so a line learned from
 * noisy GPS (it weaves across the lanes) reads as one clean path at street scale. Corners are cut by a few metres at most. The followed bus
 * is pinned to this path, so the bus and the highlighted road always agree. Distances along it are the shape's own `s`.
 */
export class SmoothPath {
  readonly length: number;
  private xs: Float64Array;
  private ys: Float64Array;
  constructor(
    src: PathSource,
    readonly stepM = 5,
    windowM = 40,
  ) {
    this.length = src.length;
    const n = Math.max(2, Math.floor(src.length / stepM) + 1),
      raw = Array.from({ length: n }, (_, i) => src.pointAt(Math.min(src.length, i * stepM))),
      half = Math.max(0, Math.round(windowM / stepM / 2));
    // prefix sums: each sample averages its neighbours within the window, shrinking the window at the route's ends so they stay put
    const px = new Float64Array(n + 1),
      py = new Float64Array(n + 1);
    raw.forEach((p, i) => {
      px[i + 1] = px[i]! + p.x;
      py[i + 1] = py[i]! + p.y;
    });
    this.xs = new Float64Array(n);
    this.ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const h = Math.min(half, i, n - 1 - i),
        a = i - h,
        b = i + h + 1;
      this.xs[i] = (px[b]! - px[a]!) / (b - a);
      this.ys[i] = (py[b]! - py[a]!) / (b - a);
    }
  }
  private at(s: number): { x: number; y: number } {
    const f = Math.max(0, Math.min(this.xs.length - 1, s / this.stepM)),
      i = Math.min(this.xs.length - 2, Math.floor(f)),
      u = f - i;
    return { x: this.xs[i]! + (this.xs[i + 1]! - this.xs[i]!) * u, y: this.ys[i]! + (this.ys[i + 1]! - this.ys[i]!) * u };
  }
  /** Position (local metres) and compass heading at `s`; the heading is the chord over +-10 m. */
  pointAt(s: number): { x: number; y: number; heading: number } {
    const p = this.at(s);
    return { ...p, heading: this.chordHeading(s, 10) };
  }
  chordHeading(s: number, half: number): number {
    const a = this.at(Math.max(0, s - half)),
      b = this.at(Math.min(this.length, s + half));
    return ((Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI + 360) % 360;
  }
  /** The path between two distances, as local-metre points every `stepM`, ends included. */
  between(from: number, to: number): { x: number; y: number }[] {
    const a = Math.max(0, from),
      b = Math.min(this.length, to);
    if (!(a < b)) return [];
    const out = [this.at(a)];
    for (let k = Math.floor(a / this.stepM) + 1; k * this.stepM < b; k++) out.push({ x: this.xs[k]!, y: this.ys[k]! });
    out.push(this.at(b));
    return out;
  }
}

/** Banner distance in the app's next-bus style: "300 m" (rounded to 100 m) under 950 m, then "1.2 km". */
export function rideDistanceText(m: number): string {
  return m < 950 ? `${Math.max(100, Math.round(m / 100) * 100)} m` : `${(m / 1000).toFixed(1)} km`;
}
