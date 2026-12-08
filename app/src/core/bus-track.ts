// The native bus overlay's payload (docs/native-map-spike.md, stage 5; Swift side: native/BusOverlay). JS sends each bus's path and its
// motion a few times a minute, not positions per frame: the overlay works out where every bus is on each display frame by itself.
//
// Two messages:
// - `paths`: polylines with cumulative metres, sent once (or when a path changes). Buses refer to them by id.
// - `tracks`: per bus, a motion track: knots (time, metres along the path, speed) joined by cubic Hermite curves. Times are milliseconds
//   after the message's `at`, on the DEVICE clock (Date.now()): JS converts from the feed's source clock before sending, so the native side
//   needs no clock sync. Past the last knot the bus holds where it is (the predictor's `held`); a `brk` index re-places the bus there
//   instead of gliding to it (the native side fades it out and in, as the View does after a correction too big to glide).
//
// Pure functions with no runtime imports: Node imports this file directly (scripts/perf/native-bound.mjs).
import type { BusPlan, Path } from './synthetic-fleet';

export const TRACK_VERSION = 1;

export interface TrackPath {
  id: string;
  lon: number[];
  lat: number[];
  /** `cum[i]`: metres along the path at vertex i (non-decreasing, starts at 0). */
  cum: number[];
}
export interface PathsMessage {
  v: typeof TRACK_VERSION;
  kind: 'paths';
  paths: TrackPath[];
}
/** How a bus is drawn beyond its colour: the next bus for the open stop, or one already past it (small and faint, as in the web layer). */
export type TrackRole = 'next' | 'passed';
export interface TrackBus {
  /** The vehicle key (`tpe:409-FY`). */
  id: string;
  /** A `TrackPath` id from a `paths` message. */
  path: string;
  /** `#rrggbb`: the livery or the palette colour. The native side greys it once `fixT` is over a minute old (bus-layer.ts STALE_S). */
  colour: string;
  /** Device-clock ms of the newest GPS report behind this track. */
  fixT: number;
  role?: TrackRole;
  /** The predictor's sideways offset from the path, east and north metres (Prediction.offset). Omitted: none. */
  off?: [number, number];
  /** Knot times, ms after the message's `at`, non-decreasing. */
  t: number[];
  /** Metres along the path at each knot. */
  s: number[];
  /** Speed along the path at each knot, m/s (ds/dt: the Hermite tangent). */
  v: number[];
  /** Knot indices the bus jumps to: no curve between knot i-1 and i, it holds at i-1 until `t[i]` and is re-placed there. */
  brk?: number[];
}
export interface TracksMessage {
  v: typeof TRACK_VERSION;
  kind: 'tracks';
  /** Device-clock ms the knot times count from. */
  at: number;
  /** Zoom bands (backends/gl-js/bus-bands.ts): below `min` no bus is drawn; below `mid` dots refresh on the far interval. Omitted: 12 and 15.5. */
  bands?: { min: number; mid: number };
  /** Every bus to draw. A bus missing from the next message fades out where it is. */
  buses: TrackBus[];
}

/** Where a track puts its bus at device time `tMs` (absolute, ms): metres along the path and speed. The Swift overlay ports this. */
export function trackAt(bus: Pick<TrackBus, 't' | 's' | 'v' | 'brk'>, at: number, tMs: number): { s: number; v: number } {
  const { t, s, v } = bus,
    n = t.length;
  if (!n) return { s: 0, v: 0 };
  const u = tMs - at;
  if (u <= t[0]!) return { s: s[0]!, v: 0 };
  if (u >= t[n - 1]!) return { s: s[n - 1]!, v: 0 };
  let lo = 0,
    hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t[mid]! <= u) lo = mid;
    else hi = mid;
  }
  if (bus.brk?.includes(hi)) return { s: s[lo]!, v: 0 };
  const h = (t[hi]! - t[lo]!) / 1000;
  if (!(h > 0)) return { s: s[hi]!, v: v[hi]! };
  const x = (u - t[lo]!) / 1000 / h,
    x2 = x * x,
    x3 = x2 * x,
    p0 = s[lo]!,
    p1 = s[hi]!,
    m0 = v[lo]! * h,
    m1 = v[hi]! * h;
  const pos = (2 * x3 - 3 * x2 + 1) * p0 + (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) * p1 + (x3 - x2) * m1;
  const der = (6 * x2 - 6 * x) * p0 + (3 * x2 - 4 * x + 1) * m0 + (-6 * x2 + 6 * x) * p1 + (3 * x2 - 2 * x) * m1;
  return { s: pos, v: der / h };
}

/**
 * The same motion with fewer knots: drops each knot the Hermite curve through its kept neighbours already draws, so a bus cruising or
 * dwelling costs two knots instead of one a second. A span is kept only if it stays within `tolM` metres of the original curve on a
 * `gridMs` grid and at every original knot (a Hermite span can overshoot between knots). The first and last knots, every break and the
 * knot before it are always kept, so no span crosses a break; breaks are re-indexed. Every backend draws `trackAt`'s curve.
 */
export function thinTrack(
  track: Pick<TrackBus, 't' | 's' | 'v' | 'brk'>,
  { tolM = 0.5, gridMs = 250 }: { tolM?: number; gridMs?: number } = {},
): Pick<TrackBus, 't' | 's' | 'v' | 'brk'> {
  const { t, s, v } = track,
    n = t.length;
  if (n <= 2) return track;
  const brk = track.brk ?? [];
  const forced = new Set<number>([0, n - 1]);
  for (const b of brk) {
    forced.add(b);
    if (b > 0) forced.add(b - 1);
  }
  const fits = (a: number, e: number): boolean => {
    const span = { t: [t[a]!, t[e]!], s: [s[a]!, s[e]!], v: [v[a]!, v[e]!] };
    const off = (u: number) => Math.abs(trackAt(span, 0, u).s - trackAt(track, 0, u).s) > tolM;
    for (let i = a + 1; i < e; i++) if (off(t[i]!)) return false;
    for (let u = t[a]! + gridMs; u < t[e]!; u += gridMs) if (off(u)) return false;
    return true;
  };
  const keep = [0];
  for (let a = 0; a < n - 1;) {
    let next = a + 1;
    while (!forced.has(next)) next++;
    // The longest span first (a cruise or a dwell: one check), else a binary search for the furthest end that fits. Only fitting spans
    // are kept, so a non-monotone case costs knots, never accuracy.
    let best: number;
    if (next > a + 1 && fits(a, next)) best = next;
    else {
      let lo = a + 1,
        hi = next - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (fits(a, mid)) lo = mid;
        else hi = mid - 1;
      }
      best = lo;
    }
    keep.push(best);
    a = best;
  }
  if (keep.length === n) return track;
  const out = { t: keep.map(i => t[i]!), s: keep.map(i => s[i]!), v: keep.map(i => v[i]!) };
  const kb = brk.map(b => keep.indexOf(b)).filter(i => i > 0);
  return kb.length ? { ...out, brk: kb } : out;
}

/** Rounds a knot for the wire: whole ms, centimetres, cm/s. */
const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * The knots of a synthetic bus (core/synthetic-fleet busPlan) between device times `fromMs` and `toMs`: exact, because each leg is a
 * quadratic speed-up, a straight cruise, a quadratic slow-down and a dwell, and a cubic Hermite through the ends of a quadratic is that
 * quadratic. With `loopMs` the bus starts the plan over every `loopMs`, `offsetMs` into it, as fleetRows drives it; each restart is a `brk`.
 * Times are ms after `at`.
 */
export function planTrack(
  plan: BusPlan,
  {
    startMs,
    at,
    fromMs,
    toMs,
    loopMs = 0,
    offsetMs = 0,
  }: { startMs: number; at: number; fromMs: number; toMs: number; loopMs?: number; offsetMs?: number },
): Pick<TrackBus, 't' | 's' | 'v' | 'brk'> {
  // One cycle's knots in plan time (ms from the plan's start).
  const cyc: { t: number; s: number; v: number }[] = [];
  for (const l of plan.legs) {
    const a = l.peak / l.tRamp;
    cyc.push({ t: l.t0, s: l.s0, v: 0 });
    cyc.push({ t: l.t0 + l.tRamp * 1000, s: l.s0 + 0.5 * a * l.tRamp * l.tRamp, v: l.peak });
    if (l.tCruise > 0) cyc.push({ t: l.t0 + (l.tRamp + l.tCruise) * 1000, s: l.s0 + l.d - 0.5 * a * l.tRamp * l.tRamp, v: l.peak });
    cyc.push({ t: l.t0 + l.tMove, s: l.s0 + l.d, v: 0 });
  }
  if (!cyc.length) cyc.push({ t: 0, s: plan.startS, v: 0 });
  const last = cyc[cyc.length - 1]!;
  if (loopMs > 0 && loopMs > last.t) cyc.push({ t: loopMs, s: last.s, v: 0 }); // the end-of-line dwell before starting over
  const base = startMs - offsetMs; // device time of plan time 0 in cycle 0
  const all: { t: number; s: number; v: number; brk: boolean }[] = [];
  if (loopMs > 0) {
    const k0 = Math.floor((fromMs - base) / loopMs) - 1,
      k1 = Math.floor((toMs - base) / loopMs) + 1;
    for (let k = k0; k <= k1; k++) cyc.forEach((c, i) => all.push({ t: base + k * loopMs + c.t, s: c.s, v: c.v, brk: i === 0 }));
  } else cyc.forEach(c => all.push({ t: base + c.t, s: c.s, v: c.v, brk: false }));
  // Keep the knot at or before `fromMs` through the first at or after `toMs`.
  let i0 = 0,
    i1 = all.length - 1;
  for (let i = 0; i < all.length; i++) if (all[i]!.t <= fromMs) i0 = i;
  for (let i = all.length - 1; i >= 0; i--) if (all[i]!.t >= toMs) i1 = i;
  const kept = all.slice(i0, i1 + 1);
  const out = { t: [] as number[], s: [] as number[], v: [] as number[], brk: [] as number[] };
  kept.forEach((k, i) => {
    out.t.push(Math.round(k.t - at));
    out.s.push(r2(k.s));
    out.v.push(r2(k.v));
    if (k.brk && i > 0) out.brk.push(i);
  });
  return out.brk.length ? out : { t: out.t, s: out.s, v: out.v };
}

/** A gap in a sampled track this much bigger than its speeds explain is a re-placement, not motion (the View's `snapM`). */
export const SNAP_M = 150;

/**
 * Knots from any position function, e.g. the predictor's `predict(vehicle, t)` converted to the device clock: sampled every `stepMs` from
 * `fromMs` until `toMs`, or until `at` returns null (past the prediction horizon: the bus holds at the last knot). A sample that goes
 * backwards, or jumps further than its speeds and `SNAP_M` allow, starts a `brk`. Times are ms after `msgAt`.
 */
export function sampleTrack(
  pos: (tMs: number) => { s: number; v: number } | null,
  { msgAt, fromMs, toMs, stepMs = 1000 }: { msgAt: number; fromMs: number; toMs: number; stepMs?: number },
): Pick<TrackBus, 't' | 's' | 'v' | 'brk'> | null {
  const out = { t: [] as number[], s: [] as number[], v: [] as number[], brk: [] as number[] };
  for (let tt = fromMs; tt <= toMs + 1e-6; tt += stepMs) {
    const p = pos(tt);
    if (!p) break;
    const n = out.t.length;
    if (n) {
      const ds = p.s - out.s[n - 1]!,
        reach = ((Math.max(out.v[n - 1]!, p.v, 0) * stepMs) / 1000) * 1.5 + SNAP_M;
      if (ds < -0.5 || ds > reach) out.brk.push(n);
    }
    out.t.push(Math.round(tt - msgAt));
    out.s.push(r2(p.s));
    out.v.push(r2(Math.max(0, p.v)));
  }
  if (!out.t.length) return null;
  return out.brk.length ? out : { t: out.t, s: out.s, v: out.v };
}

/** A synthetic-fleet path as a wire path. */
export const wirePath = (id: string, p: Path): TrackPath => ({
  id,
  lon: p.lon.map(x => Math.round(x * 1e6) / 1e6),
  lat: p.lat.map(x => Math.round(x * 1e6) / 1e6),
  cum: p.cum.map(r2),
});
