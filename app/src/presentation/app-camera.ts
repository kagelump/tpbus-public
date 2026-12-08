/**
 * "The app is moving the camera itself." Scene frames (stop open and close, sheet drags and settles, target tweens, the ride view) move
 * the map with one `jumpTo` per animation frame, and MapLibre fires `movestart`, `move` and `moveend` inside every `jumpTo`, and `idle`
 * between frames (it only checks `isMoving()`, which is false between calls). So neither `moveend` nor `idle` means "the camera settled"
 * while the app animates. MapAdapter calls `moved()` for each scene frame that moves the camera; `moving` stays true until
 * SETTLE_FRAMES animation frames and SETTLE_MS have passed without another, and then the `onSettle` listeners run, once.
 * Layers that act when the camera settles skip `moveend`/`idle` while `moving` and act on `onSettle` instead.
 * Shared by both map backends (backends/gl-js/map-adapter.ts, renderer-host/renderer-map-host.ts), so it lives in presentation/ with no DOM globals.
 */
export const SETTLE_MS = 50,
  SETTLE_FRAMES = 2;

export class AppCamera {
  private at = -Infinity;
  private quiet = 0;
  private ticking = false;
  private listeners = new Set<() => void>();
  /** The quiet time before a settle (ms). The low-power ride steps every 66 ms, so it raises this above its step: otherwise the camera
   *  would "settle" between steps and stop labels would re-place on every one. */
  settleMs = SETTLE_MS;
  /** `raf` runs a callback next frame and `now` reads a monotonic ms clock; the map backends pass requestAnimationFrame and performance.now. */
  constructor(
    private raf: (f: () => void) => unknown,
    private now: () => number,
  ) {}
  /** True from a scene frame's camera move until the animation has settled (see the module comment). */
  get moving(): boolean {
    return this.ticking;
  }
  /** A scene frame moved the camera. */
  moved() {
    this.at = this.now();
    this.quiet = 0;
    if (this.ticking) return;
    this.ticking = true;
    this.raf(this.tick);
  }
  /** Run `f` each time an app camera animation settles. Returns the unsubscribe. */
  onSettle(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }
  // A frame counts as quiet when no `moved()` came since the previous tick; two are needed because the scene's own animation-frame
  // callback may run before or after this one within a frame. The time floor keeps a 30 fps ride (or a slow device) from settling between steps.
  private tick = () => {
    if (++this.quiet < SETTLE_FRAMES || this.now() - this.at < this.settleMs) {
      this.raf(this.tick);
      return;
    }
    this.ticking = false;
    for (const f of [...this.listeners]) f();
  };
}
