// Perf scenario builds (VITE_PERF_SCENARIO) only: pin the wall clock to a fixed day and hour (see core/perf-scenario pinnedOffset), so
// every run sees the same signal plans and service windows. Imported first by main.ts and the data worker, before anything reads Date.
// `realNow` stays the device's own clock: scenario markers use it, so the host can line them up with its trace.
import { pinnedOffset, PERF_CLOCK } from './core/perf-scenario';

export const realNow: () => number = Date.now.bind(Date);

if (import.meta.env.VITE_PERF_SCENARIO) {
  const R = Date,
    off = pinnedOffset(realNow(), PERF_CLOCK),
    now = () => realNow() + off;
  globalThis.Date = new Proxy(R, {
    construct: (t, a, nt) => Reflect.construct(t, a.length ? a : [now()], nt),
    apply: () => new R(now()).toString(),
    get: (t, k, r) => (k === 'now' ? now : Reflect.get(t, k, r)),
  });
}
