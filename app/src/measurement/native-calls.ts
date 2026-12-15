// The Capacitor bridge, seen from the page, for `ui_stall`: how long the oldest native call has gone unanswered (a native main thread
// that is blocked or busy answers late), and a `native_reply` turn (measurement/work.ts) around each answer, so the code it resumes is
// named. Keeps only the start times of calls still waiting, in memory; no plugin, method or argument is read or kept.
import { workTurn } from './work';

/** The part of `window.Capacitor` the native bridge script installs: every plugin call and every answer goes through these. */
export interface CapacitorBridge {
  nativePromise?: (...args: unknown[]) => Promise<unknown>;
  fromNative?: (...args: unknown[]) => unknown;
}

let waiting: Set<{ at: number }> | null = null;
let clock: () => number = () => performance.now();

/**
 * Wraps the bridge's call and answer functions, once. A page without the native bridge (the web) is left alone, and its wait reads
 * as unknown. `now` is injectable for tests.
 */
export function watchNativeCalls(cap: CapacitorBridge | undefined, now?: () => number): void {
  if (now) clock = now;
  if (!cap || typeof cap.nativePromise !== 'function' || typeof cap.fromNative !== 'function') return;
  const call = cap.nativePromise,
    answer = cap.fromNative;
  if ((call as { tpbusWatched?: true }).tpbusWatched) return;
  const pending = (waiting = new Set());
  const watched = function (this: unknown, ...args: unknown[]) {
    const entry = { at: clock() };
    pending.add(entry);
    let p: Promise<unknown>;
    try {
      p = call.apply(this, args);
    } catch (error) {
      pending.delete(entry);
      throw error;
    }
    const done = () => void pending.delete(entry);
    p?.then?.(done, done);
    return p;
  };
  (watched as { tpbusWatched?: true }).tpbusWatched = true;
  cap.nativePromise = watched;
  cap.fromNative = function (this: unknown, ...args: unknown[]) {
    workTurn('native_reply');
    return answer.apply(this, args);
  };
}

/** Milliseconds the oldest unanswered native call has waited; 0 with none; undefined where the bridge is not watched. */
export function oldestNativeCall(): number | undefined {
  if (!waiting) return undefined;
  let oldest = Infinity;
  for (const e of waiting) oldest = Math.min(oldest, e.at);
  return oldest === Infinity ? 0 : Math.max(0, clock() - oldest);
}

/** For tests: forget the watched bridge. */
export function resetNativeCalls(): void {
  waiting = null;
}

export const BRIDGE_WAITS = ['none', 'under_250ms', '250ms_1s', '1s_plus', 'unknown'] as const;
export type BridgeWait = (typeof BRIDGE_WAITS)[number];
export const bridgeWaitBucket = (ms: number | undefined): BridgeWait =>
  ms === undefined ? 'unknown' : ms === 0 ? 'none' : ms < 250 ? 'under_250ms' : ms < 1000 ? '250ms_1s' : '1s_plus';
