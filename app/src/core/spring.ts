// core/spring: the critically damped spring the sheets settle on (docs/motion.md). Closed form, so a settle needs no integration:
// x(t) = to + (A + B·t)·e^(−ωt), A = from − to, B = v0 + ωA. It never overshoots from rest; a fling's velocity carries over, and may
// carry it past a middle detent and back, but `clamp` stops it at an outer one (a sheet never bounces past full or its handle).

/** A spring by its response (s): the period of the undamped motion. ω = 2π / response. */
export interface Spring {
  response: number;
}
/** Every detent change of a sheet, and a stop opening. ~380 ms from rest. */
export const SHEET_SPRING: Spring = { response: 0.32 };
/** A sheet leaving the screen (a stop closing). ~260 ms from rest. */
export const EXIT_SPRING: Spring = { response: 0.22 };

/** Where the motion counts as arrived: slower than 10 px/s and within half a pixel, or 0.5% of the way on a long move (where the settle
 *  curve, ui/motion settleEase, ends too: so a camera eased on it over the same time arrives with the sheet). */
const REST_PX = 0.5,
  REST_SHARE = 0.005,
  REST_V = 10;
/** A settle never runs longer than this (ms), whatever the fling. */
export const SPRING_CAP_MS = 700;
/** The fastest fling a settle takes over (px/s). */
export const MAX_FLING = 4000;

export interface SpringRun {
  /** Position (px) at `ms` after the start, and whether it has come to rest there. */
  at(ms: number): { x: number; done: boolean };
  /** How long it takes to come to rest (ms), at most SPRING_CAP_MS. */
  readonly ms: number;
}

/**
 * A settle from `from` to `to` (px) starting at `v0` px/s (the finger's release speed, positive toward larger x). `clamp`: stop at `to`
 * the moment it gets there, rather than pass it.
 */
export function springRun(from: number, to: number, v0: number, s: Spring, clamp = false): SpringRun {
  const w = (2 * Math.PI) / s.response;
  const v = Math.max(-MAX_FLING, Math.min(MAX_FLING, v0));
  const A = from - to,
    B = v + w * A;
  const pos = (t: number) => to + (A + B * t) * Math.exp(-w * t);
  const vel = (t: number) => (B - w * (A + B * t)) * Math.exp(-w * t);
  const crossed = (t: number) => A !== 0 && Math.sign(pos(t) - to) !== Math.sign(A) && pos(t) !== to;
  // When it comes to rest: step forward in 4 ms until within the rest bounds (and, clamped, until it reaches `to`).
  const near = Math.max(REST_PX, REST_SHARE * Math.abs(A));
  let end = 0;
  if (A !== 0 || v !== 0) {
    end = SPRING_CAP_MS;
    for (let ms = 4; ms <= SPRING_CAP_MS; ms += 4) {
      const t = ms / 1000;
      if ((clamp && crossed(t)) || (Math.abs(pos(t) - to) < near && Math.abs(vel(t)) < Math.max(REST_V, w * near))) {
        end = ms;
        break;
      }
    }
  }
  return {
    ms: end,
    at(ms: number) {
      if (ms >= end) return { x: to, done: true };
      const x = pos(ms / 1000);
      if (clamp && crossed(ms / 1000)) return { x: to, done: true };
      return { x, done: false };
    },
  };
}

/** The settle curve as cubic-bezier control points: critically damped, no overshoot. The map camera uses it on every backend. */
export const SETTLE_BEZIER = [0.25, 0.26, 0.12, 1] as const;

const W = 7.43; // ωT of the critically damped settle, normalised to reach 1 at the end of its window
const NORM = 1 - (1 + W) * Math.exp(-W);
/** The settle curve, exact: a critically damped spring over [0, 1] (what --ease-settle's linear() samples). */
export function settleEase(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return (1 - (1 + W * u) * Math.exp(-W * u)) / NORM;
}

/**
 * The map camera's durations (ms), on the settle curve (GL JS easing settleEase, iOS the same bezier): a nudge (north up, a stop's anchor
 * moving), a standard move (a route fit, ◎, a reveal), a far flight (the launch centring, a ride's first flight). A move paired with a
 * sheet takes the sheet spring's own length instead (ui/controller settle).
 */
export const CAMERA_MS = { nudge: 260, standard: 400, far: 800 } as const;
