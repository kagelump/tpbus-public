// Responsiveness signals for the installed app: main-thread stalls in the WebView, and taps on the search box that the page answered
// late or not at all. Native hang reporting (Sentry, 2 s or more on the native main thread) cannot see either: the page runs in the
// WebView's own process. Both send bucketed timings and the app's phase only, through the ordinary analytics port and its switch.
import type { Analytics } from '../analytics';
import { workDuring, type WorkKind } from './work';

/** The first seconds after the page loaded, when the map, the catalog and the native renderer start up. */
export const STARTUP_MS = 10_000;
/** How often the watch checks the clock. A check that lands this much later than planned, or more, is a stall. */
export const TICK_MS = 250;
export const STALL_MS = 200;
/** At most this many stall events in one page load, so one bad session cannot flood the project. */
export const MAX_STALLS = 5;
/** A tap on the search box is late when the page handled it this long after it happened, or had not focused the box by then. */
export const TAP_MS = 300;

export const phaseAt = (now: number) => (now < STARTUP_MS ? 'startup' : 'running');
export const stallBucket = (ms: number) => (ms < 500 ? '200_500ms' : ms < 1000 ? '500ms_1s' : '1s_plus');

export interface StallWatchDeps {
  analytics: Analytics;
  /** Milliseconds since the page loaded (performance.now). */
  now: () => number;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  /** Whether the page is on screen: timers are throttled in the background, so a hidden gap is not a stall. */
  visible: () => boolean;
  /** Subscribes to visibility changes; returns the unsubscribe. */
  onVisibilityChange: (fn: () => void) => () => void;
  /** What the app was showing and doing when a stall was found: synchronous reads only. */
  context?: () => Partial<StallContext>;
}

/** Cheap app state carried by `ui_stall`, all fixed values. */
export interface StallContext {
  screen: 'map' | 'search' | 'stop' | 'route' | 'plan' | 'unknown';
  riding: 'yes' | 'no' | 'unknown';
  camera_moving: 'yes' | 'no' | 'unknown';
  catalog: 'loading' | 'ready' | 'failed' | 'unknown';
}

const UNKNOWN_CONTEXT: StallContext = { screen: 'unknown', riding: 'unknown', camera_moving: 'unknown', catalog: 'unknown' };

function readContext(read: StallWatchDeps['context']): StallContext {
  try {
    return { ...UNKNOWN_CONTEXT, ...read?.() };
  } catch {
    return UNKNOWN_CONTEXT;
  }
}

/** The heavy work (measurement/work.ts) that overlapped the window the most. */
const workIn = (from: number, to: number): WorkKind | 'none' => workDuring(from, to) ?? 'none';

/** A gap this long is a suspended page (an iOS WebView can be frozen while still `visible`), not a stall. */
export const SUSPENDED_MS = 10_000;
/** At most this many search tap events in one page load. */
export const MAX_TAPS = 5;

/** Telemetry must never break the app: a throwing analytics port is ignored. */
function send(analytics: Analytics, event: Parameters<Analytics['track']>[0]): boolean {
  try {
    analytics.track(event);
    return true;
  } catch {
    return false;
  }
}

/**
 * Watches for main-thread stalls with a cheap timer (four wakes a second while visible), and reports each as `ui_stall`. The
 * duration is how late a timer check ran, so a stall can be up to `TICK_MS` longer than its bucket says, and one under about
 * `STALL_MS + TICK_MS` may go unreported. Start it only while analytics is on: `stop` removes every timer and listener.
 */
export function watchStalls(d: StallWatchDeps) {
  let sent = 0;
  let last: number | undefined;
  let handle: unknown;
  const tick = () => {
    const now = d.now();
    const previous = last;
    last = now;
    if (!d.visible()) {
      last = undefined; // a frozen or hidden page: measure again from the next visible check
      return;
    }
    if (previous === undefined || sent >= MAX_STALLS) return;
    const late = now - previous - TICK_MS;
    if (late < STALL_MS || late >= SUSPENDED_MS) return;
    const properties = {
      duration: stallBucket(late),
      phase: phaseAt(previous),
      work: workIn(previous, now),
      ...readContext(d.context),
    } as const;
    if (send(d.analytics, { name: 'ui_stall', properties })) sent++;
  };
  const start = () => {
    if (handle !== undefined || !d.visible()) return;
    last = d.now();
    handle = d.setInterval(tick, TICK_MS);
  };
  const pause = () => {
    if (handle !== undefined) d.clearInterval(handle);
    handle = undefined;
    last = undefined;
  };
  const unsubscribe = d.onVisibilityChange(() => (d.visible() ? start() : pause()));
  start();
  return {
    stop: () => {
      unsubscribe();
      pause();
    },
  };
}

export interface SearchTapDeps {
  analytics: Analytics;
  input: HTMLElement;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  /** Whether search is in use: focus in the box or its keypad, or results up (SearchController.engaged). */
  engaged: () => boolean;
}

/**
 * Reports `search_tap_unresponsive` when a tap on the search box was handled `TAP_MS` or more after it happened (the page was busy),
 * or when search still was not engaged `TAP_MS` after the page handled it. A tap the page never received at all cannot be seen here.
 * It only reads state: it never prevents the tap's default action or moves focus.
 */
export function watchSearchTaps(d: SearchTapDeps) {
  let sent = 0;
  let stopped = false;
  const report = (symptom: 'late' | 'no_focus', at: number, until: number) => {
    if (stopped || sent >= MAX_TAPS) return;
    const properties = { symptom, phase: phaseAt(at), work: workIn(at, until) } as const;
    if (send(d.analytics, { name: 'search_tap_unresponsive', properties })) sent++;
  };
  const onUp = (event: PointerEvent) => {
    try {
      if (!event.isPrimary || event.button > 0 || d.engaged()) return; // already searching: a tap to move the caret
      const handled = d.now();
      // event.timeStamp shares performance.now's clock in current WebViews; any other clock (epoch, skew) is not trusted
      const delay = handled - event.timeStamp;
      if (delay >= TAP_MS && delay < SUSPENDED_MS) return report('late', event.timeStamp, handled);
      d.setTimeout(() => {
        try {
          if (!d.engaged()) report('no_focus', handled, d.now());
        } catch {
          // telemetry only
        }
      }, TAP_MS);
    } catch {
      // telemetry only: never let it affect the tap
    }
  };
  d.input.addEventListener('pointerup', onUp);
  return {
    stop: () => {
      stopped = true;
      d.input.removeEventListener('pointerup', onUp);
    },
  };
}
