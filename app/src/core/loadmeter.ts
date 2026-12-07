// What the debug readout shows: display frames per second, and how busy the main thread is. A web page cannot read the phone's CPU use
// (iOS gives no such reading to a web view), so "busy" is the share of time the main thread spent drawing or was blocked. Pure; times in ms.

export type LoadLevel = 'ok' | 'warn' | 'high';
export interface LoadSample {
  fps: number;
  busy: number;
}

export const SAMPLE_MS = 1000;
/** A window this long means the page was suspended; its numbers say nothing about load. */
const SUSPENDED_MS = 3 * SAMPLE_MS;

export const fpsLevel = (fps: number): LoadLevel => (fps >= 50 ? 'ok' : fps >= 30 ? 'warn' : 'high');
export const busyLevel = (percent: number): LoadLevel => (percent < 35 ? 'ok' : percent < 70 ? 'warn' : 'high');

export class LoadMeter {
  private frames = 0;
  private worked = 0;
  private blocked = 0;
  constructor(private since: number) {}
  frame() {
    this.frames++;
  }
  /** Time spent in measured drawing code. */
  work(ms: number) {
    this.worked += ms;
  }
  /** Time a heartbeat timer ran late: some task, measured or not, held the main thread. */
  stall(ms: number) {
    this.blocked += ms;
  }
  /** The window's numbers once it is full, then a new window starts. */
  sample(now: number): LoadSample | null {
    const span = now - this.since;
    if (span < SAMPLE_MS) return null;
    // A late timer and the drawing that delayed it are the same time, so take the larger, not the sum.
    const out = {
      fps: Math.round((this.frames * 1000) / span),
      busy: Math.min(100, Math.round((Math.max(this.worked, this.blocked) * 100) / span)),
    };
    this.since = now;
    this.frames = this.worked = this.blocked = 0;
    return span > SUSPENDED_MS ? null : out;
  }
}
