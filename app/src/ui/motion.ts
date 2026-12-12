// ui/motion: the motion tokens for script-driven motion, the same values as style.css's --dur-* and --ease-* (docs/motion.md).
// An exit is one duration step shorter than its enter. Reduced motion is read live, when a motion starts, never cached at startup.

/** Durations (ms): xs state changes and crossfades, s small exits, m standard exits and small enters, l standard enters. */
export const DUR = { xs: 120, s: 180, m: 260, l: 360 } as const;
/** Every duration under reduced motion: what would have moved fades in this instead. */
export const REDUCED_MS = DUR.xs;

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

let mq: MediaQueryList | null = null;
/** Reduced motion now (the system setting, or the Android shell's animator scale 0 as `html.reduce-motion`). Read it as a motion starts. */
export function reduced(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion')) return true;
  if (typeof matchMedia !== 'function') return false;
  mq ??= matchMedia('(prefers-reduced-motion: reduce)');
  return mq.matches;
}
