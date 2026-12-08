// The page's clock during `?replay=` (Phase 4 step 4.7; dev and test builds only, src/app/dev-data.ts): `Date` reads the session's time,
// starting at its first moment and running at `speed`× real time, and at a speed other than 1 the page's timers (`setTimeout`,
// `setInterval`) wait 1/speed as long, so the pollers' cadence keeps step with the clock. The app reads time through `Date` (liveClock,
// the fleet, the providers), so the whole page, and the data core running beside it, sees one session timeline.
//
// What it does not change: frames (`requestAnimationFrame`) and `performance.now()` stay real, so animations and the timing log run at
// real speed. Code that read `Date` before the replay started keeps what it read. A headless test drives a VirtualClock instead.
export interface ReplayClock {
  readonly startMs: number;
  readonly speed: number;
  /** The session time now. */
  now(): number;
  /** Put the page's own `Date` and timers back. */
  uninstall(): void;
}

/** The fastest and slowest replay speeds: past ×100 a 15 s poll is under 150 ms and the page spends its time polling. */
export const REPLAY_SPEED_MIN = 0.1;
export const REPLAY_SPEED_MAX = 100;

type Timers = Pick<typeof globalThis, 'Date' | 'setTimeout' | 'setInterval'>;

export function installReplayClock(startMs: number, speed: number, g: Timers = globalThis): ReplayClock {
  if (!(speed >= REPLAY_SPEED_MIN && speed <= REPLAY_SPEED_MAX))
    throw new Error(`replay speed ${speed} is outside ${REPLAY_SPEED_MIN}–${REPLAY_SPEED_MAX}`);
  const RealDate = g.Date,
    realSetTimeout = g.setTimeout,
    realSetInterval = g.setInterval,
    realNow = RealDate.now.bind(RealDate),
    real0 = realNow();
  const now = () => startMs + Math.floor((realNow() - real0) * speed);
  g.Date = new Proxy(RealDate, {
    construct: (t, a, nt) => Reflect.construct(t, a.length ? a : [now()], nt),
    apply: () => new RealDate(now()).toString(),
    get: (t, k, r) => (k === 'now' ? now : Reflect.get(t, k, r)),
  });
  if (speed !== 1) {
    const scaled = (ms: unknown) => Math.max(0, Number(ms) || 0) / speed;
    g.setTimeout = ((fn: TimerHandler, ms?: number, ...a: unknown[]) => realSetTimeout(fn, scaled(ms), ...a)) as typeof setTimeout;
    g.setInterval = ((fn: TimerHandler, ms?: number, ...a: unknown[]) => realSetInterval(fn, scaled(ms), ...a)) as typeof setInterval;
  }
  return {
    startMs,
    speed,
    now,
    uninstall() {
      g.Date = RealDate;
      g.setTimeout = realSetTimeout;
      g.setInterval = realSetInterval;
    },
  };
}
