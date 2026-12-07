// A tap that acts only once it is clear it was not the start of a double tap. The map zooms on a double tap (and on a double tap and
// drag), and its first tap arrives as a click before anyone can tell.
/** Two taps this close together are one double tap (MapLibre's own window). */
export const DOUBLE_TAP_MS = 500;
/**
 * How long a tap waits for a second one before it acts. Shorter than MapLibre's window, so a stop opens sooner: a real double tap's
 * second touch lands well inside it (about 150 to 300 ms), and only a slow one, 400 to 500 ms apart, both opens the stop and zooms.
 */
export const TAP_WAIT_MS = 400;

export function singleTap(ms = TAP_WAIT_MS, now: () => number = () => performance.now()) {
  let timer: ReturnType<typeof setTimeout> | undefined,
    last = -Infinity,
    lastAt: TouchAt | undefined;
  return {
    /** A tap at `at` that may run `action`. One that follows another closely in time and place is the second half of a double tap:
     *  neither acts. A quick tap somewhere else is a tap of its own. */
    tap(action: () => void, at?: TouchAt) {
      clearTimeout(timer);
      const t = now(),
        double = t - last < ms && (!at || !lastAt || near(at, lastAt));
      last = t;
      lastAt = at;
      if (!double) timer = setTimeout(action, ms);
    },
    /** Something else happened (another kind of tap, a zoom): the waiting tap must not act. */
    cancel() {
      clearTimeout(timer);
    },
  };
}

/** How far apart two taps (or a tap's own start and end) may be and still count, px: MapLibre's own tap slop. */
export const TAP_SLOP_PX = 30;
type TouchAt = { clientX: number; clientY: number };
const near = (a: TouchAt, b: TouchAt) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) <= TAP_SLOP_PX;

/**
 * Spots the second touch of a double tap as it lands, so the page can keep it from the system's own double-tap gestures (iOS selects
 * or highlights what is under it). The map reads the touch events itself, so its double-tap zoom is unaffected.
 */
export function secondTapGuard(ms = DOUBLE_TAP_MS) {
  let down: TouchAt | null = null,
    tapped: (TouchAt & { at: number }) | null = null;
  const reset = () => {
    down = tapped = null;
  };
  return {
    /** All the fingers now down. True when this is one finger landing just where and just after a tap ended. */
    start(touches: ArrayLike<TouchAt>, at: number): boolean {
      const touch = touches.length === 1 ? touches[0]! : null;
      if (!touch) {
        reset();
        return false;
      }
      down = { clientX: touch.clientX, clientY: touch.clientY };
      return !!tapped && at - tapped.at < ms && near(tapped, down);
    },
    /** The last finger lifted. */
    end(touch: TouchAt, at: number) {
      tapped = down && near(down, touch) ? { clientX: touch.clientX, clientY: touch.clientY, at } : null;
      down = null;
    },
    reset,
  };
}
