// Which location fixes to believe, and the last-known fix kept between launches. Pure; times are epoch ms.
//
// A fix carries `takenAt`: when the device measured it (a cached or OS-cached fix is older than its delivery). Every age here is
// measured from takenAt, so reading a cached fix never makes it look fresher.
import { FRESHNESS } from './freshness';
import { isValidCoordinate } from './nearby';

export interface Fix {
  lat: number;
  lon: number;
  /** Horizontal accuracy (m); null = unknown. */
  accuracy: number | null;
  /** When the device measured it. */
  takenAt: number;
  /** Only an approximate location is allowed: the fix is an area (data/location). */
  approximate?: boolean;
}
/** Where a fix came from: the last-known fix from the previous session, a quick (cached/coarse) one-shot, the watch, or an explicit one-shot. */
export type FixSource = 'saved' | 'quick' | 'watch' | 'once';
export interface TrackedFix extends Fix {
  source: FixSource;
  course?: number | null;
  speed?: number | null;
}

/** A fix measured more than this far in the future is a broken clock or a bad provider. */
const FUTURE_SLACK_MS = 5000;
/** Never believe a fix older than this, from any source. */
export const FIX_MAX_AGE_MS = FRESHNESS.anyFixMs;
/** A coarse fix may not replace a precise one younger than this (a coarse fix just after a fine one is the OS answering from its cache). */
const KEEP_PRECISE_MS = 30_000;
/** "Precise" for that rule, and how much coarser a newer fix must be for it to apply. */
const PRECISE_M = 50,
  COARSER_FACTOR = 2;

export const acc = (f: Fix) => (f.accuracy !== null && Number.isFinite(f.accuracy) && f.accuracy >= 0 ? f.accuracy : Infinity);

/** Whether `next` should become the current fix. Rejects invalid, future and too-old fixes; out-of-order ones (measured before the current
 *  fix); and a coarse fix that arrives within KEEP_PRECISE_MS of a precise one. Otherwise newer wins, even if less accurate: you may have moved. */
export function acceptFix(current: Fix | null, next: Fix, now: number): boolean {
  if (!isValidCoordinate(next.lat, next.lon) || !Number.isFinite(next.takenAt)) return false;
  if (next.takenAt > now + FUTURE_SLACK_MS || now - next.takenAt > FIX_MAX_AGE_MS) return false;
  if (next.accuracy !== null && !(Number.isFinite(next.accuracy) && next.accuracy >= 0)) return false;
  if (!current) return true;
  if (next.takenAt < current.takenAt) return false;
  if (next.takenAt === current.takenAt) return acc(next) <= acc(current); // the same measurement delivered again (say, live after saved): take it
  const a = acc(current),
    b = acc(next);
  if (a <= PRECISE_M && b > a * COARSER_FACTOR && next.takenAt - current.takenAt < KEEP_PRECISE_MS) return false;
  return true;
}

/** Whether `f` is good enough for a request that wants a fix at most `maxAgeMs` old and `maxAccuracyM` accurate. */
export const fixMeets = (f: Fix | null, now: number, maxAgeMs: number, maxAccuracyM: number): f is Fix =>
  !!f && now - f.takenAt <= maxAgeMs && f.takenAt <= now + FUTURE_SLACK_MS && acc(f) <= maxAccuracyM;

// ---- last-known fix, kept on the device between launches (never sent anywhere, never logged)

export const LAST_FIX_KEY = 'tpbus.lastFix.v1';
/** A saved fix older than this is not shown at launch: it would put the dot somewhere you have very likely left. */
export const LAST_FIX_MAX_AGE_MS = FRESHNESS.savedFixMs;
/** A fix this coarse or worse is not worth saving. */
const SAVE_MAX_ACCURACY_M = 2000;

export function serializeLastFix(f: Fix): string | null {
  if (!isValidCoordinate(f.lat, f.lon) || acc(f) > SAVE_MAX_ACCURACY_M || !Number.isFinite(f.takenAt)) return null;
  return JSON.stringify({ lat: f.lat, lon: f.lon, accuracy: f.accuracy, takenAt: f.takenAt, approximate: f.approximate });
}

/** The saved fix, if it is recent enough to show now (by its own takenAt), else null. */
export function readLastFix(raw: string | null, now: number): Fix | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Fix>;
    const f: Fix = {
      lat: Number(v.lat),
      lon: Number(v.lon),
      accuracy: v.accuracy == null ? null : Number(v.accuracy),
      takenAt: Number(v.takenAt),
      approximate: v.approximate,
    };
    if (!isValidCoordinate(f.lat, f.lon) || !Number.isFinite(f.takenAt)) return null;
    if (now - f.takenAt > LAST_FIX_MAX_AGE_MS || f.takenAt > now + FUTURE_SLACK_MS) return null;
    if (f.accuracy !== null && !(Number.isFinite(f.accuracy) && f.accuracy >= 0)) return null;
    return f;
  } catch {
    return null;
  }
}
