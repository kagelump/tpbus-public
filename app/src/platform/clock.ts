// Live Clock and Scheduler. Globals are read at call time, not bound at import: perf-clock.ts patches `Date` and tests install fake
// timers after modules load.
import type { Cancel, Clock, Scheduler } from '../ports';
import { clampTimerMs } from '../core/transport';

export const liveClock: Clock = { now: () => Date.now() };

const FRAME_FALLBACK_MS = 16;

export const liveScheduler: Scheduler = {
  after(ms: number, fn: () => void): Cancel {
    const t = setTimeout(fn, clampTimerMs(ms)); // setTimeout fires at once past 2^31-1 ms
    return () => clearTimeout(t);
  },
  frame(fn: (t: number) => void): Cancel {
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(fn);
      return () => cancelAnimationFrame(id);
    }
    // A worker or Node has no frames: approximate one.
    const t = setTimeout(() => fn(typeof performance !== 'undefined' ? performance.now() : Date.now()), FRAME_FALLBACK_MS);
    return () => clearTimeout(t);
  },
};
