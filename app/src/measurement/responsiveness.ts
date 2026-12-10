// Responsiveness signals for the installed app: main-thread stalls in the WebView, and taps on the search box that the page answered
// late or not at all. Native hang reporting (Sentry, 2 s or more on the native main thread) cannot see either: the page runs in the
// WebView's own process. Both send bucketed timings and the app's phase only, through the ordinary analytics port and its switch.
import type { Analytics } from '../analytics';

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
  onVisibilityChange: (fn: () => void) => void;
}

/** Watches for main-thread stalls with a cheap timer (four wakes a second while visible), and reports each as `ui_stall`. */
export function watchStalls(d: StallWatchDeps) {
  let sent = 0;
  let last: number | undefined;
  let handle: unknown;
  const tick = () => {
    const now = d.now();
    if (last !== undefined) {
      const late = now - last - TICK_MS;
      if (late >= STALL_MS && sent < MAX_STALLS) {
        sent++;
        d.analytics.track({ name: 'ui_stall', properties: { duration: stallBucket(late), phase: phaseAt(last) } });
      }
    }
    last = now;
  };
  const start = () => {
    if (handle !== undefined || !d.visible()) return;
    last = d.now();
    handle = d.setInterval(tick, TICK_MS);
  };
  const stop = () => {
    if (handle !== undefined) d.clearInterval(handle);
    handle = undefined;
    last = undefined;
  };
  d.onVisibilityChange(() => (d.visible() ? start() : stop()));
  start();
  return { stop };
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
 */
export function watchSearchTaps(d: SearchTapDeps) {
  const onUp = (event: PointerEvent) => {
    if (!event.isPrimary || event.button > 0) return;
    if (d.engaged()) return; // already searching: a tap to move the caret
    const handled = d.now();
    // event.timeStamp is on the same clock as performance.now in current WebViews
    if (handled - event.timeStamp >= TAP_MS) {
      d.analytics.track({ name: 'search_tap_unresponsive', properties: { symptom: 'late', phase: phaseAt(event.timeStamp) } });
      return;
    }
    d.setTimeout(() => {
      if (!d.engaged())
        d.analytics.track({ name: 'search_tap_unresponsive', properties: { symptom: 'no_focus', phase: phaseAt(handled) } });
    }, TAP_MS);
  };
  d.input.addEventListener('pointerup', onUp);
  return { stop: () => d.input.removeEventListener('pointerup', onUp) };
}
