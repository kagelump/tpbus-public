// The GL JS map's fleet motion: where each of the renderer contract's vehicle tracks puts its bus at a moment, as the native renderers place
// it. A TypeScript port of Android's FleetStore motion (renderer/FleetStore.kt, itself the port of iOS BusOverlay/BusTrack.swift): the
// same Hermite sampling, break handling and correction constants, so web, iOS and Android draw a bus at the same place from the same
// track (contract §7). Pure: GL's bus layer (backends/gl-js/bus-layer.ts) steps it on its own clock and draws what it returns, and
// GlJsRenderer answers its framing watches from `trackPosition`.
//
// Differences from the native store, each the contract's web rule: a bus whose track is no longer valid fades out over
// `HIDE_FADE_MS` (the web map's View fade, VIEW.hideFadeMs) instead of vanishing; a vehicle left out of a push fades out over `FADE_MS`
// where it was last placed, as on native.
import type { LonLat, MotionKnot, MotionPath, VehicleTrack } from '../renderer-api';

/** A bus fades in when it enters and out when it leaves, over this long (BusSmoothing.fadeMs, Android FleetStore). */
export const FADE_MS = 600;
/** A bus past its track's `validUntilEpochMs` fades out this fast (the web View's VIEW.hideFadeMs). */
export const HIDE_FADE_MS = 250;
/** A correction this large is not glided: the bus is placed again and fades in there. */
export const SNAP_DISTANCE_M = 150;
/** How fast a small correction closes (the exponential's time constant, ms). */
const CORRECTION_TAU_MS = 1500;
/** A gap longer than this between two steps (a hidden page, a paused layer) re-places every bus instead of gliding. */
const MAX_STEP_GAP_MS = 2000;
const METRES_PER_DEGREE = 111_320;

/** A track as the renderer committed it: with its path when it is route-matched (validated: a matched track always has one). */
export interface FleetTrack {
  track: VehicleTrack;
  path: MotionPath | null;
}

/** A bus where this step puts it. `s`: metres along its path (null for a point track); `fade` 0..1. */
export interface MovedVehicle {
  track: VehicleTrack;
  lon: number;
  lat: number;
  headingDeg: number;
  s: number | null;
  fade: number;
}

export interface MotionSample {
  distance: number;
  speed: number;
  /** How many breaks the sample is past: a new epoch is a re-placed bus (a jump the curve does not draw). */
  epoch: number;
}

/** Where knots put a bus at `at` (epoch ms): the Hermite curve through them, held at a break (FleetStore.kt `sampleMotion`). */
export function sampleMotion(knots: readonly MotionKnot[], at: number): MotionSample {
  const first = knots[0]!,
    last = knots[knots.length - 1]!;
  const breaks = (to: number) => {
    let n = 0;
    for (let i = 0; i <= to; i++) if (knots[i]!.breakBefore) n++;
    return n;
  };
  if (at <= first.atEpochMs) return { distance: first.distanceMetres, speed: 0, epoch: 0 };
  if (at >= last.atEpochMs) return { distance: last.distanceMetres, speed: 0, epoch: breaks(knots.length - 1) };
  let lo = 0,
    hi = knots.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (knots[mid]!.atEpochMs <= at) lo = mid;
    else hi = mid;
  }
  const epoch = breaks(lo),
    a = knots[lo]!,
    b = knots[hi]!;
  if (b.breakBefore) return { distance: a.distanceMetres, speed: 0, epoch };
  const h = (b.atEpochMs - a.atEpochMs) / 1000;
  if (!(h > 0)) return { distance: b.distanceMetres, speed: b.speedMetresPerSecond, epoch };
  const x = (at - a.atEpochMs) / (b.atEpochMs - a.atEpochMs),
    x2 = x * x,
    x3 = x2 * x,
    m0 = a.speedMetresPerSecond * h,
    m1 = b.speedMetresPerSecond * h;
  return {
    distance: (2 * x3 - 3 * x2 + 1) * a.distanceMetres + (x3 - 2 * x2 + x) * m0 + (-2 * x3 + 3 * x2) * b.distanceMetres + (x3 - x2) * m1,
    speed:
      ((6 * x2 - 6 * x) * a.distanceMetres + (3 * x2 - 4 * x + 1) * m0 + (-6 * x2 + 6 * x) * b.distanceMetres + (3 * x2 - 2 * x) * m1) / h,
    epoch,
  };
}

/** The point `distance` metres along a path, and the heading of the segment it is on (degrees clockwise from north). */
export function pathPoint(path: Pick<MotionPath, 'points' | 'cumulativeMetres'>, distance: number): { at: LonLat; headingDeg: number } {
  const m = path.cumulativeMetres,
    p = path.points;
  const s = Math.min(m[m.length - 1]!, Math.max(m[0]!, distance));
  let lo = 0,
    hi = p.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (m[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const a = p[lo]!,
    b = p[hi]!,
    len = m[hi]! - m[lo]!,
    t = len > 0 ? (s - m[lo]!) / len : 0,
    x = b[0] - a[0],
    y = b[1] - a[1];
  const headingDeg = ((Math.atan2(x * Math.cos((a[1] * Math.PI) / 180), y) * 180) / Math.PI + 360) % 360;
  return { at: [a[0] + x * t, a[1] + y * t], headingDeg };
}

/** A point moved `east` and `north` metres (a convoy's sideways offset, `RouteMatchedMotion.offsetMetres`). */
export function offsetPoint([lon, lat]: LonLat, east: number, north: number): LonLat {
  const k = Math.max(1e-6, Math.cos((lat * Math.PI) / 180));
  return [
    ((((lon + east / (METRES_PER_DEGREE * k)) % 360) + 540) % 360) - 180,
    Math.min(90, Math.max(-90, lat + north / METRES_PER_DEGREE)),
  ];
}

/** Where a track's curve puts its bus at `at`, with no smoothing: the framing watches' answer (GlJsRenderer). Null for a missing path. */
export function trackPosition(t: FleetTrack, at: number): LonLat | null {
  const tr = t.track;
  if ('pointPosition' in tr) return [tr.pointPosition.coordinate[0], tr.pointPosition.coordinate[1]];
  if (!t.path || !tr.knots.length) return null;
  const p = pathPoint(t.path, sampleMotion(tr.knots, at).distance).at;
  return tr.offsetMetres ? offsetPoint(p, tr.offsetMetres[0], tr.offsetMetres[1]) : p;
}

/** The correction smoother (FleetStore.kt `MotionSmoother`): glides small corrections, snaps large ones with a fade, never runs backwards. */
export class MotionSmoother {
  fade = 0;
  settling = false;
  private distance: number | null = null;
  private epoch: number | null = null;
  reanchor(): void {
    this.distance = null;
    this.epoch = null;
    this.settling = false;
  }
  newTrack(): void {
    this.epoch = null;
  }
  /** Fades out by `dt` over `ms`; false once gone. */
  leave(dt: number, ms = FADE_MS): boolean {
    this.fade = Math.max(0, this.fade - dt / ms);
    return this.fade > 0;
  }
  step(s: MotionSample, dt: number): number {
    this.fade = Math.min(1, this.fade + dt / FADE_MS);
    const d = this.distance;
    const replaced = this.epoch !== null && this.epoch !== s.epoch;
    this.epoch = s.epoch;
    let next: number;
    if (d === null || Math.abs(d - s.distance) > SNAP_DISTANCE_M || replaced) {
      if (d !== null) this.fade = 0;
      next = s.distance;
    } else {
      const carried = Math.min(s.distance, d + (s.speed * dt) / 1000);
      const corrected = s.distance + (carried - s.distance) * Math.exp(-dt / CORRECTION_TAU_MS);
      // Negative tangent noise must not make a continuous correction run backwards.
      next = Math.min(Math.max(d, corrected), d + (Math.max(0, s.speed + 12) * dt) / 1000);
    }
    this.distance = next;
    this.settling = s.distance - next > 0.05;
    return next;
  }
}

interface Active {
  fleet: FleetTrack;
  smoother: MotionSmoother;
  /** Dropped from the last push (fades out over FADE_MS), or past its validity (over HIDE_FADE_MS). */
  leaving: false | 'dropped' | 'expired';
  displayed: { at: LonLat; headingDeg: number; s: number | null } | null;
  /** When its knots stop moving (null: never moves, a point track). */
  motionEnd: number | null;
}

function motionEnd(tr: VehicleTrack): number | null {
  if (!('knots' in tr) || tr.knots.length < 2) return null;
  const first = tr.knots[0]!.distanceMetres;
  return tr.knots.some(k => k.distanceMetres !== first || k.speedMetresPerSecond !== 0) ? tr.knots[tr.knots.length - 1]!.atEpochMs : null;
}

const pathId = (t: VehicleTrack) => ('pathRef' in t ? t.pathRef.id : null);

/** The fleet's buses between pushes (FleetStore.kt's track side; the renderer keeps the paths). */
export class FleetMotion {
  private active = new Map<string, Active>();
  private sampledAt: number | null = null;

  /** A full replacement snapshot: new buses fade in, missing ones fade out where they are, the rest glide onto their new tracks. */
  commit(fleet: readonly FleetTrack[]): void {
    const incoming = new Set(fleet.map(f => f.track.id));
    for (const a of this.active.values()) if (!incoming.has(a.fleet.track.id) && !a.leaving) a.leaving = 'dropped';
    for (const f of fleet) {
      const old = this.active.get(f.track.id);
      if (!old) {
        this.active.set(f.track.id, {
          fleet: f,
          smoother: new MotionSmoother(),
          leaving: false,
          displayed: null,
          motionEnd: motionEnd(f.track),
        });
        continue;
      }
      if (f.track.correction === 'snap' || pathId(old.fleet.track) !== pathId(f.track)) old.smoother.reanchor();
      old.smoother.newTrack();
      old.leaving = false;
      old.fleet = f;
      old.motionEnd = motionEnd(f.track);
    }
  }

  /** Forget every bus at once (the fleet layer was cleared). */
  clear(): void {
    this.active.clear();
    this.sampledAt = null;
  }

  /** Re-place every bus on its track without gliding (a long pause: the page was hidden or the layer paused). */
  reanchor(): void {
    this.sampledAt = null;
    for (const a of this.active.values()) a.smoother.reanchor();
  }

  get size(): number {
    return this.active.size;
  }

  /** Whether a step at `now` would draw something different from the last one: a bus moving, fading or settling. */
  animating(now: number): boolean {
    for (const a of this.active.values()) {
      if (a.leaving || a.smoother.fade < 1 || a.smoother.settling) return true;
      if (a.fleet.track.validUntilEpochMs <= now) return true;
      if (a.motionEnd !== null && a.motionEnd > now) return true;
    }
    return false;
  }

  /** Every bus at `now` (epoch ms on the tracks' clock), in id order (stable draw order). */
  step(now: number): MovedVehicle[] {
    let dt = this.sampledAt === null ? 0 : now - this.sampledAt;
    if (dt < 0 || dt > MAX_STEP_GAP_MS) {
      this.reanchor();
      dt = 0;
    }
    this.sampledAt = now;
    const out: MovedVehicle[] = [];
    for (const [id, a] of this.active) {
      const tr = a.fleet.track;
      if (!a.leaving && tr.validUntilEpochMs <= now) a.leaving = 'expired';
      if (a.leaving) {
        if (!a.smoother.leave(dt, a.leaving === 'expired' ? HIDE_FADE_MS : FADE_MS) || !a.displayed) {
          this.active.delete(id);
          continue;
        }
      } else if ('pointPosition' in tr) {
        a.smoother.step({ distance: 0, speed: 0, epoch: 0 }, dt);
        const c = tr.pointPosition.coordinate;
        a.displayed = { at: [c[0], c[1]], headingDeg: tr.pointPosition.headingDeg ?? a.displayed?.headingDeg ?? 0, s: null };
      } else if (a.fleet.path) {
        const s = a.smoother.step(sampleMotion(tr.knots, now), dt),
          p = pathPoint(a.fleet.path, s);
        a.displayed = {
          at: tr.offsetMetres ? offsetPoint(p.at, tr.offsetMetres[0], tr.offsetMetres[1]) : p.at,
          headingDeg: p.headingDeg,
          s,
        };
      }
      const d = a.displayed;
      if (!d) continue;
      out.push({ track: tr, lon: d.at[0], lat: d.at[1], headingDeg: d.headingDeg, s: d.s, fade: a.smoother.fade });
    }
    return out.sort((x, y) => (x.track.id < y.track.id ? -1 : x.track.id > y.track.id ? 1 : 0));
  }
}
